import { createContext, useContext, useEffect, useRef, useState } from 'react'
import { getVersion } from '@tauri-apps/api/app'
import { invoke } from '@tauri-apps/api/core'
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
  const connected = !!(session?.voiceId || session?.switching || session?.voice.sharing)
  async function install() {
    if (connected || !latest || running.current) return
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
  return { select, allowed, check, install, installed, latest, minimum, status, installing, connected }
}

export const UpdateContext = createContext<ReturnType<typeof useWindowsUpdate> | null>(null)

type ReleaseState = { current: string; pending: string; result: string }

export function ServerUpdate({ session }: { session: Session }) {
  const [state, setState] = useState<ReleaseState>()
  const [confirm, setConfirm] = useState('')
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    let stopped = false
    async function read() {
      try {
        const res = await session.api.request(
          '/api/admin/updates',
          'GET',
          {},
          undefined,
          AbortSignal.timeout(8000),
        )
        const info: ReleaseState = await res.json()
        if (!stopped) setState(info)
      } catch {
        if (!stopped) setState(undefined)
      }
    }
    void read()
    const timer = window.setInterval(read, 10000)
    return () => {
      stopped = true
      clearInterval(timer)
    }
  }, [session])
  if (!state) return null
  async function install() {
    if (!state?.pending || busy) return
    if (confirm !== state.pending) {
      setConfirm(state.pending)
      setMessage('')
      return
    }
    setBusy(true)
    try {
      await session.api.request(
        '/api/admin/updates/' + encodeURIComponent(confirm) + '/now',
        'POST',
        {},
        undefined,
        AbortSignal.timeout(10000),
      )
      setMessage('已通知启动器，服务即将重启')
    } catch {
      setMessage('更新请求未确认，请检查服务状态')
      setBusy(false)
    }
    setConfirm('')
  }
  return (
    <div className="clientUpdate">
      <strong>Mac 服务端 {state.current}</strong>
      {state.pending ? (
        <>
          <span>{state.pending} 已就绪，所有人离线后自动安装。</span>
          {confirm === state.pending && <span role="alert">立即更新会中断所有人的语音、直播和传输。</span>}
          <button disabled={busy} onClick={() => void install()}>
            {confirm === state.pending ? '确认中断并更新' : '立即更新'}
          </button>
          {confirm === state.pending && <button onClick={() => setConfirm('')}>继续等待</button>}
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
        <button disabled={u.installing || u.connected} onClick={() => void u.install()} type="button">
          {u.installing ? '正在更新…' : '下载安装 ' + u.latest + ' 并重启'}
        </button>
      )}
      {ready && u.connected && <span>请先挂断语音并停止直播</span>}
      {(settings || !ready || u.status) && (
        <button disabled={u.installing} type="button" onClick={() => void u.check(true)}>
          检查更新
        </button>
      )}
      {u.status && <span role="status">{u.status}</span>}
    </div>
  )
}
