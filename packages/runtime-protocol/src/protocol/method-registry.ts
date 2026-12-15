import crypto from 'node:crypto'
import {
  DEFAULT_RUNTIME_PROTOCOL_LIMITS,
  RUNTIME_METHOD_REGISTRY,
  RUNTIME_PROTOCOL_ERROR_REASONS,
  RUNTIME_PROTOCOL_RELEASE,
  RUNTIME_PROTOCOL_VERSION,
  type JsonSchema,
  type RuntimeProtocolErrorReason,
  type RuntimeProtocolMethodDirection,
  type RuntimeProtocolPeer,
} from './method-registry-data.js'

export {
  DEFAULT_RUNTIME_PROTOCOL_LIMITS,
  RUNTIME_METHOD_REGISTRY,
  RUNTIME_PROTOCOL_ERROR_REASONS,
  RUNTIME_PROTOCOL_RELEASE,
  RUNTIME_PROTOCOL_VERSION,
}
export type {
  RuntimeProtocolErrorReason,
  RuntimeProtocolMethodDirection,
  RuntimeProtocolMethodEntry,
  RuntimeProtocolPeer,
} from './method-registry-data.js'

export type RuntimeProtocolMethod =
  (typeof RUNTIME_METHOD_REGISTRY)[number]['method']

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

export type RuntimeProtocolValidationResult =
  | { ok: true }
  | { ok: false; error: RuntimeProtocolErrorShape; issues: string[] }

export type RuntimeProtocolEnvelopeKind = 'request' | 'notification' | 'response'

export type RuntimeProtocolBatchItem = {
  index: number
  kind: RuntimeProtocolEnvelopeKind
  id?: string | number | null
  envelope: Record<string, unknown>
}

export type RuntimeProtocolBatchValidationResult =
  | { ok: true; items: RuntimeProtocolBatchItem[] }
  | {
      ok: false
      index?: number
      error: RuntimeProtocolErrorShape
      issues: string[]
    }

export type RuntimeEnvelopeValidationOptions = {
  expectedSender?: RuntimeProtocolPeer
  maxJsonNestingDepth?: number
}

export const RUNTIME_PROTOCOL_METHOD_METADATA = {
  protocolVersion: RUNTIME_PROTOCOL_VERSION,
  protocolRelease: RUNTIME_PROTOCOL_RELEASE,
  protocolDigest: runtimeProtocolDigest(),
  limits: DEFAULT_RUNTIME_PROTOCOL_LIMITS,
  methods: RUNTIME_METHOD_REGISTRY.map((entry) => ({
    method: entry.method,
    direction: entry.direction,
    paramsType: entry.paramsType,
    resultType: entry.resultType,
    requiresInitialize: entry.requiresInitialize,
    experimental: entry.experimental,
  })),
}

export const RUNTIME_PROTOCOL_DIGEST =
  RUNTIME_PROTOCOL_METHOD_METADATA.protocolDigest

export function findRuntimeProtocolMethod(method: string) {
  return RUNTIME_METHOD_REGISTRY.find((entry) => entry.method === method) ?? null
}

export function validateRuntimeProtocolMethodParams(
  method: string,
  params: unknown
): RuntimeProtocolValidationResult {
  const entry = findRuntimeProtocolMethod(method)
  if (!entry) {
    return validationFailure(
      'method_not_found',
      `Unknown Runtime Protocol method ${method}.`
    )
  }
  if (!isJsonCompatible(params)) {
    return validationFailure(
      'invalid_params',
      `Runtime Protocol params for ${method} must be JSON-compatible.`
    )
  }
  const validation = validateSchema(entry.paramsSchema, params, 'params')
  if (!validation.ok) return validation
  if (
    method === 'command/dispatch' &&
    isRecord(params) &&
    isRecord(params.command) &&
    params.requiredCapability !== params.command.kind
  ) {
    return validationFailure(
      'invalid_params',
      'params.requiredCapability must match params.command.kind.'
    )
  }
  return { ok: true }
}

export function validateRuntimeProtocolMethodResult(
  method: string,
  result: unknown
): RuntimeProtocolValidationResult {
  const entry = findRuntimeProtocolMethod(method)
  if (!entry) {
    return validationFailure(
      'method_not_found',
      `Unknown Runtime Protocol method ${method}.`
    )
  }
  if (!isJsonCompatible(result)) {
    return validationFailure(
      'invalid_params',
      `Runtime Protocol result for ${method} must be JSON-compatible.`
    )
  }
  return validateSchema(entry.resultSchema, result, 'result')
}

