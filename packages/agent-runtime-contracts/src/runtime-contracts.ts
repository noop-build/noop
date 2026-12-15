import type {
  AgentClientCapabilities,
  AgentTurnInput,
  TurnExecutionOptions,
} from './canonical-input.js'
import type {
  CanonicalRuntimeAgentEvent,
  CanonicalRuntimeAgentEventPayload,
} from './canonical-model.js'
import type { ExecutionProfile } from './execution-profile.js'

export const AGENT_RUNTIME_CONTRACT_VERSION = '1' as const
export const DRIVER_CONTRACT_VERSION = '1' as const

export type RuntimeCommand =
  | {
      kind: 'runtime.initialize'
      clientInfo: AgentClientInfo
      capabilities: AgentClientCapabilities
    }
  | {
      kind: 'agent.send'
      nodeId: string
      message: unknown
      turnId?: string
      input?: AgentTurnInput
      options?: TurnExecutionOptions
    }
  | { kind: 'agent.wait'; nodeId: string; dependencies?: string[] }
  | { kind: 'agent.resume'; nodeId: string }
  | { kind: 'agent.close'; nodeId: string; result?: unknown }
  | { kind: 'agent.fail'; nodeId: string; error: unknown }
  | { kind: 'agent.cancel'; nodeId: string; reason?: string }
  | {
      kind: 'agent.budget.consume'
      nodeId: string
      tokens?: number
      milliseconds?: number
    }
  | {
      kind: 'approval.respond'
      approvalId: string
      approved: boolean
      response?: unknown
    }
  | { kind: 'userInput.respond'; inputRequestId: string; response: unknown }
  | {
      kind: 'tool.respond'
      sessionId: string
      requestId: string
      response: {
        success: boolean
        content: Array<{ type: 'text'; text: string }>
      }
    }
  | {
      kind: 'session.start'
      sessionId: string
      executionProfile: ExecutionProfile
    }
  | {
      kind: 'session.resume'
      sessionId: string
      /** Moves the session to another account of the same harness (e.g. another Codex account) before resuming. */
      driver?: ExecutionProfile['driver']
      /** Moves the session to another working directory (a bot chat into its bot's folder) before resuming. */
      workspaceRef?: string
    }
  | {
      kind: 'session.fork'
      sessionId: string
      newSessionId: string
      lastTurnId?: string | null
    }
  | { kind: 'session.close'; sessionId: string }
  | { kind: 'session.goalSet'; sessionId: string; objective: string }
  | { kind: 'session.goalClear'; sessionId: string }
  | {
      kind: 'turn.dispatch'
      sessionId: string
      turnId: string
      input: AgentTurnInput
      options?: TurnExecutionOptions
    }
  | {
      kind: 'turn.steer'
      sessionId: string
      turnId: string
      input: AgentTurnInput
    }
  | { kind: 'turn.interrupt'; sessionId: string; turnId: string }
  | {
      kind: 'review.start'
      sessionId: string
      turnId: string
      target: DriverReviewTarget
      delivery: 'inline'
    }
  | {
      kind: 'review.start'
      sessionId: string
      reviewSessionId: string
      turnId: string
      target: DriverReviewTarget
      delivery: 'detached'
    }
  | { kind: 'runtime.reconcile' }

export type RuntimeCommandIntent = {
  commandId: string
  command: RuntimeCommand
  runtimeId?: string
  generation?: number
  commandSequence?: number
  requiredCapability?: RuntimeCommand['kind']
  payloadDigest?: string
}

export type RuntimeErrorShape = {
  code: number
  message: string
  data: {
    reason: string
    expectedSequence?: number
    retryAfterMs?: number
    supportedVersions?: string[]
  }
}

export type RuntimeEvent = {
  eventId: string
  sessionId: string
  turnId?: string
  cursor: string
  payload: CanonicalRuntimeAgentEventPayload
}

export type RuntimeAcceptance =
  | {
      accepted: true
      commandId: string
      initialization?: RuntimeInitialization
      sessionBinding?: AgentSessionBinding
      turnBinding?: AgentTurnBinding
    }
  | { accepted: false; commandId: string; error: RuntimeErrorShape }

