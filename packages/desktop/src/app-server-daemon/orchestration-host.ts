import { randomUUID } from 'node:crypto'
import path from 'node:path'
import type { AgentProtocolEvent } from '@noop-build/agent-runtime-contracts' with { 'resolution-mode': 'import' }
import type { DesktopBotService } from '../core/bots'
import type { readClaudeLimits } from '../core/claude-usage'
import { storedWorkerWorktrees } from '../core/desktop-appearance'
import type { NoopHome } from '../core/noop-home'
import {
  DesktopOrchestrationCoordinator,
  agentIdOfAccountRef,
  harnessAccountRef,
  type HarnessAccountDefaults,
  type OrchestrationActionHooks,
} from '../core/orchestration-coordinator'
import { createAgentProtocolReviewHost, resolveReviewCwd, runReview, type ReviewTarget } from '../core/review'
import type { SidebarState, SidebarStore } from '../core/sidebar-store'
import { DesktopThreadRecapService } from '../core/thread-recap-service'
import type { AppServerDaemonNotification, AppServerDaemonNotifications, HostContext } from './protocol'
import type { ScheduledMessages } from './schedules'
import { watchWithRetry, type EventWatchInput } from './watch-retry'

/** One Agent Protocol call on the daemon's own connection to the runtime; protocol errors throw. */
export type InternalAgentCall = (method: string, params: Record<string, unknown>) => Promise<Record<string, unknown>>

/** Streams a thread's events until `signal` aborts or the runtime restarts; a failed stream rejects. */
export type InternalEventWatch = (input: EventWatchInput) => Promise<void>

const ACTIVE_TURN_STATUSES = ['accepted', 'queued', 'inProgress']
const TERMINAL_TURN_STATUSES = ['completed', 'failed', 'interrupted', 'cancelled'] as const
/** Turn error codes the drivers set when the account hit its usage or rate limit (Codex, Claude). */
const LIMIT_ERROR_CODES = ['codex_usage_limit', 'codex_rate_limit', 'claude_usage_limit']
/** How long a member's approval may sit unanswered before its leader is told. */
const APPROVAL_WAIT_MS = 30_000

/**
 * Bot teams, thread recaps and reviews, run by the daemon so a team works the
 * same with or without Desktop: the orchestration coordinator with its
 * noop-orch bridge, the event watchers that report turn stops to it, and
 * the hooks it acts through, all on the daemon's own runtime connection.
 */
export class OrchestrationHost {
  readonly coordinator: DesktopOrchestrationCoordinator
  readonly recaps: DesktopThreadRecapService
  readonly #deps: OrchestrationHostDeps
  /** Threads whose turn stops reach the coordinator; aborted when the runtime restarts. */
  readonly #watchers = new Map<string, AbortController>()

