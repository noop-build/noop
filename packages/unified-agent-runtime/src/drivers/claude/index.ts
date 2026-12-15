import type {
  HookInput as ClaudeSDKHookInput,
  HookJSONOutput as ClaudeSDKHookOutput,
  Options as ClaudeSDKOptions,
  PermissionResult as ClaudeSDKPermissionResult,
  Query as ClaudeSDKQuery,
  SDKMessage,
  SDKResultMessage,
} from '@anthropic-ai/claude-agent-sdk'
import {
  getSessionInfo as sdkGetSessionInfo,
  query as sdkQuery,
} from '@anthropic-ai/claude-agent-sdk'
import type {
  AgentCommand,
  AiMemoryEnv,
  BotHarnessConfig,
  AgentCommandAcceptance,
  AgentDriverInitialization,
  AgentDriverInitializeInput,
  AgentEventBatch,
  AgentEventCursor,
  AgentEvent,
  AgentItem,
  AgentInputPart,
  CanonicalRuntimeAgentEventPayload,
  JsonValue,
  AgentServerResponse,
  AgentSessionBinding,
  AgentTokenUsage,
  BundledAgentDriver,
  DriverDescriptor,
  InterruptAgentSession,
  ResumeAgentSession,
  SessionMcpResolver,
  SessionMcpServer,
  ShutdownReason,
  StartAgentSession,
} from '@noop-build/agent-runtime-contracts'
import {
  DRIVER_CONTRACT_VERSION,
  EXECUTION_PROFILE_VERSION,
  truncateMiddle,
} from '@noop-build/agent-runtime-contracts'
import { randomUUID } from 'node:crypto'
import { verifyClaudeBinary } from './binary.js'
import { resolveClaudeSessionEnvironment, type ClaudeCredential } from './credentials.js'
import { ClaudeDriverError } from './errors.js'

export const CLAUDE_DRIVER_DESCRIPTOR = {
  driverId: 'claude',
  contractVersion: DRIVER_CONTRACT_VERSION,
  nativeSchemaVersion: 'claude-agent-sdk-v1',
  supportedExecutionProfileVersions: [EXECUTION_PROFILE_VERSION],
  capabilities: ['sessions', 'turns', 'interrupts', 'steer', 'serverRequests'],
  supportedInputParts: ['text'],
  supportedEventTypes: [
    'thread.started',
    'thread.metadataChanged',
    'thread.closed',
    'turn.started',
    'turn.completed',
    'item.started',
    'item.updated',
    'item.completed',
    'item.delta',
    'approval.requested',
    'approval.resolved',
    'userInput.requested',
    'userInput.resolved',
    'usage.updated',
    'warning.raised',
    'compatibility.raised',
  ],
  requiredArtifacts: ['claude'],
} satisfies DriverDescriptor

const NORMALIZED_CAPABILITIES = {
  sessions: true,
  turns: true,
  interrupts: true,
  steer: true,
  serverRequests: true,
} as const

const CLAUDE_MODEL_REF_PREFIX = 'claude/anthropic/'

/**
 * A session with no turn in flight for this long ends its Claude Code
 * process, so the harness's SessionEnd hook runs (ai-memory writes the
 * session summary, handoff and review input only then). The session stays
 * open in Noop: the next message resumes it by session id.
 */
export const IDLE_SESSION_RECLAIM_MS = 10 * 60_000

/**
 * Minimal driver-injectable form of the SDK's `query()` export, so tests can
 * substitute a fake implementation instead of spawning the real `claude`
 * binary. Production always uses the real `@anthropic-ai/claude-agent-sdk`.
 */
export type ClaudeSDKQueryFn = (input: {
  prompt: AsyncIterable<ClaudeSDKUserMessageInput>
  options?: ClaudeSDKOptions
}) => ClaudeSDKQuery

export type ClaudeSDKUserMessageInput = {
  type: 'user'
  message: { role: 'user'; content: string }
  parent_tool_use_id: null
  /** Client uuid; a successful result lists the uuids it consumed in `user_message_uuids`. */
  uuid: string
}

export type ClaudeAgentDriverConfig = {
  claudeBinary: string
  claudeBinarySha256: string
  /** Directory this account's isolated `claude` config/credentials live in (-> CLAUDE_CONFIG_DIR). */
  claudeConfigDir: string
  credential: ClaudeCredential
  accountRef?: string
  model?: string
  environment?: Record<string, string>
  /** Noop's own servers (ai-memory's bridge); they win over a host server of the same name. */
  mcpServers?: ClaudeMcpServers
  /** The host's MCP servers for each session, resolved when its query opens. */
  resolveSessionMcpServers?: SessionMcpResolver
  /** Extra local plugin directories (e.g. Noop's copy of ai-memory's skills), added beside the user's own plugins. */
  plugins?: string[]
  permissionMode: 'default' | 'acceptEdits' | 'bypassPermissions'
  /**
   * Noop's overlay on the user's Claude settings (e.g. ai-memory's command
   * hooks), passed as the SDK's flag-settings layer (`--settings`): it lives
   * only in this process, never in the user's settings files.
   */
  settings?: Exclude<ClaudeSDKOptions['settings'], string>
  /** Noop's default reasoning effort, the SDK's `effort` option (overrides the user's `effortLevel` setting). */
  effort?: ClaudeSDKOptions['effort']
  pendingRequestCapacity: number
  requestTimeoutMs: number
  shutdownTimeoutMs: number
  /** Test-only hook; defaults to the real SDK's `query`. */
  queryFn?: ClaudeSDKQueryFn
}

export type ClaudeMcpServers = Record<
  string,
  | { type?: 'stdio'; command: string; args?: string[]; env?: Record<string, string> }
  | { type: 'http'; url: string; headers?: Record<string, string> }
>

/** Session MCP servers as the SDK's `mcpServers` option (`--mcp-config`). */
export function claudeMcpServers(servers: readonly SessionMcpServer[]): ClaudeMcpServers {
  return Object.fromEntries(
    servers.map((server) => [
      server.name,
      server.type === 'stdio'
        ? { type: 'stdio' as const, command: server.command, args: server.args, env: server.env }
        : { type: 'http' as const, url: server.url, headers: server.headers },
    ])
  )
}

type SessionOptions = {
  modelRef?: string
  instructions?: string
  aiMemoryEnv?: AiMemoryEnv
  claude?: BotHarnessConfig['claude']
}

function sessionSettings(overlay: ClaudeAgentDriverConfig['settings'], settings: ClaudeAgentDriverConfig['settings']) {
  if (!overlay) return settings
  if (!settings) return overlay
  const hooks = { ...overlay.hooks }
  for (const [event, entries] of Object.entries(settings.hooks ?? {})) {
    hooks[event] = [...(hooks[event] ?? []), ...entries]
  }
  return { ...overlay, ...settings, ...(Object.keys(hooks).length ? { hooks } : {}) }
}

type SessionState = {
  sessionId: string
  nativeSessionId: string
  cwd?: string
  lastSyncedTitle?: string
  generationFence: string
  query: ClaudeSDKQuery | null
  feed: PromptFeed | null
  /** How a live session was opened, kept so an idle reclaim can resume it the same way. */
  openOptions?: SessionOptions
  lazyResume?: SessionOptions & { cwd: string }
}

type ActiveTurn = {
  sessionId: string
  turnId: string
  startedAt: string
  currentMessageItemId: string | null
  toolItemsByNativeId: Map<string, string>
  streamingToolJsonByIndex: Map<number, { nativeId: string; rawJson: string }>
  itemIds: Set<string>
  interrupted: boolean
  /** API message ids whose text/thinking blocks already arrived as stream events. */
  streamedMessageIds: Set<string>
  /** Content block index -> item id for the assistant message being streamed. */
  streamingBlocks: Map<number, string>
  /**
   * Steers pushed into this turn that no successful result has listed yet. A
   * steer that lands after the last tool round runs as a following native
   * turn; the Noop turn stays open until it is consumed.
   */
  pendingSteerUuids: Set<string>
  /** Main-loop usage summed over every native result of this Noop turn. */
  turnUsage: AgentTokenUsage | null
  /** Set when Claude rejected this turn on a usage limit (a rejected `rate_limit_event`; an assistant `rate_limit` error alone can be a transient 429). */
  limit?: { resetsAt: string | null }
}

type PendingApproval = {
  requestRef: string
  sessionId: string
  turnId: string
  /** Set when the request is an `AskUserQuestion` call, answered through userInput instead of an approval. */
  askUserQuestion?: { toolInput: Record<string, unknown>; questions: AskUserQuestion[] }
  resolve(result: ClaudeSDKPermissionResult): void
}

