import './themes'
import { useEffect, useRef, useState, type CSSProperties } from 'react'
import { createRoot } from 'react-dom/client'
import { listen } from '@tauri-apps/api/event'
import { streamOf } from './room'
import { Chat } from './chat'
import { BoardPanel, ChannelEditor, type Editor } from './channels'
import type { Channel } from './session'
import { keyName } from './keys'
import {
  ArrowRight,
  Cloud,
  FolderOpen,
  Hash,
  MessageSquare,
  Video,
  Music2,
  Phone,
  HeadphoneOff,
  Headphones,
  Link2,
  Mic,
  MicOff,
  MonitorUp,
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
import { ServerCountdown } from './updates'
import { MemberPanel, Roster, Stage, Player } from './lobby'
import { Modal, Settings } from './options'
import { chimes, type Effects } from './cues'
import { preference } from './device'
import { restoreStreamChoice } from './quality'
import { presets, saveCodec, storedCodec, type StreamCodec } from './room'
import { TransferHistory, useTransfers, type Transfer } from './transfer-history'
import { FileInbox, useFileList } from './file-inbox'
import { download, format, message, type Status } from './files'
import { Direct, type Incoming } from './direct'
import { windows, windowList } from './audio'
import { Mark } from './art'
import { Splitter, useWidth } from './resize'
import { withViewTransition } from './themes'
import './style.css'
import './channels.css'
import './shell.css'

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
  const streamTelemetry = v.telemetry
  const self = v.room.localParticipant
  const others = profile.members.filter((n) => n !== profile.user)
  const peers = session.bus.remoteParticipants
  const inVoice = !!session.voiceId && !session.switching
  const [sideWidth, setSideWidth] = useWidth('squadhub.side')
  const [pinWidth, setPinWidth] = useWidth('squadhub.pin')
  useEffect(() => {
    if (!windows) return
    const background = () => session.setBackground(true)
    const update = () => session.setBackground(document.hidden || !document.hasFocus())
    // WebView2 can keep the document visible while the native tray window is hidden.
    const unlisten = listen<boolean>('squad-background', ({ payload }) =>
      session.setBackground(payload),
    ).catch(() => undefined)
    window.addEventListener('blur', background)
    window.addEventListener('focus', update)
    document.addEventListener('visibilitychange', update)
    update()
    return () => {
      window.removeEventListener('blur', background)
      window.removeEventListener('focus', update)
      document.removeEventListener('visibilitychange', update)
      void unlisten.then((remove) => remove?.())
    }
  }, [session])
  const [textId, setTextId] = useState('general')
  const textChannel =
    session.channels.find((c) => c.kind === 'text' && c.id === textId) ??
    session.channels.find((c) => c.id === 'general')!
  const [editor, manage] = useState<Editor>()
  const [cameraBusy, cameraLock] = useState(false)
  const unread = session.channels.some((c) => c.kind === 'text' && session.unread(c))
  const [tab, setTab] = useState<'voice' | 'files' | 'chat'>(inVoice ? 'voice' : 'chat'),
    [expand, setExpand] = useState('')
  const streamKey = 'squadhub.share.v1.' + presets[0].height
  const [choice, setChoice] = useState(() => restoreStreamChoice(preference(streamKey), presets))
  const { quality, rate, simulcast } = choice
  function changeStream(patch: Partial<typeof choice>) {
    const next = { ...choice, ...patch }
    const { height, fps } = presets[next.quality]
    setChoice(next)
    preference(streamKey, JSON.stringify({ height, fps, rate: next.rate, simulcast: next.simulcast }))
  }
  const [dialog, setDialog] = useState(''),
    [sound, setSound] = useState(true),
    [codec, setCodec] = useState<StreamCodec>(storedCodec)
  const [to, setTo] = useState(others[0] ?? '')
  const transfers = useTransfers(api.base, profile.user)
  const [resend, setResend] = useState<Transfer>()
  const fileList = useFileList(session, tab === 'files')
  const { storage, reload } = fileList
  const [play, setPlay] = useState(''),
    [incoming, setIncoming] = useState<Incoming>()
  const [offline, setOffline] = useState<globalThis.File>()
  const [progress, setProgress] = useState<{ label: string; n: number; total: number }>()
  const direct = useRef<Direct | null>(null),
    abort = useRef<AbortController | null>(null),
    picker = useRef<HTMLInputElement>(null)
  const update: Status = (label, n, total) => {
    session.markFileBusy()
    setProgress({ label, n, total })
  }
  const finish = (s: string) => {
    session.endTransfer()
    abort.current = null
    setProgress(undefined)
    notice(s)
  }
  useEffect(() => {
    const d = new Direct(
      session.bus,
      update,
      (i) => {
        setIncoming(i)
        if (i) session.markFileBusy()
      },
      finish,
      () => session.filesBlocked,
      () => session.beginTransfer(),
      transfers,
    )
    direct.current = d
    return () => {
      d.dispose()
      abort.current?.abort()
    }
  }, [session])
  useEffect(() => {
    if (!inVoice && (dialog === 'share' || dialog === 'board')) setDialog('')
    if (!session.switching && !session.voiceId && tab === 'voice') setTab('chat')
    if (textId !== textChannel.id) setTextId(textChannel.id)
  }, [inVoice, session.switching, session.voiceId, tab, textChannel.id, textId, dialog])
  const job = async (fn: (s: AbortSignal) => Promise<void | {browser: boolean; path?: string}>, label: string, entry: Transfer) => {
    if (session.filesBlocked) return
    const c = (abort.current = new AbortController())
    transfers.begin(entry)
    update('准备传输', 0, 0)
    try {
      const result = await fn(c.signal)
      transfers.finish(result?.browser ? 'browser' : result ? 'saved' : 'stored', result?.path)
      if (!result?.browser) chimes.play('saved')
      finish(result?.browser ? '已交给浏览器下载' : label)
      void reload()
    } catch (e) {
      transfers.finish(c.signal.aborted ? 'paused' : message(e) === '已取消接收' || (e instanceof DOMException && e.name === 'AbortError') ? 'cancelled' : 'failed')
      finish(c.signal.aborted ? '已暂停，重选同一文件可续传' : message(e))
    }
  }
  const send = (f: globalThis.File) => {
    if (!to || session.filesBlocked) return
    if (!session.online) {
      notice('小队连接正在恢复，文件尚未发送')
      return
    }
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
  const live = Array.from(v.room.remoteParticipants.values()).filter(streamOf)
  const mic = self.isMicrophoneEnabled
  const [sources, setSources] = useState<[number, string][]>([]),
    [pid, setPid] = useState(0)
  const refreshSources = () => {
    if (!windows) return
    void windowList()
      .then(setSources)
      .catch((e) => notice(message(e)))
  }
  const showShare = () => {
    if (session.videoLimited) return notice('服务端繁忙，暂不新开视频')
    setPid(windows ? -1 : 0)
    setSources([])
    setDialog('share')
    refreshSources()
  }
  function openTab(next: 'voice' | 'files' | 'chat') {
    const apply = () => {
      setTab(next)
      if (innerWidth <= 700) setSide(false)
    }
    if (next !== tab) withViewTransition(apply)
    else apply()
  }
  async function choose(c: Channel) {
    if (c.kind === 'text') {
      setTextId(c.id)
      openTab('chat')
    } else if (c.id === session.voiceId || (await session.move(c.id))) openTab('voice')
  }
  async function camera() {
    if (cameraBusy || (session.videoLimited && !v.camera)) return
    cameraLock(true)
    try {
      if (v.camera) await v.stopShare()
      else {
        await v.shareCamera()
        if (!v.closed) openTab('voice')
      }
    } catch (e) {
      notice(message(e))
    } finally {
      cameraLock(false)
    }
  }
  function watch(id: string) {
    v.select(id)
    openTab('voice')
  }
  const cueTitle = effects.muted ? '开启提示音' : '关闭提示音'
  const micLabel = v.listenOnly
    ? '仅收听'
    : v.ptt
      ? '按住 ' + keyName(session.keys.bindings.talk) + ' 说话'
      : mic
        ? '静音'
        : '开麦'
  const deafLabel = v.deaf ? '恢复声音' : '耳机静音'
  const liveCount = live.length + Number(v.sharing)
  // While a stream fills the stage, the controls float over it instead of the sidebar.
  const cinema = tab === 'voice' && (v.sharing || !!v.watching)
  const controls = inVoice ? (
    <div className="dock">
      <button
        className={'call ' + (mic ? '' : 'muted')}
        aria-label={micLabel}
        title={micLabel}
        data-tip={micLabel}
        disabled={v.ptt || v.listenOnly}
        onClick={() => v.toggleMic()}
      >
        {mic ? <Mic /> : <MicOff />}
        {v.ptt && !v.listenOnly && <small>{keyName(session.keys.bindings.talk)}</small>}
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
        className="call"
        title="声音板"
        data-tip="声音板"
        aria-label="声音板"
        onClick={() => setDialog('board')}
      >
        <Music2 />
      </button>
      {v.listenOnly ? (
        <span className="listenBadge">仅收听</span>
      ) : (
        <>
          <button
            className={'call' + (v.camera ? ' recording' : '')}
            aria-pressed={v.camera}
            aria-label={v.camera ? '关闭摄像头' : '开启摄像头'}
            data-tip={v.camera ? '关闭摄像头' : v.sharing ? '请先停止屏幕共享' : '开启摄像头'}
            title={v.camera ? '关闭摄像头' : '开启摄像头'}
            disabled={cameraBusy || (!v.camera && (v.sharing || session.videoLimited))}
            onClick={() => void camera()}
          >
            <Video />
          </button>
          <button
            className={'sendScreen ' + (v.sharing && !v.camera ? 'stop' : '')}
            disabled={cameraBusy || v.camera || (session.videoLimited && !v.sharing)}
            title={v.camera ? '请先关闭摄像头' : v.sharing ? '停止共享' : '共享画面'}
            onClick={() => (v.sharing ? void v.stopShare() : showShare())}
          >
            {v.sharing && !v.camera ? <Square /> : <MonitorUp />}
            <span>{v.sharing && !v.camera ? '停止共享' : '共享画面'}</span>
          </button>
        </>
      )}
      <span className="vertical" />
      <button
        className="hang"
        aria-label="离开频道"
        data-tip="离开频道"
        title="离开频道"
        onClick={() => void session.move('')}
      >
        <PhoneOff />
      </button>
    </div>
  ) : (
    <button
      className="joinVoice"
      disabled={session.switching}
      onClick={() => void choose(session.channels.find((c) => c.id === 'lobby')!)}
    >
      <Phone />
      {session.switching ? '正在切换语音…' : '加入小队大厅'}
    </button>
  )
  return (
    <main
      className={'app ' + (side ? 'withSide' : '') + (session.saving ? ' reduce' : '')}
      data-view={tab}
      style={sideWidth ? ({ '--side-w': sideWidth + 'px' } as CSSProperties) : undefined}
      data-game-mode={session.saving ? 'background' : session.gameMode ? 'ready' : undefined}
      onPointerDown={() => {
        if (inVoice && !v.room.canPlaybackAudio) void v.room.startAudio().catch(() => {})
      }}
    >
      <header>
        <nav className="rail" aria-label="主导航">
          <Mark className="brandMark" />
          <div className="modes">
            <button
              className="hubMark"
              aria-label="小队首页"
              title={session.current?.name ?? '加入小队大厅'}
              aria-current={tab === 'voice' ? 'page' : undefined}
              onClick={() => void choose(session.current ?? session.channels.find((c) => c.id === 'lobby')!)}
            >
              <Volume2 />
              <span>语音</span>
            </button>
            <button
              className="railButton"
              aria-label="文字聊天"
              title="文字聊天"
              aria-current={tab === 'chat' ? 'page' : undefined}
              onClick={() => openTab('chat')}
            >
              <MessageSquare />
              <span>聊天</span>
              {unread && <i />}
            </button>
            <button
              className="railButton"
              aria-label="文件传输"
              title="文件传输"
              aria-current={tab === 'files' ? 'page' : undefined}
              onClick={() => openTab('files')}
            >
              <FolderOpen />
              <span>文件</span>
              {progress && <i />}
            </button>
          </div>
        </nav>
        <div className="bar">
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
            ) : tab === 'chat' ? (
              <>
                <Hash />
                <b>{textChannel.direct ? session.memberLabel(textChannel.direct) : textChannel.name}</b>
              </>
            ) : (
              <>
                <Volume2 />
                <b>{session.current?.name ?? '连接语音中'}</b>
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
          {session.syncing && (
            <div className="syncing" role="status">
              {session.retryPending ? (
                <button onClick={session.retryChannels} title="频道同步中断，将自动重试">
                  重试同步
                </button>
              ) : '正在同步频道…'}
            </div>
          )}
          {inVoice && !v.room.canPlaybackAudio && (
            <button className="enableAudio" onClick={() => void v.room.startAudio()}>
              <Volume2 />
              启用声音
            </button>
          )}
          {session.gameMode && (
            <span className="gameStatus" title="游戏模式">
              {session.saving ? '后台省资源' : '游戏模式'}
            </span>
          )}
          <span className="onlineCount">
            <i />
            {peers.size + 1} 人在线
          </span>
          <button
            className="icon cueToggle"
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
              className="icon gear"
              aria-label="用户设置"
              title="用户设置"
              onClick={() => configure('audio')}
            >
              <Gear />
            </button>
          )}
          <button className="icon" aria-label="声音设置" title="声音设置" onClick={() => configure('audio')}>
            <AudioLines />
          </button>
        </div>
      </header>
      {side && (
        <>
          <button className="curtain" onClick={() => setSide(false)} aria-label="收起侧栏" />
          <Roster
            session={session}
            watch={watch}
            edit={setExpand}
            settings={configure}
            choose={(c) => void choose(c)}
            manage={manage}
            textId={textChannel.id}
            tab={tab}
            controls={cinema ? undefined : controls}
          />
          <Splitter
            label="调整侧栏宽度"
            className="sideSplit"
            width={sideWidth}
            min={240}
            max={(box) => Math.min(400, box.width * 0.42)}
            box={(handle) => handle.closest('.app')}
            set={setSideWidth}
          />
        </>
      )}
      <section className="mainPane">
        {session.videoProtection?.phase === 'warning' && (
          <p className="videoProtection" role="status">
            服务端视频压力持续偏高，请优先保留语音并减少直播画质或路数。
          </p>
        )}
        {session.videoLimited && (
          <p className="videoProtection" role="status">
            服务端正在保护语音，暂不新开视频。恢复后如仍不能开播，请重新加入语音房。
          </p>
        )}
        <ServerCountdown session={session} />
        {streamTelemetry && (
          <div
            className="streamQuality"
            role="status"
            data-limited={streamTelemetry.reason !== 'none'}
            title={streamTelemetry.encoder ? '编码器：' + streamTelemetry.encoder : undefined}
          >
            <Radio />
            <b className="tabular">
              目标 {streamTelemetry.target.height}p{streamTelemetry.target.fps} · {streamTelemetry.height
                ? <>{streamTelemetry.width}×{streamTelemetry.height} · {streamTelemetry.fps} FPS</>
                : '等待发送'}
            </b>
            <span className="tabular">
              {streamTelemetry.mbps > 0 ? streamTelemetry.mbps.toFixed(1) + ' Mbps' : '等待码率数据'}
              {streamTelemetry.hardware === true
                ? ' · 硬编'
                : streamTelemetry.hardware === false
                  ? ' · 软编' + (streamTelemetry.encoder ? '(' + streamTelemetry.encoder.slice(0, 12) + ')' : '')
                  : streamTelemetry.encoder
                    ? ' · ' + streamTelemetry.encoder.slice(0, 18)
                    : ''}
            </span>
            {streamTelemetry.reason !== 'none' && (
              <strong>
                {
                  {
                    bandwidth: streamTelemetry.lowOnly ? '上行受限，当前仅省流层有新帧' : '上行带宽受限',
                    cpu: '编码负载偏高',
                    other: '编码受限',
                    none: '',
                  }[streamTelemetry.reason]
                }
              </strong>
            )}
            {windows && v.sharing && !v.camera && (
              <label className="streamAudioWrap">
                <Volume2 />
                <select
                  className="streamAudioPick"
                  aria-label="切换直播声音来源"
                  disabled={v.audioSwitching}
                  value={v.shareAudioPid}
                  onFocus={refreshSources}
                  onMouseDown={refreshSources}
                  onChange={(e) => void v.switchShareAudio(+e.target.value)}
                >
                  <option value={-1}>系统声音 · 排除 SquadHub</option>
                  <option value={0}>关闭直播声音</option>
                  {sources.length > 0 && (
                    <optgroup label="只录单个应用">
                      {sources.map(([id, name]) => (
                        <option key={id} value={id}>
                          {name}
                        </option>
                      ))}
                    </optgroup>
                  )}
                </select>
              </label>
            )}
          </div>
        )}
        {tab === 'voice' ? (
          <Stage
            session={session}
            edit={setExpand}
            select={watch}
            settings={() => configure('audio')}
            controls={cinema ? controls : undefined}
          />
        ) : tab === 'chat' ? (
          <div
            className="chatPane"
            style={pinWidth ? ({ '--pin-w': pinWidth + 'px' } as CSSProperties) : undefined}
          >
            {inVoice && v.watching && (
              <div className="pinnedStream">
                <Player v={v} />
                <div className="line">
                  <b>{session.memberLabel(v.watching)}</b>
                  <button onClick={() => openTab('voice')}>返回语音房</button>
                  <button className="icon" title="停止观看直播" onClick={() => v.select('')}>
                    <X />
                  </button>
                </div>
              </div>
            )}
            {inVoice && v.watching && (
              <Splitter
                label="调整直播和聊天的宽度"
                className="pinSplit"
                width={pinWidth}
                min={300}
                max={(box) => box.width - 320}
                box={(handle) => handle.closest('.chatPane')}
                set={setPinWidth}
              />
            )}
            <Chat key={textChannel.id} session={session} channel={textChannel} />
          </div>
        ) : (
          <div className="files">
            <div className="line">
              <h3>发送文件</h3>
              <button title="刷新" disabled={fileList.loading} onClick={reload}>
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
                        {session.memberLabel(n)}
                      </option>
                    ))}
                  </select>
                </label>
                <button
                  className="primary"
                  disabled={
                    !!progress || !!incoming || !session.online || !to || (!peers.has(to) && !storage)
                  }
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
            <TransferHistory log={transfers} members={others} busy={!!progress || !!incoming || !session.online}
              label={peer => session.memberLabel(peer)} notice={notice}
              retry={entry => { setTo(entry.peer); setResend(entry) }} />
            <FileInbox
              session={session}
              list={fileList}
              busy={!!progress}
              play={f => void api.link(f.ID).then(url => {
                setPlay(url)
                setDialog('play')
              }).catch(e => notice(message(e)))}
              save={f => void job(
                signal => download(api, f, update, signal, () => session.beginTransfer()),
                '下载操作已完成',
                { name: f.Name, size: f.Size, peer: f.Sender === profile.user ? '' : f.Sender, kind: 'download' },
              )}
            />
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
        {!side && !cinema && <footer>{controls}</footer>}
      </section>
      {expand && (
        <MemberPanel
          id={expand}
          session={session}
          close={() => setExpand('')}
          direct={async () => {
            try {
              const chat = await session.openDirect(expand)
              setExpand('')
              void choose(chat)
            } catch (e) {
              notice(message(e))
            }
          }}
          send={() => {
            setTo(expand)
            openTab('files')
            setExpand('')
          }}
        />
      )}
      {editor && (
        <ChannelEditor session={session} editor={editor} close={() => manage(undefined)} done={notice} />
      )}
      {dialog === 'board' && inVoice && <BoardPanel session={session} close={close} />}
      {dialog === 'settings' && <Settings {...{ session, leave, forget, change, close }} initial={page} />}
      {dialog === 'share' && (
        <Modal title="共享画面" close={close}>
          <p>
            本机会记住画质、码率和省流层设置。上行受限时优先降帧和码率，所选档位保持不变。
          </p>
          <div className="choices">
            {presets.map((p, i) => (
              <button
                key={i}
                aria-pressed={quality === i}
                onClick={() => {
                  changeStream({ quality: i, rate: p.mbps })
                }}
              >
                {p.height}p{p.fps}
              </button>
            ))}
          </div>
          <label className="line">
            视频编码
            <select
              aria-label="视频编码"
              value={codec}
              onChange={(e) => {
                const next = e.target.value as StreamCodec
                setCodec(next)
                saveCodec(next)
              }}
            >
              <option value="h264">H.264（通用默认）</option>
              <option value="av1">AV1（40系/780M 硬编推荐，省码率）</option>
              <option value="vp9">VP9（高分屏幕清晰度好）</option>
            </select>
          </label>
          <label className="line" htmlFor="rate">
            码率上限 <b>{rate} Mbps</b>
          </label>
          <input
            id="rate"
            type="range"
            min="2"
            max="25"
            value={rate}
            onChange={(e) => changeStream({ rate: +e.target.value })}
          />
          <label className="check">
            <input type="checkbox" checked={sound} onChange={(e) => setSound(e.target.checked)} />
            <span>
              <Check />
            </span>
            同时分享声音
          </label>
          <label className="check">
            <input type="checkbox" checked={simulcast} onChange={(e) => changeStream({ simulcast: e.target.checked })} />
            <span>
              <Check />
            </span>
            为弱网观众增加省流层
          </label>
          <p>
            {!simulcast
              ? '只发主层，适合上行有限时优先保留分辨率。弱网观众可能卡顿。'
              : codec === 'h264'
                ? '观众可独立降档。额外编码会占用上行，带宽不足时浏览器可能暂停主层，所有人暂时只收到省流层。'
                : '此编码可能只提供单层画面。需要观众独立降档时建议选择 H.264。'}
          </p>
          {windows && sound && (
            <label className="line">
              声音来源
              <select
                aria-label="声音来源"
                value={pid}
                onFocus={refreshSources}
                onChange={(e) => setPid(+e.target.value)}
              >
                <option value={-1}>系统声音，排除 SquadHub</option>
                <optgroup label="只录单个应用（正在出声的排在前面）">
                  {sources.map(([id, name]) => (
                    <option key={id} value={id}>
                      {name}
                    </option>
                  ))}
                </optgroup>
              </select>
            </label>
          )}
          <p>
            {!sound
              ? '只共享画面，不采集应用声音。'
              : pid === -1
                ? '会分享其他应用和通知的声音。只想分享游戏时，请在高级选项中选择游戏窗口。'
                : pid
                  ? '将通过 WASAPI 采集所选应用及子进程声音。下一步请选择相同游戏的画面。'
                  : '在系统弹窗中选择游戏窗口并勾选分享音频。若系统不支持，将只共享画面。'}
          </p>
          <button
            className="primary full"
            onClick={() => {
              close()
              if (session.videoLimited) return notice('服务端繁忙，暂不新开视频')
              void v.share(quality, sound, rate, pid, simulcast, codec).catch((e) => notice(message(e)))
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
      {resend && (
        <Modal title={'重新发送给 ' + session.memberLabel(resend.peer)} close={() => setResend(undefined)}>
          <p>{resend.name} · {format(resend.size)}</p>
          <p>记录不保存文件内容。请重新选择原文件，名称和大小匹配后将发给上面的成员。</p>
          <input type="file" aria-label="重选原文件" onChange={e => {
            const f = e.target.files?.[0]
            e.target.value = ''
            if (!f) return
            if (f.name !== resend.name || f.size !== resend.size) return notice('文件名或大小不一致，请选择原文件')
            if (to !== resend.peer || !others.includes(to)) return notice('收件人已变更，请重新选择')
            setResend(undefined)
            send(f)
          }} />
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
                void job(async (s) => {
                  await session.beginTransfer()
                  await api.upload(offline, to, update, s, () => !session.online || peers.has(to))
                }, '离线文件已送达服务器', {name: offline.name, size: offline.size, peer: to, kind: 'upload'})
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