  constructor(deps: OrchestrationHostDeps) {
    this.#deps = deps
    const { home } = deps
    this.coordinator = new DesktopOrchestrationCoordinator({
      stateDirectory: deps.stateDirectory,
      cursorStrictGuard: deps.cursorStrictGuard,
      onChange: (snapshot) => deps.broadcast('orchestration/changed', snapshot),
      ...(deps.userInputGraceMs !== undefined ? { userInputGraceMs: deps.userInputGraceMs } : {}),
    })
    this.coordinator.setBots(deps.bots)
    this.coordinator.setHooks(this.#hooks())
    this.recaps = new DesktopThreadRecapService({
      stateDirectory: deps.stateDirectory,
      openCodeHome: home.runtime.localDesktop.openCodeHome,
      claudeDriversRoot: path.join(home.runtime.localDesktop.root, 'drivers', 'claude'),
      getProductBffUrl: () => deps.context()?.host.productBffUrl ?? null,
      onChange: (snapshot) => deps.broadcast('thread-recap/changed', snapshot),
    })
  }

  async initialize() {
    await this.coordinator.initialize()
    await this.recaps.initialize()
  }

  bridgeConfig() {
    return this.coordinator.bridgeConfig()
  }

  /** After the runtime (re)started: re-watch every live party's thread and deliver waiting messages. */
  resume() {
    void this.coordinator.resume().catch((error) => console.error('[orchestration] resume failed', error))
  }

  /** The runtime is going away: its event streams end with it. */
  stopWatchers() {
    for (const controller of this.#watchers.values()) controller.abort()
    this.#watchers.clear()
  }

  async dispose() {
    this.stopWatchers()
    this.recaps.dispose()
    await this.coordinator.dispose()
  }

  async runReview(input: {
    harness: string
    accountRef?: string
    modelRef?: string
    target: ReviewTarget
    projectId: string
    projectRoot: string
  }) {
    // The project root, or the single git repo nested under it.
    const repo = await resolveReviewCwd({ projectRoot: input.projectRoot })
    return await runReview(
      {
        harness: input.harness,
        ...(input.accountRef ? { accountRef: input.accountRef } : {}),
        ...(input.modelRef ? { modelRef: input.modelRef } : {}),
        target: input.target,
        cwd: repo.cwd,
      },
      this.#reviewHost(input.projectId)
    )
  }

  #reviewHost(projectId: string) {
    return createAgentProtocolReviewHost({
      call: this.#deps.agentCall,
      projectIdForCwd: () => projectId,
      accountRefForHarness: (harness, accountRef) => accountRef ?? harnessAccountRef(harness, this.#accountDefaults()),
    })
  }

  #host(): HostContext | null {
    return this.#deps.context()?.host ?? null
  }

  #accountDefaults(): HarnessAccountDefaults {
    const context = this.#deps.context()
    return {
      primaryDriverId: context?.primaryDriverId ?? null,
      codexDefaultAccountRef: context?.host.codexDefaultAccountRef ?? null,
      claudeDefaultAccountRef: context?.host.claudeDefaultAccountRef ?? null,
    }
  }