export type RuntimeCursor = { value: string }
export type RuntimeEventBatch = {
  cursor: RuntimeCursor
  events: RuntimeEvent[]
}
export type RuntimeCheckpoint = {
  sessionId: string
  cursor: string
  committedAt: string
}

export type RuntimeLifecycleState =
  | 'starting'
  | 'running'
  | 'draining'
  | 'stopped'
export type RuntimeErrorCode =
  | 'runtime_not_initialized'
  | 'session_not_found'
  | 'generation_fence_mismatch'
  | 'driver_unavailable'

export type AgentEvent = {
  eventId: string
  sessionId: string
  turnId?: string
  cursor: string
  driverGeneration: number
  nativeSchemaVersion: string
  payload: CanonicalRuntimeAgentEventPayload
}

export type RuntimeSnapshot = {
  cursor: RuntimeCursor
  lifecycle: RuntimeLifecycleState
  sessions: AgentSessionBinding[]
  generation?: RuntimeGeneration
  executionAuthorityCount?: number
}

export type ShutdownReason = string

export type AgentRuntime = {
  dispatch(intent: RuntimeCommandIntent): Promise<RuntimeAcceptance>
  events(cursor: RuntimeCursor): AsyncIterable<RuntimeEventBatch>
  snapshot(): Promise<RuntimeSnapshot>
  shutdown(reason: ShutdownReason): Promise<void>
}

export type AgentDriverCapabilities = {
  sessions: true
  turns: true
  interrupts: boolean
  steer: boolean
  serverRequests: boolean
}

export type AgentClientInfo = {
  name: string
  title: string | null
  version: string
}

export type AgentDriverInitializeInput = {
  clientInfo: AgentClientInfo
  capabilities: AgentClientCapabilities
  processIncarnation?: number
}

export type AgentDriverInitialization = {
  capabilities: AgentDriverCapabilities
  driverGeneration: number
}

export type RuntimeInitialization = AgentDriverInitialization & {
  executionAuthority: string
  runtimeGeneration: RuntimeGeneration
}

export type StartAgentSession = {
  sessionId: string
  generationFence: string
  workspaceRoot: string
  executionProfile: ExecutionProfile
  executionProfileDigest: string
}

export type ResumeAgentSession = {
  sessionId: string
  generationFence: string
  nativeSessionId: string
  workspaceRoot: string
  executionProfile?: ExecutionProfile
  turnBindings?: AgentTurnBinding[]
  /** The profile the session ran on until now, when it moves to another account's Driver. */
  fromExecutionProfile?: ExecutionProfile
}

export type AgentSessionBinding = {
  resumedIdle?: boolean
  /** The reasoning effort the harness reports the session runs at (Codex: `thread/start`/`thread/resume` response). */
  reasoningEffort?: TurnExecutionOptions['reasoningEffort']
  sessionId: string
  nativeSessionId: string
  generationFence: string
}

export type DriverReviewTarget =
  | { type: 'uncommittedChanges' }
  | { type: 'baseBranch'; branch: string }
  | { type: 'commit'; sha: string; title: string | null }
  | { type: 'custom'; instructions: string }

export type DriverCommand =
  | {
      commandId: string
      command: {
        kind: 'turn.dispatch'
        sessionId: string
        turnId: string
        input: AgentTurnInput
        options?: TurnExecutionOptions
      }
    }
  | {
      commandId: string
      command: {
        kind: 'turn.steer'
        sessionId: string
        turnId: string
        input: AgentTurnInput
        generationFence?: string
      }
    }
  | {
      commandId: string
      command: {
        kind: 'turn.interrupt'
        sessionId: string
        turnId: string
        generationFence?: string
      }
    }
  | {
      commandId: string
      command: {
        kind: 'session.fork'
        sessionId: string
        newSessionId: string
        generationFence: string
        lastTurnId?: string | null
      }
    }
  | {
      commandId: string
      command: { kind: 'session.close'; sessionId: string }
    }
  | {
      commandId: string
      command: { kind: 'session.goalSet'; sessionId: string; objective: string }
    }
  | {
      commandId: string
      command: { kind: 'session.goalClear'; sessionId: string }
    }
  | {
      commandId: string
      command: {
        kind: 'review.start'
        sessionId: string
        turnId: string
        target: DriverReviewTarget
        delivery: 'inline'
      }
    }
  | {
      commandId: string
      command: {
        kind: 'review.start'
        sessionId: string
        reviewSessionId: string
        turnId: string
        target: DriverReviewTarget
        delivery: 'detached'
      }
    }

