import { test } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { chromium } from 'playwright-core'

test('local voice & share volume survive replacement without crossing identities', async (t) => {
  const { outputFiles } = await build({
    bundle: true,
    write: false,
    define: { 'process.env.NODE_ENV': '"production"' },
    stdin: {
      resolveDir: process.cwd(),
      contents: `import {Voice} from './src/room'
    import {Track,RoomEvent} from 'livekit-client'
    window.sdk={Voice,Track,RoomEvent}`,
    },
    plugins: [
      {
        name: 'no-capture',
        setup(b) {
          b.onResolve({ filter: /\?url/ }, () => ({ path: 'unused', namespace: 'mock' }))
          b.onLoad({ filter: /.*/, namespace: 'mock' }, () => ({ contents: 'export default ""' }))
        },
      },
    ],
  })
  const browser = await chromium.launch({
    channel: 'chrome',
    args: ['--mute-audio', '--disable-background-networking'],
  })
  t.after(() => browser.close())
  const p = await browser.newPage()
  await p.route('**/*', (r) => r.fulfill({ contentType: 'text/html', body: '<body></body>' }))
  await p.goto('http://127.0.0.1:17492/')
  await p.addScriptTag({ content: outputFiles[0].text })
  const result = await p.evaluate(() => {
    const { Voice, Track, RoomEvent } = window.sdk
    const make = (user = 'Sol', base = 'local') =>
      new Voice(
        () => {},
        () => {},
        new Map(),
        { base },
        user,
      )
    const v = make()
    v.watching = 'Orion'
    const add = (identity, screen, sid) => {
      const peers = v.room.remoteParticipants
      if (!peers.has(identity)) peers.set(identity, { identity, audioTrackPublications: new Map() })
      const peer = peers.get(identity),
        el = new Audio()
      const pub = {
        source: screen ? Track.Source.ScreenShareAudio : Track.Source.Microphone,
        trackSid: sid,
        setSubscribed() {},
      }
      peer.audioTrackPublications.set(sid, pub)
      v.room.emit(RoomEvent.TrackSubscribed, { kind: Track.Kind.Audio, attach: () => el }, pub, peer)
      return el
    }
    const voice = add('Orion', false, 'a'),
      game = add('Orion', true, 'b'),
      other = add('Luna', false, 'c')
    v.setLevel('Orion', false, 0.43)
    v.setLevel('Orion', true, 0.27)
    v.setLevel('Orion', true, 1, true)
    const replacement = add('Orion', true, 'd')
    const restored = make()
    return [
      [voice, game, other, replacement].map((e) => [e.volume, e.muted]),
      restored.level('Orion'),
      restored.level('Orion', true),
      restored.locallyMuted('Orion', true),
      make('Luna').level('Orion'),
      make('Sol', 'other').locallyMuted('Orion', true),
    ]
  })
  assert.deepEqual(result, [
    [
      [0.43, false],
      [0.27, true],
      [1, false],
      [0.27, true],
    ],
    0.43,
    0.27,
    true,
    1,
    false,
  ])
})