type AskUserQuestion = {
  question: string
  header: string
  multiSelect: boolean
  options: Array<{ label: string; description: string }>
}

export class ClaudeAgentDriver implements BundledAgentDriver {
  readonly #config: ClaudeAgentDriverConfig
  readonly #queryFn: ClaudeSDKQueryFn
  readonly #sessions = new Map<string, SessionState>()
  readonly #nativeSessionIds = new Map<string, string>()
  readonly #activeTurns = new Map<string, ActiveTurn>()
  /** Per-turn result usage summed over a session's turns in this driver (survives idle reclaim). */
  readonly #usageTotals = new Map<string, AgentTokenUsage>()
  readonly #consumeLoops = new Map<string, Promise<void>>()
  readonly #idleTimers = new Map<string, ReturnType<typeof setTimeout>>()
  /** Idle sessions whose Claude Code process is still exiting. */
  readonly #reclaiming = new Map<string, Promise<unknown>>()
  readonly #items = new Map<string, AgentItem>()
  readonly #pendingApprovals = new Map<string, PendingApproval>()
  readonly #eventQueue: AgentEvent[] = []
  readonly #eventWaiters = new Set<() => void>()
  #verifiedBinaryPath: string | null = null
  #initialization: AgentDriverInitialization | null = null
  #initializing: Promise<AgentDriverInitialization> | null = null
  #generation = 0
  #eventSequence = 0
  #requestSequence = 0
  #closed = false

  constructor(config: ClaudeAgentDriverConfig) {
    this.#config = config
    this.#queryFn = config.queryFn ?? (sdkQuery as unknown as ClaudeSDKQueryFn)
  }

  descriptor() {
    return CLAUDE_DRIVER_DESCRIPTOR
  }

  processIds() {
    return []
  }

  diagnostics() {
    return { processIds: this.processIds(), driverGeneration: this.#generation }
  }

  initialize(input: AgentDriverInitializeInput) {
    if (this.#initialization) return Promise.resolve(this.#initialization)
    this.#initializing ??= this.#initialize(input)
    return this.#initializing
  }

  async startSession(input: StartAgentSession): Promise<AgentSessionBinding> {
    // Emitted before opening the query so it always precedes anything the
    // background consume loop produces (e.g. thread.metadataChanged from
    // system/init), regardless of how the two race.
    this.#emit(input.sessionId, undefined, { type: 'thread.started' })
    const nativeSessionId = await this.#openQuery(input.sessionId, {
      cwd: input.workspaceRoot,
      resume: undefined,
      generationFence: input.generationFence,
      modelRef: input.executionProfile.modelRef,
      instructions: input.executionProfile.instructions,
      aiMemoryEnv: input.executionProfile.aiMemoryEnv,
      claude: input.executionProfile.harnessConfig?.claude,
    })
    return {
      sessionId: input.sessionId,
      nativeSessionId,
      generationFence: input.generationFence,
    }
  }

