import assert from 'node:assert/strict'
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import type { VaultApproval } from '../shared/vault'
import { VaultStore, type VaultFill } from './vault'

// A reversible marker for checking the storage boundary without using a real OS keyring.
const storage = {
  isEncryptionAvailable: () => true,
  encryptString: (value: string) => Buffer.from(Buffer.from(value).toString('base64')),
  decryptString: (bytes: Buffer) => Buffer.from(bytes.toString(), 'base64').toString(),
}

test('Vault separates users, keeps env values out of search, and shares only approved contact fields', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'noop-vault-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  let user = 'one'
  const open = () => new VaultStore(directory, storage, () => user)
  const store = open()
  const access = {
    confirm: async (): Promise<VaultApproval> => 'deny',
    prepareFill: () => assert.fail('No form access requested'),
  }
  const [env] = await store.save({ kind: 'env', label: 'DEMO_KEY', hint: 'Build service', secret: 'secret-value' })
  const [, contact] = await store.save({
    kind: 'contact', label: 'Studio', hint: 'Deliveries', name: 'Example', phone: '555-0100', email: 'private@example.test',
  })
  const bytes = await readFile(path.join(directory, (await readdir(directory))[0]))
  assert.doesNotMatch(bytes.toString(), /secret-value|private@example|DEMO_KEY/)
  user = 'two'
  assert.deepEqual(await store.list(), [])
  user = 'one'
  assert.deepEqual(await open().list(), [env, contact])
  const search = (query: string) => store.request({ action: 'search', query }, access)
  assert.equal((await search('secret-value')).count, 0)
  assert.equal((await search('private@example')).count, 0)
  assert.doesNotMatch(JSON.stringify(await search('Deliveries')), /private@example|555-0100/)
  assert.doesNotMatch(JSON.stringify(await search('DEMO_KEY')), /secret-value/)
  let copied = ''
  await store.copyEnv(env.id, value => { copied = value })
  assert.equal(copied, 'secret-value')
  const request = { action: 'contact' as const, caller: 'test', id: contact.id, fields: ['email'] }
  await assert.rejects(store.request(request, access), /declined/)
  access.confirm = async () => 'once'
  await assert.rejects(store.request({ ...request, fields: ['secret'] }, access), /available contact fields/)
  assert.deepEqual(await store.request(request, access), { contact: { email: 'private@example.test' } })
  await store.remove(env.id)
  assert.equal((await search('DEMO_KEY')).count, 0)
})

test('Vault requires one approval per fill and keeps saved passwords and card numbers out of receipts', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'noop-vault-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const store = new VaultStore(directory, storage, () => undefined)
  const [login] = await store.save({
    kind: 'login', label: 'Work', hint: '', origin: 'accounts.example.test', username: 'user', secret: ' kept spaces ',
  })
  const [, card] = await store.save({ kind: 'payment', label: 'Travel', hint: '', secret: '4242 4242 4242 4242', expiry: '09/30' })
  const views = await store.save({ ...card, expiry: '12/31', secret: '' })
  assert.doesNotMatch(JSON.stringify(views), /42424242|kept spaces/)
  const origin = 'https://checkout.example.test'
  const fills: VaultFill[] = []
  let approvals = 0
  const access = {
    confirm: async (message: string, _detail: string, allowAlways: boolean): Promise<VaultApproval> => {
      assert.ok(message.includes(origin))
      assert.equal(allowAlways, false)
      return ++approvals === 1 ? 'once' : 'deny'
    },
    prepareFill: (target: string) => async (values: VaultFill) => {
      assert.equal(target, origin)
      fills.push(values)
    },
  }
  const request = { action: 'fill', id: card.id, origin, caller: 'test' } as const
  await assert.rejects(store.request({ ...request, id: login.id }, access), /different website/)
  await assert.rejects(store.request({ ...request, origin: 'http://checkout.example.test' }, access), /HTTPS/)
  const result = await store.request(request, access)
  assert.equal(result.filled, true)
  assert.doesNotMatch(JSON.stringify(result), /42424242|12\/31/)
  await assert.rejects(store.request(request, access), /declined/)
  await assert.rejects(store.request(request, {
    ...access, confirm: async () => { await store.remove(card.id); return 'once' },
  }), /item changed/)
  assert.deepEqual(fills, [{ kind: 'payment', number: '4242424242424242', expiry: '12/31' }])
})

