import { constants } from 'node:fs'
import { access } from 'node:fs/promises'
import path from 'node:path'
import { LATEST_PROTOCOL_VERSION } from '@modelcontextprotocol/sdk/types.js'
import {
  copyDiscoveredMcpServer,
  discoverAgentMcpServers,
  moveDiscoveredMcpServer,
  type DiscoveredMcpServerRow,
  type McpDiscoveryOptions,
  type MoveResult,
} from './discovery'
import { HostMcpError, type HostMcpErrorCode } from './errors'
import type { McpOAuthSignIn, McpSignInOutcome } from './oauth-sign-in'
import { parseMcpServersPaste, type McpPasteResult } from './paste-parser'
import type {
  HostMcpServerInput,
  HostMcpServerPatch,
  HostMcpServerStore,
  HostMcpServerView,
  HostMcpTransportInput,
} from './store'
import type { HostMcpCredentials, HostMcpOAuthState, HostMcpServer, HostMcpWorkspaces } from './types'

/** Sent to the renderer after every change; `signIn` when a sign-in attempt settled. */
export type HostMcpChangedEvent = {
  signIn?: { serverId: string; attemptId: string; result: McpSignInOutcome }
}

export type HostMcpServerProblem = {
  serverId: string
  status: 'ok' | 'command_not_found' | 'needs_sign_in' | 'unreachable'
  /** For logs and a tooltip: the HTTP status or network error. Never holds a secret. */
  detail?: string
}

export type HostMcpMoveAllResult = Array<
  | { key: string; name: string; ok: true; result: MoveResult }
  | { key: string; name: string; ok: false; code: HostMcpErrorCode }
>

export type HostMcpServiceDeps = {
  store: HostMcpServerStore
  signIn: Pick<McpOAuthSignIn, 'discover' | 'start' | 'cancel' | 'signOut'>
  /** Hands the daemon the fresh credentials (`mcp-servers/changed`). */
  notifyDaemon: (credentials: HostMcpCredentials) => Promise<void>
  publish: (event: HostMcpChangedEvent) => void
  discoveryOptions: () => Promise<McpDiscoveryOptions>
  /** PATH the agents are spawned with, for `command_not_found`. */
  spawnPath: () => Promise<string>
  /** `mcp-servers/for-session` on the daemon. */
  namesForSession: (input: { harnessId: string; cwd: string }) => Promise<string[]>
  platform?: NodeJS.Platform
  probeTimeoutMs?: number
}

const DISCOVER_TIMEOUT_MS = 8_000
const PROBE_TIMEOUT_MS = 5_000

/**
 * What the Settings page and chat UI call (through IPC) for Noop's MCP
 * servers. Every change is handed to the daemon with fresh credentials and
 * announced to the renderer. Results never carry a saved secret value.
 */
export class HostMcpService {
  /** Servers the relay reported as refusing Noop's OAuth token; cleared by a new sign-in or sign-out. */
  readonly #rejected = new Set<string>()

  constructor(private readonly deps: HostMcpServiceDeps) {}

  list(): Promise<{ servers: HostMcpServerView[]; credentialsUnavailable: boolean }> {
    return this.deps.store.listView()
  }

  parsePaste(text: unknown): McpPasteResult {
    if (typeof text !== 'string') throw new HostMcpError('mcp_server_invalid', 'Paste must be text.')
    return parseMcpServersPaste(text)
  }

  async add(input: unknown): Promise<{ server: HostMcpServer; needsSignIn: boolean }> {
    const serverInput = parseServerInput(input)
    const needsSignIn = await this.#needsSignIn(serverInput.transport)
    const server = await this.deps.store.add(serverInput)
    await this.#changed()
    return { server, needsSignIn }
  }

  async update(id: unknown, patch: unknown): Promise<{ server: HostMcpServer; needsSignIn: boolean }> {
    const serverId = requireId(id)
    const parsed = parsePatch(patch)
    let needsSignIn = false
    if (parsed.transport?.type === 'http') {
      const current = (await this.deps.store.list()).find((server) => server.id === serverId)
      const urlChanged = current?.transport.type !== 'http' || current.transport.url !== parsed.transport.url.trim()
      if (urlChanged) needsSignIn = await this.#needsSignIn(parsed.transport)
    }
    const server = await this.deps.store.update(serverId, parsed)
    await this.#changed()
    return { server, needsSignIn }
  }

