import assert from 'node:assert/strict'
import test from 'node:test'
import type {
  CanUseTool,
  Options as ClaudeSDKOptions,
  Query as ClaudeSDKQuery,
  SDKMessage,
} from '@anthropic-ai/claude-agent-sdk'
import type { AgentEvent, AgentInputPart, ExecutionProfile } from '@noop-build/agent-runtime-contracts'
import { EXECUTION_PROFILE_VERSION } from '@noop-build/agent-runtime-contracts'
import { ClaudeAgentDriver, IDLE_SESSION_RECLAIM_MS, approvalJustification, redactCallNonce, type ClaudeSDKQueryFn, type ClaudeSDKUserMessageInput } from './index.ts'

const BINARY_PATH = process.execPath // any real, executable file works for the fake binary check
const BINARY_SHA256 = await sha256OfFile(BINARY_PATH)

function baseConfig(overrides: Partial<Parameters<typeof ClaudeAgentDriver>[0]> = {}) {
  return {
    claudeBinary: BINARY_PATH,
    claudeBinarySha256: BINARY_SHA256,
    claudeConfigDir: '/tmp/noop-claude-test-account',
    credential: { type: 'apiKey' as const, apiKey: 'sk-test-key' },
    pendingRequestCapacity: 8,
    requestTimeoutMs: 2_000,
    shutdownTimeoutMs: 2_000,
    ...overrides,
  }
}

function executionProfile(): ExecutionProfile {
  return {
    profileVersion: EXECUTION_PROFILE_VERSION,
    driver: { driverId: 'claude', requiredContractVersion: '1' },
    workspaceRef: 'workspace:test',
    approvalPolicy: { policyRef: 'default' },
    toolGrants: [],
    mcpServerRefs: [],
    credentialRefs: [],
  }
}

async function drain(driver: ClaudeAgentDriver, sessionId: string, count: number) {
  const events: AgentEvent[] = []
  for await (const batch of driver.events({ sessionId, cursor: null })) {
    events.push(...batch.events)
    if (events.length >= count) break
  }
  return events
}

/** A fake `query()` that scripts one exchange per pushed user message and
 * records how many times it was invoked (must be 1 per session, even across
 * many turns, to prove the streaming-input generator is long-lived). */
function createFakeQueryFn(input: {
  sessionId: string
  turns: Array<(ctx: { canUseTool: CanUseTool }) => AsyncGenerator<SDKMessage>>
}) {
  let callCount = 0
  let interrupts = 0
  let closes = 0
  const queryFn: ClaudeSDKQueryFn = ({ prompt, options }) => {
    callCount += 1
    let turnIndex = 0
    async function* run(): AsyncGenerator<SDKMessage, void> {
      yield systemInit(input.sessionId)
      for await (const _userMessage of prompt) {
        const script = input.turns[turnIndex]
        turnIndex += 1
        if (!script) return
        for await (const message of script({ canUseTool: options!.canUseTool! })) {
          yield message
        }
      }
    }
    const generator = run() as ClaudeSDKQuery & { interrupt: unknown; close: unknown }
    generator.interrupt = async () => {
      interrupts += 1
      return undefined
    }
    generator.close = () => {
      closes += 1
    }
    return generator
  }
  return { queryFn, callCount: () => callCount, interrupts: () => interrupts, closes: () => closes }
}

function systemInit(sessionId: string): SDKMessage {
  return {
    type: 'system',
    subtype: 'init',
    apiKeySource: 'ANTHROPIC_API_KEY',
    claude_code_version: '0.0.0-test',
    cwd: '/tmp',
    tools: [],
    mcp_servers: [],
    model: 'claude-test-model',
    permissionMode: 'default',
    slash_commands: [],
    output_style: 'default',
    skills: [],
    plugins: [],
    uuid: 'uuid-init',
    session_id: sessionId,
  } as unknown as SDKMessage
}

function assistantText(sessionId: string, text: string): SDKMessage {
  return {
    type: 'assistant',
    message: {
      id: 'msg-1',
      type: 'message',
      role: 'assistant',
      model: 'claude-test-model',
      content: [{ type: 'text', text }],
      stop_reason: 'end_turn',
      stop_sequence: null,
      usage: { input_tokens: 3, output_tokens: 5 },
    },
    parent_tool_use_id: null,
    uuid: 'uuid-assistant-1',
    session_id: sessionId,
  } as unknown as SDKMessage
}

function assistantToolUse(sessionId: string, toolUseId: string, name: string, toolInput: unknown): SDKMessage {
  return {
    type: 'assistant',
    message: {
      id: 'msg-2',
      type: 'message',
      role: 'assistant',
      model: 'claude-test-model',
      content: [{ type: 'tool_use', id: toolUseId, name, input: toolInput }],
      stop_reason: 'tool_use',
      stop_sequence: null,
      usage: { input_tokens: 3, output_tokens: 5 },
    },
    parent_tool_use_id: null,
    uuid: 'uuid-assistant-2',
    session_id: sessionId,
  } as unknown as SDKMessage
}

function userToolResult(sessionId: string, toolUseId: string, text: string): SDKMessage {
  return {
    type: 'user',
    message: {
      role: 'user',
      content: [{ type: 'tool_result', tool_use_id: toolUseId, content: text, is_error: false }],
    },
    parent_tool_use_id: null,
    session_id: sessionId,
  } as unknown as SDKMessage
}

function resultSuccess(sessionId: string): SDKMessage {
  return {
    type: 'result',
    subtype: 'success',
    duration_ms: 10,
    duration_api_ms: 8,
    is_error: false,
    num_turns: 1,
    stop_reason: 'end_turn',
    total_cost_usd: 0.001,
    usage: { input_tokens: 3, output_tokens: 5 },
    modelUsage: {},
    permission_denials: [],
    errors: [],
    result: 'ok',
    uuid: 'uuid-result-1',
    session_id: sessionId,
  } as unknown as SDKMessage
}

test('single text turn: full canonical event sequence', async () => {
  const sessionId = 'session-1'
  const { queryFn } = createFakeQueryFn({
    sessionId,
    turns: [
      async function* () {
        yield assistantText(sessionId, 'Hi there')
        yield resultSuccess(sessionId)
      },
    ],
  })
  const driver = new ClaudeAgentDriver(baseConfig({ queryFn }))
  await driver.initialize({ clientInfo: { name: 'test', title: null, version: '0' }, capabilities: {} as never })
  const binding = await driver.startSession({
    sessionId,
    generationFence: 'gen-1',
    workspaceRoot: '/tmp/workspace',
    executionProfile: executionProfile(),
    executionProfileDigest: 'digest',
  })
  assert.equal(binding.sessionId, sessionId)
  assert.equal(binding.nativeSessionId, sessionId)

  const dispatchPromise = driver.dispatch({
    commandId: 'cmd-1',
    command: {
      kind: 'turn.dispatch',
      sessionId,
      turnId: 'turn-1',
      input: { schemaVersion: '1', parts: [{ type: 'text', text: 'hello' }] },
    },
  })
  const events = await drain(driver, sessionId, 8)
  await dispatchPromise

  const types = events.map((event) => event.payload.type)
  assert.deepEqual(types, [
    'thread.started',
    'thread.metadataChanged',
    'turn.started',
    'item.started', // userMessage
    'item.completed', // userMessage
    'item.started', // agentMessage
    'item.completed', // agentMessage
    'usage.updated',
  ])

  const agentMessageEvent = events.find(
    (event) => event.payload.type === 'item.completed' && event.payload.item.type === 'agentMessage'
  )
  assert.ok(agentMessageEvent)
  assert.equal(
    (agentMessageEvent!.payload as { item: { text: string } }).text ??
      (agentMessageEvent!.payload as unknown as { item: { text: string } }).item.text,
    'Hi there'
  )

  await driver.shutdown('test-complete')
})

