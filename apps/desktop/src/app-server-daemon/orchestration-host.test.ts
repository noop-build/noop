import assert from 'node:assert/strict'
import { test } from 'node:test'
import { reviewProjectRoot, workerThreadStartParams } from './orchestration-host'

test('a member recruited with --repo starts with its bot project and its work folder, not a cwd: project', () => {
  assert.deepEqual(
    workerThreadStartParams({ projectId: 'local-bot', cwd: '/work/tree', accountRef: 'codex:a', modelRef: null, idempotencyKey: 'k' }),
    { projectId: 'local-bot', cwd: '/work/tree', accountRef: 'codex:a', idempotencyKey: 'k-thread' }
  )
  // A member in its bot's folder sends no cwd; the daemon fills the bot folder in.
  assert.deepEqual(workerThreadStartParams({ projectId: 'local-bot', cwd: null, idempotencyKey: 'k' }), {
    projectId: 'local-bot',
    idempotencyKey: 'k-thread',
  })
})

test('review from a member in a work folder roots there, though its thread belongs to the leader or bot project', async () => {
  const roots: Record<string, string> = { 'local-leader': '/bots/leader' }
  const projectRoot = async (projectId: string) => roots[projectId] ?? null
  assert.equal(await reviewProjectRoot({ projectId: 'local-leader', workFolder: '/work/tree', projectRoot }), '/work/tree')
  assert.equal(await reviewProjectRoot({ projectId: 'local-leader', workFolder: null, projectRoot }), '/bots/leader')
  assert.equal(await reviewProjectRoot({ projectId: 'missing', workFolder: null, projectRoot }), null)
})
