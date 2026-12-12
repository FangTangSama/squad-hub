import { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Track } from 'livekit-client'
import {
  ArrowDownToLine,
  ArrowRight,
  Cloud,
  CloudOff,
  File,
  FolderOpen,
  HeadphoneOff,
  Headphones,
  Link2,
  Mic,
  MicOff,
  MonitorUp,
  Play,
  RefreshCw,
  Send,
  Square,
  X,
  Volume2,
  Bell,
  BellOff,
  PhoneOff,
  Users,
  Settings as Gear,
  Radio,
  AudioLines,
  Check,
} from 'lucide-react'
import { Account, type HubProps } from './account'
import { MemberPanel, Roster, Stage } from './lobby'
import { Modal, Settings } from './options'
import { chimes, type Effects } from './cues'
import { presets } from './room'
import { download, format, message, type Stored, type Status } from './files'
import { Direct, type Incoming } from './direct'
import { windows, windowList } from './audio'
import mark from '../mark.svg'
import './style.css'

function Hub({ session, leave, forget, notice }: HubProps) {
  const [side, setSide] = useState(() => innerWidth > 700)
  const [page, setPage] = useState<'audio' | 'keys' | 'device'>('audio')
  const [effects, setEffects] = useState(chimes.prefs)
  function change(settings: Partial<Effects>) {
    chimes.set(settings)
    setEffects(chimes.prefs)
  }
  function configure(page: 'audio' | 'keys' | 'device') {
    setPage(page)
    setDialog('settings')
  }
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
      chimes.play('saved')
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
  function openTab(next: 'voice' | 'files') {
    setTab(next)
    if (innerWidth <= 700) setSide(false)
  }
  function watch(id: string) {
    v.select(id)
    openTab('voice')
  }
  const cueTitle = effects.muted ? '开启提示音' : '关闭提示音'
  const micLabel = v.ptt ? '按住 F8 说话' : mic ? '静音' : '开麦'
  const deafLabel = v.deaf ? '恢复声音' : '耳机静音'
  const liveCount = live.length + Number(v.sharing)
  return (
    <main
      className={'app ' + (side ? 'withSide' : '')}
      onPointerDown={() => {
        if (!v.room.canPlaybackAudio) void v.room.startAudio().catch(() => {})
      }}
    >
      <nav className="rail" aria-label="主导航">
        <button
          className="hubMark"
          aria-label="小队首页"
          title="小队大厅"
          aria-current={tab === 'voice' ? 'page' : undefined}
          onClick={() => openTab('voice')}
        >
          <img src={mark} alt="" />
        </button>
        <span className="divider" />
        <button
          className="railButton"
          aria-label="文件传输"
          title="文件传输"
          aria-current={tab === 'files' ? 'page' : undefined}
          onClick={() => openTab('files')}
        >
          <FolderOpen />
          {progress && <i />}
        </button>
        <span className="spacer" />
        <button
          className="railBottom"
          aria-label={cueTitle}
          title={cueTitle}
          onClick={() => {
            change({ muted: !effects.muted })
            if (effects.muted) chimes.play('on')
          }}
        >
          {effects.muted ? <BellOff /> : <Bell />}
        </button>
        {!side && (
          <button
            className="railBottom gear"
            aria-label="用户设置"
            title="用户设置"
            onClick={() => configure('audio')}
          >
            <Gear />
          </button>
        )}
      </nav>
      {side && (
        <>
          <button className="curtain" onClick={() => setSide(false)} aria-label="收起侧栏" />
          <Roster
            session={session}
            watch={watch}
            edit={setExpand}
            settings={configure}
            home={() => openTab('voice')}
            tab={tab}
          />
        </>
      )}
      <section className="mainPane">
        <header>
          <button
            className="icon panelToggle"
            title="成员列表"
            aria-label="成员列表"
            aria-pressed={side}
            onClick={() => setSide(!side)}
          >
            <Users />
          </button>
          <span className="vertical" />
          <h2>
            {tab === 'files' ? (
              <>
                <FolderOpen />
                文件传输
              </>
            ) : (
              <>
                <Volume2 />
                小队大厅
              </>
            )}
          </h2>
          {liveCount > 0 && (
            <span className="streamCount">
              <Radio />
              {liveCount} 路直播
            </span>
          )}
          <span className="spacer" />
          {!v.room.canPlaybackAudio && (
            <button className="enableAudio" onClick={() => void v.room.startAudio()}>
              <Volume2 />
              启用声音
            </button>
          )}
          <span className="onlineCount">
            <i />
            {peers.size + 1} 人在线
          </span>
          <button
            className="icon"
            aria-label="声音设置"
            title="声音设置"
            onClick={() => configure('audio')}
          >
            <AudioLines />
          </button>
        </header>
        {tab === 'voice' ? (
          <Stage session={session} edit={setExpand} select={watch} settings={() => configure('audio')} />
        ) : (
          <div className="files">
            <div className="line">
              <h3>发送文件</h3>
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
          <div className="dock">
            <button
              className={'call ' + (mic ? '' : 'muted')}
              aria-label={micLabel}
              title={micLabel}
              data-tip={micLabel}
              disabled={v.ptt}
              onClick={() => v.mic(!mic)}
            >
              {mic ? <Mic /> : <MicOff />}
              {v.ptt && <small>F8</small>}
            </button>
            <button
              className={'call ' + (v.deaf ? 'muted' : '')}
              aria-label={deafLabel}
              title={deafLabel}
              data-tip={deafLabel}
              onClick={() => v.deafen()}
            >
              {v.deaf ? <HeadphoneOff /> : <Headphones />}
            </button>
            <button
              className={'sendScreen ' + (v.sharing ? 'stop' : '')}
              onClick={() => (v.sharing ? void v.stopShare() : showShare())}
            >
              {v.sharing ? <Square /> : <MonitorUp />}
              {v.sharing ? '停止共享' : '共享画面'}
            </button>
            <span className="vertical" />
            <button
              className="hang"
              aria-label="离开频道"
              data-tip="离开频道"
              title="离开频道"
              onClick={leave}
            >
              <PhoneOff />
            </button>
          </div>
        </footer>
      </section>
      {expand && (
        <MemberPanel
          id={expand}
          session={session}
          close={() => setExpand('')}
          send={() => {
            setTo(expand)
            openTab('files')
            setExpand('')
          }}
        />
      )}
      {dialog === 'settings' && <Settings {...{ session, forget, change, close }} initial={page} />}
      {dialog === 'share' && (
        <Modal title="共享画面" close={close}>
          <p>选择清晰度和码率上限，实际画质会随网络调整。</p>
          <div className="choices">
            {presets.map((p, i) => (
              <button
                key={i}
                aria-pressed={quality === i}
                onClick={() => {
                  setQuality(i)
                  setRate(p.mbps)
                }}
              >
                {p.height}p{p.fps}
              </button>
            ))}
          </div>
          <label className="line" htmlFor="rate">
            码率上限 <b>{rate} Mbps</b>
          </label>
          <input
            id="rate"
            type="range"
            min="2"
            max="25"
            value={rate}
            onChange={(e) => setRate(+e.target.value)}
          />
          <label className="check">
            <input type="checkbox" checked={sound} onChange={(e) => setSound(e.target.checked)} />
            <span>
              <Check />
            </span>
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
      {dialog === 'play' && (
        <Modal title="在线播放" close={close} wide>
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
createRoot(document.getElementById('root')!).render(<Account>{(props) => <Hub {...props} />}</Account>)
