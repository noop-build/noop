import assert from 'node:assert/strict'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { spawn } from 'node:child_process'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import type { SessionMcpResolver } from '@noop-build/agent-runtime-contracts' with { 'resolution-mode': 'import' }
import type { HostMcpCredentials, HostMcpOAuthState, HostMcpServer } from './mcp/types'
import { resolveNoopHome } from '../core/noop-home'
import { AppServerClient } from '../app-server-daemon/client'
import { startAppServerDaemon, type AppServerDaemon, type StartRuntimeHost } from '../app-server-daemon/daemon'
import { HostMcpRelay, hostMcpServersForSession, MCP_BRIDGE_AUTHORIZATION_ENV } from './mcp/relay'
import type { AppServerRuntimeConfig } from '../app-server-daemon/protocol'

function server(overrides: Partial<HostMcpServer> & Pick<HostMcpServer, 'id' | 'name' | 'transport'>): HostMcpServer {
  return {
    auth: 'none',
    agentsOff: [],
    workspaces: { later: true, on: [], off: [] },
    sharedProcess: false,
    createdAt: '2026-11-27T00:00:00.000Z',
    updatedAt: '2026-11-27T00:00:00.000Z',
    ...overrides,
  }
}

const docs = server({ id: 'srv-docs', name: 'docs', auth: 'headers', transport: { type: 'http', url: 'https://mcp.example.com/mcp', headerKeys: ['X-Api-Key'] } })
const open = server({ id: 'srv-open', name: 'open', transport: { type: 'http', url: 'https://open.example.com/mcp', headerKeys: [] } })
const files = server({
  id: 'srv-files',
  name: 'files',
  transport: { type: 'stdio', command: 'files-mcp', args: ['--ro'], env: { MODE: 'ro' }, secretEnvKeys: ['FILES_TOKEN'] },
})
const credentials: HostMcpCredentials = {
  'srv-docs': { headers: { 'X-Api-Key': 'saved-secret' } },
  'srv-files': { env: { FILES_TOKEN: 'file-secret' } },
}
const relay = { url: 'http://127.0.0.1:4321', token: 'relay-token' }
const noopCli = { command: '/usr/bin/node', args: ['/app/noop.mjs'], env: { ELECTRON_RUN_AS_NODE: '1' } }

const names = (servers: Array<{ name: string }>) => servers.map((entry) => entry.name)

test('a session gets the host servers on for its agent and workspace, minus names its agent defines, and a bot unless it switched them off', () => {
  const resolve = (input: Partial<Parameters<typeof hostMcpServersForSession>[0]> = {}) =>
    hostMcpServersForSession({
      servers: [docs, open, files],
      credentials,
      relay,
      harnessId: 'codex',
      workspaceKey: 'project-a',
      bot: null,
      agentServerNames: new Set(),
      httpSupported: true,
      noopCli,
      ...input,
    })
  assert.deepEqual(names(resolve()), ['docs', 'open', 'files'])
  // Switched off for this agent.
  assert.deepEqual(names(resolve({ servers: [{ ...docs, agentsOff: ['codex'] }, open] })), ['open'])
  assert.deepEqual(names(resolve({ servers: [{ ...docs, agentsOff: ['claude'] }] })), ['docs'])
  // Workspace choices: listed on, listed off, and new workspaces by `later`.
  const onlyA = { ...docs, workspaces: { later: false, on: ['project-a'], off: [] } }
  assert.deepEqual(names(resolve({ servers: [onlyA] })), ['docs'])
  assert.deepEqual(names(resolve({ servers: [onlyA], workspaceKey: 'folder:/tmp/x' })), [])
  const notA = { ...docs, workspaces: { later: true, on: [], off: ['project-a'] } }
  assert.deepEqual(names(resolve({ servers: [notA] })), [])
  assert.deepEqual(names(resolve({ servers: [notA], workspaceKey: 'folder:/tmp/x' })), ['docs'])
  // The agent's own server of the same name wins.
  assert.deepEqual(names(resolve({ agentServerNames: new Set(['docs']) })), ['open', 'files'])
  // Bots get them unless switched off.
  assert.deepEqual(names(resolve({ bot: {} })), ['docs', 'open', 'files'])
  assert.deepEqual(names(resolve({ bot: { hostMcpServers: false } })), [])
  assert.deepEqual(names(resolve({ bot: { hostMcpServers: true } })), ['docs', 'open', 'files'])

  const [relayed, direct, stdio] = resolve()
  assert.deepEqual(relayed, {
    type: 'http',
    name: 'docs',
    url: 'http://127.0.0.1:4321/mcp-servers/srv-docs',
    headers: { Authorization: 'Bearer relay-token' },
  })
  assert.ok(!JSON.stringify(relayed).includes('saved-secret'))
  assert.deepEqual(direct, { type: 'http', name: 'open', url: 'https://open.example.com/mcp', headers: {} })
  assert.deepEqual(stdio, { type: 'stdio', name: 'files', command: 'files-mcp', args: ['--ro'], env: { MODE: 'ro', FILES_TOKEN: 'file-secret' } })
})

