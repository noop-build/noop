// Shared fixtures for the Unified Chat UI stories: realistic items, turns,
// approvals, user-input requests, notices, and attention summaries.
import {
  summarizeTurnDiffs,
  type AgentApproval,
  type AgentItem,
  type AgentThread,
  type AgentTurn,
  type AgentUserInput,
  type AgentWarning,
  type OpenedPullRequest,
} from '../agent'
import type { WorkspaceAttentionSummary } from '../workspace'

type ItemOf<T extends AgentItem['type']> = Extract<AgentItem, { type: T }>
type ItemStatus = AgentItem['status']
type ToolOutputValue = NonNullable<ItemOf<'toolCall'>['output']>
type ApprovalChoice = AgentApproval['choices'][number]

const WS = 'ws-noop-desktop'
const at = (relativePath: string) => ({ workspaceRef: WS, relativePath })
const T0 = Date.parse('2026-11-21T09:14:00.000Z')
const iso = (offsetSec: number) => new Date(T0 + offsetSec * 1000).toISOString()

let itemSeq = 0
function meta(status: ItemStatus = 'completed', turnId = 'turn-gallery') {
  itemSeq += 1
  return {
    itemId: `item-${itemSeq}`,
    turnId,
    status,
    visibility: 'user' as const,
  }
}

const execError = (code: string, message: string, retryable = false) => ({
  code,
  message,
  category: 'execution' as const,
  retryable,
})

export function userMsg(
  text: string,
  extra: ItemOf<'userMessage'>['content'] = []
): ItemOf<'userMessage'> {
  return {
    ...meta(),
    type: 'userMessage',
    content: [...extra, { type: 'text', text }],
  }
}

export function agentMsg(
  text: string,
  opts: { status?: ItemStatus; phase?: ItemOf<'agentMessage'>['phase'] } = {}
): ItemOf<'agentMessage'> {
  return {
    ...meta(opts.status),
    type: 'agentMessage',
    text,
    phase: opts.phase ?? 'final',
  }
}

export function reasoning(
  summary: string[],
  opts: { status?: ItemStatus; seconds?: number } = {}
): ItemOf<'reasoning'> {
  return {
    ...meta(opts.status),
    type: 'reasoning',
    summary,
    content: [],
    ...(opts.seconds !== undefined
      ? { createdAt: iso(0), completedAt: iso(opts.seconds) }
      : {}),
  }
}

export function cmd(
  command: string,
  opts: Partial<Omit<ItemOf<'commandExecution'>, 'type' | 'command'>> = {}
): ItemOf<'commandExecution'> {
  return {
    ...meta(opts.status),
    source: 'agent',
    actions: [{ type: 'unknown', command }],
    cwd: { ...at('.'), displayPath: '~/github/noop-desktop' },
    ...opts,
    type: 'commandExecution',
    command,
  }
}

function tool(
  name: string,
  args: ItemOf<'toolCall'>['arguments'],
  opts: Partial<Omit<ItemOf<'toolCall'>, 'type' | 'arguments'>> = {}
): ItemOf<'toolCall'> {
  return {
    ...meta(opts.status),
    toolCallKind: 'dynamic',
    tool: { name },
    ...opts,
    type: 'toolCall',
    arguments: args,
  }
}

const textOut = (text: string, success = true): ToolOutputValue => ({
  success,
  content: [{ type: 'text', text }],
})

function fileChange(
  changes: ItemOf<'fileChange'>['changes'],
  opts: Partial<Omit<ItemOf<'fileChange'>, 'type' | 'changes'>> = {}
): ItemOf<'fileChange'> {
  return { ...meta(opts.status), ...opts, type: 'fileChange', changes }
}

function inTurn(turnId: string, items: AgentItem[]): AgentItem[] {
  return items.map((item) => ({ ...item, turnId }))
}

function makeTurn(
  turnId: string,
  status: AgentTurn['status'],
  items: AgentItem[],
  extra: Partial<Omit<AgentTurn, 'turnId' | 'status' | 'items'>> = {}
): AgentTurn {
  return {
    turnId,
    threadId: 'thread-gallery',
    status,
    itemsView: 'full',
    items: inTurn(turnId, items),
    ...extra,
  }
}

const fence = '```'

const screenshotSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="480" height="300" viewBox="0 0 480 300">
<rect width="480" height="300" fill="#202020"/>
<rect width="480" height="34" fill="#2c2c2c"/>
<circle cx="18" cy="17" r="5" fill="#ff5f57"/><circle cx="36" cy="17" r="5" fill="#febc2e"/><circle cx="54" cy="17" r="5" fill="#28c840"/>
<rect x="0" y="34" width="120" height="266" fill="#262626"/>
<rect x="14" y="54" width="80" height="8" rx="4" fill="#4a4a4a"/><rect x="14" y="74" width="64" height="8" rx="4" fill="#d97757"/><rect x="14" y="94" width="72" height="8" rx="4" fill="#4a4a4a"/>
<rect x="140" y="54" width="220" height="12" rx="6" fill="#f2f2f2" opacity=".85"/>
<rect x="140" y="80" width="320" height="8" rx="4" fill="#6b6b6b"/><rect x="140" y="96" width="280" height="8" rx="4" fill="#6b6b6b"/>
<rect x="140" y="124" width="320" height="120" rx="8" fill="#2c2c2c" stroke="#3f3f3f"/>
<rect x="156" y="142" width="140" height="8" rx="4" fill="#9a9a9a"/><rect x="156" y="162" width="250" height="8" rx="4" fill="#5a5a5a"/>
<rect x="380" y="256" width="80" height="26" rx="6" fill="#d97757"/>
</svg>`
export const SCREENSHOT = `data:image/svg+xml;utf8,${encodeURIComponent(screenshotSvg)}`

// ---------------------------------------------------------------------------
// Fixtures: messages, plan, reasoning
// ---------------------------------------------------------------------------

export const LONG_MARKDOWN = [
  '## Runtime restart now resubscribes renderer streams',
  '',
  'The renderer was resubscribing to `events.subscribe` while the local runtime was still restarting, so the first subscription raced the new App Server and silently dropped. I moved the resubscribe behind the `runtime.ready` signal and added a regression test.',
  '',
  '### What changed',
  '',
  '1. `local-runtime-host` emits `runtime.ready` only after the App Server answers its first `initialize`.',
  '2. `useAgentWorkspace` waits for that signal before calling `resubscribeAll()`.',
  '3. Idle-timeout reconnects reuse the same path, so there is one code path for both cases.',
  '',
  '| File | Change | Lines |',
  '| --- | --- | ---: |',
  '| `packages/local-runtime-host/src/runtime-host.ts` | Emit `runtime.ready` after initialize | +18 −4 |',
  '| `packages/desktop/src/renderer/hooks/useAgentWorkspace.ts` | Gate resubscribe on ready | +22 −9 |',
  '| `packages/desktop/src/core/codex-runtime-lanes.test.ts` | Regression test | +41 |',
  '',
  'The core of the fix:',
  '',
  `${fence}ts`,
  'useEffect(() => {',
  '  if (runtimePhase !== \'ready\') return',
  '  const generation = runtimeGeneration',
  '  void resubscribeAll().then(() => {',
  '    if (generation !== runtimeGenerationRef.current) return',
  '    setStreamState(\'live\')',
  '  })',
  '}, [runtimePhase, runtimeGeneration, resubscribeAll])',
  fence,
  '',
  '### Verification',
  '',
  `${fence}bash`,
  'pnpm --filter @noop-build/desktop test -- codex-runtime-lanes',
  'pnpm --filter @noop-build/desktop typecheck',
  fence,
  '',
  '- [x] Unit tests pass (`143 passed`)',
  '- [x] Typecheck is clean',
  '- [ ] Supervised dogfood run against a real Codex thread',
  '',
  '> **Note:** the old `setTimeout(resubscribe, 1500)` fallback is gone. If a restart takes longer than the old timeout, streams now wait for the runtime instead of failing.',
  '',
  'See [the verification notes](https://github.com/noop-build/Noop/blob/main/docs/verification/orchestration-real-run.md) for the dogfood procedure.',
].join('\n')

export const STREAMING_MARKDOWN = [
  'I traced the dropped events to the subscription handshake. Two places race:',
  '',
  '1. `local-runtime-host` restarts the App Server and immediately reports `running`.',
  '2. The renderer sees `running` and calls `events.subscribe` before the new server',
].join('\n')

export const userPlain = userMsg(
  'After a runtime restart the chat stops streaming until I reload the window. Can you find out why the renderer streams do not come back and fix it? Keep the fix small.'
)
export const userWithAttachments = userMsg(
  'This is what the panel looks like after the restart — the transcript is frozen on the last tool call. Check @useAgentWorkspace.ts and use the $dogfood skill to verify.',
  [
    {
      type: 'image',
      content: {
        artifactRef: SCREENSHOT,
        mediaType: 'image/svg+xml',
        name: 'frozen-transcript.png',
      },
    },
    {
      type: 'mention',
      contextRef: 'file:packages/desktop/src/renderer/hooks/useAgentWorkspace.ts',
      label: 'useAgentWorkspace.ts',
    },
    { type: 'skill', skillRef: 'skill:dogfood', name: 'dogfood' },
  ]
)
export const agentFinal = agentMsg(LONG_MARKDOWN)
export const agentStreaming = agentMsg(STREAMING_MARKDOWN, { status: 'inProgress' })
export const agentCommentary = agentMsg(
  'The subscription code lives in `useAgentWorkspace`. I will read it next, then check how `local-runtime-host` reports restarts.',
  { phase: 'commentary' }
)

export const planInProgress: ItemOf<'plan'> = {
  ...meta('inProgress'),
  type: 'plan',
  revision: 2,
  text: 'Fix the stream resubscribe race after a runtime restart.',
  steps: [
    { stepId: 's1', text: 'Reproduce the frozen transcript after `runtime.restart`', status: 'completed' },
    { stepId: 's2', text: 'Find where the renderer resubscribes', status: 'completed' },
    { stepId: 's3', text: 'Gate resubscribe on `runtime.ready`', status: 'inProgress' },
    { stepId: 's4', text: 'Add a regression test in codex-runtime-lanes.test.ts', status: 'pending' },
    { stepId: 's5', text: 'Run the desktop test suite and typecheck', status: 'pending' },
  ],
}
export const planCompleted: ItemOf<'plan'> = {
  ...meta('completed'),
  type: 'plan',
  revision: 3,
  text: '',
  steps: planInProgress.steps.map((step) => ({ ...step, status: 'completed' as const })),
}

export const reasoningDone = reasoning(
  [
    '**Choosing where to gate**\n\nGating in the host keeps the renderer simple: one `runtime.ready` event covers both cold start and restart. A renderer-side retry loop would hide the race instead of fixing it.',
  ],
  { seconds: 14 }
)
// ---------------------------------------------------------------------------
// Fixtures: command executions
// ---------------------------------------------------------------------------

export const cmdRunning = cmd(
  "/bin/zsh -lc 'pnpm --filter @noop-build/desktop test -- codex-runtime-lanes'",
  {
    status: 'inProgress',
    output: {
      preview:
        '> @noop-build/desktop@0.42.0 test\n> tsx --test src/core/codex-runtime-lanes.test.ts\n\n▶ codex runtime lanes\n  ✔ starts a lane per account (12.4ms)\n  ✔ reuses an idle lane (3.1ms)',
      truncated: false,
    },
  }
)
export const cmdSuccess = cmd("/bin/zsh -lc 'git status --short'", {
  output: {
    preview:
      ' M packages/desktop/src/renderer/hooks/useAgentWorkspace.ts\n M packages/local-runtime-host/src/runtime-host.ts\n?? packages/desktop/src/core/runtime-ready.test.ts',
    truncated: false,
  },
  exitCode: 0,
  durationMs: 184,
})
export const cmdFailed = cmd(
  "/bin/zsh -lc 'pnpm --filter @noop-build/desktop test -- codex-runtime-lanes'",
  {
    output: {
      preview: [
        '▶ codex runtime lanes',
        '  ✔ starts a lane per account (12.4ms)',
        '  ✖ resubscribes after restart (2003.7ms)',
        '    AssertionError [ERR_ASSERTION]: expected stream state "live", got "stale"',
        '        at TestContext.<anonymous> (src/core/codex-runtime-lanes.test.ts:214:12)',
        '',
        'ℹ tests 18',
        'ℹ pass 17',
        'ℹ fail 1',
        ' ELIFECYCLE  Test failed. See above for more details.',
      ].join('\n'),
      truncated: false,
    },
    exitCode: 1,
    durationMs: 6420,
  }
)
export const cmdTruncated = cmd("/bin/zsh -lc 'pnpm --filter @noop-build/desktop build'", {
  output: {
    preview:
      'vite v7.1.4 building for production...\n✓ 2841 modules transformed.\ndist/renderer/index.html                  0.71 kB │ gzip:   0.41 kB\ndist/renderer/assets/index-4f9c1e2a.css  148.20 kB │ gzip:  22.93 kB\ndist/renderer/assets/index-b81d0c55.js  3,412.66 kB │ gzip: 921.40 kB',
    truncated: true,
  },
  exitCode: 0,
  durationMs: 48_200,
})
export const cmdRead = cmd(
  "/bin/zsh -lc 'sed -n 1,160p packages/desktop/src/renderer/hooks/useAgentWorkspace.ts'",
  {
    actions: [
      {
        type: 'read',
        command: 'sed -n 1,160p packages/desktop/src/renderer/hooks/useAgentWorkspace.ts',
        name: 'packages/desktop/src/renderer/hooks/useAgentWorkspace.ts',
        path: at('packages/desktop/src/renderer/hooks/useAgentWorkspace.ts'),
      },
    ],
    exitCode: 0,
    durationMs: 22,
  }
)
export const cmdSearch = cmd(
  "/bin/zsh -lc 'rg -n \"resubscribe\" packages/desktop/src'",
  {
    actions: [
      {
        type: 'search',
        command: 'rg -n "resubscribe" packages/desktop/src',
        query: 'resubscribe',
        path: at('packages/desktop/src'),
      },
    ],
    output: {
      preview:
        'packages/desktop/src/renderer/hooks/useAgentWorkspace.ts:212:  const resubscribeAll = useCallback(async () => {\npackages/desktop/src/renderer/hooks/useAgentWorkspace.ts:248:      setTimeout(resubscribeAll, 1500)',
      truncated: false,
    },
    exitCode: 0,
    durationMs: 41,
  }
)
export const cmdList = cmd("/bin/zsh -lc 'ls packages/local-runtime-host/src'", {
  actions: [
    {
      type: 'listFiles',
      command: 'ls packages/local-runtime-host/src',
      path: at('packages/local-runtime-host/src'),
    },
  ],
  exitCode: 0,
  durationMs: 9,
})
export const cmdBrowser = cmd(
  "/bin/zsh -lc 'orca browser open http://127.0.0.1:5247 --screenshot /tmp/after-restart.png'",
  { exitCode: 0, durationMs: 3_900 }
)
export const cmdInterrupted = cmd("/bin/zsh -lc 'pnpm --filter @noop-build/desktop perf:resize'", {
  status: 'interrupted',
  output: { preview: 'Connecting to renderer on :9339…\nRecording 240 frames', truncated: false },
})
export const cmdDeclined = cmd("/bin/zsh -lc 'git push --force origin main'", {
  status: 'declined',
})

// ---------------------------------------------------------------------------
// Fixtures: file changes
// ---------------------------------------------------------------------------

export const DIFF_EDIT = `@@ -205,14 +205,18 @@ export function useAgentWorkspace() {
   const resubscribeAll = useCallback(async () => {
     for (const threadId of subscribedThreadsRef.current) {
       await client.events.subscribe({ threadId })
     }
   }, [client])

-  useEffect(() => {
-    if (runtimeState !== 'running') return
-    setTimeout(resubscribeAll, 1500)
-  }, [runtimeState, resubscribeAll])
+  useEffect(() => {
+    if (runtimePhase !== 'ready') return
+    const generation = runtimeGeneration
+    void resubscribeAll().then(() => {
+      if (generation !== runtimeGenerationRef.current) return
+      setStreamState('live')
+    })
+  }, [runtimePhase, runtimeGeneration, resubscribeAll])`

export const DIFF_ADD = `@@ -0,0 +1,14 @@
+import { test } from 'node:test'
+import assert from 'node:assert/strict'
+import { createRuntimeHarness } from './test-support/runtime-harness'
+
+test('resubscribes renderer streams once the runtime is ready', async () => {
+  const harness = await createRuntimeHarness()
+  await harness.restartRuntime()
+  assert.equal(harness.streamState(), 'stale')
+  await harness.emitRuntimeReady()
+  assert.equal(harness.streamState(), 'live')
+  await harness.dispose()
+})
+
+// resize-perf: no observers here; pure state assertions.`

export const DIFF_DELETE = `@@ -1,9 +0,0 @@
-// Legacy fallback: re-subscribe on a fixed delay after restart.
-export function scheduleResubscribe(fn: () => void, delayMs = 1500) {
-  const timer = setTimeout(fn, delayMs)
-  return () => clearTimeout(timer)
-}
-
-export const RESUBSCRIBE_DELAY_MS = 1500
-
-export default scheduleResubscribe`

export const DIFF_HOST = `@@ -88,7 +88,15 @@ export class RuntimeHost extends EventEmitter {
     this.child = spawnAppServer(this.options)
-    this.setState('running')
+    this.setState('starting')
+    await this.client.request('initialize', { clientInfo: this.clientInfo })
+    this.generation += 1
+    this.setState('running')
+    this.emit('runtime.ready', { generation: this.generation })
   }`

export const fcEdit = fileChange(
  [
    {
      path: at('packages/desktop/src/renderer/hooks/useAgentWorkspace.ts'),
      changeKind: 'update',
      diff: { preview: DIFF_EDIT, truncated: false },
    },
  ]
)
export const fcAdd = fileChange([
  {
    path: at('packages/desktop/src/core/runtime-ready.test.ts'),
    changeKind: 'add',
    diff: { preview: DIFF_ADD, truncated: false },
  },
])
export const fcDelete = fileChange([
  {
    path: at('packages/desktop/src/renderer/lib/schedule-resubscribe.ts'),
    changeKind: 'delete',
    diff: { preview: DIFF_DELETE, truncated: false },
  },
])
export const fcMove = fileChange([
  {
    path: at('packages/desktop/src/core/runtime/runtime-lanes.ts'),
    movedFrom: at('packages/desktop/src/core/codex-runtime-lanes.ts'),
    changeKind: 'move',
  },
])
export const fcMulti = fileChange([
  {
    path: at('packages/local-runtime-host/src/runtime-host.ts'),
    changeKind: 'update',
    diff: { preview: DIFF_HOST, truncated: false },
  },
  {
    path: at('packages/desktop/src/renderer/hooks/useAgentWorkspace.ts'),
    changeKind: 'update',
    diff: { preview: DIFF_EDIT, truncated: true },
  },
  {
    path: at('packages/desktop/src/core/runtime-ready.test.ts'),
    changeKind: 'add',
    diff: { preview: DIFF_ADD, truncated: false },
  },
])
export const fcInProgress = fileChange(
  [
    {
      path: at('packages/local-runtime-host/src/runtime-host.ts'),
      changeKind: 'update',
    },
  ],
  { status: 'inProgress' }
)
export const fcFailed = fileChange(
  [
    {
      path: at('packages/desktop/src/renderer/hooks/useAgentWorkspace.ts'),
      changeKind: 'update',
      diff: { preview: DIFF_EDIT, truncated: false },
    },
  ],
  {
    status: 'failed',
    error: execError(
      'patch_rejected',
      'Hunk #1 FAILED at 205: the file changed on disk since it was read.',
      true
    ),
  }
)

// ---------------------------------------------------------------------------
// Fixtures: tool calls (semantic categories)
// ---------------------------------------------------------------------------

export const toolRead = tool(
  'Read',
  { file_path: '/Users/dev/github/noop-desktop/packages/local-runtime-host/src/runtime-host.ts', offset: 60, limit: 80 },
  {
    output: textOut('    60→export class RuntimeHost extends EventEmitter {\n    61→  private child: ChildProcess | null = null\n    62→  private generation = 0'),
    durationMs: 14,
  }
)
export const toolGrep = tool(
  'Grep',
  { pattern: "setState\\('running'\\)", path: 'packages/local-runtime-host/src', output_mode: 'content' },
  {
    output: textOut('packages/local-runtime-host/src/runtime-host.ts:89:    this.setState(\'running\')'),
    durationMs: 52,
  }
)
export const toolGlob = tool(
  'Glob',
  { pattern: 'packages/desktop/src/**/*runtime*.test.ts' },
  {
    output: textOut('packages/desktop/src/core/codex-runtime-lanes.test.ts\npackages/desktop/src/core/runtime-recovery.test.ts'),
    durationMs: 18,
  }
)
export const toolLs = tool(
  'LS',
  { path: '/Users/dev/github/noop-desktop/packages/desktop/src/core' },
  { output: textOut('bots/\ncodex-account-manager.ts\ncodex-runtime-lanes.ts\nruntime-recovery.ts'), durationMs: 6 }
)
export const toolEdit = tool(
  'Edit',
  {
    file_path: '/Users/dev/github/noop-desktop/packages/local-runtime-host/src/runtime-host.ts',
    old_string: "    this.setState('running')",
    new_string:
      "    this.setState('starting')\n    await this.client.request('initialize', { clientInfo: this.clientInfo })\n    this.generation += 1\n    this.setState('running')\n    this.emit('runtime.ready', { generation: this.generation })",
  },
  { output: textOut('The file has been updated.'), durationMs: 40 }
)
export const toolWrite = tool(
  'Write',
  {
    file_path: '/Users/dev/github/noop-desktop/packages/desktop/src/core/runtime-ready.test.ts',
    content:
      "import { test } from 'node:test'\nimport assert from 'node:assert/strict'\n\ntest('emits runtime.ready after initialize', async () => {\n  assert.ok(true)\n})\n",
  },
  { output: textOut('File created successfully at: packages/desktop/src/core/runtime-ready.test.ts'), durationMs: 22 }
)
export const toolMultiEdit = tool(
  'MultiEdit',
  {
    file_path: '/Users/dev/github/noop-desktop/packages/desktop/src/renderer/hooks/useAgentWorkspace.ts',
    edits: [
      { old_string: "if (runtimeState !== 'running') return", new_string: "if (runtimePhase !== 'ready') return" },
      { old_string: 'setTimeout(resubscribeAll, 1500)', new_string: 'void resubscribeAll()' },
    ],
  },
  { output: textOut('Applied 2 edits.'), durationMs: 35 }
)
export const toolApplyPatch = tool(
  'apply_patch',
  {
    patch: [
      '*** Begin Patch',
      '*** Update File: packages/desktop/src/shared/frame-throttle.ts',
      '@@',
      '-export function createFrameThrottle(fn: () => void) {',
      '+export function createFrameThrottle(fn: () => void): () => void {',
      '   let scheduled = false',
      '*** End Patch',
    ].join('\n'),
  },
  { output: textOut('Success. Updated the following files:\nM packages/desktop/src/shared/frame-throttle.ts') }
)
export const toolBash = tool(
  'Bash',
  { command: 'pnpm --filter @noop-build/desktop typecheck', description: 'Typecheck desktop package' },
  {
    output: {
      success: true,
      content: [
        { type: 'text', text: '> @noop-build/desktop@0.42.0 typecheck\n> tsc --noEmit -p tsconfig.json && tsc --noEmit -p tsconfig.renderer.json' },
        { type: 'data', value: { type: 'commandMeta', exitCode: 0 } },
      ],
    },
    durationMs: 21_400,
  }
)
export const toolBashFailed = tool(
  'Bash',
  { command: 'pnpm --filter @noop-build/desktop lint' },
  {
    output: {
      success: false,
      content: [
        {
          type: 'text',
          text: "src/renderer/hooks/useAgentWorkspace.ts\n  248:7  error  'runtimeState' is assigned a value but never used  @typescript-eslint/no-unused-vars\n\n✖ 1 problem (1 error, 0 warnings)",
        },
        { type: 'data', value: { type: 'commandMeta', exitCode: 1 } },
      ],
    },
    durationMs: 8_900,
  }
)
export const toolBashRetry = tool(
  'Bash',
  { command: 'pnpm --filter @noop-build/desktop lint' },
  {
    output: {
      success: true,
      content: [
        { type: 'text', text: '✔ No problems found.' },
        { type: 'data', value: { type: 'commandMeta', exitCode: 0 } },
      ],
    },
    durationMs: 8_100,
  }
)
export const toolPython = tool(
  'execute_code',
  {
    code: "import json, pathlib\nmeta = json.loads(pathlib.Path('packages/agent-protocol/src/generated/method-metadata.json').read_text())\nprint(len(meta['methods']), 'methods')",
  },
  { output: textOut('214 methods'), durationMs: 640 }
)
export const toolWebFetch = tool(
  'WebFetch',
  { url: 'https://nodejs.org/api/child_process.html#event-spawn', prompt: 'When does the spawn event fire?' },
  {
    output: textOut('The `spawn` event is emitted once the child process has spawned successfully. It fires before any data is received via stdout or stderr.'),
    durationMs: 2_300,
  }
)
export const toolWebSearch = tool(
  'WebSearch',
  { query: 'electron renderer resubscribe ipc stream after main process restart' },
  {
    output: textOut(
      [
        'Found 4 results:',
        '- Electron IPC: ipcRenderer — https://www.electronjs.org/docs/latest/api/ipc-renderer',
        '- Process Model | Electron — https://www.electronjs.org/docs/latest/tutorial/process-model',
        '- [Handling utility process restarts](https://www.electronjs.org/docs/latest/api/utility-process)',
        '- Node.js child_process spawn event — https://nodejs.org/api/child_process.html#event-spawn',
      ].join('\n')
    ),
    durationMs: 1_800,
  }
)
export const toolBrowser = tool(
  'browser_navigate',
  { url: 'http://127.0.0.1:5247/' },
  { output: textOut('Navigated to http://127.0.0.1:5247/ (title: Noop Desktop)'), durationMs: 950 }
)
export const toolMcp = tool(
  'mcp__github__create_pull_request',
  {
    owner: 'noop-build',
    repo: 'Noop',
    title: 'desktop: resubscribe renderer streams only after runtime.ready',
    head: 'fix/runtime-ready-resubscribe',
    base: 'main',
  },
  {
    toolCallKind: 'mcp',
    tool: { name: 'mcp__github__create_pull_request', namespace: 'github', displayName: 'create_pull_request' },
    output: textOut('{"number": 1287, "html_url": "https://github.com/noop-build/Noop/pull/1287", "state": "open"}'),
    durationMs: 1_420,
  }
)
export const toolMcpFailed = tool(
  'mcp__linear__update_issue',
  { id: 'NOOP-412', state: 'In Review' },
  {
    status: 'failed',
    toolCallKind: 'mcp',
    tool: { name: 'mcp__linear__update_issue', namespace: 'linear' },
    output: {
      success: false,
      content: [],
      error: {
        code: 'mcp_auth_required',
        message: 'Linear MCP server needs re-authentication (401 Unauthorized).',
        category: 'authorization',
        retryable: false,
      },
    },
    durationMs: 380,
  }
)
export const toolMcpRunning = tool(
  'mcp__sentry__search_issues',
  { query: 'is:unresolved RuntimeHost restart', project: 'noop-desktop' },
  {
    status: 'inProgress',
    toolCallKind: 'mcp',
    tool: { name: 'mcp__sentry__search_issues', namespace: 'sentry' },
  }
)
export const toolGeneric = tool(
  'record_benchmark',
  { task: 'fix-git', harness: 'codex', durationMs: 184_000, passed: true },
  { output: textOut('Recorded run fix-git#14 (passed, 3m 4s).'), durationMs: 70 }
)
export const toolMemory = tool(
  'memory',
  { action: 'add', target: 'project notes', content: 'Runtime restarts must wait for runtime.ready before resubscribing.' },
  { output: textOut('Saved 1 memory.'), durationMs: 55 }
)
export const toolQuestion = tool(
  'AskUserQuestion',
  {
    questions: [
      {
        question: 'Should the idle-timeout reconnect also wait for runtime.ready?',
        header: 'Reconnect',
        options: [{ label: 'Yes, same path' }, { label: 'No, keep it immediate' }],
      },
    ],
  },
  { output: textOut('User answered: Yes, same path') }
)
export const toolTask = tool(
  'Task',
  {
    description: 'Audit other stream subscribers for the same restart race',
    prompt: 'Search packages/desktop/src for every events.subscribe caller and report which ones run before runtime.ready.',
    subagent_type: 'Explore',
  },
  {
    output: textOut(
      'Found **3** subscribers:\n\n- `useAgentWorkspace` — fixed in this turn\n- `useOrchestrationState` — subscribes on mount, **same race**\n- `useMemoryEvents` — already gated on `runtime.ready`'
    ),
    durationMs: 74_000,
  }
)
export const toolTaskRunning = tool(
  'Task',
  {
    description: 'Run the fix-git Frontier Harness task against the patched build',
    subagent_type: 'verifier',
  },
  { status: 'inProgress' }
)
export const toolTodo = tool(
  'TodoWrite',
  {
    todos: [
      { content: 'Reproduce frozen transcript after restart', status: 'completed', activeForm: 'Reproducing frozen transcript' },
      { content: 'Emit runtime.ready from RuntimeHost', status: 'completed', activeForm: 'Emitting runtime.ready' },
      { content: 'Gate renderer resubscribe on runtime.ready', status: 'in_progress', activeForm: 'Gating renderer resubscribe on runtime.ready' },
      { content: 'Fix useOrchestrationState subscriber', status: 'pending', activeForm: 'Fixing useOrchestrationState' },
      { content: 'Run desktop tests and typecheck', status: 'pending', activeForm: 'Running desktop tests' },
    ],
  },
  { output: textOut('Todos have been modified successfully.') }
)
export const toolUpdatePlan = tool(
  'update_plan',
  {
    explanation: 'Splitting the orchestration subscriber fix into its own step so it can be reviewed separately.',
    plan: [
      { step: 'Gate useAgentWorkspace resubscribe', status: 'completed' },
      { step: 'Gate useOrchestrationState resubscribe', status: 'in_progress' },
      { step: 'Dogfood a runtime restart in the real app', status: 'pending' },
    ],
  },
  { output: textOut('Plan updated') }
)
export const toolDeclined = tool(
  'Bash',
  { command: 'rm -rf node_modules && pnpm install' },
  { status: 'declined' }
)
export const toolInterrupted = tool(
  'Bash',
  { command: 'pnpm --filter @noop-build/desktop dev' },
  { status: 'interrupted' }
)
export const toolPending = tool(
  'Grep',
  { pattern: 'runtime.ready', path: 'packages' },
  { status: 'pending' }
)

// ---------------------------------------------------------------------------
// Fixtures: web search, images, subagents, misc items
// ---------------------------------------------------------------------------

export const webSearchDone: ItemOf<'webSearch'> = {
  ...meta(),
  type: 'webSearch',
  query: 'node child_process spawn event vs ready',
  action: 'search',
  results: [
    { title: 'Child process | Node.js Documentation', url: 'https://nodejs.org/api/child_process.html' },
  ],
}
export const webSearchRunning: ItemOf<'webSearch'> = {
  ...meta('inProgress'),
  type: 'webSearch',
  query: 'radix collapsible controlled vs uncontrolled defaultOpen',
}
export const webSearchFailed: ItemOf<'webSearch'> = {
  ...meta('failed'),
  type: 'webSearch',
  query: 'tailwind v4 light-dark() custom variant',
  error: { code: 'web_search_unavailable', message: 'Web search is disabled for this account.', category: 'provider', retryable: false },
}
export const imageView: ItemOf<'imageView'> = {
  ...meta(),
  type: 'imageView',
  content: { artifactRef: SCREENSHOT, mediaType: 'image/png', name: 'after-restart.png' },
}
export const imageGenDone: ItemOf<'imageGeneration'> = {
  ...meta(),
  type: 'imageGeneration',
  prompt: 'Empty-state illustration for the bot teams panel, flat, warm coral accent',
  outputs: [{ artifactRef: SCREENSHOT, mediaType: 'image/png', name: 'bot-teams-empty.png' }],
}
export const imageGenRunning: ItemOf<'imageGeneration'> = {
  ...meta('inProgress'),
  type: 'imageGeneration',
  prompt: 'App icon variant for the dim theme',
  outputs: [],
}
export const collabSpawn: ItemOf<'collaboration'> = {
  ...meta('inProgress'),
  type: 'collaboration',
  action: 'spawn',
  senderThreadId: 'thread-gallery',
  receiverThreadIds: ['thread-7f3a9c21e4b0', 'thread-c19d02aa5f17'],
  prompt: 'Audit stream subscribers for the restart race',
  modelRef: 'gpt-6.2-codex',
  reasoningEffort: 'medium',
  agents: [
    { threadId: 'thread-7f3a9c21e4b0', status: 'running' },
    { threadId: 'thread-c19d02aa5f17', status: 'pendingInit' },
  ],
}
export const collabWait: ItemOf<'collaboration'> = {
  ...meta(),
  type: 'collaboration',
  action: 'wait',
  senderThreadId: 'thread-gallery',
  receiverThreadIds: ['thread-7f3a9c21e4b0'],
  agents: [{ threadId: 'thread-7f3a9c21e4b0', status: 'completed' }],
}
export const collabFailed: ItemOf<'collaboration'> = {
  ...meta('failed'),
  type: 'collaboration',
  action: 'send',
  senderThreadId: 'thread-gallery',
  receiverThreadIds: ['thread-c19d02aa5f17'],
  agents: [{ threadId: 'thread-c19d02aa5f17', status: 'errored' }],
  error: execError('worker_errored', 'Worker thread exited before acknowledging the message.'),
}
export const subagentActivity: ItemOf<'subagentActivity'> = {
  ...meta(),
  type: 'subagentActivity',
  activityKind: 'review',
  agentThreadId: 'thread-7f3a9c21e4b0',
  graphPath: 'orchestrator/reviewer',
}
export const hookPrompt: ItemOf<'hookPrompt'> = {
  ...meta(),
  type: 'hookPrompt',
  fragments: [
    { text: '## Repository rules (from SessionStart hook)', hookRunId: 'hook-1' },
    { text: '- Never add `window.addEventListener(\'resize\')` in the renderer.', hookRunId: 'hook-1' },
    { text: '- Real agent runs must use a real task, never toy prompts.', hookRunId: 'hook-1' },
  ],
}
export const reviewEntered: ItemOf<'reviewMode'> = {
  ...meta(),
  type: 'reviewMode',
  transition: 'entered',
  review: 'Reviewing **uncommitted changes** against `main` (4 files).',
}
export const reviewExited: ItemOf<'reviewMode'> = {
  ...meta(),
  type: 'reviewMode',
  transition: 'exited',
  review:
    '**1 finding**\n\n- `useOrchestrationState.ts:88` still subscribes on mount and will race a restart the same way. Gate it on `runtime.ready` as well.',
}
export const sleepItem: ItemOf<'sleep'> = {
  ...meta(),
  type: 'sleep',
  reason: 'Waiting for CI on #1287',
  durationMs: 45_000,
}
export const compaction: ItemOf<'contextCompaction'> = {
  ...meta(),
  type: 'contextCompaction',
  coveredItemIds: Array.from({ length: 38 }, (_, i) => `item-old-${i}`),
}

// ---------------------------------------------------------------------------
// Fixtures: turns
// ---------------------------------------------------------------------------

const prCommand = cmd(
  "/bin/zsh -lc 'gh pr create --fill --base main --head fix/runtime-ready-resubscribe'",
  {
    output: {
      preview: 'Creating pull request for fix/runtime-ready-resubscribe into main in noop-build/Noop\n\nhttps://github.com/noop-build/Noop/pull/1287',
      truncated: false,
    },
    exitCode: 0,
    durationMs: 2_900,
  }
)

export const completedTurn = makeTurn(
  'turn-completed',
  'completed',
  [
    userPlain,
    reasoningDone,
    agentCommentary,
    cmdSearch,
    cmdRead,
    toolRead,
    reasoning(['**Gating on initialize**\n\nThe host reports `running` too early; gate on initialize.'], { seconds: 6 }),
    toolEdit,
    fcEdit,
    fcAdd,
    toolBashFailed,
    toolBashRetry,
    prCommand,
    agentFinal,
  ],
  { startedAt: iso(0), completedAt: iso(287), durationMs: 287_000 }
)

export const runningTurnStart = new Date(Date.now() - 47_000).toISOString()
export const runningTurn = makeTurn(
  'turn-running',
  'inProgress',
  [
    userWithAttachments,
    reasoningDone,
    cmdSearch,
    cmdRead,
    planInProgress,
    agentCommentary,
    toolRead,
    cmdRunning,
  ],
  { startedAt: runningTurnStart }
)

export const failedTurnWithError = makeTurn(
  'turn-failed-error',
  'failed',
  [
    userMsg('Run the fix-git benchmark task with the gpt-6.2-codex-max model.'),
    reasoning(['Starting the benchmark run.'], { seconds: 2 }),
  ],
  {
    startedAt: iso(0),
    completedAt: iso(3),
    error: {
      code: 'provider_error',
      message:
        'unexpected status 404 Not Found: {"error":{"message":"The model `gpt-6.2-codex-max` does not exist or you do not have access to it.","type":"invalid_request_error","code":"model_not_found"}}',
      category: 'provider',
      retryable: true,
    },
  }
)

export const failedTurnNoAnswer = makeTurn(
  'turn-failed-tools',
  'failed',
  [
    userMsg('Rebase fix/runtime-ready-resubscribe onto main and push.'),
    cmd("/bin/zsh -lc 'git fetch origin && git rebase origin/main'", {
      output: {
        preview:
          'Auto-merging packages/desktop/src/renderer/hooks/useAgentWorkspace.ts\nCONFLICT (content): Merge conflict in packages/desktop/src/renderer/hooks/useAgentWorkspace.ts\nerror: could not apply 3e1f9a2... desktop: gate resubscribe on runtime.ready',
        truncated: false,
      },
      exitCode: 1,
      durationMs: 3_100,
    }),
  ],
  { startedAt: iso(0), completedAt: iso(41) }
)

export const interruptedTurn = makeTurn(
  'turn-interrupted',
  'interrupted',
  [
    userMsg('Profile the window resize path and tell me where frames are dropped.'),
    reasoning(['Starting the perf harness against the dev instance.'], { seconds: 4 }),
    cmdInterrupted,
  ],
  { startedAt: iso(0), completedAt: iso(96) }
)

export const reviewTurn = makeTurn(
  'turn-review',
  'completed',
  [
    userMsg('/review'),
    reviewEntered,
    cmd("/bin/zsh -lc 'git diff --stat main'", {
      output: {
        preview:
          ' packages/desktop/src/renderer/hooks/useAgentWorkspace.ts | 31 ++++++++++++++-----\n packages/local-runtime-host/src/runtime-host.ts         | 22 +++++++++++---\n 2 files changed, 41 insertions(+), 12 deletions(-)',
        truncated: false,
      },
      exitCode: 0,
      durationMs: 60,
    }),
    reviewExited,
    agentMsg(
      'One finding: `useOrchestrationState` still subscribes before `runtime.ready`. Everything else looks correct.'
    ),
  ],
  { startedAt: iso(0), completedAt: iso(132) }
)

// ---------------------------------------------------------------------------
// Fixtures: approvals, user input, notices, attention
// ---------------------------------------------------------------------------

const allowOnce: ApprovalChoice = { choiceId: 'allow-once', label: 'Allow once', decision: 'allow', scope: 'once', interruptsTurn: false }
const allowSession: ApprovalChoice = { choiceId: 'allow-session', label: 'Allow for this session', decision: 'allow', scope: 'session', interruptsTurn: false }
const deny: ApprovalChoice = { choiceId: 'deny', label: 'Deny', decision: 'deny', scope: 'once', interruptsTurn: false }
const denyStop: ApprovalChoice = { choiceId: 'cancel', label: 'Deny and stop', decision: 'cancel', scope: 'turn', interruptsTurn: true }
const testPrefix = ['pnpm', '--filter', '@noop-build/desktop', 'test']
const ruleProject: ApprovalChoice = {
  choiceId: 'noop-rule-project',
  label: 'Always allow in this project',
  decision: 'allow',
  scope: 'policy',
  interruptsTurn: false,
  amendment: { kind: 'commandPolicy', value: { prefix: testPrefix } },
}
const ruleGlobal: ApprovalChoice = {
  ...ruleProject,
  choiceId: 'noop-rule-global',
  label: 'Always allow everywhere',
}

let approvalSeq = 0
function approval(
  action: AgentApproval['action'],
  choices: ApprovalChoice[],
  extra: Partial<AgentApproval> = {}
): AgentApproval {
  approvalSeq += 1
  return {
    approvalId: `approval-${approvalSeq}`,
    threadId: 'thread-gallery',
    turnId: 'turn-transcript-2',
    itemId: `approval-item-${approvalSeq}`,
    status: 'pending',
    requestedAt: iso(120),
    action,
    choices,
    ...extra,
  }
}

export const approvalCommand = approval(
  {
    type: 'command',
    command: 'pnpm --filter @noop-build/desktop test -- codex-runtime-lanes',
    cwd: at('.'),
    actions: [{ type: 'unknown', command: 'pnpm --filter @noop-build/desktop test -- codex-runtime-lanes' }],
  },
  [allowOnce, allowSession, deny, ruleProject, ruleGlobal],
  { reason: 'Run the runtime lanes tests to confirm the restart fix.' }
)
export const approvalCommandLongReason = approval(
  {
    type: 'command',
    command: 'git push origin fix/runtime-ready-resubscribe',
    actions: [{ type: 'unknown', command: 'git push origin fix/runtime-ready-resubscribe' }],
  },
  [allowOnce, deny, denyStop],
  {
    reason:
      'Pushing requires network access outside the sandbox. The branch contains the runtime.ready gating fix and its regression test; CI must run on it before the PR can be reviewed.\nNo force push is involved.',
  }
)
export const approvalFileSingle = approval(
  {
    type: 'fileChange',
    changes: [
      {
        path: at('packages/local-runtime-host/src/runtime-host.ts'),
        changeKind: 'update',
        diff: { preview: DIFF_HOST, truncated: false },
      },
    ],
  },
  [allowOnce, allowSession, deny]
)
export const approvalFileMulti = approval(
  {
    type: 'fileChange',
    changes: [
      {
        path: at('packages/desktop/src/renderer/hooks/useAgentWorkspace.ts'),
        changeKind: 'update',
        diff: { preview: DIFF_EDIT, truncated: false },
      },
      {
        path: at('packages/desktop/src/core/runtime-ready.test.ts'),
        changeKind: 'add',
        diff: { preview: DIFF_ADD, truncated: false },
      },
    ],
  },
  [allowOnce, deny]
)
export const approvalNetwork = approval(
  { type: 'networkAccess', host: 'registry.npmjs.org', protocol: 'https', port: 443 },
  [allowOnce, allowSession, deny]
)
export const approvalMcp = approval(
  {
    type: 'toolCall',
    tool: { name: 'mcp__github__create_pull_request', displayName: 'GitHub: create_pull_request', namespace: 'github' },
    arguments: { owner: 'noop-build', repo: 'Noop', title: 'desktop: resubscribe renderer streams only after runtime.ready', base: 'main', draft: true },
  },
  [allowOnce, allowSession, deny]
)
export const approvalToolBash = approval(
  { type: 'toolCall', tool: { name: 'Bash' }, arguments: { command: 'rm -rf packages/desktop/dist && pnpm --filter @noop-build/desktop build' } },
  [allowOnce, deny],
  { reason: 'Bash' }
)
export const approvalToolPython = approval(
  {
    type: 'toolCall',
    tool: { name: 'execute_code' },
    arguments: { code: "import subprocess\nout = subprocess.run(['git', 'log', '--oneline', '-20'], capture_output=True, text=True)\nprint(out.stdout)" },
  },
  [allowOnce, deny]
)
export const approvalToolEdit = approval(
  {
    type: 'toolCall',
    tool: { name: 'Edit' },
    arguments: {
      file_path: 'packages/desktop/src/renderer/hooks/useAgentWorkspace.ts',
      old_string: "if (runtimeState !== 'running') return\nsetTimeout(resubscribeAll, 1500)",
      new_string: "if (runtimePhase !== 'ready') return\nvoid resubscribeAll()",
    },
  },
  [allowOnce, allowSession, deny]
)
export const approvalToolRead = approval(
  { type: 'toolCall', tool: { name: 'Read' }, arguments: { file_path: '/Users/dev/.codex/config.toml' } },
  [allowOnce, deny],
  { reason: 'Reading a file outside the workspace.' }
)
export const approvalToolGrep = approval(
  { type: 'toolCall', tool: { name: 'Grep' }, arguments: { pattern: 'OPENAI_API_KEY', path: '/Users/dev/github' } },
  [allowOnce, deny]
)
export const approvalToolFetch = approval(
  { type: 'toolCall', tool: { name: 'WebFetch' }, arguments: { url: 'https://www.electronjs.org/docs/latest/api/utility-process' } },
  [allowOnce, allowSession, deny]
)
export const approvalToolTask = approval(
  { type: 'toolCall', tool: { name: 'Task', displayName: 'verifier' }, arguments: { description: 'Verify the restart fix end to end' } },
  [allowOnce, deny]
)
export const approvalToolGeneric = approval(
  { type: 'toolCall', tool: { name: 'record_benchmark' }, arguments: { task: 'fix-git', harness: 'claude', passed: true } },
  [allowOnce, deny]
)
export const approvalPermissions = approval(
  { type: 'permissions', requestedCapabilities: ['network', 'write:~/.npmrc', 'keychain:read'] },
  [allowOnce, allowSession, deny]
)
export const ruleApproved = approval(
  {
    type: 'command',
    command: 'pnpm --filter @noop-build/desktop test -- runtime-ready',
    actions: [{ type: 'unknown', command: 'pnpm --filter @noop-build/desktop test -- runtime-ready' }],
  },
  [allowOnce, deny],
  {
    turnId: 'turn-transcript-1',
    status: 'resolved',
    resolvedAt: iso(121),
    resolution: { choiceId: 'noop-rule-project' },
    autoApprovedByRule: 'pnpm --filter @noop-build/desktop test',
  }
)

let inputSeq = 0
function userInput(questions: AgentUserInput['questions']): AgentUserInput {
  inputSeq += 1
  return {
    inputRequestId: `input-${inputSeq}`,
    threadId: 'thread-gallery',
    turnId: 'turn-transcript-2',
    itemId: `input-item-${inputSeq}`,
    status: 'pending',
    requestedAt: iso(140),
    questions,
  }
}

export const inputSingle = userInput([
  {
    questionId: 'reconnect',
    header: 'Idle reconnect behavior',
    prompt: 'Should the idle-timeout reconnect also wait for runtime.ready?',
    secret: false,
    allowOther: false,
    minSelections: 1,
    maxSelections: 1,
    options: [
      { optionId: 'same', label: 'Yes, use the same path', description: 'One code path for restart and idle reconnect.' },
      { optionId: 'immediate', label: 'No, reconnect immediately', description: 'Keeps idle reconnect fast, but leaves two paths.' },
    ],
  },
])
export const inputMulti = userInput([
  {
    questionId: 'harnesses',
    header: 'Harnesses to dogfood',
    prompt: 'Which harnesses should the supervised dogfood run cover? Pick up to 2.',
    secret: false,
    allowOther: false,
    minSelections: 1,
    maxSelections: 2,
    options: [
      { optionId: 'codex', label: 'Codex', description: 'Uses the runtime lanes path.' },
      { optionId: 'claude', label: 'Claude Code', description: 'Uses the Claude driver subscription.' },
      { optionId: 'opencode', label: 'OpenCode', description: 'Uses the ACP bridge.' },
    ],
  },
])
export const inputMultiQuestion = userInput([
  {
    questionId: 'branch',
    header: 'Before I open the PR',
    prompt: 'Which base branch?',
    secret: false,
    allowOther: true,
    minSelections: 1,
    maxSelections: 1,
    options: [
      { optionId: 'main', label: 'main', description: 'Default branch.' },
      { optionId: 'release', label: 'release/0.42', description: 'Current release branch.' },
    ],
  },
  {
    questionId: 'title',
    header: 'PR title',
    prompt: 'PR title (leave the default or type your own)',
    secret: false,
    allowOther: true,
    minSelections: 1,
    maxSelections: 1,
  },
])
export const inputSecret = userInput([
  {
    questionId: 'token',
    header: 'Sentry auth token',
    prompt: 'The Sentry MCP server needs a test auth token for the staging project.',
    secret: true,
    allowOther: true,
    minSelections: 1,
    maxSelections: 1,
  },
])

export const warnings: AgentWarning[] = [
  {
    code: 'config_warning',
    severity: 'warning',
    recoverable: true,
    message:
      'Codex ignored 2 configuration settings.\nuser (/Users/dev/.codex/config.toml): `features.web_search_request` is ignored; use `tools.web_search`.\nproject (/Users/dev/github/noop-desktop/.codex/config.toml): `model_reasoning_summary = "brief"` is not a valid value.',
  },
  {
    code: 'deprecation_notice',
    severity: 'info',
    recoverable: true,
    message: 'Codex `--full-auto` is deprecated; use `--sandbox workspace-write --ask-for-approval on-request`.',
  },
  {
    code: 'claude_mcp_server_failed',
    severity: 'warning',
    recoverable: true,
    message: 'Connector `linear` failed to start: OAuth token expired.',
  },
  {
    code: 'hook_failed',
    severity: 'error',
    recoverable: false,
    message: 'PostToolUse hook `pnpm lint --fix` exited with code 2.\n`eslint` could not find config for packages/desktop/src/renderer/main.tsx',
  },
]

// ---------------------------------------------------------------------------
// Fixtures: diff rollup, PRs, transcript
// ---------------------------------------------------------------------------

export const rollupSmall = summarizeTurnDiffs([fcEdit, fcAdd, fcDelete])
export const rollupLarge = summarizeTurnDiffs([
  fcMulti,
  fcDelete,
  fcMove,
  toolEdit,
  toolMultiEdit,
  toolApplyPatch,
  toolWrite,
])
export const prsSingle: OpenedPullRequest[] = [
  { provider: 'github', url: 'https://github.com/noop-build/Noop/pull/1287', label: 'noop-build/Noop#1287', number: 1287 },
]
export const prsMulti: OpenedPullRequest[] = [
  ...prsSingle,
  { provider: 'github', url: 'https://github.com/noop-build/Noop/pull/1288', label: 'noop-build/Noop#1288', number: 1288 },
  { provider: 'gitlab', url: 'https://gitlab.com/noop-build/infra/-/merge_requests/57', label: 'infra!57', number: 57 },
]

export const transcriptTurns: AgentTurn[] = [
  makeTurn(
    'turn-transcript-1',
    'completed',
    [
      userMsg('Add a regression test for the runtime.ready gating.'),
      reasoning(['Adding a focused test next to the lanes tests.'], { seconds: 5 }),
      fcAdd,
      cmd("/bin/zsh -lc 'pnpm --filter @noop-build/desktop test -- runtime-ready'", {
        output: { preview: '✔ resubscribes renderer streams once the runtime is ready (41.2ms)\nℹ tests 1\nℹ pass 1', truncated: false },
        exitCode: 0,
        durationMs: 4_100,
      }),
      agentMsg('Added `runtime-ready.test.ts`; it fails on `main` and passes with the fix.'),
    ],
    { startedAt: iso(0), completedAt: iso(64) }
  ),
  makeTurn(
    'turn-transcript-2',
    'inProgress',
    [
      userMsg('Now push the branch and open the PR.'),
      reasoning(['Need network access to push.'], { status: 'inProgress' }),
    ],
    { startedAt: new Date(Date.now() - 12_000).toISOString() }
  ),
]

export const settledFoldTurn = makeTurn(
  'turn-status-settled',
  'completed',
  [userMsg('Summarize the diff.'), cmdSuccess, agentMsg('Two files changed.')],
  { startedAt: iso(0), completedAt: iso(75) }
)
export const settledNoFoldTurn = makeTurn(
  'turn-status-nofold',
  'completed',
  [userMsg('Thanks!'), agentMsg('You are welcome.')],
  { startedAt: iso(0), completedAt: iso(3) }
)

// A settled turn the user steered while the agent was writing its answer: the
// first answer, the steer, and the follow-up answer all stay visible.
export const steeredTurn = makeTurn(
  'turn-steered',
  'completed',
  [
    userMsg('Review how the composer handles a steer that misses the running turn.'),
    agentCommentary,
    cmdRead,
    agentMsg(
      'A missed steer is queued instead of dropped: `handleComposerSubmit` falls back to the queue when `onSteer` resolves `false`, so the message runs as the next turn.'
    ),
    userMsg('Also say whether a failed steer shows any toast.'),
    cmdSearch,
    agentMsg(
      'It does: `steerTurn` sets the workspace error banner with the driver message before the fallback queues the text.'
    ),
  ],
  { startedAt: iso(0), completedAt: iso(42), durationMs: 42_000 }
)

export const attentionWaiting: WorkspaceAttentionSummary = {
  waitingSessions: [
    { threadId: 't1', projectId: 'p1', title: 'Fix stream resubscribe after runtime restart', agentId: 'codex', agentShortName: 'Codex', state: 'waiting', reason: 'Waiting for approval', priority: 3, recencyAt: iso(300) },
    { threadId: 't2', projectId: 'p1', title: 'Bot teams: digest scheduling', agentId: 'claude', agentShortName: 'Claude', state: 'waiting', reason: 'Asked a question', priority: 2, recencyAt: iso(200) },
    { threadId: 't3', projectId: 'p1', title: 'OpenCode driver: model list refresh', agentId: 'opencode', agentShortName: 'OpenCode', state: 'waiting', reason: 'Needs attention', priority: 1, recencyAt: iso(100) },
  ],
  workingSessions: [],
  moreWaitingLabel: '2 more sessions need you',
  moreWorkingLabel: null,
  uncommittedFileCount: 4,
  hasContent: true,
}
export const attentionWorking: WorkspaceAttentionSummary = {
  waitingSessions: [],
  workingSessions: [
    { threadId: 't4', projectId: 'p1', title: 'Run fix-git benchmark on Claude Code', agentId: 'claude', agentShortName: 'Claude', state: 'working', reason: 'Working…', priority: 0, recencyAt: iso(300) },
    { threadId: 't5', projectId: 'p1', title: 'Resize perf: sidebar drag', agentId: 'codex', agentShortName: 'Codex', state: 'working', reason: 'Working…', priority: 0, recencyAt: iso(250) },
  ],
  moreWaitingLabel: null,
  moreWorkingLabel: '1 more session working',
  uncommittedFileCount: 0,
  hasContent: true,
}
export const attentionUncommitted: WorkspaceAttentionSummary = {
  waitingSessions: [],
  workingSessions: [],
  moreWaitingLabel: null,
  moreWorkingLabel: null,
  uncommittedFileCount: 1,
  hasContent: true,
}

// A long conversation (25 turns) for the turn rail and full-workspace stories.
const LONG_TOPICS = [
  ['Why does the sidebar flicker when a thread finishes?', 'The thread list re-sorts on every status event, so rows remount. Sorting now happens once per event batch.'],
  ['Add a test for the re-sort batching.', 'Added `thread-list.test.ts` covering three status events arriving in one frame.'],
  ['Can the composer keep its draft when I switch threads?', 'Drafts are now stored per thread and restored when you come back.'],
  ['Show the model name next to each answer.', 'Each answer now ends with the model and token count, read from the turn usage report.'],
  ['The diff rollup is too tall on small windows.', 'The rollup now caps at six files and shows a "Show all" toggle for the rest.'],
  ['Rename `useAgentWorkspace` to `useWorkspaceState`.', 'Renamed the hook and its 14 call sites; no behaviour change.'],
  ['Why is the first turn slow after launch?', 'The highlighter loads on first use. It now loads after the window is idle.'],
  ['Make bookmarks survive a reload.', 'Bookmarks are stored in localStorage per thread and read on mount.'],
] as const

export const longConversationTurns: AgentTurn[] = Array.from({ length: 25 }, (_, index) => {
  const [question, answer] = LONG_TOPICS[index % LONG_TOPICS.length]
  const turnId = `turn-long-${index + 1}`
  const items: AgentItem[] = [userMsg(question)]
  if (index % 3 === 0) items.push(cmd("/bin/zsh -lc 'pnpm test'", { exitCode: 0, durationMs: 4200 }))
  items.push(agentMsg(`${answer}\n\nTurn ${index + 1} of 25.`))
  return makeTurn(turnId, 'completed', items, {
    threadId: 'thread-long',
    startedAt: iso(index * 300),
    completedAt: iso(index * 300 + 45),
    durationMs: 45_000,
  })
})

export const longConversationThread: AgentThread = {
  threadId: 'thread-long',
  projectId: 'project-noop-desktop',
  title: 'Sidebar and composer polish',
  preview: LONG_TOPICS[0][0],
  lifecycle: 'active',
  status: { state: 'idle', blockers: [] },
  createdAt: iso(0),
  updatedAt: iso(25 * 300),
  recencyAt: iso(25 * 300),
  capabilities: { acceptsDirectInput: true, canFork: true, canInterrupt: true, canReview: true },
  turns: { data: longConversationTurns },
}
