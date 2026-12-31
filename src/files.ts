import { createSHA256 } from 'hash-wasm'
import { save } from '@tauri-apps/plugin-dialog'
import { open, SeekMode } from '@tauri-apps/plugin-fs'
import { desktop } from './room'

export type Stored = {
  ID: string
  Sender: string
  Recipient: string
  Name: string
  Size: number
  Created: number
  SHA: string
}
export type Profile = {
  boot?: string
  serverVersion?: string
  minClient?: string
  user: string
  members: string[]
  token: string
  busToken: string
  owner: boolean
  roles?: { owner: string; publisher: string; admin: boolean; admins?: string[] | null; movers?: string[] | null; canMove?: boolean; direct?: boolean; gameStatus?: boolean; profileEditing?: boolean; nicknameEditing?: boolean; videoProtection?: boolean; manageMembers?: boolean; memberLimit?: number; storageStatus?: boolean; offlineInventory?: boolean }
  storage: boolean
}
export type Maintenance = {
  boot: string
  current: string
  pending: string
  now: number
  deadline?: number
  installAt?: number
  applying?: boolean
}
export type Status = (label: string, n: number, total: number) => void
const step = 4 * 1024 * 1024
export function pause(ms: number, signal?: AbortSignal) {
  return new Promise<void>((resolve) => {
    const finish = () => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', finish)
      resolve()
    }
    const timer = window.setTimeout(finish, ms)
    if (signal?.aborted) finish()
    else signal?.addEventListener('abort', finish, { once: true })
  })
}
export const format = (n: number) => {
  if (!n) return '0 B'
  const unit = Math.min(4, Math.floor(Math.log(n) / Math.log(1024)))
  return (n / 1024 ** unit).toFixed(unit ? 1 : 0) + ' ' + ['B', 'KiB', 'MiB', 'GiB', 'TiB'][unit]
}
export const message = (e: unknown) => (e instanceof Error ? e.message : String(e))
const meta = (v: string) => btoa(String.fromCharCode(...new TextEncoder().encode(v)))
export async function digest(f: Blob, status: Status, signal?: AbortSignal) {
  const h = await createSHA256()
  for (let n = 0; n < f.size; n += step) {
    signal?.throwIfAborted()
    h.update(new Uint8Array(await f.slice(n, n + step).arrayBuffer()))
    status('校验文件', Math.min(n + step, f.size), f.size)
  }
  return h.digest('hex')
}

export class RequestError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message)
  }
}

const retryable = [408, 502, 503, 504]
const networkSignal = (signal: AbortSignal, ms: number) =>
  AbortSignal.any([signal, AbortSignal.timeout(ms)])

// Only retry network operations. Disk writes, digest updates and permission
// failures must never be repeated by the recovery loop.
async function retryTransfer<T>(
  signal: AbortSignal,
  onRetry: (label: string) => void,
  request: (attempt: number) => Promise<T>,
): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    signal.throwIfAborted()
    try {
      return await request(attempt)
    } catch (error) {
      signal.throwIfAborted()
      const transient = error instanceof RequestError
        ? retryable.includes(error.status) || error.status === 409
        : error instanceof TypeError || (error instanceof DOMException && error.name === 'TimeoutError')
      if (!transient) throw error
      if (attempt >= 3) throw Error('传输中断，重选同一文件可续传')
      onRetry('连接中断，正在重试 ' + (attempt + 1) + '/3')
      await pause(750 * 2 ** attempt, signal)
    }
  }
}

function uploadOffset(response: Response, size: number) {
  const value = response.headers.get('Upload-Offset')
  const offset = Number(value)
  if (!value || !/^\d+$/.test(value) || !Number.isSafeInteger(offset) || offset > size)
    throw Error('服务器进度无效')
  return offset
}

