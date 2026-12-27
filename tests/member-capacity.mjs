import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { mkdtempSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { chromium } from 'playwright-core'

const { HUB_BIN: hub, LIVEKIT_BIN: lk } = process.env
const url = 'http://127.0.0.1:17472'
const button = (p, name) => p.getByRole('button', { name, exact: true })

test('ninth member joins, honors private ACL, and watches one synthetic publisher', { skip: !hub || !lk, timeout: 120000 }, async (t) => {
  const dir = mkdtempSync(resolve('.tools', 'capacity-'))
  execFileSync(hub, ['-data', dir, '-init', 'Orion,Luna,Sol,Four,Five,Six,Seven,Eight', '-member-limit', '9'], { windowsHide: true, stdio: 'ignore' })
  const { Members } = JSON.parse(readFileSync(join(dir, 'hub.json')))
  const opts = { windowsHide: true, stdio: 'ignore' }
  const procs = [
    spawn(lk, ['--config', join(dir, 'livekit.yaml')], opts),
    spawn(hub, ['-data', dir, '-listen', '127.0.0.1:17472'], opts),
  ]
  t.after(() => {
    for (const p of procs) if (p.exitCode === null) p.kill()
  })
  const browser = await chromium.launch({
    channel: 'chrome',
    headless: true,
    args: [
      // Keep a default-renderer run available alongside the hybrid GPU fallback.
      ...(process.env.SQUAD_SOFTWARE_CAMERA === '1' ? ['--disable-gpu'] : []),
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
  await button(owner, '用户设置').click()
  await button(owner, '本机').click()
  await owner.getByText('成员管理', { exact: true }).click()
  await owner.getByText('登记成员 8 / 9。此上限不代表同时在线或同时直播容量。').waitFor()
  await owner.getByLabel('新成员名').fill('Nine')
  await button(owner, '新增成员').click()
  await button(owner, '确认新增成员').click()
  const newKey = await owner.getByLabel('新成员密钥').inputValue()
  assert.ok(newKey.length >= 32)
  await button(owner, '已保存，隐藏密钥').click()
  await owner.getByText('登记成员 9 / 9。此上限不代表同时在线或同时直播容量。').waitFor()
  assert.ok(await button(owner, '新增成员').isDisabled())
  await owner.keyboard.press('Escape')

  // One isolated Chrome, nine separate account contexts, only one video source.
  const others = []
  for (const name of ['Luna', 'Sol', 'Four', 'Five', 'Six', 'Seven', 'Eight']) {
    others.push(await enter(name))
  }
  const nine = await enter('Nine', newKey)
  const outsider = others[0]
  await owner.getByText('9 / 9', { exact: true }).waitFor()
  await nine.getByText('9 / 9', { exact: true }).waitFor()
  assert.equal(await nine.locator('.person').filter({ hasText: 'Eight' }).count(), 1)
  assert.equal(await owner.locator('.person').filter({ hasText: 'Nine' }).count(), 1)
  for (const p of [owner, ...others, nine]) {
    await p.locator('.connection').getByText('语音已连接', { exact: true }).waitFor()
  }

  await button(owner, '新建语音频道').click()
  await owner.locator('dialog .entry input').fill('容量夹具语音房')
  await owner.getByRole('switch', { name: '私密频道' }).click()
  await owner.getByRole('checkbox', { name: 'Nine', exact: true }).check()
  await button(owner, '创建频道').click()
  const room = '进入语音频道 容量夹具语音房'
  await button(nine, room).waitFor()
  assert.equal(await button(outsider, room).count(), 0)
  await button(owner, room).click()
  await button(nine, room).click()
  await nine.locator('.connection').getByText('容量夹具语音房').waitFor()
  await owner.locator('.gallery').getByText('Nine').waitFor()

  await nine.bringToFront()
  await button(nine, '开麦').click()
  await button(nine, '静音').waitFor()
  await owner.waitForFunction(() => document.querySelectorAll('audio').length === 1)
  await button(nine, '静音').click()
  await button(nine, '开麦').waitFor()
  await owner.bringToFront()
  // Distinguish the browser's fake camera from encoding, SFU and playback.
  if (process.env.SQUAD_CANVAS_CAMERA === '1') {
    await owner.evaluate(() => {
      const canvas = document.createElement('canvas')
      canvas.width = 640
      canvas.height = 360
      const context = canvas.getContext('2d')
      let frame = 0
      const paint = () => {
        context.fillStyle = frame++ % 2 ? '#acd' : '#456'
        context.fillRect(0, 0, canvas.width, canvas.height)
      }
      paint()
      const timer = setInterval(paint, 100)
      const original = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices)
      navigator.mediaDevices.getUserMedia = async constraints => {
        if (!constraints.video) return original(constraints)
        const stream = canvas.captureStream(10)
        stream.addEventListener('inactive', () => clearInterval(timer), { once: true })
        return stream
      }
    })
  }
  await button(owner, '开启摄像头').click()
  await button(owner, '关闭摄像头').waitFor()
  await nine.bringToFront()
  await nine.locator('.member').filter({ hasText: 'Orion' }).getByRole('button', { name: '观看直播' }).click()
  try {
    await nine.waitForFunction(() => [...document.querySelectorAll('video')].some(v => v.videoWidth > 0 && v.currentTime > 0))
  } catch (error) {
    // Report only playback counters, never stream IDs, labels, URLs or credentials.
    for (const [role, page] of [['sender', owner], ['viewer', nine]]) {
      const metrics = await page.evaluate(() => [...document.querySelectorAll('video')].map(video => ({
        width: video.videoWidth, frames: video.getVideoPlaybackQuality().totalVideoFrames,
        paused: video.paused, time: video.currentTime,
        tracks: video.srcObject?.getVideoTracks().map(t => ({ muted: t.muted, state: t.readyState })),
      })))
      console.log(role, JSON.stringify(metrics), 'stage', await page.locator('.stage').count(),
        'loading', await page.getByText('正在加载画面…', { exact: true }).count(),
        'camera enabled', await button(page, '关闭摄像头').count())
    }
    throw error
  }
  assert.equal(await outsider.locator('.watch').count(), 0)
  await button(owner, '关闭摄像头').click()
  assert.deepEqual(errors, [])
})
