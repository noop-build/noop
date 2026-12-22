import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { AgentItem } from './types'
import {
  buildActivityRunSentence,
  buildTurnFoldLayout,
  classifyActivityCategory,
  describeActivityItem,
  describeTurnError,
  describeTurnWorkingStatus,
  extractNormalizedEditFiles,
  extractNormalizedTaskList,
  extractReasoningHeader,
  extractToolErrorMessage,
  extractTurnOpenedPullRequests,
  extractViewedImagePaths,
  formatTurnDuration,
  groupTurnSegments,
  isFailedItem,
  isEmptyStoppedTurn,
  isInterruptedItem,
  loadedSkills,
  parseMcpToolIdentity,
  stripCitationMarkers,
  summarizeTurnDiffs,
  unwrapLoginShellCommand,
  visibleTurnItems,
  withoutCitationMarkers,
  type ActivityItem,
} from './activity-model'

function makeToolCall(
  overrides: Partial<Extract<AgentItem, { type: 'toolCall' }>> & {
    name: string
  }
): Extract<AgentItem, { type: 'toolCall' }> {
  const { name, ...rest } = overrides
  return {
    itemId: `item-${name}`,
    turnId: 'turn-1',
    type: 'toolCall',
    status: 'completed',
    visibility: 'developer',
    toolCallKind: 'dynamic',
    tool: { name },
    ...rest,
  }
}

