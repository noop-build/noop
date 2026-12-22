import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { emptySidebarState, SidebarStore } from './sidebar-store'

async function withDir(fn: (dir: string) => Promise<void>) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'noop-sidebar-store-'))
  try {
    await fn(dir)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

test('SidebarStore starts empty, writes patches to sidebar.v1.json, and reads them back', async () => {
  await withDir(async (dir) => {
    const store = new SidebarStore(dir)
    assert.deepEqual(await store.get(), emptySidebarState())

    await store.update({
      sections: [{ id: 'sec-1', name: 'Medical', collapsed: false, botIds: ['bot-a', 'bot-a', 7] }],
      pinnedBotIds: ['bot-b'],
    })
    const next = await store.update({ archivedThreadIds: { thr_1: '2026-11-20T03:00:00Z', bad: 1 } })
    assert.deepEqual(next.sections, [{ id: 'sec-1', name: 'Medical', collapsed: false, botIds: ['bot-a'] }])
    assert.deepEqual(next.pinnedBotIds, ['bot-b'])
    assert.deepEqual(next.archivedThreadIds, { thr_1: '2026-11-20T03:00:00Z' })

    const reread = await new SidebarStore(dir).get()
    assert.deepEqual(reread, next)
    const onDisk = JSON.parse(await readFile(path.join(dir, 'sidebar.v1.json'), 'utf8'))
    assert.deepEqual(onDisk.pinnedBotIds, ['bot-b'])
  })
})

test('SidebarStore treats an unreadable file as empty', async () => {
  await withDir(async (dir) => {
    await writeFile(path.join(dir, 'sidebar.v1.json'), '{not json', 'utf8')
    assert.deepEqual(await new SidebarStore(dir).get(), emptySidebarState())
  })
})
