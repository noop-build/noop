import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { createAppServer } from '@noop-build/app-server'
import {
  EXECUTION_PROFILE_VERSION,
  type AgentRuntime,
  type RuntimeEventBatch,
} from '@noop-build/agent-runtime-contracts'

// Runtime item/turn boundaries are saved on a trailing throttle so the live event
// stream never waits on a whole-projection write. Shutdown must flush that pending
// save, or a host restart loses the last boundaries.
test('shutdown flushes the throttled projection save so a fresh app server reloads streamed items', async () => {
  const stateDirectory = await mkdtemp(path.join(os.tmpdir(), 'noop-projection-flush-'))
  try {
    const pending: RuntimeEventBatch[] = []
    let sequence = 0
    let stopped = false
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
        assert.ok(!stopped, 'runtime store is closed after shutdown')
        return {} as never
      },
      async shutdown() { stopped = true },
    }
    const emit = (sessionId: string, payload: unknown) => {
      sequence += 1
      pending.push({
        cursor: { value: String(sequence) },
        events: [{ eventId: `e${sequence}`, sessionId, cursor: String(sequence), payload }],
      } as RuntimeEventBatch)
    }
    const projects = [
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
    ]
    const connect = async (appServer: ReturnType<typeof createAppServer>) => {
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
      return call
    }

    const first = createAppServer({ runtime, queueCapacity: 16, projects, stateDirectory })
    const call = await connect(first)
    const { threadId } = (await call('thread/start', { projectId: 'p1', idempotencyKey: 'k1' })) as {
      threadId: string
    }
    const { turnId } = (await call('turn/start', {
      threadId,
      input: { schemaVersion: '1', parts: [{ type: 'text', text: 'Fix the failing build' }] },
      idempotencyKey: 'turn-1',
    })) as { turnId: string }

    const startedAt = new Date().toISOString()
    const itemId = `agent:${turnId}:reply`
    emit(threadId, {
      type: 'turn.started',
      turn: { turnId, status: 'inProgress', itemsView: 'full', items: [], startedAt },
    })
    emit(threadId, {
      type: 'item.started',
      item: {
        itemId,
        turnId,
        type: 'userMessage',
        status: 'completed',
        visibility: 'user',
        content: [{ type: 'text', text: 'The build is fixed.' }],
        createdAt: startedAt,
        completedAt: startedAt,
      },
    })
    // Projects the runtime events; the boundary save is now only scheduled.
    const before = (await call('events/read', { threadId })).events as unknown[]
    const usage = { totalTokens: 11, inputTokens: 10, outputTokens: 1, cachedInputTokens: 0, cacheWriteInputTokens: 0, reasoningOutputTokens: 0 }
    emit(threadId, { type: 'usage.updated', usage: { last: usage, total: usage } })
    await first.shutdown('test')
    stopped = false

    const second = createAppServer({ runtime, queueCapacity: 16, projects, stateDirectory })
    const reload = await connect(second)
    const read = (await reload('events/read', { threadId })) as {
      events: Array<{ event: { type: string; turn?: { items: Array<Record<string, unknown>> } } }>
    }
    assert.deepEqual(read.events.slice(0, before.length), before, 'every historical event survives a restart')
    assert.ok(read.events.some(({ event }) => event.type === 'usage.updated'))
    const reloaded = read.events
      .flatMap(({ event }) => event.turn?.items ?? [])
      .some((item) => item.itemId === itemId)
    assert.ok(reloaded, 'the item projected before shutdown is reloaded from the state directory')
    await second.shutdown('test')
  } finally {
    await rm(stateDirectory, { recursive: true, force: true })
  }
})