describe('agent-activity-model (Orca chat UI parity)', () => {
  it('shows each successful skill read once, ignoring discovery and unsuccessful calls', () => {
    const read = makeToolCall({ name: 'readToolCall', arguments: { path: '/skills/triage/SKILL.md' } })
    const attempt = makeToolCall({ name: 'skill_view', arguments: { name: 'draft' } })
    assert.equal(describeActivityItem(read).verb, 'Loaded skill')
    assert.equal(describeActivityItem(read).target, 'triage')
    assert.deepEqual(loadedSkills([
      read,
      makeToolCall({ name: 'Read', arguments: { file_path: 'C:\\skills\\triage\\SKILL.md' } }),
      makeToolCall({ name: 'Skill', arguments: { skill: 'review' } }),
      makeToolCall({ name: 'skills_list', arguments: { category: 'testing' } }),
      makeToolCall({ name: 'globToolCall', arguments: { path: '/skills/other/SKILL.md' } }),
      makeToolCall({ name: 'read_file', arguments: { path: '/skills/docs/README.md' } }),
      { ...attempt, status: 'inProgress' },
      { ...attempt, status: 'interrupted' },
      { ...attempt, output: { success: false, content: [] } },
    ]), ['triage', 'review'])
  })

  it('labels the sandbox browser tool as Browser with the action and site', () => {
    const open = makeToolCall({
      name: 'browser',
      tool: { name: 'browser', namespace: 'noop' },
      arguments: { action: 'open', url: 'https://developer.mozilla.org/en-US/' },
    })
    assert.equal(classifyActivityCategory(open), 'browser')
    const label = describeActivityItem(open)
    assert.equal(label.mcp, undefined)
    assert.equal([label.verb, label.target].join(' '), 'Browser · open developer.mozilla.org')
    const click = describeActivityItem(
      makeToolCall({ name: 'browser', tool: { name: 'browser', namespace: 'noop' }, arguments: { action: 'click', ref: '4' } })
    )
    assert.equal([click.verb, click.target].filter(Boolean).join(' '), 'Browser · click')
  })

  it('unwraps login shell wrappers cleanly', () => {
    assert.equal(
      unwrapLoginShellCommand('/bin/zsh -lc "pnpm test --run"'),
      'pnpm test --run'
    )
    assert.equal(
      unwrapLoginShellCommand("/bin/bash -c 'git status -sb'"),
      'git status -sb'
    )
    assert.equal(unwrapLoginShellCommand('npm run build'), 'npm run build')
  })

  it('classifies granular tool categories across Codex, Claude, OpenCode, Pi, and Hermes', () => {
    assert.equal(classifyActivityCategory(makeToolCall({ name: 'Read' })), 'read')
    assert.equal(
      classifyActivityCategory(makeToolCall({ name: 'read_file' })),
      'read'
    )
    assert.equal(
      classifyActivityCategory(makeToolCall({ name: 'Grep' })),
      'search'
    )
    assert.equal(
      classifyActivityCategory(makeToolCall({ name: 'search_files' })),
      'search'
    )
    assert.equal(
      classifyActivityCategory(makeToolCall({ name: 'ls' })),
      'listFiles'
    )
    assert.equal(
      classifyActivityCategory(makeToolCall({ name: 'execute_code' })),
      'command'
    )
    assert.equal(
      classifyActivityCategory(makeToolCall({ name: 'MultiEdit' })),
      'fileChange'
    )
    assert.equal(
      classifyActivityCategory(makeToolCall({ name: 'TodoWrite' })),
      'todoList'
    )
    assert.equal(
      classifyActivityCategory(makeToolCall({ name: 'update_plan' })),
      'todoList'
    )
    assert.equal(
      classifyActivityCategory(makeToolCall({ name: 'AskUserQuestion' })),
      'question'
    )
    assert.equal(
      classifyActivityCategory(makeToolCall({ name: 'delegate_task' })),
      'subagent'
    )
    assert.equal(
      classifyActivityCategory(makeToolCall({ name: 'WebFetch' })),
      'webSearch'
    )
    assert.equal(
      classifyActivityCategory(makeToolCall({ name: 'browser_navigate' })),
      'browser'
    )
    assert.equal(
      classifyActivityCategory(
        makeToolCall({ name: 'mcp__github__list_issues', toolCallKind: 'mcp' })
      ),
      'mcp'
    )
  })

  it('narrows shell commands driving browser CLIs to browser category', () => {
    const cmd: Extract<AgentItem, { type: 'commandExecution' }> = {
      itemId: 'cmd-1',
      turnId: 'turn-1',
      type: 'commandExecution',
      status: 'completed',
      visibility: 'developer',
      source: 'agent',
      command: '/bin/zsh -lc "orca browser snapshot"',
      actions: [],
    }
    assert.equal(classifyActivityCategory(cmd), 'browser')
  })

  it('renders natural-language run sentences in first-use order and keeps raw commands out of the title', () => {
    const loneBash: ActivityItem = makeToolCall({
      name: 'bash',
      arguments: { command: '/bin/zsh -lc "pnpm test"' },
    })
    assert.equal(buildActivityRunSentence([loneBash], false), 'Ran 1 command')
    assert.equal(buildActivityRunSentence([loneBash], true), 'Running 1 command')

    const multi: ActivityItem[] = [
      makeToolCall({ name: 'Read', arguments: { file_path: '/a/b.ts' } }),
      makeToolCall({ name: 'read_file', arguments: { path: '/a/c.ts' } }),
      makeToolCall({ name: 'Grep', arguments: { pattern: 'foo' } }),
      makeToolCall({
        name: 'Edit',
        arguments: { file_path: '/a/b.ts', old_string: 'x', new_string: 'y' },
      }),
    ]
    assert.equal(
      buildActivityRunSentence(multi, true),
      'Reading 2 files, searching for foo, and editing b.ts'
    )
    assert.equal(
      buildActivityRunSentence(multi, false),
      'Read 2 files, searched for foo, and edited b.ts'
    )
  })

  it('names targets when a run is a single category', () => {
    const reads: ActivityItem[] = [
      makeToolCall({ name: 'Read', arguments: { file_path: '/r/runtime-host.ts' } }),
      makeToolCall({ name: 'Read', arguments: { file_path: '/r/a.ts' } }),
      makeToolCall({ name: 'Read', arguments: { file_path: '/r/b.ts' } }),
    ]
    assert.equal(
      buildActivityRunSentence(reads, false),
      'Read runtime-host.ts and 2 other files'
    )
    assert.equal(buildActivityRunSentence(reads.slice(0, 1), false), 'Read runtime-host.ts')
    assert.equal(
      buildActivityRunSentence(
        [makeToolCall({ name: 'Grep', arguments: { pattern: 'resubscribe' } })],
        false
      ),
      'Searched for resubscribe'
    )
    const grep = (pattern: string) =>
      buildActivityRunSentence(
        [makeToolCall({ name: 'Grep', arguments: { pattern } })],
        false
      )
    assert.equal(grep("setState\\('running'\\)"), "Searched for setState('running')")
    assert.equal(grep('foo|bar.*baz'), 'Searched 1 time')
  })

  it('prefers a Bash description over the raw command', () => {
    const described = makeToolCall({
      name: 'Bash',
      arguments: { command: 'pnpm --filter x test', description: 'Run unit tests' },
    })
    assert.equal(buildActivityRunSentence([described], false), 'Run unit tests')
    assert.equal(
      buildActivityRunSentence(
        [makeToolCall({ name: 'Read', arguments: { file_path: '/r/a.ts' } }), described],
        false
      ),
      'Read a.ts and ran 1 command'
    )
  })

  it('uses honest failure verbs and distinguishes interrupted from failed', () => {
    const failedRead = makeToolCall({
      name: 'Read',
      status: 'failed',
      arguments: { file_path: '/src/missing.ts' },
    })
    assert.equal(describeActivityItem(failedRead).verb, 'Tried to read')
    assert.equal(describeActivityItem(failedRead).target, 'missing.ts')
    assert.equal(isFailedItem(failedRead), true)

    const interruptedCmd = makeToolCall({
      name: 'bash',
      status: 'interrupted',
      arguments: { command: 'sleep 30' },
    })
    assert.equal(isInterruptedItem(interruptedCmd), true)
    assert.equal(isFailedItem(interruptedCmd), false)
  })

  it('parses MCP server/tool identity', () => {
    const mcp = makeToolCall({
      name: 'mcp__linear__create_issue',
      toolCallKind: 'mcp',
      arguments: { title: 'Fix stream' },
    })
    assert.deepEqual(parseMcpToolIdentity(mcp), {
      server: 'linear',
      tool: 'create_issue',
    })
  })

  it('normalizes TodoWrite, update_plan, and Hermes todo checklists', () => {
    const todoCall = makeToolCall({
      name: 'TodoWrite',
      arguments: {
        todos: [
          { content: 'Audit Orca native-chat', status: 'completed' },
          {
            content: 'Align tool icons',
            status: 'in_progress',
            activeForm: 'Aligning tool icons',
          },
          { content: 'Run tests', status: 'pending' },
        ],
      },
    })
    const list = extractNormalizedTaskList(todoCall)
    assert.equal(list?.tasks.length, 3)
    assert.equal(list?.tasks[1]?.activeForm, 'Aligning tool icons')

    const planCall = makeToolCall({
      name: 'update_plan',
      arguments: {
        explanation: 'Refining diff cards',
        plan: [
          { step: 'Parse MultiEdit', status: 'completed' },
          { step: 'Render TurnDiffRollup', status: 'inProgress' },
        ],
      },
    })
    const planList = extractNormalizedTaskList(planCall)
    assert.equal(planList?.explanation, 'Refining diff cards')
    assert.equal(planList?.tasks[1]?.status, 'in_progress')
  })

  it('normalizes Edit, MultiEdit, Write, apply_patch, and ACP structured diff blocks', () => {
    const camelEdit = makeToolCall({
      name: 'edit',
      arguments: {
        path: 'src/calc.ts',
        oldText: 'const a = 1\nreturn a',
        newText: 'const a = 2\nreturn a',
      },
    })
    const camelFiles = extractNormalizedEditFiles(camelEdit)
    assert.equal(camelFiles.length, 1)
    assert.equal(camelFiles[0]?.added, 1)
    assert.equal(camelFiles[0]?.removed, 1)

    const multiEdit = makeToolCall({
      name: 'MultiEdit',
      arguments: {
        file_path: 'src/app.tsx',
        edits: [
          { old_string: 'foo()', new_string: 'bar()' },
          { old_string: 'baz()', new_string: 'qux()' },
        ],
      },
    })
    const multiFiles = extractNormalizedEditFiles(multiEdit)
    assert.equal(
      multiFiles[0]?.lines.some((l) => l.kind === 'gap'),
      true
    )

    const acpPatch = makeToolCall({
      name: 'patch',
      output: {
        success: true,
        content: [
          {
            type: 'data',
            value: {
              type: 'diff',
              path: 'src/hermes.ts',
              oldText: 'oldLine',
              newText: 'newLine1\nnewLine2',
            },
          },
          { type: 'text', text: 'patch completed for src/hermes.ts' },
        ],
      },
    })
    const acpFiles = extractNormalizedEditFiles(acpPatch)
    assert.equal(acpFiles[0]?.path, 'src/hermes.ts')
    assert.equal(acpFiles[0]?.added, 2)
    assert.equal(acpFiles[0]?.removed, 1)

    const beginPatch = makeToolCall({
      name: 'apply_patch',
      arguments: {
        patch: [
          '*** Begin Patch',
          '*** Add File: src/new.ts',
          '+export const ok = true',
          '*** End Patch',
        ].join('\n'),
      },
    })
    const patchFiles = extractNormalizedEditFiles(beginPatch)
    assert.equal(patchFiles[0]?.changeKind, 'added')
    assert.equal(patchFiles[0]?.added, 1)

    const rollup = summarizeTurnDiffs([camelEdit, acpPatch, beginPatch])
    assert.equal(rollup?.files.length, 3)
    assert.equal(rollup?.totalAdded, 4)
    assert.equal(rollup?.totalRemoved, 2)
  })

  it('detects pull requests opened by gh pr create and viewed raster images', () => {
    const prCmd = makeToolCall({
      name: 'bash',
      arguments: { command: 'gh pr create --fill' },
      output: {
        success: true,
        content: [
          {
            type: 'text',
            text: 'Creating pull request...\nhttps://github.com/noop-build/Noop/pull/42\n',
          },
        ],
      },
    })
    const prs = extractTurnOpenedPullRequests([prCmd])
    assert.deepEqual(prs, [
      {
        provider: 'github',
        url: 'https://github.com/noop-build/Noop/pull/42',
        label: 'noop-build/Noop#42',
        number: 42,
      },
    ])

    const imgRead = makeToolCall({
      name: 'read_file',
      arguments: { path: '/tmp/screenshot.png' },
    })
    const imgs = extractViewedImagePaths([imgRead])
    assert.deepEqual(imgs, [
      { src: 'file:///tmp/screenshot.png', alt: 'screenshot.png' },
    ])
  })

  it('computes Working/Worked for Xm Ys status', () => {
    assert.equal(formatTurnDuration(7), '7s')
    assert.equal(formatTurnDuration(75), '1m 15s')
    assert.equal(formatTurnDuration(3665), '1h 1m 5s')

    const liveStatus = describeTurnWorkingStatus(
      {
        status: 'inProgress',
        startedAt: '2026-11-12T02:00:00.000Z',
        items: [
          makeToolCall({
            name: 'Read',
            status: 'inProgress',
            arguments: { file_path: '/repo/package.json' },
          }),
        ],
      },
      Date.parse('2026-11-12T02:00:12.000Z')
    )
    assert.equal(liveStatus.label, 'Working for 12s')
    assert.equal(liveStatus.liveActivityText, 'Reading package.json')

    const settledStatus = describeTurnWorkingStatus(
      {
        status: 'completed',
        durationMs: 83_000,
        items: [],
      },
      Date.now()
    )
    assert.equal(settledStatus.label, 'Worked for 1m 23s')

    const interruptedStatus = describeTurnWorkingStatus(
      {
        status: 'interrupted',
        durationMs: 9_000,
        items: [],
      },
      Date.now()
    )
    assert.equal(interruptedStatus.label, 'Interrupted after 9s')
  })

  it('folds commentary and tool calls behind Worked for, drops settled reasoning text, and keeps the final summary visible', () => {
    const userPrompt: Extract<AgentItem, { type: 'userMessage' }> = {
      itemId: 'u-1',
      turnId: 'turn-1',
      type: 'userMessage',
      status: 'completed',
      visibility: 'user',
      content: [{ type: 'text', text: 'Inspect and fix the bug' }],
    }
    const preamble: Extract<AgentItem, { type: 'agentMessage' }> = {
      itemId: 'm-1',
      turnId: 'turn-1',
      type: 'agentMessage',
      status: 'completed',
      visibility: 'user',
      phase: 'commentary',
      text: 'I will inspect package.json first.',
    }
    const thought: Extract<AgentItem, { type: 'reasoning' }> = {
      itemId: 'r-1',
      turnId: 'turn-1',
      type: 'reasoning',
      status: 'completed',
      visibility: 'developer',
      summary: [],
      content: ['Checking scripts field...'],
      createdAt: '2026-11-12T02:00:01.000Z',
      completedAt: '2026-11-12T02:00:05.000Z',
    }
    const readCall = makeToolCall({
      name: 'Read',
      arguments: { file_path: '/repo/package.json' },
    })
    const midCommentary: Extract<AgentItem, { type: 'agentMessage' }> = {
      itemId: 'm-2',
      turnId: 'turn-1',
      type: 'agentMessage',
      status: 'completed',
      visibility: 'user',
      phase: 'commentary',
      text: 'Found the issue, applying edit now.',
    }
    const editCall = makeToolCall({
      name: 'Edit',
      arguments: {
        file_path: '/repo/package.json',
        old_string: '"a": 1',
        new_string: '"a": 2',
      },
    })
    const finalSummary: Extract<AgentItem, { type: 'agentMessage' }> = {
      itemId: 'm-3',
      turnId: 'turn-1',
      type: 'agentMessage',
      status: 'completed',
      visibility: 'user',
      phase: 'final',
      text: 'Fixed the configuration in package.json and verified.',
    }

    const items: AgentItem[] = [
      userPrompt,
      preamble,
      thought,
      readCall,
      midCommentary,
      editCall,
      finalSummary,
    ]

    // While running: nothing folds
    const liveLayout = buildTurnFoldLayout(items, {
      status: 'inProgress',
      hasTurnError: false,
    })
    assert.equal(liveLayout.canFold, false)
    assert.equal(liveLayout.foldedSegments.length, 0)

    // Once settled: the completed thought is dropped; preamble, readCall,
    // midCommentary, and editCall fold; only finalSummary stays visible.
    const settledLayout = buildTurnFoldLayout(items, {
      status: 'completed',
      hasTurnError: false,
    })
    assert.equal(settledLayout.canFold, true)
    assert.equal(settledLayout.foldedSegments.length, 4)
    assert.ok(
      settledLayout.chronologicalWorkAndAnswer.every(
        (seg) => seg.kind !== 'item' || seg.item.type !== 'reasoning'
      )
    )
    assert.equal(settledLayout.visibleAfterFoldSegments.length, 1)
    const visibleItem = settledLayout.visibleAfterFoldSegments[0]
    assert.equal(visibleItem?.kind, 'item')
    if (visibleItem?.kind === 'item') {
      assert.equal(visibleItem.item.itemId, 'm-3')
    }
  })

  it('keeps a steer in place with the answer before it visible once settled', () => {
    const user = (itemId: string, text: string): AgentItem => ({
      itemId,
      turnId: 'turn-1',
      type: 'userMessage',
      status: 'completed',
      visibility: 'user',
      content: [{ type: 'text', text }],
    })
    const agent = (itemId: string, text: string): AgentItem => ({
      itemId,
      turnId: 'turn-1',
      type: 'agentMessage',
      status: 'completed',
      visibility: 'user',
      phase: 'final',
      text,
    })
    const items: AgentItem[] = [
      user('u-1', 'Review the session bridge'),
      agent('m-1', 'Looking at the bridge first.'),
      makeToolCall({ name: 'Read', arguments: { file_path: '/repo/a.ts' } }),
      agent('m-2', 'Full review with a call-site table.'),
      user('u-2', 'Also cover the retry path'),
      agent('m-3', 'Retry path covered.'),
    ]

    const layout = buildTurnFoldLayout(items, {
      status: 'completed',
      hasTurnError: false,
    })
    assert.deepEqual(
      layout.userSegments.map((seg) => seg.kind === 'item' && seg.item.itemId),
      ['u-1']
    )
    assert.deepEqual(
      layout.visibleAfterFoldSegments.map(
        (seg) => seg.kind === 'item' && seg.item.itemId
      ),
      ['m-2', 'u-2', 'm-3']
    )
    assert.equal(layout.foldedSegments.length, 2)
  })
})