export class API {
  base: string
  constructor(
    url: string,
    private key: string,
  ) {
    const u = new URL(url)
    if (
      u.protocol !== 'https:' &&
      !(u.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(u.hostname))
    )
      throw Error('请使用小队的 HTTPS 地址')
    this.base = u.origin
  }
  async request(
    path: string,
    method = 'GET',
    headers: Record<string, string> = {},
    body?: Blob | FormData,
    signal?: AbortSignal,
  ) {
    if (!path.startsWith('/api/')) throw Error('接口地址无效')
    const r = await fetch(this.base + path, {
      method,
      headers: { Authorization: 'Bearer ' + this.key, ...headers },
      body,
      redirect: 'error',
      signal,
    })
    if (!r.ok) throw new RequestError(r.status, (await r.text()).slice(0, 160) || '请求失败 ' + r.status)
    return r
  }
  async join(cancel?: AbortSignal): Promise<Profile> {
    const timeout = AbortSignal.timeout(15000)
    const signal = cancel ? AbortSignal.any([cancel, timeout]) : timeout
    return (await this.request('/api/join', 'POST', {}, undefined, signal)).json()
  }
  async maintenance(signal: AbortSignal): Promise<Maintenance> {
    return (await this.request('/api/maintenance', 'GET', {}, undefined, signal)).json()
  }
  async json<T>(path: string, method = 'GET', data?: unknown, signal?: AbortSignal): Promise<T> {
    const body =
      data === undefined ? undefined : new Blob([JSON.stringify(data)], { type: 'application/json' })
    const res = await this.request(
      '/api/channels' + path,
      method,
      {},
      body,
      signal ?? AbortSignal.timeout(15000),
    )
    return res.status === 204 ? (undefined as T) : res.json()
  }
  async list(signal: AbortSignal): Promise<{ files: Stored[]; storage: boolean }> {
    return (await this.request('/api/files', 'GET', {}, undefined, networkSignal(signal, 12000))).json()
  }
  async link(id: string, signal?: AbortSignal) {
    const timeout = signal ? networkSignal(signal, 15000) : AbortSignal.timeout(15000)
    const t = await (await this.request('/api/files/' + id + '/ticket', 'POST', {}, undefined, timeout)).json()
    if (!t.path?.startsWith('/media/')) throw Error('链接无效')
    return this.base + t.path
  }
  async upload(f: File, to: string, status: Status, signal: AbortSignal, isOnline: () => boolean) {
    const hash = await digest(f, status, signal)
    if (isOnline()) throw Error('对方已上线，请重新选择文件进行直传')
    const tus = { 'Tus-Resumable': '1.0.0' }
    const res = await this.request(
      '/api/files',
      'POST',
      {
        ...tus,
        'Upload-Length': String(f.size),
        'Upload-Metadata': 'filename ' + meta(f.name) + ',recipient ' + meta(to) + ',sha256 ' + meta(hash),
      },
      undefined,
      networkSignal(signal, 60000),
    )
    const path = res.headers.get('Location')
    if (!path?.startsWith('/api/files/')) throw Error('离线投递地址无效')
    const queryOffset = async () => {
      const head = await this.request(path, 'HEAD', tus, undefined, networkSignal(signal, 60000))
      if (head.headers.get('Upload-Length') !== String(f.size)) throw Error('服务器文件大小不一致')
      return uploadOffset(head, f.size)
    }
    let pos = 0
    const recovering = (label: string) => status(label, pos, f.size)
    pos = await retryTransfer(signal, recovering, queryOffset)
    status('离线投递', pos, f.size)
    while (pos < f.size) {
      pos = await retryTransfer(signal, recovering, async attempt => {
        if (attempt) {
          // A lost PATCH receipt may mean some or all of the chunk is on disk.
          const saved = await queryOffset()
          if (saved < pos) throw Error('服务器进度已回退，请重选同一文件续传')
          if (saved === f.size) return saved
          pos = saved
          status('离线投递', pos, f.size)
        }
        const slice = f.slice(pos, pos + step)
        const r = await this.request(
          path,
          'PATCH',
          { ...tus, 'Upload-Offset': String(pos), 'Content-Type': 'application/offset+octet-stream' },
          slice,
          networkSignal(signal, 600000),
        )
        const saved = uploadOffset(r, f.size)
        if (saved !== pos + slice.size) throw Error('服务器进度不一致，请重选文件续传')
        return saved
      })
      status('离线投递', pos, f.size)
    }
  }
}