test('an agent that cannot take URL servers gets every server over stdio: URL servers and shared commands through the bridge, relayed ones to the relay', () => {
  const shared = { ...files, sharedProcess: true }
  const sessionServers = hostMcpServersForSession({
    servers: [docs, open, shared],
    credentials,
    relay,
    harnessId: 'hermes',
    workspaceKey: 'project-a',
    bot: null,
    agentServerNames: new Set(),
    httpSupported: false,
    noopCli,
  })
  assert.deepEqual(sessionServers, [
    {
      type: 'stdio',
      name: 'docs',
      command: '/usr/bin/node',
      args: ['/app/noop.mjs', 'mcp-bridge', 'http://127.0.0.1:4321/mcp-servers/srv-docs'],
      env: { ELECTRON_RUN_AS_NODE: '1', [MCP_BRIDGE_AUTHORIZATION_ENV]: 'Bearer relay-token' },
    },
    {
      type: 'stdio',
      name: 'open',
      command: '/usr/bin/node',
      args: ['/app/noop.mjs', 'mcp-bridge', 'https://open.example.com/mcp'],
      env: { ELECTRON_RUN_AS_NODE: '1' },
    },
    {
      type: 'stdio',
      name: 'files',
      command: '/usr/bin/node',
      args: ['/app/noop.mjs', 'mcp-bridge', 'http://127.0.0.1:4321/mcp-servers/srv-files'],
      env: { ELECTRON_RUN_AS_NODE: '1', [MCP_BRIDGE_AUTHORIZATION_ENV]: 'Bearer relay-token' },
    },
  ])
  assert.ok(!JSON.stringify(sessionServers[2]).includes('file-secret'))
  // The saved header never reaches the agent; only the relay token does.
  assert.ok(!JSON.stringify(sessionServers[0]).includes('saved-secret'))
  assert.ok(!JSON.stringify(sessionServers[0]).includes('mcp.example.com'))
})

type Seen = { method: string; url: string; authorization: string | null; apiKey: string | null; sessionId: string | null }

/**
 * A stand-in MCP server that answers only requests carrying its credential
 * (`X-Api-Key: saved-secret`, or the current OAuth access token): JSON for
 * initialize, an SSE stream for tools/list. `/token` refreshes OAuth tokens.
 */
async function startUpstream() {
  const seen: Seen[] = []
  let accessToken = 'old-access'
  const upstream = http.createServer(async (request, response) => {
    let body = ''
    for await (const chunk of request) body += chunk
    if (request.url === '/token') {
      const form = new URLSearchParams(body)
      assert.equal(form.get('grant_type'), 'refresh_token')
      assert.equal(form.get('refresh_token'), 'refresh-1')
      accessToken = 'new-access'
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ access_token: 'new-access', token_type: 'Bearer', expires_in: 3600, refresh_token: 'refresh-2' }))
      return
    }
    seen.push({
      method: request.method ?? '',
      url: request.url ?? '',
      authorization: request.headers.authorization ?? null,
      apiKey: (request.headers['x-api-key'] as string | undefined) ?? null,
      sessionId: (request.headers['mcp-session-id'] as string | undefined) ?? null,
    })
    const allowed = request.headers['x-api-key'] === 'saved-secret' || request.headers.authorization === `Bearer ${accessToken}`
    if (!allowed) return void response.writeHead(401).end()
    const message = JSON.parse(body) as { id: number; method: string }
    if (message.method === 'initialize') {
      response.writeHead(200, { 'content-type': 'application/json', 'mcp-session-id': 'session-1' })
      response.end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result: { serverInfo: { name: 'upstream' } } }))
      return
    }
    response.writeHead(200, { 'content-type': 'text/event-stream' })
    response.write(`event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/progress' })}\n\n`)
    setTimeout(() => {
      response.end(`event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: message.id, result: { tools: [] } })}\n\n`)
    }, 20)
  })
  await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve))
  return { url: `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`, seen, close: () => upstream.close() }
}

