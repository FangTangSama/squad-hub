import test from 'node:test'
import assert from 'node:assert/strict'
import { restoreStreamChoice, dimensions, streamPresets, receiverLayer, readStats, sample, screenAspect } from '../src/quality.ts'

test('all manual targets keep their resolution, fps and main bitrate budget', () => {
  for (const aspect of [16 / 9, 16 / 10]) {
    const presets = streamPresets(aspect)
    const original = structuredClone(presets)
    assert.deepEqual(presets.map(p => p.height), aspect === 16 / 9
      ? [1440, 1440, 1080, 720] : [1600, 1600, 1200, 800])
    assert.deepEqual(presets.map(p => p.fps), [60, 30, 60, 30])
    assert.deepEqual(presets.map(p => p.mbps), [25, 12, 15, 4])
    for (const preset of presets) {
      const layer = receiverLayer(preset, preset.mbps)
      assert.ok(layer.height < preset.height)
      assert.equal(layer.width / layer.height, aspect)
      assert.ok(layer.bitrate <= 900000)
    }
    assert.deepEqual(presets, original)
  }
})

test('no duplicate layer for tiny sources, portrait stays portrait, low bitrate stays bounded', () => {
  assert.equal(receiverLayer({width: 640, height: 360}, 25), undefined)
  assert.deepEqual(receiverLayer({width: 1080, height: 1920}, 2),
    {width: 540, height: 960, bitrate: 400000, fps: 15})
  assert.deepEqual(receiverLayer({width: 1280, height: 720}, 4),
    {width: 640, height: 360, bitrate: 500000, fps: 15})
})

test('screenAspect detection and clean 16:9 / 16:10 resolution snapping', () => {
  assert.equal(screenAspect(2560, 1600), 16 / 10)
  assert.equal(screenAspect(1920, 1200), 16 / 10)
  assert.equal(screenAspect(1440, 900), 16 / 10)
  assert.equal(screenAspect(1680, 1050), 16 / 10)
  assert.equal(screenAspect(2560, 1440), 16 / 9)
  assert.equal(screenAspect(1920, 1080), 16 / 9)

  // Maximized window on 16:10 display (minus taskbar/titlebar) snaps cleanly to 16:10.
  assert.deepEqual(dimensions(2560, 1520, 360, 16 / 10), { width: 576, height: 360 })
  assert.deepEqual(dimensions(2560, 1520, 540, 16 / 10), { width: 864, height: 540 })
  assert.deepEqual(dimensions(2560, 1520, 720, 16 / 10), { width: 1152, height: 720 })
  assert.deepEqual(dimensions(2560, 1520, 1080, 16 / 10), { width: 1728, height: 1080 })
  assert.deepEqual(dimensions(2560, 1520, 1440, 16 / 10), { width: 2304, height: 1440 })

  // Maximized window on 16:9 display snaps cleanly to 16:9.
  assert.deepEqual(dimensions(1920, 1032, 360, 16 / 9), { width: 640, height: 360 })
  assert.deepEqual(dimensions(1920, 1032, 540, 16 / 9), { width: 960, height: 540 })
  assert.deepEqual(dimensions(1920, 1032, 720, 16 / 9), { width: 1280, height: 720 })
  assert.deepEqual(dimensions(1920, 1032, 1080, 16 / 9), { width: 1920, height: 1080 })
  assert.deepEqual(dimensions(1920, 1032, 1440, 16 / 9), { width: 2560, height: 1440 })

  // Ultrawide and vertical portrait preserve aspect ratio rounded cleanly to multiples of 16.
  assert.deepEqual(dimensions(3440, 1440, 1080, 16 / 9), { width: 2576, height: 1080 })
  assert.deepEqual(dimensions(3440, 1440, 1080, 16 / 10), { width: 2576, height: 1080 })
  assert.deepEqual(dimensions(1080, 1920, 720, 16 / 9), { width: 400, height: 720 })
  assert.deepEqual(dimensions(1080, 1920, 720, 16 / 10), { width: 400, height: 720 })
})

