import { DatabaseSync } from 'node:sqlite'
import { mkdirSync } from 'node:fs'
import path from 'node:path'
import type {
  AgentSessionBinding,
  AgentTurnBinding,
  ExecutionProfile,
  RuntimeAcceptance,
  RuntimeEventEnvelope,
} from '@noop-build/agent-runtime-contracts'
import {
  RuntimeProtocolError,
  runtimeProtocolError,
} from '@noop-build/agent-runtime-contracts'

const MAX_UNACKNOWLEDGED_EVENTS = 2_048

const STORE_SCHEMA_VERSION = 1
const WRITER_BUSY_TIMEOUT_MS = 5_000

export const runtimeStoreInvariants = [
  'Worker state lives in memory; SQLite keeps only session bindings, quarantined sessions, and the orchestration graph across restarts.',
  'runtime_id plus generation fences every mutable record.',
  'boot_id is injected by the runtime supervisor and never allocated by the Worker.',
  'command_id is idempotent within one Worker process only when sequence and payload digest match.',
  'event outbox records live in memory until the App Server ACK cursor passes them.',
  'each Worker process emits exactly one terminal event per session turn.',
  'Noop-funded turn.dispatch commands serialize native submission across the runtime generation; other turns serialize per session and queued cancellation never reaches the Driver.',
  'every non-root graph node has one parent in the same runtime generation.',
  'dependency edges block completion propagation until all dependency nodes are terminal.',
  'concurrency groups count active nodes before accepting new running work.',
  'token and time budget counters reject work before the persisted limit is exceeded.',
  'draining runtimes reject new graph and session commands while allowing reconciliation.',
] as const

export type DurableCommandAcceptance = {
  commandSequence: number
  payloadDigest: string
  requiredCapability: string
  commandPayload: unknown
  acceptedAt: string
  status: 'reserved' | 'dispatching' | 'completed' | 'rejected' | 'ambiguous'
  sideEffectPhase:
    | 'none'
    | 'dispatch_started'
    | 'driver_completed'
    | 'response_sent'
    | 'terminalized'
    | 'ambiguous'
  ambiguity?: unknown
  acceptance?: RuntimeAcceptance
}

export type RuntimeGraphNodeStatus =
  | 'pending'
  | 'running'
  | 'waiting'
  | 'completed'
  | 'failed'
  | 'closed'

export type RuntimeGraphNode = {
  nodeId: string
  parentNodeId: string | null
  role: string
  status: RuntimeGraphNodeStatus
  workRouting: Record<string, unknown>
  concurrencyGroup: string | null
  concurrencyLimit: number | null
  tokenBudget: number | null
  tokenUsed: number
  timeBudgetMs: number | null
  timeUsedMs: number
  completionPayload: unknown
}

export type RuntimeSessionBinding = AgentSessionBinding & {
  driverId: string
  driverContractVersion: string
  executionProfile: ExecutionProfile
  executionProfileVersion: string
  executionProfileDigest: string
  processGeneration: number
}

export type RuntimeGraphMessage = {
  messageId: string
  idempotencyKey: string
  fromNodeId: string | null
  toNodeId: string
  turnId?: string
  payload: unknown
  createdAt: string
}

export type RuntimeTurnResult = {
  sessionId: string
  turnId: string
  status:
    | 'inProgress'
    | 'completed'
    | 'interrupted'
    | 'failed'
    | 'cancelled'
  finalText: string
}

export type DurableTurnQueueEntry = {
  commandId: string
  commandSequence: number
  laneKey: string
  sessionId: string
  turnId: string
  status:
    | 'submitting'
    | 'active'
    | 'queued'
    | 'claimed'
    | 'cancelled'
    | 'terminal'
    | 'rejected'
    | 'ambiguous'
  ambiguity?: unknown
}

export type RuntimeStoreSnapshot = {
  acceptances: Record<string, DurableCommandAcceptance>
  outbox: RuntimeEventEnvelope[]
  acknowledgedThrough: number
  nextSequence: number
  nextExpectedCommandSequence: number
  graphNodes: Record<string, RuntimeGraphNode>
  graphMailbox: RuntimeGraphMessage[]
  turnResults: Record<string, RuntimeTurnResult[]>
  turnBindings: AgentTurnBinding[]
  turnQueue: DurableTurnQueueEntry[]
  quarantinedSessions: Record<
    string,
    { reason: string; turnId: string; quarantinedAt: string }
  >
  sessionBindings: RuntimeSessionBinding[]
  lifecycle: 'running' | 'draining' | 'stopped'
  drainReason: string | null
  driverIncarnation: number
}

export type RecordCommandInput = {
  commandId: string
  commandSequence: number
  payloadDigest: string
  requiredCapability: string
  commandPayload?: unknown
  acceptedAt: string
  acceptance: RuntimeAcceptance
  events: Array<Omit<RuntimeEventEnvelope, 'sequence'>>
}

export type ReserveCommandInput = Omit<
  RecordCommandInput,
  'acceptance' | 'events'
> & { commandPayload?: unknown }

export type CommandReservation = {
  created: boolean
  command: DurableCommandAcceptance
  snapshot: RuntimeStoreSnapshot
}

export type QueuedTurnClaim = {
  entry: DurableTurnQueueEntry
  commandPayload: unknown
}

export type QueuedTurnCancellation = {
  created: boolean
  handled: boolean
  command: DurableCommandAcceptance
  snapshot: RuntimeStoreSnapshot
}

export type CreateGraphNodeInput = {
  nodeId: string
  parentNodeId?: string | null
  role: string
  status?: RuntimeGraphNodeStatus
  workRouting?: Record<string, unknown>
  concurrencyGroup?: string | null
  concurrencyLimit?: number | null
  tokenBudget?: number | null
  timeBudgetMs?: number | null
}

export type PendingRuntimeCorrelation = {
  sessionId: string
  driverRequestId: string | number
  requestKind?: string
}

export type RuntimeEventCorrelationWrite = {
  kind: 'approval' | 'userInput'
  domainId: string
  sessionId?: string | null
  nodeId?: string | null
  driverRequestId?: string | null
  processGeneration?: number | null
  payload?: unknown
}

export type RuntimeStore = {
  snapshot(): Promise<RuntimeStoreSnapshot>
  reserveCommand(input: ReserveCommandInput): Promise<CommandReservation>
  cancelQueuedTurn(input: {
    command: ReserveCommandInput
    sessionId: string
    turnId: string
    acceptance: RuntimeAcceptance
    events: Array<Omit<RuntimeEventEnvelope, 'sequence'>>
  }): Promise<QueuedTurnCancellation>
  claimNextQueuedTurn(sessionId: string): Promise<QueuedTurnClaim | null>
  markTurnSubmissionAmbiguous(
    commandId: string,
    ambiguity: unknown
  ): Promise<RuntimeStoreSnapshot>
  markCommandDispatchStarted(commandId: string): Promise<RuntimeStoreSnapshot>
  markCommandAmbiguous(
    commandId: string,
    ambiguity: unknown,
    events: Array<Omit<RuntimeEventEnvelope, 'sequence'>>
  ): Promise<RuntimeStoreSnapshot>
  completeCommand(
    commandId: string,
    acceptance: RuntimeAcceptance,
    events: Array<Omit<RuntimeEventEnvelope, 'sequence'>>
  ): Promise<RuntimeStoreSnapshot>
  rejectCommand(
    commandId: string,
    acceptance: Extract<RuntimeAcceptance, { accepted: false }>,
    events: Array<Omit<RuntimeEventEnvelope, 'sequence'>>
  ): Promise<RuntimeStoreSnapshot>
  recordCommand(input: RecordCommandInput): Promise<RuntimeStoreSnapshot>
  appendEvents(
    events: Array<Omit<RuntimeEventEnvelope, 'sequence'>>
  ): Promise<RuntimeStoreSnapshot>
  appendEventsWithCorrelations(input: {
    events: Array<Omit<RuntimeEventEnvelope, 'sequence'>>
    correlations: RuntimeEventCorrelationWrite[]
  }): Promise<void>
  claimedTurnSessionIds(): Promise<string[]>
  acknowledge(throughSequence: number): Promise<RuntimeStoreSnapshot>
  markDraining(reason: string): Promise<void>
  markStopped(reason: string): Promise<void>
  createGraphNode(input: CreateGraphNodeInput): Promise<RuntimeGraphNode>
  addDependency(nodeId: string, dependencyNodeId: string): Promise<void>
  waitGraphNode(nodeId: string): Promise<void>
  resumeGraphNode(nodeId: string): Promise<void>
  completeGraphNode(nodeId: string, payload: unknown): Promise<void>
  failGraphNode(nodeId: string, payload: unknown): Promise<void>
  cancelGraphNode(nodeId: string, reason: string): Promise<void>
  recordGraphMessage(input: RuntimeGraphMessage): Promise<void>
  recordTurnBinding(binding: AgentTurnBinding): Promise<void>
  consumeBudget(
    nodeId: string,
    usage: { tokens?: number; milliseconds?: number }
  ): Promise<void>
  recordSessionBinding(
    binding: AgentSessionBinding,
    metadata: {
      driverId: string
      driverContractVersion: string
      executionProfile: ExecutionProfile
      executionProfileVersion: string
      executionProfileDigest: string
      processGeneration: number
    }
  ): Promise<void>
  closeSessionBinding(sessionId: string): Promise<void>
  recordPendingApproval(input: PendingApprovalInput): Promise<void>
  getPendingApproval(approvalId: string): Promise<PendingRuntimeCorrelation | null>
  completePendingApproval(input: {
    approvalId: string
    approved: boolean
    response?: unknown
  }): Promise<void>
  recordPendingUserInput(input: PendingUserInput): Promise<void>
  getPendingUserInput(
    inputRequestId: string
  ): Promise<PendingRuntimeCorrelation | null>
  completePendingUserInput(input: {
    inputRequestId: string
    response: unknown
  }): Promise<void>
}

