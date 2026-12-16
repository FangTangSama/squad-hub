import { useState } from 'react'
import type { Session } from './session'
import { message } from './files'

type Action = 'bind' | 'transfer' | 'grant' | 'revoke' | 'grantMove' | 'revokeMove'
const labels = { bind: '绑定发布者并交接房主', transfer: '转让房主', grant: '任命管理员', revoke: '撤销管理员', grantMove: '只授予移动成员', revokeMove: '撤销移动成员权限' }

export function RoleSettings({ session, member }: { session: Session; member?: string }) {
  const { profile, api } = session
  const roles = profile.roles!
  const [target, select] = useState(member ?? '')
  const [code, setCode] = useState('')
  const [confirm, setConfirm] = useState<Action>()
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState('')
  const admin = roles.admins?.includes(target)
  const mover = roles.movers?.includes(target)
  const other = target && target !== profile.user
  const valid = /^SH1-[a-f0-9]{64}$/.test(code)
  async function submit(action: Action) {
    if (busy || !profile.owner || !target || (action === 'bind' && !valid)) return
    setBusy(true)
    try {
      const data = { action, target, confirm: true, code: action === 'bind' ? code : '' }
      await api.request('/api/roles', 'POST', {}, new Blob([JSON.stringify(data)], { type: 'application/json' }),
        AbortSignal.timeout(15000))
      setStatus('已完成「' + labels[action] + '」')
      if (!member) select('')
      setCode('')
    } catch (e) {
      setStatus(message(e))
    } finally {
      setConfirm(undefined)
      setBusy(false)
    }
  }
  return (
    <details className="roleSettings">
      <summary>{member ? '管理成员权限 · ' + member : '小队权限 · ' + (profile.owner ? '房主' : roles.admin ? '管理员' : roles.canMove ? '可移动成员' : '成员')}</summary>
      <p>房主 <b>{roles.owner || '未指定'}</b>　发布者 <b>{roles.publisher || '未绑定'}</b></p>
      {profile.owner && <>
        <p>管理员可管理能访问的频道和消息，不能转让房主或上传更新。</p>
        {!member && <label>选择成员
          <select aria-label="权限成员" disabled={busy} value={target} onChange={e => {
            select(e.target.value); setCode(''); setConfirm(undefined); setStatus('')
          }}>
            <option value="">请选择</option>
            {profile.members.map(n => <option key={n} value={n}>{session.memberLabel(n)}{n === profile.user ? '（我）' : roles.admins?.includes(n) ? '（管理员）' : roles.movers?.includes(n) ? '（可移动成员）' : ''}</option>)}
          </select>
        </label>}
        {target && !confirm && <>
          {other && <button type="button" onClick={() => setConfirm(admin ? 'revoke' : 'grant')}>{admin ? labels.revoke : labels.grant}</button>}
          {other && !admin && roles.canMove && <button type="button" onClick={() => setConfirm(mover ? 'revokeMove' : 'grantMove')}>
            {mover ? labels.revokeMove : labels.grantMove}
          </button>}
          {!member && (roles.publisher ? other && <button type="button" onClick={() => setConfirm('transfer')}>{labels.transfer}</button> : <>
            <p>首次交接请向可信发布者核对完整 SH1 校验码。不要填入登录密钥或签名私钥。</p>
            <input aria-label="发布校验码" autoComplete="off" spellCheck={false} placeholder="SH1-…" value={code}
              onChange={e => setCode(e.target.value.trim())} />
            <button type="button" disabled={!valid} onClick={() => setConfirm('bind')}>{labels.bind}</button>
          </>)}
        </>}
        {confirm && <div className="roleConfirm" role="alert">
          <b>{labels[confirm]} · {target}</b>
          {confirm === 'bind' && <>
            <p>校验码对应的凭据将能向这台 Mac 发布并运行程序。应用内不能更换发布者。请与本人核对。</p>
            <code>{code}</code>
          </>}
          {confirm === 'transfer' && <p>发布者仍为 {roles.publisher}，本次只交接房主。</p>}
          {other && (confirm === 'bind' || confirm === 'transfer') && <p>你将立即失去房主权限。新房主可访问全部私密频道，部分语音房需要重新加入。</p>}
          <button type="button" disabled={busy} onClick={() => void submit(confirm)}>确认{labels[confirm]}</button>
          <button type="button" disabled={busy} onClick={() => setConfirm(undefined)}>取消</button>
        </div>}
      </>}
      {status && <p role="status">{status}</p>}
    </details>
  )
}