export function validateRuntimeProtocolEnvelope(
  envelope: unknown,
  options: RuntimeEnvelopeValidationOptions = {}
): RuntimeProtocolValidationResult {
  if (!isJsonCompatible(envelope)) {
    return validationFailure(
      'invalid_request',
      'Runtime Protocol envelope must be JSON-compatible.'
    )
  }
  if (!isRecord(envelope)) {
    return validationFailure('invalid_request', 'Envelope must be an object.')
  }
  if (envelope.jsonrpc !== '2.0') {
    return validationFailure(
      'invalid_request',
      'Runtime Protocol envelope jsonrpc must equal "2.0".'
    )
  }

  if ('method' in envelope) {
    const allowedKeys = new Set(
      'id' in envelope
        ? ['jsonrpc', 'id', 'method', 'params']
        : ['jsonrpc', 'method', 'params']
    )
    const unknown = Object.keys(envelope).filter((key) => !allowedKeys.has(key))
    if (unknown.length > 0) {
      return validationFailure(
        'invalid_request',
        `Unknown envelope field ${unknown[0]}.`
      )
    }
    if (typeof envelope.method !== 'string') {
      return validationFailure('invalid_request', 'Envelope method must be a string.')
    }
    const entry = findRuntimeProtocolMethod(envelope.method)
    if (!entry) {
      return validationFailure(
        'method_not_found',
        `Unknown Runtime Protocol method ${envelope.method}.`
      )
    }
    if (options.expectedSender && !directionMatchesSender(entry.direction, options.expectedSender)) {
      return validationFailure(
        'invalid_request',
        `Runtime Protocol method ${entry.method} has invalid sender.`
      )
    }
    if ('id' in envelope) {
      if (!isRequestId(envelope.id)) {
        return validationFailure(
          'invalid_request',
          'Request envelope id must be a string or integer.'
        )
      }
      if (!entry.direction.endsWith('_request')) {
        return validationFailure(
          'invalid_request',
          `Runtime Protocol method ${entry.method} is a notification.`
        )
      }
    } else if (!entry.direction.endsWith('_notification')) {
      return validationFailure(
        'invalid_request',
        `Runtime Protocol method ${entry.method} is a request.`
      )
    }
    if ('params' in envelope && !isRecord(envelope.params)) {
      return validationFailure('invalid_request', 'Envelope params must be an object.')
    }
    const params = 'params' in envelope ? envelope.params : {}
    const paramsValidation = validateRuntimeProtocolMethodParams(
      envelope.method,
      params
    )
    if (!paramsValidation.ok) return paramsValidation
    const depth = maxJsonDepth(envelope)
    const limit =
      options.maxJsonNestingDepth ??
      DEFAULT_RUNTIME_PROTOCOL_LIMITS.maxJsonNestingDepth
    if (depth > limit) {
      return validationFailure(
        'invalid_request',
        `Runtime Protocol envelope nesting depth ${depth} exceeds ${limit}.`
      )
    }
    return { ok: true }
  }

  return validateRuntimeProtocolResponseEnvelope(envelope)
}

