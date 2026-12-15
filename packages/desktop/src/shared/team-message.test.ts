import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseTeamMessages, quietReplyIndex } from '@noop-build/unified-chat-ui/team-message'
import { formatTeamBatch } from '../core/orchestration-prompts'
import { teamMessageBatchCount } from './team-message'

// Main writes team-message batches; the UI package parses them. These tests run
// main's formatTeamBatch through the package's parser.

test('delivered messages become an ordered conversation with the original bodies', () => {
  const batch = formatTeamBatch({
    you: 'leader',
    roster: [{ name: 'Noop', role: 'leader', agentId: 'codex', status: 'working', temporary: false }],
    messages: [
      { messageId: 'msg-1', from: 'user', to: 'team', mentions: ['reviewer'], kind: 'message', body: 'Check the diff.', replyTo: null },
      { messageId: 'msg-2', from: 'reviewer', to: 'leader', mentions: [], kind: 'done', body: 'Tests passed.\n\nSee the report.', notes: ['All checks passed.'], replyTo: 'msg-1' },
    ],
  })
  assert.equal(teamMessageBatchCount(batch), 2)
  assert.deepEqual(parseTeamMessages(batch), [
    { id: 'msg-1', sender: 'You', recipient: 'reviewer', kind: 'message', body: 'Check the diff.' },
    { id: 'msg-2', sender: 'reviewer', recipient: 'Noop', kind: 'done', body: 'Tests passed.\n\nSee the report.\nAll checks passed.' },
  ])
  assert.equal(parseTeamMessages('Why did I get this?\n' + batch), null)
})

test('a quiet reply is hidden only after a turn of team messages alone', () => {
  const batch = formatTeamBatch({
    you: 'leader',
    roster: [{ name: 'Noop', role: 'leader', agentId: 'codex', status: 'working', temporary: false }],
    messages: [{ messageId: 'msg-1', from: 'reviewer', to: 'leader', mentions: [], kind: 'message', body: 'FYI: rebased.', replyTo: null }],
  })
  const user = (text: string) => ({ type: 'userMessage', content: [{ type: 'text', text }] })
  const agent = (text: string) => ({ type: 'agentMessage', text })
  const tool = { type: 'commandExecution' }

  assert.equal(quietReplyIndex([user(batch), agent('Reading it.'), tool, agent('NO_REPLY')]), 3)
  assert.equal(quietReplyIndex([user(batch), agent('NO_REPLY'), tool]), 1)
  assert.equal(quietReplyIndex([user(batch), agent('NO_REPLY then more')]), -1)
  assert.equal(quietReplyIndex([user(batch), agent('NO_REPLY'), agent('Actually, one note.')]), -1)
  assert.equal(quietReplyIndex([user('What is the status?'), agent('NO_REPLY')]), -1)
  assert.equal(quietReplyIndex([user(batch), user('Answer me.'), agent('NO_REPLY')]), -1)
})
