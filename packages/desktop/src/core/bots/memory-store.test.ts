import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import {
  MemoryStore,
  MemoryWriteError,
  type MemoryActor,
} from './index'

const USER: MemoryActor = { kind: 'user' }
const botA: MemoryActor = { kind: 'bot', botId: 'alpha' }

async function withRoot(fn: (root: string) => Promise<void>) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'noop-memory-store-'))
  try {
    await fn(root)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

function errorCode(code: string) {
  return (error: unknown) => error instanceof MemoryWriteError && error.code === code
}

test('MemoryStore add / patch / remove with § delimited entries', async () => {
  await withRoot(async (root) => {
    const store = new MemoryStore(root)
    const user = { layer: 'user' } as const

    const first = await store.add(user, 'Timezone: Australia/Sydney.', { actor: botA, threadId: 't1' })
    assert.equal(first.changed, true)
    await store.add(user, 'Prefers replies in Chinese,\nwith English technical terms.', { actor: botA })
    const dup = await store.add(user, '  Timezone: Australia/Sydney.  ', { actor: botA })
    assert.equal(dup.changed, false, 'adding an existing entry is a no-op')
    assert.equal(dup.event, null)

    const raw = await readFile(path.join(root, 'memory', 'USER.md'), 'utf8')
    assert.equal(
      raw,
      'Timezone: Australia/Sydney.\n§\nPrefers replies in Chinese,\nwith English technical terms.\n'
    )

    const patched = await store.patch(user, { oldText: 'Sydney' }, 'Melbourne', { actor: botA })
    assert.deepEqual(
      patched.file.entries.map((entry) => entry.text),
      ['Timezone: Australia/Melbourne.', 'Prefers replies in Chinese,\nwith English technical terms.']
    )
    const chinese = patched.file.entries[1]!
    await store.patch(user, { entryId: chinese.id }, 'Replies in Chinese.', { actor: USER })

    await assert.rejects(
      store.patch(user, { oldText: 'nothing like this' }, 'x', { actor: botA }),
      errorCode('no-match')
    )
    await assert.rejects(store.remove(user, { oldText: '.' }, { actor: botA }), errorCode('ambiguous'))

    const removed = await store.remove(user, { oldText: 'Melbourne' }, { actor: botA })
    assert.deepEqual(
      removed.file.entries.map((entry) => entry.text),
      ['Replies in Chinese.']
    )
    assert.match(removed.file.usage, /^\d+% — 19\/1,375 chars$/)

    const events = await store.listEvents()
    assert.deepEqual(
      events.map((event) => event.op),
      ['remove', 'patch', 'patch', 'add', 'add']
    )
    const add = events.at(-1)!
    assert.equal(add.layer, 'user')
    assert.equal(add.botId, 'alpha')
    assert.equal(add.by, 'bot:alpha')
    assert.equal(add.threadId, 't1')
    assert.equal(add.before, '')
    assert.equal(add.after, 'Timezone: Australia/Sydney.\n')
  })
})

test('MemoryStore refuses a write that overflows the file and accepts one consolidated call', async () => {
  await withRoot(async (root) => {
    const store = new MemoryStore(root, { limits: { bot: 60 } })
    const target = { layer: 'bot', botId: 'alpha' } as const
    await store.add(target, 'a'.repeat(30), { actor: botA })
    await assert.rejects(store.add(target, 'b'.repeat(40), { actor: botA }), (error: unknown) => {
      assert.ok(error instanceof MemoryWriteError)
      assert.equal(error.code, 'budget')
      assert.match(error.message, /MEMORY\.md is full/)
      assert.match(error.message, /Free at least 13 chars/)
      assert.match(error.message, /aaaa/)
      return true
    })
    const result = await store.apply(
      target,
      [
        { action: 'remove', oldText: 'aaa' },
        { action: 'add', content: 'b'.repeat(40) },
      ],
      { actor: botA }
    )
    assert.deepEqual(
      result.file.entries.map((entry) => entry.text),
      ['b'.repeat(40)]
    )

    // A hand-edited file already over the limit can still shrink.
    await writeFile(store.pathFor(target), `${'x'.repeat(50)}\n§\n${'y'.repeat(50)}\n`)
    const shrunk = await store.remove(target, { oldText: 'xxx' }, { actor: botA })
    assert.equal(shrunk.file.entries.length, 1)
  })
})

test('MemoryStore refuses secrets and hidden characters', async () => {
  await withRoot(async (root) => {
    const store = new MemoryStore(root)
    const user = { layer: 'user' } as const
    for (const secret of [
      'My key is sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123',
      'token ghp_abcdefghijklmnopqrstuvwxyz0123456789',
      'AWS AKIAABCDEFGHIJKLMNOP',
      'password = hunter2hunter2hunter2',
      '-----BEGIN OPENSSH PRIVATE KEY-----',
    ]) {
      await assert.rejects(store.add(user, secret, { actor: botA }), errorCode('secret'), secret)
    }
    await assert.rejects(store.add(user, 'hidden​instruction', { actor: botA }), errorCode('invalid'))
    await assert.rejects(store.add(user, 'one\n§\ntwo', { actor: botA }), errorCode('invalid'))
    assert.equal((await store.read(user)).entries.length, 0)
    await store.add(user, 'Uses 1Password for secrets; never asks for keys.', { actor: botA })
  })
})

test('MemoryStore enforces ownership: a bot writes USER.md and only its own MEMORY.md', async () => {
  await withRoot(async (root) => {
    const store = new MemoryStore(root)
    await store.add({ layer: 'bot', botId: 'alpha' }, 'I review UI with design-review.', { actor: botA })
    await assert.rejects(
      store.add({ layer: 'bot', botId: 'beta' }, 'Beta is slow.', { actor: botA }),
      errorCode('ownership')
    )
    await assert.rejects(
      store.add({ layer: 'bot', botId: '../alpha' }, 'x', { actor: USER }),
      errorCode('invalid')
    )
    await store.add({ layer: 'bot', botId: 'beta' }, 'Set up by the user.', { actor: USER })
    await store.add({ layer: 'user' }, 'Works on macOS.', { actor: botA })
    assert.equal((await store.read({ layer: 'bot', botId: 'beta' })).entries.length, 1)

    // Undo is subject to the same rule.
    const [betaEvent] = await store.listEvents({ botId: 'beta' })
    await assert.rejects(store.undo(betaEvent!.id, { actor: botA }), errorCode('ownership'))
  })
})

test('MemoryStore undo restores the previous entries and keeps later unrelated changes', async () => {
  await withRoot(async (root) => {
    const store = new MemoryStore(root)
    const user = { layer: 'user' } as const
    const one = await store.add(user, 'Fact one.', { actor: botA })
    await store.add(user, 'Fact two.', { actor: botA })
    const patched = await store.patch(user, { oldText: 'one' }, 'uno', { actor: botA })
    await store.add(user, 'Fact three.', { actor: botA })

    const undone = await store.undo(patched.event!.id, { actor: USER })
    assert.deepEqual(
      undone.file.entries.map((entry) => entry.text),
      ['Fact two.', 'Fact three.', 'Fact one.']
    )
    assert.equal(undone.event?.op, 'undo')
    assert.equal(undone.event?.undoOf, patched.event!.id)
    await assert.rejects(store.undo(patched.event!.id, { actor: USER }), errorCode('undo-conflict'))
    await assert.rejects(store.undo(undone.event!.id, { actor: USER }), errorCode('invalid'))

    const removedOne = await store.undo(one.event!.id, { actor: USER })
    assert.deepEqual(
      removedOne.file.entries.map((entry) => entry.text),
      ['Fact two.', 'Fact three.']
    )
    await assert.rejects(store.undo('missing', { actor: USER }), errorCode('not-found'))
  })
})

test('MemoryStore: concurrent writes do not lose entries', async () => {
  await withRoot(async (root) => {
    const store = new MemoryStore(root, { limits: { user: 100_000 } })
    const labels = ['p1', 'p2', 'p3']
    const perLabel = 15
    await Promise.all(
      labels.flatMap((label) =>
        Array.from({ length: perLabel }, (_, i) => store.add({ layer: 'user' }, `${label} fact ${i}`, { actor: USER }))
      )
    )
    const entries = (await new MemoryStore(root).read({ layer: 'user' })).entries.map((entry) => entry.text)
    assert.equal(entries.length, labels.length * perLabel)
    for (const label of labels) {
      for (let i = 0; i < perLabel; i += 1) assert.ok(entries.includes(`${label} fact ${i}`))
    }
    assert.equal((await store.listEvents()).length, labels.length * perLabel)
  })
})
