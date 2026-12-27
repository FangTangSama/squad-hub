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

// Old cache paths lack an account and origin. Keep the files on disk for
// manual recovery, but never use them as an automatic playback fallback.
export async function hasCachedMedia(key: string): Promise<boolean> {
  if (windows) {
    try {
      return await invoke<boolean>('media_cache_has', { key })
    } catch {
      return false
    }
  }
  if (typeof caches === 'undefined') return false
  try {
    const cache = await caches.open(webCacheName)
    return !!(await cache.match(new Request('/_squadhub_cache/' + encodeURIComponent(key))))
  } catch {
    return false
  }
}

export async function readCachedMedia(
  key: string,
  mime: string,
  expectedSize?: number,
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
  return expectedSize === undefined || primary?.size === expectedSize ? primary : undefined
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
