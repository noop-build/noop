import { randomUUID } from 'node:crypto'
import { mkdir, rm } from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { Readable, Writable } from 'node:stream'
import * as acp from '@agentclientprotocol/sdk'
import type {
  AgentCommand,
  AgentCommandAcceptance,
  AgentDriverInitialization,
  AgentDriverInitializeInput,
  AgentEventBatch,
  AgentEventCursor,
  AgentEvent,
  AgentItem,
  AgentInputPart,
  AgentTokenUsage,
  CanonicalRuntimeAgentEventPayload,
  JsonValue,
  AgentServerResponse,
  AgentSessionBinding,
  BundledAgentDriver,
  DriverDescriptor,
  InterruptAgentSession,
  ResumeAgentSession,
  ShutdownReason,
  StartAgentSession,
} from '@noop-build/agent-runtime-contracts'
import type { SessionMcpResolver } from '@noop-build/agent-runtime-contracts'
import {
  agentInputPartPromptText,
  acpSessionMcpServers,
  DRIVER_CONTRACT_VERSION,
  EXECUTION_PROFILE_VERSION,
  truncateMiddle,
} from '@noop-build/agent-runtime-contracts'
import { verifyOpenCodeBinary } from './binary.js'
import { resolveOpenCodeCopilotToken } from './credentials.js'
import {
  openCodeEnvironment,
  writeIsolatedOpenCodeAuth,
} from './environment.js'
import { OpenCodeDriverError } from './errors.js'
import {
  writeOrchestrationHandleMap,
  writeOrchestrationHandlePlugin,
} from './orchestration-handle.js'
import { OpenCodeProcessSupervisor } from './process-supervisor.js'

export const OPENCODE_DRIVER_DESCRIPTOR = {
  driverId: 'opencode',
  contractVersion: DRIVER_CONTRACT_VERSION,
  nativeSchemaVersion: 'acp-v1',
  supportedExecutionProfileVersions: [EXECUTION_PROFILE_VERSION],
  capabilities: ['sessions', 'turns', 'interrupts', 'serverRequests'],
  supportedInputParts: ['text', 'skill'],
  supportedEventTypes: [
    'thread.started',
    'thread.metadataChanged',
    'thread.closed',
    'turn.started',
    'turn.completed',
    'turn.planUpdated',
    'item.started',
    'item.updated',
    'item.completed',
    'item.delta',
    'approval.requested',
    'approval.resolved',
    'usage.updated',
    'warning.raised',
  ],
  requiredArtifacts: ['opencode'],
} satisfies DriverDescriptor

export type OpenCodeAgentDriverConfig = {
  binary: string
  binarySha256: string
  home: string
  model?: string
  copilotToken?: string
  /** Merged into OPENCODE_CONFIG_CONTENT (ai-memory's plugin, MCP server and skills while memory is on). */
  configOverlay?: Record<string, unknown>
  /** Added to the OpenCode process env (a bot's ai-memory env on a per-bot driver). */
  environment?: Record<string, string>
  /** The host's MCP servers for each session, sent as ACP `mcpServers`. */
  resolveSessionMcpServers?: SessionMcpResolver
  pendingRequestCapacity: number
  requestTimeoutMs: number
  shutdownTimeoutMs: number
  stderrTailBytes?: number
}

const NORMALIZED_CAPABILITIES = {
  sessions: true,
  turns: true,
  interrupts: true,
  steer: false,
  serverRequests: true,
} as const

type ActiveTurn = {
  sessionId: string
  nativeSessionId: string
  turnId: string
  generationFence: string
  startedAt: string
  currentMessageItems: Partial<Record<'message' | 'reasoning', string>>
  messageStep: number
  itemIds: Set<string>
  interrupted: boolean
  /** User text from a "deny with a message", sent as the next prompt of this turn. */
  followUps: string[]
}

type PendingApproval = {
  requestRef: string
  sessionId: string
  nativeSessionId: string
  turnId: string
  options: acp.PermissionOption[]
  resolve(response: acp.RequestPermissionResponse): void
}

type OpenCodeSessionSettings = {
  modes: acp.SessionModeState | null
  configOptions: acp.SessionConfigOption[]
}

export class OpenCodeAgentDriver implements BundledAgentDriver {
  readonly #config: OpenCodeAgentDriverConfig
  readonly #sessions = new Map<
    string,
    AgentSessionBinding & {
      workspaceRoot?: string
      needsNativeResume?: boolean
    }
  >()
  readonly #sessionSettings = new Map<string, OpenCodeSessionSettings>()
  readonly #nativeSessions = new Map<string, string>()
  readonly #activeTurns = new Map<string, ActiveTurn>()
  readonly #turnRuns = new Map<string, Promise<void>>()
  readonly #items = new Map<string, AgentItem>()
  readonly #usageTotals = new Map<string, AgentTokenUsage>()
  readonly #contextWindows = new Map<string, number>()
  readonly #pendingApprovals = new Map<string, PendingApproval>()
  readonly #eventQueue: AgentEvent[] = []
  readonly #eventWaiters = new Set<() => void>()
  #initialization: AgentDriverInitialization | null = null
  #initializing: Promise<AgentDriverInitialization> | null = null
  #connecting: Promise<acp.ClientConnection> | null = null
  #verifiedBinaryPath: string | null = null
  #dataHome: string | null = null
  #handlePluginPath: string | null = null
  #handleMapPath: string | null = null
  #supervisor: OpenCodeProcessSupervisor | null = null
  #connection: acp.ClientConnection | null = null
  #agentCapabilities: acp.AgentCapabilities | null = null
  #generation = 0
  #eventSequence = 0
  #requestSequence = 0
  #closed = false

  constructor(config: OpenCodeAgentDriverConfig) {
    this.#config = config
  }

  descriptor() {
    return OPENCODE_DRIVER_DESCRIPTOR
  }

