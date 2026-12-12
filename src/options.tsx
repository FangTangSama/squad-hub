import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Check, Keyboard, LockKeyhole, Play, Trash2, Volume2, X } from 'lucide-react'
import { chimes, groups, type Effects, type Group } from './cues'
import { desktop } from './room'
import type { Session } from './account'

export function Modal({
  title,
  close,
  children,
  wide = false,
}: {
  title: string
  close: () => void
  children: ReactNode
  wide?: boolean
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    return () => dialog.close()
  }, [])
  return (
    <dialog
      ref={ref}
      className={'modal' + (wide ? ' wide' : '')}
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault()
        close()
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) close()
      }}
    >
      <section>
        <div className="line modalHead">
          <h3>{title}</h3>
          <button className="icon" aria-label="关闭" onClick={close}>
            <X />
          </button>
        </div>
        {children}
      </section>
    </dialog>
  )
}
export function Switch({
  label,
  active,
  change,
  disabled = false,
}: {
  label: string
  active: boolean
  change: () => void
  disabled?: boolean
}) {
  return (
    <button
      className="switch"
      role="switch"
      aria-label={label}
      aria-checked={active}
      disabled={disabled}
      onClick={change}
    >
      <span>{active ? <Check /> : <X />}</span>
    </button>
  )
}
export function Settings({
  session,
  forget,
  change,
  initial,
  close,
}: {
  session: Session
  forget: () => Promise<void>
  change: (s: Partial<Effects>) => void
  initial: 'audio' | 'keys' | 'device'
  close: () => void
}) {
  const { voice: v, api, profile, remembered } = session
  const [page, setPage] = useState(initial)
  const [confirm, setConfirm] = useState(false)
  const prefs = chimes.prefs
  const ctrl = navigator.userAgent.includes('Mac') ? '⌘' : 'Ctrl'
  return (
    <Modal title="用户设置" close={close}>
      <div className="choices navTabs">
        <button aria-pressed={page === 'audio'} onClick={() => setPage('audio')}>
          <Volume2 />
          提示音
        </button>
        <button aria-pressed={page === 'keys'} onClick={() => setPage('keys')}>
          <Keyboard />
          快捷键
        </button>
        <button aria-pressed={page === 'device'} onClick={() => setPage('device')}>
          <LockKeyhole />
          本机
        </button>
      </div>
      {page === 'audio' && (
        <div className="settingsPage" key="audio">
          <div className="line">
            <strong>启用提示音</strong>
            <Switch
              label="启用提示音"
              active={!prefs.muted}
              change={() => change({ muted: !prefs.muted })}
            />
          </div>
          <div className="soundLevel">
            <label className="line" htmlFor="effects">
              提示音量 · {prefs.volume}%
              <button
                disabled={prefs.muted || !prefs.volume || !prefs.room}
                onClick={() => chimes.play('join', true)}
              >
                <Play />
                试听
              </button>
            </label>
            <input
              id="effects"
              type="range"
              aria-label="提示音量"
              min="0"
              max="100"
              value={prefs.volume}
              disabled={prefs.muted}
              onChange={(e) => change({ volume: +e.target.value })}
            />
          </div>
          {(Object.keys(groups) as Group[]).map((group) => (
            <div className="line setting" key={group}>
              <span>{groups[group]}</span>
              <Switch
                label={groups[group]}
                active={prefs[group]}
                disabled={prefs.muted}
                change={() => {
                  change({ [group]: !prefs[group] })
                  if (!prefs[group])
                    chimes.play(
                      ({ room: 'join', controls: 'on', stream: 'share', files: 'saved' } as const)[
                        group
                      ],
                      true,
                    )
                }}
              />
            </div>
          ))}
          <p>仅影响本机提示音，不改变队友人声和直播音量。</p>
        </div>
      )}
      {page === 'keys' && (
        <div className="settingsPage" key="keys">
          <div className="line">
            <strong>按住 F8 说话</strong>
            <Switch
              label="按住 F8 说话"
              active={v.ptt}
              disabled={!desktop}
              change={() => void v.togglePTT()}
            />
          </div>
          <p>
            {desktop
              ? '启用后只在按住 F8 时开麦，松开自动静音。'
              : '全局快捷键仅桌面版可用。网页版可以用通话栏控制语音。'}
          </p>
          <div className="line setting">
            麦克风开关 <kbd>{ctrl} + Shift + M</kbd>
          </div>
          <div className="line setting">
            耳机静音 <kbd>{ctrl} + Shift + D</kbd>
          </div>
          <p>耳机静音不会关闭你的麦克风。</p>
        </div>
      )}
      {page === 'device' && (
        <div className="settingsPage" key="device">
          <div className="line">
            <strong>减少动态效果</strong>
            <Switch
              label="减少动态效果"
              active={prefs.reduce}
              change={() => change({ reduce: !prefs.reduce })}
            />
          </div>
          <p>也会跟随系统的减少动态效果设置。</p>
          <div className="deviceBox">
            <b>{profile.user}</b>
            <small>{new URL(api.base).host}</small>
            <p>{remembered ? '已记住此设备，下次自动加入并保持静音。' : '本次登录未保存。'}</p>
          </div>
          {remembered && (
            <>
              {confirm && <p>将离开语音并移除本机保存的密钥，下次需要重新输入。</p>}
              <button
                className="destructive full"
                onClick={() => (confirm ? void forget() : setConfirm(true))}
              >
                <Trash2 />
                {confirm ? '确认忘记并离开' : '忘记此设备'}
              </button>
            </>
          )}
        </div>
      )}
    </Modal>
  )
}
