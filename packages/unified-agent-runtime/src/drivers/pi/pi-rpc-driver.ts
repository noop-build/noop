import { spawn, type ChildProcess } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { access, constants as fsConstants, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import os from 'node:os'
import { createInterface } from 'node:readline'
import path from 'node:path'
import type {
  AgentCommand,
  AiMemoryEnv,
  AgentCommandAcceptance,
  AgentDriverInitialization,
  AgentDriverInitializeInput,
  AgentEvent,
  AgentEventBatch,
  AgentEventCursor,
  AgentInputPart,
  AgentItem,
  AgentTurn,
  AgentServerResponse,
  AgentSessionBinding,
  BundledAgentDriver,
  CanonicalRuntimeAgentEventPayload,
  DriverDescriptor,
  InterruptAgentSession,
  JsonValue,
  ResumeAgentSession,
  SessionMcpResolver,
  SessionMcpServer,
  ShutdownReason,
  StartAgentSession,
} from '@noop-build/agent-runtime-contracts'
import {
  DRIVER_CONTRACT_VERSION,
  EXECUTION_PROFILE_VERSION,
  HeadTailBuffer,
  truncateMiddle,
} from '@noop-build/agent-runtime-contracts'

export const PI_DRIVER_DESCRIPTOR = {
  driverId: 'pi',
  contractVersion: DRIVER_CONTRACT_VERSION,
  nativeSchemaVersion: 'pi-rpc-v1',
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
    'usage.updated',
    'warning.raised',
  ],
  requiredArtifacts: ['pi'],
} satisfies DriverDescriptor

export type PiRpcAgentDriverConfig = {
  binary: string
  binarySha256?: string
  home: string
  accountRef?: string
  model?: string
  environment?: Record<string, string>
  /** Extension files every Pi process loads (`--extension`), e.g. ai-memory's lifecycle + MCP extension. */
  extensions?: string[]
  /** Skill directories every Pi process loads (`--skill`). */
  skills?: string[]
  /** The host's MCP servers for each session, registered by a generated extension. */
  resolveSessionMcpServers?: SessionMcpResolver
  requestTimeoutMs?: number
  shutdownTimeoutMs?: number
}

type PiSession = {
  sessionId: string
  nativeSessionId: string
  generationFence: string
  workspaceRoot: string
  sessionDir: string
  currentModel: string | undefined
  /** The Noop bot's ai-memory env, given to every Pi process of this session. */
  aiMemoryEnv?: AiMemoryEnv
  child: ChildProcess | null
  closed: boolean
}

type ActivePiTurn = {
  sessionId: string
  turnId: string
  startedAt: string
  messageItemId: string | null
  reasoningItemId: string | null
  toolItems: Map<string, string>
  itemIds: Set<string>
  usageReports: NonNullable<AgentTurn['usageReports']>
  interrupted: boolean
}

export class PiRpcAgentDriver implements BundledAgentDriver {
  readonly #config: PiRpcAgentDriverConfig
  readonly #sessions = new Map<string, PiSession>()
  readonly #activeTurns = new Map<string, ActivePiTurn>()
  readonly #items = new Map<string, AgentItem>()
  readonly #eventQueue: AgentEvent[] = []
  readonly #eventWaiters = new Set<() => void>()
  #initialization: AgentDriverInitialization | null = null
  #generation = 0
  #eventSequence = 0
  #closed = false

  constructor(config: PiRpcAgentDriverConfig) {
    this.#config = config
  }

  descriptor() {
    return PI_DRIVER_DESCRIPTOR
  }

