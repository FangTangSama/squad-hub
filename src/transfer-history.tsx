import { useRef, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { ArrowDownLeft, ArrowUpRight, CheckCheck, FolderOpen, RotateCw, Trash2 } from 'lucide-react'
import { format } from './files'
import { windows } from './audio'
import './transfer-history.css'

const labels = {
  unknown: '结果未确认',
  confirmed: '对方已接收并校验',
  saved: '已保存并校验',
  unacknowledged: '未收到对方回执',
  stored: '已上传服务器',
  browser: '已交给浏览器下载',
  paused: '已暂停',
  cancelled: '已取消',
  declined: '对方取消或正忙',
  failed: '传输失败',
}
export type Outcome = keyof typeof labels
export type Transfer = {
  name: string
  size: number
  peer: string
  kind: 'send' | 'receive' | 'upload' | 'download'
}
type Entry = Transfer & { id: string; time: number; outcome: Outcome; path?: string }
const limit = 100
function read(key: string): Entry[] {
  try {
    const raw = JSON.parse(localStorage.getItem(key) || '[]')
    if (!Array.isArray(raw)) return []
    return raw
      .filter(
        (e) =>
          e &&
          typeof e.name === 'string' &&
          typeof e.peer === 'string' &&
          typeof e.id === 'string' &&
          Number.isSafeInteger(e.size) &&
          Number.isFinite(e.time) &&
          ['send', 'receive', 'upload', 'download'].includes(e.kind) &&
          Object.hasOwn(labels, e.outcome) &&
          (e.path === undefined || typeof e.path === 'string'),
      )
      .slice(0, limit)
  } catch {
    return []
  }
}

// Write the pending state immediately. A crash must never leave a success receipt.
export function useTransfers(server: string, user: string) {
  const key = 'squadhub.transfers.v1.' + JSON.stringify([server, user])
  const [entries, show] = useState(() => read(key))
  const [volatile, warn] = useState(false)
  const current = useRef(entries)
  const pending = useRef<Entry | undefined>(undefined)
  function commit(rows: Entry[]) {
    current.current = rows.slice(0, limit)
    show(current.current)
    try {
      localStorage.setItem(key, JSON.stringify(current.current))
      warn(false)
    } catch {
      warn(true)
    }
  }
  function put(row: Entry) {
    commit([row, ...current.current.filter((e) => e.id !== row.id)])
  }
  function begin(info: Transfer) {
    const row: Entry = { ...info, id: crypto.randomUUID(), time: Date.now(), outcome: 'unknown' }
    pending.current = row
    put(row)
  }
  function finish(outcome: Outcome, path?: string) {
    const row = pending.current
    if (!row) return
    pending.current = undefined
    put({ ...row, time: Date.now(), outcome, path: outcome === 'saved' ? path : undefined })
  }
  return {
    entries,
    volatile,
    active: pending.current?.id,
    begin,
    finish,
    remove: (id: string) => commit(current.current.filter((e) => e.id !== id)),
  }
}

function timestamp(ms: number) {
  const d = new Date(ms)
  const time = d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })
  return (
    (d.toDateString() === new Date().toDateString() ? '今天' : d.toLocaleDateString('zh-CN')) +
    ' ' +
    time
  )
}

export function TransferHistory({
  log,
  busy,
  members,
  label,
  retry,
  notice,
}: {
  log: ReturnType<typeof useTransfers>
  busy: boolean
  members: string[]
  label: (peer: string) => string
  retry: (entry: Transfer) => void
  notice: (text: string) => void
}) {
  const [expanded, expand] = useState(false)
  const rows = log.entries
  return (
    <section className="receipts" aria-label="传输记录">
      <div className="line">
        <h4>传输记录</h4>
        <small>仅本机 · 最近 {limit} 条</small>
      </div>
      {log.volatile && <p role="alert">本机存储不可用，记录变动可能无法保留</p>}
      {!rows.length && <p className="receiptEmpty">暂无记录，发送和接收结果会显示在这里</p>}
      {rows.slice(0, expanded ? limit : 4).map((e) => {
        const sent = e.kind === 'send' || e.kind === 'upload'
        const active = log.active === e.id
        const success = ['confirmed', 'saved'].includes(e.outcome)
        const Icon = sent ? ArrowUpRight : ArrowDownLeft
        const mode = { send: '直传', receive: '直传', upload: '离线投递', download: '服务器下载' }[
          e.kind
        ]
        return (
          <div key={e.id} className="receipt">
            <Icon aria-hidden />
            <div className="receiptDetail">
              <b title={e.name} dir="auto">
                {e.name}
              </b>
              <small>
                {mode} · {sent ? '发给 ' : e.kind === 'download' && !e.peer ? '自己上传' : '来自 '}
                {e.peer && label(e.peer)} · {format(e.size)} ·{' '}
                <time title={new Date(e.time).toLocaleString()}>{timestamp(e.time)}</time>
              </small>
            </div>
            <span
              className={
                'receiptState ' +
                (active
                  ? ''
                  : success
                    ? 'verified'
                    : e.outcome === 'failed'
                      ? 'bad'
                      : e.outcome === 'stored'
                        ? 'stored'
                        : 'waiting')
              }
            >
              {success && <CheckCheck />}
              {active ? '处理中' : labels[e.outcome]}
            </span>
            <div className="receiptActions">
              {windows && e.path && success && (
                <button
                  title="打开所在文件夹"
                  onClick={() =>
                    void invoke('open_transfer_folder', { path: e.path }).catch(() =>
                      notice('无法打开保存目录，文件可能已移动'),
                    )
                  }
                >
                  <FolderOpen />
                </button>
              )}
              {sent && !active && members.includes(e.peer) && (
                <button
                  title={'重新发送给 ' + label(e.peer)}
                  disabled={busy}
                  onClick={() => retry(e)}
                >
                  <RotateCw />
                </button>
              )}
              {!active && (
                <button title="删除记录，不删除文件" onClick={() => log.remove(e.id)}>
                  <Trash2 />
                </button>
              )}
            </div>
          </div>
        )
      })}
      {rows.length > 4 && (
        <button className="moreFiles" onClick={() => expand(!expanded)}>
          {expanded ? '收起记录' : '查看全部 ' + rows.length + ' 条'}
        </button>
      )}
    </section>
  )
}
