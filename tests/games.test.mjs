import test from 'node:test'
import assert from 'node:assert/strict'
import { parseGames, defaultGames } from '../src/games.ts'

test('game list handles spaces, Chinese separators and case-insensitive duplicates', () => {
  assert.deepEqual(parseGames(defaultGames.join('\n')), defaultGames)
  assert.deepEqual(parseGames('One.exe, TWO.exe，two.EXE\n 客户端 Beta.exe'), [
    'One.exe',
    'two.EXE',
    '客户端 Beta.exe',
  ])
  for (const bad of [
    '',
    '*.exe',
    'x.dll',
    'C:\\Game.exe',
    '/game.exe',
    '?Game.exe',
    'a\x00.exe',
    '长'.repeat(100) + '.exe',
  ])
    assert.throws(() => parseGames(bad))
})
