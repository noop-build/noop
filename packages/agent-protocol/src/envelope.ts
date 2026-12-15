import type { AgentProtocolErrorShape } from './error.js'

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

export type ShutdownReason = string
