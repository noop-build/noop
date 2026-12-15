import assert from 'node:assert/strict'
import { test } from 'node:test'
import { threadBelongsToProject, threadOwnerProjectId } from './thread-ownership'

const legacyWorker = { threadId: 't-worker', projectId: 'cwd:2f55736572732f6a' }

test('a thread belongs to its own projectId by default', () => {
  assert.equal(threadOwnerProjectId({ threadId: 't1', projectId: 'local-abc' }), 'local-abc')
  assert.equal(threadBelongsToProject({ threadId: 't1', projectId: 'local-abc' }, 'local-abc'), true)
  assert.equal(threadBelongsToProject(legacyWorker, 'local-abc'), false)
})

test('a legacy cwd: chat opened from a project is listed under that project, not bounced away', () => {
  const placed = { 't-worker': 'local-ff595f729991' }
  assert.equal(threadOwnerProjectId(legacyWorker, placed), 'local-ff595f729991')
  assert.equal(threadBelongsToProject(legacyWorker, 'local-ff595f729991', placed), true)
  assert.equal(threadBelongsToProject(legacyWorker, 'cwd:2f55736572732f6a', placed), false)
  // Other threads are untouched.
  assert.equal(threadBelongsToProject({ threadId: 't2', projectId: 'local-x' }, 'local-x', placed), true)
})
