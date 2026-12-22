import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { existsSync } from 'node:fs'
import { chmod, copyFile, mkdir, mkdtemp, readFile, realpath, rename, rm, stat, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'
import type { AgentThread } from '@noop-build/agent-runtime-contracts' with { 'resolution-mode': 'import' }
import { readAgentHooks } from '../core/agent-hooks'
import { writeFileAtomic } from '../core/bots/fs-utils'
import { AiMemoryServer } from '../core/ai-memory'
import { resolveNoopHome, type NoopHome } from '../core/noop-home'
import { projectIdForRoot } from '../core/project-id'
import { VaultStore } from '../core/vault'
import { DESKTOP_LOCAL_AGENT_IDS, desktopLocalAgentCatalogEntry } from '../shared/local-agents'
import { spawnSync, type ChildProcess } from 'node:child_process'
import { DaemonAiMemory } from './ai-memory-host'
import { AppServerClient } from './client'
import { startAppServerDaemon, type DaemonRuntimeHost, type StartRuntimeHost } from './daemon'
import type { AppServerRuntimeConfig } from './protocol'

/**
 * A headless daemon (no Desktop) running the real runtime host with a fake
 * `cursor-agent`: no model is called. The fake speaks Cursor's stream-json,
 * logs what its process got (env, plugin dirs, prompt), and runs `noop-orch`
 * from its own PATH the way an agent's shell tool would.
 */
const FAKE_CURSOR = `#!/usr/bin/env node
const { spawn } = require('node:child_process')
const fs = require('node:fs')
const argv = process.argv.slice(2)
const prompt = argv[argv.indexOf('-p') + 1] || ''
const pluginDirs = argv.flatMap((arg, i) => (argv[i - 1] === '--plugin-dir' ? [arg] : []))
const session = 'conv-' + Math.random().toString(36).slice(2)
const emit = (event) => fs.writeSync(1, JSON.stringify(event) + '\\n')
const log = (entry) => fs.appendFileSync(process.env.FAKE_CURSOR_LOG, JSON.stringify(entry) + '\\n')
const base = { handle: process.env.NOOP_ORCHESTRATION_HANDLE, path: process.env.PATH, pluginDirs, prompt }
emit({ type: 'system', subtype: 'init', session_id: session })
const command = prompt.includes('FIND-LOGIN')
  ? ['vault', 'search', '--query', 'example.test']
  : prompt.includes('helper finished')
    ? null
    : prompt.includes('HELPER-TASK')
      ? ['done', '--outcome', 'succeeded', '--report', 'helper finished']
      : prompt.includes('RECRUIT-ME')
        ? ['recruit', '--bot', 'Helper', '--task', 'HELPER-TASK: tidy the docs']
        : null
const finish = () => {
  emit({ type: 'assistant', message: { content: [{ type: 'text', text: 'ok' }] }, timestamp_ms: Date.now() })
  process.exit(0)
}
if (!command) {
  log(base)
  finish()
} else {
  const text = 'noop-orch ' + command.map((part) => JSON.stringify(part)).join(' ')
  emit({ type: 'tool_call', subtype: 'started', call_id: 'c1', tool_call: { shellToolCall: { args: { command: text } } } })
  const child = spawn('noop-orch', command, { env: { ...process.env, CURSOR_CONVERSATION_ID: session } })
  let stdout = ''
  let stderr = ''
  child.stdout.on('data', (chunk) => (stdout += chunk))
  child.stderr.on('data', (chunk) => (stderr += chunk))
  child.on('close', (status) => {
    log({ ...base, orch: { command: command[0], status, stdout, stderr } })
    emit({ type: 'tool_call', subtype: 'completed', call_id: 'c1', tool_call: { shellToolCall: { args: { command: text }, result: {} } } })
    finish()
  })
}
`

type FakeLogEntry = {
  handle: string
  path: string
  pluginDirs: string[]
  prompt: string
  orch?: { command: string; status: number; stdout: string; stderr: string }
}

async function withHome(fn: (home: NoopHome) => Promise<void>) {
  // Short root: the socket lives under homePath, and unix socket paths are limited to ~104 bytes on macOS.
  const root = await realpath(await mkdtemp(path.join(process.platform === 'win32' ? os.tmpdir() : '/tmp', 'noopt-')))
  const env = { ...process.env }
  try {
    delete process.env.NOOP_RTK
    delete process.env.NOOP_HEADROOM_PROFILE
    await fn(resolveNoopHome({ env: { NOOP_HOME: root }, homePath: root }))
  } finally {
    // The daemon adopts the configured environment as its own.
    for (const key of Object.keys(process.env)) if (!(key in env)) delete process.env[key]
    Object.assign(process.env, env)
    await rm(root, { recursive: true, force: true })
  }
}

const host = (overrides: Partial<AppServerRuntimeConfig['host']> = {}): AppServerRuntimeConfig['host'] => ({
  availableAgentIds: ['cursor'],
  codexDefaultAccountRef: null,
  claudeDefaultAccountRef: null,
  claudeModels: {},
  cliModels: {},
  defaultModelRefs: {},
  projects: [],
  productBffUrl: null,
  ...overrides,
})

async function fakeHarnesses(home: NoopHome) {
  const fakePi = path.join(home.root, 'fake-pi.mjs')
  const piBody = '#!/usr/bin/env node\nprocess.exit(0)\n'
  await writeFile(fakePi, piBody)
  await chmod(fakePi, 0o755)
  const fakeCursor = path.join(home.root, 'fake-cursor-agent')
  await writeFile(fakeCursor, FAKE_CURSOR)
  await chmod(fakeCursor, 0o755)
  const logFile = path.join(home.root, 'fake-cursor.log')
  await writeFile(logFile, '')
  const config: AppServerRuntimeConfig = {
    driver: {
      driverId: 'pi',
      binary: fakePi,
      binarySha256: createHash('sha256').update(piBody).digest('hex'),
      home: path.join(home.root, 'pi-home'),
    },
    additionalDrivers: [],
    universalDrivers: [{ driverId: 'cursor', binary: fakeCursor }],
    projects: [{ projectId: 'noop-cli', workspaceRoot: home.root }],
    environment: { ...(process.env as Record<string, string>), FAKE_CURSOR_LOG: logFile },
    aiMemoryEnabled: false,
    host: host(),
  }
  const entries = async () =>
    (await readFile(logFile, 'utf8'))
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line) as FakeLogEntry)
  return { config, entries }
}