export type AgentCommand = DriverCommand

export type AgentTurnBinding = {
  sessionId: string
  turnId: string
  driverTurnId: string
  generationFence: string
}

export type AgentCommandAcceptance = {
  accepted: true
  commandId: string
  sessionBinding?: AgentSessionBinding
  turnBinding?: AgentTurnBinding
}

export type AgentEventCursor = {
  sessionId: string
  cursor: string | null
}

export type AgentEventBatch = {
  sessionId: string
  cursor: string
  events: AgentEvent[]
}

export type AgentServerResponse = {
  sessionId: string
  requestId: string | number
  response: unknown
}

export type InterruptAgentSession = {
  sessionId: string
  turnId: string
  generationFence: string
}

export type DriverDescriptor = {
  driverId: string
  contractVersion: typeof DRIVER_CONTRACT_VERSION | string
  nativeSchemaVersion: string
  supportedExecutionProfileVersions: string[]
  capabilities: string[]
  supportedInputParts: string[]
  supportedEventTypes: CanonicalRuntimeAgentEventPayload['type'][]
  requiredArtifacts: string[]
}

export type AgentDriver = {
  descriptor(): DriverDescriptor
  initialize(
    input: AgentDriverInitializeInput
  ): Promise<AgentDriverInitialization>
  startSession(input: StartAgentSession): Promise<AgentSessionBinding>
  resumeSession(input: ResumeAgentSession): Promise<AgentSessionBinding>
  dispatch(input: AgentCommand): Promise<AgentCommandAcceptance>
  events(input: AgentEventCursor): AsyncIterable<AgentEventBatch>
  respond(input: AgentServerResponse): Promise<void>
  interrupt(input: InterruptAgentSession): Promise<void>
  diagnostics?(): AgentDriverDiagnostics
  shutdown(reason: ShutdownReason): Promise<void>
  /**
   * Takes a native session over from another Driver instance of the same
   * harness (another account): `from` lets it go, and its history is copied here.
   */
  takeOverSession?(input: {
    sessionId: string
    nativeSessionId: string
    from: AgentDriver
  }): Promise<void>
}

export type AgentDriverDiagnostics = {
  processIds: number[]
  driverGeneration: number
}

export type BundledAgentDriver = AgentDriver

export type AgentDriverFactoryInput = {
  configuration: unknown
}

export type AgentDriverFactory = {
  descriptor: DriverDescriptor
  create(input: AgentDriverFactoryInput): AgentDriver
}

export type ResolvedAgentDriver = {
  descriptor: DriverDescriptor
  driver: AgentDriver
}

export type RuntimeGeneration = {
  runtimeId: string
  generation: number
  fence: string
}

export type RuntimeEventEnvelope = {
  runtimeId: string
  generation: number
  sequence: number
  eventId: string
  sessionId: string
  occurredAt: string
  agentEvent: CanonicalRuntimeAgentEvent
}

export type RuntimeCommandEnvelope = {
  runtimeId: string
  generation: number
  commandId: string
  command: RuntimeCommand
}

export type RuntimeEventBatchEnvelope = {
  runtimeId: string
  generation: number
  fromSequence: number
  throughSequence: number
  events: Array<
    Omit<RuntimeEventEnvelope, 'sequence'> & { eventSequence: number }
  >
}

export type RuntimeEventAck = {
  type: 'event/ack'
  runtimeId: string
  generation: number
  throughSequence: number
}

export type RuntimeInitializeHandshake = {
  runtimeId: string
  generation: number
  secret?: string
  resumeToken?: string
  replayCursor: number
}

export type RuntimeHeartbeat = {
  runtimeId: string
  generation: number
  occurredAt: string
}

export function createRuntimeGeneration(
  runtimeId: string,
  generation: number
): RuntimeGeneration {
  return {
    runtimeId,
    generation,
    fence: `${runtimeId}:${generation}`,
  }
}
