import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { mkdtempSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { chromium } from 'playwright-core'
import { sendMedia, readMedia } from './chat-media.mjs'

const { HUB_BIN: hub, LIVEKIT_BIN: lk } = process.env
const url = 'http://127.0.0.1:17460'
const button = (p, name) => p.getByRole('button', { name, exact: true })

test('private channel chat media and history', { skip: !hub || !lk, timeout: 120000 }, async (t) => {
  const dir = mkdtempSync(resolve('.tools', 'media-'))
  execFileSync(hub, ['-data', dir, '-init', 'Orion,Luna,Sol'], { windowsHide: true, stdio: 'ignore' })
  const { Members } = JSON.parse(readFileSync(join(dir, 'hub.json')))
  const opts = { windowsHide: true, stdio: 'ignore' }
  const procs = [
    spawn(lk, ['--config', join(dir, 'livekit.yaml')], opts),
    spawn(hub, ['-data', dir, '-listen', '127.0.0.1:17460'], opts),
  ]
  t.after(() => {
    for (const p of procs) if (p.exitCode === null) p.kill()
  })
  const browser = await chromium.launch({
    channel: 'chrome',
    headless: true,
    args: [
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
    await p.goto(url)
    await p.locator('input[type=password]').fill(Members[name])
    await button(p, '加入小队').click()
    await button(p, '开麦').waitFor()
    return p
  }
  const owner = await enter('Orion')
  const peer = await enter('Luna')
  const channel = '媒体联调'
  const open = '打开文字频道 ' + channel
  await button(owner, '新建文字频道').click()
  await owner.locator('dialog .entry input').fill(channel)
  await owner.getByRole('switch', { name: '私密频道' }).click()
  await owner.locator('.memberRole').getByText('Luna').click()
  await button(owner, '创建频道').click()
  await button(owner, open).click()
  await sendMedia(owner, channel, true)
  await button(peer, open).locator('.mentionBadge').waitFor()
  await button(peer, open).click()
  await peer.locator('.mentionNotice').click()
  await peer.locator('.post.mentioned mark.mine').waitFor()
  await button(peer, open).locator('.mentionBadge').waitFor({ state: 'detached' })
  await readMedia(peer)
  await peer.reload()
  await button(peer, open).click()
  await readMedia(peer)
  await peer.screenshot({ path: join(dir, 'history.png') })
  await button(peer, '打开文字频道 综合聊天').click()
  const composer = owner.getByRole('textbox', { name: '输入消息' })
  await composer.fill('@')
  await owner.getByRole('option', { name: 'Luna' }).click()
  await composer.pressSequentially('history')
  await composer.press('Enter')
  await owner.locator('.postText').filter({ hasText: '@Luna history' }).waitFor()
  const headers = { Authorization: 'Bearer ' + Members.Orion }
  const directory = await (await fetch(url + '/api/channels', { headers })).json()
  const id = directory.channels.find((c) => c.name === channel).id
  for (let i = 0; i < 51; i++) {
    const result = await fetch(url + '/api/channels/' + id + '/messages', {
      method: 'POST',
      headers,
      body: JSON.stringify({ text: 'page ' + i }),
    })
    assert.ok(result.ok)
  }
  await button(peer, open).locator('.mentionBadge').waitFor()
  await button(peer, open).click()
  await peer.getByText('page 50', { exact: true }).waitFor()
  await peer.locator('.mentionNotice').click()
  await peer.locator('.mentioned').filter({ hasText: '@Luna history' }).waitFor()
  await button(peer, '回到最新').click()
  await peer.getByText('page 50', { exact: true }).waitFor()
  await button(peer, '查看更早的消息').click()
  await peer.locator('.chatMedia img[alt="image.png"]').waitFor()
  console.log('Private mentions, picker, unread badge, cross-page jump and paginated attachments passed')
  await button(owner, '编辑频道 ' + channel).click()
  await owner.locator('.memberRole').getByText('Luna').click()
  await button(owner, '保存更改').click()
  await button(peer, open).waitFor({ state: 'detached' })
  assert.equal(await peer.locator('.chatMedia').count(), 0)
  assert.deepEqual(errors, [])
  console.log('Private media removed after revocation')
})
