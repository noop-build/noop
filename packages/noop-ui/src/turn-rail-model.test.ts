import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  previewParagraphs,
  readTurnBookmarks,
  tickWidth,
  toggleTurnBookmark,
  turnPreview,
} from './turn-rail-model'
import type { AgentTurn } from './types'

test('ticks shrink with distance from the pointed one', () => {
  assert.deepEqual([0, 1, 2, 3, 4, 5].map((i) => tickWidth(i, 0)), [26, 21, 14, 10, 6, 6])
  assert.equal(tickWidth(3, null), 6)
})

test('a preview keeps bold and drops the rest of the markdown', () => {
  assert.deepEqual(
    previewParagraphs('```sh\nls\n```\n\n**Play** [the video](https://x.test)\n\n- uses `Remotion`\n\nthird'),
    [
      [{ text: 'Play', bold: true }, { text: ' the video', bold: false }],
      [{ text: 'uses Remotion', bold: false }],
    ]
  )
})

test('a turn previews its prompt and its final answer, not its commentary', () => {
  const turn = {
    turnId: 't1',
    status: 'completed',
    items: [
      { type: 'userMessage', itemId: 'u', content: [{ type: 'text', text: 'Fix\nthe rail' }] },
      { type: 'agentMessage', itemId: 'a', text: 'Done.' },
      { type: 'agentMessage', itemId: 'c', phase: 'commentary', text: 'Looking.' },
    ],
  } as unknown as AgentTurn
  assert.deepEqual(turnPreview(turn), {
    title: 'Fix the rail',
    paragraphs: [[{ text: 'Done.', bold: false }]],
  })
})

test('bookmarks toggle per thread', () => {
  const data = new Map<string, string>()
  const storage = {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
  }
  assert.deepEqual(toggleTurnBookmark(storage, 'a', 't1'), ['t1'])
  assert.deepEqual(readTurnBookmarks(storage, 'b'), [])
  assert.deepEqual(readTurnBookmarks(storage, 'a'), ['t1'])
  assert.deepEqual(toggleTurnBookmark(storage, 'a', 't1'), [])
})
