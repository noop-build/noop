import assert from 'node:assert/strict'
import test from 'node:test'
import { createAppServer } from '@noop-build/app-server'
import {
  EXECUTION_PROFILE_VERSION,
  type AgentRuntime,
  type RuntimeEventBatch,
} from '@noop-build/agent-runtime-contracts'

type Turn = {
  turnId: string
  items: Array<{ itemId: string; type: string; text?: string }>
  structuredOutput?: { mode: string; ok: boolean; value?: unknown; errors?: string[] }
}

/** An App Server on a fake runtime whose Driver events the test scripts. */
async function harness(driverId: string) {
  const pending: RuntimeEventBatch[] = []
  const dispatched: Array<{ kind: string; options?: Record<string, unknown> }> = []
  let sequence = 0
  const runtime: AgentRuntime = {
    async dispatch(intent) {
      dispatched.push(intent.command as never)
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
          driver: { driverId, requiredContractVersion: '1' },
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
  const { threadId } = (await call('thread/start', { projectId: 'p1', idempotencyKey: 'thread' })) as {
    threadId: string
  }

  /** Runs one turn whose final agent message is `finalText`; returns the completed turn as clients read it. */
  const runTurn = async (key: string, finalText: string, options?: Record<string, unknown>) => {
    const { turnId } = (await call('turn/start', {
      threadId,
      input: { schemaVersion: '1', parts: [{ type: 'text', text: 'Summarize the open review comments.' }] },
      ...(options ? { options } : {}),
      idempotencyKey: key,
    })) as { turnId: string }
    const at = new Date().toISOString()
    emit(threadId, { type: 'turn.started', turn: { turnId, status: 'inProgress', itemsView: 'full', items: [], startedAt: at } })
    emit(threadId, {
      type: 'item.completed',
      item: { itemId: `${turnId}:msg-commentary`, turnId, type: 'agentMessage', status: 'completed', visibility: 'user', text: 'Reading the comments now.', phase: 'commentary', createdAt: at },
    })
    emit(threadId, {
      type: 'item.completed',
      item: { itemId: `${turnId}:msg-final`, turnId, type: 'agentMessage', status: 'completed', visibility: 'user', text: finalText, createdAt: at },
    })
    emit(threadId, { type: 'turn.completed', turn: { turnId, status: 'completed', itemsView: 'full', items: [] } })
    // events/read validates every event against the protocol schema.
    const read = (await call('events/read', { threadId })) as {
      events: Array<{ event: { type: string; turn?: Turn; item?: { itemId: string; text?: string } } }>
    }
    const lastTurnEvent = read.events.filter(({ event }) => event.turn?.turnId === turnId).at(-1)!.event
    const thread = (await call('thread/read', { threadId })) as {
      thread: { turns?: { data: Turn[] } }
    }
    const turn = thread.thread.turns!.data.find((candidate) => candidate.turnId === turnId)!
    const lastItemEvent = read.events
      .filter(({ event }) => event.item?.itemId === `${turnId}:msg-final`)
      .at(-1)?.event.item
    return { turn, turnEvent: lastTurnEvent.turn!, lastItemEvent }
  }
  return { runTurn, dispatched }
}

const schema = {
  type: 'object',
  properties: { count: { type: 'integer' }, files: { type: 'array', items: { type: 'string' } } },
  required: ['count', 'files'],
  additionalProperties: false,
}

test('a validated-mode turn gets structuredOutput and its final message becomes the JSON', async () => {
  const { runTurn } = await harness('cursor')
  const { turn, turnEvent, lastItemEvent } = await runTurn(
    'json-ok',
    'Here is the summary:\n```json\n{"count": 2, "files": ["a.ts", "b.ts"]}\n```',
    { outputSchema: schema }
  )
  const expected = { mode: 'validated', ok: true, value: { count: 2, files: ['a.ts', 'b.ts'] } }
  assert.deepEqual(turn.structuredOutput, expected)
  assert.deepEqual(turnEvent.structuredOutput, expected)
  const final = turn.items.find((item) => item.itemId.endsWith(':msg-final'))!
  assert.equal(final.text, '{"count": 2, "files": ["a.ts", "b.ts"]}')
  assert.equal(lastItemEvent?.text, '{"count": 2, "files": ["a.ts", "b.ts"]}')
  // Commentary is never treated as the result.
  assert.equal(turn.items.find((item) => item.itemId.endsWith(':msg-commentary'))!.text, 'Reading the comments now.')
})

test('a turn whose final message misses the schema reports readable errors and keeps the text', async () => {
  const { runTurn } = await harness('cursor')
  const { turn } = await runTurn('json-bad', '{"count": "two"}', { outputSchema: schema })
  assert.equal(turn.structuredOutput?.mode, 'validated')
  assert.equal(turn.structuredOutput?.ok, false)
  assert.equal('value' in turn.structuredOutput!, false)
  assert.deepEqual(turn.structuredOutput?.errors, [
    "(root): must have required property 'files'",
    '/count: must be integer',
  ])
  assert.equal(turn.items.find((item) => item.itemId.endsWith(':msg-final'))!.text, '{"count": "two"}')

  const prose = await runTurn('json-prose', 'I could not find any comments.', { outputJson: true })
  assert.equal(prose.turn.structuredOutput?.ok, false)
  assert.match(prose.turn.structuredOutput!.errors![0]!, /not valid JSON/)
})

test('outputJson accepts any JSON value without a schema', async () => {
  const { runTurn } = await harness('claude')
  const { turn } = await runTurn('json-any', '[1, [2, 3], {"a": null}]', { outputJson: true })
  assert.deepEqual(turn.structuredOutput, { mode: 'validated', ok: true, value: [1, [2, 3], { a: null }] })
})

test('a Codex turn with a strict schema reports native mode', async () => {
  const { runTurn, dispatched } = await harness('codex')
  const { turn } = await runTurn('json-native', '{"count": 0, "files": []}', { outputSchema: schema })
  assert.deepEqual(turn.structuredOutput, { mode: 'native', ok: true, value: { count: 0, files: [] } })
  const dispatch = dispatched.find((command) => command.kind === 'turn.dispatch')!
  assert.deepEqual(dispatch.options?.outputSchema, schema)
})

test('a turn without outputSchema/outputJson is left untouched', async () => {
  const { runTurn } = await harness('cursor')
  const text = 'Sure:\n```json\n{"count": 1}\n```'
  const { turn, turnEvent } = await runTurn('plain', text)
  assert.equal('structuredOutput' in turn, false)
  assert.equal('structuredOutput' in turnEvent, false)
  assert.equal(turn.items.find((item) => item.itemId.endsWith(':msg-final'))!.text, text)
})
