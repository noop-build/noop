export const SERVER_CAPABILITIES = {
  approvals: true,
  events: true,
  reviews: true,
  threads: true,
  turns: true,
  userInput: true,
} as const

export const SERVER_EVENT_SCHEMA_VERSIONS = ['1'] as const

export const SERVER_INPUT_PART_KINDS = [
  'text',
  'image',
  'audio',
  'file',
  'skill',
  'mention',
  'context',
] as const

export const SERVER_LIMITS = {
  maxFrameBytes: 1024 * 1024,
  maxNestingDepth: 64,
  maxBatchItems: 128,
  maxInFlightRequests: 32,
} as const