async function waitFor<T>(what: string, check: () => Promise<T | undefined | null | false>, timeoutMs = 20_000): Promise<T> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const value = await check()
    if (value) return value
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  throw new Error(`Timed out waiting for ${what}.`)
}

async function initialize(client: AppServerClient) {
  await client.agentRequest('initialize', { protocolVersion: '1', clientInfo: { name: 'noop-exec', version: '0' } })
  client.notify('initialized', {})
}

test('a new Desktop chat gets Vault instructions and can look up a saved login without its credentials', async () => {
  await withHome(async home => {
    const { config, entries } = await fakeHarnesses(home)
    const vault = new VaultStore(home.config.root, {
      isEncryptionAvailable: () => true,
      encryptString: value => Buffer.from(value),
      decryptString: bytes => bytes.toString(),
    }, () => undefined)
    await vault.save({ kind: 'login', label: 'Work', hint: '', origin: 'example.test', username: 'private-user', secret: 'private-password' })
    const daemon = await startAppServerDaemon({ home })
    const desktop = await AppServerClient.connect(home.run.appServerSocket)
    const cli = await AppServerClient.connect(home.run.appServerSocket)
    try {
      desktop.onVaultRequest = request => vault.request(request, {
        confirm: async () => assert.fail('Search must not ask to unlock an item.'),
        prepareFill: () => assert.fail('Search must not fill a form.'),
      })
      await desktop.request('runtime/configure', { config })
      await initialize(cli)
      const { threadId } = await cli.agentRequest<{ threadId: string }>('thread/start', {
        harness: 'cursor', cwd: home.root, instructions: 'Keep existing instructions.', idempotencyKey: 'vault-chat',
      })
      await cli.agentRequest('turn/start', {
        threadId, idempotencyKey: 'vault-turn',
        input: { schemaVersion: '1', parts: [{ type: 'text', text: 'FIND-LOGIN' }] },
      })
      const result = await waitFor('Vault search', async () => (await entries())[0])
      assert.match(result.prompt, /Keep existing instructions\./)
      assert.match(result.prompt, /noop-orch vault search/)
      assert.match(result.prompt, /noop-orch vault suggest/)
      assert.match(result.prompt, /noop-orch vault need/)
      assert.match(result.prompt, /noop-orch vault request/)
      assert.match(result.prompt, /TOTP/)
      assert.match(result.prompt, /noop-orch vault passkey/)
      assert.match(result.prompt, /noop-orch vault browser/)
      assert.equal(result.orch?.status, 0, result.orch?.stderr)
      assert.match(result.orch!.stdout, /https:\/\/example.test/)
      assert.doesNotMatch(JSON.stringify(result), /private-user|private-password/)
    } finally {
      cli.close()
      desktop.close()
      await daemon.close('test')
    }
  })
})

