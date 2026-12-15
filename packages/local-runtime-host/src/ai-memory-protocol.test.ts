import assert from 'node:assert/strict'
import test from 'node:test'
import { validateMethodParams } from '@noop-build/agent-protocol'

// A bot's ai-memory env travels thread/start (Agent Protocol) -> session.start
// (Runtime Protocol, ExecutionProfile) to the driver.
test('thread/start accepts aiMemoryEnv, and only with all three variables', () => {
  const aiMemoryEnv = {
    AI_MEMORY_WORKSPACE: 'bot-reviewer',
    AI_MEMORY_PROJECT: 'reviewer',
    AI_MEMORY_HOME: '/Users/me/.noop/ai-memory/brief-home',
  }
  assert.deepEqual(
    validateMethodParams('thread/start', { projectId: 'p1', aiMemoryEnv, idempotencyKey: 'k1' }),
    { ok: true }
  )
  const { AI_MEMORY_HOME: _home, ...partial } = aiMemoryEnv
  assert.equal(validateMethodParams('thread/start', { projectId: 'p1', aiMemoryEnv: partial, idempotencyKey: 'k1' }).ok, false)
})
