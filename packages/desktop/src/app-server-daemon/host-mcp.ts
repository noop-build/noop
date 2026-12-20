import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import http from 'node:http'
import https from 'node:https'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import type { SessionMcpServer } from '@noop-build/agent-runtime-contracts' with { 'resolution-mode': 'import' }
import { refreshAuthorization } from '@modelcontextprotocol/sdk/client/auth.js'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import type {
  AuthorizationServerMetadata,
  OAuthClientInformationMixed,
  OAuthTokens,
} from '@modelcontextprotocol/sdk/shared/auth.js'
import {
  isInitializeRequest,
  McpError,
  ResultSchema,
  type JSONRPCRequest,
  type ServerNotification,
  type ServerResult,
} from '@modelcontextprotocol/sdk/types.js'
import {
  HOST_MCP_LIST_FILE,
  isHostMcpServerOnForWorkspace,
  type HostMcpCredentials,
  type HostMcpOAuthState,
  type HostMcpServer,
  type HostMcpServerList,
} from '../core/mcp-servers/types'

/**
 * Host MCP servers in the daemon: the list the user added in Noop, filtered
 * for each agent session, and the loopback relay URL servers with saved
 * credentials go through, so an agent only ever holds the relay's token.
 */

/** `$NOOP_HOME/mcp/servers.v1.json`; no file is an empty list. */
export async function readHostMcpServerList(noopHome: string): Promise<HostMcpServer[]> {
  let raw: string
  try {
    raw = await readFile(path.join(noopHome, ...HOST_MCP_LIST_FILE), 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
  const list = JSON.parse(raw) as HostMcpServerList
  if (list.version !== 1 || !Array.isArray(list.servers)) throw new Error('The host MCP server list is not a version 1 list.')
  return list.servers
}

/** Whether a server goes through the relay: a URL server with saved headers or Noop's OAuth tokens, or a shared command server. */
function isRelayed(server: HostMcpServer) {
  return server.transport.type === 'http' ? server.auth !== 'none' : server.sharedProcess
}

/** How the daemon runs Noop's own CLI: `<command> <args...> mcp-bridge <url>` is the stdio bridge. */
export type NoopCliLaunch = { command: string; args: string[]; env: Record<string, string> }

/** The bridge reads the Authorization header value from this env var, so it never shows in `ps`. */
export const MCP_BRIDGE_AUTHORIZATION_ENV = 'NOOP_MCP_BRIDGE_AUTHORIZATION'

/**
 * The host servers one session gets. A server the agent's own config already
 * names stays the agent's; a bot gets host servers unless it switched them off.
 * An agent that cannot take URL servers (`httpSupported: false`) gets every
 * server over stdio: a URL server or a shared command server through Noop's
 * stdio bridge (to the relay when it is relayed).
 */
export function hostMcpServersForSession(input: {
  servers: readonly HostMcpServer[]
  credentials: HostMcpCredentials
  relay: { url: string; token: string }
  harnessId: string
  workspaceKey: string
  /** null for a session that is not a bot's. */
  bot: { hostMcpServers?: boolean } | null
  agentServerNames: ReadonlySet<string>
  httpSupported: boolean
  noopCli: NoopCliLaunch
}): SessionMcpServer[] {
  if (input.bot && input.bot.hostMcpServers === false) return []
  const bridged = (name: string, url: string, authorization: string | null): SessionMcpServer => ({
    type: 'stdio',
    name,
    command: input.noopCli.command,
    args: [...input.noopCli.args, 'mcp-bridge', url],
    env: { ...input.noopCli.env, ...(authorization ? { [MCP_BRIDGE_AUTHORIZATION_ENV]: authorization } : {}) },
  })
  return input.servers.flatMap((server): SessionMcpServer[] => {
    if (server.agentsOff.includes(input.harnessId)) return []
    if (!isHostMcpServerOnForWorkspace(server, input.workspaceKey)) return []
    if (input.agentServerNames.has(server.name)) return []
    const transport = server.transport
    if (transport.type === 'stdio' && !server.sharedProcess) {
      return [
        {
          type: 'stdio',
          name: server.name,
          command: transport.command,
          args: transport.args,
          env: { ...transport.env, ...input.credentials[server.id]?.env },
        },
      ]
    }
    if (transport.type === 'http' && !isRelayed(server)) {
      return [input.httpSupported ? { type: 'http', name: server.name, url: transport.url, headers: {} } : bridged(server.name, transport.url, null)]
    }
    const url = relayUrl(input.relay.url, server.id)
    const authorization = `Bearer ${input.relay.token}`
    return [input.httpSupported ? { type: 'http', name: server.name, url, headers: { Authorization: authorization } } : bridged(server.name, url, authorization)]
  })
}

function relayUrl(base: string, serverId: string) {
  return `${base}/mcp-servers/${encodeURIComponent(serverId)}`
}

/** Hop-by-hop headers, plus the ones the relay sets itself. */
const DROPPED_HEADERS = new Set([
  'authorization',
  'connection',
  'content-length',
  'host',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'proxy-connection',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
])

const REFRESH_MARGIN_MS = 30_000

type UpstreamResponse = http.IncomingMessage

/**
 * One loopback HTTP server per daemon run, on a random port, with one random
 * token. `/mcp-servers/<id>[/...]` checks the token, then forwards the request
 * to the server's real URL with its saved credentials in place of the token,
 * streaming both ways (JSON or SSE answers, the GET event stream, DELETE).
 * For a shared command server it serves MCP itself from one child process.
 */
export class HostMcpRelay {
  readonly token = randomBytes(24).toString('hex')
  #url: string | null = null
  readonly #server: http.Server
  readonly #servers: () => readonly HostMcpServer[]
  readonly #credentials: () => HostMcpCredentials
  readonly #onOAuthRefreshed: (serverId: string, oauth: HostMcpOAuthState) => void
  readonly #onOAuthRejected: (serverId: string) => void
  readonly #refreshing = new Map<string, Promise<string | null>>()
  readonly #shared = new Map<string, SharedStdioProcess>()

  constructor(options: {
    servers: () => readonly HostMcpServer[]
    credentials: () => HostMcpCredentials
    /** New tokens after a refresh: the daemon keeps them and tells its clients, which persist them. */
    onOAuthRefreshed: (serverId: string, oauth: HostMcpOAuthState) => void
    /** The server still refused Noop's OAuth token after a refresh (or none was possible): the user must sign in again. */
    onOAuthRejected: (serverId: string) => void
  }) {
    this.#servers = options.servers
    this.#credentials = options.credentials
    this.#onOAuthRefreshed = options.onOAuthRefreshed
    this.#onOAuthRejected = options.onOAuthRejected
    this.#server = http.createServer((request, response) => {
      void this.#handle(request, response).catch((error) => {
        console.error(`[mcp-relay] ${error instanceof Error ? error.message : String(error)}`)
        if (!response.headersSent) reply(response, 502, 'upstream_failed')
        else response.destroy()
      })
    })
  }

  get url() {
    if (!this.#url) throw new Error('The MCP relay is not listening.')
    return this.#url
  }

  async start() {
    await new Promise<void>((resolve, reject) => {
      this.#server.once('error', reject)
      this.#server.listen(0, '127.0.0.1', () => {
        this.#server.off('error', reject)
        resolve()
      })
    })
    this.#url = `http://127.0.0.1:${(this.#server.address() as AddressInfo).port}`
  }

  async close() {
    const stopping = [...this.#shared.values()].map(shared => shared.stop())
    this.#shared.clear()
    this.#server.close()
    this.#server.closeAllConnections()
    await Promise.allSettled(stopping)
  }

  /** Stops shared processes whose server was removed, edited, or is no longer shared. Call after the list or credentials change. */
  async syncSharedProcesses() {
    for (const [serverId, shared] of [...this.#shared]) {
      const server = this.#servers().find((candidate) => candidate.id === serverId)
      const launch = server ? sharedLaunch(server, this.#credentials()) : null
      if (launch && JSON.stringify(launch) === shared.key) continue
      this.#shared.delete(serverId)
      await shared.stop()
    }
  }

  async #handle(request: http.IncomingMessage, response: http.ServerResponse) {
    const match = /^\/mcp-servers\/([^/?]+)([^?]*)(\?.*)?$/.exec(request.url ?? '')
    if (!match) return reply(response, 404, 'not_found')
    if (!this.#authorized(request.headers.authorization)) return reply(response, 401, 'unauthorized')
    const serverId = decodeURIComponent(match[1]!)
    const server = this.#servers().find((candidate) => candidate.id === serverId)
    if (!server || !isRelayed(server)) return reply(response, 404, 'unknown_server')

    const chunks: Buffer[] = []
    for await (const chunk of request) chunks.push(chunk as Buffer)
    const body = Buffer.concat(chunks)

    if (server.transport.type === 'stdio') {
      const launch = sharedLaunch(server, this.#credentials())!
      let shared = this.#shared.get(server.id)
      if (!shared || shared.key !== JSON.stringify(launch)) {
        void shared?.stop()
        shared = new SharedStdioProcess(server.name, launch)
        this.#shared.set(server.id, shared)
      }
      return await shared.handle(request, response, body.length > 0 ? JSON.parse(body.toString('utf8')) : undefined)
    }

    const target = new URL(server.transport.url)
    if (match[2]) target.pathname = `${target.pathname.replace(/\/+$/, '')}${match[2]}`
    if (match[3]) target.search = match[3]
    const headers: http.OutgoingHttpHeaders = {}
    for (const [name, value] of Object.entries(request.headers)) {
      if (!DROPPED_HEADERS.has(name) && value !== undefined) headers[name] = value
    }
    if (body.length > 0) headers['content-length'] = body.length

    let upstream = await this.#send(target, request.method ?? 'GET', { ...headers, ...(await this.#auth(server)) }, body, response)
    if (upstream.statusCode === 401 && server.auth === 'oauth') {
      const refreshed = await this.#accessToken(server, true)
      if (refreshed) {
        upstream.resume()
        upstream = await this.#send(target, request.method ?? 'GET', { ...headers, authorization: `Bearer ${refreshed}` }, body, response)
      }
      if (upstream.statusCode === 401) this.#onOAuthRejected(server.id)
    }
    const answer: http.OutgoingHttpHeaders = {}
    for (const [name, value] of Object.entries(upstream.headers)) {
      if (!DROPPED_HEADERS.has(name) || name === 'content-length') {
        if (value !== undefined) answer[name] = value
      }
    }
    response.writeHead(upstream.statusCode ?? 502, answer)
    // An SSE answer streams through as it arrives; the client going away ends the upstream request.
    response.flushHeaders()
    upstream.pipe(response)
  }

  #authorized(header: string | undefined) {
    const expected = Buffer.from(`Bearer ${this.token}`)
    const given = Buffer.from(header ?? '')
    return given.length === expected.length && timingSafeEqual(given, expected)
  }

  async #auth(server: HostMcpServer): Promise<Record<string, string>> {
    if (server.auth === 'headers') return { ...this.#credentials()[server.id]?.headers }
    const token = await this.#accessToken(server, false)
    return token ? { authorization: `Bearer ${token}` } : {}
  }

  #send(target: URL, method: string, headers: http.OutgoingHttpHeaders, body: Buffer, response: http.ServerResponse) {
    return new Promise<UpstreamResponse>((resolve, reject) => {
      const outgoing = (target.protocol === 'https:' ? https : http).request(target, { method, headers }, resolve)
      outgoing.once('error', reject)
      response.once('close', () => outgoing.destroy())
      outgoing.end(body.length > 0 ? body : undefined)
    })
  }

  /** The OAuth access token; refreshed first when it has expired or the server refused it (`force`). */
  async #accessToken(server: HostMcpServer, force: boolean): Promise<string | null> {
    const oauth = this.#credentials()[server.id]?.oauth
    const tokens = oauth?.tokens as OAuthTokens | undefined
    if (!oauth || !tokens) return null
    const expired = oauth.expiresAt !== undefined && Date.now() >= oauth.expiresAt - REFRESH_MARGIN_MS
    if (!force && !expired) return tokens.access_token
    if (!tokens.refresh_token || !oauth.clientInformation) return force ? null : tokens.access_token
    // Concurrent requests share one refresh: a rotated refresh token works only once.
    let pending = this.#refreshing.get(server.id)
    if (!pending) {
      pending = this.#refresh(server, oauth, tokens.refresh_token).finally(() => this.#refreshing.delete(server.id))
      this.#refreshing.set(server.id, pending)
    }
    return await pending
  }

  async #refresh(server: HostMcpServer, oauth: HostMcpOAuthState, refreshToken: string): Promise<string | null> {
    const serverUrl = server.transport.type === 'http' ? server.transport.url : ''
    try {
      const tokens = await refreshAuthorization(oauth.authorizationServerUrl ?? new URL(serverUrl).origin, {
        metadata: oauth.authorizationServerMetadata as AuthorizationServerMetadata | undefined,
        clientInformation: oauth.clientInformation as OAuthClientInformationMixed,
        refreshToken,
        ...(oauth.resource ? { resource: new URL(oauth.resource) } : {}),
      })
      const next: HostMcpOAuthState = {
        ...oauth,
        tokens,
        expiresAt: tokens.expires_in !== undefined ? Date.now() + tokens.expires_in * 1000 : undefined,
      }
      this.#onOAuthRefreshed(server.id, next)
      return tokens.access_token
    } catch (error) {
      console.error(`[mcp-relay] could not refresh the sign-in of MCP server ${server.name}: ${error instanceof Error ? error.message : String(error)}`)
      return null
    }
  }
}

