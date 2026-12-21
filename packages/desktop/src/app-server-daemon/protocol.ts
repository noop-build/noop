import type { ScheduledMessage, MessageDraft } from '../shared/schedules'
import type { AgentHook } from '../shared/agent-hooks'
import type { AgentProtocolEvent } from '@noop-build/agent-runtime-contracts' with { 'resolution-mode': 'import' }
import type {
  LocalRuntimePrimaryDriverConfig,
  LocalRuntimeUniversalDriverConfig,
} from '@noop-build/local-runtime-host' with { 'resolution-mode': 'import' }
import type {
  BotListResult,
  BotRecord,
  BotTemplate,
  CreateBotInput,
  MemoryEvent,
  MemoryFile,
  MemoryLayer,
  MemoryOperation,
  MemoryTarget,
  MemoryWriteResult,
  UpdateBotPatch,
} from '../core/bots'
import type { HarnessModelChoice } from '@noop-build/unified-agent-runtime/catalog'
import type { ClaudeUsage } from '../core/claude-usage'
import type { HostMcpCredentials, HostMcpOAuthState } from '../core/mcp-servers/types'
import type { CanvasLineageRecord, OrchestrationSnapshot } from '../core/orchestration-coordinator'
import type { ReviewRunResult } from '../core/review'
import type { SidebarState } from '../core/sidebar-store'
import type { DesktopApprovalRule } from '../shared/desktop-api'
import type { ThreadRecapSnapshot } from '../shared/thread-recap-model'

/**
 * The `noop app-server` daemon's own JSON-RPC methods, served next to the
 * Agent Protocol on the same JSONL connection. A request whose method is not
 * listed here (and is not thread/start or thread/fork, which the daemon
 * prepares) goes to the runtime host's App Server unchanged. thread/start
 * takes two daemon fields the Agent Protocol does not: `botId` (run as that
 * bot) and `harness` (run on that harness's default account unless
 * `accountRef` is given).
 */

/** What Desktop hands the daemon so its runtime host runs Desktop's drivers and accounts. */
export type AppServerRuntimeConfig = {
  driver: LocalRuntimePrimaryDriverConfig
  additionalDrivers: LocalRuntimePrimaryDriverConfig[]
  universalDrivers: LocalRuntimeUniversalDriverConfig[]
  projects: Array<{ projectId: string; workspaceRoot: string }>
  /** The environment the harnesses run with (the daemon adopts it). */
  environment: Record<string, string>
  /** ai-memory's server runs, and every harness launches with its hooks, while this is on. */
  aiMemoryEnabled: boolean
  /** Additional commands from the Noop profile, independent of the memory switch. */
  agentHooks?: AgentHook[]
  /**
   * The decrypted host MCP credentials (headers, secret env, OAuth tokens) by
   * server id. They apply to new sessions without a runtime restart.
   */
  hostMcpCredentials?: HostMcpCredentials
  host: HostContext
}

/**
 * What the configurer knows that the daemon's orchestration needs: which
 * harnesses are installed, the default accounts, the model lists the budget
 * rules read, and the open projects. Desktop refreshes it with
 * host/update-context; a daemon nobody configured builds its own.
 */
export type HostContext = {
  availableAgentIds: string[]
  codexDefaultAccountRef: string | null
  claudeDefaultAccountRef: string | null
  /** Per Claude accountRef (`claude:<ref>`): the CLI's model rows. */
  claudeModels: Record<string, Array<{ value: string; resolvedModel: string | null }>>
  /** Per agent: the agent CLI's own model list, as last read. */
  cliModels: Record<string, HarnessModelChoice[]>
  /** Per agent: Noop's default-model overlay as a modelRef. */
  defaultModelRefs: Record<string, string>
  /** Every project the configurer lists (it may list more than the runtime was configured with). */
  projects: Array<{ projectId: string; root: string }>
  productBffUrl: string | null
}

export type AppServerRuntimeState =
  | { state: 'unconfigured' }
  | { state: 'starting'; configuredBy: RuntimeConfigSource }
  | { state: 'running'; configuredBy: RuntimeConfigSource }
  | { state: 'failed'; configuredBy: RuntimeConfigSource; message: string }