type PendingCorrelation = {
  sessionId: string | null
  nodeId: string | null
  driverRequestId: string | null
  processGeneration: number | null
  status: string
  payload: unknown
  response?: unknown
}

type PendingApprovalInput = {
  approvalId: string
  sessionId?: string | null
  nodeId?: string | null
  driverRequestId?: string | null
  processGeneration?: number | null
  payload?: unknown
}

type PendingUserInput = {
  inputRequestId: string
  sessionId?: string | null
  nodeId?: string | null
  driverRequestId?: string | null
  processGeneration?: number | null
  payload?: unknown
}

type StoredGraphNode = RuntimeGraphNode & {
  hasPendingCompletion: boolean
  pendingCompletionPayload?: unknown
}

const MAX_REMEMBERED_EVENT_IDS = 2_000

type StoredSessionBinding = RuntimeSessionBinding & { status: 'active' | 'closed' }

type StoredRuntimeState = {
  schemaVersion: 1
  runtimeId: string
  generation: number
  lifecycle: 'running' | 'draining' | 'stopped'
  drainReason: string | null
  acceptances: Record<string, DurableCommandAcceptance>
  events: RuntimeEventEnvelope[]
  eventIds: Record<string, true>
  acknowledgedThrough: number
  nextSequence: number
  nextExpectedCommandSequence: number
  graphNodes: Record<string, StoredGraphNode>
  dependencies: Record<string, string[]>
  graphMailbox: RuntimeGraphMessage[]
  turnResults: Record<string, Record<string, RuntimeTurnResult>>
  turnBindings: Record<string, AgentTurnBinding>
  turnQueue: Record<string, DurableTurnQueueEntry>
  quarantinedSessions: Record<
    string,
    { reason: string; turnId: string; quarantinedAt: string }
  >
  sessionBindings: Record<string, StoredSessionBinding>
  pendingApprovals: Record<string, PendingCorrelation>
  pendingUserInputs: Record<string, PendingCorrelation>
  driverIncarnation: number
}

// The only part of the state written to SQLite. The Worker runs in the same process as
// the App Server, so everything else (command acceptances, the event outbox, the turn
// queue, pending correlations) dies with both and starts empty on every boot.
type DurableRuntimeState = Pick<
  StoredRuntimeState,
  | 'schemaVersion'
  | 'runtimeId'
  | 'generation'
  | 'lifecycle'
  | 'drainReason'
  | 'driverIncarnation'
  | 'sessionBindings'
  | 'quarantinedSessions'
  | 'graphNodes'
  | 'dependencies'
  | 'graphMailbox'
>

type StateRow = {
  runtime_id: string
  generation: number
  state_json: string
}

export class SQLiteRuntimeStore implements RuntimeStore {
  readonly #database: DatabaseSync
  readonly #runtimeId: string
  readonly #generation: number
  readonly #bootId: string
  readonly #maxUnacknowledgedEvents: number
  readonly #commandHistoryCapacity: number
  readonly #state: StoredRuntimeState
  #persistedJson: string
  #closed = false

  private constructor(options: {
    database: DatabaseSync
    runtimeId: string
    generation: number
    bootId: string
    maxUnacknowledgedEvents: number
    commandHistoryCapacity: number
    state: StoredRuntimeState
    persistedJson: string
  }) {
    this.#database = options.database
    this.#runtimeId = options.runtimeId
    this.#generation = options.generation
    this.#bootId = options.bootId
    this.#maxUnacknowledgedEvents = options.maxUnacknowledgedEvents
    this.#commandHistoryCapacity = options.commandHistoryCapacity
    this.#state = options.state
    this.#persistedJson = options.persistedJson
  }

  static async open(options: {
    databasePath: string
    runtimeId: string
    generation: number
    bootId: string
    maxUnacknowledgedEvents?: number
    commandHistoryCapacity?: number
  }) {
    assertPositiveInteger(options.generation, 'generation')
    if (!options.runtimeId.trim()) invalidParams('runtimeId is required.')
    if (!options.bootId.trim()) invalidParams('bootId is required.')
    const maxUnacknowledgedEvents =
      options.maxUnacknowledgedEvents ?? MAX_UNACKNOWLEDGED_EVENTS
    assertPositiveInteger(maxUnacknowledgedEvents, 'maxUnacknowledgedEvents')
    const commandHistoryCapacity = options.commandHistoryCapacity ?? 256
    assertPositiveInteger(commandHistoryCapacity, 'commandHistoryCapacity')

    if (options.databasePath !== ':memory:') {
      mkdirSync(path.dirname(options.databasePath), { recursive: true })
    }
    const database = new DatabaseSync(options.databasePath)
    try {
      configureDatabase(database)
      installSchema(database)
      let state: StoredRuntimeState
      let persistedJson: string
      database.exec('BEGIN IMMEDIATE')
      try {
        const row = readRow(database)
        if (row && row.runtime_id !== options.runtimeId) {
          throw new RuntimeProtocolError(
            'duplicate_conflict',
            'SQLite runtime store is already bound to another runtime.'
          )
        }
        if (row && row.generation > options.generation) staleGeneration()
        const previous =
          row && row.generation === options.generation
            ? parseDurableState(row.state_json)
            : null
        state = {
          ...initialState(options.runtimeId, options.generation),
          ...previous,
          lifecycle: 'running',
          driverIncarnation: (previous?.driverIncarnation ?? 0) + 1,
        }
        persistedJson = serializeDurableState(state)
        writeRow(database, {
          runtimeId: options.runtimeId,
          generation: options.generation,
          bootId: options.bootId,
          stateJson: persistedJson,
        })
        database.exec('COMMIT')
      } catch (error) {
        database.exec('ROLLBACK')
        throw error
      }
      return new SQLiteRuntimeStore({
        database,
        runtimeId: options.runtimeId,
        generation: options.generation,
        bootId: options.bootId,
        maxUnacknowledgedEvents,
        commandHistoryCapacity,
        state,
        persistedJson,
      })
    } catch (error) {
      database.close()
      throw error
    }
  }

