import { useRef, useState, useEffect } from 'react'
import { Track, ConnectionState } from 'livekit-client'
import {
  ChevronDown,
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
import { Stars, Planet, theme } from './art'
import { MemberAvatar } from './member-avatar'
import { Modal } from './options'
import { RoleSettings } from './roles'
import { ClientUpdate } from './updates'

export function Player({ v }: { v: Voice }) {
  const video = useRef<HTMLVideoElement>(null),
    track = v.video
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
      const fps =
        last && f >= frames ? ' · ' + Math.round(((f - frames) * 1000) / (now - last)) + ' FPS' : ''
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
  return (
    <div className="stage">
      {track ? (
        <video
          ref={video}
          autoPlay
          playsInline
          muted
          onDoubleClick={() => void video.current?.requestFullscreen()}
        />
      ) : (
        <p>{v.videoPaused ? '游戏模式已暂停后台画面，返回窗口后恢复' : '正在加载画面…'}</p>
      )}
      <div className="overlay">
        <b className="live">LIVE</b>
        {v.watching || '我的预览'}
        <span>{stats}</span>
        <button title="全屏" onClick={() => void video.current?.requestFullscreen()}>
          <Maximize />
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
export function Stage({
  session,
  edit,
  select,
  settings,
}: {
  session: Session
  edit: (id: string) => void
  select: (id: string) => void
  settings: () => void
}) {
  const { voice: v, profile } = session
  const self = v.room.localParticipant
  const list = [self, ...v.room.remoteParticipants.values()]
  const cinema = v.sharing || !!v.watching
  return (
    <div className={'floor ' + (cinema ? 'cinema' : '')}>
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
                <MemberAvatar session={session} id={name} />
              </div>
              <div className="nameplate">
                {speaking && <Bars />}
                <b>{session.memberLabel(name)}</b>
                {!p.isMicrophoneEnabled && <MicOff />}
              </div>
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
      {detail && <span>{source}连接{grade} · 到服务器{path}</span>}
    </span>
  )
}

export function Roster({ session, watch, edit, settings, choose, manage, tab, textId }: RosterProps) {
  const { profile, voice: v } = session
  const peers = v.room.remoteParticipants
  const all = session.bus.remoteParticipants
  const [showOffline, setOffline] = useState(true)
  const self = v.room.localParticipant
  const [drag, setDrag] = useState<{ id: string; source: string }>()
  const [hover, setHover] = useState('')
  const targets = drag ? session.moveTargets(drag.id, drag.source) : []
  function clearDrag() {
    setDrag(undefined)
    setHover('')
  }
  const online = [profile.user, ...profile.members.filter((n) => all.has(n) || peers.has(n))]
  const offline = profile.members.filter((n) => !online.includes(n))
  const connected = !!session.voiceId && v.room.state === ConnectionState.Connected
  const location = (id: string) => session.voiceLocation(id)
  function person(id: string) {
    const mine = id === profile.user,
      p = mine ? self : peers.get(id)
    const live = p && streamOf(p)
    const source = location(id)
    const movable = session.moveTargets(id, source).length > 0
    const game = session.gameFor(id)
    return (
      <div key={id} className={'member ' + (v.watching === id ? 'watching' : '')}>
        <button
          className={'person ' + (p?.isSpeaking && p.isMicrophoneEnabled ? 'talking' : '')}
          draggable={movable}
          onDragStart={e => {
            if (!movable) return e.preventDefault()
            e.dataTransfer.effectAllowed = 'move'
            e.dataTransfer.setData('application/x-hubspace-member', 'voice')
            setDrag({ id, source })
          }}
          onDragEnd={clearDrag}
          onClick={() => (mine ? settings('device') : edit(id))}
        >
          <span className="memberFace">
            <MemberAvatar session={session} id={id} />
            <SignalBars session={session} id={id} />
          </span>
          <b>{session.memberLabel(id)}</b>
          {mine && <small>我</small>}
          {game && <small className="currentGame" title={'正在玩：' + game}>{game}</small>}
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
          .filter((c) => c.kind === kind && !c.direct)
          .map((c) => {
            const joined = voice && session.voiceId === c.id
            const selected = voice ? joined && tab === 'voice' : tab === 'chat' && c.id === textId
            const unread = !voice && session.unread(c)
            const droppable = targets.includes(c)
            return (
              <div key={c.id} className="channelGroup">
                <div
                  onDragOver={e => {
                    if (!droppable) return
                    e.preventDefault()
                    e.dataTransfer.dropEffect = 'move'
                    setHover(c.id)
                  }}
                  onDragLeave={e => {
                    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setHover('')
                  }}
                  onDrop={e => {
                    if (!drag || !droppable) return
                    e.preventDefault()
                    clearDrag()
                    void session.moveMember(drag.id, drag.source, c.id)
                  }}
                  className={
                    'channelRow' +
                    (droppable && hover === c.id ? ' moveTarget' : '') +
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
                    {session.mentioned(c) ? <span className="mentionBadge" title="有人提到了你">@</span>
                      : unread && <i title="有未读消息" />}
                  </button>
                  {(profile.owner || profile.roles?.admin) && !c.listenOnly && !['lobby', 'general'].includes(c.id) && (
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
  const chats = session.channels.filter(c => c.direct)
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
        {chats.length > 0 && <>
          <div className="line sectionName">私聊</div>
          {chats.map(c => {
            const unread = session.unread(c)
            const current = tab === 'chat' && textId === c.id
            return <div className={'channelRow' + (current ? ' selected' : '') + (unread ? ' unread' : '')} key={c.id}>
              <button className="channel" onClick={() => choose(c)} aria-label={'打开与 ' + c.direct + ' 的私聊'}
                aria-current={current ? 'page' : undefined}>
                <MemberAvatar session={session} id={c.direct!} />
                <b>{session.memberLabel(c.direct!)}</b>
                {unread && <span className="mentionBadge" title="有未读私聊">•</span>}
              </button>
            </div>
          })}
        </>}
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
                    <MemberAvatar session={session} id={name} />
                    <b>{session.memberLabel(name)}</b>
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
      <div className="me">
        <MemberAvatar session={session} id={profile.user} online={session.online} />
        <div>
          <b>{session.memberLabel(profile.user)}</b>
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
    </aside>
  )
}

export function MemberPanel({
  id,
  session,
  send,
  direct,
  close,
}: {
  id: string
  session: Session
  send: () => void
  direct: () => Promise<void>
  close: () => void
}) {
  const { voice: v, profile } = session
  const online = session.bus.remoteParticipants.has(id)
  const source = session.voiceLocation(id)
  const targets = session.moveTargets(id, source)
  const [opening, setOpening] = useState(false)
  return (
    <Modal title="小队成员" close={close}>
      <div className="userLabel">
        <MemberAvatar session={session} id={id} online={online} />
        <b>{session.memberLabel(id)}</b>
        <small>{online ? '在线' : '离线'}</small>
      </div>
      {online && <SignalBars session={session} id={id} detail />}
      {targets.length > 0 && (
        <label className="moveMember">移动到
          <select aria-label={'移动 ' + id + ' 到'} value="" onChange={e => {
            if (!e.target.value) return
            void session.moveMember(id, source, e.target.value)
            close()
          }}>
            <option value="" disabled>选择语音频道</option>
            {targets.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </label>
      )}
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
      {profile.owner && profile.roles?.canMove && id !== profile.user &&
        <RoleSettings key={id} session={session} member={id} />}
      {profile.roles?.direct && id !== profile.user && <button className="primary full" disabled={opening} onClick={() => {
        setOpening(true)
        void direct().finally(() => setOpening(false))
      }}>{opening ? '打开私聊中…' : '发私聊'}</button>}
      <button className="primary full" onClick={send}>
        <Send />
        发文件
      </button>
    </Modal>
  )
}
