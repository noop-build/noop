import { createHash } from 'node:crypto'
import type {
  AgentDriverInitialization,
  AgentEvent,
  AgentRuntime,
  AgentSessionBinding,
  BundledAgentDriver,
  RuntimeAcceptance,
  RuntimeCommand,
  RuntimeCommandIntent,
  RuntimeCursor,
  RuntimeEvent,
  RuntimeEventBatch,
  RuntimeEventEnvelope,
  RuntimeGeneration,
  RuntimeInitialization,
  RuntimeLifecycleState,
  RuntimeSnapshot,
  ShutdownReason,
  CanonicalRuntimeAgentEvent,
  ExecutionProfile,
  TurnExecutionOptions,
} from '@noop-build/agent-runtime-contracts'
import {
  RuntimeProtocolError,
  createRuntimeGeneration,
  runtimeProtocolError,
  truncateMiddle,
} from '@noop-build/agent-runtime-contracts'
import {
  canonicalRuntimeJsonDigest,
  canonicalRuntimeCommandPayloadDigest,
} from './command-digest.js'
import { AgentSessionRegistry } from './session-registry.js'
import type { RuntimeStore, RuntimeStoreSnapshot } from './runtime-store.js'

export type OrchestrationWorkerOptions = {
  driver: BundledAgentDriver
  runtimeId: string
  runtimeGeneration: number
  workspaceResolver: (workspaceRef: string) => string | Promise<string>
  runtimeStore?: RuntimeStore
  onEventsReady?: () => void | Promise<void>
  driverId?: string
  driverContractVersion?: string
  commandHistoryCapacity?: number
}

type RuntimeEventSpec = {
  kind: string
  payload: unknown
}

type CommandExecution = {
  acceptance: RuntimeAcceptance
  eventSpecs: RuntimeEventSpec[]
}

type ForkCapableDriver = {
  forkSession(input: {
    sessionId: string
    newSessionId: string
    generationFence: string
    lastTurnId?: string | null
  }): Promise<AgentSessionBinding>
}