  async resumeSession(input: ResumeAgentSession): Promise<AgentSessionBinding> {
    const current = this.#sessions.get(input.sessionId)
    if (current) {
      if (
        current.nativeSessionId !== input.nativeSessionId ||
        current.generationFence !== input.generationFence
      ) {
        throw new ClaudeDriverError(
          'driver_protocol_error',
          `Session ${input.sessionId} conflicts with its active Claude binding.`
        )
      }
      return {
        sessionId: input.sessionId,
        nativeSessionId: current.nativeSessionId,
        generationFence: current.generationFence,
      }
    }
    this.#sessions.set(input.sessionId, {
      sessionId: input.sessionId,
      nativeSessionId: input.nativeSessionId,
      generationFence: input.generationFence,
      query: null,
      feed: null,
      lazyResume: {
        cwd: input.workspaceRoot,
        modelRef: input.executionProfile?.modelRef,
        instructions: input.executionProfile?.instructions,
        aiMemoryEnv: input.executionProfile?.aiMemoryEnv,
        claude: input.executionProfile?.harnessConfig?.claude,
      },
    })
    this.#nativeSessionIds.set(input.nativeSessionId, input.sessionId)
    return {
      sessionId: input.sessionId,
      nativeSessionId: input.nativeSessionId,
      generationFence: input.generationFence,
    }
  }

  async dispatch(input: AgentCommand): Promise<AgentCommandAcceptance> {
    if (input.command.kind === 'turn.interrupt') {
      const state = this.#requiredSession(input.command.sessionId)
      await this.interrupt({
        sessionId: input.command.sessionId,
        turnId: input.command.turnId,
        generationFence: input.command.generationFence ?? state.generationFence,
      })
      return { accepted: true, commandId: input.commandId }
    }
    if (input.command.kind === 'session.close') {
      await this.#closeSession(input.command.sessionId)
      return { accepted: true, commandId: input.commandId }
    }
    if (input.command.kind === 'turn.steer') {
      this.#steerTurn(input.commandId, input.command)
      return { accepted: true, commandId: input.commandId }
    }
    if (input.command.kind !== 'turn.dispatch') {
      throw new ClaudeDriverError(
        'driver_protocol_error',
        `Claude Driver does not support ${input.command.kind}.`
      )
    }
    if (input.command.input.schemaVersion !== '1') {
      throw new ClaudeDriverError(
        'driver_protocol_error',
        `Claude Driver does not support canonical input schema ${input.command.input.schemaVersion}.`
      )
    }
    this.#clearIdleReclaim(input.command.sessionId)
    await this.#reclaiming.get(input.command.sessionId)
    let state = this.#requiredSession(input.command.sessionId)
    if (!state.feed && state.lazyResume) {
      const lazy = state.lazyResume
      this.#sessions.delete(input.command.sessionId)
      await this.#openQuery(input.command.sessionId, {
        cwd: lazy.cwd,
        // Claude has no transcript to resume until the first prompt. Keep the
        // UUID already bound to the empty chat across an idle reclaim or restart.
        ...(input.command.firstTurn ? { sessionId: state.nativeSessionId } : { resume: state.nativeSessionId }),
        generationFence: state.generationFence,
        modelRef: input.command.options?.modelRef ?? lazy.modelRef,
        instructions: lazy.instructions,
        aiMemoryEnv: lazy.aiMemoryEnv,
        claude: lazy.claude,
      })
      state = this.#requiredSession(input.command.sessionId)
      this.#clearIdleReclaim(input.command.sessionId)
    }
    if (this.#activeTurns.has(input.command.sessionId)) {
      throw new ClaudeDriverError(
        'driver_protocol_error',
        `Claude session ${input.command.sessionId} already has an active turn.`
      )
    }
    const startedAt = new Date().toISOString()
    const activeTurn: ActiveTurn = {
      sessionId: input.command.sessionId,
      turnId: input.command.turnId,
      startedAt,
      currentMessageItemId: null,
      toolItemsByNativeId: new Map(),
      streamingToolJsonByIndex: new Map(),
      itemIds: new Set(),
      interrupted: false,
      streamedMessageIds: new Set(),
      streamingBlocks: new Map(),
      pendingSteerUuids: new Set(),
      turnUsage: null,
    }
    this.#activeTurns.set(input.command.sessionId, activeTurn)
    this.#emit(input.command.sessionId, input.command.turnId, {
      type: 'turn.started',
      turn: {
        turnId: input.command.turnId,
        status: 'inProgress',
        itemsView: 'full',
        items: [],
        startedAt,
      },
    })

    this.#emitUserMessageItem(activeTurn, input.commandId, input.command.input.parts, startedAt)

    state.feed?.push({
      type: 'user',
      message: { role: 'user', content: textContent(input.command.input.parts) },
      parent_tool_use_id: null,
      uuid: randomUUID(),
    })

    return {
      accepted: true,
      commandId: input.commandId,
      turnBinding: {
        sessionId: input.command.sessionId,
        turnId: input.command.turnId,
        driverTurnId: `claude:${state.nativeSessionId}:${input.command.turnId}`,
        generationFence: state.generationFence,
      },
    }
  }

  #steerTurn(
    commandId: string,
    command: Extract<AgentCommand['command'], { kind: 'turn.steer' }>
  ) {
    const state = this.#requiredSession(command.sessionId)
    if (command.generationFence !== undefined && command.generationFence !== state.generationFence) {
      throw new ClaudeDriverError(
        'driver_protocol_error',
        `Generation fence mismatch for session ${command.sessionId}.`
      )
    }
    if (command.input.schemaVersion !== '1') {
      throw new ClaudeDriverError(
        'driver_protocol_error',
        `Claude Driver does not support canonical input schema ${command.input.schemaVersion}.`
      )
    }
    const activeTurn = this.#activeTurns.get(command.sessionId)
    if (!state.feed || !activeTurn || activeTurn.turnId !== command.turnId) {
      throw new ClaudeDriverError(
        'driver_protocol_error',
        `Claude turn ${command.sessionId}/${command.turnId} is not active.`
      )
    }
    this.#emitUserMessageItem(activeTurn, commandId, command.input.parts, new Date().toISOString())
    const uuid = randomUUID()
    activeTurn.pendingSteerUuids.add(uuid)
    state.feed.push({
      type: 'user',
      message: { role: 'user', content: textContent(command.input.parts) },
      parent_tool_use_id: null,
      uuid,
    })
  }

  #emitUserMessageItem(activeTurn: ActiveTurn, commandId: string, parts: AgentInputPart[], createdAt: string) {
    const itemId = claudeItemId(activeTurn, 'user', commandId)
    const userMessage: AgentItem = {
      itemId,
      turnId: activeTurn.turnId,
      type: 'userMessage',
      status: 'completed',
      visibility: 'user',
      content: structuredClone(parts),
      createdAt,
      completedAt: createdAt,
    }
    activeTurn.itemIds.add(itemId)
    this.#items.set(itemId, userMessage)
    // Omit completedAt instead of setting it to undefined: an own undefined key
    // survives structuredClone in the App Server journal and fails the
    // Agent Protocol schema (completedAt must be a string when present).
    const { completedAt: _completedAt, ...startedUserMessage } = userMessage
    this.#emit(activeTurn.sessionId, activeTurn.turnId, {
      type: 'item.started',
      item: { ...startedUserMessage, status: 'inProgress' },
    })
    this.#emit(activeTurn.sessionId, activeTurn.turnId, {
      type: 'item.completed',
      item: userMessage,
    })
  }

  async *events(_input: AgentEventCursor): AsyncIterable<AgentEventBatch> {
    while (!this.#closed || this.#eventQueue.length > 0) {
      const event = this.#eventQueue.shift()
      if (event) {
        yield { sessionId: event.sessionId, cursor: event.cursor, events: [event] }
        continue
      }
      await new Promise<void>((resolve) => this.#eventWaiters.add(resolve))
    }
  }

  async respond(input: AgentServerResponse) {
    const pending = this.#pendingApprovals.get(String(input.requestId))
    if (!pending) {
      throw new ClaudeDriverError(
        'driver_protocol_error',
        `Unknown Claude server request ${String(input.requestId)}.`
      )
    }
    if (pending.sessionId !== input.sessionId) {
      throw new ClaudeDriverError(
        'driver_protocol_error',
        `Claude server request ${pending.requestRef} belongs to another session.`
      )
    }
    if (pending.askUserQuestion) {
      // The SDK's AskUserQuestion takes the host's answers as `answers` on the
      // tool input (question text -> answer; multi-select comma-separated).
      pending.resolve({
        behavior: 'allow',
        updatedInput: {
          ...pending.askUserQuestion.toolInput,
          answers: askUserQuestionAnswers(pending.askUserQuestion.questions, input.response),
        },
      })
      this.#pendingApprovals.delete(pending.requestRef)
      this.#emit(pending.sessionId, pending.turnId, {
        type: 'userInput.resolved',
        requestRef: pending.requestRef,
      })
      return
    }
    const approved = isApprovedResponse(input.response)
    const message = isRecord(input.response) && typeof input.response.message === 'string'
      ? input.response.message.trim()
      : ''
    pending.resolve(
      approved
        ? { behavior: 'allow' }
        : { behavior: 'deny', message: message || 'Denied by user.' }
    )
    this.#pendingApprovals.delete(pending.requestRef)
    this.#emit(pending.sessionId, pending.turnId, {
      type: 'approval.resolved',
      requestRef: pending.requestRef,
      nativeResolution: approved ? 'accepted' : 'declined',
    })
  }

  async interrupt(input: InterruptAgentSession) {
    const state = this.#requiredSession(input.sessionId)
    if (state.generationFence !== input.generationFence) {
      throw new ClaudeDriverError(
        'driver_protocol_error',
        `Generation fence mismatch for session ${input.sessionId}.`
      )
    }
    const activeTurn = this.#activeTurns.get(input.sessionId)
    if (!activeTurn || activeTurn.turnId !== input.turnId) {
      throw new ClaudeDriverError(
        'driver_protocol_error',
        `Claude turn ${input.sessionId}/${input.turnId} is not active.`
      )
    }
    activeTurn.interrupted = true
    this.#cancelApprovalsForSession(input.sessionId)
    await state.query?.interrupt()
  }

  async shutdown(_reason: ShutdownReason) {
    if (this.#closed) return
    this.#closed = true
    for (const timer of this.#idleTimers.values()) clearTimeout(timer)
    this.#idleTimers.clear()
    for (const pending of this.#pendingApprovals.values()) {
      pending.resolve({ behavior: 'deny', message: 'Claude Driver is shutting down.' })
    }
    this.#pendingApprovals.clear()
    const shutdowns = [...this.#sessions.values()].map((state) => {
      state.feed?.close()
      try {
        state.query?.close()
      } catch {
        // best-effort: the underlying process may have already exited
      }
    })
    void shutdowns
    await withTimeout(
      Promise.allSettled([...this.#consumeLoops.values()]),
      this.#config.shutdownTimeoutMs,
      'Claude Driver shutdown'
    ).catch(() => undefined)
    this.#sessions.clear()
    this.#nativeSessionIds.clear()
    this.#activeTurns.clear()
    this.#consumeLoops.clear()
    this.#items.clear()
    this.#wakeEventConsumers()
  }

  async #initialize(input: AgentDriverInitializeInput): Promise<AgentDriverInitialization> {
    if (this.#closed) {
      throw new ClaudeDriverError('driver_closed', 'Claude Driver is closed.')
    }
    const binary = await verifyClaudeBinary(
      this.#config.claudeBinary,
      this.#config.claudeBinarySha256
    )
    this.#verifiedBinaryPath = binary.path
    // The durable incarnation keeps approval request refs unique across restarts.
    this.#generation = input.processIncarnation ?? this.#generation + 1
    this.#initialization = {
      capabilities: NORMALIZED_CAPABILITIES,
      driverGeneration: this.#generation,
    }
    return this.#initialization
  }

  async #openQuery(
    sessionId: string,
    input: SessionOptions & {
      cwd: string
      resume?: string
      sessionId?: string
      generationFence: string
    }
  ): Promise<string> {
    if (!this.#verifiedBinaryPath) {
      throw new ClaudeDriverError(
        'driver_closed',
        'Claude Driver must initialize before starting a session.'
      )
    }
    const hostMcpServers = this.#config.resolveSessionMcpServers
      ? claudeMcpServers(
          await this.#config.resolveSessionMcpServers({
            harnessId: 'claude',
            workspaceRoot: input.cwd,
            agentHome: this.#config.claudeConfigDir,
          })
        )
      : {}
    const mcpServers = { ...hostMcpServers, ...this.#config.mcpServers }
    const { permissionMode = this.#config.permissionMode, settings: botSettings, ...toolOptions } = input.claude ?? {}
    const settings = sessionSettings(this.#config.settings, botSettings)
    const feed = createPromptFeed()
    const ready = createDeferred<string>()
    const claudeQuery = this.#queryFn({
      prompt: feed.iterable,
      options: {
        cwd: input.cwd,
        resume: input.resume,
        sessionId: input.sessionId,
        pathToClaudeCodeExecutable: this.#verifiedBinaryPath,
        env: resolveClaudeSessionEnvironment(process.env, {
          credential: this.#config.credential,
          claudeConfigDir: this.#config.claudeConfigDir,
          // The `noop-orch` CLI identifies its caller by this thread handle.
          extra: {
            ...this.#config.environment,
            NOOP_ORCHESTRATION_HANDLE: `thread:${sessionId}`,
            ...input.aiMemoryEnv,
          },
        }),
        model: resolveModelOption(input.modelRef, this.#config.model),
        // Noop bot identity and memory: appended to Claude Code's own prompt,
        // never written into the user's CLAUDE.md or Claude config.
        ...(input.instructions?.trim()
          ? { systemPrompt: { type: 'preset' as const, preset: 'claude_code' as const, append: input.instructions } }
          : {}),
        ...(Object.keys(mcpServers).length > 0 ? { mcpServers } : {}),
        ...toolOptions,
        ...(settings ? { settings } : {}),
        ...(this.#config.effort ? { effort: this.#config.effort } : {}),
        // Noop's skills (`recruit-bots`), as a local plugin added to the user's own.
        ...localPlugins([this.#config.environment?.NOOP_ORCHESTRATION_SKILLS_DIR, ...(this.#config.plugins ?? [])]),
        permissionMode,
        // Required for permissionMode `bypassPermissions`.
        allowDangerouslySkipPermissions: input.claude?.permissionMode === undefined || permissionMode === 'bypassPermissions',
        includePartialMessages: true,
        // The SDK never calls canUseTool under bypassPermissions (and warns when it is passed).
        ...(permissionMode === 'bypassPermissions'
          ? {}
          : {
              canUseTool: (toolName: string, toolInput: Record<string, unknown>, options: Parameters<NonNullable<ClaudeSDKOptions['canUseTool']>>[2]) =>
                this.#canUseTool(sessionId, toolName, toolInput, options),
            }),
        // noop-orch main-agent guard: an in-process PreToolUse hook (it runs
        // under bypassPermissions too, where canUseTool does not).
        ...(this.#config.environment?.NOOP_ORCHESTRATION_URL && this.#config.environment.NOOP_ORCHESTRATION_TOKEN
          ? {
              hooks: {
                PreToolUse: [
                  {
                    matcher: 'Bash',
                    hooks: [
                      (hookInput: ClaudeSDKHookInput) =>
                        noopOrchPreToolUse(hookInput, {
                          url: this.#config.environment!.NOOP_ORCHESTRATION_URL!,
                          token: this.#config.environment!.NOOP_ORCHESTRATION_TOKEN!,
                          handle: `thread:${sessionId}`,
                        }),
                    ],
                  },
                ],
              },
            }
          : {}),
      } satisfies ClaudeSDKOptions,
    })
    const consumeLoop = this.#consumeQuery(sessionId, claudeQuery, ready)
    this.#consumeLoops.set(sessionId, consumeLoop)
    let nativeSessionId: string
    try {
      nativeSessionId = await withTimeout(
        ready.promise,
        this.#config.requestTimeoutMs,
        'Claude session start'
      )
    } catch (error) {
      feed.close()
      try {
        claudeQuery.close()
      } catch {
        // ignore best-effort cleanup failure
      }
      throw error
    }
    this.#sessions.set(sessionId, {
      sessionId,
      nativeSessionId,
      cwd: input.cwd,
      generationFence: input.generationFence,
      query: claudeQuery,
      feed,
      openOptions: { modelRef: input.modelRef, instructions: input.instructions, aiMemoryEnv: input.aiMemoryEnv, claude: input.claude },
    })
    this.#nativeSessionIds.set(nativeSessionId, sessionId)
    this.#armIdleReclaim(sessionId)
    return nativeSessionId
  }

  #armIdleReclaim(sessionId: string) {
    this.#clearIdleReclaim(sessionId)
    const timer = setTimeout(() => this.#reclaimIdleSession(sessionId), IDLE_SESSION_RECLAIM_MS)
    timer.unref?.()
    this.#idleTimers.set(sessionId, timer)
  }

  #clearIdleReclaim(sessionId: string) {
    const timer = this.#idleTimers.get(sessionId)
    if (timer) clearTimeout(timer)
    this.#idleTimers.delete(sessionId)
  }

  /**
   * Ends an idle session's Claude Code process (stdin EOF, so it exits on its
   * own and runs its SessionEnd hook) and leaves the session to resume lazily
   * on the next message, exactly as a session resumed after a restart.
   */
  #reclaimIdleSession(sessionId: string) {
    this.#idleTimers.delete(sessionId)
    const state = this.#sessions.get(sessionId)
    if (!state?.feed || !state.cwd || this.#activeTurns.has(sessionId)) return
    this.#sessions.set(sessionId, {
      sessionId,
      nativeSessionId: state.nativeSessionId,
      cwd: state.cwd,
      generationFence: state.generationFence,
      query: null,
      feed: null,
      lazyResume: { cwd: state.cwd, ...state.openOptions },
    })
    state.feed.close()
    try {
      state.query?.close()
    } catch {
      // best-effort: the process may already have exited
    }
    const consumeLoop = this.#consumeLoops.get(sessionId) ?? Promise.resolve()
    const exited = withTimeout(consumeLoop, this.#config.shutdownTimeoutMs, 'Claude idle session close')
      .catch(() => undefined)
      .finally(() => this.#reclaiming.delete(sessionId))
    this.#reclaiming.set(sessionId, exited)
  }

  async #consumeQuery(
    sessionId: string,
    claudeQuery: ClaudeSDKQuery,
    ready: Deferred<string> | null
  ) {
    try {
      for await (const message of claudeQuery) {
        if (ready && !ready.settled) {
          const nativeSessionId = messageSessionId(message)
          if (nativeSessionId) {
            ready.settled = true
            ready.resolve(nativeSessionId)
          }
        }
        this.#handleMessage(sessionId, message)
      }
    } catch (error) {
      if (ready && !ready.settled) {
        ready.settled = true
        ready.reject(toDriverError(error))
      }
      this.#failActiveTurn(sessionId, error)
    } finally {
      this.#consumeLoops.delete(sessionId)
    }
  }

  #handleMessage(sessionId: string, message: SDKMessage) {
    if (message.type === 'system' && message.subtype === 'init') {
      this.#emit(sessionId, undefined, {
        type: 'thread.metadataChanged',
        ...(this.#config.accountRef ? { accountRef: this.#config.accountRef } : {}),
      })
      const unhealthyServers = message.mcp_servers.filter(
        (server) => server.status !== 'connected'
      )
      if (unhealthyServers.length > 0) {
        this.#emit(sessionId, undefined, {
          type: 'warning.raised',
          warning: {
            code: 'claude_mcp_server_unhealthy',
            message:
              unhealthyServers.length === 1
                ? `Connector "${unhealthyServers[0]!.name}" is not connected.`
                : `Connectors not connected: ${unhealthyServers.map((s) => s.name).join(', ')}.`,
            severity: 'warning',
            recoverable: true,
          },
        })
      }
      return
    }
    if (message.type === 'rate_limit_event') {
      const activeTurn = this.#activeTurns.get(sessionId)
      const info = message.rate_limit_info
      // A rejected window that overage still covers lets the request through.
      if (activeTurn && info.status === 'rejected' && !info.isUsingOverage) {
        // `resetsAt` is unix seconds.
        activeTurn.limit = { resetsAt: info.resetsAt ? new Date(info.resetsAt * 1000).toISOString() : null }
      }
      return
    }
    if (
      message.type === 'system' ||
      message.type === 'tool_progress' ||
      message.type === 'tool_use_summary' ||
      message.type === 'auth_status' ||
      // Claude Code's own command bookkeeping; no Noop item corresponds to it.
      (message.type as string) === 'command_lifecycle'
    ) {
      return
    }
    if (message.type === 'stream_event') {
      this.#handleStreamEvent(sessionId, message)
      return
    }
    if (message.type === 'assistant') {
      this.#handleAssistantMessage(sessionId, message)
      return
    }
    if (message.type === 'user' && 'message' in message) {
      this.#handleUserMessage(sessionId, message)
      return
    }
    if (message.type === 'result') {
      this.#handleResult(sessionId, message)
      return
    }
    const activeTurn = this.#activeTurns.get(sessionId)
    this.#emit(sessionId, activeTurn?.turnId, {
      type: 'compatibility.raised',
      nativeType: message.type,
      required: false,
      warning: {
        code: 'claude_unmapped_message',
        message: `Unmapped Claude SDK message type: ${message.type}.`,
        severity: 'info',
        recoverable: true,
      },
    })
  }

  #handleAssistantMessage(sessionId: string, message: Extract<SDKMessage, { type: 'assistant' }>) {
    const activeTurn = this.#activeTurns.get(sessionId)
    // A subagent's messages belong to its Task tool call, not the main reply;
    // their stream events are skipped too (see #handleStreamEvent).
    if (!activeTurn || message.parent_tool_use_id !== null) return
    const blocks = Array.isArray(message.message.content) ? message.message.content : []
    const streamed = activeTurn.streamedMessageIds.has(message.message.id)
    for (const block of blocks) {
      if (streamed && (block.type === 'text' || block.type === 'thinking')) continue
      if (block.type === 'text') {
        this.#emitAgentMessageItem(activeTurn, block.text)
        continue
      }
      if (block.type === 'thinking') {
        this.#emitReasoningItem(activeTurn, block.thinking)
        continue
      }
      if (block.type === 'tool_use') {
        this.#emitToolCallStarted(activeTurn, block.id, block.name, block.input as Record<string, unknown>)
        continue
      }
      // other block types (redacted_thinking, server_tool_use, ...) are not
      // structurally required for v1; surfaced via the default fallback below.
      this.#emit(sessionId, activeTurn.turnId, {
        type: 'compatibility.raised',
        nativeType: `assistant.content[${block.type}]`,
        required: false,
        warning: {
          code: 'claude_unmapped_content_block',
          message: `Unmapped assistant content block type: ${block.type}.`,
          severity: 'info',
          recoverable: true,
        },
      })
    }
  }

  // Partial messages stream text, thinking, and tool_use blocks token by token;
  // the complete assistant message that follows updates or confirms tool_use inputs.
  #handleStreamEvent(sessionId: string, message: Extract<SDKMessage, { type: 'stream_event' }>) {
    const activeTurn = this.#activeTurns.get(sessionId)
    if (!activeTurn || message.parent_tool_use_id !== null) return
    const event = message.event
    if (event.type === 'message_start') {
      activeTurn.streamedMessageIds.add(event.message.id)
      activeTurn.streamingBlocks.clear()
      activeTurn.streamingToolJsonByIndex.clear()
      return
    }
    if (event.type === 'content_block_start') {
      const block = event.content_block
      if (block.type === 'tool_use') {
        if (activeTurn.currentMessageItemId) {
          this.#finishItem(activeTurn, activeTurn.currentMessageItemId, 'completed')
          activeTurn.currentMessageItemId = null
        }
        const initialInput = isRecord(block.input) ? block.input : {}
        this.#emitToolCallStarted(activeTurn, block.id, block.name, initialInput)
        activeTurn.streamingToolJsonByIndex.set(event.index, {
          nativeId: block.id,
          rawJson: '',
        })
        return
      }
      if (block.type !== 'text' && block.type !== 'thinking') return
      if (activeTurn.currentMessageItemId) {
        this.#finishItem(activeTurn, activeTurn.currentMessageItemId, 'completed')
        activeTurn.currentMessageItemId = null
      }
      const kind = block.type === 'text' ? 'message' : 'reasoning'
      const itemId = claudeItemId(activeTurn, kind, String(activeTurn.itemIds.size))
      activeTurn.itemIds.add(itemId)
      activeTurn.streamingBlocks.set(event.index, itemId)
      const base = {
        itemId,
        turnId: activeTurn.turnId,
        status: 'inProgress' as const,
        createdAt: new Date().toISOString(),
      }
      const item: AgentItem = block.type === 'text'
        ? { ...base, type: 'agentMessage', visibility: 'user', text: '', phase: 'final' }
        : { ...base, type: 'reasoning', visibility: 'developer', summary: [], content: [''] }
      this.#items.set(itemId, item)
      this.#emit(sessionId, activeTurn.turnId, { type: 'item.started', item })
      return
    }
    if (event.type === 'content_block_delta') {
      if (event.delta.type === 'input_json_delta') {
        const streamingTool = activeTurn.streamingToolJsonByIndex.get(event.index)
        if (streamingTool && typeof event.delta.partial_json === 'string') {
          streamingTool.rawJson += event.delta.partial_json
        }
        return
      }
      const itemId = activeTurn.streamingBlocks.get(event.index)
      const item = itemId ? this.#items.get(itemId) : undefined
      if (!itemId || !item) return
      if (event.delta.type === 'text_delta' && item.type === 'agentMessage') {
        this.#items.set(itemId, { ...item, text: item.text + event.delta.text })
        this.#emit(sessionId, activeTurn.turnId, {
          type: 'item.delta',
          itemId,
          delta: { type: 'messageText', text: event.delta.text },
        })
      } else if (event.delta.type === 'thinking_delta' && item.type === 'reasoning') {
        this.#items.set(itemId, { ...item, content: [`${item.content[0] ?? ''}${event.delta.thinking}`] })
        this.#emit(sessionId, activeTurn.turnId, {
          type: 'item.delta',
          itemId,
          delta: { type: 'reasoningText', text: event.delta.thinking, contentIndex: 0 },
        })
      }
      return
    }
    if (event.type === 'content_block_stop') {
      const streamingTool = activeTurn.streamingToolJsonByIndex.get(event.index)
      if (streamingTool) {
        activeTurn.streamingToolJsonByIndex.delete(event.index)
        if (streamingTool.rawJson.trim()) {
          try {
            const parsed = JSON.parse(streamingTool.rawJson) as unknown
            if (isRecord(parsed)) {
              this.#emitToolCallStarted(activeTurn, streamingTool.nativeId, '', parsed)
            }
          } catch {
            // Final assistant message will carry the authoritative input object.
          }
        }
        return
      }
      const itemId = activeTurn.streamingBlocks.get(event.index)
      if (itemId) this.#finishItem(activeTurn, itemId, 'completed')
    }
  }

  #handleUserMessage(sessionId: string, message: Extract<SDKMessage, { type: 'user' }>) {
    const activeTurn = this.#activeTurns.get(sessionId)
    if (!activeTurn) return
    const content = message.message.content
    if (!Array.isArray(content)) return
    for (const block of content) {
      if (block.type !== 'tool_result') continue
      this.#emitToolCallCompleted(activeTurn, block.tool_use_id, block)
    }
  }

  #handleResult(sessionId: string, message: SDKResultMessage) {
    const activeTurn = this.#activeTurns.get(sessionId)
    if (!activeTurn) return
    const completedAt = new Date().toISOString()
    this.#finishOpenItems(activeTurn, activeTurn.interrupted ? 'interrupted' : 'completed')
    const cachedRead = message.usage.cache_read_input_tokens ?? 0
    const cacheWrite = message.usage.cache_creation_input_tokens ?? 0
    const totalContextTokens =
      message.usage.input_tokens +
      cachedRead +
      cacheWrite +
      message.usage.output_tokens
    const rawModelUsage = (message as unknown as Record<string, unknown>).modelUsage
    let modelContextWindow = 200_000
    if (rawModelUsage && typeof rawModelUsage === 'object') {
      for (const entry of Object.values(rawModelUsage as Record<string, unknown>)) {
        if (entry && typeof entry === 'object') {
          const win = (entry as Record<string, unknown>).contextWindow
          if (typeof win === 'number' && Number.isFinite(win) && win > 0) {
            modelContextWindow = Math.max(modelContextWindow, win)
          }
        }
      }
    }
    // `message.usage` is the main agent loop of this turn only (SDK: per-turn in
    // streaming-input sessions, no Task subagents). `last` is that turn, which
    // the composer reads as context occupancy; `total` sums the session's turns.
    const last: AgentTokenUsage = {
      totalTokens: totalContextTokens,
      inputTokens: message.usage.input_tokens,
      cachedInputTokens: cachedRead,
      cacheWriteInputTokens: cacheWrite,
      outputTokens: message.usage.output_tokens,
      reasoningOutputTokens: 0,
    }
    const previous = this.#usageTotals.get(sessionId)
    const total = previous ? addUsage(previous, last) : last
    this.#usageTotals.set(sessionId, total)
    activeTurn.turnUsage = activeTurn.turnUsage ? addUsage(activeTurn.turnUsage, last) : last
    this.#emit(sessionId, activeTurn.turnId, {
      type: 'usage.updated',
      usage: { total, last, modelContextWindow },
    })
    if (message.is_error) {
      // Error results do not list consumed uuids. A steer still queued runs as
      // the next native turn; otherwise nothing more runs for this turn.
      // (`queued_turn_count` alone is not enough on success: a late steer is
      // often dequeued before the result is written, so it reads 0.)
      if (!((message.queued_turn_count ?? 0) > 0)) activeTurn.pendingSteerUuids.clear()
    } else {
      for (const uuid of message.user_message_uuids ?? []) activeTurn.pendingSteerUuids.delete(uuid)
    }
    if (activeTurn.pendingSteerUuids.size > 0) {
      // A steer arrived after this native turn's last tool round, so the CLI
      // runs it as the next native turn: keep this Noop turn open for it.
      // After a Stop, the queued steer still runs (Query.interrupt() cannot
      // cancel queued messages), so interrupt that follow-up turn as well.
      if (activeTurn.interrupted) void this.#sessions.get(sessionId)?.query?.interrupt().catch(() => undefined)
      return
    }
    const status = activeTurn.interrupted
      ? ('interrupted' as const)
      : message.is_error
        ? ('failed' as const)
        : ('completed' as const)
    this.#emit(sessionId, activeTurn.turnId, {
      type: 'turn.completed',
      turn: {
        turnId: activeTurn.turnId,
        status,
        itemsView: 'full',
        items: [],
        usageReports: [{ scope: 'turn', tokens: activeTurn.turnUsage }],
        startedAt: activeTurn.startedAt,
        completedAt,
        durationMs: Date.parse(completedAt) - Date.parse(activeTurn.startedAt),
        // An is_error result with subtype "success" (e.g. an expired login)
        // was already explained by the SDK as assistant text in the
        // transcript, so it carries no separate turn error, unless a usage
        // limit caused it: the limit code and reset time are the turn error.
        ...(status === 'failed' && activeTurn.limit
          ? {
              error: {
                code: 'claude_usage_limit',
                message: 'Claude usage limit reached.',
                category: 'provider' as const,
                retryable: false,
                ...(activeTurn.limit.resetsAt ? { resetsAt: activeTurn.limit.resetsAt } : {}),
              },
            }
          : status === 'failed' && message.subtype !== 'success'
          ? {
              error: {
                code: message.subtype,
                message: resultErrorMessage(message),
                category: 'provider' as const,
                retryable: false,
              },
            }
          : {}),
      },
    })
    this.#activeTurns.delete(sessionId)
    for (const itemId of activeTurn.itemIds) this.#items.delete(itemId)
    void this.#syncNativeSessionSummary(sessionId)
  }

  async #syncNativeSessionSummary(sessionId: string) {
    const state = this.#sessions.get(sessionId)
    if (!state) return
    try {
      const info = await sdkGetSessionInfo(state.nativeSessionId, {
        ...(state.cwd ? { dir: state.cwd } : {}),
      })
      const candidate = (info?.customTitle || info?.summary || '').trim()
      if (
        candidate &&
        candidate !== state.lastSyncedTitle &&
        candidate !== info?.firstPrompt?.trim()
      ) {
        state.lastSyncedTitle = candidate
        this.#emit(sessionId, undefined, {
          type: 'thread.metadataChanged',
          title: candidate.slice(0, 240),
        })
      }
    } catch {
      // Best-effort SDK metadata sync
    }
  }

  #emitAgentMessageItem(activeTurn: ActiveTurn, text: string) {
    if (activeTurn.currentMessageItemId) {
      this.#finishItem(activeTurn, activeTurn.currentMessageItemId, 'completed')
    }
    const itemId = claudeItemId(activeTurn, 'message', String(activeTurn.itemIds.size))
    activeTurn.itemIds.add(itemId)
    activeTurn.currentMessageItemId = itemId
    const item: AgentItem = {
      itemId,
      turnId: activeTurn.turnId,
      type: 'agentMessage',
      status: 'inProgress',
      visibility: 'user',
      text,
      phase: 'final',
      createdAt: new Date().toISOString(),
    }
    this.#items.set(itemId, item)
    this.#emit(activeTurn.sessionId, activeTurn.turnId, { type: 'item.started', item })
    this.#finishItem(activeTurn, itemId, 'completed')
  }

  #emitReasoningItem(activeTurn: ActiveTurn, thinking: string) {
    const itemId = claudeItemId(activeTurn, 'reasoning', String(activeTurn.itemIds.size))
    activeTurn.itemIds.add(itemId)
    const item: AgentItem = {
      itemId,
      turnId: activeTurn.turnId,
      type: 'reasoning',
      status: 'completed',
      visibility: 'developer',
      summary: [],
      content: [thinking],
      createdAt: new Date().toISOString(),
      completedAt: new Date().toISOString(),
    }
    this.#items.set(itemId, item)
    this.#emit(activeTurn.sessionId, activeTurn.turnId, { type: 'item.started', item })
    this.#emit(activeTurn.sessionId, activeTurn.turnId, { type: 'item.completed', item })
  }

  #emitToolCallStarted(
    activeTurn: ActiveTurn,
    nativeToolUseId: string,
    toolName: string,
    toolInput: Record<string, unknown>
  ) {
    const existingItemId = activeTurn.toolItemsByNativeId.get(nativeToolUseId)
    if (existingItemId) {
      const existing = this.#items.get(existingItemId)
      if (existing?.type === 'toolCall') {
        const updated: AgentItem = {
          ...existing,
          arguments: toJsonValue(toolInput),
        }
        this.#items.set(existingItemId, updated)
        this.#emit(activeTurn.sessionId, activeTurn.turnId, {
          type: 'item.updated',
          item: updated,
        })
      }
      return
    }
    const itemId = claudeItemId(activeTurn, 'tool', nativeToolUseId)
    activeTurn.itemIds.add(itemId)
    activeTurn.toolItemsByNativeId.set(nativeToolUseId, itemId)
    const parsedTool = parseClaudeToolDescriptor(toolName)
    const item: AgentItem = {
      itemId,
      turnId: activeTurn.turnId,
      type: 'toolCall',
      status: 'inProgress',
      visibility: 'developer',
      toolCallKind: parsedTool.kind,
      tool: parsedTool.tool,
      arguments: toJsonValue(toolInput),
      createdAt: new Date().toISOString(),
    }
    this.#items.set(itemId, item)
    this.#emit(activeTurn.sessionId, activeTurn.turnId, { type: 'item.started', item })
  }

  #emitToolCallCompleted(
    activeTurn: ActiveTurn,
    nativeToolUseId: string,
    toolResult: { content?: unknown; is_error?: boolean }
  ) {
    const itemId = activeTurn.toolItemsByNativeId.get(nativeToolUseId)
    if (!itemId) return
    const existing = this.#items.get(itemId)
    if (existing?.type !== 'toolCall') return
    const completedAt = new Date().toISOString()
    const startedMs = existing.createdAt ? Date.parse(existing.createdAt) : NaN
    const durationMs = Number.isFinite(startedMs)
      ? Math.max(0, Date.parse(completedAt) - startedMs)
      : undefined
    const resultBlocks = toolResultContent(toolResult.content)
    const errorMessage = toolResult.is_error
      ? truncateMiddle(
          resultBlocks
            .map((entry) => (entry.type === 'text' ? entry.text : JSON.stringify(entry.value)))
            .join('\n'),
          1_500
        ) || 'Tool execution failed.'
      : undefined
    const completed: AgentItem = {
      ...existing,
      status: toolResult.is_error ? 'failed' : 'completed',
      ...(durationMs !== undefined ? { durationMs } : {}),
      output: {
        success: !toolResult.is_error,
        content: resultBlocks,
            ...(errorMessage
              ? {
                  error: {
                    code: 'tool_execution_failed',
                    message: errorMessage,
                    category: 'execution' as const,
                    retryable: true,
                  },
                }
              : {}),
      },
      completedAt,
    }
    this.#items.set(itemId, completed)
    this.#emit(activeTurn.sessionId, activeTurn.turnId, {
      type: 'item.completed',
      item: completed,
    })
  }

  #finishOpenItems(activeTurn: ActiveTurn, status: 'completed' | 'interrupted') {
    if (activeTurn.currentMessageItemId) {
      this.#finishItem(activeTurn, activeTurn.currentMessageItemId, status)
    }
    for (const itemId of activeTurn.streamingBlocks.values()) {
      this.#finishItem(activeTurn, itemId, status)
    }
    for (const itemId of activeTurn.toolItemsByNativeId.values()) {
      const item = this.#items.get(itemId)
      if (item?.type === 'toolCall' && item.status === 'inProgress') {
        this.#finishItem(activeTurn, itemId, status)
      }
    }
  }

  #finishItem(activeTurn: ActiveTurn, itemId: string, status: 'completed' | 'interrupted') {
    const item = this.#items.get(itemId)
    if (!item || item.status === 'completed' || item.status === 'failed') return
    const completed: AgentItem = { ...item, status, completedAt: new Date().toISOString() }
    this.#items.set(itemId, completed)
    this.#emit(activeTurn.sessionId, activeTurn.turnId, {
      type: 'item.completed',
      item: completed,
    })
  }

  #failActiveTurn(sessionId: string, error: unknown) {
    const activeTurn = this.#activeTurns.get(sessionId)
    if (!activeTurn) return
    this.#finishOpenItems(activeTurn, 'interrupted')
    this.#emit(sessionId, activeTurn.turnId, {
      type: 'warning.raised',
      warning: {
        code: 'claude_stream_failed',
        message: safeErrorMessage(error),
        severity: 'error',
        recoverable: false,
      },
    })
    this.#emit(sessionId, activeTurn.turnId, {
      type: 'turn.completed',
      turn: {
        turnId: activeTurn.turnId,
        status: 'failed',
        itemsView: 'full',
        items: [],
        startedAt: activeTurn.startedAt,
        completedAt: new Date().toISOString(),
        error: {
          code: 'claude_stream_failed',
          message: safeErrorMessage(error),
          category: 'provider',
          retryable: false,
        },
      },
    })
    this.#activeTurns.delete(sessionId)
    for (const itemId of activeTurn.itemIds) this.#items.delete(itemId)
  }

  #canUseTool(
    sessionId: string,
    toolName: string,
    toolInput: Record<string, unknown>,
    options: {
      toolUseID?: string
      decisionReason?: string
      description?: string
      suppressAlwaysAllowRule?: boolean
    }
  ): Promise<ClaudeSDKPermissionResult> {
    const activeTurn = this.#activeTurns.get(sessionId)
    if (!activeTurn) {
      return Promise.resolve({ behavior: 'deny', message: 'No active turn.' })
    }
    if (this.#pendingApprovals.size >= this.#config.pendingRequestCapacity) {
      return Promise.resolve({ behavior: 'deny', message: 'Approval queue is full.' })
    }
    this.#requestSequence += 1
    const requestRef = `claude:${this.#generation}:${activeTurn.turnId}:${this.#requestSequence}`
    const questions = toolName === 'AskUserQuestion' ? askUserQuestions(toolInput) : []
    return new Promise<ClaudeSDKPermissionResult>((resolve) => {
      this.#pendingApprovals.set(requestRef, {
        requestRef,
        sessionId,
        turnId: activeTurn.turnId,
        ...(questions.length > 0 ? { askUserQuestion: { toolInput, questions } } : {}),
        resolve,
      })
      const itemId =
        activeTurn.toolItemsByNativeId.get(options.toolUseID ?? '') ??
        claudeItemId(activeTurn, 'tool', options.toolUseID ?? toolName)
      if (questions.length > 0) {
        this.#emit(sessionId, activeTurn.turnId, {
          type: 'userInput.requested',
          request: {
            requestRef,
            itemId,
            requestedAt: new Date().toISOString(),
            questions: questions.map((question, index) => ({
              questionId: `q${index + 1}`,
              header: question.header,
              prompt: question.question,
              secret: false,
              allowOther: true,
              minSelections: 1,
              maxSelections: question.multiSelect ? Math.max(1, question.options.length) : 1,
              options: question.options.map((option, optionIndex) => ({
                optionId: `o${optionIndex + 1}`,
                label: option.label,
                description: option.description,
              })),
            })),
          },
        })
        return
      }
      this.#emit(sessionId, activeTurn.turnId, {
        type: 'approval.requested',
        request: {
          requestRef,
          itemId,
          requestedAt: new Date().toISOString(),
          ...(approvalJustification(options)
            ? { reason: approvalJustification(options) }
            : {}),
          ...(options.suppressAlwaysAllowRule ? { suppressCommandRule: true } : {}),
          action: { type: 'toolCall', tool: { name: toolName }, arguments: toJsonValue(redactCallNonce(toolInput)) },
          choices: [
            {
              choiceId: 'allow',
              label: 'Allow',
              decision: 'allow',
              scope: 'once',
              interruptsTurn: false,
            },
            {
              choiceId: 'deny',
              label: 'Deny',
              decision: 'deny',
              scope: 'once',
              interruptsTurn: true,
            },
          ],
        },
      })
    })
  }

  async #closeSession(sessionId: string) {
    this.#clearIdleReclaim(sessionId)
    await this.#reclaiming.get(sessionId)
    const state = this.#requiredSession(sessionId)
    const activeTurn = this.#activeTurns.get(sessionId)
    if (activeTurn) {
      activeTurn.interrupted = true
      this.#cancelApprovalsForSession(sessionId)
      await state.query?.interrupt().catch(() => undefined)
    }
    state.feed?.close()
    try {
      state.query?.close()
    } catch {
      // ignore best-effort cleanup failure
    }
    const consumeLoop = this.#consumeLoops.get(sessionId)
    if (consumeLoop) {
      await withTimeout(consumeLoop, this.#config.shutdownTimeoutMs, 'Claude session close').catch(
        () => undefined
      )
    }
    this.#sessions.delete(sessionId)
    this.#nativeSessionIds.delete(state.nativeSessionId)
    this.#activeTurns.delete(sessionId)
    this.#usageTotals.delete(sessionId)
    this.#emit(sessionId, undefined, { type: 'thread.closed', reason: 'session.close' })
  }

  #cancelApprovalsForSession(sessionId: string) {
    for (const [requestRef, pending] of this.#pendingApprovals) {
      if (pending.sessionId !== sessionId) continue
      pending.resolve({ behavior: 'deny', message: 'Turn interrupted.' })
      this.#pendingApprovals.delete(requestRef)
      this.#emit(
        pending.sessionId,
        pending.turnId,
        pending.askUserQuestion
          ? { type: 'userInput.resolved', requestRef }
          : { type: 'approval.resolved', requestRef, nativeResolution: 'cancelled' }
      )
    }
  }

  #emit(sessionId: string, turnId: string | undefined, payload: CanonicalRuntimeAgentEventPayload) {
    if (payload.type === 'turn.completed' && !this.#closed) this.#armIdleReclaim(sessionId)
    this.#eventSequence += 1
    const cursor = String(this.#eventSequence)
    this.#eventQueue.push({
      eventId: `claude:${this.#generation}:${cursor}`,
      sessionId,
      ...(turnId ? { turnId } : {}),
      cursor,
      driverGeneration: this.#generation,
      nativeSchemaVersion: CLAUDE_DRIVER_DESCRIPTOR.nativeSchemaVersion,
      payload,
    })
    this.#wakeEventConsumers()
  }

  #wakeEventConsumers() {
    for (const resolve of this.#eventWaiters) resolve()
    this.#eventWaiters.clear()
  }

  #requiredSession(sessionId: string) {
    const state = this.#sessions.get(sessionId)
    if (!state) {
      throw new ClaudeDriverError('session_not_found', `Claude session ${sessionId} is not active.`)
    }
    return state
  }
}

