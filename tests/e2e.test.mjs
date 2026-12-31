import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, execFileSync } from 'node:child_process'
import { readFileSync, mkdtempSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { join, resolve } from 'node:path'
import { chromium } from 'playwright-core'

const transferSmoke = process.env.SQUAD_TRANSFER_SMOKE === '1'
const lk = process.env.LIVEKIT_BIN,
  hub = process.env.HUB_BIN
test(
  transferSmoke
    ? 'two peers resume direct delivery and then send offline without video'
    : 'local SFU, files, participant controls, sound settings and remembered login',
  { skip: !lk || !hub, timeout: 260000 },
  async (t) => {
    const dir = mkdtempSync(resolve('.tools', 'test-'))
    const url = 'http://127.0.0.1:17460'
    const base = ['-data', dir]
    execFileSync(hub, [...base, '-init', 'North,West,East'])
    const { Members } = JSON.parse(readFileSync(join(dir, 'hub.json')))
    const procs = [
      spawn(lk, ['--config', join(dir, 'livekit.yaml')], { windowsHide: true }),
      spawn(hub, [...base, '-listen', '127.0.0.1:17460'], { windowsHide: true }),
    ]
    for (const child of procs) {
      child.stderr.on('data', (s) => {
        if (/error|failed|invalid|yaml|not found/i.test(s)) console.log(String(s).slice(0, 420))
      })
      child.stdout.resume()
    }
    t.after(() => procs.forEach((c) => c.kill()))
    const browser = await chromium.launch({
      channel: 'chrome',
      headless: true,
      args: [
        '--disable-gpu', // Keep Chrome's synthetic camera alive on hybrid GPUs.
        '--use-fake-device-for-media-stream',
        '--use-fake-ui-for-media-stream',
        '--autoplay-policy=no-user-gesture-required',
        '--disable-background-timer-throttling',
      ],
    })
    t.after(() => browser.close())
    const pages = []
    const pageErrors = []
    async function enter(name) {
      const p = await browser.newPage({ viewport: { width: 1176, height: 774 } })
      if (name === 'North') {
        await p.route(url + '/api/connections', (route) =>
          route.fulfill({ json: { North: 'direct', West: 'relay' } }),
        )
      }
      p.setDefaultTimeout(12000)
      pages.push(p)
      p.on('pageerror', (e) => {
        pageErrors.push(e.message)
        console.log('page error', name, e.message)
      })
      p.on('console', (m) => {
        if (m.type() === 'error' || m.type() === 'warning')
          console.log(
            name,
            m
              .text()
              .replace(/access_token=[^&\s]+/g, 'access_token=...')
              .slice(0, 165),
          )
      })
      await p.addInitScript(() => {
        window.tones = []
        const start = OscillatorNode.prototype.start
        OscillatorNode.prototype.start = function (...args) {
          window.tones.push(this.frequency.value)
          return start.apply(this, args)
        }
        window.showSaveFilePicker = async ({ suggestedName }) =>
          (await navigator.storage.getDirectory()).getFileHandle(suggestedName, { create: true })
        // No real screen or microphone is read during this test.
        navigator.mediaDevices.getDisplayMedia = async () => {
          const canvas = document.createElement('canvas')
          canvas.width = window.dualLayer ? 1280 : 640
          canvas.height = window.dualLayer ? 720 : 360
          const ctx = canvas.getContext('2d')
          const timer = setInterval(() => {
            ctx.fillStyle = '#172541'
            ctx.fillRect(0, 0, canvas.width, canvas.height)
            ctx.fillStyle = 'white'
            if (window.dualLayer) ctx.fillRect(Math.floor(Date.now() / 20) % 1150, 200, 120, 80)
            ctx.fillText(Date.now().toString(), 50, 40)
          }, 50)
          const stream = canvas.captureStream(20)
          const video = stream.getVideoTracks()[0],
            settings = video.getSettings.bind(video)
          video.getSettings = () => ({ ...settings(), displaySurface: 'browser' })
          video.onmute = () => clearInterval(timer)
          const audio = new AudioContext(),
            source = audio.createOscillator(),
            dest = audio.createMediaStreamDestination()
          source.connect(dest)
          source.start()
          stream.addTrack(dest.stream.getAudioTracks()[0])
          return stream
        }
      })
      await p.goto(url)
      if (name === 'North') {
        await p.getByText('加入小队', { exact: true }).waitFor()
        await delay(480)
        await p.screenshot({ path: '.tools/login.png' })
      }
      assert.ok(await p.getByRole('checkbox').isChecked())
      await p.locator('input[placeholder="粘贴成员密钥"]').fill(Members[name])
      await p.getByText('加入小队', { exact: true }).click()
      await p
        .locator('header')
        .waitFor({ timeout: 20000 })
        .catch(async (e) => {
          console.log((await p.locator('body').innerText()).slice(0, 500))
          throw e
        })
      return p
    }
    await delay(700)
    const a = await enter('North'),
      b = await enter('West')
    for (const [page, who, path] of [[a, 'North', '直连'], [a, 'West', '中继'], [b, 'West', '路径未知']]) {
      const row = page.locator('.member').filter({ hasText: who })
      const signal = row.locator('.signalInfo[title$="' + path + '"]')
      await signal.waitFor()
      assert.equal(await signal.locator('.signalBars i').count(), 3)
    }
    const send = async (p, name, buf) => {
      await p.getByRole('button', { name: '文件传输' }).click()
      await p.locator('select').selectOption(name)
      await p
        .locator('input[type=file]')
        .setInputFiles({ name: '录像.bin', mimeType: 'application/octet-stream', buffer: buf })
    }
    const bytes = Buffer.alloc(5 * 1024 * 1024 + 999, 47)
    bytes[1234] = 89
    // Seed the exact first MiB so the test exercises resume in both transports.
    const partial = (p) =>
      p.evaluate(async () => {
        const h = await (await navigator.storage.getDirectory()).getFileHandle('录像.bin', { create: true })
        const w = await h.createWritable()
        const prefix = new Uint8Array(1024 * 1024).fill(47)
        prefix[1234] = 89
        await w.write(prefix)
        await w.close()
      })
    const check = async (p) =>
      assert.deepEqual(
        await p.evaluate(async () => {
          const f = await (
            await (await navigator.storage.getDirectory()).getFileHandle('录像.bin')
          ).getFile()
          return [
            f.size,
            new Uint8Array(await f.slice(1234, 1235).arrayBuffer())[0],
            new Uint8Array(await f.slice(-1).arrayBuffer())[0],
          ]
        }),
        [bytes.length, 89, 47],
      )
    try {
      await a.locator('.connection').getByText('已连接').waitFor()
      await a.getByRole('button', { name: '开麦', exact: true }).click()
      await a.getByRole('button', { name: '静音', exact: true }).waitFor()
      await a.getByText('2 / 3').waitFor()
      await a.mouse.move(2, 2)
      await delay(550)
      await a.screenshot({ path: '.tools/room.png' })
      await b.waitForFunction(() => document.querySelectorAll('audio').length === 1)
      await a.waitForFunction(() => window.tones.includes(904) && window.tones.includes(659))
      await b.getByRole('button', { name: '声音设置' }).click()
      await b.getByRole('switch', { name: '直播与观看' }).click()
      await b.locator('#effects').fill('29')
      await b.getByRole('button', { name: '试听' }).click()
      await b.getByRole('dialog').screenshot({ path: '.tools/settings.png', animations: 'disabled' })
      await b.keyboard.press('Escape')
      await b.getByRole('button', { name: '关闭提示音' }).click()
      const tones = await b.evaluate(() => window.tones.length)
      await b.getByRole('button', { name: '耳机静音', exact: true }).click()
      assert.equal(await b.locator('audio').evaluate((el) => el.muted), true)
      await b.getByRole('button', { name: '恢复声音' }).click()
      assert.equal(await b.evaluate(() => window.tones.length), tones)
      await b.getByRole('button', { name: '开启提示音' }).click()
      await b.locator('.member').filter({ hasText: 'North' }).getByRole('button').click()
      await b.locator('dialog input[type=range]').first().fill('57')
      assert.equal(await b.locator('audio').evaluate((el) => el.volume), 0.57)
      await b.keyboard.press('Escape')
      await partial(b)
      await send(a, 'West', bytes)
      await b.getByText('接收并保存').click()
      await a.getByText(/直传完成/).waitFor({ timeout: 20000 })
      await check(b)
      const list = await fetch(url + '/api/files', {
        headers: { Authorization: 'Bearer ' + Members.North },
      })
      assert.equal((await list.json()).files.length, 0)
      console.log('direct 5 MiB verified, server empty')
      await send(a, 'East', bytes)
      await a.getByText('确认离线投递').click()
      await a.locator('.file').getByText('录像.bin', { exact: true }).waitFor()
      await a.getByText('离线文件已送达服务器').click()
      await a.locator('.receipt').filter({hasText:'West'}).getByText('对方已接收并校验').waitFor()
      await a.locator('.receipt').filter({hasText:'East'}).getByText('已上传服务器').waitFor()
      await a.screenshot({ path: '.tools/files.png', animations: 'disabled' })
      console.log('offline delivery verified')
      if (transferSmoke) {
        await b.getByRole('button', { name: '文件传输' }).click()
        await b.locator('.receipt').filter({hasText:'North'}).getByText('已保存并校验').waitFor()
        await a.reload()
        await a.getByRole('button', { name: '文件传输' }).click()
        await a.locator('.receipt').getByText('对方已接收并校验').waitFor()
        await a.getByTitle('重新发送给 West').click()
        await a.getByLabel('重选原文件').setInputFiles({ name: '录像.bin', mimeType:'application/octet-stream', buffer:bytes })
        await b.getByText('接收并保存').waitFor()
        await b.keyboard.press('Escape')
        await a.locator('.receipt').getByText('对方取消或正忙').waitFor()
        await a.locator('.receipt').first().getByTitle('删除记录，不删除文件').click()
        assert.equal(await a.locator('.receipt').count(), 2)
        await a.reload()
        await a.getByRole('button', { name: '文件传输' }).click()
        await a.locator('.receipt').getByText('已上传服务器').waitFor()
        assert.equal(await a.locator('.receipt').count(), 2)
        await check(b)
        console.log('receipt persistence, reselect, cancellation and deletion verified')
        // Simulate a lost end marker. Even all bytes acknowledged must not imply a saved file.
        await a.evaluate(() => {
          const send = RTCDataChannel.prototype.send
          RTCDataChannel.prototype.send = function (value) {
            if (this.label === 'file' && value === JSON.stringify({ end: true })) {
              window.endDropped = true
              return
            }
            return send.call(this, value)
          }
        })
        await send(a, 'West', bytes)
        await b.getByText('接收并保存').click()
        await a.waitForFunction(() => window.endDropped)
        await a.getByTitle('取消传输').click()
        await a.locator('.receipt').first().getByText('未收到对方回执').waitFor()
        assert.equal(await a.locator('.receipt .verified').count(), 1)
        await a.setViewportSize({ width: 390, height: 740 })
        assert.ok(await a.locator('.receipts').evaluate(el => el.scrollWidth <= el.clientWidth + 1))
        console.log('missing receipt stays unconfirmed, narrow history fits')
        assert.deepEqual(pageErrors, [])
        return
      }
      const c = await enter('East')
      await partial(c)
      await c.getByRole('button', { name: '文件传输' }).click()
      await c.locator('button[title="下载"]').click()
      await c.getByText('下载操作已完成').click()
      await check(c)
      await c.getByRole('button', { name: '进入语音频道 小队大厅' }).click()
      await c.getByText('3 / 3').waitFor()
      await c.mouse.move(2, 2)
      await delay(500)
      await c.screenshot({ path: '.tools/trio.png' })
      for(const [surface,support,active] of [['window',false,false],['monitor',true,false],['window',true,true]]){
        await a.evaluate(([surface,support,active])=>{
          const md=navigator.mediaDevices
          window.originalDisplay??=md.getDisplayMedia
          window.originalConstraints??=md.getSupportedConstraints.bind(md)
          md.getSupportedConstraints=()=>({...window.originalConstraints(),restrictOwnAudio:support})
          md.getDisplayMedia=async opts=>{
            window.requested=opts.audio?.restrictOwnAudio
            const stream=await window.originalDisplay()
            const audio=window.displayAudio=stream.getAudioTracks()[0]
            audio.getSettings=()=>({restrictOwnAudio:active})
            stream.getVideoTracks()[0].getSettings=()=>({displaySurface:surface})
            return stream
          }
        },[surface,support,active])
        await a.locator('footer').getByText('共享画面').click()
        await a.getByText('选择窗口').click()
        await a.locator('footer').getByText('停止共享').waitFor()
        assert.equal(await a.evaluate(()=>window.requested),support?true:undefined)
        if(!active){
          await a.getByText(/当前浏览器无法排除语音/).waitFor()
          assert.equal(await a.evaluate(()=>window.displayAudio.readyState),'ended')
        }else await a.locator('.connection').getByText(/正在共享/).waitFor()
        await a.locator('footer').getByText('停止共享').click()
        await a.locator('footer').getByText('共享画面').waitFor()
      }
      await a.evaluate(()=>{
        navigator.mediaDevices.getDisplayMedia=window.originalDisplay
        navigator.mediaDevices.getSupportedConstraints=window.originalConstraints
      })
      for (const p of [a, b]) {
        await p.evaluate(() => {
          const read = RTCRtpSender.prototype.getStats
          RTCRtpSender.prototype.getStats = function (...args) {
            if (this.track?.kind === 'video') window.screenMode = this.getParameters().degradationPreference
            return read.apply(this, args)
          }
        })
        await p.locator('footer').getByText('共享画面').click()
        if (p === b) {
          await p.evaluate(() => { window.dualLayer = true })
          await p.getByRole('button', { name: '720p30', exact: true }).click()
          assert.ok(await p.getByRole('checkbox', { name: /为弱网观众增加省流层/ }).isChecked())
        }
        await p.getByText('选择窗口').click()
        await p.locator('footer').getByText('停止共享').waitFor()
        await p.locator('.streamQuality').getByText(p === a ? /640×360 · \d+ FPS/ : /目标 720p30 · (640×360|1280×720) · \d+ FPS/).waitFor()
        await p.getByRole('button', { name: '小队首页' }).click()
        await p.locator('.stage .overlay').filter({ hasText: '我的预览' }).waitFor({ state: 'attached' })
        assert.equal(await p.locator('.stage .overlay .tabular').count(), 0)
        await p.waitForFunction(() => window.screenMode === 'maintain-resolution')
      }
      await c.waitForFunction(() => document.querySelectorAll('.watch').length === 2)
      for (const name of ['North', 'West']) {
        await c.locator('.member').filter({ hasText: name }).getByText('观看直播').click()
        const toggle = c.locator('.watchQualityToggle')
        if (name === 'West') {
          // SFU auto mode may already be on the lower layer for this viewer.
          await c.waitForFunction(() => document.querySelector('video')?.videoHeight > 0)
          assert.equal(await toggle.innerText(), '自动选层')
          await c.locator('.stage').hover()
          await toggle.click()
          assert.equal(await toggle.innerText(), '省流')
        } else {
          await c.locator('.stage video').waitFor()
          assert.equal(await toggle.count(), 0)
        }
        await c.waitForFunction(
          () =>
            document.querySelector('video')?.videoWidth === 640 &&
            document.querySelector('video')?.videoHeight === 360 &&
            document.querySelectorAll('audio').length === 2,
        )
        await c.locator('.overlay').getByText(/640 × 360/).waitFor({ state: 'attached' })
        await delay(1000)
        assert.equal(await c.locator('audio:not([muted])').count(), 2)
        assert.equal(await c.locator('video').count(), 1)
        if (name === 'West') {
          await c.locator('.stage').hover()
          await toggle.click()
          assert.equal(await toggle.innerText(), '自动选层')
        }
      }
      await c.getByText('停止观看', { exact: true }).click()
      await c.waitForFunction(
        () => !document.querySelector('video') && document.querySelectorAll('audio').length === 1,
      )
      console.log('two streams switched; mic stayed subscribed')
      await exerciseChannels(a, b, c, send, check, bytes, partial)
      assert.deepEqual(pageErrors, [])
      await b.getByRole('button', { name: '用户设置' }).click()
      await b.getByRole('button', { name: '本机', exact: true }).click()
      await b.getByRole('button', { name: '退出小队' }).click()
      await b.getByRole('button', { name: '重新加入' }).waitFor()
      assert.equal(await b.locator('input[type=password]').count(), 0)
      const saved = await b.evaluate(async () => {
        const db = await new Promise((resolve) => {
          const req = indexedDB.open('squadhub-device')
          req.onsuccess = () => resolve(req.result)
        })
        const entry = await new Promise((resolve) => {
          const req = db.transaction('account').objectStore('account').get('last')
          req.onsuccess = () => resolve(req.result)
        })
        db.close()
        return [entry.type, entry.aes.extractable, entry.bytes.byteLength > 0, JSON.stringify(localStorage)]
      })
      assert.deepEqual(saved.slice(0, 3), ['web', false, true])
      assert.equal(saved[3].includes(Members.West), false)
      await b.route('**/api/join', (route) => route.fulfill({ status: 503, body: '服务暂时不可用' }))
      await b.reload()
      await b.getByRole('alert').waitFor()
      await b.getByRole('button', { name: '重新加入' }).waitFor()
      await b.unroute('**/api/join')
      const update = b.getByRole('button', { name: '有新版本，点击刷新' })
      assert.equal(await a.locator('.webUpdate').count(), 0)
      await b.route('**/api/channels?since=*', (route) =>
        route.fulfill({ status: 204, headers: { 'X-SquadHub-Version': '9.9.9' } }),
        { times: 1 },
      )
      await b.reload()
      await update.waitFor({ timeout: 24000 })
      await b.locator('.connection').getByText('语音已连接').waitFor()
      await b.route('**/api/join', async (route) => {
        const res = await route.fetch()
        await route.fulfill({ response: res, json: { ...(await res.json()), serverVersion: '9.9.9' } })
      }, { times: 1 })
      await Promise.all([b.waitForEvent('domcontentloaded'), update.click()])
      await update.waitFor({ timeout: 24000 })
      await Promise.all([b.waitForEvent('domcontentloaded'), update.click()])
      await b.getByRole('button', { name: '开麦', exact: true }).waitFor({ timeout: 24000 })
      assert.equal(await update.count(), 0)
      assert.equal(await b.locator('.me b').innerText(), 'West')
      await b.getByRole('button', { name: '快捷键', exact: true }).click()
      assert.equal(await b.getByRole('button', { name: '设置关耳机' }).innerText(), 'F10')
      await b.keyboard.press('Escape')
      await b.getByRole('button', { name: '用户设置' }).click()
      assert.equal(await b.locator('#effects').inputValue(), '29')
      assert.equal(
        await b.getByRole('switch', { name: '直播与观看' }).getAttribute('aria-checked'),
        'false',
      )
      await b.getByRole('button', { name: '本机', exact: true }).click()
      await b.getByRole('button', { name: '忘记此设备' }).click()
      await b.getByRole('button', { name: '确认忘记并离开' }).click()
      await b.getByRole('button', { name: '加入小队' }).waitFor()
      await b.reload()
      await b.getByRole('button', { name: '加入小队' }).waitFor()
      assert.equal(await b.locator('input[type=password]').inputValue(), '')
      await c.getByRole('button', { name: '用户设置' }).click()
      await c.getByRole('button', { name: '本机', exact: true }).click()
      await c.getByRole('button', { name: '退出小队' }).click()
      await c.getByRole('button', { name: '重新加入' }).waitFor()
      await c.route('**/api/join', (route) => route.fulfill({ status: 401, body: 'invalid' }))
      await c.reload()
      await c.getByText(/密钥已失效/).waitFor()
      await c.unroute('**/api/join')
      await c.reload()
      await c.getByRole('button', { name: '加入小队' }).waitFor()
      console.log(
        'audio cues, level and mute verified; auto join, offline retry, forget and invalid key verified',
      )
    } catch (e) {
      for (const p of pages) console.log((await p.locator('body').innerText()).slice(-280))
      throw e
    }
  },
)

// Use three isolated Chrome contexts and synthetic devices. The server validates
// channel access independently in channels_test.go.
async function exerciseChannels(a, b, c, send, check, bytes, partial) {
  const click = (p, name) => p.getByRole('button', { name, exact: true }).click()
  const wait = (p, name) => p.getByRole('button', { name, exact: true }).waitFor()
  const room = async (p, name) => {
    await click(p, '进入语音频道 ' + name)
    await p.locator('header h2').getByText(name, { exact: true }).waitFor({ timeout: 24000 })
    await p.locator('.connection').getByText('语音已连接').waitFor()
  }
  const sendText = async (p, text) => {
    const composer = p.getByRole('textbox', { name: '输入消息' })
    await composer.fill(text)
    await composer.press('Enter')
    await p.locator('.postText').filter({ hasText: text }).first().waitFor()
  }
  const create = async (kind, name) => {
    await click(a, '新建' + kind + '频道')
    await a.locator('dialog input:not([type=checkbox])').fill(name)
    await a.getByRole('switch', { name: '私密频道' }).click()
    await a.getByRole('checkbox', { name: 'West' }).check()
    if (kind === '语音') await a.getByLabel('West 的语音权限').selectOption('listen')
    await a.locator('dialog').screenshot({ path: '.tools/permissions.png', animations: 'disabled' })
    await click(a, '创建频道')
    await a.locator('dialog').waitFor({ state: 'detached' })
    await b.locator('.channel').getByText(name, { exact: true }).waitFor()
    assert.equal(await c.locator('.channel').getByText(name, { exact: true }).count(), 0)
  }
  await click(a, '打开文字频道 综合聊天')
  const composer = a.getByRole('textbox', { name: '输入消息' })
  await composer.fill('今晚九点开黑，谁来？')
  await composer.dispatchEvent('keydown', { key: 'Enter', code: 'Enter', isComposing: true, bubbles: true })
  assert.equal(await a.locator('.post').count(), 0)
  await composer.press('Enter')
  await b.locator('.unread').getByText('综合聊天').waitFor()
  await click(b, '打开文字频道 综合聊天')
  const first = b.locator('.post').first()
  await first.getByText('今晚九点开黑，谁来？').waitFor()
  await first.hover()
  await first.getByTitle('添加回应').click()
  await first.getByText('🔥', { exact: true }).click()
  await a.locator('.reactionRow').getByText('🔥 1').waitFor()
  await first.hover()
  await first.getByTitle('回复', { exact: true }).click()
  await sendText(b, '算我一个，老位置集合。')
  await a.locator('.quote').getByText('North').waitFor()
  assert.equal(await a.locator('audio').count(), 0)
  assert.equal(await b.locator('audio').count(), 1)
  await click(c, '打开文字频道 综合聊天')
  await sendText(c, '我也来，等我两分钟！')
  const mine = c.locator('.post').last()
  await mine.hover()
  await mine.getByTitle('编辑消息').click()
  await sendText(c, '我也来，等我五分钟！')
  await a.getByText('已编辑').waitFor()
  await a.mouse.move(5, 5)
  await a.screenshot({ path: '.tools/chat.png', animations: 'disabled' })
  await mine.hover()
  await mine.getByTitle('删除消息').click()
  await click(c, '确认删除')
  await a.getByText('已编辑').waitFor({ state: 'detached' })
  await composer.fill('下局我来')
  await create('文字', '录像讨论')
  await click(a, '打开文字频道 录像讨论')
  await click(b, '打开文字频道 录像讨论')
  await sendText(a, '只在这个频道可见')
  await b.getByText('只在这个频道可见').waitFor()
  assert.equal(await c.getByText('只在这个频道可见').count(), 0)
  await click(a, '打开文字频道 综合聊天')
  assert.equal(await composer.inputValue(), '下局我来')
  console.log('chat, IME, reactions, edits, replies, delete, drafts and private text verified')
  await click(a, '停止共享')
  await click(b, '停止共享')
  await wait(a, '共享画面')
  await wait(b, '共享画面')

  await room(a, '小队大厅')
  await room(b, '小队大厅')
  await room(c, '小队大厅')
  await click(b, '快捷键')
  const bind = async (name, key) => {
    await click(b, '设置' + name)
    await b.keyboard.press(key)
  }
  await bind('开麦', 'F6')
  await bind('关麦', 'F6')
  await b
    .getByRole('alert')
    .getByText(/其他操作/)
    .waitFor()
  await bind('关麦', 'F7')
  await bind('开耳机', 'F9')
  await bind('关耳机', 'F10')
  await bind('按住说话', 'F4')
  await b.locator('dialog').screenshot({ path: '.tools/keys.png', animations: 'disabled' })
  await b.keyboard.press('Escape')
  await b.keyboard.press('F6')
  await wait(b, '静音')
  await b.keyboard.press('F7')
  await wait(b, '开麦')
  await b.keyboard.press('F10')
  await wait(b, '恢复声音')
  await b.keyboard.press('F9')
  await wait(b, '耳机静音')
  await click(b, '快捷键')
  await b.getByRole('switch', { name: '按住说话模式' }).click()
  await b.keyboard.press('Escape')
  await b.keyboard.down('F4')
  await b.locator('.me').getByText('麦克风已开启').waitFor()
  await b.keyboard.up('F4')
  await b.locator('.me').getByText('麦克风已静音').waitFor()
  await click(b, '快捷键')
  await b.getByRole('switch', { name: '按住说话模式' }).click()
  await b.keyboard.press('Escape')
  console.log('independent mic, headphones, PTT, conflict detection verified')
  await click(a, '开启摄像头')
  await wait(a, '关闭摄像头')
  await b.locator('.member').filter({ hasText: 'North' }).getByText('观看直播').click()
  await b.waitForFunction(() => document.querySelector('video')?.videoWidth > 0)
  await click(a, '关闭摄像头')
  await b.waitForFunction(() => !document.querySelector('video'))
  await wait(a, '静音')
  await create('语音', '双排小屋')
  await room(a, '双排小屋')
  await wait(a, '开麦')
  // West has a muted published track in the lobby until West moves too.
  await c.waitForFunction(() => document.querySelectorAll('.gallery .tile').length === 2)
  await click(a, '开麦')
  await wait(a, '静音')
  await room(b, '双排小屋')
  assert.ok(await b.getByRole('button', { name: '仅收听' }).isDisabled())
  assert.equal(await b.getByRole('button', { name: '开启摄像头' }).count(), 0)
  await b.keyboard.press('F6')
  await b.locator('.me').getByText('麦克风已静音').waitFor()
  await click(b, '声音板')
  assert.ok(await b.getByRole('button', { name: '全房播放' }).isDisabled())
  await b.keyboard.press('Escape')
  await b.waitForFunction(() => document.querySelectorAll('audio').length === 1)
  await c.waitForFunction(
    () => !document.querySelector('audio') && document.querySelectorAll('.gallery .tile').length === 1,
  )
  await a.waitForFunction(() => document.querySelectorAll('.gallery .tile').length === 2)
  await a.locator('.gallery').getByText('West').waitFor()
  await click(a, '开启摄像头')
  await b.locator('.member').filter({ hasText: 'North' }).getByText('观看直播').click()
  await b.waitForFunction(() => document.querySelector('video')?.videoWidth > 0)
  assert.equal(await c.locator('.watch').count(), 0)
  await click(b, '打开文字频道 综合聊天')
  await b.waitForFunction(() => document.querySelector('.pinnedStream video')?.videoWidth > 0)
  await sendText(b, '画面收到了，声音也正常。')
  await b.mouse.move(3, 3)
  await delay(400)
  await b.screenshot({ path: '.tools/live-chat.png', animations: 'disabled' })
  await click(b, '返回语音房')
  await click(a, '关闭摄像头')
  await b.waitForFunction(() => !document.querySelector('video'))
  console.log('listen-only role receives media, no mic, camera or board broadcast')
  await click(a, '声音板')
  await a.locator('dialog').screenshot({ path: '.tools/board.png', animations: 'disabled' })
  await click(a, '自己试听')
  const tones = async (p) => p.evaluate(() => window.tones.length)
  const before = await tones(b)
  await a.locator('.padGrid').getByText('投币').click()
  await delay(420)
  assert.equal(await tones(b), before)
  await click(a, '全房播放')
  const outside = await tones(c)
  await a.locator('.padGrid').getByText('通关').click()
  await b.getByText(/North 播放了/).waitFor()
  await b.waitForFunction((n) => window.tones.length > n, before)
  await delay(300)
  assert.equal(await tones(c), outside)
  await a.keyboard.press('Escape')
  await a.mouse.move(5, 5)
  await a.screenshot({ path: '.tools/private.png', animations: 'disabled' })
  console.log('camera, voice isolation, switch muted, soundboard preview and broadcast verified')
  await partial(c)
  await send(a, 'East', bytes)
  await c.getByText('接收并保存').click()
  await a.getByText(/直传完成/).waitFor({ timeout: 20000 })
  await check(c)
  await click(a, '编辑频道 双排小屋')
  await a.getByRole('checkbox', { name: 'West' }).uncheck()
  await click(a, '保存更改')
  await wait(b, '加入小队大厅')
  assert.equal(await b.locator('.channel').getByText('双排小屋').count(), 0)
  await wait(a, '加入小队大厅')
  await click(a, '编辑频道 双排小屋')
  await click(a, '归档')
  await click(a, '确认归档')
  await a.locator('.channel').getByText('双排小屋').waitFor({ state: 'detached' })
  await room(b, '排位车队')
  await click(b, '离开频道')
  await wait(b, '加入小队大厅')
  await click(b, '打开文字频道 综合聊天')
  await sendText(b, '语音已退出，聊天还在')
  await click(b, '成员列表')
  await b.setViewportSize({ width: 390, height: 760 })
  await delay(250)
  await b.screenshot({ path: '.tools/mobile.png', animations: 'disabled' })
  await b.setViewportSize({ width: 1176, height: 774 })
  await click(b, '成员列表')
  await room(b, '小队大厅')
  await room(a, '小队大厅')
  await room(c, '小队大厅')
  await b.setViewportSize({ width: 820, height: 590 })
  assert.ok(
    await b.locator('footer .dock').evaluate((el) => el.getBoundingClientRect().right <= window.innerWidth),
  )
  await b.setViewportSize({ width: 1176, height: 774 })
  console.log('cross-room files, permission revocation and text-only chat verified')
}
