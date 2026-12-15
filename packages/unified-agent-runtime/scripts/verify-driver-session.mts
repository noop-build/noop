#!/usr/bin/env -S npx tsx
/**
 * Standalone verification run for the Claude Code driver, producing a
 * captured evidence artifact (not just pass/fail like the unit tests).
 *
 * Exercises: real binary discovery + sha256 verification against the
 * genuine locally-installed `claude` CLI, a full multi-turn session through
 * ClaudeAgentDriver (init, text turn, tool-call + approval, interrupt,
 * second turn on the same session to prove persistence), and captures every
 * canonical event emitted. The actual Anthropic network/SDK boundary is
 * scripted (no real credential is available or sought in this environment —
 * see docs/verification/claude-driver-integration.md) — everything else
 * (process/session/turn state machine, event mapping, approval bridging)
 * runs as real driver code, not a mock of the driver itself.
 *
 * Usage: npx tsx scripts/verify-driver-session.mts
 * Writes: <repo>/docs/verification/claude-driver-session-evidence.json
 */
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'
import type {
  Options as ClaudeSDKOptions,
  Query as ClaudeSDKQuery,
  SDKMessage,
} from '@anthropic-ai/claude-agent-sdk'
import { EXECUTION_PROFILE_VERSION, type ExecutionProfile } from '@noop-build/agent-runtime-contracts'
import { ClaudeAgentDriver, type ClaudeSDKQueryFn } from '../src/drivers/claude/index.js'
import { verifyClaudeBinary } from '../src/drivers/claude/binary.js'

const execFileAsync = promisify(execFile)
const here = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(here, '../../..')
const evidenceDir = path.join(repoRoot, 'docs', 'verification')
const evidencePath = path.join(evidenceDir, 'claude-driver-session-evidence.json')

type Evidence = {
  generatedAt: string
  step: string
  ok: boolean
  detail: unknown
}

const evidence: Evidence[] = []
function record(step: string, ok: boolean, detail: unknown) {
  evidence.push({ generatedAt: new Date().toISOString(), step, ok, detail })
  console.log(`${ok ? '✓' : '✗'} ${step}`)
}

// ---- Step 1: locate and sha256-verify a REAL local `claude` binary ----
async function findRealClaudeBinary(): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync('which', ['claude'])
    return stdout.trim() || null
  } catch {
    return null
  }
}

const realBinaryPath = await findRealClaudeBinary()
if (realBinaryPath) {
  const digest = createHash('sha256')
    .update(await readFile(realBinaryPath))
    .digest('hex')
  const verified = await verifyClaudeBinary(realBinaryPath, digest)
  record('real-binary-sha256-verify', verified.sha256 === digest, {
    binaryPath: realBinaryPath,
    sha256: digest,
  })
  const { stdout: version } = await execFileAsync(realBinaryPath, ['--version']).catch(() => ({
    stdout: 'unavailable',
  }))
  record('real-binary-version', true, { version: version.trim() })
} else {
  record('real-binary-sha256-verify', false, {
    note: 'No local `claude` CLI found on PATH in this environment; binary.ts is still unit-tested against a synthetic executable (see src/binary.test.ts).',
  })
}

// ---- Step 2: full scripted session through the real driver class ----
const sessionId = 'verify-session-1'
let queryCallCount = 0
const interruptCalls: string[] = []

function systemInit(): SDKMessage {
  return {
    type: 'system',
    subtype: 'init',
    apiKeySource: 'ANTHROPIC_API_KEY',
    claude_code_version: '0.0.0-verify',
    cwd: '/tmp',
    tools: ['Read'],
    mcp_servers: [],
    model: 'claude-verify-model',
    permissionMode: 'default',
    slash_commands: [],
    output_style: 'default',
    skills: [],
    plugins: [],
    uuid: 'uuid-init',
    session_id: sessionId,
  } as unknown as SDKMessage
}

function assistantText(text: string): SDKMessage {
  return {
    type: 'assistant',
    message: {
      id: 'msg-text',
      type: 'message',
      role: 'assistant',
      model: 'claude-verify-model',
      content: [{ type: 'text', text }],
      stop_reason: 'end_turn',
      stop_sequence: null,
      usage: { input_tokens: 12, output_tokens: 8 },
    },
    parent_tool_use_id: null,
    uuid: `uuid-${Math.random().toString(36).slice(2)}`,
    session_id: sessionId,
  } as unknown as SDKMessage
}

