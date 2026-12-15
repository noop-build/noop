import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { createAppServer } from '@noop-build/app-server'
import {
  EXECUTION_PROFILE_VERSION,
  type AgentItem,
  type AgentRuntime,
  type AgentThread,
  type RuntimeEventBatch,
} from '@noop-build/agent-runtime-contracts'
import { startLocalRuntimeHost, type LocalInProcessClient } from './index.js'

const PROMPT = 'fix the failing test in src/parser.ts'

function connect(client: LocalInProcessClient) {
  let id = 0
  return async (method: string, params: unknown) => {
    const response = (await client.request({ jsonrpc: '2.0', id: ++id, method, params } as never)) as {
      result?: Record<string, unknown>
      error?: { message: string }
    }
    assert.equal(response.error, undefined, `${method}: ${response.error?.message}`)
    return response.result!
  }
}

function userMessages(thread: AgentThread) {
  return (thread.turns?.data ?? []).flatMap((turn) =>
    turn.items.filter((item): item is Extract<AgentItem, { type: 'userMessage' }> => item.type === 'userMessage')
  )
}

// A bot thread on a driver with no native instruction channel (Pi here; the
// universal CLI, ACP and OpenCode drivers work the same way): the router puts
// <noop-session-instructions> in front of the first prompt for the harness, but
// the transcript shows one user message, the one the user typed.
test('a bot turn on a Pi driver shows one user message: the typed prompt, never the instructions', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'noop-turn-user-message-'))
  try {
    const promptLog = path.join(root, 'prompts.jsonl')
    const fakePi = path.join(root, 'fake-pi.cjs')
    await writeFile(
      fakePi,
      `#!/usr/bin/env node
const fs = require('node:fs')
require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const command = JSON.parse(line)
  if (command.type !== 'prompt') return
  fs.appendFileSync(${JSON.stringify(promptLog)}, line + '\\n')
  const out = (event) => process.stdout.write(JSON.stringify(event) + '\\n')
  out({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'Fixed.' } })
  out({ type: 'message_end', message: {} })
  out({ type: 'agent_settled' })
})
`,
      'utf8'
    )
    await chmod(fakePi, 0o755)
    const binarySha256 = createHash('sha256').update(await readFile(fakePi)).digest('hex')
    const workspaceRoot = path.join(root, 'workspace')
    await mkdir(workspaceRoot)

    const host = await startLocalRuntimeHost({
      driver: { driverId: 'pi', binary: fakePi, binarySha256, home: path.join(root, 'pi-home') },
      // A second route, as in the app, so turns go through the driver router
      // (which adds the instructions); a lone route bypasses it.
      universalDrivers: [{ driverId: 'cursor', binary: fakePi }],
      stateDirectory: path.join(root, 'state'),
      queueCapacity: 32,
      heartbeatIntervalMs: 250,
      shutdownTimeoutMs: 5_000,
      projects: [{ projectId: 'p1', workspaceRoot }],
    })
    try {
      const client = host.createInProcessClient('test')
      const call = connect(client)
      await call('initialize', { protocolVersion: '1', clientInfo: { name: 'test', version: '0' } })
      await client.notify({ jsonrpc: '2.0', method: 'initialized' } as never)
      const { threadId } = (await call('thread/start', {
        projectId: 'p1',
        instructions: '# You are Designer\nUSER.md: likes calm UIs',
        idempotencyKey: 'thread-1',
      })) as { threadId: string }
      await call('turn/start', {
        threadId,
        input: { schemaVersion: '1', parts: [{ type: 'text', text: PROMPT }] },
        idempotencyKey: 'turn-1',
      })

      let thread: AgentThread | undefined
      for (let attempt = 0; attempt < 200; attempt++) {
        thread = ((await call('thread/read', { threadId })) as { thread: AgentThread }).thread
        if (thread.turns?.data[0]?.status === 'completed') break
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      assert.equal(thread?.turns?.data[0]?.status, 'completed')
      assert.deepEqual(
        userMessages(thread!).map((item) => item.content),
        [[{ type: 'text', text: PROMPT }]]
      )
      assert.equal(thread!.preview, PROMPT)

      // The harness still received the instructions ahead of the prompt.
      const [sent] = (await readFile(promptLog, 'utf8')).trim().split('\n').map((line) => JSON.parse(line))
      assert.match(sent.message, /^<noop-session-instructions>\n[\s\S]*# You are Designer[\s\S]*<\/noop-session-instructions>\n\n/)
      assert.ok(sent.message.endsWith(PROMPT))
    } finally {
      await host.shutdown('test-complete')
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

// The Desktop event pump keeps a waitForEvents open, so a driver's turn.started
// can be projected while turn/start is still dispatching. The App Server must
// still record the typed prompt and title the thread with it.
test('turn/start records the user message and preview when the driver turn.started is projected first', async () => {
  const pending: RuntimeEventBatch[] = []
  let sequence = 0
  let client!: ReturnType<ReturnType<typeof createAppServer>['createInProcessClient']>
  const runtime: AgentRuntime = {
    async dispatch(intent) {
      const command = intent.command
      if (command.kind === 'turn.dispatch') {
        sequence += 1
        pending.push({
          cursor: { value: String(sequence) },
          events: [
            {
              eventId: `e${sequence}`,
              sessionId: command.sessionId,
              cursor: String(sequence),
              payload: {
                type: 'turn.started',
                turn: { turnId: command.turnId, status: 'inProgress', itemsView: 'full', items: [] },
              },
            },
          ],
        } as RuntimeEventBatch)
        // What the Desktop event pump does concurrently: it projects pending runtime events.
        await client.waitForEvents({ threadId: command.sessionId, cursor: '0' })
      }
      return {
        accepted: true,
        commandId: intent.commandId,
        ...(command.kind === 'runtime.initialize'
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
          driver: { driverId: 'cursor', requiredContractVersion: '1' },
          workspaceRef: 'workspace:p1',
          approvalPolicy: { policyRef: 'never' },
          toolGrants: [],
          mcpServerRefs: [],
          credentialRefs: [],
        },
      },
    ],
  })
  client = appServer.createInProcessClient('c1')
  const call = connect(client)
  await call('initialize', { protocolVersion: '1', clientInfo: { name: 'test', version: '0' } })
  await client.notify({ jsonrpc: '2.0', method: 'initialized' } as never)
  const { threadId } = (await call('thread/start', { projectId: 'p1', idempotencyKey: 'thread-1' })) as {
    threadId: string
  }

  const { turnId } = (await call('turn/start', {
    threadId,
    input: { schemaVersion: '1', parts: [{ type: 'text', text: PROMPT }] },
    idempotencyKey: 'turn-1',
  })) as { turnId: string }

  // turn.started was consumed during dispatch, before turn/start recorded anything.
  assert.equal(pending.length, 0)
  const { thread } = (await call('thread/read', { threadId })) as { thread: AgentThread }
  assert.equal(thread.turns?.data.length, 1)
  assert.equal(thread.turns!.data[0]!.turnId, turnId)
  assert.equal(thread.turns!.data[0]!.status, 'inProgress')
  assert.deepEqual(
    userMessages(thread).map((item) => item.content),
    [[{ type: 'text', text: PROMPT }]]
  )
  assert.equal(thread.preview, PROMPT)
})
