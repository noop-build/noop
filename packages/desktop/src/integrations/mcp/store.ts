import { randomBytes, randomUUID } from 'node:crypto'
import { chmod, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { HostMcpError } from './errors'
import {
  ALL_WORKSPACES,
  type HostMcpCredentials,
  type HostMcpOAuthState,
  type HostMcpServer,
  type HostMcpServerCredentials,
  type HostMcpServerList,
  type HostMcpTransport,
  type HostMcpWorkspaces,
} from './types'

export type SafeStorage = {
  isEncryptionAvailable(): boolean
  encryptString(value: string): Buffer
  decryptString(value: Buffer): string
  getSelectedStorageBackend?(): string
}

/**
 * A transport as the user entered it, values included. Header values and the
 * env values named in `secretEnvKeys` go to the credentials file. On update, a
 * `null` value keeps the value already saved for that key.
 */
export type HostMcpTransportInput =
  | {
      type: 'stdio'
      command: string
      args: string[]
      env: Record<string, string | null>
      secretEnvKeys?: string[]
    }
  | {
      type: 'http'
      url: string
      headers: Record<string, string | null>
    }

export type HostMcpServerInput = {
  name: string
  transport: HostMcpTransportInput
  workspaces?: HostMcpWorkspaces
  agentsOff?: string[]
  sharedProcess?: boolean
}

export type HostMcpServerPatch = {
  name?: string
  transport?: HostMcpTransportInput
}

/** A server as the renderer may see it: secret keys and whether each has a value, never the values. */
export type HostMcpServerView = HostMcpServer & {
  secrets: {
    headers: Array<{ key: string; configured: boolean }>
    env: Array<{ key: string; configured: boolean }>
  }
  signedIn: boolean
  oauthExpiresAt?: number
}

const NAME = /^[A-Za-z0-9_-]{1,64}$/
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/
const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/

/** Whether Noop can give agents a server under this name (Claude Code and Codex both require it). */
export function isValidHostMcpServerName(name: string): boolean {
  return NAME.test(name)
}

/**
 * Noop's MCP server list (`$NOOP_HOME/mcp/servers.v1.json`, plain JSON) and
 * the servers' secrets (`$NOOP_HOME/mcp/credentials.v1.enc`, encrypted with
 * Electron safeStorage). Both files are re-read on every call, so writes made
 * by another process are seen; writes from this process run one at a time.
 */
export class HostMcpServerStore {
  #operation: Promise<unknown> = Promise.resolve()

  constructor(
    private readonly paths: { servers: string; credentials: string },
    private readonly safeStorage: SafeStorage,
    private readonly platform: NodeJS.Platform = process.platform,
    private readonly now: () => Date = () => new Date()
  ) {}

  list(): Promise<HostMcpServer[]> {
    return this.#serialize(async () => (await this.#readList()).servers)
  }

  /**
   * The list for the UI. When the credentials file cannot be read (secure
   * storage is unavailable, or it was encrypted under another key) the list is
   * still returned, with every secret shown as not configured.
   */
  listView(): Promise<{ servers: HostMcpServerView[]; credentialsUnavailable: boolean }> {
    return this.#serialize(async () => {
      const list = await this.#readList()
      let credentials: HostMcpCredentials = {}
      let credentialsUnavailable = false
      try {
        credentials = await this.#readCredentials()
      } catch {
        credentialsUnavailable = true
      }
      return { servers: list.servers.map((server) => toView(server, credentials[server.id])), credentialsUnavailable }
    })
  }

  readCredentials(): Promise<HostMcpCredentials> {
    return this.#serialize(() => this.#readCredentials())
  }

  add(input: HostMcpServerInput): Promise<HostMcpServer> {
    return this.#serialize(async () => {
      const list = await this.#readList()
      const name = validName(input.name)
      if (list.servers.some((server) => server.name === name)) {
        throw new HostMcpError('mcp_server_name_taken')
      }
      const { transport, secrets } = splitTransport(input.transport, undefined)
      const stamp = this.now().toISOString()
      const server: HostMcpServer = {
        id: randomUUID(),
        name,
        transport,
        auth: deriveAuth(transport, undefined),
        agentsOff: [...new Set(input.agentsOff ?? [])],
        workspaces: validWorkspaces(input.workspaces ?? ALL_WORKSPACES),
        sharedProcess: transport.type === 'stdio' && input.sharedProcess === true,
        createdAt: stamp,
        updatedAt: stamp,
      }
      if (hasSecrets(secrets)) {
        const credentials = await this.#readCredentials()
        await this.#writeCredentials({ ...credentials, [server.id]: secrets })
      }
      await this.#writeList({ version: 1, servers: [...list.servers, server] })
      return server
    })
  }

  update(id: string, patch: HostMcpServerPatch): Promise<HostMcpServer> {
    return this.#serialize(async () => {
      const list = await this.#readList()
      const current = findServer(list, id)
      const name = patch.name === undefined ? current.name : validName(patch.name)
      if (list.servers.some((server) => server.id !== id && server.name === name)) {
        throw new HostMcpError('mcp_server_name_taken')
      }
      let transport = current.transport
      let auth = current.auth
      if (patch.transport) {
        const credentials = await this.#readCredentials()
        const saved = credentials[id]
        const split = splitTransport(patch.transport, saved)
        transport = split.transport
        // Tokens belong to the URL they were issued for.
        const keepOAuth =
          saved?.oauth &&
          current.transport.type === 'http' &&
          transport.type === 'http' &&
          current.transport.url === transport.url
        const nextSecrets: HostMcpServerCredentials = {
          ...split.secrets,
          ...(keepOAuth ? { oauth: saved.oauth } : {}),
        }
        const next = { ...credentials }
        if (hasSecrets(nextSecrets)) next[id] = nextSecrets
        else delete next[id]
        if (hasSecrets(nextSecrets) || saved) await this.#writeCredentials(next)
        auth = deriveAuth(transport, nextSecrets.oauth)
      }
      const server: HostMcpServer = {
        ...current,
        name,
        transport,
        auth,
        sharedProcess: transport.type === 'stdio' && current.sharedProcess,
        updatedAt: this.now().toISOString(),
      }
      await this.#writeList(replaceServer(list, server))
      return server
    })
  }

  remove(id: string): Promise<void> {
    return this.#serialize(async () => {
      const list = await this.#readList()
      findServer(list, id)
      await this.#writeList({ version: 1, servers: list.servers.filter((server) => server.id !== id) })
      const credentials = await this.#readCredentials()
      if (credentials[id]) {
        const next = { ...credentials }
        delete next[id]
        await this.#writeCredentials(next)
      }
    })
  }

  setAgentEnabled(id: string, harnessId: string, enabled: boolean): Promise<HostMcpServer> {
    return this.#change(id, (server) => {
      const off = server.agentsOff.filter((agent) => agent !== harnessId)
      return { ...server, agentsOff: enabled ? off : [...off, harnessId] }
    })
  }

  setWorkspaces(id: string, workspaces: HostMcpWorkspaces): Promise<HostMcpServer> {
    return this.#change(id, (server) => ({ ...server, workspaces: validWorkspaces(workspaces) }))
  }

  setSharedProcess(id: string, on: boolean): Promise<HostMcpServer> {
    return this.#change(id, (server) => {
      if (server.transport.type === 'http') throw new HostMcpError('mcp_shared_process_http')
      return { ...server, sharedProcess: on }
    })
  }

  /** Saves (or with `null`, forgets) the OAuth state of a URL server. */
  setOAuth(id: string, state: HostMcpOAuthState | null): Promise<HostMcpServer> {
    return this.#serialize(async () => {
      const list = await this.#readList()
      const current = findServer(list, id)
      if (current.transport.type !== 'http') throw new HostMcpError('mcp_sign_in_not_url')
      const credentials = await this.#readCredentials()
      const entry: HostMcpServerCredentials = { ...credentials[id] }
      if (state) entry.oauth = state
      else delete entry.oauth
      const next = { ...credentials }
      if (hasSecrets(entry)) next[id] = entry
      else delete next[id]
      if (state || credentials[id]) await this.#writeCredentials(next)
      const server: HostMcpServer = {
        ...current,
        auth: deriveAuth(current.transport, entry.oauth),
        updatedAt: this.now().toISOString(),
      }
      await this.#writeList(replaceServer(list, server))
      return server
    })
  }

  #change(id: string, apply: (server: HostMcpServer) => HostMcpServer): Promise<HostMcpServer> {
    return this.#serialize(async () => {
      const list = await this.#readList()
      const server = { ...apply(findServer(list, id)), updatedAt: this.now().toISOString() }
      await this.#writeList(replaceServer(list, server))
      return server
    })
  }

  #serialize<T>(operation: () => Promise<T>): Promise<T> {
    const next = this.#operation.then(operation, operation)
    this.#operation = next.catch(() => undefined)
    return next
  }

  async #readList(): Promise<HostMcpServerList> {
    let source: string
    try {
      source = await readFile(this.paths.servers, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { version: 1, servers: [] }
      throw error
    }
    const parsed = JSON.parse(source) as HostMcpServerList
    if (parsed?.version !== 1 || !Array.isArray(parsed.servers)) {
      throw new Error('The MCP server list is invalid.')
    }
    return parsed
  }

  async #writeList(list: HostMcpServerList) {
    await writePrivateFile(this.paths.servers, `${JSON.stringify(list, null, 2)}\n`)
  }

  #assertAvailable() {
    if (
      !this.safeStorage.isEncryptionAvailable() ||
      (this.platform === 'linux' && this.safeStorage.getSelectedStorageBackend?.() === 'basic_text')
    ) {
      throw new HostMcpError('mcp_secure_storage_unavailable', 'Secure credential storage is unavailable.')
    }
  }

  async #readCredentials(): Promise<HostMcpCredentials> {
    let encrypted: Buffer
    try {
      encrypted = await readFile(this.paths.credentials)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {}
      throw error
    }
    this.#assertAvailable()
    const parsed = JSON.parse(this.safeStorage.decryptString(encrypted)) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('Stored MCP credentials are invalid.')
    }
    return parsed as HostMcpCredentials
  }

  async #writeCredentials(credentials: HostMcpCredentials) {
    this.#assertAvailable()
    await writePrivateFile(this.paths.credentials, this.safeStorage.encryptString(JSON.stringify(credentials)))
  }
}

