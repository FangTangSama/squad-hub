import { createSocket } from 'node:dgram'
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { mkdtempSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { chromium } from 'playwright-core'

const { HUB_BIN: hub, LIVEKIT_BIN: lk } = process.env
const url = 'http://127.0.0.1:17489'
const button = (p, name) => p.getByRole('button', { name, exact: true })

const uplink = process.env.SQUAD_SFU_UPLINK === '1'
test(
  uplink
    ? 'simulcast uplink keeps the selected target and recovers both subscribers'
    : 'one shaped subscriber switches layers independently and recovers',
  { skip: !hub || !lk, timeout: 300000 },
  async (t) => {
    const dir = mkdtempSync(resolve('.tools', 'viewers-'))
    execFileSync(hub, ['-data', dir, '-init', 'Orion,Luna,Sol'], { windowsHide: true, stdio: 'ignore' })
    const { Members } = JSON.parse(readFileSync(join(dir, 'hub.json')))
    const opts = { windowsHide: true, stdio: 'ignore' }
    const procs = [
      spawn(lk, ['--config', join(dir, 'livekit.yaml')], opts),
      spawn(hub, ['-data', dir, '-listen', '127.0.0.1:17489'], opts),
    ]
    t.after(() => {
      for (const p of procs) if (p.exitCode === null) p.kill()
    })
    const browser = await chromium.launch({
      channel: 'chrome',
      headless: true,
      args: [
        '--disable-gpu',
        '--disable-renderer-backgrounding',
        '--disable-backgrounding-occluded-windows',
        '--allow-loopback-in-peer-connection',
        '--disable-features=WebRtcHideLocalIpsWithMdns',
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
    // One NAT mapping per ICE transport. Shape only Orion -> SFU or SFU -> Sol media.
    const ip = '127.0.0.1'
    const relay = createSocket('udp4'),
      peers = new Map()
    let limited = false,
      closed = false,
      next = 0,
      dropped = 0,
      bytes = 0
    await new Promise((resolve) => relay.bind(0, ip, resolve))
    t.after(() => {
      closed = true
      for (const socket of peers.values()) socket.close()
      relay.close()
    })
    function transport(packet, forward) {
      if ((packet[0] & 192) !== 128) return forward()
      bytes += packet.length
      if (!limited) return forward()
      const now = performance.now()
      if (next - now > 100) return dropped++
      next = Math.max(next, now) + (packet.length * 8) / (uplink ? 610 : 760)
      setTimeout(
        () => {
          if (!closed) forward()
        },
        25 + next - now,
      )
    }
    relay.on('message', (data, { port }) => {
      if (!peers.has(port)) {
        const socket = createSocket('udp4')
        peers.set(port, socket)
        socket.bind(0, ip)
        socket.on('message', (packet) => {
          const forward = () => relay.send(packet, port, ip)
          if (!closed) uplink ? forward() : transport(packet, forward)
        })
      }
      const forward = () => peers.get(port).send(data, 7882, ip)
      uplink ? transport(data, forward) : forward()
    })
    async function joinRoom(name) {
      const p = await browser.newPage({ viewport: { width: 1280, height: 720 } })
      p.setDefaultTimeout(20000)
      p.on('pageerror', (e) => errors.push(e.name))
      await p.addInitScript(
        (port) => {
          window.pcs = new Set()
          // Suppress trickle and inline host candidates for the shaped endpoint. Otherwise the
          // server can discover a direct peer-reflexive path around the relay.
          if (port !== 7882) {
            window.RTCPeerConnection = class extends RTCPeerConnection {
              get localDescription() {
                const d = super.localDescription
                return (
                  d &&
                  new RTCSessionDescription({ type: d.type, sdp: d.sdp.replace(/^a=candidate:.*\r\n/gm, '') })
                )
              }
              constructor(...args) {
                super(...args)
                this.addEventListener(
                  'icecandidate',
                  (e) => {
                    if (e.candidate) e.stopImmediatePropagation()
                  },
                  true,
                )
              }
            }
          }
          const proto = RTCPeerConnection.prototype
          for (const method of ['createOffer', 'createAnswer']) {
            const original = proto[method]
            proto[method] = async function (...args) {
              const d = await original.apply(this, args)
              if (port !== 7882) d.sdp = d.sdp.replace(/^a=candidate:.*\r\n/gm, '')
              return d
            }
          }
          const set = proto.setRemoteDescription,
            add = proto.addIceCandidate
          const rewrite = (text) => text.replace(/ 7882\b/g, ' ' + port)
          proto.setRemoteDescription = function (d) {
            window.pcs.add(this)
            return set.call(this, { type: d.type, sdp: rewrite(d.sdp) })
          }
          proto.addIceCandidate = function (c) {
            if (!c?.candidate) return add.call(this, c)
            if (port !== 7882 && !c.candidate.includes(' 7882')) return Promise.resolve()
            return add.call(this, { ...(c.toJSON?.() || c), candidate: rewrite(c.candidate) })
          }
          navigator.mediaDevices.getDisplayMedia = async () => {
            const canvas = document.createElement('canvas')
            canvas.width = 1280
            canvas.height = 720
            const ctx = canvas.getContext('2d')
            const texture = document.createElement('canvas')
            texture.width = 1600
            texture.height = 720
            const source = texture.getContext('2d')
            for (let i = 0; i < 8000; i++) {
              source.fillStyle = 'hsl(' + (i % 360) + ',70%,55%)'
              source.fillRect(Math.random() * 1600, Math.random() * 720, 25, 25)
            }
            let x = 0
            setInterval(() => {
              ctx.fillRect(0, 0, 1280, 720)
              ctx.drawImage(texture, -((x++ * 7) % 320), 0, 1600, 720, 0, 0, 640, 360)
              ctx.fillRect(Math.random() * 1000, Math.random() * 600, 140, 120)
            }, 33)
            const stream = canvas.captureStream(30)
            const [track] = stream.getVideoTracks(),
              settings = track.getSettings.bind(track)
            track.getSettings = () => ({ ...settings(), displaySurface: 'browser' })
            return stream
          }
        },
        name === (uplink ? 'Orion' : 'Sol') ? relay.address().port : 7882,
      )
      await p.goto(url)
      await p.locator('input[type=password]').fill(Members[name])
      await button(p, '加入小队').click()
      await button(p, '开麦').waitFor()
      return p
    }
    const a = await joinRoom('Orion'),
      b = await joinRoom('Luna'),
      c = await joinRoom('Sol')
    await button(a, '开麦').click()
    await a.locator('footer').getByText('共享画面').click()
    await button(a, '720p30').click()
    await a.locator('#rate').press('Home')
    assert.equal(await a.locator('#rate').inputValue(), '2')
    await a.getByRole('checkbox', { name: /同时分享声音/ }).uncheck()
    await a.getByText('选择窗口').click()
    for (const p of [b, c]) {
      await p.locator('.member').filter({ hasText: 'Orion' }).getByText('观看直播').click()
      await p.locator('.stage video').waitFor()
    }
    const read = (p) =>
      p.evaluate(async () => {
        let audio = 0
        for (const pc of window.pcs) {
          if (pc.connectionState !== 'connected') continue
          for (const r of (await pc.getStats()).values())
            if (r.type === 'inbound-rtp' && r.kind === 'audio') audio += r.packetsReceived
        }
        const v = document.querySelector('.stage video')
        return [v?.videoHeight, v?.getVideoPlaybackQuality().totalVideoFrames, audio]
      })
    async function observe(phase, seconds, target) {
      let consecutive = 0
      const rows = []
      for (let i = 0; i < seconds; i++) {
        await sleep(1000)
        const [good, other] = await Promise.all([read(b), read(c)])
        const stat = await a.locator('.streamQuality b').innerText()
        console.log(phase, i, good.join('/'), other.join('/'), stat, bytes, dropped)
        assert.match(stat, /目标 720p30/)
        if (phase === 'limited') assert.match(stat, /1280×720/)
        rows.push({ good, other })
        consecutive = good[0] === 720 && other[0] === target ? consecutive + 1 : 0
        if (consecutive >= 5 && i >= 6) break
      }
      assert.ok(consecutive >= 4, phase)
      for (const key of ['good', 'other']) {
        assert.ok(rows.at(-1)[key][1] > rows.at(-4)[key][1])
        assert.ok(rows.at(-1)[key][2] > rows.at(-4)[key][2])
      }
      return rows
    }
    await observe('baseline', 55, 720)
    assert.ok(bytes > 100000)
    if (uplink) {
      const inspect = () =>
        a.evaluate(async () => {
          for (const pc of window.pcs) {
            const tx = pc.getSenders().find((s) => s.track?.kind === 'video')
            if (!tx) continue
            const params = tx.getParameters()
            const layers = [...(await tx.getStats()).values()]
              .filter((r) => r.type === 'outbound-rtp' && r.kind === 'video')
              .map((r) => [r.rid, r.frameHeight, r.framesEncoded, r.qualityLimitationReason])
            return {
              policy: params.degradationPreference,
              enc: params.encodings.map((e) => [
                e.rid,
                e.maxBitrate,
                e.maxFramerate,
                e.scaleResolutionDownBy ?? 1,
              ]),
              layers,
            }
          }
        })
      const base = await inspect()
      console.log('initial sender', JSON.stringify(base))
      assert.equal(base.policy, 'maintain-resolution')
      assert.ok(base.enc.some((e) => e[3] === 1 && e[1] === 2000000))
      const start = await Promise.all([read(b), read(c)])
      const initial = bytes
      limited = true
      let constrained = false
      for (let i = 0; i < 20; i++) {
        await sleep(1000)
        const tx = await inspect()
        const viewers = await Promise.all([read(b), read(c)])
        console.log('uplink', i, JSON.stringify(tx.layers), JSON.stringify(viewers), bytes, dropped)
        assert.deepEqual(tx.enc, base.enc)
        assert.equal(tx.policy, base.policy)
        assert.match(await a.locator('.streamQuality b').innerText(), /目标 720p30/)
        constrained ||= tx.layers.some((layer) => layer[3] === 'bandwidth')
      }
      limited = false
      assert.ok(bytes - initial > 400000 && dropped > 0 && constrained)
      const end = await Promise.all([read(b), read(c)])
      for (const i of [0, 1]) assert.ok(end[i][2] > start[i][2] + 150)
      await observe('uplink-recovery', 120, 720)
      assert.deepEqual((await inspect()).enc, base.enc)
      assert.deepEqual(errors, [])
      return
    }
    limited = true
    const before = bytes
    const weak = await observe('limited', 40, 360)
    limited = false
    assert.ok(bytes - before > 150000 && dropped > 0 && weak.every((r) => r.good[0] === 720))
    await observe('recovery', 110, 720)
    for (const height of [360, 720]) {
      await c.locator('.stage').hover()
      await c.locator('.watchQualityToggle').click()
      await observe('manual-' + height, 18, height)
    }
    assert.deepEqual(errors, [])
  },
)
