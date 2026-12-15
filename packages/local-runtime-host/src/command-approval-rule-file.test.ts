import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { findMatchingCommandRule } from '@noop-build/agent-runtime-contracts'
import { createCommandApprovalRuleFile } from './command-approval-rule-file.ts'

test('approval rules persist to the Noop rules file and refuse banned prefixes', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'noop-approval-rules-'))
  try {
    const file = path.join(dir, 'approval-rules.json')
    const store = createCommandApprovalRuleFile(file)
    assert.deepEqual(store.list(), [])
    store.add({ prefix: ['pnpm', 'test'], scope: { kind: 'project', root: '/repo' } })
    assert.throws(() => store.add({ prefix: ['bash'], scope: { kind: 'global' } }), /too broad/)
    const stored = JSON.parse(await readFile(file, 'utf8'))
    assert.equal(stored.version, 1)
    assert.deepEqual(stored.rules[0].prefix, ['pnpm', 'test'])
    const reopened = createCommandApprovalRuleFile(file)
    assert.ok(findMatchingCommandRule(reopened.list(), 'pnpm test --watch=false', '/repo'))
    assert.equal(findMatchingCommandRule(reopened.list(), 'pnpm testx', '/repo'), null)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