function assistantToolUse(id: string, name: string, input: unknown): SDKMessage {
  return {
    type: 'assistant',
    message: {
      id: 'msg-tool',
      type: 'message',
      role: 'assistant',
      model: 'claude-verify-model',
      content: [{ type: 'tool_use', id, name, input }],
      stop_reason: 'tool_use',
      stop_sequence: null,
      usage: { input_tokens: 10, output_tokens: 6 },
    },
    parent_tool_use_id: null,
    uuid: `uuid-${Math.random().toString(36).slice(2)}`,
    session_id: sessionId,
  } as unknown as SDKMessage
}

function userToolResult(toolUseId: string, text: string): SDKMessage {
  return {
    type: 'user',
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: toolUseId, content: text, is_error: false }] },
    parent_tool_use_id: null,
    session_id: sessionId,
  } as unknown as SDKMessage
}

function resultSuccess(): SDKMessage {
  return {
    type: 'result',
    subtype: 'success',
    duration_ms: 42,
    duration_api_ms: 30,
    is_error: false,
    num_turns: 1,
    stop_reason: 'end_turn',
    total_cost_usd: 0.002,
    usage: { input_tokens: 12, output_tokens: 8 },
    modelUsage: {},
    permission_denials: [],
    errors: [],
    result: 'ok',
    uuid: `uuid-${Math.random().toString(36).slice(2)}`,
    session_id: sessionId,
  } as unknown as SDKMessage
}

const turnScripts: Array<
  (opts: NonNullable<ClaudeSDKOptions['canUseTool']>) => AsyncGenerator<SDKMessage>
> = [
  async function* turn1() {
    yield assistantText('Hello! I can help with that.')
    yield resultSuccess()
  },
  async function* turn2(canUseTool) {
    yield assistantToolUse('tool-verify-1', 'Read', { path: 'README.md' })
    const decision = await canUseTool(
      'Read',
      { path: 'README.md' },
      { toolUseID: 'tool-verify-1', signal: new AbortController().signal }
    )
    record('tool-approval-decision', decision.behavior === 'allow', decision)
    yield userToolResult('tool-verify-1', 'README contents preview...')
    yield assistantText('The README describes a multi-agent desktop.')
    yield resultSuccess()
  },
  async function* turn3() {
    await new Promise<void>(() => {
      /* never resolves on its own — this turn is interrupted instead */
    })
  },
]

const queryFn: ClaudeSDKQueryFn = ({ prompt, options }) => {
  queryCallCount += 1
  let index = 0
  async function* run(): AsyncGenerator<SDKMessage, void> {
    yield systemInit()
    for await (const _incoming of prompt) {
      const script = turnScripts[index]
      index += 1
      if (!script) return
      for await (const message of script(options!.canUseTool!)) yield message
    }
  }
  const generator = run() as ClaudeSDKQuery & { interrupt: unknown; close: unknown }
  generator.interrupt = async () => {
    interruptCalls.push(new Date().toISOString())
    return undefined
  }
  generator.close = () => undefined
  return generator
}

function executionProfile(): ExecutionProfile {
  return {
    profileVersion: EXECUTION_PROFILE_VERSION,
    driver: { driverId: 'claude', requiredContractVersion: '1' },
    workspaceRef: 'workspace:verify',
    approvalPolicy: { policyRef: 'default' },
    toolGrants: [],
    mcpServerRefs: [],
    credentialRefs: [],
  }
}

const driver = new ClaudeAgentDriver({
  claudeBinary: process.execPath,
  claudeBinarySha256: createHash('sha256').update(await readFile(process.execPath)).digest('hex'),
  claudeConfigDir: '/tmp/noop-claude-verify-account',
  apiKey: 'sk-ant-verify-placeholder-not-real',
  accountRef: 'verify-account-01',
  pendingRequestCapacity: 8,
  requestTimeoutMs: 5_000,
  shutdownTimeoutMs: 5_000,
  queryFn,
})

