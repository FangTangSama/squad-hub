import { useRef, useState, useEffect, type ReactNode } from 'react'
import { Track, ConnectionState } from 'livekit-client'
import {
  ChevronDown,
  ChevronUp,
  Minimize,
  Hash,
  LockKeyhole,
  Plus,
  Pencil,
  Video,
  Headphones,
  Keyboard,
  Maximize,
  Mic,
  MicOff,
  MonitorPlay,
  Radio,
  Send,
  Settings,
  SlidersHorizontal,
  Volume2,
  X,
} from 'lucide-react'
import type { Session } from './account'
import { streamOf, type Voice } from './room'
import type { Editor } from './channels'
import type { Channel } from './session'
import { keyName } from './keys'
import { Avatar, Stars, Planet, theme } from './art'
import { Modal } from './options'
import { ClientUpdate } from './updates'

export function Player({ v }: { v: Voice }) {
  const video = useRef<HTMLVideoElement>(null),
    track = v.video
  const stage = useRef<HTMLDivElement>(null)
  const [stats, setStats] = useState('')
  useEffect(() => {
    const el = video.current
    if (!el || !track) return
    track.attach(el)
    let frames = 0,
      last = 0
    const timer = setInterval(() => {
      const now = performance.now(),
        f = el.getVideoPlaybackQuality?.().totalVideoFrames
      const fps = last && f >= frames ? ' · ' + Math.round(((f - frames) * 1000) / (now - last)) + ' FPS' : ''
      frames = f
      last = now
      const rate = track.currentBitrate
      if (el.videoHeight)
        setStats(
          el.videoWidth +
            ' × ' +
            el.videoHeight +
            fps +
            (rate ? ' · ' + (rate / 1e6).toFixed(1) + ' Mbps' : ''),
        )
    }, 1000)
    return () => {
      clearInterval(timer)
      track.detach(el)
      setStats('')
    }
  }, [track])
  const [full, setFull] = useState(false)
  useEffect(() => {
    const sync = () => setFull(!!document.fullscreenElement)
    document.addEventListener('fullscreenchange', sync)
    return () => document.removeEventListener('fullscreenchange', sync)
  }, [])
  // Fullscreen the whole viewing area so the controls and strip come along.
  const fullscreen = () => {
    if (document.fullscreenElement) return void document.exitFullscreen().catch(() => {})
    const el = video.current ?? stage.current
    const area = (el?.closest('.floor') ?? stage.current) as HTMLElement | null
    void area?.requestFullscreen().catch(() => void video.current?.requestFullscreen().catch(() => {}))
  }
  return (
    <div className="stage" ref={stage}>
      {track ? (
        <video ref={video} autoPlay playsInline muted onDoubleClick={fullscreen} />
      ) : (
        <p>{v.videoPaused ? '游戏模式已暂停后台画面，返回窗口后恢复' : '正在加载画面…'}</p>
      )}
      <div className="overlay">
        <b className="live">LIVE</b>
        {v.watching || '我的预览'}
        <span>{stats}</span>
        <button title={full ? '退出全屏' : '全屏'} onClick={fullscreen}>
          {full ? <Minimize /> : <Maximize />}
        </button>
        {v.watching && (
          <button title="关闭直播" onClick={() => v.select('')}>
            <X />
          </button>
        )}
      </div>
    </div>
  )
}

export function Bars() {
  return (
    <span className="bars" aria-hidden>
      <i />
      <i />
      <i />
      <i />
      <i />
    </span>
  )
}
const stripKey = 'squadhub.strip'
const stripShown = () => {
  try {
    return localStorage.getItem(stripKey) !== '0'
  } catch {
    return true
  }
}

