import {
  AGENT_CLIENT_CAPABILITIES_SCHEMA,
  BOT_HARNESS_CONFIG_SCHEMA,
  AGENT_INPUT_PART_KINDS,
  AGENT_ITEM_SCHEMA,
  AGENT_PROTOCOL_EVENT_SCHEMA,
  AGENT_PROTOCOL_LIMITS_SCHEMA,
  AGENT_THREAD_SCHEMA,
  AGENT_THREAD_GOAL_SCHEMA,
  AGENT_TURN_INPUT_SCHEMA,
  TURN_EXECUTION_OPTIONS_SCHEMA,
} from '@noop-build/agent-runtime-contracts/schema'

export const PROTOCOL_VERSION = '1'

export type SerializationScope =
  | { access: 'exclusive'; resource: 'connection' | 'global'; key: string }
  | { access: 'exclusive'; resource: 'thread'; keyParam: string }
  | { access: 'shared-read'; resource: 'global'; key: string }
  | { access: 'shared-read'; resource: 'thread'; keyParam: string }
  | { access: 'none' }

export type AgentProtocolMethodDirection =
  | 'client_request'
  | 'client_notification'
  | 'server_notification'
  | 'server_request'

export type JsonSchema = {
  /** Documentation only; ignored by validation and type generation. */
  description?: string
  type?: 'object' | 'array' | 'string' | 'integer' | 'number' | 'boolean' | 'null'
  properties?: Record<string, JsonSchema>
  required?: readonly string[]
  additionalProperties?: boolean | JsonSchema
  items?: JsonSchema
  enum?: readonly (string | number | boolean | null)[]
  const?: string | number | boolean | null
  anyOf?: readonly JsonSchema[]
}

export type AgentProtocolMethodEntry = {
  method: string
  direction: AgentProtocolMethodDirection
  paramsType: string
  resultType: string
  paramsSchema: JsonSchema
  resultSchema: JsonSchema
  serialization: SerializationScope
  requiresInitialize: boolean
  experimental: false
}

const string = (): JsonSchema => ({ type: 'string' })
const boolean = (): JsonSchema => ({ type: 'boolean' })
const literal = (value: string | number | boolean | null): JsonSchema => ({
  const: value,
})
const nullable = (schema: JsonSchema): JsonSchema => ({
  anyOf: [schema, { type: 'null' }],
})
const array = (items: JsonSchema): JsonSchema => ({ type: 'array', items })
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
const noResponse: JsonSchema = { type: 'null' }
const accepted = object({ accepted: literal(true) }, ['accepted'])
const threadId = string()
const cursor = string()
const event = AGENT_PROTOCOL_EVENT_SCHEMA
const record = (values: JsonSchema): JsonSchema => ({
  type: 'object',
  additionalProperties: values,
})
const idempotencyKey = string()
const answers = record(array(string()))
const integer = (): JsonSchema => ({ type: 'integer' })
const HARNESS_MODEL_SCHEMA = object(
  {
    id: string(),
    harness: string(),
    provider: string(),
    model: string(),
    displayName: string(),
    capabilities: object({
      reasoning: boolean(),
      reasoningEfforts: array(string()),
      images: boolean(),
      tools: boolean(),
      contextWindow: integer(),
      maxOutput: integer(),
    }),
    source: { enum: ['config', 'cli', 'api', 'static'] },
    isDefault: boolean(),
    accountRef: string(),
  },
  ['id', 'harness', 'provider', 'model', 'displayName', 'capabilities', 'source']
)
const HARNESS_MODEL_CATALOG_ENTRY_SCHEMA = object(
  {
    harness: string(),
    accountRef: string(),
    status: { enum: ['ready', 'loading', 'error', 'unsupported'] },
    models: array(HARNESS_MODEL_SCHEMA),
    error: string(),
    refreshedAt: string(),
  },
  ['harness', 'status', 'models']
)

