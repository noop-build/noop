import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { EXECUTION_PROFILE_VERSION } from '@noop-build/agent-runtime-contracts'
import { CodexAgentDriver, normalizeCodexNotificationEvent, reportedReasoningEffort } from './index.ts'
import { createCodexExecutionOptionsResolver } from './execution-options.ts'

// A fake `codex app-server` that answers the handshake and records every
// thread/start config it receives.
const FAKE_CODEX = `#!/usr/bin/env node
const fs = require('node:fs')
const log = process.env.FAKE_CODEX_LOG
let buffer = ''
let threads = 0
process.stdin.setEncoding('utf8')
process.stdin.on('data', (chunk) => {
  buffer += chunk
  let index
  while ((index = buffer.indexOf('\\n')) >= 0) {
    const frame = JSON.parse(buffer.slice(0, index))
    buffer = buffer.slice(index + 1)
    if (frame.id === undefined) continue
    let result = {}
    if (frame.method === 'initialize') {
      result = { userAgent: 'fake', codexHome: '/tmp', platformFamily: 'unix', platformOs: 'macos' }
    } else if (frame.method === 'skills/extraRoots/set') {
      fs.appendFileSync(log, JSON.stringify({ extraRoots: frame.params.extraRoots }) + '\\n')
    } else if (frame.method === 'thread/start') {
      fs.appendFileSync(log, JSON.stringify(frame.params.config) + '\\n')
      result = { thread: { id: 'native-' + ++threads }, cwd: frame.params.cwd }
    }
    process.stdout.write(JSON.stringify({ id: frame.id, result }) + '\\n')
  }
})
`

test('Codex loads the Noop and ai-memory skill roots and gives each thread its own NOOP_ORCHESTRATION_HANDLE', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'noop-codex-driver-'))
  const binary = path.join(dir, 'codex')
  const log = path.join(dir, 'thread-start.jsonl')
  await writeFile(binary, FAKE_CODEX)
  await chmod(binary, 0o755)
  const driver = new CodexAgentDriver({
    codexBinary: binary,
    codexBinarySha256: createHash('sha256').update(FAKE_CODEX).digest('hex'),
    codexHome: dir,
    environment: {
      ...process.env,
      FAKE_CODEX_LOG: log,
      NOOP_UNIFIED_SKILLS_ROOT: path.join(dir, 'noop', 'skills'),
      NOOP_ORCHESTRATION_SKILLS_DIR: path.join(dir, 'orch-skills'),
      NOOP_AI_MEMORY_SKILLS_ROOT: path.join(dir, 'ai-memory', '.agents', 'skills'),
    },
    pendingRequestCapacity: 8,
    requestTimeoutMs: 2_000,
    shutdownTimeoutMs: 2_000,
  })
  try {
    await driver.initialize({
      clientInfo: { name: 'test', title: null, version: '0' },
      capabilities: {} as never,
    })
    for (const sessionId of ['thread-a', 'thread-b']) {
      await driver.startSession({
        sessionId,
        generationFence: 'gen-1',
        workspaceRoot: dir,
        executionProfile: {
          profileVersion: EXECUTION_PROFILE_VERSION,
          driver: { driverId: 'codex', requiredContractVersion: '1' },
          workspaceRef: 'workspace:test',
          approvalPolicy: { policyRef: 'default' },
          toolGrants: [],
          mcpServerRefs: [],
          credentialRefs: [],
        },
        executionProfileDigest: 'digest',
      })
    }
    const [roots, ...configs] = (await readFile(log, 'utf8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as Record<string, string>)
    assert.deepEqual(roots, {
      extraRoots: [
        path.join(dir, 'noop', 'skills'),
        path.join(dir, 'orch-skills', 'skills'),
        path.join(dir, 'ai-memory', '.agents', 'skills'),
      ],
    })
    assert.deepEqual(
      configs.map((config) => config['shell_environment_policy.set.NOOP_ORCHESTRATION_HANDLE']),
      ['thread:thread-a', 'thread:thread-b']
    )
  } finally {
    await driver.shutdown('test-complete')
    await rm(dir, { recursive: true, force: true })
  }
})

