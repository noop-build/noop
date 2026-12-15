import type { RuntimeProtocolErrorShape } from './method-registry.js'

export type RuntimeProtocolRequestId = string | number

export type RuntimeProtocolRequest = {
  jsonrpc: '2.0'
  id: RuntimeProtocolRequestId
  method: string
  params?: unknown
}

export type RuntimeProtocolNotification = {
  jsonrpc: '2.0'
  method: string
  params?: unknown
}

export type RuntimeProtocolResponse =
  | {
      jsonrpc: '2.0'
      id: RuntimeProtocolRequestId
      result: unknown
      error?: never
    }
  | {
      jsonrpc: '2.0'
      id: RuntimeProtocolRequestId | null
      result?: never
      error: RuntimeProtocolErrorShape
    }
