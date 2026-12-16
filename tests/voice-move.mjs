import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { mkdtempSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { chromium } from 'playwright-core'

const { HUB_BIN: hub, LIVEKIT_BIN: lk } = process.env
const url = 'http://127.0.0.1:17468'
const button = (p, name) => p.getByRole('button', { name, exact: true })

test('move members via sidebar and menu with real local voice rooms', { skip: !hub || !lk, timeout: 120000 }, async (t) => {
  const dir = mkdtempSync(resolve('.tools', 'voice-move-'))
  execFileSync(hub, ['-data', dir, '-init', 'Orion,Luna,Sol'], { windowsHide: true, stdio: 'ignore' })
  const { Members } = JSON.parse(readFileSync(join(dir, 'hub.json')))
  const opts = { windowsHide: true, stdio: 'ignore' }
  const procs = [
    spawn(lk, ['--config', join(dir, 'livekit.yaml')], opts),
    spawn(hub, ['-data', dir, '-listen', '127.0.0.1:17468'], opts),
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
  const enter = async (name) => {
    const p = await browser.newPage({ viewport: { width: 1176, height: 774 } })
    p.setDefaultTimeout(12000)
    p.on('pageerror', (e) => errors.push(e.name))
    if (name === 'Luna') await p.addInitScript(() => {
      // Pause delivery of one already-authorized command, not the actual room switch.
      const original = window.fetch.bind(window)
      window.fetch = async (...args) => {
        const res = await original(...args)
        if (window.holdMove && res.status === 200 && res.url.includes('/api/channels?since=') &&
            (await res.clone().json()).move) {
          await new Promise(resolve => { window.releaseMove = resolve })
        }
        return res
      }
    })
    await p.goto(url)
    await p.locator('input[type=password]').fill(Members[name])
    await button(p, '加入小队').click()
    await button(p, '开麦').waitFor()
    return p
  }
  const owner = await enter('Orion')
  const peer = await enter('Luna')

  const mover = await enter('Sol')
  const person = p => p.locator('.person').filter({ hasText: 'Luna' })
  const connected = (p, name) => p.locator('.connection').filter({ hasText: name }).waitFor()
  const movable = p => p.locator('.person[draggable="true"]').filter({ hasText: 'Luna' })
  await movable(owner).waitFor()
  assert.equal(await movable(mover).count(), 0)
  await peer.bringToFront()
  await button(peer, '开麦').click()
  await button(peer, '静音').waitFor()
  await button(peer, '开启摄像头').click()
  await button(peer, '关闭摄像头').waitFor()
  await person(owner).dragTo(button(owner, '进入语音频道 排位车队'))
  await connected(peer, '排位车队')
  await peer.getByText('Orion 把你移到了「排位车队」', { exact: true }).waitFor()
  await button(peer, '开麦').waitFor()
  await button(peer, '开启摄像头').waitFor()
  await owner.getByTitle('编辑频道 休闲区').click()
  await owner.getByLabel('Luna 的语音权限').selectOption('listen')
  await button(owner, '保存更改').click()
  await owner.locator('.person').filter({ hasText: 'Sol' }).click()
  await owner.locator('.roleSettings summary').click()
  assert.equal(await owner.getByLabel('权限成员').count(), 0)
  await button(owner, '只授予移动成员').click()
  await button(owner, '确认只授予移动成员').click()
  await movable(mover).click()
  await mover.getByLabel('移动 Luna 到').selectOption('chill')
  await connected(peer, '休闲区 · 仅收听')
  await peer.getByText('Sol 把你移到了「休闲区」', { exact: true }).waitFor()
  assert.equal(await button(peer, '仅收听').isDisabled(), true)
  assert.equal(await button(mover, '新建文字频道').count(), 0)
  await peer.evaluate(() => { window.holdMove = true })
  await movable(mover).click()
  await mover.getByLabel('移动 Luna 到').selectOption('ranked')
  await peer.waitForFunction(() => !!window.releaseMove)
  await button(peer, '离开频道').click()
  await connected(peer, '未连接语音')
  await movable(mover).waitFor({ state: 'hidden' })
  await person(mover).click()
  await mover.locator('dialog').waitFor()
  assert.equal(await mover.getByLabel('移动 Luna 到').count(), 0)
  // Even a rejoin of the very same channel is a different LiveKit session.
  await button(peer, '进入语音频道 休闲区').click()
  await connected(peer, '休闲区 · 仅收听')
  const requests = []
  peer.on('request', r => { if (r.url().includes('/join?move=')) requests.push(r.method()) })
  const nextPoll = peer.waitForRequest(r => r.url().includes('/api/channels?since='))
  await peer.evaluate(() => { window.holdMove = false; window.releaseMove() })
  await nextPoll
  assert.deepEqual(requests, [])
  await connected(peer, '休闲区 · 仅收听')
  assert.deepEqual(errors, [])
})
