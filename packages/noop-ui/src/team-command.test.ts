import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readTeamCommand } from './team-command'

// The three command shapes a real Cursor team run produced.
const RECRUIT_HEREDOC_JSON = `noop-orch recruit --agent cursor --name Ada --task "$(cat <<'EOF'
Fix the failing git test.
Keep the change small; run the suite && report.
EOF
)" --json`
const REPLY_CHAINED = 'noop-orch reply --id msg-q1 --body "Rebased; see the log" && noop-orch team'
const DONE_HEREDOC = `noop-orch done --outcome succeeded --report "$(cat <<'EOF'
Summary: fixed it
Evidence:
none
EOF
)"`

test('a --json recruit receipt from a heredoc command is one card that replaces the row', () => {
  const output = `${JSON.stringify({
    ok: true,
    result: { name: 'Ada', team: 'team-1', state: 'ready', bot: 'bot-9', temporary: true, agent: 'cursor', next: 'Wait for Ada.' },
  })}\n`
  assert.deepEqual(readTeamCommand({ command: RECRUIT_HEREDOC_JSON, output, status: 'succeeded' }), {
    receipts: [{ kind: 'recruit', name: 'Ada', teamId: 'team-1', failed: false, lastError: null }],
    failure: null,
    single: true,
  })
  assert.deepEqual(
    readTeamCommand({
      command: RECRUIT_HEREDOC_JSON,
      output: JSON.stringify({ ok: true, result: { name: 'Ada', team: 'team-1', state: 'failed', failedStage: 'launch', lastError: 'Cursor is not signed in' } }),
      status: 'succeeded',
    })?.receipts,
    [{ kind: 'recruit', name: 'Ada', teamId: 'team-1', failed: true, lastError: 'Cursor is not signed in' }]
  )
})

test('a chained reply gives its message id and keeps the row; the team rows are not receipts', () => {
  const output = [
    'messageId=msg-r2 to=leader',
    'Next: End your turn.',
    'team=team-1 you=Ada',
    'name=Lead role=leader address=leader bot=bot-1 agent=cursor status=working',
    'name=Ada role=member address=Ada bot=bot-9 temporary=true agent=cursor status=working assignment="Fix the failing git test."',
  ].join('\n')
  assert.deepEqual(readTeamCommand({ command: REPLY_CHAINED, output, status: 'succeeded' }), {
    receipts: [{ kind: 'message', messageId: 'msg-r2' }],
    failure: null,
    single: false,
  })
  assert.equal(
    readTeamCommand({
      command: 'noop-orch reply --id msg-q1 --body "ok" && cd /repo && git status',
      output: 'messageId=msg-r3 to=leader\nNext: End your turn.\nOn branch main\n',
      status: 'succeeded',
    })?.single,
    false
  )
})

test('a done report from a heredoc is one card that replaces the row', () => {
  assert.deepEqual(
    readTeamCommand({
      command: DONE_HEREDOC,
      output: 'messageId=msg-d4 outcome=succeeded report=structured\nNext: End your turn.\n',
      status: 'succeeded',
    }),
    { receipts: [{ kind: 'message', messageId: 'msg-d4' }], failure: null, single: true }
  )
})

test('a failed team command with no receipt reports its last output line', () => {
  assert.deepEqual(
    readTeamCommand({
      command: 'noop-orch send --to ghost --body "hi there"',
      output: 'Exit code 1\nNo team member named ghost.\n',
      status: 'failed',
    }),
    { receipts: [], failure: { subcommand: 'send', reason: 'No team member named ghost.' }, single: false }
  )
})

test('commands with nothing to show give null', () => {
  for (const [command, output, status] of [
    ['git status', 'messageId=msg-1 to=leader', 'succeeded'],
    ['noop-orch send --to leader --body "hi"', '', 'running'],
    ['noop-orch team', 'team=team-1 you=Lead\nname=Ada role=member status=idle', 'succeeded'],
    ['noop-orch inbox', 'count=1\nmessageId=msg-5 from=Ada to=leader kind=message body=hi', 'succeeded'],
    ['noop-orch team', 'Not in a team.', 'failed'],
  ] as const) {
    assert.equal(readTeamCommand({ command, output, status }), null, command)
  }
})

