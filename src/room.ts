import {
  AudioPresets,
  Room,
  RoomEvent,
  Track,
  type RemoteParticipant,
  type RemoteTrackPublication,
} from 'livekit-client'
import { isTauri } from '@tauri-apps/api/core'
import { register, unregister } from '@tauri-apps/plugin-global-shortcut'
import { gameTrack } from './audio'

export const presets = [
  { width: 2560, height: 1440, fps: 60, mbps: 25 },
  { width: 1920, height: 1080, fps: 60, mbps: 15 },
  { width: 1280, height: 720, fps: 30, mbps: 4 },
]
export const desktop = isTauri()
const { Microphone, ScreenShare, ScreenShareAudio } = Track.Source
export class Voice {
  room = new Room({ adaptiveStream: false, dynacast: false, stopLocalTrackOnUnpublish: true })
  watching = ''
  deaf = false
  ptt = false
  private wanted = false
  private micQueue = Promise.resolve()
  private capturing = false
  private nativeStop?: () => void
  private playback = new Map<string, HTMLMediaElement>()
  private levels = new Map<string, number>()
  private keys: string[] = []
  closed = false
  constructor(
    public refresh: () => void,
    public warn: (text: string) => void,
  ) {
    const r = this.room
    r.on(RoomEvent.ParticipantConnected, refresh)
      .on(RoomEvent.ParticipantDisconnected, (p) => {
        if (this.watching === p.identity) this.select('')
        refresh()
      })
      .on(RoomEvent.ActiveSpeakersChanged, refresh)
      .on(RoomEvent.TrackMuted, refresh)
      .on(RoomEvent.TrackUnmuted, refresh)
      .on(RoomEvent.LocalTrackPublished, refresh)
      .on(RoomEvent.LocalTrackUnpublished, refresh)
      .on(RoomEvent.TrackPublished, (pub, p) => {
        this.sync(pub, p)
        refresh()
      })
      .on(RoomEvent.TrackUnpublished, (pub, p) => {
        this.detach(pub.trackSid)
        if (pub.source === ScreenShare && p.identity === this.watching) this.select('')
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
        if (pub.source !== Microphone && p.identity !== this.watching) pub.setSubscribed(false)
        refresh()
      })
      .on(RoomEvent.TrackUnsubscribed, (track, pub) => {
        track.detach()
        this.detach(pub.trackSid)
        refresh()
      })
      .on(RoomEvent.ConnectionStateChanged, refresh)
      .on(RoomEvent.AudioPlaybackStatusChanged, refresh)
      .on(RoomEvent.Reconnecting, () => {
        if (this.ptt) this.mic(false)
      })
      .on(RoomEvent.Reconnected, () => this.select(this.watching))
      .on(RoomEvent.Disconnected, () => {
        this.cleanup()
        refresh()
      })
  }
  async connect(url: string, token: string) {
    await this.room.connect(url, token, { autoSubscribe: false })
    this.select('')
    await this.room.startAudio().catch(() => {})
    if (desktop) {
      await this.key('CommandOrControl+Shift+M', (down) => {
        if (down && !this.ptt) this.mic(!this.wanted)
      })
      await this.key('CommandOrControl+Shift+D', (down) => {
        if (down) this.deafen()
      })
    }
    this.refresh()
  }
  private async key(name: string, handle: (down: boolean) => void) {
    try {
      await register(name, (e) => handle(e.state === 'Pressed'))
      if (this.closed) {
        await unregister(name)
        return false
      }
      this.keys.push(name)
      return true
    } catch {
      this.warn('快捷键 ' + name + ' 已被占用或无法注册')
      return false
    }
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
  private sync(pub: RemoteTrackPublication, p: RemoteParticipant) {
    const need =
      pub.source === Microphone ||
      (p.identity === this.watching && (pub.source === ScreenShare || pub.source === ScreenShareAudio))
    pub.setSubscribed(need)
  }
  select(id: string) {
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
    this.refresh()
  }
  mic(on: boolean) {
    this.wanted = on
    this.micQueue = this.micQueue
      .then(async () => {
        if (this.closed) return
        await this.room.localParticipant.setMicrophoneEnabled(
          this.wanted,
          { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
          { audioPreset: AudioPresets.speech, dtx: true, red: true },
        )
        this.refresh()
      })
      .catch(() => {
        this.wanted = false
        this.warn('无法使用麦克风，请检查系统权限')
      })
  }
  async togglePTT() {
    this.mic(false)
    if (this.ptt) {
      this.ptt = false
      await unregister('F8').catch(() => {})
      this.keys = this.keys.filter((k) => k !== 'F8')
    } else {
      this.ptt = await this.key('F8', (down) => {
        if (this.ptt) this.mic(down)
      })
    }
    this.refresh()
  }
  get sharing() {
    return !!this.room.localParticipant.getTrackPublication(ScreenShare)
  }
  get gameAudio() {
    return !!this.room.localParticipant.getTrackPublication(ScreenShareAudio)
  }
  get video() {
    const p = this.room.remoteParticipants.get(this.watching)
    return (this.watching ? p : this.room.localParticipant)?.getTrackPublication(ScreenShare)?.videoTrack
  }
  async share(index: number, withSound: boolean, mbps: number, pid = 0) {
    if (this.capturing || this.sharing) return
    if (!navigator.mediaDevices?.getDisplayMedia)
      throw Error('当前 WebView 不提供屏幕采集，请使用桌面 Chrome 或 Edge 打开小队地址')
    this.capturing = true
    const { width, height, fps } = presets[index]
    let stream: MediaStream | undefined
    try {
      const options = {
        video: {
          displaySurface: 'window',
          width: { ideal: width, max: width },
          height: { ideal: height, max: height },
          frameRate: { ideal: fps, max: fps },
        },
        audio:
          withSound && !pid
            ? { echoCancellation: false, noiseSuppression: false, autoGainControl: false }
            : false,
        systemAudio: 'exclude',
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
        const native = await gameTrack(pid, () => {
          this.warn('应用音频采集中断，已停止共享')
          void this.stopShare()
        })
        this.nativeStop = native.stop
        sound = native.track
      }
      if (this.closed || video.readyState !== 'live') throw Error('已停止共享')
      const allowSound = withSound && sound && (pid > 0 || surface === 'window' || surface === 'browser')
      if (!allowSound) sound?.stop()
      video.contentHint = 'motion'
      video.onended = () => void this.stopShare()
      await this.room.localParticipant.publishTrack(video, {
        source: ScreenShare,
        videoCodec: 'h264',
        simulcast: false,
        backupCodec: false,
        degradationPreference: 'maintain-framerate',
        screenShareEncoding: { maxBitrate: mbps * 1e6, maxFramerate: fps },
      })
      if (allowSound && video.readyState === 'live') {
        await this.room.localParticipant.publishTrack(sound, {
          source: ScreenShareAudio,
          audioPreset: AudioPresets.musicHighQualityStereo,
          dtx: false,
          forceStereo: true,
        })
      } else if (withSound) {
        this.warn('这次只共享了画面。请选择应用窗口并勾选分享音频，部分 WebView 不提供这个选项。')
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
    this.nativeStop?.()
    this.nativeStop = undefined
    const p = this.room.localParticipant
    await Promise.allSettled(
      [ScreenShareAudio, ScreenShare].map(async (source) => {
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
    this.nativeStop?.()
    this.nativeStop = undefined
    this.closed = true
    this.playback.forEach((_, id) => this.detach(id))
    this.keys.splice(0).forEach((k) => void unregister(k).catch(() => {}))
  }
  async leave() {
    this.cleanup()
    await this.stopShare()
    await this.room.disconnect()
  }
}
