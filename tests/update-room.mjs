// Used only by the launcher integration test. An isolated Chrome user joins
// real local LiveKit rooms. No display capture or audio playback is requested.
import { chromium } from 'playwright-core'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { setTimeout as sleep } from 'node:timers/promises'

const [dir, version, action] = process.argv.slice(2)
const browser = await chromium.launch({
  channel: 'chrome',
  headless: true,
  args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
})
try {
  const page = await browser.newPage({ viewport: { width: 1176, height: 774 } })
  page.setDefaultTimeout(18000)
  const url = 'http://127.0.0.1:7460'
  const { Members } = JSON.parse(readFileSync(join(dir, 'hub.json')))
  await page.goto(url)
  await page.locator('input[type=password]').fill(Members.Owner)
  await page.getByRole('button', { name: '加入小队' }).click()
  await page.locator('.connection').getByText('语音已连接').waitFor()
  await page.getByRole('button', { name: '用户设置' }).click()
  await page.getByRole('button', { name: '本机', exact: true }).click()
  console.log('connected')
  const now = page.getByRole('button', { name: '立即更新', exact: true })
  await now.waitFor({ timeout: 30000 })
  await sleep(7500)
  assert.equal((await (await fetch(url + '/health/ready')).json()).version, version)
  assert.equal(readFileSync(join(dir, 'active'), 'utf8').trim(), version)
  await now.click()
  if (action === 'force') {
    await page.getByRole('button', { name: '确认中断并更新' }).click()
    await page.getByText(/已通知启动器/).waitFor()
    console.log('confirmed')
    await sleep(4500)
  } else {
    await page.getByRole('button', { name: '继续等待' }).click()
    console.log('waited')
  }
} finally {
  await browser.close()
}