export function Stage({
  session,
  edit,
  select,
  settings,
  controls,
}: {
  session: Session
  edit: (id: string) => void
  select: (id: string) => void
  settings: () => void
  controls?: ReactNode
}) {
  const { voice: v, profile } = session
  const self = v.room.localParticipant
  const list = [self, ...v.room.remoteParticipants.values()]
  const cinema = v.sharing || !!v.watching
  // Visual only: controls fade when the pointer rests, the strip folds on request.
  const [strip, setStrip] = useState(stripShown)
  const [awake, setAwake] = useState(true)
  const rest = useRef(0)
  const wake = () => {
    setAwake(true)
    clearTimeout(rest.current)
    rest.current = window.setTimeout(() => setAwake(false), 2600)
  }
  useEffect(() => {
    if (cinema) wake()
    return () => clearTimeout(rest.current)
  }, [cinema])
  const fold = () => {
    const next = !strip
    setStrip(next)
    try {
      localStorage.setItem(stripKey, next ? '1' : '0')
    } catch {}
  }
  return (
    <div
      className={
        'floor ' + (cinema ? 'cinema ' + (strip ? '' : 'stripHidden ') + (awake ? 'awake' : '') : '')
      }
      onPointerMove={cinema ? wake : undefined}
      onPointerDown={cinema ? wake : undefined}
    >
      {cinema && <Player v={v} />}
      <div className="gallery" data-size={list.length}>
        {list.map((p, i) => {
          const name = p.identity,
            idx = Math.max(0, profile.members.indexOf(name))
          const sharing = streamOf(p)
          const speaking = p.isSpeaking && p.isMicrophoneEnabled
          return (
            <button
              key={name}
              className={
                'tile ' +
                (speaking ? 'talking ' : '') +
                (cinema && (v.watching === name || (!v.watching && !i)) ? 'focused' : '')
              }
              style={theme(idx)}
              onClick={() => (sharing ? select(i ? name : '') : i ? edit(name) : settings())}
              title={sharing ? '打开直播' : i ? '调节 ' + name + ' 的音量' : '用户设置'}
            >
              <div className="starscape">
                <Stars />
                <span />
                <span />
              </div>
              <div className="portrait">
                <Avatar index={idx} />
              </div>
              <div className="nameplate">
                {speaking && <Bars />}
                <b>{name}</b>
                {!p.isMicrophoneEnabled && <MicOff />}
              </div>
              <span className="tileSignal" aria-hidden>
                <SignalBars session={session} id={name} />
              </span>
              {sharing ? (
                <span className="live">
                  <Radio />
                  {p.getTrackPublication(Track.Source.Camera) ? '摄像头' : '直播中'}
                </span>
              ) : (
                <span className="tileAction">{i ? <SlidersHorizontal /> : <Settings />}</span>
              )}
            </button>
          )
        })}
      </div>
      {cinema && (
        <button
          className="stripToggle"
          aria-expanded={strip}
          aria-label={strip ? '收起队友栏' : '展开队友栏'}
          title={strip ? '收起队友栏' : '展开队友栏'}
          onClick={fold}
        >
          {strip ? <ChevronDown /> : <ChevronUp />}
          {!strip && <span>队友 · {list.length}</span>}
        </button>
      )}
      {cinema && controls && <footer className="streamDock">{controls}</footer>}
      {!cinema && list.length === 1 && <div className="soloText">等队友加入后，就能一起开黑了</div>}
    </div>
  )
}

type RosterProps = {
  session: Session
  watch: (id: string) => void
  edit: (id: string) => void
  settings: (page: 'audio' | 'keys' | 'device') => void
  choose: (c: Channel) => void
  manage: (e: Editor) => void
  tab: string
  textId: string
  controls?: ReactNode
}
const grades = {
  excellent: [3, '优秀'],
  good: [2, '良好'],
  poor: [1, '较差'],
  lost: [0, '已掉线'],
  unknown: [0, '未知'],
} as const

function SignalBars({ session, id, detail = false }: { session: Session; id: string; detail?: boolean }) {
  const { quality, source, path } = session.connection(id)
  const [level, grade] = grades[quality]
  const label = source + '连接质量' + grade + ' · 到服务器' + path
  return (
    <span className="signalInfo" title={label} role="img" aria-label={label}>
      <span className={'signalBars ' + quality}>
        {[0, 1, 2].map((i) => (
          <i key={i} className={i < level ? 'filled' : ''} />
        ))}
      </span>
      {detail && (
        <span>
          {source}连接{grade} · 到服务器{path}
        </span>
      )}
    </span>
  )
}

