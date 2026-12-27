import { invoke } from '@tauri-apps/api/core'
import { format, message } from './files'
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { Check, FolderOpen, Keyboard, LockKeyhole, Play, Trash2, Volume2, X } from 'lucide-react'
import { clearLocalCache, localCacheStats, openLocalCacheDir, type LocalCacheStats } from './mediaCache'
import { chimes, groups, type Effects, type Group } from './cues'
import { desktop } from './room'
import { windows } from './audio'
import {
  actions,
  labels,
  defaults,
  keyName,
  padSlots,
  type Action,
  type PadSlot,
} from './keys'
import { pads, type CustomClip } from './board'
import type { OverlayCorner } from './speakers'
import type { Session } from './account'
import { RoleSettings } from './roles'
import { ProfileSettings } from './profile-settings'
import { MemberSettings } from './members'
import { StorageStatus } from './storage'
import { OfflineInventory } from './offline-inventory'
import { MicControls } from './mic-controls'
import { ClientUpdate, ServerUpdate } from './updates'
import { themes, useTheme } from './themes'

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
      type="button"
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

const voiceActions = actions.filter((a) => !padSlots.includes(a as PadSlot))

function Shortcuts({ session }: { session: Session }) {
  const keys = session.keys
  const [recording, record] = useState<Action>()
  const [error, fail] = useState('')
  const [busy, lock] = useState(false)
  const [clips, setClips] = useState<CustomClip[]>(session.voice.board.clips)
  useEffect(() => {
    let active = true
    void session.voice.board
      .loadClips()
      .then((list) => {
        if (active) setClips([...list])
      })
      .catch(() => {})
    return () => {
      active = false
      keys.capture = undefined
    }
  }, [keys, session.voice.board])
  async function save(bindings: typeof defaults, ptt = keys.ptt) {
    record(undefined)
    keys.capture = undefined
    fail('')
    lock(true)
    try {
      await keys.save(bindings, ptt)
    } catch (e) {
      fail(e instanceof Error ? e.message : String(e))
    } finally {
      lock(false)
    }
  }
  function capture(a: Action) {
    if (a === recording) {
      keys.capture = undefined
      record(undefined)
      return
    }
    fail('')
    record(a)
    keys.capture = (key) => {
      keys.capture = undefined
      record(undefined)
      if (key) void save({ ...keys.bindings, [a]: key })
    }
  }
  return (
    <div className="settingsPage shortSettings">
      <div className="line">
        <strong>按住说话模式</strong>
        <Switch
          label="按住说话模式"
          active={keys.ptt}
          disabled={busy || !keys.bindings.talk}
          change={() => void save(keys.bindings, !keys.ptt)}
        />
      </div>
      <p>
        {desktop ? '桌面版支持全局热键。' : '网页版只在当前页面响应。'}点击键位后按下组合键，Esc 取消。可用
        F1 至 F24，或 Ctrl、Alt 加字母或数字。
      </p>
      {voiceActions.map((a) => (
        <div className="line keyRow" key={a}>
          <span>
            {labels[a]}
            {keys.ptt && a.startsWith('mic') && <small>已暂停</small>}
            {keys.unavailable(a) && <small className="dangerText">未注册</small>}
          </span>
          <button
            className="binding"
            aria-label={'设置' + labels[a]}
            disabled={busy}
            aria-pressed={recording === a}
            onClick={() => capture(a)}
          >
            {recording === a ? '请按键…' : keyName(keys.bindings[a]) || '未绑定'}
          </button>
          <button
            className="icon"
            aria-label={'清除' + labels[a]}
            disabled={busy || !keys.bindings[a] || (a === 'talk' && keys.ptt)}
            onClick={() => void save({ ...keys.bindings, [a]: '' })}
          >
            <X />
          </button>
        </div>
      ))}
      <div className="settingGroup padHotkeyGroup">
        <h4>声音板热键</h4>
        <p>在游戏内按下对应全局快捷键，直接向当前语音房播放所选音效。</p>
        {padSlots.map((slot) => (
          <div className="line keyRow padKeyRow" key={slot}>
            <span>
              {labels[slot]}
              {keys.unavailable(slot) && <small className="dangerText">未注册</small>}
            </span>
            <select
              aria-label={labels[slot] + ' 绑定音效'}
              className="padSelect"
              value={keys.padTargets[slot]}
              onChange={(e) => keys.setPadTarget(slot, e.target.value)}
            >
              <option value="">未选择音效</option>
              <optgroup label="内置音效">
                {pads.map(([name], i) => (
                  <option key={'b-' + i} value={'builtin:' + i}>
                    {name}
                  </option>
                ))}
              </optgroup>
              {clips.length > 0 && (
                <optgroup label="自定义音效">
                  {clips.map((c) => (
                    <option key={'c-' + c.id} value={'custom:' + c.id}>
                      {c.name}
                    </option>
                  ))}
                </optgroup>
              )}
            </select>
            <button
              className="binding"
              aria-label={'设置' + labels[slot]}
              disabled={busy}
              aria-pressed={recording === slot}
              onClick={() => capture(slot)}
            >
              {recording === slot ? '请按键…' : keyName(keys.bindings[slot]) || '未绑定'}
            </button>
            <button
              className="icon"
              aria-label={'清除' + labels[slot]}
              disabled={busy || !keys.bindings[slot]}
              onClick={() => void save({ ...keys.bindings, [slot]: '' })}
            >
              <X />
            </button>
          </div>
        ))}
      </div>
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      <p>
        {keys.ptt
          ? '按住 ' + keyName(keys.bindings.talk) + ' 开麦，松开静音。其他开关麦键暂时停用。'
          : '开关耳机不会改变麦克风状态。'}
      </p>
      <button className="resetKeys" disabled={busy} onClick={() => void save({ ...defaults }, false)}>
        恢复默认快捷键
      </button>
    </div>
  )
}