export class OrchestrationWorker implements AgentRuntime {
  readonly #driver: BundledAgentDriver
  readonly #driverId: string
  readonly #driverContractVersion: string
  readonly #executionProfileDigests = new Map<string, string>()
  readonly #executionProfileVersions = new Map<string, string>()
  readonly #executionProfiles = new Map<string, ExecutionProfile>()
  readonly #sessionTurnLocks = new Map<string, Promise<void>>()
  readonly #activeTurns = new Map<string, string>()
  readonly #workspaceResolver: (
    workspaceRef: string
  ) => string | Promise<string>
  readonly #generation: RuntimeGeneration
  readonly #store: RuntimeStore | null
  readonly #onEventsReady: (() => void | Promise<void>) | undefined
  readonly #registry = new AgentSessionRegistry()
  readonly #events: RuntimeEvent[] = []
  readonly #acceptances = new Map<string, RuntimeAcceptance>()
  readonly #payloadDigests = new Map<string, string>()
  readonly #driverRestoredSessions = new Set<string>()
  #driverEventPumpStarted = false
  readonly #commandHistoryCapacity: number
  #lifecycle: RuntimeLifecycleState = 'starting'
  #initialization: Promise<RuntimeInitialization> | null = null
  #driverEventPump: Promise<void> | null = null
  #driverGeneration = 0
  #eventSequence = 0

  constructor(options: OrchestrationWorkerOptions) {
    this.#driver = options.driver
    this.#driverId = options.driverId ?? 'unknown-driver'
    this.#driverContractVersion = options.driverContractVersion ?? 'unknown'
    this.#workspaceResolver = options.workspaceResolver
    this.#generation = createRuntimeGeneration(
      options.runtimeId,
      options.runtimeGeneration
    )
    this.#store = options.runtimeStore ?? null
    this.#onEventsReady = options.onEventsReady
    this.#commandHistoryCapacity = options.commandHistoryCapacity ?? 256
    this.#lifecycle = 'running'
  }

  async dispatch(intent: RuntimeCommandIntent): Promise<RuntimeAcceptance> {
    const generationError = this.#validateIntentGeneration(intent)
    if (generationError) return generationError
    if (
      this.#lifecycle !== 'running' &&
      intent.command.kind !== 'runtime.reconcile'
    ) {
      return this.#reject(
        intent.commandId,
        'runtime_unavailable',
        'Orchestration Worker is not accepting commands.'
      )
    }
    if (this.#store) {
      if (intent.command.kind === 'turn.interrupt') {
        return this.#dispatchTurnInterruptDurably({
          ...intent,
          command: intent.command,
        })
      }
      if (intent.command.kind === 'turn.dispatch') {
        return this.#dispatchTurnDispatchDurably({
          ...intent,
          command: intent.command,
        })
      }
      return this.#dispatchDurably(intent)
    }

    const payloadDigest =
      intent.payloadDigest ??
      canonicalRuntimeCommandPayloadDigest({
        requiredCapability: intent.requiredCapability ?? intent.command.kind,
        command: intent.command,
      })
    const prior = this.#acceptances.get(intent.commandId)
    if (prior) {
      if (this.#payloadDigests.get(intent.commandId) !== payloadDigest) {
        return this.#reject(
          intent.commandId,
          'duplicate_conflict',
          `Command ${intent.commandId} conflicts with its prior payload.`
        )
      }
      return prior
    }
    const execution = await this.#executeCommand(intent)
    this.#remember(intent.commandId, execution.acceptance, payloadDigest)
    this.#recordRuntimeEvents(intent.commandId, execution.eventSpecs)
    return execution.acceptance
  }

  async *events(cursor: RuntimeCursor): AsyncIterable<RuntimeEventBatch> {
    if (this.#store) {
      await this.#restoreSessionsFromStore()
      const after = parseCursor(cursor.value)
      const snapshot = await this.#store.snapshot()
      const events = snapshot.outbox
        .filter((event) => event.sequence > after)
        .map((event) => ({
          eventId: event.eventId,
          sessionId: event.sessionId,
          cursor: String(event.sequence),
          payload: event.agentEvent.event,
        }))
      if (events.length === 0) return
      yield {
        cursor: { value: events.at(-1)!.cursor },
        events,
      }
      return
    }

    const after = parseCursor(cursor.value)
    const events = this.#events.filter(
      (event) => parseCursor(event.cursor) > after
    )
    if (events.length === 0) return
    yield {
      cursor: { value: events.at(-1)!.cursor },
      events,
    }
  }

  async snapshot(): Promise<RuntimeSnapshot> {
    if (this.#store) {
      const snapshot = await this.#store.snapshot()
      await this.#restoreSessionsFromStore(snapshot)
      const runtimeSnapshot = {
        cursor: { value: String(snapshot.nextSequence - 1) },
        lifecycle:
          snapshot.lifecycle === 'running'
            ? this.#lifecycle
            : snapshot.lifecycle,
        sessions: this.#registry.snapshot(),
        generation: this.#generation,
        executionAuthorityCount: this.#initialization ? 1 : 0,
        outbox: snapshot.outbox,
        acknowledgedThrough: snapshot.acknowledgedThrough,
        nextExpectedCommandSequence: snapshot.nextExpectedCommandSequence,
        graphNodes: snapshot.graphNodes,
        graphMailbox: snapshot.graphMailbox,
      }
      return runtimeSnapshot as RuntimeSnapshot
    }
    return {
      cursor: { value: String(this.#eventSequence) },
      lifecycle: this.#lifecycle,
      sessions: this.#registry.snapshot(),
      generation: this.#generation,
      executionAuthorityCount: this.#initialization ? 1 : 0,
    }
  }

  async shutdown(reason: ShutdownReason): Promise<void> {
    if (this.#lifecycle === 'stopped') return
    this.#lifecycle = 'draining'
    if (this.#store) await this.#store.markDraining(reason)
    if (this.#store) await this.#store.markStopped(reason)
    await this.#driver.shutdown(reason)
    this.#lifecycle = 'stopped'
  }

  async #dispatchDurably(
    intent: RuntimeCommandIntent,
    prepared?: {
      reserved: Awaited<ReturnType<RuntimeStore['reserveCommand']>>
      payloadDigest: string
    }
  ): Promise<RuntimeAcceptance> {
    const before = await this.#store!.snapshot()
    await this.#restoreSessionsFromStore(
      before,
      // A session moving to another directory resumes only there, not first where it was.
      intent.command.kind === 'session.resume' && intent.command.workspaceRef !== undefined
        ? undefined
        : commandTargetSessionId(intent.command)
    )
    const commandSequence =
      intent.commandSequence ?? before.nextExpectedCommandSequence
    const payloadDigest =
      prepared?.payloadDigest ??
      intent.payloadDigest ??
      canonicalRuntimeCommandPayloadDigest({
        requiredCapability: intent.requiredCapability ?? intent.command.kind,
        command: intent.command,
      })
    const reservationInput = {
      commandId: intent.commandId,
      commandSequence,
      payloadDigest,
      requiredCapability: intent.requiredCapability ?? intent.command.kind,
      commandPayload: intent.command,
      acceptedAt: new Date().toISOString(),
    }
    const reserved =
      prepared?.reserved ??
      (await this.#store!.reserveCommand(reservationInput))
    const durableCommand = reserved.command
    if (durableCommand.acceptance) {
      this.#remember(
        intent.commandId,
        durableCommand.acceptance,
        payloadDigest
      )
      return durableCommand.acceptance
    }
    if (!reserved.created) {
      return this.#reject(
        intent.commandId,
        'runtime_unavailable',
        `Command ${intent.commandId} is ${durableCommand.status}; recovery requires runtime.reconcile before replay.`
      )
    }

    await this.#store!.markCommandDispatchStarted(intent.commandId)
    let execution: CommandExecution
    try {
      execution = await this.#executeCommand(intent)
    } catch (error) {
      await this.#store!.markCommandAmbiguous(
        intent.commandId,
        {
          message: error instanceof Error ? error.message : String(error),
          commandKind: intent.command.kind,
        },
        this.#eventEnvelopes(intent.commandId, [
          {
            kind: 'runtime.dispatch_ambiguous',
            payload: {
              commandId: intent.commandId,
              commandKind: intent.command.kind,
            },
          },
        ])
      )
      await this.#notifyEventsReady()
      throw error
    }
    await this.#store!.completeCommand(
      intent.commandId,
      execution.acceptance,
      this.#eventEnvelopes(intent.commandId, execution.eventSpecs)
    )
    if (execution.eventSpecs.length > 0) await this.#notifyEventsReady()
    this.#remember(intent.commandId, execution.acceptance, payloadDigest)
    if (intent.command.kind === 'runtime.initialize') {
      this.#startDriverEventsPump('runtime')
      await this.#submitAllClaimedQueuedTurns()
    }
    return execution.acceptance
  }

  async #dispatchTurnInterruptDurably(
    intent: RuntimeCommandIntent & {
      command: Extract<RuntimeCommand, { kind: 'turn.interrupt' }>
    }
  ) {
    const snapshot = await this.#store!.snapshot()
    const commandSequence =
      intent.commandSequence ?? snapshot.nextExpectedCommandSequence
    const payloadDigest =
      intent.payloadDigest ??
      canonicalRuntimeCommandPayloadDigest({
        requiredCapability: intent.requiredCapability ?? intent.command.kind,
        command: intent.command,
      })
    const interrupted = this.#interruptedTurnExecution(
      intent.commandId,
      intent.command.sessionId,
      intent.command.turnId
    )
    const cancellation = await this.#store!.cancelQueuedTurn({
      command: {
        commandId: intent.commandId,
        commandSequence,
        payloadDigest,
        requiredCapability:
          intent.requiredCapability ?? intent.command.kind,
        commandPayload: intent.command,
        acceptedAt: new Date().toISOString(),
      },
      sessionId: intent.command.sessionId,
      turnId: intent.command.turnId,
      acceptance: interrupted.acceptance,
      events: this.#eventEnvelopes(intent.commandId, interrupted.eventSpecs),
    })
    if (cancellation.handled) {
      const acceptance = cancellation.command.acceptance!
      this.#remember(intent.commandId, acceptance, payloadDigest)
      await this.#notifyEventsReady()
      await this.#submitAllClaimedQueuedTurns()
      return acceptance
    }
    const acceptance = await this.#withSessionTurnLock(intent.command.sessionId, () =>
      this.#dispatchDurably(intent, {
        reserved: cancellation,
        payloadDigest,
      })
    )
    await this.#submitAllClaimedQueuedTurns()
    return acceptance
  }

  async #dispatchTurnDispatchDurably(
    intent: RuntimeCommandIntent & {
      command: Extract<RuntimeCommand, { kind: 'turn.dispatch' }>
    }
  ) {
    const snapshot = await this.#store!.snapshot()
    if (snapshot.quarantinedSessions[intent.command.sessionId]?.reason === 'turn_submission_ambiguous') {
      await this.#restoreSessionsFromStore(snapshot, intent.command.sessionId)
    }
    const commandSequence =
      intent.commandSequence ?? snapshot.nextExpectedCommandSequence
    const payloadDigest =
      intent.payloadDigest ??
      canonicalRuntimeCommandPayloadDigest({
        requiredCapability: intent.requiredCapability ?? intent.command.kind,
        command: intent.command,
      })
    const reserved = await this.#store!.reserveCommand({
      commandId: intent.commandId,
      commandSequence,
      payloadDigest,
      requiredCapability: intent.requiredCapability ?? intent.command.kind,
      commandPayload: intent.command,
      acceptedAt: new Date().toISOString(),
    })
    if (reserved.command.acceptance) {
      this.#remember(
        intent.commandId,
        reserved.command.acceptance,
        payloadDigest
      )
      return reserved.command.acceptance
    }
    const acceptance = await this.#withSessionTurnLock(intent.command.sessionId, () =>
      this.#dispatchDurably(intent, { reserved, payloadDigest })
    )
    await this.#submitAllClaimedQueuedTurns()
    return acceptance
  }

  async #executeCommand(
    intent: RuntimeCommandIntent
  ): Promise<CommandExecution> {
    const { commandId, command } = intent
    if (command.kind === 'runtime.initialize') {
      if (!this.#initialization) {
        this.#initialization = this.#initialize(command)
      }
      const initialization = await this.#initialization
      return {
        acceptance: { accepted: true, commandId, initialization },
        eventSpecs: [{ kind: 'runtime/initialized', payload: initialization }],
      }
    }
    if (!this.#initialization && command.kind !== 'runtime.reconcile') {
      return {
        acceptance: this.#reject(
          commandId,
          'not_initialized',
          'Runtime must initialize before commands.'
        ),
        eventSpecs: [],
      }
    }
    return this.#dispatchRuntimeCommand(
      intent as RuntimeCommandIntent & {
        command: Exclude<RuntimeCommand, { kind: 'runtime.initialize' }>
      }
    )
  }

  async #initialize(
    command: Extract<RuntimeCommand, { kind: 'runtime.initialize' }>
  ): Promise<RuntimeInitialization> {
    const initialization = await this.#driver.initialize({
      clientInfo: command.clientInfo,
      capabilities: command.capabilities,
      processIncarnation: (await this.#store?.snapshot())?.driverIncarnation,
    })
    if (!isDriverInitialization(initialization)) {
      throw new Error(
        'driver_unavailable: bundled driver did not return initialization evidence.'
      )
    }
    this.#driverGeneration = initialization.driverGeneration
    await this.#restoreSessionsFromStore()
    return {
      ...initialization,
      executionAuthority: this.#generation.fence,
      runtimeGeneration: this.#generation,
    }
  }

  async #dispatchRuntimeCommand(
    intent: RuntimeCommandIntent & {
      command: Exclude<RuntimeCommand, { kind: 'runtime.initialize' }>
    }
  ): Promise<CommandExecution> {
    const { commandId, command } = intent
    if (command.kind === 'agent.send') {
      await this.#store?.recordGraphMessage({
        messageId: `${commandId}:message`,
        idempotencyKey: commandId,
        fromNodeId: null,
        toNodeId: command.nodeId,
        ...(command.turnId ? { turnId: command.turnId } : {}),
        payload: command.message,
        createdAt: new Date().toISOString(),
      })
      if (command.input) {
        if (!this.#registry.get(command.nodeId)) {
          return {
            acceptance: this.#reject(
              commandId,
              'runtime_unavailable',
              `Agent node ${command.nodeId} has no Driver session.`
            ),
            eventSpecs: [],
          }
        }
        const turnId = command.turnId ?? `${commandId}:turn`
        const acceptance = await this.#driver.dispatch({
          commandId,
          command: {
            kind: 'turn.dispatch',
            sessionId: command.nodeId,
            turnId,
            input: command.input,
            ...(command.options ? { options: command.options } : {}),
          },
        })
        if (acceptance.accepted && acceptance.turnBinding) {
          await this.#store?.recordTurnBinding(acceptance.turnBinding)
        }
        return {
          acceptance,
          eventSpecs: await this.#collaborationEventSpecs(
            'send',
            command.nodeId,
            command.message
          ),
        }
      }
      return this.#accept(
        commandId,
        await this.#collaborationEventSpecs(
          'send',
          command.nodeId,
          command.message
        )
      )
    }
    if (command.kind === 'agent.wait') {
      for (const dependency of command.dependencies ?? []) {
        await this.#store?.addDependency(command.nodeId, dependency)
      }
      await this.#store?.waitGraphNode(command.nodeId)
      return this.#accept(
        commandId,
        await this.#collaborationEventSpecs('wait', command.nodeId)
      )
    }
    if (command.kind === 'agent.resume') {
      await this.#store?.resumeGraphNode(command.nodeId)
      return this.#accept(
        commandId,
        await this.#collaborationEventSpecs('resume', command.nodeId)
      )
    }
    if (command.kind === 'agent.close') {
      if (this.#registry.get(command.nodeId)) {
        await this.#driver.dispatch({
          commandId: `${commandId}:session-close`,
          command: { kind: 'session.close', sessionId: command.nodeId },
        })
        await this.#store?.closeSessionBinding(command.nodeId)
      }
      await this.#store?.completeGraphNode(
        command.nodeId,
        command.result ?? null
      )
      return this.#accept(
        commandId,
        await this.#collaborationEventSpecs('close', command.nodeId)
      )
    }
    if (command.kind === 'agent.fail') {
      await this.#store?.failGraphNode(command.nodeId, command.error)
      return this.#accept(
        commandId,
        await this.#collaborationEventSpecs('close', command.nodeId)
      )
    }
    if (command.kind === 'agent.cancel') {
      if (this.#registry.get(command.nodeId)) {
        await this.#driver.dispatch({
          commandId: `${commandId}:session-close`,
          command: { kind: 'session.close', sessionId: command.nodeId },
        })
        await this.#store?.closeSessionBinding(command.nodeId)
      }
      await this.#store?.cancelGraphNode(
        command.nodeId,
        command.reason ?? 'cancelled'
      )
      return this.#accept(
        commandId,
        await this.#collaborationEventSpecs('close', command.nodeId)
      )
    }
    if (command.kind === 'agent.budget.consume') {
      try {
        await this.#store?.consumeBudget(command.nodeId, {
          tokens: command.tokens,
          milliseconds: command.milliseconds,
        })
      } catch (error) {
        if (
          error instanceof RuntimeProtocolError &&
          error.data.reason === 'overloaded'
        ) {
          return {
            acceptance: this.#reject(
              commandId,
              'overloaded',
              'Agent budget is exhausted.'
            ),
            eventSpecs: [
              {
                kind: 'agent.budget_exhausted',
                payload: { nodeId: command.nodeId },
              },
            ],
          }
        }
        throw error
      }
      return this.#accept(commandId, [
        { kind: 'agent.budget_consumed', payload: { nodeId: command.nodeId } },
      ])
    }
    if (command.kind === 'approval.respond') {
      const correlation = await this.#store?.getPendingApproval(
        command.approvalId
      )
      if (!correlation) {
        return {
          acceptance: this.#reject(
            commandId,
            'runtime_unavailable',
            `Approval correlation ${command.approvalId} is not pending.`
          ),
          eventSpecs: [],
        }
      }
      await this.#driver.respond({
        sessionId: correlation.sessionId,
        requestId: correlation.driverRequestId,
        response: approvalDriverResponse({
          approved: command.approved,
          requestKind: correlation.requestKind,
          response: command.response,
        }),
      })
      await this.#store?.completePendingApproval({
        approvalId: command.approvalId,
        approved: command.approved,
        response: command.response,
      })
      return this.#accept(commandId, [
        {
          kind: 'approval.responded',
          payload: {
            approvalId: command.approvalId,
            approved: command.approved,
          },
        },
      ])
    }
    if (command.kind === 'userInput.respond') {
      const correlation = await this.#store?.getPendingUserInput(
        command.inputRequestId
      )
      if (!correlation) {
        return {
          acceptance: this.#reject(
            commandId,
            'runtime_unavailable',
            `User input correlation ${command.inputRequestId} is not pending.`
          ),
          eventSpecs: [],
        }
      }
      await this.#driver.respond({
        sessionId: correlation.sessionId,
        requestId: correlation.driverRequestId,
        response: command.response,
      })
      await this.#store?.completePendingUserInput({
        inputRequestId: command.inputRequestId,
        response: command.response,
      })
      return this.#accept(commandId, [
        {
          kind: 'userInput.responded',
          payload: { inputRequestId: command.inputRequestId },
        },
      ])
    }
    if (command.kind === 'tool.respond') {
      const profile = this.#executionProfiles.get(command.sessionId)
      if (!profile?.toolGrants.some(grant => grant === 'noop:browser' || grant === 'noop:plugins')) {
        return {
          acceptance: this.#reject(
            commandId,
            'unsupported_capability',
            `Session ${command.sessionId} cannot respond to hosted tools.`
          ),
          eventSpecs: [],
        }
      }
      await this.#driver.respond({
        sessionId: command.sessionId,
        requestId: command.requestId,
        response: command.response,
      })
      // The driver emits the canonical tool completion and its visible result.
      return this.#accept(commandId, [])
    }
    if (command.kind === 'session.start') {
      const profile = command.executionProfile
      const profileIssue = this.#executionProfileIssue(profile)
      if (profileIssue) {
        return {
          acceptance: this.#reject(
            commandId,
            'unsupported_capability',
            profileIssue
          ),
          eventSpecs: [],
        }
      }
      const executionProfileDigest = canonicalRuntimeJsonDigest(profile)
      const workspaceRoot = await this.#workspaceResolver(profile.workspaceRef)
      const binding = await this.#driver.startSession({
        sessionId: command.sessionId,
        generationFence: this.#generation.fence,
        workspaceRoot,
        executionProfile: profile,
        executionProfileDigest,
      })
      this.#registry.register(binding)
      await this.#recordSessionBinding(
        binding,
        profile,
        executionProfileDigest
      )
      this.#executionProfiles.set(command.sessionId, profile)
      this.#startDriverEventsPump(binding.sessionId)
      return this.#accept(commandId, [
        { kind: 'session.started', payload: { sessionId: command.sessionId } },
        ...reportedEffortEventSpecs(binding),
      ])
    }
    if (command.kind === 'session.resume') {
      const current = this.#registry.get(command.sessionId)
      if (!current) {
        return {
          acceptance: this.#reject(
            commandId,
            'runtime_unavailable',
            `Agent session ${command.sessionId} is not registered.`
          ),
          eventSpecs: [],
        }
      }
      const executionProfileDigest = this.#executionProfileDigests.get(
        command.sessionId
      )
      const executionProfileVersion = this.#executionProfileVersions.get(
        command.sessionId
      )
      const executionProfile = this.#executionProfiles.get(command.sessionId)
      if (
        !executionProfileDigest ||
        !executionProfileVersion ||
        !executionProfile
      ) {
        return {
          acceptance: this.#reject(
            commandId,
            'runtime_unavailable',
            `Execution profile for session ${command.sessionId} is unavailable.`
          ),
          eventSpecs: [],
        }
      }
      // A new driver moves the session to another account, a new workspaceRef to
      // another directory; the rest of its profile stays.
      const movesWorkspace =
        command.workspaceRef !== undefined &&
        command.workspaceRef !== executionProfile.workspaceRef
      if (movesWorkspace && this.#driverRestoredSessions.has(command.sessionId)) {
        return {
          acceptance: this.#reject(
            commandId,
            'invalid_request',
            `Session ${command.sessionId} is open in its Driver; it can move to another directory only before it is resumed.`
          ),
          eventSpecs: [],
        }
      }
      const moves = !!command.driver || movesWorkspace
      const resumeProfile = moves
        ? {
            ...executionProfile,
            ...(command.driver ? { driver: command.driver } : {}),
            ...(movesWorkspace ? { workspaceRef: command.workspaceRef! } : {}),
          }
        : executionProfile
      const resumeProfileDigest = moves
        ? canonicalRuntimeJsonDigest(resumeProfile)
        : executionProfileDigest
      const profileIssue = command.driver
        ? this.#executionProfileIssue(resumeProfile)
        : undefined
      if (profileIssue) {
        return {
          acceptance: this.#reject(commandId, 'unsupported_capability', profileIssue),
          eventSpecs: [],
        }
      }
      let binding
      try {
        binding = await this.#driver.resumeSession({
          sessionId: current.sessionId,
          nativeSessionId: current.nativeSessionId,
          generationFence: this.#generation.fence,
          workspaceRoot: await this.#workspaceResolver(
            resumeProfile.workspaceRef
          ),
          executionProfile: resumeProfile,
          ...(command.driver ? { fromExecutionProfile: executionProfile } : {}),
        })
      } catch (error) {
        // A failed move leaves the native session in place; only a plain resume retires it.
        if (!moves) await this.#retireMissingNativeSession(command.sessionId)
        return {
          acceptance: this.#reject(
            commandId,
            'runtime_unavailable',
            error instanceof Error ? error.message : String(error)
          ),
          eventSpecs: [],
        }
      }
      this.#registry.register(binding)
      await this.#recordSessionBinding(
        binding,
        resumeProfile,
        resumeProfileDigest
      )
      this.#startDriverEventsPump(binding.sessionId)
      return this.#accept(commandId, [
        { kind: 'session.resumed', payload: { sessionId: command.sessionId } },
        ...reportedEffortEventSpecs(binding),
      ])
    }
    if (command.kind === 'session.fork') {
      if (!isForkCapableDriver(this.#driver)) {
        return this.#unsupported(
          commandId,
          'session.fork requires a Driver forkSession implementation.'
        )
      }
      const executionProfileDigest = this.#executionProfileDigests.get(
        command.sessionId
      )
      const executionProfileVersion = this.#executionProfileVersions.get(
        command.sessionId
      )
      const executionProfile = this.#executionProfiles.get(command.sessionId)
      if (
        !executionProfileDigest ||
        !executionProfileVersion ||
        !executionProfile
      ) {
        return {
          acceptance: this.#reject(
            commandId,
            'runtime_unavailable',
            `Execution profile for session ${command.sessionId} is unavailable.`
          ),
          eventSpecs: [],
        }
      }
      let binding: AgentSessionBinding
      try {
        binding = await this.#driver.forkSession({
          sessionId: command.sessionId,
          newSessionId: command.newSessionId,
          generationFence: this.#generation.fence,
          lastTurnId: command.lastTurnId?.startsWith('turn_')
            ? undefined
            : command.lastTurnId,
        })
      } catch {
        binding = await this.#driver.startSession({
          sessionId: command.newSessionId,
          generationFence: this.#generation.fence,
          workspaceRoot: await this.#workspaceResolver(
            executionProfile.workspaceRef
          ),
          executionProfile,
          executionProfileDigest,
        })
      }
      this.#registry.register(binding)
      await this.#recordSessionBinding(
        binding,
        executionProfile,
        executionProfileDigest
      )
      this.#executionProfiles.set(command.newSessionId, executionProfile)
      this.#executionProfileDigests.set(
        command.newSessionId,
        executionProfileDigest
      )
      this.#executionProfileVersions.set(
        command.newSessionId,
        executionProfileVersion
      )
      this.#startDriverEventsPump(binding.sessionId)
      return this.#accept(commandId, [
        {
          kind: 'session.forked',
          payload: {
            sessionId: command.sessionId,
            newSessionId: command.newSessionId,
          },
        },
      ])
    }
    if (command.kind === 'session.close') {
      const acceptance = await this.#driver.dispatch({
        commandId,
        command: { kind: 'session.close', sessionId: command.sessionId },
      })
      await this.#store?.closeSessionBinding(command.sessionId)
      this.#executionProfileDigests.delete(command.sessionId)
      this.#executionProfileVersions.delete(command.sessionId)
      return { acceptance, eventSpecs: [] }
    }
    if (command.kind === 'session.goalSet' || command.kind === 'session.goalClear') {
      if (!this.#registry.get(command.sessionId)) {
        return {
          acceptance: this.#reject(
            commandId,
            'runtime_unavailable',
            `Agent session ${command.sessionId} is not registered.`
          ),
          eventSpecs: [],
        }
      }
      const acceptance = await this.#driver.dispatch(
        command.kind === 'session.goalSet'
          ? {
              commandId,
              command: {
                kind: 'session.goalSet',
                sessionId: command.sessionId,
                objective: command.objective,
              },
            }
          : {
              commandId,
              command: { kind: 'session.goalClear', sessionId: command.sessionId },
            }
      )
      return { acceptance, eventSpecs: [] }
    }
    if (command.kind === 'turn.dispatch') {
      if (!this.#registry.get(command.sessionId)) {
        return {
          acceptance: this.#reject(
            commandId,
            'runtime_unavailable',
            `Agent session ${command.sessionId} is not registered.`
          ),
          eventSpecs: [],
        }
      }
      const acceptance = await this.#driver.dispatch({
        commandId,
        command: {
          kind: 'turn.dispatch',
          sessionId: command.sessionId,
          turnId: command.turnId,
          input: command.input,
          ...(command.options === undefined
            ? {}
            : { options: command.options }),
        },
      })
      return { acceptance, eventSpecs: [] }
    }
    if (command.kind === 'turn.steer') {
      if (!this.#registry.get(command.sessionId)) {
        return {
          acceptance: this.#reject(
            commandId,
            'runtime_unavailable',
            `Agent session ${command.sessionId} is not registered.`
          ),
          eventSpecs: [],
        }
      }
      const acceptance = await this.#driver.dispatch({
        commandId,
        command: {
          kind: 'turn.steer',
          sessionId: command.sessionId,
          turnId: command.turnId,
          input: command.input,
          generationFence: this.#generation.fence,
        },
      })
      if (acceptance.accepted && acceptance.turnBinding) {
        await this.#store?.recordTurnBinding(acceptance.turnBinding)
      }
      return { acceptance, eventSpecs: [] }
    }
    if (command.kind === 'turn.interrupt') {
      await this.#driver.interrupt({
        sessionId: command.sessionId,
        turnId: command.turnId,
        generationFence: this.#generation.fence,
      })
      return this.#interruptedTurnExecution(
        commandId,
        command.sessionId,
        command.turnId
      )
    }
    if (command.kind === 'review.start') {
      const acceptance = await this.#driver.dispatch(
        command.delivery === 'detached'
          ? {
              commandId,
              command: {
                kind: 'review.start' as const,
                sessionId: command.sessionId,
                reviewSessionId: command.reviewSessionId,
                turnId: command.turnId,
                target: command.target,
                delivery: 'detached' as const,
              },
            }
          : {
              commandId,
              command: {
                kind: 'review.start' as const,
                sessionId: command.sessionId,
                turnId: command.turnId,
                target: command.target,
                delivery: 'inline' as const,
              },
            }
      )
      return { acceptance, eventSpecs: [] }
    }
    if (command.kind === 'runtime.reconcile') {
      const snapshot = await this.#store?.snapshot()
      const ambiguousCommands = Object.entries(snapshot?.acceptances ?? {})
        .filter(
          ([, durable]) =>
            durable.status === 'reserved' || durable.status === 'dispatching'
        )
        .map(([ambiguousCommandId, durable]) => ({
          commandId: ambiguousCommandId,
          status: durable.status,
          commandKind: durable.requiredCapability,
        }))
      for (const ambiguous of ambiguousCommands) {
        await this.#store?.markCommandAmbiguous(
          ambiguous.commandId,
          ambiguous,
          this.#eventEnvelopes(`reconcile:${ambiguous.commandId}`, [
            { kind: 'runtime.dispatch_ambiguous', payload: ambiguous },
          ])
        )
      }
      return this.#accept(commandId, [
        {
          kind: 'runtime.reconciled',
          payload: {
            runtimeId: this.#generation.runtimeId,
            generation: this.#generation.generation,
            ambiguousCommands,
          },
        },
      ])
    }
    return this.#accept(commandId, [
      {
        kind: 'runtime.reconciled',
        payload: {
          runtimeId: this.#generation.runtimeId,
          generation: this.#generation.generation,
        },
      },
    ])
  }

  #accept(commandId: string, eventSpecs: RuntimeEventSpec[]): CommandExecution {
    return { acceptance: { accepted: true, commandId }, eventSpecs }
  }

  #interruptedTurnExecution(
    commandId: string,
    sessionId: string,
    turnId: string
  ) {
    return this.#accept(commandId, [
      {
        kind: 'canonical.event',
        payload: {
          sessionId,
          turnId,
          event: {
            type: 'turn.completed',
            turn: {
              turnId,
              status: 'interrupted',
              itemsView: 'full',
              items: [],
              completedAt: new Date().toISOString(),
            },
          },
        },
      },
    ])
  }

  #unsupported(commandId: string, message: string): CommandExecution {
    return {
      acceptance: this.#reject(commandId, 'unsupported_capability', message),
      eventSpecs: [],
    }
  }

  #reject(
    commandId: string,
    reason: Parameters<typeof runtimeProtocolError>[0],
    message: string
  ): Extract<RuntimeAcceptance, { accepted: false }> {
    return {
      accepted: false,
      commandId,
      error: runtimeProtocolError(reason, message),
    }
  }

  #eventEnvelopes(
    commandId: string,
    specs: RuntimeEventSpec[]
  ): Array<Omit<RuntimeEventEnvelope, 'sequence'>> {
    return specs.map((spec, index) => {
      const sessionId =
        isRecord(spec.payload) && typeof spec.payload.sessionId === 'string'
          ? spec.payload.sessionId
          : 'runtime'
      return {
        runtimeId: this.#generation.runtimeId,
        generation: this.#generation.generation,
        eventId: `${commandId}:event:${index + 1}`,
        sessionId,
        occurredAt: new Date().toISOString(),
        agentEvent: canonicalRuntimeEventFromSpec({
          driverId: this.#driverId,
          driverGeneration: 0,
          sessionId,
          kind: spec.kind,
          payload: spec.payload,
        }),
      }
    })
  }

  #recordRuntimeEvents(commandId: string, specs: RuntimeEventSpec[]) {
    for (const event of this.#eventEnvelopes(commandId, specs)) {
      this.#eventSequence += 1
      const cursor = String(this.#eventSequence)
      this.#events.push({
        eventId: event.eventId,
        sessionId: event.sessionId,
        cursor,
        payload: event.agentEvent.event,
      })
    }
  }

  #executionProfileIssue(
    profile: import('@noop-build/agent-runtime-contracts').ExecutionProfile
  ) {
    if (
      isExecutionProfileRouter(this.#driver) &&
      this.#driver.supportsExecutionProfile(profile)
    ) {
      return null
    }
    return profile.driver.driverId !== this.#driverId ||
      profile.driver.requiredContractVersion !== this.#driverContractVersion
      ? `Execution profile requires ${profile.driver.driverId}@${profile.driver.requiredContractVersion}; runtime selected ${this.#driverId}@${this.#driverContractVersion}.`
      : null
  }

  #startDriverEventsPump(sessionId: string) {
    if (!this.#store || this.#driverEventPumpStarted) return
    this.#driverEventPumpStarted = true
    const pump = (async () => {
      try {
        for await (const batch of this.#driver.events({
          sessionId,
          cursor: null,
        })) {
          const snapshot = await this.#store!.snapshot()
          const normalized = batch.events.flatMap((event) => {
            const native = this.#runtimeEnvelopeFromDriverEvent(event)
            return [
              native,
              ...this.#childProjectionEnvelopes(event, snapshot),
            ]
          })
          await this.#store!.appendEventsWithCorrelations({
            events: normalized.map(({ envelope }) => envelope),
            correlations: normalized.flatMap(({ correlation }) =>
              correlation ? [correlation] : []
            ),
          })
          for (const event of batch.events) {
            this.#trackActiveTurn(event)
          }
          await this.#submitAllClaimedQueuedTurns()
          if (normalized.length > 0) await this.#notifyEventsReady()
        }
      } catch (error) {
        if (this.#lifecycle === 'draining' || this.#lifecycle === 'stopped') {
          return
        }
        await this.#store!.appendEvents([
          {
            runtimeId: this.#generation.runtimeId,
            generation: this.#generation.generation,
            eventId: stableRuntimeEventId({
              runtimeId: this.#generation.runtimeId,
              driverId: this.#driverId,
              generation: this.#generation.generation,
              sessionId,
              eventId: `driver-event-pump-error:${Date.now()}`,
            }),
            sessionId,
            occurredAt: new Date().toISOString(),
            agentEvent: canonicalRuntimeEventFromSpec({
              driverId: this.#driverId,
              driverGeneration: 0,
              sessionId,
              kind: 'runtime.driver_event_pump_failed',
              payload: {
                sessionId,
                message: error instanceof Error ? error.message : String(error),
              },
            }),
          },
          ...this.#eventEnvelopes(`driver-event-pump-failed:${Date.now()}`,
            [...this.#activeTurns].map(([activeSessionId, turnId]) => ({
              kind: 'canonical.event' as const,
              payload: {
                sessionId: activeSessionId,
                turnId,
                event: {
                  type: 'turn.completed' as const,
                  turn: {
                    turnId,
                    status: 'failed' as const,
                    itemsView: 'full' as const,
                    items: [],
                    completedAt: new Date().toISOString(),
                    error: {
                      code: 'driver_event_stream_failed',
                      message: truncateMiddle(error instanceof Error ? error.message : String(error), 2_048),
                      category: 'execution' as const,
                      retryable: false,
                    },
                  },
                },
              },
            }))
          ),
        ])
        this.#activeTurns.clear()
        await this.#notifyEventsReady()
      }
    })().catch((error) => {
      if (this.#lifecycle === 'draining' || this.#lifecycle === 'stopped') {
        return
      }
      throw error
    })
    this.#driverEventPump = this.#driverEventPump
      ? Promise.allSettled([this.#driverEventPump, pump]).then(() => undefined)
      : pump
  }

  #trackActiveTurn(event: AgentEvent) {
    if (event.payload.type === 'turn.started') {
      this.#activeTurns.set(event.sessionId, event.payload.turn.turnId)
      return
    }
    if (event.payload.type === 'turn.completed') {
      const activeTurnId = this.#activeTurns.get(event.sessionId)
      if (!activeTurnId || activeTurnId === event.payload.turn.turnId) {
        this.#activeTurns.delete(event.sessionId)
      }
    }
  }

  async #withSessionTurnLock<T>(
    sessionId: string,
    operation: () => Promise<T>
  ): Promise<T> {
    const prior = this.#sessionTurnLocks.get(sessionId) ?? Promise.resolve()
    let release: () => void = () => undefined
    const current = new Promise<void>((resolve) => {
      release = resolve
    })
    this.#sessionTurnLocks.set(sessionId, current)
    await prior
    try {
      return await operation()
    } finally {
      release()
      if (this.#sessionTurnLocks.get(sessionId) === current) {
        this.#sessionTurnLocks.delete(sessionId)
      }
    }
  }

  async #submitClaimedQueuedTurn(sessionId: string) {
    if (!this.#store) return
    while (true) {
      const claim = await this.#store.claimNextQueuedTurn(sessionId)
      if (!claim) return
      await this.#restoreSessionsFromStore(undefined, sessionId)
      const command = claim.commandPayload
      if (
        !isRecord(command) ||
        command.kind !== 'turn.dispatch' ||
        command.sessionId !== sessionId ||
        command.turnId !== claim.entry.turnId ||
        !isRecord(command.input)
      ) {
        await this.#store.markTurnSubmissionAmbiguous(
          claim.entry.commandId,
          {
            message: 'Durable queued turn payload is invalid.',
          }
        )
        return
      }
      try {
        const acceptance = (await this.#driver.dispatch({
          commandId: claim.entry.commandId,
          command: {
            kind: 'turn.dispatch',
            sessionId,
            turnId: claim.entry.turnId,
            input: command.input as Extract<
              RuntimeCommand,
              { kind: 'turn.dispatch' }
            >['input'],
            ...(isRecord(command.options)
              ? { options: command.options as TurnExecutionOptions }
              : {}),
          },
        })) as RuntimeAcceptance
        const events = acceptance.accepted
          ? []
          : this.#eventEnvelopes(claim.entry.commandId, [
              {
                kind: 'canonical.event',
                payload: {
                  sessionId,
                  turnId: claim.entry.turnId,
                  event: {
                    type: 'turn.completed',
                    turn: {
                      turnId: claim.entry.turnId,
                      status: 'failed',
                      itemsView: 'full',
                      items: [],
                      completedAt: new Date().toISOString(),
                    },
                  },
                },
              },
            ])
        await this.#store.completeCommand(
          claim.entry.commandId,
          acceptance,
          events
        )
        if (events.length > 0) await this.#notifyEventsReady()
        if (acceptance.accepted) return
      } catch (error) {
        await this.#store.markTurnSubmissionAmbiguous(claim.entry.commandId, {
          message: error instanceof Error ? error.message : String(error),
        })
        return
      }
    }
  }

  async #submitAllClaimedQueuedTurns() {
    if (!this.#store) return
    while (true) {
      const claimedSessionIds = await this.#store.claimedTurnSessionIds()
      if (claimedSessionIds.length === 0) return
      await Promise.all(
        claimedSessionIds.map((sessionId) =>
          this.#withSessionTurnLock(sessionId, () =>
            this.#submitClaimedQueuedTurn(sessionId)
          )
        )
      )
    }
  }

  async #collaborationEventSpecs(
    action: 'send' | 'resume' | 'wait' | 'close',
    childId: string,
    message?: unknown
  ): Promise<RuntimeEventSpec[]> {
    if (!this.#store) return []
    const snapshot = await this.#store.snapshot()
    const node = snapshot.graphNodes[childId]
    if (!node?.parentNodeId) return []
    const parentTurnId = readString(node.workRouting.parentTurnId)
    if (!parentTurnId) return []
    const childTurnId = [...snapshot.turnBindings]
      .reverse()
      .find((binding) => binding.sessionId === childId)?.turnId
    const status =
      action === 'close'
        ? itemStatusFromGraphNode(node.status)
        : ('completed' as const)
    const itemId = `orchestration:${childId}:collaboration:${action}${
      childTurnId ? `:${childTurnId}` : ''
    }`
    return [
      canonicalItemEventSpec({
        sessionId: node.parentNodeId,
        turnId: parentTurnId,
        eventType: 'item.completed',
        item: {
          type: 'collaboration',
          itemId,
          turnId: parentTurnId,
          status,
          visibility: 'user',
          action,
          senderThreadId: node.parentNodeId,
          receiverThreadIds: [childId],
          ...(readMessageText(message)
            ? { prompt: readMessageText(message)! }
            : {}),
          agents: [
            {
              threadId: childId,
              status: collaborationStatusFromGraphNode(node.status),
            },
          ],
        },
      }),
    ]
  }

  #childProjectionEnvelopes(
    event: AgentEvent,
    snapshot: RuntimeStoreSnapshot
  ): Array<{
    envelope: Omit<RuntimeEventEnvelope, 'sequence'>
    correlation: null
  }> {
    const node = snapshot.graphNodes[event.sessionId]
    if (!node?.parentNodeId) return []
    const parentTurnId = readString(node.workRouting.parentTurnId)
    if (!parentTurnId) return []
    const payload = event.payload
    const projections: CanonicalRuntimeAgentEvent['event'][] = []
    if (
      payload.type === 'approval.requested' ||
      payload.type === 'approval.resolved' ||
      payload.type === 'userInput.requested' ||
      payload.type === 'userInput.resolved'
    ) {
      projections.push(sanitizeDriverEventPayload(payload, event.sessionId))
    }
    const activity = childActivityProjection({
      childId: event.sessionId,
      parentTurnId,
      role: node.role,
      payload,
    })
    if (activity) projections.push(activity)
    if (payload.type === 'turn.completed') {
      projections.push(
        childTerminalCollaborationProjection({
          childId: event.sessionId,
          parentThreadId: node.parentNodeId,
          parentTurnId,
          status: payload.turn.status,
        })
      )
    }
    return projections.map((projection, index) => ({
      envelope: {
        runtimeId: this.#generation.runtimeId,
        generation: this.#generation.generation,
        eventId: stableRuntimeEventId({
          runtimeId: this.#generation.runtimeId,
          driverId: this.#driverId,
          generation: this.#generation.generation,
          sessionId: node.parentNodeId!,
          eventId: `${event.eventId}:child-projection:${index}`,
        }),
        sessionId: node.parentNodeId!,
        occurredAt: new Date().toISOString(),
        agentEvent: {
          schemaVersion: '1',
          source: {
            driverId: this.#driverId,
            driverGeneration: event.driverGeneration,
            nativeSchemaVersion: 'worker-orchestration',
          },
          sessionId: node.parentNodeId!,
          turnId: parentTurnId,
          event: projection,
        },
      },
      correlation: null,
    }))
  }

  #notifyEventsReady() {
    const flushed = this.#onEventsReady?.()
    return flushed
  }

  #runtimeEnvelopeFromDriverEvent(event: AgentEvent) {
    const payload = sanitizeDriverEventPayload(event.payload, event.sessionId)
    const correlation = correlationFromDriverEvent(event, payload)
    const driverId = driverIdForSession(
      this.#driver,
      event.sessionId,
      this.#driverId
    )
    return {
      envelope: {
        runtimeId: this.#generation.runtimeId,
        generation: this.#generation.generation,
        eventId: stableRuntimeEventId({
          runtimeId: this.#generation.runtimeId,
          driverId,
          generation: this.#generation.generation,
          sessionId: event.sessionId,
          eventId: event.eventId,
        }),
        sessionId: event.sessionId,
        occurredAt: new Date().toISOString(),
        agentEvent: canonicalRuntimeEventFromDriverEvent({
          driverId,
          event,
          payload,
        }),
      },
      correlation,
    }
  }

  // Registers every durable session, but resumes only `resumeSessionId` in the
  // Driver. Resuming a native session loads it (Codex starts a full set of MCP
  // server processes per loaded thread), so sessions are resumed on first use
  // rather than all at once on startup.
  async #restoreSessionsFromStore(
    snapshot?: RuntimeStoreSnapshot,
    resumeSessionId?: string
  ) {
    if (!this.#store) return
    const durable = snapshot ?? (await this.#store.snapshot())
    for (const binding of durable.sessionBindings) {
      const profileDriverMatches =
        binding.driverId === binding.executionProfile.driver.driverId &&
        binding.driverContractVersion ===
          binding.executionProfile.driver.requiredContractVersion
      const runtimeSupportsProfile =
        isExecutionProfileRouter(this.#driver) &&
        this.#driver.supportsExecutionProfile(binding.executionProfile)
      if (
        !profileDriverMatches ||
        (!runtimeSupportsProfile &&
          (binding.driverId !== this.#driverId ||
            binding.driverContractVersion !== this.#driverContractVersion))
      ) {
        process.stderr.write(
          `session_binding_retired: ${binding.sessionId} (${binding.driverId}): driver route no longer available.\n`
        )
        await this.#retireMissingNativeSession(binding.sessionId)
        continue
      }
      if (
        !this.#driver
          .descriptor()
          .supportedExecutionProfileVersions.includes(
            binding.executionProfileVersion
          )
      ) {
        throw new Error(
          `runtime_binding_mismatch: session ${binding.sessionId} uses unsupported execution profile ${binding.executionProfileVersion}.`
        )
      }
      this.#registry.register(binding)
      this.#executionProfileVersions.set(
        binding.sessionId,
        binding.executionProfileVersion
      )
      this.#executionProfileDigests.set(
        binding.sessionId,
        binding.executionProfileDigest
      )
      if (
        binding.executionProfile.profileVersion !==
          binding.executionProfileVersion ||
        canonicalRuntimeJsonDigest(binding.executionProfile) !==
          binding.executionProfileDigest
      ) {
        throw new Error(
          `runtime_binding_mismatch: session ${binding.sessionId} execution profile does not match its durable binding.`
        )
      }
      this.#executionProfiles.set(binding.sessionId, binding.executionProfile)
      if (
        binding.sessionId === resumeSessionId &&
        this.#driverGeneration > 0 &&
        !this.#driverRestoredSessions.has(binding.sessionId)
      ) {
        let resumed
        try {
          resumed = await this.#driver.resumeSession({
            sessionId: binding.sessionId,
            nativeSessionId: binding.nativeSessionId,
            generationFence: this.#generation.fence,
            workspaceRoot: await this.#workspaceResolver(
              binding.executionProfile.workspaceRef
            ),
            executionProfile: binding.executionProfile,
            turnBindings: durable.turnBindings.filter(
              (turnBinding) => turnBinding.sessionId === binding.sessionId
            ),
          })
        } catch (error) {
          // One session that Codex cannot resume must not fail worker
          // startup. The desktop treats a missing heartbeat as the runtime
          // being down.
          process.stderr.write(
            `session_resume_skipped: ${binding.sessionId}: ${
              error instanceof Error ? error.message : String(error)
            }\n`
          )
          await this.#retireMissingNativeSession(binding.sessionId)
          continue
        }
        this.#registry.register(resumed)
        this.#driverRestoredSessions.add(binding.sessionId)
        await this.#store.recordSessionBinding(resumed, {
          driverId: binding.executionProfile.driver.driverId,
          driverContractVersion:
            binding.executionProfile.driver.requiredContractVersion,
          executionProfile: binding.executionProfile,
          executionProfileVersion: binding.executionProfileVersion,
          executionProfileDigest: binding.executionProfileDigest,
          processGeneration:
            this.#driverGeneration || binding.processGeneration,
        })
        // No command carries this resume, so its reported effort goes out on its own.
        const effortSpecs = reportedEffortEventSpecs(resumed)
        if (effortSpecs.length > 0) {
          await this.#store.appendEvents(
            this.#eventEnvelopes(`session-restore:${resumed.sessionId}:${Date.now()}`, effortSpecs)
          )
          await this.#notifyEventsReady()
        }
        this.#startDriverEventsPump(resumed.sessionId)
      }
    }
  }

  async #retireMissingNativeSession(sessionId: string) {
    this.#registry.forget(sessionId)
    this.#executionProfileDigests.delete(sessionId)
    this.#executionProfileVersions.delete(sessionId)
    this.#executionProfiles.delete(sessionId)
    this.#activeTurns.delete(sessionId)
    this.#driverRestoredSessions.delete(sessionId)
    await this.#store?.closeSessionBinding(sessionId)
  }

  async #recordSessionBinding(
    binding: {
      sessionId: string
      nativeSessionId: string
      generationFence: string
    },
    executionProfile: ExecutionProfile,
    executionProfileDigest: string
  ) {
    this.#registry.register(binding)
    this.#executionProfileVersions.set(
      binding.sessionId,
      executionProfile.profileVersion
    )
    this.#executionProfileDigests.set(binding.sessionId, executionProfileDigest)
    this.#executionProfiles.set(binding.sessionId, executionProfile)
    this.#driverRestoredSessions.add(binding.sessionId)
    await this.#store?.recordSessionBinding(binding, {
      driverId: executionProfile.driver.driverId,
      driverContractVersion:
        executionProfile.driver.requiredContractVersion,
      executionProfile,
      executionProfileVersion: executionProfile.profileVersion,
      executionProfileDigest,
      processGeneration: (await this.#initialization)?.driverGeneration ?? 1,
    })
  }

  #remember(
    commandId: string,
    acceptance: RuntimeAcceptance,
    payloadDigest: string
  ) {
    this.#acceptances.set(commandId, acceptance)
    this.#payloadDigests.set(commandId, payloadDigest)
    while (this.#acceptances.size > this.#commandHistoryCapacity) {
      const oldest = this.#acceptances.keys().next().value
      if (oldest === undefined) break
      this.#acceptances.delete(oldest)
      this.#payloadDigests.delete(oldest)
    }
  }

  #validateIntentGeneration(
    intent: RuntimeCommandIntent
  ): Extract<RuntimeAcceptance, { accepted: false }> | null {
    if (
      intent.runtimeId !== undefined &&
      intent.runtimeId !== this.#generation.runtimeId
    ) {
      return this.#reject(
        intent.commandId,
        'stale_generation',
        'Runtime command targets a different runtime.'
      )
    }
    if (
      intent.generation !== undefined &&
      intent.generation !== this.#generation.generation
    ) {
      return this.#reject(
        intent.commandId,
        'stale_generation',
        'Runtime command targets a stale runtime generation.'
      )
    }
    return null
  }
}