function reply(response: http.ServerResponse, status: number, error: string) {
  response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify({ error }))
}

type StdioLaunch = { command: string; args: string[]; env: Record<string, string> }

/** What a shared command server's process runs: plain env plus saved secret env. null when the server is not a shared command server. */
function sharedLaunch(server: HostMcpServer, credentials: HostMcpCredentials): StdioLaunch | null {
  if (server.transport.type !== 'stdio' || !server.sharedProcess) return null
  const { command, args, env } = server.transport
  return { command, args, env: { ...env, ...credentials[server.id]?.env } }
}

/** setTimeout's maximum. The agent's own MCP client times out and cancels; the bridge adds no timeout of its own. */
const NO_TIMEOUT_MS = 2_147_483_647
const STDERR_TAIL_CHARS = 2000

/**
 * One stdio MCP server process shared by every agent session, served as MCP
 * streamable HTTP on its relay route. It is started on the first `initialize`
 * and stopped by `stop()`; when it exits, its HTTP sessions end (clients get
 * 404 and initialize again) and the next `initialize` starts it again.
 *
 * The child speaks one MCP session, so the daemon is its only client: an SDK
 * `Client` that initializes it once. Each agent gets its own HTTP session, a
 * low-level SDK `Server` that answers `initialize` (and `ping`) from the
 * child's initialize result and forwards every other request through the
 * `Client`, which gives each one a fresh JSON-RPC id and routes the answer
 * back; cancellation and progress follow the request. Notifications from the
 * child go to every session.
 *
 * Requests from the child to a client (sampling, elicitation, roots) are
 * refused: a shared process has no single client to ask. The `Client`
 * declares no client capabilities, so the child should not send them, and
 * the SDK answers any it sends with "method not found".
 */
