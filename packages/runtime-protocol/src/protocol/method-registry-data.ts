import {
  AGENT_CLIENT_CAPABILITIES_SCHEMA,
  AGENT_TURN_INPUT_SCHEMA,
  CANONICAL_RUNTIME_AGENT_EVENT_SCHEMA,
  CANONICAL_RUNTIME_AGENT_EVENT_PAYLOAD_SCHEMA,
  EXECUTION_PROFILE_SCHEMA,
  TURN_EXECUTION_OPTIONS_SCHEMA,
} from '@noop-build/agent-runtime-contracts/schema'

export const RUNTIME_PROTOCOL_VERSION = '1'
export const RUNTIME_PROTOCOL_RELEASE = '2026-07-26.v1'

export const DEFAULT_RUNTIME_PROTOCOL_LIMITS = {
  maxFrameBytes: 1_048_576,
  maxJsonNestingDepth: 64,
  maxBatchEvents: 128,
  maxBatchItems: 128,
  maxInFlightRequests: 32,
  maxUnacknowledgedEvents: 2_048,
} as const

export const RUNTIME_PROTOCOL_ERROR_REASONS = {
  invalid_request: { code: -32600, reason: 'invalid_request' },
  method_not_found: { code: -32601, reason: 'method_not_found' },
  invalid_params: { code: -32602, reason: 'invalid_params' },
  overloaded: { code: -32001, reason: 'overloaded' },
  unsupported_capability: { code: -32002, reason: 'unsupported_capability' },
  not_initialized: { code: -32010, reason: 'not_initialized' },
  already_initialized: { code: -32011, reason: 'already_initialized' },
  unsupported_protocol: { code: -32012, reason: 'unsupported_protocol' },
  stale_generation: { code: -32013, reason: 'stale_generation' },
  sequence_gap: { code: -32014, reason: 'sequence_gap' },
  duplicate_conflict: { code: -32015, reason: 'duplicate_conflict' },
  draining: { code: -32016, reason: 'draining' },
  runtime_unavailable: { code: -32017, reason: 'runtime_unavailable' },
} as const

export type RuntimeProtocolErrorReason =
  keyof typeof RUNTIME_PROTOCOL_ERROR_REASONS

export type RuntimeProtocolMethodDirection =
  | 'worker_to_app_server_request'
  | 'worker_to_app_server_notification'
  | 'app_server_to_worker_request'
  | 'app_server_to_worker_notification'

export type RuntimeProtocolPeer = 'worker' | 'app_server'

export type JsonSchema = {
  type?: 'object' | 'array' | 'string' | 'integer' | 'number' | 'boolean' | 'null'
  properties?: Record<string, JsonSchema>
  required?: readonly string[]
  additionalProperties?: boolean | JsonSchema
  items?: JsonSchema
  minItems?: number
  maxItems?: number
  minLength?: number
  pattern?: string
  enum?: readonly (string | number | boolean | null)[]
  const?: string | number | boolean | null
  anyOf?: readonly JsonSchema[]
}

export type RuntimeProtocolMethodEntry = {
  method: string
  direction: RuntimeProtocolMethodDirection
  paramsType: string
  resultType: string
  paramsSchema: JsonSchema
  resultSchema: JsonSchema
  requiresInitialize: boolean
  experimental: false
}

const string = (): JsonSchema => ({ type: 'string' })
const boolean = (): JsonSchema => ({ type: 'boolean' })
const integer = (): JsonSchema => ({ type: 'integer' })
const literal = (value: string | number | boolean | null): JsonSchema => ({
  const: value,
})
const nullable = (schema: JsonSchema): JsonSchema => ({
  anyOf: [schema, { type: 'null' }],
})
const array = (items: JsonSchema, bounds?: { minItems?: number; maxItems?: number }): JsonSchema => ({
  type: 'array',
  items,
  ...(bounds?.minItems === undefined ? {} : { minItems: bounds.minItems }),
  ...(bounds?.maxItems === undefined ? {} : { maxItems: bounds.maxItems }),
})
const object = (
  properties: Record<string, JsonSchema>,
  required: readonly string[] = []
): JsonSchema => ({
  type: 'object',
  additionalProperties: false,
  properties,
  required,
})

const noParams = object({})
const noResponse = { type: 'null' } satisfies JsonSchema
const requestId: JsonSchema = { anyOf: [string(), integer()] }
const jsonValue: JsonSchema = {
  anyOf: [
    { type: 'string' },
    { type: 'number' },
    { type: 'boolean' },
    { type: 'null' },
    { type: 'array', items: { additionalProperties: true } },
    { type: 'object', additionalProperties: true },
  ],
}

