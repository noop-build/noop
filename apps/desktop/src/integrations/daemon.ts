import path from 'node:path'
import type { SessionMcpResolver } from '@noop-build/agent-runtime-contracts' with { 'resolution-mode': 'import' }
import { HostMcpRelay, hostMcpServersForSession, readHostMcpServerList, type NoopCliLaunch } from './mcp/relay'
import { hostMcpWorkspaceKey, type HostMcpCredentials, type HostMcpOAuthState, type HostMcpServer } from './mcp/types'

export { MCP_BRIDGE_AUTHORIZATION_ENV, type NoopCliLaunch } from './mcp/relay'

/** What only the daemon knows about a session's folder and its own CLI. */
export type DaemonIntegrationsDeps = {
  noopHome: string
  /** The catalog project of a resolved workspace root, if any. */
  projectId: (root: string) => string | undefined
  /** The bot whose folder a resolved workspace root is, or null. */
  botForFolder: (root: string) => Promise<{ hostMcpServers?: boolean } | null>
  /** Server names the agent's own config already has. */
  agentServerNames: (input: { harnessId: string; workspaceRoot: string; agentHome?: string }) => Promise<ReadonlySet<string>>
  noopCli: () => NoopCliLaunch
  /** The relay refreshed a sign-in; the daemon tells its clients, which persist it. */
  onOAuthRefreshed: (serverId: string, oauth: HostMcpOAuthState) => void
  onOAuthRejected: (serverId: string) => void
}

/** Host MCP servers in the daemon: the list file, the credentials Desktop sends, the relay. */
export class DaemonIntegrations {
  #servers: HostMcpServer[] = []
  #credentials: HostMcpCredentials = {}
  readonly #relay: HostMcpRelay

  private constructor(private readonly deps: DaemonIntegrationsDeps) {
    this.#relay = new HostMcpRelay({
      servers: () => this.#servers,
      credentials: () => this.#credentials,
      onOAuthRefreshed: (serverId, oauth) => {
        this.#credentials = { ...this.#credentials, [serverId]: { ...this.#credentials[serverId], oauth } }
        deps.onOAuthRefreshed(serverId, oauth)
      },
      onOAuthRejected: (serverId) => deps.onOAuthRejected(serverId),
    })
  }

  static async start(deps: DaemonIntegrationsDeps) {
    const integrations = new DaemonIntegrations(deps)
    await integrations.reload()
    await integrations.#relay.start()
    return integrations
  }

  async reload() {
    this.#servers = await readHostMcpServerList(this.deps.noopHome).catch((error) => {
      console.error(`[app-server] could not read the host MCP server list: ${error instanceof Error ? error.message : String(error)}`)
      return this.#servers
    })
  }

  setCredentials(credentials: HostMcpCredentials) {
    this.#credentials = credentials
  }

  /** `mcp-servers/changed`: fresh credentials, then the list again, then shared processes that no longer match stop. */
  async changed(credentials: HostMcpCredentials) {
    this.#credentials = credentials
    await this.reload()
    await this.#relay.syncSharedProcesses()
  }

  close() {
    return this.#relay.close()
  }

  /** A session's host servers: its workspace key is its catalog project, else its folder; a bot folder makes it the bot's. */
  readonly resolveSessionServers: SessionMcpResolver = async ({ harnessId, workspaceRoot, agentHome, httpSupported }) => {
    if (this.#servers.length === 0) return []
    const root = path.resolve(workspaceRoot)
    const projectId = this.deps.projectId(root)
    const bot = await this.deps.botForFolder(root)
    return hostMcpServersForSession({
      servers: this.#servers,
      credentials: this.#credentials,
      relay: { url: this.#relay.url, token: this.#relay.token },
      harnessId,
      workspaceKey: hostMcpWorkspaceKey(projectId, root),
      bot,
      agentServerNames: await this.deps.agentServerNames({ harnessId, workspaceRoot: root, ...(agentHome ? { agentHome } : {}) }),
      httpSupported: httpSupported !== false,
      noopCli: this.deps.noopCli(),
    })
  }
}