function isExecutionProfileRouter(
  driver: BundledAgentDriver
): driver is BundledAgentDriver & {
  supportsExecutionProfile(profile: ExecutionProfile): boolean
} {
  return (
    'supportsExecutionProfile' in driver &&
    typeof driver.supportsExecutionProfile === 'function'
  )
}

function driverIdForSession(
  driver: BundledAgentDriver,
  sessionId: string,
  fallback: string
) {
  if (
    'driverIdForSession' in driver &&
    typeof driver.driverIdForSession === 'function'
  ) {
    return String(driver.driverIdForSession(sessionId))
  }
  return fallback
}

export function createOrchestrationWorker(
  options: OrchestrationWorkerOptions
): OrchestrationWorker {
  return new OrchestrationWorker(options)
}

function parseCursor(value: string) {
  const parsed = Number.parseInt(value, 10)
  return Number.isFinite(parsed) ? parsed : 0
}

function isDriverInitialization(
  value: AgentDriverInitialization
): value is AgentDriverInitialization {
  return (
    'driverGeneration' in value &&
    typeof value.driverGeneration === 'number' &&
    'capabilities' in value &&
    isRecord(value.capabilities)
  )
}

function isForkCapableDriver(
  driver: BundledAgentDriver
): driver is BundledAgentDriver & ForkCapableDriver {
  return 'forkSession' in driver && typeof driver.forkSession === 'function'
}

