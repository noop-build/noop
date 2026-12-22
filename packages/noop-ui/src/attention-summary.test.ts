import assert from 'node:assert/strict'
import test from 'node:test'
import { deriveWorkspaceAttentionSummary } from './attention-summary'
import type { AgentThread } from './types'

function makeThread(
  overrides: Partial<AgentThread> & { threadId: string }
): AgentThread {
  return {
    threadId: overrides.threadId,
    projectId: overrides.projectId ?? 'proj-1',
    title: overrides.title,
    preview: overrides.preview ?? '',
    accountRef: overrides.accountRef ?? 'claude:default',
    createdAt: overrides.createdAt ?? '2026-11-12T10:00:00.000Z',
    updatedAt: overrides.updatedAt ?? '2026-11-12T10:00:00.000Z',
    recencyAt: overrides.recencyAt ?? '2026-11-12T10:00:00.000Z',
    status: overrides.status ?? { state: 'idle', blockers: [] },
    turns: overrides.turns,
  } as AgentThread
}

test('deriveWorkspaceAttentionSummary prioritizes userInput questions and formats Claude waiting count + uncommitted files', () => {
  const threads: AgentThread[] = [
    makeThread({
      threadId: 't-ui',
      title: '手机端 UI 设计',
      accountRef: 'claude:acct-1',
      recencyAt: '2026-11-12T12:05:00.000Z',
      status: { state: 'idle', blockers: ['userInput'] },
    }),
    makeThread({
      threadId: 't-approval',
      title: 'Auth middleware refactor',
      accountRef: 'claude:acct-1',
      recencyAt: '2026-11-12T12:04:00.000Z',
      status: { state: 'idle', blockers: ['approval'] },
    }),
    makeThread({
      threadId: 't-q1',
      title: 'API schema review',
      accountRef: 'claude:acct-1',
      recencyAt: '2026-11-12T12:03:00.000Z',
      turns: {
        data: [
          {
            turnId: 'turn-1',
            threadId: 't-q1',
            status: 'completed',
            itemsView: 'full',
            items: [
              {
                itemId: 'm-1',
                turnId: 'turn-1',
                type: 'agentMessage',
                phase: 'final',
                status: 'completed',
                visibility: 'user',
                text: 'Should we keep v1 routes backwards-compatible?',
              },
            ],
          },
        ],
      } as AgentThread['turns'],
    }),
    makeThread({
      threadId: 't-q2',
      title: '中文问题确认',
      accountRef: 'claude:acct-1',
      recencyAt: '2026-11-12T12:02:00.000Z',
      turns: {
        data: [
          {
            turnId: 'turn-2',
            threadId: 't-q2',
            status: 'completed',
            itemsView: 'full',
            items: [
              {
                itemId: 'm-2',
                turnId: 'turn-2',
                type: 'agentMessage',
                phase: 'final',
                status: 'completed',
                visibility: 'user',
                text: '是否需要同时更新移动端布局？',
              },
            ],
          },
        ],
      } as AgentThread['turns'],
    }),
    makeThread({
      threadId: 't-gate',
      title: 'Database migration',
      accountRef: 'claude:acct-1',
      recencyAt: '2026-11-12T12:01:00.000Z',
    }),
  ]

  const summary = deriveWorkspaceAttentionSummary({
    threads,
    workers: [
      {
        dispatchId: 'disp-gate',
        agentId: 'claude',
        threadId: 't-gate',
        status: 'waiting',
      },
    ],
    uncommittedFileCount: 78,
  })

  assert.equal(summary.waitingSessions.length, 5)
  assert.equal(summary.waitingSessions[0]?.threadId, 't-ui')
  assert.equal(summary.waitingSessions[0]?.title, '手机端 UI 设计')
  assert.equal(summary.waitingSessions[0]?.reason, 'Asked a question')
  assert.equal(summary.moreWaitingLabel, 'Claude is waiting in 4 more sessions')
  assert.equal(summary.uncommittedFileCount, 78)
  assert.equal(summary.hasContent, true)
})

test('deriveWorkspaceAttentionSummary uses multi-agent wording when different agents are waiting and ignores stopped workers', () => {
  const threads: AgentThread[] = [
    makeThread({
      threadId: 't-1',
      title: 'Primary question',
      accountRef: 'claude:1',
      status: { state: 'idle', blockers: ['userInput'] },
    }),
    makeThread({
      threadId: 't-2',
      title: 'Codex approval',
      accountRef: 'acct-codex',
      status: { state: 'idle', blockers: ['approval'] },
    }),
    makeThread({
      threadId: 't-3',
      title: 'Hermes question',
      accountRef: 'agent:hermes',
      status: { state: 'idle', blockers: ['userInput'] },
    }),
    makeThread({
      threadId: 't-stopped',
      title: 'Stopped old worker',
      accountRef: 'claude:1',
      status: { state: 'systemError', blockers: [] },
    }),
  ]

  const summary = deriveWorkspaceAttentionSummary({
    threads,
    workers: [
      {
        dispatchId: 'disp-old',
        agentId: 'claude',
        threadId: 't-stopped',
        status: 'stopped',
      },
    ],
  })

  assert.equal(summary.waitingSessions.length, 3)
  assert.equal(summary.moreWaitingLabel, 'Agents are waiting in 2 more sessions')
})
