import { execFileSync } from 'node:child_process'
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { chromium } from 'playwright-core'

export async function checkOverlay(p, pid, url, key) {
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
      navigator.mediaDevices.getUserMedia = async () => {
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
    await p.keyboard.press('Escape')
    console.log('Windows overlay followed synthetic peer speech, mute, unmute and manual disable')
  } finally {
    await browser.close()
  }
}
