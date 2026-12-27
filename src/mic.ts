import { LocalAudioTrack } from 'livekit-client'
import { preference } from './device'
import url from './mic-worklet.js?url&no-inline'

export type MicChoice = { gate: boolean; threshold: number; gain: number }
const defaults: MicChoice = { gate: false, threshold: -42, gain: 100 }
function choice(input: Partial<MicChoice>): MicChoice {
  const value = { ...defaults, ...input }
  return {
    gate: value.gate === true,
    threshold: Number.isInteger(value.threshold) ? Math.max(-65, Math.min(-15, value.threshold)) : -42,
    gain: Number.isInteger(value.gain) ? Math.max(0, Math.min(200, value.gain)) : 100,
  }
}

const loaded = new WeakMap<AudioContext, Promise<void>>()
async function load(ctx: AudioContext) {
  if (!ctx.audioWorklet || ctx.state !== 'running') throw Error()
  let promise = loaded.get(ctx)
  if (!promise) {
    promise = ctx.audioWorklet.addModule(url)
    loaded.set(ctx, promise)
    promise.catch(() => loaded.delete(ctx))
  }
  await promise
}

type Input = { track: MediaStreamTrack; audioContext: AudioContext }
export class MicProcessor {
  name = 'SquadHub microphone'
  processedTrack?: MediaStreamTrack
  private graph?: { ctx: AudioContext; source: MediaStreamAudioSourceNode; node: AudioWorkletNode }
  private generation = 0
  allowed = false
  settings = defaults
  meter = { db: -80, open: false }
  failed = false
  constructor(
    private key: string,
    private fallback: () => void,
  ) {
    try {
      this.settings = choice(JSON.parse(preference(key) || '{}'))
    } catch {}
  }
  get needed() {
    return this.settings.gate || this.settings.gain !== 100
  }
  configure(patch: Partial<MicChoice>) {
    this.settings = choice({ ...this.settings, ...patch })
    preference(this.key, JSON.stringify(this.settings))
    this.graph?.node.port.postMessage(this.settings)
  }
  allow(value: boolean) {
    this.allowed = value
    if (this.processedTrack) this.processedTrack.enabled = value
    if (!value) this.meter = { db: -80, open: false }
  }
  private onState = () => {
    if (this.graph && this.graph.ctx.state !== 'running') this.fallback()
  }
  async init({ track, audioContext: ctx }: Input) {
    const id = ++this.generation
    await load(ctx)
    if (id !== this.generation || ctx.state !== 'running') throw Error()
    const source = ctx.createMediaStreamSource(new MediaStream([track]))
    const dest = ctx.createMediaStreamDestination()
    dest.channelCount = 1
    const node = new AudioWorkletNode(ctx, 'squad-mic', {
      channelCount: 1,
      channelCountMode: 'explicit',
      outputChannelCount: [1],
      processorOptions: this.settings,
    })
    this.graph = { ctx, source, node }
    this.processedTrack = dest.stream.getAudioTracks()[0]
    this.allow(this.allowed)
    node.port.onmessage = ({ data }) => {
      if (this.allowed && this.graph?.node === node) this.meter = data
    }
    node.onprocessorerror = this.fallback
    ctx.addEventListener('statechange', this.onState)
    source.connect(node).connect(dest)
    this.failed = false
  }
  async restart(opts: Input) {
    await this.destroy()
    try {
      await this.init(opts)
    } catch {
      this.fallback()
    }
  }
  async destroy() {
    this.generation++
    if (this.graph) {
      const { ctx, node, source } = this.graph
      ctx.removeEventListener('statechange', this.onState)
      node.onprocessorerror = null
      node.port.close()
      source.disconnect()
      node.disconnect()
      this.graph = undefined
    }
    this.processedTrack?.stop()
    this.processedTrack = undefined
    this.meter = { db: -80, open: false }
  }
  async apply(track: LocalAudioTrack) {
    if (this.needed && track.getProcessor() !== this) {
      try {
        await track.setProcessor(this)
      } catch {
        if (track.getProcessor() === this) await track.stopProcessor()
        else await this.destroy()
        this.failed = true
      }
    } else if (!this.needed && track.getProcessor() === this) {
      await track.stopProcessor()
      this.failed = false
    }
  }
}
