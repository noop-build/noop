import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import test from 'node:test'
import type { ChildProcess } from 'node:child_process'
import {
  AI_MEMORY_EXTERNAL_SERVER_WARNING,
  AI_MEMORY_SERVE_ARGS,
  AI_MEMORY_SERVER_QUIT_WARNING,
  AI_MEMORY_SERVER_START_FAILED_WARNING,
  AiMemoryServer,
  aiMemoryStartFailure,
  aiMemoryStartWarning,
  aiMemoryDevInstallDir,
  aiMemoryServerEnv,
  chooseAiMemoryProvider,
  codexHomeHasAccessToken,
  installAiMemoryDevBuild,
  aiMemoryBinaryPath,
  aiMemoryClaudeMcpServers,
  claudeLaunchSettings,
  aiMemorySkillPaths,
  installAiMemorySkills,
  writeAiMemoryCursorPlugin,
  codexLaunchOverrides,
  AI_MEMORY_BRIEF_MARKER,
  botAiMemoryEnv,
  writeAiMemoryBriefHome,
  writeAiMemoryGeneratedPlugin,
  aiMemoryOpenCodeConfigOverlay,
  aiMemoryPiOverlay,
  aiMemoryProjectFor,
  checkAiMemoryHealth,
  isReservedAiMemoryProject,
  normalizeAiMemoryProjectName,
  runAiMemoryCommands,
  type AiMemoryRunner,
} from './index'

test('the binary comes from the submodule build in dev and from the app resources when packaged', () => {
  assert.equal(
    aiMemoryBinaryPath({ packaged: false, resourcesPath: '/Applications/Noop.app/Contents/Resources', repoRoot: '/src/noop-desktop' }),
    '/src/noop-desktop/vendor/ai-memory/target/release/ai-memory'
  )
  assert.equal(
    aiMemoryBinaryPath({ packaged: true, resourcesPath: '/Applications/Noop.app/Contents/Resources', repoRoot: '/src/noop-desktop' }),
    '/Applications/Noop.app/Contents/Resources/ai-memory/ai-memory'
  )
})

test('on Windows the binary is ai-memory.exe, in dev and when packaged', () => {
  const resourcesPath = path.join('C:', 'Program Files', 'Noop', 'resources')
  const repoRoot = path.join('C:', 'src', 'noop-desktop')
  assert.equal(
    aiMemoryBinaryPath({ packaged: false, resourcesPath, repoRoot, platform: 'win32' }),
    path.join(repoRoot, 'vendor', 'ai-memory', 'target', 'release', 'ai-memory.exe')
  )
  assert.equal(
    aiMemoryBinaryPath({ packaged: true, resourcesPath, repoRoot, platform: 'win32' }),
    path.join(resourcesPath, 'ai-memory', 'ai-memory.exe')
  )
  assert.equal(
    aiMemoryBinaryPath({ packaged: true, resourcesPath, repoRoot, platform: 'linux' }),
    path.join(resourcesPath, 'ai-memory', 'ai-memory')
  )
})