export function validateRuntimeProtocolResponseEnvelope(
  envelope: unknown
): RuntimeProtocolValidationResult {
  if (!isJsonCompatible(envelope)) {
    return validationFailure(
      'invalid_request',
      'Runtime Protocol response must be JSON-compatible.'
    )
  }
  if (!isRecord(envelope)) {
    return validationFailure('invalid_request', 'Response envelope must be an object.')
  }
  if (envelope.jsonrpc !== '2.0') {
    return validationFailure(
      'invalid_request',
      'Runtime Protocol response jsonrpc must equal "2.0".'
    )
  }
  const keys = Object.keys(envelope)
  const allowed = new Set(['jsonrpc', 'id', 'result', 'error'])
  const unknown = keys.filter((key) => !allowed.has(key))
  if (unknown.length > 0) {
    return validationFailure(
      'invalid_request',
      `Unknown response field ${unknown[0]}.`
    )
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
      'Successful response id must be a string or integer.'
    )
  }
  if (!hasError) return { ok: true }
  if (!isRecord(envelope.error)) {
    return validationFailure('invalid_request', 'Response error must be an object.')
  }
  const errorKeys = Object.keys(envelope.error)
  const allowedError = new Set(['code', 'message', 'data'])
  const unknownError = errorKeys.filter((key) => !allowedError.has(key))
  if (unknownError.length > 0) {
    return validationFailure(
      'invalid_request',
      `Unknown response error field ${unknownError[0]}.`
    )
  }
  if (!Number.isInteger(envelope.error.code)) {
    return validationFailure(
      'invalid_request',
      'Runtime Protocol error code must be an integer.'
    )
  }
  if (typeof envelope.error.message !== 'string') {
    return validationFailure(
      'invalid_request',
      'Runtime Protocol error message must be a string.'
    )
  }
  if (!isRecord(envelope.error.data)) {
    return validationFailure(
      'invalid_request',
      'Runtime Protocol error data must be an object.'
    )
  }
  const allowedData = new Set([
    'reason',
    'expectedSequence',
    'retryAfterMs',
    'supportedProtocolVersions',
  ])
  const unknownData = Object.keys(envelope.error.data).filter(
    (key) => !allowedData.has(key)
  )
  if (unknownData.length > 0) {
    return validationFailure(
      'invalid_request',
      `Unknown response error data field ${unknownData[0]}.`
    )
  }
  const reason = envelope.error.data.reason
  if (
    typeof reason !== 'string' ||
    !(reason in RUNTIME_PROTOCOL_ERROR_REASONS) ||
    RUNTIME_PROTOCOL_ERROR_REASONS[reason as RuntimeProtocolErrorReason].code !==
      envelope.error.code
  ) {
    return validationFailure(
      'invalid_request',
      'Runtime Protocol error data.reason must match the integer code.'
    )
  }
  if (
    'expectedSequence' in envelope.error.data &&
    (!Number.isSafeInteger(envelope.error.data.expectedSequence) ||
      Number(envelope.error.data.expectedSequence) < 0)
  ) {
    return validationFailure(
      'invalid_request',
      'Runtime Protocol error data.expectedSequence must be a non-negative integer.'
    )
  }
  if (
    'retryAfterMs' in envelope.error.data &&
    (!Number.isSafeInteger(envelope.error.data.retryAfterMs) ||
      Number(envelope.error.data.retryAfterMs) < 0)
  ) {
    return validationFailure(
      'invalid_request',
      'Runtime Protocol error data.retryAfterMs must be a non-negative integer.'
    )
  }
  if (
    'supportedProtocolVersions' in envelope.error.data &&
    (!Array.isArray(envelope.error.data.supportedProtocolVersions) ||
      !envelope.error.data.supportedProtocolVersions.every(
        (value) => typeof value === 'string'
      ))
  ) {
    return validationFailure(
      'invalid_request',
      'Runtime Protocol error data.supportedProtocolVersions must contain strings.'
    )
  }
  return { ok: true }
}