  /** A turn on the thread's model: App Server fills it from the thread (set at thread/start). */
  async #startTurn(input: { threadId: string; text: string; idempotencyKey: string }) {
    await this.#deps.agentCall('turn/start', {
      threadId: input.threadId,
      input: { schemaVersion: '1', parts: [{ type: 'text', text: input.text }] },
      idempotencyKey: input.idempotencyKey,
    })
  }

  async #readThread(threadId: string): Promise<Record<string, unknown>> {
    const result = await this.#deps.agentCall('thread/read', { threadId })
    if (!isRecord(result.thread)) throw new Error(`thread/read failed for ${threadId}.`)
    return result.thread
  }

  #hooks(): OrchestrationActionHooks {
    const deps = this.#deps
    return {
      schedules: deps.schedules,
      claudeLimits: deps.claudeLimits,
      vault: deps.vault,
      launchWorkerSession: async ({ projectId, cwd, accountRef, modelRef, prompt, idempotencyKey, watch, instructions, harnessConfig, aiMemoryEnv }) => {
        // Only Codex dispatches come without an accountRef; the runtime refuses a Codex thread without one.
        const resolvedAccountRef = accountRef ?? this.#host()?.codexDefaultAccountRef ?? null
        const started = await deps.agentCall(
          'thread/start',
          workerThreadStartParams({ projectId, cwd, accountRef: resolvedAccountRef, modelRef, instructions, harnessConfig, aiMemoryEnv, idempotencyKey })
        )
        if (typeof started.threadId !== 'string') throw new Error('Failed to start member thread.')
        const threadId = started.threadId
        // Watch before the first turn starts so its stop is never missed.
        if (watch) await this.#watch(threadId)
        if (prompt && prompt.trim()) {
          await this.#startTurn({ threadId, text: prompt, idempotencyKey: `${idempotencyKey}-turn` })
        }
        return { threadId }
      },
      sendToThread: async ({ threadId, text }) => {
        await this.#startTurn({ threadId, text, idempotencyKey: `orch-followup-${randomUUID()}` })
      },
      steerThread: async ({ threadId, text }) => {
        const thread = await this.#readThread(threadId)
        const active = turnsOf(thread).find(
          (turn) => typeof turn.turnId === 'string' && ACTIVE_TURN_STATUSES.includes(String(turn.status))
        )
        if (!active) throw new Error('The chat has no running turn to steer.')
        await deps.agentCall('turn/steer', {
          threadId,
          turnId: active.turnId,
          input: { schemaVersion: '1', parts: [{ type: 'text', text }] },
          idempotencyKey: `orch-steer-${randomUUID()}`,
        })
      },
      watchThread: (threadId) => this.#watch(threadId),
      readThread: async (threadId) => this.#guardThread(threadId, await this.#readThread(threadId)),
      interruptThread: async (threadId) => {
        const thread = await this.#readThread(threadId)
        const active = turnsOf(thread).find(
          (turn) => typeof turn.turnId === 'string' && ACTIVE_TURN_STATUSES.includes(String(turn.status))
        )
        if (!active) return
        await deps.agentCall('turn/interrupt', {
          threadId,
          turnId: active.turnId,
          idempotencyKey: `orch-int-${randomUUID()}`,
        })
      },
      // A team party's title goes into the user's title overrides, which auto titles never replace; an existing one wins.
      pinThreadTitle: async ({ threadId, title }) => {
        const current = await deps.sidebar.get()
        if (current.threadTitles[threadId] !== undefined) return
        deps.sidebarChanged(await deps.sidebar.update({ threadTitles: { ...current.threadTitles, [threadId]: title } }))
      },
      availableAgentIds: () => this.#host()?.availableAgentIds ?? [],
      // Codex members use the user's default Codex account; other agents their local-CLI lane.
      defaultAccountRef: (agentId) => (agentId === 'codex' ? (this.#host()?.codexDefaultAccountRef ?? null) : null),
      claudeModels: (accountRef) => this.#host()?.claudeModels[accountRef] ?? [],
      cliModels: (agentId) => this.#host()?.cliModels[agentId] ?? [],
      defaultModelRef: (agentId) => this.#host()?.defaultModelRefs[agentId] ?? null,
      ensureBotProject: async (botId) => (await deps.botProject(botId)).projectId,
      workerWorktrees: () => storedWorkerWorktrees(deps.home.config.root),
      worktreesRoot: () => path.join(deps.home.root, 'worktrees'),
      runReview: async ({ projectId, harness, accountRef, modelRef, target, cwd, callerCwd, workFolder }) => {
        const projectRoot = await reviewProjectRoot({ projectId, workFolder: workFolder ?? null, projectRoot: deps.projectRoot })
        if (!projectRoot) throw new Error(`Project ${projectId} is not open.`)
        // review --cwd / the caller's cwd / a nested repo: git must run in the repo under review.
        const repo = await resolveReviewCwd({ projectRoot, explicitCwd: cwd, callerCwd }).catch((error: unknown) => {
          // The CLI can name the repo itself; the desktop dialog cannot.
          if (!cwd && error instanceof Error) error.message += ' Pass --cwd <repo dir>.'
          throw error
        })
        const outcome = await runReview(
          {
            harness,
            ...(accountRef ? { accountRef } : {}),
            ...(modelRef ? { modelRef } : {}),
            target,
            cwd: repo.cwd,
          },
          this.#reviewHost(projectId)
        )
        return { ...outcome, cwd: repo.cwd, cwdSource: repo.source }
      },
    }
  }

  /** What the coordinator and its main-agent guard read from a thread. */
  #guardThread(threadId: string, thread: Record<string, unknown>) {
    const turns = turnsOf(thread)
    const lastTurn = turns.at(-1)
    const lastAssistantText = Array.isArray(lastTurn?.items)
      ? lastTurn.items
          .filter((item): item is { type: 'agentMessage'; text: string } =>
            isRecord(item) && item.type === 'agentMessage' && typeof item.text === 'string'
          )
          .map((item) => item.text)
          .join('\n\n')
      : ''
    // noop-orch main-agent guard: the harness, its durable native session, and the active turn's in-flight commands.
    const activeTurn = turns.find((turn) => ACTIVE_TURN_STATUSES.includes(String(turn.status)))
    const binding = this.recaps.nativeSessionBinding(threadId)
    const driverId = binding?.driverId || agentIdOfAccountRef(typeof thread.accountRef === 'string' ? thread.accountRef : '')
    const inFlightCommands = Array.isArray(activeTurn?.items)
      ? activeTurn.items
          .filter(isRecord)
          .filter((item) => item.status === 'inProgress' && typeof item.itemId === 'string')
          .flatMap((item) => {
            if (item.type === 'commandExecution' && typeof item.command === 'string') {
              return [{ itemId: String(item.itemId), command: item.command }]
            }
            // OpenCode reports its bash tool as a toolCall named `bash` with the command in its arguments.
            if (
              driverId === 'opencode' &&
              item.type === 'toolCall' &&
              isRecord(item.tool) &&
              item.tool.name === 'bash' &&
              isRecord(item.arguments) &&
              typeof item.arguments.command === 'string'
            ) {
              return [{ itemId: String(item.itemId), command: item.arguments.command }]
            }
            return []
          })
      : []
    return {
      projectId: typeof thread.projectId === 'string' ? thread.projectId : '',
      busy: activeTurn !== undefined,
      driverId,
      nativeSessionId: binding?.nativeSessionId ?? null,
      activeTurnId: activeTurn && typeof activeTurn.turnId === 'string' ? activeTurn.turnId : null,
      userSaid: (value: string) => turns.some(turn => Array.isArray(turn.items) && turn.items.some(item =>
        isRecord(item) && item.type === 'userMessage' && item.visibility === 'user' && Array.isArray(item.content) &&
        item.content.some(part => isRecord(part) && part.type === 'text' && typeof part.text === 'string' && part.text.includes(value))
      )),
      inFlightCommands,
      lastAssistantText,
      title: typeof thread.title === 'string' ? thread.title : null,
      preview: typeof thread.preview === 'string' ? thread.preview : null,
      // Members on the leader's agent inherit its model; thread.modelRef follows the latest turn/start.
      accountRef: typeof thread.accountRef === 'string' ? thread.accountRef : null,
      modelRef:
        typeof thread.modelRef === 'string'
          ? thread.modelRef
          : isRecord(thread.settings) && typeof thread.settings.modelRef === 'string'
            ? thread.settings.modelRef
            : null,
    }
  }

  /** Reports the thread's turn starts and stops (and approvals nobody answers) to the coordinator, from its latest event on. */
  async #watch(threadId: string) {
    if (this.#watchers.has(threadId)) return
    const controller = new AbortController()
    this.#watchers.set(threadId, controller)
    try {
      // Start after the thread's latest event so old turns are not replayed as new stops.
      const subscribed = await this.#deps.agentCall('events/subscribe', { threadId })
      const cursor = typeof subscribed.cursor === 'string' ? subscribed.cursor : undefined
      const settledTurnIds = new Set<string>()
      const approvalTimers = new Map<string, ReturnType<typeof setTimeout>>()
      controller.signal.addEventListener('abort', () => {
        for (const timer of approvalTimers.values()) clearTimeout(timer)
      })
      const onEvents = ({ events }: { events: AgentProtocolEvent[] }) => {
        for (const entry of events as unknown[]) {
          if (!isRecord(entry) || !isRecord(entry.event)) continue
          const event = entry.event
          if (event.type === 'approval.changed' && isRecord(event.approval)) {
            const { approvalId, status } = event.approval
            if (typeof approvalId !== 'string') continue
            if (status !== 'pending') {
              clearTimeout(approvalTimers.get(approvalId))
              approvalTimers.delete(approvalId)
            } else if (!approvalTimers.has(approvalId)) {
              const action = isRecord(event.approval.action) ? event.approval.action : {}
              const args = isRecord(action.arguments) ? action.arguments : {}
              const description = typeof args.command === 'string' ? args.command : JSON.stringify(args)
              // Only approvals nobody answered in time, so a user approving in the member's chat does not wake the leader.
              approvalTimers.set(
                approvalId,
                setTimeout(() => {
                  void this.coordinator
                    .handleApprovalWaiting({ threadId, action: description })
                    .catch((error) => console.error('[orchestration] approval wait report failed', threadId, error))
                }, APPROVAL_WAIT_MS)
              )
            }
            continue
          }
          if (event.type !== 'turn.changed' || !isRecord(event.turn)) continue
          const { turnId, status } = event.turn
          if (typeof turnId !== 'string' || settledTurnIds.has(turnId)) continue
          if (ACTIVE_TURN_STATUSES.includes(String(status))) {
            this.coordinator.handleTurnStarted({ threadId })
            continue
          }
          const terminal = TERMINAL_TURN_STATUSES.find((s) => s === status)
          if (!terminal) continue
          settledTurnIds.add(turnId)
          const error = isRecord(event.turn.error) ? event.turn.error : null
          const limit =
            terminal === 'failed' && error && LIMIT_ERROR_CODES.includes(String(error.code))
              ? { resetsAt: typeof error.resetsAt === 'string' ? error.resetsAt : null }
              : null
          void this.coordinator
            .handleTurnSettled({ threadId, status: terminal, limit })
            .catch((error) => console.error('[orchestration] turn stop handling failed', threadId, error))
        }
      }
      // A turn already running when the watch begins sends no turn start after the cursor.
      if (turnsOf(await this.#readThread(threadId)).some((turn) => ACTIVE_TURN_STATUSES.includes(String(turn.status)))) {
        this.coordinator.handleTurnStarted({ threadId })
      }
      // A failed watch resumes from its last cursor in the same closure, so settledTurnIds and
      // approvalTimers carry over and a turn stop is not reported twice.
      void watchWithRetry(this.#deps.watchEvents, {
        threadId,
        ...(cursor ? { cursor } : {}),
        signal: controller.signal,
        onEvents,
      })
        .catch((error) => {
          if (!controller.signal.aborted) console.error('[orchestration] thread watcher failed', threadId, error)
        })
        .finally(() => {
          if (this.#watchers.get(threadId) === controller) this.#watchers.delete(threadId)
        })
    } catch (error) {
      this.#watchers.delete(threadId)
      throw error
    }
  }
}

