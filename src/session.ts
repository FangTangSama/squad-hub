import { Room, RoomEvent, ConnectionState, ConnectionQuality, DisconnectReason } from 'livekit-client'
import { chimes } from './cues'
import { preference } from './device'
import { windows } from './audio'
import { invoke } from '@tauri-apps/api/core'
import { listen, type UnlistenFn } from '@tauri-apps/api/event'
import { defaultGames, parseGames } from './games'
import {
  speakingNames,
  SpeakerQueue,
  overlayColorsForTheme,
  clampOverlayOpacity,
  type OverlayCorner,
  type OverlaySelfStatus,
  type OverlayStyle,
} from './speakers'
import { storedTheme } from './themes'
import { API, type Profile, message, RequestError } from './files'
import { Hotkeys } from './keys'
import { desktop, Voice } from './room'
import { version as webVersion } from '../package.json'
import verifiedGames from '../server/game_titles.json'

export type Channel = {
  id: string
  kind: 'text' | 'voice'
  direct?: string
  name: string
  private: boolean
  members?: string[]
  version: number
  last: number
  mentionable?: string[]
  lastMention?: number
  change: number
  listeners?: string[]
  listenOnly: boolean
}
type VoiceMove = {
  id: string; actor: string; source: string; sourceVersion: number
  destination: string; destinationVersion: number; sid: string
}
type VideoProtection = {
  phase: 'off' | 'normal' | 'warning' | 'video-limited' | 'unknown'
  notice?: string
  affected?: boolean
  rtpMbps?: number
  mediaCPUCores?: number
}
type PublicGame = { title: string; sid: string }
const knownGames = new Set(verifiedGames)
const gamePollMs = 12000
type Directory = { nicknames?: Record<string,string>; avatars?: Record<string,string>; roster?: string[]; move?: VoiceMove; roles?: Profile['roles']; serverVersion?: string; revision: string; channels: Channel[] }

