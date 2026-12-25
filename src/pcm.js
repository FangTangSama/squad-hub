// Stereo float32, 48 kHz. Limit the backlog if a WebView thread stalls.
class GamePCM extends AudioWorkletProcessor {
  constructor() {
    super()
    this.queue = []
    this.pos = 0
    this.port.onmessage = ({ data }) => {
      if (this.queue.length >= 6) {
        this.queue.shift()
        this.pos = 0
      }
      this.queue.push(new Float32Array(data))
    }
  }
  process(_, outputs) {
    const [left, right] = outputs[0]
    for (let i = 0; i < left.length && this.queue.length; i++) {
      const samples = this.queue[0]
      left[i] = samples[this.pos++]
      right[i] = samples[this.pos++]
      if (this.pos === samples.length) {
        this.queue.shift()
        this.pos = 0
      }
    }
    return true
  }
}
registerProcessor('game-pcm', GamePCM)
