import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { mkdtempSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { chromium } from 'playwright-core'

const { HUB_BIN: hub, LIVEKIT_BIN: lk } = process.env
const url = 'http://127.0.0.1:17488'
const button = (p, name) => p.getByRole('button', { name, exact: true })

test('attachment cache rejects ambiguous legacy entries and separates users on one browser', { skip: !hub || !lk, timeout: 120000 }, async (t) => {
  const dir = mkdtempSync(resolve('.tools', 'attachment-cache-'))
  execFileSync(hub, ['-data', dir, '-init', 'Orion,Luna,Sol'], { windowsHide: true, stdio: 'ignore' })
  const { Members } = JSON.parse(readFileSync(join(dir, 'hub.json')))
  const opts = { windowsHide: true, stdio: 'ignore' }
  const procs = [
    spawn(lk, ['--config', join(dir, 'livekit.yaml')], opts),
    spawn(hub, ['-data', dir, '-listen', '127.0.0.1:17488'], opts),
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
  const login = async user => {
    await p.locator('input[type=password]').fill(Members[user])
    await p.getByRole('checkbox').uncheck()
    await button(p, '加入小队').click()
    await button(p, '开麦').waitFor()
    await button(p, '打开文字频道 综合聊天').click()
    await p.getByRole('textbox', { name: '输入消息' }).waitFor()
  }
  const logout = async () => {
    await button(p, '用户设置').click()
    await button(p, '本机').click()
    await button(p, '退出小队').click()
    await button(p, '加入小队').waitFor()
  }
  let reads = 0
  p.on('request', r => {
    if (r.method() === 'GET' && /messages\/\d+\/media$/.test(r.url())) reads++
  })
  await p.goto(url)
  await login('Orion')
  // Use a fresh test origin/profile and two real, differently sized PNGs.
  const png = await p.evaluate(async () => {
    const canvas = document.createElement('canvas')
    const render = async width => {
      canvas.width = width
      canvas.height = 16
      return new Promise(resolve => canvas.toBlob(resolve, 'image/png'))
    }
    const old = await render(7)
    const cache = await caches.open('squadhub-media-v1')
    await cache.put('/_squadhub_cache/' + encodeURIComponent('频道 - 综合聊天/1_same.png'), new Response(old))
    return [...new Uint8Array(await (await render(42)).arrayBuffer())]
  })
  await p.locator('.compose input[type=file]').setInputFiles({
    name: 'same.png', mimeType: 'image/png', buffer: Buffer.from(png),
  })
  await button(p, '发送消息').click()
  const picture = p.locator('.chatMedia img[alt="same.png"]')
  const verify = async count => {
    await picture.waitFor()
    await picture.evaluate(image => image.decode())
    assert.equal(await picture.evaluate(img => img.naturalWidth), 42)
    assert.equal(reads, count)
  }
  await verify(1)
  await logout()
  await login('Luna')
  await verify(2)
  await logout()
  await login('Orion')
  await verify(2)
  const retained = await p.evaluate(async () => {
    const cache = await caches.open('squadhub-media-v1')
    return !!await cache.match('/_squadhub_cache/' + encodeURIComponent('频道 - 综合聊天/1_same.png'))
  })
  assert.equal(retained, true)
  assert.deepEqual(errors, [])
})