function post(url: string, token: string, body: unknown, headers: Record<string, string> = {}) {
  return fetch(url, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers },
    body: JSON.stringify(body),
  })
}

test('the relay forwards with the saved header in place of its token, streams SSE, passes the MCP session id, and refuses a wrong token or unknown server', async () => {
  const upstream = await startUpstream()
  const relayServer = new HostMcpRelay({
    servers: () => [
      { ...docs, transport: { type: 'http', url: `${upstream.url}/mcp`, headerKeys: ['X-Api-Key'] } },
      { ...open, transport: { type: 'http', url: `${upstream.url}/mcp`, headerKeys: [] } },
    ],
    credentials: () => credentials,
    onOAuthRefreshed: () => assert.fail('no OAuth server here'),
    onOAuthRejected: () => assert.fail('no OAuth server here'),
  })
  await relayServer.start()
  try {
    const endpoint = `${relayServer.url}/mcp-servers/srv-docs`
    const init = await post(endpoint, relayServer.token, { jsonrpc: '2.0', id: 1, method: 'initialize' })
    assert.equal(init.status, 200)
    assert.equal(init.headers.get('mcp-session-id'), 'session-1')
    assert.deepEqual(await init.json(), { jsonrpc: '2.0', id: 1, result: { serverInfo: { name: 'upstream' } } })

    const list = await post(endpoint, relayServer.token, { jsonrpc: '2.0', id: 2, method: 'tools/list' }, { 'mcp-session-id': 'session-1' })
    assert.equal(list.headers.get('content-type'), 'text/event-stream')
    const events = await list.text()
    assert.match(events, /notifications\/progress/)
    assert.match(events, /"tools":\[\]/)
    assert.deepEqual(upstream.seen.map(({ method, url, authorization, apiKey, sessionId }) => ({ method, url, authorization, apiKey, sessionId })), [
      { method: 'POST', url: '/mcp', authorization: null, apiKey: 'saved-secret', sessionId: null },
      { method: 'POST', url: '/mcp', authorization: null, apiKey: 'saved-secret', sessionId: 'session-1' },
    ])

    const wrong = await post(endpoint, 'not-the-token', { jsonrpc: '2.0', id: 3, method: 'initialize' })
    assert.equal(wrong.status, 401)
    assert.deepEqual(await wrong.json(), { error: 'unauthorized' })
    const unknown = await post(`${relayServer.url}/mcp-servers/nope`, relayServer.token, {})
    assert.equal(unknown.status, 404)
    const notRelayed = await post(`${relayServer.url}/mcp-servers/srv-open`, relayServer.token, {})
    assert.equal(notRelayed.status, 404)
    assert.equal(upstream.seen.length, 2)
  } finally {
    relayServer.close()
    upstream.close()
  }
})

test('noop mcp-bridge pumps stdio MCP messages to a URL server through the relay, with the token from its env', async () => {
  const upstream = await startUpstream()
  const relayServer = new HostMcpRelay({
    servers: () => [{ ...docs, transport: { type: 'http', url: `${upstream.url}/mcp`, headerKeys: ['X-Api-Key'] } }],
    credentials: () => credentials,
    onOAuthRefreshed: () => assert.fail('no OAuth server here'),
    onOAuthRejected: () => assert.fail('no OAuth server here'),
  })
  await relayServer.start()
  const bridge = spawn(process.execPath, [path.join(__dirname, '..', '..', 'bin', 'noop.mjs'), 'mcp-bridge', `${relayServer.url}/mcp-servers/srv-docs`], {
    env: { ...process.env, [MCP_BRIDGE_AUTHORIZATION_ENV]: `Bearer ${relayServer.token}` },
    stdio: ['pipe', 'pipe', 'inherit'],
  })
  try {
    const lines: Array<{ id?: number; method?: string; result?: unknown }> = []
    let buffer = ''
    const waiters: Array<() => void> = []
    bridge.stdout.on('data', (chunk: Buffer) => {
      buffer += chunk.toString('utf8')
      let newline: number
      while ((newline = buffer.indexOf('\n')) >= 0) {
        lines.push(JSON.parse(buffer.slice(0, newline)))
        buffer = buffer.slice(newline + 1)
        for (const wake of waiters.splice(0)) wake()
      }
    })
    const answer = async (id: number) => {
      while (!lines.some((line) => line.id === id)) await new Promise<void>((resolve) => waiters.push(resolve))
      return lines.find((line) => line.id === id)
    }
    bridge.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} })}\n`)
    assert.deepEqual(await answer(1), { jsonrpc: '2.0', id: 1, result: { serverInfo: { name: 'upstream' } } })
    bridge.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'search', arguments: {} } })}\n`)
    assert.deepEqual(await answer(2), { jsonrpc: '2.0', id: 2, result: { tools: [] } })
    // The SSE answer's notification came through too.
    assert.ok(lines.some((line) => line.method === 'notifications/progress'))
    // The upstream saw the saved header, never the relay token; the second request kept the MCP session.
    assert.deepEqual(upstream.seen.map(({ authorization, apiKey, sessionId }) => ({ authorization, apiKey, sessionId })), [
      { authorization: null, apiKey: 'saved-secret', sessionId: null },
      { authorization: null, apiKey: 'saved-secret', sessionId: 'session-1' },
    ])
    const exited = new Promise<number | null>((resolve) => bridge.once('exit', resolve))
    bridge.stdin.end()
    assert.equal(await exited, 0)
  } finally {
    bridge.kill()
    relayServer.close()
    upstream.close()
  }
})

