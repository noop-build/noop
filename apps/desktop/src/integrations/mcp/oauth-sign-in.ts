import { randomBytes, randomUUID } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import {
  auth,
  extractWWWAuthenticateParams,
  selectResourceURL,
  type OAuthClientProvider,
  type OAuthDiscoveryState,
} from '@modelcontextprotocol/sdk/client/auth.js'
import type {
  OAuthClientInformationMixed,
  OAuthClientMetadata,
  OAuthTokens,
} from '@modelcontextprotocol/sdk/shared/auth.js'
import { LATEST_PROTOCOL_VERSION } from '@modelcontextprotocol/sdk/types.js'
import { HostMcpError } from './errors'
import type { HostMcpServerStore } from './store'
import type { HostMcpOAuthState } from './types'

export type McpSignInOutcome =
  | { ok: true }
  | {
      ok: false
      code: 'mcp_sign_in_cancelled' | 'mcp_sign_in_timeout' | 'mcp_sign_in_denied' | 'mcp_sign_in_failed'
      message?: string
    }

export type McpSignInAttempt = {
  attemptId: string
  serverId: string
  authorizeUrl: string
  /** Settles once: signed in (tokens saved through the store), cancelled, timed out, denied or failed. */
  done: Promise<McpSignInOutcome>
}

export type McpSignInDeps = {
  store: HostMcpServerStore
  /** Opens the authorize URL in the user's browser (Electron `shell.openExternal`). */
  openExternal: (url: string) => Promise<void> | void
  timeoutMs?: number
  now?: () => number
}

type Attempt = {
  serverId: string
  finish: (outcome: McpSignInOutcome) => void
}

const DEFAULT_TIMEOUT_MS = 5 * 60_000

/**
 * Noop's own sign-in to a URL server, per the MCP authorization spec, through
 * the MCP SDK: protected-resource and authorization-server metadata
 * discovery, dynamic client registration, Authorization Code with PKCE and the
 * `resource` parameter. The redirect lands on a loopback server opened for the
 * attempt. Tokens are only ever handed to the store, never logged.
 */
export class McpOAuthSignIn {
  readonly #attempts = new Map<string, Attempt>()

  constructor(private readonly deps: McpSignInDeps) {}

  /** Whether a URL server wants a sign-in: it answers an unauthenticated MCP `initialize` with 401. */
  async discover(url: string): Promise<{ needsSignIn: boolean }> {
    return { needsSignIn: (await probe(url)) !== null }
  }

  /** Starts a sign-in for a saved URL server; a running attempt for the same server is cancelled. */
  async start(serverId: string): Promise<McpSignInAttempt> {
    const server = (await this.deps.store.list()).find((entry) => entry.id === serverId)
    if (!server) throw new HostMcpError('mcp_server_gone')
    if (server.transport.type !== 'http') throw new HostMcpError('mcp_sign_in_not_url')
    const serverUrl = server.transport.url
    for (const [attemptId, attempt] of this.#attempts) {
      if (attempt.serverId === serverId) this.cancel(attemptId)
    }

    const challenge = await probe(serverUrl)
    const attemptId = randomUUID()
    const state = randomBytes(24).toString('base64url')
    const callback = await listenOnLoopback()
    const redirectUrl = `http://127.0.0.1:${callback.port}/callback`
    const provider = new AttemptProvider(redirectUrl, state, this.deps.openExternal)
    const authOptions = {
      serverUrl,
      ...(challenge?.resourceMetadataUrl ? { resourceMetadataUrl: challenge.resourceMetadataUrl } : {}),
      ...(challenge?.scope ? { scope: challenge.scope } : {}),
    }

    let settle!: (outcome: McpSignInOutcome) => void
    const done = new Promise<McpSignInOutcome>((resolve) => {
      settle = resolve
    })
    let finished = false
    const timer = setTimeout(
      () => finish({ ok: false, code: 'mcp_sign_in_timeout' }),
      this.deps.timeoutMs ?? DEFAULT_TIMEOUT_MS
    )
    const finish = (outcome: McpSignInOutcome) => {
      if (finished) return
      finished = true
      clearTimeout(timer)
      callback.server.close()
      callback.server.closeAllConnections()
      this.#attempts.delete(attemptId)
      settle(outcome)
    }
    this.#attempts.set(attemptId, { serverId, finish })

    const save = async () => {
      const tokens = provider.savedTokens!
      const discovery = provider.savedDiscovery
      const resource = await selectResourceURL(serverUrl, provider, discovery?.resourceMetadata)
      const oauth: HostMcpOAuthState = {
        clientInformation: provider.savedClient,
        tokens,
        ...(tokens.expires_in !== undefined
          ? { expiresAt: (this.deps.now ?? Date.now)() + tokens.expires_in * 1000 }
          : {}),
        ...(discovery
          ? {
              authorizationServerUrl: discovery.authorizationServerUrl,
              authorizationServerMetadata: discovery.authorizationServerMetadata,
            }
          : {}),
        ...(resource ? { resource: resource.href } : {}),
      }
      await this.deps.store.setOAuth(serverId, oauth)
    }

    callback.server.on('request', (request, response) => {
      const url = new URL(request.url ?? '/', redirectUrl)
      if (url.pathname !== '/callback') {
        response.writeHead(404).end()
        return
      }
      const reply = (status: number, text: string) => {
        response.writeHead(status, { 'content-type': 'text/plain; charset=utf-8' }).end(text)
      }
      if (finished || url.searchParams.get('state') !== state) {
        reply(400, 'This sign-in link is no longer valid.')
        return
      }
      const error = url.searchParams.get('error')
      const code = url.searchParams.get('code')
      if (error || !code) {
        reply(400, 'Sign-in was not completed. You can close this tab.')
        finish({ ok: false, code: 'mcp_sign_in_denied', ...(error ? { message: error } : {}) })
        return
      }
      void (async () => {
        try {
          await auth(provider, { ...authOptions, authorizationCode: code })
          await save()
          reply(200, 'Signed in. You can close this tab.')
          finish({ ok: true })
        } catch (exchangeError) {
          reply(500, 'Sign-in failed. You can close this tab.')
          finish({ ok: false, code: 'mcp_sign_in_failed', message: errorMessage(exchangeError) })
        }
      })()
    })

    try {
      const result = await auth(provider, authOptions)
      if (result === 'AUTHORIZED') {
        await save()
        finish({ ok: true })
      }
    } catch (error) {
      finish({ ok: false, code: 'mcp_sign_in_failed', message: errorMessage(error) })
      throw new HostMcpError('mcp_sign_in_failed', errorMessage(error))
    }
    return { attemptId, serverId, authorizeUrl: provider.authorizeUrl ?? '', done }
  }

