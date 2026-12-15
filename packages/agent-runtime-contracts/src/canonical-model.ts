import {
  AGENT_INPUT_PART_SCHEMA,
  type AgentInputPart,
  type ArtifactContent,
  type CanonicalJsonSchema,
  type ContextRef,
  type ModelRef,
  type TurnExecutionOptions,
} from '@noop-build/agent-runtime-contracts/canonical-input'

export const AGENT_SCHEMA_VERSION = '1' as const

export type AgentId = string
export type AgentSchemaVersion = string
export type JsonPrimitive = string | number | boolean | null
export type JsonValue = JsonPrimitive | JsonValue[] | { [key: string]: JsonValue }
export type JsonObject = { [key: string]: JsonValue }

export type AgentError = {
  code: string
  message: string
  category:
    | 'invalidRequest'
    | 'authorization'
    | 'compatibility'
    | 'execution'
    | 'provider'
    | 'resource'
    | 'timeout'
    | 'cancelled'
    | 'internal'
  retryable: boolean
  retryAfterMs?: number
  /** A usage or rate limit failure: when the account's limit resets (ISO time), if the harness says. */
  resetsAt?: string
  details?: JsonObject
}

export type WorkspaceEntryRef = {
  workspaceRef: string
  relativePath: string
  displayPath?: string
}

export type AgentThreadStatus = {
  state: 'notLoaded' | 'idle' | 'active' | 'systemError' | 'closed'
  blockers: Array<'approval' | 'userInput' | 'runtimeRecovery'>
  error?: AgentError
}

export type AgentThreadGoal = {
  objective: string
  status:
    | 'active'
    | 'paused'
    | 'blocked'
    | 'usageLimited'
    | 'budgetLimited'
    | 'complete'
  tokenBudget?: number
  tokensUsed: number
  timeUsedMs: number
  createdAt: string
  updatedAt: string
}

export type AgentThreadSettings = {
  modelRef?: ModelRef
  serviceTierRef?: string
  reasoningEffort?: TurnExecutionOptions['reasoningEffort']
  reasoningSummary?: TurnExecutionOptions['reasoningSummary']
  personalityRef?: string
  collaborationModeRef?: string
  approvalPolicyRef: string
  approvalReviewerRef?: string
  sandboxPolicyRef: string
  permissionProfileRef?: string
}

export type AgentPage<T> = {
  data: T[]
  nextCursor?: string
  backwardsCursor?: string
}

export type AgentThread = {
  threadId: AgentId
  projectId: AgentId
  accountRef?: string
  parentThreadId?: AgentId
  forkedFromThreadId?: AgentId
  title?: string
  preview: string
  lifecycle: 'active' | 'archived'
  status: AgentThreadStatus
  modelRef?: ModelRef
  /** The reasoning effort the harness reports for the thread (Codex: its `thread/start`/`thread/resume` response). */
  reasoningEffort?: TurnExecutionOptions['reasoningEffort']
  goal?: AgentThreadGoal
  settings?: AgentThreadSettings
  createdAt: string
  updatedAt: string
  recencyAt: string
  capabilities: {
    acceptsDirectInput: boolean
    canFork: boolean
    canInterrupt: boolean
    /** Absent on threads persisted before steering existed: treat as false. */
    canSteer?: boolean
    canReview: boolean
  }
  git?: { commit?: string; branch?: string }
  turns?: AgentPage<AgentTurn>
}

export type AgentTurn = {
  turnId: AgentId
  threadId: AgentId
  status:
    | 'accepted'
    | 'queued'
    | 'inProgress'
    | 'completed'
    | 'interrupted'
    | 'failed'
    | 'cancelled'
  itemsView: 'notLoaded' | 'summary' | 'full'
  items: AgentItem[]
  usageReports?: Array<{ scope: 'turn' | 'modelCall'; tokens: AgentTokenUsage; tools?: string[] }>
  error?: AgentError
  startedAt?: string
  completedAt?: string
  durationMs?: number
  /** Present only on turns started with `outputSchema` or `outputJson`. */
  structuredOutput?: AgentTurnStructuredOutput
}

/**
 * Result of a JSON-only turn. `native`: the harness enforced the schema
 * itself (Codex `outputSchema`); `validated`: Noop injected an instruction and
 * parsed/validated the final agent message afterwards.
 */
export type AgentTurnStructuredOutput = {
  mode: 'native' | 'validated'
  ok: boolean
  value?: unknown
  errors?: string[]
}

export type AgentItemStatus =
  | 'pending'
  | 'inProgress'
  | 'completed'
  | 'failed'
  | 'declined'
  | 'interrupted'

export type AgentItemBase = {
  itemId: AgentId
  turnId: AgentId
  status: AgentItemStatus
  visibility: 'user' | 'developer' | 'internal'
  createdAt?: string
  completedAt?: string
  error?: AgentError
}

export type AgentUserMessageItem = AgentItemBase & {
  type: 'userMessage'
  clientMessageId?: string
  content: AgentInputPart[]
}
export type AgentHookPromptItem = AgentItemBase & {
  type: 'hookPrompt'
  fragments: Array<{ text: string; hookRunId: string }>
}
export type AgentMessageItem = AgentItemBase & {
  type: 'agentMessage'
  text: string
  phase?: 'commentary' | 'final' | 'unknown'
  memoryCitations?: Array<{ memoryRef: string; label?: string }>
}
export type AgentPlanItem = AgentItemBase & {
  type: 'plan'
  text: string
  revision: number
  explanation?: string
  steps: Array<{
    stepId: string
    text: string
    status: 'pending' | 'inProgress' | 'completed' | 'failed' | 'skipped'
  }>
}
export type AgentReasoningItem = AgentItemBase & {
  type: 'reasoning'
  summary: string[]
  content: string[]
}
export type AgentCommandAction =
  | { type: 'read'; command: string; name: string; path: WorkspaceEntryRef }
  | { type: 'listFiles'; command: string; path?: WorkspaceEntryRef }
  | { type: 'search'; command: string; query?: string; path?: WorkspaceEntryRef }
  | { type: 'unknown'; command: string }
