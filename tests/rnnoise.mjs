import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { chromium } from 'playwright-core'

// Public domain, Dvortygirl, https://commons.wikimedia.org/wiki/File:En-us-hello.ogg
// Local fixture only. Never capture a microphone or send samples to a network.
test('local RNNoise worklet reduces noise and preserves correlated speech', async (t) => {
  const speech = readFileSync('tests/fixtures/hello.ogg')
  assert.equal(
    createHash('sha256').update(speech).digest('hex'),
    'ade8485f1cfd454e27ec1bb93cc0234d3187b2507230f72e96f46ac686e82972',
  )
  const browser = await chromium.launch({
    channel: 'chrome',
    args: ['--mute-audio', '--disable-background-networking'],
  })
  t.after(() => browser.close())
  const p = await browser.newPage()
  await p.route('**/*', (r) => r.fulfill({ contentType: 'text/html', body: '<body></body>' }))
  await p.goto('http://127.0.0.1:17494/')
  const results = await p.evaluate(
    async ({ script, weights, speech }) => {
      const bytes = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0))
      const rate = 48000
      const context = new OfflineAudioContext(1, rate * 4, rate)
      const clip = (await context.decodeAudioData(bytes(speech).buffer)).getChannelData(0)
      const source = context.createBufferSource()
      const buffer = context.createBuffer(1, rate * 4, rate)
      const input = buffer.getChannelData(0)
      let seed = 99
      for (let i = 0; i < input.length; i++) {
        seed = (Math.imul(1664525, seed) + 1013904223) >>> 0
        input[i] = 0.025 * (seed / 2147483648 - 1)
      }
      const peak = clip.reduce((v, x) => Math.max(v, Math.abs(x)), 0)
      for (let i = 0; i < clip.length; i++) input[rate + i] += (clip[i] * 0.6) / peak
      source.buffer = buffer
      await context.audioWorklet.addModule(
        URL.createObjectURL(new Blob([script], { type: 'application/javascript' })),
      )
      const node = new AudioWorkletNode(context, 'squad-mic', {
        processorOptions: { gain: 100, gate: false, threshold: -42 },
      })
      source.connect(node).connect(context.destination)
      const compiled = await WebAssembly.compile(bytes(weights))
      let ready = false
      node.port.onmessage = ({ data }) => {
        if (data.ready) ready = true
      }
      node.port.postMessage({ model: compiled })
      source.start()
      const start = performance.now()
      const out = (await context.startRendering()).getChannelData(0)
      const elapsed = performance.now() - start
      const power = (a) => a.reduce((v, x) => v + x * x, 0)
      const noise = (a) => power(a.subarray(3 * rate, rate * 4))
      let corr = 0,
        delay = 0
      for (let lag = 0; lag <= 1920; lag += 16) {
        let xy = 0,
          yy = 0,
          xx = 0
        for (let i = 0; i < clip.length; i += 3) {
          const y = out[rate + i + lag],
            x = clip[i]
          xy += x * y
          yy += y * y
          xx += x * x
        }
        const r = xy / Math.sqrt(xx * yy)
        if (r > corr) {
          corr = r
          delay = lag / 48
        }
      }
      return {
        ready,
        corr,
        delayMs: delay,
        renderMs: elapsed,
        noiseDb: 10 * Math.log10(noise(out) / noise(input)),
        peak: out.reduce((v, x) => Math.max(v, Math.abs(x)), 0),
      }
    },
    {
      script: readFileSync('src/mic-worklet.js', 'utf8'),
      weights: readFileSync('public/third-party/rnnoise.wasm', 'base64'),
      speech: speech.toString('base64'),
    },
  )
  console.log(results)
  assert.ok(results.ready)
  assert.ok(results.corr > 0.55 && results.delayMs > 5 && results.delayMs < 35)
  assert.ok(results.noiseDb < -6 && results.peak < 1)
})
