import assert from 'node:assert/strict'
import test from 'node:test'
import { approvalCardModel } from './approval-model'
import { resolveAutoApprovalChoiceId } from './composer-model'
import type { AgentApproval } from './types'

const base = {
  approvalId: 'a1',
  threadId: 't1',
  turnId: 'turn-1',
  itemId: 'i1',
  status: 'pending',
  requestedAt: '2026-11-19T00:00:00.000Z',
} as const

const ruleChoices = [
  {
    choiceId: 'noop-rule-project',
    label: 'Always allow `pnpm test` in this project',
    decision: 'allow',
    scope: 'policy',
    interruptsTurn: false,
    amendment: { kind: 'commandPolicy', value: { prefix: ['pnpm', 'test'], scope: { kind: 'project', root: '/repo' } } },
  },
  {
    choiceId: 'noop-rule-global',
    label: 'Always allow `pnpm test` in all projects',
    decision: 'allow',
    scope: 'policy',
    interruptsTurn: false,
    amendment: { kind: 'commandPolicy', value: { prefix: ['pnpm', 'test'], scope: { kind: 'global' } } },
  },
] as const

test('approval card model shows the Codex justification and the rule offer apart from driver choices', () => {
  const approval = {
    ...base,
    reason: 'Run tests outside the sandbox to reach the registry.',
    action: { type: 'command', command: 'pnpm test --filter desktop', actions: [] },
    choices: [
      { choiceId: 'allow-once', label: 'Allow once', decision: 'allow', scope: 'once', interruptsTurn: false },
      { choiceId: 'deny', label: 'Deny', decision: 'deny', scope: 'once', interruptsTurn: false },
      ...ruleChoices,
    ],
  } as unknown as AgentApproval
  const model = approvalCardModel(approval)
  assert.equal(model.justification, 'Run tests outside the sandbox to reach the registry.')
  assert.deepEqual(model.driverChoices.map((c) => c.choiceId), ['allow-once', 'deny'])
  assert.deepEqual(model.rule, {
    prefix: 'pnpm test',
    projectChoiceId: 'noop-rule-project',
    globalChoiceId: 'noop-rule-global',
  })
  // Permission-mode auto-approval answers once; it never creates a standing rule.
  assert.equal(resolveAutoApprovalChoiceId(approval, 'full-access'), 'allow-once')
  const onlyRules = { ...approval, choices: [...ruleChoices] } as unknown as AgentApproval
  assert.equal(resolveAutoApprovalChoiceId(onlyRules, 'full-access'), null)
})

test('approval card model keeps the Claude reason and drops an ACP title that repeats the tool name', () => {
  const claude = approvalCardModel({
    ...base,
    reason: 'Command writes outside the project directory.',
    action: { type: 'toolCall', tool: { name: 'Bash' }, arguments: { command: 'rm -rf build' } },
    choices: [],
  } as unknown as AgentApproval)
  assert.equal(claude.justification, 'Command writes outside the project directory.')
  assert.equal(claude.rule, null)
  const acp = approvalCardModel({
    ...base,
    reason: 'Update file',
    action: { type: 'toolCall', tool: { name: 'edit', displayName: 'Update file' } },
    choices: [],
  } as unknown as AgentApproval)
  assert.equal(acp.justification, null)
})
