import crypto from 'node:crypto'
import {
  METHOD_REGISTRY,
  PROTOCOL_VERSION,
  type JsonSchema,
} from './method-registry-data.js'

export { METHOD_REGISTRY }
export type {
  AgentProtocolMethodDirection,
  AgentProtocolMethodEntry,
  SerializationScope,
} from './method-registry-data.js'
export { PROTOCOL_VERSION }

export type AgentProtocolMethod = (typeof METHOD_REGISTRY)[number]['method']

export const methodMetadata = {
  protocolVersion: PROTOCOL_VERSION,
  protocolDigest: protocolDigest(),
  methods: METHOD_REGISTRY.map((entry) => ({
    method: entry.method,
    direction: entry.direction,
    paramsType: entry.paramsType,
    resultType: entry.resultType,
    serialization: entry.serialization,
    requiresInitialize: entry.requiresInitialize,
    experimental: entry.experimental,
  })),
}

export const PROTOCOL_DIGEST = methodMetadata.protocolDigest

export function findMethod(method: string) {
  return METHOD_REGISTRY.find((entry) => entry.method === method) ?? null
}

export type MethodValidationResult =
  | { ok: true }
  | { ok: false; issues: string[] }

export function validateMethodParams(
  method: string,
  params: unknown
): MethodValidationResult {
  const entry = findMethod(method)
  if (!entry) {
    return {
      ok: false,
      issues: [`Unknown Agent Protocol method ${method}.`],
    }
  }
  return validateSchema(entry.paramsSchema, params, 'params')
}

export function validateMethodResult(
  method: string,
  result: unknown
): MethodValidationResult {
  const entry = findMethod(method)
  if (!entry) {
    return {
      ok: false,
      issues: [`Unknown Agent Protocol method ${method}.`],
    }
  }
  return validateSchema(entry.resultSchema, result, 'result')
}

function validateSchema(
  schema: JsonSchema,
  value: unknown,
  path: string
): MethodValidationResult {
  const issues: string[] = []
  collectSchemaIssues(schema, value, path, issues)
  return issues.length === 0 ? { ok: true } : { ok: false, issues }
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
    if (typeof value !== 'string') issues.push(`${path} must be a string`)
    return
  }
  if (schema.type === 'boolean') {
    if (typeof value !== 'boolean') issues.push(`${path} must be a boolean`)
    return
  }
  if (schema.type === 'number') {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      issues.push(`${path} must be a number`)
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
    if (schema.items) {
      value.forEach((item, index) =>
        collectSchemaIssues(schema.items!, item, `${path}[${index}]`, issues)
      )
    }
    return
  }
  if (schema.type === 'object') {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      issues.push(`${path} must be an object`)
      return
    }
    const record = value as Record<string, unknown>
    for (const required of schema.required ?? []) {
      if (!(required in record)) issues.push(`${path}.${required} is required`)
    }
    for (const [key, childSchema] of Object.entries(schema.properties ?? {})) {
      if (key in record) {
        collectSchemaIssues(childSchema, record[key], `${path}.${key}`, issues)
      }
    }
    if (schema.additionalProperties === false) {
      const allowed = new Set(Object.keys(schema.properties ?? {}))
      for (const key of Object.keys(record)) {
        if (!allowed.has(key)) {
          issues.push(`${path}.${key} is not allowed`)
        }
      }
    }
  }
}

function protocolDigest() {
  return crypto
    .createHash('sha256')
    .update(JSON.stringify({ version: PROTOCOL_VERSION, methods: METHOD_REGISTRY }))
    .digest('hex')
}
