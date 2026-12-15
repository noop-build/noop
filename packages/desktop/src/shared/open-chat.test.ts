import assert from 'node:assert/strict'
import { test } from 'node:test'
import { isDesktopProjectId, openChatInProject, type OpenChatDeps } from './open-chat'

const CWD_REF = `cwd:${Buffer.from('/Users/me/.noop-profiles/dev/worktrees/repo/ui-polish-7a5f36').toString('hex')}`

function fakeDeps(overrides: Partial<OpenChatDeps> = {}) {
  const calls: string[] = []
  const placed: Record<string, string> = {}
  const deps: OpenChatDeps = {
    cloudProjectIds: [],
    activeCloudProjectId: null,
    async selectCloudProject(projectId) {
      calls.push(`cloud:${projectId}`)
    },
    botIdOfThread: () => null,
    async ensureBotProject(botId) {
      calls.push(`ensure:${botId}`)
      return `local-bot-${botId}`
    },
    currentProjectId: 'local-ff595f729991',
    async selectProject(projectId) {
      // main's desktop:select-workspace check.
      if (!isDesktopProjectId(projectId)) throw new Error('Desktop project selection is invalid.')
      calls.push(`project:${projectId}`)
    },
    placeThread(threadId, projectId) {
      placed[threadId] = projectId
    },
    async selectThread(threadId) {
      calls.push(`thread:${threadId}`)
    },
    ...overrides,
  }
  return { deps, calls, placed }
}

test('a cwd: ref is not a Desktop projectId', () => {
  assert.equal(isDesktopProjectId('local-ff595f729991'), true)
  assert.equal(isDesktopProjectId(CWD_REF), false)
})

test('a legacy cwd: team member chat opens in its bot project and never reaches project selection', async () => {
  const { deps, calls, placed } = fakeDeps({ botIdOfThread: (id) => (id === 'worker' ? 'ui-polish' : null) })
  await openChatInProject(deps, 'worker', CWD_REF)
  assert.deepEqual(calls, ['ensure:ui-polish', 'project:local-bot-ui-polish', 'thread:worker'])
  assert.deepEqual(placed, { worker: 'local-bot-ui-polish' })
  assert.ok(!calls.some((c) => c.includes('cwd:')))
})

test('a cwd: chat with no bot (a CLI chat in a bare folder) opens in the current project', async () => {
  const { deps, calls, placed } = fakeDeps()
  await openChatInProject(deps, 'cli-chat', CWD_REF)
  assert.deepEqual(calls, ['thread:cli-chat'])
  assert.deepEqual(placed, { 'cli-chat': 'local-ff595f729991' })
})

test('a member chat that keeps its bot project opens there like any chat', async () => {
  const { deps, calls, placed } = fakeDeps({ botIdOfThread: () => 'helper' })
  await openChatInProject(deps, 'member', 'local-bot-helper')
  assert.deepEqual(calls, ['ensure:helper', 'project:local-bot-helper', 'thread:member'])
  assert.deepEqual(placed, {})
  const same = fakeDeps({ currentProjectId: 'local-x' })
  await openChatInProject(same.deps, 't', 'local-x')
  assert.deepEqual(same.calls, ['thread:t'])
})

test('a cloud chat switches cloud projects', async () => {
  const { deps, calls } = fakeDeps({ cloudProjectIds: ['cloud-1'] })
  await openChatInProject(deps, 't', 'cloud-1')
  assert.deepEqual(calls, ['cloud:cloud-1', 'thread:t'])
})
