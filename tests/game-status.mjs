import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { mkdtempSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { chromium } from 'playwright-core'

const { HUB_BIN: hub, LIVEKIT_BIN: lk } = process.env
const url = 'http://127.0.0.1:17473'
const button = (p, name) => p.getByRole('button', { name, exact: true })

test('game status is opt-in, authenticates presence and hides stale users', { skip: !hub || !lk, timeout: 120000 }, async (t) => {
  const dir = mkdtempSync(resolve('.tools', 'game-status-'))
  execFileSync(hub, ['-data', dir, '-init', 'Orion,Luna,Sol'], { windowsHide: true, stdio: 'ignore' })
  const { Members } = JSON.parse(readFileSync(join(dir, 'hub.json')))
  const opts = { windowsHide: true, stdio: 'ignore' }
  const procs = [
    spawn(lk, ['--config', join(dir, 'livekit.yaml')], opts),
    spawn(hub, ['-data', dir, '-listen', '127.0.0.1:17473'], opts),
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
    if (name === 'Luna') {
      const mock = readFileSync('node_modules/@tauri-apps/api/mocks.js', 'utf8').replace(/^export .*$/m, '')
      await p.addInitScript({ content: mock + '; window.isTauri = true; mockIPC(' +
        "(cmd) => cmd === 'plugin:app|version' ? '0.5.1' : cmd === 'game_scan_counts' ? {steam:0,epic:0,skipped:0} : null, {shouldMockEvents:true});" })
      await p.addInitScript(() => {
        window.gameWrites = []
        const request = window.fetch.bind(window)
        window.fetch = async (url, options) => {
          if (String(url).endsWith('/api/game-status') && options?.method === 'POST') {
            window.gameWrites.push(JSON.parse(await options.body.text()))
          }
          return request(url, options)
        }
      })
    }
    await p.goto(url)
    if (name === 'Luna') await p.locator('input[type=url]').fill(url)
    await p.getByRole('checkbox').uncheck()
    await p.locator('input[type=password]').fill(key)
    await button(p, '加入小队').click()
    await button(p, '开麦').waitFor()
    return p
  }


  const publisher = await enter('Luna')
  const viewer = await enter('Sol')
  const privateRoom = await fetch(url + '/api/channels', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + Members.Orion, 'Content-Type': 'application/json' },
    body: JSON.stringify({ kind: 'voice', name: 'Synthetic private zone', private: true, members: ['Luna'] }),
  })
  assert.equal(privateRoom.status, 200)
  const roomLabel = '进入语音频道 Synthetic private zone'
  await button(publisher, roomLabel).click()
  await publisher.locator('.connection').getByText('Synthetic private zone').waitFor()
  const member = viewer.locator('.person').filter({ hasText: 'Luna' })
  const badge = member.locator('.currentGame')
  const path = '/api/game-status'
  const writes = () => publisher.evaluate(() => window.gameWrites)
  const title = value => publisher.evaluate(payload =>
    window.__TAURI_INTERNALS__.invoke('plugin:event|emit', { event: 'squad-game-title', payload }), value)
  const changed = () => publisher.waitForResponse(r => r.url().endsWith(path) && r.request().method() === 'POST')
  await button(publisher, '用户设置').click()
  await button(publisher, '本机').click()
  const share = publisher.getByRole('switch', { name: '向队友显示游戏状态' })
  assert.equal(await share.getAttribute('aria-checked'), 'false')
  const detection = publisher.getByRole('switch', { name: '自动识别游戏' })
  await detection.click()
  await publisher.getByRole('switch', { name: '自动识别游戏', checked: true }).waitFor()
  await title('Overwatch')
  assert.equal((await writes()).length, 0)
  assert.equal(await badge.count(), 0)

  let pending = changed()
  await share.click()
  assert.equal((await pending).status(), 204)
  assert.deepEqual(Object.keys((await writes())[0]).sort(), ['sid', 'title'])
  assert.equal((await writes())[0].title, 'Overwatch')
  await badge.filter({ hasText: 'Overwatch' }).waitFor({ timeout: 22000 })
  assert.equal(await button(viewer, roomLabel).count(), 0)
  const reader = async () => await (await fetch(url + path, { headers: {
    Authorization: 'Bearer ' + Members.Sol,
  } })).json()
  assert.deepEqual(Object.keys((await reader()).Luna).sort(), ['sid', 'title'])
  const before = (await writes()).length
  pending = changed()
  await title('C:/synthetic/Unverified.exe')
  assert.equal((await pending).status(), 204)
  assert.equal((await writes())[before].title, '')
  assert.deepEqual(await reader(), {})
  await badge.waitFor({ state: 'detached', timeout: 22000 })

  pending = changed()
  await title('VALORANT')
  assert.equal((await pending).status(), 204)
  await badge.filter({ hasText: 'VALORANT' }).waitFor({ timeout: 22000 })
  pending = changed()
  await share.click()
  assert.equal((await pending).status(), 204)
  assert.deepEqual(await reader(), {})
  await badge.waitFor({ state: 'detached', timeout: 22000 })
  pending = changed()
  await share.click()
  assert.equal((await pending).status(), 204)
  await badge.waitFor({ timeout: 22000 })
  await publisher.close()
  await badge.waitFor({ state: 'detached', timeout: 22000 })
  const end = Date.now() + 8000
  while (Object.keys(await reader()).length && Date.now() < end) await sleep(150)
  assert.deepEqual(await reader(), {})
  assert.deepEqual(errors, [])
})
