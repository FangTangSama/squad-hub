import { type Room, RoomEvent } from 'livekit-client'
import { preference } from './device'

// Each pad is a short original sequence. Only its index travels over LiveKit.
type Tone = [start: number, end: number, offset: number, length: number]
export const pads: [string, OscillatorType, ...Tone[]][] = [
  ['集合', 'triangle', [440, 660, 0, 150], [659, 880, 145, 150], [880, 880, 290, 300]],
  ['通关', 'square', [392, 392, 0, 110], [523, 523, 110, 110], [659, 659, 220, 110], [784, 784, 330, 330]],
  ['弹簧', 'sine', [170, 960, 0, 125], [950, 270, 115, 170], [280, 720, 275, 160], [700, 400, 430, 200]],
  ['乌龙', 'triangle', [420, 350, 0, 230], [350, 290, 240, 230], [290, 130, 480, 490]],
  ['猫叫', 'sine', [570, 990, 0, 110], [990, 610, 100, 300], [610, 430, 385, 120]],
  ['投币', 'square', [988, 988, 0, 85], [1319, 1319, 85, 380]],
  ['心跳', 'sine', [140, 64, 0, 160], [106, 60, 190, 165], [140, 64, 560, 160], [106, 60, 750, 165]],
  ['起飞', 'sawtooth', [115, 560, 0, 360], [245, 1220, 170, 310], [585, 1520, 370, 280]],
]
const topic = 'squadhub-pads-v1'
const pref = 'squadhub.board.volume'
export class Soundboard {
  volume = 45
  private context?: AudioContext
  private bus?: GainNode
  private idle?: number
  private last = new Map<string, number>()
  private muted = false
  private closed = false
  constructor(
    private room: Room,
    private notify: (s: string) => void,
  ) {
    const value = Number(preference(pref) ?? 45)
    if (Number.isFinite(value) && value >= 0 && value <= 100) this.volume = value
    room.on(RoomEvent.DataReceived, (bytes, participant, _, name) => {
      if (!participant || name !== topic || bytes.length !== 1 || !pads[bytes[0]] || this.closed) return
      if (!this.allow(participant.identity) || this.muted || !this.volume) return
      this.play(bytes[0])
      this.notify(participant.identity + ' 播放了「' + pads[bytes[0]][0] + '」')
    })
  }
  private allow(id: string) {
    const now = performance.now()
    if (now - (this.last.get(id) ?? -Infinity) < 1200) return false
    this.last.set(id, now)
    return true
  }
  output(deaf: boolean, volume = this.volume) {
    this.muted = deaf
    if (this.volume !== volume) {
      this.volume = volume
      preference(pref, String(volume))
    }
    if (this.bus) this.bus.gain.value = deaf ? 0 : volume / 100
  }
  async broadcast(index: number) {
    if (this.closed || !pads[index]) return
    if (!this.allow(this.room.localParticipant.identity)) throw Error('稍等一下再播放')
    this.play(index)
    await this.room.localParticipant.publishData(new Uint8Array([index]), { topic, reliable: true })
  }
  play(index: number) {
    if (this.closed || this.muted || !this.volume || !pads[index]) return
    try {
      const ctx = (this.context ??= new AudioContext())
      if (!this.bus) {
        this.bus = ctx.createGain()
        this.bus.connect(ctx.destination)
        this.output(this.muted)
      }
      clearTimeout(this.idle)
      this.idle = window.setTimeout(() => void ctx.suspend().catch(() => {}), 1800)
      const now = performance.now()
      const [, wave, ...notes] = pads[index]
      const start = () => {
        if (this.closed || this.muted || performance.now() - now > 400 || ctx.state !== 'running') return
        for (const [from, to, offset, duration] of notes) {
          const osc = ctx.createOscillator(),
            amp = ctx.createGain()
          const at = ctx.currentTime + 0.008 + offset / 1000,
            end = at + duration / 1000
          osc.type = wave
          osc.frequency.setValueAtTime(from, at)
          osc.frequency.exponentialRampToValueAtTime(to, end)
          amp.gain.setValueAtTime(0, at)
          amp.gain.linearRampToValueAtTime(wave === 'sine' ? 0.28 : 0.12, at + 0.012)
          amp.gain.exponentialRampToValueAtTime(0.0001, end)
          osc.connect(amp).connect(this.bus!)
          osc.onended = () => {
            osc.disconnect()
            amp.disconnect()
          }
          osc.start(at)
          osc.stop(end + 0.01)
        }
      }
      if (ctx.state === 'running') start()
      else
        void ctx
          .resume()
          .then(start)
          .catch(() => {})
    } catch {
      this.notify('本机暂时不能播放声音板')
    }
  }
  dispose() {
    this.closed = true
    clearTimeout(this.idle)
    void this.context?.close().catch(() => {})
  }
}
