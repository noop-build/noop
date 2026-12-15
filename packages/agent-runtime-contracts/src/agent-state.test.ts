import assert from 'node:assert/strict'
import test from 'node:test'
import { applyAgentEvent, findItem } from './agent-state.js'
import type { AgentItem, AgentThread } from './canonical-model.js'

function thread(): AgentThread {
  return {
    threadId: 'thread-1',
    projectId: 'project-1',
    preview: '',
    lifecycle: 'active',
    status: { state: 'idle', blockers: [] },
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    recencyAt: '2026-01-01T00:00:00.000Z',
    capabilities: {
      acceptsDirectInput: true,
      canFork: true,
      canInterrupt: true,
      canSteer: true,
      canReview: true,
    },
  }
}

const base = {
  turnId: 'turn-1',
  status: 'inProgress',
  visibility: 'user',
} as const

function started(state: AgentThread, item: AgentItem) {
  applyAgentEvent(state, { type: 'item.started', item })
}

test('turn and item events build thread state and report changes', () => {
  const state = thread()
  const turnChanges = applyAgentEvent(state, {
    type: 'turn.started',
    turn: { turnId: 'turn-1', status: 'inProgress', itemsView: 'full', items: [] },
  })
  assert.deepEqual(
    turnChanges?.map((change) => change.type),
    ['turn.changed', 'thread.changed']
  )
  assert.equal(state.status.state, 'active')

  started(state, { ...base, itemId: 'msg', type: 'agentMessage', text: '' })
  applyAgentEvent(state, {
    type: 'turn.completed',
    turn: { turnId: 'turn-1', status: 'completed', itemsView: 'summary', items: [] },
  })
  assert.equal(state.status.state, 'idle')
  // A terminal turn snapshot must not drop items accumulated from item events.
  assert.equal(state.turns?.data[0]?.items.length, 1)
  assert.equal(state.turns?.data[0]?.itemsView, 'full')
})

test('messageText deltas append to the agent message', () => {
  const state = thread()
  started(state, { ...base, itemId: 'msg', type: 'agentMessage', text: 'Hel' })
  const changes = applyAgentEvent(state, {
    type: 'item.delta',
    itemId: 'msg',
    delta: { type: 'messageText', text: 'lo' },
  })
  assert.equal(changes?.[0]?.type, 'item.changed')
  assert.deepEqual(findItem(state, 'msg'), {
    ...base,
    itemId: 'msg',
    type: 'agentMessage',
    text: 'Hello',
  })
})

test('reasoning deltas fill summary and content parts by index', () => {
  const state = thread()
  started(state, {
    ...base,
    itemId: 'r',
    type: 'reasoning',
    summary: [],
    content: [],
  })
  const delta = (
    value: Extract<
      Parameters<typeof applyAgentEvent>[1],
      { type: 'item.delta' }
    >['delta']
  ) => applyAgentEvent(state, { type: 'item.delta', itemId: 'r', delta: value })

  delta({ type: 'reasoningSummaryText', text: 'Plan' })
  delta({ type: 'reasoningSummaryText', text: 'ning', summaryIndex: 0 })
  delta({ type: 'reasoningSummaryPartAdded', summaryIndex: 1 })
  delta({ type: 'reasoningSummaryText', text: 'Next' })
  delta({ type: 'reasoningText', text: 'raw ' })
  delta({ type: 'reasoningText', text: 'thought' })
  delta({ type: 'reasoningText', text: 'second', contentIndex: 1 })

  const item = findItem(state, 'r')
  assert.equal(item?.type, 'reasoning')
  if (item?.type !== 'reasoning') return
  assert.deepEqual(item.summary, ['Planning', 'Next'])
  assert.deepEqual(item.content, ['raw thought', 'second'])
})

test('commandOutput deltas append to the output preview', () => {
  const state = thread()
  started(state, {
    ...base,
    itemId: 'cmd',
    type: 'commandExecution',
    command: 'ls',
    source: 'agent',
    actions: [],
  })
  for (const text of ['a\n', 'b\n']) {
    applyAgentEvent(state, {
      type: 'item.delta',
      itemId: 'cmd',
      delta: { type: 'commandOutput', text },
    })
  }
  const item = findItem(state, 'cmd')
  assert.equal(item?.type, 'commandExecution')
  if (item?.type !== 'commandExecution') return
  assert.deepEqual(item.output, { preview: 'a\nb\n', truncated: false })
})

test('a delta before its snapshot raises a warning and leaves state alone', () => {
  const state = thread()
  const changes = applyAgentEvent(state, {
    type: 'item.delta',
    itemId: 'missing',
    delta: { type: 'messageText', text: 'x' },
  })
  assert.equal(changes?.[0]?.type, 'warning.raised')
  assert.equal(state.turns, undefined)
})

