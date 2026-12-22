export const AGENT_INPUT_SCHEMA_VERSION = '1' as const
export const AGENT_INPUT_PART_KINDS = [
  'text',
  'image',
  'audio',
  'file',
  'skill',
  'mention',
  'context',
] as const

export type CapabilityRef = string
export type ArtifactRef = string
export type ContextRef = string
export type ModelRef = string
export type AgentInputPartKind = (typeof AGENT_INPUT_PART_KINDS)[number]

export type AgentClientCapabilities = {
  methods: string[]
  eventSchemaVersions: string[]
  inputPartKinds: AgentInputPartKind[]
  notificationMethods: string[] | null
  experimentalCapabilities: string[]
}

export type ArtifactContent = {
  artifactRef: ArtifactRef
  mediaType: string
  name?: string
  byteLength?: number
}

export type AgentTextElement = {
  start: number
  end: number
  kind: 'mention' | 'link' | 'code' | 'custom'
  ref?: string
}

export type AgentInputPart =
  | { type: 'text'; text: string; elements?: AgentTextElement[] }
  | {
      type: 'image'
      content: ArtifactContent
      detail?: 'low' | 'high' | 'auto'
    }
  | { type: 'audio'; content: ArtifactContent }
  | { type: 'file'; content: ArtifactContent }
  | { type: 'skill'; skillRef: CapabilityRef; name: string }
  | { type: 'mention'; contextRef: ContextRef; label: string }
  | {
      type: 'context'
      contextRef: ContextRef
      label?: string
      trust: 'untrusted' | 'application'
    }

export type AgentTurnInput = {
  schemaVersion: typeof AGENT_INPUT_SCHEMA_VERSION
  parts: AgentInputPart[]
}

/** A skill token must stand alone. Only the unified skill catalog resolves its slug. */
export function skillTokens(text: string) {
  return text.matchAll(/(?<!\S)\$([\w.-]+)(?=\s|$)/g)
}

/** Invoke the selected skill through the harness's usual file tools. */
export function skillPromptInstruction(part: Extract<AgentInputPart, { type: 'skill' }>): string {
  return `Use the selected $${part.name} skill for this request. Read and follow ${JSON.stringify(part.skillRef)}. Resolve any relative references from the skill file's directory.`
}

export function agentInputPartPromptText(part: AgentInputPart): string | undefined {
  if (part.type === 'text') return part.text
  if (part.type === 'skill') return `\n\n${skillPromptInstruction(part)}`
  return undefined
}

export type TurnExecutionOptions = {
  modelRef?: ModelRef
  serviceTierRef?: string
  reasoningEffort?: 'none' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh'
  reasoningSummary?: 'none' | 'concise' | 'detailed' | 'auto'
  personalityRef?: string
  outputSchema?: Record<string, unknown>
  /** JSON-only final message (json_object). Implied when `outputSchema` is set. */
  outputJson?: boolean
  collaborationModeRef?: string
  environmentRefs?: string[]
  workspaceRef?: string
}

export type CanonicalJsonSchema = {
  /** Documentation only; ignored by validation and type generation. */
  description?: string
  type?: 'object' | 'array' | 'string' | 'integer' | 'number' | 'boolean' | 'null'
  properties?: Record<string, CanonicalJsonSchema>
  required?: readonly string[]
  additionalProperties?: boolean | CanonicalJsonSchema
  items?: CanonicalJsonSchema
  minItems?: number
  maxItems?: number
  minLength?: number
  pattern?: string
  enum?: readonly (string | number | boolean | null)[]
  const?: string | number | boolean | null
  anyOf?: readonly CanonicalJsonSchema[]
}

const string = (): CanonicalJsonSchema => ({ type: 'string' })
const integer = (): CanonicalJsonSchema => ({ type: 'integer' })
const literal = (value: string): CanonicalJsonSchema => ({ const: value })
const array = (items: CanonicalJsonSchema): CanonicalJsonSchema => ({
  type: 'array',
  items,
})
const object = (
  properties: Record<string, CanonicalJsonSchema>,
  required: readonly string[] = []
): CanonicalJsonSchema => ({
  type: 'object',
  additionalProperties: false,
  properties,
  required,
})

const artifactContent = object(
  {
    artifactRef: string(),
    mediaType: string(),
    name: string(),
    byteLength: integer(),
  },
  ['artifactRef', 'mediaType']
)

const agentTextElement = object(
  {
    start: integer(),
    end: integer(),
    kind: { enum: ['mention', 'link', 'code', 'custom'] },
    ref: string(),
  },
  ['start', 'end', 'kind']
)

