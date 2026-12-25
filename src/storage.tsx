import { useState } from 'react'
import type { Session } from './session'
import { format, message } from './files'

type Usage = { free: number; total: number; mediaCacheUsed?: number; mediaCacheLimit?: number }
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
      setData(
        await (
          await session.api.request('/api/storage-status', 'GET', {}, undefined, AbortSignal.timeout(8000))
        ).json(),
      )
    } catch (e) {
      setError(message(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <details className="roleSettings">
      <summary>文件存储盘</summary>
      <p>显示服务端存储盘总容量，以及聊天图片、视频与离线文件的滚动缓存占用（文字和声音板不占此配额）。</p>
      <button disabled={busy} onClick={() => void check()}>
        {busy ? '正在读取…' : '查看磁盘用量'}
      </button>
      {data && (
        <>
          <p role="status" className="tabular">
            存储盘已用 {gib(data.total - data.free)} · 可用 {gib(data.free)} / 总计 {gib(data.total)}
          </p>
          {typeof data.mediaCacheUsed === 'number' && typeof data.mediaCacheLimit === 'number' && (
            <p role="status" className="tabular">
              媒体缓存池：已用 {format(data.mediaCacheUsed)} / 上限 {gib(data.mediaCacheLimit)}
            </p>
          )}
        </>
      )}
      {error && <p role="status">{error}</p>}
    </details>
  )
}