test('Codex writes account limits to the configured quota file, never into codexHome', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'noop-codex-driver-'))
  const binary = path.join(dir, 'codex')
  const codexHome = path.join(dir, 'codex-home')
  const quotaFile = path.join(dir, 'noop', 'acct-quota-test', 'quota.json')
  await mkdir(codexHome)
  await writeFile(binary, FAKE_CODEX)
  await chmod(binary, 0o755)
  const driver = new CodexAgentDriver({
    codexBinary: binary,
    codexBinarySha256: createHash('sha256').update(FAKE_CODEX).digest('hex'),
    codexHome,
    quotaFile,
    accountRef: 'acct-quota-test',
    environment: { ...process.env, FAKE_CODEX_LOG: path.join(dir, 'log.jsonl') },
    pendingRequestCapacity: 8,
    requestTimeoutMs: 2_000,
    shutdownTimeoutMs: 2_000,
  })
  try {
    await driver.initialize({
      clientInfo: { name: 'test', title: null, version: '0' },
      capabilities: {} as never,
    })
    const quota = JSON.parse(await readFile(quotaFile, 'utf8')) as { fetchedAt: unknown }
    assert.equal(typeof quota.fetchedAt, 'string')
    assert.deepEqual(await readdir(codexHome), [])
  } finally {
    await driver.shutdown('test-complete')
    await rm(dir, { recursive: true, force: true })
  }
})

// --- per-session instructions (bot digest, W4) ---
const FAKE_CODEX_PARAMS = `#!/usr/bin/env node
const fs = require('node:fs')
const log = process.env.FAKE_CODEX_LOG
let buffer = ''
let threads = 0
process.stdin.setEncoding('utf8')
process.stdin.on('data', (chunk) => {
  buffer += chunk
  let index
  while ((index = buffer.indexOf('\\n')) >= 0) {
    const frame = JSON.parse(buffer.slice(0, index))
    buffer = buffer.slice(index + 1)
    if (frame.id === undefined) continue
    let result = {}
    if (frame.method === 'initialize') {
      result = { userAgent: 'fake', codexHome: '/tmp', platformFamily: 'unix', platformOs: 'macos' }
    } else if (frame.method === 'thread/start' || frame.method === 'thread/resume') {
      const mcp = Object.fromEntries(Object.entries(frame.params.config || {}).filter(([key]) => key.startsWith('mcp_servers.')))
      fs.appendFileSync(log, JSON.stringify({ method: frame.method, developerInstructions: frame.params.developerInstructions ?? null, ...(Object.keys(mcp).length ? { mcp } : {}) }) + '\\n')
      result = { thread: { id: frame.params.threadId || 'native-' + ++threads }, cwd: frame.params.cwd }
    }
    process.stdout.write(JSON.stringify({ id: frame.id, result }) + '\\n')
  }
})
`

test('Codex carries session instructions as developerInstructions on thread/start and thread/resume', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'noop-codex-driver-'))
  const binary = path.join(dir, 'codex')
  const log = path.join(dir, 'params.jsonl')
  await writeFile(binary, FAKE_CODEX_PARAMS)
  await chmod(binary, 0o755)
  const driver = new CodexAgentDriver({
    codexBinary: binary,
    codexBinarySha256: createHash('sha256').update(FAKE_CODEX_PARAMS).digest('hex'),
    codexHome: dir,
    environment: { ...process.env, FAKE_CODEX_LOG: log },
    pendingRequestCapacity: 8,
    requestTimeoutMs: 2_000,
    shutdownTimeoutMs: 2_000,
  })
  const profile = {
    profileVersion: EXECUTION_PROFILE_VERSION,
    driver: { driverId: 'codex', requiredContractVersion: '1' },
    workspaceRef: 'workspace:test',
    approvalPolicy: { policyRef: 'default' },
    toolGrants: [],
    mcpServerRefs: [],
    credentialRefs: [],
  }
  const digest = '# You are Reviewer\nCharter: reviews diffs.\n## USER.md\nReplies in Chinese.'
  try {
    await driver.initialize({ clientInfo: { name: 'test', title: null, version: '0' }, capabilities: {} as never })
    await driver.startSession({
      sessionId: 'bot-thread', generationFence: 'gen-1', workspaceRoot: dir,
      executionProfile: { ...profile, instructions: digest }, executionProfileDigest: 'digest',
    })
    await driver.startSession({
      sessionId: 'plain-thread', generationFence: 'gen-1', workspaceRoot: dir,
      executionProfile: profile, executionProfileDigest: 'digest',
    })
    await driver.resumeSession({
      sessionId: 'resumed-thread', generationFence: 'gen-1', nativeSessionId: 'native-old', workspaceRoot: dir,
      executionProfile: { ...profile, instructions: digest },
    })
    const calls = (await readFile(log, 'utf8')).trim().split('\n').map((line) => JSON.parse(line))
    assert.deepEqual(calls, [
      { method: 'thread/start', developerInstructions: digest },
      { method: 'thread/start', developerInstructions: null },
      { method: 'thread/resume', developerInstructions: digest },
    ])
  } finally {
    await driver.shutdown('test-complete')
    await rm(dir, { recursive: true, force: true })
  }
})

