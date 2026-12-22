import assert from 'node:assert/strict'
import test from 'node:test'
import type { HarnessModel, ModelLister, ModelsChangedEvent } from '@noop-build/agent-runtime-contracts'
import { ModelCatalogService, type ModelCatalogWatcher } from './service.ts'

function model(harness: string, name: string, extra: Partial<HarnessModel> = {}): HarnessModel {
  return {
    id: `${harness}/${harness}/${name}`,
    harness,
    provider: harness,
    model: name,
    displayName: name,
    capabilities: {},
    source: 'cli',
    ...extra,
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const tick = () => new Promise((resolve) => setImmediate(resolve))

test('list answers from the cache at once and loads never-loaded entries in the background', async () => {
  const gate = deferred<HarnessModel[]>()
  let calls = 0
  const catalog = new ModelCatalogService()
  catalog.register({ harness: 'grok', list: () => ((calls += 1), gate.promise) })
  const events: ModelsChangedEvent[] = []
  catalog.onChanged((event) => events.push(event))

  const first = catalog.list()
  assert.equal(first.revision, 0)
  assert.deepEqual(first.entries, [{ harness: 'grok', status: 'loading', models: [] }])
  assert.equal(calls, 1)
  // A second list while loading does not spawn again.
  catalog.list()
  assert.equal(calls, 1)

  gate.resolve([model('grok', 'grok-5')])
  await tick()
  const second = catalog.list()
  assert.equal(second.revision, 1)
  assert.equal(second.entries[0]!.status, 'ready')
  assert.deepEqual(second.entries[0]!.models.map((m) => m.model), ['grok-5'])
  assert.ok(second.entries[0]!.refreshedAt)
  assert.deepEqual(events, [{ revision: 1, harnesses: ['grok'] }])
  assert.equal(calls, 1)
})

test('refresh is single-flight and re-reads once when asked again mid-flight', async () => {
  const gates: Array<ReturnType<typeof deferred<HarnessModel[]>>> = []
  const catalog = new ModelCatalogService()
  catalog.register({
    harness: 'pi',
    list: () => {
      const gate = deferred<HarnessModel[]>()
      gates.push(gate)
      return gate.promise
    },
  })
  const a = catalog.refresh()
  const b = catalog.refresh({ harness: 'pi' })
  void catalog.refresh()
  assert.equal(gates.length, 1)
  gates[0]!.resolve([model('pi', 'a')])
  await Promise.all([a, b])
  await tick()
  assert.equal(gates.length, 2, 'one follow-up read for the requests made mid-flight')
  gates[1]!.resolve([model('pi', 'b')])
  await tick()
  assert.deepEqual(catalog.get('pi')!.models.map((m) => m.model), ['b'])
})

test('a hung lister times out into an error and aborts its signal', async () => {
  let signal: AbortSignal | undefined
  const catalog = new ModelCatalogService({ timeoutMs: 20 })
  catalog.register({
    harness: 'cursor',
    list: (ctx) => {
      signal = ctx.signal
      return new Promise(() => undefined)
    },
  })
  await catalog.refresh()
  const entry = catalog.get('cursor')!
  assert.equal(entry.status, 'error')
  assert.match(entry.error!, /timed out/)
  assert.equal(signal?.aborted, true)
})

test('an error keeps the previous models', async () => {
  let fail = false
  const catalog = new ModelCatalogService()
  catalog.register({
    harness: 'opencode',
    list: async () => {
      if (fail) throw new Error('boom')
      return [model('opencode', 'x')]
    },
  })
  await catalog.refresh()
  fail = true
  await catalog.refresh()
  const entry = catalog.get('opencode')!
  assert.equal(entry.status, 'error')
  assert.equal(entry.error, 'boom')
  assert.deepEqual(entry.models.map((m) => m.model), ['x'])
})

test('changed fires (and revision moves) only when an entry really changed', async () => {
  let models = [model('grok', 'a', { capabilities: { contextWindow: 1, reasoning: true } })]
  const catalog = new ModelCatalogService()
  catalog.register({ harness: 'grok', list: async () => models })
  const events: ModelsChangedEvent[] = []
  catalog.onChanged((event) => events.push(event))
  await catalog.refresh()
  // Same content, different key order and object identity.
  models = [{ ...model('grok', 'a'), capabilities: { reasoning: true, contextWindow: 1 } }]
  await catalog.refresh()
  assert.equal(events.length, 1)
  assert.equal(catalog.revision, 1)
  models = [model('grok', 'b')]
  await catalog.refresh()
  assert.deepEqual(events.map((e) => e.revision), [1, 2])
})

test('stale and invalidated entries refresh on list; fresh ones do not', async () => {
  let now = 0
  let calls = 0
  const catalog = new ModelCatalogService({ staleMs: 1000, now: () => now })
  catalog.register({ harness: 'pi', list: async () => ((calls += 1), [model('pi', 'a')]) })
  await catalog.refresh()
  catalog.list()
  assert.equal(calls, 1)
  now = 1000
  catalog.list()
  assert.equal(calls, 2)
  await tick()
  await catalog.invalidate({ harness: 'pi' })
  assert.equal(calls, 3)
})

test('per-account listers keep one entry per account and drop removed accounts', async () => {
  let accounts = ['local', 'acct-1']
  const seen: Array<string | undefined> = []
  const catalog = new ModelCatalogService()
  catalog.register(
    {
      harness: 'copilot',
      list: async (ctx) => {
        seen.push(ctx.accountRef)
        return [model('copilot', `m-${ctx.accountRef}`)]
      },
    },
    { accounts: () => accounts }
  )
  await catalog.refresh()
  assert.deepEqual(seen.sort(), ['acct-1', 'local'])
  const listed = catalog.list({ harness: 'copilot', accountRef: 'acct-1' })
  assert.equal(listed.entries.length, 1)
  assert.equal(listed.entries[0]!.accountRef, 'acct-1')
  assert.equal(listed.entries[0]!.models[0]!.accountRef, 'acct-1')
  accounts = ['local']
  assert.deepEqual(catalog.list().entries.map((e) => e.accountRef), ['local'])
  assert.equal(catalog.get('copilot', 'acct-1'), undefined)
})

test('unregistered harnesses use the fallback, else report unsupported', async () => {
  const catalog = new ModelCatalogService()
  assert.deepEqual(catalog.list({ harness: 'aider' }).entries, [
    { harness: 'aider', status: 'unsupported', models: [] },
  ])
  const catalog2 = new ModelCatalogService()
  catalog2.registerFallback(
    (harness): ModelLister | undefined =>
      harness === 'nope' ? undefined : { harness, list: async () => [model(harness, 'default')] },
    { harnesses: () => ['aider', 'goose'] }
  )
  catalog2.list()
  await tick()
  const result = catalog2.list()
  assert.deepEqual(
    result.entries.map((e) => [e.harness, e.status, e.models.map((m) => m.model).join()]),
    [
      ['aider', 'ready', 'default'],
      ['goose', 'ready', 'default'],
    ]
  )
  assert.equal(catalog2.list({ harness: 'nope' }).entries[0]!.status, 'unsupported')
  // A real registration replaces the fallback entry.
  catalog2.register({ harness: 'aider', list: async () => [model('aider', 'real')] })
  await catalog2.refresh({ harness: 'aider' })
  assert.deepEqual(catalog2.get('aider')!.models.map((m) => m.model), ['real'])
})

test('watched paths invalidate and re-read their entry; dispose closes the watcher', async () => {
  const watched = new Map<string, { paths: readonly string[]; onChange: () => void }>()
  let closed = false
  const watcher: ModelCatalogWatcher = {
    update: (key, paths, onChange) => {
      if (paths.length === 0) watched.delete(key)
      else watched.set(key, { paths, onChange })
    },
    close: () => {
      closed = true
    },
  }
  let version = 'a'
  const catalog = new ModelCatalogService({ watcher, context: () => ({ projectPath: '/proj' }) })
  catalog.register({
    harness: 'pi',
    list: async () => [model('pi', version)],
    watchPaths: (ctx) => [`${ctx.projectPath}/models.json`],
  })
  await catalog.refresh()
  await tick()
  assert.deepEqual(watched.get('pi')?.paths, ['/proj/models.json'])
  version = 'b'
  watched.get('pi')!.onChange()
  await tick()
  await tick()
  assert.deepEqual(catalog.get('pi')!.models.map((m) => m.model), ['b'])
  catalog.dispose()
  assert.equal(closed, true)
})