  async remove(id: unknown): Promise<void> {
    const serverId = requireId(id)
    await this.deps.store.remove(serverId)
    this.#rejected.delete(serverId)
    await this.#changed()
  }

  async setAgentEnabled(id: unknown, harnessId: unknown, enabled: unknown): Promise<HostMcpServer> {
    if (typeof harnessId !== 'string' || !harnessId || typeof enabled !== 'boolean') {
      throw new HostMcpError('mcp_server_invalid', 'Agent switch is invalid.')
    }
    const server = await this.deps.store.setAgentEnabled(requireId(id), harnessId, enabled)
    await this.#changed()
    return server
  }

  async setWorkspaces(id: unknown, workspaces: unknown): Promise<HostMcpServer> {
    const server = await this.deps.store.setWorkspaces(requireId(id), parseWorkspaces(workspaces))
    await this.#changed()
    return server
  }

  async setSharedProcess(id: unknown, on: unknown): Promise<HostMcpServer> {
    if (typeof on !== 'boolean') throw new HostMcpError('mcp_server_invalid', 'Shared process switch is invalid.')
    const server = await this.deps.store.setSharedProcess(requireId(id), on)
    await this.#changed()
    return server
  }

  /** Opens the browser; the outcome arrives later as a changed event with `signIn`. */
  async startSignIn(id: unknown): Promise<{ attemptId: string; authorizeUrl: string }> {
    const attempt = await this.deps.signIn.start(requireId(id))
    void attempt.done.then(async (result) => {
      if (result.ok) this.#rejected.delete(attempt.serverId)
      await this.#changed({ signIn: { serverId: attempt.serverId, attemptId: attempt.attemptId, result } }, result.ok)
    })
    return { attemptId: attempt.attemptId, authorizeUrl: attempt.authorizeUrl }
  }

  cancelSignIn(attemptId: unknown): void {
    if (typeof attemptId !== 'string') throw new HostMcpError('mcp_server_invalid', 'Sign-in attempt id is invalid.')
    this.deps.signIn.cancel(attemptId)
  }

  async signOut(id: unknown): Promise<void> {
    const serverId = requireId(id)
    await this.deps.signIn.signOut(serverId)
    this.#rejected.delete(serverId)
    await this.#changed()
  }

  async discover(): Promise<DiscoveredMcpServerRow[]> {
    return discoverAgentMcpServers(await this.deps.discoveryOptions(), this.deps.store)
  }

  async copy(rowKey: unknown): Promise<HostMcpServer> {
    const { options, row } = await this.#row(rowKey)
    const server = await copyDiscoveredMcpServer({ options, store: this.deps.store, row })
    await this.#changed()
    return server
  }

  async move(rowKey: unknown): Promise<MoveResult> {
    const { options, row } = await this.#row(rowKey)
    const result = await moveDiscoveredMcpServer({ options, store: this.deps.store, row })
    await this.#changed()
    return result
  }

  /** Moves every movable row whose name Noop does not have yet, one at a time; a refused row does not stop the rest. */
  async moveAll(): Promise<HostMcpMoveAllResult> {
    const rows = (await this.discover()).filter((row) => row.movable && !row.inNoop)
    const results: HostMcpMoveAllResult = []
    for (const listed of rows) {
      try {
        const { options, row } = await this.#row(listed.key)
        results.push({
          key: listed.key,
          name: listed.name,
          ok: true,
          result: await moveDiscoveredMcpServer({ options, store: this.deps.store, row }),
        })
      } catch (error) {
        if (!(error instanceof HostMcpError)) throw error
        results.push({ key: listed.key, name: listed.name, ok: false, code: error.code })
      }
    }
    if (results.some((result) => result.ok)) await this.#changed()
    return results
  }

  /** One cheap check per server, on demand (Settings opened, refresh clicked). */
  async problems(): Promise<HostMcpServerProblem[]> {
    const [servers, credentials, spawnPath] = await Promise.all([
      this.deps.store.list(),
      this.#credentials(),
      this.deps.spawnPath(),
    ])
    return Promise.all(
      servers.map(async (server): Promise<HostMcpServerProblem> => {
        const status = await this.#problem(server, credentials, spawnPath)
        return { serverId: server.id, ...status }
      })
    )
  }

