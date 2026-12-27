import test from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { readFileSync } from 'node:fs'

test('actual microphone worklet handles quiet gaps, onset, release and overload', async (t) => {
  const browser = await chromium.launch({
    channel: 'chrome',
    args: ['--mute-audio', '--disable-background-networking'],
  })
  t.after(() => browser.close())
  const p = await browser.newPage()
  await p.route('**/*', (r) =>
    r.request().url().endsWith('.js')
      ? r.fulfill({ contentType: 'application/javascript', body: readFileSync('src/mic-worklet.js') })
      : r.fulfill({ contentType: 'text/html', body: '<body></body>' }),
  )
  await p.goto('http://127.0.0.1:17492/')
  for (const rate of [44100, 48000]) {
    const data = await p.evaluate(
      async ({ rate, script }) => {
        const ctx = new OfflineAudioContext(1, rate, rate)
        await ctx.audioWorklet.addModule(
          URL.createObjectURL(new Blob([script], { type: 'application/javascript' })),
        )
        const source = ctx.createBufferSource()
        const buf = ctx.createBuffer(1, rate, rate)
        const x = buf.getChannelData(0)
        for (let i = 0; i < rate; i++) {
          const ms = (i * 1000) / rate
          const amplitude =
            ms < 100 ? 0.002 : ms < 200 ? 0.12 : ms < 320 ? 0.002 : ms < 380 ? 0.12 : ms < 820 ? 0.002 : 1
          x[i] = amplitude * Math.sin((i * 2 * Math.PI * 400) / rate)
        }
        source.buffer = buf
        const node = new AudioWorkletNode(ctx, 'squad-mic', {
          processorOptions: { gain: 200, gate: true, threshold: -36 },
        })
        source.connect(node).connect(ctx.destination)
        source.start()
        const before = performance.now()
        const y = (await ctx.startRendering()).getChannelData(0)
        const peak = (a, b) =>
          y.subarray((rate * a) / 1000, (rate * b) / 1000).reduce((mx, v) => Math.max(mx, Math.abs(v)), 0)
        return {
          rate,
          renderMs: performance.now() - before,
          noise: peak(5, 90),
          onset: peak(100, 104),
          speech: peak(130, 190),
          gap: peak(250, 300),
          tail: peak(450, 550),
          closed: peak(780, 810),
          limit: peak(850, 990),
        }
      },
      { rate, script: readFileSync('src/mic-worklet.js', 'utf8') },
    )
    console.log(data)
    assert.equal(data.noise, 0)
    assert.ok(data.onset > 0.19 && data.speech > 0.239 && data.speech < 0.241)
    assert.ok(data.gap > 0.0039 && data.tail > 0.0039 && data.closed < 0.00001)
    assert.ok(data.limit > 0.95 && data.limit < 1)
  }
})