export class Session {
  // This room never carries media. File signalling and presence survive voice switches.
  bus = new Room({ adaptiveStream: false, dynacast: false })
  voice: Voice
  voiceId = ''
  private voiceVersion = 0
  private revision = ''
  channels: Channel[] = []
  remembered = false
  switching = false
  installing = false
  // Covers preparation, save dialogs and peer invitations, even on old hubs
  // without transfer leases. Only the two edges should rerender Account.
  fileBusy = false
  markFileBusy() {
    if (this.fileBusy || this.closed) return
    this.fileBusy = true
    this.refresh()
  }
  get filesBlocked() {
    return this.fileBusy || this.installing || this.closed
  }
  closed = false
  syncing = true
  updateAvailable = false
  keys: Hotkeys
  overlay = windows && preference('squadhub.overlay') === 'true'
  overlayCorner: OverlayCorner = (() => {
    const v = preference('squadhub.overlay.corner')
    return v === 'top-right' || v === 'bottom-left' || v === 'bottom-right' ? v : 'top-left'
  })()
  overlayOpacity: number = (() => {
    const n = Number(preference('squadhub.overlay.opacity'))
    return Number.isFinite(n) && n >= 50 && n <= 100 ? Math.round(n) : 92
  })()
  overlaySelfStatus = preference('squadhub.overlay.selfStatus') === 'true'
  manualMode = windows && preference('squadhub.gameMode') === 'true'
  autoGames = windows && preference('squadhub.autoGames') === 'true'
  games = preference('squadhub.games') ?? defaultGames.join(', ')
  excludedGames = preference('squadhub.excludedGames') || ''
  shareGame = windows && preference('squadhub.shareGame') === 'true'
  private nativeGame = ''
  private gameStates: Record<string, PublicGame> = {}
  private gameStateAt = 0
  private gameTimer?: number
  videoProtection?: VideoProtection
  private videoProtectionTimer?: number
  private videoProtectionNotice = ''
  get videoLimited() { return this.videoProtection?.phase === 'video-limited' }
  private async pollVideoProtection() {
    if (this.closed) return
    try {
      const res = await this.api.request('/api/overload', 'GET', {}, undefined,
        AbortSignal.any([this.stop.signal, AbortSignal.timeout(5000)]))
      const next: VideoProtection = await res.json()
      if (this.closed) return
      if (next.notice && next.notice !== this.videoProtectionNotice) {
        this.videoProtectionNotice = next.notice
        this.notice(next.affected ? '服务端为保语音已暂停你的一路视频' : '服务端为保语音已暂停一路视频')
      }
      this.videoProtection = next
    } catch {
      this.videoProtection = { phase: 'unknown' }
    }
    if (!this.closed) {
      this.refresh()
      this.videoProtectionTimer = window.setTimeout(() => void this.pollVideoProtection(), 5000)
    }
  }
  private gameTitleListener?: UnlistenFn
  private gameListener?: UnlistenFn
  private gameWrite = Promise.resolve()
  private gameIntent?: PublicGame
  private detected = false
  private gameChanges = Promise.resolve()
  get gameMode() {
    return this.manualMode || this.detected
  }
  private onGame(active: boolean) {
    if (this.closed || this.detected === active) return
    this.detected = active
    this.syncOverlay()
    this.applyGameMode()
  }
  gameFor(user: string) {
    if (user === this.profile.user && (!this.shareGame || !this.autoGames || !this.nativeGame)) return ''
    if (!this.online || !this.profile.members.includes(user) || Date.now() - this.gameStateAt > 25000) return ''
    const current = this.gameStates[user]
    const sid = user === this.profile.user ? this.bus.localParticipant.sid : this.bus.remoteParticipants.get(user)?.sid
    return current && current.sid === sid && knownGames.has(current.title) ? current.title : ''
  }
  setGameSharing(on: boolean) {
    if (!windows || this.closed) return
    this.shareGame = on
    preference('squadhub.shareGame', String(on))
    this.publishGame()
    this.refresh()
  }
  private publishGame(renew = false) {
    const title = !this.closed && this.online && this.autoGames && this.shareGame ? this.nativeGame : ''
    const sid = title ? this.bus.localParticipant.sid : this.gameIntent?.sid
    if (!this.profile.roles?.gameStatus || !sid) return
    if (this.gameIntent?.title === title && this.gameIntent?.sid === sid && !renew) return
    const message = { title, sid }
    this.gameIntent = title ? message : undefined
    this.gameWrite = this.gameWrite.then(async () => {
      // An in-flight request is ordered before any clear, but don't send stale
      // game titles queued during a rapid focus/account change.
      if (title && (this.closed || this.gameIntent !== message)) return
      await this.api.request('/api/game-status', 'POST', {},
        new Blob([JSON.stringify(message)], { type: 'application/json' }), AbortSignal.timeout(5000))
    }).catch(() => {})
  }
  private async pollGames() {
    if (this.closed) return
    try {
      if (this.online && this.profile.roles?.gameStatus) {
        this.publishGame(true)
        const res = await this.api.request('/api/game-status', 'GET', {}, undefined,
          AbortSignal.any([this.stop.signal, AbortSignal.timeout(5000)]))
        const seen: Record<string, PublicGame> = await res.json()
        this.gameStates = this.online ? seen : {}
        this.gameStateAt = Date.now()
      } else {
        this.gameStates = {}
      }
    } catch {
      this.gameStates = {}
    }
    if (!this.closed) {
      this.refresh()
      this.gameTimer = window.setTimeout(() => void this.pollGames(), gamePollMs)
    }
  }
  configureGames(enabled: boolean, names: string, omit = this.excludedGames) {
    const change = this.gameChanges.then(async () => {
      if (!windows || this.closed) return
      const games = enabled && names.trim() ? parseGames(names) : []
      const excluded = enabled && omit.trim() ? parseGames(omit) : []
      if (!this.gameListener && enabled) {
        this.gameListener = await listen<boolean>('squad-game', ({ payload }) => {
          if (this.autoGames) this.onGame(payload)
        })
      }
      if (!this.gameTitleListener && enabled) {
        this.gameTitleListener = await listen<string | null>('squad-game-title', ({ payload }) => {
          this.nativeGame = payload && knownGames.has(payload) ? payload : ''
          this.publishGame()
        })
      }
      if (this.closed) return
      this.autoGames = enabled
      this.nativeGame = ''
      this.publishGame()
      this.onGame(false)
      try {
        await invoke('watch_games', { games, excluded, enabled })
      } catch (e) {
        this.autoGames = false
        preference('squadhub.autoGames', 'false')
        this.onGame(false)
        this.refresh()
        throw e
      }
      if (enabled) {
        this.games = games.join(', ')
        preference('squadhub.games', this.games)
        this.excludedGames = excluded.join(', ')
        preference('squadhub.excludedGames', this.excludedGames)
      }
      preference('squadhub.autoGames', String(enabled))
      this.refresh()
    })
    this.gameChanges = change.catch(() => {})
    return change
  }
  async scanInstalledGames() {
    const result = await invoke<{ steam: number; epic: number; skipped: number }>('scan_installed_games')
    if (!this.closed && this.autoGames) await this.configureGames(true, this.games)
    return result
  }
  private background = false
  get saving() {
    return this.detected || (this.manualMode && this.background)
  }
  setGameMode(enabled: boolean) {
    this.manualMode = windows && enabled
    preference('squadhub.gameMode', String(this.manualMode))
    this.applyGameMode()
  }
  setBackground(value: boolean) {
    if (!windows || this.closed || value === this.background) return
    this.background = value
    if (this.gameMode) this.applyGameMode()
  }
  private applyGameMode() {
    this.voice.pauseVideo(this.saving)
    if (this.saving) document.querySelectorAll<HTMLVideoElement>('.chat video').forEach((v) => v.pause())
    this.refresh()
  }
  private speakers: SpeakerQueue
  drafts = new Map<string, string>()
  mediaDrafts = new Map<string, File>()
  uploads = new Map<string, AbortController>()
  private seen = new Map<string, number>()
  private stop = new AbortController()
  private updateTimer?: number
  private failures = 0
  retryPending = false
  retryChannels = () => {
    if (this.closed || !this.retryPending) return
    clearTimeout(this.updateTimer)
    void this.poll()
  }
  private pathsTimer?: number
  private maintenanceTimer?: number
  countdown?: { version: string; at: number; forced: boolean }
  onRestart?: (session: Session) => void
  private lostRoom?: { id: string; at: number }
  private paths = new Map<string, string>()
  private pathsUntil = 0
  private transfer = ''
  private presence = ''
  private readonly levels = new Map<string, number>()
  private onTheme = () => this.syncOverlay()
  constructor(
    public api: API,
    public profile: Profile,
    public refresh: () => void,
    private notice: (s: string) => void,
  ) {
    this.checkVersion(profile.serverVersion)
    this.speakers = new SpeakerQueue(
      (names, style) => invoke('speaker_overlay', style ? { names, style } : { names }),
      notice,
    )
    window.addEventListener('squadhub-theme', this.onTheme)
    this.voice = new Voice(
      () => {
        this.checkVoice()
        refresh()
      },
      notice,
      this.levels,
      this.api,
      profile.user,
    )
    this.keys = new Hotkeys(
      () => (this.voiceId && !this.switching ? this.voice : undefined),
      notice,
      refresh,
    )
    this.bus
      .on(RoomEvent.ParticipantConnected, refresh)
      .on(RoomEvent.ParticipantDisconnected, refresh)
      .on(RoomEvent.ParticipantAttributesChanged, refresh)
      .on(RoomEvent.ConnectionStateChanged, refresh)
      .on(RoomEvent.ConnectionQualityChanged, refresh)
      .on(RoomEvent.Reconnected, () => {
        this.announce()
        this.publishGame()
      })
      .on(RoomEvent.Reconnecting, () => {
        this.gameStates = {}
        this.publishGame()
        if (this.countdown && this.countdown.at - Date.now() < 15000) this.restart()
      })
      .on(RoomEvent.Disconnected, (reason) => {
        if (!this.closed) {
          if (
            reason !== DisconnectReason.DUPLICATE_IDENTITY &&
            reason !== DisconnectReason.PARTICIPANT_REMOVED &&
            reason !== DisconnectReason.CLIENT_INITIATED &&
            this.restart()
          ) return
          this.notice('小队连接已断开，请重新加入')
          void this.dispose()
        }
      })
  }
  private get ws() {
    return this.api.base.replace(/^http/, 'ws')
  }
  get current() {
    return this.channels.find((c) => c.id === this.voiceId)
  }
  setOverlay(enabled: boolean) {
    this.overlay = windows && enabled
    preference('squadhub.overlay', String(this.overlay))
    this.syncOverlay()
    this.refresh()
  }
  setOverlayCorner(corner: OverlayCorner) {
    this.overlayCorner = corner
    preference('squadhub.overlay.corner', corner)
    this.syncOverlay()
    this.refresh()
  }
  setOverlayOpacity(percent: number) {
    this.overlayOpacity = Math.max(50, Math.min(100, Math.round(percent)))
    preference('squadhub.overlay.opacity', String(this.overlayOpacity))
    this.syncOverlay()
    this.refresh()
  }
  setOverlaySelfStatus(enabled: boolean) {
    this.overlaySelfStatus = enabled
    preference('squadhub.overlay.selfStatus', String(enabled))
    this.syncOverlay()
    this.refresh()
  }
  syncOverlay() {
    if (!windows) return
    const room = this.voice.room
    const visible =
      (this.overlay || this.detected) &&
      this.voiceId &&
      !this.closed &&
      !this.switching &&
      room.state === ConnectionState.Connected
    if (!visible) {
      this.speakers.update(null)
      return
    }
    const selfStatus: OverlaySelfStatus = this.overlaySelfStatus
      ? this.voice.deaf
        ? 'deaf'
        : room.localParticipant.isMicrophoneEnabled
          ? 'mic'
          : 'muted'
      : null
    const style: OverlayStyle = {
      corner: this.overlayCorner,
      opacity: clampOverlayOpacity(this.overlayOpacity),
      ...overlayColorsForTheme(storedTheme()),
      selfStatus,
    }
    this.speakers.update(speakingNames(this.profile.members, room.remoteParticipants), style)
  }
  get online() {
    return this.bus.state === ConnectionState.Connected
  }
  async beginTransfer() {
    if (this.installing) throw Error('客户端正在更新，请稍后传输')
    if (!this.profile.boot) return // server before 0.4.1
    if (!this.online || this.closed) throw Error('小队正在重连，请稍后传输')
    const path = '/api/transfers/' + crypto.randomUUID() + '?sid=' + encodeURIComponent(this.bus.localParticipant.sid)
    this.transfer = path
    try {
      await this.api.request(path, 'POST', {}, undefined, AbortSignal.timeout(6000))
      if (this.transfer !== path || this.closed) throw Error('传输已取消')
    } catch (e) {
      if (this.transfer === path) this.transfer = ''
      void this.releaseTransfer(path)
      throw e
    }
  }
  private async releaseTransfer(path: string) {
    for (let i = 0; i < 3; i++) {
      try {
        await this.api.request(path, 'DELETE', {}, undefined, AbortSignal.timeout(5000))
        return
      } catch {
        if (this.closed) return
        await new Promise((resolve) => setTimeout(resolve, 1000))
      }
    }
  }
  endTransfer() {
    if (this.transfer) void this.releaseTransfer(this.transfer)
    this.transfer = ''
    if (this.fileBusy) {
      this.fileBusy = false
      if (!this.closed) this.refresh()
    }
  }
  private pref(id: string) {
    return 'squadhub.seen.' + JSON.stringify([this.api.base, this.profile.user, id])
  }
  unread(c: Channel) {
    return c.last > (this.seen.get(c.id) ?? 0)
  }
  mentioned(c: Channel) {
    return (c.lastMention ?? 0) > (this.seen.get(c.id) ?? 0)
  }
  mark(id: string, last: number) {
    if (last <= (this.seen.get(id) ?? 0)) return
    this.seen.set(id, last)
    preference(this.pref(id), String(last))
    this.refresh()
  }
  private checkVersion(version?: string | null) {
    // Only a same-origin web page can load a new bundle by reloading.
    if (!desktop && this.api.base === location.origin && version && version !== webVersion)
      this.updateAvailable = true
  }
  nicknames: Record<string, string> = {}
  memberLabel(id: string) {
    const nickname = Object.hasOwn(this.nicknames, id) ? this.nicknames[id] : ''
    return nickname && nickname !== id ? id + ' · ' + nickname : id
  }
  avatarVersions: Record<string,string> = {}
  private avatarCache = new Map<string,{ version: string; url?: string; pending: Promise<string | undefined> }>()
  avatar(id: string, version: string) {
    if (!version || version !== this.avatarVersions[id] || this.closed) return Promise.resolve(undefined)
    const cached = this.avatarCache.get(id)
    if (cached?.version === version) return cached.pending
    const entry = {
      version,
      url: undefined as string | undefined,
      pending: Promise.resolve(undefined) as Promise<string | undefined>,
    }
    entry.pending = this.api.request('/api/profile/avatar/' + encodeURIComponent(id) + '/' + encodeURIComponent(version),
      'GET', {}, undefined, AbortSignal.any([this.stop.signal, AbortSignal.timeout(8000)]))
      .then(async res => {
        if (res.headers.get('Content-Type') !== 'image/png') return undefined
        const blob = await res.blob()
        if (blob.size > 128 * 128 * 5 || this.closed || this.avatarCache.get(id) !== entry) return undefined
        entry.url = URL.createObjectURL(blob)
        return entry.url
      })
      .catch(() => undefined)
    this.avatarCache.set(id, entry)
    return entry.pending
  }
  private directory(d: Directory) {
    this.avatarVersions = d.avatars ?? {}
    this.nicknames = d.nicknames ?? {}
    for (const [id, entry] of this.avatarCache) {
      if (this.avatarVersions[id] !== entry.version) {
        if (entry.url) URL.revokeObjectURL(entry.url)
        this.avatarCache.delete(id)
      }
    }
    this.checkVersion(d.serverVersion)
    if (d.roster) this.profile.members = d.roster
    this.profile.roles = d.roles
    if (d.roles) this.profile.owner = d.roles.owner === this.profile.user
    this.channels = d.channels
    this.revision = d.revision
    for (const c of d.channels)
      if (c.kind === 'text' && !this.seen.has(c.id))
        this.seen.set(c.id, Number(preference(this.pref(c.id))) || 0)
    for (const id of this.drafts.keys()) if (!this.channels.some((c) => c.id === id)) this.drafts.delete(id)
    for (const id of this.mediaDrafts.keys()) {
      if (!this.channels.some((c) => c.id === id)) {
        this.uploads.get(id)?.abort()
        this.mediaDrafts.delete(id)
      }
    }
    this.checkVoice()
    const m = d.move
    if (m && this.inSource(m)) {
      const target = this.channels.find(c => c.id === m.destination && c.version === m.destinationVersion)
      if (target) void this.move(target.id, undefined, m).then(ok => {
        if (ok) this.notice(m.actor + ' 把你移到了「' + target.name + '」')
      })
    }
    this.refresh()
  }
  private inSource(m: VoiceMove) {
    return this.voiceId === m.source && this.voiceVersion === m.sourceVersion &&
      this.voice.room.state === ConnectionState.Connected && !this.voice.closed &&
      this.voice.room.localParticipant.sid === m.sid
  }
  private checkVoice() {
    this.syncOverlay()
    if (
      this.voiceId &&
      !this.switching &&
      !this.closed &&
      (this.current?.version !== this.voiceVersion || this.voice.closed)
    ) {
      if (this.voice.closed) this.lostRoom = { id: this.voiceId, at: Date.now() }
      this.notice(
        this.voice.closed ? '语音连接已断开，可以点击频道重新加入' : '频道设置已变更，已离开原语音房',
      )
      void this.move('')
    }
  }
  private announce() {
    // Other members only see public voice locations. Never announce a private room ID.
    this.presence = this.current && !this.current.private ? this.current.id : ''
    if (this.online) void this.bus.localParticipant.setAttributes({ voice: this.presence }).catch(() => {})
  }
  async start(room = 'lobby', cancel?: AbortSignal) {
    let closing: Promise<void> | undefined
    const abort = () => { closing = this.dispose() }
    cancel?.throwIfAborted()
    cancel?.addEventListener('abort', abort, { once: true })
    try {
      await this.connect(room)
      cancel?.throwIfAborted()
    } finally {
      cancel?.removeEventListener('abort', abort)
      if (closing) await closing
    }
  }
  private async connect(room: string) {
    if (!this.profile.busToken) throw Error('请先将小队服务器升级到 0.3.0')
    const signal = AbortSignal.any([this.stop.signal, AbortSignal.timeout(15000)])
    const directory = await this.api.json<Directory>('', 'GET', undefined, signal)
    signal.throwIfAborted()
    this.directory(directory)
    await this.bus.connect(this.ws, this.profile.busToken, { autoSubscribe: false })
    if (this.closed) throw Error('连接已关闭')
    if (room) await this.move(room, room === 'lobby' ? this.profile.token : undefined)
    if (this.closed) throw Error('连接已关闭')
    await this.keys.start()
    this.stop.signal.throwIfAborted()
    if (this.autoGames) {
      try {
        await this.configureGames(true, this.games)
      } catch (e) {
        this.notice('游戏识别未启用 · ' + message(e))
      }
    }
    this.stop.signal.throwIfAborted()
    this.syncing = false
    void this.poll()
    window.addEventListener('online', this.retryChannels, { signal: this.stop.signal })
    void this.pollPaths()
    void this.pollGames()
    if (this.profile.roles?.videoProtection) void this.pollVideoProtection()
    if (this.profile.boot) void this.pollMaintenance()
  }
  get previousRoom() {
    return this.voiceId || (this.lostRoom && Date.now() - this.lostRoom.at < 45000 ? this.lostRoom.id : '')
  }
  private restart() {
    if (!this.onRestart || !this.profile.boot || this.closed || this.installing) return false
    const resume = this.onRestart
    this.onRestart = undefined
    resume(this)
    return true
  }
  private async pollMaintenance() {
    if (this.closed) return
    try {
      const signal = AbortSignal.any([this.stop.signal, AbortSignal.timeout(5000)])
      const info = await this.api.maintenance(signal)
      if (this.closed) return
      if ((info.applying || info.boot !== this.profile.boot) && this.restart()) return
      const at = info.installAt ?? info.deadline
      const hadCountdown = !!this.countdown
      this.countdown = info.pending && at && at - info.now <= 300000
        ? { version: info.pending, at: Date.now() + at - info.now, forced: !info.installAt }
        : undefined
      if (this.countdown || hadCountdown) this.refresh()
    } catch {
      // Keep the last server-relative deadline while the launcher gates HTTP.
    }
    if (!this.closed) {
      const fast = this.countdown && this.countdown.at - Date.now() < 15000
      this.maintenanceTimer = window.setTimeout(() => void this.pollMaintenance(), fast ? 1000 : 4000)
    }
  }
  connection(id: string) {
    const mine = id === this.profile.user
    const room = this.voice.room
    const voice = this.voiceId && (mine || room.remoteParticipants.has(id))
    const source = voice ? room : this.bus
    const participant = mine ? source.localParticipant : source.remoteParticipants.get(id)
    const quality = source.state === ConnectionState.Connected ? participant?.connectionQuality : undefined
    const path = this.online && this.pathsUntil > Date.now() ? this.paths.get(id) : undefined
    return {
      quality: quality ?? ConnectionQuality.Unknown,
      source: voice ? '语音' : '小队',
      path: path === 'direct' ? '直连' : path === 'relay' ? '中继' : '路径未知',
    }
  }
  private async pollPaths() {
    if (this.closed) return
    if (this.saving) {
      this.pathsTimer = window.setTimeout(() => void this.pollPaths(), 15000)
      return
    }
    const paths = new Map<string, string>()
    try {
      const signal = AbortSignal.any([this.stop.signal, AbortSignal.timeout(5000)])
      const res = await this.api.request('/api/connections', 'GET', {}, undefined, signal)
      const result = await res.json()
      for (const name of this.profile.members) {
        const path = result?.[name]
        if (path === 'direct' || path === 'relay') paths.set(name, path)
      }
    } catch {
      // Older hubs and unavailable Tailscale status both mean unknown.
    }
    if (this.closed) return
    this.paths = paths
    this.pathsUntil = Date.now() + 30000
    this.refresh()
    this.pathsTimer = window.setTimeout(() => void this.pollPaths(), 15000)
  }
  private async poll() {
    if (this.closed) return
    // After a failure request a snapshot instead of waiting up to 22s for a change.
    const recovering = this.retryPending
    if (recovering) {
      this.retryPending = false
      this.refresh()
    }
    const revision = this.revision
    let delay = 0
    try {
      const response = await this.api.request(
        recovering ? '/api/channels' : '/api/channels?since=' + encodeURIComponent(revision),
        'GET',
        {},
        undefined,
        AbortSignal.any([this.stop.signal, AbortSignal.timeout(recovering ? 8000 : 35000)]),
      )
      const result: Directory | undefined = response.status === 204 ? undefined : await response.json()
      if (this.closed) return
      this.failures = 0
      const wasSyncing = this.syncing
      const hadUpdate = this.updateAvailable
      this.syncing = false
      this.checkVersion(response.headers.get('X-SquadHub-Version'))
      // A direct chat or member action may already have loaded a newer directory.
      if (result && this.revision === revision) this.directory(result)
      else if (wasSyncing || hadUpdate !== this.updateAvailable) this.refresh()
    } catch (e) {
      if (this.closed) return
      if (e instanceof RequestError && e.status === 401) {
        this.notice('登录已失效，请重新加入')
        void this.dispose()
        return
      }
      this.syncing = true
      this.retryPending = true
      // Spread reconnects across members after a shared outage, capped at 30s.
      const ceiling = Math.min(30000, 2000 * 2 ** Math.min(this.failures++, 4))
      delay = Math.round(ceiling * (0.75 + Math.random() / 4))
      this.refresh()
    }
    if (!this.closed) this.updateTimer = window.setTimeout(() => void this.poll(), delay)
  }
  async openDirect(member: string) {
    const known = this.channels.find(c => c.direct === member)
    if (known) return known
    const res = await this.api.request('/api/direct', 'POST', {},
      new Blob([JSON.stringify({ member })], { type: 'application/json' }), AbortSignal.timeout(8000))
    const { id } = await res.json()
    this.directory(await this.api.json<Directory>(''))
    if (this.closed) throw Error('小队连接已关闭')
    const chat = this.channels.find(c => c.id === id && c.direct === member)
    if (!chat) throw Error('私聊暂不可用')
    return chat
  }
  voiceLocation(id: string) {
    if (id === this.profile.user || this.voice.room.remoteParticipants.has(id)) return this.voiceId
    const attr = this.bus.remoteParticipants.get(id)?.attributes.voice
    return this.channels.find(c => c.id === attr && c.kind === 'voice' && !c.private && c.id !== this.voiceId)?.id ?? ''
  }
  moveTargets(id: string, source: string) {
    if (!this.profile.roles?.canMove || id === this.profile.user || !source || this.voiceLocation(id) !== source) return []
    return this.channels.filter(c => c.kind === 'voice' && c.id !== source &&
      (!c.private || !c.members || c.members.includes(id) || this.profile.roles?.owner === id))
  }
  async moveMember(target: string, source: string, destination: string) {
    const from = this.channels.find(c => c.id === source)
    const to = this.moveTargets(target, source).find(c => c.id === destination)
    if (!from || !to) return this.notice('频道或成员语音状态已变更')
    try {
      await this.api.json('/' + destination + '/move', 'POST', {
        target, source, sourceVersion: from.version, destinationVersion: to.version,
      })
      this.notice('已请求将 ' + target + ' 移到「' + to.name + '」')
    } catch (e) {
      this.notice('未能移动成员 · ' + message(e))
    }
  }
  async move(id: string, firstToken?: string, command?: VoiceMove) {
    if (this.installing || this.switching || this.closed || (id === this.voiceId && !this.voice.closed)) return false
    const target = this.channels.find((c) => c.kind === 'voice' && c.id === id)
    if (id && !target) return false
    this.switching = true
    this.syncOverlay()
    if (this.voice.ptt && this.voiceId) this.voice.mic(false)
    this.refresh()
    const deaf = this.voice.deaf
    try {
      const grant = firstToken
        ? { token: firstToken, version: 1, listenOnly: false }
        : id
          ? await this.api.json<{ token: string; version: number; listenOnly: boolean }>(
              '/' + id + '/join' + (command ? '?move=' + encodeURIComponent(command.id) : ''),
              'POST',
              undefined,
              AbortSignal.any([this.stop.signal, AbortSignal.timeout(15000)]),
            )
          : undefined
      if (this.closed || (command && !this.inSource(command))) return false
      if (grant && this.channels.find((c) => c.id === id)?.version !== grant.version)
        throw Error('频道刚刚更新，请重试')
      this.voiceId = ''
      if (!firstToken) {
        // Stop all local capture before opening another media session.
        await this.voice.leave().catch(() => {})
        this.announce()
        if (this.closed) return false
        this.voice = new Voice(
          () => {
            this.checkVoice()
            this.refresh()
          },
          this.notice,
          this.levels,
          this.api,
          this.profile.user,
        )
      }
      if (!grant) return true
      this.voice.pauseVideo(this.saving)
      this.voice.deaf = deaf
      this.voice.listenOnly = grant.listenOnly
      this.voice.board.output(deaf)
      chimes.deaf = deaf
      this.voice.ptt = this.keys.ptt
      try {
        await this.voice.connect(this.ws, grant.token)
        if (
          this.closed ||
          this.voice.closed ||
          this.channels.find((c) => c.id === id)?.version !== grant.version
        )
          throw Error('语音连接已关闭或频道已变更')
        this.voiceId = id
        this.lostRoom = undefined
        this.voiceVersion = grant.version
        this.announce()
        return true
      } catch (e) {
        await this.voice.leave().catch(() => {})
        throw e
      }
    } catch (e) {
      if (!this.closed) this.notice('未能加入语音 · ' + message(e))
      return false
    } finally {
      this.switching = false
      this.checkVoice()
      this.refresh()
    }
  }
  async dispose() {
    if (this.closed) return
    this.closed = true
    window.removeEventListener('squadhub-theme', this.onTheme)
    this.publishGame()
    clearTimeout(this.gameTimer)
    clearTimeout(this.videoProtectionTimer)
    this.syncOverlay()
    this.endTransfer()
    clearTimeout(this.updateTimer)
    clearTimeout(this.pathsTimer)
    clearTimeout(this.maintenanceTimer)
    this.stop.abort()
    for (const a of this.avatarCache.values()) if (a.url) URL.revokeObjectURL(a.url)
    this.avatarCache.clear()
    const stopGames = this.gameChanges.then(async () => {
      if (!this.gameListener && !this.gameTitleListener) return
      this.gameListener?.()
      this.gameTitleListener?.()
      await invoke('watch_games', { games: [] })
    })
    for (const upload of this.uploads.values()) upload.abort()
    this.refresh()
    await Promise.allSettled([stopGames, this.keys.dispose(), this.voice.leave(), this.bus.disconnect()])
  }
}
