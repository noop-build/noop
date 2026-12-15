import {
  AGENT_PROTOCOL_ERROR_REASONS,
  agentProtocolError,
  type AgentProtocolErrorCode,
  type AgentProtocolErrorShape,
} from './error.js'
import { METHOD_REGISTRY } from './method-registry-data.js'

export const AGENT_PROTOCOL_JSONRPC_VERSION = '2.0'

export type RequestId = string | number
export type ResponseId = RequestId | null

export type AgentProtocolRequest = {
  jsonrpc: typeof AGENT_PROTOCOL_JSONRPC_VERSION
  id: RequestId
  method: string
  params?: unknown
}

export type AgentProtocolResponse =
  | {
      jsonrpc: typeof AGENT_PROTOCOL_JSONRPC_VERSION
      id: RequestId
      result: unknown
      error?: never
    }
  | {
      jsonrpc: typeof AGENT_PROTOCOL_JSONRPC_VERSION
      id: ResponseId
      result?: never
      error: AgentProtocolErrorShape
    }

export type AgentProtocolNotification = {
  jsonrpc: typeof AGENT_PROTOCOL_JSONRPC_VERSION
  method: string
  params?: unknown
}

export type AgentProtocolEnvelope =
  | AgentProtocolRequest
  | AgentProtocolNotification
  | AgentProtocolResponse

export type AgentProtocolEnvelopeKind = 'request' | 'notification' | 'response'

export type AgentProtocolEnvelopeValidationResult =
  | {
      ok: true
      kind: AgentProtocolEnvelopeKind
      id?: ResponseId
      envelope: AgentProtocolEnvelope
    }
  | { ok: false; error: AgentProtocolErrorShape; issues: string[] }

export type AgentProtocolBatchValidationResult =
  | {
      ok: true
      items: AgentProtocolBatchItem[]
    }
  | {
      ok: false
      index?: number
      error: AgentProtocolErrorShape
      issues: string[]
    }

export type AgentProtocolBatchItem = {
  index: number
  kind: AgentProtocolEnvelopeKind
  id?: ResponseId
  envelope: AgentProtocolEnvelope
}

export type ShutdownReason = string

export type AgentProtocolConnection = {
  readonly connectionId: string
  send(message: AgentProtocolResponse | AgentProtocolNotification): Promise<void>
  close(reason: ShutdownReason): Promise<void>
}

export type AgentProtocolTransport = {
  connect(connection: AgentProtocolConnection): Promise<void>
  close(reason: ShutdownReason): Promise<void>
}

export type AgentProtocolServer = {
  connect(connection: AgentProtocolConnection): Promise<void>
  close(reason: ShutdownReason): Promise<void>
}

export const DEFAULT_AGENT_PROTOCOL_BATCH_LIMITS = {
  maxBatchItems: 128,
} as const

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function isAgentProtocolRequest(
  value: unknown
): value is AgentProtocolRequest {
  if (!isRecord(value)) return false
  if (value.jsonrpc !== AGENT_PROTOCOL_JSONRPC_VERSION) return false
  return (
    isRequestId(value.id) &&
    typeof value.method === 'string' &&
    (!('params' in value) || isRecord(value.params))
  )
}

export function isAgentProtocolNotification(
  value: unknown
): value is AgentProtocolNotification {
  if (!isRecord(value)) return false
  if (value.jsonrpc !== AGENT_PROTOCOL_JSONRPC_VERSION || 'id' in value) {
    return false
  }
  return (
    typeof value.method === 'string' &&
    (!('params' in value) || isRecord(value.params))
  )
}

export function validateAgentProtocolEnvelope(
  envelope: unknown
): AgentProtocolEnvelopeValidationResult {
  if (!isJsonCompatible(envelope)) {
    return validationFailure(
      'invalid_request',
      'Agent Protocol envelope must be JSON-compatible.'
    )
  }
  if (!isRecord(envelope)) {
    return validationFailure('invalid_request', 'Envelope must be an object.')
  }
  if (envelope.jsonrpc !== AGENT_PROTOCOL_JSONRPC_VERSION) {
    return validationFailure(
      'invalid_request',
      'Envelope jsonrpc must equal "2.0".'
    )
  }
  if ('method' in envelope) return validateRequestOrNotification(envelope)
  return validateResponse(envelope)
}

export function validateAgentProtocolBatch(
  batch: unknown,
  limits = DEFAULT_AGENT_PROTOCOL_BATCH_LIMITS
): AgentProtocolBatchValidationResult {
  if (!Array.isArray(batch)) {
    return {
      ok: false,
      ...agentValidationFailure(
        'invalid_request',
        'JSON-RPC Batch must be an array.'
      ),
    }
  }
  if (batch.length === 0) {
    return {
      ok: false,
      ...agentValidationFailure(
        'invalid_request',
        'JSON-RPC Batch must contain at least one item.'
      ),
    }
  }
  if (batch.length > limits.maxBatchItems) {
    return {
      ok: false,
      ...agentValidationFailure(
        'invalid_request',
        `JSON-RPC Batch contains more than ${limits.maxBatchItems} items.`
      ),
    }
  }
  const items: AgentProtocolBatchItem[] = []
  for (const [index, item] of batch.entries()) {
    const validation = validateAgentProtocolEnvelope(item)
    if (!validation.ok) {
      return { ok: false, index, error: validation.error, issues: validation.issues }
    }
    items.push({
      index,
      kind: validation.kind,
      ...(validation.id === undefined ? {} : { id: validation.id }),
      envelope: validation.envelope,
    })
  }
  return { ok: true, items }
}