/** Desktop configures the runtime; a daemon nobody configured discovers the user's own harnesses. */
export type RuntimeConfigSource = 'desktop' | 'discovered'

export type AppServerDaemonStatus = {
  pid: number
  socketPath: string
  /** The build the daemon runs (NOOP_BUILD_VERSION); clients replace a daemon of another build. */
  version: string
  runtime: AppServerRuntimeState
  connections: number
  draining: boolean
}

export type BotsSnapshot = BotListResult & { threadBots: Record<string, string> }

export type MemoryEventsFilter = { layer?: MemoryLayer; botId?: string; threadId?: string; limit?: number }

type Empty = Record<string, never>

export type AppServerDaemonMethods = {
  'daemon/status': { params: Empty; result: AppServerDaemonStatus }
  /** Stops the runtime host (draining at most 10s), releases the socket and state lock, then closes every connection. */
  'daemon/shutdown': { params: Empty; result: Empty }
  /**
   * (Re)starts the runtime host with this config; resolves once it is running or failed.
   * `reuse` (Desktop launching): a running runtime is kept when its config is the same,
   * or when turns are running (the new config then applies at the next restart).
   */
  'runtime/configure': { params: { config: AppServerRuntimeConfig; reuse?: boolean }; result: AppServerRuntimeState }
  'runtime/stop': { params: Empty; result: AppServerRuntimeState }
  /** The threads with a turn running right now. */
  'runtime/active-threads': { params: Empty; result: { threadIds: string[] } }

  /** Local Claude Code subscription limits and this profile's recent Claude usage by bot. */
  'usage/claude': { params: { expectedEmail?: string }; result: ClaudeUsage }

  'bot/list': { params: Empty; result: BotsSnapshot }
  'bot/get': { params: { botId: string }; result: BotRecord | null }
  'bot/templates': { params: Empty; result: readonly BotTemplate[] }
  'bot/create': { params: { input: CreateBotInput }; result: BotRecord }
  'bot/update': { params: { botId: string; patch: UpdateBotPatch }; result: BotRecord }
  'bot/delete': { params: { botId: string }; result: { trashedTo: string } }
  /** The bot's folder (`<NOOP_HOME>/bots/<id>/workspace`), created if missing. */
  'bot/folder': { params: { botId: string }; result: { root: string } }
  'bot/forget-threads': { params: { threadIds: string[] }; result: Empty }

  'schedule/list': { params: Empty; result: ScheduledMessage[] }
  'schedule/save': { params: MessageDraft; result: ScheduledMessage[] }
  'schedule/remove': { params: { id: string }; result: ScheduledMessage[] }
  'sidebar/get': { params: Empty; result: SidebarState }
  'sidebar/update': { params: { patch: Record<string, unknown> }; result: SidebarState }

  'memory/read': { params: { target: MemoryTarget }; result: MemoryFile }
  /** Memory edits over the socket are the user's (bots write theirs through noop-orch, in the daemon). */
  'memory/edit': { params: { target: MemoryTarget; operations: MemoryOperation[] }; result: MemoryWriteResult }
  'memory/undo': { params: { eventId: string }; result: MemoryWriteResult }
  'memory/events': { params: { filter?: MemoryEventsFilter }; result: MemoryEvent[] }

  /** Replaces the host context without restarting the runtime. */
  'host/update-context': { params: { context: HostContext }; result: Empty }

  'orchestration/snapshot': { params: Empty; result: OrchestrationSnapshot }
  'orchestration/handoff': {
    params: { botId: string; prompt: string; fromThreadId?: string | null; fromTurnId?: string | null; fromSummary?: string; accountRef?: string | null }
    result: { threadId: string; projectId: string }
  }
  'orchestration/record-lineage': { params: LineageInput; result: CanvasLineageRecord }
  'orchestration/post-to-team': { params: { teamId: string; body: string; mentions: string[] }; result: { messageId: string } }
  /** The user adds bots to a chat's team (the chat leads; its team is created when it has none). */
  'orchestration/add-bots': { params: { threadId: string; botIds: string[] }; result: { teamId: string; added: string[] } }
  'orchestration/stop-party': { params: { teamId: string; name: string; reason?: string }; result: Empty }
  /** Delivers one pending team message into the party's running turn (`turn/steer`). */
  'orchestration/steer-pending-message': { params: { messageId: string; party: string }; result: Empty }
  /** Drops one pending team message for the party (and the assignment it created). */
  'orchestration/drop-pending-message': { params: { messageId: string; party: string }; result: Empty }

  'thread-recap/snapshot': { params: Empty; result: ThreadRecapSnapshot }
  'thread-recap/sync': { params: { requests: unknown[] }; result: ThreadRecapSnapshot }

  /** A cross-harness code review of `projectRoot` (the repo there, or the one git repo under it). */
  'review/run': {
    params: { harness: string; accountRef?: string; modelRef?: string; target: Record<string, unknown>; projectId: string; projectRoot: string }
    result: ReviewRunResult
  }
  'approval-rules/list': { params: Empty; result: DesktopApprovalRule[] }
  'approval-rules/remove': { params: { ruleId: string }; result: DesktopApprovalRule[] }

  /** Starts or stops ai-memory's server now; harnesses get its hooks at their next runtime start. Fails with the user-facing reason. */
  'ai-memory/set-enabled': { params: { enabled: boolean }; result: { warning: string | null } }

  /**
   * The host MCP server list or its credentials changed: the daemon re-reads
   * `$NOOP_HOME/mcp/servers.v1.json` and takes these credentials. New sessions get the change; no runtime restart.
   */
  'mcp-servers/changed': { params: { credentials: HostMcpCredentials }; result: Empty }
  /** The names of the host servers a session of this harness in this folder would get now (no URLs, no secrets). */
  'mcp-servers/for-session': { params: { harnessId: string; cwd: string }; result: { names: string[] } }

  /** Pushes `events/watch-batch` for the thread from `cursor` until unwatched or the runtime restarts. */
  'events/watch': { params: { watchId: string; threadId: string; cursor?: string }; result: Empty }
  'events/unwatch': { params: { watchId: string }; result: Empty }
}

