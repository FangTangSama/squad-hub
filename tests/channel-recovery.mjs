import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { mkdtempSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { chromium } from 'playwright-core'

const { HUB_BIN: hub, LIVEKIT_BIN: lk } = process.env
const url = 'http://127.0.0.1:17483'
const button = (p, name) => p.getByRole('button', { name, exact: true })

test('channel outage recovers on retry, online and timer without rejoining voice', { skip: !hub || !lk, timeout: 120000 }, async (t) => {
  const dir = mkdtempSync(resolve('.tools', 'recovery-'))
  execFileSync(hub, ['-data', dir, '-init', 'Orion,Luna,Sol'], { windowsHide: true, stdio: 'ignore' })
  const { Members } = JSON.parse(readFileSync(join(dir, 'hub.json')))
  const opts = { windowsHide: true, stdio: 'ignore' }
  const procs = [
    spawn(lk, ['--config', join(dir, 'livekit.yaml')], opts),
    spawn(hub, ['-data', dir, '-listen', '127.0.0.1:17483'], opts),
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
  const enter = async (name, key = Members[name]) => {
    const p = await browser.newPage({ viewport: { width: 1176, height: 774 } })
    p.setDefaultTimeout(12000)
    p.on('pageerror', (e) => errors.push(e.name))
    let failed = false
    await p.route('**/api/channels**', route => {
      const url = new URL(route.request().url())
      if (url.pathname !== '/api/channels') return route.continue()
      if (url.searchParams.has('since') && failures < 3 && !failed) {
        failed = true
        failures++
        return route.fulfill({ status: 503 })
      }
      if (failed && !url.search) {
        snapshots++
        failed = false
      }
      return route.continue()
    })
    await p.goto(url)
    await p.locator('input[type=password]').fill(key)
    await button(p, '加入小队').click()
    await button(p, '开麦').waitFor()
    return p
  }


  let failures = 0, snapshots = 0
  const p = await enter('Orion')
  const retry = button(p, '重试同步')
  await retry.click()
  await p.waitForFunction(() => !!document.querySelector('.syncing button'))
  await p.evaluate(() => {
    window.dispatchEvent(new Event('online'))
    window.dispatchEvent(new Event('online'))
  })
  await retry.waitFor()
  await p.locator('.syncing').waitFor({ state: 'hidden' })
  assert.equal(failures, 3)
  assert.equal(snapshots, 3)
  assert.ok(await button(p, '开麦').isVisible())
  assert.deepEqual(errors, [])
})