export type AgentCommandItem = AgentItemBase & {
  type: 'commandExecution'
  resultTextBytes?: number
  command: string
  cwd?: WorkspaceEntryRef
  processRef?: string
  source: 'agent' | 'user' | 'hook' | 'plugin' | 'unknown'
  actions: AgentCommandAction[]
  output?: { preview: string; artifactRef?: string; truncated: boolean }
  exitCode?: number
  durationMs?: number
}
export type AgentFileChange = {
  path: WorkspaceEntryRef
  changeKind: 'add' | 'update' | 'delete' | 'move' | 'unknown'
  movedFrom?: WorkspaceEntryRef
  diff?: { preview: string; artifactRef?: string; truncated: boolean }
}
export type AgentFileChangeItem = AgentItemBase & {
  type: 'fileChange'
  changes: AgentFileChange[]
  aggregateDiff?: { preview: string; artifactRef?: string; truncated: boolean }
}
export type AgentTool = {
  name: string
  displayName?: string
  namespace?: string
  serverRef?: string
  pluginRef?: string
}
export type AgentToolOutput = {
  success: boolean
  content: Array<
    | { type: 'text'; text: string }
    | { type: 'image'; content: ArtifactContent }
    | { type: 'audio'; content: ArtifactContent }
    | { type: 'resource'; artifactRef: string; name?: string }
    | { type: 'data'; value: JsonValue }
  >
  error?: AgentError
}
export type AgentToolCallItem = AgentItemBase & {
  type: 'toolCall'
  resultTextBytes?: number
  toolCallKind: 'mcp' | 'dynamic' | 'integration' | 'unknown'
  tool: AgentTool
  context?: {
    connectorRef?: string
    applicationName?: string
    actionName?: string
    resourceRef?: string
  }
  arguments?: JsonValue
  output?: AgentToolOutput
  durationMs?: number
}
export type AgentCollaborationItem = AgentItemBase & {
  type: 'collaboration'
  action: 'spawn' | 'send' | 'resume' | 'wait' | 'close'
  senderThreadId: AgentId
  receiverThreadIds: AgentId[]
  prompt?: string
  modelRef?: ModelRef
  reasoningEffort?: TurnExecutionOptions['reasoningEffort']
  agents: Array<{
    threadId: AgentId
    status:
      | 'pendingInit'
      | 'running'
      | 'interrupted'
      | 'completed'
      | 'errored'
      | 'shutdown'
      | 'notFound'
  }>
}
export type AgentSubagentActivityItem = AgentItemBase & {
  type: 'subagentActivity'
  activityKind: string
  agentThreadId: AgentId
  graphPath?: string
}
export type AgentWebSearchItem = AgentItemBase & {
  type: 'webSearch'
  query?: string
  action?: string
  results?: Array<{ title?: string; url: string; snippet?: string }>
}
export type AgentImageViewItem = AgentItemBase & {
  type: 'imageView'
  content: ArtifactContent
}
export type AgentSleepItem = AgentItemBase & {
  type: 'sleep'
  durationMs?: number
  reason?: string
}
export type AgentImageGenerationItem = AgentItemBase & {
  type: 'imageGeneration'
  prompt?: string
  outputs: ArtifactContent[]
}
export type AgentReviewModeItem = AgentItemBase & {
  type: 'reviewMode'
  transition: 'entered' | 'exited'
  review: string
}
export type AgentContextCompactionItem = AgentItemBase & {
  type: 'contextCompaction'
  summaryRef?: ContextRef
  coveredItemIds?: AgentId[]
}

export type AgentItem =
  | AgentUserMessageItem
  | AgentHookPromptItem
  | AgentMessageItem
  | AgentPlanItem
  | AgentReasoningItem
  | AgentCommandItem
  | AgentFileChangeItem
  | AgentToolCallItem
  | AgentCollaborationItem
  | AgentSubagentActivityItem
  | AgentWebSearchItem
  | AgentImageViewItem
  | AgentSleepItem
  | AgentImageGenerationItem
  | AgentReviewModeItem
  | AgentContextCompactionItem

export type AgentApprovalChoice = {
  choiceId: string
  label: string
  decision: 'allow' | 'deny' | 'cancel'
  scope: 'once' | 'turn' | 'session' | 'policy'
  interruptsTurn: boolean
  amendment?: {
    kind: 'commandPolicy' | 'networkPolicy' | 'permissionGrant'
    value: JsonObject
  }
}
export type AgentApprovalAction =
  | {
      type: 'command'
      command: string
      cwd?: WorkspaceEntryRef
      actions: AgentCommandAction[]
    }
  | { type: 'fileChange'; changes: AgentFileChange[] }
  | { type: 'networkAccess'; host: string; protocol?: string; port?: number }
  | { type: 'toolCall'; tool: AgentTool; arguments?: JsonValue }
  | { type: 'permissions'; requestedCapabilities: string[] }