  async close() {
    if (this.#closed) return
    this.#persist()
    this.#closed = true
    this.#database.close()
  }

  async snapshot() {
    return publicSnapshot(this.#readState())
  }

  async reserveCommand(input: ReserveCommandInput) {
    return this.#transaction((state) => {
      const created = reserveCommand(state, input)
      if (
        created &&
        state.acceptances[input.commandId]?.status === 'reserved'
      ) {
        claimOrQueueTurnDispatch(state, input)
      }
      pruneAcceptances(state, this.#commandHistoryCapacity)
      const snapshot = publicSnapshot(state)
      return {
        result: {
          created,
          command: snapshot.acceptances[input.commandId]!,
          snapshot,
        },
        state,
      }
    })
  }

  async cancelQueuedTurn(input: {
    command: ReserveCommandInput
    sessionId: string
    turnId: string
    acceptance: RuntimeAcceptance
    events: Array<Omit<RuntimeEventEnvelope, 'sequence'>>
  }) {
    return this.#transaction((state) => {
      const prior = state.acceptances[input.command.commandId]
      if (prior) {
        if (
          prior.commandSequence !== input.command.commandSequence ||
          prior.payloadDigest !== input.command.payloadDigest
        ) {
          throw duplicateConflict(input.command.commandId)
        }
        return {
          result: {
            created: false,
            handled: Boolean(prior.acceptance),
            command: structuredClone(prior),
            snapshot: publicSnapshot(state),
          },
          state,
        }
      }

      const created = reserveCommand(state, input.command)
      pruneAcceptances(state, this.#commandHistoryCapacity)
      const reservedCommand = state.acceptances[input.command.commandId]!
      if (
        reservedCommand.acceptance &&
        !reservedCommand.acceptance.accepted
      ) {
        const snapshot = publicSnapshot(state)
        return {
          result: {
            created,
            handled: true,
            command: snapshot.acceptances[input.command.commandId]!,
            snapshot,
          },
          state,
        }
      }

      const queueEntry = state.turnQueue[
        turnBindingKey(input.sessionId, input.turnId)
      ]
      if (queueEntry?.status === 'cancelled') {
        finishCommand(state, input.command.commandId, input.acceptance)
        const snapshot = publicSnapshot(state)
        return {
          result: {
            created: true,
            handled: true,
            command: snapshot.acceptances[input.command.commandId]!,
            snapshot,
          },
          state,
        }
      }
      if (
        !queueEntry ||
        (queueEntry.status !== 'queued' && queueEntry.status !== 'claimed')
      ) {
        const snapshot = publicSnapshot(state)
        return {
          result: {
            created,
            handled: false,
            command: snapshot.acceptances[input.command.commandId]!,
            snapshot,
          },
          state,
        }
      }

      finishCommand(state, input.command.commandId, input.acceptance)
      appendEvents(state, input.events, this.#maxUnacknowledgedEvents)
      queueEntry.status = 'cancelled'
      reevaluateEligibleTurnClaims(state)
      const snapshot = publicSnapshot(state)
      return {
        result: {
          created: true,
          handled: true,
          command: snapshot.acceptances[input.command.commandId]!,
          snapshot,
        },
        state,
      }
    }, { persist: hasLifecycleEvent(input.events) })
  }

  async claimNextQueuedTurn(sessionId: string) {
    return this.#transaction((state) => {
      if (state.quarantinedSessions[sessionId]) {
        return { result: null, state }
      }
      const entry = Object.values(state.turnQueue)
        .find(
          (candidate) =>
            candidate.sessionId === sessionId &&
            candidate.status === 'claimed'
        )
      if (!entry) return { result: null, state }
      entry.status = 'submitting'
      return {
        result: {
          entry: structuredClone(entry),
          commandPayload: structuredClone(
            state.acceptances[entry.commandId]?.commandPayload
          ),
        },
        state,
      }
    })
  }

  async markTurnSubmissionAmbiguous(
    commandId: string,
    ambiguity: unknown
  ) {
    return this.#transaction((state) => {
      const entry = Object.values(state.turnQueue).find(
        (candidate) => candidate.commandId === commandId
      )
      if (entry && entry.status === 'submitting') {
        entry.status = 'ambiguous'
        entry.ambiguity = structuredClone(ambiguity)
        quarantineAmbiguousTurnSubmission(state, entry)
      }
      return { result: publicSnapshot(state), state }
    }, { persist: true })
  }

  async markCommandDispatchStarted(commandId: string) {
    return this.#transaction((state) => {
      const command = state.acceptances[commandId]
      if (!command) {
        throw new RuntimeProtocolError(
          'runtime_unavailable',
          `Command ${commandId} was not durably reserved.`
        )
      }
      if (command.status === 'reserved') {
        command.status = 'dispatching'
        command.sideEffectPhase = 'dispatch_started'
      }
      return { result: publicSnapshot(state), state }
    })
  }

  async markCommandAmbiguous(
    commandId: string,
    ambiguity: unknown,
    events: Array<Omit<RuntimeEventEnvelope, 'sequence'>>
  ) {
    return this.#transaction((state) => {
      const command = state.acceptances[commandId]
      if (
        command &&
        (command.status === 'reserved' || command.status === 'dispatching')
      ) {
        command.status = 'ambiguous'
        command.sideEffectPhase = 'ambiguous'
        command.ambiguity = ambiguity
      }
      const turnEntry = Object.values(state.turnQueue).find(
        (entry) => entry.commandId === commandId
      )
      if (turnEntry?.status === 'submitting') {
        turnEntry.status = 'ambiguous'
        turnEntry.ambiguity = structuredClone(ambiguity)
        quarantineAmbiguousTurnSubmission(state, turnEntry)
      }
      appendEvents(state, events, this.#maxUnacknowledgedEvents)
      return { result: publicSnapshot(state), state }
    }, { persist: true })
  }

  async completeCommand(
    commandId: string,
    acceptance: RuntimeAcceptance,
    events: Array<Omit<RuntimeEventEnvelope, 'sequence'>>
  ) {
    return this.#transaction((state) => {
      finishCommand(state, commandId, acceptance)
      completeTurnSubmission(state, commandId, acceptance)
      appendEvents(state, events, this.#maxUnacknowledgedEvents)
      return { result: publicSnapshot(state), state }
    }, { persist: hasLifecycleEvent(events) })
  }

  rejectCommand(
    commandId: string,
    acceptance: Extract<RuntimeAcceptance, { accepted: false }>,
    events: Array<Omit<RuntimeEventEnvelope, 'sequence'>>
  ) {
    return this.completeCommand(commandId, acceptance, events)
  }

  async recordCommand(input: RecordCommandInput) {
    return this.#transaction((state) => {
      if (!reserveCommand(state, input)) {
        return { result: publicSnapshot(state), state }
      }
      pruneAcceptances(state, this.#commandHistoryCapacity)
      finishCommand(state, input.commandId, input.acceptance)
      appendEvents(state, input.events, this.#maxUnacknowledgedEvents)
      return { result: publicSnapshot(state), state }
    }, { persist: hasLifecycleEvent(input.events) })
  }

  async appendEvents(events: Array<Omit<RuntimeEventEnvelope, 'sequence'>>) {
    return this.#transaction((state) => {
      appendEvents(state, events, this.#maxUnacknowledgedEvents)
      return { result: publicSnapshot(state), state }
    }, { persist: hasLifecycleEvent(events) })
  }

  async appendEventsWithCorrelations(input: {
    events: Array<Omit<RuntimeEventEnvelope, 'sequence'>>
    correlations: RuntimeEventCorrelationWrite[]
  }) {
    return this.#transaction((state) => {
      appendEvents(state, input.events, this.#maxUnacknowledgedEvents)
      for (const correlation of input.correlations) {
        if (correlation.kind === 'approval') {
          recordPendingCorrelation(
            state.pendingApprovals,
            'approval',
            correlation.domainId,
            correlation
          )
        } else {
          recordPendingCorrelation(
            state.pendingUserInputs,
            'user input',
            correlation.domainId,
            correlation
          )
        }
      }
      return { result: undefined, state }
    }, { persist: hasLifecycleEvent(input.events) })
  }

  // Reads and acknowledges the whole outbox without the full publicSnapshot clone.
  async acknowledgeOutbox() {
    return this.#transaction((state) => {
      const events = state.events.filter(
        (event) => event.sequence > state.acknowledgedThrough
      )
      if (events.length > 0) {
        state.acknowledgedThrough = events.at(-1)!.sequence
        state.events = state.events.filter(
          (event) => event.sequence > state.acknowledgedThrough
        )
      }
      return {
        result: {
          events,
          acknowledgedThrough: state.acknowledgedThrough,
          outboxSize: state.events.filter(
            (event) => event.sequence > state.acknowledgedThrough
          ).length,
        },
        state,
      }
    })
  }

  async claimedTurnSessionIds() {
    return [
      ...new Set(
        Object.values(this.#readState().turnQueue)
          .filter((entry) => entry.status === 'claimed')
          .map((entry) => entry.sessionId)
      ),
    ]
  }

  async acknowledge(throughSequence: number) {
    return this.#transaction((state) => {
      const latest = state.nextSequence - 1
      if (
        !Number.isSafeInteger(throughSequence) ||
        throughSequence < 0 ||
        throughSequence > latest
      ) {
        throw sequenceGap(
          latest,
          `ACK ${throughSequence} exceeds the durable event cursor.`
        )
      }
      state.acknowledgedThrough = Math.max(
        state.acknowledgedThrough,
        throughSequence
      )
      state.events = state.events.filter(
        (event) => event.sequence > state.acknowledgedThrough
      )
      return { result: publicSnapshot(state), state }
    })
  }

  async markDraining(reason: string) {
    this.#transaction((state) => {
      state.lifecycle = 'draining'
      state.drainReason = reason
      return state
    }, { persist: true })
  }

  async markStopped(reason: string) {
    this.#transaction((state) => {
      const unacknowledged =
        state.nextSequence - 1 - state.acknowledgedThrough
      if (unacknowledged > 0) {
        throw new RuntimeProtocolError(
          'overloaded',
          `Runtime has ${unacknowledged} unacknowledged durable events and cannot stop losslessly.`
        )
      }
      if (
        Object.values(state.acceptances).some(
          (command) =>
            command.status === 'reserved' || command.status === 'dispatching'
        )
      ) {
        throw new RuntimeProtocolError(
          'runtime_unavailable',
          'Runtime has active command dispatch and cannot stop losslessly.'
        )
      }
      state.lifecycle = 'stopped'
      state.drainReason = reason
      return state
    }, { persist: true })
  }

  async createGraphNode(input: CreateGraphNodeInput) {
    return this.#transaction((state) => {
      if (input.concurrencyLimit != null) {
        assertPositiveInteger(input.concurrencyLimit, 'concurrencyLimit')
      }
      if (input.tokenBudget != null) {
        assertNonNegativeInteger(input.tokenBudget, 'tokenBudget')
      }
      if (input.timeBudgetMs != null) {
        assertNonNegativeInteger(input.timeBudgetMs, 'timeBudgetMs')
      }
      if (input.parentNodeId) requireGraphNode(state, input.parentNodeId)
      if (
        input.status === 'running' &&
        input.concurrencyGroup &&
        input.concurrencyLimit != null
      ) {
        const active = Object.values(state.graphNodes).filter(
          (node) =>
            node.concurrencyGroup === input.concurrencyGroup &&
            ['pending', 'running', 'waiting'].includes(node.status)
        ).length
        if (active >= input.concurrencyLimit) {
          throw new RuntimeProtocolError(
            'overloaded',
            'Runtime graph concurrency group is at capacity.'
          )
        }
      }
      const prior = state.graphNodes[input.nodeId]
      const node: StoredGraphNode = {
        nodeId: input.nodeId,
        parentNodeId: input.parentNodeId ?? null,
        role: input.role,
        status: input.status ?? 'pending',
        workRouting: input.workRouting ?? {},
        concurrencyGroup: input.concurrencyGroup ?? null,
        concurrencyLimit: input.concurrencyLimit ?? null,
        tokenBudget: input.tokenBudget ?? null,
        tokenUsed: prior?.tokenUsed ?? 0,
        timeBudgetMs: input.timeBudgetMs ?? null,
        timeUsedMs: prior?.timeUsedMs ?? 0,
        completionPayload: prior?.completionPayload ?? null,
        hasPendingCompletion: prior?.hasPendingCompletion ?? false,
        ...(prior?.hasPendingCompletion
          ? { pendingCompletionPayload: prior.pendingCompletionPayload }
          : {}),
      }
      state.graphNodes[input.nodeId] = node
      return { result: publicGraphNode(node), state }
    }, { persist: true })
  }

  async addDependency(nodeId: string, dependencyNodeId: string) {
    this.#transaction((state) => {
      requireGraphNode(state, nodeId)
      requireGraphNode(state, dependencyNodeId)
      if (nodeId === dependencyNodeId || dependencyPathContains(
        state,
        dependencyNodeId,
        nodeId
      )) {
        throw new RuntimeProtocolError(
          'invalid_params',
          'Runtime graph dependency would create a cycle.'
        )
      }
      const dependencies = (state.dependencies[nodeId] ??= [])
      if (!dependencies.includes(dependencyNodeId)) {
        dependencies.push(dependencyNodeId)
      }
      return state
    }, { persist: true })
  }

  async waitGraphNode(nodeId: string) {
    this.#setGraphNodeStatus(nodeId, 'waiting')
  }

  async resumeGraphNode(nodeId: string) {
    this.#setGraphNodeStatus(nodeId, 'running')
  }

  async completeGraphNode(nodeId: string, payload: unknown) {
    this.#transaction((state) => {
      const node = requireGraphNode(state, nodeId)
      if (isTerminal(node.status)) return state
      if (hasIncompleteDependencies(state, nodeId)) {
        node.status = 'waiting'
        node.hasPendingCompletion = true
        node.pendingCompletionPayload = payload
        node.completionPayload = null
      } else {
        completeNode(node, payload)
      }
      promoteSatisfiedWaitingNodes(state)
      return state
    }, { persist: true })
  }

  async failGraphNode(nodeId: string, payload: unknown) {
    this.#transaction((state) => {
      const node = requireGraphNode(state, nodeId)
      node.status = 'failed'
      node.completionPayload = payload
      node.hasPendingCompletion = false
      delete node.pendingCompletionPayload
      promoteSatisfiedWaitingNodes(state)
      return state
    }, { persist: true })
  }

  async cancelGraphNode(nodeId: string, reason: string) {
    this.#transaction((state) => {
      requireGraphNode(state, nodeId)
      const descendants = new Set([nodeId])
      let changed = true
      while (changed) {
        changed = false
        for (const node of Object.values(state.graphNodes)) {
          if (
            node.parentNodeId &&
            descendants.has(node.parentNodeId) &&
            !descendants.has(node.nodeId)
          ) {
            descendants.add(node.nodeId)
            changed = true
          }
        }
      }
      for (const id of descendants) {
        const node = state.graphNodes[id]!
        if (!isTerminal(node.status)) {
          node.status = 'closed'
          node.completionPayload = { reason: reason || 'cancelled' }
          node.hasPendingCompletion = false
          delete node.pendingCompletionPayload
        }
      }
      promoteSatisfiedWaitingNodes(state)
      return state
    }, { persist: true })
  }

  async recordGraphMessage(input: RuntimeGraphMessage) {
    this.#transaction((state) => {
      if (input.fromNodeId) requireGraphNode(state, input.fromNodeId)
      requireGraphNode(state, input.toNodeId)
      if (
        !state.graphMailbox.some(
          (message) => message.idempotencyKey === input.idempotencyKey
        )
      ) {
        state.graphMailbox.push(input)
      }
      return state
    }, { persist: true })
  }

  async recordTurnBinding(binding: AgentTurnBinding) {
    this.#transaction((state) => {
      recordTurnBinding(state, binding)
      return state
    })
  }

  async consumeBudget(
    nodeId: string,
    usage: { tokens?: number; milliseconds?: number }
  ) {
    const exceeded = this.#transaction((state) => {
      const node = requireGraphNode(state, nodeId)
      const tokens = usage.tokens ?? 0
      const milliseconds = usage.milliseconds ?? 0
      assertNonNegativeInteger(tokens, 'tokens')
      assertNonNegativeInteger(milliseconds, 'milliseconds')
      if (
        (node.tokenBudget !== null &&
          node.tokenUsed + tokens > node.tokenBudget) ||
        (node.timeBudgetMs !== null &&
          node.timeUsedMs + milliseconds > node.timeBudgetMs)
      ) {
        node.status = 'failed'
        node.completionPayload = {
          reason: 'budget_exhausted',
          requestedTokens: tokens,
          requestedMilliseconds: milliseconds,
        }
        node.hasPendingCompletion = false
        delete node.pendingCompletionPayload
        promoteSatisfiedWaitingNodes(state)
        return { result: true, state }
      }
      node.tokenUsed += tokens
      node.timeUsedMs += milliseconds
      return { result: false, state }
    }, { persist: true })
    if (exceeded) {
      throw new RuntimeProtocolError(
        'overloaded',
        'Runtime graph budget would be exceeded.'
      )
    }
  }

  async recordSessionBinding(
    binding: AgentSessionBinding,
    metadata: {
      driverId: string
      driverContractVersion: string
      executionProfile: ExecutionProfile
      executionProfileVersion: string
      executionProfileDigest: string
      processGeneration: number
    }
  ) {
    this.#transaction((state) => {
      assertPositiveInteger(metadata.processGeneration, 'processGeneration')
      const previous = state.sessionBindings[binding.sessionId]
      if (binding.resumedIdle && metadata.driverId === 'codex' &&
          previous?.nativeSessionId === binding.nativeSessionId &&
          state.quarantinedSessions[binding.sessionId]?.reason === 'turn_submission_ambiguous') {
        delete state.quarantinedSessions[binding.sessionId]
      }
      state.sessionBindings[binding.sessionId] = {
        ...binding,
        ...metadata,
        status: 'active',
      }
      return state
    }, { persist: true })
  }

  async closeSessionBinding(sessionId: string) {
    this.#transaction((state) => {
      const binding = state.sessionBindings[sessionId]
      if (binding) binding.status = 'closed'
      return state
    }, { persist: true })
  }

  async recordPendingApproval(input: PendingApprovalInput) {
    this.#transaction((state) => {
      recordPendingCorrelation(
        state.pendingApprovals,
        'approval',
        input.approvalId,
        input
      )
      return state
    })
  }

  async getPendingApproval(approvalId: string) {
    const record = this.#readState().pendingApprovals[approvalId]
    if (
      !record ||
      record.status !== 'pending' ||
      !record.sessionId ||
      !record.driverRequestId
    ) {
      return null
    }
    return {
      sessionId: record.sessionId,
      driverRequestId: record.driverRequestId,
      requestKind: readRequestKind(record.payload),
    }
  }

  async completePendingApproval(input: {
    approvalId: string
    approved: boolean
    response?: unknown
  }) {
    this.#transaction((state) => {
      const record = state.pendingApprovals[input.approvalId]
      if (record) {
        record.status = input.approved ? 'approved' : 'rejected'
        record.response = input.response ?? null
      }
      return state
    })
  }

  async recordPendingUserInput(input: PendingUserInput) {
    this.#transaction((state) => {
      recordPendingCorrelation(
        state.pendingUserInputs,
        'user input',
        input.inputRequestId,
        input
      )
      return state
    })
  }

  async getPendingUserInput(inputRequestId: string) {
    const record = this.#readState().pendingUserInputs[inputRequestId]
    if (
      !record ||
      record.status !== 'pending' ||
      !record.sessionId ||
      !record.driverRequestId
    ) {
      return null
    }
    return {
      sessionId: record.sessionId,
      driverRequestId: record.driverRequestId,
    }
  }

  async completePendingUserInput(input: {
    inputRequestId: string
    response: unknown
  }) {
    this.#transaction((state) => {
      const record = state.pendingUserInputs[input.inputRequestId]
      if (record) {
        record.status = 'answered'
        record.response = input.response
      }
      return state
    })
  }

  #setGraphNodeStatus(nodeId: string, status: RuntimeGraphNodeStatus) {
    this.#transaction((state) => {
      requireGraphNode(state, nodeId).status = status
      return state
    }, { persist: true })
  }

  #readState() {
    this.#assertOpen()
    return this.#state
  }

  // State lives in memory. A mutation that may touch the durable subset asks for a
  // persist; the write happens only when that subset's JSON actually changed.
  #transaction<T>(
    operation: (
      state: StoredRuntimeState
    ) => StoredRuntimeState | { state: StoredRuntimeState; result: T },
    options: { persist?: boolean } = {}
  ): T {
    this.#assertOpen()
    const outcome = operation(this.#state)
    if (options.persist) this.#persist()
    return ('result' in outcome ? outcome.result : undefined) as T
  }

  #persist() {
    const stateJson = serializeDurableState(this.#state)
    if (stateJson === this.#persistedJson) return
    writeRow(this.#database, {
      runtimeId: this.#runtimeId,
      generation: this.#generation,
      bootId: this.#bootId,
      stateJson,
    })
    this.#persistedJson = stateJson
  }

  #assertOpen() {
    if (this.#closed) {
      throw new RuntimeProtocolError(
        'runtime_unavailable',
        'SQLite runtime store is closed.'
      )
    }
  }
}

