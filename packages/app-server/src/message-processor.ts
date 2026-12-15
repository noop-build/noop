import { createHash, randomUUID } from 'node:crypto'
import { stat } from 'node:fs/promises'
import path from 'node:path'
import type {
  AgentProtocolNotification,
  AgentProtocolRequest,
  AgentProtocolResponse,
  AgentProtocolErrorCode,
  InitializeParams,
  InitializeResponse,
  TurnStartRequest,
  TurnSteerRequest,
} from '@noop-build/agent-protocol'
import {
  PROTOCOL_VERSION,
  SERVER_CAPABILITIES,
  SERVER_EVENT_SCHEMA_VERSIONS,
  SERVER_INPUT_PART_KINDS,
  SERVER_LIMITS,
  agentProtocolError,
  findMethod,
  validateMethodParams,
  validateMethodResult,
} from '@noop-build/agent-protocol'
import type {
  AgentClientCapabilities,
  AgentApproval,
  AgentItem,
  AgentProtocolEvent,
  AgentRuntime,
  AgentThread,
  AgentTurn,
  AgentUserInputRequest,
  AgentUsageSnapshot,
  AgentWarning,
  AiMemoryEnv,
  BotHarnessConfig,
  CanonicalRuntimeAgentEventPayload,
  ExecutionProfile,
  RuntimeAcceptance,
  RuntimeCommandIntent,
  CommandApprovalRule,
  CommandApprovalRuleScope,
  ModelsListParams,
  ModelsListResult,
} from '@noop-build/agent-runtime-contracts'
import {
  commandFromApprovalAction,
  commandRuleChoices,
  commandRuleFromChoice,
  driverAllowOnceChoice,
  findMatchingCommandRule,
  formatCommandPrefix,
} from '@noop-build/agent-runtime-contracts'
import {
  applyAgentEvent,
  cwdFromWorkspaceRef,
  cwdWorkspaceRef,
  findItem,
  latestTurn,
} from '@noop-build/agent-runtime-contracts'
import {
  evaluateStructuredOutput,
  structuredOutputMode,
  type StructuredOutputMode,
} from '@noop-build/agent-runtime-contracts/structured-output'
import { isLunaOrBelowAgentModel } from '@noop-build/agent-runtime-contracts/harness-catalog'
import { runtimeProtocolError } from '@noop-build/agent-runtime-contracts'
import { successResponse } from './jsonrpc-processing.js'
import {
  AppServerProjectionStore,
  JournalTurnCache,
  type DurableMutationIntent,
} from './projection-store.js'

type ConnectionPhase =
  | 'new'
  | 'initializing'
  | 'awaiting_initialized'
  | 'ready'
  | 'closed'

type ConnectionState = {
  phase: ConnectionPhase
}

type ThreadProjection = {
  thread: AgentThread
  events: AgentProtocolEvent[]
  approvals: Map<string, AgentApproval>
  userInputRequests: Map<string, AgentUserInputRequest>
  actualModelRef?: string
  journalTurns?: JournalTurnCache
  /**
   * The directory the thread's session runs in when it was started (or moved)
   * with a `cwd`. Execution only: `thread.projectId` stays the project the
   * thread belongs to (a bot's folder, the leader's project), which may be
   * another folder.
   */
  workspaceRoot?: string
  /**
   * JSON-only turns (`outputSchema` / `outputJson`) still running, settled into
   * `turn.structuredOutput` on turn.completed. In memory only: a turn running
   * when the process stops is interrupted on reload anyway.
   */
  structuredOutputTurns?: Map<string, { mode: StructuredOutputMode; schema?: Record<string, unknown> }>
}

type EventSignalRuntime = AgentRuntime & {
  waitForEvents?(
    cursor: { value: string },
    options?: { signal?: AbortSignal }
  ): Promise<void>
}

export type AppServerProject = {
  projectId: string
  executionProfile: ExecutionProfile
  accountRefs?: readonly string[]
  workspaceRoot?: string
}

/**
 * Noop's own "always allow commands starting with <prefix>" store. The App
 * Server applies it before an approval reaches the user and records rules the
 * user accepts; it never writes harness settings.
 */
export type CommandApprovalRuleStore = {
  list(): readonly CommandApprovalRule[]
  add(rule: { prefix: string[]; scope: CommandApprovalRuleScope }): void
}

/** Answers `models/list`; hosts without a model catalog leave it unset. */
export type ModelCatalogProvider = {
  list(params: ModelsListParams): ModelsListResult | Promise<ModelsListResult>
}

const PROJECTION_SAVE_THROTTLE_MS = 1_000
// Reads answer from the projection, so they never wait for a thread's session to start.
const SESSION_START_FREE_METHODS = new Set([
  'thread/read',
  'thread/list',
  'events/read',
  'events/subscribe',
  'item/read',
])

export class AppServerMessageProcessor {
  readonly #connections = new Map<string, ConnectionState>()
  readonly #threads: Map<string, ThreadProjection>
  readonly #projectionStore: AppServerProjectionStore | undefined
  #refreshing: Promise<void> | null = null
  #projectionSaveTimer: ReturnType<typeof setTimeout> | null = null
  readonly #mutations: Map<string, DurableMutationIntent>
  readonly #eventWaiters = new Set<() => void>()
  // Worker event sequences restart at 1 with every boot, so the cursor is never persisted.
  #runtimeCursor = '0'
  #eventSignalVersion = 0
  #eventWaitsStopped = false
  // thread/start answers before the harness is up; requests that need the
  // session (turn/start, ...) wait on the start recorded here. Failed starts
  // stay until the process restarts.
  readonly #sessionStarts = new Map<string, Promise<RuntimeAcceptance>>()

  readonly #projects: Map<string, AppServerProject>
  readonly #commandApprovalRules: CommandApprovalRuleStore | undefined
  readonly #models: ModelCatalogProvider | undefined

