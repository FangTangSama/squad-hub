// Opt-in smoke test. A fresh, private WebView2 user data folder is shared by
// three successive desktop processes; never use the normal app profile.
import { execFileSync, spawn } from 'node:child_process'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { chromium } from 'playwright-core'
import { sendMedia, readMedia } from './chat-media.mjs'

const app = resolve(process.env.SQUAD_DESKTOP_BIN || 'src-tauri/target/release/squadhub.exe')
const { LIVEKIT_BIN: lk, HUB_BIN: hub } = process.env
if (process.platform !== 'win32' || !lk || !hub || !existsSync(app))
  throw Error('Requires Windows, a built client, HUB_BIN and LIVEKIT_BIN')
const dir = mkdtempSync(resolve('.tools', 'desktop-'))
const data = join(dir, 'profile')
const args = ['-data', dir]
const start = (bin, params, env = process.env) =>
  spawn(bin, params, { env, windowsHide: true, stdio: 'ignore' })
execFileSync(hub, [...args, '-init', 'Orion,Luna,Sol'], { windowsHide: true, stdio: 'ignore' })
const members = JSON.parse(readFileSync(join(dir, 'hub.json'))).Members
const servers = [
  start(lk, ['--config', join(dir, 'livekit.yaml')]),
  start(hub, [...args, '-listen', '127.0.0.1:17460']),
]
let client, driver
const url = 'http://127.0.0.1:17460'
const button = (p, name) => p.getByRole('button', { name, exact: true })
async function launch() {
  client = start(app, [], {
    ...process.env,
    WEBVIEW2_USER_DATA_FOLDER: data,
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:
      '--remote-debugging-address=127.0.0.1 --remote-debugging-port=0 --use-fake-device-for-media-stream --use-fake-ui-for-media-stream --autoplay-policy=no-user-gesture-required' +
      (process.env.SQUAD_OVERLAY_TEST === '1' ? ' --mute-audio' : ''),
  })
  for (let i = 0; i < 100; i++) {
    await sleep(180)
    if (client.exitCode !== null) throw Error('Desktop exited early')
    const file = [join(data, 'EBWebView', 'DevToolsActivePort'), join(data, 'DevToolsActivePort')].find(
      existsSync,
    )
    if (!file) continue
    const port = Number(readFileSync(file, 'utf8').split('\n')[0])
    if (!(port > 0 && port < 65536)) continue
    if (!driver)
      driver = await chromium
        .connectOverCDP('http://127.0.0.1:' + port, { timeout: 1500 })
        .catch(() => null)
    if (!driver) continue
    const p = driver
      .contexts()[0]
      ?.pages()
      .find((page) => /^https?:\/\/tauri\.localhost\//.test(page.url()))
    if (p) {
      assert.equal(await p.evaluate(() => !!window.__TAURI_INTERNALS__), true)
      p.setDefaultTimeout(18000)
      return p
    }
  }
  throw Error('Isolated WebView2 page unavailable')
}
async function close() {
  await driver?.close().catch(() => {})
  driver = undefined
  if (client && client.exitCode === null) {
    const pid = Number(client.pid)
    if (Number.isInteger(pid))
      try {
        execFileSync(
          'powershell.exe',
          [
            '-NoProfile',
            '-NonInteractive',
            '-Command',
            '$p=Get-Process -Id ' +
              pid +
              ' -ErrorAction SilentlyContinue; if ($p.ProcessName -eq "squadhub") { [void]$p.CloseMainWindow() }',
          ],
          { stdio: 'ignore', windowsHide: true },
        )
      } catch {}
    for (let i = 0; i < 30 && client.exitCode === null; i++) await sleep(100)
    if (client.exitCode === null) {
      client.kill()
      await sleep(700)
    }
    assert.ok(client.exitCode !== null || client.signalCode, 'old client still running')
    await sleep(750)
  }
  client = undefined
}
async function checkTray(page, room = '排位车队', hidden) {
  const run = (...args) =>
    execFileSync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-File', resolve('tests/tray.ps1'), String(client.pid), ...args],
      { windowsHide: true, encoding: 'utf8', timeout: 15000 },
    ).trim()
  const handle = run()
  assert.match(handle, /^\d+$/)
  if (hidden) await hidden()
  const other = start(app, [], { ...process.env, WEBVIEW2_USER_DATA_FOLDER: join(dir, 'second') })
  try {
    for (let i = 0; i < 120 && other.exitCode === null; i++) await sleep(100)
    assert.equal(other.exitCode, 0, 'second instance did not exit cleanly')
  } finally {
    if (other.exitCode === null) other.kill()
  }
  run(handle)
  assert.equal(client.exitCode, null)
  assert.equal(await page.locator('.me b').textContent(), 'Orion')
  assert.equal(await page.locator('header h2').textContent(), room)
  console.log('Minimize to tray and second launch restored the same window and room')
}
try {
  await sleep(1200)
  assert.ok(
    servers.every((p) => p.exitCode === null),
    'test service failed to start; check local ports',
  )
  let p = await launch()
  await button(p, '加入小队').waitFor()
  assert.equal(await p.locator('input[type=url]').inputValue(), '')
  await p.locator('input[type=url]').fill(url)
  await p.locator('input[type=password]').fill(members.Orion)
  await button(p, '加入小队').click()
  await button(p, '开麦').waitFor()
  assert.equal(await p.locator('.me b').textContent(), 'Orion')
  const sealed = await p.evaluate(async () => {
    const db = await new Promise((resolve) => {
      const req = indexedDB.open('squadhub-device')
      req.onsuccess = () => resolve(req.result)
    })
    const val = await new Promise((resolve) => {
      const op = db.transaction('account').objectStore('account').get('last')
      op.onsuccess = () => resolve(op.result)
    })
    db.close()
    return val?.type === 'windows' && val.bytes.length > 0
  })
  assert.ok(sealed, 'Windows DPAPI record absent')
  if (process.env.SQUAD_OVERLAY_TEST === '1')
    await (await import('./overlay.mjs')).checkOverlay(p, client.pid, url, members.Luna, checkTray)
  if(process.env.SQUAD_ECHO==='1')await (await import('./echo.mjs')).echo(p,url,members)
  await button(p, '新建文字频道').click()
  await p.locator('dialog input[type=text],dialog input:not([type])').fill('桌面联调')
  await p.getByRole('switch', { name: '私密频道' }).click()
  await p.locator('.memberRole').getByText('Luna').click()
  await button(p, '创建频道').click()
  await button(p, '打开文字频道 桌面联调').click()
  await p.getByRole('textbox', { name: '输入消息' }).fill('重启后保留这条测试消息')
  await button(p, '发送消息').click()
  await p.locator('.postText').filter({ hasText: '重启后保留这条测试消息' }).waitFor()
  await sendMedia(p, '桌面联调')
  await button(p, '快捷键').click()
  await button(p, '设置关耳机').click()
  await p.keyboard.press('Control+Shift+F7')
  await button(p, '设置关耳机').filter({ hasText: 'Ctrl + Shift + F7' }).waitFor()
  await p.keyboard.press('Escape')
  await button(p, '进入语音频道 排位车队').click()
  await p.locator('header h2').getByText('排位车队').waitFor()
  await button(p, '开麦').waitFor()
  console.log('Desktop sign-in, DPAPI, key registration and room switch passed')
  await checkTray(p)
  await close()
  p = await launch()
  await button(p, '开麦').waitFor()
  assert.equal(await p.locator('.me b').textContent(), 'Orion')
  assert.equal(await p.locator('header h2').textContent(), '小队大厅')
  await button(p, '打开文字频道 桌面联调').click()
  await p.locator('.postText').filter({ hasText: '重启后保留这条测试消息' }).waitFor()
  console.log('Desktop private channel creation, send and history after restart passed')
  await readMedia(p)
  await button(p, '快捷键').click()
  await button(p, '设置关耳机').filter({ hasText: 'Ctrl + Shift + F7' }).waitFor()
  await button(p, '本机').click()
  await button(p, '忘记此设备').click()
  await button(p, '确认忘记并离开').click()
  await button(p, '加入小队').waitFor()
  console.log('Desktop full restart, auto join muted and saved key binding passed')
  await close()
  p = await launch()
  await button(p, '加入小队').waitFor()
  assert.equal(await p.locator('input[type=url]').inputValue(), '')
  assert.equal(await p.locator('input[type=password]').inputValue(), '')
  assert.equal(await p.locator('.me').count(), 0)
  console.log('Desktop restart after forgetting the device passed')
} finally {
  try {
    await close()
  } finally {
    for (const s of servers) if (s.exitCode === null) s.kill()
  }
}
