import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { createAppServer } from '@noop-build/app-server'
import {
  EXECUTION_PROFILE_VERSION,
  type AgentRuntime,
  type RuntimeCommandIntent,
  type RuntimeEventBatch,
} from '@noop-build/agent-runtime-contracts'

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

function stubRuntime(onDispatch: (intent: RuntimeCommandIntent) => Promise<void> | void = () => {}) {
  const dispatched: RuntimeCommandIntent[] = []
  const pending: RuntimeEventBatch[] = []
  let sequence = 0
  const runtime: AgentRuntime = {
    async dispatch(intent) {
      dispatched.push(intent)
      await onDispatch(intent)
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
    async snapshot() { return {} as never },
    async shutdown() {},
  }
  const emit = (sessionId: string, payload: unknown) => {
    sequence += 1
    pending.push({
      cursor: { value: String(sequence) },
      events: [{ eventId: `e${sequence}`, sessionId, cursor: String(sequence), payload }],
    } as RuntimeEventBatch)
  }
  return { runtime, dispatched, emit }
}

async function connect(appServer: ReturnType<typeof createAppServer>, connectionId = 'c1') {
  const client = appServer.createInProcessClient(connectionId)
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
  return call
}

// The App Server's idempotency digest, so the imported mutations match real requests.
function digest(method: string, params: Record<string, unknown>) {
  const stable = (value: unknown): string => {
    if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`
    if (value && typeof value === 'object') {
      const record = value as Record<string, unknown>
      return `{${Object.keys(record).sort().map((key) => `${JSON.stringify(key)}:${stable(record[key])}`).join(',')}}`
    }
    return JSON.stringify(value)
  }
  const { idempotencyKey: _key, ...semantic } = params
  return createHash('sha256').update(stable({ method, params: semantic })).digest('hex')
}

test('an old JSON projection is imported into SQLite, keeps working and survives a restart', async () => {
  const stateDirectory = await mkdtemp(path.join(os.tmpdir(), 'noop-projection-sqlite-'))
  try {
    const at = '2026-12-01T00:00:00.000Z'
    const userItem = {
      itemId: 'item_user_a', turnId: 'turn_a', type: 'userMessage', status: 'completed', visibility: 'user',
      content: [{ type: 'text', text: 'Fix the failing build' }], createdAt: at, completedAt: at,
    }
    const reply = (text: string) => ({
      itemId: 'item_reply', turnId: 'turn_a', type: 'agentMessage', status: 'completed', visibility: 'user', text, phase: 'final',
    })
    const turn = {
      turnId: 'turn_a', threadId: 'thread_old', status: 'completed', itemsView: 'full',
      items: [userItem, reply('The build passes now.')], startedAt: at, completedAt: at,
    }
    const thread = {
      threadId: 'thread_old', projectId: 'p1', preview: 'Fix the failing build', lifecycle: 'active',
      status: { state: 'idle', blockers: [] }, createdAt: at, updatedAt: at, recencyAt: at,
      capabilities: { acceptsDirectInput: true, canFork: true, canInterrupt: true, canSteer: true, canReview: true },
      turns: { data: [turn] },
    }
    const entry = (cursor: number, event: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({
      schemaVersion: '1', eventId: `event_${cursor}`, cursor: String(cursor), occurredAt: at, threadId: 'thread_old', ...extra, event,
    })
    const turnParams = {
      threadId: 'thread_old',
      input: { schemaVersion: '1', parts: [{ type: 'text', text: 'Fix the failing build' }] },
      idempotencyKey: 'turn-old',
    }
    const goalParams = { threadId: 'thread_old', objective: 'Ship the fix', idempotencyKey: 'goal-old' }
    const goalCommand = {
      commandId: 'agent-protocol:goal-old',
      command: { kind: 'session.goalSet', sessionId: 'thread_old', objective: 'Ship the fix' },
    }
    const legacyThread = {
      thread,
      events: [
        entry(1, { type: 'thread.changed', thread: { ...thread, turns: { data: [0] } } }),
        // Written before #emit replaced superseded item snapshots: only the last one is kept.
        entry(2, { type: 'item.changed', item: reply('The build') }, { turnId: 'turn_a', itemId: 'item_reply' }),
        entry(3, { type: 'item.changed', item: reply('The build passes now.') }, { turnId: 'turn_a', itemId: 'item_reply' }),
        entry(4, { type: 'turn.changed', turn }, { turnId: 'turn_a' }),
        entry(5, { type: 'thread.changed', thread: { ...thread, turns: { data: [0] } } }),
      ],
      approvals: [],
      userInputRequests: [],
      workspaceRoot: '/repo',
      journalTurns: [turn],
    }
    const mutations = [
      {
        idempotencyKey: 'turn-old', method: 'turn/start', payloadDigest: digest('turn/start', turnParams),
        command: { commandId: 'agent-protocol:turn-old', command: { kind: 'turn.dispatch', sessionId: 'thread_old', turnId: 'turn_a', input: turnParams.input } },
        status: 'accepted', result: { turnId: 'turn_a', accepted: true },
      },
      {
        idempotencyKey: 'goal-old', method: 'thread/goal/set', payloadDigest: digest('thread/goal/set', goalParams),
        command: goalCommand, status: 'pending', result: { accepted: true },
      },
    ]
    const legacy = `{"schemaVersion":3,"threads":[\n${JSON.stringify(legacyThread)}\n],"mutations":${JSON.stringify(mutations)}}\n`
    const legacyPath = path.join(stateDirectory, 'app-server-projection.json')
    await writeFile(legacyPath, legacy)

    const first = stubRuntime((intent) => {
      if (intent.command.kind !== 'turn.dispatch') return
      const { sessionId, turnId } = intent.command
      first.emit(sessionId, { type: 'turn.started', turn: { turnId, status: 'inProgress', itemsView: 'full', items: [] } })
      first.emit(sessionId, { type: 'item.completed', item: { itemId: `${turnId}_reply`, turnId, type: 'agentMessage', status: 'completed', visibility: 'user', text: 'Done.', phase: 'final' } })
      first.emit(sessionId, { type: 'turn.completed', turn: { turnId, status: 'completed', itemsView: 'full', items: [] } })
    })
    const server = createAppServer({ runtime: first.runtime, queueCapacity: 16, projects, stateDirectory })
    const call = await connect(server)

    const imported = (await call('events/read', { threadId: 'thread_old' })).events as Array<{ cursor: string; event: any }>
    assert.deepEqual(imported.map((event) => event.cursor), ['1', '3', '4', '5'])
    assert.deepEqual(imported[0]!.event.thread.turns.data, [turn])
    assert.deepEqual(imported[2]!.event.turn, turn)
    assert.deepEqual((await call('thread/read', { threadId: 'thread_old' })).thread, thread)

    const dispatches = first.dispatched.length
    assert.deepEqual(await call('turn/start', turnParams), { turnId: 'turn_a', accepted: true })
    assert.equal(first.dispatched.length, dispatches, 'an accepted mutation is not dispatched again')
    assert.deepEqual(await call('thread/goal/set', goalParams), { accepted: true })
    assert.deepEqual(first.dispatched.at(-1), goalCommand, 'a pending mutation retries its stored command')

    const next = { ...turnParams, input: { schemaVersion: '1', parts: [{ type: 'text', text: 'Now add a test' }] }, idempotencyKey: 'turn-new' }
    const started = await call('turn/start', next)
    const second = await call('turn/start', { ...next, idempotencyKey: 'turn-newer' })
    const served = {
      thread: (await call('thread/read', { threadId: 'thread_old' })).thread,
      events: (await call('events/read', { threadId: 'thread_old' })).events,
      metadata: (await call('events/read', { threadId: 'thread_old', cursor: '3', metadataOnly: true })).events,
    }
    assert.equal((served.thread as any).turns.data.length, 3)
    await server.shutdown('test')
    assert.equal(await readFile(legacyPath, 'utf8'), legacy, 'the old JSON file is left as it was')

    const restarted = stubRuntime()
    const reloaded = createAppServer({ runtime: restarted.runtime, queueCapacity: 16, projects, stateDirectory })
    const reload = await connect(reloaded)
    assert.deepEqual(
      {
        thread: (await reload('thread/read', { threadId: 'thread_old' })).thread,
        events: (await reload('events/read', { threadId: 'thread_old' })).events,
        metadata: (await reload('events/read', { threadId: 'thread_old', cursor: '3', metadataOnly: true })).events,
      },
      served
    )
    assert.deepEqual(await reload('turn/start', next), started)
    assert.deepEqual(await reload('turn/start', { ...next, idempotencyKey: 'turn-newer' }), second)
    assert.deepEqual(await reload('turn/start', turnParams), { turnId: 'turn_a', accepted: true })
    assert.deepEqual(
      restarted.dispatched.map((intent) => intent.command.kind),
      ['runtime.initialize'],
      'accepted mutations are answered from the store after a restart'
    )
    await reloaded.shutdown('test')
  } finally {
    await rm(stateDirectory, { recursive: true, force: true })
  }
})

test('a request blocked on one thread does not delay another thread, and each thread keeps its order', { timeout: 10_000 }, async () => {
  const stateDirectory = await mkdtemp(path.join(os.tmpdir(), 'noop-ingress-lanes-'))
  try {
    let release!: () => void
    const blocked = new Promise<void>((resolve) => { release = resolve })
    let blockedThreadId: string | undefined
    const { runtime } = stubRuntime(async (intent) => {
      if (intent.command.kind === 'turn.dispatch' && intent.command.sessionId === blockedThreadId) await blocked
    })
    const server = createAppServer({ runtime, queueCapacity: 16, projects, stateDirectory })
    const call = await connect(server)
    const threadA = (await call('thread/start', { projectId: 'p1', idempotencyKey: 'thread-a' })).threadId as string
    const threadB = (await call('thread/start', { projectId: 'p1', idempotencyKey: 'thread-b' })).threadId as string
    blockedThreadId = threadA
    const input = { schemaVersion: '1', parts: [{ type: 'text', text: 'Fix the failing build' }] }

    const order: string[] = []
    const turnA = call('turn/start', { threadId: threadA, input, idempotencyKey: 'turn-a' }).then(() => order.push('turn A'))
    const readA = call('thread/read', { threadId: threadA }).then(() => order.push('read A'))
    await call('turn/start', { threadId: threadB, input, idempotencyKey: 'turn-b' })
    await call('thread/read', { threadId: threadB })
    order.push('thread B done')
    release()
    await Promise.all([turnA, readA])
    assert.deepEqual(order, ['thread B done', 'turn A', 'read A'])
    await server.shutdown('test')
  } finally {
    await rm(stateDirectory, { recursive: true, force: true })
  }
})