export type AgentAutoReview = {
  status: 'inProgress' | 'approved' | 'denied' | 'timedOut' | 'aborted'
  risk?: 'low' | 'medium' | 'high' | 'critical'
  rationale?: string
}
export type AgentApproval = {
  approvalId: AgentId
  threadId: AgentId
  turnId: AgentId
  itemId: AgentId
  status: 'pending' | 'resolved' | 'expired' | 'cancelled'
  requestedAt: string
  resolvedAt?: string
  reason?: string
  action: AgentApprovalAction
  choices: AgentApprovalChoice[]
  resolution?: { choiceId: string; reason?: string }
  autoReview?: AgentAutoReview
  /** Set when a Noop "always allow" command rule answered this approval. */
  autoApprovedByRule?: string
}
export type AgentUserInputQuestion = {
  questionId: string
  header: string
  prompt: string
  secret: boolean
  allowOther: boolean
  minSelections: number
  maxSelections: number
  options?: Array<{
    optionId: string
    label: string
    description: string
  }>
}
export type AgentUserInputRequest = {
  inputRequestId: AgentId
  threadId: AgentId
  turnId: AgentId
  itemId: AgentId
  status: 'pending' | 'resolved' | 'expired' | 'cancelled'
  requestedAt: string
  resolvedAt?: string
  autoResolutionMs?: number
  questions: AgentUserInputQuestion[]
  answers?: Record<string, string[]>
}
export type RuntimeApprovalRequest = {
  requestRef: string
  itemId: AgentId
  requestedAt: string
  reason?: string
  action: AgentApprovalAction
  choices: AgentApprovalChoice[]
  autoReview?: AgentAutoReview
  /** The harness's own "always allow" prefix proposal (Codex execpolicy amendment). */
  commandPrefixProposal?: string[]
  /** The harness says no persistent "always allow" rule may be offered. */
  suppressCommandRule?: boolean
}
export type RuntimeUserInputRequest = {
  requestRef: string
  itemId: AgentId
  requestedAt: string
  autoResolutionMs?: number
  questions: AgentUserInputQuestion[]
}
export type AgentTokenUsage = {
  totalTokens: number
  inputTokens: number
  cachedInputTokens: number
  cacheWriteInputTokens: number
  outputTokens: number
  reasoningOutputTokens: number
}
export type AgentUsageSnapshot = {
  total: AgentTokenUsage
  last: AgentTokenUsage
  modelContextWindow?: number
  modelRef?: ModelRef
}
export type AgentWarning = {
  code: string
  message: string
  severity: 'info' | 'warning' | 'error'
  recoverable: boolean
  details?: JsonObject
}
export type AgentItemDelta =
  | { type: 'messageText'; text: string }
  | { type: 'planText'; text: string }
  | { type: 'reasoningSummaryText'; text: string; summaryIndex?: number }
  | { type: 'reasoningSummaryPartAdded'; summaryIndex: number }
  | { type: 'reasoningText'; text: string; contentIndex?: number }
  | { type: 'commandOutput'; text: string }
  | { type: 'terminalInteraction'; text: string }
  | { type: 'fileOutput'; text: string }
  | { type: 'filePatch'; changes: AgentFileChange[] }
  | { type: 'toolProgress'; message: string }

export type CanonicalRuntimeAgentEventPayload =
  | { type: 'thread.started' }
  | { type: 'thread.statusChanged'; status: AgentThreadStatus }
  | {
      type: 'thread.metadataChanged'
      title?: string
      accountRef?: string
      git?: AgentThread['git']
      goal?: AgentThreadGoal | null
      reasoningEffort?: AgentThread['reasoningEffort']
    }
  | { type: 'thread.closed'; reason?: string }
  | { type: 'turn.started'; turn: Omit<AgentTurn, 'threadId'> }
  | { type: 'turn.completed'; turn: Omit<AgentTurn, 'threadId'> }
  | { type: 'turn.diffUpdated'; diff: AgentFileChangeItem['aggregateDiff'] }
  | { type: 'turn.planUpdated'; plan: AgentPlanItem }
  | { type: 'item.started'; item: AgentItem }
  | { type: 'item.updated'; item: AgentItem }
  | { type: 'item.completed'; item: AgentItem }
  | { type: 'item.delta'; itemId: AgentId; delta: AgentItemDelta }
  | { type: 'approval.requested'; request: RuntimeApprovalRequest }
  | {
      type: 'approval.resolved'
      requestRef: string
      nativeResolution: 'accepted' | 'declined' | 'cancelled' | 'expired'
    }
  | { type: 'userInput.requested'; request: RuntimeUserInputRequest }
  | { type: 'userInput.resolved'; requestRef: string }
  | { type: 'usage.updated'; usage: AgentUsageSnapshot }
  | {
      type: 'model.rerouted'
      fromModelRef?: ModelRef
      toModelRef: ModelRef
      reason?: string
    }
  | {
      type: 'model.verificationUpdated'
      status: 'pending' | 'verified' | 'failed'
      message?: string
    }
  | { type: 'hook.started'; hookRunId: string; name?: string }
  | {
      type: 'hook.completed'
      hookRunId: string
      status: 'completed' | 'failed' | 'cancelled'
      error?: AgentError
    }
  | { type: 'warning.raised'; warning: AgentWarning }
  | {
      type: 'compatibility.raised'
      nativeType?: string
      required: boolean
      warning: AgentWarning
    }

export type CanonicalRuntimeAgentEvent = {
  schemaVersion: AgentSchemaVersion
  source: {
    driverId: string
    driverGeneration: number
    nativeSchemaVersion: string
  }
  sessionId: AgentId
  turnId?: AgentId
  event: CanonicalRuntimeAgentEventPayload
}

