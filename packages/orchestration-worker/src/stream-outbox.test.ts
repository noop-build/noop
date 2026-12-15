import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import {
  DRIVER_CONTRACT_VERSION,
  EXECUTION_PROFILE_VERSION,
  type AgentDriver,
} from '@noop-build/agent-runtime-contracts'
import { createOrchestrationWorker } from './index.js'
import { openSQLiteRuntimeStore } from './runtime-store.js'

test('streaming waits for acknowledgement and reports a broken stream as failed', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'noop-stream-'))
  const opened = await openSQLiteRuntimeStore({
    databasePath: path.join(directory, 'worker.sqlite'),
    runtimeId: 'runtime-test', generation: 1, bootId: 'boot-test',
    maxUnacknowledgedEvents: 8,
  })
  let finish!: () => void
  const finished = new Promise<void>(resolve => { finish = resolve })
  const driver: AgentDriver = {
    descriptor: () => ({
      driverId: 'codex', contractVersion: DRIVER_CONTRACT_VERSION,
      nativeSchemaVersion: 'test', supportedExecutionProfileVersions: [EXECUTION_PROFILE_VERSION],
      capabilities: ['sessions', 'turns'], supportedInputParts: ['text'],
      supportedEventTypes: ['item.delta', 'turn.completed'], requiredArtifacts: [],
    }),
    async initialize() {
      return { capabilities: { sessions: true, turns: true, interrupts: false, steer: false, serverRequests: false }, driverGeneration: 1 }
    },
    async startSession(input) { return { ...input, nativeSessionId: input.sessionId } },
    async resumeSession(input) { return input },
    async dispatch(input) { return { accepted: true, commandId: input.commandId } },
    async *events() {
      for (let index = 0; index < 160; index++) {
        yield { sessionId: 'stream', cursor: String(index), events: [{
          eventId: `delta-${index}`, sessionId: 'stream', turnId: 'turn-stream',
          cursor: String(index), driverGeneration: 1, nativeSchemaVersion: 'test',
          payload: { type: 'item.delta' as const, itemId: 'response', delta: { type: 'messageText' as const, text: 'chunk' } },
        }] }
      }
      yield { sessionId: 'stream', cursor: '160', events: [{
        eventId: 'terminal', sessionId: 'stream', turnId: 'turn-stream', cursor: '160',
        driverGeneration: 1, nativeSchemaVersion: 'test',
        payload: { type: 'turn.completed' as const, turn: { turnId: 'turn-stream', status: 'completed' as const, itemsView: 'full' as const, items: [] } },
      }] }
      yield { sessionId: 'stream', cursor: '161', events: [{
        eventId: 'broken-start', sessionId: 'stream', turnId: 'turn-broken', cursor: '161',
        driverGeneration: 1, nativeSchemaVersion: 'test',
        payload: { type: 'turn.started' as const, turn: { turnId: 'turn-broken', status: 'inProgress' as const, itemsView: 'full' as const, items: [] } },
      }] }
      throw new Error('Native event stream disconnected')
    },
    async respond() {}, async interrupt() {}, async shutdown() {},
  }
  let maximumDepth = 0
  let terminalSeen = false
  let failureSeen = false
  const worker = createOrchestrationWorker({
    driver, runtimeId: 'runtime-test', runtimeGeneration: 1,
    workspaceResolver: () => directory, runtimeStore: opened.store,
    driverId: 'codex', driverContractVersion: DRIVER_CONTRACT_VERSION,
    onEventsReady: async () => {
      await delay(2)
      const snapshot = await opened.store.snapshot()
      maximumDepth = Math.max(maximumDepth, snapshot.outbox.length)
      terminalSeen ||= snapshot.outbox.some(event => event.agentEvent.event.type === 'turn.completed' && event.agentEvent.event.turn.status === 'completed')
      failureSeen ||= snapshot.outbox.some(event => event.agentEvent.event.type === 'turn.completed' && event.agentEvent.event.turn.status === 'failed' && event.agentEvent.event.turn.error?.message === 'Native event stream disconnected')
      await opened.store.acknowledge(snapshot.nextSequence - 1)
      if (failureSeen) finish()
    },
  })
  try {
    const accepted = await worker.dispatch({ commandId: 'initialize', command: {
      kind: 'runtime.initialize', clientInfo: { name: 'test', title: 'Test', version: '1' },
      capabilities: { methods: [], eventSchemaVersions: [], inputPartKinds: [], notificationMethods: null, experimentalCapabilities: [] },
    } })
    assert.equal(accepted.accepted, true)
    await Promise.race([finished, delay(10_000, undefined, { ref: false }).then(() => { throw new Error('Stream did not complete') })])
    const snapshot = await opened.store.snapshot()
    assert.ok(maximumDepth <= 8)
    assert.equal(snapshot.outbox.length, 0)
    assert.ok(snapshot.nextSequence >= 162)
    assert.equal(terminalSeen, true)
    assert.equal(failureSeen, true)
  } finally {
    await worker.shutdown('test-finished')
    await opened.close()
    await rm(directory, { recursive: true, force: true })
  }
})

