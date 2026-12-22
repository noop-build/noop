import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { promisify } from 'node:util'
import { DesktopBotService } from './bots'
import { DesktopOrchestrationCoordinator } from './orchestration-coordinator'
import {
  CallNonceRegistry,
  classifyNoopOrchCommand,
  commandInvokesNoopOrch,
  noopOrchInvocations,
} from './orchestration-guard'

const run = promisify(execFile)

type GuardThread = {
  busy: boolean
  driverId: string | null
  nativeSessionId?: string | null
  activeTurnId?: string | null
  inFlightCommands?: Array<{ itemId: string; command: string }>
}

const NATIVE_ENV_KEYS = [
  'CODEX_THREAD_ID',
  'CODEX_TOOL_CALL_ID',
  'CODEX_SESSION_ID',
  'NOOP_ORCH_CALL',
  'CURSOR_CONVERSATION_ID',
  'CURSOR_REQUEST_ID',
  'PI_SESSION_ID',
  'OPENCODE_SESSION_ID',
]

async function createGuardHarness(threads: Record<string, GuardThread>, options: { cursorStrictGuard?: boolean } = {}) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'noop-orch-guard-'))
  const map = new Map(Object.entries(threads))
  const coordinator = new DesktopOrchestrationCoordinator({
    stateDirectory: dir,
    onChange: () => undefined,
    userInputGraceMs: 0,
    mainAgentProofWaitMs: 150,
    cursorStrictGuard: options.cursorStrictGuard ?? false,
  })
  coordinator.setHooks({
    vault: async request => request.action === 'search' ? { action: request.action }
      : { agent: request.agent, waiting: request.action === 'suggest' && request.suggestion.waitForSave },
    async launchWorkerSession() {
      return { threadId: `worker-${map.size}` }
    },
    async sendToThread() {},
    async interruptThread() {},
    async watchThread() {},
    async readThread(threadId) {
      const thread = map.get(threadId)
      if (!thread) throw new Error(`no thread ${threadId}`)
      return { projectId: 'project-1', lastAssistantText: '', ...thread }
    },
    async ensureBotProject(botId) {
      return `bot-project-${botId}`
    },
    availableAgentIds: () => ['codex', 'claude'],
  })
  await coordinator.initialize()
  const bridge = coordinator.bridgeConfig()
  const baseEnv = (handle: string | null, extra: Record<string, string>) => {
    const env: NodeJS.ProcessEnv = { ...process.env }
    for (const key of NATIVE_ENV_KEYS) delete env[key]
    env.NOOP_ORCHESTRATION_URL = bridge.url
    env.NOOP_ORCHESTRATION_TOKEN = bridge.token
    env.PATH = `${bridge.binDir}${path.delimiter}${process.env.PATH ?? ''}`
    if (handle) env.NOOP_ORCHESTRATION_HANDLE = handle
    else delete env.NOOP_ORCHESTRATION_HANDLE
    return { ...env, ...extra }
  }
  const shim = path.join(bridge.binDir, 'noop-orch')
  return {
    dir,
    coordinator,
    threads: map,
    bridge,
    /** The real shim, as an agent shell command would run it. */
    async cli(handle: string | null, extra: Record<string, string>, ...args: string[]) {
      return await run(process.execPath, [shim, ...args], { env: baseEnv(handle, extra), cwd: dir })
    },
    async cliError(handle: string | null, extra: Record<string, string>, ...args: string[]) {
      try {
        await run(process.execPath, [shim, ...args], { env: baseEnv(handle, extra), cwd: dir })
      } catch (error) {
        return String((error as { stderr?: string }).stderr ?? error)
      }
      throw new Error(`noop-orch ${args.join(' ')} unexpectedly succeeded`)
    },
    /** A shell command line (e.g. one a hook rewrote), run with `sh -c` and noop-orch on PATH. */
    async sh(handle: string | null, extra: Record<string, string>, command: string) {
      return await run('/bin/sh', ['-c', command], { env: baseEnv(handle, extra), cwd: dir })
    },
    /** `noop-orch __hook cursor-pre-tool-use` with a Cursor payload on stdin. */
    async cursorHook(handle: string | null, payload: unknown, extra: Record<string, string> = {}) {
      return await new Promise<Record<string, unknown>>((resolve, reject) => {
        const child = execFile(
          process.execPath,
          [shim, '__hook', 'cursor-pre-tool-use'],
          { env: baseEnv(handle, extra), cwd: dir },
          (error, stdout) => {
            if (error) reject(error)
            else resolve(JSON.parse(stdout) as Record<string, unknown>)
          }
        )
        child.stdin?.end(JSON.stringify(payload))
      })
    },
    /** The Cursor driver's report of a turn's system/init session_id. */
    async reportTurnSession(handle: string, turnId: string, nativeSessionId: string) {
      const res = await fetch(`${bridge.url}/driver/turn-session`, {
        method: 'POST',
        headers: { authorization: `Bearer ${bridge.token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ handle, turnId, nativeSessionId }),
      })
      assert.equal(res.status, 200)
    },
    async dispose() {
      await coordinator.dispose()
      await rm(dir, { recursive: true, force: true })
    },
  }
}

function captureWarnings() {
  const lines: string[] = []
  const original = console.warn
  console.warn = (...args: unknown[]) => {
    lines.push(args.map(String).join(' '))
  }
  return { lines, restore: () => (console.warn = original) }
}

const SUBAGENT = /noop-orch: subagents cannot lead — (\S+) must be run by the main agent of this chat \(detected: /

test('noop-orch command detection and read-only/mutating classification', () => {
  assert.equal(commandInvokesNoopOrch('noop-orch send --to team --body x'), true)
  assert.equal(commandInvokesNoopOrch('/a/b/orchestration-bin/noop-orch inbox'), true)
  assert.equal(commandInvokesNoopOrch('cd x && FOO=1 noop-orch recruit --agent codex --task y'), true)
  assert.equal(commandInvokesNoopOrch('echo $(noop-orch whoami)'), true)
  assert.equal(commandInvokesNoopOrch('cat recruit-bots/SKILL.md'), false)
  assert.equal(commandInvokesNoopOrch('git status'), false)

  assert.deepEqual(noopOrchInvocations('cd repo && noop-orch recruit --task "a b; c" | tee x; noop-orch team'), [
    ['recruit', '--task', 'a b; c'],
    ['team'],
  ])
  assert.deepEqual(noopOrchInvocations("env A=1 /bin/noop-orch send --body 'x && y'"), [['send', '--body', 'x && y']])
  assert.deepEqual(noopOrchInvocations('bash -c "noop-orch recruit --task go"'), [['recruit', '--task', 'go']])

  assert.deepEqual(classifyNoopOrchCommand('git status'), { invokes: false, mutating: [] })
  assert.deepEqual(classifyNoopOrchCommand('noop-orch team && noop-orch inbox --team'), { invokes: true, mutating: [] })
  assert.deepEqual(classifyNoopOrchCommand('noop-orch memory list && noop-orch bots'), { invokes: true, mutating: [] })
  assert.deepEqual(classifyNoopOrchCommand('noop-orch schedule list && noop-orch usage claude'), { invokes: true, mutating: [] })
  assert.deepEqual(classifyNoopOrchCommand('noop-orch schedule add --daily 09:00 --body review && noop-orch schedule remove --id a'), {
    invokes: true,
    mutating: ['schedule', 'schedule'],
  })
  assert.deepEqual(classifyNoopOrchCommand('noop-orch recruit --help'), { invokes: true, mutating: [] })
  // --question is a boolean flag: the next word is a new argument, not its value.
  assert.deepEqual(classifyNoopOrchCommand('noop-orch send --question --to leader --body x'), { invokes: true, mutating: ['send'] })
  assert.deepEqual(classifyNoopOrchCommand('noop-orch done --outcome succeeded --report r && noop-orch stop --all'), {
    invokes: true,
    mutating: ['done', 'stop'],
  })
  // Names noop-orch but cannot be read: one mutating call (fail closed).
  assert.deepEqual(classifyNoopOrchCommand('"$BIN"/noop-orch\\'), { invokes: true, mutating: ['noop-orch'] })
})

test('call nonces are one-time, expire, and only count for their own thread', () => {
  let now = 1_000
  const registry = new CallNonceRegistry(() => now)
  const grant = { threadId: 'a', harness: 'claude' as const, turnId: 't1', nativeSessionId: 's', toolUseId: 'u' }
  const accept = (threadId: string) => (g: { threadId: string }) => (g.threadId === threadId ? null : 'other chat')
  const nonce = registry.mint(grant)
  assert.ok(nonce.length >= 32)
  assert.equal(registry.consume(nonce, accept('b')), 'other chat')
  assert.equal(registry.consume(nonce, accept('a')), null)
  assert.match(registry.consume(nonce, accept('a')) ?? '', /unknown or already used/)
  const twice = registry.mint({ ...grant, uses: 2 })
  assert.equal(registry.consume(twice, accept('a')), null)
  assert.equal(registry.consume(twice, accept('a')), null)
  assert.match(registry.consume(twice, accept('a')) ?? '', /already used/)
  const late = registry.mint(grant)
  now += 120_001
  assert.match(registry.consume(late, accept('a')) ?? '', /expired/)
  assert.match(registry.consume(undefined, accept('a')) ?? '', /no NOOP_ORCH_CALL/)
})

test('no handle: only help and Vault search are allowed, including with a forged --from', async () => {
  const h = await createGuardHarness({ lead: { busy: true, driverId: 'codex', nativeSessionId: 'cx-lead' } })
  try {
    assert.match((await h.cli(null, {}, 'help')).stdout, /noop-orch/)
    assert.match((await h.cli(null, {}, 'vault', 'search', '--query', 'example.test')).stdout, /action=search/)
    for (const args of [
      ['skills', 'get', 'orchestration'], ['team'], ['whoami'], ['inbox'], ['stop', '--all', '--from', 'thread:lead'],
      ['vault', 'contact', '--id', 'x', '--fields', 'email'],
      ['vault', 'suggest', '--kind', 'contact'],
      ['vault', 'need', '--kind', 'env'],
      ['vault', 'fill', '--id', 'x', '--origin', 'https://example.test', '--from', 'thread:lead'],
      ['vault', 'passkey', '--id', 'x'],
      ['vault', 'request', '--id', 'x', '--method', 'GET', '--path', '/v1/models'],
    ]) {
      assert.match(await h.cliError(null, {}, ...args), /NOOP_ORCHESTRATION_HANDLE is not set/)
    }
    // Directly against the bridge entry as well (a hand-made POST).
    await assert.rejects(
      h.coordinator.runBridgeCli({ command: 'team', args: [], flags: { from: 'thread:lead' }, handle: null, cwd: null }),
      /NOOP_ORCHESTRATION_HANDLE is not set/
    )
    assert.equal(h.coordinator.snapshot().teams.length, 0)
  } finally {
    await h.dispose()
  }
})

test('Vault permissions follow the verified bot instance across chats and ignore caller flags', async () => {
  const thread = (id: string) => ({
    busy: true, driverId: 'codex', nativeSessionId: id, activeTurnId: 'turn',
    inFlightCommands: [{ itemId: 'call', command: 'noop-orch vault request --id key --method GET --path /' }],
  })
  const h = await createGuardHarness({ one: thread('one'), two: thread('two') })
  try {
    const bots = new DesktopBotService({ root: h.dir, stateDirectory: h.dir })
    await bots.initialize()
    h.coordinator.setBots(bots)
    const identity = async (id: string, args = ['request', '--id', 'key', '--method', 'GET', '--path', '/']) => {
      h.threads.get(id)!.inFlightCommands = [{ itemId: 'call', command: 'noop-orch vault ' + args.join(' ') }]
      const result = await h.cli('thread:' + id, { CODEX_THREAD_ID: id, CODEX_TOOL_CALL_ID: 'call' },
        'vault', ...args, '--from', 'thread:two', '--agent', 'spoofed', '--json')
      return JSON.parse(result.stdout).result.agent.id
    }
    assert.notEqual(await identity('one'), await identity('two'))
    const create = () => bots.createBot({ name: 'Reports', harness: 'codex', createdBy: 'user' })
    const first = await create()
    await bots.setThreadBot('one', first.botId)
    await bots.setThreadBot('two', first.botId)
    const original = await identity('one')
    assert.equal(await identity('two'), original)
    assert.equal(await identity('two', ['fill', '--id', 'login', '--origin', 'https://example.test']), original)
    assert.equal(await identity('two', ['passkey', '--id', 'work']), original)
    assert.equal(await identity('two', ['browser', '--id', 'login', '--operation', 'snapshot']), original)
    assert.equal(await identity('two', ['contact', '--id', 'person', '--fields', 'email']), original)
    const secondChat = h.threads.get('two')!
    secondChat.driverId = 'copilot'
    const invoke = h.coordinator.openVaultTurn({ sessionId: 'two', turnId: 'turn', driverId: 'copilot' })!
    const contact = ['contact', '--id', 'person', '--fields', 'email']
    assert.deepEqual((await invoke(contact)).agent, { id: original, label: 'Reports (Bot)' })
    await assert.rejects(invoke([...contact, '--from', 'thread:one']), /Noop selects the caller/)
    secondChat.activeTurnId = 'next'
    await assert.rejects(invoke(contact), /active chat/)
    await bots.deleteBot(first.botId)
    const replacement = await create()
    assert.equal(replacement.botId, first.botId)
    await bots.setThreadBot('one', replacement.botId)
    assert.notEqual(await identity('one'), original)
  } finally {
    await h.dispose()
  }
})

test('Vault suggestions reject private fields and cannot target another chat or an existing item', async () => {
  const h = await createGuardHarness({ chat: { driverId: 'copilot', activeTurnId: 'turn', busy: true } })
  try {
    const call = h.coordinator.openVaultTurn({ driverId: 'copilot', sessionId: 'chat', turnId: 'turn' })!
    for (const flag of ['--secret', '--totp', '--id', '--threadId', '--email']) {
      await assert.rejects(call(['suggest', '--kind', 'login', flag, 'disallowed']), /Only suggest a public label/)
      await assert.rejects(call(['need', '--kind', 'login', flag, 'disallowed']), /Only suggest a public label/)
    }
    const api = ['--kind', 'env', '--label', 'QA_KEY', '--method', 'GET', '--path', '/reports']
    await assert.rejects(call(['suggest', ...api]), /Only suggest a public label/)
    for (const flag of ['--origin', '--secret', '--apiApproval']) {
      await assert.rejects(call(['need', ...api, flag, 'disallowed']), /user chooses the key, origin and access locally/)
    }
    await assert.rejects(call(['need', '--kind', 'contact', '--fields', 'email,secret']), /distinct fields/)
    await assert.rejects(call(['need', '--kind', 'login', '--origin', 'https://example.test', '--loginApproval', 'always']), /Only suggest/)
    h.threads.get('chat')!.activeTurnId = 'other'
    await assert.rejects(call(['suggest', '--kind', 'env']), /no longer belongs/)
  } finally {
    await h.dispose()
  }
})

test('Harnesses with native shell proof can suggest, sign in and continue through the same Vault CLI', async () => {
  const drivers = ['codex', 'claude', 'cursor', 'opencode', 'pi']
  const h = await createGuardHarness(Object.fromEntries(drivers.map(driverId => [driverId, {
    driverId, busy: true, nativeSessionId: driverId, activeTurnId: 'turn',
  }])))
  try {
    await h.reportTurnSession('thread:cursor', 'turn', 'cursor')
    for (const driver of drivers) {
      const handle = 'thread:' + driver
      for (const args of [
        ['suggest', '--kind', 'contact', '--label', 'Studio'],
        ['need', '--kind', 'env', '--label', 'QA_KEY', '--method', 'GET', '--path', '/reports'],
        ['need', '--kind', 'contact', '--label', 'Editor', '--fields', 'email'],
        ['need', '--kind', 'login', '--label', 'Work', '--origin', 'https://example.test'],
        ['fill', '--id', 'login', '--origin', 'https://example.test'],
        ['passkey', '--id', 'work'],
        ['browser', '--id', 'work', '--operation', 'snapshot'],
      ]) {
        const command = 'noop-orch vault ' + args.join(' ')
        const itemId = driver + '-' + args[0] + '-' + args[2]
        h.threads.get(driver)!.inFlightCommands = [{ itemId, command }]
        const env: Record<string, string> = {}
        if (driver === 'codex') Object.assign(env, { CODEX_THREAD_ID: driver, CODEX_TOOL_CALL_ID: itemId })
        if (driver === 'pi') env.PI_SESSION_ID = driver
        if (driver === 'opencode') env.OPENCODE_SESSION_ID = driver
        if (driver === 'cursor') env.CURSOR_CONVERSATION_ID = driver
        if (driver === 'claude') {
          const grant = await h.coordinator.claudePreToolUse({ handle, agentId: null, toolUseId: itemId, sessionId: driver, command })
          assert.ok('command' in grant && grant.command)
          env.NOOP_ORCH_CALL = grant.command.split('\n')[0].split('=')[1]
        }
        const { stdout } = await h.cli(handle, env, 'vault', ...args, '--json')
        const { result } = JSON.parse(stdout)
        assert.equal(result.agent.id, 'chat:' + driver)
        assert.equal(result.waiting, args[0] === 'need')
      }
    }
  } finally {
    await h.dispose()
  }
})

test('codex: only the main thread with its in-flight noop-orch call may write', async () => {
  const h = await createGuardHarness({
    lead: {
      busy: true,
      driverId: 'codex',
      nativeSessionId: 'cx-lead',
      activeTurnId: 'turn-1',
      inFlightCommands: [{ itemId: 'call-7', command: "/bin/zsh -lc 'noop-orch stop --all'" }],
    },
    victim: { busy: true, driverId: 'codex', nativeSessionId: 'cx-victim', activeTurnId: 'turn-v', inFlightCommands: [] },
  })
  const warnings = captureWarnings()
  try {
    const main = { CODEX_THREAD_ID: 'cx-lead', CODEX_TOOL_CALL_ID: 'call-7' }
    // --from is dropped by the shim (with a warning) and by the bridge: the run belongs to the caller.
    const created = await h.cli('thread:lead', main, 'stop', '--all', '--from', 'thread:victim')
    assert.match(created.stderr, /--from is ignored; the caller is your session/)
    assert.match(created.stdout, /stopped=0/)
    const viaWhoami = await h.coordinator.runBridgeCli({
      command: 'whoami', args: [], flags: { from: 'thread:victim' }, handle: 'thread:lead', cwd: null, native: main,
    })
    assert.equal(viaWhoami.threadId, 'lead')

    // A spawn_agent / memory-consolidation child: its own CODEX_THREAD_ID.
    const sub = await h.cliError('thread:lead', { CODEX_THREAD_ID: 'cx-child-9', CODEX_TOOL_CALL_ID: 'call-x' }, 'recruit', '--task', 'Go', '--agent', 'codex')
    assert.match(sub, SUBAGENT)
    assert.match(sub, /recruit must be run by the main agent of this chat \(detected: codex subagent cx-child-9\)/)
    // Forged leader thread id, but the call id is not an in-flight command of the active turn.
    assert.match(
      await h.cliError('thread:lead', { CODEX_THREAD_ID: 'cx-lead', CODEX_TOOL_CALL_ID: 'call-forged' }, 'send', '--to', 'team', '--body', 'b'),
      /detected: codex call call-forged is not an in-flight noop-orch command/
    )
    // Missing ids.
    assert.match(await h.cliError('thread:lead', {}, 'stop', '--all'), /detected: codex call without CODEX_THREAD_ID and CODEX_TOOL_CALL_ID/)
    assert.match(await h.cliError('thread:lead', { CODEX_THREAD_ID: 'cx-lead' }, 'stop', '--all'), /without CODEX_THREAD_ID and CODEX_TOOL_CALL_ID/)
    // The in-flight item must be a noop-orch command.
    h.threads.get('lead')!.inFlightCommands = [{ itemId: 'call-8', command: 'git status' }]
    assert.match(
      await h.cliError('thread:lead', { CODEX_THREAD_ID: 'cx-lead', CODEX_TOOL_CALL_ID: 'call-8' }, 'stop', '--all'),
      /call-8 is not an in-flight noop-orch command/
    )
    // item.started arrives shortly after the command starts: the guard waits for it.
    h.threads.get('lead')!.inFlightCommands = []
    setTimeout(() => {
      h.threads.get('lead')!.inFlightCommands = [{ itemId: 'call-9', command: 'noop-orch whoami && noop-orch stop --all' }]
    }, 40)
    assert.match((await h.cli('thread:lead', { CODEX_THREAD_ID: 'cx-lead', CODEX_TOOL_CALL_ID: 'call-9' }, 'stop', '--all')).stdout, /stopped=0/)

    // Read-only commands stay available to subagents.
    assert.match((await h.cli('thread:lead', { CODEX_THREAD_ID: 'cx-child-9' }, 'whoami')).stdout, /role=leader/)
    assert.match(await h.cliError('thread:lead', { CODEX_THREAD_ID: 'cx-child-9' }, 'team'), /You are not in a team/)

    // Idle chat: still "no active turn" first.
    h.threads.get('lead')!.busy = false
    assert.match(await h.cliError('thread:lead', main, 'stop', '--all'), /thread:lead has no active turn/)

    // One audit line per denial, no secrets.
    assert.ok(warnings.lines.some((l) => /main-agent guard denied recruit for thread:lead \(codex\): codex subagent cx-child-9/.test(l)))
  } finally {
    warnings.restore()
    await h.dispose()
  }
})

test('claude: the hook route gates subagents and mints one-time nonces the CLI requires', async () => {
  const h = await createGuardHarness({
    lead: { busy: true, driverId: 'claude', nativeSessionId: 'cl-lead', activeTurnId: 'turn-1' },
    other: { busy: true, driverId: 'claude', nativeSessionId: 'cl-other', activeTurnId: 'turn-o' },
  })
  const warnings = captureWarnings()
  try {
    const hook = (input: { handle?: string; agentId?: string | null; command: string }) =>
      h.coordinator.claudePreToolUse({
        handle: input.handle ?? 'thread:lead',
        agentId: input.agentId ?? null,
        toolUseId: 'toolu_1',
        sessionId: 'cl-lead',
        command: input.command,
      })
    assert.deepEqual(await hook({ command: 'ls -la' }), { decision: 'allow' })
    // Subagent (agent_id present): mutating denied, read-only allowed unchanged.
    const denied = await hook({ agentId: 'agent-3', command: 'noop-orch recruit --task x' })
    assert.equal(denied.decision, 'deny')
    assert.match((denied as { reason: string }).reason, /recruit must be run by the main agent of this chat \(detected: claude subagent agent-3\)/)
    assert.deepEqual(await hook({ agentId: 'agent-3', command: 'noop-orch whoami' }), { decision: 'allow' })
    // Main thread: read-only needs no nonce; mutating gets the nonce line.
    assert.deepEqual(await hook({ command: 'noop-orch whoami' }), { decision: 'allow' })
    const allowed = await hook({ command: 'cd sub && noop-orch stop --all' })
    assert.equal(allowed.decision, 'allow')
    const rewritten = (allowed as { command: string }).command
    const nonce = /^export NOOP_ORCH_CALL=(\S+)\ncd sub && noop-orch stop --all$/.exec(rewritten)?.[1]
    assert.ok(nonce && nonce.length >= 32)
    assert.equal(warnings.lines.some((l) => l.includes(nonce)), false)

    // The rewritten command, as Claude's Bash tool runs it.
    await h.sh('thread:lead', {}, rewritten.replace('cd sub && ', ''))
    // Reused nonce.
    assert.match(await h.cliError('thread:lead', { NOOP_ORCH_CALL: nonce! }, 'stop', '--all'), /detected: claude subagent or unhooked call \(unknown or already used NOOP_ORCH_CALL\)/)
    // No nonce (a subagent whose Bash the hook denied, or a forged handle).
    assert.match(await h.cliError('thread:lead', {}, 'stop', '--all'), /claude subagent or unhooked call \(no NOOP_ORCH_CALL\)/)
    // A nonce minted for another chat.
    const foreign = (await hook({ handle: 'thread:other', command: 'noop-orch stop --all' })) as { command: string }
    const foreignNonce = /NOOP_ORCH_CALL=(\S+)/.exec(foreign.command)![1]!
    assert.match(await h.cliError('thread:lead', { NOOP_ORCH_CALL: foreignNonce }, 'stop', '--all'), /NOOP_ORCH_CALL of another chat/)
    // A nonce from an earlier turn.
    const stale = (await hook({ command: 'noop-orch stop --all' })) as { command: string }
    h.threads.get('lead')!.activeTurnId = 'turn-2'
    assert.match(
      await h.cliError('thread:lead', { NOOP_ORCH_CALL: /NOOP_ORCH_CALL=(\S+)/.exec(stale.command)![1]! }, 'stop', '--all'),
      /NOOP_ORCH_CALL of an earlier turn/
    )
    // A chained command gets one use per mutating call.
    const chained = (await hook({ command: 'noop-orch stop --all && noop-orch whoami && noop-orch stop --all' })) as { command: string }
    await h.sh('thread:lead', {}, chained.command)
    const chainedNonce = /NOOP_ORCH_CALL=(\S+)/.exec(chained.command)![1]!
    assert.match(await h.cliError('thread:lead', { NOOP_ORCH_CALL: chainedNonce }, 'stop', '--all'), /already used/)
    // Outside an active turn the hook mints nothing; the CLI then reports the idle chat.
    h.threads.get('lead')!.busy = false
    assert.deepEqual(await hook({ command: 'noop-orch stop --all' }), { decision: 'allow' })
  } finally {
    warnings.restore()
    await h.dispose()
  }
})

test('claude hook route over HTTP with the bridge token', async () => {
  const h = await createGuardHarness({ lead: { busy: true, driverId: 'claude', activeTurnId: 'turn-1' } })
  try {
    const post = async (body: unknown, token = h.bridge.token) => {
      const res = await fetch(`${h.bridge.url}/hook/claude-pre-tool-use`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })
      return { status: res.status, body: (await res.json()) as { ok: boolean; result?: Record<string, unknown> } }
    }
    assert.equal((await post({}, 'wrong')).status, 401)
    const sub = await post({ handle: 'thread:lead', agentId: 'a1', toolUseId: 't', sessionId: 's', command: 'noop-orch send --to team --body b' })
    assert.equal(sub.body.result!.decision, 'deny')
    const main = await post({ handle: 'thread:lead', agentId: null, toolUseId: 't', sessionId: 's', command: 'noop-orch stop --all' })
    assert.match(String(main.body.result!.command), /^export NOOP_ORCH_CALL=\S+\nnoop-orch stop --all$/)
    await h.sh('thread:lead', {}, String(main.body.result!.command))
  } finally {
    await h.dispose()
  }
})

test('cursor strict: the preToolUse hook (through the shim) and the CLI accept only the turn main conversation', async () => {
  const h = await createGuardHarness(
    {
      lead: { busy: true, driverId: 'cursor', activeTurnId: 'turn-1' },
      codexChat: { busy: true, driverId: 'codex', activeTurnId: 'turn-c' },
    },
    { cursorStrictGuard: true }
  )
  try {
    // The guard plugin dir the Cursor driver also passes with --plugin-dir in strict mode.
    const pluginDir = path.join(h.bridge.skillsDir, 'cursor-plugin')
    const plugin = JSON.parse(await readFile(path.join(pluginDir, '.cursor-plugin', 'plugin.json'), 'utf8'))
    assert.deepEqual(plugin, { name: 'noop-guard', version: '1.0.0', hooks: './hooks/hooks.json' })
    const hooks = JSON.parse(await readFile(path.join(pluginDir, 'hooks', 'hooks.json'), 'utf8'))
    assert.match(hooks.hooks.preToolUse[0].command, /noop-orch' __hook cursor-pre-tool-use$/)

    // Recorded preToolUse payloads (cursor-agent 2026.11.17), main and Task subagent.
    const payload = (conversationId: string, command: string, toolName = 'Shell') => ({
      conversation_id: conversationId,
      generation_id: 'gen-1',
      hook_event_name: 'preToolUse',
      tool_name: toolName,
      tool_input: { command, working_directory: h.dir },
      tool_use_id: '17ec5f32-041d-4204-aa31-0f8d1ee1daf0',
      cursor_version: '2026.11.17',
      workspace_roots: [h.dir],
    })
    // Other tools and other commands never reach the bridge: allowed.
    assert.deepEqual(await h.cursorHook('thread:lead', payload('conv-main', '', 'Task')), { permission: 'allow' })
    assert.deepEqual(await h.cursorHook('thread:lead', payload('conv-main', 'git status')), { permission: 'allow' })

    // The driver has not reported the turn's conversation yet: mutating denied (after a short wait).
    const unknown = await h.cursorHook('thread:lead', payload('conv-main', 'noop-orch stop --all'))
    assert.equal(unknown.permission, 'deny')
    assert.match(String(unknown.agent_message), /cursor turn's main conversation is unknown/)

    // The driver reports system/init's session_id for the active turn.
    const res = await fetch(`${h.bridge.url}/driver/turn-session`, {
      method: 'POST',
      headers: { authorization: `Bearer ${h.bridge.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ handle: 'thread:lead', turnId: 'turn-1', nativeSessionId: 'conv-main' }),
    })
    assert.equal(res.status, 200)

    // Subagent conversation: mutating denied, read-only allowed.
    const sub = await h.cursorHook('thread:lead', payload('conv-sub', 'noop-orch recruit --task x'))
    assert.equal(sub.permission, 'deny')
    assert.match(String(sub.agent_message), /recruit must be run by the main agent of this chat \(detected: cursor subagent conv-sub\)/)
    assert.equal(sub.user_message, sub.agent_message)
    assert.deepEqual(await h.cursorHook('thread:lead', payload('conv-sub', 'noop-orch whoami')), { permission: 'allow' })

    // Main conversation: allowed with the nonce line, other tool_input kept.
    const main = await h.cursorHook('thread:lead', payload('conv-main', 'noop-orch stop --all'))
    assert.equal(main.permission, 'allow')
    const updated = main.updated_input as { command: string; working_directory: string }
    assert.equal(updated.working_directory, h.dir)
    assert.match(updated.command, /^export NOOP_ORCH_CALL=\S+\nnoop-orch stop --all$/)
    const nonce = /NOOP_ORCH_CALL=(\S+)/.exec(updated.command)![1]!

    // Cursor sets CURSOR_CONVERSATION_ID for the shell; a forged one is not enough.
    assert.match(
      await h.cliError('thread:lead', { CURSOR_CONVERSATION_ID: 'conv-sub', NOOP_ORCH_CALL: nonce }, 'stop', '--all'),
      /detected: cursor subagent conv-sub/
    )
    assert.match(
      await h.cliError('thread:lead', { CURSOR_CONVERSATION_ID: 'conv-main' }, 'stop', '--all'),
      /cursor call without a main-agent NOOP_ORCH_CALL \(no NOOP_ORCH_CALL\)/
    )
    await h.sh('thread:lead', { CURSOR_CONVERSATION_ID: 'conv-main', CURSOR_REQUEST_ID: 'req-1' }, updated.command)
    assert.match(
      await h.cliError('thread:lead', { CURSOR_CONVERSATION_ID: 'conv-main', NOOP_ORCH_CALL: nonce }, 'stop', '--all'),
      /already used/
    )

    // A later turn: the old conversation no longer leads.
    h.threads.get('lead')!.activeTurnId = 'turn-2'
    const stale = await h.cursorHook('thread:lead', payload('conv-main', 'noop-orch send --to team --body b'))
    assert.equal(stale.permission, 'deny')

    // A handle of a non-Cursor thread gets no Cursor nonce.
    const wrong = await h.cursorHook('thread:codexChat', payload('conv-main', 'noop-orch stop --all'))
    assert.equal(wrong.permission, 'deny')
  } finally {
    await h.dispose()
  }
})

