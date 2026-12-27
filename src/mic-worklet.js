// ABI for the pinned @jitsi/rnnoise-wasm 0.2.1 artifact. Fixed heap,
// one 480-sample input/output block. Reset model history on manual mute.
class Denoiser {
  constructor(module) {
    const api = new WebAssembly.Instance(module, {
      a: {
        a: () => 0,
        b: (to, from, n) => this.bytes.copyWithin(to, from, from + n),
      },
    }).exports
    this.api = api
    this.bytes = new Uint8Array(api.c.buffer)
    api.d()
    this.frame = api.g(480 * 4)
    this.state = api.f(0)
    if (!this.frame || !this.state) throw Error()
    this.samples = new Float32Array(api.c.buffer, this.frame, 480)
    this.samples.fill(0)
    this.offset = 0
  }
  reset() {
    this.api.e(this.state, 0)
    this.samples.fill(0)
    this.offset = 0
  }
  filter(x) {
    const n = this.offset
    const out = this.samples[n] / 32768
    this.samples[n] = x * 32768
    if (++this.offset === 480) {
      this.api.j(this.state, this.frame, this.frame)
      this.offset = 0
    }
    return out
  }
  close() {
    this.api.h(this.state)
    this.api.i(this.frame)
  }
}

// Mono microphone only. Decisions run in the render thread, independent of UI timers.
class SquadMic extends AudioWorkletProcessor {
  constructor(options) {
    super()
    this.gain = 1
    this.hold = 0
    this.elapsed = 0
    this.peak = 0
    this.attack = 1 - Math.exp(-1 / (sampleRate * 0.0007))
    this.release = 1 - Math.exp(-1 / (sampleRate * 0.018))
    this.configure(options.processorOptions)
    this.gain = this.target
    this.envelope = this.gate ? 0 : 1
    this.enabled = true
    this.port.onmessage = ({ data }) => {
      if ('allowed' in data) {
        this.enabled = data.allowed
        if (!data.allowed) {
          this.hold = 0
          this.envelope = 0
          this.peak = 0
          this.denoiser?.reset()
        }
      } else if ('model' in data) {
        this.denoiser?.close()
        this.denoiser = null
        try {
          if (data.model) this.denoiser = new Denoiser(data.model)
          this.port.postMessage({ ready: !!this.denoiser })
        } catch {
          this.port.postMessage({ ready: false })
        }
      } else this.configure(data)
    }
  }
  configure({ gate, threshold, gain }) {
    this.gate = gate
    this.threshold = 10 ** (threshold / 20)
    this.target = gain / 100
    if (!gain) this.gain = 0
    if (!gate) this.hold = 0
  }
  process(inputs, outputs) {
    const x = inputs[0][0],
      y = outputs[0][0]
    if (!this.enabled) {
      y.fill(0)
      return true
    }
    let sum = 0
    if (x) for (let i = 0; i < x.length; i++) sum += x[i] * x[i]
    const rms = Math.sqrt(sum / y.length)
    // Inspect the entire render quantum before touching its first sample.
    // Short attacks open immediately, quiet syllables get 6 dB hysteresis.
    if (this.gate && rms >= this.threshold * (this.hold > 0 ? 0.5 : 1)) this.hold = sampleRate * 0.24
    const open = !this.gate || this.hold > 0
    this.hold = Math.max(0, this.hold - y.length)
    for (let i = 0; i < y.length; i++) {
      this.envelope += (Number(open) - this.envelope) * (open ? this.attack : this.release)
      this.gain += (this.target - this.gain) * this.release
      const raw = x?.[i] ?? 0
      const a = (this.denoiser ? this.denoiser.filter(raw) : raw) * this.envelope * this.gain
      // Smooth knee above -1.4 dBFS. No lookahead or unbounded queue.
      y[i] = Math.abs(a) <= 0.85 ? a : Math.sign(a) * (0.85 + 0.149 * Math.tanh((Math.abs(a) - 0.85) / 0.149))
    }
    this.peak = Math.max(this.peak, rms)
    this.elapsed += y.length
    if (this.elapsed >= sampleRate / 12) {
      this.port.postMessage({ db: Math.round(20 * Math.log10(Math.max(0.0001, this.peak))), open })
      this.peak = this.elapsed = 0
    }
    return true
  }
}
registerProcessor('squad-mic', SquadMic)