export const METHOD_REGISTRY = [
  {
    method: 'initialize',
    direction: 'client_request',
    paramsType: 'InitializeParams',
    resultType: 'InitializeResponse',
    paramsSchema: object(
      {
        protocolVersion: string(),
        clientInfo: object(
          {
            name: string(),
            title: nullable(string()),
            version: string(),
          },
          ['name', 'version']
        ),
        capabilities: nullable(AGENT_CLIENT_CAPABILITIES_SCHEMA),
        limits: nullable(AGENT_PROTOCOL_LIMITS_SCHEMA),
      },
      ['protocolVersion', 'clientInfo']
    ),
    resultSchema: object(
      {
        protocolVersion: string(),
        server: object(
          {
            name: {
              enum: ['noop-app-server', 'noop-cloud-product-bff'],
            },
            version: string(),
          },
          ['name', 'version']
        ),
        capabilities: object(
          {
            approvals: literal(true),
            events: literal(true),
            reviews: literal(true),
            threads: literal(true),
            turns: literal(true),
            userInput: literal(true),
          },
          ['approvals', 'events', 'reviews', 'threads', 'turns', 'userInput']
        ),
        eventSchemaVersions: array(string()),
        inputPartKinds: array({ enum: AGENT_INPUT_PART_KINDS }),
        limits: AGENT_PROTOCOL_LIMITS_SCHEMA,
      },
      [
        'protocolVersion',
        'server',
        'capabilities',
        'eventSchemaVersions',
        'inputPartKinds',
        'limits',
      ]
    ),
    serialization: {
      access: 'exclusive',
      resource: 'connection',
      key: 'initialize',
    },
    requiresInitialize: false,
    experimental: false,
  },
  {
    method: 'initialized',
    direction: 'client_notification',
    paramsType: 'InitializedParams',
    resultType: 'NoResponse',
    paramsSchema: noParams,
    resultSchema: noResponse,
    serialization: { access: 'none' },
    requiresInitialize: true,
    experimental: false,
  },
  {
    method: 'thread/start',
    direction: 'client_request',
    paramsType: 'ThreadStartRequest',
    resultType: 'ThreadStartResponse',
    paramsSchema: object(
      {
        projectId: string(),
        // Absolute directory to run the thread in, instead of the project's root.
        // Needs no catalog entry; the project (or the first one) gives the defaults.
        cwd: string(),
        modelRef: string(),
        accountRef: string(),
        // Per-session instructions (a Noop bot's identity and memory digest).
        instructions: string(),
        harnessConfig: BOT_HARNESS_CONFIG_SCHEMA,
        // The bot's ai-memory scope env, set by the desktop only while ai-memory is on.
        aiMemoryEnv: object(
          { AI_MEMORY_WORKSPACE: string(), AI_MEMORY_PROJECT: string(), AI_MEMORY_HOME: string() },
          ['AI_MEMORY_WORKSPACE', 'AI_MEMORY_PROJECT', 'AI_MEMORY_HOME']
        ),
        idempotencyKey,
      },
      ['idempotencyKey']
    ),
    resultSchema: object({ threadId, accepted: literal(true) }, [
      'threadId',
      'accepted',
    ]),
    serialization: {
      access: 'exclusive',
      resource: 'global',
      key: 'thread/start',
    },
    requiresInitialize: true,
    experimental: false,
  },
  {
    method: 'thread/resume',
    direction: 'client_request',
    paramsType: 'ThreadResumeRequest',
    resultType: 'ThreadResumeResponse',
    paramsSchema: object(
      // accountRef moves a Codex thread to another Codex account before resuming it.
      // cwd (with the projectId it belongs to) moves the thread to that directory
      // before resuming it, carrying its harness session (a bot chat into its bot's folder).
      { threadId, cursor, accountRef: string(), projectId: string(), cwd: string(), idempotencyKey },
      ['threadId', 'idempotencyKey']
    ),
    resultSchema: object({ threadId, accepted: literal(true) }, [
      'threadId',
      'accepted',
    ]),
    serialization: {
      access: 'exclusive',
      resource: 'thread',
      keyParam: 'threadId',
    },
    requiresInitialize: true,
    experimental: false,
  },
  {
    method: 'thread/fork',
    direction: 'client_request',
    paramsType: 'ThreadForkRequest',
    resultType: 'ThreadForkResponse',
    paramsSchema: object(
      { threadId, fromTurnId: string(), idempotencyKey },
      ['threadId', 'idempotencyKey']
    ),
    resultSchema: object({ threadId, accepted: literal(true) }, [
      'threadId',
      'accepted',
    ]),
    serialization: {
      access: 'exclusive',
      resource: 'thread',
      keyParam: 'threadId',
    },
    requiresInitialize: true,
    experimental: false,
  },
  {
    method: 'thread/list',
    direction: 'client_request',
    paramsType: 'ThreadListRequest',
    resultType: 'ThreadListResponse',
    paramsSchema: object({ cursor }),
    resultSchema: object(
      { threads: array(object({ threadId }, ['threadId'])) },
      ['threads']
    ),
    serialization: {
      access: 'shared-read',
      resource: 'global',
      key: 'thread/list',
    },
    requiresInitialize: true,
    experimental: false,
  },
  {
    method: 'thread/read',
    direction: 'client_request',
    paramsType: 'ThreadReadRequest',
    resultType: 'ThreadReadResponse',
    paramsSchema: object({ threadId }, ['threadId']),
    resultSchema: object({ thread: AGENT_THREAD_SCHEMA }, ['thread']),
    serialization: {
      access: 'shared-read',
      resource: 'global',
      key: 'thread/read',
    },
    requiresInitialize: true,
    experimental: false,
  },
  {
    method: 'thread/unsubscribe',
    direction: 'client_request',
    paramsType: 'ThreadUnsubscribeRequest',
    resultType: 'ThreadUnsubscribeResponse',
    paramsSchema: object({ threadId }, ['threadId']),
    resultSchema: accepted,
    serialization: {
      access: 'exclusive',
      resource: 'thread',
      keyParam: 'threadId',
    },
    requiresInitialize: true,
    experimental: false,
  },
  {
    method: 'thread/close',
    direction: 'client_request',
    paramsType: 'ThreadCloseRequest',
    resultType: 'ThreadCloseResponse',
    paramsSchema: object(
      { threadId, idempotencyKey },
      ['threadId', 'idempotencyKey']
    ),
    resultSchema: accepted,
    serialization: {
      access: 'exclusive',
      resource: 'thread',
      keyParam: 'threadId',
    },
    requiresInitialize: true,
    experimental: false,
  },
  {
    method: 'thread/goal/set',
    direction: 'client_request',
    paramsType: 'ThreadGoalSetRequest',
    resultType: 'ThreadGoalSetResponse',
    paramsSchema: object({ threadId, objective: string(), idempotencyKey }, ['threadId', 'objective', 'idempotencyKey']),
    resultSchema: accepted,
    serialization: { access: 'exclusive', resource: 'thread', keyParam: 'threadId' },
    requiresInitialize: true,
    experimental: false,
  },
  {
    method: 'thread/goal/get',
    direction: 'client_request',
    paramsType: 'ThreadGoalGetRequest',
    resultType: 'ThreadGoalGetResponse',
    paramsSchema: object({ threadId }, ['threadId']),
    resultSchema: object({ goal: nullable(AGENT_THREAD_GOAL_SCHEMA) }, ['goal']),
    serialization: { access: 'shared-read', resource: 'thread', keyParam: 'threadId' },
    requiresInitialize: true,
    experimental: false,
  },
  {
    method: 'thread/goal/clear',
    direction: 'client_request',
    paramsType: 'ThreadGoalClearRequest',
    resultType: 'ThreadGoalClearResponse',
    paramsSchema: object({ threadId, idempotencyKey }, ['threadId', 'idempotencyKey']),
    resultSchema: accepted,
    serialization: { access: 'exclusive', resource: 'thread', keyParam: 'threadId' },
    requiresInitialize: true,
    experimental: false,
  },
  {
    method: 'turn/start',
    direction: 'client_request',
    paramsType: 'TurnStartRequest',
    resultType: 'TurnStartResponse',
    paramsSchema: object(
      {
        threadId,
        input: AGENT_TURN_INPUT_SCHEMA,
        options: TURN_EXECUTION_OPTIONS_SCHEMA,
        idempotencyKey,
      },
      ['threadId', 'input', 'idempotencyKey']
    ),
    resultSchema: object({ turnId: string(), accepted: literal(true) }, [
      'turnId',
      'accepted',
    ]),
    serialization: {
      access: 'exclusive',
      resource: 'thread',
      keyParam: 'threadId',
    },
    requiresInitialize: true,
    experimental: false,
  },
  {
    method: 'turn/steer',
    direction: 'client_request',
    paramsType: 'TurnSteerRequest',
    resultType: 'TurnSteerResponse',
    paramsSchema: object(
      {
        threadId,
        turnId: string(),
        input: AGENT_TURN_INPUT_SCHEMA,
        idempotencyKey,
      },
      ['threadId', 'turnId', 'input', 'idempotencyKey']
    ),
    resultSchema: accepted,
    serialization: {
      access: 'exclusive',
      resource: 'thread',
      keyParam: 'threadId',
    },
    requiresInitialize: true,
    experimental: false,
  },
  {
    method: 'turn/interrupt',
    direction: 'client_request',
    paramsType: 'TurnInterruptRequest',
    resultType: 'TurnInterruptResponse',
    paramsSchema: object(
      { threadId, turnId: string(), idempotencyKey },
      ['threadId', 'turnId', 'idempotencyKey']
    ),
    resultSchema: accepted,
    serialization: {
      access: 'exclusive',
      resource: 'thread',
      keyParam: 'threadId',
    },
    requiresInitialize: true,
    experimental: false,
  },
  {
    method: 'item/read',
    direction: 'client_request',
    paramsType: 'ItemReadRequest',
    resultType: 'ItemReadResponse',
    paramsSchema: object({ threadId, itemId: string() }, ['threadId', 'itemId']),
    resultSchema: object(
      { threadId, itemId: string(), item: AGENT_ITEM_SCHEMA },
      ['threadId', 'itemId', 'item']
    ),
    serialization: {
      access: 'shared-read',
      resource: 'global',
      key: 'item/read',
    },
    requiresInitialize: true,
    experimental: false,
  },
  {
    method: 'review/start',
    direction: 'client_request',
    paramsType: 'ReviewStartRequest',
    resultType: 'ReviewStartResponse',
    paramsSchema: object(
      { threadId, turnId: string(), idempotencyKey },
      ['threadId', 'idempotencyKey']
    ),
    resultSchema: object({ reviewId: string(), accepted: literal(true) }, [
      'reviewId',
      'accepted',
    ]),
    serialization: {
      access: 'exclusive',
      resource: 'thread',
      keyParam: 'threadId',
    },
    requiresInitialize: true,
    experimental: false,
  },
  {
    method: 'approval/respond',
    direction: 'client_request',
    paramsType: 'ApprovalRespondRequest',
    resultType: 'ApprovalRespondResponse',
    paramsSchema: object(
      {
        threadId,
        approvalId: string(),
        choiceId: string(),
        // Free text for the agent, sent with a deny choice ("Other").
        message: string(),
        idempotencyKey,
      },
      ['threadId', 'approvalId', 'choiceId', 'idempotencyKey']
    ),
    resultSchema: accepted,
    serialization: {
      access: 'exclusive',
      resource: 'thread',
      keyParam: 'threadId',
    },
    requiresInitialize: true,
    experimental: false,
  },
  {
    method: 'user-input/respond',
    direction: 'client_request',
    paramsType: 'UserInputRespondRequest',
    resultType: 'UserInputRespondResponse',
    paramsSchema: object(
      {
        threadId,
        inputRequestId: string(),
        answers,
        idempotencyKey,
      },
      ['threadId', 'inputRequestId', 'answers', 'idempotencyKey']
    ),
    resultSchema: accepted,
    serialization: {
      access: 'exclusive',
      resource: 'thread',
      keyParam: 'threadId',
    },
    requiresInitialize: true,
    experimental: false,
  },
  {
    method: 'tool/respond',
    direction: 'client_request',
    paramsType: 'ToolRespondRequest',
    resultType: 'ToolRespondResponse',
    paramsSchema: object(
      {
        threadId,
        itemId: string(),
        output: object(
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
        idempotencyKey,
      },
      ['threadId', 'itemId', 'output', 'idempotencyKey']
    ),
    resultSchema: accepted,
    serialization: {
      access: 'exclusive',
      resource: 'thread',
      keyParam: 'threadId',
    },
    requiresInitialize: true,
    experimental: false,
  },
  {
    method: 'events/subscribe',
    direction: 'client_request',
    paramsType: 'EventsSubscribeRequest',
    resultType: 'EventsSubscribeResponse',
    paramsSchema: object({ threadId, cursor }),
    resultSchema: object(
      { cursor: nullable(cursor), accepted: literal(true) },
      ['cursor', 'accepted']
    ),
    serialization: {
      access: 'shared-read',
      resource: 'global',
      key: 'events/subscribe',
    },
    requiresInitialize: true,
    experimental: false,
  },
  {
    method: 'events/read',
    direction: 'client_request',
    paramsType: 'EventsReadRequest',
    resultType: 'EventsReadResponse',
    paramsSchema: object({ threadId, cursor, metadataOnly: boolean() }, ['threadId']),
    resultSchema: object(
      { cursor, events: array(event) },
      ['cursor', 'events']
    ),
    serialization: {
      access: 'shared-read',
      resource: 'thread',
      keyParam: 'threadId',
    },
    requiresInitialize: true,
    experimental: false,
  },
  {
    method: 'models/list',
    direction: 'client_request',
    paramsType: 'ModelsListParams',
    resultType: 'ModelsListResult',
    paramsSchema: object({ harness: string(), accountRef: string(), projectPath: string() }),
    resultSchema: object(
      { revision: integer(), entries: array(HARNESS_MODEL_CATALOG_ENTRY_SCHEMA) },
      ['revision', 'entries']
    ),
    serialization: {
      access: 'shared-read',
      resource: 'global',
      key: 'models/list',
    },
    requiresInitialize: true,
    experimental: false,
  },
  {
    method: 'events/batch',
    direction: 'server_notification',
    paramsType: 'EventsBatchNotification',
    resultType: 'NoResponse',
    paramsSchema: object({ cursor, events: array(event) }, ['cursor', 'events']),
    resultSchema: noResponse,
    serialization: { access: 'none' },
    requiresInitialize: true,
    experimental: false,
  },
  {
    method: 'events/checkpoint',
    direction: 'server_notification',
    paramsType: 'EventsCheckpointNotification',
    resultType: 'NoResponse',
    paramsSchema: object({ cursor, committed: literal(true) }, [
      'cursor',
      'committed',
    ]),
    resultSchema: noResponse,
    serialization: { access: 'none' },
    requiresInitialize: true,
    experimental: false,
  },
  {
    method: 'models/changed',
    direction: 'server_notification',
    paramsType: 'ModelsChangedNotification',
    resultType: 'NoResponse',
    paramsSchema: object({ revision: integer(), harnesses: array(string()) }, [
      'revision',
      'harnesses',
    ]),
    resultSchema: noResponse,
    serialization: { access: 'none' },
    requiresInitialize: true,
    experimental: false,
  },
] as const satisfies readonly AgentProtocolMethodEntry[]
