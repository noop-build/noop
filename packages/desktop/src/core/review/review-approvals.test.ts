import assert from 'node:assert/strict'
import test from 'node:test'
import type { AgentApproval, AgentApprovalChoice } from '@noop-build/agent-runtime-contracts' with {
  'resolution-mode': 'import',
}
import {
  classifyReviewApproval,
  emptyReviewApprovalSummary,
  isReadOnlyCommandLine,
  recordReviewApproval,
  REVIEW_APPROVAL_LOG_MAX,
  reviewApprovalChoice,
} from './review-approvals'

const command = (cmd: string): Pick<AgentApproval, 'action'> => ({
  action: { type: 'command', command: cmd, actions: [] },
})

test('isReadOnlyCommandLine allows read-only commands, including git -C and compound lines', () => {
  for (const line of [
    'git show fc3f3b0',
    'git -C personal-site show fc3f3b0',
    'git --no-pager log --oneline -5',
    'git -C a -C b diff HEAD~1 -- src/a.ts',
    'git status --short && git diff --stat',
    'cat src/a.ts | head -40',
    'rg -n "useState" src || true',
    'find . -name "*.ts" -type f',
    "sed -n '10,40p' src/a.ts",
    'cd personal-site; git blame -L 1,5 index.html',
    "bash -lc 'git merge-base HEAD main'",
    'pwd',
    'echo "a > b"',
  ]) {
    assert.equal(isReadOnlyCommandLine(line), true, line)
  }
})

test('isReadOnlyCommandLine rejects writes, substitution, unknown binaries and risky flags', () => {
  for (const line of [
    'rm -rf x',
    'echo hi > f',
    'cat a >> b',
    'git status && rm -rf x',
    'git commit -m x',
    'git -c core.pager=sh show',
    'git diff --output=patch.diff',
    'git show --ext-diff',
    'cat $(echo a)',
    'cat `which a`',
    'find . -delete',
    'find . -exec rm {} ;',
    "sed -i 's/a/b/' f",
    "sed -n 'w out' f",
    'rg --pre ./x foo',
    'curl https://example.com',
    'npm install',
    'sleep 10 &',
    'cat "unbalanced',
    '',
    "bash -lc 'git status; rm x'",
  ]) {
    assert.equal(isReadOnlyCommandLine(line), false, line)
  }
})

test('classifyReviewApproval reads shell tool calls and denies non-command actions', () => {
  assert.deepEqual(classifyReviewApproval(command('git -C personal-site show fc3f3b0')), {
    decision: 'allow',
    command: 'git -C personal-site show fc3f3b0',
    subject: 'git -C personal-site show fc3f3b0',
  })
  // Copilot / ACP: an `execute` tool call carries the command in its arguments.
  assert.equal(
    classifyReviewApproval({
      action: { type: 'toolCall', tool: { name: 'bash', displayName: 'Show commit' }, arguments: { command: 'git log -3' } },
    }).decision,
    'allow'
  )
  assert.equal(
    classifyReviewApproval({ action: { type: 'toolCall', tool: { name: 'read' }, arguments: { path: 'a.ts' } } }).decision,
    'allow'
  )
  assert.equal(
    classifyReviewApproval({ action: { type: 'toolCall', tool: { name: 'edit', displayName: 'Edit a.ts' } } }).decision,
    'deny'
  )
  assert.equal(classifyReviewApproval({ action: { type: 'fileChange', changes: [] } }).decision, 'deny')
  assert.equal(classifyReviewApproval({ action: { type: 'networkAccess', host: 'example.com' } }).decision, 'deny')
})

test('reviewApprovalChoice picks allow-once and a non-interrupting deny-once, never Noop rule choices', () => {
  const choices: AgentApprovalChoice[] = [
    { choiceId: 'noop-rule-project', label: 'Always (project)', decision: 'allow', scope: 'once', interruptsTurn: false },
    { choiceId: 'always', label: 'Always', decision: 'allow', scope: 'session', interruptsTurn: false },
    { choiceId: 'once', label: 'Allow', decision: 'allow', scope: 'once', interruptsTurn: false },
    { choiceId: 'abort', label: 'Deny and stop', decision: 'deny', scope: 'once', interruptsTurn: true },
    { choiceId: 'deny', label: 'Deny', decision: 'deny', scope: 'once', interruptsTurn: false },
  ]
  assert.equal(reviewApprovalChoice(choices, 'allow')?.choiceId, 'once')
  assert.equal(reviewApprovalChoice(choices, 'deny')?.choiceId, 'deny')
  // ACP marks every reject as interrupting; it is still the deny to use.
  assert.equal(
    reviewApprovalChoice(
      [{ choiceId: 'reject_once', label: 'Reject', decision: 'deny', scope: 'once', interruptsTurn: true }],
      'deny'
    )?.choiceId,
    'reject_once'
  )
  assert.equal(reviewApprovalChoice([], 'allow'), null)
})

test('recordReviewApproval counts decisions and keeps a bounded log', () => {
  const summary = emptyReviewApprovalSummary()
  for (let i = 0; i < REVIEW_APPROVAL_LOG_MAX + 5; i += 1) {
    recordReviewApproval(summary, { decision: i % 2 ? 'deny' : 'allow', command: null, subject: `c${i}` })
  }
  assert.equal(summary.allowed + summary.denied, REVIEW_APPROVAL_LOG_MAX + 5)
  assert.equal(summary.answered.length, REVIEW_APPROVAL_LOG_MAX)
  assert.equal(summary.answered.at(-1)?.subject, `c${REVIEW_APPROVAL_LOG_MAX + 4}`)
})
