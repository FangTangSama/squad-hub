import { useState } from 'react'
import type { Session } from './session'
import { message } from './files'

type Usage = { free: number; total: number }
const gib = (n: number) => (n / 1024 ** 3).toLocaleString('zh-CN', { maximumFractionDigits: 2 }) + ' GiB'

export function StorageStatus({ session }: { session: Session }) {
  const [data, setData] = useState<Usage>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  async function check() {
    if (busy) return
    setBusy(true)
    setError('')
    setData(undefined)
    try {
      setData(await (await session.api.request('/api/storage-status', 'GET', {}, undefined, AbortSignal.timeout(8000))).json())
    } catch (e) {
      setError(message(e))
    } finally {
      setBusy(false)
    }
  }
  return <details className="roleSettings">
    <summary>文件存储盘</summary>
    <p>此处显示存放队伍文件的整个磁盘，不是小队文件的单独用量。</p>
    <button disabled={busy} onClick={() => void check()}>{busy ? '正在读取…' : '查看磁盘用量'}</button>
    {data && <p role="status">已用 {gib(data.total - data.free)} · 可用 {gib(data.free)} / 总计 {gib(data.total)}</p>}
    {error && <p role="status">{error}</p>}
  </details>
}
