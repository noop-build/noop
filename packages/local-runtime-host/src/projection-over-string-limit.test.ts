import assert from 'node:assert/strict'
import { constants } from 'node:buffer'
import { mkdtemp, rm, stat } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { createAppServer } from '@noop-build/app-server'
import { EXECUTION_PROFILE_VERSION, type AgentRuntime } from '@noop-build/agent-runtime-contracts'

// V8 cannot hold the whole projection in one string past MAX_STRING_LENGTH (512 MB). A profile
// that grew past it could not save, start turns, or load again.
test('a projection larger than the maximum string length still saves, reloads and takes new turns', async () => {
  const stateDirectory = await mkdtemp(path.join(os.tmpdir(), 'noop-projection-limit-'))
  try {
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
      async *events() {},
      async snapshot() { return {} as never },
      async shutdown() {},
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
    const startTurn = async (call: Awaited<ReturnType<typeof connect>>, key: string, text: string) => {
      const { threadId } = await call('thread/start', { projectId: 'p1', idempotencyKey: `thread-${key}` })
      await call('turn/start', {
        threadId,
        input: { schemaVersion: '1', parts: [{ type: 'text', text }] },
        idempotencyKey: `turn-${key}`,
      })
      return threadId as string
    }

    const first = createAppServer({ runtime, queueCapacity: 16, projects, stateDirectory })
    const call = await connect(first)
    // Each turn's text is stored three times: in the turn, its turn.changed snapshot and its
    // item.changed event.
    const threadIds: string[] = []
    for (let index = 0; index < 6; index += 1) {
      threadIds.push(await startTurn(call, `large-${index}`, 'x'.repeat(2 ** 25)))
    }
    const before = (await call('events/read', { threadId: threadIds[0] })).events as unknown[]
    await first.shutdown('test')
    // Closing the database checkpoints the write-ahead log into the database file.
    const { size } = await stat(path.join(stateDirectory, 'app-server-projection.sqlite'))
    assert.ok(size > constants.MAX_STRING_LENGTH, `projection is only ${size} bytes`)

    const second = createAppServer({ runtime, queueCapacity: 16, projects, stateDirectory })
    const reload = await connect(second)
    const after = (await reload('events/read', { threadId: threadIds[0] })).events as unknown[]
    // Not deepEqual on the arrays: a failure would try to print 100 MB of text.
    assert.ok(JSON.stringify(after.slice(0, before.length)) === JSON.stringify(before), 'history survives a restart')
    await startTurn(reload, 'after-reload', 'Fix the failing build')
    await second.shutdown('test')
  } finally {
    await rm(stateDirectory, { recursive: true, force: true })
  }
})
