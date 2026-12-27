import { useEffect, useRef, useState } from 'react'
import { FileX2, HardDrive, Play, RefreshCw, ZoomIn, X } from 'lucide-react'
import { chooseSink, type API, format, message, RequestError } from './files'
import { desktop } from './room'
import { Modal } from './options'
import {
  hasCachedMedia,
  legacyMediaCacheKey,
  mediaCacheFileKey,
  mediaPosterKey,
  readCachedMedia,
  writeCachedMedia,
} from './mediaCache'

export type Attachment = {
  name: string
  mime: string
  size: number
  expired?: boolean
  hasPoster?: boolean
  duration?: number
}

function useLocalURL(blob?: Blob) {
  const [source, setSource] = useState<{ blob: Blob; url: string }>()
  useEffect(() => {
    if (!blob) {
      setSource(undefined)
      return
    }
    const url = URL.createObjectURL(blob)
    setSource({ blob, url })
    return () => URL.revokeObjectURL(url)
  }, [blob])
  return source?.blob === blob ? source?.url : undefined
}

export const mediaAccept = '.png,.jpg,.jpeg,.webp,.gif,.mp4,.mov,.m4v,.webm'
export const isVideoFile = (file: File) => /\.(mp4|mov|m4v|webm)$/i.test(file.name)
export function mediaError(file: File) {
  if (!file.size) return '不能发送空文件'
  if (!mediaAccept.split(',').some((ext) => file.name.toLowerCase().endsWith(ext)))
    return '请选择 PNG、JPEG、WebP、GIF、MP4、M4V、MOV 或 WebM'
  const max = isVideoFile(file) ? 128 : 24
  if (file.size > max * 1024 ** 2) return '这个附件不能超过 ' + max + ' MiB'
  return ''
}

export function formatDuration(seconds?: number) {
  if (!seconds || seconds <= 0 || !Number.isFinite(seconds)) return ''
  const total = Math.round(seconds)
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  return h > 0
    ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
    : `${m}:${String(s).padStart(2, '0')}`
}

export async function captureVideoPoster(
  file: File,
  signal: AbortSignal,
): Promise<{ poster?: Blob; duration?: number }> {
  if (!isVideoFile(file)) return {}
  const url = URL.createObjectURL(file)
  const video = document.createElement('video')
  video.muted = true
  video.playsInline = true
  video.preload = 'metadata'
  video.src = url
  let timer: number | undefined
  let abort!: () => void
  const cancelled = new Promise<never>((_, reject) => {
    abort = () => reject(signal.reason)
    signal.addEventListener('abort', abort, { once: true })
  })
  const wait = <T,>(operation: Promise<T>) => Promise.race([operation, cancelled])
  try {
    signal.throwIfAborted()
    await wait(new Promise<void>((resolve, reject) => {
      timer = window.setTimeout(() => reject(new Error('timeout')), 4000)
      const done = (ok: boolean) => {
        clearTimeout(timer)
        video.onloadedmetadata = null
        video.onerror = null
        if (ok) resolve()
        else reject(new Error('metadata'))
      }
      video.onloadedmetadata = () => done(true)
      video.onerror = () => done(false)
    }))
    const duration =
      Number.isFinite(video.duration) && video.duration > 0
        ? Math.min(86400, Math.round(video.duration))
        : undefined
    const targetTime =
      Number.isFinite(video.duration) && video.duration > 0.2
        ? Math.min(0.4, video.duration * 0.1)
        : 0
    if (video.readyState < 2 || targetTime > 0) {
      await wait(new Promise<void>((resolve) => {
        timer = window.setTimeout(resolve, 2500)
        const finish = () => {
          clearTimeout(timer)
          video.onseeked = null
          video.onloadeddata = null
          video.onerror = null
          resolve()
        }
        video.onseeked = finish
        video.onloadeddata = finish
        video.onerror = finish
        try {
          if (targetTime > 0) video.currentTime = targetTime
        } catch {
          finish()
        }
      }))
    }
    if (!video.videoWidth || !video.videoHeight) return { duration }
    const scale = Math.min(1, 640 / video.videoWidth)
    const width = Math.max(2, Math.round(video.videoWidth * scale))
    const height = Math.max(2, Math.round(video.videoHeight * scale))
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const ctx = canvas.getContext('2d')
    if (!ctx) return { duration }
    ctx.drawImage(video, 0, 0, width, height)
    const toBlob = (quality: number) =>
      wait(new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality)))
    let poster = await toBlob(0.82)
    if (poster && poster.size > 200 * 1024) poster = await toBlob(0.64)
    if (poster && poster.size > 240 * 1024) poster = null
    return { poster: poster ?? undefined, duration }
  } catch {
    return {}
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', abort)
    video.onloadedmetadata = video.onloadeddata = video.onseeked = video.onerror = null
    video.pause()
    video.removeAttribute('src')
    video.load()
    URL.revokeObjectURL(url)
  }
}