export { ClaudeDriverError, verifyClaudeBinary }
export type { ClaudeCredential }

// ---- prompt feed: a minimal async-iterable queue so one `query()` call
// stays open across many turns instead of spawning a process per turn. ----

type PromptFeed = {
  iterable: AsyncIterable<ClaudeSDKUserMessageInput>
  push(message: ClaudeSDKUserMessageInput): void
  close(): void
}

function createPromptFeed(): PromptFeed {
  const queue: ClaudeSDKUserMessageInput[] = []
  const waiters: Array<(result: IteratorResult<ClaudeSDKUserMessageInput>) => void> = []
  let closed = false
  return {
    iterable: {
      [Symbol.asyncIterator]() {
        return {
          next(): Promise<IteratorResult<ClaudeSDKUserMessageInput>> {
            const queued = queue.shift()
            if (queued) return Promise.resolve({ value: queued, done: false })
            if (closed) return Promise.resolve({ value: undefined, done: true })
            return new Promise((resolve) => waiters.push(resolve))
          },
        }
      },
    },
    push(message) {
      if (closed) return
      const waiter = waiters.shift()
      if (waiter) waiter({ value: message, done: false })
      else queue.push(message)
    },
    close() {
      if (closed) return
      closed = true
      for (const waiter of waiters.splice(0)) waiter({ value: undefined, done: true })
    },
  }
}

