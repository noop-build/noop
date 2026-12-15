import assert from 'node:assert/strict'
import test from 'node:test'
import type { AgentApprovalChoice } from './canonical-model.js'
import {
  COMMAND_RULE_CHOICE_GLOBAL,
  COMMAND_RULE_CHOICE_PROJECT,
  addCommandApprovalRule,
  commandFromApprovalAction,
  commandMatchesPrefix,
  commandRuleChoices,
  commandRuleFromChoice,
  deriveCommandPrefixProposal,
  driverAllowOnceChoice,
  findMatchingCommandRule,
  parseCommandApprovalRulesFile,
  removeCommandApprovalRule,
  validateCommandPrefix,
} from './command-approval-rules.js'

test('derives a subcommand prefix for multi-command tools and a bare name otherwise', () => {
  assert.deepEqual(deriveCommandPrefixProposal('pnpm test --filter x'), ['pnpm', 'test'])
  assert.deepEqual(deriveCommandPrefixProposal('git status --short'), ['git', 'status'])
  assert.deepEqual(deriveCommandPrefixProposal('ls -la src'), ['ls'])
  assert.deepEqual(deriveCommandPrefixProposal("/bin/zsh -lc 'git diff HEAD'"), ['git', 'diff'])
  // `pnpm --filter x test`: only bare `pnpm` is derivable, which is banned.
  assert.equal(deriveCommandPrefixProposal('pnpm --filter x test'), null)
  assert.equal(deriveCommandPrefixProposal('python3 -c "print(1)"'), null)
  assert.equal(deriveCommandPrefixProposal('git status && rm -rf /'), null)
})

test('prefers a valid native proposal and ignores a banned one', () => {
  assert.deepEqual(
    deriveCommandPrefixProposal('cargo test -p foo', ['cargo', 'test', '-p']),
    ['cargo', 'test', '-p']
  )
  assert.deepEqual(deriveCommandPrefixProposal('git log -1', ['git']), ['git', 'log'])
})

test('refuses banned and over-broad prefixes', () => {
  for (const prefix of [
    ['python'], ['python3'], ['bash'], ['sh'], ['zsh'], ['node'], ['bun'], ['deno'],
    ['ruby'], ['perl'], ['env'], ['sudo'], ['xargs'], ['eval'], ['exec'], ['npx'],
    ['pnpm', 'dlx'], ['uvx'], ['pwsh'], ['powershell'], ['cmd'], ['osascript'],
    ['git'], ['pnpm'], ['npm'], ['sudo', 'rm'], ['npx', 'tsc'], ['/usr/bin/env', 'node'],
    ['bash', '-lc'], ['npm', 'run'],
  ]) {
    assert.equal(validateCommandPrefix(prefix).ok, false, prefix.join(' '))
  }
  assert.equal(validateCommandPrefix(['pnpm', 'test']).ok, true)
  assert.equal(validateCommandPrefix(['git', 'status']).ok, true)
})

test('refuses prefixes with shell metacharacters', () => {
  for (const token of ['a;b', 'a&&b', 'a|b', '`id`', '$(id)', 'a>b']) {
    assert.equal(validateCommandPrefix(['git', token]).ok, false, token)
  }
  assert.throws(
    () =>
      addCommandApprovalRule(
        { version: 1, rules: [] },
        { id: 'r', prefix: ['git', 'status;'], scope: { kind: 'global' }, createdAt: '' }
      ),
    /shell control/
  )
  assert.throws(
    () =>
      addCommandApprovalRule(
        { version: 1, rules: [] },
        { id: 'r', prefix: ['python3'], scope: { kind: 'global' }, createdAt: '' }
      ),
    /too broad/
  )
})

test('matches on exact token prefixes only', () => {
  const prefix = ['git', 'status']
  assert.equal(commandMatchesPrefix('git status', prefix), true)
  assert.equal(commandMatchesPrefix('git status --short', prefix), true)
  assert.equal(commandMatchesPrefix("bash -lc 'git status'", prefix), true)
  assert.equal(commandMatchesPrefix('git statusx', prefix), false)
  assert.equal(commandMatchesPrefix('git status; rm -rf /', prefix), false)
  assert.equal(commandMatchesPrefix('git status && rm -rf /', prefix), false)
  assert.equal(commandMatchesPrefix('git status | sh', prefix), false)
  assert.equal(commandMatchesPrefix('git status $(rm -rf /)', prefix), false)
  assert.equal(commandMatchesPrefix('git status "`rm -rf /`"', prefix), false)
  assert.equal(commandMatchesPrefix('git', prefix), false)
  assert.equal(commandMatchesPrefix('echo git status', prefix), false)
})

