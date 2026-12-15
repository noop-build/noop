import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { createAppServer } from '@noop-build/app-server'
import {
  COMMAND_RULE_CHOICE_PROJECT,
  cwdFromWorkspaceRef,
  EXECUTION_PROFILE_VERSION,
  type AgentApproval,
  type AgentRuntime,
  type ExecutionProfile,
  type RuntimeCommandIntent,
  type RuntimeEventBatch,
} from '@noop-build/agent-runtime-contracts'
import { createCommandApprovalRuleFile } from './command-approval-rule-file.ts'

// Where a thread runs (cwd) and what it belongs to (projectId) are separate:
// a team member recruited with `--repo` belongs to its bot's (or the leader's)
// project and runs in its work folder.
function harness(dir: string) {
  const started: ExecutionProfile[] = []
  const dispatched: RuntimeCommandIntent[] = []
  const pending: RuntimeEventBatch[] = []
  let sequence = 0
  const runtime: AgentRuntime = {
    async dispatch(intent) {
      dispatched.push(intent)
      if (intent.command.kind === 'session.start') started.push(intent.command.executionProfile)
      return {
        accepted: true,
        commandId: intent.commandId,
        ...(intent.command.kind === 'runtime.initialize'
          ? { initialization: { executionAuthority: 'test', runtimeGeneration: { runtimeId: 'test', generation: 1 } } as never }
          : {}),
      }
    },
    async *events() {
      while (pending.length) yield pending.shift()!
    },
    async snapshot() {
      return {} as never
    },
    async shutdown() {},
  }
  const rules = createCommandApprovalRuleFile(path.join(dir, 'approval-rules.json'))
  const appServer = createAppServer({
    runtime,
    queueCapacity: 16,
    projects: [
      {
        projectId: 'p1',
        workspaceRoot: '/repo',
        executionProfile: {
          profileVersion: EXECUTION_PROFILE_VERSION,
          driver: { driverId: 'codex', requiredContractVersion: '1' },
          workspaceRef: 'workspace:p1',
          approvalPolicy: { policyRef: 'default' },
          toolGrants: [],
          mcpServerRefs: [],
          credentialRefs: [],
        },
      },
    ],
    commandApprovalRules: rules,
  })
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
  const emitApproval = (sessionId: string, command: string) => {
    sequence += 1
    pending.push({
      cursor: { value: String(sequence) },
      events: [
        {
          eventId: `e${sequence}`,
          sessionId,
          cursor: String(sequence),
          payload: {
            type: 'approval.requested',
            request: {
              requestRef: `req-${sequence}`,
              itemId: `item-${sequence}`,
              requestedAt: new Date().toISOString(),
              action: { type: 'command', command, actions: [] },
              choices: [
                { choiceId: 'allow-once', label: 'Allow once', decision: 'allow', scope: 'once', interruptsTurn: false },
                { choiceId: 'deny', label: 'Deny', decision: 'deny', scope: 'once', interruptsTurn: false },
              ],
            },
          },
        },
      ],
    } as RuntimeEventBatch)
  }
  const approvals = async (threadId: string) => {
    const read = (await call('events/read', { threadId })) as {
      events: Array<{ event: { type: string; approval?: AgentApproval } }>
    }
    const latest = new Map<string, AgentApproval>()
    for (const { event } of read.events) {
      if (event.type === 'approval.changed' && event.approval) latest.set(event.approval.approvalId, event.approval)
    }
    return [...latest.values()]
  }
  return { started, rules, client, call, emitApproval, approvals }
}

test('thread/start with projectId and cwd keeps the projectId and runs the session in cwd', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'noop-project-cwd-'))
  try {
    const worktree = path.join(dir, 'worktrees', 'ui-polish')
    const botFolder = path.join(dir, 'bots', 'ui-polish')
    await mkdir(worktree, { recursive: true })
    await mkdir(botFolder, { recursive: true })
    const h = harness(dir)
    await h.call('initialize', { protocolVersion: '1', clientInfo: { name: 'test', version: '0' } })
    await h.client.notify({ jsonrpc: '2.0', method: 'initialized' } as never)
    const projectIdOf = async (threadId: unknown) =>
      ((await h.call('thread/read', { threadId })).thread as { projectId: string }).projectId

    // A member in a work folder: belongs to its bot's project, runs in the worktree.
    const worker = await h.call('thread/start', { projectId: 'local-bot', cwd: worktree, idempotencyKey: 'w' })
    assert.equal(await projectIdOf(worker.threadId), 'local-bot')
    assert.equal(cwdFromWorkspaceRef(h.started[0]!.workspaceRef), worktree)

    // The bot's own chat in the same project still runs in the bot folder.
    const own = await h.call('thread/start', { projectId: 'local-bot', cwd: botFolder, idempotencyKey: 'b' })
    assert.equal(await projectIdOf(own.threadId), 'local-bot')
    assert.equal(cwdFromWorkspaceRef(h.started[1]!.workspaceRef), botFolder)

    // A listed project with a member running elsewhere: the catalog entry is not moved.
    const inCatalog = await h.call('thread/start', { projectId: 'p1', cwd: worktree, idempotencyKey: 'p1-w' })
    assert.equal(await projectIdOf(inCatalog.threadId), 'p1')
    assert.equal(cwdFromWorkspaceRef(h.started[2]!.workspaceRef), worktree)
    const plain = await h.call('thread/start', { projectId: 'p1', idempotencyKey: 'p1-plain' })
    assert.equal(await projectIdOf(plain.threadId), 'p1')
    assert.equal(h.started[3]!.workspaceRef, 'workspace:p1')

    // No projectId at all (a CLI chat in a bare folder): the folder's own cwd: project.
    const bare = await h.call('thread/start', { cwd: worktree, idempotencyKey: 'bare' })
    assert.equal(cwdFromWorkspaceRef(await projectIdOf(bare.threadId)), worktree)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test("a thread's project-scoped approval rule roots in the directory it runs in, not its project's folder", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'noop-project-cwd-rule-'))
  try {
    const worktree = path.join(dir, 'worktree')
    await mkdir(worktree, { recursive: true })
    const h = harness(dir)
    await h.call('initialize', { protocolVersion: '1', clientInfo: { name: 'test', version: '0' } })
    await h.client.notify({ jsonrpc: '2.0', method: 'initialized' } as never)
    const { threadId } = (await h.call('thread/start', { projectId: 'p1', cwd: worktree, idempotencyKey: 'k' })) as {
      threadId: string
    }
    h.emitApproval(threadId, 'pnpm test --filter desktop')
    const [first] = await h.approvals(threadId)
    assert.ok(first!.choices.some((choice) => choice.choiceId === COMMAND_RULE_CHOICE_PROJECT))
    await h.call('approval/respond', {
      threadId,
      approvalId: first!.approvalId,
      choiceId: COMMAND_RULE_CHOICE_PROJECT,
      idempotencyKey: 'answer',
    })
    assert.deepEqual(h.rules.list().map((rule) => rule.scope), [{ kind: 'project', root: worktree }])
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