export function Preview({
  file,
  remove,
  uploading,
  ready,
}: {
  file: File
  remove: () => void
  uploading: boolean
  ready: (file?: File) => void
}) {
  const src = useLocalURL(file)
  const [error, fail] = useState(false)
  const invalid = () => {
    fail(true)
    ready(undefined)
  }
  return (
    <div className="mediaDraft" aria-label="附件预览">
      {src &&
        !error &&
        (isVideoFile(file) ? (
          <video
            src={src}
            controls
            playsInline
            preload="metadata"
            onLoadedMetadata={() => ready(file)}
            onError={invalid}
          />
        ) : (
          <Picture src={src} name={file.name} onLoad={() => ready(file)} onError={invalid} />
        ))}
      <div>
        <b>{file.name}</b>
        <small role="status">
          {error ? '无法预览，请更换文件' : uploading ? '正在发送…' : format(file.size) + ' · 待发送'}
        </small>
      </div>
      <button className="icon" aria-label={uploading ? '取消上传' : '移除附件'} onClick={remove}>
        <X />
      </button>
    </div>
  )
}

function Picture({
  src,
  name,
  onLoad,
  onError,
}: {
  src: string
  name: string
  onLoad?: () => void
  onError: () => void
}) {
  const [large, enlarge] = useState(false)
  return (
    <>
      <button className="chatPicture" title="查看大图" onClick={() => enlarge(true)}>
        <img src={src} alt={name} decoding="async" onLoad={onLoad} onError={onError} />
        <ZoomIn />
      </button>
      {large && (
        <Modal title={name} close={() => enlarge(false)} wide>
          <img className="enlarged" src={src} alt={name} />
        </Modal>
      )}
    </>
  )
}

