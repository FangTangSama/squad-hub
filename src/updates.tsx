import { createContext, useContext, useEffect, useRef, useState } from 'react'
import { getVersion } from '@tauri-apps/api/app'
import { invoke } from '@tauri-apps/api/core'
import { Clock3 } from 'lucide-react'
import type { Maintenance } from './files'
import { windows } from './audio'
import type { Session } from './session'

const checkInterval = 4 * 60 * 60 * 1000
const request = (base: string, expected: string | null = null) =>
  invoke<string | null>('windows_update', { base, expected })

export function useWindowsUpdate(session?: Session) {
  const [base, setBase] = useState('')
  const [installed, setInstalled] = useState('')
  const [latest, setLatest] = useState('')
  const [minimum, setMinimum] = useState('')
  const [installing, setInstalling] = useState(false)
  const [status, setStatus] = useState('')
  const serial = useRef(0)
  const running = useRef(false)
  function select(url: string) {
    if (!windows || url === base) return
    serial.current++
    setBase(url)
    setLatest('')
    setStatus('')
    setMinimum('')
  }
  async function allowed(min?: string) {
    if (!windows || !min) return true
    const version = await getVersion()
    setInstalled(version)
    const required = version.localeCompare(min, 'en', { numeric: true }) < 0
    setMinimum(required ? min : '')
    return !required
  }
  async function check(manual = false) {
    if (!windows || !base || running.current) return
    const id = ++serial.current
    if (manual) setStatus('正在检查更新…')
    try {
      const version = await getVersion()
      const result = await request(base)
      if (serial.current !== id) return
      setInstalled(version)
      setLatest(result ?? '')
      setStatus(manual && !result ? '暂无可用更新' : '')
    } catch {
      if (serial.current === id && manual) setStatus('检查失败，请确认小队服务已启动')
    }
  }
  useEffect(() => {
    if (!base) return
    void check()
    const timer = window.setInterval(() => void check(), checkInterval)
    return () => {
      serial.current++
      clearInterval(timer)
    }
  }, [base])
  function restartBlock() {
    if (session?.fileBusy) return '请先完成或取消文件传输'
    if (session?.voiceId || session?.switching || session?.voice.sharing) return '请先挂断语音并停止直播'
    return ''
  }
  const blocked = restartBlock()
  async function install() {
    if (restartBlock() || !latest || running.current) return
    running.current = true
    serial.current++
    if (session) session.installing = true
    setInstalling(true)
    setStatus('正在下载并验证签名…')
    try {
      if (!(await request(base, latest))) setStatus('版本已变化，请重新检查')
    } catch (e) {
      setStatus(typeof e === 'string' ? e : '更新失败，请重试')
    } finally {
      if (session) session.installing = false
      running.current = false
      setInstalling(false)
    }
  }
  return { select, allowed, check, install, installed, latest, minimum, status, installing, blocked }
}

export const UpdateContext = createContext<ReturnType<typeof useWindowsUpdate> | null>(null)

type ReleaseState = Maintenance & {
  result: string
  allowDuringVoice?: boolean
  activity?: { online: number; voice: number; live: number; transfers: number; unknown?: boolean }
}

export function ServerCountdown({ session }: { session: Session }) {
  const [now, setNow] = useState(Date.now)
  const plan = session.countdown
  const active = !!plan
  useEffect(() => {
    if (!active) return
    setNow(Date.now())
    const timer = window.setInterval(() => setNow(Date.now()), 500)
    return () => clearInterval(timer)
  }, [active])
  if (!plan) return null
  const left = Math.max(0, Math.ceil((plan.at - now) / 1000))
  const urgent = left <= 60
  const clock = Math.floor(left / 60) + ':' + String(left % 60).padStart(2, '0')
  return (
    <aside className={'serverCountdown' + (urgent ? ' urgent' : '')}>
      <Clock3 aria-hidden="true" size={18} />
      <div>
        <strong role="alert">
          {left === 0 ? '服务器正在更新' : urgent && plan.forced ? '最后一分钟，服务器即将强制更新' : '服务器即将更新'}
          {' · ' + plan.version}
        </strong>
        <span>
          {plan.forced
            ? '语音、直播和文件传输会中断，请提前结束。服务恢复后会自动重连。'
            : session.voiceId
              ? '语音会短暂中断，无需挂断。服务恢复后会自动关麦重连。'
              : '更新期间暂时无法加入语音或开始传输。服务恢复后会自动重连。'}
        </span>
      </div>
      <time role="timer" aria-label="距离服务器更新">{clock}</time>
    </aside>
  )
}

function planKey(state: ReleaseState) {
  return JSON.stringify([state.boot, state.pending, state.deadline])
}

function confirmationKey(state: ReleaseState) {
  const a = state.activity
  return JSON.stringify([
    planKey(state), state.applying, state.installAt, a?.unknown, a?.voice, a?.live, a?.transfers,
  ])
}

