import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { HostMcpServerStore } from './store'

const fakeSafeStorage = {
  isEncryptionAvailable: () => true,
  encryptString: (value: string) => Buffer.from(Buffer.from(value).toString('base64')),
  decryptString: (value: Buffer) => Buffer.from(value.toString(), 'base64').toString(),
}

async function withStore(run: (store: HostMcpServerStore, paths: { servers: string; credentials: string }) => Promise<void>) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'host-mcp-store-'))
  const paths = { servers: path.join(dir, 'mcp', 'servers.v1.json'), credentials: path.join(dir, 'mcp', 'credentials.v1.enc') }
  try {
    await run(new HostMcpServerStore(paths, fakeSafeStorage), paths)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

test('secrets stay out of the list file and the UI view; rename keeps them; remove deletes them', () =>
  withStore(async (store, paths) => {
    const http = await store.add({
      name: 'docs',
      transport: { type: 'http', url: 'https://docs.example/mcp', headers: { Authorization: 'Bearer header-secret' } },
      workspaces: { later: false, on: ['folder:/work'], off: [] },
    })
    const stdio = await store.add({
      name: 'db',
      transport: {
        type: 'stdio',
        command: 'npx',
        args: ['db-mcp'],
        env: { DB_HOST: 'localhost', DB_PASSWORD: 'env-secret' },
        secretEnvKeys: ['DB_PASSWORD'],
      },
    })

    const listFile = await readFile(paths.servers, 'utf8')
    assert.ok(!listFile.includes('header-secret') && !listFile.includes('env-secret'))
    assert.ok(listFile.includes('localhost'))
    assert.ok(!(await readFile(paths.credentials, 'utf8')).includes('env-secret'))
    assert.deepEqual(http.workspaces, { later: false, on: ['folder:/work'], off: [] })
    assert.equal(http.auth, 'headers')

    const { servers: view } = await store.listView()
    const viewText = JSON.stringify(view)
    assert.ok(!viewText.includes('header-secret') && !viewText.includes('env-secret'))
    assert.deepEqual(view.find((server) => server.id === stdio.id)!.secrets.env, [{ key: 'DB_PASSWORD', configured: true }])
    assert.deepEqual(view.find((server) => server.id === http.id)!.secrets.headers, [{ key: 'Authorization', configured: true }])

    await store.update(http.id, { name: 'docs-renamed' })
    assert.deepEqual((await store.readCredentials())[http.id]!.headers, { Authorization: 'Bearer header-secret' })

    // A null value keeps the saved secret while the URL changes.
    await store.update(http.id, { transport: { type: 'http', url: 'https://docs2.example/mcp', headers: { Authorization: null } } })
    assert.deepEqual((await store.readCredentials())[http.id]!.headers, { Authorization: 'Bearer header-secret' })

    await store.remove(http.id)
    const credentials = await store.readCredentials()
    assert.equal(credentials[http.id], undefined)
    assert.deepEqual(credentials[stdio.id]!.env, { DB_PASSWORD: 'env-secret' })
  }))

test('a taken name and an unknown id are refused with typed errors', () =>
  withStore(async (store) => {
    const first = await store.add({ name: 'one', transport: { type: 'http', url: 'https://one.example/mcp', headers: {} } })
    await store.add({ name: 'two', transport: { type: 'http', url: 'https://two.example/mcp', headers: {} } })
    await assert.rejects(
      store.add({ name: 'one', transport: { type: 'http', url: 'https://x.example/mcp', headers: {} } }),
      { code: 'mcp_server_name_taken' }
    )
    await assert.rejects(store.update(first.id, { name: 'two' }), { code: 'mcp_server_name_taken' })
    await assert.rejects(store.remove('missing'), { code: 'mcp_server_gone' })
    await assert.rejects(store.setSharedProcess(first.id, true), { code: 'mcp_shared_process_http' })
    await assert.rejects(
      store.add({ name: 'my server', transport: { type: 'http', url: 'https://x.example/mcp', headers: {} } }),
      { code: 'mcp_server_name_invalid' }
    )
    await assert.rejects(store.update(first.id, { name: 'docs.v2' }), { code: 'mcp_server_name_invalid' })
  }))

test('without secure storage the list still lists, flagged, and a secret write is refused', () =>
  withStore(async (store, paths) => {
    await store.add({ name: 'docs', transport: { type: 'http', url: 'https://docs.example/mcp', headers: { Authorization: 'Bearer s' } } })
    const locked = new HostMcpServerStore(paths, { ...fakeSafeStorage, isEncryptionAvailable: () => false })
    const view = await locked.listView()
    assert.equal(view.credentialsUnavailable, true)
    assert.deepEqual(view.servers[0]!.secrets.headers, [{ key: 'Authorization', configured: false }])
    await assert.rejects(
      locked.add({ name: 'db', transport: { type: 'stdio', command: 'db', args: [], env: { K: 'v' }, secretEnvKeys: ['K'] } }),
      { code: 'mcp_secure_storage_unavailable' }
    )
  }))

test('auth follows OAuth state', () =>
  withStore(async (store) => {
    const server = await store.add({ name: 'linear', transport: { type: 'http', url: 'https://mcp.linear.example/mcp', headers: {} } })
    assert.equal(server.auth, 'none')
    assert.equal((await store.setOAuth(server.id, { tokens: { access_token: 't', token_type: 'Bearer' } })).auth, 'oauth')
    assert.equal((await store.listView()).servers[0]!.signedIn, true)
    assert.equal((await store.setOAuth(server.id, null)).auth, 'none')
    assert.deepEqual(await store.readCredentials(), {})
  }))
