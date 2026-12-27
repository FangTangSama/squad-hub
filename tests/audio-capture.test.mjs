import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'

// Exercise the actual capture lifecycle without opening a microphone or WASAPI.
const js = ts.transpileModule(readFileSync('src/audio.ts', 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText

function fixture() {
  const init = Promise.withResolvers()
  const sent = Promise.withResolvers()
  const stops = []
  let tracks = 0, contexts = 0
  const ipc = {
    isTauri: () => false,
    Channel: class {},
    invoke(command, args) {
      if (command === 'start_audio') {
        sent.resolve(args.stream)
        return init.promise
      }
      assert.equal(command, 'stop_audio')
      stops.push(args.id)
      return Promise.resolve()
    },
  }
  const exports = {}
  runInNewContext(js, {
    exports, require: name => name.includes('tauri') ? ipc : { default: 'pcm.js' },
    clearTimeout, window: { setTimeout },
    AudioWorkletNode: class { connect() {} },
    AudioContext: class {
      audioWorklet = { addModule() {} }
      async resume() {}
      async close() { contexts++ }
      createMediaStreamDestination() {
        return { stream: { getAudioTracks: () => [{ stop() { tracks++ } }] } }
      }
    },
  })
  const controller = new AbortController()
  const pending = exports.gameTrack(42, () => assert.fail(), controller.signal)
  return { pending, controller, sent: sent.promise, init, stops, counts: () => [tracks, contexts] }
}

test('cancel pending audio immediately and stop only its late native handle', async () => {
  const f = fixture()
  await f.sent
  f.controller.abort()
  await assert.rejects(f.pending, { name: 'AbortError' })
  assert.deepEqual(f.counts(), [1, 1])
  assert.deepEqual(f.stops, [])
  f.init.resolve(17)
  await new Promise(setImmediate)
  assert.deepEqual(f.stops, [17])
})

test('normal stop releases track, context and native capture exactly once', async () => {
  const f = fixture()
  const channel = await f.sent
  f.init.resolve(33)
  channel.onmessage(new Uint8Array([1]).buffer)
  const capture = await f.pending
  capture.stop()
  f.controller.abort()
  capture.stop()
  await new Promise(setImmediate)
  assert.deepEqual(f.counts(), [1, 1])
  assert.deepEqual(f.stops, [33])
})
