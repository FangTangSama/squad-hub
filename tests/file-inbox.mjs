import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { mkdtempSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { chromium } from 'playwright-core'

const { HUB_BIN: hub, LIVEKIT_BIN: lk } = process.env
const url = 'http://127.0.0.1:17487'
const button = (p, name) => p.getByRole('button', { name, exact: true })

test('file inbox handles errors, filters across unloaded rows and stays usable on narrow screens', { skip: !hub || !lk, timeout: 120000 }, async (t) => {
  const dir = mkdtempSync(resolve('.tools', 'file-list-'))
  execFileSync(hub, ['-data', dir, '-init', 'Orion,Luna,Sol'], { windowsHide: true, stdio: 'ignore' })
  const { Members } = JSON.parse(readFileSync(join(dir, 'hub.json')))
  const opts = { windowsHide: true, stdio: 'ignore' }
  const procs = [
    spawn(lk, ['--config', join(dir, 'livekit.yaml')], opts),
    spawn(hub, ['-data', dir, '-listen', '127.0.0.1:17487'], opts),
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
  const p = await browser.newPage({ viewport: { width: 960, height: 680 } })
  p.setDefaultTimeout(12000)
  p.on('pageerror', error => errors.push(error.name))
  const files = Array.from({ length: 84 }, (_, index) => ({
    ID: String(index), Sender: index % 2 ? 'Orion' : 'Luna',
    Recipient: index % 2 ? 'Sol' : 'Orion',
    Name: index === 80 ? '最终回放.MP4' : 'fixture-' + index + '-' + 'x'.repeat(86) + '.bin',
    Size: 234567, Created: 1800000000 - index,
  }))
  let requests = 0
  await p.route(url + '/api/files', async r => {
    requests++
    if (requests === 1 || requests === 3) return r.fulfill({ status: 503 })
    return r.fulfill({ json: { files, storage: true } })
  })
  await p.goto(url)
  await p.locator('input[type=password]').fill(Members.Orion)
  await button(p, '加入小队').click()
  await button(p, '开麦').waitFor()
  await button(p, '文件传输').click()
  await button(p, '重试刷新').waitFor()
  assert.equal(await p.getByText('还没有离线文件').count(), 0)
  await button(p, '重试刷新').click()
  await p.getByText('共 84 个文件').waitFor()
  const rows = p.locator('.file')
  assert.equal(await rows.count(), 40)
  await button(p, '显示更多文件（剩余 44 个）').click()
  assert.equal(await rows.count(), 80)
  const query = p.getByRole('searchbox', { name: '搜索文件或成员' })
  await query.fill('  mp4 ')
  await button(p, '播放 最终回放.MP4').waitFor()
  assert.equal(await rows.count(), 1)
  await button(p, '我发出的').click()
  await p.getByText('没有匹配的文件').waitFor()
  await button(p, '我收到的').click()
  await query.fill('lUna')
  await p.getByText('匹配 42 个，共 84 个文件').waitFor()
  await p.getByTitle('刷新', { exact: true }).click()
  await p.getByText(/当前显示上次结果/).waitFor()
  assert.equal(await rows.count(), 40)
  await button(p, '重试刷新').click()
  await p.locator('.fileAlert').waitFor({ state: 'detached' })
  assert.equal(await query.inputValue(), 'lUna')
  await button(p, '清除筛选').click()
  for (const width of [1176, 820, 390]) {
    await p.setViewportSize({ width, height: 740 })
    await query.scrollIntoViewIfNeeded()
    await sleep(350)
    const layout = await p.locator('.files').evaluate(el => ({
      overflow: el.scrollWidth - el.clientWidth,
      field: el.querySelector('input[type=search]').getBoundingClientRect().width,
      controls: [...el.querySelectorAll('.fileTools button')].every(b => b.offsetWidth > 0),
    }))
    console.log(width, layout)
    assert.ok(layout.overflow <= 1 && layout.field > 110 && layout.controls)
  }
  assert.deepEqual(errors, [])
})