type Deferred<T> = {
  promise: Promise<T>
  resolve(value: T): void
  reject(error: unknown): void
  settled: boolean
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject, settled: false }
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number, operation: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () =>
            reject(new ClaudeDriverError('driver_request_timeout', `${operation} timed out after ${timeoutMs}ms.`)),
          timeoutMs
        )
      }),
    ])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

function addUsage(a: AgentTokenUsage, b: AgentTokenUsage): AgentTokenUsage {
  return {
    totalTokens: a.totalTokens + b.totalTokens,
    inputTokens: a.inputTokens + b.inputTokens,
    cachedInputTokens: a.cachedInputTokens + b.cachedInputTokens,
    cacheWriteInputTokens: a.cacheWriteInputTokens + b.cacheWriteInputTokens,
    outputTokens: a.outputTokens + b.outputTokens,
    reasoningOutputTokens: 0,
  }
}

function messageSessionId(message: SDKMessage): string | undefined {
  return 'session_id' in message && typeof message.session_id === 'string'
    ? message.session_id
    : undefined
}

function resolveModelOption(modelRef: string | undefined, fallback: string | undefined): string | undefined {
  if (!modelRef) return fallback
  return modelRef.startsWith(CLAUDE_MODEL_REF_PREFIX)
    ? modelRef.slice(CLAUDE_MODEL_REF_PREFIX.length)
    : modelRef
}