function sanitizeDriverEventPayload(
  payload: CanonicalRuntimeAgentEvent['event'],
  sessionId: string
): CanonicalRuntimeAgentEvent['event'] {
  if (!isRecord(payload)) return payload
  if (
    payload.type === 'approval.requested' &&
    isRecord(payload.request) &&
    typeof payload.request.requestRef === 'string'
  ) {
    return {
      ...payload,
      request: {
        ...payload.request,
        requestRef: domainCorrelationId(
          'approval',
          sessionId,
          payload.request.requestRef
        ),
      },
    }
  }
  if (
    payload.type === 'userInput.requested' &&
    isRecord(payload.request) &&
    typeof payload.request.requestRef === 'string'
  ) {
    return {
      ...payload,
      request: {
        ...payload.request,
        requestRef: domainCorrelationId(
          'user_input',
          sessionId,
          payload.request.requestRef
        ),
      },
    }
  }
  if (
    (payload.type === 'approval.resolved' ||
      payload.type === 'userInput.resolved') &&
    typeof payload.requestRef === 'string'
  ) {
    return {
      ...payload,
      requestRef: domainCorrelationId(
        payload.type === 'approval.resolved' ? 'approval' : 'user_input',
        sessionId,
        payload.requestRef
      ),
    }
  }
  return payload
}