test("a subagent's assistant messages stay out of the main reply", async () => {
  const sessionId = 'session-subagent'
  const subagentMessage = {
    type: 'assistant',
    message: {
      id: 'msg-sub',
      type: 'message',
      role: 'assistant',
      model: 'claude-test-model',
      content: [
        { type: 'text', text: 'Subagent findings' },
        { type: 'tool_use', id: 'toolu_sub_read', name: 'Read', input: { file_path: '/tmp/a' } },
      ],
      stop_reason: 'tool_use',
      stop_sequence: null,
      usage: { input_tokens: 3, output_tokens: 5 },
    },
    parent_tool_use_id: 'toolu_task',
    uuid: 'uuid-assistant-sub',
    session_id: sessionId,
  } as unknown as SDKMessage
  const { queryFn } = createFakeQueryFn({
    sessionId,
    turns: [
      async function* () {
        yield subagentMessage
        yield assistantText(sessionId, 'Main reply')
        yield resultSuccess(sessionId)
      },
    ],
  })
  const driver = new ClaudeAgentDriver(baseConfig({ queryFn }))
  await driver.initialize({ clientInfo: { name: 'test', title: null, version: '0' }, capabilities: {} as never })
  await driver.startSession({
    sessionId,
    generationFence: 'gen-1',
    workspaceRoot: '/tmp/workspace',
    executionProfile: executionProfile(),
    executionProfileDigest: 'digest',
  })
  const dispatchPromise = driver.dispatch({
    commandId: 'cmd-1',
    command: {
      kind: 'turn.dispatch',
      sessionId,
      turnId: 'turn-1',
      input: { schemaVersion: '1', parts: [{ type: 'text', text: 'Review the auth module' }] },
    },
  })
  const events = await drain(driver, sessionId, 8)
  await dispatchPromise

  const agentItems = events.flatMap((event) =>
    event.payload.type === 'item.started' && event.payload.item.type !== 'userMessage'
      ? [event.payload.item]
      : []
  )
  assert.deepEqual(
    agentItems.map((item) => [item.type, (item as { text?: string }).text]),
    [['agentMessage', 'Main reply']]
  )

  await driver.shutdown('test-complete')
})

function streamEvent(sessionId: string, event: unknown): SDKMessage {
  return { type: 'stream_event', event, parent_tool_use_id: null, uuid: 'uuid-stream', session_id: sessionId } as unknown as SDKMessage
}

test('partial messages stream thinking and text as item deltas', async () => {
  const sessionId = 'session-stream'
  const { queryFn } = createFakeQueryFn({
    sessionId,
    turns: [
      async function* () {
        yield streamEvent(sessionId, { type: 'message_start', message: { id: 'msg-1' } })
        yield streamEvent(sessionId, { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } })
        yield streamEvent(sessionId, { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'Let me ' } })
        yield streamEvent(sessionId, { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'think' } })
        yield streamEvent(sessionId, { type: 'content_block_stop', index: 0 })
        yield streamEvent(sessionId, { type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } })
        yield streamEvent(sessionId, { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'Hi ' } })
        yield streamEvent(sessionId, { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'there' } })
        yield streamEvent(sessionId, { type: 'content_block_stop', index: 1 })
        // The complete message still follows; its streamed blocks must not duplicate.
        yield assistantText(sessionId, 'Hi there')
        yield resultSuccess(sessionId)
      },
    ],
  })
  const driver = new ClaudeAgentDriver(baseConfig({ queryFn }))
  await driver.initialize({ clientInfo: { name: 'test', title: null, version: '0' }, capabilities: {} as never })
  await driver.startSession({
    sessionId,
    generationFence: 'gen-1',
    workspaceRoot: '/tmp/workspace',
    executionProfile: executionProfile(),
    executionProfileDigest: 'digest',
  })
  const dispatchPromise = driver.dispatch({
    commandId: 'cmd-1',
    command: {
      kind: 'turn.dispatch',
      sessionId,
      turnId: 'turn-1',
      input: { schemaVersion: '1', parts: [{ type: 'text', text: 'hello' }] },
    },
  })
  const events = await drain(driver, sessionId, 15)
  await dispatchPromise

  const agentEvents = events.flatMap((event) => {
    const payload = event.payload
    if (payload.type === 'item.delta' && 'text' in payload.delta) return [`delta:${payload.delta.type}:${payload.delta.text}`]
    if ((payload.type === 'item.started' || payload.type === 'item.completed') && payload.item.type !== 'userMessage') {
      return [`${payload.type}:${payload.item.type}`]
    }
    return []
  })
  assert.deepEqual(agentEvents, [
    'item.started:reasoning',
    'delta:reasoningText:Let me ',
    'delta:reasoningText:think',
    'item.completed:reasoning',
    'item.started:agentMessage',
    'delta:messageText:Hi ',
    'delta:messageText:there',
    'item.completed:agentMessage',
  ])
  const completed = events
    .map((event) => event.payload)
    .filter((payload) => payload.type === 'item.completed')
    .map((payload) => (payload as { item: { type: string; text?: string; content?: string[] } }).item)
  assert.deepEqual(completed.find((item) => item.type === 'reasoning')?.content, ['Let me think'])
  assert.deepEqual(completed.filter((item) => item.type === 'agentMessage').map((item) => item.text), ['Hi there'])
})

