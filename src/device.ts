import { invoke } from '@tauri-apps/api/core'
import { windows } from './audio'

export type Login = { server: string; user: string; key: string }

function normalizeServer(raw?: string | null) {
  const value = raw?.trim()
  if (!value) return ''
  try {
    const u = new URL(value)
    if (
      u.protocol !== 'https:' &&
      !(u.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(u.hostname))
    )
      return ''
    return u.origin
  } catch {
    return ''
  }
}

export const defaultServer = normalizeServer(import.meta.env?.VITE_DEFAULT_SERVER)

type Sealed =
  | { type: 'windows'; bytes: number[] }
  | { type: 'web'; aes: CryptoKey; iv: Uint8Array<ArrayBuffer>; bytes: ArrayBuffer }

// A single record prevents pairing the previous key with a newly entered URL.
function record(action: 'read' | 'delete' | Sealed): Promise<Sealed | undefined> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open('squadhub-device', 1)
    req.onupgradeneeded = () => req.result.createObjectStore('account')
    req.onerror = () => reject(req.error)
    req.onblocked = () => reject(new Error('本地存储正被占用'))
    req.onsuccess = () => {
      const db = req.result
      try {
        const tx = db.transaction('account', action === 'read' ? 'readonly' : 'readwrite')
        const store = tx.objectStore('account')
        const op =
          action === 'read'
            ? store.get('last')
            : action === 'delete'
              ? store.delete('last')
              : store.put(action, 'last')
        tx.oncomplete = () => resolve(action === 'read' ? op.result : undefined)
        tx.onabort = () => reject(tx.error)
      } catch (e) {
        reject(e)
      } finally {
        db.close()
      }
    }
  })
}

export async function saveLogin(login: Login) {
  const data = JSON.stringify(login)
  if (windows) {
    await record({ type: 'windows', bytes: await invoke<number[]>('seal_login', { data }) })
    return
  }
  const aes = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, [
    'encrypt',
    'decrypt',
  ])
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const bytes = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, aes, new TextEncoder().encode(data))
  await record({ type: 'web', aes, iv, bytes })
}

export async function getLogin(): Promise<Login | undefined> {
  const saved = await record('read')
  if (!saved) return undefined
  const data =
    saved.type === 'windows'
      ? await invoke<string>('open_login', { data: saved.bytes })
      : new TextDecoder().decode(
          await crypto.subtle.decrypt({ name: 'AES-GCM', iv: saved.iv }, saved.aes, saved.bytes),
        )
  const login = JSON.parse(data)
  if (
    !login?.server ||
    new URL(login.server).origin !== login.server ||
    typeof login.key !== 'string' ||
    !login.key ||
    typeof login.user !== 'string'
  )
    throw Error('登录信息无效')
  return login
}

export async function forgetLogin() {
  await record('delete')
  preference('server', null)
}

export function preference(name: string, value?: string | null) {
  try {
    if (value === null) localStorage.removeItem(name)
    else if (value !== undefined) localStorage.setItem(name, value)
    return localStorage.getItem(name)
  } catch {
    return null
  }
}
