import assert from 'node:assert/strict'
import test from 'node:test'
import { applyMentionPick, findMentionQuery, mentionCandidates, mentionUnavailableReason } from './team-mention-model'

test('an @ opens a mention only at the start or after whitespace', () => {
  assert.deepEqual(findMentionQuery('@', 1), { start: 0, query: '' })
  assert.deepEqual(findMentionQuery('ask @rev', 8), { start: 4, query: 'rev' })
  assert.equal(findMentionQuery('mail me@example.com', 19), null)
  // A space stays in the query: bot names have spaces. The list closes once no name matches.
  assert.deepEqual(findMentionQuery('@UI Pol', 7), { start: 0, query: 'UI Pol' })
  assert.equal(findMentionQuery('@rev\ndone', 9), null)
  // Caret inside the token: only the text before the caret counts.
  assert.deepEqual(findMentionQuery('@review', 3), { start: 0, query: 're' })
})

test('candidates: leader first, then live members, then unavailable ones; name filter, no repeats', () => {
  const parties = [
    { name: 'impl', role: 'member' as const, status: 'working' },
    { name: 'gone', role: 'member' as const, status: 'stopped' },
    { name: 'lead', role: 'leader' as const, status: 'idle' },
    { name: 'broke', role: 'member' as const, status: 'failed', lastError: 'Codex is not signed in\nRun codex login.' },
    { name: 'reviewer', role: 'member' as const, status: 'idle' },
  ]
  assert.deepEqual(
    mentionCandidates(parties, '', []).map((p) => p.name),
    ['lead', 'impl', 'reviewer', 'gone', 'broke']
  )
  assert.deepEqual(mentionCandidates(parties, 'RE', []).map((p) => p.name), ['reviewer'])
  assert.deepEqual(mentionCandidates(parties, '', ['impl', 'gone']).map((p) => p.name), ['lead', 'reviewer', 'broke'])
  assert.deepEqual(
    parties.map(mentionUnavailableReason),
    [null, 'stopped', null, 'failed: Codex is not signed in', null]
  )
  assert.equal(mentionUnavailableReason({ name: 'x', role: 'member', status: 'failed', lastError: null }), 'failed')
})

test('a pick removes the @token from the text and appends the mention', () => {
  const text = 'please @rev check this'
  const mention = findMentionQuery(text, 11)!
  assert.deepEqual(applyMentionPick(text, mention, 'reviewer', ['impl']), {
    text: 'please check this',
    caret: 7,
    mentions: ['impl', 'reviewer'],
  })
})