test('one query() call serves two turns on the same session (persistent generator)', async () => {
  const sessionId = 'session-2'
  const { queryFn, callCount } = createFakeQueryFn({
    sessionId,
    turns: [
      async function* () {
        yield assistantText(sessionId, 'first reply')
        yield resultSuccess(sessionId)
      },
      async function* () {
        yield assistantText(sessionId, 'second reply')
        yield resultSuccess(sessionId)
      },
    ],
  })
  const driver = new ClaudeAgentDriver(baseConfig({ queryFn }))
  await driver.initialize({ clientInfo: { name: 'test', title: null, version: '0' }, capabilities: {} as never })
  await driver.startSession({
    sessionId,
    generationFence: 'gen-1',
    workspaceRoot: '/tmp/workspace',
    executionProfile: executionProfile(),
    executionProfileDigest: 'digest',
  })
  assert.equal(callCount(), 1)

  await driver.dispatch({
    commandId: 'cmd-1',
    command: {
      kind: 'turn.dispatch',
      sessionId,
      turnId: 'turn-1',
      input: { schemaVersion: '1', parts: [{ type: 'text', text: 'one' }] },
    },
  })
  // thread.started, thread.metadataChanged, turn.started, item.started/completed
  // (user), item.started/completed (agent), usage.updated, turn.completed
  await drain(driver, sessionId, 9)
  assert.equal(callCount(), 1, 'still only one query() call after turn 1')

  await driver.dispatch({
    commandId: 'cmd-2',
    command: {
      kind: 'turn.dispatch',
      sessionId,
      turnId: 'turn-2',
      input: { schemaVersion: '1', parts: [{ type: 'text', text: 'two' }] },
    },
  })
  const secondBatch: AgentEvent[] = []
  for await (const batch of driver.events({ sessionId, cursor: null })) {
    secondBatch.push(...batch.events)
    if (secondBatch.some((event) => event.payload.type === 'turn.completed')) break
  }
  assert.equal(callCount(), 1, 'still only one query() call after turn 2 — session was not respawned')
  const secondTurnStarted = secondBatch.find(
    (event) => event.payload.type === 'turn.started' && event.turnId === 'turn-2'
  )
  assert.ok(secondTurnStarted, 'turn-2 started on the reused session')
  const secondUsage = secondBatch.find((event) => event.payload.type === 'usage.updated')?.payload as
    | { usage: { total: { inputTokens: number; outputTokens: number }; last: { inputTokens: number; outputTokens: number } } }
    | undefined
  assert.deepEqual(
    { total: secondUsage?.usage.total.inputTokens, totalOut: secondUsage?.usage.total.outputTokens, last: secondUsage?.usage.last.inputTokens },
    { total: 6, totalOut: 10, last: 3 },
    'usage total sums both turns; last is turn 2 only'
  )

  await driver.shutdown('test-complete')
})

test('tool call approval bridges through respond() to canUseTool', async () => {
  const sessionId = 'session-3'
  const { queryFn } = createFakeQueryFn({
    sessionId,
    turns: [
      async function* ({ canUseTool }) {
        yield assistantToolUse(sessionId, 'tool-use-1', 'Read', { path: 'README.md' })
        const decision = await canUseTool('Read', { path: 'README.md' }, { toolUseID: 'tool-use-1', signal: new AbortController().signal })
        assert.equal(decision.behavior, 'allow')
        yield userToolResult(sessionId, 'tool-use-1', 'file contents')
        yield assistantText(sessionId, 'done')
        yield resultSuccess(sessionId)
      },
    ],
  })
  const driver = new ClaudeAgentDriver(baseConfig({ queryFn }))
  await driver.initialize({ clientInfo: { name: 'test', title: null, version: '0' }, capabilities: {} as never })
  await driver.startSession({
    sessionId,
    generationFence: 'gen-1',
    workspaceRoot: '/tmp/workspace',
    executionProfile: executionProfile(),
    executionProfileDigest: 'digest',
  })

  const dispatchPromise = driver.dispatch({
    commandId: 'cmd-1',
    command: {
      kind: 'turn.dispatch',
      sessionId,
      turnId: 'turn-1',
      input: { schemaVersion: '1', parts: [{ type: 'text', text: 'read the readme' }] },
    },
  })

  let requestId: string | number | undefined
  const events: AgentEvent[] = []
  for await (const batch of driver.events({ sessionId, cursor: null })) {
    events.push(...batch.events)
    const approvalRequested = events.find((event) => event.payload.type === 'approval.requested')
    if (approvalRequested && approvalRequested.payload.type === 'approval.requested') {
      requestId = approvalRequested.payload.request.requestRef
      break
    }
  }
  assert.ok(requestId, 'driver emitted approval.requested')

  await driver.respond({ sessionId, requestId: requestId!, response: { approved: true } })

  for await (const batch of driver.events({ sessionId, cursor: null })) {
    events.push(...batch.events)
    if (events.some((event) => event.payload.type === 'turn.completed')) break
  }
  await dispatchPromise

  const toolCallCompleted = events.find(
    (event) => event.payload.type === 'item.completed' && event.payload.item.type === 'toolCall'
  )
  assert.ok(toolCallCompleted, 'toolCall item completed')
  assert.equal(events.some((event) => event.payload.type === 'approval.resolved'), true)

  await driver.shutdown('test-complete')
})

test('interrupt calls Query.interrupt() and marks the turn interrupted', async () => {
  const sessionId = 'session-4'
  let releaseTurn: (() => void) | undefined
  const { queryFn, interrupts } = createFakeQueryFn({
    sessionId,
    turns: [
      async function* () {
        await new Promise<void>((resolve) => {
          releaseTurn = resolve
        })
        yield resultSuccess(sessionId)
      },
    ],
  })
  const driver = new ClaudeAgentDriver(baseConfig({ queryFn }))
  await driver.initialize({ clientInfo: { name: 'test', title: null, version: '0' }, capabilities: {} as never })
  await driver.startSession({
    sessionId,
    generationFence: 'gen-1',
    workspaceRoot: '/tmp/workspace',
    executionProfile: executionProfile(),
    executionProfileDigest: 'digest',
  })
  await driver.dispatch({
    commandId: 'cmd-1',
    command: {
      kind: 'turn.dispatch',
      sessionId,
      turnId: 'turn-1',
      input: { schemaVersion: '1', parts: [{ type: 'text', text: 'long task' }] },
    },
  })

  await driver.interrupt({ sessionId, turnId: 'turn-1', generationFence: 'gen-1' })
  assert.equal(interrupts(), 1)
  releaseTurn?.()

  await driver.shutdown('test-complete')
})

async function sha256OfFile(filePath: string): Promise<string> {
  const { createHash } = await import('node:crypto')
  const { createReadStream } = await import('node:fs')
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(filePath)) hash.update(chunk)
  return hash.digest('hex')
}