function GameDetection({ session }: { session: Session }) {
  const [names, setNames] = useState(session.games)
  const [excluded, setExcluded] = useState(session.excludedGames)
  const [counts, setCounts] = useState<{ steam: number; epic: number; skipped: number }>()
  const [scanning, setScanning] = useState(false)
  useEffect(() => {
    // Reads our cache metadata only. Never call the scan command from an effect.
    void invoke<{ steam: number; epic: number; skipped: number }>('game_scan_counts')
      .then(setCounts)
      .catch(() => {})
  }, [session])
  const [busy, wait] = useState(false)
  const [error, fail] = useState('')
  async function save(enabled: boolean) {
    wait(true)
    fail('')
    try {
      await session.configureGames(enabled, names, excluded)
      setNames(session.games)
      setExcluded(session.excludedGames)
    } catch (e) {
      fail(e instanceof Error ? e.message : String(e))
    } finally {
      wait(false)
    }
  }
  async function scan() {
    if (scanning || busy) return
    setScanning(true)
    fail('')
    try {
      setCounts(await session.scanInstalledGames())
    } catch (e) {
      fail(typeof e === 'string' ? e : message(e))
    } finally {
      setScanning(false)
    }
  }
  return (
    <>
      <div className="line setting">
        <strong>自动识别游戏</strong>
        <Switch
          label="自动识别游戏"
          active={session.autoGames}
          disabled={busy || scanning}
          change={() => void save(!session.autoGames)}
        />
      </div>
      <p>匹配前台游戏时自动启用悬浮窗和游戏模式；切走后恢复上方手动设置。战网和拳头的已支持游戏无需扫描。</p>
      {session.profile.roles?.gameStatus && (
        <>
          <div className="line setting">
            <strong>向队友显示游戏状态</strong>
            <Switch
              label="向队友显示游戏状态"
              active={session.shareGame}
              change={() => session.setGameSharing(!session.shareGame)}
            />
          </div>
          <p>打开自动识别后，只分享支持的前台游戏名称。切走、断线或关闭时不再显示。手填的未知游戏不会共享。</p>
        </>
      )}
      <div className="gameList">
        <p>Steam／Epic 只在点击时读取本机安装清单，更新缓存；不会启动游戏或上传路径。</p>
        <button type="button" disabled={busy || scanning} onClick={() => void scan()}>
          {scanning ? '扫描中…' : '扫描已安装游戏'}
        </button>
        {counts && (
          <p role="status">
            缓存清单：Steam {counts.steam} 项，Epic {counts.epic} 项，略过 {counts.skipped} 项
          </p>
        )}
      </div>
      {session.autoGames && (
        <div className="gameList">
          <label>
            手动补充游戏程序名，用逗号或换行分隔
            <textarea
              aria-label="游戏程序名"
              rows={3}
              value={names}
              disabled={busy || scanning}
              onChange={(e) => setNames(e.currentTarget.value)}
            />
          </label>
          <label>
            排除程序名（优先于所有匹配）
            <textarea
              aria-label="排除程序名"
              rows={2}
              value={excluded}
              disabled={busy || scanning}
              onChange={(e) => setExcluded(e.currentTarget.value)}
            />
          </label>
          <button
            type="button"
            disabled={busy || scanning || (names === session.games && excluded === session.excludedGames)}
            onClick={() => void save(true)}
          >
            保存游戏列表
          </button>
        </div>
      )}
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
    </>
  )
}

