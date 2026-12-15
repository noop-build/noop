import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rename, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { ModelCatalogFileWatcher } from './watch.ts'

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

async function waitFor(check: () => boolean, label: string) {
  const deadline = Date.now() + 3000
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`)
    await sleep(20)
  }
}

async function withTempDir(run: (dir: string) => Promise<void>) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'noop-model-watch-'))
  try {
    await run(dir)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

test('a file is seen when created, modified, atomically replaced and deleted', () =>
  withTempDir(async (dir) => {
    const watcher = new ModelCatalogFileWatcher({ debounceMs: 60 })
    const file = path.join(dir, 'models.json')
    let changes = 0
    watcher.update('pi', [file], () => (changes += 1))
    await sleep(100)
    // Each step must report at least one change (late FSEvents may add a duplicate; harmless).
    const expectChange = async (label: string, action: () => Promise<void>) => {
      const before = changes
      await action()
      await waitFor(() => changes > before, label)
      await sleep(250)
    }

    await expectChange('create', () => writeFile(file, '{}'))
    await expectChange('modify', () => writeFile(file, '{"a":1}'))
    await expectChange('atomic replace', async () => {
      const tmp = path.join(dir, '.models.json.tmp')
      await writeFile(tmp, '{"a":2}')
      await rename(tmp, file)
    })
    await expectChange('modify after replace', () => writeFile(file, '{"a":3}'))
    await expectChange('delete', () => rm(file))

    // Unrelated files in the same directory are ignored.
    const settled = changes
    await writeFile(path.join(dir, 'other.txt'), 'x')
    await sleep(400)
    assert.equal(changes, settled)
    watcher.close()
  }))

test('bursts are debounced into one change', () =>
  withTempDir(async (dir) => {
    const watcher = new ModelCatalogFileWatcher({ debounceMs: 80 })
    const file = path.join(dir, 'config.toml')
    let changes = 0
    watcher.update('grok', [file], () => (changes += 1))
    await sleep(100)
    for (let i = 0; i < 5; i += 1) await writeFile(file, String(i))
    await waitFor(() => changes >= 1, 'burst')
    await sleep(300)
    assert.equal(changes, 1)
    watcher.close()
  }))

test('a missing parent directory is watched through its ancestor and re-armed once created', () =>
  withTempDir(async (dir) => {
    const watcher = new ModelCatalogFileWatcher({ debounceMs: 40 })
    const file = path.join(dir, 'agent', 'models.json')
    let changes = 0
    watcher.update('pi', [file], () => (changes += 1))
    await sleep(100)
    await mkdir(path.join(dir, 'agent'))
    await waitFor(() => changes >= 1, 'parent created')
    await sleep(200) // re-arm onto the new directory
    const before = changes
    await writeFile(file, '{}')
    await waitFor(() => changes > before, 'file in new parent')
    watcher.close()
  }))

test('a non-existent root never throws, and close/update stop watching', () =>
  withTempDir(async (dir) => {
    const watcher = new ModelCatalogFileWatcher({ debounceMs: 40 })
    watcher.update('x', ['/definitely/not/here/config.json'], () => undefined)
    let changes = 0
    const file = path.join(dir, 'a.json')
    watcher.update('a', [file], () => (changes += 1))
    assert.ok(watcher.watcherCount >= 1)
    watcher.update('a', [], () => undefined)
    watcher.update('x', [], () => undefined)
    assert.equal(watcher.watcherCount, 0)
    watcher.update('a', [file], () => (changes += 1))
    watcher.close()
    assert.equal(watcher.watcherCount, 0)
    await writeFile(file, '{}')
    await sleep(200)
    assert.equal(changes, 0)
  }))

test('the watcher cap is respected', () =>
  withTempDir(async (dir) => {
    const watcher = new ModelCatalogFileWatcher({ debounceMs: 40, maxWatchers: 2 })
    for (const name of ['a', 'b', 'c']) await mkdir(path.join(dir, name))
    watcher.update(
      'k',
      ['a', 'b', 'c'].map((name) => path.join(dir, name, 'f.json')),
      () => undefined
    )
    assert.equal(watcher.watcherCount, 2)
    watcher.close()
  }))