test('Vault sends a key only to its approved API and withholds echoed keys and errors', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'noop-vault-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const store = new VaultStore(directory, storage, () => undefined)
  const secret = 'demo-private-key'
  const [item] = await store.save({ kind: 'env', label: 'DEMO_API_KEY', hint: '', secret })
  const origin = 'https://api.example.test'
  const agent = { id: 'chat:one:codex', label: 'Codex · chat one' }
  const request = { action: 'request' as const, caller: 'chat one', agent, id: item.id, method: 'GET', path: '/v1/models' }
  const calls: Request[] = []
  let reply = Response.json({ models: ['example'] }, { headers: { 'X-Debug': secret } })
  t.mock.method(globalThis, 'fetch', async (url: URL, init: RequestInit) => {
    calls.push(new Request(url, init))
    return reply
  })
  let approved = false
  const access = {
    confirm: async (message: string, detail: string, allowAlways: boolean): Promise<VaultApproval> => {
      assert.ok(message.includes(item.label) && message.includes(origin))
      assert.ok(allowAlways && message.includes(agent.label))
      assert.ok(detail.includes('chat one') && !detail.includes(secret))
      return approved ? 'once' : 'deny'
    },
    prepareFill: () => assert.fail('No form access requested'),
  }
  await assert.rejects(store.request(request, access), /set an API origin/)
  await assert.rejects(store.save({ ...item, origin: 'http://api.example.test' }), /HTTPS/)
  await store.save({ ...item, origin })
  const search = await store.request({ action: 'search', query: 'api.example.test' }, access)
  assert.equal(search.count, 1)
  assert.ok(!JSON.stringify([search, await store.list()]).includes(secret))
  await assert.rejects(store.request({ ...request, path: '//other.example.test' }, access), /API path/)
  await assert.rejects(store.request(request, access), /declined/)
  assert.equal(calls.length, 0)
  approved = true
  assert.deepEqual(await store.request(request, access), { status: 200, data: { models: ['example'] } })
  assert.equal(calls[0].url, origin + request.path)
  assert.equal(calls[0].redirect, 'error')
  assert.equal(calls[0].headers.get('Authorization'), 'Bearer ' + secret)
  approved = false
  await assert.rejects(store.request(request, access), /declined/)
  approved = true

  await store.save({ ...item, origin, auth: 'x-api-key' })
  reply = new Response('{"debug":{"key":"demo-\\u0070rivate-key"}}')
  const body = '{"account":1234567890123456789,"q":"example"}'
  const result = await store.request({ ...request, method: 'POST', path: '/search', body }, access)
  assert.equal(calls[1].headers.get('X-API-Key'), secret)
  assert.equal(calls[1].headers.has('Authorization'), false)
  assert.equal(await calls[1].text(), body)
  assert.ok(result.withheld && !JSON.stringify(result).includes(secret))
  reply = new Response(secret, { status: 401 })
  assert.deepEqual(await store.request(request, access), { status: 401 })
  reply = new Response(secret)
  await assert.rejects(store.request(request, access), error =>
    error instanceof Error && !error.message.includes(secret))
})

test('Always allow survives reopening, stays with one agent and key, and is revocable', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'noop-vault-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const open = () => new VaultStore(directory, storage, () => 'owner')
  const store = open()
  const draft = { kind: 'env' as const, label: 'REPORT_KEY', hint: '', origin: 'https://api.example.test', secret: 'demo-key' }
  const [item] = await store.save(draft)
  const [, otherKey] = await store.save({ ...draft, label: 'OTHER_KEY' })
  const agent = { id: 'bot:reports:one:codex', label: 'Reports · Codex' }
  const request = { action: 'request' as const, caller: 'chat one', agent, id: item.id, method: 'GET', path: '/reports' }
  const sent = t.mock.method(globalThis, 'fetch', async () => Response.json({ ok: true }))
  let prompts = 0
  let decision: VaultApproval = 'always'
  const access = {
    confirm: async () => { prompts++; return decision },
    prepareFill: () => assert.fail('No form access requested'),
  }
  await store.request(request, access)
  const reopened = open()
  const [saved] = await reopened.list()
  assert.ok(saved.kind === 'env')
  assert.deepEqual(saved.allowedAgents, [agent])
  const search = await reopened.request({ action: 'search', query: 'REPORT_KEY' }, access)
  assert.doesNotMatch(JSON.stringify(search), /allowedAgents|Reports · Codex/)
  await reopened.save({ ...item, hint: 'Reports only' })
  decision = 'deny'
  await reopened.request({ ...request, caller: 'chat two', method: 'POST', path: '/export', body: '{}' }, access)
  assert.equal(prompts, 1)
  await assert.rejects(reopened.request({ ...request, agent: { ...agent, id: 'other' } }, access), /declined/)
  await assert.rejects(reopened.request({ ...request, id: otherKey.id }, access), /declined/)
  await assert.rejects(reopened.request({ ...request, path: '//outside.example.test' }, access), /API path/)
  await reopened.revoke(item.id, agent.id)
  await reopened.save(saved) // A stale editor cannot restore a grant.
  await assert.rejects(reopened.request(request, access), /declined/)
  assert.equal(sent.mock.callCount(), 2)

  let current = item
  for (const edit of [{ secret: 'rotated-key' }, { origin: 'https://api.example.test:8443' }, { auth: 'x-api-key' as const }]) {
    decision = 'always'
    await reopened.request(request, access)
    current = (await reopened.save({ ...current, ...edit }))[0]
    decision = 'deny'
    await assert.rejects(reopened.request(request, access), /declined/)
  }
  await assert.rejects(reopened.request(request, {
    ...access,
    confirm: async () => {
      await reopened.save({ ...current, origin: 'https://different.example.test' })
      return 'always'
    },
  }), /item changed/)
  await assert.rejects(reopened.request(request, access), /declined/)
})