function ThemePicker() {
  const [current, choose] = useTheme()
  return (
    <div className="themePicker" role="radiogroup" aria-label="界面主题">
      {themes.map((t) => (
        <button
          key={t.id}
          type="button"
          role="radio"
          aria-checked={current === t.id}
          className="themeCard"
          title={t.name + ' · ' + t.label}
          onClick={() => choose(t.id)}
        >
          <span
            className="themeSwatch"
            aria-hidden
            style={
              {
                '--s0': t.swatch[0],
                '--s1': t.swatch[1],
                '--s2': t.swatch[2],
                '--s3': t.swatch[3],
              } as CSSProperties
            }
          >
            <i />
            <i />
            <i />
            <i />
          </span>
          <b>{t.name}</b>
          <small>
            {t.label} · {t.note}
          </small>
        </button>
      ))}
    </div>
  )
}

function LocalMediaCache() {
  const [stats, setStats] = useState<LocalCacheStats>()
  const [busy, setBusy] = useState(false)
  const [confirmClear, setConfirmClear] = useState(false)
  const [status, setStatus] = useState('')
  const load = async () => {
    try {
      setStats(await localCacheStats())
    } catch (e) {
      setStatus(message(e))
    }
  }
  useEffect(() => {
    void load()
  }, [])
  return (
    <details className="roleSettings">
      <summary>本机媒体存储管理</summary>
      <p>
        图片和视频按频道和私聊对象保存在本机。不同账号不会自动复用附件，旧版缓存仍可从目录查找。此目录由同一 Windows 用户共享，全部清理会影响所有小队和账号。
      </p>
      {stats && (
        <p className="tabular" role="status">
          共缓存 {stats.files} 个文件 · 占用 {format(stats.bytes)}
        </p>
      )}
      <div className="cacheActions">
        <button
          type="button"
          disabled={busy}
          onClick={() => void openLocalCacheDir().catch((e) => setStatus(message(e)))}
        >
          <FolderOpen />
          打开总缓存文件夹
        </button>
        <button type="button" disabled={busy} onClick={() => void load()}>
          刷新统计
        </button>
        <button
          type="button"
          className={confirmClear ? 'destructive' : ''}
          disabled={busy || (stats ? stats.files === 0 : false)}
          onClick={() => {
            if (!confirmClear) {
              setConfirmClear(true)
              return
            }
            setBusy(true)
            setConfirmClear(false)
            setStatus('')
            void clearLocalCache()
              .then((removed) => {
                setStatus('已清理 ' + removed + ' 个本地缓存文件')
                return load()
              })
              .catch((e) => setStatus(message(e)))
              .finally(() => setBusy(false))
          }}
        >
          <Trash2 />
          {confirmClear ? '确认全部清理' : '全部清理'}
        </button>
      </div>
      {stats && stats.folders.length > 0 && (
        <div className="cacheFolders">
          {stats.folders.map((folder) => (
            <div key={folder.name} className="cacheFolderRow">
              <div>
                <b>{folder.name}</b>
                <small className="tabular">
                  {folder.files} 个文件 · {format(folder.bytes)}
                </small>
              </div>
              <button
                type="button"
                disabled={busy}
                onClick={() => void openLocalCacheDir(folder.name).catch((e) => setStatus(message(e)))}
              >
                <FolderOpen />
                打开
              </button>
            </div>
          ))}
        </div>
      )}
      {status && <p role="status">{status}</p>}
    </details>
  )
}

