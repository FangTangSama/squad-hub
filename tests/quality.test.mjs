import test from 'node:test'
import assert from 'node:assert/strict'
import { dimensions, ladder, Quality, readStats, sample } from '../src/quality.ts'

const top = { height: 1440, fps: 60 }
const motion = ladder(top, 'motion')
const labels = (tiers) => tiers.map((t) => t.height + 'p' + t.fps)
const good = { reason: 'none', fps: 60, available: 25e6, bitrate: 3e6 }
const bad = { ...good, reason: 'bandwidth', available: 180000 }
const repeat = (q, n, s) => Array.from({ length: n }, () => q.observe(s)).filter(Boolean).length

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
  assert.deepEqual(dimensions(1080, 1920, 720), { width: 406, height: 720 })
})

test('one step after three bad samples, sticky floor warning, 15 uninterrupted good samples per upgrade', () => {
  const q = new Quality(motion)
  for (let i = 0; i < 10; i++) {
    assert.equal(repeat(q, 2, bad), 0)
    q.observe(good)
  }
  assert.equal(repeat(q, 3, { ...good, reason: 'cpu' }), 1)
  assert.equal(q.reason, 'cpu')
  assert.equal(repeat(q, 3, { ...good, fps: 35 }), 1)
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
})