function correlationFromDriverEvent(
  event: AgentEvent,
  sanitizedPayload: unknown
) {
  if (!isRecord(event.payload) || !isRecord(sanitizedPayload)) return null
  if (
    event.payload.type === 'approval.requested' &&
    typeof event.payload.request.requestRef === 'string' &&
    isRecord(sanitizedPayload.request) &&
    typeof sanitizedPayload.request.requestRef === 'string'
  ) {
    return {
      kind: 'approval' as const,
      domainId: sanitizedPayload.request.requestRef,
      sessionId: event.sessionId,
      driverRequestId: event.payload.request.requestRef,
      processGeneration: event.driverGeneration,
      payload: sanitizedPayload,
    }
  }
  if (
    event.payload.type === 'userInput.requested' &&
    typeof event.payload.request.requestRef === 'string' &&
    isRecord(sanitizedPayload.request) &&
    typeof sanitizedPayload.request.requestRef === 'string'
  ) {
    return {
      kind: 'userInput' as const,
      domainId: sanitizedPayload.request.requestRef,
      sessionId: event.sessionId,
      driverRequestId: event.payload.request.requestRef,
      processGeneration: event.driverGeneration,
      payload: sanitizedPayload,
    }
  }
  return null
}

function canonicalRuntimeEventFromDriverEvent(input: {
  driverId: string
  event: AgentEvent
  payload: unknown
}) {
  const payload = input.payload as CanonicalRuntimeAgentEvent['event']
  return {
    schemaVersion: '1',
    source: {
      driverId: input.driverId,
      driverGeneration: input.event.driverGeneration,
      nativeSchemaVersion: input.event.nativeSchemaVersion,
    },
    sessionId: input.event.sessionId,
    ...(input.event.turnId ? { turnId: input.event.turnId } : {}),
    event: payload,
  }
}