export type LineageInput = {
  threadId: string
  projectId: string
  parentThreadId: string | null
  relation: CanvasLineageRecord['relation']
  forkedFromThreadId?: string | null
  forkedFromTurnId?: string | null
  handoffFromTurnId?: string | null
  handoffSummary?: string | null
  handoffSummaryConsumed?: boolean
}

export type AppServerDaemonMethod = keyof AppServerDaemonMethods
export type DaemonParams<M extends AppServerDaemonMethod> = AppServerDaemonMethods[M]['params']
export type DaemonResult<M extends AppServerDaemonMethod> = AppServerDaemonMethods[M]['result']

/** Why the daemon ended a watch: its runtime restarted with a new config, was stopped, or the daemon is shutting down. */
export type WatchEndReason = 'runtime-restarted' | 'runtime-stopped' | 'daemon-shutdown' | 'failed'

/** Server → client notifications. */
export type AppServerDaemonNotifications = {
  'bot/changed': BotsSnapshot
  'memory/event': MemoryEvent
  'sidebar/changed': SidebarState
  'orchestration/changed': OrchestrationSnapshot
  'thread-recap/changed': ThreadRecapSnapshot
  /** What is wrong with memory right now (server down, no model provider), or null. */
  'ai-memory/changed': { warning: string | null }
  /** A thread was started or forked, by any client or by a team (botId: the bot it runs as, if any). */
  'thread/started': { threadId: string; botId: string | null }
  'vault/cancel-wait': { threadId: string; turnId?: string }
  /** The relay refreshed a server's OAuth tokens; the daemon keeps them in memory, Desktop persists them. */
  'mcp-servers/oauth-refreshed': { serverId: string; oauth: HostMcpOAuthState }
  /** The server refused Noop's OAuth token even after a refresh: it needs a new sign-in. */
  'mcp-servers/oauth-rejected': { serverId: string }
  'events/watch-batch': { watchId: string; cursor: string; events: AgentProtocolEvent[] }
  'events/watch-ended': { watchId: string; reason: WatchEndReason; error?: string }
}

export type AppServerDaemonNotification = keyof AppServerDaemonNotifications
