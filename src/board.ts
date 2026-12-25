import { type Room, RoomEvent } from 'livekit-client'
import { preference } from './device'
import type { API } from './files'

// Each pad is a short original sequence. Only its index travels over LiveKit.
type Tone = [start: number, end: number, offset: number, length: number]
export const pads: [string, OscillatorType, ...Tone[]][] = [
  ['集合', 'triangle', [440, 660, 0, 150], [659, 880, 145, 150], [880, 880, 290, 300]],
  ['通关', 'square', [392, 392, 0, 110], [523, 523, 110, 110], [659, 659, 220, 110], [784, 784, 330, 330]],
  ['弹簧', 'sine', [170, 960, 0, 125], [950, 270, 115, 170], [280, 720, 275, 160], [700, 400, 430, 200]],
  ['乌龙', 'triangle', [420, 350, 0, 230], [350, 290, 240, 230], [290, 130, 480, 490]],
  ['猫叫', 'sine', [570, 990, 0, 110], [990, 610, 100, 300], [610, 430, 385, 120]],
  ['投币', 'square', [988, 988, 0, 85], [1319, 1319, 85, 380]],
  ['心跳', 'sine', [140, 64, 0, 160], [106, 60, 190, 165], [140, 64, 560, 160], [106, 60, 750, 165]],
  ['起飞', 'sawtooth', [115, 560, 0, 360], [245, 1220, 170, 310], [585, 1520, 370, 280]],
]

export type CustomClip = {
  id: string
  name: string
  boardName: string
  mime: string
  size: number
  sha256: string
  createdBy: string
  createdAt: number
}

export const MAX_CLIP_BYTES = 512 * 1024
export const MAX_CLIP_SECONDS = 5.5
const ALLOWED_EXT = /\.(mp3|ogg|wav|webm)$/i
const ALLOWED_MIME = new Set([
  'audio/mpeg',
  'audio/mp3',
  'audio/ogg',
  'audio/wav',
  'audio/wave',
  'audio/x-wav',
  'audio/webm',
  'video/webm',
])

export async function validateAudioFile(file: File): Promise<number> {
  if (!ALLOWED_EXT.test(file.name) && (!file.type || !ALLOWED_MIME.has(file.type))) {
    throw Error('仅支持 .mp3、.ogg、.wav、.webm 音频文件')
  }
  if (file.size <= 0) throw Error('音频文件为空')
  if (file.size > MAX_CLIP_BYTES) {
    throw Error('音效文件不能超过 512 KiB')
  }
  const bytes = await file.arrayBuffer()
  const ctx = new AudioContext()
  try {
    const decoded = await ctx.decodeAudioData(bytes.slice(0))
    if (decoded.duration > MAX_CLIP_SECONDS) {
      throw Error(`音效时长 ${decoded.duration.toFixed(1)} 秒，不能超过 5.5 秒`)
    }
    return decoded.duration
  } catch (e) {
    if (e instanceof Error && e.message.includes('不能超过')) throw e
    throw Error('无法解码该音频文件，请换一个标准 .mp3/.ogg/.wav/.webm 文件')
  } finally {
    void ctx.close().catch(() => {})
  }
}

const topic = 'squadhub-pads-v1'
const customTopic = 'squadhub-custom-pad-v1'
const pref = 'squadhub.board.volume'
const encoder = new TextEncoder()
const decoder = new TextDecoder()

