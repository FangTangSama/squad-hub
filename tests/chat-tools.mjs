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
  assert.deepEqual(errors, [])
})
