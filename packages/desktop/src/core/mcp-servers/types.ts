/**
 * Noop's own MCP server list for this computer: added once in Settings, then
 * given to every agent session at launch. The list file holds no secrets;
 * header values, secret env values and OAuth state live in the encrypted
 * credentials file, keyed by server id.
 */

export type HostMcpTransport =
  | {
      type: 'stdio'
      command: string
      args: string[]
      /** Plain env values. Secret values are in the credentials file under `secretEnvKeys`. */
      env: Record<string, string>
      secretEnvKeys: string[]
    }
  | {
      type: 'http'
      url: string
      /** Names of the saved headers; their values are in the credentials file. */
      headerKeys: string[]
    }

/** Which workspaces get a server. A key is a project id, or `folder:<absolute path>`. */
export type HostMcpWorkspaces = {
  /** Whether workspaces added after this choice was made get the server. */
  later: boolean
  on: string[]
  off: string[]
}

export type HostMcpServer = {
  /** Stable random id; survives renames. Keys the credentials and the relay path. */
  id: string
  /** Unique in the list. The server name agents see. */
  name: string
  transport: HostMcpTransport
  /** `oauth`: Noop signed in to this URL server and holds its tokens. */
  auth: 'none' | 'headers' | 'oauth'
  /** Harness ids this server is switched off for. */
  agentsOff: string[]
  workspaces: HostMcpWorkspaces
  /** Command servers only: run one process in Noop and share it across agents. */
  sharedProcess: boolean
  createdAt: string
  updatedAt: string
}

export type HostMcpServerList = {
  version: 1
  servers: HostMcpServer[]
}

export type HostMcpOAuthState = {
  /** OAuth client registration, as the MCP SDK's `OAuthClientInformationFull`. */
  clientInformation?: unknown
  /** As the MCP SDK's `OAuthTokens`. */
  tokens?: unknown
  /** Epoch ms the access token expires at, when the server said. */
  expiresAt?: number
  /** The authorization server the client is registered with and the tokens came from. */
  authorizationServerUrl?: string
  /** As the MCP SDK's `AuthorizationServerMetadata`; `token_endpoint` is where a refresh goes. */
  authorizationServerMetadata?: unknown
  /** The `resource` parameter sent with the authorization and token requests; send it on refresh too. */
  resource?: string
}

export type HostMcpServerCredentials = {
  headers?: Record<string, string>
  env?: Record<string, string>
  oauth?: HostMcpOAuthState
}

/** Decrypted contents of the credentials file. */
export type HostMcpCredentials = Record<string, HostMcpServerCredentials>

/** Paths under $NOOP_HOME. */
export const HOST_MCP_LIST_FILE = ['mcp', 'servers.v1.json'] as const
export const HOST_MCP_CREDENTIALS_FILE = ['mcp', 'credentials.v1.enc'] as const

/** A workspace's key in `HostMcpWorkspaces`: its catalog project id, else `folder:<absolute path>`. */
export function hostMcpWorkspaceKey(projectId: string | null | undefined, root: string): string {
  return projectId ?? `folder:${root}`
}

export const ALL_WORKSPACES: HostMcpWorkspaces = { later: true, on: [], off: [] }

/** Whether `server` is on for a workspace key that is known to the list or new to it. */
export function isHostMcpServerOnForWorkspace(
  server: HostMcpServer,
  workspaceKey: string
): boolean {
  if (server.workspaces.on.includes(workspaceKey)) return true
  if (server.workspaces.off.includes(workspaceKey)) return false
  return server.workspaces.later
}
