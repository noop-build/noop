import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { createAppServer } from '@noop-build/app-server'
import {
  EXECUTION_PROFILE_VERSION,
  type AgentApproval,
  type AgentRuntime,
  type RuntimeCommandIntent,
  type RuntimeEventBatch,
} from '@noop-build/agent-runtime-contracts'
import { createCommandApprovalRuleFile } from './command-approval-rule-file.ts'

function fakeRuntime() {
  const dispatched: RuntimeCommandIntent[] = []
  const pending: RuntimeEventBatch[] = []
  let sequence = 0
  const runtime: AgentRuntime = {
    async dispatch(intent) {
      dispatched.push(intent)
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
    async *events() {
      while (pending.length) yield pending.shift()!
    },
    async snapshot() {
      return {} as never
    },
    async shutdown() {},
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
              reason: 'Needs network access.',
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
  return { runtime, dispatched, emitApproval }
}

test('App Server offers, stores and applies Noop command approval rules', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'noop-auto-approve-'))
  try {
    const { runtime, dispatched, emitApproval } = fakeRuntime()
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
    await call('initialize', {
      protocolVersion: '1',
      clientInfo: { name: 'test', title: 'Test', version: '0' },
    })
    await client.notify({ jsonrpc: '2.0', method: 'initialized' } as never)
    const { threadId } = (await call('thread/start', { projectId: 'p1', idempotencyKey: 'k1' })) as { threadId: string }
    const approvals = async () => {
      const read = (await call('events/read', { threadId })) as {
        events: Array<{ event: { type: string; approval?: AgentApproval } }>
      }
      const latest = new Map<string, AgentApproval>()
      for (const { event } of read.events) {
        if (event.type === 'approval.changed' && event.approval) latest.set(event.approval.approvalId, event.approval)
      }
      return [...latest.values()]
    }

    // 1. No rule yet: the approval is pending and offers "always allow `pnpm test`".
    emitApproval(threadId, 'pnpm test --filter desktop')
    const [first] = await approvals()
    assert.equal(first!.status, 'pending')
    assert.equal(first!.reason, 'Needs network access.')
    const ruleChoice = first!.choices.find((choice) => choice.choiceId === 'noop-rule-project')
    assert.equal(ruleChoice?.label, 'Always allow `pnpm test` in this project')

    // 2. The user picks it: the rule is stored, the driver gets its own allow-once.
    await call('approval/respond', {
      threadId,
      approvalId: first!.approvalId,
      choiceId: 'noop-rule-project',
      idempotencyKey: 'k2',
    })
    assert.deepEqual(rules.list().map((rule) => rule.prefix), [['pnpm', 'test']])
    const answer = dispatched.at(-1)!.command as { kind: string; response: { choiceId: string } }
    assert.equal(answer.kind, 'approval.respond')
    assert.equal(answer.response.choiceId, 'allow-once')

    // 3. A matching command is auto-approved and marked in the transcript.
    emitApproval(threadId, 'pnpm test --watch=false')
    const auto = (await approvals()).at(-1)!
    assert.equal(auto.status, 'resolved')
    assert.equal(auto.autoApprovedByRule, 'pnpm test')
    await new Promise((resolve) => setImmediate(resolve))
    const autoAnswer = dispatched.at(-1)!.command as { kind: string; approvalId: string; response: { choiceId: string } }
    assert.equal(autoAnswer.kind, 'approval.respond')
    assert.equal(autoAnswer.approvalId, 'req-2')
    assert.equal(autoAnswer.response.choiceId, 'allow-once')

    // 4. Look-alike and chained commands still ask.
    for (const command of ['pnpm testx', 'pnpm test; rm -rf /']) {
      emitApproval(threadId, command)
      const latest = (await approvals()).at(-1)!
      assert.equal(latest.status, 'pending', command)
      assert.equal(latest.autoApprovedByRule, undefined)
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