export async function openSQLiteRuntimeStore(options: {
  databasePath: string
  runtimeId: string
  generation: number
  bootId: string
  maxUnacknowledgedEvents?: number
  commandHistoryCapacity?: number
}) {
  const store = await SQLiteRuntimeStore.open(options)
  return { store, close: () => store.close() }
}

function configureDatabase(database: DatabaseSync) {
  database.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = FULL;
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = ${WRITER_BUSY_TIMEOUT_MS};
  `)
}

function installSchema(database: DatabaseSync) {
  database.exec(`
    CREATE TABLE IF NOT EXISTS runtime_state (
      singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
      schema_version INTEGER NOT NULL,
      runtime_id TEXT NOT NULL,
      generation INTEGER NOT NULL,
      boot_id TEXT NOT NULL,
      writer_pid INTEGER NOT NULL,
      state_json TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
  `)
  const version = database
    .prepare('PRAGMA user_version')
    .get() as { user_version: number }
  if (version.user_version > STORE_SCHEMA_VERSION) {
    throw new RuntimeProtocolError(
      'unsupported_protocol',
      `SQLite runtime store schema ${version.user_version} is newer than supported schema ${STORE_SCHEMA_VERSION}.`
    )
  }
  database.exec(`PRAGMA user_version = ${STORE_SCHEMA_VERSION}`)
}

function readRow(database: DatabaseSync) {
  return database
    .prepare(
      `SELECT runtime_id, generation, state_json
       FROM runtime_state WHERE singleton = 1`
    )
    .get() as StateRow | undefined
}

function writeRow(
  database: DatabaseSync,
  input: {
    runtimeId: string
    generation: number
    bootId: string
    stateJson: string
  }
) {
  database
    .prepare(
      `INSERT INTO runtime_state (
         singleton, schema_version, runtime_id, generation, boot_id,
         writer_pid, state_json, updated_at
       ) VALUES (1, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(singleton) DO UPDATE SET
         schema_version = excluded.schema_version,
         runtime_id = excluded.runtime_id,
         generation = excluded.generation,
         boot_id = excluded.boot_id,
         writer_pid = excluded.writer_pid,
         state_json = excluded.state_json,
         updated_at = excluded.updated_at`
    )
    .run(
      STORE_SCHEMA_VERSION,
      input.runtimeId,
      input.generation,
      input.bootId,
      process.pid,
      input.stateJson,
      new Date().toISOString()
    )
}

function initialState(runtimeId: string, generation: number): StoredRuntimeState {
  return {
    schemaVersion: 1,
    runtimeId,
    generation,
    lifecycle: 'running',
    drainReason: null,
    acceptances: {},
    events: [],
    eventIds: {},
    acknowledgedThrough: 0,
    nextSequence: 1,
    nextExpectedCommandSequence: 1,
    graphNodes: {},
    dependencies: {},
    graphMailbox: [],
    turnResults: {},
    turnBindings: {},
    turnQueue: {},
    quarantinedSessions: {},
    sessionBindings: {},
    pendingApprovals: {},
    pendingUserInputs: {},
    driverIncarnation: 0,
  }
}

// Reads only the durable fields; a row written before the state was split also carries
// per-process fields, which are ignored.
function parseDurableState(value: string): DurableRuntimeState {
  const state = JSON.parse(value) as DurableRuntimeState
  if (
    state.schemaVersion !== STORE_SCHEMA_VERSION ||
    typeof state.runtimeId !== 'string' ||
    !Number.isSafeInteger(state.generation) ||
    !isObject(state.sessionBindings) ||
    !isObject(state.quarantinedSessions) ||
    !isObject(state.graphNodes) ||
    !isObject(state.dependencies) ||
    !Array.isArray(state.graphMailbox)
  ) {
    throw new RuntimeProtocolError(
      'runtime_unavailable',
      'SQLite runtime store state is invalid.'
    )
  }
  return {
    schemaVersion: state.schemaVersion,
    runtimeId: state.runtimeId,
    generation: state.generation,
    lifecycle: state.lifecycle,
    drainReason: state.drainReason,
    driverIncarnation: state.driverIncarnation,
    sessionBindings: state.sessionBindings,
    quarantinedSessions: state.quarantinedSessions,
    graphNodes: state.graphNodes,
    dependencies: state.dependencies,
    graphMailbox: state.graphMailbox,
  }
}

function serializeDurableState(state: StoredRuntimeState) {
  const durable: DurableRuntimeState = {
    schemaVersion: state.schemaVersion,
    runtimeId: state.runtimeId,
    generation: state.generation,
    lifecycle: state.lifecycle,
    drainReason: state.drainReason,
    driverIncarnation: state.driverIncarnation,
    sessionBindings: state.sessionBindings,
    quarantinedSessions: state.quarantinedSessions,
    graphNodes: state.graphNodes,
    dependencies: state.dependencies,
    graphMailbox: state.graphMailbox,
  }
  return JSON.stringify(durable)
}

function isObject(value: unknown) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

// Only turn lifecycle events can touch the durable subset (a terminal completes a child
// graph node; a lifecycle event for a cancelled turn quarantines its session), so
// streaming deltas never cause a SQLite write.
function hasLifecycleEvent(
  events: Array<Omit<RuntimeEventEnvelope, 'sequence'>>
) {
  return events.some(
    (event) =>
      event.agentEvent.event.type === 'turn.started' ||
      event.agentEvent.event.type === 'turn.completed'
  )
}

// Keeps the in-memory command history bounded. A command still dispatching, or a
// turn still waiting in the queue whose payload is read when it is claimed, is kept.
function pruneAcceptances(state: StoredRuntimeState, capacity: number) {
  const commandIds = Object.keys(state.acceptances)
  let excess = commandIds.length - capacity
  if (excess <= 0) return
  const queuedCommandIds = new Set(
    Object.values(state.turnQueue)
      .filter(
        (entry) =>
          entry.status === 'queued' ||
          entry.status === 'claimed' ||
          entry.status === 'submitting'
      )
      .map((entry) => entry.commandId)
  )
  for (const commandId of commandIds) {
    if (excess <= 0) break
    const status = state.acceptances[commandId]!.status
    if (
      status === 'reserved' ||
      status === 'dispatching' ||
      queuedCommandIds.has(commandId)
    ) {
      continue
    }
    delete state.acceptances[commandId]
    excess -= 1
  }
}

// Records below are copied one level deep: the store only replaces their nested values
// (commandPayload, acceptance, ambiguity, executionProfile) and never mutates them in place,
// and snapshot readers only read them. Outbox events stay deep copies because the App Server
// keeps their items and mutates them.
function publicSnapshot(state: StoredRuntimeState): RuntimeStoreSnapshot {
  return {
    acceptances: Object.fromEntries(
      Object.entries(state.acceptances).map(([commandId, acceptance]) => [
        commandId,
        { ...acceptance },
      ])
    ),
    outbox: structuredClone(
      state.events.filter(
        (event) => event.sequence > state.acknowledgedThrough
      )
    ),
    acknowledgedThrough: state.acknowledgedThrough,
    nextSequence: state.nextSequence,
    nextExpectedCommandSequence: state.nextExpectedCommandSequence,
    graphNodes: Object.fromEntries(
      Object.entries(state.graphNodes).map(([id, node]) => [
        id,
        publicGraphNode(node),
      ])
    ),
    graphMailbox: structuredClone(state.graphMailbox),
    turnResults: Object.fromEntries(
      Object.entries(state.turnResults).map(([sessionId, results]) => [
        sessionId,
        Object.values(results).map((result) => ({ ...result })),
      ])
    ),
    turnBindings: Object.values(state.turnBindings).map((binding) => ({
      ...binding,
    })),
    turnQueue: Object.values(state.turnQueue)
      .sort((left, right) => left.commandSequence - right.commandSequence)
      .map((entry) => ({ ...entry })),
    quarantinedSessions: structuredClone(state.quarantinedSessions),
    sessionBindings: Object.values(state.sessionBindings)
      .filter((binding) => binding.status === 'active')
      .map(({ status: _status, ...binding }) => binding),
    lifecycle: state.lifecycle,
    drainReason: state.drainReason,
    driverIncarnation: state.driverIncarnation,
  }
}

function publicGraphNode(node: StoredGraphNode): RuntimeGraphNode {
  const {
    hasPendingCompletion: _hasPendingCompletion,
    pendingCompletionPayload: _pendingCompletionPayload,
    ...value
  } = node
  return structuredClone(value)
}

function reserveCommand(
  state: StoredRuntimeState,
  input: ReserveCommandInput
) {
  assertPositiveInteger(input.commandSequence, 'commandSequence')
  const prior = state.acceptances[input.commandId]
  if (prior) {
    if (
      prior.commandSequence !== input.commandSequence ||
      prior.payloadDigest !== input.payloadDigest
    ) {
      throw duplicateConflict(input.commandId)
    }
    return false
  }
  if (
    state.lifecycle === 'draining' &&
    input.requiredCapability !== 'runtime.reconcile'
  ) {
    throw new RuntimeProtocolError(
      'draining',
      'Runtime is draining and rejects new commands.'
    )
  }
  if (input.commandSequence !== state.nextExpectedCommandSequence) {
    throw sequenceGap(
      state.nextExpectedCommandSequence,
      `Command sequence ${input.commandSequence} is not contiguous.`
    )
  }
  const sessionId = commandSessionId(input.commandPayload)
  const quarantine = sessionId
    ? state.quarantinedSessions[sessionId]
    : undefined
  if (quarantine) {
    state.acceptances[input.commandId] = {
      commandSequence: input.commandSequence,
      payloadDigest: input.payloadDigest,
      requiredCapability: input.requiredCapability,
      commandPayload: input.commandPayload ?? {},
      acceptedAt: input.acceptedAt,
      status: 'rejected',
      sideEffectPhase: 'terminalized',
      acceptance: {
        accepted: false,
        commandId: input.commandId,
        error: runtimeProtocolError(
          'runtime_unavailable',
          `Session ${sessionId} is quarantined after ${quarantine.reason}.`
        ),
      },
    }
    state.nextExpectedCommandSequence += 1
    return true
  }
  state.acceptances[input.commandId] = {
    commandSequence: input.commandSequence,
    payloadDigest: input.payloadDigest,
    requiredCapability: input.requiredCapability,
    commandPayload: input.commandPayload ?? {},
    acceptedAt: input.acceptedAt,
    status: 'reserved',
    sideEffectPhase: 'none',
  }
  state.nextExpectedCommandSequence += 1
  return true
}

function claimOrQueueTurnDispatch(
  state: StoredRuntimeState,
  input: ReserveCommandInput
) {
  const payload = input.commandPayload
  if (!isTurnDispatchPayload(payload)) return
  const key = turnBindingKey(payload.sessionId, payload.turnId)
  const laneKey = turnDispatchLaneKey(payload)
  const prior = state.turnQueue[key]
  if (prior) {
    if (prior.commandId !== input.commandId) {
      throw duplicateConflict(`${payload.sessionId}/${payload.turnId}`)
    }
    return
  }
  const entry: DurableTurnQueueEntry = {
    commandId: input.commandId,
    commandSequence: input.commandSequence,
    laneKey,
    sessionId: payload.sessionId,
    turnId: payload.turnId,
    status: 'queued',
  }
  state.turnQueue[key] = entry
  reevaluateEligibleTurnClaims(state)
  if (entry.status === 'claimed') entry.status = 'submitting'
  if (entry.status === 'queued') {
    finishCommand(state, input.commandId, {
      accepted: true,
      commandId: input.commandId,
    })
  }
}

function completeTurnSubmission(
  state: StoredRuntimeState,
  commandId: string,
  acceptance: RuntimeAcceptance
) {
  const entry = Object.values(state.turnQueue).find(
    (candidate) => candidate.commandId === commandId
  )
  if (!entry) return
  if (!acceptance.accepted) {
    if (entry.status === 'submitting' || entry.status === 'claimed') {
      entry.status = 'rejected'
      reevaluateEligibleTurnClaims(state)
    }
    return
  }
  if (acceptance.turnBinding) {
    if (
      acceptance.turnBinding.sessionId !== entry.sessionId ||
      acceptance.turnBinding.turnId !== entry.turnId
    ) {
      throw new RuntimeProtocolError(
        'duplicate_conflict',
        `Turn binding ${acceptance.turnBinding.sessionId}/${acceptance.turnBinding.turnId} does not match queued turn ${entry.sessionId}/${entry.turnId}.`
      )
    }
    recordTurnBinding(state, acceptance.turnBinding)
  }
  if (entry.status === 'submitting' || entry.status === 'claimed') {
    entry.status = 'active'
  }
}

function reevaluateEligibleTurnClaims(state: StoredRuntimeState) {
  const entries = Object.values(state.turnQueue)
  const busyStatuses = new Set<DurableTurnQueueEntry['status']>([
    'submitting',
    'active',
    'claimed',
    'ambiguous',
  ])
  const busySessions = new Set(
    entries
      .filter((entry) => busyStatuses.has(entry.status))
      .map((entry) => entry.sessionId)
  )
  let noopFundedLaneBusy = entries.some(
    (entry) =>
      isNoopFundedLane(entry.laneKey) && busyStatuses.has(entry.status)
  )
  const queued = entries
    .filter((entry) => entry.status === 'queued')
    .sort((left, right) => left.commandSequence - right.commandSequence)
  const oldestQueuedBySession = new Map<string, DurableTurnQueueEntry>()
  for (const entry of queued) {
    if (!oldestQueuedBySession.has(entry.sessionId)) {
      oldestQueuedBySession.set(entry.sessionId, entry)
    }
  }
  const oldestNoopFunded = queued.find((entry) =>
    isNoopFundedLane(entry.laneKey)
  )

  for (const entry of queued) {
    if (oldestQueuedBySession.get(entry.sessionId) !== entry) continue
    const noopFunded = isNoopFundedLane(entry.laneKey)
    if (noopFunded && oldestNoopFunded !== entry) continue
    if (busySessions.has(entry.sessionId)) continue
    if (noopFunded && noopFundedLaneBusy) continue
    entry.status = 'claimed'
    busySessions.add(entry.sessionId)
    if (noopFunded) noopFundedLaneBusy = true
  }
}

function isNoopFundedLane(laneKey: string) {
  return laneKey === 'model:codex/noop'
}

function recordTurnBinding(
  state: StoredRuntimeState,
  binding: AgentTurnBinding
) {
  const key = turnBindingKey(binding.sessionId, binding.turnId)
  const prior = state.turnBindings[key]
  if (
    prior &&
    (prior.driverTurnId !== binding.driverTurnId ||
      prior.generationFence !== binding.generationFence)
  ) {
    throw new RuntimeProtocolError(
      'duplicate_conflict',
      `Turn binding ${binding.sessionId}/${binding.turnId} conflicts with its durable value.`
    )
  }
  state.turnBindings[key] = structuredClone(binding)
}

function isTurnDispatchPayload(
  payload: unknown
): payload is {
  kind: 'turn.dispatch'
  sessionId: string
  turnId: string
} {
  return (
    typeof payload === 'object' &&
    payload !== null &&
    !Array.isArray(payload) &&
    'kind' in payload &&
    payload.kind === 'turn.dispatch' &&
    'sessionId' in payload &&
    typeof payload.sessionId === 'string' &&
    'turnId' in payload &&
    typeof payload.turnId === 'string'
  )
}

function turnDispatchLaneKey(payload: {
  sessionId: string
  options?: unknown
}) {
  const options =
    payload.options &&
    typeof payload.options === 'object' &&
    !Array.isArray(payload.options)
      ? payload.options
      : null
  const modelRef =
    options &&
    'modelRef' in options &&
    typeof options.modelRef === 'string'
      ? options.modelRef.trim()
      : ''
  return modelRef.startsWith('codex/noop/')
    ? 'model:codex/noop'
    : `session:${payload.sessionId}`
}

function commandSessionId(payload: unknown) {
  if (
    typeof payload !== 'object' ||
    payload === null ||
    Array.isArray(payload)
  ) {
    return null
  }
  if ('sessionId' in payload && typeof payload.sessionId === 'string') {
    return payload.sessionId
  }
  return 'kind' in payload &&
    payload.kind === 'agent.send' &&
    'nodeId' in payload &&
    typeof payload.nodeId === 'string'
    ? payload.nodeId
    : null
}

function quarantineAmbiguousTurnSubmission(
  state: StoredRuntimeState,
  entry: DurableTurnQueueEntry
) {
  state.quarantinedSessions[entry.sessionId] = {
    reason: 'turn_submission_ambiguous',
    turnId: entry.turnId,
    quarantinedAt: new Date().toISOString(),
  }
}

function finishCommand(
  state: StoredRuntimeState,
  commandId: string,
  acceptance: RuntimeAcceptance
) {
  const command = state.acceptances[commandId]
  if (!command) {
    throw new Error(
      `runtime_store_invalid: Command ${commandId} was not durably accepted.`
    )
  }
  if (command.status !== 'reserved' && command.status !== 'dispatching') return
  command.status = acceptance.accepted ? 'completed' : 'rejected'
  command.sideEffectPhase = 'terminalized'
  command.acceptance = acceptance
}

function appendEvents(
  state: StoredRuntimeState,
  events: Array<Omit<RuntimeEventEnvelope, 'sequence'>>,
  maxUnacknowledgedEvents: number
) {
  const terminalStatusByTurn = new Map<string, RuntimeTurnResult['status']>()
  for (const [sessionId, results] of Object.entries(state.turnResults)) {
    for (const result of Object.values(results)) {
      if (isTerminalTurnResultStatus(result.status)) {
        terminalStatusByTurn.set(
          turnBindingKey(sessionId, result.turnId),
          result.status
        )
      }
    }
  }
  for (const event of state.events) {
    const terminal = terminalEventIdentity(event)
    if (terminal && !terminalStatusByTurn.has(terminal.key)) {
      terminalStatusByTurn.set(terminal.key, terminal.status)
    }
  }

  const consumedEventIds = new Set<string>()
  const retainedEvents: Array<Omit<RuntimeEventEnvelope, 'sequence'>> = []
  const retainDiagnostic = (
    event: Omit<RuntimeEventEnvelope, 'sequence'>
  ) => {
    if (
      state.eventIds[event.eventId] ||
      consumedEventIds.has(event.eventId)
    ) {
      return
    }
    consumedEventIds.add(event.eventId)
    retainedEvents.push(event)
  }

  for (const event of events) {
    if (
      event.runtimeId !== state.runtimeId ||
      event.generation !== state.generation
    ) {
      staleGeneration(
        'Runtime event envelope does not match the current runtime generation.'
      )
    }
    if (
      state.eventIds[event.eventId] ||
      consumedEventIds.has(event.eventId)
    ) {
      throw duplicateConflict(event.eventId)
    }
    consumedEventIds.add(event.eventId)

    const terminal = terminalEventIdentity(event)
    const started = startedEventIdentity(event)
    const lifecycleKey = terminal?.key ?? started?.key
    const queueEntry = lifecycleKey ? state.turnQueue[lifecycleKey] : undefined
    if (queueEntry?.status === 'cancelled' && (terminal || started)) {
      state.quarantinedSessions[queueEntry.sessionId] = {
        reason: 'cancelled_turn_native_lifecycle_violation',
        turnId: queueEntry.turnId,
        quarantinedAt: event.occurredAt,
      }
      const firstStatus =
        terminalStatusByTurn.get(lifecycleKey!) ?? 'interrupted'
      retainDiagnostic(
        ignoredTurnLifecycleDiagnostic({
          event,
          code: 'runtime.cancelled_turn_native_event_ignored',
          message: `Ignored native lifecycle event after queued turn ${queueEntry.sessionId}/${queueEntry.turnId} was durably cancelled.`,
          firstStatus,
          ignoredStatus: terminal?.status ?? 'inProgress',
        })
      )
      continue
    }
    if (terminal) {
      const firstStatus = terminalStatusByTurn.get(terminal.key)
      if (firstStatus) {
        if (firstStatus !== terminal.status) {
          retainDiagnostic(
            ignoredTurnLifecycleDiagnostic({
              event,
              code: 'runtime.terminal_conflict',
              message: `Ignored conflicting ${terminal.status} terminal after durable ${firstStatus} terminal.`,
              firstStatus,
              ignoredStatus: terminal.status,
            })
          )
        }
        continue
      }
      terminalStatusByTurn.set(terminal.key, terminal.status)
      if (
        queueEntry &&
        (queueEntry.status === 'active' ||
          queueEntry.status === 'submitting' ||
          queueEntry.status === 'claimed')
      ) {
        queueEntry.status = 'terminal'
      }
      retainedEvents.push(event)
      continue
    }

    const firstStatus = started
      ? terminalStatusByTurn.get(started.key)
      : undefined
    if (started && firstStatus) {
      retainDiagnostic(
        ignoredTurnLifecycleDiagnostic({
          event,
          code: 'runtime.post_terminal_event_ignored',
          message: `Ignored turn.started after durable ${firstStatus} terminal.`,
          firstStatus,
          ignoredStatus: 'inProgress',
        })
      )
      continue
    }
    retainedEvents.push(event)
  }

  if (
    state.nextSequence -
      1 -
      state.acknowledgedThrough +
      retainedEvents.length >
    maxUnacknowledgedEvents
  ) {
    throw new RuntimeProtocolError(
      'overloaded',
      'Durable event outbox exceeds its configured bound.'
    )
  }
  for (const eventId of consumedEventIds) state.eventIds[eventId] = true
  // eventIds only guards against a redelivered event, which arrives right after the
  // original; without a bound it grows by one id per event and dominates the state that
  // every transaction parses and rewrites.
  const eventIds = Object.keys(state.eventIds)
  for (const eventId of eventIds.slice(0, Math.max(0, eventIds.length - MAX_REMEMBERED_EVENT_IDS))) {
    delete state.eventIds[eventId]
  }
  projectTurnResults(state, retainedEvents)
  reevaluateEligibleTurnClaims(state)
  for (const event of retainedEvents) {
    state.events.push({ ...structuredClone(event), sequence: state.nextSequence++ })
  }
}

function terminalEventIdentity(
  event: Omit<RuntimeEventEnvelope, 'sequence'>
) {
  const payload = event.agentEvent.event
  if (payload.type !== 'turn.completed') return null
  return {
    key: turnBindingKey(event.agentEvent.sessionId, payload.turn.turnId),
    status: terminalTurnStatus(payload.turn.status),
  }
}

function startedEventIdentity(
  event: Omit<RuntimeEventEnvelope, 'sequence'>
) {
  const payload = event.agentEvent.event
  return payload.type === 'turn.started'
    ? { key: turnBindingKey(event.agentEvent.sessionId, payload.turn.turnId) }
    : null
}

function ignoredTurnLifecycleDiagnostic(input: {
  event: Omit<RuntimeEventEnvelope, 'sequence'>
  code:
    | 'runtime.terminal_conflict'
    | 'runtime.post_terminal_event_ignored'
    | 'runtime.cancelled_turn_native_event_ignored'
  message: string
  firstStatus: RuntimeTurnResult['status']
  ignoredStatus: RuntimeTurnResult['status']
}): Omit<RuntimeEventEnvelope, 'sequence'> {
  const turnId = input.event.agentEvent.turnId
  return {
    runtimeId: input.event.runtimeId,
    generation: input.event.generation,
    eventId: `${input.event.eventId}:${input.code}`,
    sessionId: input.event.sessionId,
    occurredAt: input.event.occurredAt,
    agentEvent: {
      schemaVersion: '1',
      source: {
        driverId: 'noop-orchestration-worker',
        driverGeneration: 0,
        nativeSchemaVersion: 'worker-runtime-store',
      },
      sessionId: input.event.agentEvent.sessionId,
      ...(turnId ? { turnId } : {}),
      event: {
        type: 'warning.raised',
        warning: {
          code: input.code,
          message: input.message,
          severity: 'warning',
          recoverable: false,
          details: {
            ignoredEventId: input.event.eventId,
            firstStatus: input.firstStatus,
            ignoredStatus: input.ignoredStatus,
          },
        },
      },
    },
  }
}

function projectTurnResults(
  state: StoredRuntimeState,
  events: Array<Omit<RuntimeEventEnvelope, 'sequence'>>
) {
  for (const envelope of events) {
    const sessionId = envelope.agentEvent.sessionId
    const payload = envelope.agentEvent.event
    if (payload.type === 'turn.started') {
      upsertTurnResult(state, sessionId, payload.turn.turnId, {
        status: 'inProgress',
      })
      continue
    }
    const item =
      (payload.type === 'item.started' ||
        payload.type === 'item.updated' ||
        payload.type === 'item.completed') &&
      'item' in payload
        ? payload.item
        : undefined
    if (item?.type === 'agentMessage') {
      const current = upsertTurnResult(
        state,
        sessionId,
        item.turnId
      )
      if (item.phase === 'final' || !current.finalText) {
        current.finalText = item.text
      }
      continue
    }
    if (payload.type !== 'turn.completed') continue

    const result = upsertTurnResult(state, sessionId, payload.turn.turnId, {
      status: terminalTurnStatus(payload.turn.status),
    })
    const node = state.graphNodes[sessionId]
    if (!node?.parentNodeId) continue
    if (isTerminal(node.status)) continue
    const status = result.status
    const terminal = structuredClone(result)
    if (status === 'completed') {
      completeNode(node, terminal)
    } else if (status === 'failed') {
      node.status = 'failed'
      node.completionPayload = terminal
      node.hasPendingCompletion = false
      delete node.pendingCompletionPayload
    } else {
      node.status = 'closed'
      node.completionPayload = terminal
      node.hasPendingCompletion = false
      delete node.pendingCompletionPayload
    }
    promoteSatisfiedWaitingNodes(state)
  }
}

function upsertTurnResult(
  state: StoredRuntimeState,
  sessionId: string,
  turnId: string,
  update: Partial<Pick<RuntimeTurnResult, 'status' | 'finalText'>> = {}
) {
  const sessionResults = (state.turnResults[sessionId] ??= {})
  const result = (sessionResults[turnId] ??= {
    sessionId,
    turnId,
    status: 'inProgress',
    finalText: '',
  })
  if (update.finalText !== undefined) result.finalText = update.finalText
  if (
    update.status !== undefined &&
    !isTerminalTurnResultStatus(result.status)
  ) {
    result.status = update.status
  }
  return result
}

function isTerminalTurnResultStatus(status: RuntimeTurnResult['status']) {
  return (
    status === 'completed' ||
    status === 'failed' ||
    status === 'interrupted' ||
    status === 'cancelled'
  )
}

function terminalTurnStatus(status: string): RuntimeTurnResult['status'] {
  return status === 'interrupted' ||
    status === 'failed' ||
    status === 'cancelled'
    ? status
    : 'completed'
}

function turnBindingKey(sessionId: string, turnId: string) {
  return `${sessionId}\u0000${turnId}`
}

function requireGraphNode(state: StoredRuntimeState, nodeId: string) {
  const node = state.graphNodes[nodeId]
  if (!node) {
    throw new RuntimeProtocolError(
      'runtime_unavailable',
      `Graph node ${nodeId} is not registered.`
    )
  }
  return node
}

function dependencyPathContains(
  state: StoredRuntimeState,
  from: string,
  target: string,
  visited = new Set<string>()
): boolean {
  if (from === target) return true
  if (visited.has(from)) return false
  visited.add(from)
  return (state.dependencies[from] ?? []).some((dependency) =>
    dependencyPathContains(state, dependency, target, visited)
  )
}

function hasIncompleteDependencies(state: StoredRuntimeState, nodeId: string) {
  return (state.dependencies[nodeId] ?? []).some(
    (dependencyId) => !isTerminal(requireGraphNode(state, dependencyId).status)
  )
}

function promoteSatisfiedWaitingNodes(state: StoredRuntimeState) {
  for (const node of Object.values(state.graphNodes)) {
    if (
      node.status === 'waiting' &&
      node.hasPendingCompletion &&
      !hasIncompleteDependencies(state, node.nodeId)
    ) {
      completeNode(node, node.pendingCompletionPayload)
    }
  }
}

function completeNode(node: StoredGraphNode, payload: unknown) {
  node.status = 'completed'
  node.completionPayload = payload
  node.hasPendingCompletion = false
  delete node.pendingCompletionPayload
}

function isTerminal(status: RuntimeGraphNodeStatus) {
  return status === 'completed' || status === 'failed' || status === 'closed'
}

function recordPendingCorrelation(
  records: Record<string, PendingCorrelation>,
  kind: string,
  domainId: string,
  input: {
    sessionId?: string | null
    nodeId?: string | null
    driverRequestId?: string | null
    processGeneration?: number | null
    payload?: unknown
  }
) {
  if (input.processGeneration != null) {
    assertPositiveInteger(input.processGeneration, 'processGeneration')
  }
  const next = {
    sessionId: input.sessionId ?? null,
    nodeId: input.nodeId ?? null,
    driverRequestId: input.driverRequestId ?? null,
    processGeneration: input.processGeneration ?? null,
  }
  const existing = records[domainId]
  if (existing) {
    if (
      existing.status !== 'pending' ||
      existing.sessionId !== next.sessionId ||
      existing.nodeId !== next.nodeId ||
      existing.driverRequestId !== next.driverRequestId ||
      existing.processGeneration !== next.processGeneration
    ) {
      throw new RuntimeProtocolError(
        'duplicate_conflict',
        `Pending ${kind} correlation ${domainId} conflicts with an existing ${existing.status} record.`
      )
    }
    existing.payload = input.payload ?? {}
    return
  }
  records[domainId] = {
    ...next,
    status: 'pending',
    payload: input.payload ?? {},
  }
}

function readRequestKind(value: unknown) {
  if (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    'requestKind' in value &&
    typeof value.requestKind === 'string'
  ) {
    return value.requestKind
  }
  return undefined
}

function sequenceGap(expectedSequence: number, message: string) {
  return new RuntimeProtocolError('sequence_gap', message, { expectedSequence })
}

function duplicateConflict(id: string) {
  return new RuntimeProtocolError(
    'duplicate_conflict',
    `Durable identity ${id} conflicts with an existing record.`
  )
}

function staleGeneration(message = 'Stale runtime generation.'): never {
  throw new RuntimeProtocolError('stale_generation', message)
}

function invalidParams(message: string): never {
  throw new RuntimeProtocolError('invalid_params', message)
}

function assertPositiveInteger(value: number, label: string) {
  if (!Number.isSafeInteger(value) || value <= 0) {
    invalidParams(`${label} must be a positive integer.`)
  }
}

function assertNonNegativeInteger(value: number, label: string) {
  if (!Number.isSafeInteger(value) || value < 0) {
    invalidParams(`${label} must be a non-negative integer.`)
  }
}
