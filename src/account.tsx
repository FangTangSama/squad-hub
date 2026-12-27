import { useEffect, useRef, useState, type ReactNode, type FormEvent } from 'react'
import { ArrowRight, Eye, EyeOff, KeyRound, Link2, LoaderCircle, MicOff, X, Check } from 'lucide-react'
import { desktop } from './room'
import { Session } from './session'
export type { Session } from './session'
import { API, message, RequestError } from './files'
import { saveLogin, getLogin, forgetLogin, type Login } from './device'
import { chimes } from './cues'
import { Avatar, Mark, World } from './art'
import { ClientUpdate, UpdateContext, useWindowsUpdate } from './updates'

export type HubProps = {
  session: Session
  leave: () => void
  forget: () => Promise<void>
  notice: (s: string) => void
}

function retryDelay(signal: AbortSignal) {
  return new Promise<void>((resolve) => {
    const finish = () => {
      clearTimeout(timer)
      signal.removeEventListener('abort', finish)
      resolve()
    }
    const timer = window.setTimeout(finish, 1300)
    if (signal.aborted) finish()
    else signal.addEventListener('abort', finish, { once: true })
  })
}

function SignIn({
  saved,
  connecting,
  busy,
  error,
  enter,
  forget,
}: {
  saved?: Login
  connecting?: AbortController
  busy: boolean
  error: string
  enter: (url: string, key: string, remember: boolean) => Promise<void>
  forget: () => Promise<void>
}) {
  const initialServer = desktop || location.port === '5173' ? '' : location.origin
  const [server, setServer] = useState(initialServer)
  const [secret, setSecret] = useState(''),
    [reveal, setReveal] = useState(false)
  const [remember, setRemember] = useState(true)
  const [other, setOther] = useState(false)
  const quick = saved && !other
  function submit(e: FormEvent) {
    e.preventDefault()
    if (busy) return
    chimes.unlock()
    if (quick) void enter(saved.server, saved.key, true)
    else void enter(server.trim(), secret.trim(), remember)
  }
  return (
    <main className="login">
      <World />
      <div className="wordmark">
        <Mark />
        SquadHub
      </div>
      <div className="authShell">
        <aside className="authShowcase" aria-hidden>
          <div className="showRoom">
            {[1, 0, 2, 3, 4, 5].map((i, n) => (
              <span key={i} className={'showTile' + (n === 1 ? ' talking' : '')}>
                <Avatar index={i} />
                <i />
              </span>
            ))}
          </div>
          <div className="showCopy">
            <b>SquadHub</b>
            <p>只属于你们几个人的开黑频道</p>
            <ul>
              <li>低延迟语音</li>
              <li>屏幕直播</li>
              <li>文件直传</li>
            </ul>
          </div>
        </aside>
        <form className="auth" onSubmit={submit}>
        {busy && (!secret || quick) ? (
          <div className="loading">
            <LoaderCircle className="spin" />
            <h2>正在连接小队…</h2>
            <p>{saved?.user}</p>
            {connecting && (
              <button className="cancelConnect" type="button" onClick={() => connecting.abort()}>
                取消连接
              </button>
            )}
          </div>
        ) : (
          <>
            <div className="authTitle">
              <h1>{quick ? '欢迎回来，' + saved.user : '加入语音频道'}</h1>
              <p>
                {quick ? new URL(saved.server).host : '输入小队地址和你的个人密钥'}
              </p>
            </div>
            {!quick && (
              <>
                <label className="field">
                  服务器地址
                  <span className="entry">
                    <Link2 />
                    <input
                      required
                      type="url"
                      disabled={busy}
                      placeholder="粘贴小队服务器地址"
                      autoComplete="off"
                      value={server}
                      onChange={(e) => setServer(e.target.value)}
                      autoCapitalize="none"
                      spellCheck={false}
                    />
                  </span>
                </label>
                <label className="field">
                  个人密钥
                  <span className="entry">
                    <KeyRound />
                    <input
                      required
                      type={reveal ? 'text' : 'password'}
                      disabled={busy}
                      autoFocus={!!server}
                      placeholder="粘贴成员密钥"
                      autoComplete="off"
                      autoCapitalize="none"
                      spellCheck={false}
                      value={secret}
                      onChange={(e) => setSecret(e.target.value)}
                    />
                    <button
                      className="icon"
                      type="button"
                      aria-label="显示或隐藏密钥"
                      aria-pressed={reveal}
                      onClick={() => setReveal(!reveal)}
                    >
                      {reveal ? <EyeOff /> : <Eye />}
                    </button>
                  </span>
                </label>
                <label className="check remember">
                  <input
                    type="checkbox"
                    checked={remember}
                    disabled={busy}
                    onChange={(e) => setRemember(e.target.checked)}
                  />
                  <span>
                    <Check />
                  </span>
                  记住此设备，下次自动加入
                </label>
              </>
            )}
            {error && (
              <p className="error" role="alert">
                {error}
              </p>
            )}
            <ClientUpdate />
            <button className="primary full" disabled={busy}>
              {busy ? '正在连接…' : quick ? '重新加入' : '加入小队'}
              {busy ? <LoaderCircle className="spin" /> : <ArrowRight />}
            </button>
            {connecting && (
              <button className="cancelConnect" type="button" onClick={() => connecting.abort()}>
                取消连接
              </button>
            )}
            <div className="footnote">
              <MicOff /> 加入时默认关闭麦克风
            </div>
            {saved && (
              <div className="accountLinks">
                <button
                  type="button"
                  onClick={() => {
                    setSecret('')
                    setOther(!other)
                  }}
                  disabled={busy}
                >
                  {quick ? '切换账号' : '返回已记住的账号'}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setSecret('')
                    setServer(initialServer)
                    void forget()
                  }}
                  disabled={busy}
                >
                  忘记此设备
                </button>
              </div>
            )}
          </>
        )}
        </form>
      </div>
    </main>
  )
}