test('missing samples, RTP counter resets and real primary simulcast stats', () => {
  const stats = (timestamp, bytesSent, framesEncoded) =>
    readStats(
      new Map([
        [
          'video',
          {
            type: 'outbound-rtp',
            id: 'v',
            kind: 'video',
            transportId: 't',
            mediaSourceId: 's',
            timestamp,
            bytesSent,
            framesEncoded,
            qualityLimitationReason: 'cpu',
          },
        ],
        ['mic', { type: 'outbound-rtp', kind: 'audio', bytesSent: 999 }],
        ['s', { type: 'media-source', framesPerSecond: 60 }],
        ['t', { type: 'transport', selectedCandidatePairId: 'p' }],
        ['p', { type: 'candidate-pair', availableOutgoingBitrate: 1200000 }],
        [
          'old',
          { type: 'candidate-pair', nominated: true, state: 'succeeded', availableOutgoingBitrate: 999 },
        ],
      ]),
    )
  const first = stats(1000, 5, 6)
  assert.deepEqual(sample(first, stats(2000, 100005, 33)), {
    fps: 27,
    bitrate: 800000,
    available: 1200000,
    sourceFps: 60,
    reason: 'cpu',
  })
  assert.equal(sample(first, stats(2000, 0, 33)), undefined)
  assert.equal(sample(first, stats(7000, 100, 40)), undefined)

  const multi = readStats(
    new Map([
      [
        'low',
        {
          type: 'outbound-rtp',
          id: 'q',
          kind: 'video',
          active: true,
          frameWidth: 864,
          frameHeight: 540,
          timestamp: 1000,
          bytesSent: 50000,
          framesEncoded: 30,
        },
      ],
      [
        'high',
        {
          type: 'outbound-rtp',
          id: 'f',
          kind: 'video',
          active: true,
          frameWidth: 2304,
          frameHeight: 1440,
          timestamp: 1000,
          bytesSent: 900000,
          framesEncoded: 60,
        },
      ],
    ]),
  )
  assert.equal(multi?.id, 'f')
  assert.equal(multi?.width, 2304)
  assert.equal(multi?.height, 1440)
})

test('simulcast ignores stale high dimensions during congestion and detects recovery', () => {
  const tick = (time, h, q, height, prev, reason = 'bandwidth') =>
    readStats(new Map([['h', h, height], ['q', q, 360]].map(([id, framesEncoded, frameHeight]) =>
      [id, { id, rid: id, kind: 'video', type: 'outbound-rtp', timestamp: time, framesEncoded,
        frameHeight, qualityLimitationReason: reason, bytesSent: framesEncoded * 1000 }])), prev)
  const first = tick(0, 176, 102, 720)
  const stalled = tick(1000, 176, 115, 720, first)
  assert.equal(stalled.lowOnly, true)
  assert.equal(stalled.height, 360)
  const absent = tick(2000, 176, 129, undefined, stalled)
  assert.equal(absent.lowOnly, true)
  assert.equal(sample(stalled, absent).fps, 14)
  const back = tick(3000, 192, 143, 720, absent)
  assert.equal(back.lowOnly, false)
  assert.equal(back.height, 720)
  assert.equal(tick(1000, 176, 115, 720, first, 'none').lowOnly, false)
  assert.equal(tick(1000, 176, 102, 720, first).lowOnly, false)
  assert.equal(tick(4000, 176, 115, 720, first).lowOnly, false)
})

test('manual choices survive relaunch, stale settings cannot select another target', () => {
  const presets = streamPresets(16 / 9)
  const saved = { height: 720, fps: 30, rate: 3, simulcast: false }
  const restore = data => restoreStreamChoice(JSON.stringify(data), presets)
  assert.deepEqual(restore(saved), {quality:3, rate:3, simulcast:false})
  assert.equal(restore({...saved,rate:99}).rate, 4)
  assert.equal(restore({...saved,rate:2.5}).rate, 4)
  assert.equal(restore({...saved,simulcast:'false'}).simulcast, true)
  for (const raw of ['{',null,'null',JSON.stringify({...saved,height:800})]) {
    assert.deepEqual(restoreStreamChoice(raw,presets), {quality:0,rate:25,simulcast:true})
  }
})