  initialize(input: AgentDriverInitializeInput) {
    if (this.#initialization) return Promise.resolve(this.#initialization)
    this.#initializing ??= this.#initialize(input)
    return this.#initializing
  }

  processIds() {
    return this.#supervisor ? [this.#supervisor.processId] : []
  }

  diagnostics() {
    return {
      processIds: this.processIds(),
      driverGeneration: this.#generation,
    }
  }

  async startSession(input: StartAgentSession) {
    const conn = await this.#ensureConnection()
    const response = await withTimeout(
      conn.agent.request(acp.methods.agent.session.new, {
        cwd: input.workspaceRoot,
        mcpServers: await this.#mcpServers(input.workspaceRoot),
      }),
      this.#config.requestTimeoutMs,
      'OpenCode ACP session/new'
    )
    const settings: OpenCodeSessionSettings = {
      modes: response.modes ?? null,
      configOptions: response.configOptions ?? [],
    }
    await this.#configureSessionModel({
      nativeSessionId: response.sessionId,
      settings,
      modelRef: input.executionProfile.modelRef ?? this.#config.model,
    })
    const binding = {
      sessionId: input.sessionId,
      nativeSessionId: response.sessionId,
      generationFence: input.generationFence,
    }
    this.#sessions.set(input.sessionId, binding)
    this.#nativeSessions.set(response.sessionId, input.sessionId)
    this.#writeHandleMap()
    this.#sessionSettings.set(input.sessionId, settings)
    this.#usageTotals.set(input.sessionId, zeroTokenUsage())
    this.#emit(input.sessionId, undefined, { type: 'thread.started' })
    return binding
  }

  async resumeSession(input: ResumeAgentSession) {
    const current = this.#sessions.get(input.sessionId)
    if (current) {
      if (
        current.nativeSessionId !== input.nativeSessionId ||
        current.generationFence !== input.generationFence
      ) {
        throw new OpenCodeDriverError(
          'driver_protocol_error',
          `Session ${input.sessionId} conflicts with its active OpenCode binding.`
        )
      }
      return {
        sessionId: current.sessionId,
        nativeSessionId: current.nativeSessionId,
        generationFence: current.generationFence,
      }
    }
    const binding = {
      sessionId: input.sessionId,
      nativeSessionId: input.nativeSessionId,
      generationFence: input.generationFence,
    }
    // Defer spawning/resuming OpenCode ACP until a turn is actually dispatched on this session.
    this.#sessions.set(input.sessionId, {
      ...binding,
      workspaceRoot: input.workspaceRoot,
      needsNativeResume: true,
    })
    this.#nativeSessions.set(input.nativeSessionId, input.sessionId)
    this.#writeHandleMap()
    this.#usageTotals.set(input.sessionId, zeroTokenUsage())
    return binding
  }

  async #mcpServers(workspaceRoot: string): Promise<acp.McpServer[]> {
    if (!this.#config.resolveSessionMcpServers) return []
    return acpSessionMcpServers(
      await this.#config.resolveSessionMcpServers({ harnessId: 'opencode', workspaceRoot }),
      this.#agentCapabilities?.mcpCapabilities ?? {}
    )
  }

  async #materializeResumedSession(sessionId: string): Promise<void> {
    const entry = this.#sessions.get(sessionId)
    if (!entry || !entry.needsNativeResume) return
    const connection = await this.#ensureConnection()
    const cwd = entry.workspaceRoot ?? process.cwd()
    let response: acp.ResumeSessionResponse | acp.LoadSessionResponse
    if (this.#agentCapabilities?.sessionCapabilities?.resume) {
      response = await withTimeout(
        connection.agent.request(acp.methods.agent.session.resume, {
          sessionId: entry.nativeSessionId,
          cwd,
          mcpServers: await this.#mcpServers(cwd),
        }),
        this.#config.requestTimeoutMs,
        'OpenCode ACP session/resume'
      )
    } else if (this.#agentCapabilities?.loadSession) {
      response = await withTimeout(
        connection.agent.request(acp.methods.agent.session.load, {
          sessionId: entry.nativeSessionId,
          cwd,
          mcpServers: await this.#mcpServers(cwd),
        }),
        this.#config.requestTimeoutMs,
        'OpenCode ACP session/load'
      )
    } else {
      throw new OpenCodeDriverError(
        'driver_protocol_error',
        'OpenCode ACP does not support resuming an existing session.'
      )
    }
    const settings: OpenCodeSessionSettings = {
      modes: response.modes ?? null,
      configOptions: response.configOptions ?? [],
    }
    entry.needsNativeResume = false
    this.#sessionSettings.set(sessionId, settings)
    await this.#configureSessionModel({
      nativeSessionId: entry.nativeSessionId,
      settings,
      modelRef: this.#config.model,
    })
  }

  async dispatch(input: AgentCommand): Promise<AgentCommandAcceptance> {
    if (input.command.kind === 'turn.interrupt') {
      const binding = this.#requiredSession(input.command.sessionId)
      await this.interrupt({
        sessionId: input.command.sessionId,
        turnId: input.command.turnId,
        generationFence:
          input.command.generationFence ?? binding.generationFence,
      })
      return { accepted: true, commandId: input.commandId }
    }
    if (input.command.kind === 'session.close') {
      await this.#closeSession(input.command.sessionId)
      return { accepted: true, commandId: input.commandId }
    }
    if (input.command.kind !== 'turn.dispatch') {
      throw new OpenCodeDriverError(
        'driver_protocol_error',
        `OpenCode does not support ${input.command.kind}.`
      )
    }
    if (input.command.input.schemaVersion !== '1') {
      throw new OpenCodeDriverError(
        'driver_protocol_error',
        `OpenCode does not support canonical input schema ${input.command.input.schemaVersion}.`
      )
    }
    const binding = this.#requiredSession(input.command.sessionId)
    if (this.#activeTurns.has(input.command.sessionId)) {
      throw new OpenCodeDriverError(
        'driver_protocol_error',
        `OpenCode session ${input.command.sessionId} already has an active turn.`
      )
    }
    const activeTurn: ActiveTurn = {
      sessionId: input.command.sessionId,
      nativeSessionId: binding.nativeSessionId,
      turnId: input.command.turnId,
      generationFence: binding.generationFence,
      startedAt: new Date().toISOString(),
      currentMessageItems: {},
      messageStep: 0,
      itemIds: new Set(),
      interrupted: false,
      followUps: [],
    }
    this.#activeTurns.set(input.command.sessionId, activeTurn)
    this.#emit(input.command.sessionId, input.command.turnId, {
      type: 'turn.started',
      turn: {
        turnId: input.command.turnId,
        status: 'inProgress',
        itemsView: 'full',
        items: [],
        startedAt: activeTurn.startedAt,
      },
    })
    const run = this.#runPrompt(
      activeTurn,
      input.command.input.parts,
      input.command.options?.collaborationModeRef ?? 'build',
      input.command.options?.modelRef
    )
    this.#turnRuns.set(input.command.sessionId, run)
    void run
    return {
      accepted: true,
      commandId: input.commandId,
      turnBinding: {
        sessionId: input.command.sessionId,
        turnId: input.command.turnId,
        driverTurnId: `acp:${binding.nativeSessionId}:${input.command.turnId}`,
        generationFence: binding.generationFence,
      },
    }
  }

  async *events(_input: AgentEventCursor): AsyncIterable<AgentEventBatch> {
    if (!this.#initialization || this.#closed) {
      throw new OpenCodeDriverError(
        'driver_closed',
        'OpenCode Driver must initialize before use.'
      )
    }
    while (!this.#closed || this.#eventQueue.length > 0) {
      const event = this.#eventQueue.shift()
      if (event) {
        yield {
          sessionId: event.sessionId,
          cursor: event.cursor,
          events: [event],
        }
        continue
      }
      await new Promise<void>((resolve) => this.#eventWaiters.add(resolve))
    }
  }

  async respond(input: AgentServerResponse) {
    const pending = this.#pendingApprovals.get(String(input.requestId))
    if (!pending) {
      throw new OpenCodeDriverError(
        'driver_protocol_error',
        `Unknown OpenCode server request ${String(input.requestId)}.`
      )
    }
    if (pending.sessionId !== input.sessionId) {
      throw new OpenCodeDriverError(
        'driver_protocol_error',
        `OpenCode server request ${pending.requestRef} belongs to another session.`
      )
    }
    const option = selectPermissionOption(pending.options, input.response)
    // ACP permission outcomes carry only an option id: the user's text goes
    // to OpenCode as the next prompt of this turn.
    const message = denyMessage(input.response)
    const activeTurn = this.#activeTurns.get(pending.sessionId)
    if (message && option?.kind.startsWith('reject') && activeTurn?.turnId === pending.turnId) {
      activeTurn.followUps.push(message)
    }
    pending.resolve(
      option
        ? { outcome: { outcome: 'selected', optionId: option.optionId } }
        : { outcome: { outcome: 'cancelled' } }
    )
    this.#pendingApprovals.delete(pending.requestRef)
    this.#emit(pending.sessionId, pending.turnId, {
      type: 'approval.resolved',
      requestRef: pending.requestRef,
      nativeResolution: option
        ? option.kind.startsWith('allow')
          ? 'accepted'
          : 'declined'
        : 'cancelled',
    })
  }

  async interrupt(input: InterruptAgentSession) {
    const binding = this.#requiredSession(input.sessionId)
    if (binding.generationFence !== input.generationFence) {
      throw new OpenCodeDriverError(
        'driver_protocol_error',
        `Generation fence mismatch for session ${input.sessionId}.`
      )
    }
    const activeTurn = this.#activeTurns.get(input.sessionId)
    if (!activeTurn || activeTurn.turnId !== input.turnId) {
      throw new OpenCodeDriverError(
        'driver_protocol_error',
        `OpenCode turn ${input.sessionId}/${input.turnId} is not active.`
      )
    }
    activeTurn.interrupted = true
    this.#cancelApprovalsForSession(input.sessionId)
    await this.#requiredConnection().agent.notify(
      acp.methods.agent.session.cancel,
      { sessionId: binding.nativeSessionId }
    )
  }

  async shutdown(_reason: ShutdownReason) {
    if (this.#closed) return
    this.#closed = true
    for (const pending of this.#pendingApprovals.values()) {
      pending.resolve({ outcome: { outcome: 'cancelled' } })
    }
    this.#pendingApprovals.clear()
    this.#sessions.clear()
    this.#sessionSettings.clear()
    this.#nativeSessions.clear()
    this.#activeTurns.clear()
    this.#turnRuns.clear()
    this.#items.clear()
    this.#usageTotals.clear()
    this.#wakeEventConsumers()
    this.#connection?.close()
    await this.#supervisor?.stop(this.#config.shutdownTimeoutMs)
    if (this.#handleMapPath) await rm(this.#handleMapPath, { force: true })
  }

  async #initialize(input: AgentDriverInitializeInput) {
    if (this.#closed) {
      throw new OpenCodeDriverError(
        'driver_closed',
        'OpenCode Driver is closed.'
      )
    }
    const binary = await verifyOpenCodeBinary(
      this.#config.binary,
      this.#config.binarySha256
    )
    await mkdir(this.#config.home, { recursive: true, mode: 0o700 })
    const dataHome = path.join(this.#config.home, 'data')
    await mkdir(dataHome, { recursive: true, mode: 0o700 })
    await writeIsolatedOpenCodeAuth({
      dataHome,
      ...(this.#config.copilotToken ? { copilotToken: this.#config.copilotToken } : {}),
    })
    this.#verifiedBinaryPath = binary.path
    this.#dataHome = dataHome
    // Bot drivers share the data home, so each driver keeps its own map.
    this.#handlePluginPath = path.join(dataHome, 'noop-orchestration-handle-plugin.js')
    this.#handleMapPath = path.join(dataHome, 'orchestration-handles', `${randomUUID()}.json`)
    writeOrchestrationHandlePlugin(this.#handlePluginPath)
    this.#writeHandleMap()
    this.#generation = input.processIncarnation ?? this.#generation + 1
    this.#initialization = {
      capabilities: NORMALIZED_CAPABILITIES,
      driverGeneration: this.#generation,
    }
    // Warm up OpenCode ACP in background without blocking router startup.
    void this.#ensureConnection().catch(() => undefined)
    return this.#initialization
  }

  async #ensureConnection(): Promise<acp.ClientConnection> {
    if (this.#closed) {
      throw new OpenCodeDriverError(
        'driver_closed',
        'OpenCode Driver is closed.'
      )
    }
    if (this.#connection) return this.#connection
    this.#connecting ??= this.#openAcpConnection()
    try {
      return await this.#connecting
    } catch (error) {
      this.#connecting = null
      throw error
    }
  }

  async #openAcpConnection(): Promise<acp.ClientConnection> {
    if (
      !this.#verifiedBinaryPath ||
      !this.#dataHome ||
      !this.#handlePluginPath ||
      !this.#handleMapPath
    ) {
      throw new OpenCodeDriverError(
        'driver_closed',
        'OpenCode Driver must initialize before use.'
      )
    }
    const overlay = this.#config.configOverlay ?? {}
    const overlayPlugins = Array.isArray(overlay.plugin) ? overlay.plugin : []
    const supervisor = new OpenCodeProcessSupervisor({
      binaryPath: this.#verifiedBinaryPath,
      environment: openCodeEnvironment(process.env, {
        dataHome: this.#dataHome,
        ...(this.#config.model ? { model: this.#config.model } : {}),
        configOverlay: {
          ...overlay,
          plugin: [...overlayPlugins, pathToFileURL(this.#handlePluginPath).href],
        },
        extra: {
          ...this.#config.environment,
          NOOP_ORCHESTRATION_HANDLE_MAP: this.#handleMapPath,
        },
      }),
      generation: this.#generation,
      stderrLimitBytes: this.#config.stderrTailBytes ?? 32 * 1024,
    })
    this.#supervisor = supervisor
    const stream = acp.ndJsonStream(
      Writable.toWeb(supervisor.child.stdin),
      Readable.toWeb(supervisor.child.stdout) as ReadableStream<Uint8Array>
    )
    const connection = acp
      .client({ name: 'noop-opencode-agent-driver' })
      .onRequest(acp.methods.client.session.requestPermission, ({ params }) =>
        this.#requestPermission(params)
      )
      .onNotification(acp.methods.client.session.update, ({ params }) => {
        this.#acceptSessionUpdate(params)
      })
      .connect(stream)
    try {
      const response = await withTimeout(
        connection.agent.request(acp.methods.agent.initialize, {
          protocolVersion: acp.PROTOCOL_VERSION,
          clientCapabilities: {},
        }),
        this.#config.requestTimeoutMs,
        'OpenCode ACP initialize'
      )
      if (response.protocolVersion !== acp.PROTOCOL_VERSION) {
        throw new OpenCodeDriverError(
          'driver_protocol_error',
          `OpenCode negotiated unsupported ACP version ${response.protocolVersion}.`
        )
      }
      this.#agentCapabilities = response.agentCapabilities ?? null
      this.#connection = connection
      return connection
    } catch (error) {
      const failure = withProcessDiagnostics(error, supervisor.stderrTail())
      connection.close()
      await supervisor.stop(this.#config.shutdownTimeoutMs).catch(() => undefined)
      this.#supervisor = null
      throw failure
    }
  }

  async #configureSessionModel(input: {
    nativeSessionId: string
    settings: OpenCodeSessionSettings
    modelRef: string | undefined
  }) {
    // With no model, the session keeps the model OpenCode picked itself.
    const modelRef = input.modelRef?.trim()
    if (!modelRef) return
    const option = findSelectConfigOption(input.settings.configOptions, 'model')
    if (!option || !selectConfigOptionHasValue(option, modelRef)) {
      throw new OpenCodeDriverError(
        'driver_protocol_error',
        `OpenCode ACP does not advertise the required model ${modelRef}.`
      )
    }
    const response = await withTimeout(
      this.#requiredConnection().agent.request(
        acp.methods.agent.session.setConfigOption,
        {
          sessionId: input.nativeSessionId,
          configId: option.id,
          value: modelRef,
        }
      ),
      this.#config.requestTimeoutMs,
      'OpenCode ACP session/set_config_option model'
    )
    input.settings.configOptions = response.configOptions
  }

  async #configureSessionMode(input: {
    sessionId: string
    nativeSessionId: string
    collaborationModeRef: string
  }) {
    const requestedMode = input.collaborationModeRef.trim()
    if (requestedMode !== 'build' && requestedMode !== 'plan') {
      throw new OpenCodeDriverError(
        'driver_protocol_error',
        `OpenCode supports only build or plan collaboration mode, received ${requestedMode || 'empty'}.`
      )
    }
    const settings = this.#sessionSettings.get(input.sessionId)
    if (!settings) {
      throw new OpenCodeDriverError(
        'session_not_found',
        `OpenCode session ${input.sessionId} has no ACP settings.`
      )
    }
    if (!this.#config.copilotToken) return
    const availableModes = settings.modes?.availableModes ?? []
    if (availableModes.some((mode) => mode.id === requestedMode)) {
      if (settings.modes?.currentModeId === requestedMode) return
      await withTimeout(
        this.#requiredConnection().agent.request(
          acp.methods.agent.session.setMode,
          { sessionId: input.nativeSessionId, modeId: requestedMode }
        ),
        this.#config.requestTimeoutMs,
        'OpenCode ACP session/set_mode'
      )
      if (settings.modes) settings.modes.currentModeId = requestedMode
      return
    }
    const option = findSelectConfigOption(settings.configOptions, 'mode')
    if (!option || !selectConfigOptionHasValue(option, requestedMode)) {
      throw new OpenCodeDriverError(
        'driver_protocol_error',
        `OpenCode ACP does not advertise the required ${requestedMode} mode.`
      )
    }
    if (option.currentValue === requestedMode) return
    const response = await withTimeout(
      this.#requiredConnection().agent.request(
        acp.methods.agent.session.setConfigOption,
        {
          sessionId: input.nativeSessionId,
          configId: option.id,
          value: requestedMode,
        }
      ),
      this.#config.requestTimeoutMs,
      'OpenCode ACP session/set_config_option mode'
    )
    settings.configOptions = response.configOptions
  }

  async #runPrompt(
    activeTurn: ActiveTurn,
    parts: AgentInputPart[],
    collaborationModeRef: string,
    modelRef?: string
  ) {
    try {
      await this.#materializeResumedSession(activeTurn.sessionId)
      if (modelRef?.trim()) {
        const settings = this.#sessionSettings.get(activeTurn.sessionId)
        if (settings) {
          await this.#configureSessionModel({
            nativeSessionId: activeTurn.nativeSessionId,
            settings,
            modelRef,
          })
        }
      }
      await this.#configureSessionMode({
        sessionId: activeTurn.sessionId,
        nativeSessionId: activeTurn.nativeSessionId,
        collaborationModeRef,
      })
      let promptParts = parts
      let response
      for (;;) {
        response = await awaitOpenCodePromptCompletion(
          this.#requiredConnection().agent.request(
            acp.methods.agent.session.prompt,
            {
              sessionId: activeTurn.nativeSessionId,
              prompt: normalizePrompt(promptParts),
            }
          )
        )
        const followUp = activeTurn.followUps.shift()
        if (!followUp || activeTurn.interrupted || response.stopReason === 'cancelled') break
        this.#finishContentItems(activeTurn)
        activeTurn.messageStep += 1
        promptParts = [{ type: 'text', text: followUp }]
      }
      const completedAt = new Date().toISOString()
      const status =
        response.stopReason === 'cancelled' || activeTurn.interrupted
          ? 'interrupted'
          : response.stopReason === 'refusal'
            ? 'failed'
            : 'completed'
      this.#finishContentItems(activeTurn, status)
      if (response.usage) {
        this.#emitUsage(activeTurn, response.usage)
      }
      this.#emit(activeTurn.sessionId, activeTurn.turnId, {
        type: 'turn.completed',
        turn: {
          turnId: activeTurn.turnId,
          status,
          itemsView: 'full',
          items: [],
          startedAt: activeTurn.startedAt,
          completedAt,
          durationMs:
            Date.parse(completedAt) - Date.parse(activeTurn.startedAt),
          ...(status === 'failed'
            ? {
                error: {
                  code: 'opencode_refusal',
                  message: 'OpenCode refused the prompt.',
                  category: 'provider' as const,
                  retryable: false,
                },
              }
            : {}),
        },
      })
    } catch (error) {
      const status = activeTurn.interrupted ? 'interrupted' : 'failed'
      this.#finishContentItems(activeTurn, status)
      const message = safeErrorMessage(error, this.#supervisor?.stderrTail())
      if (status === 'failed') {
        this.#emit(activeTurn.sessionId, activeTurn.turnId, {
          type: 'warning.raised',
          warning: {
            code: 'opencode_prompt_failed',
            message,
            severity: 'error',
            recoverable: true,
          },
        })
      }
      this.#emit(activeTurn.sessionId, activeTurn.turnId, {
        type: 'turn.completed',
        turn: {
          turnId: activeTurn.turnId,
          status,
          itemsView: 'full',
          items: [],
          startedAt: activeTurn.startedAt,
          completedAt: new Date().toISOString(),
          ...(status === 'failed'
            ? {
                error: {
                  code: 'opencode_prompt_failed',
                  message,
                  category: 'provider' as const,
                  retryable: true,
                },
              }
            : {}),
        },
      })
    } finally {
      this.#activeTurns.delete(activeTurn.sessionId)
      this.#turnRuns.delete(activeTurn.sessionId)
      for (const itemId of activeTurn.itemIds) this.#items.delete(itemId)
    }
  }

  #acceptSessionUpdate(notification: acp.SessionNotification) {
    const sessionId = this.#nativeSessions.get(notification.sessionId)
    if (!sessionId) return
    const update = notification.update
    if (
      (update as Record<string, unknown>).sessionUpdate ===
      'session_info_update'
    ) {
      const title = (update as { title?: unknown }).title
      if (typeof title === 'string' && title.trim()) {
        this.#emit(sessionId, undefined, {
          type: 'thread.metadataChanged',
          title: title.trim().slice(0, 240),
        })
      }
      return
    }
    const activeTurn = this.#activeTurns.get(sessionId)
    if (!activeTurn) return
    if (update.sessionUpdate === 'agent_message_chunk') {
      this.#appendContentChunk(activeTurn, 'message', update)
      return
    }
    if (update.sessionUpdate === 'agent_thought_chunk') {
      this.#appendContentChunk(activeTurn, 'reasoning', update)
      return
    }
    if (
      update.sessionUpdate === 'tool_call' ||
      update.sessionUpdate === 'tool_call_update'
    ) {
      this.#upsertToolCall(activeTurn, update)
      return
    }
    if (update.sessionUpdate === 'plan') {
      this.#upsertPlan(activeTurn, update.entries)
      return
    }
    if (update.sessionUpdate === 'usage_update') {
      const total =
        this.#usageTotals.get(activeTurn.sessionId) ?? zeroTokenUsage()
      if (typeof update.size === 'number' && update.size > 0) {
        this.#contextWindows.set(activeTurn.sessionId, update.size)
      }
      const used =
        typeof update.used === 'number' && update.used > 0 ? update.used : 0
      this.#emit(activeTurn.sessionId, activeTurn.turnId, {
        type: 'usage.updated',
        usage: {
          total,
          last: {
            ...zeroTokenUsage(),
            totalTokens: used,
            inputTokens: used,
          },
          modelContextWindow: update.size,
          ...(this.#config.model ? { modelRef: this.#config.model } : {}),
        },
      })
    }
  }

  #appendContentChunk(
    activeTurn: ActiveTurn,
    kind: 'message' | 'reasoning',
    update: acp.ContentChunk
  ) {
    if (update.content.type !== 'text') return
    if (kind === 'message' && activeTurn.currentMessageItems.reasoning) {
      this.#finishItem(activeTurn, activeTurn.currentMessageItems.reasoning)
      delete activeTurn.currentMessageItems.reasoning
    }
    const nativeMessageId =
      update.messageId?.trim() || `${kind}-${activeTurn.messageStep}`
    const itemId = openCodeItemId(activeTurn, kind, nativeMessageId)
    activeTurn.itemIds.add(itemId)
    const previous = activeTurn.currentMessageItems[kind]
    if (previous && previous !== itemId) this.#finishItem(activeTurn, previous)
    activeTurn.currentMessageItems[kind] = itemId

    const existing = this.#items.get(itemId)
    if (!existing) {
      const item: AgentItem =
        kind === 'message'
          ? {
              itemId,
              turnId: activeTurn.turnId,
              type: 'agentMessage',
              status: 'inProgress',
              visibility: 'user',
              text: '',
              phase: 'final',
              createdAt: new Date().toISOString(),
            }
          : {
              itemId,
              turnId: activeTurn.turnId,
              type: 'reasoning',
              status: 'inProgress',
              visibility: 'developer',
              summary: [],
              content: [],
              createdAt: new Date().toISOString(),
            }
      this.#items.set(itemId, item)
      this.#emit(activeTurn.sessionId, activeTurn.turnId, {
        type: 'item.started',
        item,
      })
    }
    const current = this.#items.get(itemId)!
    if (current.type === 'agentMessage') current.text += update.content.text
    if (current.type === 'reasoning') {
      const index = Math.max(0, current.content.length - 1)
      current.content[index] =
        `${current.content[index] ?? ''}${update.content.text}`
    }
    this.#emit(activeTurn.sessionId, activeTurn.turnId, {
      type: 'item.delta',
      itemId,
      delta:
        kind === 'message'
          ? { type: 'messageText', text: update.content.text }
          : {
              type: 'reasoningText',
              text: update.content.text,
              contentIndex: 0,
            },
    })
  }

  #upsertToolCall(
    activeTurn: ActiveTurn,
    update: acp.ToolCall | acp.ToolCallUpdate
  ) {
    const itemId = openCodeToolItemId(activeTurn, update.toolCallId)
    const existing = this.#items.get(itemId)
    if (!existing) {
      if (activeTurn.currentMessageItems.reasoning) {
        this.#finishItem(activeTurn, activeTurn.currentMessageItems.reasoning)
        delete activeTurn.currentMessageItems.reasoning
      }
      if (activeTurn.currentMessageItems.message) {
        const msgId = activeTurn.currentMessageItems.message
        const msgItem = this.#items.get(msgId)
        if (msgItem?.type === 'agentMessage') {
          msgItem.phase = 'commentary'
        }
        this.#finishItem(activeTurn, msgId)
        delete activeTurn.currentMessageItems.message
        activeTurn.messageStep += 1
      }
    }
    activeTurn.itemIds.add(itemId)
    const status = canonicalItemStatus(update.status)
    const acpKind =
      'kind' in update && typeof update.kind === 'string' ? update.kind : undefined
    const inferredName =
      acpKind === 'read'
        ? 'read'
        : acpKind === 'search'
          ? 'grep'
          : acpKind === 'edit' || acpKind === 'delete' || acpKind === 'move'
            ? 'edit'
            : acpKind === 'execute'
              ? 'bash'
              : acpKind === 'fetch'
                ? 'webfetch'
                : undefined
    const resolvedName =
      update.name?.trim() ||
      inferredName ||
      (existing?.type === 'toolCall' ? existing.tool.name : undefined) ||
      ('title' in update && update.title?.trim()) ||
      'opencode-tool'
    const previousOutput =
      existing?.type === 'toolCall' ? existing.output : undefined
    const nextOutput = toolOutput(update, previousOutput)
    const terminal = status === 'completed' || status === 'failed'
    const startedMs = existing?.createdAt ? Date.parse(existing.createdAt) : NaN
    const completedAt = terminal ? new Date().toISOString() : undefined
    const durationMs =
      completedAt && Number.isFinite(startedMs)
        ? Math.max(0, Date.parse(completedAt) - startedMs)
        : undefined
    const extractedArgs =
      update.rawInput !== undefined
        ? mergeLocationIntoArgs(toJsonValue(update.rawInput), update)
        : existing?.type === 'toolCall' && existing.arguments !== undefined
          ? existing.arguments
          : extractLocationArgs(update)

    const item: AgentItem = {
      itemId,
      turnId: activeTurn.turnId,
      type: 'toolCall',
      status: status ?? existing?.status ?? 'inProgress',
      visibility: 'developer',
      toolCallKind: resolvedName.startsWith('mcp__') ? 'mcp' : 'dynamic',
      tool: {
        name: resolvedName,
        displayName:
          ('title' in update && update.title?.trim()) ||
          (existing?.type === 'toolCall'
            ? existing.tool.displayName
            : undefined),
      },
      ...(extractedArgs !== undefined ? { arguments: extractedArgs } : {}),
      ...(nextOutput
        ? { output: nextOutput }
        : previousOutput
          ? { output: previousOutput }
          : {}),
      ...(durationMs !== undefined ? { durationMs } : {}),
      createdAt: existing?.createdAt ?? new Date().toISOString(),
      ...(completedAt ? { completedAt } : {}),
    }
    this.#items.set(itemId, item)
    const isTerminal = item.status === 'completed' || item.status === 'failed'
    if (!existing && isTerminal) {
      // Omit completedAt instead of setting it to undefined: an own undefined key
      // survives structuredClone in the App Server journal and fails the
      // Agent Protocol schema (completedAt must be a string when present).
      const { completedAt: _completedAt, ...startedItem } = item
      this.#emit(activeTurn.sessionId, activeTurn.turnId, {
        type: 'item.started',
        item: { ...startedItem, status: 'inProgress' },
      })
      this.#emit(activeTurn.sessionId, activeTurn.turnId, {
        type: 'item.completed',
        item,
      })
      return
    }
    this.#emit(activeTurn.sessionId, activeTurn.turnId, {
      type: existing
        ? isTerminal
          ? 'item.completed'
          : 'item.updated'
        : 'item.started',
      item,
    })
  }

  #upsertPlan(activeTurn: ActiveTurn, entries: acp.PlanEntry[]) {
    const itemId = openCodeItemId(activeTurn, 'plan', activeTurn.turnId)
    activeTurn.itemIds.add(itemId)
    const existing = this.#items.get(itemId)
    const revision =
      existing?.type === 'plan' ? Math.max(1, existing.revision + 1) : 1
    const item: AgentItem = {
      itemId,
      turnId: activeTurn.turnId,
      type: 'plan',
      status: entries.every((entry) => entry.status === 'completed')
        ? 'completed'
        : 'inProgress',
      visibility: 'user',
      text: entries.map((entry) => entry.content).join('\n'),
      revision,
      steps: entries.map((entry, index) => ({
        stepId: `${itemId}:${index}`,
        text: entry.content,
        status: entry.status === 'in_progress' ? 'inProgress' : entry.status,
      })),
      createdAt: existing?.createdAt ?? new Date().toISOString(),
    }
    this.#items.set(itemId, item)
    this.#emit(activeTurn.sessionId, activeTurn.turnId, {
      type: existing ? 'item.updated' : 'item.started',
      item,
    })
    this.#emit(activeTurn.sessionId, activeTurn.turnId, {
      type: 'turn.planUpdated',
      plan: item,
    })
  }

  #finishContentItems(
    activeTurn: ActiveTurn,
    status: 'completed' | 'failed' | 'interrupted' = 'completed'
  ) {
    const itemStatus = status === 'completed' ? 'completed' : 'interrupted'
    for (const itemId of Object.values(activeTurn.currentMessageItems)) {
      if (itemId) this.#finishItem(activeTurn, itemId, itemStatus)
    }
    activeTurn.currentMessageItems = {}
    for (const itemId of activeTurn.itemIds) {
      const item = this.#items.get(itemId)
      if (item && (item.status === 'inProgress' || item.status === 'pending')) {
        this.#finishItem(activeTurn, itemId, itemStatus)
      }
    }
  }

  #finishItem(
    activeTurn: ActiveTurn,
    itemId: string,
    status: 'completed' | 'failed' | 'interrupted' = 'completed'
  ) {
    const item = this.#items.get(itemId)
    if (
      !item ||
      item.status === 'completed' ||
      item.status === 'failed' ||
      item.status === 'interrupted'
    ) {
      return
    }
    item.status = status
    item.completedAt = new Date().toISOString()
    this.#emit(activeTurn.sessionId, activeTurn.turnId, {
      type: 'item.completed',
      item,
    })
  }

  #emitUsage(activeTurn: ActiveTurn, usage: acp.Usage) {
    const normalized = tokenUsage({
      totalTokens: usage.totalTokens,
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
      reasoningOutputTokens: usage.thoughtTokens ?? 0,
      cachedInputTokens: usage.cachedReadTokens ?? 0,
      cacheWriteInputTokens: usage.cachedWriteTokens ?? 0,
    })
    const previous =
      this.#usageTotals.get(activeTurn.sessionId) ?? zeroTokenUsage()
    this.#usageTotals.set(activeTurn.sessionId, normalized)
    const contextWindow = this.#contextWindows.get(activeTurn.sessionId)
    this.#emit(activeTurn.sessionId, activeTurn.turnId, {
      type: 'usage.updated',
      usage: {
        total: normalized,
        last: tokenUsageDelta(normalized, previous),
        ...(contextWindow ? { modelContextWindow: contextWindow } : {}),
        ...(this.#config.model ? { modelRef: this.#config.model } : {}),
      },
    })
  }

  #requestPermission(input: acp.RequestPermissionRequest) {
    const sessionId = this.#nativeSessions.get(input.sessionId)
    const activeTurn = sessionId ? this.#activeTurns.get(sessionId) : undefined
    if (!sessionId || !activeTurn) {
      return Promise.resolve<acp.RequestPermissionResponse>({
        outcome: { outcome: 'cancelled' },
      })
    }
    if (this.#pendingApprovals.size >= this.#config.pendingRequestCapacity) {
      return Promise.resolve<acp.RequestPermissionResponse>({
        outcome: { outcome: 'cancelled' },
      })
    }
    this.#requestSequence += 1
    const requestRef = `opencode:${this.#generation}:${activeTurn.turnId}:${this.#requestSequence}`
    return new Promise<acp.RequestPermissionResponse>((resolve) => {
      this.#pendingApprovals.set(requestRef, {
        requestRef,
        sessionId,
        nativeSessionId: input.sessionId,
        turnId: activeTurn.turnId,
        options: input.options,
        resolve,
      })
      this.#emit(sessionId, activeTurn.turnId, {
        type: 'approval.requested',
        request: {
          requestRef,
          itemId: openCodeToolItemId(activeTurn, input.toolCall.toolCallId),
          requestedAt: new Date().toISOString(),
          reason: input.toolCall.title ?? undefined,
          action: {
            type: 'toolCall',
            tool: {
              name:
                input.toolCall.name?.trim() ||
                input.toolCall.title?.trim() ||
                'opencode-tool',
              displayName: input.toolCall.title ?? undefined,
            },
            ...(input.toolCall.rawInput !== undefined
              ? { arguments: toJsonValue(input.toolCall.rawInput) }
              : {}),
          },
          choices: input.options.map(permissionChoice),
        },
      })
    })
  }

  async #closeSession(sessionId: string) {
    const binding = this.#requiredSession(sessionId)
    const activeTurn = this.#activeTurns.get(sessionId)
    if (activeTurn) {
      activeTurn.interrupted = true
      this.#cancelApprovalsForSession(sessionId)
      await this.#requiredConnection().agent.notify(
        acp.methods.agent.session.cancel,
        { sessionId: binding.nativeSessionId }
      )
      const run = this.#turnRuns.get(sessionId)
      if (run) {
        await withTimeout(
          run,
          this.#config.shutdownTimeoutMs,
          'OpenCode active turn cancellation'
        ).catch(() => undefined)
      }
    }
    if (this.#agentCapabilities?.sessionCapabilities?.close) {
      await withTimeout(
        this.#requiredConnection().agent.request(
          acp.methods.agent.session.close,
          { sessionId: binding.nativeSessionId }
        ),
        this.#config.requestTimeoutMs,
        'OpenCode ACP session/close'
      )
    } else {
      await this.#requiredConnection().agent.notify(
        acp.methods.agent.session.cancel,
        { sessionId: binding.nativeSessionId }
      )
    }
    this.#sessions.delete(sessionId)
    this.#sessionSettings.delete(sessionId)
    this.#nativeSessions.delete(binding.nativeSessionId)
    this.#writeHandleMap()
    this.#usageTotals.delete(sessionId)
    this.#emit(sessionId, undefined, {
      type: 'thread.closed',
      reason: 'session.close',
    })
  }

  #cancelApprovalsForSession(sessionId: string) {
    for (const [requestRef, pending] of this.#pendingApprovals) {
      if (pending.sessionId !== sessionId) continue
      pending.resolve({ outcome: { outcome: 'cancelled' } })
      this.#pendingApprovals.delete(requestRef)
      this.#emit(pending.sessionId, pending.turnId, {
        type: 'approval.resolved',
        requestRef,
        nativeResolution: 'cancelled',
      })
    }
  }

  #emit(
    sessionId: string,
    turnId: string | undefined,
    payload: CanonicalRuntimeAgentEventPayload
  ) {
    this.#eventSequence += 1
    const cursor = String(this.#eventSequence)
    this.#eventQueue.push({
      eventId: `opencode:${this.#generation}:${cursor}`,
      sessionId,
      ...(turnId ? { turnId } : {}),
      cursor,
      driverGeneration: this.#generation,
      nativeSchemaVersion: OPENCODE_DRIVER_DESCRIPTOR.nativeSchemaVersion,
      payload,
    })
    this.#wakeEventConsumers()
  }

  #wakeEventConsumers() {
    for (const resolve of this.#eventWaiters) resolve()
    this.#eventWaiters.clear()
  }

  #requiredConnection() {
    if (!this.#connection || this.#closed) {
      throw new OpenCodeDriverError(
        'driver_closed',
        'OpenCode Driver must initialize before use.'
      )
    }
    return this.#connection
  }

  #writeHandleMap() {
    if (this.#handleMapPath) {
      writeOrchestrationHandleMap(this.#handleMapPath, this.#nativeSessions)
    }
  }

  #requiredSession(sessionId: string) {
    const binding = this.#sessions.get(sessionId)
    if (!binding) {
      throw new OpenCodeDriverError(
        'session_not_found',
        `OpenCode session ${sessionId} is not active.`
      )
    }
    return binding
  }
}