export function Account({ children }: { children: (props: HubProps) => ReactNode }) {
  const [session, setSession] = useState<Session>()
  const [connecting, setConnecting] = useState<AbortController>()
  const [resuming, setResuming] = useState<AbortController>()
  const updates = useWindowsUpdate(session)
  const [saved, setSaved] = useState<Login>()
  const [busy, setBusy] = useState(true),
    [error, setError] = useState('')
  const [toast, notice] = useState('')
  const [, tick] = useState(0)
  const started = useRef(false)
  useEffect(() => {
    if (!toast) return
    const timeout = setTimeout(() => notice(''), 4800)
    return () => clearTimeout(timeout)
  }, [toast])

  async function clear() {
    await forgetLogin()
    updates.select('')
    setSaved(undefined)
  }
  async function enter(url: string, key: string, remember: boolean, restoring = false) {
    setBusy(true)
    setError('')
    const ctrl = new AbortController()
    setConnecting(ctrl)
    let current: Session | undefined
    try {
      const api = new API(url, key)
      updates.select(api.base)
      const profile = await api.join(ctrl.signal)
      if (!(await updates.allowed(profile.minClient))) return
      ctrl.signal.throwIfAborted()
      current = new Session(api, profile, () => tick((n) => n + 1), notice)
      await current.start('lobby', ctrl.signal)
      ctrl.signal.throwIfAborted()
      // Once connected, let the local credential write finish atomically.
      setConnecting(undefined)
      if (current.closed) throw Error('连接已关闭')
      let remembered = remember
      if (remember && !restoring) {
        const login = { server: api.base, user: profile.user, key }
        try {
          await saveLogin(login)
          setSaved(login)
        } catch {
          remembered = false
          notice('已加入，本机无法保存登录信息。下次需要重新输入。')
        }
      } else if (!remember) {
        try {
          await forgetLogin()
          setSaved(undefined)
        } catch {
          notice('未保存这次的密钥，旧登录信息可能仍在本机')
        }
      }
      current.remembered = remembered
      current.onRestart = resume
      setSession(current)
    } catch (e) {
      await current?.dispose()
      if (ctrl.signal.aborted) return
      if (e instanceof RequestError && e.status === 401) {
        if (restoring || (saved?.server === url && saved.key === key)) {
          await clear().catch(() => setSaved(undefined))
          setError('保存的密钥已失效，请重新输入。')
        } else setError('密钥无效，请检查服务器地址和个人密钥。')
      } else
        setError(
          e instanceof TypeError || e instanceof DOMException
            ? '暂时连不上小队，请检查服务器地址和 Tailscale。'
            : message(e),
        )
    } finally {
      setConnecting(undefined)
      setBusy(false)
    }
  }
  async function resume(previous: Session) {
    const room = previous.previousRoom
    const planned = !!previous.countdown
    const ctrl = new AbortController()
    setResuming(ctrl)
    setSession(undefined)
    setBusy(true)
    setError('')
    await previous.dispose()
    // A fresh process ID also detects a rollback to the same version. Never
    // reconnect just because another device took this member's session.
    const end = Date.now() + 90000
    const api = previous.api
    let next: Session | undefined
    try {
      while (Date.now() < end && !ctrl.signal.aborted) {
        try {
          const signal = AbortSignal.any([ctrl.signal, AbortSignal.timeout(4000)])
          const status = await api.maintenance(signal)
          if (status.boot !== previous.profile.boot && !status.applying) {
            const profile = await api.join(ctrl.signal)
            ctrl.signal.throwIfAborted()
            if (profile.user !== previous.profile.user) throw Error('成员已变更，请重新加入')
            if (!(await updates.allowed(profile.minClient))) return
            ctrl.signal.throwIfAborted()
            next = new Session(api, profile, () => tick((n) => n + 1), notice)
            next.remembered = previous.remembered
            next.drafts = previous.drafts
            next.mediaDrafts = previous.mediaDrafts
            await next.start(room, ctrl.signal)
            ctrl.signal.throwIfAborted()
            if (next.closed) throw Error('小队连接已断开')
            next.onRestart = resume
            setSession(next)
            notice(next.voiceId ? '已重连，麦克风已关闭' : '已重新连接小队')
            return
          }
          if (!planned && !status.applying && !status.installAt && status.boot === previous.profile.boot)
            break
        } catch (e) {
          if (next || ctrl.signal.aborted || (e instanceof RequestError && e.status === 401)) throw e
        }
        await retryDelay(ctrl.signal)
      }
      if (!ctrl.signal.aborted) setError('小队连接已断开，请重新加入。')
    } catch {
      await next?.dispose()
      if (!ctrl.signal.aborted) setError('未能恢复小队连接，请重新加入。')
    } finally {
      setBusy(false)
      setResuming(undefined)
    }
  }
  useEffect(() => {
    if (started.current) return
    started.current = true
    void getLogin()
      .then((login) => {
        if (!login) {
          setBusy(false)
          return
        }
        setSaved(login)
        return enter(login.server, login.key, true, true)
      })
      .catch(() => {
        setBusy(false)
        setError('无法读取本机登录信息，可以手动加入。')
      })
  }, [])
  function leave() {
    void session?.dispose()
    setSession(undefined)
    setError('')
  }
  async function forget() {
    try {
      await clear()
      leave()
      notice('已清除本机登录信息')
    } catch {
      notice('清除失败，请检查本机存储权限')
    }
  }
  useEffect(() => {
    if (session?.closed) {
      setSession(undefined)
      setError('小队连接已断开，请重新加入。')
    }
  })

  return (
    <UpdateContext.Provider value={updates}>
      <div style={{ display: 'contents' }} inert={updates.installing}>
        {resuming ? (
          <main className="login">
            <World />
            <div className="auth loading">
              <LoaderCircle className="spin" />
              <h2>正在重新连接小队…</h2>
              <p>恢复语音时会保持关麦，直播不会自动重开。</p>
              <button className="cancelConnect" onClick={() => resuming.abort()}>取消重连</button>
            </div>
          </main>
        ) : session ? (
          children({ session, leave, forget, notice })
        ) : (
          <SignIn {...{ saved, connecting, busy, error, enter, forget }} />
        )}
      </div>
      {updates.installing && (
        <div className="toast" role="status">
          正在下载并验证签名，安装后将重启…
        </div>
      )}
      {toast && !updates.installing && (
        <button className="toast" role="status" onClick={() => notice('')}>
          {toast}
          <X />
        </button>
      )}
    </UpdateContext.Provider>
  )
}
