import assert from 'node:assert/strict'
import test from 'node:test'
import { createAppServer } from '@noop-build/app-server'
import type { AgentRuntime, ModelsListResult } from '@noop-build/agent-runtime-contracts'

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
  async snapshot() {
    return {} as never
  },
  async shutdown() {},
}

async function client(models?: Parameters<typeof createAppServer>[0]['models']) {
  const appServer = createAppServer({ runtime, queueCapacity: 16, ...(models ? { models } : {}) })
  const c = appServer.createInProcessClient('c1')
  let id = 0
  const call = async (method: string, params: unknown) =>
    (await c.request({ jsonrpc: '2.0', id: ++id, method, params } as never)) as {
      result?: ModelsListResult
      error?: { message: string }
    }
  await call('initialize', { protocolVersion: '1', clientInfo: { name: 'test', version: '0' } })
  await c.notify({ jsonrpc: '2.0', method: 'initialized' } as never)
  return call
}

test('models/list without a catalog reports the asked harness as unsupported', async () => {
  const call = await client()
  assert.deepEqual((await call('models/list', { harness: 'grok' })).result, {
    revision: 0,
    entries: [{ harness: 'grok', status: 'unsupported', models: [] }],
  })
  assert.deepEqual((await call('models/list', {})).result, { revision: 0, entries: [] })
})

test('models/list answers from an injected catalog, validated against the schema', async () => {
  const seen: unknown[] = []
  const call = await client({
    list: (params) => {
      seen.push(params)
      return {
        revision: 3,
        entries: [
          {
            harness: 'codex',
            accountRef: 'acct-1',
            status: 'ready',
            refreshedAt: '2026-11-19T00:00:00.000Z',
            models: [
              {
                id: 'codex/openai/gpt-6.1-terra',
                harness: 'codex',
                provider: 'openai',
                model: 'gpt-6.1-terra',
                displayName: 'GPT-6.1 Terra',
                capabilities: { reasoning: true, reasoningEfforts: ['low'], images: true },
                source: 'api',
                isDefault: true,
                accountRef: 'acct-1',
              },
            ],
          },
        ],
      }
    },
  })
  const response = await call('models/list', { harness: 'codex' })
  assert.equal(response.error, undefined, response.error?.message)
  assert.equal(response.result!.revision, 3)
  assert.equal(response.result!.entries[0]!.models[0]!.id, 'codex/openai/gpt-6.1-terra')
  assert.deepEqual(seen, [{ harness: 'codex' }])
})
