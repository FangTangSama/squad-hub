import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { Track, ConnectionState } from 'livekit-client'
import {
  Activity,
  ArrowDownToLine,
  ArrowRight,
  AudioLines,
  Check,
  ChevronDown,
  Cloud,
  CloudOff,
  File,
  FolderOpen,
  Headphones,
  HeadphoneOff,
  KeyRound,
  Link2,
  LogOut,
  Maximize,
  Mic,
  MicOff,
  MonitorPlay,
  MonitorUp,
  Play,
  Radio,
  Send,
  SlidersHorizontal,
  Square,
  Volume2,
  X,
  Keyboard,
  Eye,
  EyeOff,
  RefreshCw,
} from 'lucide-react'
import { Voice, presets, desktop } from './room'
import { API, download, format, message, type Profile, type Stored, type Status } from './files'
import { Direct, type Incoming } from './direct'
import { windows, windowList } from './audio'
import './style.css'

type Session = { voice: Voice; api: API; profile: Profile }
function Brand() {
  return (
    <strong className="brand">
      <AudioLines size={27} strokeWidth={3} />
      SquadHub
    </strong>
  )
}
function Sky() {
  return (
    <svg className="sky" viewBox="0 0 600 500" preserveAspectRatio="xMidYMax slice" aria-hidden>
      <defs>
        <linearGradient id="horizon" x2="0" y2="1">
          <stop stopColor="#171d28" />
          <stop offset=".56" stopColor="#40545a" />
          <stop offset=".85" stopColor="#a6bd86" />
        </linearGradient>
        <pattern id="grain" width="4" height="4" patternUnits="userSpaceOnUse">
          <circle r=".6" fill="#10151c" />
        </pattern>
        <radialGradient id="glow">
          <stop stopColor="#cbff96" stopOpacity=".32" />
          <stop offset="1" stopColor="#cbff96" stopOpacity="0" />
        </radialGradient>
      </defs>
      <path fill="url(#horizon)" d="M0 0H600V500H0z" />
      <circle fill="url(#glow)" cx="381" cy="286" r="214" />
      {Array.from({ length: 97 }, (_, i) => (
        <circle
          key={i}
          cx={(i * 137) % 601}
          cy={(i * i * 17) % 270}
          r={i % 6 === 0 ? 1 : 0.55}
          fill="white"
          opacity=".53"
        />
      ))}
      <circle cx="381" cy="286" r="84" fill="#d3ffa0" />
      <path
        fill="#657876"
        d="M0 350L114 280 172 307 245 259 300 294 350 307 427 265 540 327 600 298V500H0"
      />
      <path fill="#405559" d="M0 280L132 355 217 315 292 349 391 308 433 327 544 247 600 286V500H0" />
      <path fill="#2d4248" d="M0 383L82 341 160 327 258 384 347 354 409 373 539 312 600 362V500H0" />
      <path fill="#1c2a33" d="M0 323L130 388 254 424 366 384 442 394 600 311V500H0" />
      <g stroke="#c9fa96" strokeWidth="1.6" fill="none" opacity=".8">
        {[16, 30, 45].map((r) => (
          <path
            key={r}
            d={
              'M ' +
              (175 - r * 0.72) +
              ' ' +
              (237 - r * 0.7) +
              ' a ' +
              r +
              ' ' +
              r +
              ' 0 0 0 0 ' +
              r * 1.4 +
              ' M ' +
              (175 + r * 0.72) +
              ' ' +
              (237 - r * 0.7) +
              ' a ' +
              r +
              ' ' +
              r +
              ' 0 0 1 0 ' +
              r * 1.4
            }
          />
        ))}
      </g>
      <path
        d="M175 238L156 377H194ZM164 316H186L160 345H191L164 316M161 352H190M168 294H182"
        fill="none"
        stroke="#101921"
        strokeWidth="4"
      />
      <circle cx="175" cy="237" r="5" fill="#b4fa74" />
      <path fill="#111a23" d="M0 391L112 363 179 357 268 401 406 462 600 397V500H0" />
      {Array.from({ length: 100 }, (_, i) => {
        const x = i * 6.4
        const y = x < 180 ? 402 - x * 0.2 : Math.min(365 + (x - 180) * 0.53, 478 - (x - 400) * 0.39)
        return (
          <path
            key={i}
            transform={'translate(' + x + ',' + y + ') scale(' + ((i % 9) * 0.07 + 0.28) + ')'}
            fill="#111a23"
            d="M0 -50L-7 -27H-4L-12 -11H-8L-15 6H15L8 -11H12L4 -27H7Z"
          />
        )
      })}
      <path fill="#0e151e" d="M0 400L190 455 310 465 462 432 600 363V500H0" />
      <path fill="url(#grain)" d="M0 0H600V500H0z" />
    </svg>
  )
}
function Login({ join }: { join: (url: string, key: string) => Promise<void> }) {
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [show, setShow] = useState(false)
  const [url, setURL] = useState(
    desktop || location.port === '5173' ? (localStorage.getItem('server') ?? '') : location.origin,
  )
  const [key, setKey] = useState('')
  async function submit(e: FormEvent) {
    e.preventDefault()
    setError('')
    setBusy(true)
    try {
      await join(url.trim(), key.trim())
    } catch (e) {
      setError(message(e))
      setBusy(false)
    }
  }
  return (
    <main className="login">
      <section className="welcome">
        <div className="art">
          <Sky />
          <Brand />
          <div className="caption">
            <span className="tag">PRIVATE CHANNEL</span>
            <h1>小队集合</h1>
          </div>
        </div>
        <form onSubmit={submit}>
          <div className="eyebrow">
            <Radio size={16} /> SQUAD VOICE
          </div>
          <h2>加入语音频道</h2>
          <p>使用队长发给你的地址和个人密钥。</p>
          <label>
            服务器地址
            <div className="entry">
              <Link2 size={17} />
              <input
                type="url"
                value={url}
                required
                placeholder="https://mini.你的网络.ts.net"
                onChange={(e) => setURL(e.target.value)}
              />
            </div>
          </label>
          <label>
            个人密钥
            <div className="entry">
              <KeyRound size={17} />
              <input
                required
                autoComplete="off"
                placeholder="粘贴成员密钥"
                value={key}
                onChange={(e) => setKey(e.target.value)}
                type={show ? 'text' : 'password'}
              />
              <button type="button" aria-label="显示或隐藏密钥" onClick={() => setShow(!show)}>
                {show ? <EyeOff /> : <Eye />}
              </button>
            </div>
          </label>
          {error && (
            <div role="alert" className="error">
              {error}
            </div>
          )}
          <button className="primary full" disabled={busy}>
            {busy ? '正在连接…' : '加入小队'}
            <ArrowRight size={18} />
          </button>
          <small>
            <MicOff size={14} /> 入场默认静音，密钥仅在本次连接使用
          </small>
        </form>
      </section>
    </main>
  )
}
function Modal({ title, close, children }: { title: string; close: () => void; children: ReactNode }) {
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close()
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [close])
  return (
    <div className="shade" onClick={close}>
      <section className="modal" role="dialog" aria-label={title} onClick={(e) => e.stopPropagation()}>
        <div className="line">
          <h3>{title}</h3>
          <button aria-label="关闭" onClick={close}>
            <X />
          </button>
        </div>
        {children}
      </section>
    </div>
  )
}
function Stage({ v, open }: { v: Voice; open: () => void }) {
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
  if (!track && !v.watching)
    return (
      <div className="emptyStage">
        <Sky />
        <div className="centerAction">
          <h2>语音频道已连接</h2>
          <p>从成员列表选择直播，或分享你的游戏。</p>
          <button className="primary" onClick={open}>
            <MonitorUp />
            共享画面
          </button>
        </div>
      </div>
    )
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
        <p>正在订阅画面…</p>
      )}
      <div className="overlay">
        <b className="live">LIVE</b>
        {v.watching || '我的预览'}
        <span>{stats}</span>
        <button title="全屏" onClick={() => void video.current?.requestFullscreen()}>
          <Maximize />
        </button>
        {v.watching && (
          <button title="停止观看" onClick={() => v.select('')}>
            <X />
          </button>
        )}
      </div>
    </div>
  )
}

