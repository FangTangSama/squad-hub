import { useState } from 'react'
import type { Session } from './session'
import { MemberAvatar } from './member-avatar'
import { message } from './files'

export function ProfileSettings({ session }: { session: Session }) {
  const { profile, api } = session
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  async function avatar(file?: File) {
    if (busy) return
    if (file && (!['image/png', 'image/jpeg'].includes(file.type) || file.size > 1024 * 1024)) {
      setNotice('请选择不超过 1 MiB 的 PNG 或 JPEG 图片')
      return
    }
    setBusy(true)
    try {
      await api.request('/api/profile/avatar', file ? 'POST' : 'DELETE',
        file ? { 'Content-Type': file.type } : {}, file, AbortSignal.timeout(10000))
      setNotice(file ? '头像已保存' : '已恢复默认头像')
    } catch (e) { setNotice(message(e)) }
    finally { setBusy(false) }
  }
  return <details className="roleSettings">
    <summary>个人资料</summary>
    <MemberAvatar session={session} id={profile.user} />
    <label>更换头像
      <input aria-label="更换头像" type="file" accept="image/png,image/jpeg" disabled={busy} onChange={e => {
        const file = e.target.files?.[0]
        e.target.value = ''
        if (file) void avatar(file)
      }} />
    </label>
    <p>PNG 或 JPEG，最多 1 MiB、1024 × 1024。自动居中裁成方形。</p>
    <button type="button" disabled={busy || !session.avatarVersions[profile.user]} onClick={() => void avatar()}>恢复默认头像</button>
    {notice && <p role="status">{notice}</p>}
  </details>
}