test('reopening the store keeps session bindings and graph nodes and starts per-process state empty', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'noop-restart-'))
  const databasePath = path.join(directory, 'worker.sqlite')
  const open = (bootId: string) => openSQLiteRuntimeStore({ databasePath, runtimeId: 'runtime-test', generation: 1, bootId })
  const profile = {
    profileVersion: EXECUTION_PROFILE_VERSION,
    driver: { driverId: 'codex', requiredContractVersion: DRIVER_CONTRACT_VERSION },
    workspaceRef: 'workspace:test', approvalPolicy: { policyRef: 'on-request' },
    toolGrants: [], mcpServerRefs: [], credentialRefs: [],
  }
  const first = await open('boot-1')
  try {
    await first.store.recordSessionBinding({ sessionId: 'thread', nativeSessionId: 'native-thread', generationFence: 'fence' }, {
      driverId: 'codex', driverContractVersion: DRIVER_CONTRACT_VERSION, executionProfile: profile,
      executionProfileVersion: EXECUTION_PROFILE_VERSION, executionProfileDigest: 'digest', processGeneration: 1,
    })
    await first.store.createGraphNode({ nodeId: 'thread', role: 'root', status: 'running', tokenBudget: 100 })
    await first.store.consumeBudget('thread', { tokens: 40 })
    await first.store.reserveCommand({
      commandId: 'dispatch-turn', commandSequence: 1, payloadDigest: 'turn', requiredCapability: 'turn.dispatch',
      acceptedAt: new Date().toISOString(),
      commandPayload: { kind: 'turn.dispatch', sessionId: 'thread', turnId: 'turn', input: { schemaVersion: '1', parts: [] } },
    })
    await first.store.appendEvents([{
      runtimeId: 'runtime-test', generation: 1, eventId: 'delta', sessionId: 'thread', occurredAt: new Date().toISOString(),
      agentEvent: { schemaVersion: '1', source: { driverId: 'codex', driverGeneration: 1, nativeSchemaVersion: 'test' }, sessionId: 'thread', turnId: 'turn',
        event: { type: 'item.delta', itemId: 'response', delta: { type: 'messageText', text: 'chunk' } } },
    }])
  } finally {
    await first.close()
  }
  const second = await open('boot-2')
  try {
    const after = await second.store.snapshot()
    assert.deepEqual(after.sessionBindings.map(binding => binding.nativeSessionId), ['native-thread'])
    assert.equal(after.graphNodes.thread?.tokenUsed, 40)
    assert.equal(after.driverIncarnation, 2)
    assert.deepEqual(after.acceptances, {})
    assert.deepEqual(after.turnQueue, [])
    assert.deepEqual(after.outbox, [])
    assert.equal(after.nextSequence, 1)
    assert.equal(after.nextExpectedCommandSequence, 1)
  } finally {
    await second.close()
    await rm(directory, { recursive: true, force: true })
  }
})
