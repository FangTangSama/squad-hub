import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { mkdtempSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { chromium } from 'playwright-core'

const { HUB_BIN: hub, LIVEKIT_BIN: lk } = process.env
const url = 'http://127.0.0.1:17490'
const button = (p, name) => p.getByRole('button', { name, exact: true })

test(
  'manual stream choices survive reload without starting capture',
  { skip: !hub || !lk, timeout: 120000 },
  async (t) => {
    const dir = mkdtempSync(resolve('.tools', 'choices-'))
    execFileSync(hub, ['-data', dir, '-init', 'Orion,Luna,Sol'], { windowsHide: true, stdio: 'ignore' })
    const { Members } = JSON.parse(readFileSync(join(dir, 'hub.json')))
    const opts = { windowsHide: true, stdio: 'ignore' }
    const procs = [
      spawn(lk, ['--config', join(dir, 'livekit.yaml')], opts),
      spawn(hub, ['-data', dir, '-listen', '127.0.0.1:17490'], opts),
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
      window.pickerCalls = 0
      navigator.mediaDevices.getDisplayMedia = async () => {
        window.pickerCalls++
        throw new DOMException('cancel', 'NotAllowedError')
      }
    })
    async function open() {
      await Promise.race([button(p, '加入小队').waitFor(), button(p, '开麦').waitFor()])
      if (await button(p, '加入小队').isVisible()) {
        await p.locator('input[type=password]').fill(Members.Orion)
        await button(p, '加入小队').click()
      }
      await button(p, '开麦').waitFor()
      await p.locator('footer').getByText('共享画面').click()
      assert.equal(await p.evaluate(() => window.pickerCalls), 0)
    }
    await p.goto(url)
    await open()
    const layer = p.getByRole('checkbox', { name: /为弱网观众增加省流层/ })
    const rate = p.locator('#rate')
    assert.ok(await layer.isChecked())
    await button(p, '720p30').click()
    assert.equal(await rate.inputValue(), '4')
    await rate.press('ArrowLeft')
    await layer.uncheck()
    await p.getByText(/只发主层/).waitFor()
    await p.reload()
    await open()
    assert.equal(await layer.isChecked(), false)
    assert.equal(await button(p, '720p30').getAttribute('aria-pressed'), 'true')
    assert.equal(await rate.inputValue(), '3')
    await layer.check()
    await p.getByText(/浏览器可能暂停主层/).waitFor()
    await p.getByLabel('视频编码').selectOption('vp9')
    await p.getByText(/此编码可能只提供单层/).waitFor()
    await p.getByText('选择窗口').click()
    await p.waitForFunction(() => window.pickerCalls === 1)
    await p.locator('footer').getByText('共享画面').click()
    assert.equal(await rate.inputValue(), '3')
    assert.deepEqual(errors, [])
  },
)
