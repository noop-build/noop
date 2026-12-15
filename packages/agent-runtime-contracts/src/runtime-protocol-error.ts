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

export type RuntimeProtocolErrorShape = {
  code: number
  message: string
  data: {
    reason: RuntimeProtocolErrorReason
    expectedSequence?: number
    retryAfterMs?: number
    supportedProtocolVersions?: string[]
  }
}

export class RuntimeProtocolError extends Error {
  readonly code: number
  readonly data: RuntimeProtocolErrorShape['data']

  constructor(
    reason: RuntimeProtocolErrorReason,
    message: string,
    data: Omit<RuntimeProtocolErrorShape['data'], 'reason'> = {}
  ) {
    super(message)
    this.name = 'RuntimeProtocolError'
    const shape = runtimeProtocolError(reason, message, data)
    this.code = shape.code
    this.data = shape.data
  }

  toJSON(): RuntimeProtocolErrorShape {
    return {
      code: this.code,
      message: this.message,
      data: this.data,
    }
  }
}

export function runtimeProtocolError(
  reason: RuntimeProtocolErrorReason,
  message: string,
  data: Omit<RuntimeProtocolErrorShape['data'], 'reason'> = {}
): RuntimeProtocolErrorShape {
  const entry = RUNTIME_PROTOCOL_ERROR_REASONS[reason]
  return {
    code: entry.code,
    message,
    data: { reason, ...data },
  }
}
