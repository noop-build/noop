import assert from 'node:assert/strict'
import test from 'node:test'
import { createAppServer } from '@noop-build/app-server'
import {
  EXECUTION_PROFILE_VERSION,
  type AgentRuntime,
  type RuntimeEventBatch,
} from '@noop-build/agent-runtime-contracts'

// The worker emits a session.start's own events (the effort Codex reports for
// the thread) before dispatch returns. A projection refresh in that window (an
// events watcher on another thread: waitForEvents bypasses the request queue)
// must already see the new thread, or the events are skipped for good.
test('events a session.start emits during dispatch reach the new thread', async () => {
  const pending: RuntimeEventBatch[] = []
  let sequence = 0
  let readDuringStart: (() => Promise<unknown>) | null = null
  const runtime: AgentRuntime = {
    async dispatch(intent) {
      if (intent.command.kind === 'session.start' && readDuringStart) {
        sequence += 1
        pending.push({
          cursor: { value: String(sequence) },
          events: [
            {
              eventId: `e${sequence}`,
              sessionId: intent.command.sessionId,
              cursor: String(sequence),
              payload: { type: 'thread.metadataChanged', reasoningEffort: 'high' },
            },
          ],
        } as RuntimeEventBatch)
        await readDuringStart()
      }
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
  const appServer = createAppServer({
    runtime,
    queueCapacity: 16,
    projects: [
      {
        projectId: 'p1',
        workspaceRoot: '/repo',
        executionProfile: {
          profileVersion: EXECUTION_PROFILE_VERSION,
          driver: { driverId: 'codex', requiredContractVersion: '1' },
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
  await call('initialize', { protocolVersion: '1', clientInfo: { name: 'test', title: 'Test', version: '0' } })
  await client.notify({ jsonrpc: '2.0', method: 'initialized' } as never)
  const other = (await call('thread/start', { projectId: 'p1', idempotencyKey: 'k1' })) as { threadId: string }
  readDuringStart = async () => {
    const abort = new AbortController()
    const waiting = client.waitForEvents({ threadId: other.threadId, cursor: '1000000', signal: abort.signal })
    await new Promise((resolve) => setImmediate(resolve))
    abort.abort()
    await waiting
  }

  const { threadId } = (await call('thread/start', { projectId: 'p1', idempotencyKey: 'k2' })) as {
    threadId: string
  }
  const read = (await call('thread/read', { threadId })) as { thread: { reasoningEffort?: string } }
  assert.equal(read.thread.reasoningEffort, 'high')
})