const limits = object(
  {
    maxFrameBytes: integer(),
    maxBatchEvents: integer(),
    maxBatchItems: integer(),
    maxInFlightRequests: integer(),
    maxUnacknowledgedEvents: integer(),
    maxJsonNestingDepth: integer(),
  },
  [
    'maxFrameBytes',
    'maxBatchEvents',
    'maxBatchItems',
    'maxInFlightRequests',
    'maxUnacknowledgedEvents',
  ]
)
const capabilities = object(
  {
    eventBatching: boolean(),
    snapshot: boolean(),
    drain: boolean(),
  },
  ['eventBatching', 'snapshot', 'drain']
)
const runtimeIdentity = object(
  {
    runtimeId: string(),
    generation: integer(),
  },
  ['runtimeId', 'generation']
)
const commandKind = {
  enum: [
    'runtime.initialize',
    'agent.send',
    'agent.wait',
    'agent.resume',
    'agent.close',
    'agent.fail',
    'agent.cancel',
    'agent.budget.consume',
    'approval.respond',
    'userInput.respond',
    'tool.respond',
    'session.start',
    'session.resume',
    'session.fork',
    'session.close',
    'session.goalSet',
    'session.goalClear',
    'turn.dispatch',
    'turn.steer',
    'turn.interrupt',
    'review.start',
    'runtime.reconcile',
  ],
} satisfies JsonSchema
const agentClientInfo = object(
  {
    name: string(),
    title: nullable(string()),
    version: string(),
  },
  ['name', 'version']
)
const agentClientCapabilities = AGENT_CLIENT_CAPABILITIES_SCHEMA
const agentDriverCapabilities = object(
  {
    sessions: literal(true),
    turns: literal(true),
    interrupts: boolean(),
    steer: boolean(),
    serverRequests: boolean(),
  },
  ['sessions', 'turns', 'interrupts', 'steer', 'serverRequests']
)
const driverReviewTarget = {
  anyOf: [
    object({ type: literal('uncommittedChanges') }, ['type']),
    object({ type: literal('baseBranch'), branch: string() }, ['type', 'branch']),
    object(
      { type: literal('commit'), sha: string(), title: nullable(string()) },
      ['type', 'sha', 'title']
    ),
    object(
      { type: literal('custom'), instructions: string() },
      ['type', 'instructions']
    ),
  ],
} satisfies JsonSchema
const runtimeGeneration = object(
  {
    runtimeId: string(),
    generation: integer(),
    fence: string(),
  },
  ['runtimeId', 'generation', 'fence']
)
const agentSessionBinding = object(
  {
    sessionId: string(),
    nativeSessionId: string(),
    generationFence: string(),
  },
  ['sessionId', 'nativeSessionId', 'generationFence']
)
const agentTurnBinding = object(
  {
    sessionId: string(),
    turnId: string(),
    driverTurnId: string(),
    generationFence: string(),
  },
  ['sessionId', 'turnId', 'driverTurnId', 'generationFence']
)
const runtimeInitialization = object(
  {
    capabilities: agentDriverCapabilities,
    driverGeneration: integer(),
    executionAuthority: string(),
    runtimeGeneration,
  },
  [
    'capabilities',
    'driverGeneration',
    'executionAuthority',
    'runtimeGeneration',
  ]
)
const runtimeAcceptance = {
  anyOf: [
    object(
      {
        accepted: literal(true),
        commandId: string(),
        initialization: runtimeInitialization,
        sessionBinding: agentSessionBinding,
        turnBinding: agentTurnBinding,
      },
      ['accepted', 'commandId']
    ),
    object(
      {
        accepted: literal(false),
        commandId: string(),
        error: object(
          {
            code: integer(),
            message: string(),
            data: object({ reason: string() }, ['reason']),
          },
          ['code', 'message', 'data']
        ),
      },
      ['accepted', 'commandId', 'error']
    ),
  ],
} satisfies JsonSchema
const canonicalRuntimeAgentEvent = CANONICAL_RUNTIME_AGENT_EVENT_SCHEMA
const runtimeCommandPayload: JsonSchema = {
  anyOf: [
    object(
      {
        kind: literal('runtime.initialize'),
        clientInfo: agentClientInfo,
        capabilities: agentClientCapabilities,
      },
      ['kind', 'clientInfo', 'capabilities']
    ),
    object(
      {
        kind: literal('agent.send'),
        nodeId: string(),
        message: jsonValue,
        turnId: string(),
        input: AGENT_TURN_INPUT_SCHEMA,
        options: TURN_EXECUTION_OPTIONS_SCHEMA,
      },
      ['kind', 'nodeId', 'message']
    ),
    object(
      {
        kind: literal('agent.wait'),
        nodeId: string(),
        dependencies: array(string()),
      },
      ['kind', 'nodeId']
    ),
    object(
      { kind: literal('agent.resume'), nodeId: string() },
      ['kind', 'nodeId']
    ),
    object(
      {
        kind: literal('agent.close'),
        nodeId: string(),
        result: jsonValue,
      },
      ['kind', 'nodeId']
    ),
    object(
      {
        kind: literal('agent.fail'),
        nodeId: string(),
        error: jsonValue,
      },
      ['kind', 'nodeId', 'error']
    ),
    object(
      {
        kind: literal('agent.cancel'),
        nodeId: string(),
        reason: string(),
      },
      ['kind', 'nodeId']
    ),
    object(
      {
        kind: literal('agent.budget.consume'),
        nodeId: string(),
        tokens: integer(),
        milliseconds: integer(),
      },
      ['kind', 'nodeId']
    ),
    object(
      {
        kind: literal('approval.respond'),
        approvalId: string(),
        approved: boolean(),
        response: jsonValue,
      },
      ['kind', 'approvalId', 'approved']
    ),
    object(
      {
        kind: literal('userInput.respond'),
        inputRequestId: string(),
        response: jsonValue,
      },
      ['kind', 'inputRequestId', 'response']
    ),
    object(
      {
        kind: literal('tool.respond'),
        sessionId: string(),
        requestId: string(),
        response: object(
          {
            success: boolean(),
            content: array(
              object(
                { type: literal('text'), text: string() },
                ['type', 'text']
              )
            ),
          },
          ['success', 'content']
        ),
      },
      ['kind', 'sessionId', 'requestId', 'response']
    ),
      object(
        {
          kind: literal('session.start'),
          sessionId: string(),
          executionProfile: EXECUTION_PROFILE_SCHEMA,
        },
        ['kind', 'sessionId', 'executionProfile']
      ),
    object(
      {
        kind: literal('session.resume'),
        sessionId: string(),
        driver: EXECUTION_PROFILE_SCHEMA.properties!.driver!,
        workspaceRef: string(),
      },
      ['kind', 'sessionId']
    ),
    object(
      {
        kind: literal('session.fork'),
        sessionId: string(),
        newSessionId: string(),
        lastTurnId: nullable(string()),
      },
      ['kind', 'sessionId', 'newSessionId']
    ),
    object(
      { kind: literal('session.close'), sessionId: string() },
      ['kind', 'sessionId']
    ),
    object(
      { kind: literal('session.goalSet'), sessionId: string(), objective: string() },
      ['kind', 'sessionId', 'objective']
    ),
    object(
      { kind: literal('session.goalClear'), sessionId: string() },
      ['kind', 'sessionId']
    ),
    object(
      {
        kind: literal('turn.dispatch'),
        sessionId: string(),
        turnId: string(),
        input: AGENT_TURN_INPUT_SCHEMA,
        options: TURN_EXECUTION_OPTIONS_SCHEMA,
      },
      ['kind', 'sessionId', 'turnId', 'input']
    ),
    object(
      {
        kind: literal('turn.steer'),
        sessionId: string(),
        turnId: string(),
        input: AGENT_TURN_INPUT_SCHEMA,
      },
      ['kind', 'sessionId', 'turnId', 'input']
    ),
    object(
      {
        kind: literal('turn.interrupt'),
        sessionId: string(),
        turnId: string(),
      },
      ['kind', 'sessionId', 'turnId']
    ),
    {
      anyOf: [
        object(
          {
            kind: literal('review.start'),
            sessionId: string(),
            turnId: string(),
            target: driverReviewTarget,
            delivery: literal('inline'),
          },
          ['kind', 'sessionId', 'turnId', 'target', 'delivery']
        ),
        object(
          {
            kind: literal('review.start'),
            sessionId: string(),
            reviewSessionId: string(),
            turnId: string(),
            target: driverReviewTarget,
            delivery: literal('detached'),
          },
          [
            'kind',
            'sessionId',
            'reviewSessionId',
            'turnId',
            'target',
            'delivery',
          ]
        ),
      ],
    },
    object({ kind: literal('runtime.reconcile') }, ['kind']),
  ],
}
const commandDispatchParams = object(
  {
    runtimeId: string(),
    generation: integer(),
    commandId: string(),
    commandSequence: integer(),
    deadline: string(),
    requiredCapability: commandKind,
    command: runtimeCommandPayload,
  },
  [
    'runtimeId',
    'generation',
    'commandId',
    'commandSequence',
    'requiredCapability',
    'command',
  ]
)
const eventEnvelope = object(
  {
    runtimeId: string(),
    generation: integer(),
    eventId: string(),
    eventSequence: integer(),
    sessionId: string(),
    occurredAt: string(),
    agentEvent: canonicalRuntimeAgentEvent,
  },
  [
    'runtimeId',
    'generation',
    'eventId',
    'eventSequence',
    'sessionId',
    'occurredAt',
    'agentEvent',
  ]
)
const snapshot = object(
  {
    runtimeId: string(),
    generation: integer(),
    lifecycle: { enum: ['starting', 'ready', 'draining', 'stopped', 'failed'] },
    committedCommandSequence: integer(),
    nextEventSequence: integer(),
    acknowledgedEventSequence: integer(),
    eventOutboxDepth: integer(),
    activeSessions: array(
      object(
        {
          sessionId: string(),
          status: string(),
        },
        ['sessionId', 'status']
      )
    ),
    graphDigest: string(),
    driverGeneration: integer(),
    diagnostics: array(string()),
  },
  [
    'runtimeId',
    'generation',
    'lifecycle',
    'committedCommandSequence',
    'nextEventSequence',
    'acknowledgedEventSequence',
    'eventOutboxDepth',
    'activeSessions',
    'graphDigest',
    'driverGeneration',
    'diagnostics',
  ]
)

