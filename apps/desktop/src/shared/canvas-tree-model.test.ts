import assert from 'node:assert/strict'
import test from 'node:test'
import type { ThreadReadResponse } from '@noop-build/agent-protocol/generated' with { 'resolution-mode': 'import' }
import {
  buildCanvasTree,
  buildThreadHandoffSummary,
  computeCanvasForestLayout,
  groupNodeId,
  resolveForkParentThreadId,
  threadNodeId,
} from './canvas-tree-model'
import type { CanvasLineageRecord } from './desktop-api'

type TestThread = ThreadReadResponse['thread']

function makeThread(
  overrides: Partial<TestThread> & { threadId: string; projectId: string }
): TestThread {
  const now = overrides.createdAt ?? '2026-11-12T10:00:00.000Z'
  return {
    threadId: overrides.threadId,
    projectId: overrides.projectId,
    title: overrides.title ?? overrides.threadId,
    preview: overrides.preview ?? 'Preview text',
    lifecycle: 'active',
    status: overrides.status ?? { state: 'idle', blockers: [] },
    createdAt: now,
    updatedAt: now,
    recencyAt: overrides.recencyAt ?? now,
    ...(overrides.accountRef ? { accountRef: overrides.accountRef } : {}),
    ...(overrides.parentThreadId
      ? { parentThreadId: overrides.parentThreadId }
      : {}),
    ...(overrides.forkedFromThreadId
      ? { forkedFromThreadId: overrides.forkedFromThreadId }
      : {}),
    ...(overrides.turns ? { turns: overrides.turns } : { turns: { data: [] } }),
  }
}

test('every bot and cloud project has a root node even before any conversations exist', () => {
  const nodes = buildCanvasTree({
    bots: [
      { botId: 'ada', name: 'Ada' },
      { botId: 'bob', name: 'Bob' },
    ],
    threadBots: {},
    projects: [
      { projectId: 'local-ada', root: '/noop/bots/ada/workspace', displayName: 'workspace' },
      { projectId: 'cloud-1', root: 'cloud://cloud-1', displayName: 'Sandbox (Cloud)' },
    ],
    threads: [],
    lineage: {},
  })

  assert.deepEqual(
    nodes.map((n) => ({ id: n.id, kind: n.nodeKind, title: n.title, botId: n.botId, parent: n.parentNodeId })),
    [
      { id: 'group:bot:ada', kind: 'group_root', title: 'Ada', botId: 'ada', parent: null },
      { id: 'group:bot:bob', kind: 'group_root', title: 'Bob', botId: 'bob', parent: null },
      { id: 'group:project:cloud-1', kind: 'group_root', title: 'Sandbox (Cloud)', botId: null, parent: null },
    ]
  )
})

