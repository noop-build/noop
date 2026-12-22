import assert from 'node:assert/strict'
import test from 'node:test'
import { createAgentProtocolReviewHost } from './review-host'

function fakeCall(turnsByRead: Array<Array<Record<string, unknown>>>) {
  const calls: Array<{ method: string; params: Record<string, unknown> }> = []
  let reads = 0
  const call = async (method: string, params: Record<string, unknown>) => {
    calls.push({ method, params })
    if (method === 'thread/start') return { threadId: 'thread-review' }
    if (method === 'thread/read') {
      const turns = turnsByRead[Math.min(reads, turnsByRead.length - 1)]!
      reads += 1
      return { thread: { threadId: 'thread-review', turns: { data: turns } } }
    }
    return { accepted: true }
  }
  return { call, calls }
}

test('runTurn starts a fresh reviewer thread, waits for the reply and closes it', async () => {
  const { call, calls } = fakeCall([
    [{ turnId: 't1', status: 'inProgress', items: [] }],
    [
      {
        turnId: 't1',
        status: 'completed',
        items: [
          { type: 'agentMessage', phase: 'commentary', text: 'Reading the diff…' },
          { type: 'agentMessage', phase: 'final', text: '{"findings":[]}' },
        ],
      },
    ],
  ])
  const host = createAgentProtocolReviewHost({
    call,
    projectIdForCwd: (cwd) => (cwd === '/repo' ? 'p1' : null),
    accountRefForHarness: (harness) => `agent:${harness}`,
    sleep: async () => undefined,
  })
  const reply = await host.runTurn({ harness: 'cursor', cwd: '/repo', prompt: 'review this' })
  assert.equal(reply.text, '{"findings":[]}')
  assert.deepEqual(calls.map((c) => c.method), ['thread/start', 'turn/start', 'thread/read', 'thread/read', 'thread/close'])
  assert.equal(calls[0]!.params.accountRef, 'agent:cursor')
  assert.equal(calls[0]!.params.projectId, 'p1')
  // The reviewer runs in the repo under review, whatever its project's folder.
  assert.equal(calls[0]!.params.cwd, '/repo')
  await assert.rejects(host.runTurn({ harness: 'cursor', cwd: '/elsewhere', prompt: 'x' }), /No open Noop project/)
})

test('runCodexNativeReview uses review/start and reads the exited review item', async () => {
  const { call, calls } = fakeCall([
    [
      {
        turnId: 'ignored',
        status: 'completed',
        items: [],
      },
    ],
  ])
  let reviewTurnId = ''
  const host = createAgentProtocolReviewHost({
    call: async (method, params) => {
      if (method === 'review/start') reviewTurnId = String(params.turnId)
      if (method === 'thread/read') {
        await call(method, params)
        return {
          thread: {
            turns: {
              data: [
                {
                  turnId: reviewTurnId,
                  status: 'completed',
                  items: [{ type: 'reviewMode', transition: 'exited', review: '- [P1] Bug — /repo/a.ts:1-2' }],
                },
              ],
            },
          },
        }
      }
      return call(method, params)
    },
    projectIdForCwd: () => 'p1',
    accountRefForHarness: () => 'codex-account',
    sleep: async () => undefined,
  })
  const reply = await host.runCodexNativeReview!({ cwd: '/repo', target: { type: 'uncommittedChanges' } })
  assert.equal(reply.text, '- [P1] Bug — /repo/a.ts:1-2')
  assert.deepEqual(calls.map((c) => c.method), ['thread/start', 'review/start', 'thread/read', 'thread/close'])
})

test('runTurn answers the reviewer thread approvals itself so the review completes', async () => {
  const choices = [
    { choiceId: 'allow_once', label: 'Allow', decision: 'allow', scope: 'once', interruptsTurn: false },
    { choiceId: 'allow_always', label: 'Always', decision: 'allow', scope: 'session', interruptsTurn: false },
    { choiceId: 'reject_once', label: 'Reject', decision: 'deny', scope: 'once', interruptsTurn: true },
  ]
  // The real events/read wire shape: each entry wraps the event.
  const approval = (approvalId: string, command: string, status = 'pending') => ({
    cursor: `c-${approvalId}-${status}`,
    event: { type: 'approval.changed', approval: {
      approvalId,
      threadId: 'thread-review',
      turnId: 't1',
      itemId: `item-${approvalId}`,
      status,
      requestedAt: '2026-11-19T00:00:00.000Z',
      action: { type: 'toolCall', tool: { name: 'bash' }, arguments: { command } },
      choices,
    } },
  })
  const responses = new Map<string, string>()
  const calls: string[] = []
  const eventCursors: Array<unknown> = []
  const call = async (method: string, params: Record<string, unknown>) => {
    calls.push(method)
    if (method === 'thread/start') return { threadId: 'thread-review' }
    if (method === 'events/read') {
      eventCursors.push(params.cursor)
      return params.cursor
        ? { cursor: '4', events: [] }
        : {
            cursor: '3',
            events: [
              { type: 'item.changed', item: {} },
              approval('a1', 'git -C personal-site show fc3f3b0'),
              approval('a2', 'rm -rf x'),
              approval('a3', 'echo hi > f'),
            ],
          }
    }
    if (method === 'approval/respond') {
      responses.set(String(params.approvalId), String(params.choiceId))
      return { accepted: true }
    }
    if (method === 'thread/read') {
      const done = responses.size === 3
      return {
        thread: {
          threadId: 'thread-review',
          status: done ? { state: 'idle', blockers: [] } : { state: 'active', blockers: ['approval'] },
          turns: {
            data: [
              done
                ? { turnId: 't1', status: 'completed', items: [{ type: 'agentMessage', text: '{"findings":[]}' }] }
                : { turnId: 't1', status: 'inProgress', items: [] },
            ],
          },
        },
      }
    }
    return { accepted: true }
  }
  const host = createAgentProtocolReviewHost({
    call,
    projectIdForCwd: () => 'p1',
    accountRefForHarness: (harness) => `agent:${harness}`,
    sleep: async () => undefined,
    timeoutMs: 60_000,
  })
  const reply = await host.runTurn({ harness: 'copilot', cwd: '/repo', prompt: 'review this' })
  assert.equal(reply.text, '{"findings":[]}')
  assert.deepEqual(Object.fromEntries(responses), { a1: 'allow_once', a2: 'reject_once', a3: 'reject_once' })
  assert.deepEqual(reply.approvals, {
    allowed: 1,
    denied: 2,
    answered: [
      { decision: 'allow', subject: 'git -C personal-site show fc3f3b0' },
      { decision: 'deny', subject: 'rm -rf x' },
      { decision: 'deny', subject: 'echo hi > f' },
    ],
  })
  assert.equal(calls.filter((m) => m === 'approval/respond').length, 3)
  assert.equal(eventCursors[0], undefined)
  assert.equal(calls.at(-1), 'thread/close')
})
