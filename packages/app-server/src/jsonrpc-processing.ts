import type {
  AgentProtocolResponse,
  AgentProtocolErrorShape,
  RequestId,
} from '@noop-build/agent-protocol'
import {
  AGENT_PROTOCOL_JSONRPC_VERSION,
  agentProtocolError,
} from '@noop-build/agent-protocol'

export type AgentProtocolTransportResponse =
  | AgentProtocolResponse
  | {
      jsonrpc: typeof AGENT_PROTOCOL_JSONRPC_VERSION
      id: null
      error: AgentProtocolErrorShape
    }

export function successResponse(
  id: RequestId,
  result: unknown
): AgentProtocolResponse {
  return {
    jsonrpc: AGENT_PROTOCOL_JSONRPC_VERSION,
    id,
    result,
  }
}

export function failureResponse(
  id: RequestId | null,
  reason: Parameters<typeof agentProtocolError>[0],
  message: string
): AgentProtocolTransportResponse {
  return {
    jsonrpc: AGENT_PROTOCOL_JSONRPC_VERSION,
    id,
    error: agentProtocolError(reason, message),
  }
}