test('non-state events are left to the caller', () => {
  assert.equal(
    applyAgentEvent(thread(), { type: 'turn.diffUpdated', diff: undefined }),
    undefined
  )
})

test('turn events stamp missing timing and report the merged turn', () => {
  const state = thread()
  applyAgentEvent(state, {
    type: 'turn.started',
    turn: { turnId: 'turn-1', status: 'inProgress', itemsView: 'full', items: [] },
  })
  const turn = state.turns?.data[0]
  assert.equal(typeof turn?.startedAt, 'string')
  started(state, { ...base, itemId: 'msg', type: 'agentMessage', text: 'hi' })

  const changes = applyAgentEvent(state, {
    type: 'turn.completed',
    turn: {
      turnId: 'turn-1',
      status: 'completed',
      itemsView: 'summary',
      items: [],
      startedAt: '2026-01-01T00:00:00.000Z',
    },
  })
  const changed = changes?.[0]
  assert.equal(changed?.type, 'turn.changed')
  if (changed?.type !== 'turn.changed') return
  // The emitted turn keeps the accumulated items, not the empty snapshot.
  assert.equal(changed.turn.items.length, 1)
  assert.equal(changed.turn.itemsView, 'full')
  assert.equal(changed.turn.startedAt, '2026-01-01T00:00:00.000Z')
  assert.equal(typeof changed.turn.completedAt, 'string')
})

test('a native userMessage replaces the matching optimistic input', () => {
  const state = thread()
  const content = [{ type: 'text' as const, text: 'hello' }]
  started(state, { ...base, itemId: 'item_user_1', type: 'userMessage', content })
  const changes = applyAgentEvent(state, {
    type: 'item.completed',
    item: { ...base, itemId: 'native-1', type: 'userMessage', content },
  })
  assert.deepEqual(
    changes?.map((change) => change.type),
    ['turn.changed']
  )
  assert.deepEqual(
    state.turns?.data[0]?.items.map((item) => item.itemId),
    ['native-1']
  )

  // A different message is not treated as an echo.
  const other = applyAgentEvent(state, {
    type: 'item.completed',
    item: {
      ...base,
      itemId: 'native-2',
      type: 'userMessage',
      content: [{ type: 'text', text: 'bye' }],
    },
  })
  assert.equal(other?.[0]?.type, 'item.changed')
  assert.equal(state.turns?.data[0]?.items.length, 2)
})

test('the turn\'s first native userMessage replaces the optimistic input even when the Driver rewrote its parts', () => {
  const state = thread()
  started(state, {
    ...base,
    itemId: 'item_user_1',
    type: 'userMessage',
    content: [
      { type: 'text', text: 'lead this' },
      { type: 'skill', skillRef: '/abs/skills/recruit-bots/SKILL.md', name: 'recruit-bots' },
    ],
  })
  const native = {
    ...base,
    itemId: 'native-1',
    type: 'userMessage' as const,
    content: [
      { type: 'text' as const, text: 'lead this\n' },
      { type: 'skill' as const, skillRef: 'capability:codex-abc123', name: 'recruit-bots' },
    ],
  }
  applyAgentEvent(state, { type: 'item.started', item: native })
  applyAgentEvent(state, { type: 'item.completed', item: native })
  assert.deepEqual(
    state.turns?.data[0]?.items.map((item) => item.itemId),
    ['native-1']
  )
})

test('metadata changes set and clear the thread goal', () => {
  const state = thread()
  applyAgentEvent(state, {
    type: 'thread.metadataChanged',
    goal: {
      objective: 'ship it',
      status: 'active',
      tokensUsed: 0,
      timeUsedMs: 0,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    },
  })
  assert.equal(state.goal?.objective, 'ship it')
  applyAgentEvent(state, { type: 'thread.metadataChanged', title: 'renamed' })
  assert.equal(state.goal?.objective, 'ship it')
  applyAgentEvent(state, { type: 'thread.metadataChanged', goal: null })
  assert.equal(state.goal, undefined)
  assert.equal('goal' in state, false)
})

test('metadata changes carry the harness-reported thread effort', () => {
  const state = thread()
  applyAgentEvent(state, { type: 'thread.metadataChanged', reasoningEffort: 'high' })
  assert.equal(state.reasoningEffort, 'high')
  applyAgentEvent(state, { type: 'thread.metadataChanged', title: 'renamed' })
  assert.equal(state.reasoningEffort, 'high')
})