test('CLI and ACP chats can approve Vault actions on save and share sign-in grants only within the same bot', async t => {
  await withHome(async home => {
    const { config } = await fakeHarnesses(home)
    const vault = new VaultStore(home.config.root, {
      isEncryptionAvailable: () => true,
      encryptString: value => Buffer.from(value),
      decryptString: bytes => bytes.toString(),
    }, () => 'test')
    const origin = 'https://example.test'
    const fetch = globalThis.fetch
    t.mock.method(globalThis, 'fetch', async (url: URL, init: RequestInit) => {
      if (url.href !== origin + '/reports') return fetch(url, init)
      assert.equal(new Headers(init.headers).get('Authorization'), 'Bearer private-api-key')
      return Response.json({ reports: 7 })
    })
    const [login] = await vault.save({
      kind: 'login', label: 'Work', hint: '', origin, username: 'private-user',
      secret: 'private-password', totp: 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ',
    })
    // Both protocols request the same sign-in and report the result to the chat.
    const binary = path.join(home.root, 'fake-vault-driver')
    await writeFile(binary, `#!/usr/bin/env node
const reply = prompt => {
  if (/private-user|private-password|GEZDGNBV|private-api-key/.test(prompt)) return 'Exposed credentials'
  if (prompt.includes('Noop Vault error')) return prompt.includes('noop_vault_') ? 'Unexpected retry' : 'Denied'
  if (prompt.includes('"submitted":true')) return 'Signed in'
  if (prompt.includes('"contact":{"email":"qa@example.test"}')) return 'Contact received'
  if (prompt.includes('"shown":true')) return 'Card ready'
  if (prompt.includes('"saved":true') && prompt.includes('"reports":7')) return 'Resumed with ' + prompt.match(/"saved":true,"id":"([^"]+)"/)?.[1]
  const name = prompt.match(/noop_vault_[a-f0-9]+/)?.[0]
  if (name && prompt.includes('NEED-LOGIN') && prompt.includes('noop-orch vault need --kind login')) return JSON.stringify({
    [name]: ['need', '--kind', 'login', '--label', 'Studio', '--origin', '${origin}']
  })
  if (name && prompt.includes('NEED-CONTACT') && prompt.includes('noop-orch vault need --kind contact')) return JSON.stringify({
    [name]: ['need', '--kind', 'contact', '--label', 'QA', '--fields', 'email']
  })
  if (name && prompt.includes('NEED-KEY') && prompt.includes('noop-orch vault need')) return JSON.stringify({
    [name]: ['need', '--kind', 'env', '--label', 'REPORTS_KEY', '--method', 'GET', '--path', '/reports']
  })
  if (name && prompt.includes('SAVE-CONTACT') && prompt.includes('noop-orch vault suggest')) return JSON.stringify({
    [name]: ['suggest', '--kind', 'contact', '--label', 'Editor', '--email', 'editor@example.test', '--name', 'Not supplied']
  })
  return name ? JSON.stringify({ [name]: ['fill', '--id', '${login.id}', '--origin', '${origin}'] }) : 'No tool'
}
if (process.argv.includes('--version')) console.log('1.0.112')
else if (process.argv.includes('--acp') || ['stdio', 'acp'].includes(process.argv.at(-1))) {
  const send = body => console.log(JSON.stringify({ jsonrpc: '2.0', ...body }))
  require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
    const { id, method, params } = JSON.parse(line)
    if (method === 'initialize') send({ id, result: { protocolVersion: 1, agentCapabilities: {} } })
    else if (method === 'session/new') send({ id, result: { sessionId: require('node:crypto').randomUUID() } })
    else if (method === 'session/prompt') {
      const text = reply(params.prompt.map(part => part.text).join(' '))
      const update = { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } }
      send({ method: 'session/update', params: { sessionId: params.sessionId, update } })
      send({ id, result: { stopReason: 'end_turn' } })
    }
  })
} else {
  const content = reply(process.argv.join(' '))
  console.log(process.argv.includes('stream-json') ? JSON.stringify({ type: 'message', role: 'assistant', content }) : content)
}
`, { mode: 0o755 })
    const drivers = DESKTOP_LOCAL_AGENT_IDS.filter(id => !['codex', 'claude', 'opencode', 'pi', 'cursor'].includes(id))
    config.universalDrivers = drivers.filter(id => id !== 'hermes').map(driverId => ({ driverId, binary }))
    config.additionalDrivers = [{
      driverId: 'hermes', binary, home: path.join(home.root, 'hermes'),
      binarySha256: createHash('sha256').update(await readFile(binary)).digest('hex'),
    }]
    config.environment.HERMES_HOME = path.join(home.root, 'fixture')
    config.host.availableAgentIds = drivers
    const daemon = await startAppServerDaemon({ home })
    const desktop = await AppServerClient.connect(home.run.appServerSocket)
    const cli = await AppServerClient.connect(home.run.appServerSocket)
    try {
      const approvals: string[] = []
      const callers: { id: string; caller: string }[] = []
      let fills = 0
      desktop.onVaultRequest = request => {
        if (request.action === 'suggest') {
          return vault.request(request, {
            confirm: async () => assert.fail('A suggestion must not ask to use an item.'),
            prepareFill: target => async (_, issue) => {
              assert.equal(target, origin)
              assert.equal(request.suggestion.kind, 'login')
              assert.match(await issue!(), /^\d{6}$/)
            },
          })
        }
        assert.equal(request.action, 'fill')
        callers.push({ id: request.agent.id, caller: request.caller })
        return vault.request(request, {
          confirm: async (message, detail) => {
            assert.match(detail, /all its chats, even if you switch harnesses/)
            approvals.push(message)
            return approvals.length <= 2 ? 'always' : 'deny'
          },
          prepareFill: () => async (_, issue) => {
            assert.match(await issue!(), /^\d{6}$/)
            fills++
          },
        })
      }
      await desktop.request('runtime/configure', { config })
      await initialize(cli)
      const create = (name: string) => cli.request('bot/create', { input: { name, charter: 'Review reports.', harness: 'gemini', createdBy: 'user' } })
      const run = async (botId: string, key: string, text = 'Sign in to the reports site.') => {
        const { threadId } = await cli.agentRequest<{ threadId: string }>('thread/start', { botId, idempotencyKey: key })
        await cli.agentRequest('turn/start', {
          threadId, idempotencyKey: key + '-turn',
          input: { schemaVersion: '1', parts: [{ type: 'text', text }] },
        })
        if (text.startsWith('NEED-')) {
          const card = await waitFor('the required Vault card', async () => vault.cards().find(c => c.threadId === threadId))
          assert.equal(card.waitForSave, true)
          assert.equal(card.agent.label, 'Reports (Bot)')
          const { thread } = await cli.agentRequest<{ thread: AgentThread }>('thread/read', { threadId })
          assert.equal(thread.turns?.data[0]?.status, 'inProgress')
          const base = { label: card.label, hint: '' }
          if (text === 'NEED-KEY') {
            assert.equal(card.api?.path, '/reports')
            await vault.save({ ...base, kind: 'env', origin, secret: 'private-api-key', apiApproval: 'once' }, card.id)
          } else if (text === 'NEED-CONTACT') {
            assert.deepEqual(card.contactFields, ['email'])
            await vault.save({ ...base, kind: 'contact', email: 'qa@example.test', contactApproval: 'once' }, card.id)
          } else {
            assert.equal(card.loginOrigin, origin)
            await vault.save({
              ...base, kind: 'login', origin, username: 'private-user', secret: 'private-password',
              totp: 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ', loginApproval: 'once', totpApproval: 'once',
            }, card.id)
          }
        }
        const turn = await waitFor('the Vault result', async () => {
          const read = await cli.agentRequest<{ thread: AgentThread }>('thread/read', { threadId })
          const last = read.thread.turns?.data.at(-1)
          return last && ['completed', 'failed'].includes(last.status) && last
        })
        assert.equal(turn.status, 'completed', JSON.stringify(turn))
        if (text.startsWith('NEED-')) assert.equal(turn.turnId, vault.cards().find(c => c.threadId === threadId)?.turnId)
        if (text.includes('SAVE-CONTACT')) {
          const card = vault.cards().find(c => c.threadId === threadId && c.turnId === turn.turnId)
          assert.equal(card?.status, 'pending')
          assert.equal(card.email, 'editor@example.test')
          assert.equal(card.name, '')
        }
        return turn.items.filter(item => item.type === 'agentMessage').map(item => item.text.trim())
      }
      const reports = await create('Reports')
      for (const harness of ['gemini' as const, ...drivers.filter(id => id !== 'gemini')]) {
        if (harness !== 'gemini') await cli.request('bot/update', { botId: reports.botId, patch: { harness } })
        assert.deepEqual(await run(reports.botId, 'suggest-' + harness, 'SAVE-CONTACT editor@example.test'), ['Card ready'], harness)
        const resumed = await run(reports.botId, 'need-' + harness, 'NEED-KEY')
        const saved = (await vault.list()).find(item => item.kind === 'env')!
        assert.deepEqual(resumed, ['Resumed with ' + saved.id], harness)
        await vault.remove(saved.id)
        assert.deepEqual(await run(reports.botId, 'contact-' + harness, 'NEED-CONTACT'), ['Contact received'], harness)
        assert.deepEqual(await run(reports.botId, 'login-' + harness, 'NEED-LOGIN'), ['Signed in'], harness)
        for (const item of await vault.list()) if (item.id !== login.id) await vault.remove(item.id)
        assert.deepEqual(await run(reports.botId, 'switch-' + harness), ['Signed in'], harness)
        assert.ok(callers.at(-1)!.caller.includes(desktopLocalAgentCatalogEntry(harness).name), harness)
        assert.equal(callers[0].id, callers.at(-1)!.id, harness)
        assert.equal(approvals.length, 2, harness)
      }
      assert.equal((await vault.list()).length, 1)
      assert.deepEqual(await run((await create('Other')).botId, 'other'), ['Denied'])
      assert.equal(approvals.length, 3)
      assert.equal(fills, drivers.length)
      assert.notEqual(callers[0].id, callers.at(-1)!.id)
      await vault.revoke(login.id, callers[0].id)
      assert.deepEqual(await run(reports.botId, 'revoked'), ['Denied'])
      assert.equal(approvals.length, 4)
      assert.equal(fills, drivers.length)
    } finally {
      cli.close()
      desktop.close()
      await daemon.close('test')
    }
  })
})

