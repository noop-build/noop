/**
 * An MCP server one agent session gets at launch, in a harness-neutral shape.
 * Each driver turns it into its harness's own MCP config.
 */
export type SessionMcpServer =
  | {
      type: 'stdio'
      name: string
      command: string
      args: string[]
      env: Record<string, string>
    }
  | {
      type: 'http'
      name: string
      url: string
      headers: Record<string, string>
    }

export type SessionMcpRequest = {
  /** The harness the session runs on (a driver id: `claude`, `codex`, `cursor`, ...). */
  harnessId: string
  workspaceRoot: string
  /**
   * This account lane's own config dir (CODEX_HOME, CLAUDE_CONFIG_DIR) when
   * the lane has one: servers its config defines count as the agent's own.
   */
  agentHome?: string
  /**
   * false when the agent cannot take URL servers (an ACP agent that does not
   * advertise `mcpCapabilities.http`): the resolver then hands out only stdio
   * servers. Omitted means the agent takes URL servers.
   */
  httpSupported?: boolean
}

/** The host's servers for one session, filtered for its harness and workspace. Drivers call it at every session start. */
export type SessionMcpResolver = (request: SessionMcpRequest) => Promise<SessionMcpServer[]>

/** ACP's `mcpServers` entry (session/new, session/resume, session/load). */
export type AcpSessionMcpServer =
  | { name: string; command: string; args: string[]; env: Array<{ name: string; value: string }> }
  | { type: 'http'; name: string; url: string; headers: Array<{ name: string; value: string }> }

/** Session MCP servers as ACP `mcpServers`; URL servers only when the agent declares `mcpCapabilities.http`. */
export function acpSessionMcpServers(
  servers: readonly SessionMcpServer[],
  capabilities: { http?: boolean } = {}
): AcpSessionMcpServer[] {
  const pairs = (record: Record<string, string>) => Object.entries(record).map(([name, value]) => ({ name, value }))
  return servers.flatMap((server): AcpSessionMcpServer[] => {
    if (server.type === 'stdio') {
      return [{ name: server.name, command: server.command, args: server.args, env: pairs(server.env) }]
    }
    return capabilities.http ? [{ type: 'http', name: server.name, url: server.url, headers: pairs(server.headers) }] : []
  })
}