  diagnostics() {
    const processIds = [...this.#sessions.values()]
      .map((s) => s.child?.pid)
      .filter((pid): pid is number => typeof pid === 'number')
    return { processIds, driverGeneration: this.#generation }
  }

  async initialize(_input: AgentDriverInitializeInput): Promise<AgentDriverInitialization> {
    if (this.#initialization) return this.#initialization
    await verifyExecutable(this.#config.binary, this.#config.binarySha256)
    await mkdir(this.#config.home, { recursive: true })
    this.#generation += 1
    this.#initialization = {
      capabilities: {
        sessions: true,
        turns: true,
        interrupts: true,
        steer: true,
        serverRequests: true,
      },
      driverGeneration: this.#generation,
    }
    return this.#initialization
  }

  async startSession(input: StartAgentSession): Promise<AgentSessionBinding> {
    const nativeSessionId = randomUUID()
    const session = await this.#spawnSession({
      sessionId: input.sessionId,
      nativeSessionId,
      generationFence: input.generationFence,
      workspaceRoot: input.workspaceRoot,
      modelRef: input.executionProfile.modelRef,
      aiMemoryEnv: input.executionProfile.aiMemoryEnv,
    })
    this.#sessions.set(input.sessionId, session)
    this.#emit(input.sessionId, undefined, { type: 'thread.started' })
    this.#emit(input.sessionId, undefined, {
      type: 'thread.metadataChanged',
      accountRef: this.#config.accountRef ?? 'agent:pi',
    })
    return {
      sessionId: input.sessionId,
      nativeSessionId,
      generationFence: input.generationFence,
    }
  }

  async resumeSession(input: ResumeAgentSession): Promise<AgentSessionBinding> {
    const existing = this.#sessions.get(input.sessionId)
    if (existing && !existing.closed) {
      return {
        sessionId: existing.sessionId,
        nativeSessionId: existing.nativeSessionId,
        generationFence: existing.generationFence,
      }
    }
    const sessionDir = path.join(this.#config.home, 'sessions')
    this.#sessions.set(input.sessionId, {
      sessionId: input.sessionId,
      nativeSessionId: input.nativeSessionId,
      generationFence: input.generationFence,
      workspaceRoot: input.workspaceRoot,
      sessionDir,
      currentModel: resolvePiModel(input.executionProfile?.modelRef, this.#config.model),
      aiMemoryEnv: input.executionProfile?.aiMemoryEnv,
      child: null,
      closed: false,
    })
    return {
      sessionId: input.sessionId,
      nativeSessionId: input.nativeSessionId,
      generationFence: input.generationFence,
    }
  }

