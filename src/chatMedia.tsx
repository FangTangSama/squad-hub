import { useEffect, useRef, useState } from 'react'
import { Play, RefreshCw, ZoomIn } from 'lucide-react'
import { type API, format, message } from './files'
import { Modal } from './options'

export type Attachment = { name: string; mime: string; size: number }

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

export function Picture({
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
}: {
  api: API
  path: string
  media: Attachment
  resize: () => void
}) {
  const ref = useRef<HTMLDivElement>(null)
  const [blob, setBlob] = useState<Blob>()
  const [attempt, request] = useState(0)
  const [error, fail] = useState('')
  const src = useLocalURL(blob)
  const video = media.mime.startsWith('video/')
  useEffect(() => {
    if (video || attempt) return
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) request(1)
      },
      { rootMargin: '320px' },
    )
    observer.observe(ref.current!)
    return () => observer.disconnect()
  }, [video, attempt])
  useEffect(() => {
    if (!attempt) return
    const controller = new AbortController()
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(600000)])
    api
      .request('/api/channels' + path + '/media', 'GET', {}, undefined, signal)
      .then(async (response) => {
        if (response.headers.get('Content-Type') !== media.mime) throw Error('附件格式不符')
        const file = await response.blob()
        if (file.size !== media.size) throw Error('附件没有下载完整')
        if (!signal.aborted) setBlob(file)
      })
      .catch((e) => {
        if (!controller.signal.aborted) fail(message(e))
      })
    return () => controller.abort()
  }, [api, path, attempt, media.mime, media.size])

  const codecError = () => fail('设备无法播放此视频或文件已损坏')
  return (
    <div className="chatMedia" ref={ref}>
      {error ? (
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
            onLoadedMetadata={resize}
            onError={codecError}
          />
        ) : (
          <Picture src={src} name={media.name} onLoad={resize} onError={() => fail('图片解码失败')} />
        )
      ) : video && !attempt ? (
        <button className="playChatVideo" onClick={() => request(1)}>
          <Play /> 播放视频 · {format(media.size)}
        </button>
      ) : (
        <span className="mediaStatus" role="status">
          正在加载{video ? '视频' : '图片'}…
        </span>
      )}
      <small title={media.name}>
        {media.name} · {format(media.size)}
      </small>
    </div>
  )
}
