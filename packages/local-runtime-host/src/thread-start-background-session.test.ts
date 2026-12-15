import assert from 'node:assert/strict'
import test from 'node:test'
import { createAppServer } from '@noop-build/app-server'
import {
  EXECUTION_PROFILE_VERSION,
  type AgentRuntime,
  type RuntimeAcceptance,
  type RuntimeCommandIntent,
} from '@noop-build/agent-runtime-contracts'

// thread/start answers once the thread exists; the harness starts in the background.
async function harness(startSession: (intent: RuntimeCommandIntent) => Promise<RuntimeAcceptance>) {
  const dispatched: string[] = []
  const runtime: AgentRuntime = {
    async dispatch(intent) {
      dispatched.push(intent.command.kind)
      if (intent.command.kind === 'session.start') return startSession(intent)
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
    async *events() {},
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
  const request = async (method: string, params: unknown) =>
    (await client.request({ jsonrpc: '2.0', id: ++id, method, params } as never)) as {
      result?: Record<string, unknown>
      error?: { code?: string; message: string; data?: { code?: string } }
    }
  const call = async (method: string, params: unknown) => {
    const response = await request(method, params)
    assert.equal(response.error, undefined, `${method}: ${response.error?.message}`)
    return response.result!
  }
  await call('initialize', { protocolVersion: '1', clientInfo: { name: 'test', title: 'Test', version: '0' } })
  await client.notify({ jsonrpc: '2.0', method: 'initialized' } as never)
  return { dispatched, request, call }
}

const turnInput = { schemaVersion: '1', parts: [{ type: 'text', text: 'fix the failing parser test' }] }

test('thread/start answers before the harness is up; turn/start waits for it', async () => {
  let release!: () => void
  const released = new Promise<void>((resolve) => (release = resolve))
  const { dispatched, call } = await harness(async (intent) => {
    await released
    return { accepted: true, commandId: intent.commandId }
  })

  const { threadId } = (await call('thread/start', { projectId: 'p1', idempotencyKey: 'k1' })) as {
    threadId: string
  }
  const read = (await call('thread/read', { threadId })) as { thread: { threadId: string } }
  assert.equal(read.thread.threadId, threadId)

  const turn = call('turn/start', { threadId, input: turnInput, idempotencyKey: 't1' })
  await new Promise((resolve) => setImmediate(resolve))
  assert.ok(!dispatched.includes('turn.dispatch'), 'turn/start ran before the session started')
  release()
  await turn
  assert.ok(dispatched.includes('turn.dispatch'))
})

test('a harness that fails to start leaves a systemError thread with the failure as a warning', async () => {
  const { request, call } = await harness(async (intent) => ({
    accepted: false,
    commandId: intent.commandId,
    error: { code: 'runtime_unavailable', message: 'codex exited with code 1', retryable: false } as never,
  }))

  const { threadId } = (await call('thread/start', { projectId: 'p1', idempotencyKey: 'k1' })) as {
    threadId: string
  }
  const turn = await request('turn/start', { threadId, input: turnInput, idempotencyKey: 't1' })
  assert.match(JSON.stringify(turn.error), /runtime_unavailable/)
  assert.match(turn.error?.message ?? '', /codex exited with code 1/)

  const read = (await call('thread/read', { threadId })) as { thread: { status: { state: string } } }
  assert.equal(read.thread.status.state, 'systemError')
  const { events } = (await call('events/read', { threadId })) as {
    events: Array<{ event: { type: string; warning?: { message: string } } }>
  }
  const warning = events.find((entry) => entry.event.type === 'warning.raised')
  assert.equal(warning?.event.warning?.message, 'codex exited with code 1')
})