test('a headless bot recruits a teammate through noop-orch, gets its messages, and the team resumes after a daemon restart', async () => {
  await withHome(async (home) => {
    const { config, entries } = await fakeHarnesses(home)
    await writeFileAtomic(home.config.agentHooks, JSON.stringify([{ event: 'UserPromptSubmit', command: 'check-prompt' }]))
    config.agentHooks = await readAgentHooks(home.config.agentHooks)
    // No Desktop: the daemon configures itself (as `noop exec` triggers it).
    const start = () =>
      startAppServerDaemon({
        home,
        discoverRuntimeConfig: async () => config,
        userInputGraceMs: 0,
      })
    let daemon = await start()
    let client = await AppServerClient.connect(home.run.appServerSocket)
    await initialize(client)
    const lead = await client.request('bot/create', { input: { name: 'Lead', charter: 'Leads.', harness: 'cursor', createdBy: 'user' } })
    const helper = await client.request('bot/create', { input: { name: 'Helper', charter: 'Helps.', harness: 'cursor', createdBy: 'user' } })

    const { threadId: leaderThreadId } = await client.agentRequest<{ threadId: string }>('thread/start', {
      botId: lead.botId,
      idempotencyKey: 'lead-1',
    })
    // A bot's thread belongs to the bot's project however it starts (here: no projectId, no cwd).
    const leaderThread = (await client.agentRequest<{ thread: { projectId: string } }>('thread/read', { threadId: leaderThreadId })).thread
    const leadFolder = await realpath(path.join(home.root, 'bots', lead.botId, 'workspace'))
    assert.equal(leaderThread.projectId, projectIdForRoot(leadFolder))

    await client.agentRequest('turn/start', {
      threadId: leaderThreadId,
      input: { schemaVersion: '1', parts: [{ type: 'text', text: '$agentic-fast RECRUIT-ME a helper' }] },
      idempotencyKey: 'lead-turn-1',
    })

    // The leader's shell had noop-orch on PATH and its handle; recruit created the helper's thread.
    const recruited = await waitFor('the leader to recruit', async () =>
      (await entries()).find((entry) => entry.orch?.command === 'recruit')
    )
    const skill = await readFile(path.join(home.skills.root, 'agentic-fast', 'SKILL.md'), 'utf8')
    assert.ok(recruited.prompt.includes(skill.trim()))
    assert.equal(recruited.handle, `thread:${leaderThreadId}`)
    const binDir = recruited.path.split(path.delimiter)[0]!
    assert.ok((await stat(path.join(binDir, 'noop-orch'))).isFile())
    assert.equal(recruited.orch!.status, 0, recruited.orch!.stderr)
    assert.match(recruited.orch!.stdout, /state=ready/)
    // The recruit-bots skill rides along as a plugin dir.
    assert.ok(
      await stat(path.join(recruited.pluginDirs[0]!, 'skills', 'recruit-bots', 'SKILL.md')).then(() => true),
      'recruit-bots skill in the plugin dir'
    )
    const plugin = recruited.pluginDirs.find((dir) => dir.endsWith(path.join('hooks', 'cursor')))!
    const cursor = JSON.parse(await readFile(path.join(plugin, 'hooks/hooks.json'), 'utf8'))
    assert.equal(await readFile(path.join(plugin, 'skills/agentic-fast/SKILL.md'), 'utf8'), skill)
    assert.ok(cursor.hooks.sessionStart.length)
    assert.ok(cursor.hooks.postToolUse.some((entry: { matcher: string }) => new RegExp(entry.matcher).test('Shell')))
    assert.deepEqual(cursor.hooks.beforeSubmitPrompt, [{ type: 'command', command: 'check-prompt' }])
    assert.equal(cursor.hooks.preToolUse[0].matcher, 'Shell')

    const snapshot = await client.request('orchestration/snapshot', {})
    const member = snapshot.parties.find((party) => party.role === 'member')!
    assert.equal(member.botId, helper.botId)
    assert.ok(member.threadId)
    assert.equal((await client.request('bot/list', {})).threadBots[member.threadId!], helper.botId)

    // The helper ran its assignment and reported done; the message reached the leader as its next turn.
    const helperDone = await waitFor('the helper to report done', async () =>
      (await entries()).find((entry) => entry.orch?.command === 'done')
    )
    assert.equal(helperDone.handle, `thread:${member.threadId}`)
    assert.equal(helperDone.orch!.status, 0, helperDone.orch!.stderr)
    await waitFor('team messages to reach the leader', async () =>
      (await entries()).find((entry) => entry.handle === `thread:${leaderThreadId}` && entry.prompt.includes('helper finished'))
    )

    // The daemon restarts (crash, `daemon stop`): the team is still there and still works.
    await waitFor('the leader to settle', async () => {
      const thread = (await client.agentRequest<{ thread: { status: { state: string } } }>('thread/read', { threadId: leaderThreadId })).thread
      return thread.status.state !== 'active'
    })
    client.close()
    await daemon.close('test-restart')
    daemon = await start()
    client = await AppServerClient.connect(home.run.appServerSocket)
    await initialize(client)
    const after = await client.request('orchestration/snapshot', {})
    assert.equal(after.teams.length, 1)
    await client.request('orchestration/post-to-team', {
      teamId: after.teams[0]!.teamId,
      body: 'HELPER-TASK: one more pass',
      mentions: ['Helper'],
    })
    await waitFor('the helper to report done again', async () =>
      (await entries()).filter((entry) => entry.orch?.command === 'done' && entry.orch.status === 0).length === 2
    )
    await waitFor('the second message to reach the leader', async () =>
      (await entries()).filter((entry) => entry.handle === `thread:${leaderThreadId}` && entry.prompt.includes('helper finished')).length === 2
    )
    client.close()
    await daemon.close('test')
  })
})