describe('turn outcome presentation', () => {
  const modelNotFound = {
    message:
      '{"type":"error","status":400,"error":{"type":"invalid_request_error","message":"The \'gpt-6.1-sol\' model is not supported when using Codex with a ChatGPT account.","code":"model_not_found"}}',
    code: 'provider_error',
  }

  it('renders model_not_found as one readable, actionable error', () => {
    const presentation = describeTurnError(modelNotFound)
    assert.equal(presentation.title, 'Model not available for this account')
    assert.equal(
      presentation.message,
      "The 'gpt-6.1-sol' model is not supported when using Codex with a ChatGPT account."
    )
    assert.equal(presentation.code, 'model_not_found')
    assert.ok(presentation.hint)
  })

  it('keeps plain provider errors as-is', () => {
    const presentation = describeTurnError({
      message: 'stream disconnected',
      code: 'provider_error',
    })
    assert.equal(presentation.title, 'Turn failed')
    assert.equal(presentation.message, 'stream disconnected')
    assert.equal(presentation.hint, null)
  })

  it('hides empty stopped turns but keeps stopped turns with content or errors', () => {
    assert.equal(
      isEmptyStoppedTurn({ status: 'interrupted', items: [], error: undefined }),
      true
    )
    assert.equal(
      isEmptyStoppedTurn({ status: 'failed', items: [], error: undefined }),
      false
    )
    assert.equal(
      isEmptyStoppedTurn({
        status: 'interrupted',
        items: [makeToolCall({ name: 'x' })],
        error: undefined,
      }),
      false
    )
  })

  it('extracts the latest closed bold header from a reasoning summary', () => {
    assert.equal(
      extractReasoningHeader({
        summary: ['**Inspecting repository**\n\nLooking at files.', 'More prose.'],
      }),
      'Inspecting repository'
    )
    assert.equal(
      extractReasoningHeader({ summary: ['**Old**\n\nx', '**Planning tests**'] }),
      'Planning tests'
    )
    assert.equal(extractReasoningHeader({ summary: ['**Old**', '**Plann'] }), undefined)
    assert.equal(extractReasoningHeader({ summary: ['no header here'] }), undefined)
  })

  it('splits activity runs on a reasoning header and titles the next run with it', () => {
    const reasoning = (id: string, summary: string[]) =>
      ({
        itemId: id,
        turnId: 'turn-1',
        type: 'reasoning',
        status: 'completed',
        visibility: 'developer',
        summary,
        content: [],
      }) as AgentItem
    const segments = groupTurnSegments([
      reasoning('r1', ['**Inspecting repository**\n\nprose']),
      makeToolCall({ name: 'Read', itemId: 'a', arguments: { file_path: '/a.ts' } }),
      reasoning('r2', ['no header']),
      makeToolCall({ name: 'Read', itemId: 'b', arguments: { file_path: '/b.ts' } }),
      reasoning('r3', ['**Running tests**']),
      makeToolCall({ name: 'Bash', itemId: 'c', arguments: { command: 'pnpm test' } }),
    ])
    assert.deepEqual(
      segments.map((s) =>
        s.kind === 'activity' ? [s.intent, s.items.map((i) => i.itemId)] : s.kind
      ),
      [
        ['Inspecting repository', ['a', 'b']],
        ['Running tests', ['c']],
      ]
    )
  })

  it('titles a run with the activeForm of the in-progress task', () => {
    const todo = makeToolCall({
      name: 'TodoWrite',
      itemId: 'todo',
      arguments: {
        todos: [
          { content: 'Run tests', status: 'in_progress', activeForm: 'Running tests' },
        ],
      },
    })
    const segments = groupTurnSegments([
      todo,
      makeToolCall({ name: 'Bash', itemId: 'c', arguments: { command: 'pnpm test' } }),
    ])
    assert.equal(segments[0]?.kind === 'activity' && segments[0].intent, 'Running tests')
  })

  it('drops the canned Codex review-abort notice only when the turn failed', () => {
    const notice = {
      itemId: 'msg-1',
      turnId: 'turn-1',
      type: 'agentMessage',
      status: 'completed',
      visibility: 'user',
      text: 'Review was interrupted. Please re-run /review and wait for it to complete.',
      phase: 'final',
    } as unknown as AgentItem
    assert.deepEqual(
      visibleTurnItems({
        status: 'failed',
        items: [notice],
        error: { ...modelNotFound, category: 'provider', retryable: false },
      } as never),
      []
    )
    assert.deepEqual(
      visibleTurnItems({ status: 'completed', items: [notice], error: undefined }),
      [notice]
    )
  })
})

