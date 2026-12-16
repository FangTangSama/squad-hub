import { useEffect, useRef, useState } from 'react'
import { Play, RefreshCw, ZoomIn, X } from 'lucide-react'
import { chooseSink, type API, format, message } from './files'
import { desktop } from './room'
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

export const mediaAccept = '.png,.jpg,.jpeg,.webp,.gif,.mp4,.mov,.m4v,.webm'
const isVideo = (file: File) => /\.(mp4|mov|m4v|webm)$/i.test(file.name)
export function mediaError(file: File) {
  if (!file.size) return '不能发送空文件'
  if (!mediaAccept.split(',').some((ext) => file.name.toLowerCase().endsWith(ext)))
    return '请选择 PNG、JPEG、WebP、GIF、MP4、M4V、MOV 或 WebM'
  const max = isVideo(file) ? 128 : 24
  if (file.size > max * 1024 ** 2) return '这个附件不能超过 ' + max + ' MiB'
  return ''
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
        (isVideo(file) ? (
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
}: {
  api: API
  path: string
  media: Attachment
  resize: () => void
  allowSave?: boolean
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
            onLoadedMetadata={(event) => {
              resize()
              const video = event.currentTarget
              const bounds = video.getBoundingClientRect()
              const pane = video.closest('.timeline')?.getBoundingClientRect()
              if (pane && bounds.top < pane.bottom && bounds.bottom > pane.top)
                ref.current?.scrollIntoView({ block: 'nearest' })
            }}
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
      {allowSave && src && (desktop
        ? <button className="mediaStatus" disabled={saving} onClick={() => void saveLoaded()}>{saving ? '正在保存…' : '下载私聊附件'}</button>
        : <a className="mediaStatus" href={src} download={media.name}>下载私聊附件</a>)}
      {saveError && <small role="status">{saveError}</small>}
      <small title={media.name}>
        {media.name} · {format(media.size)}
      </small>
    </div>
  )
}