async function writePrivateFile(filePath: string, content: string | Buffer) {
  await mkdir(path.dirname(filePath), { recursive: true, mode: 0o700 })
  const temporaryPath = `${filePath}.${randomBytes(8).toString('hex')}.tmp`
  try {
    await writeFile(temporaryPath, content, { flag: 'wx', mode: 0o600 })
    await rename(temporaryPath, filePath)
    await chmod(filePath, 0o600)
  } finally {
    await unlink(temporaryPath).catch(() => undefined)
  }
}

function findServer(list: HostMcpServerList, id: string): HostMcpServer {
  const server = list.servers.find((entry) => entry.id === id)
  if (!server) throw new HostMcpError('mcp_server_gone')
  return server
}

function replaceServer(list: HostMcpServerList, server: HostMcpServer): HostMcpServerList {
  return { version: 1, servers: list.servers.map((entry) => (entry.id === server.id ? server : entry)) }
}

function validName(raw: string): string {
  const name = raw.trim()
  if (!NAME.test(name)) throw new HostMcpError('mcp_server_name_invalid', 'Server name is invalid.')
  return name
}

function validWorkspaces(workspaces: HostMcpWorkspaces): HostMcpWorkspaces {
  return {
    later: workspaces.later === true,
    on: [...new Set(workspaces.on)],
    off: [...new Set(workspaces.off)],
  }
}

