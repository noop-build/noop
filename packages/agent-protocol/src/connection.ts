import type { AgentProtocolNotification, AgentProtocolRequest } from './envelope.js'
import { protocolFailure } from './error.js'
import type {
  InitializeParams,
  InitializeResponse,
} from './generated/protocol-types.js'
import {
  findMethod,
  PROTOCOL_VERSION,
  validateMethodParams,
} from './method-registry.js'

export type AgentProtocolCapabilities = NonNullable<
  InitializeParams['capabilities']
>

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

export type AgentProtocolSuccess = {
  ok: true
  response: InitializeResponse | { accepted: true }
}

export type AgentProtocolHandleResult =
  | AgentProtocolSuccess
  | ReturnType<typeof protocolFailure>

export type AgentProtocolNotificationResult =
  | { ok: true }
  | ReturnType<typeof protocolFailure>

export type AgentProtocolConnectionSnapshot = {
  initialized: boolean
  initializedNotificationReceived: boolean
  clientInfo: InitializeParams['clientInfo'] | null
  capabilities: Required<AgentProtocolCapabilities>
}

export function createAgentProtocolConnectionState() {
  let initialized = false
  let initializedNotificationReceived = false
  let clientInfo: InitializeParams['clientInfo'] | null = null
  let capabilities: Required<AgentProtocolCapabilities> = {
    methods: [],
    eventSchemaVersions: [],
    inputPartKinds: [],
    notificationMethods: null,
    experimentalCapabilities: [],
  }

  return {
    snapshot(): AgentProtocolConnectionSnapshot {
      return {
        initialized,
        initializedNotificationReceived,
        clientInfo,
        capabilities,
      }
    },
    handleNotification(
      notification: AgentProtocolNotification
    ): AgentProtocolNotificationResult {
      if (notification.method !== 'initialized') {
        return protocolFailure(
          'method_not_found',
          `Unknown Agent Protocol notification ${notification.method}.`
        )
      }
      if (!initialized) {
        return protocolFailure(
          'not_initialized',
          'Connection must initialize before initialized notification.'
        )
      }
      if (initializedNotificationReceived) {
        return protocolFailure(
          'already_initialized',
          'Connection already received initialized notification.'
        )
      }
      initializedNotificationReceived = true
      return { ok: true }
    },
    handleRequest(request: AgentProtocolRequest): AgentProtocolHandleResult {
      const method = findMethod(request.method)
      if (!method || method.direction !== 'client_request') {
        return protocolFailure(
          'method_not_found',
          `Unknown Agent Protocol method ${request.method}.`
        )
      }

      const validation = validateMethodParams(
        request.method,
        request.params ?? {}
      )
      if (!validation.ok) {
        return protocolFailure('invalid_params', validation.issues.join('; '))
      }

      if (method.requiresInitialize && !initializedNotificationReceived) {
        if (!initialized) {
          return protocolFailure(
            'not_initialized',
            `Connection must initialize before ${request.method}.`
          )
        }
        return protocolFailure(
          'not_initialized',
          `Connection must initialize and send initialized notification before ${request.method}.`
        )
      }

      if (request.method !== 'initialize') {
        return { ok: true, response: { accepted: true } }
      }

      if (initialized) {
        return protocolFailure('already_initialized', 'Connection already initialized.')
      }

      const params = request.params as Partial<InitializeParams> | undefined
      if (
        params?.protocolVersion !== PROTOCOL_VERSION ||
        typeof params?.clientInfo?.name !== 'string' ||
        typeof params.clientInfo.version !== 'string' ||
        !isHeaderSafeValue(params.clientInfo.name)
      ) {
        return protocolFailure(
          'unsupported_protocol_version',
          `initialize requires Agent Protocol version ${PROTOCOL_VERSION} and a valid clientInfo.`
        )
      }

      initialized = true
      clientInfo = {
        name: params.clientInfo.name,
        title: params.clientInfo.title ?? null,
        version: params.clientInfo.version,
      }
      capabilities = normalizeCapabilities(params.capabilities)

      const response: InitializeResponse = {
        protocolVersion: PROTOCOL_VERSION,
        server: {
          name: 'noop-app-server',
          version: '0.1.0',
        },
        capabilities: SERVER_CAPABILITIES,
        eventSchemaVersions: [...SERVER_EVENT_SCHEMA_VERSIONS],
        inputPartKinds: [...SERVER_INPUT_PART_KINDS],
        limits: SERVER_LIMITS,
      }
      return { ok: true, response }
    },
  }
}

function normalizeCapabilities(
  capabilities: AgentProtocolCapabilities | null | undefined
): Required<AgentProtocolCapabilities> {
  return {
    methods: capabilities?.methods ?? [],
    eventSchemaVersions: capabilities?.eventSchemaVersions ?? [],
    inputPartKinds: capabilities?.inputPartKinds ?? [],
    notificationMethods: capabilities?.notificationMethods ?? null,
    experimentalCapabilities: capabilities?.experimentalCapabilities ?? [],
  }
}

function isHeaderSafeValue(value: string) {
  return !/[\r\n]/.test(value)
}