  async forSession(input: unknown): Promise<{ names: string[] }> {
    if (!isRecord(input) || typeof input.harnessId !== 'string' || typeof input.cwd !== 'string') {
      throw new HostMcpError('mcp_server_invalid', 'Session is invalid.')
    }
    return { names: await this.deps.namesForSession({ harnessId: input.harnessId, cwd: input.cwd }) }
  }

  /** `mcp-servers/oauth-refreshed`: the daemon already holds the tokens, so only the store and the renderer hear of it. */
  async oauthRefreshed(serverId: string, oauth: HostMcpOAuthState): Promise<void> {
    await this.deps.store.setOAuth(serverId, oauth)
    this.#rejected.delete(serverId)
    this.deps.publish({})
  }

  /** `mcp-servers/oauth-rejected`. */
  oauthRejected(serverId: string): void {
    this.#rejected.add(serverId)
    this.deps.publish({})
  }

  /** The credentials for `runtime/configure`; unreadable credentials leave the daemon with none rather than no runtime. */
  runtimeCredentials(): Promise<HostMcpCredentials> {
    return this.#credentials()
  }

  async #credentials(): Promise<HostMcpCredentials> {
    try {
      return await this.deps.store.readCredentials()
    } catch (error) {
      console.error(`[mcp-servers] saved credentials could not be read: ${errorMessage(error)}`)
      return {}
    }
  }

  async #changed(event: HostMcpChangedEvent = {}, notifyDaemon = true) {
    if (notifyDaemon) {
      // The store write stands; a daemon that misses this gets the credentials at its next runtime/configure.
      await this.deps
        .notifyDaemon(await this.#credentials())
        .catch((error) => console.error(`[mcp-servers] the daemon was not told of the change: ${errorMessage(error)}`))
    }
    this.deps.publish(event)
  }

  async #needsSignIn(transport: HostMcpTransportInput): Promise<boolean> {
    if (transport.type !== 'http' || Object.keys(transport.headers).length > 0) return false
    let timer: NodeJS.Timeout | undefined
    const timeout = new Promise<{ needsSignIn: boolean }>((resolve) => {
      timer = setTimeout(() => resolve({ needsSignIn: false }), DISCOVER_TIMEOUT_MS)
    })
    try {
      // An unreachable server is still saved; its Settings row shows it as unreachable.
      return (await Promise.race([this.deps.signIn.discover(transport.url.trim()), timeout])).needsSignIn
    } catch {
      return false
    } finally {
      clearTimeout(timer)
    }
  }

  /** Looks the row up by key in a fresh discovery: a row object from the renderer is never trusted. */
  async #row(rowKey: unknown): Promise<{ options: McpDiscoveryOptions; row: DiscoveredMcpServerRow }> {
    if (typeof rowKey !== 'string') throw new HostMcpError('mcp_discovery_stale')
    const options = await this.deps.discoveryOptions()
    const row = (await discoverAgentMcpServers(options, this.deps.store)).find((entry) => entry.key === rowKey)
    if (!row) throw new HostMcpError('mcp_discovery_stale')
    return { options, row }
  }

  async #problem(
    server: HostMcpServer,
    credentials: HostMcpCredentials,
    spawnPath: string
  ): Promise<Omit<HostMcpServerProblem, 'serverId'>> {
    const transport = server.transport
    if (transport.type === 'stdio') {
      return (await commandResolves(transport.command, spawnPath, this.deps.platform ?? process.platform))
        ? { status: 'ok' }
        : { status: 'command_not_found' }
    }
    const saved = credentials[server.id]
    const tokens = saved?.oauth?.tokens as { access_token?: string; refresh_token?: string } | undefined
    if (server.auth === 'oauth' && (!tokens?.access_token || this.#rejected.has(server.id))) {
      return { status: 'needs_sign_in' }
    }
    const headers: Record<string, string> =
      server.auth === 'headers'
        ? { ...saved?.headers }
        : tokens?.access_token
          ? { authorization: `Bearer ${tokens.access_token}` }
          : {}
    let status: number
    try {
      const response = await fetch(transport.url, {
        method: 'POST',
        headers: { ...headers, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: { protocolVersion: LATEST_PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: 'noop', version: '1' } },
        }),
        signal: AbortSignal.timeout(this.deps.probeTimeoutMs ?? PROBE_TIMEOUT_MS),
      })
      status = response.status
      await response.body?.cancel().catch(() => undefined)
    } catch (error) {
      return { status: 'unreachable', detail: errorMessage(error) }
    }
    if (status === 401) {
      // Saved headers cannot be fixed by signing in; an expired OAuth token the relay can refresh is fine.
      if (server.auth === 'headers') return { status: 'unreachable', detail: 'HTTP 401' }
      return tokens?.refresh_token ? { status: 'ok' } : { status: 'needs_sign_in' }
    }
    if (status >= 500) return { status: 'unreachable', detail: `HTTP ${status}` }
    return { status: 'ok' }
  }
}