export const RUNTIME_METHOD_REGISTRY = [
  {
    method: 'initialize',
    direction: 'worker_to_app_server_request',
    paramsType: 'RuntimeInitializeParams',
    resultType: 'RuntimeInitializeResult',
    paramsSchema: object(
      {
        protocolVersion: literal(RUNTIME_PROTOCOL_VERSION),
        runtime: object(
          {
            runtimeId: string(),
            generation: integer(),
            bootId: string(),
            releaseDigest: string(),
            ownerBindingDigest: string(),
          },
          [
            'runtimeId',
            'generation',
            'bootId',
            'releaseDigest',
            'ownerBindingDigest',
          ]
        ),
        credential: {
          anyOf: [
            object({ oneTimeSecret: string() }, ['oneTimeSecret']),
            object({ resumeToken: string() }, ['resumeToken']),
          ],
        },
        worker: object({ name: string(), version: string() }, ['name', 'version']),
        resume: object(
          {
            lastCommittedCommandSequence: integer(),
            lastAcknowledgedEventSequence: integer(),
          },
          ['lastCommittedCommandSequence', 'lastAcknowledgedEventSequence']
        ),
        capabilities,
        limits,
      },
      [
        'protocolVersion',
        'runtime',
        'credential',
        'worker',
        'resume',
        'capabilities',
        'limits',
      ]
    ),
    resultSchema: object(
      {
        protocolVersion: literal(RUNTIME_PROTOCOL_VERSION),
        runtimeId: string(),
        generation: integer(),
        committedEventSequence: integer(),
        nextCommandSequence: integer(),
        replayCommands: array(commandDispatchParams),
        resumeToken: string(),
        capabilities,
        limits,
      },
      [
        'protocolVersion',
        'runtimeId',
        'generation',
        'committedEventSequence',
        'nextCommandSequence',
        'replayCommands',
        'resumeToken',
        'capabilities',
        'limits',
      ]
    ),
    requiresInitialize: false,
    experimental: false,
  },
  {
    method: 'initialized',
    direction: 'worker_to_app_server_notification',
    paramsType: 'RuntimeInitializedParams',
    resultType: 'NoResponse',
    paramsSchema: noParams,
    resultSchema: noResponse,
    requiresInitialize: true,
    experimental: false,
  },
  {
    method: 'command/dispatch',
    direction: 'app_server_to_worker_request',
    paramsType: 'RuntimeCommandDispatchParams',
    resultType: 'RuntimeCommandDispatchResult',
    paramsSchema: commandDispatchParams,
    resultSchema: object(
      {
        commandId: string(),
        commandSequence: integer(),
        status: literal('accepted'),
        acceptedAt: string(),
        acceptance: runtimeAcceptance,
      },
      ['commandId', 'commandSequence', 'status', 'acceptedAt', 'acceptance']
    ),
    requiresInitialize: true,
    experimental: false,
  },
  {
    method: 'event/batch',
    direction: 'worker_to_app_server_request',
    paramsType: 'RuntimeEventBatchParams',
    resultType: 'RuntimeEventBatchResult',
    paramsSchema: object(
      {
        runtimeId: string(),
        generation: integer(),
        fromSequence: integer(),
        throughSequence: integer(),
        events: array(eventEnvelope, {
          minItems: 1,
          maxItems: DEFAULT_RUNTIME_PROTOCOL_LIMITS.maxBatchEvents,
        }),
      },
      ['runtimeId', 'generation', 'fromSequence', 'throughSequence', 'events']
    ),
    resultSchema: object(
      { acknowledgedThroughSequence: integer() },
      ['acknowledgedThroughSequence']
    ),
    requiresInitialize: true,
    experimental: false,
  },
  {
    method: 'runtime/snapshot',
    direction: 'app_server_to_worker_request',
    paramsType: 'RuntimeSnapshotParams',
    resultType: 'RuntimeSnapshotResult',
    paramsSchema: runtimeIdentity,
    resultSchema: snapshot,
    requiresInitialize: true,
    experimental: false,
  },
  {
    method: 'runtime/heartbeat',
    direction: 'worker_to_app_server_notification',
    paramsType: 'RuntimeHeartbeatParams',
    resultType: 'NoResponse',
    paramsSchema: object(
      {
        runtimeId: string(),
        generation: integer(),
        occurredAt: string(),
        committedCommandSequence: integer(),
        acknowledgedEventSequence: integer(),
        eventOutboxDepth: integer(),
        activeSessionCount: integer(),
        lifecycle: { enum: ['starting', 'ready', 'draining', 'stopped', 'failed'] },
        releaseDigest: string(),
      },
      [
        'runtimeId',
        'generation',
        'occurredAt',
        'committedCommandSequence',
        'acknowledgedEventSequence',
        'eventOutboxDepth',
        'activeSessionCount',
        'lifecycle',
        'releaseDigest',
      ]
    ),
    resultSchema: noResponse,
    requiresInitialize: true,
    experimental: false,
  },
  {
    method: 'runtime/status',
    direction: 'worker_to_app_server_notification',
    paramsType: 'RuntimeStatusParams',
    resultType: 'NoResponse',
    paramsSchema: object(
      {
        runtimeId: string(),
        generation: integer(),
        lifecycle: { enum: ['starting', 'ready', 'draining', 'stopped', 'failed'] },
        occurredAt: string(),
        reason: string(),
      },
      ['runtimeId', 'generation', 'lifecycle', 'occurredAt']
    ),
    resultSchema: noResponse,
    requiresInitialize: true,
    experimental: false,
  },
  {
    method: 'runtime/drain',
    direction: 'app_server_to_worker_request',
    paramsType: 'RuntimeDrainParams',
    resultType: 'RuntimeDrainResult',
    paramsSchema: object(
      { runtimeId: string(), generation: integer(), reason: string() },
      ['runtimeId', 'generation']
    ),
    resultSchema: snapshot,
    requiresInitialize: true,
    experimental: false,
  },
  {
    method: 'runtime/shutdown',
    direction: 'app_server_to_worker_request',
    paramsType: 'RuntimeShutdownParams',
    resultType: 'RuntimeShutdownResult',
    paramsSchema: object(
      { runtimeId: string(), generation: integer(), reason: string() },
      ['runtimeId', 'generation', 'reason']
    ),
    resultSchema: object(
      { runtimeId: string(), generation: integer(), closing: literal(true) },
      ['runtimeId', 'generation', 'closing']
    ),
    requiresInitialize: true,
    experimental: false,
  },
] as const satisfies readonly RuntimeProtocolMethodEntry[]

export const RUNTIME_PROTOCOL_EXPORTED_SCHEMAS = {
  CanonicalRuntimeAgentEventPayload:
    CANONICAL_RUNTIME_AGENT_EVENT_PAYLOAD_SCHEMA,
  CanonicalRuntimeAgentEvent: canonicalRuntimeAgentEvent,
} as const satisfies Record<string, JsonSchema>
