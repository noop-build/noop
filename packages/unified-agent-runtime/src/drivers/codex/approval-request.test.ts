import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { EXECUTION_PROFILE_VERSION } from '@noop-build/agent-runtime-contracts'
import { CodexAgentDriver } from './index.ts'

// A fake `codex app-server` that asks for a command approval right after
// thread/start, the way Codex escalates a sandboxed command.
const FAKE_CODEX = `#!/usr/bin/env node
let buffer = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', (chunk) => {
  buffer += chunk
  let index
  while ((index = buffer.indexOf('\\n')) >= 0) {
    const frame = JSON.parse(buffer.slice(0, index))
    buffer = buffer.slice(index + 1)
    if (frame.id === undefined || frame.method === undefined) continue
    let result = {}
    if (frame.method === 'initialize') {
      result = { userAgent: 'fake', codexHome: '/tmp', platformFamily: 'unix', platformOs: 'macos' }
    } else if (frame.method === 'thread/start') {
      result = { thread: { id: 'native-1' }, cwd: frame.params.cwd }
    }
    process.stdout.write(JSON.stringify({ id: frame.id, result }) + '\\n')
    if (frame.method === 'thread/start') {
      process.stdout.write(JSON.stringify({
        id: 'srv-1',
        method: 'item/commandExecution/requestApproval',
        params: {
          threadId: 'native-1',
          itemId: 'item-1',
          command: 'pnpm test --filter desktop',
          reason: 'Run the test suite outside the sandbox to reach the network.',
          proposedExecpolicyAmendment: ['pnpm', 'test'],
        },
      }) + '\\n')
    }
  }
})
`

test('Codex command approvals carry the escalation reason and execpolicy proposal', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'noop-codex-approval-'))
  const binary = path.join(dir, 'codex')
  await writeFile(binary, FAKE_CODEX)
  await chmod(binary, 0o755)
  const driver = new CodexAgentDriver({
    codexBinary: binary,
    codexBinarySha256: createHash('sha256').update(FAKE_CODEX).digest('hex'),
    codexHome: dir,
    environment: { ...process.env },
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
    let request: unknown
    for await (const batch of driver.events({ sessionId: 'thread-a', cursor: null })) {
      const event = batch.events.find((e) => e.payload.type === 'approval.requested')
      if (event && event.payload.type === 'approval.requested') {
        request = event.payload.request
        break
      }
    }
    assert.ok(request && typeof request === 'object')
    const typed = request as {
      reason?: string
      commandPrefixProposal?: string[]
      action: { type: string; command?: string }
    }
    assert.equal(typed.reason, 'Run the test suite outside the sandbox to reach the network.')
    assert.deepEqual(typed.commandPrefixProposal, ['pnpm', 'test'])
    assert.equal(typed.action.type, 'command')
    assert.equal(typed.action.command, 'pnpm test --filter desktop')
  } finally {
    await driver.shutdown('test-complete')
    await rm(dir, { recursive: true, force: true })
  }
})

// A fake `codex app-server` that asks for a command approval inside a turn and
// logs every frame it receives to $FAKE_CODEX_LOG.
const FAKE_CODEX_TURN = `#!/usr/bin/env node
const fs = require('node:fs')
let buffer = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', (chunk) => {
  buffer += chunk
  let index
  while ((index = buffer.indexOf('\\n')) >= 0) {
    const frame = JSON.parse(buffer.slice(0, index))
    buffer = buffer.slice(index + 1)
    fs.appendFileSync(process.env.FAKE_CODEX_LOG, JSON.stringify(frame) + '\\n')
    if (frame.id === undefined || frame.method === undefined) continue
    let result = {}
    if (frame.method === 'initialize') {
      result = { userAgent: 'fake', codexHome: '/tmp', platformFamily: 'unix', platformOs: 'macos' }
    } else if (frame.method === 'thread/start') {
      result = { thread: { id: 'native-1' }, cwd: frame.params.cwd }
    } else if (frame.method === 'model/list') {
      result = { data: [{ id: 'gpt-test', model: 'gpt-test', isDefault: true }] }
    } else if (frame.method === 'turn/start') {
      result = { turn: { id: 'native-turn-1' } }
    } else if (frame.method === 'turn/steer') {
      result = { turnId: 'native-turn-1' }
    }
    process.stdout.write(JSON.stringify({ id: frame.id, result }) + '\\n')
    if (frame.method === 'turn/start') {
      setTimeout(() => {
        process.stdout.write(JSON.stringify({
          id: 'srv-1',
          method: 'item/commandExecution/requestApproval',
          params: { threadId: 'native-1', turnId: 'native-turn-1', itemId: 'item-1', command: 'rm -rf build' },
        }) + '\\n')
      }, 50)
    }
  }
})
`

test('Codex denies with a message by declining, then steering the message into the turn', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'noop-codex-deny-message-'))
  const binary = path.join(dir, 'codex')
  const log = path.join(dir, 'frames.jsonl')
  await writeFile(binary, FAKE_CODEX_TURN)
  await chmod(binary, 0o755)
  const driver = new CodexAgentDriver({
    codexBinary: binary,
    codexBinarySha256: createHash('sha256').update(FAKE_CODEX_TURN).digest('hex'),
    codexHome: dir,
    environment: { ...process.env, FAKE_CODEX_LOG: log },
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
    await driver.dispatch({
      commandId: 'cmd-1',
      command: {
        kind: 'turn.dispatch',
        sessionId: 'thread-a',
        turnId: 'turn-1',
        input: { schemaVersion: '1', parts: [{ type: 'text', text: 'clean the build output' }] },
      },
    })
    let requestRef: string | undefined
    for await (const batch of driver.events({ sessionId: 'thread-a', cursor: null })) {
      const event = batch.events.find((e) => e.payload.type === 'approval.requested')
      if (event && event.payload.type === 'approval.requested') {
        requestRef = event.payload.request.requestRef
        break
      }
    }
    assert.ok(requestRef)
    await driver.respond({
      sessionId: 'thread-a',
      requestId: requestRef,
      response: { choiceId: 'deny', decision: 'deny', scope: 'once', message: 'Only delete build/cache.' },
    })
    const frames = (await readFile(log, 'utf8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as { id?: unknown; method?: string; params?: Record<string, unknown>; result?: unknown })
    assert.deepEqual(frames.find((frame) => frame.id === 'srv-1')?.result, { decision: 'decline' })
    const steer = frames.find((frame) => frame.method === 'turn/steer')
    assert.equal(steer?.params?.expectedTurnId, 'native-turn-1')
    assert.deepEqual(steer?.params?.input, [{ type: 'text', text: 'Only delete build/cache.', textElements: [] }])
  } finally {
    await driver.shutdown('test-complete')
    await rm(dir, { recursive: true, force: true })
  }
})