test('Codex threads get the host MCP servers for their cwd as mcp_servers tables in thread/start and thread/resume config', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'noop-codex-driver-'))
  const binary = path.join(dir, 'codex')
  const log = path.join(dir, 'params.jsonl')
  await writeFile(binary, FAKE_CODEX_PARAMS)
  await chmod(binary, 0o755)
  const requests: unknown[] = []
  const driver = new CodexAgentDriver({
    codexBinary: binary,
    codexBinarySha256: createHash('sha256').update(FAKE_CODEX_PARAMS).digest('hex'),
    codexHome: dir,
    environment: { ...process.env, FAKE_CODEX_LOG: log },
    pendingRequestCapacity: 8,
    requestTimeoutMs: 2_000,
    shutdownTimeoutMs: 2_000,
    resolveSessionMcpServers: async (request) => {
      requests.push(request)
      return [
        { type: 'http', name: 'docs', url: 'http://127.0.0.1:9/mcp-servers/s1', headers: { Authorization: 'Bearer relay' } },
        { type: 'stdio', name: 'files', command: 'files-mcp', args: ['--ro'], env: { FILES_TOKEN: 'secret' } },
      ]
    },
  })
  const profile = {
    profileVersion: EXECUTION_PROFILE_VERSION,
    driver: { driverId: 'codex', requiredContractVersion: '1' },
    workspaceRef: 'workspace:test',
    approvalPolicy: { policyRef: 'default' },
    toolGrants: [],
    mcpServerRefs: [],
    credentialRefs: [],
  }
  const mcp = {
    'mcp_servers.docs': { url: 'http://127.0.0.1:9/mcp-servers/s1', http_headers: { Authorization: 'Bearer relay' } },
    'mcp_servers.files': { command: 'files-mcp', args: ['--ro'], env: { FILES_TOKEN: 'secret' } },
  }
  try {
    await driver.initialize({ clientInfo: { name: 'test', title: null, version: '0' }, capabilities: {} as never })
    await driver.startSession({
      sessionId: 'thread-a', generationFence: 'gen-1', workspaceRoot: dir, executionProfile: profile, executionProfileDigest: 'digest',
    })
    await driver.resumeSession({
      sessionId: 'thread-b', generationFence: 'gen-1', nativeSessionId: 'native-old', workspaceRoot: dir, executionProfile: profile,
    })
    const calls = (await readFile(log, 'utf8')).trim().split('\n').map((line) => JSON.parse(line))
    assert.deepEqual(calls, [
      { method: 'thread/start', developerInstructions: null, mcp },
      { method: 'thread/resume', developerInstructions: null, mcp },
    ])
    assert.deepEqual(requests, [
      { harnessId: 'codex', workspaceRoot: dir, agentHome: dir },
      { harnessId: 'codex', workspaceRoot: dir, agentHome: dir },
    ])
  } finally {
    await driver.shutdown('test-complete')
    await rm(dir, { recursive: true, force: true })
  }
})