  constructor(
    private readonly runtime: AgentRuntime,
    projects: ReadonlyArray<AppServerProject> = [],
    projectionStore?: AppServerProjectionStore,
    options: { commandApprovalRules?: CommandApprovalRuleStore; models?: ModelCatalogProvider } = {}
  ) {
    this.#projects = new Map(projects.map((project) => [project.projectId, project]))
    this.#commandApprovalRules = options.commandApprovalRules
    this.#models = options.models
    this.#projectionStore = projectionStore
    const durable = projectionStore?.load() ?? {
      threads: [],
      mutations: [],
    }
    this.#mutations = new Map(
      durable.mutations.map((mutation) => [
        mutation.idempotencyKey,
        mutation,
      ])
    )
    this.#threads = new Map(
      durable.threads.map((projection) => [
        projection.thread.threadId,
        {
          thread: projection.thread,
          // Logs written before #emit dropped superseded snapshots hold one full item
          // copy per streamed delta; keep only the last of each consecutive run.
          events: projection.events.filter(
            (event, index, events) => !supersedesItemSnapshot(event, events[index + 1])
          ),
          approvals: new Map(projection.approvals),
          userInputRequests: new Map(projection.userInputRequests),
          actualModelRef: latestUsageModelRef(projection.events),
          ...(typeof projection.workspaceRoot === 'string' ? { workspaceRoot: projection.workspaceRoot } : {}),
        },
      ])
    )
    for (const projection of this.#threads.values()) {
      // Steerability follows the driver, not the stored snapshot.
      projection.thread.capabilities.canSteer = threadCanSteer(
        projection.thread.accountRef
      )
      this.#interruptStaleTurns(projection)
    }
  }

  // A turn still accepted or in progress in the loaded projection belonged to
  // the previous process; its Driver is gone and nothing will ever complete it.
  #interruptStaleTurns(projection: ThreadProjection) {
    const thread = projection.thread
    const completedAt = new Date().toISOString()
    for (const turn of thread.turns?.data ?? []) {
      if (turn.status !== 'inProgress' && turn.status !== 'accepted') continue
      turn.status = 'interrupted'
      turn.completedAt ??= completedAt
      this.#emit(projection, { type: 'turn.changed', turn })
    }
    const pending = (thread.turns?.data ?? []).some(
      (turn) => turn.status === 'queued'
    )
    if (thread.status.state === 'active' && !pending) {
      thread.status = { state: 'idle', blockers: [] }
      this.#emit(projection, { type: 'thread.changed', thread })
    }
  }

  open(connectionId: string) {
    const current = this.#connections.get(connectionId)
    if (current && current.phase !== 'closed') {
      throw new Error(`Connection ${connectionId} is already open.`)
    }
    this.#connections.set(connectionId, { phase: 'new' })
  }

  close(connectionId: string) {
    const state = this.#connections.get(connectionId)
    if (state) state.phase = 'closed'
  }

  #resolveProject(projectId: string): AppServerProject | undefined {
    return this.#projects.get(projectId)
  }

  /** `modelRef` held to the test cap for the Driver `thread` runs on (its project's, or the first project's, profile). */
  #testCappedThreadModelRef(thread: AgentThread, modelRef: string | undefined) {
    if (!testModelCapIsLuna()) return modelRef
    const project =
      this.#projects.get(thread.projectId) ?? this.#projects.values().next().value
    const profile = project ? accountExecutionProfile(project, thread.accountRef) : undefined
    return testCappedModelRef(
      profile && !(profile instanceof Error) ? profile.driver.driverId : undefined,
      modelRef
    )
  }

  /**
   * A project for a thread/start `cwd`: the given (or first) project's
   * defaults with a workspaceRef that carries the directory itself. The
   * thread belongs to `projectId` when given (a client-side project such as a
   * bot's folder, which need not be in the runtime catalog), else to the
   * directory's own workspaceRef.
   *
   * Where a thread runs and what it belongs to are separate: with a
   * `projectId`, only the returned profile carries `cwd`; the catalog entry
   * for `projectId` is never replaced by (or created from) this directory, so
   * one member running in a worktree does not move its project's other threads.
   */
  #resolveCwdProject(cwd: string, projectId: string | undefined) {
    const template =
      (projectId ? this.#projects.get(projectId) : undefined) ??
      this.#projects.values().next().value
    if (!template) return undefined
    const workspaceRef = cwdWorkspaceRef(cwd)
    const project: AppServerProject = {
      ...template,
      projectId: projectId ?? workspaceRef,
      workspaceRoot: cwd,
      executionProfile: { ...template.executionProfile, workspaceRef },
    }
    // Only a directory's own `cwd:` project is listed (a CLI thread with no projectId).
    if (projectId === undefined && !this.#projects.has(project.projectId)) {
      this.#projects.set(project.projectId, project)
    }
    return project
  }

  /** The directory a thread runs in: its own `cwd`, else its project's root (a legacy `cwd:` projectId decodes to one). */
  #threadWorkspaceRoot(projection: ThreadProjection): string | undefined {
    return (
      projection.workspaceRoot ??
      this.#projects.get(projection.thread.projectId)?.workspaceRoot ??
      cwdFromWorkspaceRef(projection.thread.projectId) ??
      undefined
    )
  }


  async request(
    connectionId: string,
    request: AgentProtocolRequest
  ): Promise<AgentProtocolResponse> {
    const state = this.#state(connectionId)
    if (state.phase === 'closed') {
      return failure(
        request.id,
        'connection_closed',
        'Connection is closed.'
      )
    }
    const method = findMethod(request.method)
    if (!method || method.direction !== 'client_request') {
      return failure(
        request.id,
        'method_not_found',
        `Unknown Agent Protocol method ${request.method}.`
      )
    }
    const validation = validateMethodParams(
      request.method,
      request.params ?? {}
    )
    if (!validation.ok) {
      return failure(request.id, 'invalid_params', validation.issues.join('; '))
    }
    if (request.method !== 'initialize') {
      if (state.phase !== 'ready') {
        return failure(
          request.id,
          'not_initialized',
          'Connection must initialize and send initialized notification first.'
        )
      }
      return this.#initializedRequest(request)
    }
    if (state.phase !== 'new') {
      return failure(
        request.id,
        'already_initialized',
        'Connection already initialized.'
      )
    }

    state.phase = 'initializing'
    const params = request.params as InitializeParams
    const acceptance = await this.#dispatch({
      commandId: `${connectionId}:initialize`,
      command: {
        kind: 'runtime.initialize',
        clientInfo: {
          name: params.clientInfo.name,
          title: params.clientInfo.title ?? null,
          version: params.clientInfo.version,
        },
        capabilities: normalizeClientCapabilities(params.capabilities),
      },
    })
    if (!acceptance.accepted || !acceptance.initialization) {
      state.phase = 'closed'
      return failure(
        request.id,
        'runtime_unavailable',
        acceptance.accepted
          ? 'Runtime returned no initialization evidence.'
          : acceptance.error.message
      )
    }
    const result = initializeResponse()
    const resultValidation = validateMethodResult('initialize', result)
    if (!resultValidation.ok) {
      state.phase = 'closed'
      return failure(
        request.id,
        'runtime_unavailable',
        `Runtime initialize response failed schema validation: ${resultValidation.issues.join('; ')}`
      )
    }
    state.phase = 'awaiting_initialized'
    return successResponse(request.id, result)
  }

  async #initializedRequest(
    request: AgentProtocolRequest
  ): Promise<AgentProtocolResponse> {
    const pendingStartThreadId = (request.params as { threadId?: unknown } | undefined)?.threadId
    const pendingStart =
      typeof pendingStartThreadId === 'string' && !SESSION_START_FREE_METHODS.has(request.method)
        ? this.#sessionStarts.get(pendingStartThreadId)
        : undefined
    if (pendingStart) {
      const acceptance = await pendingStart
      if (!acceptance.accepted) {
        // A thread whose session never started has nothing to close in the
        // runtime, but the user must still be able to remove it.
        const failed = this.#threads.get(pendingStartThreadId as string)
        if (request.method === 'thread/close' && failed) {
          failed.thread.status = { state: 'closed', blockers: [] }
          failed.thread.updatedAt = new Date().toISOString()
          this.#emit(failed, { type: 'thread.changed', thread: failed.thread })
          await this.#persistProjection()
          return success(request.id, 'thread/close', { accepted: true as const })
        }
        return failure(request.id, 'runtime_unavailable', acceptance.error.message)
      }
    }
    if (request.method === 'thread/start') {
      const params = request.params as {
        projectId?: string
        cwd?: string
        modelRef?: string
        accountRef?: string
        instructions?: string
        harnessConfig?: BotHarnessConfig
        aiMemoryEnv?: AiMemoryEnv
        idempotencyKey: string
      }
      if (params.cwd !== undefined) {
        if (!path.isAbsolute(params.cwd)) {
          return failure(request.id, 'invalid_request', 'cwd must be an absolute path.')
        }
        const entry = await stat(params.cwd).catch(() => null)
        if (!entry?.isDirectory()) {
          return failure(
            request.id,
            'invalid_request',
            entry ? `cwd is not a directory: ${params.cwd}` : `cwd does not exist: ${params.cwd}`
          )
        }
      }
      const mutation = this.#lookupMutation(
        params.idempotencyKey,
        request.method,
        params
      )
      if (mutation.kind === 'conflict') {
        return duplicateConflict(request.id, params.idempotencyKey)
      }
      if (mutation.kind === 'accepted') {
        return successResponse(request.id, mutation.result)
      }
      const projectId = params.cwd
        ? (params.projectId ?? cwdWorkspaceRef(params.cwd))
        : (params.projectId ?? '')
      const project =
        mutation.kind !== 'new'
          ? undefined
          : params.cwd
            ? this.#resolveCwdProject(params.cwd, params.projectId)
            : this.#resolveProject(projectId)
      if (mutation.kind === 'new' && !project) {
        return failure(
          request.id,
          'resource_not_found',
          `Local project ${projectId || '<missing>'} is not open.`
        )
      }
      const accountProfile =
        mutation.kind === 'new'
          ? accountExecutionProfile(project!, params.accountRef)
          : undefined
      if (mutation.kind === 'new' && accountProfile instanceof Error) {
        return failure(request.id, 'resource_not_found', accountProfile.message)
      }
      // The model the thread starts on, held to the test cap. Per-session
      // instructions (a Noop bot's digest) and the bot's ai-memory env ride on
      // the profile to the Driver.
      const executionProfile = accountProfile && !(accountProfile instanceof Error)
        ? withModelRef(
            {
              ...accountProfile,
              ...(params.instructions?.trim() ? { instructions: params.instructions } : {}),
              ...(params.harnessConfig ? { harnessConfig: params.harnessConfig } : {}),
              ...(params.aiMemoryEnv ? { aiMemoryEnv: params.aiMemoryEnv } : {}),
            },
            testCappedModelRef(
              accountProfile.driver.driverId,
              params.modelRef?.trim() || accountProfile.modelRef
            )
          )
        : undefined
      const result =
        mutation.kind === 'pending'
          ? (mutation.result as { threadId: string; accepted: true })
          : { threadId: `thread_${randomUUID()}`, accepted: true as const }
      // A retry while the first start is still running (or after it failed)
      // must not start a second session.
      if (this.#sessionStarts.has(result.threadId)) {
        return success(request.id, 'thread/start', result)
      }
      const command: RuntimeCommandIntent =
        mutation.kind === 'pending'
          ? mutation.command
          : {
              commandId: `agent-protocol:${params.idempotencyKey}`,
              command: {
                kind: 'session.start',
                sessionId: result.threadId,
                executionProfile: executionProfile as ExecutionProfile,
              },
            }
      if (mutation.kind === 'new') {
        await this.#recordMutation(
          params.idempotencyKey,
          request.method,
          mutation.payloadDigest,
          command,
          result
        )
      }
      // The thread exists before the session starts: the start command's own
      // events (e.g. the effort the harness reports) can be projected while
      // dispatch is still running, and events for an unknown thread are skipped.
      if (!this.#threads.has(result.threadId)) {
        this.#threads.set(result.threadId, {
          thread: createThread(
            result.threadId,
            projectId,
            params.accountRef
          ),
          events: [],
          approvals: new Map(),
          userInputRequests: new Map(),
          ...(params.cwd ? { workspaceRoot: params.cwd } : {}),
        })
      }
      // The thread owns its model: turns that name none run on this one. Set
      // before answering, so a client reading the new thread already sees it.
      const startedModelRef =
        command.command.kind === 'session.start'
          ? command.command.executionProfile.modelRef
          : undefined
      if (startedModelRef) this.#threads.get(result.threadId)!.thread.modelRef = startedModelRef
      // Spawning the harness takes seconds and every request shares one ingress
      // queue, so the start runs in the background; reads of the thread work
      // at once and requests that need the session wait at the top of this method.
      const start = this.#dispatch(command)
      this.#sessionStarts.set(result.threadId, start)
      void start.then((acceptance) =>
        this.#settleSessionStart(result.threadId, params.idempotencyKey, acceptance)
      )
      return success(request.id, 'thread/start', result)
    }
    if (request.method === 'thread/resume') {
      const params = request.params as {
        threadId: string
        cursor?: string
        accountRef?: string
        projectId?: string
        cwd?: string
        idempotencyKey: string
      }
      if (params.cwd !== undefined) {
        if (!path.isAbsolute(params.cwd)) {
          return failure(request.id, 'invalid_request', 'cwd must be an absolute path.')
        }
        if (!(await stat(params.cwd).catch(() => null))?.isDirectory()) {
          return failure(request.id, 'invalid_request', `cwd is not a directory: ${params.cwd}`)
        }
      }
      const mutation = this.#lookupMutation(
        params.idempotencyKey,
        request.method,
        params
      )
      if (mutation.kind === 'conflict') {
        return duplicateConflict(request.id, params.idempotencyKey)
      }
      if (mutation.kind === 'accepted') {
        return successResponse(request.id, mutation.result)
      }
      const resumed = this.#threads.get(params.threadId)
      if (!resumed) {
        return failure(
          request.id,
          'resource_not_found',
          'Thread does not exist.'
        )
      }
      // Another account: the session moves to that account's Driver first.
      const movesAccount =
        params.accountRef !== undefined &&
        params.accountRef !== resumed.thread.accountRef
      let accountDriver: ExecutionProfile['driver'] | undefined
      if (movesAccount && mutation.kind === 'new') {
        const project =
          this.#projects.get(resumed.thread.projectId) ??
          this.#projects.values().next().value
        const from = project ? accountExecutionProfile(project, resumed.thread.accountRef) : undefined
        const to = project ? accountExecutionProfile(project, params.accountRef) : undefined
        if (!to || to instanceof Error) {
          return failure(
            request.id,
            'resource_not_found',
            to instanceof Error ? to.message : 'No open project for this thread.'
          )
        }
        if (!from || from instanceof Error || from.driver.driverId !== 'codex' || to.driver.driverId !== 'codex') {
          return failure(
            request.id,
            'invalid_request',
            'Only a Codex thread can move to another Codex account.'
          )
        }
        accountDriver = to.driver
      }
      // Another directory: the session moves there first, the thread to its project.
      const movedProjectId =
        params.cwd !== undefined ? (params.projectId ?? cwdWorkspaceRef(params.cwd)) : undefined
      const movedProject =
        params.cwd !== undefined && mutation.kind === 'new'
          ? this.#resolveCwdProject(params.cwd, params.projectId)
          : undefined
      if (params.cwd !== undefined && mutation.kind === 'new' && !movedProject) {
        return failure(request.id, 'resource_not_found', 'No open project for this thread.')
      }
      const result =
        mutation.kind === 'pending'
          ? mutation.result
          : { threadId: params.threadId, accepted: true as const }
      const command: RuntimeCommandIntent =
        mutation.kind === 'pending'
          ? mutation.command
          : {
              commandId: `agent-protocol:${params.idempotencyKey}`,
              command: {
                kind: 'session.resume',
                sessionId: params.threadId,
                ...(accountDriver ? { driver: accountDriver } : {}),
                ...(movedProject ? { workspaceRef: movedProject.executionProfile.workspaceRef } : {}),
              },
            }
      if (mutation.kind === 'new') {
        await this.#recordMutation(
          params.idempotencyKey,
          request.method,
          mutation.payloadDigest,
          command,
          result
        )
      }
      const acceptance = await this.#dispatch(command)
      if (!acceptance.accepted) {
        return failure(
          request.id,
          'runtime_unavailable',
          acceptance.error.message
        )
      }
      if (movesAccount) {
        resumed.thread.accountRef = params.accountRef
        resumed.thread.capabilities.canSteer = threadCanSteer(params.accountRef)
      }
      if (movedProjectId !== undefined) resumed.thread.projectId = movedProjectId
      if (params.cwd !== undefined) resumed.workspaceRoot = params.cwd
      if (movesAccount || movedProjectId !== undefined) {
        this.#emit(resumed, { type: 'thread.changed', thread: resumed.thread })
      }
      this.#acceptMutation(params.idempotencyKey)
      await this.#persistProjection()
      return success(request.id, 'thread/resume', result)
    }
    if (request.method === 'thread/fork') {
      const params = request.params as {
        threadId: string
        fromTurnId?: string
        idempotencyKey: string
      }
      const mutation = this.#lookupMutation(
        params.idempotencyKey,
        request.method,
        params
      )
      if (mutation.kind === 'conflict') {
        return duplicateConflict(request.id, params.idempotencyKey)
      }
      if (mutation.kind === 'accepted') {
        return successResponse(request.id, mutation.result)
      }
      const source = this.#threads.get(params.threadId)
      if (!source) {
        return failure(
          request.id,
          'resource_not_found',
          'Thread does not exist.'
        )
      }
      const requestedTurnId =
        params.fromTurnId ?? latestTurn(source.thread)?.turnId
      if (
        params.fromTurnId !== undefined &&
        !source.thread.turns?.data.some(
          (turn) => turn.turnId === params.fromTurnId
        )
      ) {
        return failure(
          request.id,
          'resource_not_found',
          `Turn ${params.fromTurnId} does not exist.`
        )
      }
      const result =
        mutation.kind === 'pending'
          ? (mutation.result as { threadId: string; accepted: true })
          : { threadId: `thread_${randomUUID()}`, accepted: true as const }
      const command: RuntimeCommandIntent =
        mutation.kind === 'pending'
          ? mutation.command
          : {
              commandId: `agent-protocol:${params.idempotencyKey}`,
              command: {
                kind: 'session.fork',
                sessionId: params.threadId,
                newSessionId: result.threadId,
                ...(requestedTurnId
                  ? { lastTurnId: requestedTurnId }
                  : {}),
              },
            }
      if (mutation.kind === 'new') {
        await this.#recordMutation(
          params.idempotencyKey,
          request.method,
          mutation.payloadDigest,
          command,
          result
        )
      }
      const acceptance = await this.#dispatch(command)
      if (!acceptance.accepted) {
        return failure(
          request.id,
          'runtime_unavailable',
          acceptance.error.message
        )
      }
      if (!this.#threads.has(result.threadId)) {
        const thread = structuredClone(source.thread)
        thread.threadId = result.threadId
        thread.parentThreadId = params.threadId
        thread.forkedFromThreadId = params.threadId
        thread.status = { state: 'idle', blockers: [] }
        thread.createdAt = new Date().toISOString()
        thread.updatedAt = thread.createdAt
        thread.recencyAt = thread.createdAt
        const lastTurnId =
          command.command.kind === 'session.fork'
            ? command.command.lastTurnId
            : undefined
        if (lastTurnId && thread.turns) {
          const forkTurnIndex = thread.turns.data.findIndex(
            (turn) => turn.turnId === lastTurnId
          )
          thread.turns.data = thread.turns.data.slice(0, forkTurnIndex + 1)
        }
        this.#threads.set(result.threadId, {
          thread,
          events: [],
          approvals: new Map(),
          userInputRequests: new Map(),
          ...(source.workspaceRoot ? { workspaceRoot: source.workspaceRoot } : {}),
        })
      }
      this.#acceptMutation(params.idempotencyKey)
      await this.#persistProjection()
      return success(request.id, 'thread/fork', result)
    }
    if (request.method === 'thread/close') {
      const params = request.params as {
        threadId: string
        idempotencyKey: string
      }
      const mutation = this.#lookupMutation(
        params.idempotencyKey,
        request.method,
        params
      )
      if (mutation.kind === 'conflict') {
        return duplicateConflict(request.id, params.idempotencyKey)
      }
      if (mutation.kind === 'accepted') {
        return successResponse(request.id, mutation.result)
      }
      const projection = this.#threads.get(params.threadId)
      if (!projection) {
        return failure(
          request.id,
          'resource_not_found',
          'Thread does not exist.'
        )
      }
      const result =
        mutation.kind === 'pending'
          ? mutation.result
          : { accepted: true as const }
      const command: RuntimeCommandIntent =
        mutation.kind === 'pending'
          ? mutation.command
          : {
              commandId: `agent-protocol:${params.idempotencyKey}`,
              command: {
                kind: 'session.close',
                sessionId: params.threadId,
              },
            }
      if (mutation.kind === 'new') {
        await this.#recordMutation(
          params.idempotencyKey,
          request.method,
          mutation.payloadDigest,
          command,
          result
        )
      }
      const acceptance = await this.#dispatch(command)
      if (!acceptance.accepted) {
        return failure(
          request.id,
          'runtime_unavailable',
          acceptance.error.message
        )
      }
      projection.thread.status = { state: 'closed', blockers: [] }
      projection.thread.updatedAt = new Date().toISOString()
      this.#emit(projection, {
        type: 'thread.changed',
        thread: projection.thread,
      })
      this.#acceptMutation(params.idempotencyKey)
      await this.#persistProjection()
      return success(request.id, 'thread/close', result)
    }
    if (request.method === 'thread/unsubscribe') {
      const params = request.params as { threadId: string }
      if (!this.#threads.has(params.threadId)) {
        return failure(request.id, 'invalid_request', 'Thread does not exist.')
      }
      return success(request.id, 'thread/unsubscribe', { accepted: true })
    }
    if (request.method === 'thread/goal/get') {
      const { threadId } = request.params as { threadId: string }
      await this.#refreshProjection()
      const projection = this.#threads.get(threadId)
      if (!projection) {
        return failure(request.id, 'resource_not_found', 'Thread does not exist.')
      }
      return success(request.id, 'thread/goal/get', {
        goal: projection.thread.goal ?? null,
      })
    }
    if (
      request.method === 'thread/goal/set' ||
      request.method === 'thread/goal/clear'
    ) {
      const params = request.params as {
        threadId: string
        objective?: string
        idempotencyKey: string
      }
      if (request.method === 'thread/goal/set' && !params.objective?.trim()) {
        return failure(request.id, 'invalid_params', 'Goal objective is required.')
      }
      if (!this.#threads.has(params.threadId)) {
        return failure(request.id, 'resource_not_found', 'Thread does not exist.')
      }
      const mutation = this.#lookupMutation(
        params.idempotencyKey,
        request.method,
        params
      )
      if (mutation.kind === 'conflict') {
        return duplicateConflict(request.id, params.idempotencyKey)
      }
      if (mutation.kind === 'accepted') {
        return successResponse(request.id, mutation.result)
      }
      const result = { accepted: true as const }
      const command: RuntimeCommandIntent =
        mutation.kind === 'pending'
          ? mutation.command
          : {
              commandId: `agent-protocol:${params.idempotencyKey}`,
              command:
                request.method === 'thread/goal/set'
                  ? {
                      kind: 'session.goalSet',
                      sessionId: params.threadId,
                      objective: params.objective!.trim(),
                    }
                  : { kind: 'session.goalClear', sessionId: params.threadId },
            }
      if (mutation.kind === 'new') {
        await this.#recordMutation(
          params.idempotencyKey,
          request.method,
          mutation.payloadDigest,
          command,
          result
        )
      }
      const acceptance = await this.#dispatch(command)
      if (!acceptance.accepted) {
        return failure(request.id, 'runtime_unavailable', acceptance.error.message)
      }
      this.#acceptMutation(params.idempotencyKey)
      await this.#persistProjection()
      return success(request.id, request.method, result)
    }
    if (request.method === 'turn/start') {
      const params = request.params as TurnStartRequest & {
        idempotencyKey: string
      }
      const mutation = this.#lookupMutation(
        params.idempotencyKey,
        request.method,
        params
      )
      if (mutation.kind === 'conflict') {
        return duplicateConflict(request.id, params.idempotencyKey)
      }
      if (mutation.kind === 'accepted') {
        return successResponse(request.id, mutation.result)
      }
      if (!this.#threads.has(params.threadId)) {
        return failure(
          request.id,
          'resource_not_found',
          'Thread does not exist.'
        )
      }
      const result =
        mutation.kind === 'pending'
          ? (mutation.result as { turnId: string; accepted: true })
          : { turnId: `turn_${randomUUID()}`, accepted: true as const }
      // A turn that names no model runs on its thread's model; either way the
      // test cap applies before the Driver sees it.
      const threadRecord = this.#threads.get(params.threadId)!.thread
      const options =
        mutation.kind === 'pending'
          ? undefined
          : withModelRef(
              params.options ?? {},
              this.#testCappedThreadModelRef(
                threadRecord,
                params.options?.modelRef?.trim() || threadRecord.modelRef
              )
            )
      const command: RuntimeCommandIntent =
        mutation.kind === 'pending'
          ? mutation.command
          : {
              commandId: `agent-protocol:${params.idempotencyKey}`,
              command: {
                kind: 'turn.dispatch',
                sessionId: params.threadId,
                turnId: result.turnId,
                ...(!threadRecord.turns?.data.length ? { firstTurn: true } : {}),
                input: params.input,
                ...(options && Object.keys(options).length > 0 ? { options } : {}),
              },
            }
      if (mutation.kind === 'new') {
        await this.#recordMutation(
          params.idempotencyKey,
          request.method,
          mutation.payloadDigest,
          command,
          result
        )
      }
      const structuredTurn = this.#trackStructuredOutputTurn(params.threadId, command)
      const acceptance = await this.#dispatch(command)
      if (!acceptance.accepted) {
        if (structuredTurn) {
          this.#threads.get(params.threadId)?.structuredOutputTurns?.delete(result.turnId)
        }
        return failure(
          request.id,
          'runtime_unavailable',
          acceptance.error.message
        )
      }
      const thread = this.#threads.get(params.threadId)!
      const turnModelRef =
        command.command.kind === 'turn.dispatch'
          ? command.command.options?.modelRef
          : undefined
      if (turnModelRef) thread.thread.modelRef = turnModelRef
      thread.thread.turns ??= { data: [] }
      // The first prompt titles the thread; later turns (Noop team messages
      // among them) never replace it.
      if (!thread.thread.preview) thread.thread.preview = previewInput(params.input.parts)
      // A Driver's turn.started (or Codex's native echo of the prompt) can be
      // projected while dispatch is still in flight, so the turn may exist already.
      let turn = thread.thread.turns.data.find(
        (candidate) => candidate.turnId === result.turnId
      )
      if (!turn) {
        turn = {
          turnId: result.turnId,
          threadId: params.threadId,
          status: 'accepted',
          itemsView: 'full',
          items: [],
        }
        thread.thread.turns.data.push(turn)
        thread.thread.status = { state: 'active', blockers: [] }
      }
      if (!turn.items.some((item) => item.type === 'userMessage')) {
        const now = new Date().toISOString()
        const userItem: AgentItem = {
          itemId: mutationResourceId('item_user', params.idempotencyKey),
          turnId: result.turnId,
          type: 'userMessage',
          status: 'completed',
          visibility: 'user',
          content: params.input.parts,
          createdAt: now,
          completedAt: now,
        }
        turn.items.unshift(userItem)
        thread.thread.updatedAt = now
        thread.thread.recencyAt = now
        this.#emit(thread, {
          type: 'turn.changed',
          turn,
        })
        this.#emit(thread, {
          type: 'item.changed',
          item: userItem,
        })
      }
      this.#acceptMutation(params.idempotencyKey)
      await this.#persistProjection()
      return success(request.id, 'turn/start', result)
    }
    if (request.method === 'turn/steer') {
      const params = request.params as TurnSteerRequest & {
        idempotencyKey: string
      }
      const mutation = this.#lookupMutation(
        params.idempotencyKey,
        request.method,
        params
      )
      if (mutation.kind === 'conflict') {
        return duplicateConflict(request.id, params.idempotencyKey)
      }
      if (mutation.kind === 'accepted') {
        return successResponse(request.id, mutation.result)
      }
      if (!this.#threads.has(params.threadId)) {
        return failure(
          request.id,
          'resource_not_found',
          'Thread does not exist.'
        )
      }
      const result =
        mutation.kind === 'pending'
          ? mutation.result
          : { accepted: true as const }
      const command: RuntimeCommandIntent =
        mutation.kind === 'pending'
          ? mutation.command
          : {
              commandId: `agent-protocol:${params.idempotencyKey}`,
              command: {
                kind: 'turn.steer',
                sessionId: params.threadId,
                turnId: params.turnId,
                input: params.input,
              },
            }
      if (mutation.kind === 'new') {
        await this.#recordMutation(
          params.idempotencyKey,
          request.method,
          mutation.payloadDigest,
          command,
          result
        )
      }
      const acceptance = await this.#dispatch(command)
      if (!acceptance.accepted) {
        return failure(
          request.id,
          'runtime_unavailable',
          acceptance.error.message
        )
      }
      this.#acceptMutation(params.idempotencyKey)
      await this.#persistProjection()
      return success(request.id, 'turn/steer', result)
    }
    if (request.method === 'turn/interrupt') {
      const params = request.params as {
        threadId: string
        turnId: string
        idempotencyKey: string
      }
      const mutation = this.#lookupMutation(
        params.idempotencyKey,
        request.method,
        params
      )
      if (mutation.kind === 'conflict') {
        return duplicateConflict(request.id, params.idempotencyKey)
      }
      if (mutation.kind === 'accepted') {
        return successResponse(request.id, mutation.result)
      }
      const projection = this.#threads.get(params.threadId)
      if (!projection) {
        return failure(
          request.id,
          'resource_not_found',
          'Thread does not exist.'
        )
      }
      const turn = projection.thread.turns?.data.find(
        (candidate) => candidate.turnId === params.turnId
      )
      if (!turn) {
        return failure(
          request.id,
          'resource_not_found',
          `Turn ${params.turnId} does not exist.`
        )
      }
      if (
        mutation.kind === 'new' &&
        !projection.thread.status.blockers.includes('runtimeRecovery') &&
        ['completed', 'interrupted', 'failed', 'cancelled'].includes(
          turn.status
        )
      ) {
        return failure(
          request.id,
          'invalid_state',
          `Turn ${params.turnId} is already terminal.`
        )
      }
      const result =
        mutation.kind === 'pending'
          ? mutation.result
          : { accepted: true as const }
      const command: RuntimeCommandIntent =
        mutation.kind === 'pending'
          ? mutation.command
          : {
              commandId: `agent-protocol:${params.idempotencyKey}`,
              command: {
                kind: 'turn.interrupt',
                sessionId: params.threadId,
                turnId: params.turnId,
              },
            }
      if (mutation.kind === 'new') {
        await this.#recordMutation(
          params.idempotencyKey,
          request.method,
          mutation.payloadDigest,
          command,
          result
        )
      }
      const acceptance = await this.#dispatch(command)
      if (!acceptance.accepted) {
        return failure(
          request.id,
          'runtime_unavailable',
          acceptance.error.message
        )
      }
      turn.status = 'interrupted'
      turn.completedAt = new Date().toISOString()
      this.#emit(projection, { type: 'turn.changed', turn })
      this.#acceptMutation(params.idempotencyKey)
      await this.#persistProjection()
      return success(request.id, 'turn/interrupt', result)
    }
    if (request.method === 'review/start') {
      const params = request.params as {
        threadId: string
        turnId?: string
        idempotencyKey: string
      }
      const mutation = this.#lookupMutation(
        params.idempotencyKey,
        request.method,
        params
      )
      if (mutation.kind === 'conflict') {
        return duplicateConflict(request.id, params.idempotencyKey)
      }
      if (mutation.kind === 'accepted') {
        return successResponse(request.id, mutation.result)
      }
      const projection = this.#threads.get(params.threadId)
      if (!projection) {
        return failure(
          request.id,
          'resource_not_found',
          'Thread does not exist.'
        )
      }
      const turnId =
        params.turnId ?? latestTurn(projection.thread)?.turnId
      if (!turnId) {
        return failure(
          request.id,
          'invalid_state',
          'Review requires an existing turn.'
        )
      }
      const result =
        mutation.kind === 'pending'
          ? (mutation.result as { reviewId: string; accepted: true })
          : { reviewId: `review_${randomUUID()}`, accepted: true as const }
      const command: RuntimeCommandIntent =
        mutation.kind === 'pending'
          ? mutation.command
          : {
              commandId: `agent-protocol:${params.idempotencyKey}`,
              command: {
                kind: 'review.start',
                sessionId: params.threadId,
                turnId,
                target: { type: 'uncommittedChanges' },
                delivery: 'inline',
              },
            }
      if (mutation.kind === 'new') {
        await this.#recordMutation(
          params.idempotencyKey,
          request.method,
          mutation.payloadDigest,
          command,
          result
        )
      }
      const acceptance = await this.#dispatch(command)
      if (!acceptance.accepted) {
        return failure(
          request.id,
          'runtime_unavailable',
          acceptance.error.message
        )
      }
      this.#acceptMutation(params.idempotencyKey)
      await this.#persistProjection()
      return success(request.id, 'review/start', result)
    }
    if (request.method === 'approval/respond') {
      const params = request.params as {
        threadId: string
        approvalId: string
        choiceId: string
        message?: string
        idempotencyKey: string
      }
      const mutation = this.#lookupMutation(
        params.idempotencyKey,
        request.method,
        params
      )
      if (mutation.kind === 'conflict') {
        return failure(
          request.id,
          'duplicate_conflict',
          `Idempotency key ${params.idempotencyKey} was already used for a different mutation.`
        )
      }
      if (mutation.kind === 'accepted') {
        return successResponse(request.id, mutation.result)
      }
      const projection = this.#threads.get(params.threadId)
      if (!projection) {
        return failure(
          request.id,
          'resource_not_found',
          'Thread does not exist.'
        )
      }
      const pending = findMappedValue(
        projection.approvals,
        (approval) => approval.approvalId === params.approvalId
      )
      if (!pending || pending.value.status !== 'pending') {
        return failure(
          request.id,
          'invalid_state',
          'Approval request is not pending.'
        )
      }
      const choice = pending.value.choices.find(
        (candidate) => candidate.choiceId === params.choiceId
      )
      if (!choice) {
        return failure(
          request.id,
          'invalid_params',
          'Approval choice does not exist.'
        )
      }
      const message = params.message?.trim()
      if (message && choice.decision !== 'deny') {
        return failure(
          request.id,
          'invalid_params',
          'A message can only be sent with a deny choice.'
        )
      }
      // An "always allow <prefix>" choice is Noop's own: store the rule, then
      // answer the driver with its own one-shot allow.
      const ruleRequest = commandRuleFromChoice(choice)
      const driverChoice = ruleRequest
        ? driverAllowOnceChoice(pending.value.choices)
        : choice
      if (ruleRequest) {
        if (!this.#commandApprovalRules || !driverChoice) {
          return failure(
            request.id,
            'invalid_params',
            'Approval rule choice is not available.'
          )
        }
        try {
          this.#commandApprovalRules.add(ruleRequest)
        } catch (error) {
          return failure(
            request.id,
            'invalid_params',
            error instanceof Error ? error.message : String(error)
          )
        }
      }
      const approved = choice.decision === 'allow'
      const command: RuntimeCommandIntent =
        mutation.kind === 'pending'
          ? mutation.command
          : {
        commandId: `agent-protocol:${params.idempotencyKey}`,
        command: {
          kind: 'approval.respond',
          approvalId: pending.key,
          approved,
          response: {
            choiceId: driverChoice!.choiceId,
            decision: driverChoice!.decision,
            scope: driverChoice!.scope,
            interruptsTurn: driverChoice!.interruptsTurn,
            ...(driverChoice!.amendment
              ? { amendment: driverChoice!.amendment }
              : {}),
            ...(message ? { message } : {}),
          },
        },
            }
      if (mutation.kind === 'new') {
        await this.#recordMutation(
          params.idempotencyKey,
          request.method,
          mutation.payloadDigest,
          command,
          { accepted: true }
        )
      }
      const acceptance = await this.#dispatch(command)
      if (!acceptance.accepted) {
        return failure(
          request.id,
          'runtime_unavailable',
          acceptance.error.message
        )
      }
      pending.value.status = 'resolved'
      pending.value.resolvedAt = new Date().toISOString()
      pending.value.resolution = { choiceId: choice.choiceId }
      projection.thread.status = {
        ...projection.thread.status,
        blockers: projection.thread.status.blockers.filter(
          (blocker) => blocker !== 'approval'
        ),
      }
      this.#emit(projection, {
        type: 'approval.changed',
        approval: pending.value,
      })
      this.#emit(projection, {
        type: 'thread.changed',
        thread: projection.thread,
      })
      this.#acceptMutation(params.idempotencyKey)
      await this.#persistProjection()
      return success(request.id, 'approval/respond', { accepted: true })
    }
    if (request.method === 'user-input/respond') {
      const params = request.params as {
        threadId: string
        inputRequestId: string
        answers: Record<string, string[]>
        idempotencyKey: string
      }
      const mutation = this.#lookupMutation(
        params.idempotencyKey,
        request.method,
        params
      )
      if (mutation.kind === 'conflict') {
        return failure(
          request.id,
          'duplicate_conflict',
          `Idempotency key ${params.idempotencyKey} was already used for a different mutation.`
        )
      }
      if (mutation.kind === 'accepted') {
        return successResponse(request.id, mutation.result)
      }
      const projection = this.#threads.get(params.threadId)
      if (!projection) {
        return failure(
          request.id,
          'resource_not_found',
          'Thread does not exist.'
        )
      }
      const pending = findMappedValue(
        projection.userInputRequests,
        (candidate) =>
          candidate.inputRequestId === params.inputRequestId
      )
      if (!pending || pending.value.status !== 'pending') {
        return failure(
          request.id,
          'invalid_state',
          'User input request is not pending.'
        )
      }
      const answerIssue = validateUserInputAnswers(
        pending.value,
        params.answers
      )
      if (answerIssue) {
        return failure(request.id, 'invalid_params', answerIssue)
      }
      const command: RuntimeCommandIntent =
        mutation.kind === 'pending'
          ? mutation.command
          : {
        commandId: `agent-protocol:${params.idempotencyKey}`,
        command: {
          kind: 'userInput.respond',
          inputRequestId: pending.key,
          response: { answers: params.answers },
        },
            }
      if (mutation.kind === 'new') {
        await this.#recordMutation(
          params.idempotencyKey,
          request.method,
          mutation.payloadDigest,
          command,
          { accepted: true }
        )
      }
      const acceptance = await this.#dispatch(command)
      if (!acceptance.accepted) {
        return failure(
          request.id,
          'runtime_unavailable',
          acceptance.error.message
        )
      }
      pending.value.status = 'resolved'
      pending.value.resolvedAt = new Date().toISOString()
      pending.value.answers = params.answers
      projection.thread.status = {
        ...projection.thread.status,
        blockers: projection.thread.status.blockers.filter(
          (blocker) => blocker !== 'userInput'
        ),
      }
      this.#emit(projection, {
        type: 'userInput.changed',
        request: pending.value,
      })
      this.#emit(projection, {
        type: 'thread.changed',
        thread: projection.thread,
      })
      this.#acceptMutation(params.idempotencyKey)
      await this.#persistProjection()
      return success(request.id, 'user-input/respond', { accepted: true })
    }
    if (request.method === 'tool/respond') {
      const params = request.params as {
        threadId: string
        itemId: string
        output: {
          success: boolean
          content: Array<{ type: 'text'; text: string }>
        }
        idempotencyKey: string
      }
      const mutation = this.#lookupMutation(
        params.idempotencyKey,
        request.method,
        params
      )
      if (mutation.kind === 'conflict') {
        return failure(
          request.id,
          'duplicate_conflict',
          `Idempotency key ${params.idempotencyKey} was already used for a different mutation.`
        )
      }
      if (mutation.kind === 'accepted') {
        return successResponse(request.id, mutation.result)
      }
      const projection = this.#threads.get(params.threadId)
      const item = projection
        ? findItem(projection.thread, params.itemId)
        : null
      if (!projection || !item) {
        return failure(
          request.id,
          'resource_not_found',
          'Tool call does not exist.'
        )
      }
      if (
        item.type !== 'toolCall' ||
        item.status !== 'inProgress' ||
        item.toolCallKind !== 'dynamic' ||
        item.tool.namespace !== 'noop' ||
        !item.tool.name.startsWith('browser_')
      ) {
        return failure(
          request.id,
          'invalid_state',
          'Tool call is not a pending Noop browser request.'
        )
      }
      const command: RuntimeCommandIntent =
        mutation.kind === 'pending'
          ? mutation.command
          : {
              commandId: `agent-protocol:${params.idempotencyKey}`,
              command: {
                kind: 'tool.respond',
                sessionId: params.threadId,
                requestId: params.itemId,
                response: params.output,
              },
            }
      if (mutation.kind === 'new') {
        await this.#recordMutation(
          params.idempotencyKey,
          request.method,
          mutation.payloadDigest,
          command,
          { accepted: true }
        )
      }
      const acceptance = await this.#dispatch(command)
      if (!acceptance.accepted) {
        return failure(
          request.id,
          'runtime_unavailable',
          acceptance.error.message
        )
      }
      this.#acceptMutation(params.idempotencyKey)
      await this.#persistProjection()
      return success(request.id, 'tool/respond', { accepted: true })
    }
    if (request.method === 'item/read') {
      await this.#refreshProjection()
      const params = request.params as { threadId: string; itemId: string }
      const projection = this.#threads.get(params.threadId)
      if (!projection) {
        return failure(request.id, 'resource_not_found', 'Thread not found.')
      }
      const item = findItem(projection.thread, params.itemId)
      if (!item) {
        return failure(request.id, 'resource_not_found', 'Item not found.')
      }
      return success(request.id, 'item/read', {
        threadId: params.threadId,
        itemId: item.itemId,
        item: structuredClone(item),
      })
    }
    if (request.method === 'thread/read') {
      await this.#refreshProjection()
      const params = request.params as { threadId: string }
      const thread = this.#threads.get(params.threadId)
      if (!thread) {
        return failure(request.id, 'invalid_request', 'Thread does not exist.')
      }
      return success(request.id, 'thread/read', {
        thread: thread.thread,
      })
    }
    if (request.method === 'thread/list') {
      await this.#refreshProjection()
      return success(request.id, 'thread/list', {
        threads: [...this.#threads.values()].map(({ thread }) => ({
          threadId: thread.threadId,
        })),
      })
    }
    if (request.method === 'models/list') {
      const params = (request.params ?? {}) as ModelsListParams
      if (this.#models) {
        return success(request.id, 'models/list', await this.#models.list(params))
      }
      // No catalog in this host: say so for the asked harness rather than guess.
      return success(request.id, 'models/list', {
        revision: 0,
        entries: params.harness
          ? [{ harness: params.harness, status: 'unsupported', models: [] }]
          : [],
      } satisfies ModelsListResult)
    }
    if (request.method === 'events/subscribe') {
      await this.#refreshProjection()
      const params = request.params as { threadId?: string }
      const projection = params.threadId
        ? this.#threads.get(params.threadId)
        : undefined
      return success(request.id, 'events/subscribe', {
        cursor: projection?.events.at(-1)?.cursor ?? null,
        accepted: true,
      })
    }
    if (request.method === 'events/read') {
      await this.#refreshProjection()
      const params = request.params as {
        threadId: string
        cursor?: string
        metadataOnly?: boolean
      }
      const projection = this.#threads.get(params.threadId)
      if (!projection) {
        return failure(request.id, 'invalid_request', 'Thread does not exist.')
      }
      const after = Number.parseInt(params.cursor ?? '0', 10) || 0
      const events = projection.events.filter(
        (entry) => (Number.parseInt(entry.cursor, 10) || 0) > after && (
          !params.metadataOnly ||
          (entry.event.type !== 'thread.changed' &&
            entry.event.type !== 'turn.changed' &&
            entry.event.type !== 'item.changed')
        )
      )
      return success(request.id, 'events/read', {
        cursor: projection.events.at(-1)?.cursor ?? '0',
        events,
      })
    }
    return failure(
      request.id,
      'method_not_found',
      `${request.method} is not implemented by this App Server.`
    )
  }

  #lookupMutation(
    idempotencyKey: string,
    method: string,
    params: Record<string, unknown>
  ):
    | { kind: 'new'; payloadDigest: string }
    | { kind: 'pending'; command: RuntimeCommandIntent; result: unknown }
    | { kind: 'accepted'; result: unknown }
    | { kind: 'conflict' } {
    const payloadDigest = mutationPayloadDigest(method, params)
    const existing = this.#mutations.get(idempotencyKey)
    if (!existing) return { kind: 'new', payloadDigest }
    if (
      existing.method !== method ||
      existing.payloadDigest !== payloadDigest
    ) {
      return { kind: 'conflict' }
    }
    return existing.status === 'accepted'
      ? { kind: 'accepted', result: existing.result }
      : {
          kind: 'pending',
          command: existing.command,
          result: existing.result,
        }
  }

  async #recordMutation(
    idempotencyKey: string,
    method: string,
    payloadDigest: string,
    command: RuntimeCommandIntent,
    result: unknown
  ) {
    this.#mutations.set(idempotencyKey, {
      idempotencyKey,
      method,
      payloadDigest,
      command,
      status: 'pending',
      result,
    })
    await this.#persistProjection()
  }

  #acceptMutation(idempotencyKey: string) {
    const mutation = this.#mutations.get(idempotencyKey)
    if (!mutation) {
      throw new Error(
        `app_server_mutation_missing: ${idempotencyKey}`
      )
    }
    mutation.status = 'accepted'
  }

  #settleSessionStart(threadId: string, idempotencyKey: string, acceptance: RuntimeAcceptance) {
    // A failed start stays recorded, so later requests on the thread keep
    // answering with its failure instead of reaching a session that never ran.
    if (acceptance.accepted) this.#sessionStarts.delete(threadId)
    // Shutdown already flushed the projection; a start the runtime's shutdown
    // cut short stays pending and is started again on the next thread/start retry.
    if (this.#eventWaitsStopped) return
    const projection = this.#threads.get(threadId)
    if (acceptance.accepted) {
      this.#acceptMutation(idempotencyKey)
    } else if (projection) {
      // Clients may already show the thread, so it stays and says why it cannot run.
      projection.thread.status = { state: 'systemError', blockers: [] }
      this.#emit(projection, { type: 'thread.changed', thread: projection.thread })
      this.#emit(projection, {
        type: 'warning.raised',
        warning: {
          code: 'session_start_failed',
          message: acceptance.error.message,
          severity: 'error',
          recoverable: false,
        },
      })
    }
    this.#persistProjection().catch((error: unknown) => {
      console.error('app_server_projection_save_failed', error)
    })
  }

  async #dispatch(
    intent: RuntimeCommandIntent
  ): Promise<RuntimeAcceptance> {
    try {
      return await this.runtime.dispatch(intent)
    } catch (error) {
      const message =
        error instanceof Error ? error.message : String(error)
      return {
        accepted: false,
        commandId: intent.commandId,
        error: runtimeProtocolError(
          'runtime_unavailable',
          (message.trim() || 'Runtime command failed.').slice(0, 2_048)
        ),
      }
    }
  }

  // One refresh at a time: every caller reads from #runtimeCursor, so two concurrent
  // refreshes would fetch the same batch and apply its deltas twice.
  #refreshProjection(): Promise<void> {
    this.#refreshing ??= this.#runRefreshProjection().finally(() => {
      this.#refreshing = null
    })
    return this.#refreshing
  }

  async #runRefreshProjection() {
    for await (const batch of this.runtime.events({
      value: this.#runtimeCursor,
    })) {
      // Streaming deltas stay in memory, as Codex keeps them out of its rollout: saving the
      // whole projection per delta pegged a core. Any other event (item or turn boundary)
      // schedules a save, and that save carries the text streamed so far.
      let durable = false
      for (const event of batch.events) {
        const thread = this.#threads.get(event.sessionId)
        if (!thread) continue
        if (!isCanonicalPayload(event.payload)) continue
        if (event.payload.type !== 'item.delta') durable = true
        this.#projectRuntimeEvent(thread, event.payload)
      }
      this.#runtimeCursor = batch.cursor.value
      if (durable) this.#scheduleProjectionSave()
    }
  }

  // events/read, events/subscribe and waitForEvents all await this refresh, so awaiting a
  // whole-projection write here (tens of MB, ~30 ms of JSON.stringify alone) stalled the live
  // stream on every item boundary. Boundaries instead trigger one trailing save at most every
  // PROJECTION_SAVE_THROTTLE_MS that snapshots the newest state when it fires. A crash loses at
  // most that window; turns left in progress are marked interrupted on reload by
  // #interruptStaleTurns, and shutdown calls flushProjection.
  #scheduleProjectionSave() {
    if (this.#projectionSaveTimer) return
    this.#projectionSaveTimer = setTimeout(() => {
      this.#projectionSaveTimer = null
      this.#persistProjection().catch((error: unknown) => {
        console.error('app_server_projection_save_failed', error)
      })
    }, PROJECTION_SAVE_THROTTLE_MS)
    this.#projectionSaveTimer.unref?.()
  }

  /**
   * Writes the newest state and waits for it; hosts call it on shutdown. Unconditional, so it
   * also covers a throttled save whose timer already fired and whose write is still in flight.
   */
  async flushProjection(): Promise<void> {
    await this.#refreshProjection()
    await this.#persistProjection()
  }

  async waitForEvents(input: {
    threadId: string
    cursor: string
    signal?: AbortSignal
  }): Promise<void> {
    while (!input.signal?.aborted && !this.#eventWaitsStopped) {
      await this.#refreshProjection()
      const projection = this.#threads.get(input.threadId)
      const after = Number.parseInt(input.cursor, 10) || 0
      const hasEvents =
        projection?.events.some(
          (event) => (Number.parseInt(event.cursor, 10) || 0) > after
        ) ?? false
      if (hasEvents) return
      const version = this.#eventSignalVersion
      const runtimeWait = (this.runtime as EventSignalRuntime).waitForEvents?.(
        { value: this.#runtimeCursor },
        { signal: input.signal }
      )
      await Promise.race([
        runtimeWait ?? new Promise<never>(() => undefined),
        this.#waitForLocalEvent(version, input.signal),
      ])
    }
  }

  // Ends every in-flight waitForEvents. A draining runtime answers its own
  // waitForEvents immediately, so without this the wait loop above spins on
  // microtasks and starves the timers and signals shutdown depends on.
  stopEventWaits() {
    this.#eventWaitsStopped = true
    this.#signalEvents()
  }

  // Mutation paths (turn/start, interrupt, approvals) still await this directly. It writes the
  // newest full state, so a pending throttled save is redundant.
  #persistProjection() {
    if (this.#projectionSaveTimer) {
      clearTimeout(this.#projectionSaveTimer)
      this.#projectionSaveTimer = null
    }
    return (
      this.#projectionStore?.save({
        threads: [...this.#threads.values()].map((projection) => ({
          thread: projection.thread,
          events: projection.events,
          approvals: [...projection.approvals.entries()],
          userInputRequests: [...projection.userInputRequests.entries()],
          ...(projection.workspaceRoot ? { workspaceRoot: projection.workspaceRoot } : {}),
        })),
        mutations: [...this.#mutations.values()],
      }) ?? Promise.resolve()
    )
  }

  /**
   * Answers a command approval that matches a stored "always allow" rule with
   * the driver's own one-shot allow, and records it in the transcript as
   * auto-approved. A failed answer falls back to asking the user.
   */
  #autoApproveByRule(
    projection: ThreadProjection,
    request: Extract<
      CanonicalRuntimeAgentEventPayload,
      { type: 'approval.requested' }
    >['request'],
    workspaceRoot: string | undefined
  ): boolean {
    if (!this.#commandApprovalRules || request.suppressCommandRule) return false
    const command = commandFromApprovalAction(request.action)
    if (!command) return false
    let rule: CommandApprovalRule | null
    try {
      rule = findMatchingCommandRule(
        this.#commandApprovalRules.list(),
        command,
        workspaceRoot
      )
    } catch {
      return false
    }
    const choice = rule ? driverAllowOnceChoice(request.choices) : null
    if (!rule || !choice) return false
    const thread = projection.thread
    const now = new Date().toISOString()
    const approval: AgentApproval = {
      approvalId: `approval_${randomUUID()}`,
      threadId: thread.threadId,
      turnId:
        findItem(thread, request.itemId)?.turnId ??
        latestTurn(thread)?.turnId ??
        'turn:unbound',
      itemId: request.itemId,
      status: 'resolved',
      requestedAt: request.requestedAt,
      resolvedAt: now,
      ...(request.reason ? { reason: request.reason } : {}),
      action: request.action,
      choices: request.choices,
      resolution: { choiceId: choice.choiceId },
      autoApprovedByRule: formatCommandPrefix(rule.prefix),
    }
    projection.approvals.set(request.requestRef, approval)
    this.#emit(projection, { type: 'approval.changed', approval })
    void this.#dispatch({
      commandId: `approval-rule:${approval.approvalId}`,
      command: {
        kind: 'approval.respond',
        approvalId: request.requestRef,
        approved: true,
        response: {
          choiceId: choice.choiceId,
          decision: choice.decision,
          scope: choice.scope,
          interruptsTurn: choice.interruptsTurn,
        },
      },
    }).then((acceptance) => {
      if (acceptance.accepted) return
      approval.status = 'pending'
      delete approval.resolvedAt
      delete approval.resolution
      delete approval.autoApprovedByRule
      thread.status = {
        state: 'active',
        blockers: uniqueBlockers([...thread.status.blockers, 'approval']),
      }
      this.#emit(projection, { type: 'approval.changed', approval })
      this.#emit(projection, { type: 'thread.changed', thread })
    })
    return true
  }

  /** Remembers a JSON-only turn and how its Driver delivers it (the Driver Router makes the same call). */
  #trackStructuredOutputTurn(threadId: string, command: RuntimeCommandIntent) {
    if (command.command.kind !== 'turn.dispatch') return false
    const projection = this.#threads.get(threadId)
    if (!projection) return false
    const options = command.command.options
    const mode = structuredOutputMode(this.#threadDriverId(projection.thread), options)
    if (!mode) return false
    projection.structuredOutputTurns ??= new Map()
    projection.structuredOutputTurns.set(command.command.turnId, {
      mode,
      ...(options?.outputSchema ? { schema: options.outputSchema } : {}),
    })
    return true
  }

  /** The Driver a thread's turns run on: its account's profile in its (or the first) project. */
  #threadDriverId(thread: AgentThread) {
    const project =
      this.#projects.get(thread.projectId) ?? this.#projects.values().next().value
    const profile = project ? accountExecutionProfile(project, thread.accountRef) : undefined
    return profile && !(profile instanceof Error) ? profile.driver.driverId : undefined
  }

  /**
   * Parses and validates a completed JSON-only turn's final agent message into
   * `turn.structuredOutput`. When it is valid JSON the message text becomes
   * the JSON itself (prose and code fences dropped). No repair turn here:
   * retrying is the caller's choice (`noop exec` makes one).
   */
  #settleStructuredOutput(projection: ThreadProjection, turnId: string) {
    const request = projection.structuredOutputTurns?.get(turnId)
    if (!request) return
    projection.structuredOutputTurns!.delete(turnId)
    const turn = projection.thread.turns?.data.find((candidate) => candidate.turnId === turnId)
    if (!turn) return
    const finalMessage = [...turn.items]
      .reverse()
      .find(
        (item): item is Extract<AgentItem, { type: 'agentMessage' }> =>
          item.type === 'agentMessage' && item.phase !== 'commentary'
      )
    const { text, ...result } = evaluateStructuredOutput(finalMessage?.text, request.mode, request.schema)
    turn.structuredOutput = result
    if (finalMessage && text !== undefined && finalMessage.text !== text) {
      finalMessage.text = text
      this.#emit(projection, { type: 'item.changed', item: finalMessage })
    }
  }

  #projectRuntimeEvent(
    projection: ThreadProjection,
    payload: CanonicalRuntimeAgentEventPayload
  ) {
    const thread = projection.thread
    const changes = applyAgentEvent(thread, payload)
    if (changes) {
      if (payload.type === 'turn.completed') {
        this.#settleStructuredOutput(projection, payload.turn.turnId)
      }
      for (const change of changes) this.#emit(projection, change)
      return
    }
    if (payload.type === 'turn.diffUpdated') return
    if (payload.type === 'approval.requested') {
      const workspaceRoot = this.#threadWorkspaceRoot(projection)
      const autoApproved = this.#autoApproveByRule(
        projection,
        payload.request,
        workspaceRoot
      )
      if (autoApproved) return
      const approval: AgentApproval = {
        approvalId: `approval_${randomUUID()}`,
        threadId: thread.threadId,
        turnId:
          findItem(thread, payload.request.itemId)?.turnId ??
          latestTurn(thread)?.turnId ??
          'turn:unbound',
        itemId: payload.request.itemId,
        status: 'pending',
        requestedAt: payload.request.requestedAt,
        ...(payload.request.reason
          ? { reason: payload.request.reason }
          : {}),
        action: payload.request.action,
        choices: [
          ...payload.request.choices,
          ...(this.#commandApprovalRules && driverAllowOnceChoice(payload.request.choices)
            ? commandRuleChoices({
                action: payload.request.action,
                nativeProposal: payload.request.commandPrefixProposal,
                suppress: payload.request.suppressCommandRule,
                workspaceRoot,
              })
            : []),
        ],
        ...(payload.request.autoReview
          ? { autoReview: payload.request.autoReview }
          : {}),
      }
      projection.approvals.set(payload.request.requestRef, approval)
      thread.status = {
        state: 'active',
        blockers: uniqueBlockers([...thread.status.blockers, 'approval']),
      }
      this.#emit(projection, { type: 'approval.changed', approval })
      this.#emit(projection, { type: 'thread.changed', thread })
      return
    }
    if (payload.type === 'approval.resolved') {
      const approval = projection.approvals.get(payload.requestRef)
      if (!approval) return
      approval.status =
        payload.nativeResolution === 'expired' ? 'expired' : 'resolved'
      approval.resolvedAt = new Date().toISOString()
      thread.status = {
        ...thread.status,
        blockers: thread.status.blockers.filter(
          (blocker) => blocker !== 'approval'
        ),
      }
      this.#emit(projection, { type: 'approval.changed', approval })
      this.#emit(projection, { type: 'thread.changed', thread })
      return
    }
    if (payload.type === 'userInput.requested') {
      const request: AgentUserInputRequest = {
        inputRequestId: `input_${randomUUID()}`,
        threadId: thread.threadId,
        turnId:
          findItem(thread, payload.request.itemId)?.turnId ??
          latestTurn(thread)?.turnId ??
          'turn:unbound',
        itemId: payload.request.itemId,
        status: 'pending',
        requestedAt: payload.request.requestedAt,
        ...(payload.request.autoResolutionMs === undefined
          ? {}
          : { autoResolutionMs: payload.request.autoResolutionMs }),
        questions: payload.request.questions,
      }
      projection.userInputRequests.set(payload.request.requestRef, request)
      thread.status = {
        state: 'active',
        blockers: uniqueBlockers([...thread.status.blockers, 'userInput']),
      }
      this.#emit(projection, { type: 'userInput.changed', request })
      this.#emit(projection, { type: 'thread.changed', thread })
      return
    }
    if (payload.type === 'userInput.resolved') {
      const request = projection.userInputRequests.get(payload.requestRef)
      if (!request) return
      request.status = 'resolved'
      request.resolvedAt = new Date().toISOString()
      thread.status = {
        ...thread.status,
        blockers: thread.status.blockers.filter(
          (blocker) => blocker !== 'userInput'
        ),
      }
      this.#emit(projection, { type: 'userInput.changed', request })
      this.#emit(projection, { type: 'thread.changed', thread })
      return
    }
    if (payload.type === 'usage.updated') {
      this.#emit(projection, {
        type: 'usage.updated',
        usage: {
          ...payload.usage,
          ...(projection.actualModelRef
            ? { modelRef: projection.actualModelRef }
            : {}),
        },
      })
      return
    }
    if (
      payload.type === 'warning.raised' ||
      payload.type === 'compatibility.raised'
    ) {
      this.#emit(projection, {
        type: 'warning.raised',
        warning: payload.warning,
      })
      return
    }
    if (payload.type === 'model.rerouted') {
      projection.actualModelRef = payload.toModelRef
      thread.modelRef = payload.toModelRef
      this.#emit(projection, { type: 'thread.changed', thread })
      return
    }
    if (payload.type === 'model.verificationUpdated') {
      this.#emit(projection, {
        type: 'warning.raised',
        warning: {
          code: 'model_verification',
          message: payload.message ?? `Model verification: ${payload.status}.`,
          severity: payload.status === 'failed' ? 'error' : 'info',
          recoverable: payload.status !== 'failed',
        },
      })
      return
    }
    if (payload.type === 'hook.started' || payload.type === 'hook.completed') {
      // Routine hook lifecycle is not something the user must act on; only a
      // failed hook is surfaced.
      if (payload.type !== 'hook.completed' || payload.status !== 'failed') {
        return
      }
      this.#emit(projection, {
        type: 'warning.raised',
        warning: {
          code: payload.type,
          message: payload.error?.message.trim()
            ? `Hook failed: ${payload.error.message.trim()}`
            : 'A hook failed.',
          severity: 'error',
          recoverable: true,
        },
      })
    }
  }

  #emit(
    projection: ThreadProjection,
    event: AgentProtocolEvent['event']
  ) {
    const occurredAt = new Date().toISOString()
    const item =
      event.type === 'item.changed' ? event.item : undefined
    const turn =
      event.type === 'turn.changed' ? event.turn : undefined
    const last = projection.events.at(-1)
    const cursor = String((Number.parseInt(last?.cursor ?? '0', 10) || 0) + 1)
    // item.changed carries the whole item, so a streamed message would otherwise log one
    // full copy per delta (quadratic). The newer snapshot replaces the one right before it;
    // cursors keep increasing, so readers behind it still receive the latest state.
    if (item && last?.event.type === 'item.changed' && last.event.item.itemId === item.itemId) {
      projection.events.pop()
    }
    // Only metadata changes in most thread.changed events. Immutable turn
    // snapshots can be shared by consecutive revisions of the same thread.
    let snapshot: AgentProtocolEvent['event']
    if (event.type === 'thread.changed' && event.thread.turns) {
      const { turns, ...metadata } = event.thread
      const cache = projection.journalTurns ??= new JournalTurnCache()
      snapshot = { type: 'thread.changed', thread: {
        ...JSON.parse(JSON.stringify(metadata)),
        turns: { ...turns, data: turns.data.map((turn) => cache.capture(turn)) },
      } }
    } else {
      snapshot = JSON.parse(JSON.stringify(event)) as AgentProtocolEvent['event']
    }
    projection.events.push({
      schemaVersion: '1',
      eventId: `event_${randomUUID()}`,
      cursor,
      occurredAt,
      threadId: projection.thread.threadId,
      ...(turn ? { turnId: turn.turnId } : {}),
      ...(item ? { turnId: item.turnId, itemId: item.itemId } : {}),
      // A JSON copy, not structuredClone: the journal must hold exactly what the
      // persisted projection reloads. structuredClone keeps own `undefined` keys
      // from Drivers, which then fail result validation on events/read until restart.
      event: snapshot,
    })
    this.#signalEvents()
  }

  #waitForLocalEvent(version: number, signal?: AbortSignal): Promise<void> {
    if (this.#eventSignalVersion !== version || signal?.aborted) {
      return Promise.resolve()
    }
    return new Promise<void>((resolve) => {
      const done = () => {
        cleanup()
        resolve()
      }
      const cleanup = () => {
        this.#eventWaiters.delete(done)
        signal?.removeEventListener('abort', done)
      }
      this.#eventWaiters.add(done)
      signal?.addEventListener('abort', done, { once: true })
      if (this.#eventSignalVersion !== version || signal?.aborted) done()
    })
  }

  #signalEvents() {
    this.#eventSignalVersion += 1
    for (const resolve of this.#eventWaiters) resolve()
  }

  async notification(
    connectionId: string,
    notification: AgentProtocolNotification
  ): Promise<void> {
    const state = this.#state(connectionId)
    if (notification.method !== 'initialized') {
      throw new Error(
        `method_not_found: Unknown Agent Protocol notification ${notification.method}.`
      )
    }
    if (state.phase === 'ready') {
      throw new Error(
        'already_initialized: Connection already received initialized notification.'
      )
    }
    if (state.phase !== 'awaiting_initialized') {
      throw new Error(
        'not_initialized: Connection must initialize before initialized notification.'
      )
    }
    state.phase = 'ready'
  }

  #state(connectionId: string) {
    const state = this.#connections.get(connectionId)
    if (!state) throw new Error(`Connection ${connectionId} is not open.`)
    return state
  }
}