function Hub({
  session,
  leave,
  notice,
}: {
  session: Session
  leave: () => void
  notice: (t: string) => void
}) {
  const { voice: v, api, profile } = session
  const self = v.room.localParticipant
  const others = profile.members.filter((n) => n !== profile.user)
  const peers = v.room.remoteParticipants
  const [tab, setTab] = useState<'voice' | 'files'>('voice'),
    [expand, setExpand] = useState('')
  const [dialog, setDialog] = useState(''),
    [quality, setQuality] = useState(0),
    [rate, setRate] = useState(25),
    [sound, setSound] = useState(true)
  const [to, setTo] = useState(others[0] ?? ''),
    [files, setFiles] = useState<Stored[]>([]),
    [storage, setStorage] = useState(profile.storage)
  const [play, setPlay] = useState(''),
    [incoming, setIncoming] = useState<Incoming>()
  const [offline, setOffline] = useState<globalThis.File>()
  const [progress, setProgress] = useState<{ label: string; n: number; total: number }>()
  const direct = useRef<Direct | null>(null),
    busy = useRef(false),
    abort = useRef<AbortController | null>(null),
    picker = useRef<HTMLInputElement>(null)
  const update: Status = (label, n, total) => {
    busy.current = true
    setProgress({ label, n, total })
  }
  const finish = (s: string) => {
    abort.current = null
    busy.current = false
    setProgress(undefined)
    notice(s)
  }
  const reload = () =>
    api
      .list()
      .then((r) => {
        setFiles(r.files)
        setStorage(r.storage)
      })
      .catch((e) => notice(message(e)))
  useEffect(() => {
    const d = new Direct(
      v.room,
      update,
      (i) => {
        setIncoming(i)
        if (i) busy.current = true
      },
      finish,
      () => busy.current,
    )
    direct.current = d
    return () => {
      d.dispose()
      abort.current?.abort()
    }
  }, [v])
  useEffect(() => {
    if (tab !== 'files') return
    void reload()
    const timer = setInterval(reload, 15000)
    return () => clearInterval(timer)
  }, [tab])
  const job = async (fn: (s: AbortSignal) => Promise<void>, label: string) => {
    if (busy.current) return
    const c = (abort.current = new AbortController())
    update('准备传输', 0, 0)
    try {
      await fn(c.signal)
      finish(label)
      void reload()
    } catch (e) {
      finish(c.signal.aborted ? '已暂停，重选同一文件可续传' : message(e))
    }
  }
  const send = (f: globalThis.File) => {
    if (!to || busy.current) return
    if (peers.has(to)) {
      update('准备直传', 0, f.size)
      void direct.current!.send(f, to).catch((e) => finish(message(e)))
    } else {
      setOffline(f)
    }
  }
  const close = () => {
    setDialog('')
    setPlay('')
  }
  const live = Array.from(peers.values()).filter((p) => p.getTrackPublication(Track.Source.ScreenShare))
  const mic = self.isMicrophoneEnabled
  const [sources, setSources] = useState<[number, string][]>([]),
    [pid, setPid] = useState(0)
  const showShare = () => {
    setPid(0)
    setSources([])
    setDialog('share')
    if (windows)
      void windowList()
        .then(setSources)
        .catch((e) => notice(message(e)))
  }
  return (
    <main className="app">
      <header>
        <Brand />
        <nav>
          <button className={tab === 'voice' ? 'active' : ''} onClick={() => setTab('voice')}>
            <Radio />
            语音频道
          </button>
          <button className={tab === 'files' ? 'active' : ''} onClick={() => setTab('files')}>
            <FolderOpen />
            文件传输{progress && <i />}
          </button>
        </nav>
        <div className="connection">
          <Activity />
          {v.room.state === ConnectionState.Connected ? '已连接' : '重新连接中'}
        </div>
      </header>
      <div className="layout">
        <aside>
          <div className="line">
            <h4>小队成员</h4>
            <span className="count">
              {peers.size + 1} / {profile.members.length}
            </span>
          </div>
          {[profile.user, ...others].map((id, i) => {
            const mine = i === 0,
              p = mine ? self : peers.get(id),
              sharing = p?.getTrackPublication(Track.Source.ScreenShare)
            return (
              <section
                key={id}
                className={'member ' + (!p ? 'off ' : '') + (id === v.watching ? 'watching' : '')}
              >
                <button
                  className="person"
                  disabled={mine}
                  onClick={() => setExpand(expand === id ? '' : id)}
                >
                  <span
                    className={
                      'avatar tone' +
                      (profile.members.indexOf(id) % 4) +
                      (p?.isSpeaking ? ' speaking' : '')
                    }
                  >
                    {Array.from(id)[0]}
                  </span>
                  <b>
                    {id}
                    {mine && <small>　我</small>}
                  </b>
                  {p ? p.isMicrophoneEnabled ? <Mic /> : <MicOff /> : <small>离线</small>}
                  {!mine && <ChevronDown size={14} />}
                </button>
                {sharing && !mine && (
                  <button
                    className="watch"
                    onClick={() => {
                      v.select(v.watching === id ? '' : id)
                      setTab('voice')
                    }}
                  >
                    <MonitorPlay />
                    {v.watching === id ? '停止观看' : '观看直播'}
                  </button>
                )}
                {expand === id && (
                  <div className="options">
                    {p &&
                      [false, true].map((game) => (
                        <label key={String(game)}>
                          <span>
                            {game ? '游戏音量' : '人声音量'} {Math.round(v.level(id, game) * 100)}%
                          </span>
                          <input
                            type="range"
                            min="0"
                            max="100"
                            value={v.level(id, game) * 100}
                            onChange={(e) => v.setLevel(id, game, +e.target.value / 100)}
                          />
                        </label>
                      ))}
                    <button
                      onClick={() => {
                        setTo(id)
                        setTab('files')
                      }}
                    >
                      <Send />
                      发文件
                    </button>
                  </div>
                )}
              </section>
            )
          })}
          <button className="keys" onClick={() => setDialog('keys')}>
            <Keyboard /> 快捷键与按键说话
          </button>
        </aside>
        <section className="panel">
          {tab === 'voice' ? (
            <>
              <div className="line">
                <h3>小队大厅</h3>
                <span className="muted">{live.length + Number(v.sharing)} 路直播</span>
              </div>
              <Stage v={v} open={showShare} />
              <div className="line sub">
                <span>
                  {v.sharing
                    ? v.gameAudio
                      ? '共享中 · 画面和应用声音'
                      : '共享中 · 仅画面'
                    : v.ptt
                      ? '按住 F8 说话'
                      : mic
                        ? '麦克风已开启'
                        : '麦克风已静音'}
                </span>
                {!v.room.canPlaybackAudio && (
                  <button onClick={() => void v.room.startAudio()}>
                    <Volume2 />
                    启用声音
                  </button>
                )}
                {v.sharing && (
                  <button
                    onClick={() => {
                      v.select('')
                    }}
                  >
                    我的预览
                  </button>
                )}
              </div>
            </>
          ) : (
            <div className="files">
              <div className="line">
                <h3>文件传输</h3>
                <button title="刷新" onClick={() => void reload()}>
                  <RefreshCw />
                </button>
              </div>
              <div className="send">
                <div className="line">
                  <label>
                    发给{' '}
                    <select aria-label="收件人" value={to} onChange={(e) => setTo(e.target.value)}>
                      {others.map((n) => (
                        <option key={n} value={n}>
                          {n}
                        </option>
                      ))}
                    </select>
                  </label>
                  <button
                    className="primary"
                    disabled={!!progress || !!incoming || !to || (!peers.has(to) && !storage)}
                    onClick={() => picker.current?.click()}
                  >
                    <Send />
                    {peers.has(to) ? '选择文件直传' : '选择离线文件'}
                  </button>
                </div>
                <input
                  type="file"
                  hidden
                  ref={picker}
                  onChange={(e) => {
                    const f = e.target.files?.[0]
                    if (f) send(f)
                    e.target.value = ''
                  }}
                />
                <p>
                  {peers.has(to) ? (
                    <>
                      <Link2 />
                      对方在线，文件直接发送到对方设备。直连失败时不会自动上传。
                    </>
                  ) : (
                    <>
                      <Cloud />
                      对方离线，文件将保存在服务器，双方均可下载。
                    </>
                  )}
                </p>
              </div>
              <div className="line">
                <h4>服务器文件</h4>
                <small>
                  {storage ? (
                    <>
                      <Cloud /> 存储在线
                    </>
                  ) : (
                    <>
                      <CloudOff /> 存储盘未连接
                    </>
                  )}
                </small>
              </div>
              {!files.length && (
                <div className="emptyFiles">
                  <FolderOpen size={34} />
                  <p>还没有离线文件</p>
                  <small>在线直传的文件只保存在接收设备。</small>
                </div>
              )}
              {files.map((f) => (
                <div key={f.ID} className="file">
                  <File />
                  <div>
                    <b>{f.Name}</b>
                    <small>
                      {format(f.Size)} · {f.Sender} → {f.Recipient} ·{' '}
                      {new Date(f.Created * 1000).toLocaleDateString()}
                    </small>
                  </div>
                  {/\.(mp4|webm|mov|m4v)$/i.test(f.Name) && (
                    <button
                      title="播放"
                      onClick={() =>
                        api
                          .link(f.ID)
                          .then((s) => {
                            setPlay(s)
                            setDialog('play')
                          })
                          .catch((e) => notice(message(e)))
                      }
                    >
                      <Play />
                    </button>
                  )}
                  <button
                    title="下载"
                    disabled={!!progress || !storage}
                    onClick={() => void job((s) => download(api, f, update, s), '下载操作已完成')}
                  >
                    <ArrowDownToLine />
                  </button>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
      {progress && (
        <div className="progress">
          <b>{progress.label}</b>
          <progress value={progress.n} max={progress.total || 1} />
          <span>
            {format(progress.n)} / {format(progress.total)}
          </span>
          <button
            onClick={() => (abort.current ? abort.current.abort() : direct.current?.cancel())}
            title="取消传输"
          >
            <X />
          </button>
        </div>
      )}
      <footer>
        <button className={mic ? 'on' : ''} disabled={v.ptt} onClick={() => v.mic(!mic)}>
          {mic ? <Mic /> : <MicOff />}
          {v.ptt ? '按住 F8' : mic ? '静音' : '开麦'}
        </button>
        <button className={v.deaf ? 'red' : ''} onClick={() => v.deafen()}>
          {v.deaf ? <HeadphoneOff /> : <Headphones />}
          {v.deaf ? '恢复声音' : '耳机静音'}
        </button>
        <button
          className={v.sharing ? 'red' : 'primary'}
          onClick={() => (v.sharing ? void v.stopShare() : showShare())}
        >
          {v.sharing ? <Square /> : <MonitorUp />}
          {v.sharing ? '停止共享' : '共享画面'}
        </button>
        <button title="快捷键" onClick={() => setDialog('keys')}>
          <SlidersHorizontal />
        </button>
        <button className="red leave" onClick={leave}>
          <LogOut />
          离开
        </button>
      </footer>
      {dialog === 'share' && (
        <Modal title="共享画面" close={close}>
          <p>选择清晰度和码率上限，实际画质会随网络调整。</p>
          <div className="choices">
            {presets.map((p, i) => (
              <button
                key={i}
                className={quality === i ? 'on' : ''}
                onClick={() => {
                  setQuality(i)
                  setRate(p.mbps)
                }}
              >
                {p.height}p{p.fps}
              </button>
            ))}
          </div>
          <label className="line">
            码率上限 <b>{rate} Mbps</b>
          </label>
          <input type="range" min="2" max="25" value={rate} onChange={(e) => setRate(+e.target.value)} />
          <label className="check">
            <input type="checkbox" checked={sound} onChange={(e) => setSound(e.target.checked)} />
            同时分享窗口声音
          </label>
          {windows && sound && (
            <label className="line">
              声音来源
              <select aria-label="声音来源" value={pid} onChange={(e) => setPid(+e.target.value)}>
                <option value={0}>跟随系统窗口选择</option>
                {sources.map(([id, name]) => (
                  <option key={id + name} value={id}>
                    {name} · {id}
                  </option>
                ))}
              </select>
            </label>
          )}
          <p>
            {!sound
              ? '只共享画面，不采集应用声音。'
              : pid
                ? '将通过 WASAPI 采集所选应用及子进程声音。下一步请选择相同游戏的画面。'
                : '在系统弹窗中选择游戏窗口并勾选分享音频。若系统不支持，将只共享画面。'}
          </p>
          <button
            className="primary full"
            onClick={() => {
              close()
              void v.share(quality, sound, rate, pid).catch((e) => notice(message(e)))
            }}
          >
            选择窗口
            <ArrowRight />
          </button>
        </Modal>
      )}
      {dialog === 'keys' && (
        <Modal title="快捷键与按键说话" close={close}>
          <p>
            {desktop
              ? '全局快捷键在后台也有效，使用前请检查游戏按键冲突。'
              : '浏览器模式下请用底部按钮。全局快捷键需要桌面客户端。'}
          </p>
          <div className="line">
            <span>按住 F8 说话</span>
            <button disabled={!desktop} className={v.ptt ? 'on' : ''} onClick={() => void v.togglePTT()}>
              {v.ptt ? (
                <>
                  <Check />
                  已启用
                </>
              ) : (
                '启用'
              )}
            </button>
          </div>
          <p>
            麦克风开关 <kbd>Ctrl / ⌘ + Shift + M</kbd>
          </p>
          <p>
            耳机静音 <kbd>Ctrl / ⌘ + Shift + D</kbd>
          </p>
        </Modal>
      )}
      {dialog === 'play' && (
        <Modal title="在线播放" close={close}>
          <video
            src={play}
            autoPlay
            controls
            onError={() => notice('此视频格式无法播放或链接已过期，请重新打开或下载原文件')}
          />
        </Modal>
      )}
      {offline && (
        <Modal title="离线投递" close={() => setOffline(undefined)}>
          <p>
            {offline.name} · {format(offline.size)}
          </p>
          <p>
            {peers.has(to)
              ? to + ' 已上线，可以直接传输。'
              : to + ' 当前离线。确认后文件会持久保存在小队服务器上。'}
          </p>
          <button
            className="primary full"
            onClick={() => {
              setOffline(undefined)
              if (peers.has(to)) send(offline)
              else
                void job(
                  (s) => api.upload(offline, to, update, s, () => peers.has(to)),
                  '离线文件已送达服务器',
                )
            }}
          >
            {peers.has(to) ? '改用直传' : '确认离线投递'}
          </button>
        </Modal>
      )}
      {incoming && (
        <Modal title={incoming.from + ' 想给你发送文件'} close={() => direct.current?.cancel()}>
          <p>
            {incoming.name} · {format(incoming.size)}
          </p>
          <p>直传文件只保存在你的设备。续传时选择已有的部分文件。</p>
          <button className="primary full" onClick={() => void direct.current?.accept()}>
            接收并保存
          </button>
        </Modal>
      )}
    </main>
  )
}
function App() {
  const [session, setSession] = useState<Session>(),
    [toast, setToast] = useState('')
  const [, tick] = useState(0)
  const notice = (s: string) => setToast(s)
  useEffect(() => {
    const t = setTimeout(() => setToast(''), 7000)
    return () => clearTimeout(t)
  }, [toast])
  const join = async (url: string, key: string) => {
    const api = new API(url, key),
      profile = await api.join()
    const voice = new Voice(() => tick((n) => n + 1), notice)
    try {
      await voice.connect(api.base.replace(/^http/, 'ws'), profile.token)
      if (voice.closed) throw Error('连接已关闭')
      localStorage.setItem('server', api.base)
      setSession({ voice, api, profile })
    } catch (e) {
      await voice.leave()
      throw e
    }
  }
  const leave = () => {
    if (session && !session.voice.closed) void session.voice.leave()
    setSession(undefined)
  }
  useEffect(() => {
    if (session?.voice.closed) {
      setSession(undefined)
      notice('语音频道已断开，请重新连接')
    }
  })
  return (
    <>
      {session ? <Hub session={session} leave={leave} notice={notice} /> : <Login join={join} />}
      {toast && (
        <button className="toast" role="status" onClick={() => setToast('')}>
          {toast}
          <X />
        </button>
      )}
    </>
  )
}
createRoot(document.getElementById('root')!).render(<App />)