// A fake `codex app-server` with turns: turn/start answers and then completes
// the turn; thread/unsubscribe is followed by the thread/closed Codex sends
// when it unloads the thread. Every request method is logged.
const FAKE_CODEX_TURNS = `#!/usr/bin/env node
const fs = require('node:fs')
const log = process.env.FAKE_CODEX_LOG
let buffer = ''
let turns = 0
const send = (message) => process.stdout.write(JSON.stringify(message) + '\\n')
process.stdin.setEncoding('utf8')
process.stdin.on('data', (chunk) => {
  buffer += chunk
  let index
  while ((index = buffer.indexOf('\\n')) >= 0) {
    const frame = JSON.parse(buffer.slice(0, index))
    buffer = buffer.slice(index + 1)
    if (frame.id === undefined) continue
    fs.appendFileSync(log, JSON.stringify({ method: frame.method, threadId: frame.params && frame.params.threadId, developerInstructions: frame.params && frame.params.developerInstructions, input: frame.params && frame.params.input, cwd: frame.params && frame.params.cwd }) + '\\n')
    let result = {}
    if (frame.method === 'initialize') {
      result = { userAgent: 'fake', codexHome: '/tmp', platformFamily: 'unix', platformOs: 'macos' }
    } else if (frame.method === 'thread/start' || frame.method === 'thread/resume') {
      result = { thread: { id: frame.params.threadId || 'native-1' }, cwd: frame.params.cwd }
    } else if (frame.method === 'turn/start') {
      const turnId = 'native-turn-' + ++turns
      send({ id: frame.id, result: { turn: { id: turnId, status: 'inProgress', items: [] } } })
      send({ method: 'turn/completed', params: { threadId: frame.params.threadId, turn: { id: turnId, status: 'completed', items: [] } } })
      continue
    } else if (frame.method === 'thread/unsubscribe') {
      send({ id: frame.id, result: { status: 'unsubscribed' } })
      send({ method: 'thread/closed', params: { threadId: frame.params.threadId } })
      continue
    }
    send({ id: frame.id, result })
  }
})
`

test('an idle Codex session is unsubscribed after 10 minutes without closing the chat, and the next message resumes the thread', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'noop-codex-driver-'))
  const binary = path.join(dir, 'codex')
  const log = path.join(dir, 'methods.jsonl')
  await writeFile(binary, FAKE_CODEX_TURNS)
  await chmod(binary, 0o755)
  const driver = new CodexAgentDriver({
    codexBinary: binary,
    codexBinarySha256: createHash('sha256').update(FAKE_CODEX_TURNS).digest('hex'),
    codexHome: dir,
    environment: { ...process.env, FAKE_CODEX_LOG: log },
    pendingRequestCapacity: 8,
    requestTimeoutMs: 2_000,
    shutdownTimeoutMs: 2_000,
  })
  const methods = async () =>
    (await readFile(log, 'utf8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as { method: string; threadId?: string; developerInstructions?: string; cwd?: string })
      .filter((call) => call.method !== 'initialize')
  const waitFor = async (predicate: (calls: Awaited<ReturnType<typeof methods>>) => boolean) => {
    for (let i = 0; i < 2_000; i++) {
      const calls = await methods()
      if (predicate(calls)) return calls
      await new Promise((resolve) => setImmediate(resolve))
    }
    throw new Error(`timed out waiting; saw ${JSON.stringify(await methods())}`)
  }
  const profile = {
    profileVersion: EXECUTION_PROFILE_VERSION,
    driver: { driverId: 'codex', requiredContractVersion: '1' },
    workspaceRef: 'workspace:test',
    approvalPolicy: { policyRef: 'default' },
    toolGrants: [],
    mcpServerRefs: [],
    credentialRefs: [],
    instructions: 'You are Bolt.',
  }
  const seen: string[] = []
  try {
    await driver.initialize({ clientInfo: { name: 'test', title: null, version: '0' }, capabilities: {} as never })
    t.mock.timers.enable({ apis: ['setTimeout'] })
    const events = (async () => {
      for await (const batch of driver.events({ sessionId: 'runtime', cursor: null })) {
        for (const event of batch.events) seen.push(`${event.sessionId}:${event.payload.type}`)
      }
    })().catch(() => undefined) // ends with the process at shutdown
    await driver.startSession({
      sessionId: 'bolt-thread', generationFence: 'gen-1', workspaceRoot: dir,
      executionProfile: profile, executionProfileDigest: 'digest',
    })
    const dispatch = (turnId: string) =>
      driver.dispatch({
        commandId: `cmd-${turnId}`,
        command: { kind: 'turn.dispatch', sessionId: 'bolt-thread', turnId, input: { schemaVersion: '1', parts: [{ type: 'text', text: turnId }] } },
      } as never)
    const turnsCompleted = async (count: number) => {
      for (let i = 0; i < 2_000 && seen.filter((entry) => entry === 'bolt-thread:turn.completed').length < count; i++) {
        await new Promise((resolve) => setImmediate(resolve))
      }
    }
    await dispatch('turn-1')
    await turnsCompleted(1)

    t.mock.timers.tick(10 * 60_000 - 1)
    assert.ok(!(await methods()).some((call) => call.method === 'thread/unsubscribe'))
    t.mock.timers.tick(1)
    await waitFor((calls) => calls.some((call) => call.method === 'thread/unsubscribe'))

    await dispatch('turn-2')
    const calls = await waitFor((all) => all.filter((call) => call.method === 'turn/start').length === 2)
    await turnsCompleted(2)
    assert.deepEqual(
      calls.map((call) => call.method).filter((method) => method.startsWith('thread/') || method.startsWith('turn/')),
      ['thread/start', 'turn/start', 'thread/unsubscribe', 'thread/resume', 'turn/start']
    )
    const resume = calls.find((call) => call.method === 'thread/resume')!
    assert.equal(resume.threadId, 'native-1')
    assert.equal(resume.developerInstructions, 'You are Bolt.')
    // The thread resumes in the session's directory, which the reclaim kept.
    assert.equal(resume.cwd, dir)
    assert.ok(!seen.some((entry) => entry.endsWith(':thread.closed')), `no chat was closed: ${seen.join(', ')}`)
    void events
  } finally {
    await driver.shutdown('test-complete')
    await rm(dir, { recursive: true, force: true })
  }
})

