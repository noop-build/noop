import assert from 'node:assert/strict'
import test from 'node:test'
import { defaultReviewerHarness, projectRelativePath } from './review-ui-model'

test('the default reviewer is a different harness than the current chat', () => {
  assert.equal(defaultReviewerHarness('claude', ['claude', 'codex', 'cursor']), 'codex')
  assert.equal(defaultReviewerHarness('codex', ['claude', 'codex']), 'claude')
  assert.equal(defaultReviewerHarness('codex', ['codex', 'grok']), 'grok')
  assert.equal(defaultReviewerHarness('codex', ['codex']), 'codex')
})

test('finding paths are shown relative to the project root', () => {
  assert.equal(projectRelativePath('/repo/src/a.ts', '/repo'), 'src/a.ts')
  assert.equal(projectRelativePath('/repo/src/a.ts', '/repo/'), 'src/a.ts')
  assert.equal(projectRelativePath('src/a.ts', '/repo'), 'src/a.ts')
  assert.equal(projectRelativePath('./src/a.ts', '/repo'), 'src/a.ts')
  assert.equal(projectRelativePath('/elsewhere/a.ts', '/repo'), '/elsewhere/a.ts')
})