export type OrchestrationHostDeps = {
  home: NoopHome
  stateDirectory: string
  bots: DesktopBotService
  schedules: ScheduledMessages
  claudeLimits: () => ReturnType<typeof readClaudeLimits>
  vault?: OrchestrationActionHooks['vault']
  sidebar: SidebarStore
  /** Tells every client about a sidebar change the coordinator made (a pinned title). */
  sidebarChanged(state: SidebarState): void
  broadcast<N extends AppServerDaemonNotification>(method: N, params: AppServerDaemonNotifications[N]): void
  agentCall: InternalAgentCall
  watchEvents: InternalEventWatch
  /** The running runtime's host context and primary driver; null until configured. */
  context(): { host: HostContext; primaryDriverId: string } | null
  botProject(botId: string): Promise<{ projectId: string; root: string }>
  projectRoot(projectId: string): Promise<string | null>
  cursorStrictGuard: boolean
  /** Tests pass 0 (see the coordinator's userInputGraceMs). */
  userInputGraceMs?: number
}

/**
 * thread/start for a team member's chat. It belongs to `projectId` (its bot's
 * project) and, recruited with `--repo`, runs in its work folder: both are
 * sent, so the thread's projectId never becomes the folder's `cwd:` ref.
 */
export function workerThreadStartParams(input: {
  projectId: string
  cwd?: string | null
  accountRef?: string | null
  modelRef?: string | null
  instructions?: string | null
  aiMemoryEnv?: unknown
  harnessConfig?: unknown
  idempotencyKey: string
}): Record<string, unknown> {
  return {
    projectId: input.projectId,
    ...(input.cwd ? { cwd: input.cwd } : {}),
    ...(input.accountRef ? { accountRef: input.accountRef } : {}),
    ...(input.modelRef ? { modelRef: input.modelRef } : {}),
    // A recruited bot's digest, delivered through the harness's instruction channel.
    ...(input.instructions ? { instructions: input.instructions } : {}),
    // The bot's ai-memory env, so its harness process records into the bot's memory.
    ...(input.harnessConfig ? { harnessConfig: input.harnessConfig } : {}),
    ...(input.aiMemoryEnv ? { aiMemoryEnv: input.aiMemoryEnv } : {}),
    idempotencyKey: `${input.idempotencyKey}-thread`,
  }
}

/** The folder `noop-orch review` roots in: where the caller runs (a member's work folder), else its project's folder. */
export async function reviewProjectRoot(input: {
  projectId: string
  workFolder: string | null
  projectRoot: (projectId: string) => Promise<string | null>
}): Promise<string | null> {
  return input.workFolder ?? (await input.projectRoot(input.projectId))
}

function turnsOf(thread: Record<string, unknown>): Array<Record<string, unknown>> {
  return isRecord(thread.turns) && Array.isArray(thread.turns.data) ? thread.turns.data.filter(isRecord) : []
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
