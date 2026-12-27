import { LocalAudioTrack } from 'livekit-client'
import { preference } from './device'
import url from './mic-worklet.js?url&no-inline'

let model: Promise<WebAssembly.Module> | undefined
async function localModel() {
  const response = await fetch('/third-party/rnnoise.wasm', {
    redirect: 'error',
    signal: AbortSignal.timeout(4000),
  })
  if (!response.ok) throw Error()
  const bytes = await response.arrayBuffer()
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
  if (
    Array.from(hash, (x) => x.toString(16).padStart(2, '0')).join('') !==
    '677147b9248aedc0a00de79dc090d1ecead37c08c8bb773a790da16109d2c487'
  )
    throw Error()
  return WebAssembly.compile(bytes)
}

type Graph = {
  ctx: AudioContext
  source: MediaStreamAudioSourceNode
  node: AudioWorkletNode
  raw: MediaStreamTrack
  ready?: (ok: boolean) => void
}

export type MicChoice = { ai: boolean; gate: boolean; threshold: number; gain: number }
const defaults: MicChoice = { ai: false, gate: false, threshold: -42, gain: 100 }
function choice(input: Partial<MicChoice>): MicChoice {
  const value = { ...defaults, ...input }
  return {
    ai: value.ai === true,
    gate: value.gate === true,
    threshold: Number.isInteger(value.threshold) ? Math.max(-65, Math.min(-15, value.threshold)) : -42,
    gain: Number.isInteger(value.gain) ? Math.max(10, Math.min(200, value.gain)) : 100,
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
  private graph?: Graph
  private generation = 0
  allowed = false
  settings = defaults
  meter = { db: -80, open: false }
  failed = false
  constructor(
    private key: string,
    private fallback: () => void,
    private refresh: () => void,
  ) {
    try {
      this.settings = choice(JSON.parse(preference(key) || '{}'))
    } catch {}
  }
  aiStatus: 'basic' | 'loading' | 'active' | 'fallback' = 'basic'
  private compiled?: WebAssembly.Module
  private get active() {
    return this.aiStatus === 'active'
  }
  private async startAI(graph: Graph) {
    if (
      !this.compiled ||
      graph.ctx.sampleRate !== 48000 ||
      graph.raw.getSettings().noiseSuppression !== false
    )
      return
    const ready = await new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => resolve(false), 1500)
      graph.ready = (ok) => {
        clearTimeout(timer)
        resolve(ok)
      }
      try {
        graph.node.port.postMessage({ model: this.compiled })
      } catch {
        graph.ready(false)
      }
    })
    graph.ready = undefined
    if (this.graph !== graph) return
    if (!ready) graph.node.port.postMessage({ model: null })
    this.aiStatus = ready ? 'active' : 'fallback'
  }
  get needed() {
    return this.settings.ai || this.settings.gate || this.settings.gain !== 100
  }
  configure(patch: Partial<MicChoice>) {
    this.settings = choice({ ...this.settings, ...patch })
    preference(this.key, JSON.stringify(this.settings))
    this.graph?.node.port.postMessage(this.settings)
    if (patch.ai !== undefined) {
      if (!patch.ai) this.compiled = undefined
      this.aiStatus = 'basic'
    }
  }
  allow(value: boolean) {
    this.allowed = value
    this.graph?.node.port.postMessage({ allowed: value })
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
    this.graph = { ctx, source, node, raw: track }
    this.processedTrack = dest.stream.getAudioTracks()[0]
    this.allow(this.allowed)
    node.port.onmessage = ({ data }) => {
      if (this.graph?.node !== node) return
      if ('ready' in data) this.graph.ready?.(data.ready)
      else if (this.allowed) this.meter = data
    }
    node.onprocessorerror = this.fallback
    ctx.addEventListener('statechange', this.onState)
    source.connect(node).connect(dest)
    if (this.settings.ai && this.compiled) await this.startAI(this.graph)
    this.failed = false
  }
  async restart(opts: Input) {
    await this.destroy()
    try {
      await this.init(opts)
      if (this.compiled && this.settings.ai && !this.active && this.aiStatus !== 'loading') {
        this.aiStatus = 'fallback'
        if (opts.track.getSettings().noiseSuppression === false) this.fallback()
      }
      this.refresh()
    } catch {
      this.fallback()
    }
  }
  async destroy() {
    this.generation++
    this.aiStatus = 'basic'
    this.graph?.ready?.(false)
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
  private async capture(track: LocalAudioTrack, native: boolean) {
    // Chromium may resolve applyConstraints without actually changing NS.
    // Keep the selected device and the LiveKit publication across reacquisition.
    const deviceId = await track.getDeviceId(false)
    await track.restartTrack({
      deviceId,
      echoCancellation: true,
      autoGainControl: true,
      noiseSuppression: native,
    })
  }
  async basic(track: LocalAudioTrack) {
    const disabled =
      track.constraints?.noiseSuppression === false ||
      this.graph?.raw.getSettings().noiseSuppression === false
    if (disabled) await this.capture(track, true)
  }
  async apply(track: LocalAudioTrack) {
    const ai = this.settings.ai
    if (!ai) {
      await this.basic(track)
      this.aiStatus = 'basic'
    }
    if (this.needed && track.getProcessor() !== this) {
      try {
        await track.setProcessor(this)
      } catch {
        if (track.getProcessor() === this) await track.stopProcessor()
        else await this.destroy()
        this.failed = true
        return
      }
    } else if (!this.needed && track.getProcessor() === this) {
      await track.stopProcessor()
      this.failed = false
      return
    }
    if (!ai || this.aiStatus === 'active' || this.aiStatus === 'fallback' || !this.graph) return
    this.aiStatus = 'loading'
    this.refresh()
    try {
      if (
        this.graph.ctx.sampleRate !== 48000 ||
        !navigator.mediaDevices.getSupportedConstraints().noiseSuppression
      )
        throw Error()
      if (!model) {
        model = localModel()
        model.catch(() => {
          model = undefined
        })
      }
      this.compiled = await model
      if (!this.settings.ai || !this.graph) return
      if (this.graph.raw.getSettings().noiseSuppression !== false) {
        await this.capture(track, false)
      } else await this.startAI(this.graph)
      if (!this.active) throw Error()
    } catch {
      this.compiled = undefined
      await this.basic(track)
      this.aiStatus = 'fallback'
    }
    this.refresh()
  }
}
