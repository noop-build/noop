import assert from 'node:assert/strict'
import { test } from 'node:test'
import { isQuietReply, teamBodyMarkdown } from './team-message'

test('only a whole message of exactly NO_REPLY is quiet', () => {
  assert.equal(isQuietReply('NO_REPLY'), true)
  assert.equal(isQuietReply('  NO_REPLY\n'), true)
  assert.equal(isQuietReply('NO_REPLY, nothing to add.'), false)
  assert.equal(isQuietReply('Done. NO_REPLY'), false)
  assert.equal(isQuietReply('`NO_REPLY`'), false)
  assert.equal(isQuietReply('**NO_REPLY**'), false)
  assert.equal(isQuietReply('no_reply'), false)
})

test('a report keeps its line breaks as markdown, and code fences stay untouched', () => {
  assert.equal(
    teamBodyMarkdown('Outcome: succeeded\nStatus: done\nFiles changed:\n- a.ts\n- b.ts\nRisks:\nnone\n\n```\nx\ny\n```'),
    'Outcome: succeeded  \nStatus: done  \nFiles changed:\n- a.ts\n- b.ts\n\nRisks:  \nnone\n\n```\nx\ny\n```'
  )
})
