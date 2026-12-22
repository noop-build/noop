import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmod, mkdir, mkdtemp, realpath, rm, stat, utimes, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import type { LocalInProcessClient } from '@noop-build/local-runtime-host' with { 'resolution-mode': 'import' }
import { resolveNoopHome } from '../core/noop-home'
import { projectIdForRoot } from '../core/project-id'
import { AppServerClient, AppServerConnection, connectOrStartAppServer, shutdownAppServerDaemon } from './client'
import { DaemonAlreadyRunningError, startAppServerDaemon, type DaemonRuntimeHost, type StartRuntimeHost } from './daemon'
import type { AppServerRuntimeConfig, BotsSnapshot } from './protocol'

async function withHome(fn: (home: ReturnType<typeof resolveNoopHome>) => Promise<void>) {
  // Short root: the socket lives under homePath, and unix socket paths are limited to ~104 bytes on macOS.
  const root = await realpath(await mkdtemp(path.join(process.platform === 'win32' ? os.tmpdir() : '/tmp', 'noopd-')))
  try {
    await fn(resolveNoopHome({ env: { NOOP_HOME: root }, homePath: root }))
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

const runtimeConfig = (overrides: Partial<AppServerRuntimeConfig> = {}): AppServerRuntimeConfig => ({
  driver: { driverId: 'pi', binary: '/bin/false', binarySha256: '0'.repeat(64), home: '/tmp/pi-home' },
  additionalDrivers: [],
  universalDrivers: [],
  projects: [{ projectId: 'local-workspace', workspaceRoot: os.tmpdir() }],
  environment: { ...(process.env as Record<string, string>) },
  aiMemoryEnabled: false,
  host: {
    availableAgentIds: [],
    codexDefaultAccountRef: null,
    claudeDefaultAccountRef: null,
    claudeModels: {},
    cliModels: {},
    defaultModelRefs: {},
    projects: [],
    productBffUrl: null,
  },
  ...overrides,
})

/**
 * A stand-in App Server: answers the handshake and thread/start, and records
 * every thread/start it receives, which is what the daemon hands the runtime.
 */
function fakeRuntime(options: { activeThreadIds?: () => string[]; shutdown?: () => Promise<void> } = {}) {
  const threadStarts: Array<Record<string, unknown>> = []
  let hostsStarted = 0
  let hostsStopped = 0
  const start: StartRuntimeHost = async () => {
    hostsStarted += 1
    const host: DaemonRuntimeHost = {
      createInProcessClient(): LocalInProcessClient {
        let initialized = false
        return {
          async request(request) {
            const { id, method, params } = request as { id: string | number; method: string; params: Record<string, unknown> }
            if (method === 'initialize') {
              if (initialized) return { jsonrpc: '2.0', id, error: { code: 'invalid_request', message: 'Already initialized.' } } as never
              initialized = true
              return { jsonrpc: '2.0', id, result: { protocolVersion: '1', capabilities: { threads: true, turns: true } } } as never
            }
            if (!initialized) return { jsonrpc: '2.0', id, error: { code: 'not_initialized', message: 'Not initialized.' } } as never
            if (method === 'thread/start') {
              threadStarts.push(params)
              return { jsonrpc: '2.0', id, result: { threadId: `thread_${threadStarts.length}`, accepted: true } } as never
            }
            const active = options.activeThreadIds?.() ?? []
            if (method === 'thread/list') {
              return { jsonrpc: '2.0', id, result: { threads: threadStarts.map((_, index) => ({ threadId: `thread_${index + 1}` })) } } as never
            }
            if (method === 'thread/read') {
              const state = active.includes(String(params.threadId)) ? 'active' : 'idle'
              return { jsonrpc: '2.0', id, result: { thread: { threadId: params.threadId, status: { state, blockers: [] } } } } as never
            }
            return { jsonrpc: '2.0', id, error: { code: 'method_not_found', message: method } } as never
          },
          async notify() {},
          async waitForEvents() {},
          async close() {},
        }
      },
      async shutdown() {
        hostsStopped += 1
        await options.shutdown?.()
      },
    }
    return host
  }
  return { start, threadStarts, hostsStarted: () => hostsStarted, hostsStopped: () => hostsStopped }
}

async function initialize(client: AppServerClient) {
  await client.agentRequest('initialize', { protocolVersion: '1', clientInfo: { name: 'test', version: '0' } })
  client.notify('initialized', {})
}

test('one daemon per NOOP_HOME: a second refuses, and a socket left by a killed daemon is reclaimed', async () => {
  await withHome(async (home) => {
    const socketPath = home.run.appServerSocket
    const first = await startAppServerDaemon({ home })
    await assert.rejects(startAppServerDaemon({ home }), DaemonAlreadyRunningError)
    assert.equal((await stat(socketPath)).mode & 0o777, 0o600)
    await first.close('test')

    // A process that dies with SIGKILL leaves its socket file behind.
    const holder = spawn(process.execPath, [
      '-e',
      `require('net').createServer().listen(${JSON.stringify(socketPath)}, () => process.kill(process.pid, 'SIGKILL'))`,
    ])
    await new Promise((resolve) => holder.once('exit', resolve))
    assert.ok((await stat(socketPath)).isSocket(), 'the killed process left its socket file')

    const second = await startAppServerDaemon({ home })
    const client = await AppServerClient.connect(socketPath)
    const status = await client.request('daemon/status', {})
    assert.equal(status.pid, process.pid)
    assert.equal(status.runtime.state, 'unconfigured')
    client.close()
    await second.close('test')
    await assert.rejects(stat(socketPath), /ENOENT/)
  })
})

test('daemon/shutdown stops the daemon and removes its socket', async () => {
  await withHome(async (home) => {
    const daemon = await startAppServerDaemon({ home })
    const client = await AppServerClient.connect(home.run.appServerSocket)
    await client.request('daemon/shutdown', {})
    await daemon.closed
    await assert.rejects(stat(home.run.appServerSocket), /ENOENT/)
  })
})

test('a new client waits for the daemon to drain before starting its replacement', { timeout: 6_000 }, async () => {
  await withHome(async (home) => {
    let finishDrain!: () => void
    const drain = new Promise<void>(resolve => { finishDrain = resolve })
    let startedDraining!: () => void
    const draining = new Promise<void>(resolve => { startedDraining = resolve })
    const runtime = fakeRuntime({ shutdown: async () => { startedDraining(); await drain } })
    const daemon = await startAppServerDaemon({ home, startRuntimeHost: runtime.start })
    let drained = false
    void daemon.closed.then(() => { drained = true })
    const client = await AppServerClient.connect(daemon.socketPath)
    let replacement: Promise<AppServerClient> | undefined
    try {
      await client.request('runtime/configure', { config: runtimeConfig() })
      const { version } = await client.request('daemon/status', {})
      await client.request('daemon/shutdown', {})
      await draining

      const probe = await AppServerClient.connect(daemon.socketPath)
      try {
        await assert.rejects(probe.request('runtime/stop', {}), { code: 'daemon_draining' })
        replacement = connectOrStartAppServer({
          socketPath: daemon.socketPath,
          logFile: home.run.appServerLog,
          version,
          launch: () => {
            assert.ok(drained, 'the old daemon released its socket before the replacement started')
            return {
              command: process.execPath,
              args: [path.join(__dirname, '..', '..', 'bin', 'noop.mjs'), 'app-server'],
              env: { ...process.env, HOME: home.root, NOOP_HOME: home.root, NOOP_APP_SERVER_DISCOVERY: '0' },
            }
          },
        })
        while ((await probe.request('daemon/status', {})).connections < 3) await delay(5)
      } finally {
        finishDrain()
      }
      assert.notEqual((await (await replacement).request('daemon/status', {})).pid, process.pid)
    } finally {
      finishDrain()
      await daemon.close('test')
      const next = await replacement?.catch(() => null)
      if (next) assert.ok(await shutdownAppServerDaemon(next))
    }
  })
})

test('idle shutdown waits for clients, enabled schedules and active turns before draining', { timeout: 12_000 }, async () => {
  await withHome(async (home) => {
    let active: string[] = []
    const runtime = fakeRuntime({ activeThreadIds: () => active })
    const daemon = await startAppServerDaemon({ home, startRuntimeHost: runtime.start, idleShutdownMs: 50 })
    const clients: AppServerClient[] = []
    try {
      const first = await AppServerClient.connect(daemon.socketPath)
      clients.push(first)
      await first.request('runtime/configure', { config: runtimeConfig() })
      await initialize(first)
      const { threadId } = await first.agentRequest<{ threadId: string }>('thread/start', { cwd: os.tmpdir(), idempotencyKey: 'k' })

      // Allow two idle checks in each state. A socket stat does not connect a client.
      await delay(2_100)
      assert.equal(runtime.hostsStopped(), 0, 'a connected client keeps the runtime alive')
      await first.request('schedule/save', {
        threadId, text: 'Review the task status.', enabled: true, time: new Date(Date.now() + 60_000).toISOString(),
      })
      first.close()
      await delay(2_100)
      assert.ok((await stat(daemon.socketPath)).isSocket(), 'an enabled schedule keeps the daemon alive')

      const next = await AppServerClient.connect(daemon.socketPath)
      clients.push(next)
      const [schedule] = await next.request('schedule/list', {})
      await next.request('schedule/save', { ...schedule!, enabled: false })
      active = [threadId]
      next.close()
      await delay(2_100)
      assert.ok((await stat(daemon.socketPath)).isSocket(), 'an active turn keeps the daemon alive')

      active = []
      assert.deepEqual(await daemon.closed, { drained: true })
      assert.equal(runtime.hostsStopped(), 1)
      await assert.rejects(stat(daemon.socketPath), { code: 'ENOENT' })
    } finally {
      for (const client of clients) client.close()
      await daemon.close('test')
    }
  })
})

test('bot CRUD over the socket notifies every client of the change', async () => {
  await withHome(async (home) => {
    const daemon = await startAppServerDaemon({ home })
    const writer = await AppServerClient.connect(home.run.appServerSocket)
    const watcher = await AppServerClient.connect(home.run.appServerSocket)
    const seen: BotsSnapshot[] = []
    watcher.on('bot/changed', (snapshot) => seen.push(snapshot))
    const nextChange = () =>
      new Promise<BotsSnapshot>((resolve) => {
        const off = watcher.on('bot/changed', (snapshot) => {
          off()
          resolve(snapshot)
        })
      })

    let change = nextChange()
    const bot = await writer.request('bot/create', {
      input: { name: 'Reviewer', charter: 'Reviews diffs.', harness: 'claude', createdBy: 'user' },
    })
    assert.deepEqual((await change).bots.map((b) => b.name), ['Reviewer'])

    change = nextChange()
    await writer.request('bot/update', { botId: bot.botId, patch: { charter: 'Reviews diffs carefully.' } })
    assert.equal((await change).bots[0]!.charter, 'Reviews diffs carefully.')
    assert.equal((await watcher.request('bot/get', { botId: bot.botId }))?.charter, 'Reviews diffs carefully.')

    change = nextChange()
    await writer.request('bot/delete', { botId: bot.botId })
    assert.deepEqual((await change).bots, [])
    assert.deepEqual((await writer.request('bot/list', {})).bots, [])

    await assert.rejects(
      writer.request('bot/create', { input: { name: '', harness: 'claude', createdBy: 'user' } as never }),
      (error: Error & { code?: unknown }) => error.code === 'invalid_request'
    )
    assert.equal(seen.length, 3)
    writer.close()
    watcher.close()
    await daemon.close('test')
  })
})

test('thread/start with botId runs in the bot folder with its instructions, records the bot, and never restarts the runtime', async () => {
  await withHome(async (home) => {
    const runtime = fakeRuntime()
    const daemon = await startAppServerDaemon({ home, startRuntimeHost: runtime.start })
    const client = await AppServerClient.connect(home.run.appServerSocket)
    assert.equal((await client.request('runtime/configure', { config: runtimeConfig() })).state, 'running')
    await initialize(client)
    const bot = await client.request('bot/create', {
      input: { name: 'Gardener', charter: 'Keeps the docs tidy.', harness: 'codex', createdBy: 'user' },
    })

    const started = await client.agentRequest<{ threadId: string }>('thread/start', {
      botId: bot.botId,
      // A client cannot put a bot's chat anywhere else.
      projectId: 'local-other-folder',
      cwd: os.tmpdir(),
      accountRef: 'acct-local-codex',
      aiMemoryEnv: { AI_MEMORY_WORKSPACE: 'from-the-client' },
      idempotencyKey: 'k1',
    })

    const [params] = runtime.threadStarts
    const folder = path.join(home.root, 'bots', bot.botId, 'workspace')
    assert.equal(params!.cwd, folder)
    assert.ok((await stat(folder)).isDirectory())
    assert.equal(params!.projectId, projectIdForRoot(folder))
    assert.match(String(params!.instructions), /Gardener/)
    assert.match(String(params!.instructions), /Keeps the docs tidy\./)
    assert.equal(params!.botId, undefined)
    assert.equal(params!.aiMemoryEnv, undefined, 'a client never chooses the ai-memory env')
    assert.equal((await client.request('bot/list', {})).threadBots[started.threadId], bot.botId)

    // A second bot chat starts on the same runtime.
    await client.agentRequest('thread/start', { botId: bot.botId, idempotencyKey: 'k2' })
    assert.equal(runtime.hostsStarted(), 1)
    client.close()
    await daemon.close('test')
  })
})

test('a client keeps working across a runtime restart without a new handshake', async () => {
  await withHome(async (home) => {
    const runtime = fakeRuntime()
    const daemon = await startAppServerDaemon({ home, startRuntimeHost: runtime.start })
    const desktop = await AppServerClient.connect(home.run.appServerSocket)
    await desktop.request('runtime/configure', { config: runtimeConfig() })
    const cli = await AppServerClient.connect(home.run.appServerSocket)
    await initialize(cli)
    await desktop.request('runtime/configure', { config: runtimeConfig() })
    assert.equal(runtime.hostsStarted(), 2)
    const started = await cli.agentRequest<{ threadId: string }>('thread/start', { cwd: os.tmpdir(), idempotencyKey: 'k' })
    assert.equal(started.threadId, 'thread_1')
    // A repeated handshake is answered, not refused.
    await initialize(cli)
    desktop.close()
    cli.close()
    await daemon.close('test')
  })
})

test('Desktop’s connection reconnects to a restarted daemon and runs its setup again', async () => {
  await withHome(async (home) => {
    const socketPath = home.run.appServerSocket
    let daemon = await startAppServerDaemon({ home })
    const connected: boolean[] = []
    const connection = new AppServerConnection({
      connect: async () => {
        try {
          return await AppServerClient.connect(socketPath)
        } catch {
          daemon = await startAppServerDaemon({ home })
          return await AppServerClient.connect(socketPath)
        }
      },
      onConnected: async (_client, reconnect) => {
        connected.push(reconnect)
      },
    })
    const first = await connection.client()
    await first.request('bot/create', { input: { name: 'Scout', harness: 'claude', createdBy: 'user' } })

    // The daemon dies (Activity Monitor, a crash): the next client is a new connection to a new daemon.
    await daemon.close('killed')
    await new Promise<void>((resolve) => first.onClose(resolve))
    const second = await connection.client()
    assert.notEqual(second, first)
    assert.deepEqual(connected, [false, true])
    assert.deepEqual((await second.request('bot/list', {})).bots.map((b) => b.name), ['Scout'])
    connection.close()
    await daemon.close('test')
  })
})

test('the real runtime host restarts in-process on reconfigure (the store lock is released)', async () => {
  await withHome(async (home) => {
    const fakePi = path.join(home.root, 'fake-pi.mjs')
    const body = '#!/usr/bin/env node\nprocess.exit(0)\n'
    await writeFile(fakePi, body)
    await chmod(fakePi, 0o755)
    const config = runtimeConfig({
      driver: {
        driverId: 'pi',
        binary: fakePi,
        binarySha256: createHash('sha256').update(body).digest('hex'),
        home: path.join(home.root, 'pi-home'),
      },
      projects: [{ projectId: 'local-workspace', workspaceRoot: home.root }],
    })
    const daemon = await startAppServerDaemon({ home })
    const client = await AppServerClient.connect(home.run.appServerSocket)
    assert.deepEqual(await client.request('runtime/configure', { config }), { state: 'running', configuredBy: 'desktop' })
    await initialize(client)
    assert.deepEqual(await client.request('runtime/configure', { config }), { state: 'running', configuredBy: 'desktop' })
    const listed = await client.agentRequest<{ threads: unknown[] }>('thread/list', {})
    assert.deepEqual(listed.threads, [])
    client.close()
    await daemon.close('test')
  })
})

test('one daemon per NOOP_HOME: a second one is refused before it touches the state', async () => {
  await withHome(async (home) => {
    const first = await startAppServerDaemon({ home })
    // Every daemon start rewrites the noop-orch shim; an old mtime shows nobody did.
    const shim = path.join(home.runtime.localDesktop.state, 'orchestration-bin', 'noop-orch')
    const old = new Date('2020-01-01T00:00:00Z')
    await utimes(shim, old, old)
    await assert.rejects(startAppServerDaemon({ home }), DaemonAlreadyRunningError)
    assert.equal((await stat(shim)).mtimeMs, old.getTime())
    await first.close('test')
  })
})

test('daemon/shutdown closes within the deadline even when the runtime never finishes draining', async () => {
  await withHome(async (home) => {
    const runtime = fakeRuntime({ shutdown: () => new Promise(() => undefined) })
    const daemon = await startAppServerDaemon({
      home,
      startRuntimeHost: runtime.start,
      shutdownDeadlineMs: 200,
    })
    const client = await AppServerClient.connect(home.run.appServerSocket)
    await client.request('runtime/configure', { config: runtimeConfig() })
    const started = Date.now()
    await client.request('daemon/shutdown', {})
    assert.deepEqual(await daemon.closed, { drained: false })
    assert.ok(Date.now() - started < 2_000, `shutdown took ${Date.now() - started}ms`)
    await assert.rejects(stat(home.run.appServerSocket), /ENOENT/)
    // The socket is released: the next daemon starts.
    await (await startAppServerDaemon({ home })).close('test')
  })
})

test('Desktop relaunching on a running daemon keeps its runtime when the config is the same or a turn is running', async () => {
  await withHome(async (home) => {
    let active: string[] = []
    const runtime = fakeRuntime({ activeThreadIds: () => active })
    const daemon = await startAppServerDaemon({ home, startRuntimeHost: runtime.start })
    const first = await AppServerClient.connect(home.run.appServerSocket)
    await first.request('runtime/configure', { config: runtimeConfig() })
    await initialize(first)
    const { threadId } = await first.agentRequest<{ threadId: string }>('thread/start', { cwd: os.tmpdir(), idempotencyKey: 'k' })
    first.close()

    // Desktop was force-quit; the next launch configures the daemon it finds.
    const relaunched = await AppServerClient.connect(home.run.appServerSocket)
    assert.equal((await relaunched.request('runtime/configure', { config: runtimeConfig(), reuse: true })).state, 'running')
    assert.equal(runtime.hostsStopped(), 0, 'the same config does not restart the runtime')

    active = [threadId]
    assert.deepEqual(await relaunched.request('runtime/active-threads', {}), { threadIds: [threadId] })
    const changed = runtimeConfig({ projects: [{ projectId: 'another-project', workspaceRoot: home.root }] })
    assert.equal((await relaunched.request('runtime/configure', { config: changed, reuse: true })).state, 'running')
    assert.equal(runtime.hostsStopped(), 0, 'a new config waits while a turn runs')

    active = []
    await relaunched.request('runtime/configure', { config: changed, reuse: true })
    assert.equal(runtime.hostsStopped(), 1, 'an idle runtime restarts with the new config')
    assert.equal(runtime.hostsStarted(), 2)
    relaunched.close()
    await daemon.close('test')
  })
})

test('an app of another build replaces the running daemon even while a turn runs (an update)', async () => {
  await withHome(async (home) => {
    const runtime = fakeRuntime({ activeThreadIds: () => ['thread_1'] })
    const old = await startAppServerDaemon({ home, startRuntimeHost: runtime.start })
    const first = await AppServerClient.connect(home.run.appServerSocket)
    await first.request('runtime/configure', { config: runtimeConfig() })
    await initialize(first)
    await first.agentRequest('thread/start', { cwd: os.tmpdir(), idempotencyKey: 'k' })

    // The updated app connects: the old daemon is stopped and a daemon of the new build serves.
    const updated = await connectOrStartAppServer({
      socketPath: home.run.appServerSocket,
      logFile: home.run.appServerLog,
      version: 'updated-build',
      launch: () => ({
        command: process.execPath,
        args: [path.join(__dirname, '..', '..', 'bin', 'noop.mjs'), 'app-server'],
        // HOME too: the launched daemon derives its socket from the user's home, as withHome does.
        env: { ...process.env, HOME: home.root, NOOP_HOME: home.root, NOOP_APP_SERVER_DISCOVERY: '0' },
      }),
    })
    await old.closed
    const status = await updated.request('daemon/status', {})
    assert.notEqual(status.pid, process.pid, 'a new daemon process serves the socket')
    assert.ok(await shutdownAppServerDaemon(updated))
  })
})

test('self-discovery never replaces the config Desktop sends while it runs', async () => {
  await withHome(async (home) => {
    const runtime = fakeRuntime()
    let finishDiscovery!: () => void
    const discovered = new Promise<void>((resolve) => {
      finishDiscovery = resolve
    })
    const daemon = await startAppServerDaemon({
      home,
      startRuntimeHost: runtime.start,
      discoverRuntimeConfig: async () => {
        await discovered
        return runtimeConfig()
      },
    })
    const cli = await AppServerClient.connect(home.run.appServerSocket)
    const desktop = await AppServerClient.connect(home.run.appServerSocket)
    // The CLI needs the runtime first; Desktop's config arrives while discovery runs.
    const cliHandshake = initialize(cli)
    await new Promise((resolve) => setTimeout(resolve, 50))
    const configured = desktop.request('runtime/configure', { config: runtimeConfig() })
    finishDiscovery()
    await Promise.all([cliHandshake, configured])
    const status = await desktop.request('daemon/status', {})
    assert.deepEqual(status.runtime, { state: 'running', configuredBy: 'desktop' })
    cli.close()
    desktop.close()
    await daemon.close('test')
  })
})

test('a runtime start moves each bot chat outside its bot folder into it, and leaves every other chat alone', async () => {
  await withHome(async (home) => {
    // A stand-in App Server that keeps each thread's project and applies thread/resume's move.
    const threads = new Map<string, { projectId: string }>()
    const resumes: Array<Record<string, unknown>> = []
    let hostsStarted = 0
    const start: StartRuntimeHost = async () => {
      hostsStarted += 1
      return {
        createInProcessClient(): LocalInProcessClient {
          return {
            async request(request) {
              const { id, method, params } = request as { id: string | number; method: string; params: Record<string, unknown> }
              const ok = (result: unknown) => ({ jsonrpc: '2.0', id, result }) as never
              if (method === 'initialize') return ok({ protocolVersion: '1', capabilities: {} })
              if (method === 'thread/start') {
                const threadId = `thread_${threads.size + 1}`
                threads.set(threadId, { projectId: String(params.projectId) })
                return ok({ threadId, accepted: true })
              }
              if (method === 'thread/list') return ok({ threads: [...threads.keys()].map((threadId) => ({ threadId })) })
              if (method === 'thread/read') {
                return ok({ thread: { threadId: params.threadId, ...threads.get(String(params.threadId)), status: { state: 'idle', blockers: [] } } })
              }
              if (method === 'thread/resume') {
                resumes.push(params)
                threads.get(String(params.threadId))!.projectId = String(params.projectId)
                return ok({ threadId: params.threadId, accepted: true })
              }
              return { jsonrpc: '2.0', id, error: { code: 'method_not_found', message: method } } as never
            },
            async notify() {},
            async waitForEvents() {},
            async close() {},
          }
        },
        async shutdown() {},
      }
    }
    const daemon = await startAppServerDaemon({ home, startRuntimeHost: start })
    const client = await AppServerClient.connect(home.run.appServerSocket)
    await client.request('runtime/configure', { config: runtimeConfig() })
    await initialize(client)
    const bot = await client.request('bot/create', { input: { name: 'Gardener', harness: 'claude', createdBy: 'user' } })
    const old = await client.agentRequest<{ threadId: string }>('thread/start', { botId: bot.botId, idempotencyKey: 'old' })
    const atHome = await client.agentRequest<{ threadId: string }>('thread/start', { botId: bot.botId, idempotencyKey: 'home' })
    const botless = await client.agentRequest<{ threadId: string }>('thread/start', { projectId: 'old-repo', cwd: os.tmpdir(), idempotencyKey: 'botless' })
    const botFolder = await realpath(path.join(home.root, 'bots', bot.botId, 'workspace'))
    const botProjectId = projectIdForRoot(botFolder)
    assert.equal(threads.get(atHome.threadId)!.projectId, botProjectId)
    // A bot chat from before bots: its project is a user's repo.
    threads.get(old.threadId)!.projectId = 'old-repo'

    await client.request('runtime/configure', { config: runtimeConfig({ projects: [{ projectId: 'other', workspaceRoot: home.root }] }) })
    assert.equal(hostsStarted, 2)
    assert.deepEqual(
      resumes.map(({ threadId, projectId, cwd }) => ({ threadId, projectId, cwd })),
      [{ threadId: old.threadId, projectId: botProjectId, cwd: botFolder }]
    )
    assert.equal(threads.get(old.threadId)!.projectId, botProjectId)
    assert.equal(threads.get(atHome.threadId)!.projectId, botProjectId)
    assert.equal(threads.get(botless.threadId)!.projectId, 'old-repo')

    // Every chat is home now: the next start moves nothing.
    await client.request('runtime/configure', { config: runtimeConfig() })
    assert.equal(hostsStarted, 3)
    assert.equal(resumes.length, 1)
    client.close()
    await daemon.close('test')
  })
})

test('a runtime start leaves a bot chat with a recorded work folder (recruit --repo) where it is', async () => {
  await withHome(async (home) => {
    const workFolder = path.join(home.root, 'repo')
    await mkdir(workFolder)
    // The team member's thread (thread_1 in the stand-in below) has a recorded work folder.
    await mkdir(home.runtime.localDesktop.state, { recursive: true })
    const at = new Date().toISOString()
    await writeFile(
      path.join(home.runtime.localDesktop.state, 'teams.json'),
      JSON.stringify({
        version: 1,
        sequence: 0,
        teams: [{ teamId: 'team-1', leaderThreadId: 'leader', projectId: 'p', createdAt: at, endedAt: at, loopHeld: false, memberDeliveries: 0 }],
        members: [
          {
            name: 'Gardener-worker', teamId: 'team-1', role: 'member', botId: 'gardener', temporary: false, agentId: 'claude',
            modelRef: null, accountRef: null, threadId: 'thread_1', projectId: '', lifecycle: 'stopped', assignment: null,
            lastError: null, report: null, deliveries: 1, lastFinishedStopKey: null, createdAt: at, updatedAt: at,
            workFolder: { folder: workFolder },
          },
        ],
        messages: [],
        lineage: {},
      })
    )
    const threads = new Map<string, { projectId: string }>()
    const resumes: Array<Record<string, unknown>> = []
    const start: StartRuntimeHost = async () => ({
      createInProcessClient(): LocalInProcessClient {
        return {
          async request(request) {
            const { id, method, params } = request as { id: string | number; method: string; params: Record<string, unknown> }
            const ok = (result: unknown) => ({ jsonrpc: '2.0', id, result }) as never
            if (method === 'initialize') return ok({ protocolVersion: '1', capabilities: {} })
            if (method === 'thread/start') {
              const threadId = `thread_${threads.size + 1}`
              threads.set(threadId, { projectId: String(params.projectId) })
              return ok({ threadId, accepted: true })
            }
            if (method === 'thread/list') return ok({ threads: [...threads.keys()].map((threadId) => ({ threadId })) })
            if (method === 'thread/read') {
              return ok({ thread: { threadId: params.threadId, ...threads.get(String(params.threadId)), status: { state: 'idle', blockers: [] } } })
            }
            if (method === 'thread/resume') {
              resumes.push(params)
              return ok({ threadId: params.threadId, accepted: true })
            }
            return { jsonrpc: '2.0', id, error: { code: 'method_not_found', message: method } } as never
          },
          async notify() {},
          async waitForEvents() {},
          async close() {},
        }
      },
      async shutdown() {},
    })
    const daemon = await startAppServerDaemon({ home, startRuntimeHost: start })
    const client = await AppServerClient.connect(home.run.appServerSocket)
    await client.request('runtime/configure', { config: runtimeConfig() })
    await initialize(client)
    const bot = await client.request('bot/create', { input: { name: 'Gardener', harness: 'claude', createdBy: 'user' } })
    assert.equal(bot.botId, 'gardener')
    const member = await client.agentRequest<{ threadId: string }>('thread/start', { botId: bot.botId, idempotencyKey: 'member' })
    assert.equal(member.threadId, 'thread_1')
    // It runs in its work folder's own project, outside the bot folder.
    threads.get(member.threadId)!.projectId = `cwd:${Buffer.from(workFolder).toString('hex')}`

    await client.request('runtime/configure', { config: runtimeConfig({ projects: [{ projectId: 'other', workspaceRoot: home.root }] }) })
    assert.deepEqual(resumes, [])
    client.close()
    await daemon.close('test')
  })
})