export {
  OpenCodeDriverError,
  resolveOpenCodeCopilotToken,
  verifyOpenCodeBinary,
}

function findSelectConfigOption(
  options: acp.SessionConfigOption[],
  category: 'model' | 'mode'
) {
  return options.find(
    (option): option is acp.SessionConfigOption & { type: 'select' } =>
      option.type === 'select' &&
      (option.category === category || option.id === category)
  )
}

function selectConfigOptionHasValue(
  option: acp.SessionConfigOption & { type: 'select' },
  value: string
) {
  return option.options.some((entry) =>
    'group' in entry
      ? entry.options.some((candidate) => candidate.value === value)
      : entry.value === value
  )
}

async function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  operation: string
) {
  let timer: NodeJS.Timeout | undefined
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () =>
            reject(
              new OpenCodeDriverError(
                'driver_request_timeout',
                `${operation} timed out after ${timeoutMs}ms.`
              )
            ),
          timeoutMs
        )
      }),
    ])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

export function awaitOpenCodePromptCompletion<T>(
  prompt: Promise<T>
): Promise<T> {
  return prompt
}

function normalizePrompt(parts: AgentInputPart[]): acp.ContentBlock[] {
  return parts.map((part) => {
    const text = agentInputPartPromptText(part)
    if (text !== undefined) return { type: 'text', text }
    throw new OpenCodeDriverError(
      'driver_protocol_error',
      `OpenCode Driver does not support ${part.type} input yet.`
    )
  })
}

