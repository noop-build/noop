import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { approvalRulesFilePath, listApprovalRules, removeApprovalRule } from './approval-rules'

test('Settings lists and removes Noop approval rules from <NOOP_HOME>/approval-rules.json', async () => {
  const home = await mkdtemp(path.join(tmpdir(), 'noop-home-'))
  try {
    const file = approvalRulesFilePath(home)
    assert.equal(file, path.join(home, 'approval-rules.json'))
    assert.deepEqual(await listApprovalRules(file), [])
    await writeFile(
      file,
      JSON.stringify({
        version: 1,
        rules: [
          { id: 'r1', prefix: ['pnpm', 'test'], scope: { kind: 'project', root: '/repo' }, createdAt: '2026-11-19T00:00:00.000Z' },
          { id: 'r2', prefix: ['git', 'status'], scope: { kind: 'global' }, createdAt: '2026-11-19T00:00:00.000Z' },
          { id: 'bad', prefix: 'oops', scope: { kind: 'global' } },
        ],
      })
    )
    assert.deepEqual(await listApprovalRules(file), [
      { id: 'r1', prefix: 'pnpm test', projectRoot: '/repo', createdAt: '2026-11-19T00:00:00.000Z' },
      { id: 'r2', prefix: 'git status', projectRoot: null, createdAt: '2026-11-19T00:00:00.000Z' },
    ])
    const remaining = await removeApprovalRule(file, 'r1')
    assert.deepEqual(remaining.map((rule) => rule.id), ['r2'])
    const stored = JSON.parse(await readFile(file, 'utf8'))
    assert.deepEqual(stored.rules.map((rule: { id: string }) => rule.id), ['r2', 'bad'])
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})