export function Roster({
  session,
  watch,
  edit,
  settings,
  choose,
  manage,
  tab,
  textId,
  controls,
}: RosterProps) {
  const { profile, voice: v } = session
  const peers = v.room.remoteParticipants
  const all = session.bus.remoteParticipants
  const [showOffline, setOffline] = useState(true)
  const self = v.room.localParticipant
  const here = session.voiceId ? [profile.user, ...profile.members.filter((n) => peers.has(n))] : []
  const online = [profile.user, ...profile.members.filter((n) => all.has(n) || peers.has(n))]
  const offline = profile.members.filter((n) => !online.includes(n))
  const connected = !!session.voiceId && v.room.state === ConnectionState.Connected
  function location(id: string) {
    if (here.includes(id)) return session.voiceId
    if (id === profile.user) return ''
    const attr = all.get(id)?.attributes.voice
    return (
      session.channels.find(
        (c) => c.id === attr && c.kind === 'voice' && !c.private && c.id !== session.voiceId,
      )?.id ?? ''
    )
  }
  function person(id: string) {
    const mine = id === profile.user,
      p = mine ? self : peers.get(id)
    const live = p && streamOf(p)
    return (
      <div key={id} className={'member ' + (v.watching === id ? 'watching' : '')}>
        <button
          className={'person ' + (p?.isSpeaking && p.isMicrophoneEnabled ? 'talking' : '')}
          onClick={() => (mine ? settings('device') : edit(id))}
        >
          <span className="memberFace">
            <Avatar index={profile.members.indexOf(id)} />
            <SignalBars session={session} id={id} />
          </span>
          <b>{id}</b>
          {mine && <small>我</small>}
          {mine && v.deaf && <Headphones />}
          {p && !p.isMicrophoneEnabled && <MicOff />}
        </button>
        {live && (
          <button className="watch" onClick={() => watch(mine || v.watching === id ? '' : id)}>
            {p.getTrackPublication(Track.Source.Camera) ? <Video /> : <MonitorPlay />}
            {mine ? '我的预览' : v.watching === id ? '停止观看' : '观看直播'}
          </button>
        )}
      </div>
    )
  }
  const other = online.filter((n) => !location(n))
  function section(kind: Channel['kind']) {
    const voice = kind === 'voice'
    const title = voice ? '语音频道' : '文字频道'
    return (
      <>
        <div className="line sectionName">
          {title}
          {voice && (
            <span>
              {online.length} / {profile.members.length}
            </span>
          )}
          {(profile.owner || profile.roles?.admin) && (
            <button className="icon addChannel" title={'新建' + title} onClick={() => manage({ kind })}>
              <Plus />
            </button>
          )}
        </div>
        {session.channels
          .filter((c) => c.kind === kind)
          .map((c) => {
            const joined = voice && session.voiceId === c.id
            const selected = voice ? joined && tab === 'voice' : tab === 'chat' && c.id === textId
            const unread = !voice && session.unread(c)
            return (
              <div key={c.id} className="channelGroup">
                <div
                  className={
                    'channelRow' +
                    (selected ? ' selected' : '') +
                    (joined ? ' joined' : '') +
                    (unread ? ' unread' : '')
                  }
                >
                  <button
                    className="channel"
                    disabled={voice && session.switching}
                    onClick={() => choose(c)}
                    aria-label={(voice ? '进入语音频道 ' : '打开文字频道 ') + c.name}
                    aria-current={selected ? 'page' : undefined}
                    title={c.name}
                  >
                    {voice ? <Volume2 /> : <Hash />}
                    <b>{c.name}</b>
                    {c.private && <LockKeyhole className="privateMark" />}
                    {c.listenOnly && <Headphones className="privateMark" />}
                    {session.mentioned(c) ? (
                      <span className="mentionBadge" title="有人提到了你">
                        @
                      </span>
                    ) : (
                      unread && <i title="有未读消息" />
                    )}
                  </button>
                  {(profile.owner || profile.roles?.admin) &&
                    !c.listenOnly &&
                    !['lobby', 'general'].includes(c.id) && (
                      <button
                        className="icon editChannel"
                        title={'编辑频道 ' + c.name}
                        onClick={() => manage({ kind, channel: c })}
                      >
                        <Pencil />
                      </button>
                    )}
                </div>
                {voice && online.filter((n) => location(n) === c.id).map(person)}
              </div>
            )
          })}
      </>
    )
  }
  return (
    <aside className="roster">
      <div className="banner">
        <Stars />
        <Planet />
        <div className="ridge" />
        <b>SquadHub</b>
        <span>{new URL(session.api.base).hostname}</span>
      </div>
      <div className="people">
        {section('text')}
        {section('voice')}
        {other.length > 0 && (
          <>
            <div className="line sectionName">在线 · {other.length}</div>
            {other.map(person)}
          </>
        )}
        {offline.length > 0 && (
          <>
            <button
              className="line sectionName fold"
              aria-expanded={showOffline}
              onClick={() => setOffline(!showOffline)}
            >
              离线 · {offline.length}
              <ChevronDown />
            </button>
            {showOffline &&
              offline.map((name) => (
                <div key={name} className="member off">
                  <button className="person" onClick={() => edit(name)}>
                    <Avatar index={profile.members.indexOf(name)} />
                    <b>{name}</b>
                    <Send />
                  </button>
                </div>
              ))}
          </>
        )}
      </div>
      <ClientUpdate />
      {session.updateAvailable && (
        <button
          className="webUpdate"
          title="刷新会中断当前语音、直播和传输，可以稍后再点"
          onClick={() => window.location.reload()}
        >
          有新版本，点击刷新
        </button>
      )}
      <footer className="console">
        <div className="connection">
          <div>
            <SignalBars session={session} id={profile.user} />
            <strong>
              {session.switching
                ? '正在切换语音'
                : connected
                  ? '语音已连接'
                  : session.voiceId
                    ? '正在重连'
                    : '未连接语音'}
            </strong>
            <small>{session.connection(profile.user).path}</small>
            <em className="host">{new URL(session.api.base).hostname}</em>
          </div>
          <span>
            {session.current?.name || '选择语音频道加入'}
            {v.listenOnly
              ? ' · 仅收听'
              : v.camera
                ? ' · 摄像头'
                : v.sharing
                  ? ' · 正在共享'
                  : v.ptt
                    ? ' · ' + keyName(session.keys.bindings.talk)
                    : ''}
          </span>
          <button className="icon" aria-label="快捷键" title="快捷键" onClick={() => settings('keys')}>
            <Keyboard />
          </button>
        </div>
        {controls}
        <div className="me">
          <Avatar index={profile.members.indexOf(profile.user)} online={session.online} />
          <div>
            <b>{profile.user}</b>
            <small>{self.isMicrophoneEnabled ? '麦克风已开启' : '麦克风已静音'}</small>
          </div>
          <button
            className="icon gear"
            title="用户设置"
            aria-label="用户设置"
            onClick={() => settings('audio')}
          >
            <Settings />
          </button>
        </div>
      </footer>
    </aside>
  )
}

export function MemberPanel({
  id,
  session,
  send,
  close,
}: {
  id: string
  session: Session
  send: () => void
  close: () => void
}) {
  const { voice: v, profile } = session
  const online = session.bus.remoteParticipants.has(id)
  return (
    <Modal title="小队成员" close={close}>
      <div className="userLabel">
        <Avatar index={profile.members.indexOf(id)} online={online} />
        <b>{id}</b>
        <small>{online ? '在线' : '离线'}</small>
      </div>
      {online && <SignalBars session={session} id={id} detail />}
      {v.room.remoteParticipants.has(id) &&
        [false, true].map((game) => (
          <label className="volume" key={String(game)}>
            <div className="line">
              <span>
                {game ? <MonitorPlay /> : <Mic />}
                {game ? '游戏音量' : '人声音量'}
              </span>
              <b>{Math.round(v.level(id, game) * 100)}%</b>
            </div>
            <input
              type="range"
              min="0"
              max="100"
              value={v.level(id, game) * 100}
              onChange={(e) => v.setLevel(id, game, +e.target.value / 100)}
            />
          </label>
        ))}
      <button className="primary full" onClick={send}>
        <Send />
        发文件
      </button>
    </Modal>
  )
}