function textContent(parts: AgentInputPart[]): string {
  const nonText = parts.find((part) => part.type !== 'text')
  if (nonText) {
    throw new ClaudeDriverError(
      'driver_protocol_error',
      `Claude Driver does not support ${nonText.type} input yet.`
    )
  }
  return parts
    .filter((part): part is Extract<AgentInputPart, { type: 'text' }> => part.type === 'text')
    .map((part) => part.text)
    .join('\n')
}

function claudeItemId(activeTurn: ActiveTurn, kind: string, nativeId: string): string {
  return `claude:${activeTurn.sessionId}:${activeTurn.turnId}:${kind}:${nativeId}`
}

function parseClaudeToolDescriptor(toolName: string): {
  kind: 'mcp' | 'dynamic'
  tool: { name: string; namespace?: string; displayName?: string }
} {
  if (toolName.startsWith('mcp__')) {
    const remainder = toolName.slice('mcp__'.length)
    const sep = remainder.indexOf('__')
    if (sep > 0) {
      const namespace = remainder.slice(0, sep)
      const shortName = remainder.slice(sep + 2)
      return {
        kind: 'mcp',
        tool: {
          name: toolName,
          namespace,
          displayName: `${namespace} / ${shortName}`,
        },
      }
    }
    return { kind: 'mcp', tool: { name: toolName } }
  }
  return { kind: 'dynamic', tool: { name: toolName } }
}