test('the relay refreshes an OAuth server token the upstream refuses, retries once, and reports the new tokens', async () => {
  const upstream = await startUpstream()
  const oauthServer = server({ id: 'srv-oauth', name: 'oauth', auth: 'oauth', transport: { type: 'http', url: `${upstream.url}/mcp`, headerKeys: [] } })
  let oauthCredentials: HostMcpCredentials = {
    'srv-oauth': {
      oauth: {
        clientInformation: { client_id: 'client-1', token_endpoint_auth_method: 'none' },
        tokens: { access_token: 'stale-access', token_type: 'Bearer', refresh_token: 'refresh-1' },
        authorizationServerUrl: upstream.url,
        authorizationServerMetadata: {
          issuer: upstream.url,
          authorization_endpoint: `${upstream.url}/authorize`,
          token_endpoint: `${upstream.url}/token`,
          response_types_supported: ['code'],
        },
      },
    },
  }
  const refreshed: Array<{ serverId: string; oauth: HostMcpOAuthState }> = []
  const relayServer = new HostMcpRelay({
    servers: () => [oauthServer],
    credentials: () => oauthCredentials,
    onOAuthRefreshed: (serverId, oauth) => {
      refreshed.push({ serverId, oauth })
      oauthCredentials = { ...oauthCredentials, [serverId]: { oauth } }
    },
    onOAuthRejected: () => assert.fail('the refreshed token was accepted'),
  })
  await relayServer.start()
  try {
    const response = await post(`${relayServer.url}/mcp-servers/srv-oauth`, relayServer.token, { jsonrpc: '2.0', id: 1, method: 'initialize' })
    assert.equal(response.status, 200)
    assert.deepEqual(
      upstream.seen.map((entry) => entry.authorization),
      ['Bearer stale-access', 'Bearer new-access']
    )
    assert.equal(refreshed.length, 1)
    assert.equal(refreshed[0]!.serverId, 'srv-oauth')
    assert.deepEqual(refreshed[0]!.oauth.tokens, { access_token: 'new-access', token_type: 'Bearer', expires_in: 3600, refresh_token: 'refresh-2' })
    assert.ok((refreshed[0]!.oauth.expiresAt ?? 0) > Date.now())
  } finally {
    relayServer.close()
    upstream.close()
  }
})

type DaemonFixture = {
  root: string
  workspace: string
  client: AppServerClient
  daemon: AppServerDaemon
  resolveSessionMcpServers: SessionMcpResolver
  hostsStarted: () => number
  writeServers: (servers: HostMcpServer[]) => Promise<void>
}