test('a canonical skill part becomes a Codex skill input item on turn/start', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'noop-codex-driver-'))
  const binary = path.join(dir, 'codex')
  const log = path.join(dir, 'methods.jsonl')
  await writeFile(binary, FAKE_CODEX_TURNS)
  await chmod(binary, 0o755)
  const driver = new CodexAgentDriver({
    codexBinary: binary,
    codexBinarySha256: createHash('sha256').update(FAKE_CODEX_TURNS).digest('hex'),
    codexHome: dir,
    environment: { ...process.env, FAKE_CODEX_LOG: log },
    pendingRequestCapacity: 8,
    requestTimeoutMs: 2_000,
    shutdownTimeoutMs: 2_000,
  })
  const skillPath = path.join(dir, 'skills', 'recruit-bots', 'SKILL.md')
  try {
    await driver.initialize({ clientInfo: { name: 'test', title: null, version: '0' }, capabilities: {} as never })
    await driver.startSession({
      sessionId: 'leader', generationFence: 'gen-1', workspaceRoot: dir,
      executionProfile: {
        profileVersion: EXECUTION_PROFILE_VERSION,
        driver: { driverId: 'codex', requiredContractVersion: '1' },
        workspaceRef: 'workspace:test',
        approvalPolicy: { policyRef: 'default' },
        toolGrants: [],
        mcpServerRefs: [],
        credentialRefs: [],
      },
      executionProfileDigest: 'digest',
    } as never)
    await driver.dispatch({
      commandId: 'cmd-1',
      command: {
        kind: 'turn.dispatch', sessionId: 'leader', turnId: 'turn-1',
        input: { schemaVersion: '1', parts: [
          { type: 'text', text: 'Recruit a team.' },
          { type: 'skill', skillRef: skillPath, name: 'recruit-bots' },
        ] },
      },
    } as never)
    let turnStart: { input?: unknown } | undefined
    for (let i = 0; i < 2_000 && !turnStart; i++) {
      turnStart = (await readFile(log, 'utf8')).trim().split('\n')
        .map((line) => JSON.parse(line) as { method: string; input?: unknown })
        .find((call) => call.method === 'turn/start')
      if (!turnStart) await new Promise((resolve) => setImmediate(resolve))
    }
    assert.deepEqual(turnStart?.input, [
      { type: 'text', text: 'Recruit a team.', textElements: [] },
      { type: 'skill', name: 'recruit-bots', path: skillPath },
    ])
  } finally {
    await driver.shutdown('test-complete')
    await rm(dir, { recursive: true, force: true })
  }
})

test('thread/tokenUsage/updated maps tokenUsage.total (cumulative) and .last', () => {
  const breakdown = (n: number) => ({
    totalTokens: n * 10,
    inputTokens: n * 8,
    cachedInputTokens: n * 6,
    cacheWriteInputTokens: 0,
    outputTokens: n * 2,
    reasoningOutputTokens: n,
  })
  const normalized = normalizeCodexNotificationEvent(
    'thread/tokenUsage/updated',
    { threadId: 'th', turnId: 'tu', tokenUsage: { total: breakdown(5), last: breakdown(1), modelContextWindow: 258400 } },
    'session-1',
    'tu',
    () => ({ driverRequestId: null, method: null, namespace: null, tool: null, result: null })
  )
  assert.deepEqual(normalized, {
    kind: 'usage',
    payload: { type: 'usage.updated', usage: { total: breakdown(5), last: breakdown(1), modelContextWindow: 258400 } },
  })
})

