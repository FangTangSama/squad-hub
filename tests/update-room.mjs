// Local LiveKit only, using synthetic microphones and cameras.
import { chromium } from 'playwright-core'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { setTimeout as sleep } from 'node:timers/promises'

const [dir, version, action, target] = process.argv.slice(2)
const browser = await chromium.launch({
  channel: 'chrome',
  headless: true,
  args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--mute-audio'],
})
const button = (p, name) => p.getByRole('button', { name, exact: true })
const url = 'http://127.0.0.1:7460'
const { Members } = JSON.parse(readFileSync(join(dir, 'hub.json')))
const state = async () => {
  const r = await fetch(url + '/api/admin/updates', {
    headers: { Authorization: 'Bearer ' + Members.Owner },
  })
  assert.equal(r.status, 200)
  return r.json()
}
let stage = 'enter'
async function enter(name) {
  const p = await browser.newPage({ viewport: { width: 1176, height: 774 } })
  p.setDefaultTimeout(25000)
  await p.goto(url)
  await p.locator('input[type=password]').fill(Members[name])
  await button(p, '加入小队').click()
  await p.locator('.connection').getByText('语音已连接').waitFor()
  return p
}
try {
  const page = await enter('Owner')
  const friend = action === 'wait' || action === 'deadline' ? await enter('Friend') : undefined
  const boot = (await state()).boot
  await button(page, '开麦').click()
  await button(page, '静音').waitFor()
  if (action === 'wait') {
    // The invitation must predate the upload. Voice alone starts the countdown.
    stage = 'file invitation'
    await button(friend, '离开频道').click()
    await friend.locator('.connection').getByText('未连接语音').waitFor()
    await button(page, '文件传输').click()
    await page.locator('select').selectOption('Friend')
    await page.locator('input[type=file]').setInputFiles({
      name: 'demo.bin', mimeType: 'application/octet-stream', buffer: Buffer.alloc(1024),
    })
    await friend.getByText(/想给你发送文件/).waitFor()
  } else {
    await button(page, '开启摄像头').click()
    await button(page, '关闭摄像头').waitFor()
  }
  if (action !== 'deadline') {
    await button(page, '用户设置').click()
    await button(page, '本机').click()
  }
  console.log('connected')
  stage = 'pending'
  if (action === 'deadline') {
    for (const p of [page, friend]) {
      await p.locator('.serverCountdown:not(.urgent)').getByText(new RegExp(target)).waitFor()
    }
    await page.screenshot({ path: '.tools/update-countdown.png' })
    console.log('warning')
    stage = 'final minute'
    for (const p of [page, friend]) await p.getByText(/最后一分钟/).waitFor()
    await page.screenshot({ path: '.tools/update-urgent.png' })
    console.log('urgent')
  } else {
    const now = button(page, '立即更新')
    await now.waitFor()
    await page.getByText(/语音无需挂断/).waitFor()
    await sleep(7000)
    const queued = await state()
    assert.equal(queued.current, version)
    assert.equal(queued.installAt, undefined)
    if (action === 'force') assert.equal(queued.activity.live, 1)
    assert.equal(readFileSync(join(dir, 'active'), 'utf8').trim(), version)
    await now.click()
    if (action === 'force') {
      stage = 'owner confirmed'
      await button(page, '确认中断并更新').click()
      await page.getByText(/已通知启动器/).waitFor()
      console.log('confirmed')
    } else {
      await button(page, '继续等待').click()
      await page.keyboard.press('Escape')
      stage = 'transfer blocks idle switch'
      await sleep(8000)
      const before = await state()
      assert.equal(before.activity.voice, 1)
      assert.ok(before.activity.transfers > 0)
      assert.equal(before.current, version)
      assert.equal(before.installAt, undefined)
      console.log('transferring')
      await friend.keyboard.press('Escape')
      await button(page, '文字聊天').click()
      await page.getByRole('textbox', { name: '输入消息' }).fill('keep my draft')
      stage = 'warning during ongoing voice'
      await page.locator('.serverCountdown').getByText(/无需挂断/).waitFor()
      await button(page, '静音').waitFor()
      const voice = await state()
      assert.equal(voice.activity.voice, 1)
      assert.ok(voice.installAt > voice.now && voice.installAt - voice.now <= 12000)
    }
  }
  stage = 'reconnect'
  await page.getByText('正在重新连接小队…').waitFor({ timeout: 45000 })
  await page.locator('.me b').waitFor({ timeout: 50000 })
  assert.equal(await page.locator('.me b').textContent(), 'Owner')
  const after = await state()
  assert.notEqual(after.boot, boot)
  assert.equal(after.current, action === 'wait' ? target : version)
  if (action === 'wait') {
    stage = 'restored draft'
    await button(page, '文字聊天').click()
    assert.equal(await page.getByRole('textbox', { name: '输入消息' }).inputValue(), 'keep my draft')
    await friend.locator('.connection').getByText('未连接语音').waitFor()
    await page.locator('.webUpdate').waitFor()
  }
  stage = 'muted voice'
  await button(page, '开麦').waitFor()
  await button(page, '开启摄像头').waitFor()
  await page.locator('.connection').getByText('语音已连接').waitFor()
  console.log('rejoined')
} catch (e) {
  console.log('failed: ' + stage + ' ' + e.name)
  process.exitCode = 1
} finally {
  await browser.close()
}