export type AgentProtocolEventPayload =
  | { type: 'thread.changed'; thread: AgentThread }
  | { type: 'thread.deleted'; threadId: AgentId }
  | { type: 'turn.changed'; turn: AgentTurn }
  | { type: 'item.changed'; item: AgentItem }
  | { type: 'approval.changed'; approval: AgentApproval }
  | { type: 'userInput.changed'; request: AgentUserInputRequest }
  | { type: 'usage.updated'; usage: AgentUsageSnapshot }
  | { type: 'warning.raised'; warning: AgentWarning }

export type AgentProtocolEvent = {
  schemaVersion: AgentSchemaVersion
  eventId: AgentId
  cursor: string
  occurredAt: string
  threadId: AgentId
  turnId?: AgentId
  itemId?: AgentId
  event: AgentProtocolEventPayload
}

const string = (): CanonicalJsonSchema => ({ type: 'string' })
const integer = (): CanonicalJsonSchema => ({ type: 'integer' })
const boolean = (): CanonicalJsonSchema => ({ type: 'boolean' })
const literal = (
  value: string | number | boolean | null
): CanonicalJsonSchema => ({ const: value })
const array = (items: CanonicalJsonSchema): CanonicalJsonSchema => ({
  type: 'array',
  items,
})
const object = (
  properties: Record<string, CanonicalJsonSchema>,
  required: readonly string[] = [],
  description?: string
): CanonicalJsonSchema => ({
  ...(description ? { description } : {}),
  type: 'object',
  additionalProperties: false,
  properties,
  required,
})
const union = (...schemas: CanonicalJsonSchema[]): CanonicalJsonSchema => ({
  anyOf: schemas,
})
const openObject: CanonicalJsonSchema = {
  type: 'object',
  additionalProperties: true,
}
const stringArrayRecord: CanonicalJsonSchema = {
  type: 'object',
  additionalProperties: array(string()),
}
const jsonValue: CanonicalJsonSchema = union(
  string(),
  { type: 'number' },
  boolean(),
  { type: 'null' },
  array(
    union(
      string(),
      { type: 'number' },
      boolean(),
      { type: 'null' },
      openObject
    )
  ),
  openObject
)
const artifactContent = object(
  {
    artifactRef: string(),
    mediaType: string(),
    name: string(),
    byteLength: integer(),
  },
  ['artifactRef', 'mediaType']
)
const workspaceEntryRef = object(
  {
    workspaceRef: string(),
    relativePath: string(),
    displayPath: string(),
  },
  ['workspaceRef', 'relativePath']
)
const agentError = object(
  {
    code: string(),
    message: string(),
    category: {
      enum: [
        'invalidRequest',
        'authorization',
        'compatibility',
        'execution',
        'provider',
        'resource',
        'timeout',
        'cancelled',
        'internal',
      ],
    },
    retryable: boolean(),
    retryAfterMs: integer(),
    resetsAt: string(),
    details: openObject,
  },
  ['code', 'message', 'category', 'retryable']
)
const itemBase = {
  itemId: string(),
  turnId: string(),
  status: {
    enum: [
      'pending',
      'inProgress',
      'completed',
      'failed',
      'declined',
      'interrupted',
    ],
  },
  visibility: { enum: ['user', 'developer', 'internal'] },
  createdAt: string(),
  completedAt: string(),
  error: agentError,
}
const itemRequired = ['itemId', 'turnId', 'status', 'visibility']
const outputPreview = object(
  { preview: string(), artifactRef: string(), truncated: boolean() },
  ['preview', 'truncated']
)
const commandAction: CanonicalJsonSchema = union(
  object(
    {
      type: literal('read'),
      command: string(),
      name: string(),
      path: workspaceEntryRef,
    },
    ['type', 'command', 'name', 'path']
  ),
  object(
    { type: literal('listFiles'), command: string(), path: workspaceEntryRef },
    ['type', 'command']
  ),
  object(
    {
      type: literal('search'),
      command: string(),
      query: string(),
      path: workspaceEntryRef,
    },
    ['type', 'command']
  ),
  object(
    { type: literal('unknown'), command: string() },
    ['type', 'command']
  )
)
const fileChange = object(
  {
    path: workspaceEntryRef,
    changeKind: { enum: ['add', 'update', 'delete', 'move', 'unknown'] },
    movedFrom: workspaceEntryRef,
    diff: outputPreview,
  },
  ['path', 'changeKind']
)
const agentTool = object(
  {
    name: string(),
    displayName: string(),
    namespace: string(),
    serverRef: string(),
    pluginRef: string(),
  },
  ['name']
)
const toolOutputContent: CanonicalJsonSchema = union(
  object({ type: literal('text'), text: string() }, ['type', 'text']),
  object(
    { type: literal('image'), content: artifactContent },
    ['type', 'content']
  ),
  object(
    { type: literal('audio'), content: artifactContent },
    ['type', 'content']
  ),
  object(
    { type: literal('resource'), artifactRef: string(), name: string() },
    ['type', 'artifactRef']
  ),
  object({ type: literal('data'), value: jsonValue }, ['type', 'value'])
)
const toolOutput = object(
  {
    success: boolean(),
    content: array(toolOutputContent),
    error: agentError,
  },
  ['success', 'content']
)