function success(
  id: string | number,
  method: string,
  result: unknown
): AgentProtocolResponse {
  const validation = validateMethodResult(method, result)
  if (!validation.ok) {
    return failure(
      id,
      'runtime_unavailable',
      `Agent Protocol result failed schema validation: ${validation.issues.join('; ')}`
    )
  }
  return successResponse(id, result)
}

function initializeResponse(): InitializeResponse {
  return {
    protocolVersion: PROTOCOL_VERSION,
    server: {
      name: 'noop-app-server',
      version: '0.1.0',
    },
    capabilities: SERVER_CAPABILITIES,
    eventSchemaVersions: [...SERVER_EVENT_SCHEMA_VERSIONS],
    inputPartKinds: [...SERVER_INPUT_PART_KINDS],
    limits: SERVER_LIMITS,
  }
}

function normalizeClientCapabilities(
  input: InitializeParams['capabilities']
): AgentClientCapabilities {
  return {
    methods: input?.methods ?? [],
    eventSchemaVersions: input?.eventSchemaVersions ?? [],
    inputPartKinds: input?.inputPartKinds ?? [],
    notificationMethods: input?.notificationMethods ?? null,
    experimentalCapabilities: input?.experimentalCapabilities ?? [],
  }
}

function failure(
  id: string | number,
  code: AgentProtocolErrorCode,
  message: string
): AgentProtocolResponse {
  return {
    jsonrpc: '2.0',
    id,
    error: agentProtocolError(code, message),
  }
}