function deriveAuth(transport: HostMcpTransport, oauth: HostMcpOAuthState | undefined): HostMcpServer['auth'] {
  if (transport.type !== 'http') return 'none'
  if (oauth) return 'oauth'
  return transport.headerKeys.length > 0 ? 'headers' : 'none'
}

function hasSecrets(entry: HostMcpServerCredentials): boolean {
  return (
    Object.keys(entry.headers ?? {}).length > 0 ||
    Object.keys(entry.env ?? {}).length > 0 ||
    entry.oauth !== undefined
  )
}

function secretValue(value: string | null, saved: string | undefined): string {
  if (value !== null) return value
  if (saved === undefined) throw new HostMcpError('mcp_secret_missing')
  return saved
}

/** Splits an entered transport into the list's shape and the values that go to the credentials file. */
function splitTransport(
  input: HostMcpTransportInput,
  saved: HostMcpServerCredentials | undefined
): { transport: HostMcpTransport; secrets: HostMcpServerCredentials } {
  if (input.type === 'http') {
    let url: URL
    try {
      url = new URL(input.url.trim())
    } catch {
      throw new HostMcpError('mcp_server_invalid', 'Server URL is invalid.')
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      throw new HostMcpError('mcp_server_invalid', 'Server URL is invalid.')
    }
    const headers: Record<string, string> = {}
    for (const [key, value] of Object.entries(input.headers)) {
      if (!HEADER_NAME.test(key)) throw new HostMcpError('mcp_server_invalid', 'Header name is invalid.')
      headers[key] = secretValue(value, saved?.headers?.[key])
    }
    return {
      transport: { type: 'http', url: url.toString(), headerKeys: Object.keys(headers) },
      secrets: Object.keys(headers).length > 0 ? { headers } : {},
    }
  }
  const command = input.command.trim()
  if (!command) throw new HostMcpError('mcp_server_invalid', 'Server command is empty.')
  const secretKeys = new Set(input.secretEnvKeys ?? [])
  const env: Record<string, string> = {}
  const secretEnv: Record<string, string> = {}
  for (const [key, value] of Object.entries(input.env)) {
    if (!ENV_NAME.test(key)) throw new HostMcpError('mcp_server_invalid', 'Environment variable name is invalid.')
    if (secretKeys.has(key)) secretEnv[key] = secretValue(value, saved?.env?.[key])
    else if (value === null) throw new HostMcpError('mcp_secret_missing')
    else env[key] = value
  }
  return {
    transport: {
      type: 'stdio',
      command,
      args: [...input.args],
      env,
      secretEnvKeys: Object.keys(secretEnv),
    },
    secrets: Object.keys(secretEnv).length > 0 ? { env: secretEnv } : {},
  }
}

function toView(server: HostMcpServer, credentials: HostMcpServerCredentials | undefined): HostMcpServerView {
  const headerKeys = server.transport.type === 'http' ? server.transport.headerKeys : []
  const envKeys = server.transport.type === 'stdio' ? server.transport.secretEnvKeys : []
  const expiresAt = credentials?.oauth?.expiresAt
  return {
    ...server,
    secrets: {
      headers: headerKeys.map((key) => ({ key, configured: credentials?.headers?.[key] !== undefined })),
      env: envKeys.map((key) => ({ key, configured: credentials?.env?.[key] !== undefined })),
    },
    signedIn: credentials?.oauth?.tokens !== undefined,
    ...(expiresAt !== undefined ? { oauthExpiresAt: expiresAt } : {}),
  }
}