test('handoff creates a child node while fork creates a sibling (including under project root for initial threads)', () => {
  const initial = makeThread({
    threadId: 't-initial',
    projectId: 'local-alpha',
    title: 'Initial exploration',
    createdAt: '2026-11-12T10:00:00.000Z',
  })
  // Forking an initial thread attaches right under the project root as a sibling of t-initial
  const forkedInitial = makeThread({
    threadId: 't-fork-root',
    projectId: 'local-alpha',
    title: 'Fork of initial',
    forkedFromThreadId: 't-initial',
    parentThreadId: 't-initial',
    createdAt: '2026-11-12T10:01:00.000Z',
  })
  // Handing off from t-initial to another bot creates a child node under t-initial
  const childHandoff = makeThread({
    threadId: 't-handoff-1',
    projectId: 'local-beta',
    title: 'Handoff child',
    accountRef: 'claude:local',
    createdAt: '2026-11-12T10:02:00.000Z',
  })
  // Forking the handoff child creates a sibling of t-handoff-1 under t-initial
  const forkedChild = makeThread({
    threadId: 't-handoff-fork',
    projectId: 'local-alpha',
    title: 'Fork of handoff child',
    forkedFromThreadId: 't-handoff-1',
    createdAt: '2026-11-12T10:03:00.000Z',
  })

  const lineage: Record<string, CanvasLineageRecord> = {
    't-handoff-1': {
      threadId: 't-handoff-1',
      projectId: 'local-alpha',
      parentThreadId: 't-initial',
      relation: 'handoff',
      forkedFromThreadId: null,
      forkedFromTurnId: null,
      handoffFromTurnId: 'turn-1',
      handoffSummary: null,
      createdAt: '2026-11-12T10:02:00.000Z',
    },
  }

  assert.equal(
    resolveForkParentThreadId({
      sourceThreadId: 't-initial',
      threads: [initial, forkedInitial, childHandoff, forkedChild],
      lineage,
    }),
    null
  )
  assert.equal(
    resolveForkParentThreadId({
      sourceThreadId: 't-handoff-1',
      threads: [initial, forkedInitial, childHandoff, forkedChild],
      lineage,
    }),
    't-initial'
  )

  const nodes = buildCanvasTree({
    bots: [
      { botId: 'ada', name: 'Ada' },
      { botId: 'bob', name: 'Bob' },
    ],
    threadBots: { 't-initial': 'ada', 't-fork-root': 'ada', 't-handoff-1': 'bob', 't-handoff-fork': 'bob' },
    projects: [],
    threads: [initial, forkedInitial, childHandoff, forkedChild],
    lineage,
  })

  const byId = new Map(nodes.map((n) => [n.id, n]))
  assert.equal(
    byId.get(threadNodeId('t-initial'))?.parentNodeId,
    groupNodeId('bot:ada')
  )
  assert.equal(
    byId.get(threadNodeId('t-fork-root'))?.parentNodeId,
    groupNodeId('bot:ada')
  )
  // The tree is grouped by its root chat's bot, so Bob's handoff child stays under Ada.
  assert.equal(byId.get(threadNodeId('t-handoff-1'))?.groupId, 'bot:ada')
  assert.equal(byId.get(threadNodeId('t-fork-root'))?.nodeKind, 'fork')

  assert.equal(
    byId.get(threadNodeId('t-handoff-1'))?.parentNodeId,
    threadNodeId('t-initial')
  )
  assert.equal(byId.get(threadNodeId('t-handoff-1'))?.nodeKind, 'handoff')

  assert.equal(
    byId.get(threadNodeId('t-handoff-fork'))?.parentNodeId,
    threadNodeId('t-initial')
  )
  assert.equal(byId.get(threadNodeId('t-handoff-fork'))?.nodeKind, 'fork')

  const layout = computeCanvasForestLayout(nodes)
  assert.equal(layout.nodes.length, 6)
  assert.equal(layout.edges.length, 4)

  // Verify zero horizontal overlap between sibling nodes at the same depth
  const depth1 = layout.nodes.filter((n) => n.depth === 1)
  assert.equal(depth1.length, 2)
  assert.ok(depth1[0]!.x + depth1[0]!.width < depth1[1]!.x)
})

test('buildThreadHandoffSummary respects upToTurnId truncation', () => {
  const thread = makeThread({
    threadId: 't-1',
    projectId: 'local-alpha',
    title: 'Refactor sidebar',
    turns: {
      data: [
        {
          turnId: 'turn-1',
          threadId: 't-1',
          status: 'completed',
          startedAt: '2026-11-12T10:00:00.000Z',
          completedAt: '2026-11-12T10:00:10.000Z',
          items: [
            {
              itemId: 'u-1',
              turnId: 'turn-1',
              type: 'userMessage',
              status: 'completed',
              content: [{ type: 'text', text: 'Audit file explorer' }],
            },
            {
              itemId: 'a-1',
              turnId: 'turn-1',
              type: 'agentMessage',
              status: 'completed',
              text: 'Found 3 explorer modules.',
            },
          ],
        },
        {
          turnId: 'turn-2',
          threadId: 't-1',
          status: 'completed',
          startedAt: '2026-11-12T10:01:00.000Z',
          completedAt: '2026-11-12T10:01:10.000Z',
          items: [
            {
              itemId: 'u-2',
              turnId: 'turn-2',
              type: 'userMessage',
              status: 'completed',
              content: [{ type: 'text', text: 'Later turn secret' }],
            },
            {
              itemId: 'a-2',
              turnId: 'turn-2',
              type: 'agentMessage',
              status: 'completed',
              text: 'Later answer',
            },
          ],
        },
      ],
    },
  })

  const upToFirst = buildThreadHandoffSummary(thread, 'turn-1')
  assert.ok(upToFirst.includes('Found 3 explorer modules.'))
  assert.ok(!upToFirst.includes('Later turn secret'))
})