describe('citation markers', () => {
  const open = '\uE200'
  const close = '\uE201'
  const sep = '\uE202'
  const marker = (ids: string) => `${open}cite${sep}${ids}${close}`

  it('removes a complete marker and the space before it', () => {
    assert.equal(stripCitationMarkers(`Safari 15.4+. ${marker('turn0search1')}`), 'Safari 15.4+.')
  })

  it('removes several markers, including ones with multiple ids', () => {
    assert.equal(
      stripCitationMarkers(`A ${marker('turn0search1')} and B ${marker(`turn0search2${sep}turn1view0`)}.`),
      'A and B.'
    )
  })

  it('removes malformed markers and stray delimiters', () => {
    assert.equal(stripCitationMarkers(`one ${open}cite${sep}turn0 two ${marker('turn1')} end`), 'one two end')
    assert.equal(stripCitationMarkers(`x${close} y${sep}z`), 'x yz')
    assert.equal(stripCitationMarkers('plain text stays'), 'plain text stays')
  })

  it('never shows part of a marker while it streams in', () => {
    const full = `Supported in Chrome 98. ${marker('turn0search1')}`
    for (let end = 0; end <= full.length; end += 1) {
      const shown = stripCitationMarkers(full.slice(0, end))
      assert.ok(!/[\uE200-\uE202]/.test(shown), shown)
      assert.ok(!shown.includes('cite'), shown)
    }
  })

  it('cleans assistant items only, keeping unchanged items as they are', () => {
    const answer = { itemId: 'a', turnId: 't', type: 'agentMessage', status: 'completed', visibility: 'user', text: `Done ${marker('turn0search0')}` } as AgentItem
    assert.equal((withoutCitationMarkers(answer) as Extract<AgentItem, { type: 'agentMessage' }>).text, 'Done')
    const plain = { ...answer, text: 'Done' } as AgentItem
    assert.equal(withoutCitationMarkers(plain), plain)
  })
})

describe('browser tool failure reason', () => {
  it('reads the reason from a failed browser result', () => {
    const failed = makeToolCall({
      name: 'browser',
      status: 'failed',
      tool: { name: 'browser', namespace: 'noop' },
      arguments: { action: 'click', ref: '4' },
      output: {
        success: false,
        content: [{ type: 'text', text: '{"ok":false,"error":"element_not_found","message":"The page changed since your last snapshot, so ref 4 no longer points to an element. Take a new snapshot and use its refs."}' }],
      },
    })
    assert.match(extractToolErrorMessage(failed) ?? '', /^The page changed since your last snapshot/)
  })

  it('still gives a reason when the result is empty, and none for a success', () => {
    const empty = makeToolCall({ name: 'browser', status: 'failed', tool: { name: 'browser', namespace: 'noop' } })
    assert.equal(extractToolErrorMessage(empty), 'The browser action failed without a reason.')
    const ok = makeToolCall({ name: 'browser', tool: { name: 'browser', namespace: 'noop' } })
    assert.equal(extractToolErrorMessage(ok), undefined)
  })
})
