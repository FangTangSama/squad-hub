import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { mkdtempSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { chromium } from 'playwright-core'

const { HUB_BIN: hub, LIVEKIT_BIN: lk } = process.env
const url = 'http://127.0.0.1:17489'
const button = (p, name) => p.getByRole('button', { name, exact: true })

test('history search and reply with temporary account', { skip: !hub || !lk, timeout: 120000 }, async (t) => {
  const dir = mkdtempSync(resolve('.tools', 'direct-chat-'))
  execFileSync(hub, ['-data', dir, '-init', 'Orion,Luna,Sol'], {
    windowsHide: true,
    stdio: 'ignore',
  })
  const { Members } = JSON.parse(readFileSync(join(dir, 'hub.json')))
  const opts = { windowsHide: true, stdio: 'ignore' }
  const procs = [
    spawn(lk, ['--config', join(dir, 'livekit.yaml')], opts),
    spawn(hub, ['-data', dir, '-listen', '127.0.0.1:17489'], opts),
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
    const p = await browser.newPage({
      viewport: { width: 1176, height: 774 },
    })
    p.setDefaultTimeout(12000)
    p.on('pageerror', (e) => errors.push(e.name))
    await p.goto(url)
    await p.locator('input[type=password]').fill(key)
    await button(p, '加入小队').click()
    await button(p, '开麦').waitFor()
    return p
  }

  const auth = {
    Authorization: 'Bearer ' + Members.Orion,
    'Content-Type': 'application/json',
  }
  const path = url + '/api/channels/general/messages'
  let first
  for (let i = 0; i < 56; i++) {
    const res = await fetch(path, {
      headers: auth,
      method: 'POST',
      body: JSON.stringify({ text: '中文记录 ' + i }),
    })
    assert.equal(res.status, 200)
    const { id } = await res.json()
    if (!i) first = id
  }
  const p = await enter('Orion')
  await button(p, '打开文字频道 综合聊天').click()
  await p.locator('.post').getByText('中文记录 55', { exact: true }).waitFor()
  await button(p, '搜索聊天记录').click()
  await p.getByLabel('搜索当前会话').fill('中文记录')
  await button(p, '搜索').click()
  for (let j = 0; j < 2; j++) await button(p, '搜索更早的记录').click()
  await p
    .locator('.historyHits button')
    .filter({ hasText: /中文记录 0$/ })
    .click()
  const target = p.locator('.post.located[data-message="' + first + '"]')
  await target.waitFor()
  await target.hover()
  await target.getByTitle('回复', { exact: true }).click()
  await p.getByLabel('输入消息', { exact: true }).fill('跨页引用')
  await button(p, '发送消息').click()
  const quote = p.locator('button.quote')
  await quote.click()
  await target.waitFor()
  await button(p, '回到最新').click()
  await quote.waitFor()
  const del = await fetch(path + '/' + first, {
    headers: auth,
    method: 'DELETE',
  })
  assert.equal(del.status, 200)
  await p.getByText('原消息已删除', { exact: true }).waitFor()
  assert.equal(await quote.isDisabled(), true)
  console.log('Chinese multi-page search, jump, quote, deletion passed')
  const picker = p.getByLabel('添加本地表情')
  let uploads = 0
  p.on('request', (r) => {
    if (r.method() === 'POST' && r.url().endsWith('/messages/media')) uploads++
  })
  await button(p, '本地表情包').click()
  await picker.setInputFiles({ name: 'moving.gif', mimeType: 'image/gif', buffer: Buffer.from('GIF89a') })
  await p.getByText(/暂不支持动图/).waitFor()
  const huge = Buffer.from('89504e470d0a1a0a0000000d494844520000500000005000', 'hex')
  await picker.setInputFiles({ name: 'oversize.png', mimeType: 'image/png', buffer: huge })
  await p.getByText(/1200 万像素/).waitFor()
  for (const format of ['jpeg', 'webp', 'png']) {
    const base64 = await p.evaluate((type) => {
      const c = document.createElement('canvas')
      c.width = 640
      c.height = 480
      const ctx = c.getContext('2d')
      const im = ctx.createImageData(640, 480)
      let seed = 97
      for (let i = 0; i < im.data.length; i++)
        im.data[i] = (seed = Math.imul(seed, 1664525) + 1013904223) >>> 24
      ctx.putImageData(im, 0, 0)
      ctx.clearRect(0, 0, 40, 40)
      return c.toDataURL('image/' + type).split(',')[1]
    }, format)
    const original = Buffer.from(base64, 'base64')
    await picker.setInputFiles({ name: 'sample.' + format, mimeType: 'image/' + format, buffer: original })
    await p.getByLabel('表情名称').waitFor()
    if (format !== 'png') {
      await button(p, '取消').click()
      continue
    }
    console.log('PNG input bytes', original.length)
  }
  await p.getByLabel('表情名称').fill('试用表情')
  await button(p, '保存到本机').click()
  await button(p, '预览表情 试用表情').waitFor()
  assert.equal(uploads, 0)
  await p.reload()
  await button(p, '打开文字频道 综合聊天').click()
  await button(p, '本地表情包').click()
  await button(p, '管理表情 试用表情').click()
  await p.getByLabel('表情名称').fill('小图')
  await button(p, '保存到本机').click()
  await button(p, '预览表情 小图').click()
  await p.locator('.mediaDraft img').waitFor()
  assert.equal(uploads, 0)
  const send = () => button(p, '发送消息').click()
  await p.route('**/messages/media', (r) => r.fulfill({ status: 503, body: 'synthetic retry' }), { times: 1 })
  await send()
  await p.locator('.chatError').waitFor()
  await p.locator('.mediaDraft img').waitFor()
  await p.evaluate(() => {
    const append = FormData.prototype.append
    FormData.prototype.append = function (...args) {
      if (args[0] === 'message') window.wasSticker = JSON.parse(args[1]).sticker
      return append.apply(this, args)
    }
  })
  const sent = p.waitForResponse((r) => r.url().endsWith('/messages/media') && r.status() === 200)
  await send()
  const response = await sent
  assert.equal(await p.evaluate(() => window.wasSticker), true)
  const { id } = await response.json()
  const received = p.locator('.chatMedia img[alt="小图.png"]')
  await received.waitFor()
  const size = await received.evaluate(async (img) => {
    await img.decode()
    const canvas = document.createElement('canvas')
    const ctx = canvas.getContext('2d')
    ctx.drawImage(img, 0, 0)
    return [img.naturalWidth, img.naturalHeight, ctx.getImageData(1, 1, 1, 1).data[3]]
  })
  assert.ok(size[0] <= 320 && size[1] <= 320 && size[2] === 0)
  await button(p, '本地表情包').click()
  await button(p, '管理表情 小图').click()
  await button(p, '删除收藏').click()
  await p.getByText('本机收藏 · 0/48').waitFor()
  const read = await fetch(path + '/' + id + '/media', {
    headers: { Authorization: 'Bearer ' + Members.Luna },
  })
  assert.equal(read.status, 200)
  const bytes = await read.arrayBuffer()
  assert.ok(bytes.byteLength <= 160 * 1024)
  console.log('Received PNG bytes / width,height,alpha', bytes.byteLength, size)
  await button(p, '关闭表情包').click()
  const dmResponse = await fetch(url + '/api/direct', {
    headers: auth,
    method: 'POST',
    body: JSON.stringify({ member: 'Luna' }),
  })
  assert.equal(dmResponse.status, 200)
  const dm = (await dmResponse.json()).id
  const dmPath = url + '/api/channels/' + dm + '/messages'
  const post = await fetch(dmPath, {
    method: 'POST',
    headers: { ...auth, Authorization: 'Bearer ' + Members.Luna },
    body: JSON.stringify({ text: '仅限私聊' }),
  })
  assert.equal(post.status, 200)
  const dmId = (await post.json()).id
  await button(p, '打开与 Luna 的私聊').click()
  await button(p, '搜索聊天记录').click()
  await p.getByLabel('搜索当前会话').fill('仅限私聊')
  await button(p, '搜索').click()
  await p.locator('.historyHits button').filter({ hasText: '仅限私聊' }).click()
  await p.locator('.post.located[data-message="' + dmId + '"]').waitFor()
  const denied = await fetch(dmPath + '/search', {
    method: 'POST',
    headers: { ...auth, Authorization: 'Bearer ' + Members.Sol },
    body: JSON.stringify({ query: '仅限私聊' }),
  })
  assert.equal(denied.status, 404)
  console.log('Direct search and third-party denial passed')
  assert.deepEqual(errors, [])
})