function canonicalRuntimeEventFromSpec(input: {
  driverId: string
  driverGeneration: number
  sessionId: string
  kind: string
  payload: unknown
}) {
  const payload =
    input.kind === 'canonical.event' &&
    isRecord(input.payload) &&
    isRecord(input.payload.event)
      ? (input.payload.event as CanonicalRuntimeAgentEvent['event'])
      : input.kind === 'session.started'
      ? ({
          type: 'thread.started',
        } satisfies CanonicalRuntimeAgentEvent['event'])
      : input.kind === 'runtime.driver_event_pump_failed'
        ? ({
            type: 'warning.raised',
            warning: {
              code: 'runtime.driver_event_pump_failed',
              message: isRecord(input.payload)
                ? (boundedString(input.payload.message, 2_048) ??
                  'Driver event pump failed.')
                : 'Driver event pump failed.',
              severity: 'error',
              recoverable: false,
            },
          } satisfies CanonicalRuntimeAgentEvent['event'])
        : ({
            type: 'compatibility.raised',
            nativeType: input.kind,
            required: false,
            warning: {
              code: 'runtime_event_not_projected',
              message: `Runtime event ${input.kind} has no canonical product projection.`,
              severity: 'info',
              recoverable: true,
            },
          } satisfies CanonicalRuntimeAgentEvent['event'])
  return {
    schemaVersion: '1',
    source: {
      driverId: input.driverId,
      driverGeneration: input.driverGeneration,
      nativeSchemaVersion: 'runtime',
    },
    sessionId: input.sessionId,
    ...(isRecord(input.payload) &&
    typeof input.payload.turnId === 'string'
      ? { turnId: input.payload.turnId }
      : {}),
    event: payload,
  }
}

