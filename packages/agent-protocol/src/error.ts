export type AgentProtocolErrorCode =
  | 'parse_error'
  | 'already_initialized'
  | 'invalid_request'
  | 'invalid_params'
  | 'internal_error'
  | 'message_too_large'
  | 'nesting_too_deep'
  | 'method_not_found'
  | 'not_initialized'
  | 'connection_closed'
  | 'queue_overloaded'
  | 'runtime_unavailable'
  | 'unsupported_protocol_version'
  | 'duplicate_conflict'
  | 'unauthorized'
  | 'forbidden'
  | 'resource_not_found'
  | 'invalid_state'
  | 'cursor_unavailable'

export const AGENT_PROTOCOL_ERROR_REASONS = {
  parse_error: { code: -32700, reason: 'parse_error' },
  invalid_request: { code: -32600, reason: 'invalid_request' },
  method_not_found: { code: -32601, reason: 'method_not_found' },
  invalid_params: { code: -32602, reason: 'invalid_params' },
  internal_error: { code: -32603, reason: 'internal_error' },
  already_initialized: { code: -32001, reason: 'already_initialized' },
  not_initialized: { code: -32002, reason: 'not_initialized' },
  connection_closed: { code: -32003, reason: 'connection_closed' },
  queue_overloaded: { code: -32004, reason: 'queue_overloaded' },
  message_too_large: { code: -32005, reason: 'message_too_large' },
  nesting_too_deep: { code: -32007, reason: 'nesting_too_deep' },
  unsupported_protocol_version: {
    code: -32008,
    reason: 'unsupported_protocol_version',
  },
  runtime_unavailable: { code: -32009, reason: 'runtime_unavailable' },
  duplicate_conflict: { code: -32010, reason: 'duplicate_conflict' },
  unauthorized: { code: -32011, reason: 'unauthorized' },
  forbidden: { code: -32012, reason: 'forbidden' },
  resource_not_found: { code: -32013, reason: 'resource_not_found' },
  invalid_state: { code: -32014, reason: 'invalid_state' },
  cursor_unavailable: { code: -32015, reason: 'cursor_unavailable' },
} as const

export type AgentProtocolErrorShape = {
  code: number
  message: string
  data: {
    reason: AgentProtocolErrorCode
  }
}

export class AgentProtocolError extends Error {
  readonly code: AgentProtocolErrorCode

  constructor(code: AgentProtocolErrorCode, message: string) {
    super(`${code}: ${message}`)
    this.name = 'AgentProtocolError'
    this.code = code
  }
}

export type AgentProtocolFailure = {
  ok: false
  error: AgentProtocolErrorShape
}

export function protocolFailure(
  code: AgentProtocolErrorCode,
  message: string
): AgentProtocolFailure {
  return {
    ok: false,
    error: agentProtocolError(code, message),
  }
}

export function agentProtocolError(
  reason: AgentProtocolErrorCode,
  message: string
): AgentProtocolErrorShape {
  return {
    code: AGENT_PROTOCOL_ERROR_REASONS[reason].code,
    message,
    data: { reason },
  }
}
