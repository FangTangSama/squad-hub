import test from 'node:test'
import assert from 'node:assert/strict'
import { mediaKeys, mediaCacheFolder } from '../src/mediaKeys.ts'

test('attachment and poster keys separate accounts, origins, full paths and timestamps', async () => {
  const original = [
    'https://hub.invalid',
    'Orion',
    '/dm-' + 'a'.repeat(80) + '/messages/1',
    1234,
    mediaCacheFolder({ name: 'group', direct: 'Luna' }),
    { name: 'image.png', size: 128, mime: 'image/png' },
  ]
  const first = await mediaKeys(...original)
  assert.deepEqual(await mediaKeys(...original), first)
  for (const [index, value] of [
    [0, 'https://hub.invalid:9443'],
    [1, 'Sol'],
    [2, original[2] + '0'],
    [3, 5678],
  ]) {
    const copy = [...original]
    copy[index] = value
    const other = await mediaKeys(...copy)
    assert.notEqual(other.media, first.media)
    assert.notEqual(other.poster, first.poster)
  }
})

test('unicode cache segments fit Windows limits and contain no path traversal', async () => {
  const folder = mediaCacheFolder({ name: '🎮'.repeat(64) })
  const { media, poster } = await mediaKeys(
    'https://hub.invalid',
    'Orion',
    '/general/messages/2',
    42,
    folder,
    { name: '../'.repeat(30) + '🎮'.repeat(35) + '.png', size: 128, mime: 'image/png' },
  )
  for (const key of [media, poster]) {
    assert.equal(key.split('/').length, 2)
    for (const segment of key.split('/')) {
      assert.ok(Array.from(segment).length <= 96)
      assert.ok(Buffer.byteLength(segment) <= 160)
      assert.ok(!segment.includes('..'))
      assert.doesNotThrow(() => encodeURIComponent(segment))
    }
  }
})