function permissionChoice(option: acp.PermissionOption) {
  const allowed = option.kind === 'allow_once' || option.kind === 'allow_always'
  return {
    choiceId: option.optionId,
    label: option.name,
    decision: allowed ? ('allow' as const) : ('deny' as const),
    scope:
      option.kind === 'allow_always' || option.kind === 'reject_always'
        ? ('session' as const)
        : ('once' as const),
    interruptsTurn: !allowed,
  }
}

function denyMessage(response: unknown) {
  return isRecord(response) && typeof response.message === 'string'
    ? response.message.trim()
    : ''
}

function selectPermissionOption(
  options: acp.PermissionOption[],
  response: unknown
) {
  if (isRecord(response) && typeof response.choiceId === 'string') {
    return options.find((option) => option.optionId === response.choiceId)
  }
  const decision = isRecord(response) ? response.decision : undefined
  const approved =
    isRecord(response) &&
    (decision === 'accept' ||
      decision === 'allow' ||
      response.approved === true)
  const persistent = isRecord(response) && response.scope === 'session'
  const kind = approved
    ? persistent
      ? 'allow_always'
      : 'allow_once'
    : persistent
      ? 'reject_always'
      : 'reject_once'
  return (
    options.find((option) => option.kind === kind) ??
    options.find((option) =>
      approved
        ? option.kind.startsWith('allow')
        : option.kind.startsWith('reject')
    )
  )
}

