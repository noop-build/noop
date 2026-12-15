import { WebSocket as NodeWebSocket } from 'ws'

export function createNodeRuntimeWebSocket(input: {
  endpoint: string
  protocols: string[]
  headers: Record<string, string>
}): WebSocket {
  return new NodeWebSocket(input.endpoint, input.protocols, {
    headers: input.headers,
  }) as unknown as WebSocket
}
