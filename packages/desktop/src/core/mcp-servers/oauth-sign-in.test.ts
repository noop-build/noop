import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer, type IncomingMessage } from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { McpOAuthSignIn } from './oauth-sign-in'
import { HostMcpServerStore } from './store'

const fakeSafeStorage = {
  isEncryptionAvailable: () => true,
  encryptString: (value: string) => Buffer.from(Buffer.from(value).toString('base64')),
  decryptString: (value: Buffer) => Buffer.from(value.toString(), 'base64').toString(),
}

async function body(request: IncomingMessage): Promise<string> {
  let text = ''
  for await (const chunk of request) text += chunk
  return text
}

/** An MCP resource server that is also its own OAuth authorization server. */
async function startFakeServer() {
  const clients = new Map<string, string[]>()
  const codes = new Map<string, { challenge: string; clientId: string; redirectUri: string; resource: string | null }>()
  const accessToken = randomBytes(16).toString('hex')
  const seen = { registered: false, pkceVerified: false, tokenResource: null as string | null }
  const server = createServer(async (request, response) => {
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    const url = new URL(request.url!, base)
    const json = (status: number, value: unknown, headers: Record<string, string> = {}) =>
      response.writeHead(status, { 'content-type': 'application/json', ...headers }).end(JSON.stringify(value))

    if (url.pathname === '/mcp') {
      if (request.headers.authorization === `Bearer ${accessToken}`) return json(200, { jsonrpc: '2.0', id: 1, result: {} })
      return json(401, { error: 'unauthorized' }, {
        'www-authenticate': `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource/mcp"`,
      })
    }
    if (url.pathname === '/.well-known/oauth-protected-resource/mcp') {
      return json(200, { resource: `${base}/mcp`, authorization_servers: [base] })
    }
    if (url.pathname === '/.well-known/oauth-authorization-server') {
      return json(200, {
        issuer: base,
        authorization_endpoint: `${base}/authorize`,
        token_endpoint: `${base}/token`,
        registration_endpoint: `${base}/register`,
        response_types_supported: ['code'],
        grant_types_supported: ['authorization_code', 'refresh_token'],
        code_challenge_methods_supported: ['S256'],
        token_endpoint_auth_methods_supported: ['none'],
      })
    }
    if (url.pathname === '/register' && request.method === 'POST') {
      const metadata = JSON.parse(await body(request))
      const clientId = randomBytes(8).toString('hex')
      clients.set(clientId, metadata.redirect_uris)
      seen.registered = true
      return json(201, { ...metadata, client_id: clientId })
    }
    if (url.pathname === '/authorize') {
      const clientId = url.searchParams.get('client_id')!
      const redirectUri = url.searchParams.get('redirect_uri')!
      assert.ok(clients.get(clientId)?.includes(redirectUri), 'redirect_uri was registered')
      assert.equal(url.searchParams.get('code_challenge_method'), 'S256')
      const code = randomBytes(8).toString('hex')
      codes.set(code, {
        challenge: url.searchParams.get('code_challenge')!,
        clientId,
        redirectUri,
        resource: url.searchParams.get('resource'),
      })
      const target = new URL(redirectUri)
      target.searchParams.set('code', code)
      target.searchParams.set('state', url.searchParams.get('state')!)
      return response.writeHead(302, { location: target.href }).end()
    }
    if (url.pathname === '/token' && request.method === 'POST') {
      const form = new URLSearchParams(await body(request))
      const grant = codes.get(form.get('code') ?? '')
      if (!grant || form.get('grant_type') !== 'authorization_code') return json(400, { error: 'invalid_grant' })
      const verifier = form.get('code_verifier') ?? ''
      const challenge = createHash('sha256').update(verifier).digest('base64url')
      if (challenge !== grant.challenge || form.get('redirect_uri') !== grant.redirectUri || form.get('client_id') !== grant.clientId) {
        return json(400, { error: 'invalid_grant' })
      }
      seen.pkceVerified = true
      seen.tokenResource = form.get('resource')
      codes.delete(form.get('code')!)
      return json(200, { access_token: accessToken, token_type: 'Bearer', expires_in: 3600, refresh_token: 'refresh-1' })
    }
    response.writeHead(404).end()
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  return { base, accessToken, seen, close: () => new Promise<void>((resolve) => server.close(() => resolve())) }
}

test('sign-in round trip: discovery, registration, PKCE code exchange, tokens saved', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'mcp-oauth-'))
  const fake = await startFakeServer()
  try {
    const store = new HostMcpServerStore(
      { servers: path.join(dir, 'servers.v1.json'), credentials: path.join(dir, 'credentials.v1.enc') },
      fakeSafeStorage
    )
    const server = await store.add({ name: 'fake', transport: { type: 'http', url: `${fake.base}/mcp`, headers: {} } })
    // The browser: follow the authorize redirect to the loopback callback.
    const openExternal = (authorizeUrl: string) => {
      void (async () => {
        const redirect = await fetch(authorizeUrl, { redirect: 'manual' })
        await fetch(redirect.headers.get('location')!)
      })()
    }
    const signIn = new McpOAuthSignIn({ store, openExternal, now: () => 1_000 })

    assert.deepEqual(await signIn.discover(`${fake.base}/mcp`), { needsSignIn: true })

    const attempt = await signIn.start(server.id)
    assert.ok(attempt.authorizeUrl.startsWith(`${fake.base}/authorize?`))
    assert.deepEqual(await attempt.done, { ok: true })
    assert.deepEqual(fake.seen, { registered: true, pkceVerified: true, tokenResource: `${fake.base}/mcp` })

    const oauth = (await store.readCredentials())[server.id]!.oauth!
    assert.deepEqual(oauth.tokens, {
      access_token: fake.accessToken,
      token_type: 'Bearer',
      expires_in: 3600,
      refresh_token: 'refresh-1',
    })
    assert.equal(oauth.expiresAt, 1_000 + 3600 * 1000)
    assert.equal(oauth.resource, `${fake.base}/mcp`)
    assert.equal(oauth.authorizationServerUrl, fake.base)
    assert.equal((oauth.authorizationServerMetadata as { token_endpoint: string }).token_endpoint, `${fake.base}/token`)
    assert.ok((oauth.clientInformation as { client_id: string }).client_id)
    assert.equal((await store.list())[0]!.auth, 'oauth')

    await signIn.signOut(server.id)
    assert.equal((await store.list())[0]!.auth, 'none')
    assert.deepEqual(await store.readCredentials(), {})
  } finally {
    await fake.close()
    await rm(dir, { recursive: true, force: true })
  }
})

test('an attempt can be cancelled, and times out', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'mcp-oauth-'))
  const fake = await startFakeServer()
  try {
    const store = new HostMcpServerStore(
      { servers: path.join(dir, 'servers.v1.json'), credentials: path.join(dir, 'credentials.v1.enc') },
      fakeSafeStorage
    )
    const server = await store.add({ name: 'fake', transport: { type: 'http', url: `${fake.base}/mcp`, headers: {} } })
    const signIn = new McpOAuthSignIn({ store, openExternal: () => undefined, timeoutMs: 50 })
    const first = await signIn.start(server.id)
    signIn.cancel(first.attemptId)
    assert.deepEqual(await first.done, { ok: false, code: 'mcp_sign_in_cancelled' })
    const second = await signIn.start(server.id)
    assert.deepEqual(await second.done, { ok: false, code: 'mcp_sign_in_timeout' })
    assert.deepEqual(await store.readCredentials(), {})
  } finally {
    await fake.close()
    await rm(dir, { recursive: true, force: true })
  }
})
