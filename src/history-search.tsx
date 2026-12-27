import { useEffect, useState } from 'react'
import { Search, X } from 'lucide-react'
import type { Session } from './session'
import { message } from './files'

type Results = {
  hits: { id: number; user: string; created: number; preview: string }[]
  next: number
}
export function HistorySearch({
  session,
  path,
  revision,
  locate,
}: {
  session: Session
  path: string
  revision: number
  locate: (id: number) => void
}) {
  const [open, toggle] = useState(false)
  const [text, input] = useState('')
  const [request, run] = useState<{ query: string; before: number }>()
  const [data, result] = useState<Results>()
  const [error, fail] = useState('')
  useEffect(() => {
    result(undefined)
    fail('')
    if (!request) return
    const controller = new AbortController()
    session.api
      .json<Results>(
        path + '/search',
        'POST',
        request,
        AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
      )
      .then((r) => {
        if (!controller.signal.aborted) result(r)
      })
      .catch((e) => {
        if (!controller.signal.aborted) fail(message(e))
      })
    return () => controller.abort()
  }, [session, path, revision, request])
  function close() {
    toggle(false)
    run(undefined)
  }
  return (
    <div className="historySearch">
      {!open ? (
        <button onClick={() => toggle(true)}>
          <Search /> 搜索聊天记录
        </button>
      ) : (
        <>
          <form
            onSubmit={(e) => {
              e.preventDefault()
              if (text.trim()) run({ query: text.trim(), before: 0 })
            }}
          >
            <input
              autoFocus
              aria-label="搜索当前会话"
              placeholder="搜索当前会话的文字"
              maxLength={80}
              value={text}
              onChange={(e) => {
                input(e.target.value)
                run(undefined)
              }}
              onKeyDown={(e) => {
                if (e.key === 'Escape') close()
              }}
            />
            <button disabled={!text.trim()}>搜索</button>
            <button type="button" aria-label="关闭搜索" onClick={close}>
              <X />
            </button>
          </form>
          {error ? <p role="alert">{error}</p> : request && !data ? <p>正在搜索…</p> : null}
          {data && (
            <div className="historyHits" key={request?.before}>
              {!data.hits.length && <p>{data.next ? '这段记录没有匹配项' : '没有更多匹配项'}</p>}
              {data.hits.map((h) => (
                <button
                  key={h.id}
                  onClick={() => {
                    close()
                    locate(h.id)
                  }}
                >
                  <small>
                    {session.memberLabel(h.user)} · {new Date(h.created).toLocaleString()}
                  </small>
                  {h.preview}
                </button>
              ))}
              {!!data.next && (
                <button onClick={() => run({ query: text.trim(), before: data.next })}>搜索更早的记录</button>
              )}
            </div>
          )}
        </>
      )}
    </div>
  )
}