class SharedStdioProcess {
  readonly key: string
  #connection: { client: Client; ready: Promise<Client> } | null = null
  readonly #sessions = new Map<string, { server: Server; transport: StreamableHTTPServerTransport }>()

  constructor(
    readonly name: string,
    readonly launch: StdioLaunch
  ) {
    this.key = JSON.stringify(launch)
  }

  async handle(request: http.IncomingMessage, response: http.ServerResponse, body: unknown) {
    const sessionId = request.headers['mcp-session-id']
    if (typeof sessionId === 'string') {
      const session = this.#sessions.get(sessionId)
      if (!session) return reply(response, 404, 'unknown_session')
      return await session.transport.handleRequest(request, response, body)
    }
    if (request.method !== 'POST' || !isInitializeRequest(body)) return reply(response, 400, 'initialize_first')

    const client = await this.#start()
    const server = new Server(client.getServerVersion()!, {
      capabilities: client.getServerCapabilities(),
      ...(client.getInstructions() ? { instructions: client.getInstructions() } : {}),
    })
    server.fallbackRequestHandler = (forwarded, extra) => forward(client, forwarded, extra.signal, extra.sendNotification)
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: randomUUID,
      onsessioninitialized: (id) => void this.#sessions.set(id, { server, transport }),
    })
    server.onclose = () => {
      if (transport.sessionId) this.#sessions.delete(transport.sessionId)
    }
    await server.connect(transport)
    await transport.handleRequest(request, response, body)
  }

  async stop() {
    const connection = this.#connection
    this.#connection = null
    this.#endSessions()
    await connection?.client.close()
  }

  #start() {
    if (this.#connection) return this.#connection.ready
    const client = new Client({ name: 'noop', version: '1' })
    client.onclose = () => {
      if (this.#connection?.client === client) {
        this.#connection = null
        this.#endSessions()
      }
    }
    const ready = this.#connect(client).catch((error: unknown) => {
      if (this.#connection?.client === client) this.#connection = null
      throw error
    })
    this.#connection = { client, ready }
    return ready
  }

  async #connect(client: Client) {
    const env: Record<string, string> = {}
    // The same env the daemon gives agents (it adopts its configurer's), then the server's own.
    for (const [name, value] of Object.entries(process.env)) if (value !== undefined) env[name] = value
    const transport = new StdioClientTransport({ ...this.launch, env: { ...env, ...this.launch.env }, stderr: 'pipe' })
    // Drained for the child's sake; only the tail is kept, for a start failure.
    let stderrTail = ''
    transport.stderr?.on('data', (chunk: Buffer) => {
      stderrTail = (stderrTail + chunk.toString('utf8')).slice(-STDERR_TAIL_CHARS)
    })
    client.fallbackNotificationHandler = async (notification) => {
      for (const { server } of this.#sessions.values()) {
        await server.notification(notification as ServerNotification).catch(() => {})
      }
    }
    try {
      await client.connect(transport)
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      throw new Error(`MCP server ${this.name} did not start: ${reason}${stderrTail.trim() ? `\n${stderrTail.trim()}` : ''}`)
    }
    return client
  }

  #endSessions() {
    for (const { transport } of [...this.#sessions.values()]) void transport.close()
    this.#sessions.clear()
  }
}

/** One agent request, sent to the child under the shared `Client`'s own id; the answer or error goes back unchanged. */
async function forward(
  client: Client,
  request: JSONRPCRequest,
  signal: AbortSignal,
  sendNotification: (notification: ServerNotification) => Promise<void>
): Promise<ServerResult> {
  const progressToken = request.params?._meta?.progressToken
  try {
    return (await client.request({ method: request.method, ...(request.params ? { params: request.params } : {}) }, ResultSchema, {
      signal,
      timeout: NO_TIMEOUT_MS,
      ...(progressToken !== undefined
        ? { onprogress: (progress) => void sendNotification({ method: 'notifications/progress', params: { ...progress, progressToken } }).catch(() => {}) }
        : {}),
    })) as ServerResult
  } catch (error) {
    if (!(error instanceof McpError)) throw error
    // McpError prefixes its message; the agent gets the child's own.
    throw Object.assign(new Error(error.message.replace(`MCP error ${error.code}: `, '')), { code: error.code, data: error.data })
  }
}
