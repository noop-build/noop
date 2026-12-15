import assert from 'node:assert/strict'
import test from 'node:test'
import { validateMethodParams } from '@noop-build/agent-protocol'
import { validateRuntimeProtocolMethodParams } from '@noop-build/runtime-protocol'
import { DRIVER_CONTRACT_VERSION, EXECUTION_PROFILE_VERSION } from '@noop-build/agent-runtime-contracts'

// A bot's ai-memory env travels thread/start (Agent Protocol) -> session.start
// (Runtime Protocol, ExecutionProfile) to the driver.
test('thread/start and the session.start execution profile accept aiMemoryEnv, and only with all three variables', () => {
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
  const executionProfile = {
    profileVersion: EXECUTION_PROFILE_VERSION,
    driver: { driverId: 'codex', requiredContractVersion: DRIVER_CONTRACT_VERSION, configRef: 'codex-account:a' },
    workspaceRef: 'workspace:p1',
    approvalPolicy: { policyRef: 'default' },
    toolGrants: [],
    mcpServerRefs: [],
    credentialRefs: [],
    aiMemoryEnv,
  }
  assert.deepEqual(
    validateRuntimeProtocolMethodParams('command/dispatch', {
      runtimeId: 'r1',
      generation: 1,
      commandId: 'c1',
      commandSequence: 1,
      requiredCapability: 'session.start',
      command: { kind: 'session.start', sessionId: 's1', executionProfile },
    }),
    { ok: true }
  )
})
