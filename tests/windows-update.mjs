// Run only with the two throwaway NSIS bundles produced by windows.py --fixtures.
import { execFileSync, spawn } from 'node:child_process'
import assert from 'node:assert/strict'
import { copyFileSync, existsSync, mkdtempSync, mkdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { chromium } from 'playwright-core'

const app = 'SquadHubUpdateTest'
const run = (f, args, options = {}) =>
  execFileSync(f, args, { windowsHide: true, stdio: 'ignore', ...options })
const ps = (code, env = process.env) =>
  run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', code], {
    env,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  }).trim()
if (process.platform !== 'win32' || process.env.SQUAD_NSIS_TEST !== '1')
  throw Error('Requires explicit SQUAD_NSIS_TEST=1')
const dir = mkdtempSync(resolve('.tools', 'nsis-test-'))
const install = join(dir, 'installed')
const exe = join(install, app + '.exe')
const profile = join(dir, 'webview')
const state = process.argv[2]
const dist = state ? join(state, 'versions', '0.5.1') : join(dir, 'feed')
const fixture = (v) => resolve('.tools', 'nsis-' + v, 'SquadHub-setup.exe')
const hub = process.env.SQUAD_UPDATE_HUB_BIN || resolve('.tools/hub-next.exe')
const lk = resolve('.tools/lkwin/livekit-server.exe')
const url = state ? 'http://127.0.0.1:7460' : 'http://127.0.0.1:17460'
const env = {
  ...process.env,
  TEST_EXE: exe,
  WEBVIEW2_USER_DATA_FOLDER: profile,
  WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:
    '--remote-debugging-address=127.0.0.1 --remote-debugging-port=0 --use-fake-device-for-media-stream --use-fake-ui-for-media-stream --mute-audio',
}
// NSIS keeps the previous install path and language by default. Only forget
// these two installer preferences for a confirmed, uninstalled local fixture.
// Do not request /DELETEAPPDATA or touch an unrelated test installation.
function forgetInstallerPreferences() {
  ps(
    String.raw`
      $ErrorActionPreference = 'Stop'
      $subkey = 'Software\squadhub\SquadHubUpdateTest'
      if ((Test-Path 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\SquadHubUpdateTest') -or
          (Get-Process SquadHubUpdateTest -ErrorAction SilentlyContinue)) { return }
      $user = [Microsoft.Win32.Registry]::CurrentUser
      $key = $user.OpenSubKey($subkey)
      if (!$key) { return }
      try {
        $path = $key.GetValue('')
        if (!$path -or $key.SubKeyCount -ne 0 -or
            ($key.GetValueNames() | Where-Object { $_ -notin '', 'Installer Language' })) { return }
        $pattern = '^' + [regex]::Escape($env:FIXTURE_ROOT) + '\\nsis-test-[a-zA-Z0-9_-]{6}\\installed$'
        if ($path -notmatch $pattern -or !(Test-Path -LiteralPath $path -PathType Container) -or
            (Test-Path -LiteralPath (Join-Path $path 'SquadHubUpdateTest.exe'))) { return }
      } finally { $key.Dispose() }
      $user.DeleteSubKey($subkey, $false)
    `,
    { ...process.env, FIXTURE_ROOT: resolve('.tools') },
  )
}
forgetInstallerPreferences()
assert.equal(
  ps(
    String.raw`if((Test-Path 'HKCU:\Software\squadhub\SquadHubUpdateTest') -or (Test-Path 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\SquadHubUpdateTest') -or (Get-Process SquadHubUpdateTest -ErrorAction SilentlyContinue)){'exists'}`,
  ),
  '',
  'Pre-existing fixture found',
)
assert.ok(existsSync(fixture('0.4.2')) && existsSync(fixture('0.5.1')))
if (!state) mkdirSync(dist)
const setup = join(dist, 'SquadHub-setup.exe')
if (state) {
  // Only the opt-in Go test passes its fresh, disposable launcher state.
  assert.equal(process.env.SQUAD_LINKED_TEST, '1')
  assert.equal(readFileSync(join(state, 'active'), 'utf8').trim(), '0.5.1')
  assert.ok(readFileSync(setup).equals(readFileSync(fixture('0.5.1'))))
  assert.ok(readFileSync(setup + '.sig').equals(readFileSync(fixture('0.5.1') + '.sig')))
  const manifest = await (await fetch(url + '/updates/latest.json')).json()
  assert.equal(manifest.version, '0.5.1')
  const item = manifest.platforms['windows-x86_64']
  assert.equal(item.url, url + '/updates/0.5.1/SquadHub-setup.exe')
  const fetched = Buffer.from(await (await fetch(item.url)).arrayBuffer())
  assert.ok(fetched.equals(readFileSync(fixture('0.5.1'))))
  console.log('Manifest and signed installer match the uploaded ZIP')
} else {
  copyFileSync(fixture('0.5.1'), setup)
  copyFileSync(fixture('0.4.2') + '.sig', setup + '.sig')
  run(hub, ['-data', dir, '-init', 'Owner,Guest'])
}
const key = JSON.parse(readFileSync(join(state || dir, 'hub.json'))).Members.Owner
const start = (f, args) => spawn(f, args, { env, windowsHide: true, stdio: 'ignore' })
const servers = state ? [] : [
  start(lk, ['--config', join(dir, 'livekit.yaml')]),
  start(hub, ['-data', dir, '-listen', '127.0.0.1:17460', '-release', dist]),
]
const processInfo = () =>
  ps(
    "Get-Process SquadHubUpdateTest -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $env:TEST_EXE } | ForEach-Object { [string]$_.Id + ' ' + $_.ProductVersion }",
    env,
  )
