import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { mkdtempSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { chromium } from 'playwright-core'

const { HUB_BIN: hub, LIVEKIT_BIN: lk } = process.env
const url = 'http://127.0.0.1:17469'
const button = (p, name) => p.getByRole('button', { name, exact: true })

test('owner adds, rotates and removes a member without restarting', { skip: !hub || !lk, timeout: 120000 }, async (t) => {
  const dir = mkdtempSync(resolve('.tools', 'members-'))
  execFileSync(hub, ['-data', dir, '-init', 'Orion,Luna,Sol'], { windowsHide: true, stdio: 'ignore' })
  const { Members } = JSON.parse(readFileSync(join(dir, 'hub.json')))
  const opts = { windowsHide: true, stdio: 'ignore' }
  const procs = [
    spawn(lk, ['--config', join(dir, 'livekit.yaml')], opts),
    spawn(hub, ['-data', dir, '-listen', '127.0.0.1:17469'], opts),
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
  const peer = await enter('Luna')
  await button(owner, '用户设置').click()
  await button(owner, '本机').click()
  await owner.getByText('文件存储盘', { exact: true }).click()
  await button(owner, '查看磁盘用量').click()
  await owner.getByText(/^存储盘已用 .* GiB · 可用 .* GiB \/ 总计 .* GiB$/).waitFor()
  await owner.getByText('成员管理', { exact: true }).click()
  await owner.getByLabel('新成员名').fill('Nova')
  await button(owner, '新增成员').click()
  await button(owner, '确认新增成员').click()
  const fresh = owner.getByLabel('新成员密钥')
  await fresh.waitFor()
  const novaKey = await fresh.inputValue()
  await button(owner, '已保存，隐藏密钥').click()
  const nova = await enter('Nova', novaKey)
  assert.equal(await nova.getByText('成员管理', { exact: true }).count(), 0)
  await owner.getByLabel('现有成员').selectOption('Luna')
  await button(owner, '重置成员密钥').click()
  await button(owner, '确认重置成员密钥').click()
  await button(peer, '加入小队').waitFor()
  await fresh.waitFor()
  const rotated = await fresh.inputValue()
  await peer.locator('input[type=password]').fill(Members.Luna)
  const revoked = peer.waitForResponse(res => res.url().endsWith('/api/join'))
  await button(peer, '加入小队').click()
  assert.equal((await revoked).status(), 401)
  await peer.locator('input[type=password]').fill(rotated)
  await button(peer, '加入小队').click()
  await button(peer, '开麦').waitFor()
  await button(owner, '已保存，隐藏密钥').click()
  await owner.getByLabel('现有成员').selectOption('Nova')
  await button(owner, '移除成员').click()
  await button(owner, '确认移除成员').click()
  await button(nova, '加入小队').waitFor()
  await owner.getByLabel('现有成员').locator('option[value=Nova]').waitFor({ state: 'detached' })
  assert.deepEqual(errors, [])
})
