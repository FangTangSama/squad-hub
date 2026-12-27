import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { mkdtempSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { chromium } from 'playwright-core'

const { HUB_BIN: hub, LIVEKIT_BIN: lk } = process.env
const url = 'http://127.0.0.1:17485'
const button = (p, name) => p.getByRole('button', { name, exact: true })

test('cancel manual, saved and maintenance joins, then restore muted with drafts', { skip: !hub || !lk, timeout: 120000 }, async (t) => {
  const dir = mkdtempSync(resolve('.tools', 'connect-'))
  execFileSync(hub, ['-data', dir, '-init', 'Orion,Luna,Sol'], { windowsHide: true, stdio: 'ignore' })
  const { Members } = JSON.parse(readFileSync(join(dir, 'hub.json')))
  const opts = { windowsHide: true, stdio: 'ignore' }
  const procs = [
    spawn(lk, ['--config', join(dir, 'livekit.yaml')], opts),
    spawn(hub, ['-data', dir, '-listen', '127.0.0.1:17485'], opts),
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
  const p = await browser.newPage({ viewport: { width: 960, height: 680 } })
  p.setDefaultTimeout(12000)
  p.on('pageerror', error => errors.push(error.name))
  const submit = button(p, '加入小队')
  const muted = button(p, '开麦')
  const input = p.locator('input[type=password]')
  let joins = 0
  p.on('request', req => { if (req.url().endsWith('/api/join')) joins++ })

  // Hold a real API request past the user's click. A late response must not
  // enter a room, even after a different connection attempt has started.
  async function interrupt(path, start, label, returned) {
    const held = Promise.withResolvers()
    const release = Promise.withResolvers()
    const route = async r => {
      held.resolve()
      await release.promise
      await r.continue().catch(() => {})
    }
    await p.route(url + path, route, { times: 1 })
    try {
      await start()
      await Promise.race([held.promise, sleep(10000, null, { ref: false }).then(() => assert.fail('request missing'))])
      await button(p, label).click({ timeout: 2500 })
      await returned.waitFor({ timeout: 2000 })
    } finally {
      release.resolve()
    }
    await sleep(350)
    assert.equal(await muted.count(), 0)
  }

  await p.goto(url)
  await input.fill(Members.Orion)
  await interrupt('/api/join', () => submit.click(), '取消连接', submit)
  assert.ok((await input.inputValue()) === Members.Orion, 'manual input lost')
  await interrupt('/api/channels', () => submit.click(), '取消连接', submit)
  await submit.click()
  await muted.waitFor()
  const again = button(p, '重新加入')
  await interrupt('/api/join', () => p.reload(), '取消连接', again)
  await again.click()
  await muted.waitFor()

  // Simulate a launcher transition only at the maintenance endpoint.
  let restart = false
  await p.route(url + '/api/maintenance', async route => {
    const response = await route.fetch()
    const info = await response.json()
    if (restart) info.boot = 'local-fixture-restart'
    await route.fulfill({ response, json: info })
  })
  await interrupt('/api/join', () => { restart = true }, '取消重连', again)
  restart = false
  const cancelled = joins
  await sleep(1500)
  assert.equal(joins, cancelled)
  await again.click()
  await muted.waitFor()
  await muted.click()
  await button(p, '静音').waitFor()
  const general = button(p, '打开文字频道 综合聊天')
  const composer = p.getByRole('textbox', { name: '输入消息' })
  await general.click()
  await composer.fill('unsent local draft')
  const before = joins
  restart = true
  await p.waitForRequest(url + '/api/join')
  restart = false
  await muted.waitFor()
  await general.click()
  assert.equal(await composer.inputValue(), 'unsent local draft')
  assert.equal(joins, before + 1)
  assert.deepEqual(errors, [])
})