test('cursor strict: the hook fails closed when the bridge is unreachable, and never blocks other tools', async () => {
  const h = await createGuardHarness({ lead: { busy: true, driverId: 'cursor', activeTurnId: 'turn-1' } }, { cursorStrictGuard: true })
  try {
    const down = { NOOP_ORCHESTRATION_URL: 'http://127.0.0.1:9' }
    const shell = (command: string) => ({ conversation_id: 'c', tool_name: 'Shell', tool_input: { command }, tool_use_id: 'u' })
    const denied = await h.cursorHook('thread:lead', shell('noop-orch whoami'), down)
    assert.equal(denied.permission, 'deny')
    assert.match(String(denied.agent_message), /could not check this call/)
    assert.deepEqual(await h.cursorHook('thread:lead', shell('npm test'), down), { permission: 'allow' })
    // Garbage on stdin: allow (not a noop-orch Shell call).
    assert.deepEqual(await h.cursorHook('thread:lead', 'not json', down), { permission: 'allow' })
  } finally {
    await h.dispose()
  }
})

test('cursor default (no hook): the turn main conversation with an in-flight shell call of the same subcommand', async () => {
  const h = await createGuardHarness({ lead: { busy: true, driverId: 'cursor', activeTurnId: 'turn-1', inFlightCommands: [] } })
  const warnings = captureWarnings()
  try {
    const lead = h.threads.get('lead')!
    const main = { CURSOR_CONVERSATION_ID: 'conv-main', CURSOR_REQUEST_ID: 'req-1' }
    const shell = (itemId: string, command: string) => [{ itemId: `cursor:lead:turn-1:tool:${itemId}`, command }]
    lead.inFlightCommands = shell('call-1', 'noop-orch stop --all')

    // The driver has not reported the turn's conversation yet.
    assert.match(await h.cliError('thread:lead', main, 'stop', '--all'), /detected: cursor turn's main conversation is unknown/)
    await h.reportTurnSession('thread:lead', 'turn-1', 'conv-main')

    // Main agent: matching conversation id + in-flight item of the same subcommand; no nonce.
    await h.cli('thread:lead', main, 'stop', '--all')
    // The item had one stop: it is used up.
    assert.match(
      await h.cliError('thread:lead', main, 'stop', '--all'),
      /stop must be run by the main agent of this chat \(detected: no in-flight noop-orch stop shell call in this chat's active turn\)/
    )

    // A Task subagent: its own conversation id, even with an unused main item in flight.
    lead.inFlightCommands = shell('call-2', 'noop-orch stop --all')
    assert.match(await h.cliError('thread:lead', { CURSOR_CONVERSATION_ID: 'conv-sub' }, 'stop', '--all'), /detected: cursor subagent conv-sub/)
    // Missing CURSOR_CONVERSATION_ID.
    assert.match(await h.cliError('thread:lead', {}, 'stop', '--all'), /detected: cursor call without CURSOR_CONVERSATION_ID/)
    // An in-flight item with a different subcommand.
    assert.match(await h.cliError('thread:lead', main, 'recruit', '--task', 'x', '--agent', 'codex'), /no in-flight noop-orch recruit shell call/)
    // Forged leader conversation id, but no in-flight item (or not a noop-orch one).
    lead.inFlightCommands = []
    assert.match(await h.cliError('thread:lead', main, 'send', '--to', 'team', '--body', 'b'), /no in-flight noop-orch send shell call/)
    lead.inFlightCommands = shell('call-3', 'git status')
    assert.match(await h.cliError('thread:lead', main, 'stop', '--all'), /no in-flight noop-orch stop shell call/)

    // A chained item authorizes one call per stop in it.
    lead.inFlightCommands = shell('call-4', 'noop-orch stop --all && noop-orch whoami && noop-orch stop --all')
    await h.cli('thread:lead', main, 'stop', '--all')
    await h.cli('thread:lead', main, 'stop', '--all')
    assert.match(await h.cliError('thread:lead', main, 'stop', '--all'), /no in-flight noop-orch stop shell call/)

    // Concurrent callers on one single-use item: exactly one gets through.
    lead.inFlightCommands = shell('call-5', 'noop-orch stop --all')
    const raced = await Promise.allSettled([
      h.cli('thread:lead', main, 'stop', '--all'),
      h.cli('thread:lead', main, 'stop', '--all'),
    ])
    assert.equal(raced.filter((r) => r.status === 'fulfilled').length, 1)

    // The started event lags the command a little: the guard waits for it.
    lead.inFlightCommands = []
    setTimeout(() => {
      lead.inFlightCommands = shell('call-6', 'noop-orch stop --all')
    }, 40)
    await h.cli('thread:lead', main, 'stop', '--all')

    // Read-only commands need none of this.
    lead.inFlightCommands = []
    await h.cli('thread:lead', { CURSOR_CONVERSATION_ID: 'conv-sub' }, 'whoami')
    await h.cli('thread:lead', {}, 'whoami')
    await h.cli('thread:lead', {}, 'whoami')

    // The hook plugin is not loaded by default; if it ran, it would not decide anything.
    assert.deepEqual(
      await h.cursorHook('thread:lead', { conversation_id: 'conv-sub', tool_name: 'Shell', tool_input: { command: 'noop-orch stop --all' } }),
      { permission: 'allow' }
    )

    // A later turn: the reported conversation was for turn-1.
    lead.activeTurnId = 'turn-2'
    lead.inFlightCommands = [{ itemId: 'cursor:lead:turn-2:tool:call-7', command: 'noop-orch stop --all' }]
    assert.match(await h.cliError('thread:lead', main, 'stop', '--all'), /detected: cursor turn's main conversation is unknown/)
    // Idle chat.
    lead.busy = false
    assert.match(await h.cliError('thread:lead', main, 'stop', '--all'), /thread:lead has no active turn/)

    assert.ok(warnings.lines.some((l) => /main-agent guard denied stop for thread:lead \(cursor\): cursor subagent conv-sub/.test(l)))
  } finally {
    warnings.restore()
    await h.dispose()
  }
})

test('pi: PI_SESSION_ID must be the main session and a noop-orch bash call must be in flight', async () => {
  const h = await createGuardHarness({
    lead: {
      busy: true,
      driverId: 'pi',
      nativeSessionId: 'pi-lead',
      activeTurnId: 'turn-1',
      inFlightCommands: [{ itemId: 'pi:lead:turn-1:tool:t1', command: 'noop-orch stop --all' }],
    },
  })
  try {
    await h.cli('thread:lead', { PI_SESSION_ID: 'pi-lead' }, 'stop', '--all')
    assert.match(await h.cliError('thread:lead', { PI_SESSION_ID: 'pi-subagent-2' }, 'stop', '--all'), /detected: pi subagent pi-subagent-2/)
    assert.match(await h.cliError('thread:lead', {}, 'stop', '--all'), /detected: pi call without PI_SESSION_ID/)
    h.threads.get('lead')!.inFlightCommands = []
    assert.match(await h.cliError('thread:lead', { PI_SESSION_ID: 'pi-lead' }, 'stop', '--all'), /no in-flight noop-orch bash call/)
    await h.cli('thread:lead', { PI_SESSION_ID: 'pi-subagent-2' }, 'whoami')
  } finally {
    await h.dispose()
  }
})

test('opencode: OPENCODE_SESSION_ID must be the main session and a noop-orch bash call must be in flight', async () => {
  const h = await createGuardHarness({
    lead: {
      busy: true,
      driverId: 'opencode',
      nativeSessionId: 'ses_lead',
      activeTurnId: 'turn-1',
      inFlightCommands: [{ itemId: 'opencode:lead:turn-1:tool:t1', command: 'noop-orch stop --all' }],
    },
  })
  try {
    await h.cli('thread:lead', { OPENCODE_SESSION_ID: 'ses_lead' }, 'stop', '--all')
    assert.match(
      await h.cliError('thread:lead', { OPENCODE_SESSION_ID: 'ses_task' }, 'stop', '--all'),
      /detected: opencode subagent ses_task/
    )
    assert.match(await h.cliError('thread:lead', {}, 'stop', '--all'), /detected: opencode call without OPENCODE_SESSION_ID/)
    h.threads.get('lead')!.inFlightCommands = []
    assert.match(
      await h.cliError('thread:lead', { OPENCODE_SESSION_ID: 'ses_lead' }, 'stop', '--all'),
      /no in-flight noop-orch bash call/
    )
    await h.cli('thread:lead', { OPENCODE_SESSION_ID: 'ses_task' }, 'whoami')
  } finally {
    await h.dispose()
  }
})

test('shells without native proof remain read-only even when the chat has a Noop Vault tool', async () => {
  const h = await createGuardHarness({
    acp: { busy: true, driverId: 'copilot', activeTurnId: 'turn-1' },
    unknown: { busy: true, driverId: null, activeTurnId: 'turn-1' },
  })
  try {
    for (const handle of ['thread:acp', 'thread:unknown']) {
      const denied = await h.cliError(handle, { CODEX_THREAD_ID: 'x', CODEX_TOOL_CALL_ID: 'y', NOOP_ORCH_CALL: 'z', PI_SESSION_ID: 'p' }, 'stop', '--all')
      assert.match(denied, /harness has no native main-agent proof; it may only run read-only commands/)
      assert.match(await h.cliError(handle, {}, 'vault', 'contact', '--id', 'x', '--fields', 'email'), /no native main-agent proof/)
      assert.match(await h.cliError(handle, {}, 'vault', 'request', '--id', 'x', '--method', 'GET', '--path', '/'), /no native main-agent proof/)
      assert.match(await h.cliError(handle, {}, 'vault', 'passkey', '--id', 'x'), /no native main-agent proof/)
      await h.cli(handle, {}, 'whoami')
    }
    assert.equal(h.coordinator.snapshot().teams.length, 0)
  } finally {
    await h.dispose()
  }
})
