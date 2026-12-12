import {
  AudioPresets,
  Room,
  RoomEvent,
  Track,
  type RemoteParticipant,
  type RemoteTrackPublication,
} from 'livekit-client'
import { isTauri } from '@tauri-apps/api/core'
import { Soundboard } from './board'
import { gameTrack } from './audio'
import { chimes } from './cues'
import { preference } from './device'
import { Screen } from './screen'
import type { Priority } from './quality'

export const presets = [
  { width: 2560, height: 1440, fps: 60, mbps: 25 },
  { width: 1920, height: 1080, fps: 60, mbps: 15 },
  { width: 1280, height: 720, fps: 30, mbps: 4 },
]
export const desktop = isTauri()
const { Microphone, ScreenShare, ScreenShareAudio, Camera } = Track.Source
export function streamOf(p: { getTrackPublication(source: Track.Source): unknown }) {
  return !!(p.getTrackPublication(ScreenShare) || p.getTrackPublication(Camera))
}
export class Voice {
  room = new Room({ adaptiveStream: false, dynacast: false, stopLocalTrackOnUnpublish: true })
  watching = ''
  videoPaused = false
  deaf = false
  ptt = false
  listenOnly = false
  private wanted = false
  private micQueue = Promise.resolve()
  private capturing = false
  private screen?: Screen
  priority: Priority = preference('squadhub.priority') === 'detail' ? 'detail' : 'motion'
  get quality() {
    return this.screen?.quality
  }
  setPriority(priority: Priority) {
    this.priority = priority
    preference('squadhub.priority', priority)
    this.refresh()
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
  ) {
    const r = this.room
    this.board = new Soundboard(r, warn)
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
      .on(RoomEvent.TrackMuted, refresh)
      .on(RoomEvent.TrackUnmuted, refresh)
      .on(RoomEvent.LocalTrackPublished, (pub) => {
        if (this.closed) {
          pub.track?.stop()
          return
        }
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
          document.body.append(el)
          this.mix()
        }
        if (!this.needsTrack(pub, p)) pub.setSubscribed(false)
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
    pub.setSubscribed(this.needsTrack(pub, p))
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
    this.watching = id
    this.room.remoteParticipants.forEach((p) => p.trackPublications.forEach((pub) => this.sync(pub, p)))
    this.mix()
    this.refresh()
  }
  level(id: string, game = false) {
    return this.levels.get(JSON.stringify([id, game])) ?? (game ? 0.65 : 1)
  }
  setLevel(id: string, game: boolean, x: number) {
    this.levels.set(JSON.stringify([id, game]), x)
    this.mix()
    this.refresh()
  }
  private mix() {
    this.room.remoteParticipants.forEach((p) =>
      p.audioTrackPublications.forEach((pub) => {
        const el = this.playback.get(pub.trackSid)
        if (!el) return
        const game = pub.source === ScreenShareAudio
        el.muted = this.deaf || (game && p.identity !== this.watching)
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
  mic(on: boolean) {
    if (this.closed || this.listenOnly) return
    this.wanted = on
    const quiet = this.ptt
    this.micQueue = this.micQueue
      .then(async () => {
        if (this.closed) return
        const wasOn = this.room.localParticipant.isMicrophoneEnabled
        await this.room.localParticipant.setMicrophoneEnabled(
          this.wanted,
          { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
          { audioPreset: AudioPresets.speech, dtx: true, red: true },
        )
        const isOn = this.room.localParticipant.isMicrophoneEnabled
        if (!this.closed && !quiet && !this.ptt && isOn !== wasOn) chimes.play(isOn ? 'on' : 'off')
        this.refresh()
      })
      .catch(() => {
        this.wanted = false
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
  async share(index: number, withSound: boolean, mbps: number, pid = 0) {
    if (this.capturing || this.sharing || this.closed || this.listenOnly) return
    if (!navigator.mediaDevices?.getDisplayMedia)
      throw Error('当前 WebView 不提供屏幕采集，请使用桌面 Chrome 或 Edge 打开小队地址')
    this.capturing = true
    const { height, fps } = presets[index]
    let stream: MediaStream | undefined
    try {
      const supported = navigator.mediaDevices.getSupportedConstraints?.() as
        (MediaTrackSupportedConstraints & { restrictOwnAudio?: boolean }) | undefined
      const restrict = supported?.restrictOwnAudio === true
      const options = {
        video: {
          displaySurface: 'window',
          height: { ideal: height, max: height },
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
      let [sound] = stream.getAudioTracks()
      const surface = video.getSettings().displaySurface
      if (pid && withSound) {
        sound?.stop()
        const native = await gameTrack(Math.max(0,pid), () => {
          this.warn('应用音频采集中断，已停止共享')
          void this.stopShare()
        })
        this.nativeStop = native.stop
        sound = native.track
      }
      if (this.closed || video.readyState !== 'live') throw Error('已停止共享')
      const settings = sound?.getSettings() as (MediaTrackSettings & { restrictOwnAudio?: boolean }) | undefined
      const blocked = !pid && surface !== 'browser' && !(restrict && settings?.restrictOwnAudio === true)
      const allowSound = withSound && sound && !blocked
      if (!allowSound) sound?.stop()
      const screen = new Screen(video, presets[index], this.priority, () => void this.stopShare())
      this.screen = screen
      await this.room.localParticipant.publishTrack(screen.track, {
        source: ScreenShare,
        videoCodec: 'h264',
        simulcast: false,
        backupCodec: false,
        degradationPreference: 'maintain-resolution',
        screenShareEncoding: { maxBitrate: mbps * 1e6, maxFramerate: screen.quality.current.fps },
      })
      screen.start(
        () => this.room.localParticipant.getTrackPublication(ScreenShare)?.videoTrack?.sender,
        this.refresh,
      )
      if (allowSound && video.readyState === 'live') {
        await this.room.localParticipant.publishTrack(sound, {
          source: ScreenShareAudio,
          audioPreset: AudioPresets.musicHighQualityStereo,
          dtx: false,
          forceStereo: true,
        })
      } else if (withSound) {
        this.warn(blocked ? '当前浏览器无法排除语音，这次没有共享声音；改为共享浏览器标签页，或使用 Windows 桌面版，可以带声音' : '这次只共享了画面，请在选择器中勾选分享音频。')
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
  async stopShare() {
    this.screen?.close()
    this.screen = undefined
    this.nativeStop?.()
    this.nativeStop = undefined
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
    this.closed = true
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