let client, driver
async function connect(attempts) {
  for (let i = 0; i < attempts; i++) {
    await sleep(250)
    const f = [join(profile, 'EBWebView', 'DevToolsActivePort'), join(profile, 'DevToolsActivePort')].find(
      existsSync,
    )
    if (!f) continue
    const port = Number(readFileSync(f, 'utf8').split('\n')[0])
    if (!port) continue
    if (!driver?.isConnected())
      driver = await chromium
        .connectOverCDP('http://127.0.0.1:' + port, { timeout: 1400 })
        .catch(() => undefined)
    const p = driver
      ?.contexts()[0]
      ?.pages()
      .find((p) => /^https?:\/\/tauri\.localhost\//.test(p.url()))
    if (p) {
      p.setDefaultTimeout(20000)
      return p
    }
  }
}
const version = (p) => p.evaluate(() => window.__TAURI_INTERNALS__.invoke('plugin:app|version'))
try {
  console.log('Isolated fixture', dir)
  run(fixture('0.4.2'), ['/S', '/NS', '/D=' + install], { timeout: 60000 })
  assert.ok(existsSync(exe) && existsSync(join(install, 'WebView2Loader.dll')), 'unexpected NSIS destination')
  assert.ok(
    servers.every((s) => s.exitCode === null),
    'test ports in use',
  )
  client = start(exe, [])
  const p = await connect(110)
  assert.ok(p, 'WebView2 not reachable')
  assert.equal(await version(p), '0.4.2')
  console.log('NSIS installed and running at 0.4.2')
  await p.locator('input[type=url]').fill(url)
  await p.locator('input[type=password]').fill(key)
  const click = (name) => p.getByRole('button', { name, exact: true }).click()
  await p.route(
    '**/api/join',
    async (r) => {
      const res = await r.fetch()
      await r.fulfill({ response: res, json: { ...(await res.json()), minClient: '0.5.1' } })
    },
    { times: 1 },
  )
  await click('加入小队')
  await p.getByText(/必须更新至 0.5.1/).waitFor()
  assert.equal(await p.locator('header').count(), 0)
  await click('加入小队')
  const update = p.locator('.roster .clientUpdate').getByRole('button', { name: /下载安装 0.5.1/ })
  await update.waitFor()
  assert.ok(await update.isDisabled())
  console.log('Minimum gate, detection and in-call block passed')
  await click('离开频道')
  if (!state) {
    await update.click()
    await p
      .locator('.roster')
      .getByText(/签名校验或安装失败/)
      .waitFor()
    assert.equal(await version(p), '0.4.2')
    console.log('Mismatched signature rejected')
    copyFileSync(fixture('0.5.1') + '.sig', setup + '.sig')
  }
  await update.click()
  for (let i = 0; i < 100 && client.exitCode === null; i++) await sleep(250)
  assert.notEqual(client.exitCode, null, 'updater did not exit')
  driver = undefined
  const next = await connect(55)
  assert.ok(next, 'restarted WebView2 not reachable')
  if (next) {
    assert.equal(await version(next), '0.5.1')
    console.log('Restarted WebView2 reports 0.5.1')
  }
  let detected = ''
  for (let i = 0; i < 30; i++) {
    detected = processInfo()
    if (detected && !detected.startsWith(client.pid + ' ')) break
    await sleep(600)
  }
  assert.match(detected, /^\d+ 0\.5\.1(\.0)?$/)
  console.log('Verified new process with installed product version', detected)
} finally {
  await driver?.close().catch(() => {})
  if (client?.exitCode === null) client.kill()
  for (const p of servers) if (p.exitCode === null) p.kill()
  await sleep(900)
  const uninstaller = join(install, 'uninstall.exe')
  if (existsSync(uninstaller)) {
    ps(
      'Get-Process SquadHubUpdateTest -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $env:TEST_EXE } | Stop-Process',
      env,
    )
    run(uninstaller, ['/S', '_?=' + install], { timeout: 45000 })
    assert.ok(!existsSync(exe), 'fixture removal incomplete')
    forgetInstallerPreferences()
    console.log('Removed the isolated NSIS fixture')
  }
}