// A fake `codex app-server` that lists one SessionFlags hook and one user hook,
// and records the config of every thread/start and thread/resume.
const FAKE_CODEX_HOOKS = `#!/usr/bin/env node
const fs = require('node:fs')
const log = process.env.FAKE_CODEX_LOG
let buffer = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', (chunk) => {
  buffer += chunk
  let index
  while ((index = buffer.indexOf('\\n')) >= 0) {
    const frame = JSON.parse(buffer.slice(0, index))
    buffer = buffer.slice(index + 1)
    if (frame.id === undefined) continue
    let result = {}
    if (frame.method === 'initialize') {
      result = { userAgent: 'fake', codexHome: '/tmp', platformFamily: 'unix', platformOs: 'macos' }
    } else if (frame.method === 'hooks/list') {
      fs.appendFileSync(log, JSON.stringify({ method: frame.method, argv: process.argv.slice(2) }) + '\\n')
      result = { data: [{ cwd: frame.params.cwds[0], hooks: [
        { key: '/<session-flags>/config.toml:session_start:0:0', source: 'sessionFlags', currentHash: 'sha256:aaa', trustStatus: 'untrusted' },
        { key: '/h/.codex/hooks.json:stop:0:0', source: 'user', currentHash: 'sha256:bbb', trustStatus: 'untrusted' },
      ] }] }
    } else if (frame.method === 'thread/start' || frame.method === 'thread/resume') {
      fs.appendFileSync(log, JSON.stringify({ method: frame.method, state: frame.params.config['hooks.state'] ?? null }) + '\\n')
      result = { thread: { id: frame.params.threadId || 'native-1' }, cwd: frame.params.cwd }
    }
    process.stdout.write(JSON.stringify({ id: frame.id, result }) + '\\n')
  }
})
`

test('Codex trusts only its own -c hooks, per thread, through thread config', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'noop-codex-driver-'))
  const binary = path.join(dir, 'codex')
  const log = path.join(dir, 'hooks.jsonl')
  await writeFile(binary, FAKE_CODEX_HOOKS)
  await chmod(binary, 0o755)
  const hookOverride = 'hooks.SessionStart=[{ "matcher" = "", "hooks" = [{ "type" = "command", "command" = "x" }] }]'
  const driver = new CodexAgentDriver({
    codexBinary: binary,
    codexBinarySha256: createHash('sha256').update(FAKE_CODEX_HOOKS).digest('hex'),
    codexHome: dir,
    configOverrides: [hookOverride],
    environment: { ...process.env, FAKE_CODEX_LOG: log },
    pendingRequestCapacity: 8,
    requestTimeoutMs: 2_000,
    shutdownTimeoutMs: 2_000,
  })
  const profile = {
    profileVersion: EXECUTION_PROFILE_VERSION,
    driver: { driverId: 'codex', requiredContractVersion: '1' },
    workspaceRef: 'workspace:test',
    approvalPolicy: { policyRef: 'default' },
    toolGrants: [],
    mcpServerRefs: [],
    credentialRefs: [],
  }
  try {
    await driver.initialize({ clientInfo: { name: 'test', title: null, version: '0' }, capabilities: {} as never })
    await driver.startSession({
      sessionId: 'a', generationFence: 'gen-1', workspaceRoot: dir, executionProfile: profile, executionProfileDigest: 'digest',
    })
    await driver.resumeSession({
      sessionId: 'b', generationFence: 'gen-1', nativeSessionId: 'native-old', workspaceRoot: dir, executionProfile: profile,
    })
    const calls = (await readFile(log, 'utf8')).trim().split('\n').map((line) => JSON.parse(line))
    const trust = { '/<session-flags>/config.toml:session_start:0:0': { trusted_hash: 'sha256:aaa' } }
    assert.deepEqual(calls, [
      { method: 'hooks/list', argv: ['-c', hookOverride, 'app-server'] },
      { method: 'thread/start', state: trust },
      { method: 'thread/resume', state: trust },
    ])
  } finally {
    await driver.shutdown('test-complete')
    await rm(dir, { recursive: true, force: true })
  }
})

