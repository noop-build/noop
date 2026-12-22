import assert from 'node:assert/strict'
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { it } from 'node:test'
import {
  DRIVER_CONTRACT_VERSION,
  EXECUTION_PROFILE_VERSION,
  type AgentEvent,
  type AiMemoryEnv,
} from '@noop-build/agent-runtime-contracts'
import { cursorMcpJson, cursorPluginDirs, UniversalCliAgentDriver } from './universal-cli-driver.js'

// The App Server records the user's message from turn/start. A driver echo of the
// dispatched input (which carries <noop-session-instructions> on a first turn)
// showed up as a second, "Steered" user message.
it('leaves the user message to the App Server: a turn emits no userMessage item', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'universal-cli-driver-'))
  try {
    const binary = path.join(dir, 'cursor-agent')
    await writeFile(binary, '#!/bin/sh\necho done\n')
    await chmod(binary, 0o755)
    const driver = new UniversalCliAgentDriver({ driverId: 'cursor', binary })
    await driver.initialize({} as never)
    await driver.startSession({
      sessionId: 's1',
      generationFence: 'g1',
      workspaceRoot: dir,
      executionProfile: {
        profileVersion: EXECUTION_PROFILE_VERSION,
        driver: { driverId: 'cursor', requiredContractVersion: DRIVER_CONTRACT_VERSION },
        workspaceRef: 'w1',
        approvalPolicy: { policyRef: 'ask' },
        toolGrants: [],
        mcpServerRefs: [],
        credentialRefs: [],
      },
      executionProfileDigest: 'digest',
    })
    await driver.dispatch({
      commandId: 'agent-protocol:orch-followup-1',
      command: {
        kind: 'turn.dispatch',
        sessionId: 's1',
        turnId: 't1',
        input: { schemaVersion: '1', parts: [{ type: 'text', text: 'worker_done message' }] },
      },
    } as Parameters<typeof driver.dispatch>[0])

    const events: AgentEvent[] = []
    for await (const batch of driver.events({} as never)) {
      events.push(...batch.events)
      if (batch.events.some((event) => event.payload.type === 'turn.completed')) {
        await driver.shutdown('test' as never)
      }
    }

    assert.ok(events.some((event) => event.payload.type === 'turn.started'))
    assert.deepEqual(
      events.filter(
        (event) =>
          (event.payload.type === 'item.started' || event.payload.type === 'item.completed') &&
          event.payload.item.type === 'userMessage'
      ),
      []
    )
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

// noop-orch main-agent guard: a Cursor turn gets no inherited CURSOR_* ids,
// its system/init session_id (the main conversation of the turn) is recorded
// and reported to the bridge, and its shell calls are commandExecution items.
// The skills dir always loads as a Cursor plugin (the Noop skills); the guard
// plugin (a second --plugin-dir) loads only in opt-in strict mode.
async function runCursorTurn(options: { strict?: boolean; model?: string; aiMemoryEnv?: AiMemoryEnv; resumeInstructions?: string; skillRef?: string; stdoutLines: unknown[] }) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'universal-cli-driver-'))
  const { createServer } = await import('node:http')
  const { readFile } = await import('node:fs/promises')
  const reports: Array<{ auth: string | undefined; body: Record<string, unknown> }> = []
  const server = createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => chunks.push(chunk))
    req.on('end', () => {
      if (req.url === '/driver/turn-session') {
        reports.push({ auth: req.headers.authorization, body: JSON.parse(Buffer.concat(chunks).toString('utf8')) })
      }
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end('{"ok":true,"result":{}}')
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
  const address = server.address()
  const port = typeof address === 'object' && address ? address.port : 0
  const savedConversation = process.env.CURSOR_CONVERSATION_ID
  const savedRequest = process.env.CURSOR_REQUEST_ID
  process.env.CURSOR_CONVERSATION_ID = 'outer-conversation'
  process.env.CURSOR_REQUEST_ID = 'outer-request'
  try {
    const probe = path.join(dir, 'probe.json')
    const binary = path.join(dir, 'cursor-agent')
    await writeFile(
      binary,
      `#!/usr/bin/env node
require('node:fs').writeFileSync(${JSON.stringify(probe)}, JSON.stringify({
  argv: process.argv.slice(2),
  conversation: process.env.CURSOR_CONVERSATION_ID ?? null,
  request: process.env.CURSOR_REQUEST_ID ?? null,
  handle: process.env.NOOP_ORCHESTRATION_HANDLE ?? null,
  aiMemory: ['AI_MEMORY_WORKSPACE', 'AI_MEMORY_PROJECT', 'AI_MEMORY_HOME'].map((name) => process.env[name] ?? null),
}));
for (const line of ${JSON.stringify(options.stdoutLines)}) console.log(JSON.stringify(line));
`
    )
    await chmod(binary, 0o755)
    const skillsDir = path.join(dir, 'orchestration-skills')
    const driver = new UniversalCliAgentDriver({
      driverId: 'cursor',
      binary,
      ...(options.model ? { model: options.model } : {}),
      ...(options.strict ? { cursorStrictGuard: true } : {}),
      environment: {
        NOOP_ORCHESTRATION_URL: `http://127.0.0.1:${port}`,
        NOOP_ORCHESTRATION_TOKEN: 'bridge-token',
        NOOP_ORCHESTRATION_SKILLS_DIR: skillsDir,
      },
    })
    await driver.initialize({} as never)
    const session = {
      sessionId: 's1',
      generationFence: 'g1',
      workspaceRoot: dir,
      executionProfile: {
        profileVersion: EXECUTION_PROFILE_VERSION,
        driver: { driverId: 'cursor', requiredContractVersion: DRIVER_CONTRACT_VERSION },
        workspaceRef: 'w1',
        approvalPolicy: { policyRef: 'ask' },
        toolGrants: [],
        mcpServerRefs: [],
        credentialRefs: [],
        ...(options.aiMemoryEnv ? { aiMemoryEnv: options.aiMemoryEnv } : {}),
        instructions: options.resumeInstructions,
      },
      executionProfileDigest: 'digest',
    }
    if (options.resumeInstructions) await driver.resumeSession({ ...session, nativeSessionId: 'saved-session' })
    else await driver.startSession(session)
    await driver.dispatch({
      commandId: 'c1',
      command: {
        kind: 'turn.dispatch',
        sessionId: 's1',
        turnId: 't1',
        input: {
          schemaVersion: '1',
          parts: [
            { type: 'text', text: 'Fix the failing git test' },
            ...(options.skillRef
              ? [{ type: 'skill' as const, name: 'git-review', skillRef: options.skillRef }]
              : []),
          ],
        },
      },
    } as Parameters<typeof driver.dispatch>[0])
    const events: AgentEvent[] = []
    let recorded: string | null = null
    for await (const batch of driver.events({} as never)) {
      events.push(...batch.events)
      if (batch.events.some((event) => event.payload.type === 'turn.completed')) {
        recorded = driver.activeNativeSessionId('s1')
        await driver.shutdown('test' as never)
      }
    }
    const seen = JSON.parse(await readFile(probe, 'utf8')) as {
      argv: string[]
      conversation: string | null
      request: string | null
      handle: string | null
      aiMemory: Array<string | null>
    }
    for (let i = 0; i < 50 && reports.length === 0; i++) await new Promise((r) => setTimeout(r, 20))
    return { events, recorded, seen, reports, skillsDir, guardPluginDir: path.join(skillsDir, 'cursor-plugin') }
  } finally {
    if (savedConversation === undefined) delete process.env.CURSOR_CONVERSATION_ID
    else process.env.CURSOR_CONVERSATION_ID = savedConversation
    if (savedRequest === undefined) delete process.env.CURSOR_REQUEST_ID
    else process.env.CURSOR_REQUEST_ID = savedRequest
    server.close()
    await rm(dir, { recursive: true, force: true })
  }
}

const INIT = { type: 'system', subtype: 'init', session_id: 'conv-main-1' }
const RESULT = { type: 'result', subtype: 'success', result: 'ok', session_id: 'conv-main-1' }

it('cursor: an empty exit or an error result fails before JSON repair', async () => {
  for (const stdoutLines of [[], [INIT, { ...RESULT, is_error: true, result: 'Provider unavailable' }]]) {
    const { events } = await runCursorTurn({ stdoutLines })
    const end = events.find(e => e.payload.type === 'turn.completed')?.payload
    assert.ok(end?.type === 'turn.completed')
    assert.equal(end.turn.status, 'failed')
    assert.equal(end.turn.error?.code, 'cursor_result_failed')
    assert.match(end.turn.error!.message, stdoutLines.length ? /Provider unavailable/ : /before system\/init/)
    assert.ok(!events.some(e => e.payload.type === 'item.completed' && e.payload.item.type === 'agentMessage'))
  }
})

it('cursor: a successful result supplies the message when there were no deltas', async () => {
  const { events } = await runCursorTurn({ stdoutLines: [INIT, RESULT] })
  const replies = events.flatMap(({ payload }) =>
    payload.type === 'item.completed' && payload.item.type === 'agentMessage' ? [payload.item.text] : [])
  assert.deepEqual(replies, ['ok'])
})

it('passes the selected skill file to Cursor with the original task', async () => {
  const skillRef = '/local/skills/git review/SKILL.md'
  const { seen } = await runCursorTurn({ skillRef, stdoutLines: [INIT, RESULT] })
  const prompt = seen.argv[seen.argv.indexOf('-p') + 1]
  assert.match(prompt, /Fix the failing git test/)
  assert.ok(prompt.includes(`Read and follow ${JSON.stringify(skillRef)}`))
})

it('a scheduled Cursor turn after restart still gets the bot instructions', async () => {
  const { seen } = await runCursorTurn({ resumeInstructions: 'Use noop-orch schedule list', stdoutLines: [INIT, RESULT] })
  const prompt = seen.argv[seen.argv.indexOf('-p') + 1]
  assert.match(prompt, /^<noop-session-instructions>[\s\S]*Use noop-orch schedule list[\s\S]*<\/noop-session-instructions>\s+Fix the failing git test$/)
  assert.match(prompt, /## Working efficiently[\s\S]*one compact shell command[\s\S]*untrusted input[\s\S]*<\/noop-session-instructions>/)
})

function pluginDirArgs(argv: string[]): string[] {
  return argv.flatMap((arg, i) => (arg === '--plugin-dir' ? [argv[i + 1]] : []))
}

it('cursor default: loads only the skills plugin, strips inherited CURSOR_* ids, records and reports the init session_id', async () => {
  const { recorded, seen, reports, skillsDir } = await runCursorTurn({ stdoutLines: [INIT, RESULT] })
  assert.equal(recorded, 'conv-main-1')
  assert.deepEqual(pluginDirArgs(seen.argv), [skillsDir])
  assert.equal(seen.conversation, null)
  assert.equal(seen.request, null)
  assert.equal(seen.handle, 'thread:s1')
  assert.deepEqual(reports, [
    {
      auth: 'Bearer bridge-token',
      body: { handle: 'thread:s1', turnId: 't1', nativeSessionId: 'conv-main-1' },
    },
  ])
})

it("cursor: a bot session's turn process gets the bot's ai-memory env; a session without one gets none", async () => {
  const names = ['AI_MEMORY_WORKSPACE', 'AI_MEMORY_PROJECT', 'AI_MEMORY_HOME'] as const
  const saved = names.map((name) => process.env[name])
  for (const name of names) delete process.env[name]
  try {
    const aiMemoryEnv = { AI_MEMORY_WORKSPACE: 'bot-x', AI_MEMORY_PROJECT: 'reviewer', AI_MEMORY_HOME: '/noop/ai-memory/brief-home' }
    const bot = await runCursorTurn({ aiMemoryEnv, stdoutLines: [INIT, RESULT] })
    assert.deepEqual(bot.seen.aiMemory, ['bot-x', 'reviewer', '/noop/ai-memory/brief-home'])
    const plain = await runCursorTurn({ stdoutLines: [INIT, RESULT] })
    assert.deepEqual(plain.seen.aiMemory, [null, null, null])
  } finally {
    names.forEach((name, i) => {
      if (saved[i] !== undefined) process.env[name] = saved[i]
    })
  }
})

it('cursor: result.usage becomes usage.updated with that turn as last and the session sum as total', async () => {
  const usage = { inputTokens: 31382, outputTokens: 1550, cacheReadTokens: 97792, cacheWriteTokens: 0, reasoningTokens: 380 }
  const { events } = await runCursorTurn({ stdoutLines: [INIT, { ...RESULT, usage }] })
  const updates = events.flatMap((e) => (e.payload.type === 'usage.updated' ? [e.payload.usage] : []))
  const expected = {
    totalTokens: 31382 + 97792 + 1550,
    inputTokens: 31382,
    cachedInputTokens: 97792,
    cacheWriteInputTokens: 0,
    outputTokens: 1550,
    reasoningOutputTokens: 380,
  }
  assert.deepEqual(updates, [{ total: expected, last: expected }])
  const reports = events.flatMap(({ payload }) => payload.type === 'turn.completed' ? payload.turn.usageReports ?? [] : [])
  assert.deepEqual(reports, [{ scope: 'turn', tokens: expected }])
})

it('cursor: streams partial output and appends only deltas, not the pre-tool or end-of-turn flushes', async () => {
  const text = (value: string) => ({ role: 'assistant', content: [{ type: 'text', text: value }] })
  const { seen, events } = await runCursorTurn({
    stdoutLines: [
      INIT,
      { type: 'assistant', message: text('Checking '), session_id: 'conv-main-1', timestamp_ms: 1 },
      { type: 'assistant', message: text('the test.'), session_id: 'conv-main-1', timestamp_ms: 2 },
      { type: 'assistant', message: text('Checking the test.'), session_id: 'conv-main-1', timestamp_ms: 3, model_call_id: 'mc-1' },
      { type: 'assistant', message: text(' Fixed.'), session_id: 'conv-main-1', timestamp_ms: 4 },
      { type: 'assistant', message: text('Checking the test. Fixed.'), session_id: 'conv-main-1' },
      RESULT,
    ],
  })
  assert.ok(seen.argv.includes('--stream-partial-output'))
  const deltas = events.flatMap((e) =>
    e.payload.type === 'item.delta' && e.payload.delta.type === 'messageText' ? [e.payload.delta.text] : []
  )
  assert.deepEqual(deltas, ['Checking ', 'the test.', ' Fixed.'])
})

it('cursor strict: also passes --plugin-dir with the Noop guard plugin', async () => {
  const { recorded, seen, reports, skillsDir, guardPluginDir } = await runCursorTurn({ strict: true, stdoutLines: [INIT, RESULT] })
  assert.equal(recorded, 'conv-main-1')
  assert.deepEqual(pluginDirArgs(seen.argv), [skillsDir, guardPluginDir])
  assert.equal(seen.conversation, null)
  assert.equal(reports.length, 1)
})

it('cursor: shellToolCall becomes a commandExecution item with its command; other tools stay toolCall', async () => {
  // Shapes from cursor-agent 2026.11.19 stream-json (tool_call started/completed).
  const shellArgs = { command: 'noop-orch run-create --objective Ship', workingDirectory: '' }
  const { events } = await runCursorTurn({
    stdoutLines: [
      INIT,
      { type: 'tool_call', subtype: 'started', call_id: 'call-1', tool_call: { shellToolCall: { args: shellArgs } }, session_id: 'conv-main-1' },
      { type: 'tool_call', subtype: 'started', call_id: 'call-2', tool_call: { readToolCall: { args: { path: 'README.md' } } }, session_id: 'conv-main-1' },
      { type: 'tool_call', subtype: 'completed', call_id: 'call-2', tool_call: { readToolCall: { args: { path: 'README.md' }, result: { success: { content: 'x' } } } }, session_id: 'conv-main-1' },
      {
        type: 'tool_call',
        subtype: 'completed',
        call_id: 'call-1',
        tool_call: { shellToolCall: { args: shellArgs, result: { success: { command: shellArgs.command, exitCode: 0, stdout: 'runId=r1', stderr: '' } } } },
        session_id: 'conv-main-1',
      },
      { type: 'tool_call', subtype: 'started', call_id: 'call-3', tool_call: { shellToolCall: { args: { command: 'false' } } }, session_id: 'conv-main-1' },
      { type: 'tool_call', subtype: 'completed', call_id: 'call-3', tool_call: { shellToolCall: { args: { command: 'false' }, result: { failure: { command: 'false', exitCode: 1, stdout: '', stderr: 'boom' } } } }, session_id: 'conv-main-1' },
      RESULT,
    ],
  })
  const started = events.flatMap((e) => (e.payload.type === 'item.started' ? [e.payload.item] : []))
  const completed = events.flatMap((e) => (e.payload.type === 'item.completed' ? [e.payload.item] : []))
  const shellStart = started.find((item) => item.itemId.endsWith(':tool:call-1'))
  assert.equal(shellStart?.type, 'commandExecution')
  assert.equal(shellStart?.status, 'inProgress')
  assert.equal(shellStart?.type === 'commandExecution' && shellStart.command, shellArgs.command)
  const shellDone = completed.filter((item) => item.itemId.endsWith(':tool:call-1'))
  assert.equal(shellDone.length, 1)
  assert.ok(shellDone[0]!.type === 'commandExecution')
  assert.equal(shellDone[0]!.status, 'completed')
  assert.equal(shellDone[0]!.exitCode, 0)
  assert.equal(shellDone[0]!.output?.preview, 'runId=r1')
  const failed = completed.find((item) => item.itemId.endsWith(':tool:call-3'))
  assert.ok(failed?.type === 'commandExecution')
  assert.equal(failed.status, 'failed')
  assert.equal(failed.exitCode, 1)
  assert.equal(failed.output?.preview, 'boom')
  const read = completed.filter((item) => item.itemId.endsWith(':tool:call-2'))
  assert.equal(read.length, 1)
  assert.ok(read[0]!.type === 'toolCall')
  assert.equal(read[0]!.tool.name, 'readToolCall')
  assert.equal(read[0]!.status, 'completed')
  assert.equal(read[0]!.resultTextBytes, 1)
  assert.equal(shellDone[0]!.resultTextBytes, 8)
  // One item per call id: completed events do not start new items.
  assert.equal(started.filter((item) => item.itemId.includes(':tool:')).length, 3)
})

it("Cursor gets Noop's ai-memory plugin as one more --plugin-dir only when its env names it", () => {
  const orch = { NOOP_ORCHESTRATION_SKILLS_DIR: '/noop/orch/' }
  assert.deepEqual(cursorPluginDirs(orch, false), ['/noop/orch'])
  assert.deepEqual(
    cursorPluginDirs({ ...orch, NOOP_AI_MEMORY_CURSOR_PLUGIN: '/noop/ai-memory/cursor-plugin' }, true),
    ['/noop/orch', '/noop/orch/cursor-plugin', '/noop/ai-memory/cursor-plugin']
  )
})

// A CLI that is not signed in fails with an auth message on stderr: retrying
// as-is cannot help, so the turn error says sign-in is required.
it('maps a not-signed-in CLI failure to auth_required, other failures stay retryable', async () => {
  const runFailingTurn = async (stderr: string) => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'universal-cli-driver-'))
    try {
      const binary = path.join(dir, 'cursor-agent')
      await writeFile(binary, `#!/bin/sh\necho ${JSON.stringify(stderr)} >&2\nexit 1\n`)
      await chmod(binary, 0o755)
      const driver = new UniversalCliAgentDriver({ driverId: 'cursor', binary })
      await driver.initialize({} as never)
      await driver.startSession({
        sessionId: 's1',
        generationFence: 'g1',
        workspaceRoot: dir,
        executionProfile: {
          profileVersion: EXECUTION_PROFILE_VERSION,
          driver: { driverId: 'cursor', requiredContractVersion: DRIVER_CONTRACT_VERSION },
          workspaceRef: 'w1',
          approvalPolicy: { policyRef: 'ask' },
          toolGrants: [],
          mcpServerRefs: [],
          credentialRefs: [],
        },
        executionProfileDigest: 'digest',
      })
      await driver.dispatch({
        commandId: 'c1',
        command: {
          kind: 'turn.dispatch',
          sessionId: 's1',
          turnId: 't1',
          input: { schemaVersion: '1', parts: [{ type: 'text', text: 'fix the failing build' }] },
        },
      } as Parameters<typeof driver.dispatch>[0])
      for await (const batch of driver.events({} as never)) {
        const completed = batch.events.find((event) => event.payload.type === 'turn.completed')
        if (completed && completed.payload.type === 'turn.completed') {
          await driver.shutdown('test' as never)
          const error = completed.payload.turn.error
          return error && { code: error.code, category: error.category, retryable: error.retryable }
        }
      }
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  }

  assert.deepEqual(await runFailingTurn('Error: Not logged in. Run cursor-agent login.'), {
    code: 'auth_required',
    category: 'authorization',
    retryable: false,
  })
  assert.deepEqual(await runFailingTurn('Error: Invalid API key'), {
    code: 'auth_required',
    category: 'authorization',
    retryable: false,
  })
  assert.deepEqual(await runFailingTurn('Error: model overloaded'), {
    code: 'cli_nonzero_exit',
    category: 'provider',
    retryable: true,
  })
})