export function ServerUpdate({ session }: { session: Session }) {
  const [state, setState] = useState<ReleaseState>()
  const [confirm, setConfirm] = useState('')
  const [retry, setRetry] = useState(0)
  const [failed, setFailed] = useState(false)
  // A reply belongs to one launcher boot and queued release, even when a
  // second release appears before the first POST completes.
  const [submission, setSubmission] = useState({ plan: '', message: '', busy: false })
  useEffect(() => {
    const stop = new AbortController()
    let timer: number | undefined
    let failures = 0
    async function read() {
      try {
        const res = await session.api.request(
          '/api/admin/updates',
          'GET',
          {},
          undefined,
          AbortSignal.any([stop.signal, AbortSignal.timeout(8000)]),
        )
        const info: ReleaseState = await res.json()
        if (stop.signal.aborted) return
        failures = 0
        setFailed(false)
        setState(info)
        setConfirm(previous => previous === confirmationKey(info) ? previous : '')
      } catch {
        if (stop.signal.aborted) return
        failures++
        setState(undefined)
        setConfirm('')
        setFailed(true)
      } finally {
        if (!stop.signal.aborted) timer = window.setTimeout(read, 4000 * 2 ** Math.min(failures, 3))
      }
    }
    void read()
    return () => {
      stop.abort()
      clearTimeout(timer)
    }
  }, [session, retry])
  if (failed) return (
    <div className="clientUpdate">
      <span role="status">暂时无法读取服务端更新状态，将自动重试。</span>
      <button type="button" onClick={() => { setFailed(false); setRetry(n => n + 1) }}>重试读取</button>
    </div>
  )
  if (!state) return null
  const plan = planKey(state)
  const confirmed = confirm === confirmationKey(state)
  const { busy, message } = submission.plan === plan ? submission : { busy: false, message: '' }
  async function install() {
    if (!state?.pending || state.applying || busy) return
    if (!confirmed) {
      setConfirm(confirmationKey(state))
      setSubmission({ plan, busy: false, message: '' })
      return
    }
    setConfirm('')
    setSubmission({ plan, busy: true, message: '正在通知启动器…' })
    try {
      await session.api.request(
        '/api/admin/updates/' + encodeURIComponent(state.pending) + '/now',
        'POST',
        {},
        undefined,
        AbortSignal.timeout(10000),
      )
      setSubmission(old => old.plan === plan ? { plan, busy: true, message: '已通知启动器，服务即将重启' } : old)
    } catch {
      setSubmission(old => old.plan === plan ? { plan, busy: false, message: '更新请求未确认，请检查服务状态' } : old)
    }
  }
  return (
    <div className="clientUpdate">
      <strong>Mac 服务端 {state.current}</strong>
      {state.applying ? <span>正在安装 {state.pending}，等待服务重启</span> : state.pending ? (
        <>
          <span>{state.pending} 已就绪</span>
          {state.deadline ? (
            <>
              {state.activity && !state.activity.unknown && (
                <span>
                  在线 {state.activity.online} 人 · 语音 {state.activity.voice} 人 · 直播 {state.activity.live} 人
                  {' · '}{state.activity.transfers ? '有文件传输' : '无文件传输'}
                </span>
              )}
              <span>
                {state.activity?.unknown
                  ? '正在确认直播和传输状态，暂缓自动更新。'
                  : state.allowDuringVoice
                    ? '没有直播或文件传输时自动更新，语音无需挂断。'
                    : '没有语音、直播和文件传输时自动更新。'}
                最迟 {new Date(state.deadline).toLocaleString()} 强制更新。
              </span>
            </>
          ) : <span>当前启动器将在全员离线后安装。</span>}
          {confirmed && <span role="alert">立即更新会中断所有人的语音、直播和传输。</span>}
          <button disabled={busy} onClick={() => void install()}>
            {confirmed ? '确认中断并更新' : '立即更新'}
          </button>
          {confirmed && <button onClick={() => setConfirm('')}>继续等待</button>}
        </>
      ) : (
        <span>{state.result || '没有待安装的版本'}</span>
      )}
      {message && <span role="status">{message}</span>}
    </div>
  )
}

export function ClientUpdate({ settings = false }: { settings?: boolean }) {
  const u = useContext(UpdateContext)
  if (!windows || !u || !(settings || u.minimum || u.latest)) return null
  const ready = u.latest && (!u.minimum || u.latest.localeCompare(u.minimum, 'en', { numeric: true }) >= 0)
  return (
    <div className="clientUpdate">
      {u.minimum && <strong>必须更新至 {u.minimum} 或更高版本</strong>}
      {settings && <span>Windows 客户端 {u.installed}</span>}
      {ready && (
        <button disabled={u.installing || !!u.blocked} onClick={() => void u.install()} type="button">
          {u.installing ? '正在更新…' : '下载安装 ' + u.latest + ' 并重启'}
        </button>
      )}
      {ready && u.blocked && <span role="status">{u.blocked}</span>}
      {(settings || !ready || u.status) && (
        <button disabled={u.installing} type="button" onClick={() => void u.check(true)}>
          检查更新
        </button>
      )}
      {u.status && <span role="status">{u.status}</span>}
    </div>
  )
}
