import { useRef, useState, useEffect } from 'react'
import { Track, ConnectionState } from 'livekit-client'
import {
  ChevronDown,
  Headphones,
  Keyboard,
  Maximize,
  Mic,
  MicOff,
  MonitorPlay,
  Radio,
  Send,
  Settings,
  Signal,
  SlidersHorizontal,
  Volume2,
  X,
} from 'lucide-react'
import type { Session } from './account'
import type { Voice } from './room'
import { Avatar, Stars, Planet, theme } from './art'
import { Modal } from './options'

function Player({ v }: { v: Voice }) {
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
        <p>正在加载画面…</p>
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
          const sharing = !!p.getTrackPublication(Track.Source.ScreenShare)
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
              {sharing ? (
                <span className="live">
                  <Radio />
                  直播中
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
  home: () => void
  tab: string
}
export function Roster({ session, watch, edit, settings, home, tab }: RosterProps) {
  const { profile, voice: v } = session
  const peers = v.room.remoteParticipants
  const [showOffline, setOffline] = useState(true)
  const self = v.room.localParticipant
  const online = [profile.user, ...profile.members.filter((n) => peers.has(n))]
  const offline = profile.members.filter((n) => n !== profile.user && !peers.has(n))
  const connected = v.room.state === ConnectionState.Connected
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
        <div className="line sectionName">
          语音频道
          <span>
            {online.length} / {profile.members.length}
          </span>
        </div>
        <button
          className={'channel ' + (tab === 'voice' ? 'selected' : '')}
          onClick={home}
          aria-label="语音频道"
        >
          <Volume2 />
          小队大厅
        </button>
        {online.map((id, i) => {
          const mine = id === profile.user,
            p = mine ? self : peers.get(id)!
          const live = p.getTrackPublication(Track.Source.ScreenShare)
          return (
            <div key={id} className={'member ' + (v.watching === id ? 'watching' : '')}>
              <button
                className={'person ' + (p.isSpeaking && p.isMicrophoneEnabled ? 'talking' : '')}
                onClick={() => (mine ? settings('device') : edit(id))}
              >
                <Avatar index={profile.members.indexOf(id)} />
                <b>{id}</b>
                {mine && <small>我</small>}
                {mine && v.deaf && <Headphones />}
                {!p.isMicrophoneEnabled && <MicOff />}
              </button>
              {live && !mine && (
                <button className="watch" onClick={() => watch(v.watching === id ? '' : id)}>
                  <MonitorPlay />
                  {v.watching === id ? '停止观看' : '观看直播'}
                </button>
              )}
              {live && mine && (
                <button className="watch" onClick={() => watch('')}>
                  <MonitorPlay />
                  我的预览
                </button>
              )}
            </div>
          )
        })}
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
      <div className="connection">
        <div>
          <Signal />
          <strong>{connected ? '语音已连接' : '正在重连'}</strong>
        </div>
        <span>
          {v.sharing
            ? v.gameAudio
              ? '共享画面和应用声音'
              : '共享中 · 仅画面'
            : v.ptt
              ? '按住 F8 说话'
              : '小队大厅'}
        </span>
        <button className="icon" aria-label="快捷键" title="快捷键" onClick={() => settings('keys')}>
          <Keyboard />
        </button>
      </div>
      <div className="me">
        <Avatar index={profile.members.indexOf(profile.user)} online={connected} />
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
  const online = v.room.remoteParticipants.has(id)
  return (
    <Modal title="小队成员" close={close}>
      <div className="userLabel">
        <Avatar index={profile.members.indexOf(id)} online={online} />
        <b>{id}</b>
        <small>{online ? '在线' : '离线'}</small>
      </div>
      {online &&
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