// Resume into a user-selected file only after comparing its prefix with the source.
export type Sink = {
  path?: string
  size: number
  read: (offset: number, length: number) => Promise<Uint8Array>
  write: (bytes: Uint8Array) => Promise<void>
  close: () => Promise<void>
}
export async function chooseSink(name: string): Promise<Sink> {
  const safe =
    name
      .replace(/[\\/:*?"<>|\x00-\x1f]/g, '_')
      .replace(/^\.+/, '')
      .slice(0, 180) || 'download'
  if (desktop) {
    const path = await save({ defaultPath: safe, title: '保存文件，选择同名未完成文件可续传' })
    if (!path) throw Error('已取消接收')
    const handle = await open(path, { read: true, write: true, create: true })
    const size = (await handle.stat()).size
    let pos = size
    return {
      size, path,
      async read(offset, length) {
        await handle.seek(offset, SeekMode.Start)
        const buf = new Uint8Array(length)
        for (let n = 0; n < length;) {
          const count = await handle.read(buf.subarray(n))
          if (!count) throw Error('无法读取已有文件')
          n += count
        }
        return buf
      },
      async write(buf) {
        await handle.seek(pos, SeekMode.Start)
        for (let n = 0; n < buf.length;) {
          const count = await handle.write(buf.subarray(n))
          if (!count) throw Error('磁盘无法写入')
          pos += count
          n += count
        }
      },
      close: () => handle.close(),
    }
  }
  type Picker = Window & {
    showSaveFilePicker?: (o: { suggestedName: string }) => Promise<FileSystemFileHandle>
  }
  const picker = (window as Picker).showSaveFilePicker
  if (!picker) throw Error('当前浏览器无法直接写盘，请使用桌面客户端或 Chrome、Edge')
  const handle = await picker.call(window, { suggestedName: safe })
  const existing = await handle.getFile()
  let writer: FileSystemWritableFileStream | undefined
  return {
    size: existing.size,
    async read(o, n) {
      return new Uint8Array(await existing.slice(o, o + n).arrayBuffer())
    },
    async write(data) {
      if (!writer) {
        writer = await handle.createWritable({ keepExistingData: true })
        await writer.seek(existing.size)
      }
      await writer.write(data as Uint8Array<ArrayBuffer>)
    },
    async close() {
      await writer?.close()
    },
  }
}
export async function hashPrefix(s: Sink, signal: AbortSignal) {
  const h = await createSHA256()
  for (let n = 0; n < s.size; n += step) {
    signal.throwIfAborted()
    h.update(await s.read(n, Math.min(step, s.size - n)))
  }
  return h
}
export async function download(api: API, f: Stored, status: Status, signal: AbortSignal, begin: () => Promise<void>) {
  if (!desktop && !('showSaveFilePicker' in window)) {
    const a = document.createElement('a')
    a.href = (await api.link(f.ID, signal)) + '&download=1'
    a.click()
    return { browser: true }
  }
  const sink = await chooseSink(f.Name)
  try {
    await begin()
    signal.throwIfAborted()
    if (sink.size > f.Size) throw Error('请选择一个空文件或未下载完的同一文件')
    const h = await hashPrefix(sink, signal)
    let pos = sink.size
    if (pos > 0) {
      const check = await api.request(
        '/api/files/' + f.ID + '/prefix?bytes=' + pos,
        'POST',
        {},
        undefined,
        signal,
      )
      const state = h.save()
      if ((await check.json()).sha !== h.digest('hex')) throw Error('已有文件内容不同，请另存为')
      h.load(state)
    }
    const recovering = (label: string) => status(label, pos, f.Size)
    const ticket = () => api.link(f.ID, signal)
    let url = await retryTransfer(signal, recovering, ticket)
    let refreshed = false
    while (pos < f.Size) {
      const end = Math.min(pos + step, f.Size)
      const data = await retryTransfer(signal, recovering, async () => {
        const range = pos + '-' + (end - 1)
        const r = await fetch(url, {
          headers: { Range: 'bytes=' + range },
          signal: networkSignal(signal, 600000),
          redirect: 'error',
        })
        if (r.status === 403 && !refreshed) {
          await r.body?.cancel()
          url = await ticket()
          refreshed = true
          return
        }
        if (r.status !== 206 || r.headers.get('Content-Range') !== 'bytes ' + range + '/' + f.Size) {
          await r.body?.cancel()
          throw new RequestError(r.status, '下载中断，重新选择同一文件可续传')
        }
        const bytes = new Uint8Array(await r.arrayBuffer())
        if (bytes.length !== end - pos) throw Error('下载长度异常')
        return bytes
      })
      if (!data) continue
      signal.throwIfAborted()
      h.update(data)
      await sink.write(data)
      refreshed = false
      pos = end
      status('下载中', pos, f.Size)
    }
    if (h.digest('hex') !== f.SHA) throw Error('校验不一致，请换新文件名重试')
    return { browser: false, path: sink.path }
  } finally {
    await sink.close()
  }
}