test('profile hooks and memory can be turned off independently of the built-in Cursor hooks', async () => {
  await withHome(async (home) => {
    // A stub ai-memory: `install-skills` makes a skill, `install-hooks` writes its file, the rest succeed.
    const stub = path.join(home.root, 'stub-ai-memory')
    await writeFile(
      stub,
      `#!/bin/sh
case "$1" in
  install-skills) mkdir -p .agents/skills/memory && echo skill > .agents/skills/memory/SKILL.md ;;
  install-hooks) for a in "$@"; do if [ "$prev" = "--config-file" ]; then echo plugin > "$a"; fi; prev="$a"; done ;;
esac
exit 0
`
    )
    await chmod(stub, 0o755)
    const configs: AppServerRuntimeConfig[] = []
    const startRuntimeHost: StartRuntimeHost = async ({ config }) => {
      configs.push(config)
      const fake: DaemonRuntimeHost = {
        createInProcessClient: () => ({
          request: async ({ id }) => ({ jsonrpc: '2.0', id, result: { threads: [] } }) as never,
          async notify() {},
          async waitForEvents() {},
          async close() {},
        }),
        async shutdown() {},
      }
      return fake
    }
    const daemon = await startAppServerDaemon({
      home,
      startRuntimeHost,
      // A server already answers: the daemon uses it and spawns none.
      aiMemory: { binary: async () => stub, server: new AiMemoryServer({ health: async () => true }) },
    })
    const client = await AppServerClient.connect(home.run.appServerSocket)
    const warnings: Array<string | null> = []
    client.on('ai-memory/changed', ({ warning }) => warnings.push(warning))
    const base: AppServerRuntimeConfig = {
      driver: {
        driverId: 'claude',
        binary: '/bin/false',
        binarySha256: '0'.repeat(64),
        home: path.join(home.root, 'claude'),
        overlay: {
          settings: { hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'check-shell' }] }] } },
        },
      },
      additionalDrivers: [
        {
          driverId: 'codex',
          binary: '/bin/false',
          binarySha256: '0'.repeat(64),
          home: path.join(home.root, 'codex'),
          accounts: [{ accountRef: 'acct-local-codex', home: path.join(home.root, 'codex-acct'), quotaFile: path.join(home.root, 'q.json'), kind: 'chatgpt' }],
        },
      ],
      universalDrivers: ['cursor', 'copilot', 'aider'].map((driverId) => ({ driverId, binary: '/bin/false' })),
      projects: [],
      environment: { ...(process.env as Record<string, string>) },
      aiMemoryEnabled: true,
      agentHooks: [{ event: 'PreToolUse', command: 'check-tools' }, { event: 'PreToolUse', command: 'audit-tools' }],
      host: host(),
    }
    assert.equal((await client.request('runtime/configure', { config: base })).state, 'running')
    const [on] = configs
    assert.equal(on!.driver.driverId === 'claude' && on!.driver.overlay?.plugins?.[0], path.join(home.aiMemorySkills, '.claude'))
    const settings = on!.driver.driverId === 'claude' && on!.driver.overlay?.settings
    assert.match(JSON.stringify(settings), /check-shell.*pre-tool-use.*check-tools.*audit-tools/)
    const codex = on!.additionalDrivers[0]!
    assert.ok(codex.driverId === 'codex')
    const preTool = codex.configOverrides!.filter((entry) => entry.startsWith('hooks.PreToolUse='))
    assert.equal(preTool.length, 1)
    assert.match(preTool[0]!, /pre-tool-use.*check-tools.*audit-tools/)
    assert.equal(on!.universalDrivers[0]!.environment?.NOOP_AI_MEMORY_CURSOR_PLUGIN, home.aiMemoryCursorPlugin)
    assert.ok((await stat(path.join(home.aiMemoryCursorPlugin, 'hooks', 'hooks.json'))).isFile())
    assert.ok(on!.universalDrivers[0]!.hookPluginDir)
    const copilot = JSON.parse(await readFile(path.join(on!.universalDrivers[1]!.hookPluginDir!, 'hooks.json'), 'utf8'))
    assert.deepEqual(copilot.hooks.PreToolUse.map((entry: { command: string }) => entry.command), ['check-tools', 'audit-tools'])
    assert.deepEqual(on!.universalDrivers[2], base.universalDrivers[2])
    await waitFor('a memory warning', async () => warnings.length > 0)

    // Memory and user hooks can be disabled independently of Cursor's built-ins.
    await client.request('runtime/configure', { config: { ...base, aiMemoryEnabled: false } })
    const off = configs[1]!
    assert.ok(off.driver.driverId === 'claude')
    assert.equal(off.driver.overlay?.plugins, undefined)
    assert.match(JSON.stringify(off.driver.overlay?.settings), /check-shell.*check-tools.*audit-tools/)
    assert.doesNotMatch(JSON.stringify(off.driver.overlay), /ai-memory/)
    assert.equal(off.universalDrivers[0]!.environment, undefined)
    assert.ok(off.universalDrivers[0]!.hookPluginDir)
    await client.request('runtime/configure', { config: { ...base, aiMemoryEnabled: false, agentHooks: [] } })
    assert.deepEqual(configs[2]!.driver, base.driver)
    assert.ok(configs[2]!.universalDrivers[0]!.hookPluginDir)
    assert.deepEqual(configs[2]!.universalDrivers.slice(1), base.universalDrivers.slice(1))
    client.close()
    await daemon.close('test')
  })
})