function validateRequestOrNotification(
  envelope: Record<string, unknown>
): AgentProtocolEnvelopeValidationResult {
  const hasId = 'id' in envelope
  const allowed = new Set(
    hasId ? ['jsonrpc', 'id', 'method', 'params'] : ['jsonrpc', 'method', 'params']
  )
  const unknown = Object.keys(envelope).filter((key) => !allowed.has(key))
  if (unknown.length > 0) {
    return validationFailure('invalid_request', `Unknown envelope field ${unknown[0]}.`)
  }
  if (typeof envelope.method !== 'string') {
    return validationFailure('invalid_request', 'Envelope method must be a string.')
  }
  const method = findProtocolMethod(envelope.method)
  if (!method) {
    return validationFailure(
      'method_not_found',
      `Unknown Agent Protocol method ${envelope.method}.`
    )
  }
  const expectedSuffix = hasId ? '_request' : '_notification'
  if (!method.direction.endsWith(expectedSuffix)) {
    return validationFailure(
      'invalid_request',
      `Agent Protocol method ${method.method} is not a ${hasId ? 'request' : 'notification'}.`
    )
  }
  if (hasId && !isRequestId(envelope.id)) {
    return validationFailure(
      'invalid_request',
      'Request envelope id must be a non-null string or integer.'
    )
  }
  if ('params' in envelope && !isRecord(envelope.params)) {
    return validationFailure('invalid_request', 'Envelope params must be an object.')
  }
  return {
    ok: true,
    kind: hasId ? 'request' : 'notification',
    ...(hasId ? { id: envelope.id as RequestId } : {}),
    envelope: envelope as AgentProtocolRequest | AgentProtocolNotification,
  }
}

function validateResponse(
  envelope: Record<string, unknown>
): AgentProtocolEnvelopeValidationResult {
  const allowed = new Set(['jsonrpc', 'id', 'result', 'error'])
  const unknown = Object.keys(envelope).filter((key) => !allowed.has(key))
  if (unknown.length > 0) {
    return validationFailure('invalid_request', `Unknown response field ${unknown[0]}.`)
  }
  if (!isResponseId(envelope.id)) {
    return validationFailure(
      'invalid_request',
      'Response id must be a string, integer, or null.'
    )
  }
  const hasResult = 'result' in envelope
  const hasError = 'error' in envelope
  if (hasResult === hasError) {
    return validationFailure(
      'invalid_request',
      'Response must contain exactly one of result or error.'
    )
  }
  if (hasResult && !isRequestId(envelope.id)) {
    return validationFailure(
      'invalid_request',
      'Successful response id must be a non-null string or integer.'
    )
  }
  if (hasError) {
    const errorValidation = validateErrorShape(envelope.error)
    if (!errorValidation.ok) return errorValidation
  } else if (!isJsonCompatible(envelope.result)) {
    return validationFailure(
      'invalid_request',
      'Response result must be JSON-compatible.'
    )
  }
  return {
    ok: true,
    kind: 'response',
    id: envelope.id,
    envelope: envelope as AgentProtocolResponse,
  }
}

function validateErrorShape(error: unknown): AgentProtocolEnvelopeValidationResult {
  if (!isRecord(error)) {
    return validationFailure('invalid_request', 'Response error must be an object.')
  }
  const allowed = new Set(['code', 'message', 'data'])
  const unknown = Object.keys(error).filter((key) => !allowed.has(key))
  if (unknown.length > 0) {
    return validationFailure(
      'invalid_request',
      `Unknown response error field ${unknown[0]}.`
    )
  }
  if (!Number.isInteger(error.code)) {
    return validationFailure(
      'invalid_request',
      'Agent Protocol error code must be an integer.'
    )
  }
  if (typeof error.message !== 'string') {
    return validationFailure(
      'invalid_request',
      'Agent Protocol error message must be a string.'
    )
  }
  if (!isRecord(error.data)) {
    return validationFailure(
      'invalid_request',
      'Agent Protocol error data must be an object.'
    )
  }
  const dataKeys = Object.keys(error.data)
  if (dataKeys.some((key) => key !== 'reason')) {
    return validationFailure(
      'invalid_request',
      `Unknown response error data field ${dataKeys.find((key) => key !== 'reason')}.`
    )
  }
  const reason = error.data.reason
  if (
    typeof reason !== 'string' ||
    !(reason in AGENT_PROTOCOL_ERROR_REASONS) ||
    AGENT_PROTOCOL_ERROR_REASONS[reason as AgentProtocolErrorCode].code !== error.code
  ) {
    return validationFailure(
      'invalid_request',
      'Agent Protocol error data.reason must match the integer code.'
    )
  }
  return {
    ok: true,
    kind: 'response',
    id: 0,
    envelope: {
      jsonrpc: AGENT_PROTOCOL_JSONRPC_VERSION,
      id: 0,
      error: error as AgentProtocolErrorShape,
    },
  }
}

function validationFailure(
  reason: AgentProtocolErrorCode,
  message: string
): AgentProtocolEnvelopeValidationResult {
  return { ok: false, ...agentValidationFailure(reason, message) }
}

function agentValidationFailure(reason: AgentProtocolErrorCode, message: string) {
  return { error: agentProtocolError(reason, message), issues: [message] }
}

function isRequestId(value: unknown): value is RequestId {
  return typeof value === 'string' || Number.isInteger(value)
}

function isResponseId(value: unknown): value is ResponseId {
  return value === null || isRequestId(value)
}

function findProtocolMethod(method: string) {
  return METHOD_REGISTRY.find((entry) => entry.method === method) ?? null
}

function isJsonCompatible(value: unknown): boolean {
  if (value === null) return true
  if (typeof value === 'string' || typeof value === 'boolean') return true
  if (typeof value === 'number') return Number.isFinite(value)
  if (Array.isArray(value)) return value.every(isJsonCompatible)
  if (isRecord(value)) return Object.values(value).every(isJsonCompatible)
  return false
}
