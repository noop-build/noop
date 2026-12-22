import assert from 'node:assert/strict'
import test from 'node:test'
import { canonicalModelId, parseCanonicalModelId } from './ids.ts'

test('canonical ids keep a slash-containing native model intact', () => {
  const id = canonicalModelId('opencode', 'sub2api', 'sub2api/gpt-6-luna')
  assert.equal(id, 'opencode/sub2api/sub2api/gpt-6-luna')
  assert.deepEqual(parseCanonicalModelId(id), {
    harness: 'opencode',
    provider: 'sub2api',
    model: 'sub2api/gpt-6-luna',
  })
  assert.deepEqual(parseCanonicalModelId('cursor/cursor/auto-smart[optimize_for=cost]'), {
    harness: 'cursor',
    provider: 'cursor',
    model: 'auto-smart[optimize_for=cost]',
  })
})

test('canonical ids reject malformed parts', () => {
  assert.throws(() => canonicalModelId('a/b', 'p', 'm'))
  assert.throws(() => canonicalModelId('a', '', 'm'))
  assert.throws(() => canonicalModelId('a', 'p', ''))
  for (const bad of ['', 'codex', 'codex/openai', 'codex/openai/', '/openai/m', 'codex//m']) {
    assert.equal(parseCanonicalModelId(bad), null, bad)
  }
})
