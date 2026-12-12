// Local-only Chrome peers. A UDP relay shapes the actual media path, including
// feedback, without throttling machine networking or requiring a real account.
import test from 'node:test'
import assert from 'node:assert/strict'
import { createSocket } from 'node:dgram'
import { chromium } from 'playwright-core'
import { readFileSync } from 'node:fs'
import ts from 'typescript'
import { setTimeout as sleep } from 'node:timers/promises'

test(
  'Chrome screen tiers survive UDP congestion and recover with hysteresis',
  { timeout: 190000, skip: process.env.SQUAD_QUALITY !== '1' },
  async (t) => {
    const ip = '127.0.0.1'
    const socket = createSocket('udp4')
    await new Promise((resolve) => socket.bind(0, ip, resolve))
    let ports,
      limited = false,
      free = 0,
      closed = false
    t.after(() => {
      closed = true
      socket.close()
    })
    socket.on('message', (data, from) => {
      if (!ports || from.address !== ip || !ports.includes(from.port)) return
      const up = from.port === ports[0]
      const send = () => {
        if (!closed) socket.send(data, up ? ports[1] : ports[0], ip)
      }
      if (!limited) return send()
      let delay = 90
      if (up) {
        const now = performance.now()
        if (free - now > 140) return
        free = Math.max(now, free) + (data.length * 8) / 190
        delay += free - now
      }
      setTimeout(send, delay)
    })
    const browser = await chromium.launch({
      channel: 'chrome',
      headless: true,
      args: [
        '--use-fake-device-for-media-stream',
        '--use-fake-ui-for-media-stream',
        '--allow-loopback-in-peer-connection',
        '--disable-features=WebRtcHideLocalIpsWithMdns',
        '--disable-background-timer-throttling',
        '--autoplay-policy=no-user-gesture-required',
      ],
    })
    t.after(() => browser.close())
    const page = await browser.newPage()
    await page.route('**/*', (r) =>
      r.request().url() === 'http://127.0.0.1/'
        ? r.fulfill({ contentType: 'text/html', body: '<body/>' })
        : r.abort(),
    )
    for (const name of ['quality', 'screen']) {
      const js = ts.transpileModule(readFileSync('src/' + name + '.ts', 'utf8'), {
        compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
      })
      await page.route('http://127.0.0.1/' + name, (r) =>
        r.fulfill({ contentType: 'text/javascript', body: js.outputText }),
      )
    }
    await page.goto('http://127.0.0.1/')
    await page.exposeFunction('relay', (local, remote) => {
      ports = [local, remote]
      return socket.address().port
    })
    await page.evaluate(async () => {
      const media = await import('/screen')
      const canvas = document.createElement('canvas')
      canvas.width = 1299
      canvas.height = 891
      const ctx = canvas.getContext('2d')
      const pattern = document.createElement('canvas')
      pattern.width = 512
      pattern.height = 256
      const p = pattern.getContext('2d')
      for (let x = 0; x < 512; x += 4)
        for (let y = 0; y < 256; y += 4) {
          p.fillStyle = 'hsl(' + ((x * 151 + y * 31) % 360) + ' 80% 50%)'
          p.fillRect(x, y, 4, 4)
        }
      let n = 0
      const timer = setInterval(() => {
        ctx.fillStyle = '#274058'
        ctx.fillRect(0, 0, canvas.width, canvas.height)
        ctx.drawImage(pattern, (n * 11) % 760, Math.floor(300 + 250 * Math.sin(n++ / 23)))
      }, 33)
      const input = canvas.captureStream(60).getVideoTracks()[0]
      const stream = new media.Screen(input, { height: 720, fps: 30 }, 'motion', () => {
        window.failed = true
      })
      const a = new RTCPeerConnection({ iceServers: [] }),
        b = new RTCPeerConnection({ iceServers: [] })
      const video = document.createElement('video')
      video.autoplay = true
      video.muted = true
      document.body.append(video)
      const sizes = []
      video.onresize = () => {
        if (video.videoHeight) sizes.push([video.videoWidth, video.videoHeight])
      }
      b.ontrack = (e) => (video.srcObject = new MediaStream([e.track]))
      function loop(pc) {
        return new Promise((resolve, reject) => {
          pc.onicecandidate = ({ candidate: c }) => {
            if (!c) reject(Error('No loopback candidate'))
            else if (c.address === '127.0.0.1' && c.protocol === 'udp') resolve(c)
          }
        })
      }
      const local = loop(a),
        remote = loop(b)
      const tr = a.addTransceiver(stream.track, {
        direction: 'sendonly',
        sendEncodings: [{ maxBitrate: 4e6, maxFramerate: 30 }],
      })
      tr.setCodecPreferences(
        RTCRtpSender.getCapabilities('video').codecs.filter((c) => c.mimeType === 'video/H264'),
      )
      const sender = tr.sender
      const offer = await a.createOffer()
      await a.setLocalDescription(offer)
      await b.setRemoteDescription(offer)
      const answer = await b.createAnswer()
      await b.setLocalDescription(answer)
      await a.setRemoteDescription(answer)
      const [l, r] = await Promise.all([local, remote])
      const port = await window.relay(l.port, r.port)
      const forward = (c) => ({
        ...c.toJSON(),
        candidate: c.candidate.replace('127.0.0.1 ' + c.port + ' ', '127.0.0.1 ' + port + ' '),
      })
      await Promise.all([a.addIceCandidate(forward(r)), b.addIceCandidate(forward(l))])
      const params = sender.getParameters()
      params.degradationPreference = 'maintain-resolution'
      await sender.setParameters(params)
      stream.start(
        () => sender,
        () => {},
      )
      let bytes = 0
      window.measure = async () => {
        const stats = await sender.getStats()
        const o = [...stats.values()].find((x) => x.type === 'outbound-rtp')
        const pair = stats.get(stats.get(o?.transportId)?.selectedCandidatePairId)
        const kbps = Math.round((((o?.bytesSent || 0) - bytes) * 8) / 1e3)
        bytes = o?.bytesSent || 0
        return {
          tier: stream.quality.current.height,
          recv: video.videoHeight,
          width: video.videoWidth,
          send: o?.frameHeight,
          fps: o?.framesPerSecond,
          why: stream.quality.reason,
          raw: o?.qualityLimitationReason,
          kbps,
          avail: Math.round(pair?.availableOutgoingBitrate / 1000),
          rtt: Math.round(pair?.currentRoundTripTime * 1000),
          warning: stream.quality.warning,
          failed: !!window.failed,
        }
      }
      window.finish = () => {
        clearInterval(timer)
        stream.close()
        a.close()
        b.close()
        return { sizes, state: input.readyState }
      }
    })
    const rows = []
    // At 190 kbps a lost keyframe can leave the receiver showing its last
    // decoded frame. Keep the link constrained until it really decodes 360p.
    let restored
    for (let i = 0; i < 160; i++) {
      limited = i >= 5 && restored == null
      await sleep(1000)
      const row = await page.evaluate(() => window.measure())
      console.log(i, JSON.stringify(row))
      rows.push(row)
      if (limited && i >= 24 && row.warning && row.recv === 360) restored = i + 1
      if (i === 49) assert.ok(restored, 'no 360p frame received over the constrained link')
      if (restored && i >= restored + 30 && row.tier === 720 && row.recv === 720) break
    }
    const { sizes, state } = await page.evaluate(() => window.finish())
    console.log('decoded sizes', JSON.stringify(sizes))
    assert.equal(state, 'ended')
    assert.ok(rows.every((r) => !r.failed))
    const weak = rows.slice(5, restored)
    assert.ok(weak.some((r) => r.rtt >= 150 && r.avail < 300))
    assert.ok(weak.some((r) => r.send === 540))
    assert.ok(weak.some((r) => r.warning && r.why === 'bandwidth' && r.send === 360 && r.recv === 360))
    assert.ok(rows.every((r) => !r.send || [720, 540, 360].includes(r.send)))
    for (const [width, height] of sizes) {
      assert.ok([720, 540, 360].includes(height))
      assert.equal(width, Math.round((1299 * height) / 891 / 2) * 2)
    }
    const changes = rows.flatMap((r, i) => (rows[i - 1]?.tier === r.tier ? [] : [i]))
    assert.deepEqual(
      changes.map((i) => rows[i].tier),
      [720, 540, 360, 540, 720],
    )
    assert.ok(changes[2] - changes[1] >= 2 && changes[3] - restored >= 14 && changes[4] - changes[3] >= 14)
    assert.equal(rows.at(-1).recv, 720)
  },
)
