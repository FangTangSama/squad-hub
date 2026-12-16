import { useState } from 'react'
import type { Session } from './session'
import { MemberAvatar } from './member-avatar'
import { message } from './files'

export function ProfileSettings({ session }: { session: Session }) {
  const { profile, api } = session
  const currentNickname = Object.hasOwn(session.nicknames, profile.user) ? session.nicknames[profile.user] : ''
  const [nickname, setNickname] = useState(currentNickname)
  const [savingName, saveName] = useState(false)
  const [nameNotice, nameResult] = useState('')
  async function updateNickname() {
    if (savingName) return
    const name = nickname.trim()
    saveName(true)
    nameResult('')
    try {
      await api.request('/api/profile/nickname', 'POST', {},
        new Blob([JSON.stringify({ name })], { type: 'application/json' }), AbortSignal.timeout(8000))
      setNickname(name)
      nameResult(name ? '昵称已保存' : '已清除昵称')
    } catch (e) { nameResult(message(e)) }
    finally { saveName(false) }
  }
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
    {profile.roles?.nicknameEditing && <>
      <label>显示昵称<input aria-label="显示昵称" value={nickname} disabled={savingName}
        onChange={e => setNickname(e.target.value)} /></label>
      <p>最多 24 个字符。账号名仍用于登录、授权和 @ 提及，同名昵称按账号区分。</p>
      <button type="button" disabled={savingName || nickname.trim() === currentNickname || Array.from(nickname.trim()).length > 24}
        onClick={() => void updateNickname()}>保存昵称</button>
      {nameNotice && <p role="status">{nameNotice}</p>}
    </>}
  </details>
}
