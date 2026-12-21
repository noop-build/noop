import { ScheduledMessages } from './schedules'
import { randomUUID } from 'node:crypto'
import { chmod, mkdir, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises'
import net from 'node:net'
import path from 'node:path'
import type { Readable, Writable } from 'node:stream'
import type {
  LocalInProcessClient,
  LocalRuntimeHost,
  LocalRuntimeHostConfig,
} from '@noop-build/local-runtime-host' with { 'resolution-mode': 'import' }
import type {
  AgentProtocolEvent,
  AgentThread,
  SessionMcpResolver,
} from '@noop-build/agent-runtime-contracts' with { 'resolution-mode': 'import' }
import { isAgentHarnessId } from '@noop-build/unified-agent-runtime/catalog'
import { readHarnessMcpServerNames } from '@noop-build/unified-agent-runtime/unifier'
import type { AiMemoryServer } from '../core/ai-memory'
import { approvalRulesFilePath, listApprovalRules, removeApprovalRule } from '../core/approval-rules'
import {
  BOT_TEMPLATES,
  BotNotFoundError,
  BotValidationError,
  DesktopBotService,
  type CreateBotInput,
  type MemoryOperation,
  type MemoryTarget,
  type MemoryWriteContext,
  type UpdateBotPatch,
} from '../core/bots'
import type { NoopHome } from '../core/noop-home'
import { readClaudeLimits, readClaudeUsage } from '../core/claude-usage'
import { harnessAccountRef } from '../core/orchestration-coordinator'
import { VAULT_INSTRUCTIONS } from '../core/orchestration-prompts'
import { projectIdForRoot } from '../core/project-id'
import type { ReviewTarget } from '../core/review'
import { SidebarStore } from '../core/sidebar-store'
import type { ThreadRecapSyncRequest } from '../core/thread-recap-service'
import { isDesktopLocalAgentId } from '../shared/local-agents'
import { hostMcpWorkspaceKey, type HostMcpCredentials, type HostMcpServer } from '../core/mcp-servers/types'
import { DaemonAiMemory } from './ai-memory-host'
import { HostMcpRelay, hostMcpServersForSession, readHostMcpServerList, type NoopCliLaunch } from './host-mcp'
import { assertSocketPathFits, NOOP_BUILD_VERSION, socketAnswers } from './client'
import { JsonlPeer, type JsonRpcIncoming, type JsonRpcResponse } from './jsonl-peer'
import { OrchestrationHost } from './orchestration-host'
import type {
  AppServerDaemonMethod,
  AppServerDaemonNotifications,
  AppServerDaemonNotification,
  AppServerRuntimeConfig,
  AppServerRuntimeState,
  BotsSnapshot,
  DaemonResult,
  HostContext,
  LineageInput,
  RuntimeConfigSource,
  WatchEndReason,
} from './protocol'

/** The part of LocalRuntimeHost the daemon drives (tests inject a fake). */
export type DaemonRuntimeHost = Pick<LocalRuntimeHost, 'createInProcessClient' | 'shutdown'>

export type StartRuntimeHost = (input: {
  config: AppServerRuntimeConfig
  stateDirectory: string
  orchestrationBridge: NonNullable<LocalRuntimeHostConfig['orchestrationBridge']>
  approvalRulesFile: string
  unifiedSkillsRoot: string
  /** The host MCP servers for each agent session. */
  resolveSessionMcpServers: SessionMcpResolver
}) => Promise<DaemonRuntimeHost>

export type AppServerDaemonOptions = {
  /**
   * The daemon serves `home.run.appServerSocket`, which is also the
   * one-daemon-per-NOOP_HOME lock: a second daemon fails start with
   * DaemonAlreadyRunningError before touching any state.
   */
  home: NoopHome
  startRuntimeHost?: StartRuntimeHost
  /**
   * The config used when a client needs the runtime before anyone configured
   * it (a daemon the CLI started). A daemon Desktop started has none: only
   * Desktop configures it.
   */
  discoverRuntimeConfig?: () => Promise<AppServerRuntimeConfig>
  /** Tests shorten it: how long shutdown may drain before the daemon closes anyway. */
  shutdownDeadlineMs?: number
  /** Tests shorten the idle window without changing the daemon's default. */
  idleShutdownMs?: number
  /** Tests stub ai-memory's binary and server. */
  aiMemory?: { binary?: () => Promise<string>; server?: AiMemoryServer }
  /** Tests pass 0: how long a settled leader turn waits before team messages (the coordinator's userInputGraceMs). */
  userInputGraceMs?: number
}

export type AppServerDaemon = {
  readonly socketPath: string
  /** Serves one more connection over a stream pair (`--listen stdio://`). */
  serveStreams(input: Readable, output: Writable): JsonlPeer
  /** Resolves once the daemon has shut down (daemon/shutdown or close()); `drained` is false when the deadline cut the drain short. */
  readonly closed: Promise<{ drained: boolean }>
  close(reason: string): Promise<{ drained: boolean }>
}

export class DaemonAlreadyRunningError extends Error {
  constructor(readonly socketPath: string) {
    super(`Another noop app-server is already running on ${socketPath}.`)
    this.name = 'DaemonAlreadyRunningError'
  }
}

const SHUTDOWN_DEADLINE_MS = 10_000
const IDLE_SHUTDOWN_MS = 5 * 60_000
const BUSY_IDLE_CHECK_MS = 30_000

class DaemonRequestError extends Error {
  constructor(
    readonly code: string,
    message: string
  ) {
    super(message)
  }
}

type AgentLink = {
  host: DaemonRuntimeHost
  client: LocalInProcessClient
  /** The handshake on this host (the client's own or a replay); null until there is one. */
  initialize: Promise<JsonRpcResponse> | null
  initializedSent: boolean
}

type Connection = {
  id: string
  peer: JsonlPeer
  agent: AgentLink | null
  /** The connection's last `initialize`, replayed to a restarted runtime so the client never notices. */
  initializeParams: unknown
  watches: Map<string, AbortController>
}

type Handler<M extends AppServerDaemonMethod> = (
  params: Record<string, unknown>,
  connection: Connection
) => Promise<DaemonResult<M>>

const RUNTIME_GENERATION_FILE = 'runtime-generation.json'
const USER_WRITE: MemoryWriteContext = { actor: { kind: 'user' } }

type BoundSocket = {
  server: net.Server
  /** Hands each connection, including those that arrived while the state loaded, to the daemon. */
  serve(serve: (socket: net.Socket) => void): void
  /** Removes the socket file, unless another daemon already serves a new one at this path. */
  release(): Promise<void>
}

export async function startAppServerDaemon(options: AppServerDaemonOptions): Promise<AppServerDaemon> {
  const socketPath = options.home.run.appServerSocket
  assertSocketPathFits(socketPath)
  let serve!: (serve: (socket: net.Socket) => void) => void
  let failed!: () => void
  const ready = new Promise<(socket: net.Socket) => void>((resolve, reject) => {
    serve = resolve
    failed = reject
  })
  ready.catch(() => undefined)
  const server = net.createServer((socket) => {
    ready.then(
      (handle) => handle(socket),
      () => socket.destroy()
    )
  })
  // The socket is NOOP_HOME's lock: it is bound before any state is read or written.
  const socketInode = await listenExclusive(server, socketPath)
  const bound: BoundSocket = {
    server,
    serve,
    release: async () => {
      if (socketInode !== null && (await stat(socketPath).catch(() => null))?.ino === socketInode) {
        await rm(socketPath, { force: true })
      }
    },
  }
  try {
    return await startBoundDaemon(options, bound)
  } catch (error) {
    failed()
    server.close()
    await bound.release()
    throw error
  }
}

/** The daemon, once it holds NOOP_HOME's socket (everything below reads or writes that state). */
async function startBoundDaemon(options: AppServerDaemonOptions, bound: BoundSocket): Promise<AppServerDaemon> {
  const { home } = options
  const socketPath = home.run.appServerSocket
  const stateDirectory = home.runtime.localDesktop.state
  await mkdir(stateDirectory, { recursive: true, mode: 0o700 })
  const startRuntimeHost = options.startRuntimeHost ?? startLocalRuntimeHost
  const connections = new Set<Connection>()
  let desktop: JsonlPeer | undefined
  let aiMemoryEnabled = false
  /** The config the running (or last started) runtime got; its host context is refreshed by host/update-context. */
  let runtimeConfig: AppServerRuntimeConfig | null = null
  /** The newest host context a client sent (runtime/configure or host/update-context), whichever arrived last. */
  let hostContext: HostContext | null = null
  let discovery: Promise<unknown> | null = null
  let runtimeState: AppServerRuntimeState = { state: 'unconfigured' }
  let host: DaemonRuntimeHost | null = null
  let hostGeneration = 0
  let runtimeOperation: Promise<unknown> = Promise.resolve()
  let shuttingDown: Promise<{ drained: boolean }> | null = null
  let pendingWork = 0
  let idleWindow: { confirmedIdle: boolean; checkAt: number } | null = null
  let checkingIdle = false
  let resolveClosed!: (outcome: { drained: boolean }) => void
  const closed = new Promise<{ drained: boolean }>((resolve) => {
    resolveClosed = resolve
  })

  const broadcast = <N extends AppServerDaemonNotification>(method: N, params: AppServerDaemonNotifications[N]) => {
    for (const connection of connections) connection.peer.notify(method, params)
  }

  const bots = new DesktopBotService({
    root: home.root,
    stateDirectory,
    onChange: () => {
      void botsSnapshot()
        .then((snapshot) => broadcast('bot/changed', snapshot))
        .catch((error) => console.error('[app-server] bot snapshot failed', error))
    },
    onMemoryEvent: (event) => broadcast('memory/event', event),
    aiMemoryEnabled: () => aiMemoryEnabled,
  })
  await bots.initialize()
  const sidebar = new SidebarStore(stateDirectory)
  const aiMemory = new DaemonAiMemory({
    home,
    onWarning: (warning) => broadcast('ai-memory/changed', { warning }),
    ...options.aiMemory,
  })
  const claudeBinary = () => runtimeConfig
    ? [runtimeConfig.driver, ...runtimeConfig.additionalDrivers].find(driver => driver.driverId === 'claude')?.binary
    : undefined
  const schedules = new ScheduledMessages(
    stateDirectory,
    (method, params) => method === 'turn/start'
      ? orchestration.coordinator.withUserTurn(String(params.threadId), () => internalCall(method, params))
      : internalCall(method, params),
    async id => Boolean((await sidebar.get()).archivedThreadIds[id])
  )
  await schedules.load()
  const orchestration: OrchestrationHost = new OrchestrationHost({
    home,
    stateDirectory,
    bots,
    schedules,
    vault: async request => {
      if (!desktop || desktop.closed) throw new Error('Open Noop Desktop to use Vault.')
      return desktop.request<Record<string, unknown>>('vault/request', request)
    },
    claudeLimits: () => readClaudeLimits(claudeBinary()),
    sidebar,
    sidebarChanged: (state) => broadcast('sidebar/changed', state),
    broadcast,
    agentCall: (method, params) => internalCall(method, params),
    watchEvents: async ({ threadId, cursor, signal, onEvents }) => {
      const client = await internalClient()
      await pumpEvents(client, threadId, cursor ?? '0', signal, (events, next) => onEvents({ cursor: next, events }))
    },
    context: () => (runtimeConfig ? { host: runtimeConfig.host, primaryDriverId: runtimeConfig.driver.driverId } : null),
    botProject,
    projectRoot,
    cursorStrictGuard: process.env.NOOP_CURSOR_STRICT_GUARD === '1',
    ...(options.userInputGraceMs !== undefined ? { userInputGraceMs: options.userInputGraceMs } : {}),
  })
  await orchestration.initialize()

  // ---- host MCP servers: the list file, the credentials Desktop sends, the relay ----

  let hostMcpServers: HostMcpServer[] = []
  let hostMcpCredentials: HostMcpCredentials = {}
  async function reloadHostMcpServers() {
    hostMcpServers = await readHostMcpServerList(home.root).catch((error) => {
      console.error(`[app-server] could not read the host MCP server list: ${error instanceof Error ? error.message : String(error)}`)
      return hostMcpServers
    })
  }
  await reloadHostMcpServers()
  const mcpRelay = new HostMcpRelay({
    servers: () => hostMcpServers,
    credentials: () => hostMcpCredentials,
    onOAuthRefreshed: (serverId, oauth) => {
      hostMcpCredentials = { ...hostMcpCredentials, [serverId]: { ...hostMcpCredentials[serverId], oauth } }
      broadcast('mcp-servers/oauth-refreshed', { serverId, oauth })
    },
    onOAuthRejected: (serverId) => broadcast('mcp-servers/oauth-rejected', { serverId }),
  })
  await mcpRelay.start()

  /** A session's host servers: its workspace key is its catalog project, else its folder; a bot folder makes it the bot's. */
  const resolveSessionMcpServers: SessionMcpResolver = async ({ harnessId, workspaceRoot, agentHome, httpSupported }) => {
    if (hostMcpServers.length === 0) return []
    const root = path.resolve(workspaceRoot)
    const realRoot = await realpath(root).catch(() => root)
    const projectId =
      runtimeConfig?.projects.find((project) => path.resolve(project.workspaceRoot) === root)?.projectId ??
      runtimeConfig?.host.projects.find((project) => path.resolve(project.root) === root)?.projectId
    let bot: { hostMcpServers?: boolean } | null = null
    for (const candidate of (await bots.bots.list()).bots) {
      const folder = await realpath(bots.bots.folderFor(candidate.botId)).catch(() => null)
      if (folder === realRoot) bot = candidate
    }
    return hostMcpServersForSession({
      servers: hostMcpServers,
      credentials: hostMcpCredentials,
      relay: { url: mcpRelay.url, token: mcpRelay.token },
      harnessId,
      workspaceKey: hostMcpWorkspaceKey(projectId, root),
      bot,
      agentServerNames: isAgentHarnessId(harnessId)
        ? await readHarnessMcpServerNames({ agentId: harnessId, workspaceRoot: root, ...(agentHome ? { agentHome } : {}) })
        : new Set(),
      httpSupported: httpSupported !== false,
      noopCli: noopCliLaunch(),
    })
  }

  async function botsSnapshot(): Promise<BotsSnapshot> {
    return { ...(await bots.bots.list()), threadBots: bots.threadBots() }
  }

  async function botFolder(botId: string) {
    const bot = await bots.bots.get(botId)
    if (!bot) throw new BotNotFoundError(botId)
    const root = bots.bots.folderFor(bot.botId)
    await mkdir(root, { recursive: true })
    return root
  }

  /** A bot's project: its folder, with the projectId Desktop's catalog gives that folder, however its chat starts. */
  async function botProject(botId: string) {
    const root = await realpath(await botFolder(botId))
    return { projectId: projectIdForRoot(root), root }
  }

  /** A project's folder: the configurer's projects, a `cwd:` project, or a bot's folder. */
  async function projectRoot(projectId: string): Promise<string | null> {
    const listed =
      runtimeConfig?.projects.find((project) => project.projectId === projectId)?.workspaceRoot ??
      runtimeConfig?.host.projects.find((project) => project.projectId === projectId)?.root
    if (listed) return listed
    if (projectId.startsWith('cwd:')) return Buffer.from(projectId.slice('cwd:'.length), 'hex').toString('utf8')
    for (const bot of (await bots.bots.list()).bots) {
      const project = await botProject(bot.botId).catch(() => null)
      if (project?.projectId === projectId) return project.root
    }
    return null
  }

  function accountDefaults() {
    return {
      primaryDriverId: runtimeConfig?.driver.driverId ?? null,
      codexDefaultAccountRef: runtimeConfig?.host.codexDefaultAccountRef ?? null,
      claudeDefaultAccountRef: runtimeConfig?.host.claudeDefaultAccountRef ?? null,
    }
  }

  /**
   * thread/start in a project the runtime was not configured with (one the
   * configurer listed later, a bot's folder) runs in its folder as `cwd`, so
   * listing a project never restarts the runtime.
   */
  async function withProjectCwd(params: Record<string, unknown>) {
    const { projectId, cwd } = params
    if (typeof projectId !== 'string' || cwd !== undefined) return params
    if (runtimeConfig?.projects.some((project) => project.projectId === projectId)) return params
    const root = await projectRoot(projectId)
    return root ? { ...params, cwd: root } : params
  }

  // ---- runtime host lifecycle (serialized) ----

  const serializeRuntime = <T>(work: () => Promise<T>) => {
    const next = runtimeOperation.then(work, work)
    runtimeOperation = next.catch(() => undefined)
    return next
  }

  async function stopHost(reason: string, ended: Exclude<WatchEndReason, 'failed'>) {
    const current = host
    host = null
    if (!current) return
    orchestration.stopWatchers()
    for (const connection of connections) {
      endWatches(connection, ended)
      connection.agent = null
    }
    const own = internal
    internal = null
    await own?.client.close(reason).catch(() => undefined)
    await current.shutdown(reason).catch((error) => console.error('[app-server] runtime shutdown failed', error))
  }

  /** Starts the runtime host with `config` in place of the running one. Runs inside serializeRuntime. */
  async function startHost(config: AppServerRuntimeConfig, source: RuntimeConfigSource): Promise<AppServerRuntimeState> {
    await stopHost('reconfigure', 'runtime-restarted')
    runtimeState = { state: 'starting', configuredBy: source }
    adoptEnvironment(config.environment)
    aiMemoryEnabled = config.aiMemoryEnabled
    runtimeConfig = { ...config, host: hostContext ?? config.host }
    try {
      host = await startRuntimeHost({
        config: await aiMemory.apply(runtimeConfig),
        stateDirectory,
        orchestrationBridge: {
          ...orchestration.bridgeConfig(),
          openVaultTurn: owner => desktop && !desktop.closed ? orchestration.coordinator.openVaultTurn(owner) : undefined,
        },
        approvalRulesFile: approvalRulesFilePath(home.root),
        unifiedSkillsRoot: home.skills.root,
        resolveSessionMcpServers,
      })
      hostGeneration += 1
      runtimeState = { state: 'running', configuredBy: source }
      console.error(`[app-server] runtime started (configured by ${source}, ${config.projects.length} projects)`)
    } catch (error) {
      runtimeState = { state: 'failed', configuredBy: source, message: error instanceof Error ? error.message : String(error) }
      console.error(`[app-server] runtime failed to start: ${runtimeState.message}`)
    }
    if (runtimeState.state === 'running') {
      await moveBotThreadsHome(host!).catch((error) => console.error('[app-server] could not move bot chats into their folders', error))
      orchestration.resume()
    }
    return runtimeState
  }

  /**
   * Every chat runs in its bot's folder (docs/design/bot-sidebar.md §4). A bot's
   * chat still in another folder (one from before bots) moves there before
   * anything else runs on this runtime: no session is open in its Driver yet.
   * Its harness session resumes by id from the new folder. A chat already there is left alone, so this is a
   * no-op on every later start.
   * A team member's chat with a recorded work folder (`noop-orch recruit --repo`) stays where it is.
   */
  async function moveBotThreadsHome(current: DaemonRuntimeHost) {
    const listed = await internalCall('thread/list', {}, current)
    const threadIds = new Set(
      Array.isArray(listed.threads) ? listed.threads.map((thread) => (isRecord(thread) ? thread.threadId : null)) : []
    )
    for (const [threadId, botId] of Object.entries(bots.threadBots())) {
      if (!threadIds.has(threadId)) continue
      try {
        const { thread } = await internalCall('thread/read', { threadId }, current)
        if (!isRecord(thread) || (isRecord(thread.status) && thread.status.state === 'closed')) continue
        // A member recruited with `--repo` runs in its work folder, not its bot folder.
        if (orchestration.coordinator.workFolderOfThread(threadId)) continue
        const project = await botProject(botId)
        if (thread.projectId === project.projectId) continue
        await internalCall(
          'thread/resume',
          { threadId, projectId: project.projectId, cwd: project.root, idempotencyKey: randomUUID() },
          current
        )
        console.error(`[app-server] moved chat ${threadId} into the folder of bot ${botId}`)
      } catch (error) {
        console.error(
          `[app-server] could not move chat ${threadId} into the folder of bot ${botId}: ${error instanceof Error ? error.message : String(error)}`
        )
      }
    }
  }

  /**
   * Desktop's config. With `reuse` (Desktop launching on a daemon that may
   * already run) a running runtime is kept when its config is the same, or
   * when turns are running: restarting it would end them.
   */
  function configure(config: AppServerRuntimeConfig, reuse: boolean) {
    hostContext = config.host
    if (config.hostMcpCredentials) hostMcpCredentials = config.hostMcpCredentials
    return serializeRuntime(async (): Promise<AppServerRuntimeState> => {
      await reloadHostMcpServers()
      if (reuse && host && runtimeConfig && runtimeState.state === 'running') {
        if (restartKey(config) === restartKey(runtimeConfig)) {
          runtimeConfig = { ...runtimeConfig, host: config.host }
          console.error('[app-server] runtime kept: the configurer sent the config it already runs')
          return runtimeState
        }
        // Unknown counts as busy.
        const active = await activeThreadIds(host).catch(() => null)
        if (active === null || active.length > 0) {
          runtimeConfig = { ...runtimeConfig, host: config.host }
          console.error(
            `[app-server] runtime kept with its old config while ${active?.length ?? 'an unknown number of'} turn(s) run; the new config applies at the next restart`
          )
          return runtimeState
        }
      }
      return await startHost(config, 'desktop')
    })
  }

  /**
   * A daemon nobody configured configures itself from the user's own
   * harnesses, once for every caller waiting, and never over a config Desktop
   * sent meanwhile.
   */
  function discoverRuntime(discover: () => Promise<AppServerRuntimeConfig>) {
    discovery ??= serializeRuntime(async () => {
      if (runtimeState.state !== 'unconfigured') return
      const config = await discover()
      if (runtimeState.state === 'unconfigured') await startHost(config, 'discovered')
    }).finally(() => {
      discovery = null
    })
    return discovery
  }

  const stopRuntime = () =>
    serializeRuntime(async (): Promise<AppServerRuntimeState> => {
      await stopHost('runtime-stop', 'runtime-stopped')
      runtimeState = { state: 'unconfigured' }
      return runtimeState
    })

  // ---- the daemon's own runtime connection (orchestration, reviews) ----

  let internal: { host: DaemonRuntimeHost; client: LocalInProcessClient; ready: Promise<void> } | null = null
  let internalRequestId = 0

  async function internalClient(): Promise<LocalInProcessClient> {
    return await internalClientOn(await requireHost())
  }

  /** The daemon's own client on `current`; inside serializeRuntime, where requireHost() would wait on itself. */
  async function internalClientOn(current: DaemonRuntimeHost): Promise<LocalInProcessClient> {
    if (!internal || internal.host !== current) {
      const client = current.createInProcessClient(`daemon-internal-${hostGeneration}`)
      const ready = (async () => {
        const response = (await client.request({
          jsonrpc: '2.0',
          id: 'daemon-internal-initialize',
          method: 'initialize',
          params: { protocolVersion: '1', clientInfo: { name: 'noop_app_server', title: 'Noop App Server', version: '0.1.0' } },
        } as never)) as unknown as JsonRpcResponse
        if ('error' in response) throw new Error(response.error.message)
        await client.notify({ jsonrpc: '2.0', method: 'initialized' } as never)
      })()
      internal = { host: current, client, ready }
      ready.catch(() => {
        if (internal?.client === client) internal = null
      })
    }
    await internal.ready
    return internal.client
  }

  // Cover project chats, bot chats and recruited members before the runtime selects a driver.
  function withVault(params: Record<string, unknown>) {
    if (!desktop || desktop.closed) return params
    const instructions = [params.instructions, VAULT_INSTRUCTIONS].filter(Boolean).join('\n\n')
    return { ...params, instructions }
  }

  // Both external clients and the coordinator can stop a turn while its Vault tool is waiting.
  function cancelVaultWait(method: string, params: Record<string, unknown>) {
    const { threadId, turnId } = params
    if (typeof threadId !== 'string') return
    if (method === 'turn/interrupt' && typeof turnId === 'string') desktop?.notify('vault/cancel-wait', { threadId, turnId })
    if (method === 'thread/close') desktop?.notify('vault/cancel-wait', { threadId })
  }

  async function internalCall(
    method: string,
    params: Record<string, unknown>,
    on?: DaemonRuntimeHost
  ): Promise<Record<string, unknown>> {
    if (method === 'turn/start') return await runWork(() => callRuntime(method, params, on))
    return await callRuntime(method, params, on)
  }

  async function callRuntime(
    method: string,
    params: Record<string, unknown>,
    on?: DaemonRuntimeHost
  ): Promise<Record<string, unknown>> {
    const client = on ? await internalClientOn(on) : await internalClient()
    const response = (await client.request({
      jsonrpc: '2.0',
      id: `daemon-internal-${++internalRequestId}`,
      method,
      params: method === 'thread/start' ? withVault(await withProjectCwd(params)) : params,
    } as never)) as unknown as JsonRpcResponse
    if ('error' in response) throw new Error(response.error.message)
    cancelVaultWait(method, params)
    const result = isRecord(response.result) ? response.result : {}
    if (method === 'thread/start' || method === 'thread/fork') {
      void announceThread(typeof result.threadId === 'string' ? result.threadId : null, params.projectId).catch((error) =>
        console.error('[app-server] thread announcement failed', error)
      )
    }
    return result
  }

  /**
   * Tells every client about a new thread, whoever started it (Desktop, `noop exec`,
   * the phone, a team). A team member's thread is not the bot's yet, so its bot
   * comes from the project it runs in.
   */
  async function announceThread(threadId: string | null, projectId: unknown) {
    if (!threadId) return
    let botId = bots.threadBotId(threadId)
    if (!botId && typeof projectId === 'string') {
      for (const bot of (await bots.bots.list()).bots) {
        if ((await botProject(bot.botId).catch(() => null))?.projectId === projectId) botId = bot.botId
      }
    }
    broadcast('thread/started', { threadId, botId })
  }

  /** The threads on `current` with a turn running. */
  async function activeThreadIds(current: DaemonRuntimeHost): Promise<string[]> {
    const listed = await internalCall('thread/list', {}, current)
    const threadIds = Array.isArray(listed.threads)
      ? listed.threads.flatMap((thread) => (isRecord(thread) && typeof thread.threadId === 'string' ? [thread.threadId] : []))
      : []
    // Fanning out all reads fills the App Server ingress queue on large profiles.
    const active: string[] = []
    for (const threadId of threadIds) {
      const { thread } = await internalCall('thread/read', { threadId }, current) as { thread: AgentThread }
      if (thread.status.state === 'active' || thread.turns?.data.some(
        turn => turn.status === 'accepted' || turn.status === 'queued' || turn.status === 'inProgress'
      )) active.push(threadId)
    }
    return active
  }

  /** The running host; a daemon nobody configured configures itself from the user's own harnesses. */
  async function requireHost(): Promise<DaemonRuntimeHost> {
    await runtimeOperation
    if (runtimeState.state === 'unconfigured') {
      if (!options.discoverRuntimeConfig) {
        throw new DaemonRequestError(
          'runtime_unavailable',
          'The runtime is not configured: Noop Desktop started this app-server and configures it. Open Noop Desktop, or stop this one (`noop app-server daemon stop`) so the CLI starts its own.'
        )
      }
      await discoverRuntime(options.discoverRuntimeConfig)
    }
    if (host) return host
    throw new DaemonRequestError(
      'runtime_unavailable',
      runtimeState.state === 'failed' ? runtimeState.message : 'The local agent runtime did not start.'
    )
  }

  /**
   * The connection's App Server client on the current host. After a runtime
   * restart the connection's last handshake is replayed, so clients keep
   * working across restarts; a repeated `initialize` gets the first answer.
   */
  function agentLink(connection: Connection): Promise<AgentLink> {
    return requireHost().then((current) => {
      let link = connection.agent
      if (!link || link.host !== current) {
        const client = current.createInProcessClient(`${connection.id}-${hostGeneration}`)
        link = { host: current, client, initialize: null, initializedSent: false }
        connection.agent = link
        if (connection.initializeParams !== undefined) {
          const replayed = link
          replayed.initialize = client.request({
            jsonrpc: '2.0',
            id: 'daemon-replay-initialize',
            method: 'initialize',
            params: connection.initializeParams,
          } as never) as unknown as Promise<JsonRpcResponse>
          replayed.initializedSent = true
          void replayed.initialize
            .then(() => client.notify({ jsonrpc: '2.0', method: 'initialized' } as never))
            .catch((error) => console.error('[app-server] handshake replay failed', error))
        }
      }
      return link
    })
  }

  async function forward(connection: Connection, message: JsonRpcIncoming): Promise<JsonRpcResponse | null> {
    const link = await agentLink(connection)
    if (message.method === 'initialize' && message.id !== undefined) {
      link.initialize ??= link.client.request({
        jsonrpc: '2.0',
        id: message.id,
        method: 'initialize',
        params: message.params,
      } as never) as unknown as Promise<JsonRpcResponse>
      const response = await link.initialize
      if ('error' in response) link.initialize = null
      else connection.initializeParams = message.params
      return { ...response, id: message.id }
    }
    if (link.initialize) await link.initialize
    if (message.id === undefined) {
      if (message.method === 'initialized') {
        if (link.initializedSent) return null
        link.initializedSent = true
      }
      await link.client.notify({ jsonrpc: '2.0', method: message.method, params: message.params } as never)
      return null
    }
    const response = (await link.client.request({
      jsonrpc: '2.0',
      id: message.id,
      method: message.method,
      params: message.method === 'thread/start' && isRecord(message.params) ? withVault(message.params) : message.params,
    } as never)) as unknown as JsonRpcResponse
    if ('result' in response && isRecord(message.params)) cancelVaultWait(message.method, message.params)
    return response
  }

  /**
   * thread/start with `botId`: the bot's instructions and ai-memory env, its
   * account and model unless the client chose, in the bot's project (its
   * folder as cwd, whatever the client asked for), the thread recorded as the bot's.
   */
  async function startBotThread(connection: Connection, message: JsonRpcIncoming, params: Record<string, unknown>) {
    const prepared = await bots.prepareThreadStart(params)
    const botId = prepared.botId!
    const bot = await bots.bots.get(botId)
    if (!bot) throw new BotNotFoundError(botId)
    const project = await botProject(botId)
    // The default accounts are the running runtime's.
    await requireHost()
    const accountRef = params.accountRef ?? bot.accountRef ?? harnessAccountRef(bot.harness, accountDefaults())
    const modelRef = params.modelRef ?? bot.modelRef
    const response = await forward(connection, {
      ...message,
      params: {
        ...prepared.params,
        projectId: project.projectId,
        cwd: project.root,
        ...(accountRef ? { accountRef } : {}),
        ...(modelRef ? { modelRef } : {}),
      },
    })
    const threadId = threadIdOf(response)
    if (threadId) await bots.setThreadBot(threadId, botId)
    return response
  }

  /** thread/start with `harness` (`noop exec --agent`): that harness's default account, unless the client chose one. */
  async function withHarnessAccount(params: Record<string, unknown>) {
    const { harness, ...rest } = params
    if (typeof harness !== 'string' || !harness || rest.accountRef !== undefined) return rest
    await requireHost()
    const defaults = accountDefaults()
    const accountRef = harnessAccountRef(harness, defaults)
    if (accountRef) return { ...rest, accountRef }
    if (harness === defaults.primaryDriverId) return rest
    throw new DaemonRequestError('invalid_request', `This runtime has no ${harness} account.`)
  }

  /** thread/fork keeps its source thread's bot. */
  async function forkThread(connection: Connection, message: JsonRpcIncoming, params: Record<string, unknown>) {
    const response = await forward(connection, message)
    const threadId = threadIdOf(response)
    const sourceBotId = typeof params.threadId === 'string' ? bots.threadBotId(params.threadId) : null
    if (threadId && sourceBotId) await bots.setThreadBot(threadId, sourceBotId)
    return response
  }

  async function watchEvents(connection: Connection, watchId: string, threadId: string, cursor: string) {
    connection.watches.get(watchId)?.abort()
    const controller = new AbortController()
    connection.watches.set(watchId, controller)
    const link = await agentLink(connection)
    if (link.initialize) await link.initialize
    void pumpEvents(link.client, threadId, cursor, controller.signal, (events, next) =>
      connection.peer.notify('events/watch-batch', { watchId, cursor: next, events })
    )
      .catch((error) => {
        if (controller.signal.aborted) return
        connection.peer.notify('events/watch-ended', {
          watchId,
          reason: 'failed',
          error: error instanceof Error ? error.message : String(error),
        })
      })
      .finally(() => {
        if (connection.watches.get(watchId) === controller) connection.watches.delete(watchId)
      })
  }

  function endWatches(connection: Connection, reason: Exclude<WatchEndReason, 'failed'>) {
    for (const [watchId, controller] of connection.watches) {
      controller.abort()
      connection.peer.notify('events/watch-ended', { watchId, reason })
    }
    connection.watches.clear()
  }

  // ---- the method table: one handler per AppServerDaemonMethods entry ----

  const handlers: { [M in AppServerDaemonMethod]: Handler<M> } = {
    'daemon/status': async () => ({
      pid: process.pid,
      socketPath,
      version: NOOP_BUILD_VERSION,
      runtime: runtimeState,
      connections: connections.size,
      draining: shuttingDown !== null,
    }),
    'daemon/shutdown': async () => {
      setImmediate(() => void close('shutdown-requested'))
      return {}
    },
    'runtime/configure': async (params, connection) => {
      const config = parseRuntimeConfig(params.config)
      desktop = connection.peer
      return configure(config, params.reuse === true)
    },
    'runtime/stop': async () => stopRuntime(),
    'runtime/active-threads': async () => ({ threadIds: host ? await activeThreadIds(host) : [] }),

    'usage/claude': async (params) => readClaudeUsage(home, bots.threadBots(), claudeBinary(), optionalString(params, 'expectedEmail')),

    'bot/list': async () => botsSnapshot(),
    'bot/get': async (params) => bots.bots.get(requireString(params, 'botId')).catch(() => null),
    'bot/templates': async () => BOT_TEMPLATES,
    'bot/create': async (params) => bots.createBot(parseCreateBot(params.input)),
    'bot/update': async (params) => bots.updateBot(requireString(params, 'botId'), pickBotFields(requireRecord(params, 'patch'))),
    'bot/delete': async (params) => bots.deleteBot(requireString(params, 'botId')),
    'bot/folder': async (params) => ({ root: await botFolder(requireString(params, 'botId')) }),
    'bot/forget-threads': async (params) => {
      const threadIds = params.threadIds
      if (!Array.isArray(threadIds) || !threadIds.every((id) => typeof id === 'string')) {
        throw new DaemonRequestError('invalid_request', 'threadIds must be a list of thread ids.')
      }
      await bots.forgetThreads(threadIds)
      return {}
    },

    'schedule/list': async () => schedules.list(),
    'schedule/save': async params => {
      await schedules.save({
        ...(params.id === undefined ? {} : { id: requireString(params, 'id') }),
        time: requireString(params, 'time'),
        threadId: requireString(params, 'threadId'),
        text: requireString(params, 'text'),
        enabled: params.enabled as boolean,
        effort: params.effort as import('../shared/schedules').MessageDraft['effort'],
      })
      return schedules.list()
    },
    'schedule/remove': async params => schedules.remove(requireString(params, 'id')),
    'sidebar/get': async () => sidebar.get(),
    'sidebar/update': async (params) => {
      const before = (await sidebar.get()).archivedThreadIds
      const next = await sidebar.update(requireRecord(params, 'patch'))
      broadcast('sidebar/changed', next)
      // Archiving a leader chat ends its team, as closing it does.
      for (const threadId of Object.keys(next.archivedThreadIds)) {
        if (before[threadId]) continue
        void orchestration.coordinator
          .handleThreadClosed(threadId)
          .catch((error) => console.error('[orchestration] archive cascade failed', error))
      }
      return next
    },

    'memory/read': async (params) => bots.memory.read(parseMemoryTarget(params.target)),
    'memory/edit': async (params) =>
      bots.writeMemory(parseMemoryTarget(params.target), parseMemoryOperations(params.operations), USER_WRITE),
    'memory/undo': async (params) => bots.undoMemory(requireString(params, 'eventId'), USER_WRITE),
    'memory/events': async (params) => {
      const filter = isRecord(params.filter) ? params.filter : {}
      return bots.memory.listEvents({
        ...(filter.layer === 'user' || filter.layer === 'bot' ? { layer: filter.layer } : {}),
        ...(typeof filter.botId === 'string' ? { botId: filter.botId } : {}),
        ...(typeof filter.threadId === 'string' ? { threadId: filter.threadId } : {}),
        ...(typeof filter.limit === 'number' ? { limit: filter.limit } : {}),
      })
    },

    'host/update-context': async (params) => {
      hostContext = parseHostContext(params.context)
      if (runtimeConfig) runtimeConfig = { ...runtimeConfig, host: hostContext }
      return {}
    },

    'orchestration/snapshot': async () => orchestration.coordinator.snapshot(),
    'orchestration/handoff': async (params) =>
      orchestration.coordinator.handoff({
        botId: requireString(params, 'botId'),
        prompt: typeof params.prompt === 'string' ? params.prompt : '',
        fromThreadId: typeof params.fromThreadId === 'string' ? params.fromThreadId : null,
        fromTurnId: typeof params.fromTurnId === 'string' ? params.fromTurnId : null,
        ...(typeof params.fromSummary === 'string' ? { fromSummary: params.fromSummary } : {}),
        ...(typeof params.accountRef === 'string' ? { accountRef: params.accountRef } : {}),
      }),
    'orchestration/record-lineage': async (params) => orchestration.coordinator.recordLineage(parseLineage(params)),
    'orchestration/post-to-team': async (params) =>
      orchestration.coordinator.postToTeam({
        teamId: requireString(params, 'teamId'),
        body: typeof params.body === 'string' ? params.body : '',
        mentions: requireStrings(params, 'mentions'),
      }),
    'orchestration/add-bots': async (params) =>
      orchestration.coordinator.addMembersFromUser({
        leaderThreadId: requireString(params, 'threadId'),
        botIds: requireStrings(params, 'botIds'),
      }),
    'orchestration/stop-party': async (params) => {
      await orchestration.coordinator.stopParty({
        teamId: requireString(params, 'teamId'),
        name: requireString(params, 'name'),
        ...(typeof params.reason === 'string' ? { reason: params.reason } : {}),
      })
      return {}
    },
    'orchestration/steer-pending-message': async (params) => {
      await orchestration.coordinator.steerPendingMessage({
        messageId: requireString(params, 'messageId'),
        party: requireString(params, 'party'),
      })
      return {}
    },
    'orchestration/drop-pending-message': async (params) => {
      await orchestration.coordinator.dropPendingMessage({
        messageId: requireString(params, 'messageId'),
        party: requireString(params, 'party'),
      })
      return {}
    },

    'thread-recap/snapshot': async () => orchestration.recaps.snapshot(),
    'thread-recap/sync': async (params) => {
      if (!Array.isArray(params.requests)) throw new DaemonRequestError('invalid_request', 'requests must be a list.')
      return orchestration.recaps.syncThreads(parseRecapRequests(params.requests))
    },

    'review/run': async (params) => {
      const target = requireRecord(params, 'target')
      if (typeof target.type !== 'string') throw new DaemonRequestError('invalid_request', 'Invalid review target.')
      return orchestration.runReview({
        harness: requireString(params, 'harness'),
        ...(typeof params.accountRef === 'string' ? { accountRef: params.accountRef } : {}),
        ...(typeof params.modelRef === 'string' ? { modelRef: params.modelRef } : {}),
        target: target as unknown as ReviewTarget,
        projectId: requireString(params, 'projectId'),
        projectRoot: requireString(params, 'projectRoot'),
      })
    },
    'approval-rules/list': async () => listApprovalRules(approvalRulesFilePath(home.root)),
    'approval-rules/remove': async (params) => removeApprovalRule(approvalRulesFilePath(home.root), requireString(params, 'ruleId')),

    'mcp-servers/changed': async (params) => {
      hostMcpCredentials = requireRecord(params, 'credentials') as HostMcpCredentials
      await reloadHostMcpServers()
      await mcpRelay.syncSharedProcesses()
      return {}
    },
    'mcp-servers/for-session': async (params) => {
      const servers = await resolveSessionMcpServers({
        harnessId: requireString(params, 'harnessId'),
        workspaceRoot: requireString(params, 'cwd'),
      })
      return { names: servers.map((server) => server.name) }
    },

    'ai-memory/set-enabled': async (params) => {
      if (typeof params.enabled !== 'boolean') throw new DaemonRequestError('invalid_request', 'enabled must be a boolean.')
      aiMemoryEnabled = params.enabled
      if (runtimeConfig) runtimeConfig = { ...runtimeConfig, aiMemoryEnabled: params.enabled }
      if (!params.enabled) {
        aiMemory.stop()
        return { warning: null }
      }
      return { warning: await aiMemory.start(runtimeConfig) }
    },

    'events/watch': async (params, connection) => {
      await watchEvents(connection, requireString(params, 'watchId'), requireString(params, 'threadId'), optionalString(params, 'cursor') ?? '0')
      return {}
    },
    'events/unwatch': async (params, connection) => {
      const watchId = requireString(params, 'watchId')
      connection.watches.get(watchId)?.abort()
      connection.watches.delete(watchId)
      return {}
    },
  }

  async function dispatch(connection: Connection, message: JsonRpcIncoming): Promise<JsonRpcResponse | null> {
    if (shuttingDown && message.method !== 'daemon/status' && message.method !== 'daemon/shutdown') {
      throw new DaemonRequestError('daemon_draining', 'The noop app-server is shutting down.')
    }
    const params = isRecord(message.params) ? message.params : {}
    if (Object.hasOwn(handlers, message.method)) {
      const handler = handlers[message.method as AppServerDaemonMethod] as Handler<AppServerDaemonMethod>
      const result = await handler(params, connection)
      return message.id === undefined ? null : { jsonrpc: '2.0', id: message.id, result }
    }
    if (message.method === 'thread/start' || message.method === 'thread/fork') {
      const response =
        message.method === 'thread/fork'
          ? await forkThread(connection, message, params)
          : typeof params.botId === 'string' && params.botId
            ? await startBotThread(connection, message, params)
            : await forward(connection, { ...message, params: await withProjectCwd(await withHarnessAccount(params)) })
      void announceThread(threadIdOf(response), params.projectId).catch((error) =>
        console.error('[app-server] thread announcement failed', error)
      )
      return response
    }
    const threadId = typeof params.threadId === 'string' ? params.threadId : null
    // A client's turn (the composer, the phone, `noop exec`) goes before team messages.
    if (message.method === 'turn/start' && threadId) {
      return await orchestration.coordinator.withUserTurn(threadId, () => forward(connection, message))
    }
    // Closing a leader chat stops its members and ends its team.
    if (message.method === 'thread/close' && threadId) {
      const response = await forward(connection, message)
      if (response && 'result' in response) {
        void orchestration.coordinator
          .handleThreadClosed(threadId)
          .catch((error) => console.error('[orchestration] close cascade failed', error))
      }
      return response
    }
    return await forward(connection, message)
  }

  function serve(input: Readable, output: Writable) {
    idleWindow = null
    const connection: Connection = {
      id: `daemon-${randomUUID()}`,
      peer: null as unknown as JsonlPeer,
      agent: null,
      initializeParams: undefined,
      watches: new Map(),
    }
    connection.peer = new JsonlPeer(input, output, (message) => {
      void runWork(() => dispatch(connection, message))
        .then((response) => {
          if (response) connection.peer.send(response)
        })
        .catch((error: unknown) => {
          if (message.id === undefined) return
          const code = errorCode(error)
          // `data.reason` keeps the error readable by Agent Protocol clients.
          connection.peer.send({
            jsonrpc: '2.0',
            id: message.id,
            error: {
              code,
              message: error instanceof Error ? error.message : String(error),
              data: { reason: code },
            },
          })
        })
    })
    connections.add(connection)
    connection.peer.onClose(() => {
      connections.delete(connection)
      for (const controller of connection.watches.values()) controller.abort()
      connection.watches.clear()
      void connection.agent?.client.close('connection-closed').catch(() => undefined)
    })
    return connection.peer
  }

  async function runWork<T>(work: () => Promise<T>): Promise<T> {
    idleWindow = null
    pendingWork += 1
    try {
      return await work()
    } finally {
      pendingWork -= 1
    }
  }

  const idleShutdownMs = options.idleShutdownMs ?? IDLE_SHUTDOWN_MS
  const busyIdleCheckMs = Math.min(BUSY_IDLE_CHECK_MS, idleShutdownMs)
  const hasEnabledSchedule = () => schedules.list().some(row => row.enabled)
  const canCheckIdle = () => !shuttingDown && connections.size === 0 && pendingWork === 0 && !hasEnabledSchedule()

  async function checkIdle() {
    if (!canCheckIdle()) {
      idleWindow = null
      return
    }
    const window = idleWindow ??= { confirmedIdle: false, checkAt: 0 }
    if (checkingIdle || performance.now() < window.checkAt) return
    checkingIdle = true
    try {
      await serializeRuntime(async () => {
        if (idleWindow !== window || !canCheckIdle()) return
        const busy = host !== null && (await activeThreadIds(host)).length > 0
        // A client or a background turn may have arrived while the runtime answered.
        if (idleWindow !== window || !canCheckIdle()) return
        if (!busy && window.confirmedIdle) {
          void close('idle-timeout')
          return
        }
        window.confirmedIdle = !busy
        window.checkAt = performance.now() + (busy ? busyIdleCheckMs : idleShutdownMs)
      })
    } catch (error) {
      window.confirmedIdle = false
      window.checkAt = performance.now() + busyIdleCheckMs
      console.error('[app-server] could not check for idle shutdown', error)
    } finally {
      checkingIdle = false
    }
  }

  bound.serve((socket) => serve(socket, socket))
  const scheduleClock = setInterval(() => {
    if (runtimeState.state === 'running' && hasEnabledSchedule()) {
      void schedules.tick(new Date()).catch(error => console.error('[schedules]', error))
    }
    void checkIdle()
  }, 1_000).unref()

  /** Drains within the shutdown deadline, then lets go of the socket before its clients see it close. */
  async function close(reason: string) {
    shuttingDown ??= (async () => {
      clearInterval(scheduleClock)
      const deadlineMs = options.shutdownDeadlineMs ?? SHUTDOWN_DEADLINE_MS
      let timer: NodeJS.Timeout | undefined
      let closingMcp: Promise<void> | undefined
      const drained = await Promise.race([
        (async () => {
          await serializeRuntime(() => stopHost(reason, 'daemon-shutdown'))
          await orchestration.dispose()
          // Close shared MCP after the harnesses have finished their SessionEnd hooks.
          await (closingMcp ??= mcpRelay.close())
          return true
        })(),
        new Promise<false>((resolve) => {
          timer = setTimeout(() => resolve(false), deadlineMs)
        }),
      ])
      clearTimeout(timer)
      if (!drained) {
        console.error(`[app-server] shutdown did not drain within ${deadlineMs}ms; closing anyway`)
        // The stuck drain never got to it: noop-orch's bridge stops with the daemon regardless.
        void orchestration.dispose().catch(() => undefined)
        void (closingMcp ??= mcpRelay.close())
      }
      // Last, so the harnesses' SessionEnd hooks above still reach it.
      aiMemory.stop()
      // The live listener owns the profile until the runtime finishes draining.
      bound.server.close()
      await bound.release()
      for (const connection of connections) connection.peer.close()
      const outcome = { drained }
      resolveClosed(outcome)
      return outcome
    })()
    return shuttingDown
  }

  return {
    socketPath,
    serveStreams: serve,
    closed,
    close,
  }
}

/** Reads a thread's events from `cursor` and hands on each new batch, until `signal` aborts. */
async function pumpEvents(
  client: LocalInProcessClient,
  threadId: string,
  cursor: string,
  signal: AbortSignal,
  onEvents: (events: AgentProtocolEvent[], cursor: string) => void
) {
  let position = cursor
  while (!signal.aborted) {
    const response = (await client.request({
      jsonrpc: '2.0',
      id: `daemon-watch-${randomUUID()}`,
      method: 'events/read',
      params: { threadId, cursor: position },
    } as never)) as unknown as JsonRpcResponse
    if (signal.aborted) return
    if ('error' in response) throw new Error(response.error.message)
    const result = response.result as { cursor: string; events: AgentProtocolEvent[] }
    if (result.events.length > 0) {
      position = result.cursor
      onEvents(result.events, result.cursor)
    }
    await client.waitForEvents({ threadId, cursor: position, signal })
  }
}

/**
 * Binds the socket unless a live daemon answers on it; a socket nobody
 * answers on is left over from a crash and removed. Returns the socket's
 * inode (null for a Windows named pipe, which goes away with its process).
 */
async function listenExclusive(server: net.Server, socketPath: string): Promise<number | null> {
  if (process.platform === 'win32') {
    await bind(server, socketPath)
    return null
  }
  await mkdir(path.dirname(socketPath), { recursive: true, mode: 0o700 })
  const existing = await stat(socketPath).catch(() => null)
  if (existing?.isDirectory()) throw new Error(`${socketPath} is a directory, not a socket path.`)
  if (existing) {
    if (!existing.isSocket()) throw new Error(`${socketPath} exists and is not a socket.`)
    if (await socketAnswers(socketPath)) throw new DaemonAlreadyRunningError(socketPath)
    // Unless a concurrent start already bound a new one there (its bind then refuses this one).
    if ((await stat(socketPath).catch(() => null))?.ino === existing.ino) await rm(socketPath, { force: true })
  }
  await bind(server, socketPath)
  await chmod(socketPath, 0o600)
  return (await stat(socketPath)).ino
}

function bind(server: net.Server, socketPath: string) {
  return new Promise<void>((resolve, reject) => {
    const onError = (error: NodeJS.ErrnoException) => {
      reject(error.code === 'EADDRINUSE' ? new DaemonAlreadyRunningError(socketPath) : error)
    }
    server.once('error', onError)
    server.listen(socketPath, () => {
      server.off('error', onError)
      resolve()
    })
  })
}

/** What a runtime restart would change: everything but the host context and MCP credentials, which apply without one. */
function restartKey(config: AppServerRuntimeConfig) {
  const { host: _host, hostMcpCredentials: _hostMcpCredentials, ...rest } = config
  return JSON.stringify(rest)
}

const startLocalRuntimeHost: StartRuntimeHost = async (input) => {
  const { startLocalRuntimeHost: start } = await import('@noop-build/local-runtime-host')
  const { config, stateDirectory } = input
  return await start({
    driver: config.driver,
    additionalDrivers: config.additionalDrivers,
    universalDrivers: config.universalDrivers,
    orchestrationBridge: input.orchestrationBridge,
    runtimeGeneration: await resolvePersistentRuntimeGeneration(stateDirectory),
    stateDirectory,
    queueCapacity: 64,
    heartbeatIntervalMs: 250,
    shutdownTimeoutMs: 5_000,
    projects: config.projects,
    approvalRulesFile: input.approvalRulesFile,
    unifiedSkillsRoot: input.unifiedSkillsRoot,
    resolveSessionMcpServers: input.resolveSessionMcpServers,
  })
}

/** Harnesses spawn with `process.env`, so the daemon runs with the environment its configurer chose. */
function adoptEnvironment(environment: Record<string, string>) {
  for (const key of Object.keys(process.env)) {
    if (!(key in environment)) delete process.env[key]
  }
  Object.assign(process.env, environment)
}

export async function resolvePersistentRuntimeGeneration(stateDirectory: string) {
  const filePath = path.join(stateDirectory, RUNTIME_GENERATION_FILE)
  try {
    return parseRuntimeGeneration(await readFile(filePath, 'utf8'))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
  await mkdir(stateDirectory, { recursive: true, mode: 0o700 })
  const generation = Date.now()
  try {
    await writeFile(filePath, `${JSON.stringify({ version: 1, generation })}\n`, {
      encoding: 'utf8',
      flag: 'wx',
      mode: 0o600,
    })
    return generation
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    return parseRuntimeGeneration(await readFile(filePath, 'utf8'))
  }
}

function parseRuntimeGeneration(source: string) {
  const parsed = JSON.parse(source) as { version?: unknown; generation?: unknown }
  if (parsed.version !== 1 || !Number.isSafeInteger(parsed.generation) || Number(parsed.generation) < 1) {
    throw new Error('Runtime generation state is invalid.')
  }
  return Number(parsed.generation)
}

function threadIdOf(response: JsonRpcResponse | null) {
  return response && 'result' in response && isRecord(response.result) && typeof response.result.threadId === 'string'
    ? response.result.threadId
    : null
}

function errorCode(error: unknown) {
  if (error instanceof DaemonRequestError) return error.code
  if (error instanceof BotValidationError) return 'invalid_request'
  if (error instanceof BotNotFoundError) return 'resource_not_found'
  return 'internal_error'
}

// ---- parsing at the socket boundary ----

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function requireString(params: Record<string, unknown>, key: string) {
  const value = params[key]
  if (typeof value !== 'string' || !value) throw new DaemonRequestError('invalid_request', `${key} is required.`)
  return value
}

function optionalString(params: Record<string, unknown>, key: string) {
  const value = params[key]
  if (value === undefined) return undefined
  if (typeof value !== 'string') throw new DaemonRequestError('invalid_request', `${key} must be a string.`)
  return value
}

function requireRecord(params: Record<string, unknown>, key: string) {
  const value = params[key]
  if (!isRecord(value)) throw new DaemonRequestError('invalid_request', `${key} must be an object.`)
  return value
}

function requireStrings(params: Record<string, unknown>, key: string) {
  const value = params[key]
  if (!Array.isArray(value) || !value.every((item) => typeof item === 'string')) {
    throw new DaemonRequestError('invalid_request', `${key} must be a list of strings.`)
  }
  return value as string[]
}

function parseRuntimeConfig(value: unknown): AppServerRuntimeConfig {
  if (
    !isRecord(value) ||
    !isRecord(value.driver) ||
    !Array.isArray(value.additionalDrivers) ||
    !Array.isArray(value.universalDrivers) ||
    !Array.isArray(value.projects) ||
    !isRecord(value.environment) ||
    typeof value.aiMemoryEnabled !== 'boolean'
  ) {
    throw new DaemonRequestError('invalid_request', 'runtime/configure needs a complete runtime config.')
  }
  return { ...(value as AppServerRuntimeConfig), host: parseHostContext(value.host) }
}

function parseHostContext(value: unknown): HostContext {
  if (
    !isRecord(value) ||
    !Array.isArray(value.availableAgentIds) ||
    !isRecord(value.claudeModels) ||
    !isRecord(value.cliModels) ||
    !isRecord(value.defaultModelRefs) ||
    !Array.isArray(value.projects)
  ) {
    throw new DaemonRequestError('invalid_request', 'Invalid host context.')
  }
  const nullableString = (item: unknown) => (typeof item === 'string' && item ? item : null)
  return {
    availableAgentIds: value.availableAgentIds.filter((id): id is string => typeof id === 'string'),
    codexDefaultAccountRef: nullableString(value.codexDefaultAccountRef),
    claudeDefaultAccountRef: nullableString(value.claudeDefaultAccountRef),
    claudeModels: value.claudeModels as HostContext['claudeModels'],
    cliModels: value.cliModels as HostContext['cliModels'],
    defaultModelRefs: value.defaultModelRefs as HostContext['defaultModelRefs'],
    projects: value.projects.filter(
      (project): project is { projectId: string; root: string } =>
        isRecord(project) && typeof project.projectId === 'string' && typeof project.root === 'string'
    ),
    productBffUrl: nullableString(value.productBffUrl),
  }
}

function parseLineage(params: Record<string, unknown>): LineageInput {
  const relation = params.relation
  if (relation !== 'root' && relation !== 'handoff' && relation !== 'fork') {
    throw new DaemonRequestError('invalid_request', 'Invalid lineage relation.')
  }
  // Absent keeps the recorded value; null clears it.
  const kept = (key: string) => {
    const value = params[key]
    return typeof value === 'string' || value === null ? { [key]: value } : {}
  }
  return {
    threadId: requireString(params, 'threadId'),
    projectId: requireString(params, 'projectId'),
    parentThreadId: typeof params.parentThreadId === 'string' ? params.parentThreadId : null,
    relation,
    ...kept('forkedFromThreadId'),
    ...kept('forkedFromTurnId'),
    ...kept('handoffFromTurnId'),
    ...kept('handoffSummary'),
    ...(typeof params.handoffSummaryConsumed === 'boolean' ? { handoffSummaryConsumed: params.handoffSummaryConsumed } : {}),
  }
}

/** Recap requests from a client, cut to the sizes the recap model takes. */
function parseRecapRequests(requests: unknown[]): ThreadRecapSyncRequest[] {
  const text = (value: unknown, max: number) => (typeof value === 'string' ? value.slice(0, max) : null)
  return requests.flatMap((entry) => {
    if (!isRecord(entry) || typeof entry.threadId !== 'string' || typeof entry.milestoneKey !== 'string' || !Array.isArray(entry.turns)) {
      return []
    }
    return [
      {
        threadId: entry.threadId.slice(0, 128),
        milestoneKey: entry.milestoneKey.slice(0, 64),
        totalTurnCount: typeof entry.totalTurnCount === 'number' ? entry.totalTurnCount : 0,
        completedTurnCount: typeof entry.completedTurnCount === 'number' ? entry.completedTurnCount : 0,
        nativeTitle: text(entry.nativeTitle, 240),
        goalObjective: text(entry.goalObjective, 400),
        turns: entry.turns.slice(0, 24).flatMap((turn) =>
          isRecord(turn)
            ? [
                {
                  turnNumber: typeof turn.turnNumber === 'number' ? turn.turnNumber : 1,
                  status: typeof turn.status === 'string' ? turn.status : 'completed',
                  user: text(turn.user, 1200) ?? '',
                  assistant: text(turn.assistant, 1600) ?? '',
                },
              ]
            : []
        ),
        agentId: isDesktopLocalAgentId(entry.agentId) ? entry.agentId : null,
        workspaceRoot: typeof entry.workspaceRoot === 'string' ? entry.workspaceRoot : null,
        force: entry.force === true,
      },
    ]
  })
}

const BOT_FIELDS = [
  'name',
  'charter',
  'harness',
  'accountRef',
  'modelRef',
  'capabilities',
  'recruitable',
  'hostMcpServers',
  'intro',
  'harnessConfig',
  'emoji',
  'color',
  'avatar',
] as const

/** The editable bot fields from a client payload; the store validates their values. */
function pickBotFields(input: Record<string, unknown>): UpdateBotPatch {
  const out: Record<string, unknown> = {}
  for (const key of BOT_FIELDS) if (input[key] !== undefined) out[key] = input[key]
  return out as UpdateBotPatch
}

function parseCreateBot(input: unknown): CreateBotInput {
  if (!isRecord(input)) throw new DaemonRequestError('invalid_request', 'input must be a bot.')
  const createdBy = input.createdBy
  const temporary = input.temporary === true
  return {
    ...(pickBotFields(input) as Omit<CreateBotInput, 'createdBy'>),
    createdBy:
      createdBy === 'system' || (typeof createdBy === 'string' && createdBy.startsWith('bot:'))
        ? (createdBy as CreateBotInput['createdBy'])
        : 'user',
    ...(temporary ? { temporary } : {}),
  }
}

function parseMemoryTarget(target: unknown): MemoryTarget {
  if (isRecord(target) && target.layer === 'user') return { layer: 'user' }
  if (isRecord(target) && target.layer === 'bot' && typeof target.botId === 'string') {
    return { layer: 'bot', botId: target.botId }
  }
  throw new DaemonRequestError('invalid_request', 'Invalid memory target.')
}

function parseMemoryOperations(operations: unknown): MemoryOperation[] {
  if (!Array.isArray(operations)) throw new DaemonRequestError('invalid_request', 'Invalid memory operations.')
  return operations.map((op) => {
    if (!isRecord(op)) throw new DaemonRequestError('invalid_request', 'Invalid memory operation.')
    const match = {
      ...(typeof op.oldText === 'string' ? { oldText: op.oldText } : {}),
      ...(typeof op.entryId === 'string' ? { entryId: op.entryId } : {}),
    }
    if (op.action === 'add' && typeof op.content === 'string') return { action: 'add', content: op.content }
    if (op.action === 'patch' && typeof op.content === 'string') return { action: 'patch', ...match, content: op.content }
    if (op.action === 'remove') return { action: 'remove', ...match }
    throw new DaemonRequestError('invalid_request', 'Invalid memory operation.')
  })
}

/**
 * This daemon's own `noop` CLI entry, run as Node: the daemon is started as
 * `<execPath> [execArgv] <noop entry> app-server`, so argv[1] is that entry.
 */
function noopCliLaunch(): NoopCliLaunch {
  return {
    command: process.execPath,
    args: [...process.execArgv, path.resolve(process.argv[1]!)],
    // An Electron execPath needs it to run as Node (plain node ignores it).
    env: { ELECTRON_RUN_AS_NODE: '1' },
  }
}
