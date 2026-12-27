import { useState } from 'react'
import type { Session } from './session'
import { format, message, RequestError } from './files'

type Summary = { completed: number; bytes: number; pending: number }
const labels = { present: '在盘', missing: '未找到', mismatch: '大小或类型不符', unknown: '未核对' }
type Page = {
  files: { name: string; bytes: number; created: number; state: keyof typeof labels }[]
  summary: Summary | null
  next: string
  storage: boolean
  sizeOrder?: boolean
  order?: '' | 'size'
}

export function OfflineInventory({ session }: { session: Session }) {
  const [page, setPage] = useState<Page>()
  const [summary, setSummary] = useState<Summary>()
  const [trail, setTrail] = useState([''])
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  const [selected, setSelected] = useState<number[]>([])
  const bytes = selected.reduce((sum, i) => sum + (page?.files[i]?.bytes ?? 0), 0)
  async function load(nextTrail: string[], order = page?.order ?? '') {
    if (busy) return
    setBusy(true)
    setError('')
    const before = nextTrail.at(-1)
    try {
      const params = new URLSearchParams()
      if (before) params.set('before', before)
      if (order) params.set('order', order)
      const suffix = params.size ? '?' + params : ''
      const res = await session.api.request(
        '/api/offline-inventory' + suffix,
        'GET',
        {},
        undefined,
        AbortSignal.timeout(8000),
      )
      const result: Page = await res.json()
      if (order && result.order !== order) throw Error('服务端暂不支持按大小排序')
      setSelected([])
      setTrail(nextTrail)
      setPage(result)
      if (result.summary) setSummary(result.summary)
    } catch (e) {
      if (e instanceof RequestError && (e.status === 401 || e.status === 403)) {
        setSelected([])
        setPage(undefined)
        setSummary(undefined)
        setTrail([''])
      }
      setError(
        message(e) +
          (page && !(e instanceof RequestError && [401, 403].includes(e.status))
            ? '。当前显示上次读取结果。'
            : ''),
      )
    } finally {
      setBusy(false)
    }
  }

  return (
    <details className="roleSettings">
      <summary>离线文件清单</summary>
      <p>仅查看已入库的离线文件。登记大小不含聊天附件、未完成上传或系统占用。</p>
      <button disabled={busy} onClick={() => void load([''])}>
        {busy ? '正在读取…' : page ? '刷新离线文件' : '查看离线文件'}
      </button>
      {error && <p role="status">{error}</p>}
      {summary && (
        <p role="status">
          已入库 {summary.completed} 个 · 登记大小 {format(summary.bytes)} · 未完成上传 {summary.pending} 个
        </p>
      )}
      {page && (
        <>
          {page.sizeOrder && (
            <label>
              排列方式
              <select
                aria-label="离线文件排序"
                disabled={busy}
                value={page.order ?? ''}
                onChange={(e) => void load([''], e.target.value === 'size' ? 'size' : '')}
              >
                <option value="">最近登记优先</option>
                <option value="size">最大文件优先</option>
              </select>
            </label>
          )}
          {page.storage && page.files.length > 0 && (
            <p>勾选在盘文件估算占用。翻页或刷新后清空选择，不会删除文件。</p>
          )}
          {selected.length > 0 && (
            <div className="inventoryEstimate">
              <strong role="status">
                本页已选 {selected.length} 个 · {format(bytes)}
              </strong>
              <button disabled={busy} onClick={() => setSelected([])}>
                清空选择
              </button>
            </div>
          )}
          {!page.storage && <p>存储盘不可用，仅显示数据库登记。</p>}
          {page.files.length === 0 && (
            <p>{trail.length === 1 ? '没有已入库的离线文件' : '此页无文件，请返回上一页或刷新'}</p>
          )}
          <ul className="offlineInventory">
            {page.files.map((file, index) => (
              <li key={index}>
                <label>
                  <input
                    type="checkbox"
                    aria-label={'选择 ' + file.name}
                    disabled={busy || !page.storage || file.state !== 'present'}
                    checked={selected.includes(index)}
                    onChange={(e) =>
                      setSelected(
                        e.target.checked ? [...selected, index] : selected.filter((i) => i !== index),
                      )
                    }
                  />
                  <span>
                    <strong>{file.name}</strong>
                    <small>
                      {format(file.bytes)} · {new Date(file.created * 1000).toLocaleString()} ·{' '}
                      {labels[file.state]}
                    </small>
                  </span>
                </label>
              </li>
            ))}
          </ul>
          {(page.next || trail.length > 1) && (
            <div className="line">
              <button disabled={busy || trail.length === 1} onClick={() => void load(trail.slice(0, -1))}>
                上一页
              </button>
              <span>第 {trail.length} 页</span>
              <button disabled={busy || !page.next} onClick={() => void load([...trail, page.next])}>
                下一页
              </button>
            </div>
          )}
        </>
      )}
    </details>
  )
}
