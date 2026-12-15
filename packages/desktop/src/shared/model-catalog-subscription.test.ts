import assert from 'node:assert/strict'
import test from 'node:test'
import type { ModelsChangedEvent, ModelsListResult } from '@noop-build/agent-runtime-contracts'
import { subscribeModelCatalog, type DesktopModelsBridge } from './model-catalog-subscription'

function fakeBridge() {
  const pending: Array<(result: ModelsListResult) => void> = []
  const listeners = new Set<(event: ModelsChangedEvent) => void>()
  let listCalls = 0
  const bridge: DesktopModelsBridge = {
    list: () => {
      listCalls += 1
      return new Promise((resolve) => pending.push(resolve))
    },
    refresh: async () => {},
    onChanged: (callback) => {
      listeners.add(callback)
      return () => listeners.delete(callback)
    },
  }
  return {
    bridge,
    get listCalls() {
      return listCalls
    },
    get listeners() {
      return listeners.size
    },
    emit: (revision: number) => {
      for (const listener of listeners) listener({ revision, harnesses: ['opencode'] })
    },
    resolveNext: async (revision: number) => {
      pending.shift()!({ revision, entries: [] })
      await new Promise((resolve) => setImmediate(resolve))
    },
  }
}

test('lists on subscribe and collapses changes during a list into one follow-up', async () => {
  const fake = fakeBridge()
  const revisions: number[] = []
  const unsubscribe = subscribeModelCatalog(fake.bridge, (r) => revisions.push(r.revision))
  assert.equal(fake.listCalls, 1)
  fake.emit(2)
  fake.emit(3)
  fake.emit(4)
  assert.equal(fake.listCalls, 1)
  await fake.resolveNext(1)
  assert.equal(fake.listCalls, 2)
  await fake.resolveNext(4)
  assert.deepEqual(revisions, [1, 4])
  assert.equal(fake.listCalls, 2)
  unsubscribe()
  assert.equal(fake.listeners, 0)
})

test('skips results whose revision did not move and stops after unsubscribe', async () => {
  const fake = fakeBridge()
  const revisions: number[] = []
  const unsubscribe = subscribeModelCatalog(fake.bridge, (r) => revisions.push(r.revision))
  await fake.resolveNext(5)
  fake.emit(5)
  await fake.resolveNext(5)
  assert.deepEqual(revisions, [5])
  fake.emit(6)
  unsubscribe()
  await fake.resolveNext(6)
  assert.deepEqual(revisions, [5])
})

test('reports list failures without throwing and recovers on the next change', async () => {
  const errors: unknown[] = []
  const revisions: number[] = []
  let fail = true
  const listeners = new Set<(event: ModelsChangedEvent) => void>()
  const bridge: DesktopModelsBridge = {
    list: async () => {
      if (fail) throw new Error('main not ready')
      return { revision: 1, entries: [] }
    },
    refresh: async () => {},
    onChanged: (callback) => {
      listeners.add(callback)
      return () => listeners.delete(callback)
    },
  }
  subscribeModelCatalog(bridge, (r) => revisions.push(r.revision), (e) => errors.push(e))
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(errors.length, 1)
  fail = false
  for (const listener of listeners) listener({ revision: 1, harnesses: [] })
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(revisions, [1])
})