test('on Windows the dev install copies ai-memory.exe and reads the stamp the build script writes next to it', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'noop-ai-memory-install-win-'))
  try {
    const repoRoot = path.join(root, 'repo')
    const release = path.join(repoRoot, 'vendor', 'ai-memory', 'target', 'release')
    await mkdir(release, { recursive: true })
    await mkdir(path.join(repoRoot, 'vendor', 'ai-memory', 'hooks'), { recursive: true })
    await writeFile(path.join(release, 'ai-memory.exe'), 'v1')
    await writeFile(path.join(release, 'ai-memory.exe.noop-commit'), 'aaa\n')
    const targetDir = path.join(root, 'install')
    const binary = await installAiMemoryDevBuild({ repoRoot, targetDir, platform: 'win32' })
    assert.equal(binary, path.join(targetDir, 'ai-memory.exe'))
    assert.equal(await readFile(binary, 'utf8'), 'v1')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('memory hooks and MCP entry are the ones ai-memory setup writes, as Claude launch options and Codex -c values', () => {
  const binary = "/Users/me/Library/Application Support/Noop/ai-memory/ai-memory"
  const command = (event: string, agent: string) =>
    `'${binary}' --data-dir "$HOME/Library/Application Support/ai-memory" hook --event ${event} --agent ${agent} --server-url http://127.0.0.1:49374`
  const group = (event: string, agent: string, timeout?: number) => [
    { matcher: '', hooks: [{ type: 'command', command: command(event, agent), ...(timeout ? { timeout } : {}) }] },
  ]
  assert.deepEqual(claudeLaunchSettings([], binary, 'darwin'), {
    hooks: {
      SessionStart: group('session-start', 'claude-code'),
      UserPromptSubmit: group('user-prompt-submit', 'claude-code'),
      PreToolUse: group('pre-tool-use', 'claude-code'),
      PostToolUse: group('post-tool-use', 'claude-code'),
      PostToolUseFailure: group('post-tool-use', 'claude-code'),
      PreCompact: group('pre-compact', 'claude-code'),
      Stop: group('stop', 'claude-code'),
      StopFailure: group('stop', 'claude-code'),
      SessionEnd: group('session-end', 'claude-code', 15),
      SubagentStart: group('subagent-start', 'claude-code'),
      SubagentStop: group('subagent-stop', 'claude-code'),
    },
  })
  const overrides = codexLaunchOverrides([], binary, 'darwin')
  assert.deepEqual(
    overrides.map((value) => value.slice(0, value.indexOf('='))),
    [
      'hooks.SessionStart', 'hooks.UserPromptSubmit', 'hooks.PreToolUse', 'hooks.PostToolUse', 'hooks.PreCompact', 'hooks.Stop', 'hooks.Interrupt', 'hooks.SessionEnd',
      'mcp_servers.ai-memory.url', 'mcp_servers.ai-memory.default_tools_approval_mode', 'mcp_servers.ai-memory.bearer_token_env_var',
      ...['memory_delete_page', 'memory_feedback', 'memory_forget_sweep', 'memory_handoff_accept', 'memory_handoff_cancel',
        'memory_message_cancel', 'memory_message_pop', 'memory_patch_page', 'memory_restore_page', 'memory_write_pages_batch',
      ].map((tool) => `mcp_servers.ai-memory.tools.${tool}.approval_mode`),
    ]
  )
  assert.equal(overrides[8], 'mcp_servers.ai-memory.url="http://127.0.0.1:49374/mcp"')
  assert.equal(overrides[10], 'mcp_servers.ai-memory.bearer_token_env_var="AI_MEMORY_AUTH_TOKEN"')
  assert.equal(overrides[11], 'mcp_servers.ai-memory.tools.memory_delete_page.approval_mode="prompt"')
  assert.deepEqual(aiMemoryClaudeMcpServers(binary), {
    'ai-memory': { type: 'stdio', command: binary, args: ['mcp-bridge', '--server-url', 'http://127.0.0.1:49374/mcp'] },
  })
  assert.equal(
    overrides[6],
    `hooks.Interrupt=[{ "matcher" = "", "hooks" = [{ "type" = "command", "command" = ${JSON.stringify(command('stop', 'codex'))} }] }]`
  )
})

test('commands run in order with the host environment plus their own variables, and a failure stops the run', async () => {
  const calls: Array<{ binary: string; args: string[]; extra?: string; path?: string }> = []
  const run: AiMemoryRunner = async (binary, args, env) => {
    calls.push({ binary, args, extra: env.EXTRA, path: env.PATH })
    if (args[0] === 'second') throw new Error('ai-memory second failed: boom')
    return { stdout: '', stderr: '' }
  }
  const commands = [
    { args: ['init'], env: {} },
    { args: ['second'], env: { EXTRA: 'x' } },
    { args: ['third'], env: {} },
  ]
  await assert.rejects(runAiMemoryCommands('/bin/ai-memory', commands, run), /ai-memory second failed: boom/)
  assert.equal(calls.length, 2)
  assert.equal(calls[1]!.extra, 'x')
  assert.equal(calls[0]!.path, process.env.PATH)
  assert.ok(calls.every((call) => call.binary === '/bin/ai-memory'))
})

test('health is ok only for a 200 JSON body with status ok', async () => {
  const urls: string[] = []
  const respond = (status: number, body: unknown) =>
    (async (url: URL) => {
      urls.push(String(url))
      return new Response(JSON.stringify(body), { status })
    }) as unknown as typeof fetch
  assert.equal(await checkAiMemoryHealth('http://127.0.0.1:49374', respond(200, { status: 'ok' })), true)
  assert.equal(urls[0], 'http://127.0.0.1:49374/healthz')
  assert.equal(await checkAiMemoryHealth('http://127.0.0.1:49374', respond(200, { status: 'starting' })), false)
  assert.equal(await checkAiMemoryHealth('http://127.0.0.1:49374', respond(503, { status: 'ok' })), false)
  const refused = (async () => {
    throw new TypeError('fetch failed')
  }) as unknown as typeof fetch
  assert.equal(await checkAiMemoryHealth('http://127.0.0.1:49374', refused), false)
})

test('bot names normalize to the ai-memory project rule', () => {
  assert.equal(normalizeAiMemoryProjectName('New Bot 2'), 'new-bot-2')
  assert.equal(normalizeAiMemoryProjectName('  Code / Review!! '), 'code-review-')
  assert.equal(normalizeAiMemoryProjectName('_Hidden.v2'), 'hidden.v2')
  assert.equal(normalizeAiMemoryProjectName('Ünïcode'), 'n-code')
  assert.equal(normalizeAiMemoryProjectName('审查员'), '')
  assert.equal(normalizeAiMemoryProjectName('a'.repeat(600)).length, 512)
  // A name with nothing left falls back to the botId (stopgap, design §8 open).
  assert.equal(aiMemoryProjectFor({ botId: 'bot-3', name: '审查员' }), 'bot-3')
  assert.equal(isReservedAiMemoryProject('scratch'), true)
  assert.equal(isReservedAiMemoryProject('_profile-x'), true)
  assert.equal(isReservedAiMemoryProject('scratchpad'), false)
})

test("a bot's env pins workspace bot-<botId> and its normalized name, and points at Noop's brief-only marker home", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'noop-ai-memory-'))
  try {
    const home = path.join(root, 'ai-memory', 'brief-home')
    assert.deepEqual(botAiMemoryEnv({ botId: 'new-bot-2', name: 'New Bot 2' }, home), {
      AI_MEMORY_WORKSPACE: 'bot-new-bot-2',
      AI_MEMORY_PROJECT: 'new-bot-2',
      AI_MEMORY_HOME: home,
    })
    await writeAiMemoryBriefHome(home)
    assert.equal(
      await readFile(path.join(home, '.ai-memory.toml'), 'utf8'),
      '[briefing]\ninject_on_session_start = "true"\n'
    )
    assert.equal(AI_MEMORY_BRIEF_MARKER.includes('workspace'), false)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('dev builds install outside the repository, once per built commit, with the hooks bundle setup looks for', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'noop-ai-memory-install-'))
  try {
    assert.equal(aiMemoryDevInstallDir('/Users/me/Library/Application Support'), '/Users/me/Library/Application Support/Noop/ai-memory')
    const repoRoot = path.join(root, 'repo')
    const release = path.join(repoRoot, 'vendor', 'ai-memory', 'target', 'release')
    await mkdir(release, { recursive: true })
    await mkdir(path.join(repoRoot, 'vendor', 'ai-memory', 'hooks', 'codex'), { recursive: true })
    await writeFile(path.join(release, 'ai-memory'), 'v1')
    await writeFile(path.join(release, 'ai-memory.noop-commit'), 'aaa\n')
    await writeFile(path.join(repoRoot, 'vendor', 'ai-memory', 'hooks', 'codex', 'stop.sh'), 'hook')
    const targetDir = path.join(root, 'install')
    const binary = await installAiMemoryDevBuild({ repoRoot, targetDir })
    assert.equal(binary, path.join(targetDir, 'ai-memory'))
    assert.equal(await readFile(binary, 'utf8'), 'v1')
    assert.equal(await readFile(path.join(targetDir, 'hooks', 'codex', 'stop.sh'), 'utf8'), 'hook')
    // Same commit: nothing is copied again.
    await writeFile(path.join(release, 'ai-memory'), 'v1-rebuilt-same-commit')
    await installAiMemoryDevBuild({ repoRoot, targetDir })
    assert.equal(await readFile(binary, 'utf8'), 'v1')
    // A new commit replaces the binary.
    await writeFile(path.join(release, 'ai-memory.noop-commit'), 'bbb\n')
    await installAiMemoryDevBuild({ repoRoot, targetDir })
    assert.equal(await readFile(binary, 'utf8'), 'v1-rebuilt-same-commit')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('a missing dev build falls back to the installed binary, or fails with one sentence naming the build command', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'noop-ai-memory-missing-build-'))
  try {
    const repoRoot = path.join(root, 'repo')
    const targetDir = path.join(root, 'install')
    // Neither the build nor an installed binary: a readable error, not a raw ENOENT.
    await assert.rejects(installAiMemoryDevBuild({ repoRoot, targetDir }), (error: Error) => {
      assert.match(error.message, /^The ai-memory dev build is missing at .+; build the submodule with `node packages\/desktop\/scripts\/build-ai-memory\.mjs` from the repository root\.$/)
      assert.doesNotMatch(error.message, /ENOENT/)
      return true
    })
    // An installed binary is returned untouched.
    await mkdir(targetDir, { recursive: true })
    await writeFile(path.join(targetDir, 'ai-memory'), 'installed')
    const binary = await installAiMemoryDevBuild({ repoRoot, targetDir })
    assert.equal(binary, path.join(targetDir, 'ai-memory'))
    assert.equal(await readFile(binary, 'utf8'), 'installed')
    // A build stamp left behind without its binary counts as a missing build too.
    const release = path.join(repoRoot, 'vendor', 'ai-memory', 'target', 'release')
    await mkdir(release, { recursive: true })
    await writeFile(path.join(release, 'ai-memory.noop-commit'), 'stale\n')
    assert.equal(await installAiMemoryDevBuild({ repoRoot, targetDir }), binary)
    assert.equal(await readFile(binary, 'utf8'), 'installed')
    // A matching installed stamp does not vouch for an installed binary that is gone.
    const installedStamp = path.join(targetDir, 'ai-memory.noop-commit')
    await writeFile(installedStamp, 'stale\n')
    assert.equal(await installAiMemoryDevBuild({ repoRoot, targetDir }), binary)
    await rm(binary)
    await assert.rejects(installAiMemoryDevBuild({ repoRoot, targetDir }), /^Error: The ai-memory dev build is missing at /)
    // Any other error reading either stamp is not swallowed.
    await writeFile(binary, 'installed')
    await rm(installedStamp)
    await mkdir(installedStamp)
    await assert.rejects(installAiMemoryDevBuild({ repoRoot, targetDir }), { code: 'EISDIR' })
    await rm(installedStamp, { recursive: true })
    await rm(path.join(release, 'ai-memory.noop-commit'))
    await mkdir(path.join(release, 'ai-memory.noop-commit'))
    await assert.rejects(installAiMemoryDevBuild({ repoRoot, targetDir }), { code: 'EISDIR' })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('the review provider is Cursor first, then Codex, Copilot, OpenCode, and none for a Claude subscription only', async () => {
  const codex = { codexHome: '/h/.codex', codexExecutable: '/bin/codex' }
  const none = { codex: null, cursorAgent: null, copilotToken: null, opencodeApiKey: null }
  assert.deepEqual(chooseAiMemoryProvider({ codex, cursorAgent: '/bin/agent', copilotToken: 'gh', opencodeApiKey: 'sk' }), {
    provider: 'cursor',
    cursorAgent: '/bin/agent',
  })
  assert.deepEqual(chooseAiMemoryProvider({ ...none, codex, copilotToken: 'gh' }), { provider: 'codex', ...codex })
  assert.deepEqual(chooseAiMemoryProvider({ ...none, copilotToken: 'gh', opencodeApiKey: 'sk' }), { provider: 'copilot', githubToken: 'gh' })
  assert.deepEqual(chooseAiMemoryProvider({ ...none, opencodeApiKey: 'sk' }), { provider: 'opencode', apiKey: 'sk' })
  assert.equal(chooseAiMemoryProvider(none), null)

  const root = await mkdtemp(path.join(os.tmpdir(), 'noop-ai-memory-codex-'))
  try {
    assert.equal(await codexHomeHasAccessToken(root), false)
    await writeFile(path.join(root, 'auth.json'), JSON.stringify({ OPENAI_API_KEY: 'sk-x', tokens: null }))
    assert.equal(await codexHomeHasAccessToken(root), false)
    await writeFile(path.join(root, 'auth.json'), JSON.stringify({ tokens: { access_token: 'tok', account_id: 'acct' } }))
    assert.equal(await codexHomeHasAccessToken(root), true)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test("the server child's environment carries the provider and Noop's review thresholds", () => {
  const thresholds = {
    AI_MEMORY_AUTO_IMPROVE__MIN_SESSION_DURATION_SECS: '30',
    AI_MEMORY_AUTO_IMPROVE__SCHEDULER__INTERVAL_SECS: '600',
    AI_MEMORY_CONSOLIDATE_ON_SESSION_END: 'true',
  }
  assert.deepEqual(aiMemoryServerEnv(null), thresholds)
  assert.deepEqual(aiMemoryServerEnv({ provider: 'codex', codexHome: '/h/.codex', codexExecutable: '/bin/codex' }), {
    ...thresholds,
    AI_MEMORY_LLM_PROVIDER: 'codex',
    CODEX_HOME: '/h/.codex',
    AI_MEMORY_CODEX_EXECUTABLE: '/bin/codex',
  })
  assert.deepEqual(aiMemoryServerEnv({ provider: 'cursor', cursorAgent: '/bin/agent' }), {
    ...thresholds,
    AI_MEMORY_LLM_PROVIDER: 'cursor',
    AI_MEMORY_CURSOR_AGENT: '/bin/agent',
    AI_MEMORY_LLM_MODEL: 'auto',
  })
  assert.deepEqual(aiMemoryServerEnv({ provider: 'copilot', githubToken: 'gh' }), {
    ...thresholds,
    AI_MEMORY_LLM_PROVIDER: 'copilot',
    COPILOT_GITHUB_TOKEN: 'gh',
  })
  assert.deepEqual(aiMemoryServerEnv({ provider: 'opencode', apiKey: 'sk' }), {
    ...thresholds,
    AI_MEMORY_LLM_PROVIDER: 'opencode',
    OPENCODE_API_KEY: 'sk',
  })
})

function fakeChild() {
  const child = new EventEmitter() as EventEmitter & { stderr: PassThrough; killed: string[]; kill(signal: string): boolean }
  child.stderr = new PassThrough()
  child.killed = []
  child.kill = (signal: string) => {
    child.killed.push(signal)
    return true
  }
  return child
}

test("Noop spawns `serve --transport http` with the server env, waits for /healthz, and reports a later exit as one sentence; a user's own server is used as it is", async (t) => {
  const logged = t.mock.method(console, 'error', () => undefined)
  const spawned: Array<{ binary: string; args: readonly string[]; env: NodeJS.ProcessEnv }> = []
  const child = fakeChild()
  let healthy = false
  let checks = 0
  const server = new AiMemoryServer({
    spawn: (binary, args, env) => {
      spawned.push({ binary, args, env })
      return child as unknown as ChildProcess
    },
    health: async () => {
      checks += 1
      // Down before the spawn, up on the second poll after it.
      if (checks === 3) healthy = true
      return healthy
    },
  })
  const exits: string[] = []
  assert.equal(
    await server.start({ binary: '/i/ai-memory', env: { AI_MEMORY_LLM_PROVIDER: 'codex' }, onExit: (m) => exits.push(m) }),
    'started'
  )
  assert.deepEqual(AI_MEMORY_SERVE_ARGS, ['serve', '--transport', 'http', '--enable-web'])
  assert.equal(spawned.length, 1)
  assert.equal(spawned[0]!.binary, '/i/ai-memory')
  assert.deepEqual(spawned[0]!.args, AI_MEMORY_SERVE_ARGS)
  assert.equal(spawned[0]!.env.AI_MEMORY_LLM_PROVIDER, 'codex')
  assert.equal(spawned[0]!.env.PATH, process.env.PATH)
  assert.equal(server.running, true)

  child.stderr.write('\u001b[2m2026-11-21T11:52:39Z\u001b[0m INFO serve: panic: database locked\n')
  await new Promise((resolve) => setImmediate(resolve))
  child.emit('exit', null, 'SIGKILL')
  assert.equal(server.running, false)
  // The user sees exactly one sentence; the reason and the log tail go to the console only.
  assert.deepEqual(exits, ['Memory stopped recording because its server quit. Turn memory off and on again to restart it.'])
  assert.equal(exits[0], AI_MEMORY_SERVER_QUIT_WARNING)
  assert.equal(logged.mock.callCount(), 1)
  assert.match(String(logged.mock.calls[0]!.arguments[0]), /ai-memory server exited \(SIGKILL\): .*panic: database locked/)

  const external = new AiMemoryServer({
    spawn: () => {
      throw new Error('must not spawn')
    },
    health: async () => true,
  })
  assert.equal(await external.start({ binary: '/i/ai-memory', env: {}, onExit: () => undefined }), 'external')
  external.stop()
})

test('a server child that exits before answering fails the start; stop() ends a running child without reporting an exit', async () => {
  const dying = fakeChild()
  const failing = new AiMemoryServer({ spawn: () => dying as unknown as ChildProcess, health: async () => false })
  const start = failing.start({ binary: '/i/ai-memory', env: {}, onExit: () => assert.fail('not ready yet') })
  dying.stderr.write('address in use')
  setTimeout(() => dying.emit('exit', 2, null), 10)
  await assert.rejects(start, /ai-memory server exited \(code 2\): address in use/)

  const child = fakeChild()
  let up = false
  const server = new AiMemoryServer({
    spawn: () => {
      up = true
      return child as unknown as ChildProcess
    },
    health: async () => up,
  })
  await server.start({ binary: '/i/ai-memory', env: {}, onExit: () => assert.fail('a requested stop is not an exit to report') })
  let stopped = false
  const stopping = server.stop().then(() => {
    stopped = true
  })
  assert.deepEqual(child.killed, ['SIGTERM'])
  assert.equal(server.running, false)
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(stopped, false, 'stop() resolves only once the child has exited')
  child.emit('exit', null, 'SIGTERM')
  await stopping
})

test('a failed start shows one sentence and logs the raw output; an already running server gets its own warning', (t) => {
  const logged = t.mock.method(console, 'error', () => undefined)
  const failure = aiMemoryStartFailure(new Error('ai-memory server exited (code 2): \u001b[2m2026-11-21\u001b[0m INFO address in use'))
  assert.equal(failure.message, 'Memory could not start its server. Turn memory off and on again to retry.')
  assert.equal(failure.message, AI_MEMORY_SERVER_START_FAILED_WARNING)
  assert.match(String(logged.mock.calls[0]!.arguments.join(' ')), /address in use/)

  const codex = { provider: 'codex' as const, codexHome: '/h/.codex', codexExecutable: '/bin/codex' }
  assert.equal(
    aiMemoryStartWarning('external', codex, 'no provider'),
    "Memory is using an ai-memory server that was already running. Noop's model and review timing do not apply to it; change them in that server's own configuration."
  )
  assert.equal(aiMemoryStartWarning('external', null, 'no provider'), AI_MEMORY_EXTERNAL_SERVER_WARNING)
  assert.equal(aiMemoryStartWarning('started', null, 'no provider'), 'no provider')
  assert.equal(aiMemoryStartWarning('started', codex, 'no provider'), null)
})

test("skills install into Noop's own directory, which Claude loads as a local plugin and Codex as a skills root", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'noop-ai-memory-skills-'))
  try {
    const calls: Array<{ args: string[]; cwd?: string }> = []
    await installAiMemorySkills('/bin/ai-memory', dir, async (_binary, args, _env, cwd) => {
      calls.push({ args, cwd })
      return { stdout: '', stderr: '' }
    })
    assert.deepEqual(calls, [{ args: ['install-skills', '--scope', 'project', '--agent', 'both'], cwd: dir }])
    const paths = aiMemorySkillPaths(dir)
    assert.deepEqual(paths, { claudePlugin: path.join(dir, '.claude'), codexSkillsRoot: path.join(dir, '.agents', 'skills') })
    assert.equal(JSON.parse(await readFile(path.join(paths.claudePlugin, '.claude-plugin', 'plugin.json'), 'utf8')).name, 'ai-memory')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('the Cursor plugin carries the hooks, MCP server and skills setup writes for Cursor, in cursor-agent plugin layout', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'noop-ai-memory-cursor-'))
  try {
    const skillsDir = path.join(dir, 'skills')
    await mkdir(path.join(skillsDir, '.agents', 'skills', 'ai-memory-retrieval'), { recursive: true })
    await writeFile(path.join(skillsDir, '.agents', 'skills', 'ai-memory-retrieval', 'SKILL.md'), 'skill')
    const plugin = path.join(dir, 'cursor-plugin')
    await writeAiMemoryCursorPlugin('/i/ai-memory', skillsDir, plugin)
    const read = async (file: string) => JSON.parse(await readFile(path.join(plugin, file), 'utf8'))
    assert.deepEqual(await read('.cursor-plugin/plugin.json'), { name: 'ai-memory', version: '1.0.0' })
    const hooks = await read('hooks/hooks.json')
    assert.deepEqual(Object.keys(hooks.hooks), [
      'sessionStart', 'sessionEnd', 'beforeSubmitPrompt', 'preToolUse', 'postToolUse', 'postToolUseFailure', 'preCompact', 'stop',
    ])
    assert.deepEqual(hooks.hooks.beforeSubmitPrompt, [
      { type: 'command', command: "'/i/ai-memory' hook --event user-prompt-submit --agent cursor --server-url http://127.0.0.1:49374", matcher: '' },
    ])
    assert.deepEqual((await read('.mcp.json')).mcpServers['ai-memory'].args, [
      'mcp-bridge', '--no-session-id', '--server-url', 'http://127.0.0.1:49374/mcp',
    ])
    assert.equal(await readFile(path.join(plugin, 'skills', 'ai-memory-retrieval', 'SKILL.md'), 'utf8'), 'skill')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test("ai-memory renders its own OpenCode plugin and Pi extension into Noop's files; OpenCode's binary leads PATH for the dialect probe", async () => {
  const calls: Array<{ binary: string; args: string[]; path: string | undefined }> = []
  const run: AiMemoryRunner = async (binary, args, env) => {
    calls.push({ binary, args, path: env.PATH })
    return { stdout: '', stderr: '' }
  }
  const binary = '/Users/me/Library/Application Support/Noop/ai-memory/ai-memory'
  await writeAiMemoryGeneratedPlugin({
    binary,
    agent: 'opencode',
    file: '/noop/ai-memory/opencode/ai-memory.ts',
    openCodeBinary: '/opt/opencode/bin/opencode',
    run,
  })
  await writeAiMemoryGeneratedPlugin({ binary, agent: 'pi', file: '/noop/ai-memory/pi/ai-memory-pi.ts', run })
  const install = (agent: string, file: string) =>
    ['install-hooks', '--agent', agent, '--apply', '--server-url', 'http://127.0.0.1:49374', '--config-file', file]
  assert.deepEqual(calls.map((call) => call.args), [
    install('opencode', '/noop/ai-memory/opencode/ai-memory.ts'),
    install('pi', '/noop/ai-memory/pi/ai-memory-pi.ts'),
  ])
  assert.ok(calls.every((call) => call.binary === binary))
  assert.equal(calls[0]!.path?.split(path.delimiter)[0], '/opt/opencode/bin')
  assert.equal(calls[1]!.path, process.env.PATH)
})

test("OpenCode and Pi get the generated plugin, ai-memory's MCP bridge and Noop's skills as launch overlays", () => {
  const binary = '/Users/me/Library/Application Support/Noop/ai-memory/ai-memory'
  assert.deepEqual(
    aiMemoryOpenCodeConfigOverlay({ binary, pluginFile: '/noop/ai-memory/opencode/ai-memory.ts', skillsDir: '/noop/ai-memory/skills' }),
    {
      plugin: ['file:///noop/ai-memory/opencode/ai-memory.ts'],
      mcp: {
        'ai-memory': {
          type: 'local',
          command: [binary, 'mcp-bridge', '--no-session-id', '--server-url', 'http://127.0.0.1:49374/mcp'],
          enabled: true,
        },
      },
      skills: { paths: ['/noop/ai-memory/skills/.agents/skills'] },
    }
  )
  assert.deepEqual(aiMemoryPiOverlay({ extensionFile: '/noop/ai-memory/pi/ai-memory-pi.ts', skillsDir: '/noop/ai-memory/skills' }), {
    extensions: ['/noop/ai-memory/pi/ai-memory-pi.ts'],
    skills: ['/noop/ai-memory/skills/.agents/skills'],
  })
})
