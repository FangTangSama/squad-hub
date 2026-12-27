import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { execFileSync, spawn } from 'node:child_process'
import { mkdtempSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { chromium } from 'playwright-core'

const { HUB_BIN: hub, LIVEKIT_BIN: lk } = process.env
const url = 'http://127.0.0.1:17470'
const button = (p, name) => p.getByRole('button', { name, exact: true })

test(
  'owner sees a paged read-only offline file inventory',
  { skip: !hub || !lk, timeout: 120000 },
  async (t) => {
    const dir = mkdtempSync(resolve('.tools', 'offline-inventory-'))
    execFileSync(hub, ['-data', dir, '-init', 'Orion,Luna,Sol'], { windowsHide: true, stdio: 'ignore' })
    const { Members } = JSON.parse(readFileSync(join(dir, 'hub.json')))
    const opts = { windowsHide: true, stdio: 'ignore' }
    const procs = [
      spawn(lk, ['--config', join(dir, 'livekit.yaml')], opts),
      spawn(hub, ['-data', dir, '-listen', '127.0.0.1:17470'], opts),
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
    const member = await enter('Luna')
    const statuses = async (page) => {
      await button(page, '用户设置').click()
      await button(page, '本机').click()
    }
    await statuses(member)
    assert.equal(await member.getByText('离线文件清单', { exact: true }).count(), 0)
    const denied = await fetch(url + '/api/offline-inventory', {
      headers: { Authorization: 'Bearer ' + Members.Luna },
    })
    assert.equal(denied.status, 403)

    let uploaded
    for (let i = 0; i < 22; i++) {
      const body = i === 10 || i === 21 ? Buffer.from('synthetic') : Buffer.alloc(0)
      const fields = {
        recipient: 'Sol',
        filename: 'synthetic-' + String(i).padStart(2, '0') + '.txt',
        sha256: createHash('sha256').update(body).digest('hex'),
      }
      const headers = {
        Authorization: 'Bearer ' + Members.Luna,
        'Tus-Resumable': '1.0.0',
        'Upload-Length': String(body.length),
        'Upload-Metadata': Object.entries(fields)
          .map(([k, v]) => k + ' ' + Buffer.from(v).toString('base64'))
          .join(','),
      }
      const created = await fetch(url + '/api/files', { method: 'POST', headers })
      assert.equal(created.status, 201)
      if (i === 10) {
        uploaded = created.headers.get('location')
        const finished = await fetch(url + uploaded, {
          method: 'PATCH',
          body,
          headers: {
            ...headers,
            'Content-Type': 'application/offset+octet-stream',
            'Upload-Offset': '0',
          },
        })
        assert.equal(finished.status, 204)
      }
      // The last file remains intentionally incomplete.
    }

    await statuses(owner)
    await owner.getByText('离线文件清单', { exact: true }).click()
    await button(owner, '查看离线文件').click()
    await owner.getByText('已入库 21 个 · 登记大小 9 B · 未完成上传 1 个').waitFor()
    const list = owner.locator('.offlineInventory')
    await list.getByText('synthetic-20.txt').waitFor()
    assert.equal(await list.locator('li').count(), 20)
    assert.equal(await list.getByText('synthetic-21.txt').count(), 0)
    assert.equal(await list.locator('a, button').count(), 0)
    await button(owner, '下一页').click()
    await list.getByText('synthetic-00.txt').waitFor()
    assert.equal(await list.locator('li').count(), 1)
    assert.ok(await button(owner, '下一页').isDisabled())
    await button(owner, '上一页').click()
    await list.getByText('synthetic-20.txt').waitFor()
    assert.ok(await button(owner, '上一页').isDisabled())

    const order = owner.getByLabel('离线文件排序')
    await order.selectOption('size')
    await owner.waitForFunction(() => document.querySelector('[aria-label="离线文件排序"]')?.value === 'size')
    await owner.waitForFunction(
      () => document.querySelector('.offlineInventory strong')?.textContent === 'synthetic-10.txt',
    )
    const box = owner.getByRole('checkbox', { name: '选择 synthetic-10.txt' })
    await box.check()
    const estimate = owner.getByText('本页已选 1 个 · 9 B')
    await estimate.waitFor()
    await button(owner, '清空选择').click()
    await estimate.waitFor({ state: 'detached' })
    await box.check()
    await button(owner, '下一页').click()
    await list.getByText('synthetic-00.txt').waitFor()
    assert.equal(await estimate.count(), 0)
    await button(owner, '上一页').click()
    await box.waitFor()
    assert.equal(await box.isChecked(), false)
    await owner.route('**/api/offline-inventory*', (route) =>
      route.fulfill({ status: 403, body: '权限已变更' }),
    )
    await button(owner, '刷新离线文件').click()
    await list.waitFor({ state: 'detached' })
    assert.equal(await owner.getByText(/已入库 21 个/).count(), 0)

    // A roster owner does not gain access to someone else's file contents.
    const ticket = await fetch(url + uploaded + '/ticket', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + Members.Orion },
    })
    assert.equal(ticket.status, 404)
    assert.deepEqual(errors, [])
  },
)
