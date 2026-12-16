import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync, appendFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { createHmac } from 'node:crypto'
import { once } from 'node:events'
import { join, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { chromium } from 'playwright-core'

const { HUB_BIN: hub, LIVEKIT_BIN: lk } = process.env
const url = 'http://127.0.0.1:17476'
const isScreen = process.env.SQUAD_OVERLOAD_SCREEN === '1'
const button = (p, name) => p.getByRole('button', { name, exact: true })

test('persistent synthetic overload gates new video and mutes only an identified ' + (isScreen ? 'screen-share video track' : 'camera track'), { skip: !hub || !lk, timeout: 150000 }, async (t) => {
  const dir = mkdtempSync(resolve('.tools', 'overload-'))
  execFileSync(hub, ['-data', dir, '-init', 'Orion,Luna,Sol'], { windowsHide: true, stdio: 'ignore' })
  const config = join(dir, 'hub.json')
  const base = JSON.parse(readFileSync(config))
  const { Members } = base
  let rate = 0, counter = 0, last = performance.now()
  const metrics = createServer((_req, res) => {
    const now = performance.now()
    counter += (now - last) / 1000 * rate * 1e6 / 8
    last = now
    res.end([
      '# TYPE livekit_packet_bytes counter',
      'livekit_packet_bytes{direction="outgoing",node_id="ND_synthetic",transmission="initial"} ' + counter,
      'process_start_time_seconds 42',
      'process_cpu_seconds_total 1',
    ].join('\n'))
  })
  metrics.listen(0, '127.0.0.1')
  await once(metrics, 'listening')
  t.after(() => metrics.close())
  writeFileSync(config, JSON.stringify({ ...base, Overload: {
    Mode: 'protect', MetricsPort: metrics.address().port, RecoverMbps: 1, WarnMbps: 2, LimitMbps: 3,
  } }))
  appendFileSync(join(dir, 'livekit.yaml'), '\nprometheus:\n  port: 17991\n')
  const opts = { windowsHide: true, stdio: 'ignore' }
  const procs = [
    spawn(lk, ['--config', join(dir, 'livekit.yaml')], opts),
    spawn(hub, ['-data', dir, '-listen', '127.0.0.1:17476'], opts),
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
    if (isScreen && name === 'Orion') await p.addInitScript(() => {
      // Synthetic browser tab only: this cannot open the desktop capture picker.
      navigator.mediaDevices.getDisplayMedia = async () => {
        const canvas = document.createElement('canvas')
        canvas.width = 640
        canvas.height = 360
        const ctx = canvas.getContext('2d')
        let n = 0
        const draw = () => {
          ctx.fillStyle = n++ % 2 ? '#172541' : '#263871'
          ctx.fillRect(0, 0, 640, 360)
        }
        draw()
        const timer = setInterval(draw, 100)
        const stream = canvas.captureStream(10)
        const video = stream.getVideoTracks()[0]
        const settings = video.getSettings.bind(video)
        video.getSettings = () => ({ ...settings(), displaySurface: 'browser' })
        const audio = new AudioContext()
        const oscillator = audio.createOscillator()
        const output = audio.createMediaStreamDestination()
        oscillator.connect(output)
        oscillator.start()
        stream.addTrack(output.stream.getAudioTracks()[0])
        video.addEventListener('ended', () => { clearInterval(timer); void audio.close() })
        return stream
      }
    })
    await p.goto(url)
    await p.getByRole('checkbox').uncheck()
    await p.locator('input[type=password]').fill(key)
    await button(p, '加入小队').click()
    await button(p, '开麦').waitFor()
    return p
  }


  const speaker = await enter('Orion')
  const viewer = await enter('Luna')
  await speaker.bringToFront()
  await button(speaker, '开麦').click()
  await button(speaker, '静音').waitFor()
  if (isScreen) {
    await button(speaker, '共享画面').click()
    await button(speaker, '选择窗口').click()
    await button(speaker, '停止共享').waitFor()
  } else {
    await button(speaker, '开启摄像头').click()
    await button(speaker, '关闭摄像头').waitFor()
  }
  await viewer.locator('.member').filter({ hasText: 'Orion' }).getByRole('button', { name: '观看直播' }).click()
  await viewer.waitForFunction(() => [...document.querySelectorAll('video')].some(v => v.currentTime > 0))
  const auth = 'Bearer ' + Members.Orion
  const status = async () => await (await fetch(url + '/api/overload', { headers: { Authorization: auth } })).json()
  const until = async (find, maxMs = 60000) => {
    const end = Date.now() + maxMs
    while (Date.now() < end) {
      const result = await find()
      if (result) return result
      await sleep(300)
    }
    throw Error('expected state did not materialize')
  }
  // Use synthetic RTP counter rates; no load is generated to reach thresholds.
  await until(async () => (await status()).phase === 'normal')
  const liveMetrics = await (await fetch('http://127.0.0.1:17991/metrics')).text()
  assert.match(liveMetrics, /# TYPE livekit_packet_bytes counter/)
  assert.match(liveMetrics, /livekit_packet_bytes\{[^\n]*direction="outgoing"/)
  rate = 8
  await viewer.getByText('服务端视频压力持续偏高，请优先保留语音并减少直播画质或路数。').waitFor({ timeout: 32000 })
  await viewer.getByText('服务端正在保护语音，暂不新开视频。恢复后如仍不能开播，请重新加入语音房。').waitFor({ timeout: 26000 })
  assert.ok(await button(viewer, '开启摄像头').isDisabled())
  assert.ok(await button(viewer, '共享画面').isDisabled())
  const voice = await (await fetch(url + '/api/channels/lobby/join', {
    method: 'POST', headers: { Authorization: 'Bearer ' + Members.Sol },
  })).json()
  const grant = JSON.parse(Buffer.from(voice.token.split('.')[1], 'base64url')).video
  assert.deepEqual(grant.canPublishSources, ['microphone', 'screen_share_audio'])
  assert.equal(grant.canPublish && grant.canPublishData && grant.canSubscribe, true)
  const entrant = await browser.newPage()
  await entrant.goto(url)
  await entrant.addScriptTag({ path: resolve('node_modules/livekit-client/dist/livekit-client.umd.js') })
  const attempt = await entrant.evaluate(async ({ base, token, isScreen }) => {
    const { Room, Track } = window.LivekitClient
    const room = new Room()
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 32
    canvas.getContext('2d').fillRect(0, 0, 32, 32)
    const camera = canvas.captureStream(2).getVideoTracks()[0]
    const audio = await navigator.mediaDevices.getUserMedia({ audio: true })
    const mic = audio.getAudioTracks()[0]
    try {
      await room.connect(base, token, { autoSubscribe: false })
      await room.localParticipant.publishTrack(mic, { source: Track.Source.Microphone })
      try {
        await room.localParticipant.publishTrack(camera, { source: isScreen ? Track.Source.ScreenShare : Track.Source.Camera })
        return { mic: true, refused: false }
      } catch {
        return { mic: true, refused: true }
      }
    } finally {
      camera.stop()
      mic.stop()
      await room.disconnect()
    }
  }, { base: url.replace(/^http/, 'ws'), token: voice.token, isScreen })
  await entrant.close()
  assert.deepEqual(attempt, { mic: true, refused: true })

  const part = async () => {
    const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url')
    const now = Math.floor(Date.now() / 1000)
    const jwt = encode({ alg: 'HS256', typ: 'JWT' }) + '.' +
      encode({ iss: base.Key, sub: 'fixture', exp: now + 15, video: { roomAdmin: true, room: 'squad' } })
    const r = await fetch('http://127.0.0.1:7880/twirp/livekit.RoomService/GetParticipant', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + jwt + '.' + createHmac('sha256', base.Secret).update(jwt).digest('base64url'),
        'Content-Type': 'application/json' },
      body: JSON.stringify({ room: 'squad', identity: 'Orion' }),
    })
    assert.equal(r.status, 200)
    return (await r.json()).tracks
  }
  const initial = await part()
  const mic = initial.find(x => x.source === 'MICROPHONE' || x.source === 2)
  const cam = initial.find(x => isScreen ? x.source === 'SCREEN_SHARE' || x.source === 3 : x.source === 'CAMERA' || x.source === 1)
  const shareAudio = isScreen ? initial.find(x => x.source === 'SCREEN_SHARE_AUDIO' || x.source === 4) : undefined
  if (isScreen) {
    assert.ok(shareAudio && !shareAudio.muted)
    await viewer.waitForFunction(() => document.querySelectorAll('audio').length === 2)
  }
  assert.ok(mic && cam)
  await until(async () => {
    const tracks = await part()
    return tracks.some(t => t.sid === cam.sid && t.muted)
  })
  const final = await part()
  assert.ok(final.some(t => t.sid === mic.sid && !t.muted))
  if (isScreen) {
    assert.ok(final.some(t => t.sid === shareAudio.sid && !t.muted), 'current policy leaves share audio unmuted')
    // Chromium output is muted for test safety; verify the subscribed elements
    // remain in playback, not by recording or listening to the machine.
    await viewer.waitForFunction(() => [...document.querySelectorAll('audio')]
      .filter(el => !el.paused && el.currentTime > 0).length === 2)
    console.log('screen video muted; microphone and screen-share audio remained published and playing')
  }
  await viewer.getByText('语音已连接', { exact: true }).waitFor()
  await speaker.getByText('服务端为保语音已暂停你的一路视频', { exact: true }).waitFor()
  rate = 0
  await until(async () => (await status()).phase === 'normal')
  assert.ok((await part()).some(t => t.sid === cam.sid && t.muted), 'video must not auto-resume')
  assert.deepEqual(errors, [])
})
