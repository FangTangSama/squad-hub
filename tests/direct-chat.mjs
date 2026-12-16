import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { mkdtempSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { chromium } from 'playwright-core'

const { HUB_BIN: hub, LIVEKIT_BIN: lk } = process.env
const url = 'http://127.0.0.1:17471'
const button = (p, name) => p.getByRole('button', { name, exact: true })

test('two members can exchange private messages and media without revealing them to the owner', { skip: !hub || !lk, timeout: 120000 }, async (t) => {
  const dir = mkdtempSync(resolve('.tools', 'direct-chat-'))
  execFileSync(hub, ['-data', dir, '-init', 'Orion,Luna,Sol'], { windowsHide: true, stdio: 'ignore' })
  const { Members } = JSON.parse(readFileSync(join(dir, 'hub.json')))
  const opts = { windowsHide: true, stdio: 'ignore' }
  const procs = [
    spawn(lk, ['--config', join(dir, 'livekit.yaml')], opts),
    spawn(hub, ['-data', dir, '-listen', '127.0.0.1:17471'], opts),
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
    await p.goto(url)
    await p.locator('input[type=password]').fill(key)
    await button(p, '加入小队').click()
    await button(p, '开麦').waitFor()
    return p
  }


  const owner = await enter('Orion')
  const luna = await enter('Luna')
  const sol = await enter('Sol')
  const dialog = (p, who) => button(p, '打开与 ' + who + ' 的私聊')
  const composer = p => p.getByRole('textbox', { name: '输入消息' })
  const send = p => button(p, '发送消息').click()
  await luna.locator('.person').filter({ hasText: 'Sol' }).click()
  await button(luna, '发私聊').click()
  await dialog(luna, 'Sol').waitFor()
  await composer(luna).fill('synthetic private hello')
  let release
  const held = new Promise(resolve => { release = resolve })
  const path = /\/api\/channels\/dm-[^/]+\/messages$/
  await luna.route(path, async route => {
    if (route.request().method() === 'POST') await held
    await route.continue()
  })
  const sending = send(luna)
  try {
    await luna.locator('.directPending').getByText('synthetic private hello').waitFor()
    assert.equal(await sol.getByText('synthetic private hello', { exact: true }).count(), 0)
  } finally {
    release()
  }
  await sending
  await luna.locator('.post').getByText('synthetic private hello').waitFor()
  await dialog(sol, 'Luna').getByTitle('有未读私聊').waitFor()
  assert.equal(await dialog(owner, 'Luna').count(), 0)
  assert.equal(await dialog(owner, 'Sol').count(), 0)
  await dialog(sol, 'Luna').click()
  await sol.locator('.post').getByText('synthetic private hello').waitFor()
  await dialog(sol, 'Luna').getByTitle('有未读私聊').waitFor({ state: 'detached' })

  await luna.unroute(path)
  await luna.route(path, route => route.request().method() === 'POST'
    ? route.fulfill({ status: 503, body: 'synthetic retry' }) : route.continue())
  await composer(luna).fill('synthetic retry draft')
  await send(luna)
  await luna.getByRole('alert').getByText('synthetic retry', { exact: false }).waitFor()
  assert.equal(await composer(luna).inputValue(), 'synthetic retry draft')
  assert.equal(await luna.locator('.directPending').count(), 0)
  await luna.unroute(path)
  await composer(luna).fill('synthetic screenshot')
  await composer(luna).evaluate(async area => {
    const canvas = document.createElement('canvas')
    canvas.width = 32
    canvas.height = 32
    canvas.getContext('2d').fillRect(0, 0, 32, 32)
    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'))
    const data = new DataTransfer()
    data.items.add(new File([blob], 'synthetic-dm.png', { type: 'image/png' }))
    area.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
  })
  await luna.locator('.mediaDraft img').waitFor()
  const media = sol.waitForResponse(res => /\/messages\/\d+\/media$/.test(res.url()) && res.status() === 200)
  await send(luna)
  const asset = (await media).url()
  await sol.locator('.chatMedia img[alt="synthetic-dm.png"]').waitFor()
  const downloaded = sol.waitForEvent('download')
  await sol.getByRole('link', { name: '下载私聊附件' }).click()
  const saved = await downloaded
  assert.equal(saved.suggestedFilename(), 'synthetic-dm.png')
  assert.ok(readFileSync(await saved.path()).subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')))
  const forbidden = await fetch(asset, { headers: { Authorization: 'Bearer ' + Members.Orion } })
  assert.equal(forbidden.status, 404)
  await sol.reload()
  await dialog(sol, 'Luna').click()
  await sol.locator('.post').getByText('synthetic private hello').waitFor()
  await sol.locator('.chatMedia img[alt="synthetic-dm.png"]').waitFor()
  assert.equal(await sol.locator('.post').count(), 2)
  assert.deepEqual(errors, [])
})
