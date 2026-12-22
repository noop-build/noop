import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import type { McpSignInAttempt } from './oauth-sign-in'
import { HostMcpService, type HostMcpChangedEvent } from './service'
import { HostMcpServerStore } from './store'
import type { HostMcpCredentials } from './types'

const fakeSafeStorage = {
  isEncryptionAvailable: () => true,
  encryptString: (value: string) => Buffer.from(Buffer.from(value).toString('base64')),
  decryptString: (value: Buffer) => Buffer.from(value.toString(), 'base64').toString(),
}

const SECRET = 'header-secret-value'
const ENV_SECRET = 'agent-file-secret'

async function setup(options: { needsSignIn?: boolean } = {}) {
  const home = await mkdtemp(path.join(os.tmpdir(), 'mcp-service-'))
  await writeFile(
    path.join(home, '.claude.json'),
    JSON.stringify({ mcpServers: { github: { command: 'npx', args: ['-y', 'github-mcp'], env: { GITHUB_TOKEN: ENV_SECRET } } } })
  )
  const store = new HostMcpServerStore(
    { servers: path.join(home, 'noop', 'mcp', 'servers.v1.json'), credentials: path.join(home, 'noop', 'mcp', 'credentials.v1.enc') },
    fakeSafeStorage
  )
  const notified: HostMcpCredentials[] = []
  const published: HostMcpChangedEvent[] = []
  let settle!: (outcome: Awaited<McpSignInAttempt['done']>) => void
  const service = new HostMcpService({
    store,
    signIn: {
      discover: async () => ({ needsSignIn: options.needsSignIn === true }),
      start: async (serverId) => ({
        attemptId: 'attempt-1',
        serverId,
        authorizeUrl: 'https://auth.example/authorize',
        done: new Promise((resolve) => {
          settle = resolve
        }),
      }),
      cancel: () => {},
      signOut: (serverId) => store.setOAuth(serverId, null).then(() => undefined),
    },
    notifyDaemon: async (credentials) => {
      notified.push(credentials)
    },
    publish: (event) => published.push(event),
    discoveryOptions: async () => ({ agentIds: ['claude'], homePath: home, env: {} }),
    spawnPath: async () => '',
    namesForSession: async () => [],
  })
  return { home, store, service, notified, published, settle: (outcome: Awaited<McpSignInAttempt['done']>) => settle(outcome) }
}

test('every change hands the daemon the fresh credentials and tells the renderer; no result carries a saved secret', async () => {
  const { home, service, notified, published } = await setup()
  try {
    const results: unknown[] = []
    const added = await service.add({
      name: 'docs',
      transport: { type: 'http', url: 'https://docs.example/mcp', headers: { Authorization: `Bearer ${SECRET}` } },
      workspaces: { later: false, on: ['project-a'], off: [] },
    })
    results.push(added)
    assert.deepEqual(added.server.workspaces, { later: false, on: ['project-a'], off: [] })
    assert.equal(added.needsSignIn, false)
    assert.deepEqual(notified.at(-1), { [added.server.id]: { headers: { Authorization: `Bearer ${SECRET}` } } })

    results.push(await service.setAgentEnabled(added.server.id, 'codex', false))
    results.push(await service.update(added.server.id, { name: 'docs2', transport: { type: 'http', url: 'https://docs.example/mcp', headers: { Authorization: null } } }))
    results.push(await service.list())
    results.push(await service.discover())
    assert.equal(notified.length, 3)
    assert.equal(published.length, 3)

    for (const result of results) {
      const text = JSON.stringify(result)
      assert.ok(!text.includes(SECRET) && !text.includes(ENV_SECRET), text)
    }

    await service.remove(added.server.id)
    assert.deepEqual(notified.at(-1), {})
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})

test('a headerless URL server that asks for a sign-in says so; the settled sign-in reaches the daemon and the renderer', async () => {
  const { home, service, notified, published, store, settle } = await setup({ needsSignIn: true })
  try {
    const { server, needsSignIn } = await service.add({ name: 'linear', transport: { type: 'http', url: 'https://linear.example/mcp', headers: {} } })
    assert.equal(needsSignIn, true)
    assert.deepEqual(await service.startSignIn(server.id), { attemptId: 'attempt-1', authorizeUrl: 'https://auth.example/authorize' })
    await store.setOAuth(server.id, { tokens: { access_token: 'access', token_type: 'Bearer' } })
    settle({ ok: true })
    await new Promise((resolve) => setTimeout(resolve, 20))
    assert.deepEqual(published.at(-1), { signIn: { serverId: server.id, attemptId: 'attempt-1', result: { ok: true } } })
    assert.deepEqual(notified.at(-1), { [server.id]: { oauth: { tokens: { access_token: 'access', token_type: 'Bearer' } } } })
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})

test('a relay refresh is saved without echoing mcp-servers/changed to the daemon', async () => {
  const { home, service, notified, published, store } = await setup()
  try {
    const { server } = await service.add({ name: 'linear', transport: { type: 'http', url: 'https://linear.example/mcp', headers: {} } })
    const before = notified.length
    await service.oauthRefreshed(server.id, { tokens: { access_token: 'new', token_type: 'Bearer', refresh_token: 'r2' } })
    assert.equal(notified.length, before)
    assert.deepEqual(published.at(-1), {})
    assert.deepEqual((await store.readCredentials())[server.id]!.oauth!.tokens, { access_token: 'new', token_type: 'Bearer', refresh_token: 'r2' })
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})

test('copy and move find the row by key in a fresh discovery', async () => {
  const { home, service, notified } = await setup()
  try {
    await assert.rejects(service.copy('no-such-row'), { code: 'mcp_discovery_stale' })
    const [row] = await service.discover()
    assert.equal(row!.name, 'github')
    const moved = await service.move(row!.key)
    assert.equal(moved.server.name, 'github')
    assert.deepEqual(moved.removedFrom, [path.join(home, '.claude.json')])
    assert.ok(!(await readFile(path.join(home, '.claude.json'), 'utf8')).includes('github-mcp'))
    assert.equal(notified.length, 1)
    assert.deepEqual(await service.discover(), [])
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})