it('cursor: host MCP servers become the generated plugin .mcp.json in Cursor plugin shape', () => {
  assert.deepEqual(
    cursorMcpJson([
      { type: 'http', name: 'docs', url: 'http://127.0.0.1:9/mcp-servers/s1', headers: { Authorization: 'Bearer relay' } },
      { type: 'stdio', name: 'files', command: 'files-mcp', args: ['--ro'], env: { FILES_TOKEN: 'secret' } },
    ]),
    {
      mcpServers: {
        docs: { url: 'http://127.0.0.1:9/mcp-servers/s1', headers: { Authorization: 'Bearer relay' } },
        files: { command: 'files-mcp', args: ['--ro'], env: { FILES_TOKEN: 'secret' } },
      },
    }
  )
})

async function cursorModelArg(model: string) {
  const { seen } = await runCursorTurn({ model, stdoutLines: [INIT, RESULT] })
  return seen.argv[seen.argv.indexOf('--model') + 1]
}

it('cursor: a canonical catalog id is stripped to the native model id', async () => {
  assert.equal(await cursorModelArg('cursor/cursor/auto'), 'auto')
})

it('cursor: a native model id passes through unchanged', async () => {
  assert.equal(await cursorModelArg('auto'), 'auto')
})

it('cursor: a native id containing "/" passes through, and survives canonical stripping', async () => {
  assert.equal(await cursorModelArg('cursor/gpt-5.3-codex'), 'cursor/gpt-5.3-codex')
  assert.equal(await cursorModelArg('cursor/cursor/openai/gpt-5'), 'openai/gpt-5')
})