  cancel(attemptId: string): void {
    this.#attempts.get(attemptId)?.finish({ ok: false, code: 'mcp_sign_in_cancelled' })
  }

  /** Forgets Noop's tokens for the server. */
  async signOut(serverId: string): Promise<void> {
    for (const [attemptId, attempt] of this.#attempts) {
      if (attempt.serverId === serverId) this.cancel(attemptId)
    }
    await this.deps.store.setOAuth(serverId, null)
  }
}

/** One attempt's in-memory OAuth state, as the SDK's `auth()` reads and writes it. */
class AttemptProvider implements OAuthClientProvider {
  savedClient: OAuthClientInformationMixed | undefined
  savedTokens: OAuthTokens | undefined
  savedDiscovery: OAuthDiscoveryState | undefined
  authorizeUrl: string | undefined
  #codeVerifier: string | undefined

  constructor(
    readonly redirectUrl: string,
    private readonly stateValue: string,
    private readonly openExternal: (url: string) => Promise<void> | void
  ) {}

  get clientMetadata(): OAuthClientMetadata {
    return {
      client_name: 'Noop',
      redirect_uris: [this.redirectUrl],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    }
  }

  state() {
    return this.stateValue
  }

  clientInformation() {
    return this.savedClient
  }

  saveClientInformation(information: OAuthClientInformationMixed) {
    this.savedClient = information
  }

  tokens() {
    return this.savedTokens
  }

  saveTokens(tokens: OAuthTokens) {
    this.savedTokens = tokens
  }

  async redirectToAuthorization(authorizationUrl: URL) {
    this.authorizeUrl = authorizationUrl.href
    await this.openExternal(authorizationUrl.href)
  }

  saveCodeVerifier(codeVerifier: string) {
    this.#codeVerifier = codeVerifier
  }

  codeVerifier() {
    if (!this.#codeVerifier) throw new Error('No PKCE code verifier for this attempt.')
    return this.#codeVerifier
  }

  saveDiscoveryState(state: OAuthDiscoveryState) {
    this.savedDiscovery = state
  }

  discoveryState() {
    return this.savedDiscovery
  }

  invalidateCredentials(scope: 'all' | 'client' | 'tokens' | 'verifier' | 'discovery') {
    if (scope === 'all' || scope === 'client') this.savedClient = undefined
    if (scope === 'all' || scope === 'tokens') this.savedTokens = undefined
    if (scope === 'all' || scope === 'verifier') this.#codeVerifier = undefined
    if (scope === 'all' || scope === 'discovery') this.savedDiscovery = undefined
  }
}

/** Sends an unauthenticated MCP `initialize`; returns the 401 challenge, or null when no sign-in is asked for. */
async function probe(url: string): Promise<{ resourceMetadataUrl?: URL; scope?: string } | null> {
  let response: Response
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: LATEST_PROTOCOL_VERSION,
          capabilities: {},
          clientInfo: { name: 'noop', version: '1' },
        },
      }),
    })
  } catch (error) {
    throw new HostMcpError('mcp_sign_in_failed', errorMessage(error))
  }
  await response.body?.cancel().catch(() => undefined)
  if (response.status !== 401) return null
  const { resourceMetadataUrl, scope } = extractWWWAuthenticateParams(response)
  return { ...(resourceMetadataUrl ? { resourceMetadataUrl } : {}), ...(scope ? { scope } : {}) }
}

function listenOnLoopback(): Promise<{ server: Server; port: number }> {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      resolve({ server, port: (server.address() as AddressInfo).port })
    })
  })
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