test('persists, scopes, matches and removes rules', () => {
  let file = parseCommandApprovalRulesFile(undefined)
  const added = addCommandApprovalRule(file, {
    id: 'rule-1',
    prefix: ['pnpm', 'test'],
    scope: { kind: 'project', root: '/repo/a/' },
    createdAt: '2026-11-19T00:00:00.000Z',
  })
  file = added.file
  file = addCommandApprovalRule(file, {
    id: 'rule-2',
    prefix: ['git', 'status'],
    scope: { kind: 'global' },
    createdAt: '2026-11-19T00:00:00.000Z',
  }).file
  // Duplicate prefix+scope is idempotent.
  assert.equal(
    addCommandApprovalRule(file, {
      id: 'rule-3',
      prefix: ['pnpm', 'test'],
      scope: { kind: 'project', root: '/repo/a' },
      createdAt: '',
    }).rule.id,
    'rule-1'
  )
  const reloaded = parseCommandApprovalRulesFile(JSON.parse(JSON.stringify(file)))
  assert.deepEqual(reloaded, file)
  assert.equal(findMatchingCommandRule(reloaded.rules, 'pnpm test -- foo', '/repo/a')?.id, 'rule-1')
  assert.equal(findMatchingCommandRule(reloaded.rules, 'pnpm test', '/repo/b'), null)
  assert.equal(findMatchingCommandRule(reloaded.rules, 'git status', '/repo/b')?.id, 'rule-2')
  assert.equal(findMatchingCommandRule(reloaded.rules, 'git statusx', '/repo/b'), null)
  const removed = removeCommandApprovalRule(reloaded, 'rule-2')
  assert.equal(findMatchingCommandRule(removed.rules, 'git status', '/repo/b'), null)
})

test('parsing drops banned or malformed stored rules', () => {
  const file = parseCommandApprovalRulesFile({
    version: 1,
    rules: [
      { id: 'a', prefix: ['bash'], scope: { kind: 'global' } },
      { id: 'b', prefix: ['git', 'log'], scope: { kind: 'project' } },
      { id: 'c', prefix: ['git', 'log'], scope: { kind: 'global' } },
    ],
  })
  assert.deepEqual(file.rules.map((rule) => rule.id), ['c'])
})

test('reads shell commands from command and shell-tool approvals', () => {
  assert.equal(
    commandFromApprovalAction({ type: 'command', command: 'ls', actions: [] }),
    'ls'
  )
  assert.equal(
    commandFromApprovalAction({
      type: 'toolCall',
      tool: { name: 'Bash' },
      arguments: { command: 'pnpm test' },
    }),
    'pnpm test'
  )
  assert.equal(
    commandFromApprovalAction({ type: 'toolCall', tool: { name: 'Edit' }, arguments: {} }),
    null
  )
})

test('builds rule choices that round-trip and finds the driver allow-once choice', () => {
  const driverChoices: AgentApprovalChoice[] = [
    { choiceId: 'allow-once', label: 'Allow once', decision: 'allow', scope: 'once', interruptsTurn: false },
    { choiceId: 'deny', label: 'Deny', decision: 'deny', scope: 'once', interruptsTurn: false },
  ]
  const choices = commandRuleChoices({
    action: { type: 'command', command: 'pnpm test', actions: [] },
    workspaceRoot: '/repo',
  })
  assert.deepEqual(choices.map((c) => c.choiceId), [COMMAND_RULE_CHOICE_PROJECT, COMMAND_RULE_CHOICE_GLOBAL])
  assert.equal(choices[0]!.label, 'Always allow `pnpm test` in this project')
  assert.deepEqual(commandRuleFromChoice(choices[0]!), {
    prefix: ['pnpm', 'test'],
    scope: { kind: 'project', root: '/repo' },
  })
  assert.equal(commandRuleFromChoice(driverChoices[0]!), null)
  assert.equal(driverAllowOnceChoice([...driverChoices, ...choices])?.choiceId, 'allow-once')
  assert.deepEqual(
    commandRuleChoices({ action: { type: 'command', command: 'python3 x.py', actions: [] }, suppress: true }),
    []
  )
  assert.deepEqual(
    commandRuleChoices({ action: { type: 'command', command: 'sudo rm -rf /', actions: [] } }),
    []
  )
})