test('Claude policy applies to just its session and keeps the host hooks for the same event', async () => {
  const seen: ClaudeSDKOptions[] = []
  const hook = (command: string) => ({ hooks: [{ type: 'command' as const, command }] })
  const overlay = { hooks: { PreToolUse: [hook('memory')] } }
  const driver = new ClaudeAgentDriver(baseConfig({
    permissionMode: 'bypassPermissions',
    settings: overlay,
    queryFn(input) {
      seen.push(input.options!)
      return createFakeQueryFn({ sessionId: String(seen.length), turns: [] }).queryFn(input)
    },
  }))
  await driver.initialize({ clientInfo: { name: 'test', title: null, version: '0' }, capabilities: {} as never })
  const policy = {
    tools: ['Read', 'Grep'], allowedTools: ['Read'], disallowedTools: ['Bash'],
    additionalDirectories: ['/tmp/docs'], settingSources: [], permissionMode: 'default' as const,
  }
  const settings = { hooks: { PreToolUse: [hook('guard')] }, permissions: { deny: ['Read(./private)'] } }
  for (const sessionId of ['configured', 'plain']) {
    const profile = executionProfile()
    if (sessionId === 'configured') profile.harnessConfig = { claude: { ...policy, settings } }
    await driver.startSession({
      sessionId, generationFence: 'gen-1', workspaceRoot: '/tmp/workspace',
      executionProfile: profile, executionProfileDigest: 'digest',
    })
  }
  const [configured, plain] = seen
  for (const [key, value] of Object.entries(policy)) {
    assert.deepEqual(configured![key as keyof ClaudeSDKOptions], value)
    if (key !== 'permissionMode') assert.equal(key in plain!, false)
  }
  assert.deepEqual(configured!.settings, { ...settings, hooks: { PreToolUse: [hook('memory'), hook('guard')] } })
  assert.equal(typeof configured!.canUseTool, 'function')
  assert.equal(configured!.allowDangerouslySkipPermissions, false)
  assert.equal(plain!.settings, overlay)
  assert.equal(plain!.permissionMode, 'bypassPermissions')
  assert.equal(plain!.allowDangerouslySkipPermissions, true)
  assert.equal('canUseTool' in plain!, false)
  await driver.shutdown('test-complete')
})

test('each session runs with its own NOOP_ORCHESTRATION_HANDLE and the Noop skill plugin', async () => {
  const envs: Array<Record<string, string | undefined>> = []
  const plugins: unknown[] = []
  const fakes = ['session-a', 'session-b'].map((sessionId) => createFakeQueryFn({ sessionId, turns: [] }))
  let call = 0
  const queryFn: ClaudeSDKQueryFn = (input) => {
    envs.push(input.options?.env ?? {})
    plugins.push(input.options?.plugins)
    return fakes[call++]!.queryFn(input)
  }
  const driver = new ClaudeAgentDriver(
    baseConfig({ queryFn, environment: { NOOP_ORCHESTRATION_SKILLS_DIR: '/tmp/noop-orch-skills' } })
  )
  await driver.initialize({ clientInfo: { name: 'test', title: null, version: '0' }, capabilities: {} as never })
  for (const sessionId of ['session-a', 'session-b']) {
    await driver.startSession({
      sessionId,
      generationFence: 'gen-1',
      workspaceRoot: '/tmp/workspace',
      executionProfile: executionProfile(),
      executionProfileDigest: 'digest',
    })
  }
  assert.deepEqual(
    envs.map((env) => env.NOOP_ORCHESTRATION_HANDLE),
    ['thread:session-a', 'thread:session-b']
  )
  assert.deepEqual(plugins[0], [{ type: 'local', path: '/tmp/noop-orch-skills' }])
  await driver.shutdown('test-complete')
})

test('a bot session runs with its ai-memory env, on start and on lazy resume; a session without one gets none', async () => {
  const envs: Array<Record<string, string | undefined>> = []
  const fakes = ['session-bot', 'session-plain', 'session-resumed'].map((sessionId) =>
    createFakeQueryFn({ sessionId, turns: [async function* () { yield assistantText(sessionId, 'ok'); yield resultSuccess(sessionId) }] })
  )
  let call = 0
  const queryFn: ClaudeSDKQueryFn = (input) => {
    envs.push(input.options?.env ?? {})
    return fakes[call++]!.queryFn(input)
  }
  const driver = new ClaudeAgentDriver(baseConfig({ queryFn }))
  await driver.initialize({ clientInfo: { name: 'test', title: null, version: '0' }, capabilities: {} as never })
  const aiMemoryEnv = { AI_MEMORY_WORKSPACE: 'bot-reviewer', AI_MEMORY_PROJECT: 'reviewer', AI_MEMORY_HOME: '/tmp/noop-home/ai-memory/brief-home' }
  await driver.startSession({
    sessionId: 'session-bot',
    generationFence: 'gen-1',
    workspaceRoot: '/tmp/workspace',
    executionProfile: { ...executionProfile(), aiMemoryEnv },
    executionProfileDigest: 'digest',
  })
  await driver.startSession({
    sessionId: 'session-plain',
    generationFence: 'gen-1',
    workspaceRoot: '/tmp/workspace',
    executionProfile: executionProfile(),
    executionProfileDigest: 'digest',
  })
  await driver.resumeSession({
    sessionId: 'session-resumed',
    generationFence: 'gen-1',
    nativeSessionId: 'session-resumed',
    workspaceRoot: '/tmp/workspace',
    executionProfile: { ...executionProfile(), aiMemoryEnv },
  })
  await driver.dispatch({
    commandId: 'cmd-1',
    command: {
      kind: 'turn.dispatch',
      sessionId: 'session-resumed',
      turnId: 'turn-1',
      input: { schemaVersion: '1', parts: [{ type: 'text', text: 'Review the diff' }] },
    },
  } as never)
  const scope = (env: Record<string, string | undefined>) =>
    [env.AI_MEMORY_WORKSPACE, env.AI_MEMORY_PROJECT, env.AI_MEMORY_HOME]
  assert.deepEqual(scope(envs[0]!), Object.values(aiMemoryEnv))
  assert.deepEqual(scope(envs[1]!), scope(process.env))
  assert.deepEqual(scope(envs[2]!), Object.values(aiMemoryEnv))
  await driver.shutdown('test-complete')
})

// --- approval justification (W5) ---
test('approvalJustification prefers decisionReason, then description', () => {
  assert.equal(approvalJustification({ decisionReason: ' outside allowed dirs ', description: 'x' }), 'outside allowed dirs')
  assert.equal(
    approvalJustification({ description: 'Claude will have write access to ~/Downloads' }),
    'Claude will have write access to ~/Downloads'
  )
  assert.equal(approvalJustification({}), undefined)
})

test('canUseTool approvals carry the justification and the no-always-allow flag', async () => {
  const sessionId = 'session-justification'
  const { queryFn } = createFakeQueryFn({
    sessionId,
    turns: [
      async function* ({ canUseTool }) {
        yield assistantToolUse(sessionId, 'tool-use-1', 'Bash', { command: 'rm -rf build' })
        await canUseTool('Bash', { command: 'rm -rf build' }, {
          toolUseID: 'tool-use-1',
          signal: new AbortController().signal,
          decisionReason: 'Command writes outside the project directory.',
          suppressAlwaysAllowRule: true,
        } as Parameters<CanUseTool>[2])
        yield assistantText(sessionId, 'done')
        yield resultSuccess(sessionId)
      },
    ],
  })
  const driver = new ClaudeAgentDriver(baseConfig({ queryFn }))
  await driver.initialize({ clientInfo: { name: 'test', title: null, version: '0' }, capabilities: {} as never })
  await driver.startSession({
    sessionId,
    generationFence: 'gen-1',
    workspaceRoot: '/tmp/workspace',
    executionProfile: executionProfile(),
    executionProfileDigest: 'digest',
  })
  const dispatchPromise = driver.dispatch({
    commandId: 'cmd-1',
    command: {
      kind: 'turn.dispatch',
      sessionId,
      turnId: 'turn-1',
      input: { schemaVersion: '1', parts: [{ type: 'text', text: 'clean the build output' }] },
    },
  })
  let requested: AgentEvent | undefined
  for await (const batch of driver.events({ sessionId, cursor: null })) {
    requested = batch.events.find((event) => event.payload.type === 'approval.requested')
    if (requested) break
  }
  assert.ok(requested && requested.payload.type === 'approval.requested')
  assert.equal(requested.payload.request.reason, 'Command writes outside the project directory.')
  assert.equal(requested.payload.request.suppressCommandRule, true)
  await driver.respond({ sessionId, requestId: requested.payload.request.requestRef, response: { approved: true } })
  for await (const batch of driver.events({ sessionId, cursor: null })) {
    if (batch.events.some((event) => event.payload.type === 'turn.completed')) break
  }
  await dispatchPromise
  await driver.shutdown('test-complete')
})