export const AGENT_ITEM_SCHEMA: CanonicalJsonSchema = union(
  object(
    {
      ...itemBase,
      type: literal('userMessage'),
      clientMessageId: string(),
      content: array(AGENT_INPUT_PART_SCHEMA),
    },
    [...itemRequired, 'type', 'content']
  ),
  object(
    {
      ...itemBase,
      type: literal('hookPrompt'),
      fragments: array(
        object(
          { text: string(), hookRunId: string() },
          ['text', 'hookRunId']
        )
      ),
    },
    [...itemRequired, 'type', 'fragments']
  ),
  object(
    {
      ...itemBase,
      type: literal('agentMessage'),
      text: string(),
      phase: { enum: ['commentary', 'final', 'unknown'] },
      memoryCitations: array(
        object(
          { memoryRef: string(), label: string() },
          ['memoryRef']
        )
      ),
    },
    [...itemRequired, 'type', 'text']
  ),
  object(
    {
      ...itemBase,
      type: literal('plan'),
      text: string(),
      revision: integer(),
      explanation: string(),
      steps: array(
        object(
          {
            stepId: string(),
            text: string(),
            status: {
              enum: [
                'pending',
                'inProgress',
                'completed',
                'failed',
                'skipped',
              ],
            },
          },
          ['stepId', 'text', 'status']
        )
      ),
    },
    [...itemRequired, 'type', 'text', 'revision', 'steps']
  ),
  object(
    {
      ...itemBase,
      type: literal('reasoning'),
      summary: array(string()),
      content: array(string()),
    },
    [...itemRequired, 'type', 'summary', 'content']
  ),
  object(
    {
      ...itemBase,
      type: literal('commandExecution'),
      resultTextBytes: integer(),
      command: string(),
      cwd: workspaceEntryRef,
      processRef: string(),
      source: { enum: ['agent', 'user', 'hook', 'plugin', 'unknown'] },
      actions: array(commandAction),
      output: outputPreview,
      exitCode: integer(),
      durationMs: integer(),
    },
    [...itemRequired, 'type', 'command', 'source', 'actions']
  ),
  object(
    {
      ...itemBase,
      type: literal('fileChange'),
      changes: array(fileChange),
      aggregateDiff: outputPreview,
    },
    [...itemRequired, 'type', 'changes']
  ),
  object(
    {
      ...itemBase,
      type: literal('toolCall'),
      resultTextBytes: integer(),
      toolCallKind: { enum: ['mcp', 'dynamic', 'integration', 'unknown'] },
      tool: agentTool,
      context: object({
        connectorRef: string(),
        applicationName: string(),
        actionName: string(),
        resourceRef: string(),
      }),
      arguments: jsonValue,
      output: toolOutput,
      durationMs: integer(),
    },
    [...itemRequired, 'type', 'toolCallKind', 'tool']
  ),
  object(
    {
      ...itemBase,
      type: literal('collaboration'),
      action: { enum: ['spawn', 'send', 'resume', 'wait', 'close'] },
      senderThreadId: string(),
      receiverThreadIds: array(string()),
      prompt: string(),
      modelRef: string(),
      reasoningEffort: {
        enum: ['none', 'minimal', 'low', 'medium', 'high', 'xhigh'],
      },
      agents: array(
        object(
          {
            threadId: string(),
            status: {
              enum: [
                'pendingInit',
                'running',
                'interrupted',
                'completed',
                'errored',
                'shutdown',
                'notFound',
              ],
            },
          },
          ['threadId', 'status']
        )
      ),
    },
    [
      ...itemRequired,
      'type',
      'action',
      'senderThreadId',
      'receiverThreadIds',
      'agents',
    ]
  ),
  object(
    {
      ...itemBase,
      type: literal('subagentActivity'),
      activityKind: string(),
      agentThreadId: string(),
      graphPath: string(),
    },
    [...itemRequired, 'type', 'activityKind', 'agentThreadId']
  ),
  object(
    {
      ...itemBase,
      type: literal('webSearch'),
      query: string(),
      action: string(),
      results: array(
        object(
          { title: string(), url: string(), snippet: string() },
          ['url']
        )
      ),
    },
    [...itemRequired, 'type']
  ),
  object(
    { ...itemBase, type: literal('imageView'), content: artifactContent },
    [...itemRequired, 'type', 'content']
  ),
  object(
    {
      ...itemBase,
      type: literal('sleep'),
      durationMs: integer(),
      reason: string(),
    },
    [...itemRequired, 'type']
  ),
  object(
    {
      ...itemBase,
      type: literal('imageGeneration'),
      prompt: string(),
      outputs: array(artifactContent),
    },
    [...itemRequired, 'type', 'outputs']
  ),
  object(
    {
      ...itemBase,
      type: literal('reviewMode'),
      transition: { enum: ['entered', 'exited'] },
      review: string(),
    },
    [...itemRequired, 'type', 'transition', 'review']
  ),
  object(
    {
      ...itemBase,
      type: literal('contextCompaction'),
      summaryRef: string(),
      coveredItemIds: array(string()),
    },
    [...itemRequired, 'type']
  )
)