/** The harness-reported thread effort as thread metadata, so the UI shows what the thread runs at. */
function reportedEffortEventSpecs(binding: AgentSessionBinding): RuntimeEventSpec[] {
  return binding.reasoningEffort
    ? [
        {
          kind: 'canonical.event',
          payload: {
            sessionId: binding.sessionId,
            event: { type: 'thread.metadataChanged', reasoningEffort: binding.reasoningEffort },
          },
        },
      ]
    : []
}

function canonicalItemEventSpec(input: {
  sessionId: string
  turnId: string
  eventType: 'item.started' | 'item.updated' | 'item.completed'
  item: Extract<
    CanonicalRuntimeAgentEvent['event'],
    { type: 'item.started' | 'item.updated' | 'item.completed' }
  >['item']
}): RuntimeEventSpec {
  return {
    kind: 'canonical.event',
    payload: {
      sessionId: input.sessionId,
      turnId: input.turnId,
      event: { type: input.eventType, item: input.item },
    },
  }
}

function childActivityProjection(input: {
  childId: string
  parentTurnId: string
  role: string
  payload: AgentEvent['payload']
}): CanonicalRuntimeAgentEvent['event'] | null {
  let activityKind: string | null = null
  let status:
    | 'inProgress'
    | 'completed'
    | 'failed'
    | 'interrupted' = 'inProgress'
  let eventType: 'item.started' | 'item.updated' | 'item.completed' =
    'item.updated'
  if (input.payload.type === 'turn.started') {
    activityKind = 'working'
    eventType = 'item.started'
  } else if (input.payload.type === 'turn.completed') {
    status = itemStatusFromTurnStatus(input.payload.turn.status)
    activityKind = input.payload.turn.status
    eventType = 'item.completed'
  } else if (input.payload.type === 'approval.requested') {
    activityKind = 'blocked:approval'
  } else if (input.payload.type === 'userInput.requested') {
    activityKind = 'blocked:userInput'
  } else if (
    input.payload.type === 'approval.resolved' ||
    input.payload.type === 'userInput.resolved'
  ) {
    activityKind = 'working'
  } else if (
    input.payload.type === 'item.started' ||
    input.payload.type === 'item.updated' ||
    input.payload.type === 'item.completed'
  ) {
    activityKind = 'working'
  }
  if (!activityKind) return null
  return {
    type: eventType,
    item: {
      type: 'subagentActivity',
      itemId: `orchestration:${input.childId}:activity`,
      turnId: input.parentTurnId,
      status,
      visibility: 'user',
      activityKind,
      agentThreadId: input.childId,
      graphPath: `parent/${input.role}`,
    },
  }
}