test('a deny message reaches canUseTool, and AskUserQuestion answers come back as updatedInput.answers', async () => {
  const sessionId = 'session-other'
  const decisions: unknown[] = []
  const askInput = {
    questions: [
      {
        question: 'Which package manager?',
        header: 'Tooling',
        multiSelect: false,
        options: [
          { label: 'pnpm', description: 'Workspace default' },
          { label: 'npm', description: 'Node default' },
        ],
      },
      {
        question: 'Which checks?',
        header: 'Checks',
        multiSelect: true,
        options: [
          { label: 'Typecheck', description: '' },
          { label: 'Tests', description: '' },
        ],
      },
    ],
  }
  const { queryFn } = createFakeQueryFn({
    sessionId,
    turns: [
      async function* ({ canUseTool }) {
        yield assistantToolUse(sessionId, 'tool-use-1', 'Bash', { command: 'rm -rf build' })
        decisions.push(await canUseTool('Bash', { command: 'rm -rf build' }, { toolUseID: 'tool-use-1', signal: new AbortController().signal }))
        yield assistantToolUse(sessionId, 'tool-use-2', 'AskUserQuestion', askInput)
        decisions.push(await canUseTool('AskUserQuestion', askInput, { toolUseID: 'tool-use-2', signal: new AbortController().signal }))
        yield assistantText(sessionId, 'done')
        yield resultSuccess(sessionId)
      },
    ],
  })
  const driver = new ClaudeAgentDriver(baseConfig({ queryFn }))
  await driver.initialize({ clientInfo: { name: 'test', title: null, version: '0' }, capabilities: {} as never })
  await driver.startSession({
    sessionId,
    generationFence: 'gen-1',
    workspaceRoot: '/tmp/workspace',
    executionProfile: executionProfile(),
    executionProfileDigest: 'digest',
  })
  const dispatchPromise = driver.dispatch({
    commandId: 'cmd-1',
    command: {
      kind: 'turn.dispatch',
      sessionId,
      turnId: 'turn-1',
      input: { schemaVersion: '1', parts: [{ type: 'text', text: 'clean the build output' }] },
    },
  })
  const events: AgentEvent[] = []
  const next = async (type: string) => {
    for await (const batch of driver.events({ sessionId, cursor: null })) {
      events.push(...batch.events)
      const found = events.find((event) => event.payload.type === type)
      if (found) return found
    }
    throw new Error(`no ${type}`)
  }
  const approval = await next('approval.requested')
  assert.ok(approval.payload.type === 'approval.requested')
  await driver.respond({
    sessionId,
    requestId: approval.payload.request.requestRef,
    response: { choiceId: 'deny', decision: 'deny', message: 'Only delete build/cache, keep build/assets.' },
  })
  const question = await next('userInput.requested')
  assert.ok(question.payload.type === 'userInput.requested')
  assert.deepEqual(
    question.payload.request.questions.map((q) => [q.questionId, q.allowOther, q.maxSelections, q.options?.map((o) => o.optionId)]),
    [['q1', true, 1, ['o1', 'o2']], ['q2', true, 2, ['o1', 'o2']]]
  )
  await driver.respond({
    sessionId,
    requestId: question.payload.request.requestRef,
    response: { answers: { q1: ['Use bun instead'], q2: ['o1', 'o2'] } },
  })
  await next('turn.completed')
  await dispatchPromise
  assert.deepEqual(decisions, [
    { behavior: 'deny', message: 'Only delete build/cache, keep build/assets.' },
    {
      behavior: 'allow',
      updatedInput: {
        ...askInput,
        answers: { 'Which package manager?': 'Use bun instead', 'Which checks?': 'Typecheck, Tests' },
      },
    },
  ])
  await driver.shutdown('test-complete')
})

// --- per-session instructions (bot digest, W4) ---
test('a restored empty chat sends its first prompt with the reserved UUID and bot instructions', async () => {
  const systemPrompts: unknown[] = []
  const fakes = ['session-bot', 'session-plain', 'session-resumed'].map((sessionId) =>
    createFakeQueryFn({ sessionId, turns: [async function* () { yield assistantText(sessionId, 'ok'); yield resultSuccess(sessionId) }] })
  )
  let call = 0
  const queryFn: ClaudeSDKQueryFn = (input) => {
    systemPrompts.push(input.options?.systemPrompt)
    if (call === 2) {
      assert.equal(input.options?.sessionId, 'session-resumed')
      assert.equal(input.options?.resume, undefined)
    }
    return fakes[call++]!.queryFn(input)
  }
  const driver = new ClaudeAgentDriver(baseConfig({ queryFn }))
  await driver.initialize({ clientInfo: { name: 'test', title: null, version: '0' }, capabilities: {} as never })
  const digest = '# You are Reviewer\nCharter: reviews diffs.\n## MEMORY.md\nPrefers terse findings.'
  await driver.startSession({
    sessionId: 'session-bot',
    generationFence: 'gen-1',
    workspaceRoot: '/tmp/workspace',
    executionProfile: { ...executionProfile(), instructions: digest },
    executionProfileDigest: 'digest',
  })
  await driver.startSession({
    sessionId: 'session-plain',
    generationFence: 'gen-1',
    workspaceRoot: '/tmp/workspace',
    executionProfile: executionProfile(),
    executionProfileDigest: 'digest',
  })
  await driver.resumeSession({
    sessionId: 'session-resumed',
    generationFence: 'gen-1',
    nativeSessionId: 'session-resumed',
    workspaceRoot: '/tmp/workspace',
    executionProfile: { ...executionProfile(), instructions: digest },
  })
  await driver.dispatch({
    commandId: 'cmd-1',
    command: {
      kind: 'turn.dispatch',
      sessionId: 'session-resumed',
      turnId: 'turn-1',
      firstTurn: true,
      input: { schemaVersion: '1', parts: [{ type: 'text', text: 'Review the diff' }] },
    },
  } as never)
  assert.deepEqual(systemPrompts[0], { type: 'preset', preset: 'claude_code', append: digest })
  assert.equal(systemPrompts[1], undefined)
  assert.deepEqual(systemPrompts[2], { type: 'preset', preset: 'claude_code', append: digest })
  await driver.shutdown('test-complete')
})