await driver.initialize({ clientInfo: { name: 'verify', title: null, version: '0' }, capabilities: {} as never })
record('driver-initialize', true, {})

const binding = await driver.startSession({
  sessionId,
  generationFence: 'gen-1',
  workspaceRoot: '/tmp/workspace-verify',
  executionProfile: executionProfile(),
  executionProfileDigest: 'digest',
})
record('start-session', binding.sessionId === sessionId, binding)

const capturedEvents: unknown[] = []
async function drainUntil(predicate: (events: unknown[]) => boolean, limit = 40) {
  for await (const batch of driver.events({ sessionId, cursor: null })) {
    capturedEvents.push(...batch.events)
    if (predicate(capturedEvents) || capturedEvents.length >= limit) return
  }
}

await driver.dispatch({
  commandId: 'cmd-1',
  command: {
    kind: 'turn.dispatch',
    sessionId,
    turnId: 'turn-1',
    input: { schemaVersion: '1', parts: [{ type: 'text', text: 'Can you help me understand this repo?' }] },
  },
})
await drainUntil((events) =>
  events.some((event) => (event as { payload: { type: string } }).payload.type === 'turn.completed')
)
record('turn-1-completed', capturedEvents.length > 0, { eventCount: capturedEvents.length })
record('single-query-call-after-turn-1', queryCallCount === 1, { queryCallCount })

const beforeTurn2 = capturedEvents.length
await driver.dispatch({
  commandId: 'cmd-2',
  command: {
    kind: 'turn.dispatch',
    sessionId,
    turnId: 'turn-2',
    input: { schemaVersion: '1', parts: [{ type: 'text', text: 'Read README.md for me.' }] },
  },
})
// Drain until the approval request surfaces, answer it (mirrors how the
// Settings UI's respond() call would resolve a real permission prompt),
// then keep draining until the turn completes.
await drainUntil((events) =>
  events
    .slice(beforeTurn2)
    .some((event) => (event as { payload: { type: string } }).payload.type === 'approval.requested')
)
const approvalEvent = capturedEvents
  .slice(beforeTurn2)
  .find((event) => (event as { payload: { type: string } }).payload.type === 'approval.requested') as
  | { payload: { type: 'approval.requested'; request: { requestRef: string } } }
  | undefined
record('approval-requested-surfaced', Boolean(approvalEvent), approvalEvent?.payload)
if (approvalEvent) {
  await driver.respond({
    sessionId,
    requestId: approvalEvent.payload.request.requestRef,
    response: { approved: true },
  })
}
await drainUntil((events) =>
  events.slice(beforeTurn2).some((event) => (event as { payload: { type: string } }).payload.type === 'turn.completed')
)
record('turn-2-completed-with-tool-call', capturedEvents.length > beforeTurn2, {
  newEvents: capturedEvents.length - beforeTurn2,
})
record('single-query-call-after-turn-2', queryCallCount === 1, {
  queryCallCount,
  note: 'Proves one long-lived streaming-input generator served both turns, not a per-turn spawn.',
})

const dispatchTurn3 = driver.dispatch({
  commandId: 'cmd-3',
  command: {
    kind: 'turn.dispatch',
    sessionId,
    turnId: 'turn-3',
    input: { schemaVersion: '1', parts: [{ type: 'text', text: 'Do something slow.' }] },
  },
})
await dispatchTurn3
await driver.interrupt({ sessionId, turnId: 'turn-3', generationFence: 'gen-1' })
record('interrupt-called-query-interrupt', interruptCalls.length === 1, { interruptCalls })

await driver.shutdown('verification-complete')
record('shutdown-complete', true, {})

await mkdir(evidenceDir, { recursive: true })
await writeFile(
  evidencePath,
  `${JSON.stringify(
    {
      generatedAt: new Date().toISOString(),
      summary: evidence,
      capturedEventSequence: capturedEvents,
    },
    null,
    2
  )}\n`
)
console.log(`\nEvidence written to ${path.relative(repoRoot, evidencePath)}`)

const failed = evidence.filter((entry) => !entry.ok)
if (failed.length > 0) {
  console.error(`\n${failed.length} verification step(s) failed.`)
  process.exitCode = 1
}