const tokenUsage = object(
  {
    totalTokens: integer(),
    inputTokens: integer(),
    cachedInputTokens: integer(),
    cacheWriteInputTokens: integer(),
    outputTokens: integer(),
    reasoningOutputTokens: integer(),
  },
  [
    'totalTokens',
    'inputTokens',
    'cachedInputTokens',
    'cacheWriteInputTokens',
    'outputTokens',
    'reasoningOutputTokens',
  ]
)
const usageReports = array(object(
  { scope: { enum: ['turn', 'modelCall'] }, tokens: tokenUsage, tools: array(string()) },
  ['scope', 'tokens']
))
export const AGENT_TURN_SCHEMA: CanonicalJsonSchema = object(
  {
    turnId: string(),
    threadId: string(),
    status: {
      enum: [
        'accepted',
        'queued',
        'inProgress',
        'completed',
        'interrupted',
        'failed',
        'cancelled',
      ],
    },
    itemsView: { enum: ['notLoaded', 'summary', 'full'] },
    items: array(AGENT_ITEM_SCHEMA),
    usageReports,
    error: agentError,
    startedAt: string(),
    completedAt: string(),
    durationMs: integer(),
    structuredOutput: object(
      {
        mode: {
          enum: ['native', 'validated'],
          description:
            '`native`: the harness enforced the schema itself (Codex outputSchema; requires a strict schema). `validated`: Noop injected a format instruction and parsed/validated the final agent message with AJV at turn end. Other harnesses always use `validated`; Codex also uses `validated` when the schema is not strict.',
        },
        ok: {
          type: 'boolean',
          description:
            'True when the final agent message parsed as JSON and, if a schema was provided, matched that schema.',
        },
        // Any JSON value (generated as `unknown`).
        value: {
          description:
            'The parsed JSON value when ok is true. Absent when ok is false.',
        },
        errors: {
          ...array(string()),
          description:
            'Human-readable parse or validation errors when ok is false. The runtime does not insert repair turns by itself; the caller (for example `noop exec --output-repair`) may send a follow-up turn.',
        },
      },
      ['mode', 'ok'],
      'Present only on turns started with outputSchema or outputJson. Reports whether the final agent message met that constraint. Absent on ordinary turns (Desktop clients that omit those options are unchanged).'
    ),
  },
  ['turnId', 'threadId', 'status', 'itemsView', 'items']
)
const runtimeTurn = object(
  {
    turnId: string(),
    status: {
      enum: [
        'accepted',
        'queued',
        'inProgress',
        'completed',
        'interrupted',
        'failed',
        'cancelled',
      ],
    },
    itemsView: { enum: ['notLoaded', 'summary', 'full'] },
    items: array(AGENT_ITEM_SCHEMA),
    usageReports,
    error: agentError,
    startedAt: string(),
    completedAt: string(),
    durationMs: integer(),
  },
  ['turnId', 'status', 'itemsView', 'items']
)
const threadStatus = object(
  {
    state: {
      enum: ['notLoaded', 'idle', 'active', 'systemError', 'closed'],
    },
    blockers: array({
      enum: ['approval', 'userInput', 'runtimeRecovery'],
    }),
    error: agentError,
  },
  ['state', 'blockers']
)
export const AGENT_THREAD_GOAL_SCHEMA = object(
  {
    objective: string(),
    status: {
      enum: [
        'active',
        'paused',
        'blocked',
        'usageLimited',
        'budgetLimited',
        'complete',
      ],
    },
    tokenBudget: integer(),
    tokensUsed: integer(),
    timeUsedMs: integer(),
    createdAt: string(),
    updatedAt: string(),
  },
  [
    'objective',
    'status',
    'tokensUsed',
    'timeUsedMs',
    'createdAt',
    'updatedAt',
  ]
)
const threadSettings = object(
  {
    modelRef: string(),
    serviceTierRef: string(),
    reasoningEffort: {
      enum: ['none', 'minimal', 'low', 'medium', 'high', 'xhigh'],
    },
    reasoningSummary: { enum: ['none', 'concise', 'detailed', 'auto'] },
    personalityRef: string(),
    collaborationModeRef: string(),
    approvalPolicyRef: string(),
    approvalReviewerRef: string(),
    sandboxPolicyRef: string(),
    permissionProfileRef: string(),
  },
  ['approvalPolicyRef', 'sandboxPolicyRef']
)
export const AGENT_THREAD_SCHEMA: CanonicalJsonSchema = object(
  {
    threadId: string(),
    projectId: string(),
    accountRef: string(),
    parentThreadId: string(),
    forkedFromThreadId: string(),
    title: string(),
    preview: string(),
    lifecycle: { enum: ['active', 'archived'] },
    status: threadStatus,
    modelRef: string(),
    reasoningEffort: {
      enum: ['none', 'minimal', 'low', 'medium', 'high', 'xhigh'],
    },
    goal: AGENT_THREAD_GOAL_SCHEMA,
    settings: threadSettings,
    createdAt: string(),
    updatedAt: string(),
    recencyAt: string(),
    capabilities: object(
      {
        acceptsDirectInput: boolean(),
        canFork: boolean(),
        canInterrupt: boolean(),
        canSteer: boolean(),
        canReview: boolean(),
      },
      ['acceptsDirectInput', 'canFork', 'canInterrupt', 'canReview']
    ),
    git: object({ commit: string(), branch: string() }),
    turns: object(
      {
        data: array(AGENT_TURN_SCHEMA),
        nextCursor: string(),
        backwardsCursor: string(),
      },
      ['data']
    ),
  },
  [
    'threadId',
    'projectId',
    'preview',
    'lifecycle',
    'status',
    'createdAt',
    'updatedAt',
    'recencyAt',
    'capabilities',
  ]
)

