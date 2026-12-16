import { useEffect, useState } from 'react'
import type { Session } from './session'
import { message } from './files'

type Action = 'add' | 'rotate' | 'remove'
const label = { add: '新增成员', rotate: '重置成员密钥', remove: '移除成员' }

export function MemberSettings({ session }: { session: Session }) {
  const [name, setName] = useState('')
  const [target, setTarget] = useState('')
  const [confirm, ask] = useState<{ action: Action; target: string }>()
  const [busy, setBusy] = useState(false)
  const [credential, setCredential] = useState<{ name: string; key: string }>()
  const [status, setStatus] = useState('')
  const { profile, api } = session
  const limit = profile.roles?.memberLimit ?? 8
  useEffect(() => {
    if (!profile.owner) {
      setCredential(undefined)
      ask(undefined)
    }
  }, [profile.owner])

  async function update() {
    if (busy || !confirm || !profile.owner || credential) return
    setBusy(true)
    setStatus('')
    try {
      const res = await api.request('/api/members', 'POST', {},
        new Blob([JSON.stringify({ ...confirm, confirm: true })], { type: 'application/json' }),
        AbortSignal.timeout(15000))
      if (res.status === 200) {
        const result = await res.json()
        setCredential({ name: confirm.target, key: result.key })
      }
      setStatus('已完成「' + label[confirm.action] + '」')
      setName('')
      setTarget('')
    } catch (e) {
      setStatus(message(e))
    } finally {
      ask(undefined)
      setBusy(false)
    }
  }

  return <details className="roleSettings">
    <summary>成员管理</summary>
    <p>登记成员 {profile.members.length} / {limit}。此上限不代表同时在线或同时直播容量。</p>
    <label>新成员名<input aria-label="新成员名" maxLength={64} value={name} disabled={busy || !!credential} onChange={e => setName(e.target.value)} /></label>
    <button disabled={busy || !!credential || !name.trim() || profile.members.length >= limit} onClick={() => ask({ action: 'add', target: name.trim() })}>新增成员</button>
    <label>现有成员
      <select aria-label="现有成员" disabled={busy || !!credential} value={target} onChange={e => setTarget(e.target.value)}>
        <option value="">请选择</option>
        {profile.members.filter(n => n !== profile.user).map(n => <option key={n} value={n}>{session.memberLabel(n)}</option>)}
      </select>
    </label>
    <button disabled={busy || !!credential || !target} onClick={() => ask({ action: 'rotate', target })}>重置成员密钥</button>
    <button disabled={busy || !!credential || !target || target === profile.roles?.publisher} onClick={() => ask({ action: 'remove', target })}>移除成员</button>
    {confirm && <div className="roleConfirm" role="alert">
      <p>{label[confirm.action]} · {confirm.target}</p>
      {confirm.action !== 'add' && <p>此成员的旧密钥和会话将失效。</p>}
      {confirm.action === 'remove' && <p>保留历史消息和文件；旧成员名不能再注册。发布权限不变。</p>}
      <button disabled={busy} onClick={() => void update()}>确认{label[confirm.action]}</button>
      <button disabled={busy} onClick={() => ask(undefined)}>取消</button>
    </div>}
    {credential && <div className="roleConfirm">
      <p>{credential.name} 的新密钥只在此处显示。请单独发给本人，不要发在小队聊天里。</p>
      <input aria-label="新成员密钥" readOnly value={credential.key} spellCheck={false} onFocus={e => e.currentTarget.select()} />
      <button onClick={() => setCredential(undefined)}>已保存，隐藏密钥</button>
    </div>}
    {status && <p role="status">{status}</p>}
  </details>
}
