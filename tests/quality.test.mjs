import test from 'node:test'
import assert from 'node:assert/strict'
import { dimensions, ladder, Quality, readStats, sample, screenAspect } from '../src/quality.ts'

const top = { height: 1440, fps: 60 }
const motion = ladder(top, 'motion')
const labels = (tiers) => tiers.map((t) => t.height + 'p' + t.fps)
const good = { reason: 'none', fps: 60, available: 25e6, bitrate: 3e6 }
const bad = { ...good, reason: 'bandwidth', available: 180000 }
const repeat = (q, n, s) => Array.from({ length: n }, () => q.observe(s)).filter(Boolean).length

test('16:10 native ceilings and recovery on a demand-limited GCC estimate', () => {
  for (const height of [800, 1200, 1600]) {
    assert.equal(ladder({ height, fps: 60 }, 'motion')[0].height, height)
  }
  const q = new Quality(ladder({height: 720, fps: 30}, 'motion'))
  repeat(q, 8, { ...bad, bitrate: 175000 })
  assert.equal(q.current.height, 360)
  assert.equal(repeat(q, 15, { ...good, available: 775000, bitrate: 320000 }), 1)
  assert.equal(q.current.height, 540)
})

test('preset ceilings, priorities, nonstandard and tiny sources', () => {
  assert.deepEqual(labels(motion), ['1440p60', '1080p60', '720p60', '720p30', '540p30', '360p30'])
  assert.deepEqual(labels(ladder(top, 'detail')), [
    '1440p60',
    '1440p30',
    '1080p30',
    '720p30',
    '540p30',
    '360p30',
  ])
  assert.deepEqual(labels(ladder({ ...top, height: 1080 }, 'detail')), [
    '1080p60',
    '1080p30',
    '720p30',
    '540p30',
    '360p30',
  ])
  assert.deepEqual(labels(ladder({ ...top, height: 1080 }, 'motion')), labels(motion).slice(1))
  assert.deepEqual(labels(ladder({ height: 720, fps: 30 }, 'motion')), labels(motion).slice(3))
  assert.deepEqual(labels(ladder(top, 'motion', 891)), labels(motion).slice(2))
  assert.deepEqual(labels(ladder(top, 'motion', 230)), ['360p30'])
  assert.deepEqual(dimensions(1299, 891, 540), { width: 788, height: 540 })
  assert.deepEqual(dimensions(3440, 1440, 1080), { width: 2580, height: 1080 })
  assert.deepEqual(dimensions(1080, 1920, 720), { width: 406, height: 720 })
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

test('VFR desktop capture does not false-downgrade and 30 fps hardware cap stays at 30 fps', () => {
  const vfr = new Quality(motion)
  assert.equal(repeat(vfr, 20, { ...good, fps: 20, sourceFps: 20 }), 0)
  assert.equal(repeat(vfr, 20, { ...good, fps: 35, sourceFps: 35 }), 0)
  assert.equal(repeat(vfr, 20, { ...good, fps: 5, sourceFps: undefined }), 0)
  assert.equal(vfr.index, 0)
  assert.equal(vfr.reason, 'none')

  // True encoder lag behind active source triggers downgrade.
  assert.equal(repeat(vfr, 3, { ...good, fps: 25, sourceFps: 60 }), 1)
  assert.equal(vfr.reason, 'other')
  assert.deepEqual(vfr.current, { height: 1080, fps: 60 })

  // 30 fps capped source starts on 30 fps tier and never oscillates back to 60 fps.
  const capped = new Quality(ladder(top, 'detail'), 30)
  assert.deepEqual(capped.current, { height: 1440, fps: 30 })
  assert.equal(repeat(capped, 15, { ...good, fps: 2, sourceFps: 2, available: 2e6, bitrate: 5e4 }), 0)
  assert.equal(repeat(capped, 35, { ...good, fps: 30, sourceFps: 30 }), 0)
  assert.deepEqual(capped.current, { height: 1440, fps: 30 })

  const floor = new Quality(ladder(top, 'motion', 360))
  repeat(floor, 3, { ...good, reason: 'cpu' })
  assert.equal(floor.warning, true)
  assert.equal(floor.reason, 'cpu')
})

test('GCC warmup grace ignores early hungry-only probes, honors explicit limits, and resets cleanly', () => {
  const q = new Quality(motion)
  // First 5 samples with low GCC availableOutgoingBitrate do not downgrade.
  assert.equal(repeat(q, 5, { ...good, available: 300000 }), 0)
  assert.equal(q.reason, 'none')
  assert.equal(q.index, 0)

  // Sustained hungry bandwidth after warmup triggers downgrade after 3 samples.
  assert.equal(repeat(q, 3, { ...good, available: 300000 }), 1)
  assert.equal(q.reason, 'bandwidth')
  assert.equal(q.index, 1)

  // Reset restores warmup grace for hungry-only probes.
  q.reset()
  assert.equal(repeat(q, 5, { ...good, available: 300000 }), 0)
  assert.equal(q.index, 1)

  // Explicit cpu/bandwidth reason from WebRTC is still honored immediately during warmup.
  const explicit = new Quality(motion)
  assert.equal(repeat(explicit, 3, { ...good, reason: 'cpu' }), 1)
  assert.equal(explicit.reason, 'cpu')
  assert.equal(explicit.index, 1)
})

test('one step after three bad samples, sticky floor warning, 15 uninterrupted good samples per upgrade', () => {
  const q = new Quality(motion)
  for (let i = 0; i < 10; i++) {
    assert.equal(repeat(q, 2, bad), 0)
    q.observe(good)
  }
  assert.equal(repeat(q, 3, { ...good, reason: 'cpu' }), 1)
  assert.equal(q.reason, 'cpu')
  assert.equal(repeat(q, 3, { ...good, fps: 25, sourceFps: 60 }), 1)
  assert.equal(repeat(q, 3, { ...good, available: 400000 }), 1)
  assert.equal(repeat(q, 30, bad), 2)
  assert.equal(q.warning, true)
  assert.equal(q.current.height, 360)
  assert.equal(repeat(q, 14, good), 0)
  assert.equal(q.warning, false)
  q.observe(bad)
  assert.equal(repeat(q, 14, good), 0)
  assert.equal(q.observe(good), true)
  assert.equal(q.current.height, 540)
  assert.equal(repeat(q, 30, { ...good, available: undefined }), 0)
  assert.equal(repeat(q, 30, { ...good, available: 4e6, bitrate: 3.5e6 }), 0)
  assert.equal(repeat(q, 100, good), 4)
  assert.equal(q.index, 0)
})

test('static and VFR screens recover out of 360p once bandwidth returns', () => {
  const q = new Quality(motion)
  repeat(q, 30, bad)
  assert.equal(q.current.height, 360)

  // Static desktop (sourceFps < 12) recovers after 15 good bandwidth samples.
  assert.equal(repeat(q, 15, { ...good, fps: 2, sourceFps: 2, bitrate: 1e5 }), 1)
  assert.equal(q.current.height, 540)

  // Track-generator stream with undefined sourceFps also recovers.
  assert.equal(repeat(q, 15, { ...good, fps: 5, sourceFps: undefined, bitrate: 1e5 }), 1)
  assert.equal(q.current.height, 720)

  // Borderline encoder FPS (between 72% downgrade and 80% recovery gates) holds steady without upgrading.
  assert.equal(repeat(q, 15, { ...good, fps: 22, sourceFps: 60, bitrate: 1e5 }), 0)
  assert.equal(q.current.height, 720)
})

test('static sources, missing samples and RTP counter resets', () => {
  const q = new Quality(motion)
  assert.equal(repeat(q, 10, { ...good, fps: 2, sourceFps: 2 }), 0)
  repeat(q, 2, bad)
  q.observe()
  assert.equal(repeat(q, 2, bad), 0)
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