function duplicateConflict(id: string | number, idempotencyKey: string) {
  return failure(
    id,
    'duplicate_conflict',
    `Idempotency key ${idempotencyKey} was already used for a different mutation.`
  )
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isCanonicalPayload(
  value: unknown
): value is CanonicalRuntimeAgentEventPayload {
  return isRecord(value) && typeof value.type === 'string'
}

/**
 * Whether the thread's driver folds a `turn/steer` into the running turn (its
 * `steer` capability). Mirrors the driver choice in accountExecutionProfile:
 * Codex (no prefix), Claude and Pi steer; ACP-backed agents do not.
 */
function threadCanSteer(accountRef: string | undefined): boolean {
  if (!accountRef) return true
  if (accountRef.startsWith('claude:')) return true
  if (accountRef === 'agent:pi' || accountRef.startsWith('pi:')) return true
  if (
    accountRef.startsWith('agent:') ||
    accountRef.startsWith('copilot:') ||
    accountRef.startsWith('hermes:') ||
    accountRef === 'opencode:copilot'
  ) {
    return false
  }
  return true
}

function createThread(
  threadId: string,
  projectId: string,
  accountRef?: string
): AgentThread {
  const now = new Date().toISOString()
  return {
    threadId,
    projectId,
    ...(accountRef ? { accountRef } : {}),
    preview: '',
    lifecycle: 'active',
    status: { state: 'notLoaded', blockers: [] },
    createdAt: now,
    updatedAt: now,
    recencyAt: now,
    capabilities: {
      acceptsDirectInput: true,
      canFork: true,
      canInterrupt: true,
      canSteer: threadCanSteer(accountRef),
      canReview: true,
    },
    turns: { data: [] },
  }
}

/** `value` with `modelRef` set, or without one when `modelRef` is empty. */
function withModelRef<T extends { modelRef?: string }>(value: T, modelRef: string | undefined): T {
  const { modelRef: _previous, ...rest } = value
  return (modelRef ? { ...rest, modelRef } : rest) as T
}

function testModelCapIsLuna() {
  return process.env.NOOP_TEST_MODEL_CAP?.trim().toLowerCase() === 'luna'
}

/**
 * The one place the `NOOP_TEST_MODEL_CAP=luna` test cap is enforced: every
 * thread/start and turn/start model passes here (after a turn is given its
 * thread's model), whichever client sent it. Without the cap, `modelRef` is
 * returned unchanged. Under it, Codex runs on Luna unless a cheaper model was
 * asked for; Claude never runs an opus/fable-class model (haiku instead, also
 * when none was asked for, so the CLI default is never used); other agents
 * drop an above-Luna model and use their Driver's configured default, which
 * Desktop already picks from the Luna-capped CLI list.
 */
function testCappedModelRef(driverId: string | undefined, modelRef: string | undefined) {
  if (!testModelCapIsLuna()) return modelRef
  const lower = modelRef?.toLowerCase() ?? ''
  const isExpensive =
    lower.includes('astra') ||
    lower.includes('-sol') ||
    lower.includes('/sol') ||
    lower.includes('-terra') ||
    lower.includes('/terra') ||
    lower.includes('opus') ||
    lower.includes('fable')
  if (driverId === 'codex') {
    return !modelRef || isExpensive ? 'codex/openai/gpt-6-luna' : modelRef
  }
  if (driverId === 'claude') {
    return !modelRef || isExpensive ? 'claude/anthropic/haiku' : modelRef
  }
  return modelRef && isLunaOrBelowAgentModel(modelRef) ? modelRef : undefined
}

function accountExecutionProfile(
  project: AppServerProject,
  accountRef?: string
): ExecutionProfile | Error {
  if (accountRef?.startsWith('claude:')) {
    const claudeAccountId = accountRef.slice('claude:'.length)
    return {
      ...project.executionProfile,
      driver: {
        driverId: 'claude',
        requiredContractVersion: project.executionProfile.driver.requiredContractVersion,
        configRef: `claude-account:${claudeAccountId}`,
      },
      credentialRefs: [],
    }
  }

  if (accountRef?.startsWith('copilot:')) {
    const copilotAccountId = accountRef.slice('copilot:'.length)
    return {
      ...project.executionProfile,
      driver: {
        driverId: 'copilot',
        requiredContractVersion: project.executionProfile.driver.requiredContractVersion,
        configRef: `copilot-account:${copilotAccountId}`,
      },
      credentialRefs: [],
    }
  }

  if (accountRef === 'opencode:copilot' || accountRef === 'agent:opencode') {
    return {
      ...project.executionProfile,
      driver: {
        driverId: 'opencode',
        requiredContractVersion: project.executionProfile.driver.requiredContractVersion,
      },
      credentialRefs: ['model:github-copilot'],
    }
  }

  if (accountRef === 'agent:pi' || accountRef?.startsWith('pi:')) {
    return {
      ...project.executionProfile,
      driver: {
        driverId: 'pi',
        requiredContractVersion: project.executionProfile.driver.requiredContractVersion,
      },
      credentialRefs: [],
    }
  }

  if (accountRef === 'agent:hermes' || accountRef?.startsWith('hermes:')) {
    return {
      ...project.executionProfile,
      driver: {
        driverId: 'hermes',
        requiredContractVersion: project.executionProfile.driver.requiredContractVersion,
      },
      credentialRefs: [],
    }
  }

  if (accountRef?.startsWith('agent:')) {
    const targetDriverId = accountRef.slice('agent:'.length).trim()
    if (!targetDriverId) {
      return new Error('Target agent driver id is empty.')
    }
    return {
      ...project.executionProfile,
      driver: {
        driverId: targetDriverId,
        requiredContractVersion: project.executionProfile.driver.requiredContractVersion,
      },
      credentialRefs: [],
    }
  }

  const accountRefs = project.accountRefs ?? []
  if (accountRefs.length === 0) {
    if (accountRef) {
      return new Error(`Codex account ${accountRef} is not available.`)
    }
    return project.executionProfile
  }
  if (!accountRef) {
    return new Error('A Codex account is required for this project.')
  }
  if (!accountRefs.includes(accountRef)) {
    return new Error(`Codex account ${accountRef} is not available.`)
  }
  return {
    ...project.executionProfile,
    driver: {
      ...project.executionProfile.driver,
      driverId: 'codex',
      configRef: `codex-account:${accountRef}`,
    },
  }
}

function findMappedValue<T>(
  values: Map<string, T>,
  predicate: (value: T) => boolean
): { key: string; value: T } | undefined {
  for (const [key, value] of values) {
    if (predicate(value)) return { key, value }
  }
  return undefined
}

function mutationPayloadDigest(
  method: string,
  params: Record<string, unknown>
) {
  const semanticParams = { ...params }
  delete semanticParams.idempotencyKey
  return createHash('sha256')
    .update(stableJson({ method, params: semanticParams }))
    .digest('hex')
}

function mutationResourceId(prefix: string, idempotencyKey: string) {
  return `${prefix}_${createHash('sha256')
    .update(idempotencyKey)
    .digest('hex')
    .slice(0, 24)}`
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableJson(item)).join(',')}]`
  }
  if (isRecord(value)) {
    return `{${Object.keys(value)
      .sort()
      .map(
        (key) =>
          `${JSON.stringify(key)}:${stableJson(value[key])}`
      )
      .join(',')}}`
  }
  return JSON.stringify(value)
}

function validateUserInputAnswers(
  request: AgentUserInputRequest,
  answers: Record<string, string[]>
) {
  const questions = new Map(
    request.questions.map((question) => [question.questionId, question])
  )
  for (const questionId of Object.keys(answers)) {
    if (!questions.has(questionId)) {
      return `Unknown user-input question ${questionId}.`
    }
  }
  for (const question of request.questions) {
    const selections = answers[question.questionId] ?? []
    if (selections.length < question.minSelections) {
      return `Question ${question.questionId} requires at least ${question.minSelections} answer(s).`
    }
    if (selections.length > question.maxSelections) {
      return `Question ${question.questionId} accepts at most ${question.maxSelections} answer(s).`
    }
    if (!question.allowOther && question.options) {
      const optionIds = new Set(
        question.options.map((option) => option.optionId)
      )
      const unknown = selections.find((selection) => !optionIds.has(selection))
      if (unknown) {
        return `Question ${question.questionId} does not allow answer ${unknown}.`
      }
    }
  }
  return undefined
}

function uniqueBlockers(
  blockers: AgentThread['status']['blockers']
): AgentThread['status']['blockers'] {
  return [...new Set(blockers)]
}

function ensureAgentMessage(
  turn: AgentTurn,
  itemId: string
): Extract<AgentItem, { type: 'agentMessage' }> {
  let item = turn.items.find(
    (candidate): candidate is Extract<AgentItem, { type: 'agentMessage' }> =>
      candidate.itemId === itemId && candidate.type === 'agentMessage'
  )
  if (!item) {
    item = {
      itemId,
      turnId: turn.turnId,
      type: 'agentMessage',
      status: 'pending',
      visibility: 'user',
      text: '',
    }
    turn.items.push(item)
  }
  return item
}

function ensureReasoning(
  turn: AgentTurn,
  itemId: string
): Extract<AgentItem, { type: 'reasoning' }> {
  let item = turn.items.find(
    (candidate): candidate is Extract<AgentItem, { type: 'reasoning' }> =>
      candidate.itemId === itemId && candidate.type === 'reasoning'
  )
  if (!item) {
    item = {
      itemId,
      turnId: turn.turnId,
      type: 'reasoning',
      status: 'pending',
      visibility: 'developer',
      summary: [],
      content: [],
    }
    turn.items.push(item)
  }
  return item
}

function normalizeMessagePhase(
  phase: string | null
): 'commentary' | 'final' | 'unknown' {
  return phase === 'commentary' || phase === 'final' ? phase : 'unknown'
}

function normalizeTerminalTurnStatus(
  status: string | null
): AgentTurn['status'] {
  if (status === 'interrupted') return 'interrupted'
  if (status === 'cancelled') return 'cancelled'
  if (status === 'failed') return 'failed'
  return 'completed'
}

function normalizeChangeKind(
  kind: string | null
): 'add' | 'update' | 'delete' | 'move' | 'unknown' {
  if (
    kind === 'add' ||
    kind === 'update' ||
    kind === 'delete' ||
    kind === 'move'
  ) {
    return kind
  }
  return 'unknown'
}

/** Whether `next` is a newer snapshot of the same item as `event`, making `event` redundant. */
function supersedesItemSnapshot(
  event: AgentProtocolEvent,
  next: AgentProtocolEvent | undefined
) {
  return (
    event.event.type === 'item.changed' &&
    next?.event.type === 'item.changed' &&
    next.event.item.itemId === event.event.item.itemId
  )
}

function latestUsageModelRef(events: AgentProtocolEvent[]) {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index]?.event
    if (event?.type === 'usage.updated' && event.usage.modelRef) {
      return event.usage.modelRef
    }
  }
  return undefined
}

function normalizeUsage(input: {
  totalTokens: number
  inputTokens: number
  cachedInputTokens: number
  outputTokens: number
  reasoningOutputTokens: number
}): AgentUsageSnapshot {
  const tokens = { ...input, cacheWriteInputTokens: 0 }
  return { total: tokens, last: tokens }
}

function previewInput(parts: TurnStartRequest['input']['parts']) {
  return (
    parts.find(
      (part): part is Extract<(typeof parts)[number], { type: 'text' }> =>
        part.type === 'text'
    )?.text.slice(0, 160) ?? ''
  )
}
