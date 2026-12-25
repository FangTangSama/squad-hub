import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, execFileSync } from 'node:child_process'
import { readFileSync, mkdtempSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { join, resolve } from 'node:path'
import { chromium } from 'playwright-core'

const lk = process.env.LIVEKIT_BIN,
  hub = process.env.HUB_BIN
test(
  'local SFU, selective viewing, direct and offline files',
  { skip: !lk || !hub, timeout: 115000 },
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
        '--use-fake-device-for-media-stream',
        '--use-fake-ui-for-media-stream',
        '--autoplay-policy=no-user-gesture-required',
        '--disable-background-timer-throttling',
      ],
    })
    t.after(() => browser.close())
    const pages = []
    async function enter(name) {
      const p = await browser.newPage({ viewport: { width: 1176, height: 774 } })
      p.setDefaultTimeout(12000)
      pages.push(p)
      p.on('pageerror', (e) => console.log('page error', name, e.message))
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
        window.showSaveFilePicker = async ({ suggestedName }) =>
          (await navigator.storage.getDirectory()).getFileHandle(suggestedName, { create: true })
        // No real screen or microphone is read during this test.
        navigator.mediaDevices.getDisplayMedia = async () => {
          const canvas = document.createElement('canvas')
          canvas.width = 640
          canvas.height = 360
          const ctx = canvas.getContext('2d')
          const timer = setInterval(() => {
            ctx.fillStyle = '#172541'
            ctx.fillRect(0, 0, 640, 360)
            ctx.fillStyle = 'white'
            ctx.fillText(Date.now().toString(), 50, 40)
          }, 50)
          const stream = canvas.captureStream(20)
          const video = stream.getVideoTracks()[0],
            settings = video.getSettings.bind(video)
          video.getSettings = () => ({ ...settings(), displaySurface: 'window' })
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
      if (name === 'North') await p.screenshot({ path: '.tools/login.png' })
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
        const h = await (
          await navigator.storage.getDirectory()
        ).getFileHandle('录像.bin', { create: true })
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
      await a.screenshot({ path: '.tools/room.png' })
      await b.waitForFunction(() => document.querySelectorAll('audio').length === 1)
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
      await a.getByText('录像.bin', { exact: true }).waitFor()
      console.log('offline delivery verified')
      const c = await enter('East')
      await partial(c)
      await c.getByRole('button', { name: '文件传输' }).click()
      await c.locator('button[title="下载"]').click()
      await c.getByText('下载操作已完成').waitFor()
      await check(c)
      await c.getByRole('button', { name: '语音频道' }).click()
      for (const p of [a, b]) {
        await p.locator('footer').getByText('共享画面').click()
        await p.getByText('选择窗口').click()
        await p.locator('footer').getByText('停止共享').waitFor()
      }
      await c.waitForFunction(() => document.querySelectorAll('.watch').length === 2)
      for (const name of ['North', 'West']) {
        await c.locator('.member').filter({ hasText: name }).getByText('观看直播').click()
        await c.waitForFunction(
          () =>
            document.querySelector('video')?.videoWidth === 640 &&
            document.querySelectorAll('audio').length === 2,
        )
        await delay(1000)
        assert.equal(await c.locator('audio:not([muted])').count(), 2)
        assert.equal(await c.locator('video').count(), 1)
      }
      await c.getByText('停止观看', { exact: true }).click()
      await c.waitForFunction(
        () => !document.querySelector('video') && document.querySelectorAll('audio').length === 1,
      )
      console.log('two streams switched; mic stayed subscribed')
    } catch (e) {
      for (const p of pages) console.log((await p.locator('body').innerText()).slice(-280))
      throw e
    }
  },
)
