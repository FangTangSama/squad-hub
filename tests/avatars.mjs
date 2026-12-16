import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { mkdtempSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { chromium } from 'playwright-core'

const { HUB_BIN: hub, LIVEKIT_BIN: lk } = process.env
const url = 'http://127.0.0.1:17474'
const button = (p, name) => p.getByRole('button', { name, exact: true })

test('own custom avatar updates roster, chat and DM, then falls back', { skip: !hub || !lk, timeout: 120000 }, async (t) => {
  const dir = mkdtempSync(resolve('.tools', 'avatars-'))
  execFileSync(hub, ['-data', dir, '-init', 'Orion,Luna,Sol'], { windowsHide: true, stdio: 'ignore' })
  const { Members } = JSON.parse(readFileSync(join(dir, 'hub.json')))
  const opts = { windowsHide: true, stdio: 'ignore' }
  const procs = [
    spawn(lk, ['--config', join(dir, 'livekit.yaml')], opts),
    spawn(hub, ['-data', dir, '-listen', '127.0.0.1:17474'], opts),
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
    await p.getByRole('checkbox').uncheck()
    await p.locator('input[type=password]').fill(key)
    await button(p, '加入小队').click()
    await button(p, '开麦').waitFor()
    return p
  }


  const owner = await enter('Orion')
  const user = await enter('Luna')
  const png = async color => Buffer.from(await user.evaluate(color => {
    const canvas = document.createElement('canvas')
    canvas.width = 168
    canvas.height = 128
    const ctx = canvas.getContext('2d')
    ctx.fillStyle = color
    ctx.fillRect(0, 0, 168, 128)
    return canvas.toDataURL('image/png').split(',')[1]
  }, color), 'base64')
  const member = owner.locator('.person').filter({ hasText: 'Luna' })
  const face = member.locator('.customAvatar')
  assert.equal(await face.count(), 0)
  await button(user, '用户设置').click()
  await button(user, '本机').click()
  await user.getByText('个人资料', { exact: true }).click()
  const file = user.getByLabel('更换头像')
  const set = async (color) => {
    const saved = user.waitForResponse(res => res.request().method() === 'POST' && res.url().endsWith('/api/profile/avatar'))
    await file.setInputFiles({ name: 'synthetic-avatar.png', mimeType: 'image/png', buffer: await png(color) })
    assert.equal((await saved).status(), 204)
    await user.getByText('头像已保存', { exact: true }).waitFor()
  }
  const read = owner.waitForResponse(res => res.url().includes('/api/profile/avatar/Luna/') && res.status() === 200)
  await set('#9534a2')
  const previousAvatar = (await read).url()
  await face.waitFor()
  await face.evaluate(img => img.decode())
  assert.equal(await face.evaluate(img => img.naturalWidth), 128)
  const first = await face.getAttribute('src')
  await set('#224466')
  await owner.waitForFunction(prev =>
    [...document.querySelectorAll('.person')].some(p => p.textContent.includes('Luna') &&
      p.querySelector('.customAvatar')?.src !== prev), first)
  const old = await fetch(previousAvatar, { headers: { Authorization: 'Bearer ' + Members.Orion } })
  assert.equal(old.status, 404)
  await user.keyboard.press('Escape')
  await user.locator('.person').filter({ hasText: 'Orion' }).click()
  await button(user, '发私聊').click()
  await user.getByRole('textbox', { name: '输入消息' }).fill('synthetic avatar in private chat')
  await button(user, '发送消息').click()
  await button(owner, '打开与 Luna 的私聊').click()
  await owner.locator('.post').filter({ hasText: 'synthetic avatar in private chat' }).locator('.customAvatar').waitFor()
  await button(user, '用户设置').click()
  await button(user, '本机').click()
  await user.getByText('个人资料', { exact: true }).click()
  await button(user, '恢复默认头像').click()
  await user.getByText('已恢复默认头像', { exact: true }).waitFor()
  await face.waitFor({ state: 'detached' })
  await owner.locator('.post').filter({ hasText: 'synthetic avatar in private chat' }).locator('.avatar svg').waitFor()
  assert.deepEqual(errors, [])
})