export function ChatMedia({
  api,
  path,
  media,
  resize,
  allowSave = false,
  cacheFolder,
  messageId,
}: {
  api: API
  path: string
  media: Attachment
  resize: () => void
  allowSave?: boolean
  cacheFolder?: string
  messageId?: number
}) {
  const ref = useRef<HTMLDivElement>(null)
  const [visible, setVisible] = useState(false)
  const [blob, setBlob] = useState<Blob>()
  const [posterBlob, setPosterBlob] = useState<Blob>()
  const [cachedLocally, setCachedLocally] = useState(false)
  const [expired, setExpired] = useState(!!media.expired)
  const [checkedExpired, setCheckedExpired] = useState(!media.expired)
  const [attempt, request] = useState(0)
  const [error, fail] = useState('')
  const src = useLocalURL(blob)
  const posterSrc = useLocalURL(posterBlob)
  const video = media.mime.startsWith('video/')
  const legacyKey = legacyMediaCacheKey(api.base, path, 'media')
  const legacyPosterKey = legacyMediaCacheKey(api.base, path, 'poster')
  const mediaKey =
    cacheFolder && messageId ? mediaCacheFileKey(cacheFolder, messageId, media.name) : legacyKey
  const posterKey = mediaPosterKey(api.base, path)

  useEffect(() => {
    if (media.expired) setExpired(true)
  }, [media.expired])

  useEffect(() => {
    if (visible) return
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) setVisible(true)
      },
      { rootMargin: '320px' },
    )
    observer.observe(ref.current!)
    return () => observer.disconnect()
  }, [visible])

  // Check local cache on visibility for expired items and images.
  useEffect(() => {
    if (!visible) return
    let cancelled = false
    if (!video && !attempt && !blob) {
      void readCachedMedia(mediaKey, media.mime, legacyKey).then((local) => {
        if (cancelled) return
        if (local) {
          setBlob(local)
          setCachedLocally(true)
          setCheckedExpired(true)
          return
        }
        setCheckedExpired(true)
        if (!media.expired) request(1)
      })
      return () => {
        cancelled = true
      }
    }
    if (video) {
      void hasCachedMedia(mediaKey, legacyKey).then((exists) => {
        if (cancelled) return
        if (exists) setCachedLocally(true)
        setCheckedExpired(true)
      })
      if (!posterBlob) {
        void readCachedMedia(posterKey, 'image/jpeg', legacyPosterKey).then((localPoster) => {
          if (cancelled) return
          if (localPoster) {
            setPosterBlob(localPoster)
            return
          }
          if (!media.hasPoster || media.expired) return
          const controller = new AbortController()
          void api
            .request('/api/channels' + path + '/poster', 'GET', {}, undefined, controller.signal)
            .then(async (res) => {
              const p = await res.blob()
              if (!cancelled && p.size > 0) {
                setPosterBlob(p)
                void writeCachedMedia(posterKey, p)
              }
            })
            .catch(() => {})
        })
      }
    }
    return () => {
      cancelled = true
    }
  }, [visible, video, attempt, blob, posterBlob, api, path, mediaKey, posterKey, media.mime, media.expired, media.hasPoster])

  // Load full media (prefer local cache first, then server, saving to local cache after fetch).
  useEffect(() => {
    if (!attempt) return
    const controller = new AbortController()
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(600000)])
    void (async () => {
      try {
        const local = await readCachedMedia(mediaKey, media.mime, legacyKey)
        if (signal.aborted) return
        if (local) {
          setBlob(local)
          setCachedLocally(true)
          return
        }
        if (expired) {
          return
        }
        const response = await api.request('/api/channels' + path + '/media', 'GET', {}, undefined, signal)
        if (response.headers.get('Content-Type') !== media.mime) throw Error('附件格式不符')
        const file = await response.blob()
        if (file.size !== media.size) throw Error('附件没有下载完整')
        if (!signal.aborted) {
          setBlob(file)
          setCachedLocally(true)
          void writeCachedMedia(mediaKey, file)
        }
      } catch (e) {
        if (controller.signal.aborted) return
        if (e instanceof RequestError && e.status === 410) {
          setExpired(true)
          fail('')
        } else {
          fail(message(e))
        }
      }
    })()
    return () => controller.abort()
  }, [api, path, attempt, media.mime, media.size, mediaKey, expired])

  const [saving, setSaving] = useState(false)
  const [saveError, reportSave] = useState('')
  async function saveLoaded() {
    if (!blob || saving) return
    setSaving(true)
    reportSave('')
    try {
      const sink = await chooseSink(media.name)
      try {
        if (sink.size !== 0) throw Error('请选择另一个文件名，以免覆盖已有文件')
        const part = 4 * 1024 * 1024
        for (let pos = 0; pos < blob.size; pos += part) {
          await sink.write(new Uint8Array(await blob.slice(pos, pos + part).arrayBuffer()))
        }
      } finally {
        await sink.close()
      }
    } catch (e) {
      reportSave(message(e))
    } finally {
      setSaving(false)
    }
  }
  const codecError = () => fail('设备无法播放此视频或文件已损坏')
  const durationLabel = formatDuration(media.duration)
  const showExpiredCard = expired && checkedExpired && !src && !cachedLocally

  return (
    <div className="chatMedia" ref={ref}>
      {showExpiredCard ? (
        <div className="chatMediaExpired" role="status">
          <FileX2 />
          <div>
            <b>文件已过期</b>
            <small>超过服务端缓存上限已清理，本机未保存副本</small>
          </div>
        </div>
      ) : error ? (
        <button
          className="mediaStatus"
          onClick={() => {
            setBlob(undefined)
            fail('')
            request(attempt + 1)
          }}
        >
          <RefreshCw />
          {error} · 重试
        </button>
      ) : src ? (
        video ? (
          <video
            controls
            autoPlay
            playsInline
            src={src}
            aria-label={media.name}
            onLoadedMetadata={(event) => {
              resize()
              const el = event.currentTarget
              const bounds = el.getBoundingClientRect()
              const pane = el.closest('.timeline')?.getBoundingClientRect()
              if (pane && bounds.top < pane.bottom && bounds.bottom > pane.top)
                ref.current?.scrollIntoView({ block: 'nearest' })
            }}
            onError={codecError}
          />
        ) : (
          <Picture src={src} name={media.name} onLoad={resize} onError={() => fail('图片解码失败')} />
        )
      ) : video && !attempt ? (
        <button
          className={'playChatVideo' + (posterSrc ? ' hasPoster' : '')}
          onClick={() => request(1)}
        >
          {posterSrc ? (
            <>
              <img src={posterSrc} alt={media.name} onLoad={resize} />
              <span className="videoPlayRing" aria-hidden>
                <Play />
              </span>
              {durationLabel && <span className="videoDuration tabular">{durationLabel}</span>}
            </>
          ) : (
            <>
              <Play /> 播放视频{durationLabel ? ' · ' + durationLabel : ''} · {format(media.size)}
            </>
          )}
        </button>
      ) : (
        <span className="mediaStatus" role="status">
          正在加载{video ? '视频' : '图片'}…
        </span>
      )}
      {allowSave &&
        src &&
        (desktop ? (
          <button className="mediaStatus" disabled={saving} onClick={() => void saveLoaded()}>
            {saving ? '正在保存…' : '下载私聊附件'}
          </button>
        ) : (
          <a className="mediaStatus" href={src} download={media.name}>
            下载私聊附件
          </a>
        ))}
      {saveError && <small role="status">{saveError}</small>}
      <small title={media.name} className="mediaCaption">
        <span>
          {media.name} · {format(media.size)}
        </span>
        {cachedLocally && expired && (
          <span className="mediaLocalBadge" title="服务端原文件已过缓存上限，当前显示本机缓存副本">
            <HardDrive />
            已存于本机
          </span>
        )}
      </small>
    </div>
  )
}