// --- turn models: the driver remembers none ---
const FAKE_CODEX_TURN_MODELS = `#!/usr/bin/env node
const fs = require('node:fs')
const log = process.env.FAKE_CODEX_LOG
let buffer = ''
let threads = 0
let turns = 0
process.stdin.setEncoding('utf8')
process.stdin.on('data', (chunk) => {
  buffer += chunk
  let index
  while ((index = buffer.indexOf('\\n')) >= 0) {
    const frame = JSON.parse(buffer.slice(0, index))
    buffer = buffer.slice(index + 1)
    if (frame.id === undefined) continue
    let result = {}
    if (frame.method === 'initialize') {
      result = { userAgent: 'fake', codexHome: '/tmp', platformFamily: 'unix', platformOs: 'macos' }
    } else if (frame.method === 'model/list') {
      result = { data: [{ id: 'gpt-6-luna', model: 'gpt-6-luna' }, { id: 'gpt-6.2-sol', model: 'gpt-6.2-sol', isDefault: true }] }
    } else if (frame.method === 'thread/start') {
      result = { thread: { id: 'native-' + ++threads }, cwd: frame.params.cwd }
    } else if (frame.method === 'turn/start') {
      fs.appendFileSync(log, JSON.stringify({ model: frame.params.model ?? null }) + '\\n')
      result = { turn: { id: 'native-turn-' + ++turns } }
    }
    process.stdout.write(JSON.stringify({ id: frame.id, result }) + '\\n')
  }
})
`

test('Codex runs a turn without a model on the account default, whatever an earlier turn ran on', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'noop-codex-driver-'))
  const binary = path.join(dir, 'codex')
  const log = path.join(dir, 'turns.jsonl')
  await writeFile(binary, FAKE_CODEX_TURN_MODELS)
  await chmod(binary, 0o755)
  const driver = new CodexAgentDriver({
    codexBinary: binary,
    codexBinarySha256: createHash('sha256').update(FAKE_CODEX_TURN_MODELS).digest('hex'),
    codexHome: dir,
    environment: { ...process.env, FAKE_CODEX_LOG: log },
    executionOptionsResolver: createCodexExecutionOptionsResolver({ resolveWorkspace: () => dir }),
    pendingRequestCapacity: 8,
    requestTimeoutMs: 2_000,
    shutdownTimeoutMs: 2_000,
  })
  try {
    await driver.initialize({
      clientInfo: { name: 'test', title: null, version: '0' },
      capabilities: {} as never,
    })
    await driver.startSession({
      sessionId: 'thread-a',
      generationFence: 'gen-1',
      workspaceRoot: dir,
      executionProfile: {
        profileVersion: EXECUTION_PROFILE_VERSION,
        driver: { driverId: 'codex', requiredContractVersion: '1' },
        workspaceRef: 'workspace:test',
        approvalPolicy: { policyRef: 'default' },
        toolGrants: [],
        mcpServerRefs: [],
        credentialRefs: [],
      },
      executionProfileDigest: 'digest',
    })
    const turn = (turnId: string, modelRef?: string) =>
      driver.dispatch({
        commandId: turnId,
        command: {
          kind: 'turn.dispatch',
          sessionId: 'thread-a',
          turnId,
          input: { schemaVersion: '1', parts: [{ type: 'text', text: 'fix the parser' }] },
          ...(modelRef ? { options: { modelRef } } : {}),
        },
      } as never)
    await turn('turn-1', 'codex/openai/gpt-6-luna')
    // App Server fills a turn's model from its thread, so a turn that still has
    // none is on a thread that never had one: the account default, not turn-1's.
    await turn('turn-2')
    const models = (await readFile(log, 'utf8'))
      .trim()
      .split('\n')
      .map((line) => (JSON.parse(line) as { model: string | null }).model)
    assert.deepEqual(models, ['gpt-6-luna', 'gpt-6.2-sol'])
  } finally {
    await driver.shutdown('test-complete')
    await rm(dir, { recursive: true, force: true })
  }
})

test('the effort Codex reports in a thread/start or thread/resume response becomes the binding effort', () => {
  assert.deepEqual(reportedReasoningEffort({ model: 'gpt-6-luna', reasoningEffort: 'high' }), { reasoningEffort: 'high' })
  // null: Codex runs the model's default, which it does not name.
  assert.deepEqual(reportedReasoningEffort({ model: 'gpt-6-luna', reasoningEffort: null }), {})
})
