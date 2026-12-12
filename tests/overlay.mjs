import { execFileSync, spawn } from 'node:child_process'
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { chromium } from 'playwright-core'

export async function checkOverlay(p, pid, url, key, checkTray) {
  const visible = (on) =>
    execFileSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-File',
        resolve('tests/speaker-window.ps1'),
        String(pid),
        on ? '1' : '0',
      ],
      { windowsHide: true, timeout: 14000 },
    )
  const button = (page, name) => page.getByRole('button', { name, exact: true })
  await button(p, '用户设置').click()
  await button(p, '本机').click()
  const toggle = p.getByRole('switch', { name: '说话悬浮窗' })
  assert.equal(await toggle.getAttribute('aria-checked'), 'false')
  await toggle.click()
  await p.keyboard.press('Escape')
  const browser = await chromium.launch({
    channel: 'chrome',
    headless: true,
    args: [
      '--mute-audio',
      '--disable-background-networking',
      '--use-fake-device-for-media-stream',
      '--use-fake-ui-for-media-stream',
      '--autoplay-policy=no-user-gesture-required',
    ],
  })
  try {
    const peer = await browser.newPage()
    peer.setDefaultTimeout(14000)
    // Supply a continuous, silent-to-the-machine input so the SFU has a stable
    // active speaker even between Chromium's default fake device pulses.
    await peer.addInitScript(() => {
      const original = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices)
      navigator.mediaDevices.getUserMedia = async (constraints) => {
        if (constraints.video) return original(constraints)
        const audio = new AudioContext()
        const source = audio.createOscillator()
        const out = audio.createMediaStreamDestination()
        source.connect(out)
        source.start()
        await audio.resume()
        return out.stream
      }
    })
    await peer.goto(url)
    await peer.locator('input[type=password]').fill(key)
    await button(peer, '加入小队').click()
    await button(peer, '开麦').waitFor()
    visible(false)
    await button(peer, '开麦').click()
    await button(peer, '静音').waitFor()
    await p.locator('.tile.talking').filter({ hasText: 'Luna' }).waitFor()
    visible(true)
    await button(peer, '静音').click()
    visible(false)
    await button(peer, '开麦').click()
    visible(true)
    await button(p, '用户设置').click()
    await button(p, '本机').click()
    await toggle.click()
    visible(false)
    const mode = p.getByRole('switch', { name: '游戏模式', exact: true })
    assert.equal(await mode.getAttribute('aria-checked'), 'false')
    await mode.click()
    await p.keyboard.press('Escape')
    console.log('Windows overlay followed synthetic peer speech, mute, unmute and manual disable')
    await button(peer, '开启摄像头').click()
    await button(p, '观看直播').click()
    const playing = () =>
      p.waitForFunction(() => {
        const v = document.querySelector('.stage video')
        return v?.videoWidth > 0 && v.currentTime > 0
      })
    await playing()
    await checkTray(p, '小队大厅', async () => {
      await p.locator('[data-game-mode="background"]').waitFor({ state: 'attached' })
      assert.equal(await p.locator('.stage video').count(), 0)
      assert.ok(
        await p.locator('audio').evaluate((el) => el.srcObject?.getAudioTracks()[0]?.readyState === 'live'),
      )
      assert.equal(await p.locator('.member.watching').count(), 1)
    })
    await p.locator('[data-game-mode="ready"]').waitFor()
    await playing()
    await button(p, '停止观看').click()
    await button(p, '用户设置').click()
    await button(p, '本机').click()
    await mode.click()
    console.log('Background video paused, voice track remained live, stream returned after tray restore')
    const automatic = p.getByRole('switch', { name: '自动识别游戏' })
    await automatic.click()
    const list = p.getByRole('textbox', { name: '游戏程序名' })
    await list.fill('*.exe')
    await button(p, '保存游戏列表').click()
    await p.locator('dialog .error').filter({ hasText: '文件名' }).waitFor()
    await list.fill('powershell.exe')
    await button(p, '保存游戏列表').click()
    await p.waitForFunction(() => localStorage.getItem('squadhub.games') === 'powershell.exe')
    await p.keyboard.press('Escape')
    const fixture = spawn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-File', resolve('tests/game-window.ps1')],
      { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] },
    )
    const foreground = new Promise((resolve) => {
      fixture.stdout.once('data', (data) => resolve(String(data).trim() === 'game window in foreground'))
      fixture.once('exit', () => resolve(false))
    })
    const exited = new Promise((resolve) => fixture.once('exit', resolve))
    const simulate = (payload) =>
      p.evaluate(
        (payload) => window.__TAURI_INTERNALS__.invoke('plugin:event|emit', { event: 'squad-game', payload }),
        payload,
      )
    try {
      const focused = await foreground
      if (!focused) {
        console.log('No foreground grant. Native switching unverified, testing simulated match events.')
        await simulate(true)
      }
      await p.locator('[data-game-mode="background"]').waitFor({ state: 'attached', timeout: 8000 })
      visible(true)
      assert.equal(await exited, 0)
      if (!focused) await simulate(false)
      await p.locator('[data-game-mode]').waitFor({ state: 'detached' })
      visible(false)
      console.log(focused ? 'Native foreground match passed' : 'Simulated game transitions passed')
    } finally {
      if (fixture.exitCode === null) fixture.kill()
    }
    await button(p, '用户设置').click()
    await button(p, '本机').click()
    await automatic.click()
    await list.waitFor({ state: 'detached' })
    await p.keyboard.press('Escape')
  } finally {
    await browser.close()
  }
}