/** A daemon over a fresh NOOP_HOME with a stand-in runtime host, configured with one project and `hostMcpCredentials`. */
async function withDaemon(servers: HostMcpServer[], hostMcpCredentials: HostMcpCredentials, run: (fixture: DaemonFixture) => Promise<void>, idleShutdownMs?: number) {
  const root = await realpath(await mkdtemp(path.join(process.platform === 'win32' ? os.tmpdir() : '/tmp', 'noopd-')))
  try {
    const home = resolveNoopHome({ env: { NOOP_HOME: root }, homePath: root })
    const workspace = path.join(root, 'work')
    await mkdir(workspace, { recursive: true })
    await mkdir(path.join(root, 'mcp'), { recursive: true })
    const writeServers = (list: HostMcpServer[]) => writeFile(path.join(root, 'mcp', 'servers.v1.json'), JSON.stringify({ version: 1, servers: list }))
    await writeServers(servers)
    let resolveSessionMcpServers: SessionMcpResolver | null = null
    let hostsStarted = 0
    const startRuntimeHost: StartRuntimeHost = async (input) => {
      hostsStarted += 1
      resolveSessionMcpServers = input.resolveSessionMcpServers
      // An App Server with no threads.
      const request = async ({ id }: { id: unknown }) => ({ jsonrpc: '2.0', id, result: { threads: [] } })
      const createInProcessClient = () => ({ request, notify: async () => {}, waitForEvents: async () => {}, close: async () => {} }) as never
      return { createInProcessClient, shutdown: async () => {} }
    }
    const daemon = await startAppServerDaemon({ home, startRuntimeHost, idleShutdownMs })
    const client = await AppServerClient.connect(home.run.appServerSocket)
    const config: AppServerRuntimeConfig = {
      driver: { driverId: 'pi', binary: '/bin/false', binarySha256: '0'.repeat(64), home: path.join(root, 'pi') },
      additionalDrivers: [],
      universalDrivers: [],
      projects: [{ projectId: 'project-a', workspaceRoot: workspace }],
      environment: { ...(process.env as Record<string, string>) },
      aiMemoryEnabled: false,
      hostMcpCredentials,
      host: {
        availableAgentIds: [],
        codexDefaultAccountRef: null,
        claudeDefaultAccountRef: null,
        claudeModels: {},
        cliModels: {},
        defaultModelRefs: {},
        projects: [],
        productBffUrl: null,
      },
    }
    try {
      await client.request('runtime/configure', { config })
      await run({ root, workspace, client, daemon, resolveSessionMcpServers: resolveSessionMcpServers!, hostsStarted: () => hostsStarted, writeServers })
    } finally {
      client.close()
      await daemon.close('test')
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

test('the daemon resolves a session from servers.v1.json and the credentials Desktop sends, and takes new credentials without a runtime restart', async () => {
  const upstream = await startUpstream()
  try {
    const relayedDocs = { ...docs, transport: { type: 'http' as const, url: `${upstream.url}/mcp`, headerKeys: ['X-Api-Key'] } }
    await withDaemon([relayedDocs], { 'srv-docs': { headers: { 'X-Api-Key': 'wrong-secret' } } }, async ({ workspace, client, resolveSessionMcpServers, hostsStarted }) => {
      const sessionServers = await resolveSessionMcpServers({ harnessId: 'stand-in-agent', workspaceRoot: workspace })
      assert.equal(sessionServers.length, 1)
      const docsServer = sessionServers[0]!
      assert.equal(docsServer.type, 'http')
      if (docsServer.type !== 'http') return
      assert.match(docsServer.url, /^http:\/\/127\.0\.0\.1:\d+\/mcp-servers\/srv-docs$/)
      const token = docsServer.headers.Authorization!.replace('Bearer ', '')

      const refused = await post(docsServer.url, token, { jsonrpc: '2.0', id: 1, method: 'initialize' })
      assert.equal(refused.status, 401)
      await client.request('mcp-servers/changed', { credentials })
      const answered = await post(docsServer.url, token, { jsonrpc: '2.0', id: 1, method: 'initialize' })
      assert.equal(answered.status, 200)
      assert.deepEqual(upstream.seen.map((entry) => entry.apiKey), ['wrong-secret', 'saved-secret'])
      assert.equal(hostsStarted(), 1)
      assert.deepEqual(await client.request('mcp-servers/for-session', { harnessId: 'stand-in-agent', cwd: workspace }), {
        names: [docsServer.name],
      })
      // A bot's folder gets them unless the bot switched them off, like its sessions.
      const botFolder = async (input: { name: string; hostMcpServers?: boolean }) => {
        const bot = await client.request('bot/create', { input: { harness: 'codex', createdBy: 'user', ...input } })
        return (await client.request('bot/folder', { botId: bot.botId })).root
      }
      const withDefault = await botFolder({ name: 'Default bot' })
      const switchedOff = await botFolder({ name: 'Quiet bot', hostMcpServers: false })
      assert.deepEqual(await client.request('mcp-servers/for-session', { harnessId: 'stand-in-agent', cwd: withDefault }), { names: ['docs'] })
      assert.deepEqual(await client.request('mcp-servers/for-session', { harnessId: 'stand-in-agent', cwd: switchedOff }), { names: [] })
    })
  } finally {
    upstream.close()
  }
})

test('a shared command server runs once in the daemon, serves several agents over the relay with their own request ids, and stops when sharing is switched off', async () => {
  const fixture = path.join(__dirname, 'mcp-stdio-fixture.mjs')
  const shared = server({
    id: 'srv-shared',
    name: 'shared',
    sharedProcess: true,
    transport: { type: 'stdio', command: process.execPath, args: [fixture], env: {}, secretEnvKeys: ['FIXTURE_TOKEN'] },
  })
  const sharedCredentials: HostMcpCredentials = { 'srv-shared': { env: { FIXTURE_TOKEN: 'fixture-secret' } } }
  await withDaemon([shared], sharedCredentials, async ({ workspace, client, resolveSessionMcpServers, writeServers }) => {
    const [entry] = await resolveSessionMcpServers({ harnessId: 'stand-in-agent', workspaceRoot: workspace })
    assert.equal(entry?.type, 'http')
    if (entry?.type !== 'http') return
    assert.match(entry.url, /^http:\/\/127\.0\.0\.1:\d+\/mcp-servers\/srv-shared$/)
    assert.ok(!JSON.stringify(entry).includes('fixture-secret'))

    const wrong = await post(entry.url, 'not-the-token', { jsonrpc: '2.0', id: 0, method: 'initialize' })
    assert.equal(wrong.status, 401)

    // Two agents: each initializes and calls the tool with the same JSON-RPC ids (both clients count from 0).
    const agents = [new Client({ name: 'agent-1', version: '1' }), new Client({ name: 'agent-2', version: '1' })]
    try {
      await Promise.all(agents.map((agent) => agent.connect(new StreamableHTTPClientTransport(new URL(entry.url), { requestInit: { headers: entry.headers } }))))
      const [one, two] = await Promise.all(
        agents.map(async (agent, index) => {
          const result = (await agent.callTool({ name: 'whoami', arguments: { text: `agent-${index + 1}` } })) as { content: Array<{ text: string }> }
          return result.content[0]!.text.split(':')
        })
      )
      assert.deepEqual(one!.slice(1), ['agent-1', 'fixture-secret'])
      assert.deepEqual(two!.slice(1), ['agent-2', 'fixture-secret'])
      // One child answered both, and the second initialize never reached it (it refuses a second one).
      assert.equal(one![0], two![0])
      const pid = Number(one![0])
      assert.doesNotThrow(() => process.kill(pid, 0))

      await writeServers([{ ...shared, sharedProcess: false }])
      await client.request('mcp-servers/changed', { credentials: sharedCredentials })
      assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' })
      assert.deepEqual(await resolveSessionMcpServers({ harnessId: 'stand-in-agent', workspaceRoot: workspace }), [
        { type: 'stdio', name: 'shared', command: process.execPath, args: [fixture], env: { FIXTURE_TOKEN: 'fixture-secret' } },
      ])
    } finally {
      await Promise.all(agents.map((agent) => agent.close()))
    }
  })
})

test('idle shutdown waits for the shared MCP child to exit', { timeout: 8_000 }, async () => {
  const fixture = path.join(__dirname, 'mcp-stdio-fixture.mjs')
  const shared = server({
    id: 'srv-shared', name: 'shared', sharedProcess: true,
    transport: { type: 'stdio', command: process.execPath, args: [fixture, '--slow-exit'], env: {}, secretEnvKeys: [] },
  })
  await withDaemon([shared], {}, async ({ workspace, client, daemon, resolveSessionMcpServers }) => {
    const [entry] = await resolveSessionMcpServers({ harnessId: 'stand-in-agent', workspaceRoot: workspace })
    assert.ok(entry?.type === 'http')
    const agent = new Client({ name: 'test-agent', version: '1' })
    try {
      await agent.connect(new StreamableHTTPClientTransport(new URL(entry.url), { requestInit: { headers: entry.headers } }))
      const result = await agent.callTool({ name: 'whoami', arguments: { text: 'shared' } }) as { content: Array<{ text: string }> }
      const pid = Number(result.content[0]!.text.split(':')[0])
      assert.doesNotThrow(() => process.kill(pid, 0))

      client.close()
      assert.deepEqual(await daemon.closed, { drained: true })
      assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' })
    } finally {
      await agent.close()
    }
  }, 50)
})