/** Whether `command` is an executable file: as given when it has a path, else in one of the PATH folders. */
async function commandResolves(command: string, searchPath: string, platform: NodeJS.Platform): Promise<boolean> {
  const executable = async (file: string) =>
    access(file, platform === 'win32' ? constants.F_OK : constants.X_OK).then(
      () => true,
      () => false
    )
  const extensions =
    platform === 'win32' && !path.extname(command)
      ? ['', ...(process.env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean)]
      : ['']
  if (command.includes('/') || command.includes('\\')) {
    // A relative path is relative to the session's folder, which differs per session.
    if (!path.isAbsolute(command)) return true
    for (const extension of extensions) if (await executable(command + extension)) return true
    return false
  }
  for (const dir of searchPath.split(path.delimiter).filter(Boolean)) {
    for (const extension of extensions) if (await executable(path.join(dir, command + extension))) return true
  }
  return false
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function requireId(id: unknown): string {
  if (typeof id !== 'string' || !id) throw new HostMcpError('mcp_server_gone')
  return id
}

function stringRecord(value: unknown, allowNull: boolean): Record<string, string | null> {
  if (!isRecord(value)) throw new HostMcpError('mcp_server_invalid')
  for (const entry of Object.values(value)) {
    if (typeof entry !== 'string' && !(allowNull && entry === null)) throw new HostMcpError('mcp_server_invalid')
  }
  return value as Record<string, string | null>
}

function stringList(value: unknown): string[] {
  if (!Array.isArray(value) || value.some((entry) => typeof entry !== 'string')) {
    throw new HostMcpError('mcp_server_invalid')
  }
  return value as string[]
}

function parseTransport(value: unknown, allowNull: boolean): HostMcpTransportInput {
  if (!isRecord(value)) throw new HostMcpError('mcp_server_invalid')
  if (value.type === 'http') {
    if (typeof value.url !== 'string') throw new HostMcpError('mcp_server_invalid')
    return { type: 'http', url: value.url, headers: stringRecord(value.headers ?? {}, allowNull) }
  }
  if (value.type === 'stdio') {
    if (typeof value.command !== 'string') throw new HostMcpError('mcp_server_invalid')
    return {
      type: 'stdio',
      command: value.command,
      args: stringList(value.args ?? []),
      env: stringRecord(value.env ?? {}, allowNull),
      secretEnvKeys: stringList(value.secretEnvKeys ?? []),
    }
  }
  throw new HostMcpError('mcp_server_invalid')
}

function parseWorkspaces(value: unknown): HostMcpWorkspaces {
  if (!isRecord(value) || typeof value.later !== 'boolean') throw new HostMcpError('mcp_server_invalid')
  return { later: value.later, on: stringList(value.on ?? []), off: stringList(value.off ?? []) }
}

function parseServerInput(value: unknown): HostMcpServerInput {
  if (!isRecord(value) || typeof value.name !== 'string') throw new HostMcpError('mcp_server_invalid')
  if (value.sharedProcess !== undefined && typeof value.sharedProcess !== 'boolean') {
    throw new HostMcpError('mcp_server_invalid')
  }
  return {
    name: value.name,
    // A new server has no saved values for `null` to keep.
    transport: parseTransport(value.transport, false),
    ...(value.workspaces !== undefined ? { workspaces: parseWorkspaces(value.workspaces) } : {}),
    ...(value.agentsOff !== undefined ? { agentsOff: stringList(value.agentsOff) } : {}),
    ...(value.sharedProcess !== undefined ? { sharedProcess: value.sharedProcess } : {}),
  }
}

function parsePatch(value: unknown): HostMcpServerPatch {
  if (!isRecord(value)) throw new HostMcpError('mcp_server_invalid')
  if (value.name !== undefined && typeof value.name !== 'string') throw new HostMcpError('mcp_server_invalid')
  return {
    ...(value.name !== undefined ? { name: value.name as string } : {}),
    ...(value.transport !== undefined ? { transport: parseTransport(value.transport, true) } : {}),
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
