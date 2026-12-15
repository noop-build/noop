import assert from 'node:assert/strict'
import test from 'node:test'
import type { ThreadReadResponse } from '@noop-build/agent-protocol/generated' with { 'resolution-mode': 'import' }
import {
  buildDeterministicFilteredRecap,
  computeThreadRecapMilestone,
  fibonacciMilestonesUpTo,
  filterThreadForRecap,
  isFibonacciMilestone,
  largestFibonacciMilestone,
} from './thread-recap-model'

type TestThread = ThreadReadResponse['thread']

function makeTurn(
  index: number,
  status: 'inProgress' | 'completed' | 'failed',
  userText: string,
  assistantText?: string,
  includeTools = false
): NonNullable<TestThread['turns']>['data'][number] {
  const turnId = `turn-${index}`
  return {
    turnId,
    threadId: 'thread-1',
    status,
    startedAt: '2026-11-12T10:00:00.000Z',
    ...(status !== 'inProgress'
      ? { completedAt: '2026-11-12T10:00:10.000Z' }
      : {}),
    items: [
      {
        itemId: `u-${index}`,
        turnId,
        type: 'userMessage',
        status: 'completed',
        content: [{ type: 'text', text: userText }],
      },
      ...(includeTools
        ? ([
            {
              itemId: `r-${index}`,
              turnId,
              type: 'reasoning',
              status: 'completed',
              visibility: 'developer',
              summary: ['Internal chain of thought that should be stripped'],
              content: ['More internal thoughts'],
            },
            {
              itemId: `c-${index}`,
              turnId,
              type: 'agentMessage',
              phase: 'commentary',
              status: 'completed',
              text: 'Let me run rg and inspect 12 files first.',
            },
            {
              itemId: `cmd-${index}`,
              turnId,
              type: 'commandExecution',
              status: 'completed',
              source: 'agent',
              command: 'rg -n "SECRET_TOOL_OUTPUT" packages/',
              output: {
                preview: 'SECRET_TOOL_OUTPUT_LINE_1\nSECRET_TOOL_OUTPUT_LINE_2',
                truncated: false,
              },
              exitCode: 0,
            },
          ] as NonNullable<TestThread['turns']>['data'][number]['items'])
        : []),
      ...(assistantText
        ? ([
            {
              itemId: `a-${index}`,
              turnId,
              type: 'agentMessage',
              phase: 'final',
              status: status === 'inProgress' ? 'inProgress' : 'completed',
              text: assistantText,
            },
          ] as NonNullable<TestThread['turns']>['data'][number]['items'])
        : []),
    ],
  }
}

test('Fibonacci milestone sequence follows 1, 2, 3, 5, 8, 13, 21, 34', () => {
  assert.deepEqual(
    fibonacciMilestonesUpTo(40),
    [1, 2, 3, 5, 8, 13, 21, 34]
  )
  assert.equal(isFibonacciMilestone(1), true)
  assert.equal(isFibonacciMilestone(2), true)
  assert.equal(isFibonacciMilestone(3), true)
  assert.equal(isFibonacciMilestone(4), false)
  assert.equal(isFibonacciMilestone(5), true)
  assert.equal(isFibonacciMilestone(6), false)
  assert.equal(isFibonacciMilestone(7), false)
  assert.equal(isFibonacciMilestone(8), true)
  assert.equal(isFibonacciMilestone(13), true)

  assert.equal(largestFibonacciMilestone(0), 0)
  assert.equal(largestFibonacciMilestone(1), 1)
  assert.equal(largestFibonacciMilestone(4), 3)
  assert.equal(largestFibonacciMilestone(7), 5)
  assert.equal(largestFibonacciMilestone(12), 8)
  assert.equal(largestFibonacciMilestone(13), 13)
})

test('computeThreadRecapMilestone triggers immediately on Turn 1 prompt and only advances on Fibonacci completions', () => {
  const baseThread: TestThread = {
    threadId: 'thread-1',
    projectId: 'proj-1',
    preview: '',
    lifecycle: 'active',
    status: { state: 'active', blockers: [] },
    createdAt: '2026-11-12T10:00:00.000Z',
    updatedAt: '2026-11-12T10:00:00.000Z',
    recencyAt: '2026-11-12T10:00:00.000Z',
    turns: { data: [] },
  }

  // Empty thread -> does not trigger
  assert.equal(computeThreadRecapMilestone(baseThread).shouldTrigger, false)

  // Turn 1 prompt submitted while agent is still running -> triggers 'prompt:1' immediately in parallel!
  const turn1Running: TestThread = {
    ...baseThread,
    turns: {
      data: [makeTurn(1, 'inProgress', 'Build multi-project Canvas recap')],
    },
  }
  const mPrompt1 = computeThreadRecapMilestone(turn1Running)
  assert.equal(mPrompt1.shouldTrigger, true)
  assert.equal(mPrompt1.phase, 'initial_prompt')
  assert.equal(mPrompt1.milestoneKey, 'prompt:1')

  // Turn 1..9 completed -> verify exact milestone keys
  const observedKeys: string[] = []
  for (let n = 1; n <= 9; n++) {
    const turns = Array.from({ length: n }, (_, idx) =>
      makeTurn(idx + 1, 'completed', `Prompt ${idx + 1}`, `Done ${idx + 1}`)
    )
    const m = computeThreadRecapMilestone({ ...baseThread, turns: { data: turns } })
    observedKeys.push(m.milestoneKey)
  }

  assert.deepEqual(observedKeys, [
    'turn:1', // Turn 1 -> triggers
    'turn:2', // Turn 2 -> triggers
    'turn:3', // Turn 3 -> triggers
    'turn:3', // Turn 4 -> skips (stays at turn:3)
    'turn:5', // Turn 5 -> triggers
    'turn:5', // Turn 6 -> skips
    'turn:5', // Turn 7 -> skips
    'turn:8', // Turn 8 -> triggers
    'turn:8', // Turn 9 -> skips
  ])
})

test('filterThreadForRecap strips tool calls, reasoning, commentary, and dispatch boilerplate', () => {
  const thread: TestThread = {
    threadId: 'thread-1',
    projectId: 'proj-1',
    preview: '',
    lifecycle: 'active',
    status: { state: 'idle', blockers: [] },
    createdAt: '2026-11-12T10:00:00.000Z',
    updatedAt: '2026-11-12T10:01:00.000Z',
    recencyAt: '2026-11-12T10:01:00.000Z',
    turns: {
      data: [
        makeTurn(
          1,
          'completed',
          '[Noop Multi-Agent Dispatch]\nRun ID: run-1\nTask Specification:\nImplement Fibonacci thread recap service',
          'Implemented `DesktopThreadRecapService` with Fibonacci milestones.\n```ts\nconst hugeCode = 123;\n```',
          true
        ),
      ],
    },
  }

  const filtered = filterThreadForRecap(thread)
  assert.equal(filtered.turns.length, 1)
  assert.equal(
    filtered.turns[0]!.user,
    'Implement Fibonacci thread recap service'
  )
  assert.ok(!filtered.turns[0]!.assistant.includes('SECRET_TOOL_OUTPUT'))
  assert.ok(!filtered.turns[0]!.assistant.includes('Let me run rg'))
  assert.ok(!filtered.turns[0]!.assistant.includes('const hugeCode'))
  assert.ok(
    filtered.turns[0]!.assistant.includes('Implemented DesktopThreadRecapService')
  )

  const digest = buildDeterministicFilteredRecap(filtered)
  assert.equal(digest.title, 'Implement Fibonacci thread recap service')
  assert.ok(digest.recap.includes('DesktopThreadRecapService'))
})
