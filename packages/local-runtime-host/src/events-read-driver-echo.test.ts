import assert from 'node:assert/strict'
import test from 'node:test'
import { createAppServer } from '@noop-build/app-server'
import {
  EXECUTION_PROFILE_VERSION,
  type AgentRuntime,
  type RuntimeEventBatch,
} from '@noop-build/agent-runtime-contracts'

// Regression: a Driver echoed the user's turn input as `item.started` with an own
// `completedAt: undefined` key. The App Server replaced its optimistic
// `item_user_*` placeholder and journaled `turn.changed` via structuredClone, which
// kept the undefined key, so events/read failed result validation
// (`result.events[N].event does not match any allowed shape`) until the runtime
// restarted and reloaded the JSON projection.
test('events/read stays valid when a Driver echoes the user message with completedAt: undefined', async () => {
  const pending: RuntimeEventBatch[] = []
  let sequence = 0
  const runtime: AgentRuntime = {
    async dispatch(intent) {
      return {
        accepted: true,
        commandId: intent.commandId,
        ...(intent.command.kind === 'runtime.initialize'
          ? {
              initialization: {
                executionAuthority: 'test',
                runtimeGeneration: { runtimeId: 'test', generation: 1 },
              } as never,
            }
          : {}),
      }
    },
    async *events() {
      while (pending.length) yield pending.shift()!
    },
    async snapshot() {
      return {} as never
    },
    async shutdown() {},
  }
  const emit = (sessionId: string, payload: unknown) => {
    sequence += 1
    pending.push({
      cursor: { value: String(sequence) },
      events: [{ eventId: `e${sequence}`, sessionId, cursor: String(sequence), payload }],
    } as RuntimeEventBatch)
  }

  const appServer = createAppServer({
    runtime,
    queueCapacity: 16,
    projects: [
      {
        projectId: 'p1',
        workspaceRoot: '/repo',
        executionProfile: {
          profileVersion: EXECUTION_PROFILE_VERSION,
          driver: { driverId: 'cursor', requiredContractVersion: '1' },
          workspaceRef: 'workspace:p1',
          approvalPolicy: { policyRef: 'default' },
          toolGrants: [],
          mcpServerRefs: [],
          credentialRefs: [],
        },
      },
    ],
  })
  const client = appServer.createInProcessClient('c1')
  let id = 0
  const call = async (method: string, params: unknown) => {
    const response = (await client.request({ jsonrpc: '2.0', id: ++id, method, params } as never)) as {
      result?: Record<string, unknown>
      error?: { message: string }
    }
    assert.equal(response.error, undefined, `${method}: ${response.error?.message}`)
    return response.result!
  }
  await call('initialize', {
    protocolVersion: '1',
    clientInfo: { name: 'test', title: 'Test', version: '0' },
  })
  await client.notify({ jsonrpc: '2.0', method: 'initialized' } as never)
  const { threadId } = (await call('thread/start', { projectId: 'p1', idempotencyKey: 'k1' })) as {
    threadId: string
  }
  const parts = [{ type: 'text', text: '──── From: dispatch:disp-1 (worker_done) ────\nStatus: done' }]
  const { turnId } = (await call('turn/start', {
    threadId,
    input: { schemaVersion: '1', parts },
    idempotencyKey: 'orch-followup-1',
  })) as { turnId: string }

  const startedAt = new Date().toISOString()
  emit(threadId, {
    type: 'turn.started',
    turn: { turnId, status: 'inProgress', itemsView: 'full', items: [], startedAt },
  })
  // The exact shape the Cursor (ACP) Driver emitted before the fix.
  emit(threadId, {
    type: 'item.started',
    item: {
      itemId: `cursor:${threadId}:${turnId}:user:agent-protocol:orch-followup-1`,
      turnId,
      type: 'userMessage',
      status: 'inProgress',
      visibility: 'user',
      content: parts,
      createdAt: startedAt,
      completedAt: undefined,
    },
  })

  const read = (await call('events/read', { threadId })) as {
    cursor: string
    events: Array<{ event: { type: string; turn?: { items: Array<Record<string, unknown>> } } }>
  }
  const echoed = read.events
    .filter(({ event }) => event.type === 'turn.changed')
    .flatMap(({ event }) => event.turn?.items ?? [])
    .find((item) => String(item.itemId).startsWith('cursor:'))
  assert.ok(echoed, 'the echoed user message replaced the placeholder in a turn.changed event')
  assert.equal(echoed.status, 'inProgress')
  assert.equal('completedAt' in echoed, false)

  const metadata = (await call('events/read', { threadId, metadataOnly: true })) as typeof read
  assert.equal(metadata.cursor, read.cursor)
  assert.deepEqual(metadata.events, read.events.filter(({ event }) =>
    !['thread.changed', 'turn.changed', 'item.changed'].includes(event.type)
  ))
})
