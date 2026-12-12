// Only for the disposable state created by TestLocalRelease.
import { chromium } from 'playwright-core'
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
const dir = process.argv[2]
assert.equal(process.env.SQUAD_LINKED_TEST, '1')
const { Members } = JSON.parse(readFileSync(join(dir, 'hub.json')))
assert.deepEqual(Object.keys(Members).sort(), ['Friend', 'Owner'])
const token = randomBytes(32).toString('hex')
const code = 'SH1-' + createHash('sha256').update(token).digest('hex')
const url = 'http://127.0.0.1:7460'
const browser = await chromium.launch({
  channel: 'chrome',
  args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--mute-audio'],
})
let stage = 'login'
const button = (p, name) => p.getByRole('button', { name, exact: true })
async function joinTeam(name) {
  const p = await browser.newPage()
  p.setDefaultTimeout(12000)
  await p.goto(url)
  await p.locator('input[type=password]').fill(Members[name])
  await button(p, '加入小队').click()
  await button(p, '用户设置').click()
  await button(p, '本机').click()
  await p.locator('.roleSettings summary').click()
  return p
}
async function setRole(p, who, label) {
  stage = label
  await p.getByLabel('权限成员').selectOption(who)
  if (label.startsWith('绑定')) await p.getByLabel('发布校验码').fill(code)
  await button(p, label).click()
  await button(p, '确认' + label).click()
  await p.getByText('已完成「' + label + '」').waitFor()
}
try {
  const owner = await joinTeam('Owner')
  const friend = await joinTeam('Friend')
  await setRole(owner, 'Friend', '任命管理员')
  await friend.locator('summary').filter({ hasText: '管理员' }).waitFor()
  assert.equal(await friend.getByLabel('权限成员').count(), 0)
  await setRole(owner, 'Friend', '撤销管理员')
  await friend.locator('summary').filter({ hasText: '· 成员' }).waitFor()
  await setRole(owner, 'Friend', '绑定发布者并交接房主')
  await owner.getByLabel('权限成员').waitFor({ state: 'hidden' })
  await friend.getByLabel('权限成员').waitFor()
  await setRole(friend, 'Owner', '转让房主')
  await owner.getByLabel('权限成员').waitFor()
  stage = 'release authorization'
  for (const key of Object.values(Members)) {
    const denied = await fetch(url + '/api/admin/updates/0.5.2', {
      method: 'POST', headers: { Authorization: 'Bearer ' + key },
    })
    assert.equal(denied.status, 403)
  }
  writeFileSync(join(dir, 'fixture-publisher'), token, { flag: 'wx', mode: 0o600 })
  console.log('Grant, revoke, first handover, retransfer and member denial passed')
} catch (e) {
  console.log('Role test failed: ' + stage + ' ' + e.name)
  process.exitCode = 1
} finally {
  await browser.close()
}
