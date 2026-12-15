import assert from 'node:assert/strict'
import test from 'node:test'
import { createAppServer } from '@noop-build/app-server'
import {
  EXECUTION_PROFILE_VERSION,
  type AgentRuntime,
  type AgentThread,
  type RuntimeCommand,
} from '@noop-build/agent-runtime-contracts'

/** An App Server over a runtime that accepts every command and records it. */
async function appServerRecordingCommands(driverId: string) {
  const commands: RuntimeCommand[] = []
  const runtime: AgentRuntime = {
    async dispatch(intent) {
      commands.push(intent.command)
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
          driver: { driverId, requiredContractVersion: '1' },
          workspaceRef: 'workspace:p1',
          approvalPolicy: { policyRef: 'never' },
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
  await call('initialize', { protocolVersion: '1', clientInfo: { name: 'test', version: '0' } })
  await client.notify({ jsonrpc: '2.0', method: 'initialized' } as never)
  let turns = 0
  return {
    commands,
    startThread: async (params: Record<string, unknown> = {}) =>
      ((await call('thread/start', { projectId: 'p1', idempotencyKey: `thread-${++id}`, ...params })) as { threadId: string })
        .threadId,
    startTurn: (threadId: string, modelRef?: string) =>
      call('turn/start', {
        threadId,
        input: { schemaVersion: '1', parts: [{ type: 'text', text: 'fix the failing parser test' }] },
        ...(modelRef ? { options: { modelRef } } : {}),
        idempotencyKey: `turn-${++turns}`,
      }),
    threadModelRef: async (threadId: string) =>
      ((await call('thread/read', { threadId })) as { thread: AgentThread }).thread.modelRef,
    sessionStartModelRef: () =>
      commands.findLast((command) => command.kind === 'session.start')?.executionProfile?.modelRef,
    turnModelRefs: () =>
      commands.flatMap((command) => (command.kind === 'turn.dispatch' ? [command.options?.modelRef ?? null] : [])),
  }
}

async function withTestModelCap<T>(value: string | undefined, work: () => Promise<T>) {
  const previous = process.env.NOOP_TEST_MODEL_CAP
  if (value === undefined) delete process.env.NOOP_TEST_MODEL_CAP
  else process.env.NOOP_TEST_MODEL_CAP = value
  try {
    return await work()
  } finally {
    if (previous === undefined) delete process.env.NOOP_TEST_MODEL_CAP
    else process.env.NOOP_TEST_MODEL_CAP = previous
  }
}

test('a turn without a model runs on its thread model; a turn that names one changes it', () =>
  withTestModelCap(undefined, async () => {
    const server = await appServerRecordingCommands('codex')
    const threadId = await server.startThread({ modelRef: 'codex/openai/gpt-6-luna' })
    assert.equal(await server.threadModelRef(threadId), 'codex/openai/gpt-6-luna')

    await server.startTurn(threadId)
    await server.startTurn(threadId, 'codex/openai/gpt-6.2-sol')
    await server.startTurn(threadId)

    assert.deepEqual(server.turnModelRefs(), [
      'codex/openai/gpt-6-luna',
      'codex/openai/gpt-6.2-sol',
      'codex/openai/gpt-6.2-sol',
    ])
    assert.equal(await server.threadModelRef(threadId), 'codex/openai/gpt-6.2-sol')
  }))

test('without the test cap, a thread with no model sends its turns without one', () =>
  withTestModelCap(undefined, async () => {
    const server = await appServerRecordingCommands('codex')
    const threadId = await server.startThread()
    await server.startTurn(threadId)
    assert.equal(server.sessionStartModelRef(), undefined)
    assert.deepEqual(server.turnModelRefs(), [null])
  }))

test('under NOOP_TEST_MODEL_CAP=luna, every Codex thread and turn runs on Luna unless a cheaper model is asked for', () =>
  withTestModelCap('luna', async () => {
    const server = await appServerRecordingCommands('codex')
    const expensive = await server.startThread({ modelRef: 'codex/openai/gpt-6.2-sol' })
    assert.equal(server.sessionStartModelRef(), 'codex/openai/gpt-6-luna')
    assert.equal(await server.threadModelRef(expensive), 'codex/openai/gpt-6-luna')

    // A thread started with no model (a script, an old thread) still gets Luna.
    const unset = await server.startThread()
    assert.equal(server.sessionStartModelRef(), 'codex/openai/gpt-6-luna')

    await server.startTurn(expensive, 'codex/openai/gpt-6.2-astra')
    await server.startTurn(unset)
    await server.startTurn(unset, 'codex/openai/gpt-6-luna-mini')
    assert.deepEqual(server.turnModelRefs(), [
      'codex/openai/gpt-6-luna',
      'codex/openai/gpt-6-luna',
      'codex/openai/gpt-6-luna-mini',
    ])
  }))

test('under NOOP_TEST_MODEL_CAP=luna, a Claude thread never runs an opus/fable model or the CLI default', () =>
  withTestModelCap('luna', async () => {
    const server = await appServerRecordingCommands('claude')
    const threadId = await server.startThread({ modelRef: 'claude/anthropic/opus' })
    assert.equal(server.sessionStartModelRef(), 'claude/anthropic/haiku')
    await server.startTurn(threadId, 'claude/anthropic/fable')
    await server.startTurn(threadId, 'claude/anthropic/sonnet')
    await server.startTurn(threadId)
    assert.deepEqual(server.turnModelRefs(), [
      'claude/anthropic/haiku',
      'claude/anthropic/sonnet',
      'claude/anthropic/sonnet',
    ])
  }))