export function validateRuntimeProtocolBatch(
  batch: unknown,
  options: RuntimeEnvelopeValidationOptions & { maxBatchItems?: number } = {}
): RuntimeProtocolBatchValidationResult {
  if (!Array.isArray(batch)) {
    return {
      ok: false,
      ...runtimeValidationFailure(
        'invalid_request',
        'JSON-RPC Batch must be an array.'
      ),
    }
  }
  if (batch.length === 0) {
    return {
      ok: false,
      ...runtimeValidationFailure(
        'invalid_request',
        'JSON-RPC Batch must contain at least one item.'
      ),
    }
  }
  const maxBatchItems =
    options.maxBatchItems ?? DEFAULT_RUNTIME_PROTOCOL_LIMITS.maxBatchItems
  if (batch.length > maxBatchItems) {
    return {
      ok: false,
      ...runtimeValidationFailure(
        'invalid_request',
        `JSON-RPC Batch contains more than ${maxBatchItems} items.`
      ),
    }
  }
  const items: RuntimeProtocolBatchItem[] = []
  for (const [index, item] of batch.entries()) {
    const validation = validateRuntimeProtocolEnvelope(item, options)
    if (!validation.ok) {
      return { ok: false, index, error: validation.error, issues: validation.issues }
    }
    const envelope = item as Record<string, unknown>
    const kind =
      'method' in envelope
        ? 'id' in envelope
          ? 'request'
          : 'notification'
        : 'response'
    items.push({
      index,
      kind,
      ...('id' in envelope ? { id: envelope.id as string | number } : {}),
      envelope,
    })
  }
  return { ok: true, items }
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

function validateSchema(
  schema: JsonSchema,
  value: unknown,
  path: string
): RuntimeProtocolValidationResult {
  const issues: string[] = []
  collectSchemaIssues(schema, value, path, issues)
  return issues.length === 0
    ? { ok: true }
    : validationFailure('invalid_params', issues.join('; '), issues)
}

function collectSchemaIssues(
  schema: JsonSchema,
  value: unknown,
  path: string,
  issues: string[]
): void {
  if (schema.anyOf) {
    const valid = schema.anyOf.some((candidate) => {
      const candidateIssues: string[] = []
      collectSchemaIssues(candidate, value, path, candidateIssues)
      return candidateIssues.length === 0
    })
    if (!valid) issues.push(`${path} does not match any allowed shape`)
    return
  }
  if (schema.const !== undefined && value !== schema.const) {
    issues.push(`${path} must equal ${JSON.stringify(schema.const)}`)
    return
  }
  if (schema.enum && !schema.enum.includes(value as never)) {
    issues.push(`${path} must be one of ${schema.enum.join(', ')}`)
    return
  }
  if (schema.type === 'null') {
    if (value !== null) issues.push(`${path} must be null`)
    return
  }
  if (schema.type === 'string') {
    if (typeof value !== 'string') {
      issues.push(`${path} must be a string`)
      return
    }
    if (schema.minLength !== undefined && value.length < schema.minLength) {
      issues.push(`${path} must contain at least ${schema.minLength} character(s)`)
    }
    if (schema.pattern !== undefined && !new RegExp(schema.pattern).test(value)) {
      issues.push(`${path} must be an opaque reference`)
    }
    return
  }
  if (schema.type === 'boolean') {
    if (typeof value !== 'boolean') issues.push(`${path} must be a boolean`)
    return
  }
  if (schema.type === 'number') {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      issues.push(`${path} must be a finite number`)
    }
    return
  }
  if (schema.type === 'integer') {
    if (!Number.isInteger(value)) issues.push(`${path} must be an integer`)
    return
  }
  if (schema.type === 'array') {
    if (!Array.isArray(value)) {
      issues.push(`${path} must be an array`)
      return
    }
    if (schema.minItems !== undefined && value.length < schema.minItems) {
      issues.push(`${path} must contain at least ${schema.minItems} item(s)`)
    }
    if (schema.maxItems !== undefined && value.length > schema.maxItems) {
      issues.push(`${path} must contain at most ${schema.maxItems} item(s)`)
    }
    if (schema.items) {
      value.forEach((item, index) =>
        collectSchemaIssues(schema.items!, item, `${path}[${index}]`, issues)
      )
    }
    return
  }
  if (schema.type === 'object') {
    if (!isRecord(value)) {
      issues.push(`${path} must be an object`)
      return
    }
    for (const required of schema.required ?? []) {
      if (!(required in value)) issues.push(`${path}.${required} is required`)
    }
    for (const [key, childSchema] of Object.entries(schema.properties ?? {})) {
      if (key in value) {
        collectSchemaIssues(childSchema, value[key], `${path}.${key}`, issues)
      }
    }
    if (schema.additionalProperties === false) {
      const allowed = new Set(Object.keys(schema.properties ?? {}))
      for (const key of Object.keys(value)) {
        if (!allowed.has(key)) issues.push(`${path}.${key} is not allowed`)
      }
    }
  }
}

function validationFailure(
  reason: RuntimeProtocolErrorReason,
  message: string,
  issues = [message]
): RuntimeProtocolValidationResult {
  return { ok: false, ...runtimeValidationFailure(reason, message, issues) }
}

function runtimeValidationFailure(
  reason: RuntimeProtocolErrorReason,
  message: string,
  issues = [message]
) {
  return { error: runtimeProtocolError(reason, message), issues }
}

function runtimeProtocolDigest() {
  return crypto
    .createHash('sha256')
    .update(
      JSON.stringify({
        version: RUNTIME_PROTOCOL_VERSION,
        release: RUNTIME_PROTOCOL_RELEASE,
        limits: DEFAULT_RUNTIME_PROTOCOL_LIMITS,
        methods: RUNTIME_METHOD_REGISTRY,
      })
    )
    .digest('hex')
}

function directionMatchesSender(
  direction: RuntimeProtocolMethodDirection,
  sender: RuntimeProtocolPeer
) {
  return sender === 'worker'
    ? direction.startsWith('worker_to_app_server')
    : direction.startsWith('app_server_to_worker')
}

function isRequestId(value: unknown): value is string | number {
  return typeof value === 'string' || Number.isInteger(value)
}

function isResponseId(value: unknown): value is string | number | null {
  return value === null || isRequestId(value)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isJsonCompatible(value: unknown): boolean {
  if (value === null) return true
  if (typeof value === 'string' || typeof value === 'boolean') return true
  if (typeof value === 'number') return Number.isFinite(value)
  if (Array.isArray(value)) return value.every(isJsonCompatible)
  if (isRecord(value)) return Object.values(value).every(isJsonCompatible)
  return false
}

function maxJsonDepth(value: unknown): number {
  if (Array.isArray(value)) {
    return 1 + Math.max(0, ...value.map(maxJsonDepth))
  }
  if (isRecord(value)) {
    return 1 + Math.max(0, ...Object.values(value).map(maxJsonDepth))
  }
  return 0
}
