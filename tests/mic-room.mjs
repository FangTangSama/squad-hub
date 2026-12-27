import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { mkdtempSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { chromium } from 'playwright-core'

const { HUB_BIN: hub, LIVEKIT_BIN: lk } = process.env
const url = 'http://127.0.0.1:17493'
const button = (p, name) => p.getByRole('button', { name, exact: true })

test(
  'isolated LiveKit microphone with synthetic Chrome capture, mute, unmute and fallback',
  { skip: !hub || !lk, timeout: 120000 },
  async (t) => {
    const dir = mkdtempSync(resolve('.tools', 'mic-'))
    execFileSync(hub, ['-data', dir, '-init', 'Orion,Luna,Sol'], { windowsHide: true, stdio: 'ignore' })
    const { Members } = JSON.parse(readFileSync(join(dir, 'hub.json')))
    const opts = { windowsHide: true, stdio: 'ignore' }
    const procs = [
      spawn(lk, ['--config', join(dir, 'livekit.yaml')], opts),
      spawn(hub, ['-data', dir, '-listen', '127.0.0.1:17493'], opts),
    ]
    t.after(() => {
      for (const p of procs) if (p.exitCode === null) p.kill()
    })
    const browser = await chromium.launch({
      channel: 'chrome',
      headless: true,
      args: [
        '--autoplay-policy=no-user-gesture-required',
        '--mute-audio',
        '--use-fake-device-for-media-stream',
        '--use-fake-ui-for-media-stream',
        '--disable-background-networking',
        '--disable-background-timer-throttling',
      ],
    })
    t.after(() => browser.close())
    await sleep(800)
    assert.ok(procs.every((p) => p.exitCode === null))
    const errors = []
    const p = await browser.newPage({ viewport: { width: 1280, height: 720 } })
    p.setDefaultTimeout(12000)
    p.on('pageerror', (error) => errors.push(error.name))

    await p.addInitScript(() => {
      window.inputs = []
      window.outputs = []
      const gum = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices)
      navigator.mediaDevices.getUserMedia = async (options) => {
        if (!options.audio) throw Error('video not allowed')
        window.inputs.push(options.audio)
        const stream = await gum(options)
        window.raw = stream.getAudioTracks()[0]
        return stream
      }
      const create = AudioContext.prototype.createMediaStreamDestination
      AudioContext.prototype.createMediaStreamDestination = function () {
        const dest = create.call(this)
        window.rate = this.sampleRate
        window.outputs.push(dest.stream.getAudioTracks()[0])
        return dest
      }
    })
    await p.goto(url)
    await p.locator('input[type=password]').fill(Members.Orion)
    await button(p, '加入小队').click()
    await button(p, '开麦').waitFor()
    const settings = () => button(p, '声音设置').click()
    await settings()
    const gate = p.getByRole('switch', { name: '语音激活' })
    const gain = p.getByRole('slider', { name: '麦克风增益' })
    assert.equal(await gate.getAttribute('aria-checked'), 'false')
    assert.equal(await gain.inputValue(), '100')
    await gate.click()
    await p.getByRole('slider', { name: '激活门限' }).fill('-55')
    await gain.fill('125')
    assert.equal(await p.evaluate(() => window.inputs.length), 0)
    await p.keyboard.press('Escape')
    await button(p, '开麦').click()
    await button(p, '静音').waitFor()
    await settings()
    await p.waitForFunction(
      () => Number(document.querySelector('[aria-label="输入电平"]')?.getAttribute('aria-valuenow')) > -65,
    )
    const flags = await p.evaluate(() => [
      window.inputs[0].echoCancellation,
      window.inputs[0].noiseSuppression,
      window.outputs.some((t) => t.enabled && t.readyState === 'live'),
    ])
    console.log('AEC / NS / live processor', flags)
    assert.deepEqual(flags, [true, true, true])
    const ai = p.getByRole('switch', { name: '本地 AI 降噪' })
    assert.equal(await ai.getAttribute('aria-checked'), 'false')
    p.on('response', (r) => {
      if (r.url().includes('rnnoise.wasm')) console.log('wasm', r.status())
    })
    await p.route('**/third-party/rnnoise.wasm', (r) => r.fulfill({ status: 200, body: 'invalid' }), {
      times: 1,
    })
    await ai.click()
    await p
      .getByText(/已回退到基础降噪/)
      .first()
      .waitFor()
    assert.equal(await p.evaluate(() => window.raw.getSettings().noiseSuppression), true)
    await ai.click()
    await ai.click()
    await p
      .getByText(/RNNoise 正在|已回退/)
      .first()
      .waitFor()
    console.log(
      'mode',
      await p.locator('.micControls small[role=status]').innerText(),
      await p.evaluate(() => [
        window.rate,
        window.raw.getSettings().noiseSuppression,
        window.raw.getSettings().echoCancellation,
      ]),
    )
    await p.getByText(/RNNoise 正在/).waitFor()
    assert.equal(await p.evaluate(() => window.raw.getSettings().noiseSuppression), false)
    assert.equal(await p.evaluate(() => window.raw.getSettings().echoCancellation), true)
    await p.keyboard.press('Escape')
    await button(p, '静音').click()
    await button(p, '开麦').waitFor()
    assert.ok(await p.evaluate(() => window.outputs.every((t) => !t.enabled || t.readyState === 'ended')))
    await button(p, '开麦').click()
    await button(p, '静音').waitFor()
    await settings()
    assert.equal(await gain.inputValue(), '125')
    await p.getByText(/RNNoise 正在/).waitFor()
    await p.reload()
    await button(p, '开麦').waitFor()
    assert.equal(await p.evaluate(() => window.inputs.length), 0)
    await button(p, '开麦').click()
    await button(p, '静音').waitFor()
    await settings()
    await p.getByText(/RNNoise 正在/).waitFor()
    assert.ok(await p.evaluate(() => window.outputs.some((t) => t.enabled && t.readyState === 'live')))
    await ai.click()
    await p.waitForFunction(() => window.raw.getSettings().noiseSuppression === true)
    await button(p, '恢复默认').click()
    await p.waitForFunction(() => window.outputs.every((t) => t.readyState === 'ended'))
    await p.evaluate(() => {
      AudioContext.prototype.createMediaStreamDestination = function () {
        throw Error('synthetic device error')
      }
    })
    await gate.click()
    await p.getByText(/门限与增益未生效/).waitFor()
    await p.keyboard.press('Escape')
    await button(p, '静音').click()
    await button(p, '开麦').waitFor()
    assert.deepEqual(errors, [])
  },
)