  async dispatch(input: AgentCommand): Promise<AgentCommandAcceptance> {
    if (input.command.kind === 'turn.interrupt') {
      const session = this.#requiredSession(input.command.sessionId)
      await this.interrupt({
        sessionId: input.command.sessionId,
        turnId: input.command.turnId,
        generationFence: input.command.generationFence ?? session.generationFence,
      })
      return { accepted: true, commandId: input.commandId }
    }
    if (input.command.kind === 'session.close') {
      await this.#closeSession(input.command.sessionId)
      return { accepted: true, commandId: input.commandId }
    }
    if (input.command.kind === 'turn.steer') {
      const session = this.#requiredSession(input.command.sessionId)
      const activeTurn = this.#activeTurns.get(input.command.sessionId)
      if (!session.child || !activeTurn || activeTurn.turnId !== input.command.turnId) {
        throw new Error(`Pi turn ${input.command.sessionId}/${input.command.turnId} is not active.`)
      }
      this.#emitUserItem(activeTurn, input.commandId, input.command.input.parts, new Date().toISOString())
      session.child.stdin?.write(
        `${JSON.stringify({ id: `steer:${input.commandId}`, type: 'steer', message: extractText(input.command.input.parts) })}\n`
      )
      return { accepted: true, commandId: input.commandId }
    }
    if (input.command.kind !== 'turn.dispatch') {
      throw new Error(`Pi RPC Driver does not support ${input.command.kind}.`)
    }
    let session = this.#requiredSession(input.command.sessionId)
    if (!session.child) {
      session = await this.#spawnSession({
        sessionId: session.sessionId,
        nativeSessionId: session.nativeSessionId,
        generationFence: session.generationFence,
        workspaceRoot: session.workspaceRoot,
        modelRef: input.command.options?.modelRef ?? session.currentModel,
        aiMemoryEnv: session.aiMemoryEnv,
      })
      this.#sessions.set(session.sessionId, session)
    }
    if (this.#activeTurns.has(input.command.sessionId)) {
      throw new Error(`Pi session ${input.command.sessionId} already has an active turn.`)
    }
    const startedAt = new Date().toISOString()
    const activeTurn: ActivePiTurn = {
      sessionId: input.command.sessionId,
      turnId: input.command.turnId,
      startedAt,
      messageItemId: null,
      reasoningItemId: null,
      toolItems: new Map(),
      itemIds: new Set(),
      usageReports: [],
      interrupted: false,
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

    const requestedModel = resolvePiModel(
      input.command.options?.modelRef,
      undefined
    )
    if (requestedModel && requestedModel !== session.currentModel) {
      const slash = requestedModel.indexOf('/')
      if (slash > 0) {
        const provider = requestedModel.slice(0, slash)
        const modelId = requestedModel.slice(slash + 1)
        session.child?.stdin?.write(
          `${JSON.stringify({
            id: `set-model:${input.command.turnId}`,
            type: 'set_model',
            provider,
            modelId,
          })}\n`
        )
        session.currentModel = requestedModel
      }
    }

    const promptText = extractText(input.command.input.parts)
    session.child?.stdin?.write(
      `${JSON.stringify({ id: input.command.turnId, type: 'prompt', message: promptText })}\n`
    )

    return {
      accepted: true,
      commandId: input.commandId,
      turnBinding: {
        sessionId: session.sessionId,
        turnId: input.command.turnId,
        driverTurnId: `pi:${session.nativeSessionId}:${input.command.turnId}`,
        generationFence: session.generationFence,
      },
    }
  }

  #emitUserItem(activeTurn: ActivePiTurn, commandId: string, parts: AgentInputPart[], createdAt: string) {
    const userItemId = `pi:${activeTurn.sessionId}:${activeTurn.turnId}:user:${commandId}`
    const userItem: AgentItem = {
      itemId: userItemId,
      turnId: activeTurn.turnId,
      type: 'userMessage',
      status: 'completed',
      visibility: 'user',
      content: structuredClone(parts),
      createdAt,
      completedAt: createdAt,
    }
    activeTurn.itemIds.add(userItemId)
    this.#items.set(userItemId, userItem)
    // Omit completedAt instead of setting it to undefined: an own undefined key
    // survives structuredClone in the App Server journal and fails the
    // Agent Protocol schema (completedAt must be a string when present).
    const { completedAt: _completedAt, ...startedUserItem } = userItem
    this.#emit(activeTurn.sessionId, activeTurn.turnId, {
      type: 'item.started',
      item: { ...startedUserItem, status: 'inProgress' },
    })
    this.#emit(activeTurn.sessionId, activeTurn.turnId, {
      type: 'item.completed',
      item: userItem,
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

  async respond(_input: AgentServerResponse) {
    // Pi RPC runs with --approve and PI_NO_PTY=1 in structured mode.
  }

  async interrupt(input: InterruptAgentSession) {
    const session = this.#requiredSession(input.sessionId)
    const activeTurn = this.#activeTurns.get(input.sessionId)
    if (activeTurn && activeTurn.turnId === input.turnId) {
      activeTurn.interrupted = true
    }
    session.child?.stdin?.write(`${JSON.stringify({ type: 'abort' })}\n`)
  }

  async shutdown(_reason: ShutdownReason) {
    if (this.#closed) return
    this.#closed = true
    await Promise.all(
      [...this.#sessions.keys()].map((sessionId) => this.#closeSession(sessionId))
    )
    this.#wakeConsumers()
  }

  async #spawnSession(input: {
    sessionId: string
    nativeSessionId: string
    generationFence: string
    workspaceRoot: string
    modelRef?: string
    aiMemoryEnv?: AiMemoryEnv
  }): Promise<PiSession> {
    const sessionDir = path.join(this.#config.home, 'sessions')
    await mkdir(sessionDir, { recursive: true })
    const model = resolvePiModel(input.modelRef, this.#config.model)
    const mcpServers = this.#config.resolveSessionMcpServers
      ? await this.#config.resolveSessionMcpServers({ harnessId: 'pi', workspaceRoot: input.workspaceRoot })
      : []
    const mcpExtension = mcpServers.length > 0 ? await writePiMcpExtension(mcpServers) : null
    const args = [
      '--mode',
      'rpc',
      '--approve',
      '--session-dir',
      sessionDir,
      '--session-id',
      input.nativeSessionId,
      ...(model ? ['--model', model] : []),
      ...[...(this.#config.extensions ?? []), ...(mcpExtension ? [mcpExtension.file] : [])].flatMap((file) => [
        '--extension',
        file,
      ]),
      ...(this.#config.skills ?? []).flatMap((dir) => ['--skill', dir]),
    ]
    const child = spawn(this.#config.binary, args, {
      cwd: input.workspaceRoot,
      env: {
        ...process.env,
        ...(this.#config.environment ?? {}),
        ...input.aiMemoryEnv,
        NOOP_ORCHESTRATION_HANDLE: `thread:${input.sessionId}`,
        PI_NO_PTY: '1',
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    const session: PiSession = {
      sessionId: input.sessionId,
      nativeSessionId: input.nativeSessionId,
      generationFence: input.generationFence,
      workspaceRoot: input.workspaceRoot,
      sessionDir,
      currentModel: model,
      aiMemoryEnv: input.aiMemoryEnv,
      child,
      closed: false,
    }
    const stderr = new HeadTailBuffer(4096)
    child.stderr?.setEncoding('utf8')
    child.stderr?.on('data', (chunk: string) => {
      stderr.append(chunk)
    })
    if (child.stdout) {
      const rl = createInterface({ input: child.stdout })
      rl.on('line', (line) => {
        if (!line.trim()) return
        try {
          const parsed = JSON.parse(line) as Record<string, unknown>
          this.#handlePiRecord(session.sessionId, parsed)
        } catch {
          // Ignore non-JSON diagnostic lines.
        }
      })
    }
    child.once('exit', (code, signal) => {
      session.closed = true
      if (mcpExtension) void rm(mcpExtension.dir, { recursive: true, force: true })
      const activeTurn = this.#activeTurns.get(session.sessionId)
      if (activeTurn) {
        this.#completeTurn(session.sessionId, activeTurn.interrupted ? 'interrupted' : 'failed', {
          code: 'pi_process_exited',
          message:
            stderr.text.trim() ||
            (signal
              ? `Pi was stopped by ${signal}.`
              : code !== null
                ? `Pi exited with code ${code}.`
                : 'Pi exited.'),
        })
      }
    })
    return session
  }

  #handlePiRecord(sessionId: string, record: Record<string, unknown>) {
    const activeTurn = this.#activeTurns.get(sessionId)
    if (!activeTurn) return
    const type = typeof record.type === 'string' ? record.type : ''

    if (type === 'response' && record.command === 'prompt' && record.success === false) {
      const errorMessage =
        typeof record.error === 'string' && record.error.trim()
          ? record.error
          : 'Pi could not start prompt.'
      this.#completeTurn(sessionId, 'failed', {
        code: 'pi_prompt_rejected',
        message: errorMessage,
      })
      return
    }

    if (type === 'auto_retry_start') {
      const attempt = typeof record.attempt === 'number' ? record.attempt : 1
      const maxAttempts = typeof record.maxAttempts === 'number' ? record.maxAttempts : 3
      const errorMessage = typeof record.errorMessage === 'string' ? record.errorMessage : 'Transient provider error.'
      this.#emit(sessionId, activeTurn.turnId, {
        type: 'warning.raised',
        warning: {
          code: 'provider_auto_retry',
          message: `Retrying after error (attempt ${attempt}/${maxAttempts}): ${errorMessage}`,
          severity: 'warning',
          recoverable: true,
        },
      })
      return
    }

    if (type === 'message_update' && isRecord(record.assistantMessageEvent)) {
      const evt = record.assistantMessageEvent
      const delta = typeof evt.delta === 'string' ? evt.delta : ''
      if (!delta) return
      if (evt.type === 'thinking_delta') {
        const itemId = this.#ensureReasoningItem(activeTurn)
        const current = this.#items.get(itemId)
        if (current?.type === 'reasoning') {
          this.#items.set(itemId, {
            ...current,
            content: [`${current.content[0] ?? ''}${delta}`],
          })
          this.#emit(sessionId, activeTurn.turnId, {
            type: 'item.delta',
            itemId,
            delta: { type: 'reasoningText', text: delta, contentIndex: 0 },
          })
        }
      } else if (evt.type === 'text_delta') {
        if (activeTurn.reasoningItemId) {
          this.#finishItem(activeTurn, activeTurn.reasoningItemId, 'completed')
          activeTurn.reasoningItemId = null
        }
        const itemId = this.#ensureMessageItem(activeTurn)
        const current = this.#items.get(itemId)
        if (current?.type === 'agentMessage') {
          this.#items.set(itemId, { ...current, text: `${current.text}${delta}` })
          this.#emit(sessionId, activeTurn.turnId, {
            type: 'item.delta',
            itemId,
            delta: { type: 'messageText', text: delta },
          })
        }
      }
      return
    }

    if (type === 'message_end' && isRecord(record.message)) {
      if (activeTurn.reasoningItemId) {
        this.#finishItem(activeTurn, activeTurn.reasoningItemId, 'completed')
        activeTurn.reasoningItemId = null
      }
      if (activeTurn.messageItemId) {
        this.#finishItem(activeTurn, activeTurn.messageItemId, 'completed')
        activeTurn.messageItemId = null
      }
      if (isRecord(record.message.usage)) {
        const input = Number(record.message.usage.input ?? 0)
        const output = Number(record.message.usage.output ?? 0)
        const cacheRead = Number(record.message.usage.cacheRead ?? 0)
        const cacheWrite = Number(record.message.usage.cacheWrite ?? 0)
        const slice = {
          totalTokens: input + cacheRead + cacheWrite + output,
          inputTokens: input,
          cachedInputTokens: cacheRead,
          cacheWriteInputTokens: cacheWrite,
          outputTokens: output,
          reasoningOutputTokens: 0,
        }
        const tools = Array.isArray(record.message.content)
          ? record.message.content.flatMap((part: unknown) =>
              isRecord(part) && part.type === 'toolCall' && typeof part.name === 'string' ? [part.name] : [])
          : []
        activeTurn.usageReports.push({ scope: 'modelCall', tokens: slice, tools })
        this.#emit(sessionId, activeTurn.turnId, {
          type: 'usage.updated',
          usage: { total: slice, last: slice },
        })
      }
      if (typeof record.message.errorMessage === 'string' && record.message.errorMessage.trim()) {
        this.#completeTurn(sessionId, 'failed', {
          code: 'pi_turn_error',
          message: record.message.errorMessage,
        })
      }
      return
    }

    if (type === 'tool_execution_start') {
      if (activeTurn.reasoningItemId) {
        this.#finishItem(activeTurn, activeTurn.reasoningItemId, 'completed')
        activeTurn.reasoningItemId = null
      }
      if (activeTurn.messageItemId) {
        const msgItem = this.#items.get(activeTurn.messageItemId)
        if (msgItem?.type === 'agentMessage') {
          this.#items.set(activeTurn.messageItemId, {
            ...msgItem,
            phase: 'commentary',
          })
        }
        this.#finishItem(activeTurn, activeTurn.messageItemId, 'completed')
        activeTurn.messageItemId = null
      }
      const toolCallId = String(record.toolCallId ?? randomUUID())
      const toolName = String(record.toolName ?? 'tool')
      const args = isRecord(record.args) ? record.args : {}
      const itemId = `pi:${sessionId}:${activeTurn.turnId}:tool:${toolCallId}`
      activeTurn.itemIds.add(itemId)
      activeTurn.toolItems.set(toolCallId, itemId)

      if (toolName === 'bash') {
        const command = typeof args.command === 'string' ? args.command : JSON.stringify(args)
        const item: AgentItem = {
          itemId,
          turnId: activeTurn.turnId,
          type: 'commandExecution',
          status: 'inProgress',
          visibility: 'developer',
          source: 'agent',
          command,
          actions: [],
          output: { preview: '', truncated: false },
          createdAt: new Date().toISOString(),
        }
        this.#items.set(itemId, item)
        this.#emit(sessionId, activeTurn.turnId, { type: 'item.started', item })
        return
      }

      const isMcp = toolName.startsWith('mcp__')
      const item: AgentItem = {
        itemId,
        turnId: activeTurn.turnId,
        type: 'toolCall',
        status: 'inProgress',
        visibility: 'developer',
        toolCallKind: isMcp ? 'mcp' : 'dynamic',
        tool: parseToolDescriptor(toolName),
        arguments: toJsonValue(args),
        createdAt: new Date().toISOString(),
      }
      this.#items.set(itemId, item)
      this.#emit(sessionId, activeTurn.turnId, { type: 'item.started', item })
      return
    }

    if (type === 'tool_execution_update') {
      const toolCallId = String(record.toolCallId ?? '')
      const itemId = activeTurn.toolItems.get(toolCallId)
      const existing = itemId ? this.#items.get(itemId) : undefined
      if (!itemId || !existing) return
      const chunk = extractToolResultText(record.partialResult)
      if (!chunk) return
      if (existing.type === 'commandExecution') {
        // Live streaming window: while the command runs the latest output is what
        // matters; tool_execution_end replaces it with a head+tail preview.
        const nextPreview = `${existing.output?.preview ?? ''}${chunk}`.slice(-16_000)
        this.#items.set(itemId, {
          ...existing,
          output: { preview: nextPreview, truncated: nextPreview.length >= 16_000 },
        })
        this.#emit(sessionId, activeTurn.turnId, {
          type: 'item.delta',
          itemId,
          delta: { type: 'commandOutput', text: chunk },
        })
      }
      return
    }

    if (type === 'tool_execution_end') {
      const toolCallId = String(record.toolCallId ?? '')
      const itemId = activeTurn.toolItems.get(toolCallId)
      const existing = itemId ? this.#items.get(itemId) : undefined
      if (!itemId || !existing) return
      const isError = record.isError === true
      const text = extractToolResultText(record.result)
      const completedAt = new Date().toISOString()
      const startedMs = existing.createdAt ? Date.parse(existing.createdAt) : NaN
      const durationMs = Number.isFinite(startedMs)
        ? Math.max(0, Date.parse(completedAt) - startedMs)
        : undefined
      if (existing.type === 'commandExecution') {
        const completed: AgentItem = {
          ...existing,
          status: isError ? 'failed' : 'completed',
          exitCode: isError ? 1 : 0,
          ...(durationMs !== undefined ? { durationMs } : {}),
          output: {
            preview: truncateMiddle(text || existing.output?.preview || '', 16_000),
            truncated: text.length > 16_000,
          },
          ...(isError
            ? {
                error: {
                  code: 'command_failed',
                  message: truncateMiddle(text, 500) || 'Command exited with an error.',
                  category: 'execution' as const,
                  retryable: true,
                },
              }
            : {}),
          completedAt,
        }
        this.#items.set(itemId, completed)
        this.#emit(sessionId, activeTurn.turnId, { type: 'item.completed', item: completed })
      } else if (existing.type === 'toolCall') {
        const completed: AgentItem = {
          ...existing,
          status: isError ? 'failed' : 'completed',
          ...(durationMs !== undefined ? { durationMs } : {}),
          output: {
            success: !isError,
            content: text ? [{ type: 'text', text }] : [],
            ...(isError
              ? {
                  error: {
                    code: 'tool_failed',
                    message: truncateMiddle(text, 500) || 'Tool execution failed.',
                    category: 'execution' as const,
                    retryable: true,
                  },
                }
              : {}),
          },
          completedAt,
        }
        this.#items.set(itemId, completed)
        this.#emit(sessionId, activeTurn.turnId, { type: 'item.completed', item: completed })
      }
      return
    }

    // agent_end closes one agent run, but Pi starts another for a steer that
    // landed after the run's last check (and for auto-retry); agent_settled
    // fires once the prompt is fully done.
    if (type === 'agent_settled') {
      this.#completeTurn(sessionId, activeTurn.interrupted ? 'interrupted' : 'completed')
    }
  }

  #ensureMessageItem(activeTurn: ActivePiTurn): string {
    if (activeTurn.messageItemId) return activeTurn.messageItemId
    const itemId = `pi:${activeTurn.sessionId}:${activeTurn.turnId}:msg:${activeTurn.itemIds.size}`
    activeTurn.itemIds.add(itemId)
    activeTurn.messageItemId = itemId
    const item: AgentItem = {
      itemId,
      turnId: activeTurn.turnId,
      type: 'agentMessage',
      status: 'inProgress',
      visibility: 'user',
      text: '',
      phase: 'final',
      createdAt: new Date().toISOString(),
    }
    this.#items.set(itemId, item)
    this.#emit(activeTurn.sessionId, activeTurn.turnId, { type: 'item.started', item })
    return itemId
  }

  #ensureReasoningItem(activeTurn: ActivePiTurn): string {
    if (activeTurn.reasoningItemId) return activeTurn.reasoningItemId
    const itemId = `pi:${activeTurn.sessionId}:${activeTurn.turnId}:reasoning:${activeTurn.itemIds.size}`
    activeTurn.itemIds.add(itemId)
    activeTurn.reasoningItemId = itemId
    const item: AgentItem = {
      itemId,
      turnId: activeTurn.turnId,
      type: 'reasoning',
      status: 'inProgress',
      visibility: 'developer',
      summary: [],
      content: [''],
      createdAt: new Date().toISOString(),
    }
    this.#items.set(itemId, item)
    this.#emit(activeTurn.sessionId, activeTurn.turnId, { type: 'item.started', item })
    return itemId
  }

  #finishItem(activeTurn: ActivePiTurn, itemId: string, status: 'completed' | 'interrupted') {
    const item = this.#items.get(itemId)
    if (!item || item.status === 'completed' || item.status === 'failed') return
    const completed: AgentItem = { ...item, status, completedAt: new Date().toISOString() }
    this.#items.set(itemId, completed)
    this.#emit(activeTurn.sessionId, activeTurn.turnId, {
      type: 'item.completed',
      item: completed,
    })
  }

  #completeTurn(
    sessionId: string,
    status: 'completed' | 'failed' | 'interrupted',
    error?: { code: string; message: string }
  ) {
    const activeTurn = this.#activeTurns.get(sessionId)
    if (!activeTurn) return
    const termStatus = status === 'completed' ? 'completed' : 'interrupted'
    if (activeTurn.reasoningItemId) this.#finishItem(activeTurn, activeTurn.reasoningItemId, termStatus)
    if (activeTurn.messageItemId) this.#finishItem(activeTurn, activeTurn.messageItemId, termStatus)
    for (const itemId of activeTurn.toolItems.values()) {
      this.#finishItem(activeTurn, itemId, termStatus)
    }
    const completedAt = new Date().toISOString()
    this.#emit(sessionId, activeTurn.turnId, {
      type: 'turn.completed',
      turn: {
        turnId: activeTurn.turnId,
        status,
        itemsView: 'full',
        items: [],
        ...(activeTurn.usageReports.length && { usageReports: activeTurn.usageReports }),
        startedAt: activeTurn.startedAt,
        completedAt,
        durationMs: Math.max(0, Date.parse(completedAt) - Date.parse(activeTurn.startedAt)),
        ...(error
          ? {
              error: {
                code: error.code,
                message: error.message,
                category: 'provider' as const,
                retryable: true,
              },
            }
          : {}),
      },
    })
    this.#activeTurns.delete(sessionId)
    for (const itemId of activeTurn.itemIds) this.#items.delete(itemId)
  }

  async #closeSession(sessionId: string) {
    const session = this.#sessions.get(sessionId)
    if (!session) return
    this.#sessions.delete(sessionId)
    if (!session.closed) {
      session.closed = true
      session.child?.kill('SIGTERM')
    }
    this.#emit(sessionId, undefined, { type: 'thread.closed', reason: 'session.close' })
  }

  #requiredSession(sessionId: string): PiSession {
    const session = this.#sessions.get(sessionId)
    if (!session) throw new Error(`Pi session ${sessionId} is not active.`)
    return session
  }

  #emit(sessionId: string, turnId: string | undefined, payload: CanonicalRuntimeAgentEventPayload) {
    this.#eventSequence += 1
    const cursor = String(this.#eventSequence)
    this.#eventQueue.push({
      eventId: `pi:${this.#generation}:${cursor}`,
      sessionId,
      ...(turnId ? { turnId } : {}),
      cursor,
      driverGeneration: this.#generation,
      nativeSchemaVersion: PI_DRIVER_DESCRIPTOR.nativeSchemaVersion,
      payload,
    })
    this.#wakeConsumers()
  }

  #wakeConsumers() {
    for (const resolve of this.#eventWaiters) resolve()
    this.#eventWaiters.clear()
  }
}