function toolResultContent(content: unknown): Array<{ type: 'text'; text: string } | { type: 'data'; value: JsonValue }> {
  if (typeof content === 'string') return [{ type: 'text', text: content }]
  if (Array.isArray(content)) {
    return content.map((entry) =>
      isRecord(entry) && entry.type === 'text' && typeof entry.text === 'string'
        ? { type: 'text' as const, text: entry.text }
        : { type: 'data' as const, value: toJsonValue(entry) }
    )
  }
  if (content === undefined || content === null) return []
  return [{ type: 'data', value: toJsonValue(content) }]
}

function toJsonValue(value: unknown): JsonValue {
  if (value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return value
  }
  if (Array.isArray(value)) return value.map(toJsonValue)
  if (isRecord(value)) {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([, entry]) => entry !== undefined)
        .map(([key, entry]) => [key, toJsonValue(entry)])
    )
  }
  return String(value)
}

function localPlugins(paths: ReadonlyArray<string | undefined>) {
  const plugins = paths.filter((dir): dir is string => Boolean(dir)).map((dir) => ({ type: 'local' as const, path: dir }))
  return plugins.length > 0 ? { plugins } : {}
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function askUserQuestions(toolInput: Record<string, unknown>): AskUserQuestion[] {
  const questions = Array.isArray(toolInput.questions) ? toolInput.questions : []
  return questions.filter(isRecord).map((question) => ({
    question: typeof question.question === 'string' ? question.question : '',
    header: typeof question.header === 'string' && question.header ? question.header : 'Question',
    multiSelect: question.multiSelect === true,
    options: (Array.isArray(question.options) ? question.options : []).filter(isRecord).map((option) => ({
      label: typeof option.label === 'string' ? option.label : '',
      description: typeof option.description === 'string' ? option.description : '',
    })),
  }))
}

/** `response.answers` maps `q<n>` to chosen `o<n>` option ids or free text. */
function askUserQuestionAnswers(questions: AskUserQuestion[], response: unknown): Record<string, string> {
  const answers = isRecord(response) && isRecord(response.answers) ? response.answers : {}
  const result: Record<string, string> = {}
  questions.forEach((question, index) => {
    const values = answers[`q${index + 1}`]
    const parts = (Array.isArray(values) ? values : []).flatMap((value) => {
      if (typeof value !== 'string') return []
      const option = /^o\d+$/.test(value) ? question.options[Number(value.slice(1)) - 1] : undefined
      if (option) return [option.label]
      return value.trim() ? [value.trim()] : []
    })
    if (parts.length > 0) result[question.question] = parts.join(', ')
  })
  return result
}

function isApprovedResponse(response: unknown): boolean {
  if (!isRecord(response)) return false
  if (response.approved === true) return true
  return response.decision === 'accept' || response.decision === 'allow'
}

function resultErrorMessage(message: SDKResultMessage): string {
  if ('errors' in message && Array.isArray(message.errors) && message.errors.length > 0) {
    return truncateMiddle(message.errors.join('\n'), 2_000)
  }
  return `Claude turn ended with subtype ${message.subtype}.`
}

function safeErrorMessage(error: unknown): string {
  return truncateMiddle(error instanceof Error ? error.message : String(error), 2_000)
}

function toDriverError(error: unknown): ClaudeDriverError {
  if (error instanceof ClaudeDriverError) return error
  return new ClaudeDriverError('driver_protocol_error', safeErrorMessage(error), { cause: error })
}

/**
 * Why Claude Code asked: its `decisionReason` (e.g. "path outside allowed
 * directories"), else the bridge's human-readable `description`.
 */
export function approvalJustification(options: {
  decisionReason?: string
  description?: string
}): string | undefined {
  const reason = options.decisionReason?.trim() || options.description?.trim()
  return reason ? reason.slice(0, 4_096) : undefined
}

/** Kept in sync with NOOP_ORCH_TOKEN_PATTERN in desktop's orchestration-guard.ts. */
const NOOP_ORCH_TOKEN = /(^|[^A-Za-z0-9_.-])noop-orch($|[^A-Za-z0-9_.-])/
const CALL_NONCE_LINE = /^export NOOP_ORCH_CALL=\S*\n/

/** Drops the hook's `export NOOP_ORCH_CALL=…` line from a Bash input shown to the user. */
export function redactCallNonce(toolInput: Record<string, unknown>): Record<string, unknown> {
  return typeof toolInput.command === 'string' && CALL_NONCE_LINE.test(toolInput.command)
    ? { ...toolInput, command: toolInput.command.replace(CALL_NONCE_LINE, '') }
    : toolInput
}

/**
 * PreToolUse (Bash) hook of the `noop-orch` main-agent guard. Claude Code sets
 * `agent_id` only inside subagents. For a Bash call that runs noop-orch, the
 * Noop orchestration bridge decides: a subagent's mutating call is denied; the
 * main thread's call gets a one-time NOOP_ORCH_CALL line prepended, which the
 * bridge requires for mutating commands. When the bridge cannot answer, the
 * call is denied (noop-orch could not reach the bridge either).
 */
export async function noopOrchPreToolUse(
  input: ClaudeSDKHookInput,
  bridge: { url: string; token: string; handle: string }
): Promise<ClaudeSDKHookOutput> {
  if (input.hook_event_name !== 'PreToolUse') return {}
  const toolInput = isRecord(input.tool_input) ? input.tool_input : {}
  const command = typeof toolInput.command === 'string' ? toolInput.command : ''
  if (!NOOP_ORCH_TOKEN.test(command)) return {}
  const deny = (reason: string): ClaudeSDKHookOutput => ({
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'deny',
      permissionDecisionReason: reason,
    },
  })
  let answer: unknown
  try {
    const res = await fetch(`${bridge.url}/hook/claude-pre-tool-use`, {
      method: 'POST',
      headers: { authorization: `Bearer ${bridge.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        handle: bridge.handle,
        agentId: input.agent_id ?? null,
        toolUseId: input.tool_use_id,
        sessionId: input.session_id,
        command,
      }),
      signal: AbortSignal.timeout(10_000),
    })
    const body = (await res.json()) as { ok?: boolean; result?: unknown; error?: unknown }
    if (!body.ok) throw new Error(typeof body.error === 'string' ? body.error : `HTTP ${res.status}`)
    answer = body.result
  } catch (error) {
    return deny(`noop-orch: the Noop main-agent guard could not check this call (${safeErrorMessage(error)})`)
  }
  if (!isRecord(answer)) return deny('noop-orch: the Noop main-agent guard gave no answer')
  if (answer.decision === 'deny') {
    return deny(typeof answer.reason === 'string' ? answer.reason : 'noop-orch: denied by the Noop main-agent guard')
  }
  if (typeof answer.command === 'string') {
    return {
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        updatedInput: { ...toolInput, command: answer.command },
      },
    }
  }
  return {}
}