const approvalChoice = object(
  {
    choiceId: string(),
    label: string(),
    decision: { enum: ['allow', 'deny', 'cancel'] },
    scope: { enum: ['once', 'turn', 'session', 'policy'] },
    interruptsTurn: boolean(),
    amendment: object(
      {
        kind: {
          enum: ['commandPolicy', 'networkPolicy', 'permissionGrant'],
        },
        value: openObject,
      },
      ['kind', 'value']
    ),
  },
  ['choiceId', 'label', 'decision', 'scope', 'interruptsTurn']
)
const approvalAction: CanonicalJsonSchema = union(
  object(
    {
      type: literal('command'),
      command: string(),
      cwd: workspaceEntryRef,
      actions: array(commandAction),
    },
    ['type', 'command', 'actions']
  ),
  object(
    { type: literal('fileChange'), changes: array(fileChange) },
    ['type', 'changes']
  ),
  object(
    {
      type: literal('networkAccess'),
      host: string(),
      protocol: string(),
      port: integer(),
    },
    ['type', 'host']
  ),
  object(
    {
      type: literal('toolCall'),
      tool: agentTool,
      arguments: jsonValue,
    },
    ['type', 'tool']
  ),
  object(
    {
      type: literal('permissions'),
      requestedCapabilities: array(string()),
    },
    ['type', 'requestedCapabilities']
  )
)
const autoReview = object(
  {
    status: {
      enum: ['inProgress', 'approved', 'denied', 'timedOut', 'aborted'],
    },
    risk: { enum: ['low', 'medium', 'high', 'critical'] },
    rationale: string(),
  },
  ['status']
)
export const AGENT_APPROVAL_SCHEMA: CanonicalJsonSchema = object(
  {
    approvalId: string(),
    threadId: string(),
    turnId: string(),
    itemId: string(),
    status: { enum: ['pending', 'resolved', 'expired', 'cancelled'] },
    requestedAt: string(),
    resolvedAt: string(),
    reason: string(),
    action: approvalAction,
    choices: array(approvalChoice),
    resolution: object(
      { choiceId: string(), reason: string() },
      ['choiceId']
    ),
    autoReview,
    autoApprovedByRule: string(),
  },
  [
    'approvalId',
    'threadId',
    'turnId',
    'itemId',
    'status',
    'requestedAt',
    'action',
    'choices',
  ]
)
const userInputQuestion = object(
  {
    questionId: string(),
    header: string(),
    prompt: string(),
    secret: boolean(),
    allowOther: boolean(),
    minSelections: integer(),
    maxSelections: integer(),
    options: array(
      object(
        {
          optionId: string(),
          label: string(),
          description: string(),
        },
        ['optionId', 'label', 'description']
      )
    ),
  },
  [
    'questionId',
    'header',
    'prompt',
    'secret',
    'allowOther',
    'minSelections',
    'maxSelections',
  ]
)
export const AGENT_USER_INPUT_REQUEST_SCHEMA: CanonicalJsonSchema = object(
  {
    inputRequestId: string(),
    threadId: string(),
    turnId: string(),
    itemId: string(),
    status: { enum: ['pending', 'resolved', 'expired', 'cancelled'] },
    requestedAt: string(),
    resolvedAt: string(),
    autoResolutionMs: integer(),
    questions: array(userInputQuestion),
    answers: stringArrayRecord,
  },
  [
    'inputRequestId',
    'threadId',
    'turnId',
    'itemId',
    'status',
    'requestedAt',
    'questions',
  ]
)
export const AGENT_USAGE_SNAPSHOT_SCHEMA: CanonicalJsonSchema = object(
  {
    total: tokenUsage,
    last: tokenUsage,
    modelContextWindow: integer(),
    modelRef: string(),
  },
  ['total', 'last']
)
export const AGENT_WARNING_SCHEMA: CanonicalJsonSchema = object(
  {
    code: string(),
    message: string(),
    severity: { enum: ['info', 'warning', 'error'] },
    recoverable: boolean(),
    details: openObject,
  },
  ['code', 'message', 'severity', 'recoverable']
)
const itemDelta: CanonicalJsonSchema = union(
  object(
    { type: literal('messageText'), text: string() },
    ['type', 'text']
  ),
  object({ type: literal('planText'), text: string() }, ['type', 'text']),
  object(
    {
      type: literal('reasoningSummaryText'),
      text: string(),
      summaryIndex: integer(),
    },
    ['type', 'text']
  ),
  object(
    {
      type: literal('reasoningSummaryPartAdded'),
      summaryIndex: integer(),
    },
    ['type', 'summaryIndex']
  ),
  object(
    {
      type: literal('reasoningText'),
      text: string(),
      contentIndex: integer(),
    },
    ['type', 'text']
  ),
  object(
    { type: literal('commandOutput'), text: string() },
    ['type', 'text']
  ),
  object(
    { type: literal('terminalInteraction'), text: string() },
    ['type', 'text']
  ),
  object({ type: literal('fileOutput'), text: string() }, ['type', 'text']),
  object(
    { type: literal('filePatch'), changes: array(fileChange) },
    ['type', 'changes']
  ),
  object(
    { type: literal('toolProgress'), message: string() },
    ['type', 'message']
  )
)
const runtimeApprovalRequest = object(
  {
    requestRef: string(),
    itemId: string(),
    requestedAt: string(),
    reason: string(),
    action: approvalAction,
    choices: array(approvalChoice),
    autoReview,
    commandPrefixProposal: array(string()),
    suppressCommandRule: boolean(),
  },
  ['requestRef', 'itemId', 'requestedAt', 'action', 'choices']
)
const runtimeUserInputRequest = object(
  {
    requestRef: string(),
    itemId: string(),
    requestedAt: string(),
    autoResolutionMs: integer(),
    questions: array(userInputQuestion),
  },
  ['requestRef', 'itemId', 'requestedAt', 'questions']
)
export const CANONICAL_RUNTIME_AGENT_EVENT_PAYLOAD_SCHEMA: CanonicalJsonSchema = union(
  object({ type: literal('thread.started') }, ['type']),
  object(
    { type: literal('thread.statusChanged'), status: threadStatus },
    ['type', 'status']
  ),
  object(
    {
      type: literal('thread.metadataChanged'),
      accountRef: string(),
      title: string(),
      git: object({ commit: string(), branch: string() }),
      goal: union(AGENT_THREAD_GOAL_SCHEMA, { type: 'null' }),
      reasoningEffort: {
        enum: ['none', 'minimal', 'low', 'medium', 'high', 'xhigh'],
      },
    },
    ['type']
  ),
  object(
    { type: literal('thread.closed'), reason: string() },
    ['type']
  ),
  object(
    { type: literal('turn.started'), turn: runtimeTurn },
    ['type', 'turn']
  ),
  object(
    { type: literal('turn.completed'), turn: runtimeTurn },
    ['type', 'turn']
  ),
  object(
    { type: literal('turn.diffUpdated'), diff: outputPreview },
    ['type']
  ),
  object(
    { type: literal('turn.planUpdated'), plan: AGENT_ITEM_SCHEMA },
    ['type', 'plan']
  ),
  object(
    { type: literal('item.started'), item: AGENT_ITEM_SCHEMA },
    ['type', 'item']
  ),
  object(
    { type: literal('item.updated'), item: AGENT_ITEM_SCHEMA },
    ['type', 'item']
  ),
  object(
    { type: literal('item.completed'), item: AGENT_ITEM_SCHEMA },
    ['type', 'item']
  ),
  object(
    {
      type: literal('item.delta'),
      itemId: string(),
      delta: itemDelta,
    },
    ['type', 'itemId', 'delta']
  ),
  object(
    {
      type: literal('approval.requested'),
      request: runtimeApprovalRequest,
    },
    ['type', 'request']
  ),
  object(
    {
      type: literal('approval.resolved'),
      requestRef: string(),
      nativeResolution: {
        enum: ['accepted', 'declined', 'cancelled', 'expired'],
      },
    },
    ['type', 'requestRef', 'nativeResolution']
  ),
  object(
    {
      type: literal('userInput.requested'),
      request: runtimeUserInputRequest,
    },
    ['type', 'request']
  ),
  object(
    { type: literal('userInput.resolved'), requestRef: string() },
    ['type', 'requestRef']
  ),
  object(
    { type: literal('usage.updated'), usage: AGENT_USAGE_SNAPSHOT_SCHEMA },
    ['type', 'usage']
  ),
  object(
    {
      type: literal('model.rerouted'),
      fromModelRef: string(),
      toModelRef: string(),
      reason: string(),
    },
    ['type', 'toModelRef']
  ),
  object(
    {
      type: literal('model.verificationUpdated'),
      status: { enum: ['pending', 'verified', 'failed'] },
      message: string(),
    },
    ['type', 'status']
  ),
  object(
    {
      type: literal('hook.started'),
      hookRunId: string(),
      name: string(),
    },
    ['type', 'hookRunId']
  ),
  object(
    {
      type: literal('hook.completed'),
      hookRunId: string(),
      status: { enum: ['completed', 'failed', 'cancelled'] },
      error: agentError,
    },
    ['type', 'hookRunId', 'status']
  ),
  object(
    { type: literal('warning.raised'), warning: AGENT_WARNING_SCHEMA },
    ['type', 'warning']
  ),
  object(
    {
      type: literal('compatibility.raised'),
      nativeType: string(),
      required: boolean(),
      warning: AGENT_WARNING_SCHEMA,
    },
    ['type', 'required', 'warning']
  )
)
export const CANONICAL_RUNTIME_AGENT_EVENT_SCHEMA: CanonicalJsonSchema = object(
  {
    schemaVersion: string(),
    source: object(
      {
        driverId: string(),
        driverGeneration: integer(),
        nativeSchemaVersion: string(),
      },
      ['driverId', 'driverGeneration', 'nativeSchemaVersion']
    ),
    sessionId: string(),
    turnId: string(),
    event: CANONICAL_RUNTIME_AGENT_EVENT_PAYLOAD_SCHEMA,
  },
  ['schemaVersion', 'source', 'sessionId', 'event']
)
const agentProtocolEventPayload: CanonicalJsonSchema = union(
  object(
    { type: literal('thread.changed'), thread: AGENT_THREAD_SCHEMA },
    ['type', 'thread']
  ),
  object(
    { type: literal('thread.deleted'), threadId: string() },
    ['type', 'threadId']
  ),
  object(
    { type: literal('turn.changed'), turn: AGENT_TURN_SCHEMA },
    ['type', 'turn']
  ),
  object(
    { type: literal('item.changed'), item: AGENT_ITEM_SCHEMA },
    ['type', 'item']
  ),
  object(
    { type: literal('approval.changed'), approval: AGENT_APPROVAL_SCHEMA },
    ['type', 'approval']
  ),
  object(
    {
      type: literal('userInput.changed'),
      request: AGENT_USER_INPUT_REQUEST_SCHEMA,
    },
    ['type', 'request']
  ),
  object(
    { type: literal('usage.updated'), usage: AGENT_USAGE_SNAPSHOT_SCHEMA },
    ['type', 'usage']
  ),
  object(
    { type: literal('warning.raised'), warning: AGENT_WARNING_SCHEMA },
    ['type', 'warning']
  )
)
export const AGENT_PROTOCOL_EVENT_SCHEMA: CanonicalJsonSchema = object(
  {
    schemaVersion: string(),
    eventId: string(),
    cursor: string(),
    occurredAt: string(),
    threadId: string(),
    turnId: string(),
    itemId: string(),
    event: agentProtocolEventPayload,
  },
  [
    'schemaVersion',
    'eventId',
    'cursor',
    'occurredAt',
    'threadId',
    'event',
  ]
)
