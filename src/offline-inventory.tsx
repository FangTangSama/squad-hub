import { useState } from 'react'
import type { Session } from './session'
import { format, message } from './files'

type Summary = { completed: number; bytes: number; pending: number }
const labels = { present: '在盘', missing: '未找到', mismatch: '大小或类型不符', unknown: '未核对' }
type Page = {
  files: { name: string; bytes: number; created: number; state: keyof typeof labels }[]
  summary: Summary | null
  next: string
  storage: boolean
}

export function OfflineInventory({ session }: { session: Session }) {
  const [page, setPage] = useState<Page>()
  const [summary, setSummary] = useState<Summary>()
  const [trail, setTrail] = useState([''])
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  async function load(nextTrail: string[]) {
    if (busy) return
    setBusy(true)
    setError('')
    const before = nextTrail.at(-1)
    try {
      const suffix = before ? '?before=' + encodeURIComponent(before) : ''
      const res = await session.api.request('/api/offline-inventory' + suffix, 'GET', {}, undefined, AbortSignal.timeout(8000))
      const result: Page = await res.json()
      setTrail(nextTrail)
      setPage(result)
      if (result.summary) setSummary(result.summary)
    } catch (e) {
      setError(message(e))
    } finally {
      setBusy(false)
    }
  }

  return <details className="roleSettings">
    <summary>离线文件清单</summary>
    <p>仅查看已入库的离线文件。登记大小不含聊天附件、未完成上传或系统占用。</p>
    <button disabled={busy} onClick={() => void load([''])}>{busy ? '正在读取…' : page ? '刷新离线文件' : '查看离线文件'}</button>
    {error && <p role="status">{error}</p>}
    {summary && <p role="status">已入库 {summary.completed} 个 · 登记大小 {format(summary.bytes)} · 未完成上传 {summary.pending} 个</p>}
    {page && <>
      {!page.storage && <p>存储盘不可用，仅显示数据库登记。</p>}
      {page.files.length === 0 && <p>{trail.length === 1 ? '没有已入库的离线文件' : '此页无文件，请返回上一页或刷新'}</p>}
      <ul className="offlineInventory">
        {page.files.map((file, index) => <li key={index}>
          <strong>{file.name}</strong>
          <small>{format(file.bytes)} · {new Date(file.created * 1000).toLocaleString()} · {labels[file.state]}</small>
        </li>)}
      </ul>
      {(page.next || trail.length > 1) && <div className="line">
        <button disabled={busy || trail.length === 1} onClick={() => void load(trail.slice(0, -1))}>上一页</button>
        <span>第 {trail.length} 页</span>
        <button disabled={busy || !page.next} onClick={() => void load([...trail, page.next])}>下一页</button>
      </div>}
    </>}
  </details>
}
