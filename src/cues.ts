import { preference } from './device'

export const groups = {
  room: '加入与离开',
  controls: '麦克风与耳机',
  stream: '直播与观看',
  files: '收发文件',
}
export type Group = keyof typeof groups
type Note = [frequency: number, offset: number, duration: number, gain?: number]
const cues = {
  join: ['room', [440, 0, 125], [659, 66, 180], [880, 135, 195, 0.5]],
  leave: ['room', [659, 0, 135], [440, 78, 170], [330, 148, 165, 0.46]],
  enter: ['room', [587, 0, 105, 0.65], [784, 62, 145, 0.6]],
  exit: ['room', [587, 0, 100, 0.55], [392, 60, 155, 0.6]],
  on: ['controls', [602, 0, 76], [904, 42, 96, 0.78]],
  off: ['controls', [535, 0, 72], [357, 40, 103]],
  listen: ['controls', [523, 0, 119], [784, 54, 130, 0.75]],
  deafen: ['controls', [440, 0, 96], [294, 50, 149, 0.94]],
  share: ['stream', [392, 0, 164], [587, 52, 161], [740, 110, 166, 0.7]],
  watch: ['stream', [494, 0, 113], [740, 63, 115, 0.7]],
  stop: ['stream', [587, 0, 134], [392, 65, 173, 0.78]],
  invite: ['files', [784, 0, 112], [659, 86, 112], [784, 181, 144]],
  saved: ['files', [523, 0, 134], [659, 60, 124], [784, 126, 172, 0.75]],
} satisfies Record<string, [Group, ...Note[]]>
export type Cue = keyof typeof cues

const pref = 'squadhub.effects.v1'
const defaults = {
  volume: 40,
  room: true,
  controls: true,
  stream: true,
  files: true,
  muted: false,
  reduce: false,
}
export type Effects = typeof defaults
function readPrefs() {
  const settings = { ...defaults }
  try {
    const stored = JSON.parse(preference(pref) || '{}')
    for (const key of Object.keys(settings) as (keyof Effects)[]) {
      if (key === 'volume') {
        if (Number.isFinite(stored.volume)) settings.volume = Math.min(100, Math.max(0, stored.volume))
      } else if (typeof stored[key] === 'boolean') settings[key] = stored[key]
    }
  } catch {
    /* Keep defaults when old settings are not readable. */
  }
  return settings
}

// Short locally synthesised chimes. They go only to the local output device.
class Chimes {
  prefs = readPrefs()
  deaf = false
  private context?: AudioContext
  private idle?: number
  private bus?: GainNode
  private last = new Map<Cue, number>()

  set(change: Partial<Effects>) {
    this.prefs = { ...this.prefs, ...change }
    preference(pref, JSON.stringify(this.prefs))
    if (this.bus) this.bus.gain.value = this.prefs.muted ? 0 : this.prefs.volume / 100
    document.documentElement.classList.toggle('reduce', this.prefs.reduce)
  }
  unlock() {
    if (this.prefs.muted || !this.prefs.volume) return
    try {
      if (!this.context || this.context.state === 'closed') {
        this.context = new AudioContext()
        this.bus = this.context.createGain()
        this.bus.gain.value = this.prefs.volume / 100
        this.bus.connect(this.context.destination)
      }
      if (this.context.state !== 'running') void this.context.resume().catch(() => {})
      clearTimeout(this.idle)
      this.idle = window.setTimeout(() => void this.context?.suspend().catch(() => {}), 1500)
    } catch {
      /* Optional UI sounds should never block voice. */
    }
  }
  play(cue: Cue, preview = false) {
    const [group, ...notes] = cues[cue] as [Group, ...Note[]]
    const now = performance.now()
    if (
      !this.prefs[group] ||
      this.prefs.muted ||
      !this.prefs.volume ||
      (!preview && this.deaf && cue !== 'deafen') ||
      now - (this.last.get(cue) ?? -Infinity) < 110
    )
      return
    this.last.set(cue, now)
    this.unlock()
    const ctx = this.context,
      bus = this.bus
    if (!ctx || !bus) return
    const sound = () => {
      // Never play a backlog of events after browser autoplay restrictions lift.
      if (performance.now() - now > 350 || ctx.state !== 'running' || this.prefs.muted) return
      const start = ctx.currentTime + 0.006
      for (const [hz, delay, duration, level = 1] of notes) {
        const at = start + delay / 1000,
          end = at + duration / 1000
        for (const harmonic of [1, 2]) {
          const osc = ctx.createOscillator(),
            amp = ctx.createGain()
          osc.frequency.value = hz * harmonic
          const gain = level * (harmonic === 1 ? 0.205 : 0.022)
          amp.gain.setValueAtTime(0, at)
          amp.gain.linearRampToValueAtTime(gain, at + 0.008)
          amp.gain.exponentialRampToValueAtTime(0.0001, end)
          osc.connect(amp).connect(bus)
          osc.onended = () => {
            osc.disconnect()
            amp.disconnect()
          }
          osc.start(at)
          osc.stop(end + 0.008)
        }
      }
    }
    if (ctx.state === 'running') sound()
    else
      void ctx
        .resume()
        .then(sound)
        .catch(() => {})
  }
}
export const chimes = new Chimes()
document.documentElement.classList.toggle('reduce', chimes.prefs.reduce)