function resolvePiModel(modelRef: string | undefined, fallback: string | undefined) {
  if (!modelRef) return fallback
  return modelRef.startsWith('pi/') ? modelRef.slice(3) : modelRef
}

function extractText(parts: AgentInputPart[]) {
  return parts
    .filter((part): part is Extract<AgentInputPart, { type: 'text' }> => part.type === 'text')
    .map((part) => part.text)
    .join('\n')
}

function extractToolResultText(value: unknown): string {
  if (typeof value === 'string') return value
  if (isRecord(value)) {
    if (typeof value.content === 'string') return value.content
    if (Array.isArray(value.content)) {
      return value.content
        .map((entry) =>
          isRecord(entry) && typeof entry.text === 'string'
            ? entry.text
            : JSON.stringify(entry)
        )
        .join('\n')
    }
    if (typeof value.output === 'string') return value.output
  }
  return value === undefined || value === null ? '' : JSON.stringify(value, null, 2)
}

function parseToolDescriptor(toolName: string) {
  if (toolName.startsWith('mcp__')) {
    const rest = toolName.slice('mcp__'.length)
    const sep = rest.indexOf('__')
    if (sep > 0) {
      const namespace = rest.slice(0, sep)
      const shortName = rest.slice(sep + 2)
      return { name: toolName, namespace, displayName: `${namespace} / ${shortName}` }
    }
  }
  return { name: toolName }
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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

async function verifyExecutable(binaryPath: string, expectedSha256?: string) {
  const stats = await stat(binaryPath)
  if (!stats.isFile()) throw new Error(`Pi executable is not a file: ${binaryPath}`)
  if (process.platform !== 'win32') await access(binaryPath, fsConstants.X_OK)
  if (expectedSha256) {
    const digest = createHash('sha256').update(await readFile(binaryPath)).digest('hex')
    if (digest !== expectedSha256) {
      throw new Error(`Pi binary sha256 mismatch for ${binaryPath}.`)
    }
  }
}

/**
 * Pi's MCP config for session servers (`mcpServers` entries of `mcp.json`):
 * the generated extension registers each with `pi.registerMcpServer()`, and
 * Pi's built-in MCP support connects them. A server of the same name in the
 * user's own `mcp.json` takes precedence (Pi's rule). Env and header values
 * are escaped, since Pi reads them as config values (`$NAME`, `${NAME}`, `!command`).
 */
export function piMcpServers(servers: readonly SessionMcpServer[]): Record<string, unknown> {
  return Object.fromEntries(
    servers.map((server) => [
      server.name,
      server.type === 'stdio'
        ? { command: server.command, args: server.args, env: piLiteralValues(server.env) }
        : { type: 'http', url: server.url, headers: piLiteralValues(server.headers) },
    ])
  )
}

/** Pi config values that resolve to exactly these strings: `$$` is a literal `$` and `$!` a literal `!` (Pi's `resolveConfigValue`). */
function piLiteralValues(values: Record<string, string>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(values).map(([key, value]) => [key, value.replaceAll('$', '$$$$').replaceAll('!', '$!')])
  )
}

/** One Pi process's extension registering its MCP servers; private to the user, removed when the process exits. */
async function writePiMcpExtension(servers: readonly SessionMcpServer[]) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'noop-pi-mcp-'))
  const file = path.join(dir, 'noop-host-mcp.ts')
  const source = [
    `const servers: Record<string, any> = ${JSON.stringify(piMcpServers(servers))}`,
    'export default function (pi: any) {',
    '  for (const [name, config] of Object.entries(servers)) pi.registerMcpServer(name, config)',
    '}',
    '',
  ].join('\n')
  await writeFile(file, source, { mode: 0o600 })
  return { dir, file }
}
