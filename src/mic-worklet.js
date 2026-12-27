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
    this.port.onmessage = ({ data }) => this.configure(data)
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
      const a = (x?.[i] ?? 0) * this.envelope * this.gain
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
