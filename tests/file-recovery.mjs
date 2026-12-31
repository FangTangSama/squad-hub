import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { mkdtempSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { chromium } from 'playwright-core'

const { HUB_BIN: hub, LIVEKIT_BIN: lk } = process.env
const url = 'http://127.0.0.1:17486'
const button = (p, name) => p.getByRole('button', { name, exact: true })

test('offline delivery reconciles lost receipts, retries reads and respects cancel', { skip: !hub || !lk, timeout: 120000 }, async (t) => {
  const dir = mkdtempSync(resolve('.tools', 'file-recovery-'))
  execFileSync(hub, ['-data', dir, '-init', 'Orion,Luna,Sol'], { windowsHide: true, stdio: 'ignore' })
  const { Members } = JSON.parse(readFileSync(join(dir, 'hub.json')))
  const opts = { windowsHide: true, stdio: 'ignore' }
  const procs = [
    spawn(lk, ['--config', join(dir, 'livekit.yaml')], opts),
    spawn(hub, ['-data', dir, '-listen', '127.0.0.1:17486'], opts),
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
  await p.addInitScript(() => {
    window.showSaveFilePicker = async ({ suggestedName }) =>
      (await navigator.storage.getDirectory()).getFileHandle(suggestedName, { create: true })
  })
  await p.goto(url)
  await p.locator('input[type=password]').fill(Members.Orion)
  await button(p, '加入小队').click()
  await button(p, '开麦').waitFor()
  await button(p, '文件传输').click()
  await p.locator('select').selectOption('Luna')
  const chunk = 4 * 1024 * 1024
  const bytes = Buffer.alloc(chunk + 317, 65)
  bytes[chunk] = 19
  const send = async name => {
    await p.locator('input[type=file]').setInputFiles({
      name, mimeType: 'application/octet-stream', buffer: bytes,
    })
    await button(p, '确认离线投递').click()
  }
  const patches = []
  let mode = 'lost', heads = 0
  await p.route('**/api/files/*', async route => {
    const req = route.request()
    if (req.method() === 'HEAD') heads++
    if (req.method() !== 'PATCH') return route.continue()
    patches.push(Number(req.headers()['upload-offset']))
    if (mode === 'cancel' || mode === 'exhaust') return route.fulfill({ status: 503 })
    if (mode === 'quota') return route.fulfill({ status: 413, body: 'fixture quota' })
    if (patches.length === 2) return route.fulfill({ status: 502 })
    // The server has already persisted the bytes. Lose only the acknowledgement.
    const response = await route.fetch()
    assert.equal(response.status(), 204)
    await route.abort('connectionreset')
  })
  await send('recovery.bin')
  await p.getByText('离线文件已送达服务器').waitFor()
  assert.deepEqual(patches, [0, chunk, chunk])
  assert.equal(heads, 4)
  const row = p.locator('.file').filter({ hasText: 'recovery.bin' })
  await row.waitFor()
  assert.equal(await row.count(), 1)

  const ranges = []
  await p.route('**/media/**', async route => {
    ranges.push(route.request().headers().range)
    if (ranges.length === 2) return route.abort('connectionreset')
    return route.continue()
  })
  await row.getByTitle('下载').click()
  await p.getByText('下载操作已完成').waitFor()
  assert.deepEqual(ranges, ['bytes=0-' + (chunk - 1), ...Array(2).fill('bytes=' + chunk + '-' + (bytes.length - 1))])
  assert.deepEqual(await p.evaluate(async () => {
    const handle = await (await navigator.storage.getDirectory()).getFileHandle('recovery.bin')
    const file = await handle.getFile()
    return [file.size, new Uint8Array(await file.slice(-317).arrayBuffer())[0]]
  }), [bytes.length, 19])

  mode = 'cancel'
  patches.length = 0
  await send('cancel.bin')
  await p.locator('.progress').getByText(/重试/).waitFor()
  await p.getByTitle('取消传输').click()
  await p.locator('.receipt').filter({hasText:'cancel.bin'}).getByText('已暂停').waitFor()
  await sleep(1200)
  assert.deepEqual(patches, [0])
  mode = 'quota'
  patches.length = 0
  await send('quota.bin')
  await p.getByText('fixture quota').waitFor()
  assert.deepEqual(patches, [0])
  mode = 'exhaust'
  patches.length = 0
  await send('unavailable.bin')
  await p.getByText(/重选同一文件可续传/).waitFor()
  assert.deepEqual(patches, [0, 0, 0, 0])
  await p.locator('.receipt').filter({hasText:'quota.bin'}).getByText('传输失败').waitFor()
  await p.locator('.receipt').filter({hasText:'recovery.bin'}).getByText('已保存并校验').waitFor()
  assert.deepEqual(errors, [])
})
