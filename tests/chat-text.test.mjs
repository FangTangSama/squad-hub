import test from 'node:test'
import assert from 'node:assert/strict'
import { fragments, mentionQuery, messageParts } from '../src/chatText.ts'

test('chat links preserve the original text, query, balanced parentheses and Chinese punctuation', () => {
  const text = '看看https://example.org/a_(b)?a=1&b=2。再看 (http://127.0.0.1:17460/a).\nwww.example.org，行'
  const parts = fragments(text)
  assert.equal(parts.map((p) => p.text).join(''), text)
  assert.deepEqual(
    parts.filter((p) => p.href).map((p) => p.href),
    ['https://example.org/a_(b)?a=1&b=2', 'http://127.0.0.1:17460/a', 'https://www.example.org/'],
  )
})

test('non-web schemes, credentials, mail addresses and malformed URLs stay plain', () => {
  for (const text of [
    'javascript:alert(1)',
    'file:///test',
    'data:image/svg+xml,x',
    'https://',
    'https://user@evil.invalid',
    'a@www.example.org',
    '<b>HTML</b>',
  ])
    assert.deepEqual(fragments(text), [{ text }])
})

test('member selection respects the caret, spaces, Unicode and addresses', () => {
  const names = ['North', 'West Wind', '小西']
  assert.deepEqual(mentionQuery('🎮 @WE 余文', 6, names), { start: 3, choices: ['West Wind'] })
  assert.deepEqual(mentionQuery('你好，@', 4, names), { start: 3, choices: names })
  for (const s of ['mail@', 'https://t.test/@', '@@', '@North '])
    assert.equal(mentionQuery(s, s.length, names), undefined)
})

test('render only server-approved mentions and preserve links and duplicate names', () => {
  const text = '🎮 @小西，@小西 https://example.org'
  const parts = messageParts(text, [{ pos: 2, user: '小西' }])
  assert.equal(parts.map((p) => p.text).join(''), text)
  assert.deepEqual(
    parts.filter((p) => p.mention),
    [{ text: '@小西', mention: '小西' }],
  )
  assert.equal(parts.at(-1).href, 'https://example.org/')
})
