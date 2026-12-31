import { Room, RoomEvent, type RemoteParticipant } from 'livekit-client'
import { chooseSink, digest, hashPrefix, message, pause, type Sink, type Status } from './files'
import type { Outcome, Transfer } from './transfer-history'
import { chimes } from './cues'

const topic = 'squad-file-v1'
type Invite = { id: string; name: string; size: number; sha: string }
export type Incoming = Invite & { from: string }
type Signal = Invite & {
  type: 'invite' | 'accept' | 'offer' | 'answer' | 'cancel' | 'saved'
  sdp?: string
}
type Call = {
  peer: string
  info: Invite
  abort: AbortController
  file?: File
  sink?: Sink
  pc?: RTCPeerConnection
  timer?: number
  channel?: RTCDataChannel
  finishing?: boolean
  saved?: boolean
  path?: string
}
const block = 1024 * 1024,
  frame = 16384,
  windowBytes = 4 * block
const hashPattern = /^[a-f0-9]{64}$/

// LiveKit only carries the invitation and SDP. File bytes use a separate connection.
export class Direct {
  private call?: Call
  constructor(
    private room: Room,
    private status: Status,
    private incoming: (i?: Incoming) => void,
    private done: (msg: string) => void,
    private busy: () => boolean,
    private begin: () => Promise<void>,
    private log: { begin: (info: Transfer) => void; finish: (result: Outcome, path?: string) => void },
  ) {
    room.on(RoomEvent.DataReceived, this.receive)
    room.on(RoomEvent.ParticipantDisconnected, this.gone)
  }
  private gone = (p: RemoteParticipant) => {
    if (this.call?.peer === p.identity) this.end(this.call, '对方离线，选择同一文件可续传')
  }
  dispose() {
    this.room.off(RoomEvent.DataReceived, this.receive)
    this.room.off(RoomEvent.ParticipantDisconnected, this.gone)
    this.cancel()
  }
  cancel() {
    if (this.call) this.end(this.call, '已取消传输', true, 'cancelled')
  }
  private guard(c: Call, ms = 90000) {
    clearTimeout(c.timer)
    c.timer = window.setTimeout(
      () => this.end(c, '直连超时，请检查双方网络后重试。文件未上传服务器。', true),
      ms,
    )
  }
  private async signal(c: Call, type: Signal['type'], sdp?: string) {
    const bytes = new TextEncoder().encode(JSON.stringify({ ...c.info, type, sdp }))
    if (bytes.length > 15000) throw Error('协商信息过长')
    await this.room.localParticipant.publishData(bytes, {
      reliable: true,
      topic,
      destinationIdentities: [c.peer],
    })
  }
  private end(c: Call, msg: string, notify = false, outcome: Outcome = 'failed') {
    if (c !== this.call) return
    this.call = undefined
    c.abort.abort()
    clearTimeout(c.timer)
    if (notify) void this.signal(c, 'cancel').catch(() => {})
    c.pc?.close()
    this.incoming()
    const sink = c.sink
    c.sink = undefined
    if (sink) void sink.close().catch(() => {})
    if (c.saved) outcome = 'saved'
    else if (c.file && c.finishing && outcome !== 'confirmed') {
      outcome = 'unacknowledged'
      msg = '未收到对方回执，请先确认是否已保存'
    }
    this.log.finish(outcome, c.path)
    this.done(msg)
  }
  async send(file: File, peer: string) {
    if (this.call) throw Error('已有文件在传输')
    const c: Call = {
      info: { id: crypto.randomUUID(), name: file.name, size: file.size, sha: '' },
      file,
      peer,
      abort: new AbortController(),
    }
    this.call = c
    this.log.begin({name: file.name, size: file.size, peer, kind: 'send'})
    try {
      await this.begin()
      c.abort.signal.throwIfAborted()
      c.info.sha = await digest(file, this.status, c.abort.signal)
      c.abort.signal.throwIfAborted()
      this.status('等待 ' + peer + ' 接收', 0, file.size)
      this.guard(c, 180000)
      await this.signal(c, 'invite')
    } catch (e) {
      this.end(c, message(e), true)
    }
  }
  async accept() {
    const c = this.call
    if (!c || c.file || c.sink) return
    this.incoming()
    this.status('选择保存位置', 0, c.info.size)
    try {
      const sink = await chooseSink(c.info.name)
      if (this.call !== c) {
        await sink.close()
        return
      }
      c.sink = sink
      await this.begin()
      c.abort.signal.throwIfAborted()
      if (sink.size > c.info.size) throw Error('目标文件更大，请换一个路径')
      this.guard(c)
      this.status('建立直连', sink.size, c.info.size)
      await this.signal(c, 'accept')
    } catch (e) {
      const cancelled = message(e) === '已取消接收' || (e instanceof DOMException && e.name === 'AbortError')
      this.end(c, message(e), true, cancelled ? 'cancelled' : 'failed')
    }
  }
  private receive = (data: Uint8Array, p?: RemoteParticipant, _kind?: unknown, t?: string) => {
    if (!p || t !== topic) return
    let m: Signal
    try {
      m = JSON.parse(new TextDecoder().decode(data))
    } catch {
      return
    }
    if (!m || typeof m.id !== 'string' || m.id.length !== 36) return
    if (m.type === 'invite') {
      if (
        !Number.isSafeInteger(m.size) ||
        m.size < 0 ||
        typeof m.name !== 'string' ||
        m.name.length > 512 ||
        !hashPattern.test(m.sha)
      )
        return
      const c: Call = {
        peer: p.identity,
        info: { id: m.id, name: m.name, size: m.size, sha: m.sha },
        abort: new AbortController(),
      }
      if (this.call || this.busy()) {
        void this.signal(c, 'cancel').catch(() => {})
        return
      }
      this.call = c
      this.log.begin({name: m.name, size: m.size, peer: c.peer, kind: 'receive'})
      this.guard(c, 180000)
      chimes.play('invite')
      this.incoming({ ...c.info, from: p.identity })
      return
    }
    const c = this.call
    if (!c || p.identity !== c.peer || m.id !== c.info.id) return
    if (m.type === 'cancel') {
      this.end(c, '对方已取消或正忙', false, 'declined')
      return
    }
    if (m.type === 'saved' && c.file && c.finishing) {
      chimes.play('saved')
      this.end(c, '直传完成，对方已校验', false, 'confirmed')
      return
    }
    void this.negotiate(c, m).catch((e) => this.end(c, message(e), true))
  }
  private async negotiate(c: Call, m: Signal) {
    if (m.type === 'answer' && c.file && c.pc && m.sdp) {
      await c.pc.setRemoteDescription({ type: 'answer', sdp: m.sdp })
      return
    }
    if (c.pc || !((m.type === 'accept' && c.file) || (m.type === 'offer' && c.sink && m.sdp))) return
    const pc = (c.pc = new RTCPeerConnection({ iceServers: [] }))
    this.guard(c, 40000)
    this.status('建立直连', 0, c.info.size)
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'failed' && !c.finishing)
        this.end(c, '两端无法直接连接，未转存服务器', true)
    }
    if (c.file) {
      this.bind(c, pc.createDataChannel('file', { ordered: true }))
      await pc.setLocalDescription(await pc.createOffer())
    } else {
      pc.ondatachannel = (e) => this.bind(c, e.channel)
      await pc.setRemoteDescription({ type: 'offer', sdp: m.sdp })
      await pc.setLocalDescription(await pc.createAnswer())
    }
    for (let i = 0; i < 100 && pc.iceGatheringState !== 'complete'; i++) await pause(50)
    c.abort.signal.throwIfAborted()
    await this.signal(c, c.file ? 'offer' : 'answer', pc.localDescription!.sdp)
  }
  private bind(c: Call, ch: RTCDataChannel) {
    if (c.channel || this.call !== c) {
      ch.close()
      return
    }
    c.channel = ch
    ch.binaryType = 'arraybuffer'
    const info = c.info,
      signal = c.abort.signal
    let ack = -1,
      sent = 0,
      received = 0,
      pending = 0
    let h: Awaited<ReturnType<typeof hashPrefix>>
    let parts: Uint8Array[] = []
    const error = (e: unknown) => this.end(c, message(e), true)
    const wire = (v: object) => ch.send(JSON.stringify(v))
    const begin = async () => {
      if (!c.sink) return
      this.guard(c, 600000)
      received = c.sink.size
      this.status('校验已有内容', received, info.size)
      h = await hashPrefix(c.sink, signal)
      const state = h.save()
      const hash = h.digest('hex')
      h.load(state)
      wire({ start: received, hash })
    }
    if (!c.file) {
      if (ch.readyState === 'open') void begin().catch(error)
      else ch.onopen = () => void begin().catch(error)
    } else ch.onopen = () => this.guard(c, 600000)
    const transmit = async (offset: number, hash: string) => {
      const f = c.file!
      if (offset > 0 && (await digest(f.slice(0, offset), this.status, signal)) !== hash)
        throw Error('已有文件内容不同，已停止写入')
      sent = offset
      while (sent < f.size) {
        signal.throwIfAborted()
        while (sent - ack >= windowBytes || ch.bufferedAmount >= windowBytes) {
          signal.throwIfAborted()
          await pause(12)
        }
        const buf = await f.slice(sent, sent + block).arrayBuffer()
        for (let i = 0; i < buf.byteLength; i += frame) ch.send(buf.slice(i, i + frame))
        sent += buf.byteLength
      }
      c.finishing = true
      wire({ end: true })
    }
    const ondata = async (data: unknown) => {
      signal.throwIfAborted()
      this.guard(c)
      if (c.file) {
        if (typeof data !== 'string') throw Error('对端响应异常')
        const m = JSON.parse(data)
        if (
          ack < 0 &&
          Number.isSafeInteger(m.start) &&
          m.start >= 0 &&
          m.start <= info.size &&
          hashPattern.test(m.hash)
        ) {
          ack = m.start
          this.guard(c, 600000)
          void transmit(ack, m.hash).catch(error)
        } else if (Number.isSafeInteger(m.ack) && m.ack >= ack && m.ack <= sent) {
          ack = m.ack
          this.status('直传中', ack, info.size)
        } else throw Error('直传进度异常')
        return
      }
      if (!c.sink || !h) throw Error('接收器未准备好')
      if (typeof data === 'string') {
        if (
          !JSON.parse(data).end ||
          received !== info.size ||
          pending !== 0 ||
          h.digest('hex') !== info.sha
        )
          throw Error('文件不完整或校验不一致')
        c.finishing = true
        c.path = c.sink.path
        await c.sink.close()
        c.sink = undefined
        c.saved = true
        try {
          await this.signal(c, 'saved')
        } catch {
          this.end(c, '文件已保存并校验，回执发送失败')
          return
        }
        chimes.play('saved')
        this.end(c, '文件已保存，SHA-256 校验通过')
        return
      }
      if (
        !(data instanceof ArrayBuffer) ||
        data.byteLength > frame ||
        received + pending + data.byteLength > info.size
      )
        throw Error('直传分块异常')
      const bytes = new Uint8Array(data)
      h.update(bytes)
      parts.push(bytes)
      pending += bytes.length
      if (pending >= block || received + pending === info.size) {
        const buf = new Uint8Array(pending)
        let at = 0
        for (const part of parts) {
          buf.set(part, at)
          at += part.length
        }
        await c.sink.write(buf)
        received += pending
        pending = 0
        parts = []
        this.status('正在接收', received, info.size)
        wire({ ack: received })
      }
    }
    let queue = Promise.resolve()
    ch.onmessage = (e) => {
      queue = queue.then(() => ondata(e.data)).catch(error)
    }
    ch.onerror = () => {
      if (!c.finishing) this.end(c, '直传中断，可重选文件续传', true)
    }
  }
}
