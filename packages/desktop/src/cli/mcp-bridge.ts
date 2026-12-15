import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import type { JSONRPCMessage } from '@modelcontextprotocol/sdk/types.js'
import { MCP_BRIDGE_AUTHORIZATION_ENV } from '../app-server-daemon/host-mcp'

/**
 * `noop mcp-bridge <url>`: a stdio MCP server that pumps every message to a
 * streamable HTTP MCP server and back, unchanged, for agents that only take
 * stdio servers. The Authorization header value comes from the env, not argv.
 */
export async function runMcpBridge(url: string): Promise<number> {
  const authorization = process.env[MCP_BRIDGE_AUTHORIZATION_ENV]
  delete process.env[MCP_BRIDGE_AUTHORIZATION_ENV]
  const remote = new StreamableHTTPClientTransport(
    new URL(url),
    authorization ? { requestInit: { headers: { Authorization: authorization } } } : undefined
  )
  const local = new StdioServerTransport()
  let initializeId: string | number | null = null

  local.onmessage = (message) => {
    if ('method' in message && message.method === 'initialize' && 'id' in message) initializeId = message.id
    remote.send(message).catch((error: unknown) => {
      const reason = error instanceof Error ? error.message : String(error)
      process.stderr.write(`noop mcp-bridge: ${reason}\n`)
      // A request the server never got still gets an answer, so the agent does not wait forever.
      if ('method' in message && 'id' in message) {
        void local.send({ jsonrpc: '2.0', id: message.id, error: { code: -32603, message: reason } })
      }
    })
  }
  remote.onmessage = (message: JSONRPCMessage) => {
    // What the SDK client does after initialize: later requests carry the negotiated version.
    if ('result' in message && message.id === initializeId && typeof message.result.protocolVersion === 'string') {
      remote.setProtocolVersion(message.result.protocolVersion)
    }
    void local.send(message)
  }
  remote.onerror = (error) => process.stderr.write(`noop mcp-bridge: ${error.message}\n`)

  await remote.start()
  await local.start()
  await new Promise<void>((resolve) => {
    process.stdin.once('end', resolve)
    process.stdin.once('close', resolve)
  })
  await local.close()
  await remote.close()
  return 0
}