function canonicalItemStatus(status: acp.ToolCallStatus | null | undefined) {
  if (status === 'in_progress') return 'inProgress' as const
  if (status === 'pending') return 'pending' as const
  if (status === 'completed') return 'completed' as const
  if (status === 'failed') return 'failed' as const
  return undefined
}

function extractLocationArgs(
  update: acp.ToolCall | acp.ToolCallUpdate
): JsonValue | undefined {
  if (!('locations' in update) || !Array.isArray(update.locations)) {
    return undefined
  }
  for (const loc of update.locations) {
    if (loc && typeof loc.path === 'string' && loc.path.trim()) {
      return { path: loc.path.trim() }
    }
  }
  return undefined
}

function mergeLocationIntoArgs(
  args: JsonValue,
  update: acp.ToolCall | acp.ToolCallUpdate
): JsonValue {
  const locArgs = extractLocationArgs(update)
  if (!locArgs || !isRecord(locArgs) || typeof locArgs.path !== 'string') {
    return args
  }
  if (isRecord(args)) {
    if (typeof args.path === 'string' || typeof args.file_path === 'string') {
      return args
    }
    return { ...args, path: locArgs.path }
  }
  return args
}

function toolOutput(
  update: acp.ToolCall | acp.ToolCallUpdate,
  previousOutput?: Extract<AgentItem, { type: 'toolCall' }>['output']
): Extract<AgentItem, { type: 'toolCall' }>['output'] | undefined {
  if (update.rawOutput === undefined && !update.content?.length)
    return undefined
  const content: NonNullable<
    Extract<AgentItem, { type: 'toolCall' }>['output']
  >['content'] = []
  let hasText = false
  let hasDiff = false
  for (const entry of update.content ?? []) {
    if (entry.type === 'content' && entry.content.type === 'text') {
      content.push({ type: 'text', text: entry.content.text })
      hasText = true
      continue
    }
    if (entry.type === 'diff') {
      content.push({
        type: 'data',
        value: {
          type: 'diff',
          path: entry.path,
          oldText: entry.oldText ?? null,
          newText: entry.newText,
        },
      })
      hasDiff = true
      continue
    }
    if (entry.type === 'terminal') {
      content.push({
        type: 'data',
        value: { type: 'terminal', terminalId: entry.terminalId },
      })
    }
  }
  if (!hasDiff && previousOutput) {
    const priorDiffs = previousOutput.content.filter(
      (entry) =>
        entry.type === 'data' &&
        isRecord(entry.value) &&
        entry.value.type === 'diff'
    )
    if (priorDiffs.length > 0) {
      content.unshift(...priorDiffs)
    }
  }
  if (update.rawOutput !== undefined) {
    const exitCode = extractOpenCodeExitCode(update.rawOutput)
    if (exitCode !== undefined) {
      content.push({
        type: 'data',
        value: { type: 'commandMeta', exitCode },
      })
    }
    if (!hasText) {
      const streamText = extractOpenCodeStreamText(update.rawOutput)
      if (streamText !== null) {
        content.push({ type: 'text', text: streamText })
      } else {
        content.push({ type: 'data', value: toJsonValue(update.rawOutput) })
      }
    }
  }
  return {
    success: update.status !== 'failed',
    content,
    ...(update.status === 'failed'
      ? {
          error: {
            code: 'opencode_tool_failed',
            message: 'OpenCode tool call failed.',
            category: 'execution' as const,
            retryable: false,
          },
        }
      : {}),
  }
}