export class Soundboard {
  volume = 45
  clips: CustomClip[] = []
  private context?: AudioContext
  private bus?: GainNode
  private idle?: number
  private last = new Map<string, number>()
  private bufferCache = new Map<string, Promise<AudioBuffer>>()
  private muted = false
  private closed = false
  constructor(
    private room: Room,
    private notify: (s: string) => void,
    private api?: API,
  ) {
    const value = Number(preference(pref) ?? 45)
    if (Number.isFinite(value) && value >= 0 && value <= 100) this.volume = value
    room.on(RoomEvent.DataReceived, (bytes, participant, _, name) => {
      if (!participant || this.closed) return
      if (name === topic) {
        if (bytes.length !== 1 || !pads[bytes[0]]) return
        if (!this.allow(participant.identity) || this.muted || !this.volume) return
        this.play(bytes[0])
        this.notify(participant.identity + ' 播放了「' + pads[bytes[0]][0] + '」')
        return
      }
      if (name === customTopic) {
        const id = decoder.decode(bytes).trim()
        if (!id || !this.allow(participant.identity) || this.muted || !this.volume) return
        void this.playIncomingCustom(id, participant.identity)
      }
    })
  }
  private allow(id: string) {
    const now = performance.now()
    if (now - (this.last.get(id) ?? -Infinity) < 1200) return false
    this.last.set(id, now)
    return true
  }
  private ensureAudio() {
    const ctx = (this.context ??= new AudioContext())
    if (!this.bus) {
      this.bus = ctx.createGain()
      this.bus.connect(ctx.destination)
      this.output(this.muted)
    }
    return ctx
  }
  private bumpIdle(ms = 1800) {
    clearTimeout(this.idle)
    const ctx = this.context
    if (!ctx) return
    this.idle = window.setTimeout(() => void ctx.suspend().catch(() => {}), ms)
  }
  output(deaf: boolean, volume = this.volume) {
    this.muted = deaf
    if (this.volume !== volume) {
      this.volume = volume
      preference(pref, String(volume))
    }
    if (this.bus) this.bus.gain.value = deaf ? 0 : volume / 100
  }
  async loadClips(): Promise<CustomClip[]> {
    if (!this.api || this.closed) return this.clips
    const res = await this.api.request('/api/soundboard', 'GET', {}, undefined, AbortSignal.timeout(10000))
    const data = (await res.json()) as { clips?: CustomClip[] }
    if (!this.closed && Array.isArray(data.clips)) {
      this.clips = data.clips
    }
    return this.clips
  }
  async uploadClip(file: File, name: string, boardName?: string): Promise<CustomClip> {
    if (!this.api) throw Error('当前未连接服务器')
    await validateAudioFile(file)
    const form = new FormData()
    form.append('file', file, file.name)
    form.append('name', name.trim())
    if (boardName?.trim()) form.append('boardName', boardName.trim())
    const res = await this.api.request('/api/soundboard', 'POST', {}, form, AbortSignal.timeout(15000))
    const data = (await res.json()) as { clip: CustomClip }
    if (!this.closed && data.clip) {
      this.clips = [...this.clips.filter((c) => c.id !== data.clip.id), data.clip]
    }
    return data.clip
  }
  async renameClip(id: string, name: string, boardName?: string): Promise<CustomClip> {
    if (!this.api) throw Error('当前未连接服务器')
    const body: { name: string; boardName?: string } = { name: name.trim() }
    if (boardName !== undefined) body.boardName = boardName.trim()
    const res = await this.api.request(
      '/api/soundboard/' + encodeURIComponent(id),
      'PATCH',
      {},
      new Blob([JSON.stringify(body)], { type: 'application/json' }),
      AbortSignal.timeout(10000),
    )
    const data = (await res.json()) as { clip: CustomClip }
    if (!this.closed && data.clip) {
      this.clips = this.clips.map((c) => (c.id === id ? data.clip : c))
    }
    return data.clip
  }
  async deleteClip(id: string): Promise<void> {
    if (!this.api) throw Error('当前未连接服务器')
    await this.api.request(
      '/api/soundboard/' + encodeURIComponent(id),
      'DELETE',
      {},
      undefined,
      AbortSignal.timeout(10000),
    )
    if (!this.closed) {
      this.clips = this.clips.filter((c) => c.id !== id)
      for (const k of this.bufferCache.keys()) {
        if (k.startsWith(id + ':')) this.bufferCache.delete(k)
      }
    }
  }
  private fetchBuffer(clip: CustomClip): Promise<AudioBuffer> {
    if (!this.api) return Promise.reject(Error('当前未连接服务器'))
    const cacheKey = clip.id + ':' + clip.sha256
    const existing = this.bufferCache.get(cacheKey)
    if (existing) return existing
    const pending = this.api
      .request(
        '/api/soundboard/' + encodeURIComponent(clip.id) + '/audio',
        'GET',
        {},
        undefined,
        AbortSignal.timeout(12000),
      )
      .then((r) => r.arrayBuffer())
      .then((buf) => {
        const ctx = this.ensureAudio()
        return ctx.decodeAudioData(buf)
      })
      .catch((err) => {
        this.bufferCache.delete(cacheKey)
        throw err
      })
    this.bufferCache.set(cacheKey, pending)
    return pending
  }
  private async playBuffer(buffer: AudioBuffer) {
    if (this.closed || this.muted || !this.volume) return
    const ctx = this.ensureAudio()
    if (ctx.state !== 'running') {
      await ctx.resume()
    }
    if (this.closed || this.muted || !this.volume || ctx.state !== 'running') return
    const src = ctx.createBufferSource()
    src.buffer = buffer
    src.connect(this.bus!)
    src.onended = () => src.disconnect()
    src.start()
    this.bumpIdle(Math.max(1800, Math.ceil(buffer.duration * 1000) + 600))
  }
  private async playIncomingCustom(id: string, sender: string) {
    try {
      let clip = this.clips.find((c) => c.id === id)
      if (!clip) {
        await this.loadClips()
        clip = this.clips.find((c) => c.id === id)
      }
      if (!clip || this.closed || this.muted || !this.volume) return
      const buf = await this.fetchBuffer(clip)
      if (this.closed || this.muted || !this.volume) return
      await this.playBuffer(buf)
      this.notify(sender + ' 播放了「' + clip.name + '」')
    } catch {
      // Ignore transient audio decode/network failures for remote custom pads.
    }
  }
  async previewCustom(clip: CustomClip) {
    if (this.closed || this.muted || !this.volume) return
    try {
      const buf = await this.fetchBuffer(clip)
      await this.playBuffer(buf)
    } catch {
      this.notify('无法播放自定义音效「' + clip.name + '」')
    }
  }
  async broadcastCustom(clipOrId: CustomClip | string) {
    if (this.closed) return
    let clip = typeof clipOrId === 'string' ? this.clips.find((c) => c.id === clipOrId) : clipOrId
    if (!clip && typeof clipOrId === 'string') {
      await this.loadClips()
      clip = this.clips.find((c) => c.id === clipOrId)
    }
    if (!clip) throw Error('未找到该自定义音效')
    if (!this.allow(this.room.localParticipant.identity)) throw Error('稍等一下再播放')
    void this.previewCustom(clip)
    await this.room.localParticipant.publishData(encoder.encode(clip.id), {
      topic: customTopic,
      reliable: true,
    })
  }
  async broadcast(index: number) {
    if (this.closed || !pads[index]) return
    if (!this.allow(this.room.localParticipant.identity)) throw Error('稍等一下再播放')
    this.play(index)
    await this.room.localParticipant.publishData(new Uint8Array([index]), { topic, reliable: true })
  }
  async triggerRef(ref: string) {
    if (!ref || this.closed) return
    if (ref.startsWith('builtin:')) {
      const idx = Number(ref.slice('builtin:'.length))
      if (Number.isInteger(idx) && pads[idx]) await this.broadcast(idx)
      return
    }
    if (ref.startsWith('custom:')) {
      const id = ref.slice('custom:'.length)
      if (id) await this.broadcastCustom(id)
    }
  }
  play(index: number) {
    if (this.closed || this.muted || !this.volume || !pads[index]) return
    try {
      const ctx = this.ensureAudio()
      this.bumpIdle(1800)
      const now = performance.now()
      const [, wave, ...notes] = pads[index]
      const start = () => {
        if (this.closed || this.muted || performance.now() - now > 400 || ctx.state !== 'running') return
        for (const [from, to, offset, duration] of notes) {
          const osc = ctx.createOscillator(),
            amp = ctx.createGain()
          const at = ctx.currentTime + 0.008 + offset / 1000,
            end = at + duration / 1000
          osc.type = wave
          osc.frequency.setValueAtTime(from, at)
          osc.frequency.exponentialRampToValueAtTime(to, end)
          amp.gain.setValueAtTime(0, at)
          amp.gain.linearRampToValueAtTime(wave === 'sine' ? 0.28 : 0.12, at + 0.012)
          amp.gain.exponentialRampToValueAtTime(0.0001, end)
          osc.connect(amp).connect(this.bus!)
          osc.onended = () => {
            osc.disconnect()
            amp.disconnect()
          }
          osc.start(at)
          osc.stop(end + 0.01)
        }
      }
      if (ctx.state === 'running') start()
      else
        void ctx
          .resume()
          .then(start)
          .catch(() => {})
    } catch {
      this.notify('本机暂时不能播放声音板')
    }
  }
  dispose() {
    this.closed = true
    clearTimeout(this.idle)
    this.bufferCache.clear()
    void this.context?.close().catch(() => {})
  }
}
