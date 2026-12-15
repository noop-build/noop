import assert from 'node:assert/strict'
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { it } from 'node:test'
import { DRIVER_CONTRACT_VERSION, EXECUTION_PROFILE_VERSION } from '@noop-build/agent-runtime-contracts'
import { PiRpcAgentDriver, piMcpServers } from './pi-rpc-driver.js'

it('pi: saved env and header values reach Pi as literals, never as a command or a variable', () => {
  assert.deepEqual(
    piMcpServers([
      { type: 'stdio', name: 'files', command: 'files-mcp', args: [], env: { TOKEN: '!touch pwned', HOME_REF: '${HOME}', COST: 'a$!b' } },
      { type: 'http', name: 'docs', url: 'https://docs.example/mcp', headers: { Authorization: '!echo Bearer $(gh auth token)' } },
    ]),
    {
      files: { command: 'files-mcp', args: [], env: { TOKEN: '$!touch pwned', HOME_REF: '$${HOME}', COST: 'a$$$!b' } },
      docs: { type: 'http', url: 'https://docs.example/mcp', headers: { Authorization: '$!echo Bearer $$(gh auth token)' } },
    }
  )
})

it("pi: every process loads Noop's extensions and skills, and a bot session's process gets the bot's ai-memory env", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'pi-rpc-driver-'))
  try {
    const binary = path.join(dir, 'pi')
    // A stand-in Pi: records its argv and ai-memory env per session, then waits on stdin.
    await writeFile(
      binary,
      `#!/usr/bin/env node
const args = process.argv.slice(2)
const id = args[args.indexOf('--session-id') + 1]
require('node:fs').writeFileSync(require('node:path').join(${JSON.stringify(dir)}, id + '.json'), JSON.stringify({
  args,
  aiMemory: ['AI_MEMORY_WORKSPACE', 'AI_MEMORY_PROJECT', 'AI_MEMORY_HOME'].map((name) => process.env[name] ?? null),
}))
process.stdin.resume()
`
    )
    await chmod(binary, 0o755)
    const driver = new PiRpcAgentDriver({
      binary,
      home: path.join(dir, 'home'),
      extensions: ['/noop/ai-memory/pi/ai-memory-pi.ts'],
      skills: ['/noop/ai-memory/skills/.agents/skills'],
    })
    await driver.initialize({} as never)
    const profile = {
      profileVersion: EXECUTION_PROFILE_VERSION,
      driver: { driverId: 'pi', requiredContractVersion: DRIVER_CONTRACT_VERSION },
      workspaceRef: 'w1',
      approvalPolicy: { policyRef: 'ask' },
      toolGrants: [],
      mcpServerRefs: [],
      credentialRefs: [],
    }
    const aiMemoryEnv = { AI_MEMORY_WORKSPACE: 'bot-x', AI_MEMORY_PROJECT: 'reviewer', AI_MEMORY_HOME: '/noop/ai-memory/brief-home' }
    const bot = await driver.startSession({
      sessionId: 's-bot',
      generationFence: 'g1',
      workspaceRoot: dir,
      executionProfile: { ...profile, aiMemoryEnv },
      executionProfileDigest: 'digest',
    })
    const plain = await driver.startSession({
      sessionId: 's-plain',
      generationFence: 'g1',
      workspaceRoot: dir,
      executionProfile: profile,
      executionProfileDigest: 'digest',
    })
    const probe = async (nativeSessionId: string) => {
      const file = path.join(dir, `${nativeSessionId}.json`)
      for (let i = 0; i < 100; i++) {
        const raw = await readFile(file, 'utf8').catch(() => null)
        if (raw) return JSON.parse(raw) as { args: string[]; aiMemory: Array<string | null> }
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      throw new Error(`Pi stand-in for ${nativeSessionId} never started.`)
    }
    const seenBot = await probe(bot.nativeSessionId)
    const seenPlain = await probe(plain.nativeSessionId)
    await driver.shutdown('test' as never)

    for (const seen of [seenBot, seenPlain]) {
      const flag = (name: string) => seen.args.flatMap((arg, i) => (arg === name ? [seen.args[i + 1]] : []))
      assert.deepEqual(flag('--extension'), ['/noop/ai-memory/pi/ai-memory-pi.ts'])
      assert.deepEqual(flag('--skill'), ['/noop/ai-memory/skills/.agents/skills'])
    }
    const inherited = ['AI_MEMORY_WORKSPACE', 'AI_MEMORY_PROJECT', 'AI_MEMORY_HOME'].map((name) => process.env[name] ?? null)
    assert.deepEqual(seenBot.aiMemory, ['bot-x', 'reviewer', '/noop/ai-memory/brief-home'])
    assert.deepEqual(seenPlain.aiMemory, inherited)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

it('pi: turn.steer adds a user message to the active turn and writes a steer command to Pi', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'pi-rpc-steer-'))
  try {
    const binary = path.join(dir, 'pi')
    const stdinLog = path.join(dir, 'stdin.log')
    // A stand-in Pi: appends every stdin line to a log and never ends the turn.
    await writeFile(
      binary,
      `#!/usr/bin/env node
require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
  require('node:fs').appendFileSync(${JSON.stringify(stdinLog)}, line + '\\n')
})
`
    )
    await chmod(binary, 0o755)
    const driver = new PiRpcAgentDriver({ binary, home: path.join(dir, 'home') })
    await driver.initialize({} as never)
    await driver.startSession({
      sessionId: 's1',
      generationFence: 'g1',
      workspaceRoot: dir,
      executionProfile: {
        profileVersion: EXECUTION_PROFILE_VERSION,
        driver: { driverId: 'pi', requiredContractVersion: DRIVER_CONTRACT_VERSION },
        workspaceRef: 'w1',
        approvalPolicy: { policyRef: 'ask' },
        toolGrants: [],
        mcpServerRefs: [],
        credentialRefs: [],
      },
      executionProfileDigest: 'digest',
    })
    await driver.dispatch({
      commandId: 'cmd-1',
      command: { kind: 'turn.dispatch', sessionId: 's1', turnId: 't1', input: { schemaVersion: '1', parts: [{ type: 'text', text: 'fix the failing test' }] } },
    })
    const steer = await driver.dispatch({
      commandId: 'cmd-steer',
      command: { kind: 'turn.steer', sessionId: 's1', turnId: 't1', input: { schemaVersion: '1', parts: [{ type: 'text', text: 'also update the docs' }] } },
    })
    assert.deepEqual(steer, { accepted: true, commandId: 'cmd-steer' })
    await assert.rejects(
      driver.dispatch({
        commandId: 'cmd-steer-2',
        command: { kind: 'turn.steer', sessionId: 's1', turnId: 'other', input: { schemaVersion: '1', parts: [{ type: 'text', text: 'x' }] } },
      }),
      /is not active/
    )

    const userTexts: Array<{ turnId?: string; text: string }> = []
    for await (const batch of driver.events({ sessionId: 's1', cursor: null })) {
      for (const event of batch.events) {
        if (event.payload.type === 'item.completed' && event.payload.item.type === 'userMessage') {
          userTexts.push({ turnId: event.turnId, text: (event.payload.item.content[0] as { text: string }).text })
        }
      }
      if (userTexts.length === 1) break
    }
    // The prompt's user message comes from the App Server's turn/start; only the
    // steer, which the App Server does not record, is echoed by the driver.
    assert.deepEqual(userTexts, [{ turnId: 't1', text: 'also update the docs' }])

    let lines: Array<Record<string, unknown>> = []
    for (let i = 0; i < 100 && lines.length < 2; i++) {
      const raw = await readFile(stdinLog, 'utf8').catch(() => '')
      lines = raw.split('\n').filter(Boolean).map((line) => JSON.parse(line) as Record<string, unknown>)
      if (lines.length < 2) await new Promise((resolve) => setTimeout(resolve, 20))
    }
    assert.deepEqual(lines.map(({ type, message }) => ({ type, message })), [
      { type: 'prompt', message: 'fix the failing test' },
      { type: 'steer', message: 'also update the docs' },
    ])
    await driver.shutdown('test' as never)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

it('pi: a session process loads a generated extension registering its host MCP servers in Pi mcp.json shape', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'pi-rpc-mcp-'))
  try {
    const binary = path.join(dir, 'pi')
    // A stand-in Pi: copies the extension files it was given, then waits on stdin.
    await writeFile(
      binary,
      `#!/usr/bin/env node
const fs = require('node:fs')
const args = process.argv.slice(2)
const files = args.flatMap((arg, i) => (arg === '--extension' ? [args[i + 1]] : []))
fs.writeFileSync(${JSON.stringify(path.join(dir, 'seen.json'))}, JSON.stringify(files.map((file) => fs.readFileSync(file, 'utf8'))))
process.stdin.resume()
`
    )
    await chmod(binary, 0o755)
    const requests: unknown[] = []
    const driver = new PiRpcAgentDriver({
      binary,
      home: path.join(dir, 'home'),
      resolveSessionMcpServers: async (request) => {
        requests.push(request)
        return [
          { type: 'http', name: 'docs', url: 'http://127.0.0.1:9/mcp-servers/s1', headers: { Authorization: 'Bearer relay' } },
          { type: 'stdio', name: 'files', command: 'files-mcp', args: ['--ro'], env: { FILES_TOKEN: 'secret' } },
        ]
      },
    })
    await driver.initialize({} as never)
    await driver.startSession({
      sessionId: 's-mcp',
      generationFence: 'g1',
      workspaceRoot: dir,
      executionProfile: {
        profileVersion: EXECUTION_PROFILE_VERSION,
        driver: { driverId: 'pi', requiredContractVersion: DRIVER_CONTRACT_VERSION },
        workspaceRef: 'w1',
        approvalPolicy: { policyRef: 'ask' },
        toolGrants: [],
        mcpServerRefs: [],
        credentialRefs: [],
      },
      executionProfileDigest: 'digest',
    })
    let seen: string[] | null = null
    for (let i = 0; i < 100 && !seen; i++) {
      seen = JSON.parse((await readFile(path.join(dir, 'seen.json'), 'utf8').catch(() => 'null')) as string)
      if (!seen) await new Promise((resolve) => setTimeout(resolve, 20))
    }
    await driver.shutdown('test' as never)
    assert.deepEqual(requests, [{ harnessId: 'pi', workspaceRoot: dir }])
    assert.equal(seen?.length, 1)
    const expected = {
      docs: { type: 'http', url: 'http://127.0.0.1:9/mcp-servers/s1', headers: { Authorization: 'Bearer relay' } },
      files: { command: 'files-mcp', args: ['--ro'], env: { FILES_TOKEN: 'secret' } },
    }
    assert.ok(seen![0]!.includes(`const servers: Record<string, any> = ${JSON.stringify(expected)}`))
    assert.ok(seen![0]!.includes('pi.registerMcpServer(name, config)'))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