function extractOpenCodeExitCode(rawOutput: unknown): number | undefined {
  if (!isRecord(rawOutput)) return undefined
  for (const key of ['exitCode', 'exit_code']) {
    const val = rawOutput[key]
    if (typeof val === 'number' && Number.isSafeInteger(val)) return val
  }
  if (isRecord(rawOutput.metadata) && typeof rawOutput.metadata.exit === 'number') {
    return rawOutput.metadata.exit
  }
  return undefined
}

function extractOpenCodeStreamText(rawOutput: unknown): string | null {
  if (typeof rawOutput === 'string') return rawOutput
  if (!isRecord(rawOutput)) return null
  if (typeof rawOutput.stdout === 'string' || typeof rawOutput.stderr === 'string') {
    return [rawOutput.stdout, rawOutput.stderr]
      .filter((s): s is string => typeof s === 'string' && s.length > 0)
      .join('\n')
  }
  if (typeof rawOutput.output === 'string') return rawOutput.output
  if (isRecord(rawOutput.metadata) && typeof rawOutput.metadata.output === 'string') {
    return rawOutput.metadata.output
  }
  return null
}

function toJsonValue(value: unknown): JsonValue {
  if (
    value === null ||
    typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'boolean'
  ) {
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

function tokenUsage(input: {
  totalTokens: number
  inputTokens?: number
  cachedInputTokens?: number
  cacheWriteInputTokens?: number
  outputTokens?: number
  reasoningOutputTokens?: number
}) {
  return {
    totalTokens: input.totalTokens,
    inputTokens: input.inputTokens ?? 0,
    cachedInputTokens: input.cachedInputTokens ?? 0,
    cacheWriteInputTokens: input.cacheWriteInputTokens ?? 0,
    outputTokens: input.outputTokens ?? 0,
    reasoningOutputTokens: input.reasoningOutputTokens ?? 0,
  }
}

function zeroTokenUsage(): AgentTokenUsage {
  return tokenUsage({ totalTokens: 0 })
}

function tokenUsageDelta(
  current: AgentTokenUsage,
  previous: AgentTokenUsage
): AgentTokenUsage {
  return {
    totalTokens: Math.max(0, current.totalTokens - previous.totalTokens),
    inputTokens: Math.max(0, current.inputTokens - previous.inputTokens),
    cachedInputTokens: Math.max(
      0,
      current.cachedInputTokens - previous.cachedInputTokens
    ),
    cacheWriteInputTokens: Math.max(
      0,
      current.cacheWriteInputTokens - previous.cacheWriteInputTokens
    ),
    outputTokens: Math.max(0, current.outputTokens - previous.outputTokens),
    reasoningOutputTokens: Math.max(
      0,
      current.reasoningOutputTokens - previous.reasoningOutputTokens
    ),
  }
}

function openCodeItemId(
  activeTurn: ActiveTurn,
  kind: string,
  nativeId: string
) {
  return `opencode:${activeTurn.sessionId}:${activeTurn.turnId}:${kind}:${nativeId}`
}

function openCodeToolItemId(activeTurn: ActiveTurn, nativeToolCallId: string) {
  return openCodeItemId(activeTurn, 'tool', nativeToolCallId)
}

function safeErrorMessage(error: unknown, stderr?: string) {
  const message = [
    error instanceof Error ? error.message : String(error),
    stderr?.trim(),
  ]
    .filter(Boolean)
    .join('\n')
  return truncateMiddle(
    message.replace(/gh[opu]_[A-Za-z0-9_\-]+/g, '[redacted-github-token]'),
    2_000
  )
}

function withProcessDiagnostics(error: unknown, stderr: string) {
  const code =
    error instanceof OpenCodeDriverError
      ? error.code
      : ('driver_protocol_error' as const)
  return new OpenCodeDriverError(code, safeErrorMessage(error, stderr), {
    cause: error,
  })
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
