import { test } from 'node:test'
import assert from 'node:assert/strict'
import { speakingNames, SpeakerQueue } from '../src/speakers.ts'

test('overlay lists only known transmitting teammates in roster order', () => {
  const talking = { isSpeaking: true, isMicrophoneEnabled: true }
  const peers = new Map([
    ['D', talking],
    ['B', { ...talking, isMicrophoneEnabled: false }],
    ['C', { ...talking, isSpeaking: false }],
    ['A', talking],
    ['unknown', talking],
  ])
  assert.deepEqual(speakingNames(['A', 'B', 'C', 'D'], peers), ['A', 'D'])
})

test('rapid changes coalesce and hangup always clears the overlay last', async () => {
  const rows = []
  const gate = Promise.withResolvers()
  const queue = new SpeakerQueue(async (names) => {
    rows.push(names)
    await gate.promise
  }, assert.fail)
  queue.update(['Luna'])
  queue.update(['Luna'])
  queue.update(['Sol'])
  queue.update(null)
  gate.resolve()
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(rows, [['Luna'], null])
})