test('Cursor bots get command summaries and post-edit type feedback without Settings, memory or global CLIs', async () => {
  await withHome(async (home) => {
    const { config } = await fakeHarnesses(home)
    const launch = await new DaemonAiMemory({ home, onWarning: () => {} }).apply(config)
    const dir = launch.universalDrivers[0]!.hookPluginDir!
    const { hooks } = JSON.parse(await readFile(path.join(dir, 'hooks/hooks.json'), 'utf8'))
    const cwd = home.root
    const env = { PATH: [cwd, path.dirname(process.execPath), '/usr/bin', '/bin'].join(path.delimiter) }
    const run = (event: string, tool: string, input: object) => {
      const result = spawnSync(hooks[event][0].command, {
        cwd: dir, shell: true, encoding: 'utf8',
        env: {
          ...env,
          NODE_OPTIONS: `--require="${require.resolve('agentic-node/register')}"`,
          AGENTIC_NODE_STDOUT: 'compact',
          AGENTIC_NODE_MAX_LINE_CHARS: '60',
        },
        input: JSON.stringify({
          hook_event_name: event, tool_name: tool, tool_input: input, workspace_roots: [cwd], session_id: 'cursor',
        }),
      })
      assert.equal(result.status, 0, result.stderr)
      return JSON.parse(result.stdout)
    }
    await mkdir(path.join(cwd, 'node_modules'))
    await symlink(path.dirname(require.resolve('typescript/package.json')), path.join(cwd, 'node_modules/typescript'), 'dir')
    await symlink(require.resolve('typescript/bin/tsc'), path.join(cwd, 'tsc'))
    await writeFile(path.join(cwd, 'tsconfig.json'), '{"compilerOptions":{"skipLibCheck":true}}')
    const file = path.join(cwd, 'api.ts')
    await writeFile(file, 'const id = 1; const user: string = id\n')
    const fast = run('preToolUse', 'Shell', { command: 'agentic-fast --version' }).updated_input.command
    const cli = spawnSync(fast, { cwd, env, shell: true, encoding: 'utf8' })
    assert.equal(cli.status, 0, cli.stderr)
    assert.match(cli.stdout, /^\d+\.\d+\.\d+/)
    const rewritten = run('preToolUse', 'Shell', { command: 'tsc --noEmit' }).updated_input.command
    assert.match(rewritten, /agentic-node cursor-output tsc --noEmit/)
    const check = spawnSync(rewritten, { cwd, env, shell: true, encoding: 'utf8' })
    assert.equal(check.status, 2, check.stderr)
    assert.match(check.stdout, /TS2322/)
    const edit = () => run('postToolUse', 'Edit', { file_path: file })
    assert.match(edit().additional_context, /^\[agentic-ts\] api.ts\n[\s\S]*TS2322/)
    await writeFile(file, "const id = 'ok'; const user: string = id\n")
    assert.match(edit().additional_context, /Resolved: 1[\s\S]*id: 1 → "ok"/)
    assert.deepEqual(edit(), {})
  })
})

