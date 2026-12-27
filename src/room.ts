import {
  AudioPresets,
  LocalAudioTrack,
  Room,
  RoomEvent,
  Track,
  VideoPreset,
  VideoQuality,
  type RemoteParticipant,
  type RemoteTrackPublication,
  type VideoCodec,
} from 'livekit-client'
import { isTauri } from '@tauri-apps/api/core'
import { Soundboard } from './board'
import { gameTrack } from './audio'
import { chimes } from './cues'
import { preference } from './device'
import { MicProcessor, type MicChoice } from './mic'
import { Screen } from './screen'
import { streamPresets, receiverLayer } from './quality'
import type { API } from './files'

export const presets = streamPresets()
export type StreamCodec = 'h264' | 'av1' | 'vp9'
export function storedCodec(): StreamCodec {
  const v = preference('squadhub.codec')
  return v === 'av1' || v === 'vp9' ? v : 'h264'
}
export function saveCodec(codec: StreamCodec) {
  preference('squadhub.codec', codec)
}
const { Microphone, ScreenShare, ScreenShareAudio, Camera } = Track.Source
export function streamOf(p: { getTrackPublication(source: Track.Source): unknown }) {
  return !!(p.getTrackPublication(ScreenShare) || p.getTrackPublication(Camera))
}
export const desktop = isTauri()
export class Voice {
  room = new Room({ adaptiveStream: false, dynacast: false, stopLocalTrackOnUnpublish: true })
  watching = ''
  watchQuality: 'auto' | 'low' = 'auto'
  videoPaused = false
  deaf = false
  ptt = false
  listenOnly = false
  private wanted = false
  private micQueue = Promise.resolve()
  private capturing = false
  private screen?: Screen
  shareAudioPid = 0
  audioSwitching = false
  get telemetry() {
    return this.screen?.telemetry
  }
  private nativeStop?: () => void
  private playback = new Map<string, HTMLMediaElement>()
  board: Soundboard
  private joined = false
  closed = false
  constructor(
    public refresh: () => void,
    public warn: (text: string) => void,
    private levels: Map<string, number>,
    api: API,
    listener: string,
  ) {
    this.mixScope = 'squadhub.audio.' + JSON.stringify([api.base, listener])
    this.input = new MicProcessor(this.mixScope + '.input', () => this.fallbackMic(), refresh)
    const r = this.room
    this.board = new Soundboard(r, warn, api)
    r.on(RoomEvent.ParticipantConnected, () => {
      if (this.joined && !this.closed) chimes.play('enter')
      refresh()
    })
      .on(RoomEvent.ParticipantDisconnected, (p) => {
        if (this.joined && !this.closed) chimes.play('exit')
        if (this.watching === p.identity) this.select('', false)
        refresh()
      })
      .on(RoomEvent.ActiveSpeakersChanged, refresh)
      .on(RoomEvent.TrackMuted, (pub,p) => {
        if (p === r.localParticipant && pub.source === Microphone) this.input.allow(false)
        refresh()
      })
      .on(RoomEvent.TrackUnmuted, refresh)
      .on(RoomEvent.LocalTrackPublished, (pub) => {
        if (this.closed) {
          pub.track?.stop()
          return
        }
        if (pub.source === Microphone && this.wanted && this.input.needed &&
            pub.track instanceof LocalAudioTrack && !pub.track.getProcessor() && !this.input.failed)
          this.changeInput({})
        if ((pub.source === ScreenShare || pub.source === Camera) && !this.closed) chimes.play('share')
        refresh()
      })
      .on(RoomEvent.LocalTrackUnpublished, (pub) => {
        if ((pub.source === ScreenShare || pub.source === Camera) && !this.closed) chimes.play('stop')
        refresh()
      })
      .on(RoomEvent.TrackPublished, (pub, p) => {
        this.sync(pub, p)
        refresh()
      })
      .on(RoomEvent.TrackUnpublished, (pub, p) => {
        this.detach(pub.trackSid)
        if ((pub.source === ScreenShare || pub.source === Camera) && p.identity === this.watching)
          this.select('')
        refresh()
      })
      .on(RoomEvent.TrackSubscribed, (track, pub, p) => {
        if (track.kind === Track.Kind.Audio) {
          this.detach(pub.trackSid)
          const el = track.attach()
          this.playback.set(pub.trackSid, el)
          el.autoplay = true
          el.hidden = true
          this.mix()
          document.body.append(el)
        }
        if (!this.needsTrack(pub, p)) pub.setSubscribed(false)
        else this.applyWatchQuality(pub)
        refresh()
      })
      .on(RoomEvent.TrackUnsubscribed, (track, pub) => {
        track.detach()
        this.detach(pub.trackSid)
        refresh()
      })
      .on(RoomEvent.ConnectionStateChanged, refresh)
      .on(RoomEvent.ConnectionQualityChanged, refresh)
      .on(RoomEvent.AudioPlaybackStatusChanged, refresh)
      .on(RoomEvent.Reconnecting, () => {
        this.joined = false
        if (this.ptt) this.mic(false)
      })
      .on(RoomEvent.Reconnected, () => {
        this.joined = true
        this.select(this.watching, false)
      })
      .on(RoomEvent.Disconnected, () => {
        this.cleanup()
        refresh()
      })
  }
  async connect(url: string, token: string) {
    await this.room.connect(url, token, { autoSubscribe: false })
    this.select('')
    // Autoplay may stay pending until a user gesture on a remembered login.
    void this.room.startAudio().catch(() => {})
    this.joined = true
    if (!this.closed) chimes.play('join')
    this.refresh()
  }
  private detach(id: string) {
    const el = this.playback.get(id)
    if (el) {
      el.pause()
      el.srcObject = null
      el.remove()
      this.playback.delete(id)
    }
  }
  private needsTrack(pub: RemoteTrackPublication, p: RemoteParticipant) {
    return (
      pub.source === Microphone ||
      (p.identity === this.watching &&
        (pub.source === ScreenShareAudio ||
          (!this.videoPaused && (pub.source === ScreenShare || pub.source === Camera))))
    )
  }
  private sync(pub: RemoteTrackPublication, p: RemoteParticipant) {
    const need = this.needsTrack(pub, p)
    pub.setSubscribed(need)
    if (need) this.applyWatchQuality(pub)
  }
  // HIGH is a ceiling. LiveKit's SFU uses each subscriber's own downlink
  // estimate to choose and recover layers. Never change the producer here.
  private applyWatchQuality(pub: RemoteTrackPublication) {
    if (this.hasLowLayer(pub)) {
      pub.setVideoQuality(this.watchQuality === 'low' ? VideoQuality.LOW : VideoQuality.HIGH)
    }
  }
  private hasLowLayer(pub: RemoteTrackPublication) {
    const layers = pub.trackInfo?.layers ?? []
    return pub.source === ScreenShare &&
      layers.some(layer => layer.quality === VideoQuality.LOW && layer.height > 0 &&
        layers.some(other => other.quality > layer.quality && other.height > layer.height))
  }
  get canChooseLayer() {
    const pub = this.room.remoteParticipants.get(this.watching)?.getTrackPublication(ScreenShare)
    return !!pub && this.hasLowLayer(pub)
  }
  setWatchQuality(mode: 'auto' | 'low') {
    if (!this.canChooseLayer || this.watchQuality === mode) return
    this.watchQuality = mode
    const pub = this.room.remoteParticipants.get(this.watching)?.getTrackPublication(ScreenShare)
    if (pub) this.applyWatchQuality(pub)
    this.refresh()
  }
  pauseVideo(paused: boolean) {
    if (this.videoPaused === paused || this.closed) return
    this.videoPaused = paused
    // Never renegotiate the microphone or the selected stream's audio on blur.
    this.room.remoteParticipants.get(this.watching)?.videoTrackPublications.forEach((pub) => {
      if (pub.source === ScreenShare || pub.source === Camera) pub.setSubscribed(!paused)
    })
  }
  select(id: string, audible = true) {
    if (audible && this.watching !== id && !this.closed) chimes.play(id ? 'watch' : 'stop')
    if (this.watching !== id) this.watchQuality = 'auto'
    this.watching = id
    this.room.remoteParticipants.forEach((p) => p.trackPublications.forEach((pub) => this.sync(pub, p)))
    this.mix()
    this.refresh()
  }
  private readonly mixScope: string
  private mixKey(id: string, game: boolean, muted: boolean) {
    return this.mixScope + JSON.stringify([id, game, muted])
  }
  private readMix(id: string, game: boolean, muted: boolean) {
    const key = this.mixKey(id, game, muted)
    if (!this.levels.has(key)) {
      const raw = preference(key)
      const x = raw ? Number(raw) : NaN
      const fallback = muted ? 0 : game ? 0.65 : 1
      this.levels.set(key, x >= 0 && x <= 1 ? x : fallback)
    }
    return this.levels.get(key)!
  }
  level(id: string, game = false) {
    return this.readMix(id, game, false)
  }
  locallyMuted(id: string, game: boolean) {
    return this.readMix(id, game, true) === 1
  }
  setLevel(id: string, game: boolean, x: number, mute = false) {
    if (!Number.isFinite(x)) return
    const key = this.mixKey(id, game, mute)
    const value = Math.max(0, Math.min(1, x))
    this.levels.set(key, value)
    preference(key, String(value))
    this.mix()
    this.refresh()
  }
  private mix() {
    this.room.remoteParticipants.forEach((p) =>
      p.audioTrackPublications.forEach((pub) => {
        const el = this.playback.get(pub.trackSid)
        if (!el) return
        const game = pub.source === ScreenShareAudio
        el.muted = this.deaf || this.locallyMuted(p.identity, game) || (game && p.identity !== this.watching)
        el.volume = this.level(p.identity, game)
      }),
    )
  }
  deafen() {
    this.deaf = !this.deaf
    this.mix()
    this.board.output(this.deaf)
    chimes.deaf = this.deaf
    chimes.play(this.deaf ? 'deafen' : 'listen')
    this.refresh()
  }
  toggleMic() {
    if (!this.ptt) this.mic(!this.wanted)
  }
  readonly input: MicProcessor
  private get micTrack() {
    const track = this.room.localParticipant.getTrackPublication(Microphone)?.track
    return track instanceof LocalAudioTrack ? track : undefined
  }
  private fallbackMic() {
    this.micQueue = this.micQueue.then(async () => {
      if (this.closed) return
      const track = this.micTrack
      if (track?.getProcessor() === this.input) {
        if (!this.wanted) await track.mute()
        await this.input.basic(track)
        await track.stopProcessor()
      }
      this.input.failed = true
      this.warn('音频处理不可用，已回到基础麦克风')
      this.refresh()
    }).catch(() => this.mic(false))
  }
  changeInput(patch: Partial<MicChoice>) {
    this.input.configure(patch)
    this.input.failed = false
    this.refresh()
    this.micQueue = this.micQueue.then(async () => {
      const track = this.micTrack
      if (this.closed || !track || !this.wanted) return
      await this.input.apply(track)
      if (this.input.failed) this.warn('无法启动语音处理，正在使用基础麦克风')
      this.refresh()
    }).catch(() => this.fallbackMic())
  }
  mic(on: boolean) {
    if (this.closed || this.listenOnly) return
    this.wanted = on
    if (!on) {
      this.input.allow(false)
      // A pending model load must never postpone the user's mute.
      const track = this.micTrack
      if (track && !track.isMuted) void track.mute().catch(() => track.stop())
    }
    const quiet = this.ptt
    this.micQueue = this.micQueue
      .then(async () => {
        if (this.closed) return
        const self = this.room.localParticipant
        const wasOn = self.isMicrophoneEnabled
        const audio = { echoCancellation: true, noiseSuppression: true, autoGainControl: true }
        const publish = { audioPreset: AudioPresets.speech, dtx: true, red: true }
        if (this.wanted && this.input.needed && !this.micTrack) {
          // Attach before publishing so the first packet also uses the gate.
          const [track] = await self.createTracks({audio, video:false})
          try {
            if (!(track instanceof LocalAudioTrack)) throw Error()
            await this.input.apply(track)
            if (this.closed || !this.wanted) { track.stop(); return }
            this.input.allow(true)
            await self.publishTrack(track, { ...publish, source: Microphone })
          } catch (error) {
            track?.stop()
            throw error
          }
        } else {
          if (this.wanted && this.micTrack) await this.input.apply(this.micTrack)
          if (this.closed) return
          await self.setMicrophoneEnabled(this.wanted, audio, publish)
        }
        if (!this.wanted || this.closed) this.input.allow(false)
        else this.input.allow(self.isMicrophoneEnabled)
        if (this.input.failed && this.wanted) this.warn('语音处理不可用，正在使用基础麦克风')
        const isOn = self.isMicrophoneEnabled
        if (!this.closed && !quiet && !this.ptt && isOn !== wasOn) chimes.play(isOn ? 'on' : 'off')
        this.refresh()
      })
      .catch(() => {
        this.wanted = false
        this.input.allow(false)
        this.micTrack?.mute().catch(() => this.micTrack?.stop())
        this.warn('无法使用麦克风，请检查系统权限')
      })
  }
  get camera() {
    return !!this.room.localParticipant.getTrackPublication(Camera)
  }
  get sharing() {
    return streamOf(this.room.localParticipant)
  }
  async shareCamera() {
    if (this.capturing || this.sharing || this.closed || this.listenOnly) return
    this.capturing = true
    let track: MediaStreamTrack | undefined
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: {
          width: { ideal: 1280, max: 1280 },
          height: { ideal: 720, max: 720 },
          frameRate: { ideal: 30, max: 30 },
        },
      })
      track = stream.getVideoTracks()[0]
      if (!track || this.closed) throw Error('已离开语音或摄像头不可用')
      track.onended = () => void this.stopShare()
      await this.room.localParticipant.publishTrack(track, {
        source: Camera,
        simulcast: false,
        videoCodec: 'h264',
        backupCodec: false,
        videoEncoding: { maxBitrate: 2500000, maxFramerate: 30 },
      })
      if (this.closed || track.readyState !== 'live') await this.stopShare()
      this.refresh()
    } catch (e) {
      track?.stop()
      await this.stopShare()
      if (!this.closed) throw Error('无法打开摄像头，请检查设备和系统权限')
    } finally {
      this.capturing = false
    }
  }
  get gameAudio() {
    return !!this.room.localParticipant.getTrackPublication(ScreenShareAudio)
  }
  get video() {
    if (this.videoPaused) return undefined
    const p = this.room.remoteParticipants.get(this.watching)
    const source = this.watching ? p : this.room.localParticipant
    return (
      source?.getTrackPublication(ScreenShare)?.videoTrack ??
      source?.getTrackPublication(Camera)?.videoTrack
    )
  }
  async share(
    index: number,
    withSound: boolean,
    mbps: number,
    pid = 0,
    lowLayerFallback = true,
    codec: StreamCodec = storedCodec(),
  ) {
    if (this.capturing || this.sharing || this.closed || this.listenOnly) return
    if (!navigator.mediaDevices?.getDisplayMedia)
      throw Error('当前 WebView 不提供屏幕采集，请使用桌面 Chrome 或 Edge 打开小队地址')
    this.capturing = true
    // Use the same preset list as the UI even if the window moved across displays.
    const chosen = presets[index] ?? presets[0]
    const { width, height, fps } = chosen
    const physicalH =
      typeof window !== 'undefined' && window.screen?.height
        ? Math.round(window.screen.height * (window.devicePixelRatio || 1))
        : 0
    // Allow small DPI rounding tolerance (e.g. 1067 * 1.5 = 1601 vs 1600) so native
    // monitor tiers always bypass Chromium's single-threaded CPU libyuv downscaler.
    const nativeCapture = physicalH > 0 && height + 32 >= physicalH
    let stream: MediaStream | undefined
    try {
      const supported = navigator.mediaDevices.getSupportedConstraints?.() as
        (MediaTrackSupportedConstraints & { restrictOwnAudio?: boolean }) | undefined
      const restrict = supported?.restrictOwnAudio === true
      const options = {
        video: {
          displaySurface: 'window',
          ...(nativeCapture
            ? {}
            : {
                width: { ideal: width, max: width },
                height: { ideal: height, max: height },
              }),
          frameRate: { ideal: fps, max: fps },
        },
        audio:
          withSound && !pid
            ? { echoCancellation: false, noiseSuppression: false, autoGainControl: false,
                ...(restrict ? { restrictOwnAudio: true } : {}) }
            : false,
        systemAudio: withSound && !pid ? 'include' : 'exclude',
        windowAudio: withSound && !pid ? 'window' : 'exclude',
        selfBrowserSurface: 'exclude',
      }
      stream = await navigator.mediaDevices.getDisplayMedia(options)
      if (this.closed) throw Error('已离开小队')
      const [video] = stream.getVideoTracks()
      const [sound] = stream.getAudioTracks()
      const surface = video.getSettings().displaySurface
      if (this.closed || video.readyState !== 'live') throw Error('已停止共享')
      const settings = sound?.getSettings() as (MediaTrackSettings & { restrictOwnAudio?: boolean }) | undefined
      const blocked = !pid && surface !== 'browser' && !(restrict && settings?.restrictOwnAudio === true)
      const allowSound = !pid && withSound && sound && !blocked
      if (!allowSound) sound?.stop()
      const screen = new Screen(video, chosen, () => void this.stopShare())
      this.screen = screen
      const low = lowLayerFallback && receiverLayer(screen.targetSize, mbps)
      await this.room.localParticipant.publishTrack(screen.track, {
        source: ScreenShare,
        videoCodec: codec as VideoCodec,
        simulcast: !!low,
        backupCodec: false,
        degradationPreference: 'maintain-resolution',
        screenShareEncoding: { maxBitrate: mbps * 1e6, maxFramerate: fps },
        ...(low ? {
          screenShareSimulcastLayers: [new VideoPreset(low.width, low.height, low.bitrate, low.fps)],
        } : {}),
      })
      screen.start(
        () => this.room.localParticipant.getTrackPublication(ScreenShare)?.videoTrack?.sender,
        this.refresh,
      )
      if (pid && withSound && video.readyState === 'live') {
        await this.switchShareAudio(pid)
      } else if (allowSound && video.readyState === 'live') {
        await this.room.localParticipant.publishTrack(sound, {
          source: ScreenShareAudio,
          audioPreset: AudioPresets.musicHighQualityStereo,
          dtx: false,
          forceStereo: true,
        })
        this.shareAudioPid = pid
      } else if (withSound) {
        this.shareAudioPid = 0
        this.warn(blocked ? '当前浏览器无法排除语音，这次没有共享声音；改为共享浏览器标签页，或使用 Windows 桌面版，可以带声音' : '这次只共享了画面，请在选择器中勾选分享音频。')
      } else {
        this.shareAudioPid = 0
      }
      if (!stream.active || this.closed || stream.getVideoTracks()[0].readyState === 'ended')
        await this.stopShare()
      this.refresh()
    } catch (e) {
      stream?.getTracks().forEach((t) => t.stop())
      await this.stopShare()
      throw e
    } finally {
      this.capturing = false
    }
  }
  async switchShareAudio(nextPid: number) {
    const screen = this.screen
    if (!screen || this.closed || this.audioSwitching || !this.sharing || this.camera) return
    if (nextPid === this.shareAudioPid) return
    this.audioSwitching = true
    this.refresh()
    const p = this.room.localParticipant
    let interrupted = false
    try {
      this.nativeStop?.()
      this.nativeStop = undefined
      const old = p.getTrackPublication(ScreenShareAudio)?.track
      if (old) {
        old.stop()
        await p.unpublishTrack(old)
      }
      if (this.closed || this.screen !== screen) return
      if (!nextPid) {
        this.shareAudioPid = 0
        return
      }
      const controller = new AbortController()
      this.nativeStop = () => controller.abort()
      const native = await gameTrack(Math.max(0, nextPid), () => {
        if (this.closed || this.screen !== screen) return
        interrupted = true
        this.warn(nextPid < 0 ? '无法继续排除小队语音，已关闭直播声音，请重新选择音源' : '应用音频采集中断，已关闭直播声音')
        if (!this.audioSwitching) void this.switchShareAudio(0)
      }, controller.signal)
      if (this.closed || this.screen !== screen || !this.sharing || this.camera || interrupted) {
        native.stop()
        this.nativeStop = undefined
        this.shareAudioPid = 0
        return
      }
      this.nativeStop = native.stop
      await p.publishTrack(native.track, {
        source: ScreenShareAudio,
        audioPreset: AudioPresets.musicHighQualityStereo,
        dtx: false,
        forceStereo: true,
      })
      if (this.closed || this.screen !== screen) {
        native.stop()
        const published = p.getTrackPublication(ScreenShareAudio)?.track
        if (published?.mediaStreamTrack === native.track) await p.unpublishTrack(published)
        return
      }
      this.shareAudioPid = nextPid
    } catch (e) {
      if (this.closed || this.screen !== screen) return
      this.nativeStop?.()
      this.nativeStop = undefined
      this.shareAudioPid = 0
      this.warn(e instanceof Error ? e.message : '切换直播声音失败')
    } finally {
      this.audioSwitching = false
      if (interrupted && this.shareAudioPid && this.screen === screen) void this.switchShareAudio(0)
      this.refresh()
    }
  }
  async stopShare() {
    this.screen?.close()
    this.screen = undefined
    this.nativeStop?.()
    this.nativeStop = undefined
    this.shareAudioPid = 0
    const p = this.room.localParticipant
    await Promise.allSettled(
      [ScreenShareAudio, ScreenShare, Camera].map(async (source) => {
        const t = p.getTrackPublication(source)?.track
        if (t) {
          t.stop()
          await p.unpublishTrack(t)
        }
      }),
    )
    this.refresh()
  }
  private cleanup() {
    if (this.closed) return
    if (this.joined) chimes.play('leave')
    chimes.deaf = false
    this.joined = false
    this.board.dispose()
    this.screen?.close()
    this.screen = undefined
    this.nativeStop?.()
    this.nativeStop = undefined
    this.shareAudioPid = 0
    this.closed = true
    this.input.allow(false)
    this.room.localParticipant.getTrackPublication(Microphone)?.track?.stop()
    this.playback.forEach((_, id) => this.detach(id))
    this.watching = ''
  }
  async leave() {
    this.cleanup()
    await this.stopShare()
    await this.room.disconnect()
  }
}