export function Settings({
  session,
  leave,
  forget,
  change,
  initial,
  close,
}: {
  session: Session
  leave: () => void
  forget: () => Promise<void>
  change: (s: Partial<Effects>) => void
  initial: 'audio' | 'keys' | 'device'
  close: () => void
}) {
  const { api, profile, remembered } = session
  const [page, setPage] = useState(initial)
  const [confirm, setConfirm] = useState(false)
  const prefs = chimes.prefs
  return (
    <Modal title="用户设置" close={close}>
      <div className="choices navTabs">
        <button aria-pressed={page === 'audio'} onClick={() => setPage('audio')}>
          <Volume2 />
          声音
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
          <MicControls v={session.voice} />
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
                      ({ room: 'join', controls: 'on', stream: 'share', files: 'saved' } as const)[group],
                      true,
                    )
                }}
              />
            </div>
          ))}
          <p>仅影响本机提示音，不改变队友人声和直播音量。</p>
        </div>
      )}
      {page === 'keys' && <Shortcuts session={session} />}
      {page === 'device' && (
        <div className="settingsPage" key="device">
          <div className="settingGroup">
            <h4>外观</h4>
            <ThemePicker />
          </div>
          <ClientUpdate settings />
          {windows && (
            <>
              <div className="line setting">
                <strong>说话悬浮窗</strong>
                <Switch
                  label="说话悬浮窗"
                  active={session.overlay}
                  change={() => session.setOverlay(!session.overlay)}
                />
              </div>
              <p>在前台屏幕角落显示正在说话的队友，自动跟随当前主题配色。鼠标可点穿，独占全屏游戏可能看不到。</p>
              <div className="overlayPrefs">
                <label className="line setting">
                  <span>浮窗位置</span>
                  <select
                    aria-label="浮窗位置"
                    value={session.overlayCorner}
                    onChange={(e) => session.setOverlayCorner(e.target.value as OverlayCorner)}
                  >
                    <option value="top-left">左上</option>
                    <option value="top-right">右上</option>
                    <option value="bottom-left">左下</option>
                    <option value="bottom-right">右下</option>
                  </select>
                </label>
                <div className="soundLevel">
                  <label className="line" htmlFor="overlay-opacity">
                    <span>浮窗透明度</span>
                    <b className="tabular">{session.overlayOpacity}%</b>
                  </label>
                  <input
                    id="overlay-opacity"
                    type="range"
                    aria-label="浮窗透明度"
                    min="50"
                    max="100"
                    value={session.overlayOpacity}
                    onChange={(e) => session.setOverlayOpacity(+e.target.value)}
                  />
                </div>
                <div className="line setting">
                  <span>在浮窗显示自身开/闭麦状态</span>
                  <Switch
                    label="在浮窗显示自身开/闭麦状态"
                    active={session.overlaySelfStatus}
                    change={() => session.setOverlaySelfStatus(!session.overlaySelfStatus)}
                  />
                </div>
              </div>
              <div className="line setting">
                <strong>游戏模式</strong>
                <Switch
                  label="游戏模式"
                  active={session.manualMode}
                  change={() => session.setGameMode(!session.manualMode)}
                />
              </div>
              <p>窗口退到后台时暂停观看画面、聊天视频和界面动画，保留语音和自己发出的直播。回到窗口后恢复直播画面。</p>
              <GameDetection session={session} />
              <LocalMediaCache />
            </>
          )}
          {profile.roles?.profileEditing && <ProfileSettings session={session} />}
          {profile.roles && <RoleSettings session={session} />}
          {profile.owner && profile.roles?.manageMembers && <MemberSettings session={session} />}
          {profile.owner && profile.roles?.storageStatus && <StorageStatus session={session} />}
          {profile.owner && profile.roles?.offlineInventory && <OfflineInventory session={session} />}
          {profile.owner && session.videoProtection && (
            <details className="roleSettings">
              <summary>服务端视频保护</summary>
              {session.videoProtection.rtpMbps === undefined ? (
                <p>暂无可用的实时媒体指标，不按旧数据执行新的视频干预。</p>
              ) : (
                <p>
                  出站 RTP {session.videoProtection.rtpMbps.toFixed(1)} Mbps · LiveKit 进程 CPU{' '}
                  {session.videoProtection.mediaCPUCores?.toFixed(2)} 核
                </p>
              )}
              <p>出站 RTP 不代表机器的全部上传流量。</p>
            </details>
          )}
          {session.profile.owner && <ServerUpdate session={session} />}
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
            <b>{session.memberLabel(profile.user)}</b>
            <small>{new URL(api.base).host}</small>
            <p>{remembered ? '已记住此设备，下次自动加入并保持静音。' : '本次登录未保存。'}</p>
          </div>
          <button className="full" onClick={leave}>
            退出小队
          </button>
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