test('Cursor rechecks a direct write at completion even after Fast already flagged the same file', async () => {
  await withHome(async (home) => {
    const { config } = await fakeHarnesses(home)
    const launch = await new DaemonAiMemory({ home, onWarning: () => {} }).apply(config)
    const dir = launch.universalDrivers[0]!.hookPluginDir!
    const { hooks } = JSON.parse(await readFile(path.join(dir, 'hooks/hooks.json'), 'utf8'))
    const root = await realpath(home.root)
    const invoke = (event: string, status = 'completed') => {
      const handler = hooks[event].find((h: { command: string }) => h.command.endsWith(' fast'))
      const result = spawnSync(handler.command, {
        env: { PATH: '/usr/bin:/bin', XDG_CACHE_HOME: path.join(root, 'cache') },
        cwd: dir, shell: true, encoding: 'utf8',
        input: JSON.stringify({ hook_event_name: event, status, workspace_roots: [root], tool_name: 'Write', session_id: 'test' }),
      })
      assert.equal(result.status, 0, result.stderr)
      return JSON.parse(result.stdout)
    }
    await mkdir(path.join(root, 'data'))
    await mkdir(path.join(root, 'output'))
    await writeFile(path.join(root, 'data/units.csv'), 'id,final_rent_eur,allocation\na,20,shared\nb,10,shared')
    await writeFile(path.join(root, 'data/receipts.csv'), 'id,amount_eur,method\na,20,card\nb,10,bank')
    await writeFile(path.join(root, 'data/policy.json'), '{"profit_rule":"Billed revenue less posted expenses."}')
    await writeFile(path.join(root, 'data/heat.txt'), 'Posted expense 5.01.')
    const file = path.join(root, 'output/private.json')
    const report = { profit_eur: 30, units: [{ id: 'a', balance_eur: 2.51 }, { id: 'b', balance_eur: 2.51 }] }
    await writeFile(file, JSON.stringify(report))
    assert.match(invoke('postToolUse').additional_context, /expected 30\.01 EUR/)
    assert.deepEqual(invoke('postToolUse'), {})
    assert.deepEqual(invoke('stop', 'aborted'), {})
    assert.equal(hooks.stop[0].loop_limit, 2)
    const followup = invoke('stop').followup_message
    assert.match(followup, /expected 30\.01 EUR/)
    assert.doesNotMatch(followup, /private\.json|policy\.json/)
    assert.equal(await readFile(file, 'utf8'), JSON.stringify(report))
    await writeFile(file, JSON.stringify({ ...report, profit_eur: 30.01 }))
    assert.deepEqual(invoke('stop'), {})
  })
})

test('Cursor rejects unknown Headroom profiles instead of running an unintended arm', async () => {
  await withHome(async (home) => {
    const { config } = await fakeHarnesses(home)
    config.environment.NOOP_HEADROOM_PROFILE = 'unknown'
    await assert.rejects(new DaemonAiMemory({ home, onWarning: () => {} }).apply(config), /NOOP_HEADROOM_PROFILE/)
  })
})

test('Cursor Headroom profiles filter only final stdout and keep the original readable', {
  skip: !existsSync(path.join(os.homedir(), '.cache/noop/headroom/0.46.0/bin/python3')) && 'Run scripts/prepare-headroom.sh',
}, async () => {
  await withHome(async (home) => {
    const { config } = await fakeHarnesses(home)
    const layer = new DaemonAiMemory({ home, onWarning: () => {} })
    const raw = await mkdtemp(path.join(home.root, "Noop's raw output "))
    for (const profile of ['coding', 'general', 'balanced', 'off']) {
      config.environment.NOOP_HEADROOM_PROFILE = profile
      const launch = await layer.apply(config)
      const cursor = launch.universalDrivers[0]!
      const dir = cursor.hookPluginDir!
      const { hooks } = JSON.parse(await readFile(path.join(dir, 'hooks/hooks.json'), 'utf8'))
      const env = { PATH: '/usr/bin:/bin', ...cursor.environment, ...(profile === 'off' ? {} : { NOOP_HEADROOM_DIR: raw }) }
      const run = (command: string) => {
        const reply = spawnSync(hooks.preToolUse[0].command, {
          env, cwd: dir, shell: true, encoding: 'utf8',
          input: JSON.stringify({ hook_event_name: 'preToolUse', tool_name: 'Shell', tool_input: { command } }),
        })
        assert.equal(reply.status, 0, reply.stderr)
        const updated = JSON.parse(reply.stdout).updated_input?.command ?? command
        return spawnSync(updated, { env, cwd: home.root, shell: true, encoding: 'utf8' })
      }
      const log = run(`awk 'BEGIN {for (i=0;i<3000;i++) print "INFO step", i, "ok"; print "FATAL disk full"}' | tee original`)
      assert.equal(log.status, 0, log.stderr)
      const original = await readFile(path.join(home.root, 'original'), 'utf8')
      assert.equal(original.trim().split('\n').length, 3001)
      if (profile === 'off') {
        assert.equal(cursor.environment?.NOOP_HEADROOM_PYTHON, undefined)
        assert.equal(log.stdout, original)
        continue
      }
      assert.equal(cursor.environment?.NOOP_HEADROOM_PROFILE, profile)
      assert.ok(log.stdout.length < original.length)
      assert.match(log.stdout, /FATAL disk full/)
      const read = /^\[Full stdout including CCR: (cat .+)\]/.exec(log.stdout)
      assert.ok(read)
      assert.equal(run(read[1]!).stdout, original)
      const failure = run('cat original; echo failed >&2; exit 23')
      assert.equal(failure.status, 23)
      assert.equal(failure.stdout, original)
      assert.equal(failure.stderr, 'failed\n')
    }
  })
})