export const AGENT_INPUT_PART_SCHEMA: CanonicalJsonSchema = {
  anyOf: [
    object(
      {
        type: literal('text'),
        text: string(),
        elements: array(agentTextElement),
      },
      ['type', 'text']
    ),
    object(
      {
        type: literal('image'),
        content: artifactContent,
        detail: { enum: ['low', 'high', 'auto'] },
      },
      ['type', 'content']
    ),
    object(
      {
        type: literal('audio'),
        content: artifactContent,
      },
      ['type', 'content']
    ),
    object(
      {
        type: literal('file'),
        content: artifactContent,
      },
      ['type', 'content']
    ),
    object(
      {
        type: literal('skill'),
        skillRef: string(),
        name: string(),
      },
      ['type', 'skillRef', 'name']
    ),
    object(
      {
        type: literal('mention'),
        contextRef: string(),
        label: string(),
      },
      ['type', 'contextRef', 'label']
    ),
    object(
      {
        type: literal('context'),
        contextRef: string(),
        label: string(),
        trust: { enum: ['untrusted', 'application'] },
      },
      ['type', 'contextRef', 'trust']
    ),
  ],
}

export const AGENT_TURN_INPUT_SCHEMA = object(
  {
    schemaVersion: literal(AGENT_INPUT_SCHEMA_VERSION),
    parts: array(AGENT_INPUT_PART_SCHEMA),
  },
  ['schemaVersion', 'parts']
)

export const AGENT_CLIENT_CAPABILITIES_SCHEMA = object(
  {
    methods: array(string()),
    eventSchemaVersions: array(string()),
    inputPartKinds: array({ enum: AGENT_INPUT_PART_KINDS }),
    notificationMethods: {
      anyOf: [array(string()), { type: 'null' }],
    },
    experimentalCapabilities: array(string()),
  },
  [
    'methods',
    'eventSchemaVersions',
    'inputPartKinds',
    'notificationMethods',
    'experimentalCapabilities',
  ]
)

export const AGENT_PROTOCOL_LIMITS_SCHEMA = object(
  {
    maxFrameBytes: integer(),
    maxNestingDepth: integer(),
    maxBatchItems: integer(),
    maxInFlightRequests: integer(),
  },
  [
    'maxFrameBytes',
    'maxNestingDepth',
    'maxBatchItems',
    'maxInFlightRequests',
  ]
)

export const TURN_EXECUTION_OPTIONS_SCHEMA = object({
  modelRef: {
    type: 'string',
    description:
      'Model ref for this turn, in the harness model-ref format (for example `codex/openai/<model>`). Omit to keep the current model.',
  },
  serviceTierRef: {
    type: 'string',
    description:
      'Service tier for harnesses that support one (passed to Codex as serviceTier). Omit for the default tier.',
  },
  reasoningEffort: {
    enum: ['none', 'minimal', 'low', 'medium', 'high', 'xhigh'],
    description:
      'Reasoning effort for this turn, for harnesses and models that support it.',
  },
  reasoningSummary: {
    enum: ['none', 'concise', 'detailed', 'auto'],
    description:
      'Reasoning summary detail for harnesses that support it. Codex defaults to `none`.',
  },
  personalityRef: {
    type: 'string',
    description: 'Personality ref for harnesses that support personalities (passed to Codex as personality).',
  },
  outputSchema: {
    type: 'object',
    additionalProperties: true,
    description:
      "JSON Schema the agent's final message must satisfy (OpenAI-compatible response_format: json_schema). When set, outputJson is implied. Enforcement is `native` when the harness constrains decoding itself (today only Codex, and only when the schema is strict: additionalProperties: false and every property listed in required); otherwise `validated`: Noop appends a <noop-output-format> instruction and validates the final agent message with AJV when the turn ends. The result is reported on the completed turn's structuredOutput. Omit this and outputJson for ordinary Desktop chat; behavior is unchanged.",
  },
  outputJson: {
    type: 'boolean',
    description:
      'When true, the final agent message must be a single JSON value with no schema (OpenAI-compatible json_object). Implied true when outputSchema is set. Same native vs validated enforcement as outputSchema; the result is reported on the completed turn\'s structuredOutput. Omit for ordinary Desktop chat.',
  },
  collaborationModeRef: {
    type: 'string',
    description:
      'Collaboration mode ref for this turn, for example `plan`. Accepted values depend on the harness.',
  },
  environmentRefs: {
    ...array(string()),
    description: 'Execution environment refs for this turn. Not every harness supports them; Codex rejects a non-empty list.',
  },
  workspaceRef: {
    type: 'string',
    description: 'Workspace ref whose directory this turn runs in. Omit to keep the current workspace.',
  },
})
