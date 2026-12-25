import { invoke } from '@tauri-apps/api/core'
import { windows } from './audio'

export type LocalCacheFolder = { name: string; files: number; bytes: number }
export type LocalCacheStats = {
  files: number
  bytes: number
  path: string
  folders: LocalCacheFolder[]
}

const webCacheName = 'squadhub-media-v1'
const maxCacheBytes = 132 * 1024 * 1024

function safeLegacyPart(value: string, maxLen: number) {
  return value
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .replace(/^_+/, '')
    .slice(0, maxLen)
}

function safeSegment(value: string, fallback: string, maxChars = 64) {
  const cleaned = value
    .replace(/[<>:"/\\|?*\x00-\x1f\x7f]/g, '_')
    .replace(/\.\.+/g, '_')
    .replace(/^[\s.]+|[\s.]+$/g, '')
    .slice(0, maxChars)
    .replace(/^[\s.]+|[\s.]+$/g, '')
  if (!cleaned || /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(\.|$)/i.test(cleaned)) {
    return fallback
  }
  return cleaned
}

export function mediaCacheFolder(channel: { name: string; direct?: string }) {
  return channel.direct
    ? safeSegment('私聊 - ' + channel.direct, '私聊', 64)
    : safeSegment('频道 - ' + channel.name, '频道', 64)
}

export function mediaCacheFileKey(
  folder: string,
  messageId: number,
  fileName: string,
) {
  const safeFolder = safeSegment(folder, '频道', 64)
  const safeName = safeSegment(fileName, 'file', 64)
  return `${safeFolder}/${messageId}_${safeName}`
}

export function mediaPosterKey(base: string, path: string) {
  let host = 'hub'
  try {
    host = safeLegacyPart(new URL(base).host, 36) || 'hub'
  } catch {
    host = safeLegacyPart(base, 36) || 'hub'
  }
  const tail = safeLegacyPart(path, 44) || 'item'
  return `_posters/${host}_${tail}.jpg`
}

export function legacyMediaCacheKey(
  base: string,
  path: string,
  kind: 'media' | 'poster' = 'media',
) {
  let host = 'hub'
  try {
    host = safeLegacyPart(new URL(base).host, 48) || 'hub'
  } catch {
    host = safeLegacyPart(base, 48) || 'hub'
  }
  const tail = safeLegacyPart(path, 52) || 'item'
  return `${host}_${tail}_${kind}`.slice(0, 120)
}

export async function hasCachedMedia(key: string, fallbackKey?: string): Promise<boolean> {
  if (windows) {
    try {
      if (await invoke<boolean>('media_cache_has', { key })) return true
      if (fallbackKey && fallbackKey !== key) {
        return await invoke<boolean>('media_cache_has', { key: fallbackKey })
      }
      return false
    } catch {
      return false
    }
  }
  if (typeof caches === 'undefined') return false
  try {
    const cache = await caches.open(webCacheName)
    if (await cache.match(new Request('/_squadhub_cache/' + encodeURIComponent(key)))) return true
    if (fallbackKey && fallbackKey !== key) {
      return !!(await cache.match(new Request('/_squadhub_cache/' + encodeURIComponent(fallbackKey))))
    }
    return false
  } catch {
    return false
  }
}

export async function readCachedMedia(
  key: string,
  mime: string,
  fallbackKey?: string,
): Promise<Blob | undefined> {
  const readOne = async (target: string): Promise<Blob | undefined> => {
    if (windows) {
      try {
        const buf = await invoke<ArrayBuffer>('media_cache_read', { key: target })
        if (buf && buf.byteLength > 0) return new Blob([buf], { type: mime })
      } catch {
        return undefined
      }
      return undefined
    }
    if (typeof caches === 'undefined') return undefined
    try {
      const cache = await caches.open(webCacheName)
      const res = await cache.match(new Request('/_squadhub_cache/' + encodeURIComponent(target)))
      if (!res) return undefined
      const blob = await res.blob()
      return blob.size > 0 ? new Blob([blob], { type: mime || blob.type }) : undefined
    } catch {
      return undefined
    }
  }
  const primary = await readOne(key)
  if (primary) return primary
  if (fallbackKey && fallbackKey !== key) return readOne(fallbackKey)
  return undefined
}

export async function writeCachedMedia(key: string, blob: Blob): Promise<void> {
  if (!blob.size || blob.size > maxCacheBytes) return
  if (windows) {
    try {
      const bytes = new Uint8Array(await blob.arrayBuffer())
      await invoke('media_cache_write', bytes, {
        headers: { 'x-cache-key': encodeURIComponent(key) },
      })
    } catch {
      // Local caching is best-effort and must never break playback.
    }
    return
  }
  if (typeof caches === 'undefined') return
  try {
    const cache = await caches.open(webCacheName)
    await cache.put(
      new Request('/_squadhub_cache/' + encodeURIComponent(key)),
      new Response(blob, {
        headers: {
          'Content-Type': blob.type || 'application/octet-stream',
          'Content-Length': String(blob.size),
        },
      }),
    )
  } catch {
    // Ignore browser quota or private-mode cache errors.
  }
}

export async function localCacheStats(): Promise<LocalCacheStats> {
  if (windows) {
    return invoke<LocalCacheStats>('media_cache_stats')
  }
  return { files: 0, bytes: 0, path: '', folders: [] }
}

export async function clearLocalCache(): Promise<number> {
  if (windows) {
    return invoke<number>('media_cache_clear')
  }
  if (typeof caches !== 'undefined') {
    await caches.delete(webCacheName).catch(() => {})
  }
  return 0
}

export async function openLocalCacheDir(folder?: string): Promise<void> {
  if (windows) {
    await invoke('media_cache_open', folder ? { folder } : {})
  }
}
