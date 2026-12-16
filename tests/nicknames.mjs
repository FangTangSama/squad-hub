import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { mkdtempSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { chromium } from 'playwright-core'

const { HUB_BIN: hub, LIVEKIT_BIN: lk } = process.env
const url = 'http://127.0.0.1:17475'
const button = (p, name) => p.getByRole('button', { name, exact: true })

test('nicknames update history and pickers without changing identifiers', { skip: !hub || !lk, timeout: 120000 }, async (t) => {
  const dir = mkdtempSync(resolve('.tools', 'nicknames-'))
  execFileSync(hub, ['-data', dir, '-init', 'Orion,Luna,Sol'], { windowsHide: true, stdio: 'ignore' })
  const { Members } = JSON.parse(readFileSync(join(dir, 'hub.json')))
  const opts = { windowsHide: true, stdio: 'ignore' }
  const procs = [
    spawn(lk, ['--config', join(dir, 'livekit.yaml')], opts),
    spawn(hub, ['-data', dir, '-listen', '127.0.0.1:17475'], opts),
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
  const luna = await enter('Luna')
  const sol = await enter('Sol')
  const editor = p => p.getByRole('textbox', { name: '输入消息' })
  const send = p => button(p, '发送消息').click()
  const direct = button(owner, '打开与 Luna 的私聊')
  await luna.locator('.person').filter({ hasText: 'Orion' }).click()
  await button(luna, '发私聊').click()
  await editor(luna).fill('synthetic before rename')
  await send(luna)
  await direct.click()
  const article = owner.locator('.post').filter({ hasText: 'synthetic before rename' })
  await article.locator('.postTitle').getByText('Luna', { exact: true }).waitFor()
  const nickname = '同名小星 🐉'
  const change = async (p, value) => {
    await button(p, '用户设置').click()
    await button(p, '本机').click()
    await p.getByText('个人资料', { exact: true }).click()
    await p.getByLabel('显示昵称').fill(value)
    await button(p, '保存昵称').click()
    await p.getByText(value ? '昵称已保存' : '已清除昵称', { exact: true }).waitFor()
    await p.keyboard.press('Escape')
  }
  await change(luna, '　' + nickname + ' ')
  await change(sol, nickname)
  await article.locator('.postTitle').getByText('Luna · ' + nickname, { exact: true }).waitFor()
  await direct.getByText('Luna · ' + nickname, { exact: true }).waitFor()
  await owner.locator('.person').getByText('Sol · ' + nickname, { exact: true }).waitFor()
  await button(owner, '文件传输').click()
  const recipient = owner.getByLabel('收件人')
  await recipient.getByRole('option', { name: 'Luna · ' + nickname, exact: true }).waitFor({ state: 'attached' })
  await recipient.getByRole('option', { name: 'Sol · ' + nickname, exact: true }).waitFor({ state: 'attached' })
  await recipient.selectOption('Luna')
  assert.equal(await recipient.inputValue(), 'Luna')

  await direct.click()
  await editor(owner).fill('@Lu')
  await owner.getByRole('option', { name: 'Luna · ' + nickname, exact: true }).click()
  assert.equal(await editor(owner).inputValue(), '@Luna ')
  await editor(owner).pressSequentially('synthetic after rename')
  await send(owner)
  await luna.locator('.postText mark').getByText('@Luna', { exact: true }).waitFor()
  await change(luna, '')
  await article.locator('.postTitle').getByText('Luna', { exact: true }).waitFor()
  await owner.locator('.person').getByText('Sol · ' + nickname, { exact: true }).waitFor()
  assert.deepEqual(errors, [])
})
