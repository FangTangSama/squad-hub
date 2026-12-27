import { useEffect, useMemo, useReducer, useState } from 'react'
import { ArrowDownToLine, Cloud, CloudOff, File, FolderOpen, Play, Search, X } from 'lucide-react'
import type { Session } from './session'
import { format, type Stored } from './files'

export function useFileList(session: Session, visible: boolean) {
  const [revision, reload] = useReducer((n: number) => n + 1, 0)
  const [files, setFiles] = useState<Stored[]>()
  const [storage, setStorage] = useState(session.profile.storage)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const active = visible && !session.saving

  useEffect(() => {
    if (!active) return
    const controller = new AbortController()
    let timer: number | undefined
    async function refresh() {
      setLoading(true)
      try {
        const result = await session.api.list(controller.signal)
        if (controller.signal.aborted || session.closed) return
        setFiles(result.files)
        setStorage(result.storage)
        setError('')
      } catch {
        if (!controller.signal.aborted && !session.closed) setError('文件列表刷新失败')
      } finally {
        if (!controller.signal.aborted && !session.closed) {
          setLoading(false)
          timer = window.setTimeout(refresh, 15000)
        }
      }
    }
    void refresh()
    return () => {
      controller.abort()
      clearTimeout(timer)
    }
  }, [active, session, revision])

  return { files, storage, error, loading: loading && active, reload }
}

const directions = ['全部', '我收到的', '我发出的'] as const
const pageSize = 40

export function FileInbox({
  session,
  list,
  busy,
  play,
  save,
}: {
  session: Session
  list: ReturnType<typeof useFileList>
  busy: boolean
  play: (file: Stored) => void
  save: (file: Stored) => void
}) {
  const { files, storage, error, loading, reload } = list
  const [query, search] = useState('')
  const [direction, filter] = useState<(typeof directions)[number]>('全部')
  const [limit, show] = useState(pageSize)
  const { user } = session.profile
  const names = session.nicknames
  const matches = useMemo(() => {
    const term = query.trim().toLowerCase()
    return (files ?? []).filter((f) => {
      if (direction === '我收到的' && f.Recipient !== user) return false
      if (direction === '我发出的' && f.Sender !== user) return false
      if (!term) return true
      return [f.Name, f.Sender, f.Recipient, names[f.Sender], names[f.Recipient]].some(
        (value) => typeof value === 'string' && value.toLowerCase().includes(term),
      )
    })
  }, [files, query, direction, user, names])
  function reset() {
    search('')
    filter('全部')
    show(pageSize)
  }
  return (
    <>
      <div className="line">
        <h4>服务器文件</h4>
        <small>
          {error ? (
            '状态未知'
          ) : storage ? (
            <>
              <Cloud /> 存储在线
            </>
          ) : (
            <>
              <CloudOff /> 存储盘未连接
            </>
          )}
        </small>
      </div>
      {error && (
        <div className="fileAlert" role="status">
          {error}
          {files && '，当前显示上次结果'}
          <button disabled={loading} onClick={reload}>
            {loading ? '正在刷新…' : '重试刷新'}
          </button>
        </div>
      )}
      {!files && !error && <p role="status">{session.saving ? '游戏模式已暂停刷新' : '正在读取文件…'}</p>}
      {files?.length === 0 && !error && (
        <div className="emptyFiles">
          <FolderOpen />
          <p>还没有离线文件</p>
          <small>在线直传的文件只保存在接收设备。</small>
        </div>
      )}
      {!!files?.length && (
        <>
          <div className="fileTools">
            <label className="fileQuery">
              <Search />
              <input
                type="search"
                aria-label="搜索文件或成员"
                placeholder="搜索文件名、成员或昵称"
                value={query}
                onChange={(e) => {
                  search(e.target.value)
                  show(pageSize)
                }}
              />
            </label>
            <div role="group" aria-label="按收发筛选">
              {directions.map((item) => (
                <button
                  key={item}
                  aria-pressed={direction === item}
                  onClick={() => {
                    filter(item)
                    show(pageSize)
                  }}
                >
                  {item}
                </button>
              ))}
            </div>
          </div>
          <div className="fileCount" role="status">
            {matches.length === files.length
              ? '共 ' + files.length + ' 个文件'
              : '匹配 ' + matches.length + ' 个，共 ' + files.length + ' 个文件'}
            {(query || direction !== '全部') && (
              <button onClick={reset}>
                <X />
                清除筛选
              </button>
            )}
          </div>
          {!matches.length && (
            <div className="emptyFiles">
              <Search />
              <p>没有匹配的文件</p>
            </div>
          )}
        </>
      )}
      {matches.slice(0, limit).map((f) => (
        <div key={f.ID} className="file">
          <File />
          <div>
            <b title={f.Name}>{f.Name}</b>
            <small>
              {format(f.Size)} · {f.Sender} → {f.Recipient} ·{' '}
              {new Date(f.Created * 1000).toLocaleDateString()}
            </small>
          </div>
          {/\.(mp4|webm|mov|m4v)$/i.test(f.Name) && (
            <button title="播放" aria-label={'播放 ' + f.Name} disabled={!storage} onClick={() => play(f)}>
              <Play />
            </button>
          )}
          <button
            title="下载"
            aria-label={'下载 ' + f.Name}
            disabled={busy || !storage}
            onClick={() => save(f)}
          >
            <ArrowDownToLine />
          </button>
        </div>
      ))}
      {matches.length > limit && (
        <button className="moreFiles" onClick={() => show(limit + pageSize)}>
          显示更多文件（剩余 {matches.length - limit} 个）
        </button>
      )}
    </>
  )
}
