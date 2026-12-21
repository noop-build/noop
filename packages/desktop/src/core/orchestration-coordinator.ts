import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { randomBytes, randomUUID } from 'node:crypto'
import { chmod, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type {
  AiMemoryEnv,
  CanvasLineageRecord,
  CanvasLineageRelation,
  OrchestrationSnapshot,
  OpenVaultTurn,
  Team,
  TeamMessage,
  TeamMessageKind,
  TeamParty,
  TeamPartyStatus,
} from '@noop-build/agent-runtime-contracts' with { 'resolution-mode': 'import' }
import { desktopLocalAgentCatalogEntry, isDesktopLocalAgentId, type DesktopLocalAgentId } from '../shared/local-agents'
import { isDailyTime, type MessageDraft, type ScheduledMessage } from '../shared/schedules'
import { CONTACT_FIELDS, VAULT_KINDS, type VaultHandler } from '../shared/vault'
import type { readClaudeLimits } from './claude-usage'
import {
  CLI_LISTED_MODEL_AGENT_IDS,
  getAgentCliModelChoices,
  isBlockedModel,
  type HarnessModelChoice,
} from '@noop-build/unified-agent-runtime/catalog'
import { LOCAL_CODEX_ACCOUNT_REF } from './codex-profile-ids'
import {
  NEXT,
  ORCHESTRATION_CLI_HELP,
  buildApprovalWaitEscalationBody,
  buildLimitEscalationBody,
  buildLoopGuardEscalationBody,
  buildMemberRoleRules,
  buildRestartEscalationBody,
  buildTurnStopEscalationBody,
  formatLeaderNextStep,
  formatReportSummary,
  formatTeamBatch,
  truncateMiddle,
  type OrchestrationStopReason,
} from './orchestration-prompts'
import { parseWorkerReport, type OrchestrationWorkerReport } from './orchestration-report'
import { BOT_INTRO_PROMPT } from './bots/bot-intro'
import { BOT_LABELS, BOT_LABELS_PICK_MAX, BOT_LABELS_PROMPT } from './bots/bot-labels'
import { type BotRecord, type OrchestrationBots, type MemoryOperation, type MemoryTarget, type UpdateBotPatch } from './bots'
import type { ReviewCwd, ReviewRunResult, ReviewTarget } from './review'
import { RECRUIT_BOTS_SKILL_MD } from './recruit-bots-skill'
import { resolveWorkFolder, type WorkFolder } from './work-folder'
import { teamMessageBatchCount } from '../shared/team-message'
import {
  CallNonceRegistry,
  classifyNoopOrchCommand,
  isMutatingCliCommand,
  parseCliArgv,
  parseNativeIdentity,
  subagentDenial,
  withCallNonce,
  type CliFlags,
  type NativeCallerIdentity,
} from './orchestration-guard'

export type { OrchestrationWorkerReport } from './orchestration-report'
export type {
  CanvasLineageRecord,
  CanvasLineageRelation,
  OrchestrationSnapshot,
  Team,
  TeamMessage,
  TeamMessageKind,
  TeamParty,
  TeamPartyStatus,
}

// Bot teams (docs/design/bot-messaging.md): one team per leader thread, every
// party a bot, messages addressed by name (`leader`, a member name, `team`).
// This class only persists teams, launches members, and delivers messages into
// chat threads; the leader makes every judgment call.

/** What the coordinator stores about a party's life; `live` with no thread is a member not started yet. */
type PartyLifecycle = 'starting' | 'live' | 'stopped' | 'failed'

/** `limitedUntil` when the harness gave no reset time: the thread's next successful turn clears it. */
export const LIMIT_RESET_UNKNOWN = 'unknown'

export type OrchestrationTurnStatus = 'completed' | 'failed' | 'interrupted' | 'cancelled'

export type OrchestrationActionHooks = {
  vault?: VaultHandler
  schedules?: {
    list(threadId: string): ScheduledMessage[]
    save(draft: MessageDraft): Promise<ScheduledMessage>
    remove(id: string, threadId: string): Promise<ScheduledMessage[]>
  }
  claudeLimits?: () => ReturnType<typeof readClaudeLimits>
  /** Starts a new thread and, when `prompt` is set, its first turn. With `watch`, main observes its turns before the first one starts. */
  launchWorkerSession(input: {
    /** The project the thread belongs to: the bot's own project, a member in a work folder included. */
    projectId: string
    /**
     * A member recruited with `--repo`: its work folder, where the thread runs.
     * Only where it runs: the thread still belongs to `projectId`.
     */
    cwd?: string | null
    accountRef: string | null
    modelRef: string | null
    prompt: string | null
    idempotencyKey: string
    watch: boolean
    /** Per-session instructions (the bot's digest and role rules), sent through the harness's instruction channel. */
    instructions?: string | null
    /** The bot's ai-memory env (only while ai-memory is on); its harness process runs with it. */
    aiMemoryEnv?: AiMemoryEnv | null
    harnessConfig?: BotRecord['harnessConfig']
  }): Promise<{ threadId: string }>
  /** Starts a turn on a thread; App Server runs it on the thread's model. */
  sendToThread(input: { threadId: string; text: string }): Promise<void>
  /** Adds text to the thread's running turn (`turn/steer`); throws when it has none or the steer fails. */
  steerThread?(input: { threadId: string; text: string }): Promise<void>
  interruptThread(threadId: string): Promise<void>
  /** Ensures main reports this thread's turn starts to handleTurnStarted (a turn already running included) and its stops to handleTurnSettled. */
  watchThread(threadId: string): Promise<void>
  readThread(threadId: string): Promise<{
    projectId: string
    busy: boolean
    lastAssistantText: string
    /** The thread's current title, if it has one. */
    title?: string | null
    /** The thread's first user prompt. */
    preview?: string | null
    /** The thread's account and model, so a member on the leader's agent can inherit its model. */
    accountRef?: string | null
    modelRef?: string | null
    /**
     * Main-agent guard inputs. The harness the thread runs on (`codex`,
     * `claude`, `cursor`, `pi`, ...), its durable native session id (Codex
     * thread id, Claude session id, Pi session id), its active Noop turn, and
     * the active turn's in-flight command items (Codex item id = native call id).
     */
    driverId?: string | null
    nativeSessionId?: string | null
    activeTurnId?: string | null
    userSaid?(value: string): boolean
    inFlightCommands?: ReadonlyArray<{ itemId: string; command: string }>
  }>
  /**
   * Pins a team party's chat title through the user's title override, unless
   * the chat already has one, so later auto titles (a harness summary of team
   * messages) do not change it. A user rename still replaces it.
   */
  pinThreadTitle?(input: { threadId: string; title: string }): Promise<void>
  /** Registers the bot's folder as a runtime project and returns its projectId. */
  ensureBotProject(botId: string): Promise<string>
  /** `recruit --repo`: the user's worktree setting (Settings), read at each recruit. */
  workerWorktrees?(): Promise<boolean>
  /** `recruit --repo`: where member worktrees go (`<NOOP_HOME>/worktrees`). */
  worktreesRoot?(): string
  availableAgentIds(): string[]
  /**
   * The user's default account for an agent (e.g. the Codex default account).
   * Return null to use the built-in local-CLI lane for that agent.
   */
  defaultAccountRef?(agentId: DesktopLocalAgentId): string | null
  /** The Claude CLI's model list for a Claude account ref (`claude:<accountRef>`). */
  claudeModels?(accountRef: string): ReadonlyArray<{ value: string; resolvedModel: string | null }>
  /** The agent CLI's own model list (opencode, grok, cursor, pi), as last read. */
  cliModels?(agentId: DesktopLocalAgentId): readonly HarnessModelChoice[]
  /** Noop's default-model overlay for an agent, as a modelRef; used when no model was asked for. */
  defaultModelRef?(agentId: DesktopLocalAgentId): string | null
  /** `noop-orch review`: a cross-harness code review of the caller's project (W5's runReview). */
  runReview?(input: {
    projectId: string
    harness: DesktopLocalAgentId
    accountRef: string | null
    modelRef: string | null
    target: ReviewTarget
    /** `--cwd`, relative to callerCwd; must stay inside the project root. */
    cwd: string | null
    /** The agent's own cwd, sent by the `noop-orch` shim. */
    callerCwd: string | null
    /** The caller's work folder (`recruit --repo`): the review's root in place of its project's folder. */
    workFolder?: string | null
  }): Promise<ReviewRunResult & { cwd: string; cwdSource: ReviewCwd['source'] }>
}

type TeamRecord = Team & {
  /** Consecutive deliveries of member messages to members since the leader or the user last wrote. */
  memberDeliveries: number
}

type PartyRecord = Omit<TeamParty, 'status'> & {
  lifecycle: PartyLifecycle
  accountRef: string | null
  projectId: string
  /** Parsed report of the last `done`. */
  report: OrchestrationWorkerReport | null
  /** Batches delivered to this party (its first assignment included). */
  deliveries: number
  /** Message ids of the batch whose turn has not settled yet; pending again if a usage limit fails that turn. */
  lastBatch?: string[]
  /** `finished:<deliveries>` of the last reported idle stop; see #reportTurnStop. */
  lastFinishedStopKey: string | null
  /** Message sequence of the member's current assignment (recruit task or new-assignment message); see handleTurnSettled. */
  assignedSequence?: number
  /** A member recruited with `--repo`: the folder its thread runs in, instead of its bot folder. */
  workFolder?: WorkFolder
}

type MessageRecord = TeamMessage

type PersistedState = {
  version: 1
  sequence: number
  teams: TeamRecord[]
  members: PartyRecord[]
  messages: MessageRecord[]
  lineage: Record<string, CanvasLineageRecord>
}

type Caller = {
  from: string
  threadId: string
  /** The caller's live party, leader or member, in its active team. */
  party: PartyRecord | null
  team: TeamRecord | null
  botId: string | null
  role: 'leader' | 'member'
}

type Receipt = Record<string, unknown>
type GuardThread = Awaited<ReturnType<OrchestrationActionHooks['readThread']>>

const LEADER = 'leader'
const TEAM = 'team'
const USER = 'user'
const RESERVED_NAMES = new Set([LEADER, TEAM, USER])
/** Member-to-member deliveries in a row, with no leader or user message, before the loop guard holds them. */
export const LOOP_GUARD_LIMIT = 20
/**
 * How long a leader's settled turn waits before Noop delivers team messages, so a
 * message the user queued in the composer (sent when the turn settles) starts
 * first and the messages follow it. See withUserTurn.
 */
const DEFAULT_USER_INPUT_GRACE_MS = 1_000
/** A pinned team chat title is cut to this many characters so it fits the chat header. */
const PINNED_TITLE_MAX = 60
/**
 * How long the main-agent guard waits for the caller's native proof to reach
 * Noop: the commandExecution item.started event (Codex, Pi), or the Cursor
 * turn's conversation id from the driver. The command's process starts right
 * after the harness emits that event, so this only covers event delivery lag.
 */
const DEFAULT_MAIN_AGENT_PROOF_WAIT_MS = 1_500
const MAIN_AGENT_PROOF_POLL_MS = 100

const isLive = (party: PartyRecord) => party.lifecycle === 'starting' || party.lifecycle === 'live'
/** How messages address a party: the leader is always `leader`. */
const addressOf = (party: Pick<TeamParty, 'role' | 'name'>) => (party.role === 'leader' ? LEADER : party.name)
const memberSent = (message: TeamMessage) => message.from !== LEADER && message.from !== USER
const now = () => new Date().toISOString()

export class DesktopOrchestrationCoordinator {
  readonly #stateFile: string
  readonly #binDir: string
  readonly #skillsDir: string
  readonly #token = randomBytes(24).toString('hex')
  #state: PersistedState = emptyState()
  #server: Server | null = null
  #bridgeUrl: string | null = null
  #hooks: OrchestrationActionHooks | null = null
  #bots: OrchestrationBots | null = null
  readonly #deliveryChains = new Map<string, Promise<void>>()
  readonly #onChange: (snapshot: OrchestrationSnapshot) => void
  /** Threads with a running turn, as the runtime's turn events report it; never persisted. */
  readonly #runningThreads = new Set<string>()
  readonly #userInputGraceMs: number
  /** User turns being started per thread; messages wait while any is in flight. */
  readonly #userTurnsStarting = new Map<string, number>()
  /** NOOP_ORCH_CALL nonces minted by the Claude/Cursor hook routes; see orchestration-guard. */
  readonly #callNonces = new CallNonceRegistry()
  /**
   * The native session of each thread's current turn as its driver reported it
   * (`/driver/turn-session`). Cursor starts a fresh conversation per turn, so
   * its main agent's conversation id is only known once that turn's
   * system/init event arrives.
   */
  readonly #nativeTurnSessions = new Map<string, { turnId: string; nativeSessionId: string }>()
  /**
   * Default Cursor guard: how many mutating noop-orch calls each in-flight main
   * shell item has authorized, per subcommand (`<itemId>\0<subcommand>`), for
   * the thread's current turn only.
   */
  readonly #cursorShellUses = new Map<string, { turnId: string; used: Map<string, number> }>()
  readonly #mainAgentProofWaitMs: number
  /** One timer per limited party's thread, lifting its limit when the reset time passes. */
  readonly #limitTimers = new Map<string, ReturnType<typeof setTimeout>>()
  /** Opt-in Cursor strict mode (NOOP_CURSOR_STRICT_GUARD=1): the preToolUse hook's nonce is required too. */
  readonly #cursorStrictGuard: boolean

  constructor(options: {
    stateDirectory: string
    onChange: (snapshot: OrchestrationSnapshot) => void
    /** Tests pass 0; see DEFAULT_USER_INPUT_GRACE_MS. */
    userInputGraceMs?: number
    /** Tests pass a short wait; see DEFAULT_MAIN_AGENT_PROOF_WAIT_MS. */
    mainAgentProofWaitMs?: number
    /** See #cursorStrictGuard; the Cursor driver gets the same flag and then loads the hook plugin. */
    cursorStrictGuard?: boolean
  }) {
    this.#stateFile = path.join(options.stateDirectory, 'teams.json')
    this.#binDir = path.join(options.stateDirectory, 'orchestration-bin')
    this.#skillsDir = path.join(options.stateDirectory, 'orchestration-skills')
    this.#onChange = options.onChange
    this.#userInputGraceMs = options.userInputGraceMs ?? DEFAULT_USER_INPUT_GRACE_MS
    this.#mainAgentProofWaitMs = options.mainAgentProofWaitMs ?? DEFAULT_MAIN_AGENT_PROOF_WAIT_MS
    this.#cursorStrictGuard = options.cursorStrictGuard ?? false
  }

  setHooks(hooks: OrchestrationActionHooks) {
    this.#hooks = hooks
  }

  /** Bots and memory: every party is a bot. */
  setBots(bots: OrchestrationBots) {
    this.#bots = bots
  }

  bridgeConfig(): { url: string; token: string; binDir: string; skillsDir: string } {
    if (!this.#bridgeUrl) {
      throw new Error('Orchestration HTTP bridge has not started.')
    }
    return { url: this.#bridgeUrl, token: this.#token, binDir: this.#binDir, skillsDir: this.#skillsDir }
  }

  async initialize(): Promise<OrchestrationSnapshot> {
    const saved = await readJson(this.#stateFile)
    if (saved && saved.version === 1) {
      this.#state = saved as PersistedState
    } else if (!saved) {
      // Canvas lineage is the user's chat tree and cannot be rebuilt, so it carries over from the old state file once; nothing else does.
      const old = await readJson(path.join(path.dirname(this.#stateFile), 'orchestration-state.v2.json'))
      if (old && isPlainRecord(old.lineage)) {
        this.#state.lineage = old.lineage as Record<string, CanvasLineageRecord>
        await this.#commit()
      }
    }
    // Agent turns do not survive a Desktop restart: a member that still owes
    // its leader a report has nothing left executing it. It stays in its team
    // and its leader is told (delivered by resume() once the agent protocol is up).
    let changed = false
    for (const party of this.#state.members) {
      const team = this.#findTeam(party.teamId)
      if (!team || team.endedAt || party.role !== 'member') continue
      if (party.lifecycle === 'starting') {
        party.lifecycle = 'failed'
        party.lastError = 'Noop restarted before this member started.'
        party.updatedAt = now()
        changed = true
      } else if (party.lifecycle === 'live' && party.assignment !== null) {
        changed = true
        this.#appendMessage(team, {
          from: party.name,
          to: LEADER,
          kind: 'escalation',
          body: buildRestartEscalationBody({ name: party.name, assignment: party.assignment ?? '' }),
          recipients: [LEADER],
        })
      }
    }
    if (changed) await this.#commit()
    await this.#startBridgeServer()
    await this.#writeCliShims()
    return this.snapshot()
  }

  async dispose() {
    for (const timer of this.#limitTimers.values()) clearTimeout(timer)
    this.#limitTimers.clear()
    const srv = this.#server
    this.#server = null
    if (srv) {
      await new Promise<void>((resolve) => {
        srv.close(() => resolve())
        srv.closeAllConnections()
      })
    }
  }

  snapshot(): OrchestrationSnapshot {
    return structuredClone({
      teams: this.#state.teams.map(({ memberDeliveries: _count, ...team }) => team),
      parties: this.#state.members.map((p) => ({
        name: p.name,
        teamId: p.teamId,
        role: p.role,
        botId: p.botId,
        temporary: p.temporary,
        agentId: p.agentId,
        modelRef: p.modelRef,
        threadId: p.threadId,
        status: this.#statusOf(p),
        assignment: p.assignment,
        lastError: p.lastError,
        limitedUntil: p.limitedUntil ?? null,
        createdAt: p.createdAt,
        updatedAt: p.updatedAt,
      })),
      messages: this.#state.messages
        .slice(-500)
        .map((message) => ({ ...message, pendingFor: this.#visiblePendingFor(message) })),
      lineage: this.#state.lineage,
    })
  }

  async recordLineage(input: {
    threadId: string
    projectId: string
    parentThreadId: string | null
    relation: CanvasLineageRelation
    forkedFromThreadId?: string | null
    forkedFromTurnId?: string | null
    handoffFromTurnId?: string | null
    handoffSummary?: string | null
    handoffSummaryConsumed?: boolean
  }): Promise<CanvasLineageRecord> {
    const existing = this.#state.lineage[input.threadId]
    const record: CanvasLineageRecord = {
      threadId: input.threadId,
      projectId: input.projectId,
      parentThreadId: input.parentThreadId,
      relation: input.relation,
      forkedFromThreadId:
        input.forkedFromThreadId !== undefined
          ? input.forkedFromThreadId
          : (existing?.forkedFromThreadId ?? null),
      forkedFromTurnId:
        input.forkedFromTurnId !== undefined
          ? input.forkedFromTurnId
          : (existing?.forkedFromTurnId ?? null),
      handoffFromTurnId:
        input.handoffFromTurnId !== undefined
          ? input.handoffFromTurnId
          : (existing?.handoffFromTurnId ?? null),
      handoffSummary:
        input.handoffSummary !== undefined
          ? input.handoffSummary
          : (existing?.handoffSummary ?? null),
      handoffSummaryConsumed:
        input.handoffSummaryConsumed !== undefined
          ? input.handoffSummaryConsumed
          : existing?.handoffSummaryConsumed,
      createdAt: existing?.createdAt ?? new Date().toISOString(),
    }
    this.#state.lineage[input.threadId] = record
    await this.#commit()
    return record
  }

  /**
   * Hands work to a bot with nothing expected back: no Run, Task, or Dispatch.
   * The child chat is that bot's chat (its harness, account, model, digest), in the bot's folder.
   */
  async handoff(input: {
    fromThreadId?: string | null
    fromTurnId?: string | null
    fromSummary?: string
    /** Runs this one child chat on another account; the bot record keeps its own. */
    accountRef?: string | null
    botId: string
    prompt: string
  }): Promise<{ threadId: string; projectId: string }> {
    const hooks = this.#requireHooks()
    const bots = this.#requireBots()
    const bot = await bots.bots.get(input.botId)
    if (!bot) throw new Error(`Bot "${input.botId}" does not exist.`)
    const agent = bot.harness
    const trimmedPrompt = input.prompt.trim()
    const isDraftChild = trimmedPrompt.length === 0
    const projectId = await hooks.ensureBotProject(bot.botId)
    const summary = input.fromSummary?.trim()
    const prompt = isDraftChild
      ? null
      : summary
        ? `Context handed off from previous agent session:\n${summary}\n\nHandoff task:\n${trimmedPrompt}`
        : trimmedPrompt
    const accountRef = input.accountRef ?? bot.accountRef ?? this.#accountRefFor(agent)
    // The same bot thread-start a chat from the app gets (digest, ai-memory env).
    const { params } = await bots.prepareThreadStart({ botId: bot.botId })
    const { threadId } = await hooks.launchWorkerSession({
      projectId,
      accountRef,
      modelRef: resolveUnblockedModelRef(
        agent,
        bot.modelRef ?? hooks.defaultModelRef?.(agent),
        hooks.claudeModels?.(accountRef) ?? [],
        hooks.cliModels?.(agent) ?? []
      ),
      prompt,
      idempotencyKey: `handoff-${randomUUID()}`,
      watch: false,
      instructions: typeof params.instructions === 'string' ? params.instructions : null,
      ...(bot.harnessConfig ? { harnessConfig: bot.harnessConfig } : {}),
      ...(params.aiMemoryEnv ? { aiMemoryEnv: params.aiMemoryEnv as AiMemoryEnv } : {}),
    })
    await bots.setThreadBot(threadId, bot.botId)
    await this.recordLineage({
      threadId,
      projectId,
      parentThreadId: input.fromThreadId ?? null,
      relation: input.fromThreadId ? 'handoff' : 'root',
      handoffFromTurnId: input.fromTurnId ?? null,
      handoffSummary: isDraftChild ? (summary ?? null) : null,
      handoffSummaryConsumed: !isDraftChild,
    })
    return { threadId, projectId }
  }

  /**
   * The user's post into a team channel from the app (`orchestration.postToTeam`).
   * The only way a message is `from: "user"`; the bridge never posts as the user.
   * No mention (or `leader`): the leader handles it. Member mentions: those
   * members handle it, and the leader gets it for information in its next batch.
   */
  async postToTeam(input: { teamId: string; body: string; mentions: string[] }): Promise<{ messageId: string }> {
    const team = this.#findTeam(input.teamId)
    if (!team) throw new Error(`Team ${input.teamId} does not exist.`)
    if (team.endedAt) throw new Error(`Team ${input.teamId} has ended.`)
    const body = input.body.trim()
    if (!body) throw new Error('The post is empty.')
    const mentions: string[] = []
    for (const name of input.mentions) {
      const address = addressOf(this.#resolveName(team, name))
      if (!mentions.includes(address)) mentions.push(address)
    }
    const handlers = mentions.filter((m) => m !== LEADER)
    const message = this.#appendMessage(team, {
      from: USER,
      to: TEAM,
      kind: 'message',
      body,
      mentions,
      recipients: handlers.length === 0 ? [LEADER] : [...handlers, LEADER],
    })
    await this.#commit()
    await this.#drainTeam(team)
    return { messageId: message.messageId }
  }

  /**
   * The user adds their own bots to a chat's team from the app
   * (`orchestration.addBots`). The chat leads: its team is created here when it
   * has none. Members are registered but not started (no thread, no tokens
   * spent); each starts on the first message delivered to it.
   */
  async addMembersFromUser(input: { leaderThreadId: string; botIds: string[] }): Promise<{ teamId: string; added: string[] }> {
    const hooks = this.#requireHooks()
    const bots = this.#requireBots()
    const leaderThreadId = input.leaderThreadId
    const asParty = this.#livePartyOfThread(leaderThreadId)
    if (asParty?.role === 'member') {
      throw new Error(`This chat is ${asParty.name}, a member of another team; add bots from its leader chat.`)
    }
    const existing = this.#activeTeamOfLeader(leaderThreadId) ?? null
    const leaderBotId = existing ? this.#leaderOf(existing).botId : bots.threadBotId(leaderThreadId)
    if (!leaderBotId) throw new Error('This chat is not a bot chat, so it cannot lead a team.')
    const leaderName = existing ? this.#leaderOf(existing).name : await this.#botName(leaderBotId)
    const parties = existing ? this.#partiesOf(existing) : []
    const takenNames = new Set(
      [leaderName, ...parties.filter((p) => isLive(p)).map((p) => p.name)].map((n) => n.toLowerCase())
    )
    const picked: BotRecord[] = []
    for (const botId of new Set(input.botIds)) {
      const bot = await this.#requireBot(botId)
      if (bot.botId === leaderBotId) throw new Error(`${bot.name} is this chat's own bot.`)
      if (parties.some((p) => p.role === 'member' && p.botId === bot.botId && isLive(p))) {
        throw new Error(`${bot.name} is already in the team.`)
      }
      const name = bot.name.trim().toLowerCase()
      if (RESERVED_NAMES.has(name)) throw new Error(`"${bot.name}" is a reserved name in a team; rename the bot first.`)
      if (takenNames.has(name)) throw new Error(`The team already has a party named ${bot.name}.`)
      takenNames.add(name)
      picked.push(bot)
    }
    if (picked.length === 0) throw new Error('Pick at least one bot to add.')

    const team = existing ?? (await this.#createTeam(leaderThreadId, leaderBotId, leaderName))
    for (const bot of picked) {
      const { agent, accountRef, modelRef } = await this.#memberModel(bot, leaderThreadId)
      this.#state.members.push({
        name: bot.name,
        teamId: team.teamId,
        role: 'member',
        botId: bot.botId,
        temporary: false,
        agentId: agent,
        modelRef,
        accountRef,
        threadId: null,
        // Set to the member bot's own folder when it is launched.
        projectId: '',
        lifecycle: 'live',
        assignment: null,
        lastError: null,
        report: null,
        deliveries: 0,
        lastFinishedStopKey: null,
        limitedUntil: null,
        createdAt: now(),
        updatedAt: now(),
      })
    }
    await this.#commit()
    await hooks.watchThread(leaderThreadId).catch((error) =>
      console.error('[orchestration] failed to watch leader thread', error)
    )
    return { teamId: team.teamId, added: picked.map((bot) => bot.name) }
  }

  /** The work folder a member's thread runs in (`recruit --repo`), whatever its lifecycle; null for every other thread. */
  workFolderOfThread(threadId: string): string | null {
    return this.#state.members.find((p) => p.threadId === threadId && p.workFolder)?.workFolder?.folder ?? null
  }

  /** Main calls this after a chat thread was closed. A closed leader stops its members and ends its team. */
  async handleThreadClosed(threadId: string) {
    const team = this.#activeTeamOfLeader(threadId)
    if (!team) return
    await this.#stopParties(this.#liveMembers(team))
    await this.#endTeam(team)
  }

  /**
   * Main wraps a user's turn/start (the composer, the phone) in this. The
   * user's turn goes first: messages are not delivered while the turn is being
   * started, and the messages held meanwhile is delivered as one batch once the
   * user's turn settles. A user turn in a leader chat resets the loop guard.
   */
  async withUserTurn<T>(threadId: string, start: () => Promise<T>): Promise<T> {
    this.#userTurnsStarting.set(threadId, (this.#userTurnsStarting.get(threadId) ?? 0) + 1)
    const team = this.#activeTeamOfLeader(threadId)
    if (team && (team.loopHeld || team.memberDeliveries > 0)) {
      team.loopHeld = false
      team.memberDeliveries = 0
      await this.#commit()
    }
    try {
      return await start()
    } finally {
      const left = (this.#userTurnsStarting.get(threadId) ?? 1) - 1
      if (left > 0) this.#userTurnsStarting.set(threadId, left)
      else this.#userTurnsStarting.delete(threadId)
      // A failed start leaves the thread idle with messages still waiting.
      if (team) void this.#drainTeam(team)
      else void this.#drain(threadId)
    }
  }

  /**
   * Main calls this once the agent protocol is up (startup, after a connection
   * rotation): re-watch every live party's thread and deliver waiting messages.
   */
  async resume() {
    const hooks = this.#requireHooks()
    const threads = this.#state.members
      .filter((p) => p.threadId && isLive(p) && !this.#findTeam(p.teamId)?.endedAt)
      .map((p) => p.threadId!)
    for (const threadId of threads) {
      await hooks.watchThread(threadId).catch((error) =>
        console.error('[orchestration] failed to watch thread', threadId, error)
      )
    }
    for (const threadId of threads) this.#armLimitTimer(threadId)
    for (const threadId of threads) await this.#drain(threadId)
  }

  /** Main calls this when a watched thread's turn starts (or is already running when the watch begins). */
  handleTurnStarted(input: { threadId: string }) {
    if (this.#runningThreads.has(input.threadId)) return
    this.#runningThreads.add(input.threadId)
    this.#onChange(this.snapshot())
  }

  /** Main calls this when a watched thread's turn reaches a terminal status. */
  async handleTurnSettled(input: {
    threadId: string
    status: OrchestrationTurnStatus
    /** The turn failed on the account's usage or rate limit; `resetsAt` (ISO) when the harness said. */
    limit?: { resetsAt: string | null } | null
  }) {
    if (this.#runningThreads.delete(input.threadId)) this.#onChange(this.snapshot())
    const party = this.#livePartyOfThread(input.threadId)
    const batch = party?.lastBatch ?? []
    if (party) delete party.lastBatch
    if (party && input.limit) {
      await this.#holdForLimit(party, batch, input.limit.resetsAt)
      return
    }
    // A successful turn proves the account works again.
    if (party?.limitedUntil && input.status === 'completed') {
      party.limitedUntil = null
      party.updatedAt = now()
      this.#armLimitTimer(input.threadId)
      await this.#commit()
    }
    // Only a member that owes its leader a report can stall; waiting messages
    // give it a new turn right below, which is not a stop.
    if (
      party?.role === 'member' &&
      party.lifecycle === 'live' &&
      party.assignment !== null &&
      this.#deliverable(party).length === 0
    ) {
      const stopReason: OrchestrationStopReason =
        input.status === 'completed' ? 'finished' : input.status === 'failed' ? 'errored' : 'interrupted'
      // A finished turn is a stall only while the member has sent no team
      // message since its assignment; a member that already spoke is waiting.
      if (stopReason !== 'finished' || !this.#messagedSinceAssignment(party)) {
        await this.#reportTurnStop(party, stopReason)
      }
    }
    if (this.#userInputGraceMs > 0 && party?.role === 'leader' && this.#deliverable(party).length > 0) {
      await new Promise((resolve) => setTimeout(resolve, this.#userInputGraceMs))
    }
    await this.#drain(input.threadId)
  }

  #messagedSinceAssignment(party: PartyRecord): boolean {
    const since = party.assignedSequence ?? 0
    return this.#state.messages.some(
      (m) => m.teamId === party.teamId && m.from === party.name && m.kind !== 'escalation' && m.sequence > since
    )
  }

  /**
   * Pins a team party's chat title (a short first line, never a team-message
   * batch) so later auto titles, a harness summary of team messages, do not
   * replace it. The hook keeps any title the user already set.
   */
  async #pinTitle(threadId: string, text: string | null | undefined) {
    if (!text || teamMessageBatchCount(text) !== null) return
    const firstLine = text.trim().split('\n', 1)[0]!.trim()
    if (!firstLine) return
    const title = firstLine.length > PINNED_TITLE_MAX ? `${firstLine.slice(0, PINNED_TITLE_MAX - 1).trimEnd()}…` : firstLine
    await this.#hooks?.pinThreadTitle?.({ threadId, title }).catch((error) =>
      console.error('[orchestration] failed to pin chat title', threadId, error)
    )
  }

  /** Main calls this when a watched thread's approval has stayed unanswered. */
  async handleApprovalWaiting(input: { threadId: string; action: string }) {
    const party = this.#livePartyOfThread(input.threadId)
    if (!party || party.role !== 'member') return
    const team = this.#requireTeamById(party.teamId)
    this.#appendMessage(team, {
      from: party.name,
      to: LEADER,
      kind: 'escalation',
      body: buildApprovalWaitEscalationBody({ name: party.name, action: input.action }),
      recipients: [LEADER],
    })
    await this.#commit()
    await this.#drain(team.leaderThreadId)
  }

  /**
   * Runs one `noop-orch` command for a trusted in-process caller (tests). It
   * takes `flags.from` (`thread:<id>`) as the caller and skips the main-agent
   * guard, so it is never reachable over HTTP; the bridge uses runBridgeCli.
   */
  async runCli(
    command: string,
    args: string[],
    flags: CliFlags,
    handle: string | null = null,
    callerCwd: string | null = null
  ): Promise<Receipt> {
    if (handle) flags = { ...flags, from: handle }
    return await this.#dispatchCli(command, args, flags, callerCwd)
  }

  /**
   * Runs one `noop-orch` command that arrived through the HTTP bridge. The
   * caller is only ever `handle` (`NOOP_ORCHESTRATION_HANDLE`,
   * `thread:<threadId>`). The bridge drops `--from` and allows only help
   * and profile-wide Vault search without a handle.
   * Mutating commands must come from the chat's main agent, proven by the
   * native identity the shim forwards (`native`); see #requireMainAgent.
   * `cwd` is the agent's cwd (only `review` uses it).
   */
  async runBridgeCli(input: {
    command: string
    args: string[]
    flags: CliFlags
    handle: string | null
    cwd: string | null
    native?: NativeCallerIdentity
  }): Promise<Receipt> {
    const { from: _from, ...flags } = input.flags
    const command = flags.help === true ? 'help' : input.command
    if (!input.handle) {
      // Shared ACP processes have the profile's bridge token but no per-chat handle.
      // Private operations still require main-agent proof.
      if (command !== 'help' && !(command === 'vault' && input.args[0] === 'search')) throw new Error(MISSING_HANDLE)
      return await this.#dispatchCli(command, input.args, flags, input.cwd)
    }
    threadIdOfHandle(input.handle)
    const callerFlags: CliFlags = { ...flags, from: input.handle }
    const verified = isMutatingCliCommand(command, input.args, callerFlags)
      ? await this.#requireMainAgent(input.handle, command, input.native ?? {})
      : undefined
    return await this.#dispatchCli(command, input.args, callerFlags, input.cwd, verified)
  }

  /** In-process only. The active driver supplies the owner, never an HTTP client or the model. */
  readonly openVaultTurn: OpenVaultTurn = ({ sessionId, turnId, driverId }) => {
    if (!isDesktopLocalAgentId(driverId)) return undefined
    return async argv => {
      const thread = await this.#requireHooks().readThread(sessionId)
      if (!thread.busy || thread.activeTurnId !== turnId || thread.driverId !== driverId) {
        throw new Error('This Vault request no longer belongs to the active chat.')
      }
      const { args, flags } = parseCliArgv(['vault', ...argv])
      if (args.length !== 1 || flags.help || flags.from || flags.agent || flags.bot || flags.thread) {
        throw new Error('Send only a Vault action and its arguments. Noop selects the caller.')
      }
      return this.#dispatchCli('vault', args, { ...flags, from: `thread:${sessionId}` }, null, thread)
    }
  }

  async #dispatchCli(
    command: string,
    args: string[],
    flags: CliFlags,
    callerCwd: string | null,
    verified?: GuardThread
  ): Promise<Receipt> {
    if (flags.help === true) command = 'help'
    switch (command) {
      case 'help':
        return { text: ORCHESTRATION_CLI_HELP }
      case 'bots':
        return await this.#botsCommand(flags)
      case 'recruit':
        return await this.#recruit(flags)
      case 'team':
        return this.#teamCommand(flags)
      case 'send':
        return await this.#send(flags)
      case 'reply':
        return await this.#reply(flags)
      case 'inbox':
        return await this.#inbox(flags)
      case 'done':
        return await this.#done(flags)
      case 'decline':
        return await this.#decline(flags)
      case 'stop':
        return await this.#stop(args, flags)
      case 'whoami':
        return await this.#whoami(flags)
      case 'bot-create':
        return await this.#botCreate(flags)
      case 'bot-update':
        return await this.#botUpdate(flags)
      case 'labels':
        return await this.#labels(flags)
      case 'intro':
        return await this.#intro(flags)
      case 'handoff':
        return await this.#handoffCommand(flags)
      case 'memory':
        return await this.#memory(args[0] ?? '', flags)
      case 'schedule':
        return await this.#schedule(args[0], flags)
      case 'vault': {
        const vault = this.#requireHooks().vault
        if (!vault) throw new Error('Open Noop Desktop to use Vault.')
        const action = args[0]
        if (action === 'search') return vault({ action, query: requireFlag(flags, 'query') })
        const { botId, threadId } = this.#caller(flags)
        const driver = verified?.driverId
        if (!driver || !isDesktopLocalAgentId(driver)) throw new Error('Vault access requires a verified main agent.')
        const harness = desktopLocalAgentCatalogEntry(driver).name
        const caller = `${botId ? 'Bot ' + botId + ' · ' : ''}${harness} · chat ${threadId}`
        const bot = botId ? await this.#bots?.bots.get(botId) : null
        if (botId && !bot) throw new Error('The requesting bot no longer exists.')
        // The harness is the current transport. A new bot reusing a deleted slug has a different creation time.
        const agent = bot
          ? { id: `bot:${bot.botId}:${bot.createdAt}`, label: `${bot.name} (Bot)` }
          : { id: `chat:${threadId}`, label: `chat ${threadId}` }
        const apiCall = () => ({
          method: requireFlag(flags, 'method'), path: requireFlag(flags, 'path'), body: optionalFlag(flags, 'body'),
        })
        const contactFields = () => {
          const requested = requireFlag(flags, 'fields').split(',').map(field => field.trim())
          const fields = CONTACT_FIELDS.filter(field => requested.includes(field))
          if (!fields.length || fields.length !== requested.length) throw new Error('Choose distinct fields from name,email,phone,address.')
          return fields
        }
        if (action === 'suggest' || action === 'need') {
          const turnId = verified?.activeTurnId
          if (!turnId) throw new Error('Save to Vault requires an active chat turn.')
          const kind = VAULT_KINDS.find(value => value === flags.kind)
          if (!kind) throw new Error('Choose --kind login, passkey, payment, contact or env.')
          const needsKey = action === 'need' && kind === 'env'
          const needsLogin = action === 'need' && kind === 'login'
          const needsContact = action === 'need' && kind === 'contact'
          const allowed = ['from', 'kind', 'label', ...(kind === 'contact' ? ['name', 'email'] : []),
            ...(needsLogin ? ['origin'] : []), ...(needsContact ? ['fields'] : []),
            ...(needsKey ? ['method', 'path', 'body'] : [])]
          if (args.length !== 1 || Object.keys(flags).some(key => !allowed.includes(key))) {
            if (needsKey) throw new Error('Supply only the variable name, method, path and optional JSON body. The user chooses the key, origin and access locally.')
            throw new Error('Only suggest a public label and existing contact name or email. Users enter private values locally.')
          }
          const prefill = (field: string) => {
            const value = optionalFlag(flags, field)?.trim()
            return value && verified.userSaid?.(value) ? value : undefined
          }
          return vault({ action: 'suggest', agent, suggestion: {
            threadId, turnId, kind, label: optionalFlag(flags, 'label') ?? '',
            waitForSave: action === 'need',
            api: needsKey ? apiCall() : undefined,
            loginOrigin: needsLogin ? requireFlag(flags, 'origin') : undefined,
            contactFields: needsContact ? contactFields() : undefined,
            name: prefill('name'), email: prefill('email'),
          } })
        }
        const id = requireFlag(flags, 'id')
        if (action === 'contact') {
          return vault({ action, caller, agent, id, fields: contactFields() })
        }
        if (action === 'fill') return vault({ action, caller, agent, id, threadId, turnId: verified.activeTurnId ?? undefined, origin: requireFlag(flags, 'origin') })
        if (action === 'passkey') return vault({ action, caller, agent, id, threadId })
        if (action === 'browser') {
          const operation = requireFlag(flags, 'operation')
          if (!['snapshot', 'read', 'click', 'fill'].includes(operation)) throw new Error('Use snapshot, read, click or fill.')
          return vault({
            action, caller, agent, id, threadId,
            input: { operation, selector: optionalFlag(flags, 'selector'), value: operation === 'fill' ? requireFlag(flags, 'value') : undefined },
          })
        }
        if (action === 'request') return vault({ action, caller, agent, id, ...apiCall() })
        throw new Error('Usage: noop-orch vault suggest|need|search|contact|fill|passkey|browser|request. See noop-orch help.')
      }
      case 'usage': {
        if (args[0] !== 'claude') throw new Error('Usage: noop-orch usage claude')
        const read = this.#requireHooks().claudeLimits
        if (!read) throw new Error('Claude usage is unavailable.')
        return { ...(await read()), now: now(), timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone }
      }
      case 'review':
        return await this.#review(flags, callerCwd)
      default:
        throw new Error(`Unknown noop-orch command: ${command || '(none)'}. See noop-orch help.`)
    }
  }

  /** Every member carries a concrete accountRef; the runtime refuses a Codex thread without one. */
  #accountRefFor(agentId: DesktopLocalAgentId): string {
    return this.#hooks?.defaultAccountRef?.(agentId) ?? defaultAccountRefForAgent(agentId)
  }

  // ---- callers ----

  /** Who is calling: its thread, its live party (leader or member) and team, and the bot it is. */
  #caller(flags: CliFlags): Caller {
    const from = requireFlag(flags, 'from')
    const threadId = threadIdOfHandle(from)
    const party = this.#livePartyOfThread(threadId) ?? null
    const team = party ? this.#requireTeamById(party.teamId) : null
    const botId = party?.botId ?? this.#bots?.threadBotId(threadId) ?? null
    return { from, threadId, party, team, botId, role: party?.role ?? 'leader' }
  }

  /** Members cannot recruit, stop, or create bots. */
  #assertLeader(caller: Caller, action: string) {
    if (caller.role === 'member') {
      throw new Error(
        `You are ${caller.party!.name}, a team member; members cannot ${action}. ` +
          'Do the work yourself, or ask your leader: noop-orch send --to leader --body "<question>" --question.'
      )
    }
  }

  #requireTeam(caller: Caller): TeamRecord {
    if (!caller.team) throw new Error('You are not in a team. A leader starts one with noop-orch recruit.')
    return caller.team
  }

  #requireBots(): OrchestrationBots {
    if (!this.#bots) throw new Error('Bots are not available in this Noop build.')
    return this.#bots
  }

  async #requireBot(ref: string): Promise<BotRecord> {
    const bot = await this.#requireBots().resolveBot(ref)
    if (!bot || bot.temporary) throw new Error(`No bot "${ref}". See noop-orch bots.`)
    return bot
  }

  #availability(bot: BotRecord): 'ready' | 'unavailable' {
    return (this.#hooks?.availableAgentIds() ?? []).includes(bot.harness) ? 'ready' : 'unavailable'
  }

  // ---- commands ----

  async #schedule(action: string, flags: CliFlags): Promise<Receipt> {
    const caller = this.#caller(flags)
    this.#assertLeader(caller, 'manage schedules')
    const schedules = this.#requireHooks().schedules
    if (!schedules || !caller.botId) throw new Error('Schedules require a Noop bot chat.')
    const { threadId } = caller
    const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone
    if (action === 'list') return { now: now(), timeZone, rows: schedules.list(threadId) }
    if (action === 'pause' || action === 'resume') {
      const id = requireFlag(flags, 'id')
      const row = schedules.list(threadId).find(schedule => schedule.id === id)
      if (!row) throw new Error('Schedule not found in this chat.')
      const saved = await schedules.save({ ...row, enabled: action === 'resume' })
      return { id, enabled: saved.enabled, time: saved.time, timeZone }
    }
    if (action === 'remove') {
      const id = requireFlag(flags, 'id')
      await schedules.remove(id, threadId)
      return { removed: id }
    }
    if (action !== 'add') throw new Error('Usage: noop-orch schedule add|list|pause|resume|remove. See noop-orch help.')
    const daily = optionalFlag(flags, 'daily')
    const at = optionalFlag(flags, 'at')
    const time = daily ?? at
    if (!time || (daily && at) || isDailyTime(time) !== Boolean(daily)) {
      throw new Error('Choose either --daily HH:mm or --at <ISO timestamp with time zone>.')
    }
    const row = await schedules.save({ threadId, time, text: requireFlag(flags, 'body'), enabled: true })
    return { id: row.id, time: row.time, timeZone, repeats: daily ? 'daily' : 'once', body: row.text }
  }

  async #botsCommand(flags: CliFlags): Promise<Receipt> {
    const caller = this.#caller(flags)
    this.#assertLeader(caller, 'recruit')
    const { bots } = await this.#requireBots().bots.list()
    const inTeam = new Map(
      caller.team ? this.#liveMembers(caller.team).map((p) => [p.botId, p.name] as const) : []
    )
    // The caller's own row: the agent this session runs on, not its bot's default harness.
    const callerAgent = await this.#threadAgentId(caller.threadId)
    const rows = bots
      .filter((bot) => !bot.temporary && bot.recruitable)
      .map((bot) => ({
        botId: bot.botId,
        name: bot.name,
        harness: bot.botId === caller.botId ? (callerAgent ?? bot.harness) : bot.harness,
        availability: this.#availability(bot),
        capabilities: bot.capabilities,
        charter: truncateMiddle(bot.charter, 300),
        inTeam: inTeam.get(bot.botId) ?? null,
        you: bot.botId === caller.botId ? true : null,
      }))
    return { count: rows.length, rows, next: NEXT.bots }
  }

  async #recruit(flags: CliFlags): Promise<Receipt> {
    const hooks = this.#requireHooks()
    const bots = this.#requireBots()
    const caller = this.#caller(flags)
    this.#assertLeader(caller, 'recruit')
    const task = requireFlag(flags, 'task').trim()
    const botRef = optionalFlag(flags, 'bot')
    const agentFlag = optionalFlag(flags, 'agent')
    const repo = optionalFlag(flags, 'repo')
    if (botRef && agentFlag) throw new Error('recruit takes --bot or --agent, not both.')
    if (!botRef && !agentFlag && !repo) throw new Error('recruit needs --bot <id|name> (see noop-orch bots) or --agent <agent>.')
    if (repo) {
      if (!hooks.workerWorktrees || !hooks.worktreesRoot) throw new Error('--repo is not available in this Noop build.')
      if (!path.isAbsolute(repo)) throw new Error(`--repo must be an absolute path: ${repo}`)
      if (!(await stat(repo).catch(() => null))?.isDirectory()) throw new Error(`--repo is not an existing directory: ${repo}`)
    }
    if (agentFlag && !isDesktopLocalAgentId(agentFlag)) throw new Error(`Unknown agent: ${agentFlag}`)
    if (!agentFlag && (optionalFlag(flags, 'name') || optionalFlag(flags, 'charter'))) {
      throw new Error('--name and --charter are for --agent; a bot recruited with --bot keeps its own.')
    }

    const leaderThreadId = caller.threadId
    const leaderBotId = caller.team ? this.#leaderOf(caller.team).botId : caller.botId
    if (!leaderBotId) throw new Error('This session is not a bot, so it cannot lead a team.')
    const parties = caller.team ? this.#partiesOf(caller.team) : []
    const leaderName = caller.team ? this.#leaderOf(caller.team).name : await this.#botName(leaderBotId)
    const takenNames = new Set(
      [leaderName, ...parties.filter((p) => isLive(p)).map((p) => p.name)].map((n) => n.toLowerCase())
    )
    const assertNameFree = (name: string) => {
      if (RESERVED_NAMES.has(name.trim().toLowerCase())) throw new Error(`"${name}" is reserved; pick another name.`)
      if (takenNames.has(name.trim().toLowerCase())) throw new Error(`"${name}" is already in your team; pick another name.`)
    }

    let bot: BotRecord
    let partyName: string
    let temporary = false
    if (!botRef && !agentFlag) {
      // --repo alone: a copy of the caller's own bot, under a name of its own.
      bot = await this.#requireBot(leaderBotId)
      partyName = `${bot.name}-worker`
      for (let n = 2; takenNames.has(partyName.toLowerCase()); n += 1) partyName = `${bot.name}-worker-${n}`
    } else if (botRef) {
      bot = await this.#requireBot(botRef)
      if (!bot.recruitable) {
        throw new Error(`Bot ${bot.name} (${bot.botId}) is not recruitable: the user turned off recruiting for it.`)
      }
      if (bot.botId === leaderBotId) throw new Error(`${bot.name} is you; recruit another bot.`)
      const already = parties.find((p) => p.role === 'member' && p.botId === bot.botId && isLive(p))
      if (already) {
        throw new Error(
          `${already.name} is already in your team. Give it more work instead: noop-orch send --to ${already.name} --body "<work>"`
        )
      }
      assertNameFree(bot.name)
      partyName = bot.name
    } else {
      const agent = agentFlag as DesktopLocalAgentId
      const name = optionalFlag(flags, 'name')?.trim() ?? (await this.#autoName(parties, agent))
      assertNameFree(name)
      bot = await bots.createBot({
        name,
        charter: optionalFlag(flags, 'charter') ?? '',
        harness: agent,
        createdBy: `bot:${leaderBotId}`,
        recruitable: false,
        temporary: true,
      })
      partyName = bot.name
      temporary = true
    }

    let workFolder: WorkFolder | undefined
    if (repo) {
      try {
        workFolder = await resolveWorkFolder({
          dir: repo,
          botId: bot.botId,
          worktrees: await hooks.workerWorktrees!(),
          worktreesRoot: hooks.worktreesRoot!(),
        })
      } catch (error) {
        if (temporary) await bots.deleteTemporaryBot(bot.botId).catch((e) => console.error('[orchestration] failed to delete temporary bot', e))
        throw error
      }
    }

    const team = caller.team ?? (await this.#createTeam(leaderThreadId, leaderBotId, leaderName))
    const { agent, accountRef, modelRef, inheritedModelRef } = await this.#memberModel(bot, leaderThreadId)
    const party: PartyRecord = {
      name: partyName,
      teamId: team.teamId,
      role: 'member',
      botId: bot.botId,
      temporary,
      agentId: agent,
      modelRef,
      accountRef,
      threadId: null,
      // Set to the member bot's own project before launch, a member in a work folder included (it only runs there).
      projectId: '',
      ...(workFolder ? { workFolder } : {}),
      lifecycle: 'starting',
      assignment: null,
      lastError: null,
      report: null,
      deliveries: 0,
      lastFinishedStopKey: null,
      limitedUntil: null,
      createdAt: now(),
      updatedAt: now(),
    }
    this.#state.members.push(party)
    // The assignment is the member's first message; it is delivered as its first turn.
    const assignment = this.#appendMessage(team, {
      from: LEADER,
      to: party.name,
      kind: 'assignment',
      body: task,
      recipients: [party.name],
    })
    await this.#commit()
    await hooks.watchThread(leaderThreadId).catch((error) =>
      console.error('[orchestration] failed to watch leader thread', error)
    )

    const where = {
      folder: workFolder?.folder ?? null,
      branch: workFolder?.branch ?? null,
      repoRoot: workFolder?.repoRoot ?? null,
    }
    const failedStage = await this.#launchMember(team, party, [assignment])
    if (failedStage) {
      return {
        name: party.name,
        team: team.teamId,
        state: 'failed',
        failedStage,
        lastError: party.lastError,
        ...where,
        next: 'Nothing was started. Fix the cause in lastError before you recruit again, or tell the user.',
      }
    }
    return {
      name: party.name,
      team: team.teamId,
      state: 'ready',
      bot: bot.botId,
      temporary,
      agent,
      model: modelRef,
      modelFrom: inheritedModelRef && modelRef === inheritedModelRef ? 'leader' : null,
      ...where,
      next: NEXT.recruited,
    }
  }

  #teamCommand(flags: CliFlags): Receipt {
    const caller = this.#caller(flags)
    const team = this.#requireTeam(caller)
    return {
      team: team.teamId,
      you: caller.party!.name,
      loopHeld: team.loopHeld ? true : null,
      rows: this.#partiesOf(team).map((p) => ({
        name: p.name,
        role: p.role,
        address: addressOf(p),
        bot: p.botId,
        temporary: p.temporary ? true : null,
        agent: p.agentId,
        status: this.#statusOf(p),
        assignment: p.assignment ? truncateMiddle(p.assignment, 200) : null,
        lastError: p.lastError,
      })),
    }
  }

  async #send(flags: CliFlags): Promise<Receipt> {
    const caller = this.#caller(flags)
    const team = this.#requireTeam(caller)
    const me = addressOf(caller.party!)
    const to = requireFlag(flags, 'to').trim()
    const body = requireFlag(flags, 'body')
    const question = flags.question === true
    let recipients: string[]
    let target: PartyRecord | null = null
    if (to.toLowerCase() === USER) {
      throw new Error(
        caller.role === 'leader'
          ? 'There is no --to user: answer the user in your own chat.'
          : 'There is no --to user: members never message the user. The user reads the team channel (--to team); tell the leader what the user needs to know.'
      )
    }
    if (to.toLowerCase() === TEAM) {
      recipients = this.#liveParties(team).map(addressOf).filter((a) => a !== me)
      if (recipients.length === 0) throw new Error('Nobody else is in the team.')
    } else {
      target = this.#resolveName(team, to)
      if (addressOf(target) === me) throw new Error('That is you; send to another name, leader, or team.')
      recipients = [addressOf(target)]
    }
    const message = this.#appendMessage(team, {
      from: me,
      to: target ? addressOf(target) : TEAM,
      kind: question ? 'question' : 'message',
      body,
      recipients,
    })
    await this.#commit()
    await this.#flush(team, message)
    return { messageId: message.messageId, to: message.to, next: question ? NEXT.questionSent : NEXT.sent }
  }

  async #reply(flags: CliFlags): Promise<Receipt> {
    const caller = this.#caller(flags)
    const team = this.#requireTeam(caller)
    const me = addressOf(caller.party!)
    const id = requireFlag(flags, 'id')
    const original = this.#state.messages.find((m) => m.messageId === id && m.teamId === team.teamId)
    if (!original) throw new Error(`Message ${id} is not in your team.`)
    if (original.from === me) throw new Error(`Message ${id} is yours; a reply goes to its sender.`)
    // A user post is answered in the channel: members never message the user directly.
    let recipients: string[]
    let to: string
    if (original.from === USER) {
      to = TEAM
      recipients = this.#liveParties(team).map(addressOf).filter((a) => a !== me)
    } else {
      to = addressOf(this.#resolveName(team, original.from))
      recipients = [to]
    }
    const message = this.#appendMessage(team, {
      from: me,
      to,
      kind: 'message',
      body: requireFlag(flags, 'body'),
      replyTo: original.messageId,
      recipients,
    })
    await this.#commit()
    await this.#flush(team, message)
    return { messageId: message.messageId, to, next: NEXT.replySent }
  }

  /**
   * Messages delivered to the caller, plus its pending messages: a party busy in one
   * long turn would otherwise never see it. The pending messages are rendered as a
   * batch and count as delivered, so they are not delivered again at turn end.
   */
  async #inbox(flags: CliFlags): Promise<Receipt> {
    const caller = this.#caller(flags)
    const team = this.#requireTeam(caller)
    const party = caller.party!
    const me = addressOf(party)
    const limit = Number(optionalFlag(flags, 'limit') ?? 50) || 50
    const messages = this.#state.messages
      .filter(
        (m) =>
          m.teamId === team.teamId &&
          (flags.team === true || (m.recipients.includes(me) && !m.pendingFor.includes(me)))
      )
      .slice(-limit)
    return {
      count: messages.length,
      rows: messages.map((m) => ({
        messageId: m.messageId,
        from: m.from,
        to: m.to,
        kind: m.kind,
        replyTo: m.replyTo,
        mentions: m.mentions.length > 0 ? m.mentions : null,
        pendingFor: flags.team === true && this.#visiblePendingFor(m).length > 0 ? this.#visiblePendingFor(m) : null,
        body: m.body,
        createdAt: m.createdAt,
      })),
      ...(await this.#takePending(team, party)),
    }
  }

  /** The party's pending messages as a batch text, marked delivered to it. */
  async #takePending(team: TeamRecord, party: PartyRecord): Promise<{ text?: string }> {
    const me = addressOf(party)
    const holding = team.loopHeld || team.memberDeliveries >= LOOP_GUARD_LIMIT
    const pending = this.#state.messages.filter(
      (m) =>
        m.teamId === team.teamId &&
        m.pendingFor.includes(me) &&
        !(party.role === 'member' && holding && memberSent(m))
    )
    if (pending.length === 0) return {}
    const batch = [...pending.filter((m) => m.from === USER), ...pending.filter((m) => m.from !== USER)]
    for (const message of batch) message.pendingFor = message.pendingFor.filter((r) => r !== me)
    party.deliveries += 1
    if (party.role === 'member' && batch.some(memberSent)) team.memberDeliveries += 1
    await this.#commit()
    return { text: this.#batchText(team, party, batch) }
  }

  /** The caller as a member with an open assignment; `done` and `decline` need one. */
  #requireAssignedMember(caller: Caller, command: string): { team: TeamRecord; party: PartyRecord } {
    if (caller.role !== 'member') {
      throw new Error(`${command} comes only from members${caller.team ? '; you lead this team' : ''}.`)
    }
    const party = caller.party!
    if (party.assignment === null) {
      throw new Error(`You have no open assignment, so there is nothing to ${command === 'done' ? 'finish' : 'decline'}. End your turn.`)
    }
    return { team: caller.team!, party }
  }

  async #done(flags: CliFlags): Promise<Receipt> {
    const { team, party } = this.#requireAssignedMember(this.#caller(flags), 'done')
    const outcome = requireFlag(flags, 'outcome')
    if (outcome !== 'succeeded' && outcome !== 'failed') throw new Error('--outcome must be succeeded or failed.')
    const report = requireFlag(flags, 'report')
    party.report = parseWorkerReport(report)
    party.assignment = null
    party.updatedAt = now()
    const message = this.#appendMessage(team, {
      from: party.name,
      to: LEADER,
      kind: 'done',
      body: `Outcome: ${outcome}\n${report}`,
      recipients: [LEADER],
    })
    await this.#commit()
    await this.#flush(team, message)
    return {
      messageId: message.messageId,
      outcome,
      report: party.report ? 'structured' : 'unstructured',
      next: NEXT.doneRecorded,
    }
  }

  async #decline(flags: CliFlags): Promise<Receipt> {
    const { team, party } = this.#requireAssignedMember(this.#caller(flags), 'decline')
    const reason = requireFlag(flags, 'reason')
    party.assignment = null
    party.updatedAt = now()
    const message = this.#appendMessage(team, {
      from: party.name,
      to: LEADER,
      kind: 'decline',
      body: reason,
      recipients: [LEADER],
    })
    await this.#commit()
    await this.#flush(team, message)
    return { messageId: message.messageId, next: NEXT.declineRecorded }
  }

  /** `stop <name> | --all [--reason]`: the team ends when no member is left. */
  async #stop(args: string[], flags: CliFlags): Promise<Receipt> {
    const caller = this.#caller(flags)
    this.#assertLeader(caller, 'stop members')
    const reason = optionalFlag(flags, 'reason') ?? null
    const team = caller.team
    let stopping: PartyRecord[]
    if (flags.all === true) {
      stopping = team ? this.#liveMembers(team) : []
    } else {
      const name = args[0]?.trim()
      if (!name) throw new Error('Usage: noop-orch stop <name> | --all [--reason <text>]')
      const target = this.#resolveName(this.#requireTeam(caller), name)
      if (target.role === 'leader') throw new Error('You cannot stop yourself; stop your members.')
      stopping = [target]
    }
    await this.#stopParties(stopping)
    const ended = team !== null && this.#liveMembers(team).length === 0
    if (ended) await this.#endTeam(team)
    return {
      stopped: stopping.length,
      reason,
      teamEnded: ended ? true : null,
      rows: stopping.map((p) => ({ name: p.name, status: this.#statusOf(p) })),
      next: NEXT.stopped,
    }
  }

  async #whoami(flags: CliFlags): Promise<Receipt> {
    const caller = this.#caller(flags)
    return {
      handle: caller.from,
      threadId: caller.threadId,
      agent: await this.#threadAgentId(caller.threadId),
      role: caller.role,
      botId: caller.botId,
      botName: caller.party?.name ?? (caller.botId ? await this.#botName(caller.botId) : null),
      team: caller.team?.teamId ?? null,
      leader: caller.role === 'member' && caller.team ? this.#leaderOf(caller.team).name : null,
    }
  }

  async #botCreate(flags: CliFlags): Promise<Receipt> {
    const caller = this.#caller(flags)
    this.#assertLeader(caller, 'create bots')
    const harness = requireFlag(flags, 'harness')
    if (!isDesktopLocalAgentId(harness)) throw new Error(`Unknown harness: ${harness}`)
    const bot = await this.#requireBots().createBot({
      name: requireFlag(flags, 'name'),
      charter: requireFlag(flags, 'charter'),
      harness,
      modelRef: optionalFlag(flags, 'model') ?? null,
      capabilities: capabilitiesFlag(flags) ?? [],
      ...(optionalFlag(flags, 'intro') ? { intro: optionalFlag(flags, 'intro') } : {}),
      ...(optionalFlag(flags, 'emoji') ? { emoji: optionalFlag(flags, 'emoji') } : {}),
      createdBy: caller.botId ? `bot:${caller.botId}` : 'system',
    })
    return { botId: bot.botId, name: bot.name, harness: bot.harness, createdBy: bot.createdBy, next: NEXT.botCreated }
  }

  /** `bot-update --bot <id|name> [--name] [--charter] [--intro] [--harness] [--model] [--capabilities] [--emoji]`: the app's bot edit. */
  async #botUpdate(flags: CliFlags): Promise<Receipt> {
    const caller = this.#caller(flags)
    this.#assertLeader(caller, 'update bots')
    const bot = await this.#requireBot(requireFlag(flags, 'bot'))
    const harness = optionalFlag(flags, 'harness')
    if (harness !== undefined && !isDesktopLocalAgentId(harness)) throw new Error(`Unknown harness: ${harness}`)
    const name = optionalFlag(flags, 'name')
    const charter = optionalFlag(flags, 'charter')
    // An empty --intro clears the intro, so it is not read with optionalFlag.
    const introValue = lastValue(flags.intro)
    const intro = typeof introValue === 'string' ? introValue : undefined
    const modelRef = optionalFlag(flags, 'model')
    const capabilities = capabilitiesFlag(flags)
    const emoji = optionalFlag(flags, 'emoji')
    const patch: UpdateBotPatch = {
      ...(name !== undefined ? { name } : {}),
      ...(charter !== undefined ? { charter } : {}),
      ...(intro !== undefined ? { intro } : {}),
      ...(harness !== undefined ? { harness } : {}),
      ...(modelRef !== undefined ? { modelRef } : {}),
      ...(capabilities !== undefined ? { capabilities } : {}),
      ...(emoji !== undefined ? { emoji } : {}),
    }
    if (Object.keys(patch).length === 0) {
      throw new Error('bot-update needs at least one of --name, --charter, --intro, --harness, --model, --capabilities, --emoji.')
    }
    const updated = await this.#requireBots().updateBot(bot.botId, patch)
    return { botId: updated.botId, name: updated.name, harness: updated.harness, updated: Object.keys(patch), next: NEXT.botUpdated }
  }

  /** `labels [--set a,b]`: Noop's label list and the caller bot's labels; `--set` replaces the caller's own labels. */
  async #labels(flags: CliFlags): Promise<Receipt> {
    const caller = this.#caller(flags)
    const values = listFlag(flags, 'set')
    if (values.length === 0) {
      const bot = caller.botId ? await this.#requireBots().bots.get(caller.botId) : null
      return { labels: BOT_LABELS, yours: bot?.capabilities ?? [], guidance: BOT_LABELS_PROMPT }
    }
    if (caller.role === 'member') {
      throw new Error('A team member does not set labels: they belong to the bot across all its chats. Carry on with your assignment.')
    }
    if (!caller.botId) throw new Error('Only a bot sets labels; this chat has no bot.')
    const labels = [...new Set(values.flatMap((value) => value.split(',')).map((label) => label.trim()).filter(Boolean))]
    const unknown = labels.filter((label) => !BOT_LABELS.some((entry) => entry.label === label))
    if (unknown.length > 0) {
      throw new Error(`Unknown labels: ${unknown.join(', ')}. Run noop-orch labels to see Noop's list.`)
    }
    if (labels.length < 1 || labels.length > BOT_LABELS_PICK_MAX) {
      throw new Error(`Pick 1 to ${BOT_LABELS_PICK_MAX} labels; you gave ${labels.length}. Run noop-orch labels to see Noop's list.`)
    }
    const updated = await this.#requireBots().updateBot(caller.botId, { capabilities: labels })
    return { botId: updated.botId, name: updated.name, labels: updated.capabilities }
  }

  /** `intro [--set "<sentence>"]`: the caller bot's intro; `--set` replaces it. */
  async #intro(flags: CliFlags): Promise<Receipt> {
    const caller = this.#caller(flags)
    if (flags.set === undefined) {
      const bot = caller.botId ? await this.#requireBots().bots.get(caller.botId) : null
      return { intro: bot?.intro ?? null, guidance: BOT_INTRO_PROMPT }
    }
    if (caller.role === 'member') {
      throw new Error('A team member does not set the intro: it belongs to the bot across all its chats. Carry on with your assignment.')
    }
    if (!caller.botId) throw new Error('Only a bot sets an intro; this chat has no bot.')
    const intro = optionalFlag(flags, 'set')
    if (!intro) throw new Error('intro --set needs a sentence. Run noop-orch intro to see the guidance.')
    const updated = await this.#requireBots().updateBot(caller.botId, { intro })
    return { botId: updated.botId, name: updated.name, intro: updated.intro ?? null }
  }

  /** `handoff --bot <id|name> --task <text>`: the app's handoff, from the calling chat; nothing reports back. */
  async #handoffCommand(flags: CliFlags): Promise<Receipt> {
    const caller = this.#caller(flags)
    this.#assertLeader(caller, 'hand off work')
    const task = requireFlag(flags, 'task')
    const bot = await this.#requireBot(requireFlag(flags, 'bot'))
    const { threadId } = await this.handoff({ fromThreadId: caller.threadId, botId: bot.botId, prompt: task })
    return { threadId, botId: bot.botId, name: bot.name, next: NEXT.handedOff }
  }

  /** `memory add|patch|remove|list --layer user|bot`: a bot writes USER.md and only its own MEMORY.md. */
  async #memory(action: string, flags: CliFlags): Promise<Receipt> {
    const caller = this.#caller(flags)
    const bots = this.#requireBots()
    if (!caller.botId) {
      throw new Error('This session is not a bot, so it has no memory to write.')
    }
    const layer = requireFlag(flags, 'layer')
    if (layer !== 'user' && layer !== 'bot') throw new Error('--layer must be user or bot.')
    const target: MemoryTarget = layer === 'user' ? { layer: 'user' } : { layer: 'bot', botId: caller.botId }
    if (action === 'list') {
      const file = await bots.memory.read(target)
      return {
        layer,
        botId: target.layer === 'bot' ? target.botId : null,
        usage: file.usage,
        rows: file.entries.map((entry) => ({ id: entry.id, text: entry.text })),
      }
    }
    let operation: MemoryOperation
    if (action === 'add') operation = { action: 'add', content: requireFlag(flags, 'body') }
    else if (action === 'patch') {
      operation = { action: 'patch', oldText: requireFlag(flags, 'old'), content: requireFlag(flags, 'body') }
    } else if (action === 'remove') operation = { action: 'remove', oldText: requireFlag(flags, 'old') }
    else throw new Error('Usage: noop-orch memory add|patch|remove|list --layer user|bot [--body <text>] [--old <unique part>]')
    const result = await bots.writeMemory(target, [operation], {
      actor: { kind: 'bot', botId: caller.botId },
      ...(caller.threadId ? { threadId: caller.threadId } : {}),
    })
    // A bot's own memory shapes what it is good at, so nudge it to keep its intro current.
    const introNudge =
      result.changed && target.layer === 'bot' && caller.role !== 'member'
        ? {
            intro: 'Your memory changed. If it changes what you are good at, update your intro: noop-orch intro --set "<sentence>".',
            currentIntro: (await bots.bots.get(caller.botId))?.intro ?? 'none yet',
          }
        : {}
    return {
      saved: result.changed,
      layer,
      eventId: result.event?.id ?? null,
      usage: result.file.usage,
      next: result.changed ? NEXT.memorySaved : NEXT.memoryUnchanged,
      ...introNudge,
    }
  }

  /** `review --target uncommitted|base:<branch>|commit:<sha> (--bot <reviewer> | --agent <harness>) [--cwd <dir>]`. */
  async #review(flags: CliFlags, callerCwd: string | null): Promise<Receipt> {
    const hooks = this.#requireHooks()
    if (!hooks.runReview) throw new Error('review is not available in this Noop build.')
    const caller = this.#caller(flags)
    if (!caller.threadId) throw new Error(MISSING_HANDLE)
    const target = reviewTargetFrom(requireFlag(flags, 'target'))
    const botRef = optionalFlag(flags, 'bot')
    const agentFlag = optionalFlag(flags, 'agent')
    let harness: DesktopLocalAgentId
    let accountRef: string | null
    let modelRef = optionalFlag(flags, 'model') ?? null
    let reviewer: string | null = null
    if (botRef) {
      const bot = await this.#requireBot(botRef)
      harness = bot.harness
      accountRef = bot.accountRef ?? this.#accountRefFor(bot.harness)
      modelRef = modelRef ?? bot.modelRef
      reviewer = bot.botId
    } else if (agentFlag && isDesktopLocalAgentId(agentFlag)) {
      harness = agentFlag
      accountRef = this.#accountRefFor(agentFlag)
    } else {
      throw new Error('review needs --bot <reviewer bot> or --agent <harness>; pick one that is not your own harness.')
    }
    const { projectId } = await hooks.readThread(caller.threadId)
    const workFolder = this.workFolderOfThread(caller.threadId)
    const outcome = await hooks.runReview({
      projectId,
      harness,
      accountRef,
      modelRef,
      target,
      cwd: optionalFlag(flags, 'cwd') ?? null,
      callerCwd,
      // A member in a work folder reviews there, not in its bot's folder.
      ...(workFolder ? { workFolder } : {}),
    })
    const findings = outcome.result.findings
    return {
      target: outcome.target,
      repo: outcome.cwd,
      repoChosenBy: REVIEW_CWD_SOURCES[outcome.cwdSource],
      reviewer,
      harness: outcome.harness,
      path: outcome.path,
      truncated: outcome.truncated,
      autoAnsweredApprovals: outcome.approvals ?? null,
      verdict: outcome.result.overall_correctness,
      findings: findings.length,
      p0: findings.filter((f) => f.priority === 0).length,
      p1: findings.filter((f) => f.priority === 1).length,
      review: outcome.result,
      next: NEXT.reviewDone,
    }
  }

  /** The user stops one member from the app (`orchestration.stopParty`); same effect as the leader's `stop <name>`. */
  async stopParty(input: { teamId: string; name: string; reason?: string }): Promise<void> {
    const team = this.#findTeam(input.teamId)
    if (!team) throw new Error(`Team ${input.teamId} does not exist.`)
    if (team.endedAt) throw new Error(`Team ${input.teamId} has ended.`)
    const target = this.#resolveName(team, input.name)
    if (target.role === 'leader') throw new Error('The leader cannot be stopped; close or archive its chat to end the team.')
    await this.#stopParties([target])
    if (this.#liveMembers(team).length === 0) await this.#endTeam(team)
  }

  /**
   * The user delivers one pending message into a party's running turn
   * (`orchestration.steerPendingMessage`). It leaves the party's pending list
   * only when the steer succeeds; a failed steer throws and leaves it pending.
   */
  async steerPendingMessage(input: { messageId: string; party: string }): Promise<void> {
    const hooks = this.#requireHooks()
    if (!hooks.steerThread) throw new Error('Steering is not available.')
    const { team, party, message, me } = this.#pendingMessageFor(input)
    if (!party.threadId) throw new Error(`${party.name} has not started yet.`)
    await hooks.steerThread({ threadId: party.threadId, text: this.#batchText(team, party, [message]) })
    message.pendingFor = message.pendingFor.filter((r) => r !== me)
    await this.#commit()
  }

  /**
   * The user drops one pending message for a party (`orchestration.dropPendingMessage`).
   * If that message created the party's open assignment, the assignment goes too:
   * the member never received the work, so it owes no report on it.
   */
  async dropPendingMessage(input: { messageId: string; party: string }): Promise<void> {
    const { party, message, me } = this.#pendingMessageFor(input)
    message.pendingFor = message.pendingFor.filter((r) => r !== me)
    if (party.role === 'member' && party.assignment !== null && party.assignedSequence === message.sequence) {
      party.assignment = null
      party.assignedSequence = undefined
      party.updatedAt = now()
    }
    await this.#commit()
  }

  #pendingMessageFor(input: { messageId: string; party: string }) {
    const message = this.#state.messages.find((m) => m.messageId === input.messageId)
    if (!message) throw new Error(`Message ${input.messageId} does not exist.`)
    const team = this.#requireTeamById(message.teamId)
    if (team.endedAt) throw new Error(`Team ${team.teamId} has ended.`)
    const party = this.#resolveName(team, input.party)
    const me = addressOf(party)
    if (!this.#visiblePendingFor(message).includes(me)) throw new Error(`Message ${input.messageId} is not pending for ${party.name}.`)
    return { team, party, message, me }
  }

  // ---- turn stops and message delivery ----

  /**
   * A usage or rate limit failed the party's turn: the batch that turn carried
   * is pending again, and nothing is delivered to the party until the limit
   * lifts. A member with an open assignment is reported to its leader once.
   */
  async #holdForLimit(party: PartyRecord, batch: readonly string[], resetsAt: string | null) {
    const team = this.#requireTeamById(party.teamId)
    const me = addressOf(party)
    for (const message of this.#state.messages) {
      if (batch.includes(message.messageId) && !message.pendingFor.includes(me)) message.pendingFor.push(me)
    }
    const wasLimited = Boolean(party.limitedUntil)
    // A reset time already past would only fail the next delivery again.
    const known = resetsAt !== null && Date.parse(resetsAt) > Date.now()
    party.limitedUntil = known ? resetsAt : LIMIT_RESET_UNKNOWN
    party.updatedAt = now()
    const escalate = !wasLimited && party.role === 'member' && party.lifecycle === 'live' && party.assignment !== null
    if (escalate) {
      this.#appendMessage(team, {
        from: party.name,
        to: LEADER,
        kind: 'escalation',
        body: buildLimitEscalationBody({
          name: party.name,
          assignment: party.assignment ?? '',
          resetsAt: known ? resetsAt : null,
        }),
        recipients: [LEADER],
      })
    }
    await this.#commit()
    if (party.threadId) this.#armLimitTimer(party.threadId)
    if (escalate) await this.#drain(team.leaderThreadId)
  }

  /** (Re)arms the thread's limit timer from its party's `limitedUntil`; clears it when there is no known reset. */
  #armLimitTimer(threadId: string) {
    clearTimeout(this.#limitTimers.get(threadId))
    this.#limitTimers.delete(threadId)
    const until = this.#livePartyOfThread(threadId)?.limitedUntil
    if (!until || until === LIMIT_RESET_UNKNOWN) return
    const delay = Math.max(0, Date.parse(until) - Date.now())
    this.#limitTimers.set(
      threadId,
      setTimeout(() => {
        this.#limitTimers.delete(threadId)
        void this.#liftLimit(threadId).catch((error) =>
          console.error('[orchestration] lifting the usage limit failed', threadId, error)
        )
      }, delay)
    )
  }

  async #liftLimit(threadId: string) {
    const party = this.#livePartyOfThread(threadId)
    if (!party?.limitedUntil) return
    party.limitedUntil = null
    party.updatedAt = now()
    await this.#commit()
    await this.#drain(threadId)
  }

  async #reportTurnStop(party: PartyRecord, stopReason: OrchestrationStopReason) {
    const team = this.#requireTeamById(party.teamId)
    let stopKey: string | null = null
    if (stopReason === 'finished') {
      // A member waiting on its own question is idle on purpose.
      const me = addressOf(party)
      const open = this.#state.messages.some(
        (q) =>
          q.teamId === team.teamId &&
          q.from === me &&
          q.kind === 'question' &&
          !this.#state.messages.some((r) => r.replyTo === q.messageId)
      )
      if (open) return
      stopKey = `finished:${party.deliveries}`
      if (party.lastFinishedStopKey === stopKey) return
    }
    let lastOutput = ''
    if (party.threadId) {
      try {
        lastOutput = (await this.#requireHooks().readThread(party.threadId)).lastAssistantText
      } catch (error) {
        console.error('[orchestration] failed to read member output', error)
      }
    }
    if (stopKey) party.lastFinishedStopKey = stopKey
    this.#appendMessage(team, {
      from: party.name,
      to: LEADER,
      kind: 'escalation',
      body: buildTurnStopEscalationBody({ name: party.name, assignment: party.assignment ?? '', stopReason, lastOutput }),
      recipients: [LEADER],
    })
    await this.#commit()
    await this.#drain(team.leaderThreadId)
  }

  /**
   * The messages a party would get now: pending for it, minus member messages the loop
   * guard holds for a member, and only if something in it wakes the party (a
   * leader's FYI copy of a user post that mentions members never does).
   */
  #deliverable(party: PartyRecord): MessageRecord[] {
    const team = this.#requireTeamById(party.teamId)
    const me = addressOf(party)
    const holding = team.loopHeld || team.memberDeliveries >= LOOP_GUARD_LIMIT
    const pending = this.#state.messages.filter(
      (m) =>
        m.teamId === team.teamId &&
        m.pendingFor.includes(me) &&
        !(party.role === 'member' && holding && memberSent(m))
    )
    return pending.some((m) => !this.#isLeaderFyi(m, me)) ? pending : []
  }

  /** Recipients that still owe the message an action: the leader's FYI copy of a user post never does. */
  #visiblePendingFor(message: TeamMessage): string[] {
    return message.pendingFor.filter((r) => !this.#isLeaderFyi(message, r))
  }

  #isLeaderFyi(message: TeamMessage, recipient: string): boolean {
    return recipient === LEADER && message.from === USER && message.mentions.length > 0 && !message.mentions.includes(LEADER)
  }

  /** Delivers after a new message: a leader or user message may also release messages the loop guard held. */
  async #flush(team: TeamRecord, message: MessageRecord) {
    if (!memberSent(message)) {
      await this.#drainTeam(team)
      return
    }
    for (const recipient of message.recipients) {
      const party = this.#liveParties(team).find((p) => addressOf(p) === recipient)
      if (party) await this.#drainParty(party)
    }
  }

  async #drainTeam(team: TeamRecord) {
    for (const party of this.#liveParties(team)) await this.#drainParty(party)
  }

  /**
   * Delivers a live party's pending messages. A member the user added but never
   * started has no thread yet: it is launched with those messages as its first turn.
   */
  async #drainParty(party: PartyRecord) {
    if (party.threadId) {
      await this.#drain(party.threadId)
      return
    }
    const key = `launch:${party.teamId}:${party.name}`
    const previous = this.#deliveryChains.get(key) ?? Promise.resolve()
    const next = previous.then(() =>
      this.#launchOnDelivery(party).catch((error) =>
        console.error(`[orchestration] launching ${party.name} on delivery failed`, error)
      )
    )
    this.#deliveryChains.set(key, next)
    await next
  }

  async #launchOnDelivery(party: PartyRecord) {
    // An earlier launch in this chain already started it.
    if (party.threadId) {
      await this.#drain(party.threadId)
      return
    }
    if (!isLive(party) || !this.#hooks) return
    const pending = this.#deliverable(party)
    if (pending.length === 0) return
    // User posts head the batch.
    const batch = [...pending.filter((m) => m.from === USER), ...pending.filter((m) => m.from !== USER)]
    await this.#launchMember(this.#requireTeamById(party.teamId), party, batch)
  }

  /** Delivers all of a thread's pending messages as one turn, once the thread is idle. */
  async #drain(threadId: string) {
    const previous = this.#deliveryChains.get(threadId) ?? Promise.resolve()
    const next = previous.then(() =>
      this.#deliverBatch(threadId).catch((error) =>
        console.error(`[orchestration] delivery to thread ${threadId} failed`, error)
      )
    )
    this.#deliveryChains.set(threadId, next)
    await next
  }

  async #deliverBatch(threadId: string) {
    const party = this.#livePartyOfThread(threadId)
    // A party at its usage limit gets nothing until the limit lifts; its messages stay pending.
    if (!party || party.lifecycle === 'starting' || party.limitedUntil || !this.#hooks) return
    const team = this.#requireTeamById(party.teamId)
    const me = addressOf(party)
    if (
      party.role === 'member' &&
      !team.loopHeld &&
      team.memberDeliveries >= LOOP_GUARD_LIMIT &&
      this.#state.messages.some((m) => m.teamId === team.teamId && m.pendingFor.includes(me) && memberSent(m))
    ) {
      // Loop guard: hold member-to-member messages and wake the leader once.
      team.loopHeld = true
      const held = this.#state.messages.find((m) => m.teamId === team.teamId && m.pendingFor.includes(me) && memberSent(m))!
      this.#appendMessage(team, {
        from: held.from,
        to: LEADER,
        kind: 'escalation',
        body: buildLoopGuardEscalationBody({ limit: LOOP_GUARD_LIMIT }),
        recipients: [LEADER],
      })
      await this.#commit()
      if (team.leaderThreadId !== threadId) await this.#drain(team.leaderThreadId)
    }
    const pending = this.#deliverable(party)
    if (pending.length === 0) return
    // User posts head the batch.
    const batch = [...pending.filter((m) => m.from === USER), ...pending.filter((m) => m.from !== USER)]
    try {
      await this.#hooks.watchThread(threadId)
      if (this.#userTurnsStarting.has(threadId)) return
      const thread = await this.#hooks.readThread(threadId)
      if (thread.busy) return
      // The user may have started a turn while the thread was being read.
      if (this.#userTurnsStarting.has(threadId)) return
      await this.#hooks.sendToThread({
        threadId,
        text: this.#batchText(team, party, batch),
      })
    } catch (error) {
      // Left pending; retried on the thread's next turn settle and on resume().
      console.error(`[orchestration] failed to deliver ${batch.map((m) => m.messageId).join(', ')} to thread ${threadId}`, error)
      return
    }
    for (const message of batch) message.pendingFor = message.pendingFor.filter((r) => r !== me)
    party.lastBatch = batch.map((m) => m.messageId)
    party.deliveries += 1
    if (party.role === 'member' && batch.some(memberSent)) team.memberDeliveries += 1
    await this.#commit()
  }

  #batchText(team: TeamRecord, party: PartyRecord, messages: readonly MessageRecord[]): string {
    return formatTeamBatch({
      you: addressOf(party),
      roster: this.#liveParties(team).map((p) => ({
        name: p.name,
        role: p.role,
        agentId: p.agentId,
        status: this.#statusOf(p),
        temporary: p.temporary,
      })),
      messages: messages.map((m) => {
        let notes: string[] | undefined
        let outcome = ''
        if (m.kind === 'done') {
          const [first, ...rest] = m.body.split('\n')
          outcome = first?.replace(/^Outcome:\s*/, '') ?? ''
          notes = formatReportSummary(parseWorkerReport(rest.join('\n')), outcome)
        }
        if (addressOf(party) === LEADER && memberSent(m)) {
          const sender = this.#partiesOf(team).filter((p) => p.name === m.from).at(-1)
          const next = formatLeaderNextStep({
            kind: m.kind,
            outcome,
            name: m.from,
            messageId: m.messageId,
            ...(sender?.workFolder ? { workFolder: sender.workFolder } : {}),
          })
          if (next.length > 0) notes = [...(notes ?? []), ...next]
        }
        return { ...m, ...(notes ? { notes } : {}) }
      }),
    })
  }

  /**
   * A member's agent, account and model. With no bot model, a member on the
   * leader's own agent runs on the leader's model, so a leader on a cheap model
   * does not spawn members on the CLI default.
   */
  async #memberModel(bot: BotRecord, leaderThreadId: string) {
    const hooks = this.#requireHooks()
    const agent = bot.harness as DesktopLocalAgentId
    const accountRef = bot.accountRef ?? this.#accountRefFor(agent)
    const inheritedModelRef = bot.modelRef ? null : await this.#leaderModelFor(leaderThreadId, agent)
    const modelRef = resolveUnblockedModelRef(
      agent,
      bot.modelRef ?? inheritedModelRef ?? hooks.defaultModelRef?.(agent),
      hooks.claudeModels?.(accountRef) ?? [],
      hooks.cliModels?.(agent) ?? []
    )
    return { agent, accountRef, modelRef, inheritedModelRef }
  }

  /**
   * Starts a member's session with `batch` as its first turn: its bot digest
   * plus the member role rules, its ai-memory home, its own bot folder. Recruit
   * launches at once; a member the user added launches on its first delivery.
   * Returns null once started, or the stage that failed (the party is then failed
   * and the batch dropped for it).
   */
  async #launchMember(team: TeamRecord, party: PartyRecord, batch: readonly MessageRecord[]): Promise<string | null> {
    const hooks = this.#requireHooks()
    const bots = this.#requireBots()
    const me = addressOf(party)
    let stage = 'bot'
    try {
      const instructions = await bots.digestFor(
        party.botId,
        buildMemberRoleRules({ name: party.name, leaderName: this.#leaderOf(team).name, workFolder: party.workFolder ?? null })
      )
      const aiMemoryEnv = await bots.aiMemoryEnvFor(party.botId)
      const harnessConfig = (await bots.bots.get(party.botId))?.harnessConfig
      stage = 'folder'
      // Every bot's chat belongs to its own project, a recruited member (temporary
      // or not) included. It runs in the bot's folder, unless it was recruited into
      // a work folder (`--repo`): then it runs there and still belongs to the bot.
      party.projectId = await hooks.ensureBotProject(party.botId)
      stage = 'launch'
      const { threadId } = await hooks.launchWorkerSession({
        projectId: party.projectId,
        cwd: party.workFolder?.folder ?? null,
        accountRef: party.accountRef,
        modelRef: party.modelRef,
        prompt: this.#batchText(team, party, batch),
        idempotencyKey: `team-${team.teamId}-${randomUUID().slice(0, 8)}`,
        watch: true,
        instructions,
        ...(harnessConfig ? { harnessConfig } : {}),
        ...(aiMemoryEnv ? { aiMemoryEnv } : {}),
      })
      party.threadId = threadId
      await bots.setThreadBot(threadId, party.botId)
      const first = batch[0]?.body ?? ''
      if (teamMessageBatchCount(first) === null) {
        await this.#pinTitle(threadId, `${party.name}: ${first.trim().split('\n', 1)[0]}`)
      }
      for (const message of batch) message.pendingFor = message.pendingFor.filter((r) => r !== me)
      party.lastBatch = batch.map((m) => m.messageId)
      party.deliveries += 1
      if (batch.some(memberSent)) team.memberDeliveries += 1
      if (party.lifecycle === 'starting') party.lifecycle = 'live'
      party.updatedAt = now()
      await this.#commit()
      return null
    } catch (error) {
      party.lifecycle = 'failed'
      party.lastError = error instanceof Error ? error.message : String(error)
      party.updatedAt = now()
      for (const message of batch) message.pendingFor = message.pendingFor.filter((r) => r !== me)
      if (party.temporary) {
        await bots.deleteTemporaryBot(party.botId).catch((e) => console.error('[orchestration] failed to delete temporary bot', e))
      }
      await this.#commit()
      return stage
    }
  }

  // ---- team state ----

  async #createTeam(leaderThreadId: string, botId: string, name: string): Promise<TeamRecord> {
    const thread = await this.#requireHooks().readThread(leaderThreadId)
    const agentId = agentIdOfThread(thread) ?? 'codex'
    const team: TeamRecord = {
      teamId: `team-${randomUUID().slice(0, 8)}`,
      leaderThreadId,
      projectId: thread.projectId,
      createdAt: now(),
      endedAt: null,
      loopHeld: false,
      memberDeliveries: 0,
    }
    this.#state.teams.unshift(team)
    await this.#pinTitle(leaderThreadId, thread.title?.trim() ? thread.title : thread.preview)
    this.#state.members.push({
      name,
      teamId: team.teamId,
      role: 'leader',
      botId,
      temporary: false,
      agentId,
      modelRef: thread.modelRef ?? null,
      accountRef: thread.accountRef ?? null,
      threadId: leaderThreadId,
      projectId: thread.projectId,
      lifecycle: 'live',
      assignment: null,
      lastError: null,
      report: null,
      deliveries: 0,
      lastFinishedStopKey: null,
      limitedUntil: null,
      createdAt: now(),
      updatedAt: now(),
    })
    return team
  }

  /** The agent a thread actually runs on (its harness), not its bot's default. */
  async #threadAgentId(threadId: string): Promise<DesktopLocalAgentId | null> {
    if (!this.#hooks) return null
    return agentIdOfThread(await this.#hooks.readThread(threadId))
  }

  /** Settles members as stopped, then interrupts their turns. */
  async #stopParties(parties: PartyRecord[]) {
    if (parties.length === 0) return
    for (const party of parties) {
      party.lifecycle = 'stopped'
      party.updatedAt = now()
    }
    await this.#commit()
    const hooks = this.#requireHooks()
    for (const party of parties) {
      if (!party.threadId) continue
      await hooks.interruptThread(party.threadId).catch((error) =>
        console.error('[orchestration] failed to interrupt member thread', party.threadId, error)
      )
    }
  }

  /** Ends a team: its leader party stops, undelivered messages are dropped, and its temporary bots are deleted with their memory. */
  async #endTeam(team: TeamRecord) {
    team.endedAt = now()
    for (const party of this.#partiesOf(team)) {
      if (party.role === 'leader') {
        party.lifecycle = 'stopped'
        party.updatedAt = now()
      }
    }
    for (const message of this.#state.messages) {
      if (message.teamId === team.teamId) message.pendingFor = []
    }
    await this.#commit()
    for (const party of this.#partiesOf(team)) {
      if (!party.temporary || !this.#bots) continue
      await this.#bots.deleteTemporaryBot(party.botId).catch((error) =>
        console.error('[orchestration] failed to delete temporary bot', party.botId, error)
      )
    }
  }

  #appendMessage(
    team: TeamRecord,
    input: {
      from: string
      to: string
      kind: TeamMessageKind
      body: string
      replyTo?: string | null
      mentions?: string[]
      recipients: string[]
    }
  ): MessageRecord {
    // Any leader or user message resets the loop guard.
    if (input.from === LEADER || input.from === USER) {
      team.loopHeld = false
      team.memberDeliveries = 0
    }
    this.#state.sequence += 1
    const message: MessageRecord = {
      messageId: `msg-${randomUUID().slice(0, 8)}`,
      sequence: this.#state.sequence,
      teamId: team.teamId,
      from: input.from,
      to: input.to,
      kind: input.kind,
      body: input.body,
      replyTo: input.replyTo ?? null,
      mentions: input.mentions ?? [],
      pendingFor: [...input.recipients],
      recipients: [...input.recipients],
      createdAt: now(),
    }
    this.#state.messages.push(message)
    this.#assignFrom(team, message)
    return message
  }

  /**
   * The one place a member's obligation to report is created: a leader or
   * user message addressed to a member (a direct message, or a user post that
   * @-mentions it) that is not a question, nor a reply to the member's own
   * question, becomes the assignment of a member that has none. `done` and
   * `decline` clear it.
   */
  #assignFrom(team: TeamRecord, message: MessageRecord) {
    if (memberSent(message) || (message.kind !== 'message' && message.kind !== 'assignment')) return
    const repliedTo = message.replyTo ? this.#state.messages.find((m) => m.messageId === message.replyTo) : undefined
    for (const party of this.#liveMembers(team)) {
      const me = addressOf(party)
      if (party.assignment !== null || !message.recipients.includes(me)) continue
      if (message.to !== me && !message.mentions.includes(me)) continue
      if (repliedTo?.from === me && repliedTo.kind === 'question') continue
      party.assignment = message.body
      party.assignedSequence = message.sequence
      party.updatedAt = now()
    }
  }

  /** Lifecycle as stored; working/idle from the runtime's turn events. */
  #statusOf(party: PartyRecord): TeamPartyStatus {
    if (party.lifecycle !== 'live') return party.lifecycle
    if (party.threadId === null) return 'not started'
    return this.#runningThreads.has(party.threadId) ? 'working' : 'idle'
  }

  /** A party by name inside one team: `leader` (or the leader's name), or a live member. */
  #resolveName(team: TeamRecord, name: string): PartyRecord {
    const wanted = name.trim().replace(/^@/, '').toLowerCase()
    const parties = this.#partiesOf(team)
    const leader = this.#leaderOf(team)
    if (wanted === LEADER || wanted === leader.name.toLowerCase()) return leader
    const live = parties.find((p) => p.role === 'member' && isLive(p) && p.name.toLowerCase() === wanted)
    if (live) return live
    const gone = parties.find((p) => p.role === 'member' && p.name.toLowerCase() === wanted)
    if (gone) throw new Error(`${gone.name} is ${gone.lifecycle}; it is no longer in the team.`)
    const names = this.#liveMembers(team).map((p) => p.name)
    throw new Error(
      `No "${name}" in your team. Use leader, team, or a member: ${names.length > 0 ? names.join(', ') : '(none)'}.`
    )
  }

  /** `<agent>-<n>`, unused in the team and in the bot store. */
  async #autoName(parties: readonly PartyRecord[], agent: DesktopLocalAgentId): Promise<string> {
    const { bots } = await this.#requireBots().bots.list()
    const taken = new Set([...parties.map((p) => p.name), ...bots.map((b) => b.name)].map((n) => n.toLowerCase()))
    for (let n = 1; ; n += 1) {
      const name = `${agent}-${n}`
      if (!taken.has(name)) return name
    }
  }

  async #botName(botId: string): Promise<string> {
    return (await this.#bots?.bots.get(botId).catch(() => null))?.name ?? botId
  }

  /** The leader thread's modelRef when it runs on `agent`; null when unknown or another agent. */
  async #leaderModelFor(leaderThreadId: string, agent: DesktopLocalAgentId): Promise<string | null> {
    try {
      const leader = await this.#requireHooks().readThread(leaderThreadId)
      const modelRef = leader.modelRef?.trim()
      if (!modelRef || !leader.accountRef) return null
      return agentIdOfAccountRef(leader.accountRef) === agent ? modelRef : null
    } catch (error) {
      console.error('[orchestration] failed to read the leader model', error)
      return null
    }
  }

  #findTeam(teamId: string): TeamRecord | undefined {
    return this.#state.teams.find((t) => t.teamId === teamId)
  }

  #requireTeamById(teamId: string): TeamRecord {
    const team = this.#findTeam(teamId)
    if (!team) throw new Error(`Team ${teamId} does not exist.`)
    return team
  }

  #activeTeamOfLeader(threadId: string): TeamRecord | undefined {
    return this.#state.teams.find((t) => t.leaderThreadId === threadId && !t.endedAt)
  }

  /** The live party (leader or member) a thread is, in an active team. */
  #livePartyOfThread(threadId: string): PartyRecord | undefined {
    return this.#state.members.find(
      (p) => p.threadId === threadId && isLive(p) && !this.#findTeam(p.teamId)?.endedAt
    )
  }

  #partiesOf(team: TeamRecord): PartyRecord[] {
    return this.#state.members.filter((p) => p.teamId === team.teamId)
  }

  #liveParties(team: TeamRecord): PartyRecord[] {
    return this.#partiesOf(team).filter(isLive)
  }

  #liveMembers(team: TeamRecord): PartyRecord[] {
    return this.#liveParties(team).filter((p) => p.role === 'member')
  }

  #leaderOf(team: TeamRecord): PartyRecord {
    return this.#partiesOf(team).find((p) => p.role === 'leader')!
  }

  #requireHooks(): OrchestrationActionHooks {
    if (!this.#hooks) throw new Error('Orchestration hooks are not ready.')
    return this.#hooks
  }

  async #commit() {
    await mkdir(path.dirname(this.#stateFile), { recursive: true, mode: 0o700 })
    await writeFile(this.#stateFile, `${JSON.stringify(this.#state, null, 2)}\n`, {
      encoding: 'utf8',
      mode: 0o600,
    })
    this.#onChange(this.snapshot())
  }

  /**
   * The handle reaches every process the harness spawns for the thread,
   * including its own subagents and background agents (Codex's memory
   * consolidation sub-agent ran `noop-orch worker-start` after the user's turn
   * had completed). A mutating command must come from the chat's main agent,
   * during a turn Noop started (user turn, message wake, follow-up). The proof is
   * native to each harness; missing or ambiguous proof is a denial.
   */
  async #requireMainAgent(handle: string, command: string, native: NativeCallerIdentity): Promise<GuardThread> {
    const threadId = threadIdOfHandle(handle)
    const thread = await this.#requireHooks().readThread(threadId)
    if (!thread.busy) {
      throw new Error(`noop-orch: ${handle} has no active turn; background agents cannot act for this chat.`)
    }
    const denied = await this.#mainAgentDenial(threadId, thread, command, native)
    if (denied === null) return thread
    // Audit line: ids only, never a nonce or other secret.
    console.warn(
      `[orchestration] main-agent guard denied ${command} for ${handle} (${thread.driverId ?? 'unknown'}): ${denied}`
    )
    throw new Error(subagentDenial(command, denied))
  }

  /** Null when `native` proves the caller is the thread's main agent, else what was detected. */
  async #mainAgentDenial(
    threadId: string,
    thread: GuardThread,
    command: string,
    native: NativeCallerIdentity
  ): Promise<string | null> {
    const harness = thread.driverId ?? null
    switch (harness) {
      case 'codex': {
        // Codex sets CODEX_THREAD_ID (the executing thread, subagents have their
        // own) and CODEX_TOOL_CALL_ID (= the commandExecution item id) for every
        // command, after the user's shell_environment_policy, so config cannot
        // override them.
        const codexThreadId = native.CODEX_THREAD_ID
        const callId = native.CODEX_TOOL_CALL_ID
        if (!codexThreadId || !callId) return 'codex call without CODEX_THREAD_ID and CODEX_TOOL_CALL_ID'
        if (!thread.nativeSessionId) return 'codex thread has no native session binding'
        if (codexThreadId !== thread.nativeSessionId) return `codex subagent ${codexThreadId}`
        const inFlight = await this.#waitForInFlightNoopOrch(threadId, thread, (c) => c.itemId === callId)
        return inFlight ? null : `codex call ${callId} is not an in-flight noop-orch command of this chat's active turn`
      }
      case 'pi': {
        // Pi's bash tool drops inherited PI_SESSION_ID and sets the executing
        // session's id; a Pi subagent is a separate `pi` process with its own session.
        const piSessionId = native.PI_SESSION_ID
        if (!piSessionId) return 'pi call without PI_SESSION_ID'
        if (!thread.nativeSessionId) return 'pi thread has no native session binding'
        if (piSessionId !== thread.nativeSessionId) return `pi subagent ${piSessionId}`
        const inFlight = await this.#waitForInFlightNoopOrch(threadId, thread, () => true)
        return inFlight ? null : "no in-flight noop-orch bash call in this chat's active turn"
      }
      case 'opencode': {
        // The OpenCode driver's shell.env plugin sets OPENCODE_SESSION_ID to the
        // executing session, only for sessions Noop bound; OpenCode task
        // subagents run in sessions of their own.
        const openCodeSessionId = native.OPENCODE_SESSION_ID
        if (!openCodeSessionId) return 'opencode call without OPENCODE_SESSION_ID'
        if (!thread.nativeSessionId) return 'opencode thread has no native session binding'
        if (openCodeSessionId !== thread.nativeSessionId) return `opencode subagent ${openCodeSessionId}`
        const inFlight = await this.#waitForInFlightNoopOrch(threadId, thread, () => true)
        return inFlight ? null : "no in-flight noop-orch bash call in this chat's active turn"
      }
      case 'claude': {
        // The Claude driver's PreToolUse hook mints a nonce only for the main
        // thread's Bash calls (`agent_id` is absent there) via /hook/claude-pre-tool-use.
        const rejected = this.#callNonces.consume(native.NOOP_ORCH_CALL, (grant) =>
          grant.threadId !== threadId || grant.harness !== 'claude'
            ? 'NOOP_ORCH_CALL of another chat'
            : grant.turnId !== null && thread.activeTurnId != null && grant.turnId !== thread.activeTurnId
              ? 'NOOP_ORCH_CALL of an earlier turn'
              : null
        )
        return rejected ? `claude subagent or unhooked call (${rejected})` : null
      }
      case 'cursor': {
        // Cursor sets CURSOR_CONVERSATION_ID per shell command to the executing
        // conversation; a Task subagent has its own. The turn's main
        // conversation is the system/init session_id the driver reported.
        const leader = this.#nativeTurnSession(threadId, thread)
        if (!leader) return "cursor turn's main conversation is unknown"
        const conversationId = native.CURSOR_CONVERSATION_ID
        if (!conversationId) return 'cursor call without CURSOR_CONVERSATION_ID'
        if (conversationId !== leader) return `cursor subagent ${conversationId}`
        if (!this.#cursorStrictGuard) {
          // Default (no hook): a forged CURSOR_CONVERSATION_ID must also ride on
          // an in-flight main-agent shell call running this subcommand. Subagent
          // shell calls never reach the parent's stream-json. Each item
          // authorizes as many calls as it has invocations of this subcommand.
          const inFlight = await this.#waitForInFlightNoopOrch(threadId, thread, (c) =>
            this.#claimCursorShellUse(threadId, thread.activeTurnId!, c, command)
          )
          return inFlight ? null : `no in-flight noop-orch ${command} shell call in this chat's active turn`
        }
        // Strict: the Noop Cursor plugin's preToolUse hook mints a nonce only
        // for the turn's main conversation.
        const rejected = this.#callNonces.consume(native.NOOP_ORCH_CALL, (grant) =>
          grant.threadId !== threadId || grant.harness !== 'cursor' || grant.nativeSessionId !== leader
            ? 'NOOP_ORCH_CALL of another conversation'
            : grant.turnId !== null && thread.activeTurnId != null && grant.turnId !== thread.activeTurnId
              ? 'NOOP_ORCH_CALL of an earlier turn'
              : null
        )
        return rejected ? `cursor call without a main-agent NOOP_ORCH_CALL (${rejected})` : null
      }
      default:
        return `${harness ?? 'unknown'} harness has no native main-agent proof; it may only run read-only commands`
    }
  }

  /** Polls the thread until an in-flight command item matching `match` invokes noop-orch. */
  async #waitForInFlightNoopOrch(
    threadId: string,
    initial: GuardThread,
    match: (command: { itemId: string; command: string }) => boolean
  ): Promise<boolean> {
    const deadline = Date.now() + this.#mainAgentProofWaitMs
    let thread = initial
    for (;;) {
      // `match` runs last and may claim the command (see #claimCursorShellUse).
      const hit = (thread.inFlightCommands ?? []).some(
        (c) => classifyNoopOrchCommand(c.command).invokes && match(c)
      )
      if (hit) return true
      if (Date.now() >= deadline) return false
      await new Promise((resolve) => setTimeout(resolve, MAIN_AGENT_PROOF_POLL_MS))
      thread = await this.#requireHooks().readThread(threadId)
      if (!thread.busy) return false
    }
  }

  /** The current turn's main native session as the driver reported it, if it is for the active turn. */
  #nativeTurnSession(threadId: string, thread: GuardThread): string | null {
    const entry = this.#nativeTurnSessions.get(threadId)
    if (!entry || !thread.activeTurnId || entry.turnId !== thread.activeTurnId) return null
    return entry.nativeSessionId
  }

  /**
   * Claims one use of an in-flight Cursor shell item for a mutating `command`
   * when the item still has an unused invocation of that subcommand.
   * Synchronous, so concurrent callers cannot both claim the last use.
   */
  #claimCursorShellUse(
    threadId: string,
    turnId: string,
    item: { itemId: string; command: string },
    command: string
  ): boolean {
    const allowed = classifyNoopOrchCommand(item.command).mutating.filter((sub) => sub === command).length
    if (allowed === 0) return false
    let entry = this.#cursorShellUses.get(threadId)
    if (!entry || entry.turnId !== turnId) {
      entry = { turnId, used: new Map() }
      this.#cursorShellUses.set(threadId, entry)
    }
    const key = `${item.itemId}\0${command}`
    const used = entry.used.get(key) ?? 0
    if (used >= allowed) return false
    entry.used.set(key, used + 1)
    return true
  }

  async #waitForNativeTurnSession(threadId: string): Promise<{ thread: GuardThread; leader: string | null }> {
    const deadline = Date.now() + this.#mainAgentProofWaitMs
    for (;;) {
      const thread = await this.#requireHooks().readThread(threadId)
      const leader = thread.busy ? this.#nativeTurnSession(threadId, thread) : null
      if (leader || !thread.busy || Date.now() >= deadline) return { thread, leader }
      await new Promise((resolve) => setTimeout(resolve, MAIN_AGENT_PROOF_POLL_MS))
    }
  }

  /**
   * `/hook/claude-pre-tool-use`: the Claude driver's in-process PreToolUse hook
   * for a Bash call that invokes noop-orch. A subagent (`agentId`) may run
   * read-only commands only; the main thread gets a one-time NOOP_ORCH_CALL
   * prefixed to its command.
   */
  async claudePreToolUse(input: {
    handle: string | null
    agentId: string | null
    toolUseId: string | null
    sessionId: string | null
    command: string
  }): Promise<{ decision: 'allow'; command?: string } | { decision: 'deny'; reason: string }> {
    const { invokes, mutating } = classifyNoopOrchCommand(input.command)
    if (!invokes || mutating.length === 0) return { decision: 'allow' }
    if (input.agentId) {
      const reason = subagentDenial(mutating[0]!, `claude subagent ${input.agentId}`)
      console.warn(`[orchestration] main-agent guard denied ${mutating[0]} for ${input.handle ?? '(no handle)'} (claude hook): claude subagent ${input.agentId}`)
      return { decision: 'deny', reason }
    }
    if (!input.handle) return { decision: 'allow' }
    const threadId = threadIdOfHandle(input.handle)
    const thread = await this.#requireHooks().readThread(threadId)
    // No nonce outside an active Claude turn; the CLI call then fails the guard itself.
    if (!thread.busy || thread.driverId !== 'claude') return { decision: 'allow' }
    const nonce = this.#callNonces.mint({
      threadId,
      harness: 'claude',
      turnId: thread.activeTurnId ?? null,
      nativeSessionId: input.sessionId,
      toolUseId: input.toolUseId,
      uses: mutating.length,
    })
    return { decision: 'allow', command: withCallNonce(input.command, nonce) }
  }

  /**
   * `/hook/cursor-pre-tool-use`: the Noop Cursor plugin's preToolUse hook
   * (`noop-orch __hook cursor-pre-tool-use` pipes Cursor's payload here).
   * Returns the hook's JSON answer.
   */
  async cursorPreToolUse(input: { handle: string | null; payload: unknown }): Promise<Record<string, unknown>> {
    const payload = isPlainRecord(input.payload) ? input.payload : {}
    const toolInput = isPlainRecord(payload.tool_input) ? payload.tool_input : {}
    const command = typeof toolInput.command === 'string' ? toolInput.command : ''
    if (payload.tool_name !== 'Shell' || !command) return { permission: 'allow' }
    const { invokes, mutating } = classifyNoopOrchCommand(command)
    if (!invokes || mutating.length === 0) return { permission: 'allow' }
    // Default mode does not load the plugin; if it runs anyway, the CLI guard decides.
    if (!this.#cursorStrictGuard) return { permission: 'allow' }
    const conversationId = typeof payload.conversation_id === 'string' ? payload.conversation_id : null
    const deny = (detail: string) => {
      const reason = subagentDenial(mutating[0]!, detail)
      console.warn(`[orchestration] main-agent guard denied ${mutating[0]} for ${input.handle ?? '(no handle)'} (cursor hook): ${detail}`)
      return { permission: 'deny', agent_message: reason, user_message: reason }
    }
    if (!input.handle) return deny('no NOOP_ORCHESTRATION_HANDLE')
    const threadId = threadIdOfHandle(input.handle)
    const { thread, leader } = await this.#waitForNativeTurnSession(threadId)
    if (!thread.busy) return deny('no active turn')
    if (thread.driverId !== 'cursor') return deny(`${thread.driverId ?? 'unknown'} thread is not a cursor thread`)
    if (!leader) return deny("cursor turn's main conversation is unknown")
    if (!conversationId || conversationId !== leader) return deny(`cursor subagent ${conversationId ?? '(no conversation id)'}`)
    const nonce = this.#callNonces.mint({
      threadId,
      harness: 'cursor',
      turnId: thread.activeTurnId ?? null,
      nativeSessionId: leader,
      toolUseId: typeof payload.tool_use_id === 'string' ? payload.tool_use_id : null,
      uses: mutating.length,
    })
    return { permission: 'allow', updated_input: { ...toolInput, command: withCallNonce(command, nonce) } }
  }

  /**
   * `/driver/turn-session`: a driver reports the native session running a
   * thread's turn (Cursor: the turn's system/init `session_id`).
   */
  recordNativeTurnSession(input: { handle: string; turnId: string; nativeSessionId: string }) {
    this.#nativeTurnSessions.set(threadIdOfHandle(input.handle), {
      turnId: input.turnId,
      nativeSessionId: input.nativeSessionId,
    })
  }

  // ---- loopback bridge + CLI ----

  async #startBridgeServer() {
    if (this.#server) return
    const server = createServer((req, res) => {
      void this.#handleHttpRequest(req, res)
    })
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', () => resolve())
    })
    const addr = server.address()
    if (!addr || typeof addr === 'string') {
      throw new Error('Failed to bind orchestration bridge port.')
    }
    this.#server = server
    this.#bridgeUrl = `http://127.0.0.1:${addr.port}`
  }

  async #handleHttpRequest(req: IncomingMessage, res: ServerResponse) {
    const respond = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' })
      res.end(JSON.stringify(body))
    }
    if (req.headers.authorization !== `Bearer ${this.#token}`) {
      respond(401, { ok: false, error: 'unauthorized' })
      return
    }
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    const routes = ['/cli', '/hook/claude-pre-tool-use', '/hook/cursor-pre-tool-use', '/driver/turn-session']
    if (req.method !== 'POST' || !routes.includes(url.pathname)) {
      respond(404, { ok: false, error: 'not_found' })
      return
    }
    try {
      const chunks: Buffer[] = []
      for await (const chunk of req) chunks.push(chunk as Buffer)
      const payload = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>
      const handle = typeof payload.handle === 'string' && payload.handle ? payload.handle : null
      const str = (value: unknown) => (typeof value === 'string' && value ? value : null)
      if (url.pathname === '/hook/claude-pre-tool-use') {
        respond(200, {
          ok: true,
          result: await this.claudePreToolUse({
            handle,
            agentId: str(payload.agentId),
            toolUseId: str(payload.toolUseId),
            sessionId: str(payload.sessionId),
            command: typeof payload.command === 'string' ? payload.command : '',
          }),
        })
        return
      }
      if (url.pathname === '/hook/cursor-pre-tool-use') {
        respond(200, { ok: true, result: await this.cursorPreToolUse({ handle, payload: payload.payload }) })
        return
      }
      if (url.pathname === '/driver/turn-session') {
        const turnId = str(payload.turnId)
        const nativeSessionId = str(payload.nativeSessionId)
        if (!handle || !turnId || !nativeSessionId) throw new Error('handle, turnId and nativeSessionId are required.')
        this.recordNativeTurnSession({ handle, turnId, nativeSessionId })
        respond(200, { ok: true, result: {} })
        return
      }
      // The caller is only ever the handle; runBridgeCli drops a `--from` flag.
      const result = await this.runBridgeCli({
        command: typeof payload.command === 'string' ? payload.command : '',
        args: Array.isArray(payload.args) ? payload.args.map(String) : [],
        flags: isPlainRecord(payload.flags) ? (payload.flags as CliFlags) : {},
        handle,
        cwd: str(payload.cwd),
        native: parseNativeIdentity(payload.native),
      })
      respond(200, { ok: true, result })
    } catch (error) {
      respond(400, { ok: false, error: error instanceof Error ? error.message : String(error) })
    }
  }

  async #writeCliShims() {
    await mkdir(this.#binDir, { recursive: true, mode: 0o700 })
    const scriptPath = path.join(this.#binDir, 'noop-orch')
    await writeFile(scriptPath, cliShim(process.execPath), { encoding: 'utf8', mode: 0o755 })
    await chmod(scriptPath, 0o755)
    // One directory serves three harnesses: Claude loads it as a local plugin
    // (`.claude-plugin/plugin.json`), Cursor loads it too (`cursor-agent
    // --plugin-dir`, which reads that manifest and discovers `skills/`), and
    // Codex takes `skills/` as an extra skills root.
    await mkdir(path.join(this.#skillsDir, '.claude-plugin'), { recursive: true, mode: 0o700 })
    await writeFile(
      path.join(this.#skillsDir, '.claude-plugin', 'plugin.json'),
      `${JSON.stringify({ name: 'noop', description: 'Noop orchestration' }, null, 2)}\n`
    )
    // `skills/` is replaced on every start, so skills Noop no longer ships disappear.
    // The bot-teams skill is skills/recruit-bots in the repo.
    await rm(path.join(this.#skillsDir, 'skills'), { recursive: true, force: true })
    const recruitDir = path.join(this.#skillsDir, 'skills', 'recruit-bots')
    await mkdir(recruitDir, { recursive: true, mode: 0o700 })
    await writeFile(path.join(recruitDir, 'SKILL.md'), RECRUIT_BOTS_SKILL_MD)
    // The Noop Cursor guard plugin (a second `cursor-agent --plugin-dir`,
    // strict mode only; written always, loaded only when
    // NOOP_CURSOR_STRICT_GUARD=1): a preToolUse hook that lets only a turn's
    // main conversation run mutating noop-orch commands. A nested directory, so
    // neither Claude nor the default Cursor plugin load its hooks/.
    // Node runs the shim directly: a hook that cannot answer blocks every tool.
    const cursorPluginDir = path.join(this.#skillsDir, CURSOR_PLUGIN_SUBDIR)
    await mkdir(path.join(cursorPluginDir, '.cursor-plugin'), { recursive: true, mode: 0o700 })
    await mkdir(path.join(cursorPluginDir, 'hooks'), { recursive: true, mode: 0o700 })
    await writeFile(
      path.join(cursorPluginDir, '.cursor-plugin', 'plugin.json'),
      `${JSON.stringify({ name: 'noop-guard', version: '1.0.0', hooks: './hooks/hooks.json' }, null, 2)}\n`
    )
    const hookCommand = `ELECTRON_RUN_AS_NODE=1 ${shellQuote(process.execPath)} ${shellQuote(scriptPath)} __hook cursor-pre-tool-use`
    await writeFile(
      path.join(cursorPluginDir, 'hooks', 'hooks.json'),
      `${JSON.stringify({ version: 1, hooks: { preToolUse: [{ command: hookCommand }] } }, null, 2)}\n`
    )
  }
}

/** Under the skills dir; in strict mode the Cursor driver also passes `--plugin-dir <skillsDir>/cursor-plugin`. */
const CURSOR_PLUGIN_SUBDIR = 'cursor-plugin'

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`
}

/**
 * `noop-orch`: a shell script that is also the Node program. The shell runs
 * line 2, which re-runs this file with the binary that runs Noop (Node, or
 * Electron as Node when the daemon runs packaged), so no `node` on PATH is
 * needed; Node reads line 2 as a string and a comment.
 */
function cliShim(execPath: string) {
  return `#!/bin/sh\n':' //; ELECTRON_RUN_AS_NODE=1 exec ${shellQuote(execPath)} "$0" "$@"\n${CLI_SCRIPT}`
}

const CLI_SCRIPT = `const urlBase = process.env.NOOP_ORCHESTRATION_URL;
const token = process.env.NOOP_ORCHESTRATION_TOKEN;
const BOOLEAN_FLAGS = new Set(["all", "team", "question", "json", "help"]);
// Kept in sync with NOOP_ORCH_TOKEN_PATTERN in orchestration-guard.ts.
const NOOP_ORCH_TOKEN = /(^|[^A-Za-z0-9_.-])noop-orch($|[^A-Za-z0-9_.-])/;
// Native caller identity, read from this process's own env (set by the
// harness per command), never from argv.
const NATIVE_KEYS = ["CODEX_THREAD_ID", "CODEX_TOOL_CALL_ID", "CODEX_SESSION_ID", "NOOP_ORCH_CALL", "CURSOR_CONVERSATION_ID", "CURSOR_REQUEST_ID", "PI_SESSION_ID", "OPENCODE_SESSION_ID"];
const native = {};
for (const key of NATIVE_KEYS) if (process.env[key]) native[key] = process.env[key];
let argv = process.argv.slice(2);
if (argv[0] === "__hook") {
  runHook(argv[1] || "").then((answer) => {
    process.stdout.write(JSON.stringify(answer) + "\\n");
  });
  return;
}
if (!urlBase || !token) {
  console.error("Noop orchestration bridge environment is not configured.");
  process.exit(1);
}
if (argv[0] === "orchestration") argv = argv.slice(1);
let command = argv[0] || "";
if (command === "--help" || command === "-h" || command === "") command = "help";
const args = [];
const flags = {};
for (let i = 1; i < argv.length; i++) {
  const arg = argv[i];
  if (arg === "-h") { flags.help = true; continue; }
  if (!arg.startsWith("--")) { args.push(arg); continue; }
  const name = arg.slice(2);
  if (BOOLEAN_FLAGS.has(name)) { flags[name] = true; continue; }
  if (i + 1 >= argv.length) { console.error("Missing value for --" + name); process.exit(1); }
  const value = argv[++i];
  // Repeated flags arrive as an array.
  if (typeof flags[name] === "string") flags[name] = [flags[name], value];
  else if (Array.isArray(flags[name])) flags[name].push(value);
  else flags[name] = value;
}
const json = flags.json === true;
delete flags.json;
if (flags.from !== undefined) {
  delete flags.from;
  console.error("--from is ignored; the caller is your session");
}
function fmt(value) {
  if (typeof value === "object") return JSON.stringify(value);
  const text = String(value);
  return /[\\s"=]/.test(text) || text === "" ? JSON.stringify(text) : text;
}
function pairs(record) {
  return Object.entries(record)
    .filter(([, value]) => value !== null && value !== undefined)
    .map(([key, value]) => key + "=" + fmt(value))
    .join(" ");
}
// node:http rather than fetch: fetch gives up after 300s without a response,
// and a command such as review runs longer.
function post(payload, route) {
  return new Promise((resolve, reject) => {
    const req = require("node:http").request(urlBase + (route || "/cli"), {
      method: "POST",
      headers: { authorization: "Bearer " + token, "content-type": "application/json" }
    }, (res) => {
      const chunks = [];
      res.on("data", (chunk) => chunks.push(chunk));
      res.on("end", () => {
        try { resolve({ status: res.statusCode, body: JSON.parse(Buffer.concat(chunks).toString("utf8")) }); }
        catch (err) { reject(err); }
      });
      res.on("error", reject);
    });
    req.on("error", reject);
    req.end(JSON.stringify(payload));
  });
}
// Cursor preToolUse hook: Cursor pipes its payload on stdin and reads the
// answer from stdout. Only Shell calls that run noop-orch reach the bridge;
// when the bridge cannot answer, such a call is denied (noop-orch could not
// reach the bridge either) and every other tool call is allowed.
async function runHook(name) {
  let payload = null;
  try {
    payload = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
  } catch {}
  const toolInput = payload && typeof payload.tool_input === "object" && payload.tool_input ? payload.tool_input : {};
  const cmd = typeof toolInput.command === "string" ? toolInput.command : "";
  if (name !== "cursor-pre-tool-use" || !payload || payload.tool_name !== "Shell" || !NOOP_ORCH_TOKEN.test(cmd)) {
    return { permission: "allow" };
  }
  try {
    const res = await post({ handle: process.env.NOOP_ORCHESTRATION_HANDLE, payload }, "/hook/cursor-pre-tool-use");
    if (res.body && res.body.ok && res.body.result && res.body.result.permission) return res.body.result;
    throw new Error((res.body && res.body.error) || ("HTTP " + res.status));
  } catch (err) {
    const message = "noop-orch: the Noop main-agent guard could not check this call (" + (err && err.message ? err.message : String(err)) + ")";
    return { permission: "deny", agent_message: message, user_message: message };
  }
}
async function main() {
  const res = await post({ command, args, flags, handle: process.env.NOOP_ORCHESTRATION_HANDLE, cwd: process.cwd(), native });
  const body = res.body;
  if (!body.ok) {
    console.error(body.error || ("HTTP " + res.status));
    process.exit(1);
  }
  if (json) {
    console.log(JSON.stringify(body));
    return;
  }
  const { rows, next, text, ...rest } = body.result;
  const head = pairs(rest);
  if (head) console.log(head);
  if (Array.isArray(rows)) for (const row of rows) console.log(pairs(row));
  if (typeof text === "string") console.log(text);
  if (next) console.log("Next: " + next);
}
main().catch((err) => {
  console.error(err && err.message ? err.message : String(err));
  process.exit(1);
});
`

function emptyState(): PersistedState {
  return { version: 1, sequence: 0, teams: [], members: [], messages: [], lineage: {} }
}

async function readJson(file: string): Promise<Record<string, unknown> | null> {
  try {
    const parsed = JSON.parse(await readFile(file, 'utf8')) as unknown
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null
  } catch {
    return null
  }
}

const MISSING_HANDLE =
  'This session has no Noop orchestration handle (NOOP_ORCHESTRATION_HANDLE is not set), so noop-orch cannot tell which chat is calling.'

function threadIdOfHandle(handle: string): string {
  if (!handle.startsWith('thread:') || handle.length <= 'thread:'.length) {
    throw new Error(`Invalid NOOP_ORCHESTRATION_HANDLE: ${handle}`)
  }
  return handle.slice('thread:'.length)
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function requireFlag(flags: CliFlags, name: string): string {
  const value = lastValue(flags[name])
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(name === 'from' ? MISSING_HANDLE : `--${name} is required.`)
  }
  return value
}

function optionalFlag(flags: CliFlags, name: string): string | undefined {
  const value = lastValue(flags[name])
  return typeof value === 'string' && value.trim() ? value : undefined
}

/** A single-valued flag given twice keeps its last value, as before repeats were collected. */
function lastValue(value: string | true | string[] | undefined): string | true | undefined {
  return Array.isArray(value) ? value.at(-1) : value
}

function listFlag(flags: CliFlags, name: string): string[] {
  const value = flags[name]
  if (Array.isArray(value)) return value
  return typeof value === 'string' ? [value] : []
}

/** `--capabilities a,b` (or repeated); undefined when not given. */
function capabilitiesFlag(flags: CliFlags): string[] | undefined {
  const values = listFlag(flags, 'capabilities')
  if (values.length === 0) return undefined
  return values.flatMap((value) => value.split(',')).map((cap) => cap.trim()).filter(Boolean)
}

/** `--target uncommitted | base:<branch> | commit:<sha>`. */
const REVIEW_CWD_SOURCES: Record<ReviewCwd['source'], string> = {
  flag: '--cwd',
  caller: 'your cwd',
  project: 'the project root',
  nested: 'the only git repo under the project root',
}

function reviewTargetFrom(raw: string): ReviewTarget {
  const value = raw.trim()
  if (value === 'uncommitted') return { type: 'uncommittedChanges' }
  if (value.startsWith('base:') && value.length > 'base:'.length) return { type: 'baseBranch', branch: value.slice('base:'.length) }
  if (value.startsWith('commit:') && value.length > 'commit:'.length) return { type: 'commit', sha: value.slice('commit:'.length) }
  throw new Error('--target must be uncommitted, base:<branch>, or commit:<sha>.')
}

/**
 * The agent a thread runs on, read from its accountRef the way the app-server's
 * thread/start resolves it (see threadDriverId in mobile-session-bridge.ts).
 */
function agentIdOfThread(thread: GuardThread): DesktopLocalAgentId | null {
  return thread.driverId && isDesktopLocalAgentId(thread.driverId)
    ? thread.driverId
    : agentIdOfAccountRef(thread.accountRef ?? '')
}

export function agentIdOfAccountRef(accountRef: string): DesktopLocalAgentId | null {
  const candidate = accountRef.startsWith('claude:')
    ? 'claude'
    : accountRef.startsWith('copilot:')
      ? 'copilot'
      : accountRef === 'opencode:copilot'
        ? 'opencode'
        : accountRef.startsWith('pi:')
          ? 'pi'
          : accountRef.startsWith('hermes:')
            ? 'hermes'
            : accountRef.startsWith('agent:')
              ? accountRef.slice('agent:'.length)
              : 'codex'
  return isDesktopLocalAgentId(candidate) ? candidate : null
}

/** Local-CLI lane per agent: the user's own CLI login, like Orca. */
export function defaultAccountRefForAgent(agentId: DesktopLocalAgentId): string {
  if (agentId === 'codex') return LOCAL_CODEX_ACCOUNT_REF
  if (agentId === 'claude') return 'claude:claude-local'
  if (agentId === 'opencode') return 'opencode:copilot'
  return `agent:${agentId}`
}

/** Which harness accounts a host defaults to: the runtime's primary driver needs no accountRef, Codex always does. */
export type HarnessAccountDefaults = {
  primaryDriverId: string | null
  codexDefaultAccountRef: string | null
  claudeDefaultAccountRef: string | null
}

/** The App Server accountRef that runs a chat or reviewer on `harness` (the accountRef picks the driver). */
export function harnessAccountRef(harness: string, defaults: HarnessAccountDefaults): string | null {
  if (harness === 'codex') return defaults.codexDefaultAccountRef
  if (harness === defaults.primaryDriverId) return null
  if (harness === 'claude') return `claude:${defaults.claudeDefaultAccountRef ?? 'claude-local'}`
  if (harness === 'opencode') return 'opencode:copilot'
  return `agent:${harness}`
}

/** Gives a member `message` as its assignment unless it has one open; it is working either way. */
export function resolveUnblockedModelRef(
  agentId: DesktopLocalAgentId,
  requested: string | null | undefined,
  allClaudeModels: ReadonlyArray<{ value: string; resolvedModel: string | null }>,
  cliModels: readonly HarnessModelChoice[]
): string | null {
  // Superseded (blocklisted) models are never sent: drop such a request and
  // such Claude rows, and fall back to the agent's first non-blocked default.
  // (The NOOP_TEST_MODEL_CAP test cap is App Server's, on every thread/turn start.)
  const requestedModelRef = requested && !isBlockedModel(requested) ? requested : null
  if (requestedModelRef) return requestedModelRef
  if (agentId === 'claude') {
    const claudeModels = allClaudeModels.filter((m) => !isBlockedModel(m.value, m.resolvedModel))
    // Sending no model lets the CLI apply its `default` row, unless that row is blocked.
    if (allClaudeModels.length === 0 || claudeModels.some((m) => m.value === 'default')) {
      return null
    }
    return claudeModels[0] ? `claude/anthropic/${claudeModels[0].value}` : null
  }
  if (CLI_LISTED_MODEL_AGENT_IDS.includes(agentId)) {
    const cliDefault = cliModels.find((model) => model.isDefault)
    if (!cliDefault || !isBlockedModel(cliDefault.id)) return null
    return getAgentCliModelChoices(cliModels).find((choice) => choice.isDefault)?.id || null
  }
  return null
}
