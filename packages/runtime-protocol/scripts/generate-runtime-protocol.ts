import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  DEFAULT_RUNTIME_PROTOCOL_LIMITS,
  RUNTIME_METHOD_REGISTRY,
  RUNTIME_PROTOCOL_EXPORTED_SCHEMAS,
  RUNTIME_PROTOCOL_RELEASE,
  RUNTIME_PROTOCOL_VERSION,
  type JsonSchema,
} from '../src/protocol/method-registry-data.ts'

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url))
const generatedDirectory = path.resolve(scriptDirectory, '../src/generated')

const methodMetadata = {
  protocolVersion: RUNTIME_PROTOCOL_VERSION,
  protocolRelease: RUNTIME_PROTOCOL_RELEASE,
  protocolDigest: crypto
    .createHash('sha256')
    .update(
      JSON.stringify({
        version: RUNTIME_PROTOCOL_VERSION,
        release: RUNTIME_PROTOCOL_RELEASE,
        limits: DEFAULT_RUNTIME_PROTOCOL_LIMITS,
        methods: RUNTIME_METHOD_REGISTRY,
      })
    )
    .digest('hex'),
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

const contractDefinitions = Object.fromEntries(
  [
    ...Object.entries(RUNTIME_PROTOCOL_EXPORTED_SCHEMAS),
    ...RUNTIME_METHOD_REGISTRY.flatMap((entry) => [
      [entry.paramsType, entry.paramsSchema] as const,
      [entry.resultType, entry.resultSchema] as const,
    ]),
  ]
)

fs.mkdirSync(generatedDirectory, { recursive: true })
fs.writeFileSync(
  path.join(generatedDirectory, 'protocol-types.ts'),
  generatedTypes(),
  'utf8'
)
writeJson('method-metadata.json', methodMetadata)
writeJson('protocol.schema.json', {
  $id: 'https://noop.build/schemas/runtime-protocol.json',
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  title: 'Noop Runtime Protocol',
  oneOf: [
    { $ref: '#/definitions/RuntimeProtocolEnvelope' },
    { $ref: '#/definitions/RuntimeProtocolBatch' },
  ],
  definitions: {
    RequestId: { anyOf: [{ type: 'string' }, { type: 'integer' }] },
    ResponseId: {
      anyOf: [{ type: 'string' }, { type: 'integer' }, { type: 'null' }],
    },
    RuntimeProtocolMethod: {
      type: 'string',
      enum: RUNTIME_METHOD_REGISTRY.map((entry) => entry.method),
    },
    RuntimeProtocolError: {
      type: 'object',
      additionalProperties: false,
      required: ['code', 'message', 'data'],
      properties: {
        code: { type: 'integer' },
        message: { type: 'string' },
        data: {
          type: 'object',
          additionalProperties: false,
          required: ['reason'],
          properties: {
            reason: { type: 'string' },
            expectedSequence: { type: 'integer' },
            retryAfterMs: { type: 'integer' },
            supportedProtocolVersions: {
              type: 'array',
              items: { type: 'string' },
            },
          },
        },
      },
    },
    ...contractDefinitions,
    RuntimeProtocolWorkerRequest: directionUnion(
      'worker_to_app_server_request',
      true
    ),
    RuntimeProtocolWorkerNotification: directionUnion(
      'worker_to_app_server_notification',
      false
    ),
    RuntimeProtocolAppServerRequest: directionUnion(
      'app_server_to_worker_request',
      true
    ),
    RuntimeProtocolAppServerNotification: directionUnion(
      'app_server_to_worker_notification',
      false
    ),
    RuntimeProtocolResponse: {
      type: 'object',
      additionalProperties: false,
      required: ['jsonrpc', 'id'],
      properties: {
        jsonrpc: { const: '2.0' },
        id: { $ref: '#/definitions/ResponseId' },
        result: {},
        error: { $ref: '#/definitions/RuntimeProtocolError' },
      },
      oneOf: [
        {
          required: ['result'],
          not: { required: ['error'] },
          properties: { id: { $ref: '#/definitions/RequestId' } },
        },
        {
          required: ['error'],
          not: { required: ['result'] },
          properties: { id: { $ref: '#/definitions/ResponseId' } },
        },
      ],
    },
    RuntimeProtocolEnvelope: {
      oneOf: [
        { $ref: '#/definitions/RuntimeProtocolWorkerRequest' },
        { $ref: '#/definitions/RuntimeProtocolWorkerNotification' },
        { $ref: '#/definitions/RuntimeProtocolAppServerRequest' },
        { $ref: '#/definitions/RuntimeProtocolAppServerNotification' },
        { $ref: '#/definitions/RuntimeProtocolResponse' },
      ],
    },
    RuntimeProtocolBatch: {
      type: 'array',
      minItems: 1,
      maxItems: DEFAULT_RUNTIME_PROTOCOL_LIMITS.maxBatchItems,
      items: { $ref: '#/definitions/RuntimeProtocolEnvelope' },
    },
  },
})

function writeJson(fileName: string, value: unknown) {
  fs.writeFileSync(
    path.join(generatedDirectory, fileName),
    `${JSON.stringify(value, null, 2)}\n`,
    'utf8'
  )
}

function generatedTypes() {
  const methods = RUNTIME_METHOD_REGISTRY.map((entry) => entry.method)
  const union = methods.map((method) => `  | '${method}'`).join('\n')
  const array = methods.map((method) => `  '${method}',`).join('\n')
  const contractTypes = Object.entries(contractDefinitions)
    .filter(([name]) => name !== 'NoResponse')
    .map(([name, schema]) => `export type ${name} = ${schemaToTypescript(schema)}`)
    .join('\n\n')
  return `// Generated by packages/runtime-protocol/scripts/generate-runtime-protocol.ts.
import type { RuntimeProtocolRequestId } from '../protocol/envelope.js'

${contractTypes}

export type NoResponse = null

export type GeneratedRuntimeProtocolMethod =
${union}

export const GENERATED_RUNTIME_PROTOCOL_METHODS: GeneratedRuntimeProtocolMethod[] = [
${array}
]

export type GeneratedRuntimeWorkerRequest =
${envelopeUnion('worker_to_app_server_request', true)}

export type GeneratedRuntimeWorkerNotification =
${envelopeUnion('worker_to_app_server_notification', false)}

export type GeneratedRuntimeAppServerRequest =
${envelopeUnion('app_server_to_worker_request', true)}

export type GeneratedRuntimeAppServerNotification =
${envelopeUnion('app_server_to_worker_notification', false) || '  | never'}

export type GeneratedRuntimeProtocolResponse =
  | { jsonrpc: '2.0'; id: RuntimeProtocolRequestId; result: unknown; error?: never }
  | { jsonrpc: '2.0'; id: RuntimeProtocolRequestId | null; result?: never; error: { code: number; message: string; data: { reason: string } } }

export type GeneratedRuntimeMethodResult =
${resultUnion()}
`
}

function envelopeUnion(
  direction: (typeof RUNTIME_METHOD_REGISTRY)[number]['direction'],
  includeId: boolean
) {
  return RUNTIME_METHOD_REGISTRY.filter((entry) => entry.direction === direction)
    .map((entry) => {
      const id = includeId ? 'id: RuntimeProtocolRequestId; ' : ''
      const params =
        entry.paramsType === 'RuntimeInitializedParams'
          ? 'params?: never'
          : `params: ${entry.paramsType}`
      return `  | { jsonrpc: '2.0'; ${id}method: '${entry.method}'; ${params} }`
    })
    .join('\n')
}

function resultUnion() {
  return RUNTIME_METHOD_REGISTRY.filter((entry) =>
    entry.direction.endsWith('_request')
  )
    .map(
      (entry) =>
        `  | { method: '${entry.method}'; result: ${entry.resultType} }`
    )
    .join('\n')
}

function schemaToTypescript(schema: JsonSchema): string {
  if (schema.anyOf) {
    return schema.anyOf.map(schemaToTypescript).join(' | ')
  }
  if (schema.const !== undefined) return JSON.stringify(schema.const)
  if (schema.enum) return schema.enum.map((value) => JSON.stringify(value)).join(' | ')
  if (schema.type === 'string') return 'string'
  if (schema.type === 'integer' || schema.type === 'number') return 'number'
  if (schema.type === 'boolean') return 'boolean'
  if (schema.type === 'null') return 'null'
  if (schema.type === 'array') {
    return `Array<${schema.items ? schemaToTypescript(schema.items) : 'unknown'}>`
  }
  if (schema.type === 'object') {
    const properties = Object.entries(schema.properties ?? {})
    if (properties.length === 0) {
      if (schema.additionalProperties === true) return 'Record<string, unknown>'
      if (
        schema.additionalProperties &&
        typeof schema.additionalProperties === 'object'
      ) {
        return `Record<string, ${schemaToTypescript(schema.additionalProperties)}>`
      }
      return 'Record<string, never>'
    }
    const required = new Set(schema.required ?? [])
    return `{ ${properties
      .map(
        ([name, propertySchema]) =>
          `${name}${required.has(name) ? '' : '?'}: ${schemaToTypescript(propertySchema)}`
      )
      .join('; ')} }`
  }
  return 'unknown'
}

function envelopeSchema(
  entry: (typeof RUNTIME_METHOD_REGISTRY)[number],
  includeId: boolean
) {
  const required = includeId
    ? ['jsonrpc', 'id', 'method', 'params']
    : ['jsonrpc', 'method', 'params']
  if (entry.paramsType === 'RuntimeInitializedParams') required.pop()
  return {
    type: 'object',
    additionalProperties: false,
    required,
    properties: {
      jsonrpc: { const: '2.0' },
      ...(includeId ? { id: { $ref: '#/definitions/RequestId' } } : {}),
      method: { const: entry.method },
      params: { $ref: `#/definitions/${entry.paramsType}` },
    },
  }
}

function directionUnion(
  direction: (typeof RUNTIME_METHOD_REGISTRY)[number]['direction'],
  includeId: boolean
) {
  const variants = RUNTIME_METHOD_REGISTRY.filter(
    (entry) => entry.direction === direction
  ).map((entry) => envelopeSchema(entry, includeId))
  return variants.length === 0 ? { not: {} } : { oneOf: variants }
}