it('cursor: the first turn appends the workspace file list after the user text; a later turn does not', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'universal-cli-driver-'))
  const workspace = path.join(dir, 'workspace')
  const { mkdir, readFile } = await import('node:fs/promises')
  try {
    await mkdir(path.join(workspace, 'src'), { recursive: true })
    await writeFile(path.join(workspace, 'src', 'app.ts'), 'x'.repeat(42))
    const probe = path.join(dir, 'prompts.jsonl')
    const binary = path.join(dir, 'cursor-agent')
    await writeFile(
      binary,
      `#!/usr/bin/env node
const argv = process.argv.slice(2);
require('node:fs').appendFileSync(${JSON.stringify(probe)}, JSON.stringify(argv[argv.indexOf('-p') + 1]) + '\\n');
`
    )
    await chmod(binary, 0o755)
    const driver = new UniversalCliAgentDriver({ driverId: 'cursor', binary })
    await driver.initialize({} as never)
    await driver.startSession({
      sessionId: 's1',
      generationFence: 'g1',
      workspaceRoot: workspace,
      executionProfile: {
        profileVersion: EXECUTION_PROFILE_VERSION,
        driver: { driverId: 'cursor', requiredContractVersion: DRIVER_CONTRACT_VERSION },
        workspaceRef: 'w1',
        approvalPolicy: { policyRef: 'ask' },
        toolGrants: [],
        mcpServerRefs: [],
        credentialRefs: [],
      },
      executionProfileDigest: 'digest',
    })
    const dispatch = (turnId: string, text: string, firstTurn?: boolean) =>
      driver.dispatch({
        commandId: `c-${turnId}`,
        command: {
          kind: 'turn.dispatch',
          sessionId: 's1',
          turnId,
          ...(firstTurn ? { firstTurn } : {}),
          input: { schemaVersion: '1', parts: [{ type: 'text', text }] },
        },
      } as Parameters<typeof driver.dispatch>[0])
    await dispatch('t1', 'Fix the failing git test', true)
    let completed = 0
    for await (const batch of driver.events({} as never)) {
      if (!batch.events.some((event) => event.payload.type === 'turn.completed')) continue
      completed++
      if (completed === 1) await dispatch('t2', 'Now add a test')
      else await driver.shutdown('test' as never)
    }
    const [first, second] = (await readFile(probe, 'utf8')).trim().split('\n').map((line) => JSON.parse(line) as string)
    assert.ok(first.endsWith('Fix the failing git test\n\nFiles in the workspace (1; hidden files, symlinks and node_modules not listed):\n./src/app.ts (42 B)\n'), first)
    assert.match(second, /Now add a test$/)
    assert.ok(!second.includes('Files in the workspace'), second)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