test('NOOP_RTK enables shell rewrites for the current runtime without replacing Cursor summaries', async () => {
  await withHome(async (home) => {
    const { config } = await fakeHarnesses(home)
    const layer = new DaemonAiMemory({ home, onWarning: () => {} })
    const bin = path.join(home.root, "Noop's tools")
    await mkdir(bin)
    await writeFile(path.join(bin, 'rtk'), `#!${process.execPath}
const args = process.argv.slice(2).join(' ')
if (args === 'hook cursor') {
  const { tool_input } = JSON.parse(require('node:fs').readFileSync(0, 'utf8'))
  const command = tool_input.command.replace(/\\b(git status|ls|find|tsc)\\b/g, 'rtk $&')
  console.log(JSON.stringify({ permission: 'ask', updated_input: { command } }))
} else {
  console.log('compact ' + args)
}
`, { mode: 0o755 })
    config.environment.PATH = bin
    const hook = async (command: string) => {
      const launch = await layer.apply(config)
      const dir = launch.universalDrivers[0]!.hookPluginDir!
      const { hooks } = JSON.parse(await readFile(path.join(dir, 'hooks/hooks.json'), 'utf8'))
      const result = spawnSync(hooks.preToolUse[0].command, {
        cwd: home.root, shell: true, encoding: 'utf8', env: { PATH: '/usr/bin:/bin' },
        input: JSON.stringify({
          hook_event_name: 'preToolUse', tool_name: 'Shell', tool_input: { command },
          cwd: '', workspace_roots: [home.root],
        }),
      })
      assert.equal(result.status, 0, result.stderr)
      return JSON.parse(result.stdout)
    }
    const shell = async (command: string) => (await hook(command)).updated_input?.command
    assert.equal(await shell('git status'), undefined)
    config.environment.NOOP_RTK = '1'
    const result = spawnSync(await shell('git status'), { shell: true, encoding: 'utf8', env: { PATH: '/usr/bin:/bin' } })
    assert.equal(result.stdout.trim(), 'compact git status')
    assert.match(await shell('tsc --noEmit'), /agentic-node cursor-output tsc --noEmit/)
    const mixed = await hook('ls -la 2>/dev/null; agentic-fast --version && find . | head -1')
    assert.equal(mixed.permission, 'ask')
    const run = spawnSync(mixed.updated_input.command, { cwd: home.root, shell: true, encoding: 'utf8', env: { PATH: '/usr/bin:/bin' } })
    assert.equal(run.status, 0, run.stderr)
    assert.match(run.stdout, /^compact ls -la\n\d+\.\d+\.\d+\n\.\n$/)
    const preview = "agentic-preview 'file; ls' | head -1"
    assert.ok((await shell(preview + ' || git status')).endsWith(preview + ' || rtk git status'))
    assert.ok((await shell('tsc --noEmit; ls')).endsWith('agentic-node cursor-output tsc --noEmit; rtk ls'))
    assert.deepEqual(await hook('find . | head -1'), { permission: 'ask' })
    assert.equal(await shell('ls > inventory'), undefined)
    config.environment.NOOP_RTK = '0'
    assert.equal(await shell('git status'), undefined)
  })
})

test('Pi and OpenCode run commands in the session folder and honor a PreToolUse veto', async () => {
  await withHome(async (home) => {
    const { config } = await fakeHarnesses(home)
    config.additionalDrivers.push({ ...config.driver, driverId: 'opencode' })
    config.agentHooks = [
      { event: 'PreToolUse', command: 'echo "review required" >&2; exit 2' },
      { event: 'PostToolUse', command: 'cat >> events.jsonl' },
      { event: 'SessionEnd', command: 'record-end' },
    ]
    const launch = await new DaemonAiMemory({ home, onWarning: () => {} }).apply(config)
    assert.ok(launch.driver.driverId === 'pi')
    const pi = await import(pathToFileURL(launch.driver.overlay!.extensions![0]!).href)
    const handlers: Record<string, Function> = {}
    pi.default({ on: (event: string, handler: Function) => { handlers[event] = handler } })
    const ctx = { cwd: home.root, sessionManager: { getSessionId: () => 'pi' } }
    assert.deepEqual(await handlers.tool_call({}, ctx), { block: true, reason: 'review required' })
    await handlers.tool_result({ toolName: 'read', input: { path: 'README.md' } }, ctx)
    const driver = launch.additionalDrivers[0]!
    assert.ok(driver.driverId === 'opencode')
    const plugin = await import((driver.configOverlay!.plugin as string[])[0]!)
    const oc = await plugin.default({ directory: home.root })
    const input = { sessionID: 'opencode', tool: 'read', args: { path: 'README.md' } }
    await assert.rejects(oc['tool.execute.before'](input, {}), /review required/)
    await oc['tool.execute.after'](input, {})
    const events = (await readFile(path.join(home.root, 'events.jsonl'), 'utf8')).trim().split('\n').map(line => JSON.parse(line))
    assert.deepEqual(events, ['pi', 'opencode'].map((session_id) => ({
      hook_event_name: 'PostToolUse', cwd: home.root, session_id, tool_name: 'read', tool_input: { path: 'README.md' },
    })))
    config.agentHooks = [{ event: 'SessionEnd', command: 'record-end' }]
    const endOnly = await new DaemonAiMemory({ home, onWarning: () => {} }).apply(config)
    assert.deepEqual(endOnly.additionalDrivers[0], config.additionalDrivers[0])
  })
})

test('a rebuilt dev binary replaces the ai-memory server the daemon already runs', async () => {
  await withHome(async (home) => {
    const bin = path.join(home.root, 'stub-ai-memory-bin')
    await writeFile(
      bin,
      `#!/bin/sh
case "$1" in
  install-skills) mkdir -p .agents/skills/memory && echo skill > .agents/skills/memory/SKILL.md ;;
  install-hooks) for a in "$@"; do if [ "$prev" = "--config-file" ]; then echo plugin > "$a"; fi; prev="$a"; done ;;
esac
exit 0
`
    )
    await chmod(bin, 0o755)
    const children: Array<EventEmitter & { killed: string[] }> = []
    let up = false
    const server = new AiMemoryServer({
      spawn: () => {
        const child = Object.assign(new EventEmitter(), {
          killed: [] as string[],
          kill(signal: string) {
            child.killed.push(signal)
            up = false
            setImmediate(() => child.emit('exit', null, signal))
            return true
          },
        })
        children.push(child)
        up = true
        return child as unknown as ChildProcess
      },
      health: async () => up,
    })
    const memory = new DaemonAiMemory({ home, onWarning: () => undefined, binary: async () => bin, server })

    await memory.start(null)
    await memory.start(null)
    assert.equal(children.length, 1, 'the same install keeps its server')

    // installAiMemoryDevBuild replaces the binary by a rename.
    await copyFile(bin, `${bin}.tmp`)
    await rename(`${bin}.tmp`, bin)
    await memory.start(null)
    assert.equal(children.length, 2)
    assert.deepEqual(children[0]!.killed, ['SIGTERM'])
    assert.equal(server.running, true)
    await server.stop()
  })
})