// noop-orch main-agent guard: every session registers an in-process
// PreToolUse(Bash) hook that asks the orchestration bridge about noop-orch calls.
test('the registered PreToolUse hook denies a subagent, rewrites the main thread with a nonce, ignores other Bash', async () => {
  const { createServer } = await import('node:http')
  const requests: Array<Record<string, unknown>> = []
  const server = createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => chunks.push(chunk))
    req.on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>
      requests.push({ url: req.url, auth: req.headers.authorization, ...body })
      // Emulates the coordinator's /hook/claude-pre-tool-use decision.
      const result = body.agentId
        ? { decision: 'deny', reason: 'noop-orch: subagents cannot lead — worker-start must be run by the main agent of this chat (detected: claude subagent agent-7)' }
        : { decision: 'allow', command: `export NOOP_ORCH_CALL=nonce-1\n${String(body.command)}` }
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ ok: true, result }))
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
  const address = server.address()
  const url = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`
  const sessionId = 'session-guard'
  let captured: ClaudeSDKOptions | undefined
  const fake = createFakeQueryFn({ sessionId, turns: [] })
  const queryFn: ClaudeSDKQueryFn = (input) => {
    captured = input.options
    return fake.queryFn(input)
  }
  const driver = new ClaudeAgentDriver(
    baseConfig({ queryFn, environment: { NOOP_ORCHESTRATION_URL: url, NOOP_ORCHESTRATION_TOKEN: 'bridge-token' } })
  )
  try {
    await driver.initialize({ clientInfo: { name: 'test', title: null, version: '0' }, capabilities: {} as never })
    await driver.startSession({
      sessionId,
      generationFence: 'gen-1',
      workspaceRoot: '/tmp/workspace',
      executionProfile: executionProfile(),
      executionProfileDigest: 'digest',
    })
    const matchers = captured?.hooks?.PreToolUse ?? []
    assert.equal(matchers.length, 1)
    assert.equal(matchers[0]!.matcher, 'Bash')
    const hook = matchers[0]!.hooks[0]!
    const call = (toolInput: Record<string, unknown>, agentId?: string) =>
      hook(
        {
          hook_event_name: 'PreToolUse',
          session_id: sessionId,
          transcript_path: '/tmp/t.jsonl',
          cwd: '/tmp/workspace',
          tool_name: 'Bash',
          tool_input: toolInput,
          tool_use_id: 'toolu_1',
          ...(agentId ? { agent_id: agentId, agent_type: 'general-purpose' } : {}),
        },
        'toolu_1',
        { signal: new AbortController().signal }
      )

    // Not noop-orch: allowed unchanged, the bridge is not asked.
    assert.deepEqual(await call({ command: 'git status' }), {})
    assert.equal(requests.length, 0)

    // A subagent's mutating call is denied with the bridge's reason.
    const denied = await call({ command: 'noop-orch worker-start --spec X --agent codex' }, 'agent-7')
    assert.deepEqual(denied, {
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason:
          'noop-orch: subagents cannot lead — worker-start must be run by the main agent of this chat (detected: claude subagent agent-7)',
      },
    })
    assert.equal(requests[0]!.agentId, 'agent-7')
    assert.equal(requests[0]!.handle, `thread:${sessionId}`)
    assert.equal(requests[0]!.auth, 'Bearer bridge-token')
    assert.equal(requests[0]!.url, '/hook/claude-pre-tool-use')

    // The main thread's call is rewritten with the nonce line, other input kept.
    const rewritten = await call({ command: 'cd repo && noop-orch run-create --objective x', timeout: 5000 })
    assert.deepEqual(rewritten, {
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        updatedInput: { command: 'export NOOP_ORCH_CALL=nonce-1\ncd repo && noop-orch run-create --objective x', timeout: 5000 },
      },
    })
    assert.equal(requests[1]!.agentId, null)
    assert.equal(requests[1]!.toolUseId, 'toolu_1')
    assert.equal(requests[1]!.sessionId, sessionId)

    // The bridge is gone: a noop-orch call is denied (fail closed).
    server.close()
    const offline = (await call({ command: 'noop-orch send --type status' })) as {
      hookSpecificOutput?: { permissionDecision?: string; permissionDecisionReason?: string }
    }
    assert.equal(offline.hookSpecificOutput?.permissionDecision, 'deny')
    assert.match(offline.hookSpecificOutput?.permissionDecisionReason ?? '', /could not check this call/)
  } finally {
    server.close()
    await driver.shutdown('test' as never)
  }
})

test('no orchestration bridge: no PreToolUse hook is registered', async () => {
  const sessionId = 'session-no-bridge'
  let captured: ClaudeSDKOptions | undefined
  const fake = createFakeQueryFn({ sessionId, turns: [] })
  const driver = new ClaudeAgentDriver(
    baseConfig({
      queryFn: (input) => {
        captured = input.options
        return fake.queryFn(input)
      },
    })
  )
  await driver.initialize({ clientInfo: { name: 'test', title: null, version: '0' }, capabilities: {} as never })
  await driver.startSession({
    sessionId,
    generationFence: 'gen-1',
    workspaceRoot: '/tmp/workspace',
    executionProfile: executionProfile(),
    executionProfileDigest: 'digest',
  })
  assert.equal(captured?.hooks, undefined)
  // No overlay effort: the user's own Claude config decides.
  assert.equal('effort' in (captured ?? {}), false)
  await driver.shutdown('test' as never)
})

test('the launch overlay (flag settings, MCP servers, plugins, effort) reaches the SDK beside the in-process PreToolUse guard and Noop plugin', async () => {
  const sessionId = 'session-settings'
  let captured: ClaudeSDKOptions | undefined
  const fake = createFakeQueryFn({ sessionId, turns: [] })
  const settings = {
    hooks: { SessionStart: [{ matcher: '', hooks: [{ type: 'command' as const, command: "'/bin/ai-memory' hook --event session-start" }] }] },
  }
  const mcpServers = { 'ai-memory': { type: 'stdio' as const, command: '/bin/ai-memory', args: ['mcp-bridge'] } }
  const driver = new ClaudeAgentDriver(
    baseConfig({
      settings,
      mcpServers,
      plugins: ['/noop/ai-memory/skills/.claude'],
      effort: 'xhigh',
      environment: {
        NOOP_ORCHESTRATION_URL: 'http://127.0.0.1:1',
        NOOP_ORCHESTRATION_TOKEN: 't',
        NOOP_ORCHESTRATION_SKILLS_DIR: '/tmp/noop-orch-skills',
      },
      queryFn: (input) => {
        captured = input.options
        return fake.queryFn(input)
      },
    })
  )
  await driver.initialize({ clientInfo: { name: 'test', title: null, version: '0' }, capabilities: {} as never })
  await driver.startSession({
    sessionId,
    generationFence: 'gen-1',
    workspaceRoot: '/tmp/workspace',
    executionProfile: executionProfile(),
    executionProfileDigest: 'digest',
  })
  assert.deepEqual(captured?.settings, settings)
  assert.deepEqual(captured?.mcpServers, mcpServers)
  assert.equal(captured?.effort, 'xhigh')
  assert.deepEqual(captured?.plugins, [
    { type: 'local', path: '/tmp/noop-orch-skills' },
    { type: 'local', path: '/noop/ai-memory/skills/.claude' },
  ])
  assert.equal(captured?.hooks?.PreToolUse?.length, 1)
  await driver.shutdown('test' as never)
})

test('approval cards never show the NOOP_ORCH_CALL line', () => {
  assert.deepEqual(redactCallNonce({ command: 'export NOOP_ORCH_CALL=abc_-1\nnoop-orch send --type status' }), {
    command: 'noop-orch send --type status',
  })
  const untouched = { command: 'echo export NOOP_ORCH_CALL=x' }
  assert.equal(redactCallNonce(untouched), untouched)
})

test('an idle session ends its Claude Code process after 10 minutes, without closing the chat, and the next message resumes it by session id', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const sessionId = 'session-idle'
  const reply = (text: string) =>
    async function* () {
      yield assistantText(sessionId, text)
      yield resultSuccess(sessionId)
    }
  const first = createFakeQueryFn({ sessionId, turns: [reply('first')] })
  const second = createFakeQueryFn({ sessionId, turns: [reply('second')] })
  const calls: Array<{ resume?: string; project?: string; append?: string }> = []
  const queryFn: ClaudeSDKQueryFn = (input) => {
    const options = input.options as ClaudeSDKOptions
    calls.push({
      resume: options.resume,
      project: (options.env as Record<string, string>).AI_MEMORY_PROJECT,
      append: (options.systemPrompt as { append?: string } | undefined)?.append,
    })
    return (calls.length === 1 ? first : second).queryFn(input)
  }
  const driver = new ClaudeAgentDriver(baseConfig({ queryFn }))
  await driver.initialize({ clientInfo: { name: 'test', title: null, version: '0' }, capabilities: {} as never })
  await driver.startSession({
    sessionId,
    generationFence: 'gen-1',
    workspaceRoot: '/tmp/workspace',
    executionProfile: {
      ...executionProfile(),
      aiMemoryEnv: { AI_MEMORY_WORKSPACE: 'bot-ada', AI_MEMORY_PROJECT: 'ada', AI_MEMORY_HOME: '/noop/ai-memory/brief-home' },
      instructions: 'You are Ada.',
    },
    executionProfileDigest: 'digest',
  })
  const dispatch = (turnId: string) =>
    driver.dispatch({
      commandId: `cmd-${turnId}`,
      command: { kind: 'turn.dispatch', sessionId, turnId, input: { schemaVersion: '1', parts: [{ type: 'text', text: turnId }] } },
    })
  const untilTurnCompleted = async () => {
    const seen: AgentEvent[] = []
    for await (const batch of driver.events({ sessionId, cursor: null })) {
      seen.push(...batch.events)
      if (seen.some((event) => event.payload.type === 'turn.completed')) return seen
    }
    return seen
  }
  await dispatch('turn-1')
  await untilTurnCompleted()

  // Just short of the limit nothing happens; at the limit the process is told to exit.
  t.mock.timers.tick(IDLE_SESSION_RECLAIM_MS - 1)
  assert.equal(first.closes(), 0)
  t.mock.timers.tick(1)
  assert.equal(first.closes(), 1)

  await dispatch('turn-2')
  const events = await untilTurnCompleted()
  assert.ok(!events.some((event) => event.payload.type === 'thread.closed'), 'the chat is not closed')
  assert.equal(calls.length, 2)
  assert.deepEqual(calls[1], { resume: sessionId, project: 'ada', append: 'You are Ada.' })
  assert.equal(second.callCount(), 1)
  await driver.shutdown('test-complete')
})

/** A fake `query()` whose script pulls user messages off the prompt feed itself, so it can fold a steer mid-turn. */
function createPullQueryFn(
  sessionId: string,
  script: (next: () => Promise<ClaudeSDKUserMessageInput>) => AsyncGenerator<SDKMessage>
): ClaudeSDKQueryFn {
  return ({ prompt }) => {
    const iterator = prompt[Symbol.asyncIterator]()
    const next = async () => (await iterator.next()).value as ClaudeSDKUserMessageInput
    async function* run(): AsyncGenerator<SDKMessage, void> {
      yield systemInit(sessionId)
      yield* script(next)
    }
    const generator = run() as ClaudeSDKQuery & { interrupt: unknown; close: unknown }
    generator.interrupt = async () => undefined
    generator.close = () => {}
    return generator
  }
}

/** A success result: lists the uuids it consumed; `queued_turn_count` is 0 as the CLI often reports for a dequeued late steer. */
function resultConsuming(sessionId: string, uuids: string[]): SDKMessage {
  return { ...(resultSuccess(sessionId) as object), user_message_uuid: uuids.at(-1), user_message_uuids: uuids, queued_turn_count: 0 } as SDKMessage
}

/** An error result: no uuid list, only how many user sends are still queued. */
function resultError(sessionId: string, queuedTurnCount: number): SDKMessage {
  return { ...(resultSuccess(sessionId) as object), is_error: true, queued_turn_count: queuedTurnCount } as SDKMessage
}

async function runSteeredTurn(
  sessionId: string,
  queryFn: ClaudeSDKQueryFn,
  steerParts: AgentInputPart[] = [{ type: 'text', text: 'also update the docs' }]
) {
  const driver = new ClaudeAgentDriver(baseConfig({ queryFn }))
  await driver.initialize({ clientInfo: { name: 'test', title: null, version: '0' }, capabilities: {} as never })
  await driver.startSession({
    sessionId,
    generationFence: 'gen-1',
    workspaceRoot: '/tmp/workspace',
    executionProfile: executionProfile(),
    executionProfileDigest: 'digest',
  })
  await driver.dispatch({
    commandId: 'cmd-1',
    command: {
      kind: 'turn.dispatch',
      sessionId,
      turnId: 'turn-1',
      input: { schemaVersion: '1', parts: [{ type: 'text', text: 'fix the failing test' }] },
    },
  })
  const steer = await driver.dispatch({
    commandId: 'cmd-steer',
    command: {
      kind: 'turn.steer',
      sessionId,
      turnId: 'turn-1',
      input: { schemaVersion: '1', parts: steerParts },
    },
  })
  assert.deepEqual(steer, { accepted: true, commandId: 'cmd-steer' })
  const events: AgentEvent[] = []
  for await (const batch of driver.events({ sessionId, cursor: null })) {
    events.push(...batch.events)
    if (events.some((event) => event.payload.type === 'turn.completed')) break
  }
  await driver.shutdown('test-complete')
  const userTexts = events.flatMap((event) =>
    event.payload.type === 'item.completed' && event.payload.item.type === 'userMessage'
      ? [{ turnId: event.turnId, text: (event.payload.item.content[0] as { text: string }).text }]
      : []
  )
  const agentTexts = events.flatMap((event) =>
    event.payload.type === 'item.completed' && event.payload.item.type === 'agentMessage'
      ? [{ turnId: event.turnId, text: event.payload.item.text }]
      : []
  )
  const completed = events.filter((event) => event.payload.type === 'turn.completed')
  return { events, userTexts, agentTexts, completed }
}

test('a steer folded into the running turn shows as a user message in that turn, which completes on its one result', async () => {
  const sessionId = 'session-steer-folded'
  const text = '$docs also update the docs'
  const skillRef = '/local/skills/docs/SKILL.md'
  const queryFn = createPullQueryFn(sessionId, async function* (next) {
    const first = await next()
    yield assistantToolUse(sessionId, 'tool-1', 'Read', { file_path: '/tmp/a' })
    yield userToolResult(sessionId, 'tool-1', 'contents')
    const steer = await next()
    assert.equal(typeof steer.message.content, 'string')
    assert.ok(steer.message.content.startsWith(text))
    assert.ok(steer.message.content.includes(`Read and follow "${skillRef}"`))
    yield assistantText(sessionId, 'fixed it and updated the docs')
    yield resultConsuming(sessionId, [first.uuid, steer.uuid])
  })
  const { userTexts, agentTexts, completed } = await runSteeredTurn(sessionId, queryFn, [
    { type: 'text', text },
    { type: 'skill', name: 'docs', skillRef },
  ])
  assert.deepEqual(userTexts, [
    { turnId: 'turn-1', text: 'fix the failing test' },
    { turnId: 'turn-1', text },
  ])
  assert.deepEqual(agentTexts, [{ turnId: 'turn-1', text: 'fixed it and updated the docs' }])
  assert.equal(completed.length, 1)
  assert.equal(completed[0]!.turnId, 'turn-1')
})

test('a steer the CLI runs as a following native turn keeps the Noop turn open until that turn\'s result', async () => {
  const sessionId = 'session-steer-unfolded'
  const queryFn = createPullQueryFn(sessionId, async function* (next) {
    const first = await next()
    yield assistantText(sessionId, 'fixed the test')
    await next()
    // The steer landed after the last tool round: this result does not list it
    // (and reports queued_turn_count 0, as the real CLI does once the steer is
    // dequeued). It runs as the next native turn; an error there ends the turn.
    yield resultConsuming(sessionId, [first.uuid])
    yield assistantText(sessionId, 'updated the docs')
    yield resultError(sessionId, 0)
  })
  const { events, agentTexts, completed } = await runSteeredTurn(sessionId, queryFn)
  assert.deepEqual(agentTexts, [
    { turnId: 'turn-1', text: 'fixed the test' },
    { turnId: 'turn-1', text: 'updated the docs' },
  ])
  assert.equal(completed.length, 1)
  assert.equal(events.at(-1)!.payload.type, 'turn.completed', 'the turn completes only after the second result')
  const turn = (completed[0]!.payload as { turn: { status: string; usageReports: Array<{ tokens: { inputTokens: number } }> } }).turn
  assert.equal(turn.status, 'failed', 'the error in the follow-up native turn ends the Noop turn')
  assert.equal(turn.usageReports[0]!.tokens.inputTokens, 6, 'turn usage sums both native results')
})

test('a native turn that folded a steer and then errored ends the Noop turn as failed', async () => {
  const sessionId = 'session-steer-folded-error'
  const queryFn = createPullQueryFn(sessionId, async function* (next) {
    await next()
    yield assistantToolUse(sessionId, 'tool-1', 'Read', { file_path: '/tmp/a' })
    yield userToolResult(sessionId, 'tool-1', 'contents')
    await next()
    yield resultError(sessionId, 0)
  })
  const { completed } = await runSteeredTurn(sessionId, queryFn)
  assert.equal(completed.length, 1)
  assert.equal((completed[0]!.payload as { turn: { status: string } }).turn.status, 'failed')
})

test('turn.steer is rejected when the turn is not active', async () => {
  const sessionId = 'session-steer-inactive'
  const driver = new ClaudeAgentDriver(baseConfig({ queryFn: createPullQueryFn(sessionId, async function* () {}) }))
  await driver.initialize({ clientInfo: { name: 'test', title: null, version: '0' }, capabilities: {} as never })
  await driver.startSession({
    sessionId,
    generationFence: 'gen-1',
    workspaceRoot: '/tmp/workspace',
    executionProfile: executionProfile(),
    executionProfileDigest: 'digest',
  })
  await assert.rejects(
    driver.dispatch({
      commandId: 'cmd-steer',
      command: {
        kind: 'turn.steer',
        sessionId,
        turnId: 'turn-x',
        input: { schemaVersion: '1', parts: [{ type: 'text', text: 'also update the docs' }] },
      },
    }),
    /is not active/
  )
  await driver.shutdown('test-complete')
})

test('a session opens with the host MCP servers for its cwd beside Noop own servers, which win a name clash', async () => {
  const mcpConfigs: unknown[] = []
  const requests: unknown[] = []
  const fake = createFakeQueryFn({ sessionId: 'session-mcp', turns: [] })
  const queryFn: ClaudeSDKQueryFn = (input) => {
    mcpConfigs.push(input.options?.mcpServers)
    return fake.queryFn(input)
  }
  const driver = new ClaudeAgentDriver(
    baseConfig({
      queryFn,
      mcpServers: { 'ai-memory': { type: 'stdio', command: '/bin/ai-memory', args: ['mcp-bridge'] } },
      resolveSessionMcpServers: async (request) => {
        requests.push(request)
        return [
          { type: 'http', name: 'docs', url: 'http://127.0.0.1:9/mcp-servers/s1', headers: { Authorization: 'Bearer relay' } },
          { type: 'stdio', name: 'ai-memory', command: '/bin/other', args: [], env: {} },
        ]
      },
    })
  )
  await driver.initialize({ clientInfo: { name: 'test', title: null, version: '0' }, capabilities: {} as never })
  await driver.startSession({
    sessionId: 'session-mcp',
    generationFence: 'gen-1',
    workspaceRoot: '/tmp/workspace',
    executionProfile: executionProfile(),
    executionProfileDigest: 'digest',
  })
  assert.deepEqual(requests, [{ harnessId: 'claude', workspaceRoot: '/tmp/workspace', agentHome: baseConfig().claudeConfigDir }])
  assert.deepEqual(mcpConfigs[0], {
    docs: { type: 'http', url: 'http://127.0.0.1:9/mcp-servers/s1', headers: { Authorization: 'Bearer relay' } },
    'ai-memory': { type: 'stdio', command: '/bin/ai-memory', args: ['mcp-bridge'] },
  })
  await driver.shutdown('test-complete')
})