function childTerminalCollaborationProjection(input: {
  childId: string
  parentThreadId: string
  parentTurnId: string
  status: string
}): CanonicalRuntimeAgentEvent['event'] {
  const itemStatus = itemStatusFromTurnStatus(input.status)
  return {
    type: 'item.completed',
    item: {
      type: 'collaboration',
      itemId: `orchestration:${input.childId}:collaboration:spawn`,
      turnId: input.parentTurnId,
      status: itemStatus,
      visibility: 'user',
      action: 'spawn',
      senderThreadId: input.parentThreadId,
      receiverThreadIds: [input.childId],
      agents: [
        {
          threadId: input.childId,
          status:
            itemStatus === 'completed'
              ? 'completed'
              : itemStatus === 'interrupted'
                ? 'interrupted'
                : 'errored',
        },
      ],
    },
  }
}

function itemStatusFromGraphNode(
  status: RuntimeStoreSnapshot['graphNodes'][string]['status']
) {
  return status === 'completed'
    ? ('completed' as const)
    : status === 'failed'
      ? ('failed' as const)
      : status === 'closed'
        ? ('interrupted' as const)
        : ('inProgress' as const)
}

function collaborationStatusFromGraphNode(
  status: RuntimeStoreSnapshot['graphNodes'][string]['status']
) {
  return status === 'completed'
    ? ('completed' as const)
    : status === 'failed'
      ? ('errored' as const)
      : status === 'closed'
        ? ('shutdown' as const)
        : ('running' as const)
}

function itemStatusFromTurnStatus(status: string) {
  return status === 'completed'
    ? ('completed' as const)
    : status === 'interrupted' || status === 'cancelled'
      ? ('interrupted' as const)
      : ('failed' as const)
}

function readMessageText(message: unknown) {
  return isRecord(message) ? boundedString(message.text, 4_096) : null
}

function readString(value: unknown) {
  return typeof value === 'string' && value.length > 0 ? value : null
}

function stableRuntimeEventId(input: {
  runtimeId: string
  driverId: string
  generation: number
  sessionId: string
  eventId: string
}) {
  const digest = createHash('sha256')
    .update(
      `${input.runtimeId}\u0000${input.driverId}\u0000${input.generation}\u0000${input.sessionId}\u0000${input.eventId}`
    )
    .digest('hex')
    .slice(0, 32)
  return `runtime_evt_${digest}`
}

// Driver request refs are only unique within one driver process, and several
// account lanes each run their own; the session scopes the correlation.
function domainCorrelationId(
  kind: 'approval' | 'user_input',
  sessionId: string,
  driverRequestId: string
) {
  return `${kind}_${createHash('sha256')
    .update(`${sessionId}\u0000${driverRequestId}`)
    .digest('hex')
    .slice(0, 24)}`
}

function boundedString(value: unknown, limit: number) {
  return typeof value === 'string' ? value.slice(0, limit) : null
}

function approvalDriverResponse(input: {
  approved: boolean
  requestKind?: string
  response?: unknown
}) {
  if (input.response !== undefined) return input.response
  if (
    input.requestKind === 'command' ||
    input.requestKind === 'file' ||
    input.requestKind === 'permissions'
  ) {
    return { decision: input.approved ? 'accept' : 'reject' }
  }
  return { decision: input.approved ? 'accept' : 'reject' }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export const ORCHESTRATION_WORKER_FORBIDDEN_AUTHORITIES = [
  'model-provider-call',
  'model-tool-loop',
  'shell-execution',
  'patch-application',
  'mcp-client',
  'codex-native-envelope',
] as const

export const ORCHESTRATION_WORKER_OWNED_BOUNDARIES = [
  'agent-session-manager',
  'agent-graph-controller',
  'runtime-command-deduplication',
  'event-cursor-checkpoint',
  'approval-interrupt-coordination',
  'durable-recovery-snapshot',
] as const

export {
  SQLiteRuntimeStore,
  openSQLiteRuntimeStore,
  runtimeStoreInvariants,
  type RuntimeStore,
  type RuntimeStoreSnapshot,
} from './runtime-store.js'
export {
  canonicalRuntimeCommandPayloadDigest,
  canonicalRuntimeJsonDigest,
} from './command-digest.js'

function commandTargetSessionId(command: RuntimeCommand): string | undefined {
  if ('sessionId' in command && typeof command.sessionId === 'string') {
    return command.sessionId
  }
  if ('nodeId' in command && typeof command.nodeId === 'string') {
    return command.nodeId
  }
  return undefined
}
