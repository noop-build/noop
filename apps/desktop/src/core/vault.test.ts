import assert from 'node:assert/strict'
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { EventEmitter } from 'node:events'
import type { WebContents } from 'electron'
import { DesktopBrowserGuestManager } from './browser-guest-manager'
import type { VaultApproval } from '../shared/vault'
import { VaultStore, type VaultFill } from './vault'
import { parseVaultTotp } from './vault-totp'
import { VaultPasskeyBrowser } from './vault-passkey'

const reports = { id: 'bot:reports:one', label: 'Reports (Bot)' }

// A reversible marker for checking the storage boundary without using a real OS keyring.
const storage = {
  isEncryptionAvailable: () => true,
  encryptString: (value: string) => Buffer.from(Buffer.from(value).toString('base64')),
  decryptString: (bytes: Buffer) => Buffer.from(bytes.toString(), 'base64').toString(),
}

test('A Vault card can only create an item after a local save, and dismissal discards the proposal', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'noop-vault-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const store = new VaultStore(directory, storage, () => 'one')
  const access = {
    confirm: async () => assert.fail('No access requested'),
    prepareFill: () => assert.fail('No fill requested'),
  }
  const suggest = (turnId: string) => store.request({
    action: 'suggest', agent: reports,
    suggestion: { kind: 'env', label: 'STUDIO_KEY', threadId: 'studio', turnId },
  }, access)
  await suggest('first')
  const [card] = store.cards()
  assert.deepEqual(await readdir(directory), [])
  const draft = { kind: 'env' as const, label: 'STUDIO_KEY', hint: '', secret: 'local-only' }
  await assert.rejects(store.save({ ...draft, secret: '' }, card.id), /valid password/)
  assert.equal(store.cards()[0].status, 'pending')
  await store.dismissCard(card.id)
  assert.deepEqual(store.cards(), [])
  await assert.rejects(store.save(draft, card.id), /no longer available/)
  await suggest('second')
  const [next] = store.cards()
  await assert.rejects(store.save({ ...draft, apiApproval: 'always' }, next.id), /pending API key/)
  await store.save(draft, next.id)
  assert.equal(store.cards()[0].status, 'saved')
  assert.doesNotMatch(JSON.stringify(store.cards()), /local-only/)
  await assert.rejects(store.save(draft, next.id), /no longer available/)
  assert.equal((await store.list()).length, 1)
  store.clearCards()
  assert.deepEqual(store.cards(), [])
})

test('Allow once sends exactly the API request shown on the saved card, without a second prompt or reusable grant', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'noop-vault-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const store = new VaultStore(directory, storage, () => 'one')
  const api = { method: 'POST', path: '/reports', body: '{"id":1234567890123456789}' }
  const calls: Request[] = []
  t.mock.method(globalThis, 'fetch', async (url: URL, init: RequestInit) => {
    calls.push(new Request(url, init))
    return Response.json({ total: 15 })
  })
  const access = {
    confirm: async () => assert.fail('Already confirmed on the card'),
    prepareFill: () => assert.fail('No fill requested'),
  }
  const need = (turnId: string, path = api.path) => store.request({
    action: 'suggest', agent: reports,
    suggestion: { kind: 'env', label: 'QA_KEY', threadId: 'studio', turnId, waitForSave: true, api: { ...api, path } },
  }, access)
  await assert.rejects(need('unsafe', '//another.test'), /API path/)
  let finished = false
  const blocked = need('one').finally(() => { finished = true })
  const other = need('two', '/other')
  const [first, second] = store.cards()
  assert.deepEqual(first.api, api)
  assert.deepEqual(first.agent, reports)
  const draft = { kind: 'env' as const, label: 'QA_KEY', hint: '', secret: 'local-only' }
  await assert.rejects(store.save(draft, first.id), /trusted API origin/)
  await store.dismissCard(second.id)
  assert.equal((await other).cancelled, true)
  assert.equal(finished, false)
  const origin = 'https://example.test'
  await assert.rejects(store.save({ ...draft, origin }, first.id), /Choose how to allow/)
  assert.equal(calls.length, 0)
  const [item] = await store.save({ ...draft, origin, apiApproval: 'once' }, first.id)
  const result = await blocked
  assert.equal(calls[0].method, 'POST')
  assert.equal(calls[0].url, origin + api.path)
  assert.equal(calls[0].headers.get('Authorization'), 'Bearer local-only')
  assert.equal(await calls[0].text(), api.body)
  assert.deepEqual(result.data, { total: 15 })
  assert.equal(result.id, item.id)
  assert.equal(result.origin, origin)
  assert.equal(result.saved, true)
  assert.doesNotMatch(JSON.stringify([result, store.cards()]), /local-only|1234567890123456789/)
  assert.ok(item.kind === 'env' && !item.allowedAgents)
  await assert.rejects(store.request({ action: 'request', id: item.id, caller: 'test', agent: reports, ...api },
    { ...access, confirm: async () => 'deny' }), /declined/)
  const stopped = need('three')
  store.cancelWaits('studio', 'three')
  assert.equal((await stopped).cancelled, true)
  assert.deepEqual(store.cards().map(c => c.status), ['saved'])
  assert.equal(calls.length, 1)
})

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
  const request = { action: 'contact' as const, caller: 'test', agent: reports, id: contact.id, fields: ['email'] }
  await assert.rejects(store.request(request, access), /declined/)
  access.confirm = async () => 'once'
  await assert.rejects(store.request({ ...request, fields: ['secret'] }, access), /available contact fields/)
  assert.deepEqual(await store.request(request, access), { contact: { email: 'private@example.test' } })
  access.confirm = async () => 'deny'
  await assert.rejects(store.request(request, access), /declined/)
  await store.remove(env.id)
  assert.equal((await search('DEMO_KEY')).count, 0)
})

test('Contact cards return only requested values and remember only those fields when selected', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'noop-vault-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const store = new VaultStore(directory, storage, () => 'owner')
  const access = {
    confirm: async (): Promise<VaultApproval> => 'deny',
    prepareFill: () => assert.fail('No form access requested'),
  }
  for (const choice of ['once', 'always'] as const) {
    const need = store.request({
      action: 'suggest', agent: reports,
      suggestion: {
        threadId: 'studio', turnId: choice, kind: 'contact', label: 'Editor', waitForSave: true,
        contactFields: ['email'], name: 'Unrequested',
      },
    }, access)
    const card = store.cards().at(-1)!
    assert.ok(!card.name)
    const draft = { kind: 'contact' as const, label: card.label, hint: '', name: 'Private', contactApproval: choice }
    await assert.rejects(store.save(draft, card.id), /requested contact fields/)
    const email = 'editor@example.test'
    const item = (await store.save({ ...draft, email }, card.id)).at(-1)!
    assert.deepEqual((await need).contact, { email })
    const read = { action: 'contact' as const, caller: 'chat two', agent: reports, id: item.id, fields: ['email'] }
    if (choice === 'always') assert.deepEqual(await store.request(read, access), { contact: { email } })
    else await assert.rejects(store.request(read, access), /declined/)
    await assert.rejects(store.request({ ...read, fields: ['name'] }, access), /declined/)
  }
})

test('Contact permissions cover only approved fields and edits invalidate just the changed values', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'noop-vault-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const open = () => new VaultStore(directory, storage, () => undefined)
  const store = open()
  const [contact] = await store.save({
    kind: 'contact', label: 'Office', hint: '', email: 'team@example.test', phone: '555-0100', address: 'Example Road',
  })
  const request = { action: 'contact' as const, agent: reports, caller: 'chat one', id: contact.id, fields: ['email'] }
  let decision: VaultApproval = 'always'
  const access = {
    confirm: async (message: string, _detail: string, allowAlways: boolean) => {
      assert.ok(allowAlways && message.includes(reports.label))
      return decision
    },
    prepareFill: () => assert.fail('No form access requested'),
  }
  await store.request(request, access)
  decision = 'deny'
  assert.deepEqual(await open().request(request, access), { contact: { email: 'team@example.test' } })
  await assert.rejects(store.request({ ...request, agent: { ...reports, id: 'other' } }, access), /declined/)
  await assert.rejects(store.request({ ...request, fields: ['email', 'address'] }, access), /declined/)
  decision = 'always'
  const phone = { ...request, fields: ['phone'] }
  await store.request(phone, access)
  decision = 'deny'
  assert.deepEqual(await store.request({ ...request, fields: ['phone', 'email'] }, access),
    { contact: { email: 'team@example.test', phone: '555-0100' } })
  await store.save({ ...contact, phone: '555-0101' })
  await assert.rejects(store.request(phone, access), /declined/)
  assert.deepEqual(await store.request(request, access), { contact: { email: 'team@example.test' } })
  await store.revoke(contact.id, reports.id)
  await assert.rejects(store.request(request, access), /declined/)
})

test('Contact details compose the agent-facing strings, and any change to a field drops its grant', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'noop-vault-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const store = new VaultStore(directory, storage, () => undefined)
  const addressParts = { line1: '1 Example Road', line2: '', city: 'Sydney', region: 'NSW', postalCode: '2000', country: 'Australia' }
  const [contact] = await store.save({
    kind: 'contact', label: 'Office', hint: '', email: '', otherEmails: ['team@example.test', ' ops@example.test ', ''],
    phone: '555-0100', addressParts,
  })
  assert.ok(contact.kind === 'contact')
  assert.equal(contact.address, '1 Example Road, Sydney, NSW, 2000, Australia')
  assert.equal(contact.email, 'team@example.test')
  assert.deepEqual(contact.otherEmails, ['ops@example.test'])
  const [, payment] = await store.save({ kind: 'payment', label: 'Card', hint: '', secret: '4242 4242 4242 4242', expiry: '12/30' })
  assert.equal(payment.kind === 'payment' && payment.brand, 'Visa')
  let decision: VaultApproval = 'always'
  const access = { confirm: async () => decision, prepareFill: () => assert.fail('No form access requested') }
  const request = { action: 'contact' as const, agent: reports, caller: 'chat', id: contact.id, fields: ['email', 'address'] }
  assert.deepEqual(await store.request(request, access),
    { contact: { email: 'team@example.test, ops@example.test', address: contact.address } })
  assert.doesNotMatch(JSON.stringify(await store.request({ action: 'search', query: 'office' }, access)), /example\.test|Sydney/)
  decision = 'deny'
  // A draft that only knows the plain strings keeps the structured parts and the other emails.
  const [legacy] = await store.save({ kind: 'contact', id: contact.id, label: 'Office', hint: '', email: contact.email, phone: '555-0100', address: contact.address })
  assert.ok(legacy.kind === 'contact')
  assert.deepEqual(legacy.addressParts, addressParts)
  assert.deepEqual(legacy.otherEmails, ['ops@example.test'])
  assert.deepEqual((await store.request(request, access)).contact, { email: 'team@example.test, ops@example.test', address: contact.address })
  await store.save({ ...legacy, otherEmails: ['billing@example.test'] })
  await assert.rejects(store.request({ ...request, fields: ['email'] }, access), /declined/)
  assert.deepEqual((await store.request({ ...request, fields: ['address'] }, access)).contact, { address: contact.address })
  const [edited] = await store.save({ ...legacy, addressParts: undefined, address: 'Other Road' })
  assert.ok(edited.kind === 'contact' && !edited.addressParts)
})

test('Login access stays with one agent, account and origin and never returns credentials', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'noop-vault-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const open = () => new VaultStore(directory, storage, () => undefined)
  const store = open()
  const origin = 'https://accounts.example.test'
  const [login] = await store.save({ kind: 'login', label: 'Work', hint: '', origin, username: 'test-user', secret: 'private-password' })
  const request = { action: 'fill' as const, id: login.id, agent: reports, caller: 'chat one', threadId: 'one', origin }
  const fills: VaultFill[] = []
  let decision: VaultApproval = 'once'
  const access = {
    confirm: async (message: string, detail: string, allowAlways: boolean) => {
      assert.ok(allowAlways && message.includes(origin) && message.includes(reports.label))
      assert.match(message, /sign in/)
      assert.match(detail, /submit the login/)
      assert.match(detail, /test-user/)
      assert.doesNotMatch(detail, /private-password|replacement/)
      return decision
    },
    prepareFill: (target: string) => async (values: VaultFill) => {
      assert.equal(target, origin)
      fills.push(values)
    },
  }
  const once = await store.request(request, access)
  assert.equal(once.submitted, true)
  decision = 'deny'
  await assert.rejects(store.request(request, access), /declined/)
  // A fill-only permission cannot silently authorize submitting a password.
  const file = path.join(directory, (await readdir(directory))[0])
  const entries = JSON.parse(storage.decryptString(await readFile(file)))
  entries[0].item.allowedAgents = [reports]
  await writeFile(file, storage.encryptString(JSON.stringify(entries)))
  await assert.rejects(store.request(request, access), /declined/)
  decision = 'always'
  await store.request(request, access)
  decision = 'deny'
  const receipt = await open().request({ ...request, caller: 'chat two', threadId: 'two' }, access)
  assert.equal(receipt.submitted, true)
  assert.match(String(receipt.next), /continue the task/)
  assert.doesNotMatch(JSON.stringify(receipt), /test-user|private-password/)
  await assert.rejects(store.request({ ...request, origin: 'https://other.example.test' }, access), /different website/)
  await assert.rejects(store.request({ ...request, agent: { ...reports, id: 'other' } }, access), /declined/)
  await store.revoke(login.id, reports.id)
  await assert.rejects(store.request(request, access), /declined/)
  assert.equal(fills.length, 3)
  decision = 'always'
  await store.request(request, access)
  await store.save({ ...login, secret: 'replacement' })
  decision = 'deny'
  await assert.rejects(store.request(request, access), /declined/)
})

test('Saving a login signs in on the pinned site with independent password and TOTP approvals', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'noop-vault-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const store = new VaultStore(directory, storage, () => 'owner')
  const origin = 'https://accounts.example.test'
  const prompts: string[] = []
  let pinnedId = ''
  let code = ''
  const access = {
    confirm: async (message: string): Promise<VaultApproval> => { prompts.push(message); return 'deny' },
    prepareFill: (site: string, request: { id: string }) => {
      assert.equal(site, origin)
      pinnedId = request.id
      return async (values: VaultFill, issue?: () => Promise<string>) => {
        assert.deepEqual(values, { kind: 'login', username: 'reviewer', password: 'private-password' })
        assert.ok(issue)
        code = await issue()
        assert.match(code, /^\d{6}$/)
        await assert.rejects(issue(), /already been used/)
      }
    },
  }
  const need = store.request({
    action: 'suggest', agent: reports,
    suggestion: { kind: 'login', threadId: 'studio', turnId: 'one', label: 'Review', loginOrigin: origin, waitForSave: true },
  }, access)
  const [card] = store.cards()
  assert.equal(pinnedId, card.id)
  const draft = {
    kind: 'login', label: 'Review', hint: '', origin, username: 'reviewer', secret: 'private-password',
    totp: 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ', loginApproval: 'always',
  } as const
  await assert.rejects(store.save({ ...draft, origin: 'https://other.test' }, card.id), /must match/)
  await assert.rejects(store.save(draft, card.id), /Choose how/)
  const [login] = await store.save({ ...draft, totpApproval: 'once' }, card.id)
  const result = await need
  assert.equal(result.submitted, true)
  assert.equal(result.id, pinnedId)
  assert.equal(login.id, pinnedId)
  assert.doesNotMatch(JSON.stringify([result, store.cards()]), new RegExp([draft.username, draft.secret, draft.totp, code].join('|')))
  assert.deepEqual(prompts, [])
  await assert.rejects(store.request({
    action: 'fill', id: login.id, agent: reports, origin, caller: 'other chat', threadId: 'two',
  }, access), /declined/)
  assert.equal(prompts.length, 1)
  assert.match(prompts[0], /TOTP/)
})

test('A TOTP challenge adds the setup key to the existing login and continues the same sign-in', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'noop-vault-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const store = new VaultStore(directory, storage, () => 'owner')
  const origin = 'https://accounts.example.test'
  const [login] = await store.save({ kind: 'login', label: 'Review', hint: '', origin, username: 'user', secret: 'password' })
  const prompted = Promise.withResolvers<string>()
  store.onCardsChanged = cards => {
    const card = cards.find(item => item.totpOnly && item.status === 'pending')
    if (card) prompted.resolve(card.id)
  }
  let prompts = 0
  let fills = 0
  const access = {
    confirm: async (): Promise<VaultApproval> => { prompts++; return 'always' },
    prepareFill: () => async (values: VaultFill, issue?: () => Promise<string>) => {
      fills++
      assert.deepEqual(values, { kind: 'login', username: 'user', password: 'password' })
      assert.ok(issue)
      assert.match(await issue(), /^\d{6}$/)
    },
  }
  const request = { action: 'fill', id: login.id, agent: reports, origin, caller: 'chat', threadId: 'studio', turnId: 'one' } as const
  const pending = store.request(request, access)
  const id = await prompted.promise
  const items = await store.save({ kind: 'login', label: '', hint: '', totp: 'JBSWY3DPEHPK3PXP', totpApproval: 'always' }, id)
  assert.equal((await pending).submitted, true)
  assert.equal(items.length, 1)
  assert.equal(items[0].id, login.id)
  assert.equal(fills, 1)
  await store.request({ ...request, threadId: 'two', turnId: 'two' }, access)
  assert.equal(fills, 2)
  assert.equal(prompts, 1)
})

test('TOTP supports RFC 6238 and keeps its one-time and persistent grants separate from passwords', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'noop-vault-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const open = () => new VaultStore(directory, storage, () => 'user')
  const store = open()
  const origin = 'https://accounts.example.test'
  const seed = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ'
  const totp = 'otpauth://totp/Test?secret=' + seed + '&digits=8&period=30&algorithm=SHA1'
  assert.equal(parseVaultTotp(totp).generate({ timestamp: 59_000 }), '94287082')
  assert.throws(() => parseVaultTotp('otpauth://hotp/Test?secret=' + seed + '&counter=1'), /valid Base32/)
  const draft = { kind: 'login' as const, label: 'Work', hint: '', origin, username: 'user', secret: 'test-password', totp }
  await assert.rejects(store.save({ ...draft, hint: seed }), /out of fields/)
  const [login] = await store.save(draft)
  const request = { action: 'fill' as const, origin, agent: reports, caller: 'chat one', id: login.id, threadId: 'one' }
  const prompts: string[] = []
  let decision: VaultApproval = 'once'
  let code = ''
  const access = {
    confirm: async (message: string, detail: string, remember: boolean): Promise<VaultApproval> => {
      assert.ok(remember && message.includes(origin) && !detail.includes(seed))
      prompts.push(message.includes('TOTP') ? 'totp' : 'login')
      return message.includes('TOTP') ? decision : 'always'
    },
    prepareFill: () => async (_: VaultFill, issue?: () => Promise<string>) => {
      assert.ok(issue)
      code = await issue()
      assert.match(code, /^\d{8}$/)
      await assert.rejects(issue(), /already been used/)
    },
  }
  const receipt = await store.request(request, access)
  const search = await store.request({ action: 'search', query: 'totp' }, access)
  assert.equal(search.count, 1)
  assert.doesNotMatch(JSON.stringify([login, receipt, search]), new RegExp(seed + '|' + code))
  assert.deepEqual(prompts.splice(0), ['login', 'totp'])
  decision = 'deny'
  await assert.rejects(store.request(request, access), /declined/)
  assert.deepEqual(prompts.splice(0), ['totp'])
  decision = 'always'
  await store.request(request, access)
  assert.deepEqual(prompts.splice(0), ['totp'])
  decision = 'deny'
  await open().request({ ...request, threadId: 'two' }, access)
  assert.deepEqual(prompts, [])
  const browser = { ...request, action: 'browser' as const, input: { operation: 'read' } }
  await assert.rejects(store.request(browser, { ...access, browser: async () => ({ text: code }) }), /withheld/)
  await store.revoke(login.id, reports.id, 'totp')
  await assert.rejects(store.request(request, access), /declined/)
  assert.deepEqual(prompts.splice(0), ['totp'])
  decision = 'always'
  await store.request(request, access)
  await store.save({ ...login, totp: 'JBSW Y3DP EHPK 3PXP' })
  decision = 'deny'
  await assert.rejects(store.request(request, access), /declined/)
  const [removed] = await store.save({ ...login, removeTotp: true })
  assert.ok(removed.kind === 'login' && !removed.hasTotp && !removed.totpAllowedAgents && removed.allowedAgents?.length)
})

test('System passkey waits for verification and scopes continuation to the requesting agent, chat and site', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'noop-vault-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const store = new VaultStore(directory, storage, () => undefined)
  const signInUrl = 'https://accounts.example.test/login'
  const draft = { kind: 'passkey' as const, label: 'Work', hint: '', signInUrl }
  await assert.rejects(store.save({ ...draft, signInUrl: signInUrl + '?token=a' }), /query/)
  const [passkey] = await store.save(draft)
  const request = { action: 'passkey' as const, id: passkey.id, agent: reports, caller: 'chat one', threadId: 'one' }
  let url = signInUrl
  let ready = Promise.withResolvers<string>()
  const page = Object.assign(new EventEmitter(), {
    url: () => url, isClosed: () => false, goto: async (target: string) => {
      assert.equal(target, signInUrl)
      return { ok: () => true }
    },
    evaluateOnNewDocument: async (_: unknown, origin: string, marker: string) => {
      assert.equal(origin, new URL(signInUrl).origin)
      ready.resolve(marker)
    },
    waitForNetworkIdle: async () => {},
    evaluate: async () => 'Report opened',
  })
  const browser = new VaultPasskeyBrowser(async () => ({
    pages: async () => [page], close: async () => { page.emit('close') },
  }) as never)
  const access = {
    confirm: async (_: string, __: string, remember: boolean): Promise<VaultApproval> => {
      assert.equal(remember, false)
      return 'once'
    },
    prepareFill: () => assert.fail('No password required'),
    passkey: browser.signIn.bind(browser),
    passkeyBrowser: browser.automate.bind(browser),
  }
  const read = { ...request, action: 'browser' as const, input: { operation: 'read' } }
  await assert.rejects(store.request(request, { ...access, confirm: async () => 'deny' }), /declined/)
  const notify = (text: string) => page.emit('console', { type: () => 'debug', text: () => text })
  const cancelled = store.request(request, access)
  notify((await ready.promise) + ':cancel')
  await assert.rejects(cancelled, /verification did not finish/)
  await assert.rejects(store.request(read, access), /verified passkey window/)
  ready = Promise.withResolvers<string>()
  const pending = store.request(request, access)
  const signal = await ready.promise
  notify('untrusted page text')
  await assert.rejects(store.request(read, access), /verified passkey window/)
  notify(signal)
  assert.equal((await pending).verified, true)
  assert.deepEqual(await store.request(read, access), { result: { text: 'Report opened' } })
  await assert.rejects(store.request({ ...read, threadId: 'two' }, access), /original chat/)
  await assert.rejects(store.request({ ...read, agent: { ...reports, id: 'other' } }, access), /original chat/)
  url = 'https://other.example.test'
  await assert.rejects(store.request(read, access), /original chat/)
  await browser.end(passkey.id)
  await assert.rejects(store.request(read, access), /verified passkey window/)
})

test('Only the initiating chat can continue in its signed-in tab, and a payment never unlocks it', async () => {
  const manager = new DesktopBrowserGuestManager()
  const origin = 'https://accounts.example.test'
  const owner = { id: 1 } as WebContents
  let url = origin + '/login'
  const guest = {
    hostWebContents: owner,
    isDestroyed: () => false,
    isLoadingMainFrame: () => false,
    getURL: () => url,
    executeJavaScriptInIsolatedWorld: async () => true,
    executeJavaScript: async () => 'Reports',
  } as unknown as WebContents
  const register = (id: string, contents: WebContents) => {
    manager['guests'].set(id, { ownerId: owner.id, profileId: 'default', contents })
    manager.setActive(owner, id)
  }
  register('reports', guest)
  const request = { action: 'fill', agent: reports, id: 'work', threadId: 'one', caller: 'chat one', origin } as const
  const browser = { ...request, action: 'browser', input: { operation: 'read' } } as const
  const read = () => manager.automate(browser.input, browser.threadId, browser)
  await assert.rejects(read(), /active Noop Browser tab/)
  const login = manager.prepareVaultFill(origin, request)({ kind: 'login', username: 'test-user', password: 'private' })
  await assert.rejects(manager.automate({ operation: 'screenshot' }, 'one'), /under user control/)
  await login
  assert.deepEqual(await read(), { text: 'Reports' })
  await assert.rejects(manager.automate(browser.input, 'two'), /original chat/)
  assert.throws(() => manager.prepareVaultFill(origin, { ...request, threadId: 'two' }), /another chat/)
  await assert.rejects(manager.automate(browser.input, 'one', { ...browser, agent: { ...reports, id: 'other' } }), /active Noop Browser tab/)
  url = 'https://other.example.test/'
  await assert.rejects(read(), /HTTPS site/)
  url = origin + '/reports'
  register('other', { ...guest } as WebContents)
  await assert.rejects(read(), /active Noop Browser tab/)
  manager.setActive(owner, 'reports')
  manager.endVaultLogin(request.id, reports.id)
  await assert.rejects(read(), /under user control/)
  manager.setActive(owner, 'other')
  const pending = manager.prepareVaultFill(origin, request)
  await manager.prepareVaultFill(origin, request)({ kind: 'payment', number: '4242424242424242', expiry: '12/31' })
  await assert.rejects(pending({ kind: 'login', username: 'test-user', password: 'private' }), /page changed/)
  await assert.rejects(manager.automate({ operation: 'keyboard', key: 'Enter' }, 'one'), /under user control/)
})

test('Payment fills always require a fresh one-time approval', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'noop-vault-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const store = new VaultStore(directory, storage, () => undefined)
  const [login] = await store.save({
    kind: 'login', label: 'Work', hint: '', origin: 'accounts.example.test', username: 'user', secret: ' kept spaces ',
  })
  const need = store.request({
    action: 'suggest', agent: reports,
    suggestion: { kind: 'payment', label: 'Travel', threadId: 'test', turnId: 'one', waitForSave: true },
  }, { confirm: async () => assert.fail('Save only'), prepareFill: () => assert.fail('Save only') })
  const [proposal] = store.cards()
  const draft = { kind: 'payment', label: 'Travel', hint: '', secret: '4242 4242 4242 4242', expiry: '09/30' } as const
  await assert.rejects(store.save({ ...draft, loginApproval: 'always' }, proposal.id), /No pending password/)
  const [, card] = await store.save(draft, proposal.id)
  assert.equal((await need).id, card.id)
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
  const request = { action: 'fill', id: card.id, agent: reports, threadId: 'test', origin, caller: 'test' } as const
  await assert.rejects(store.request({ ...request, id: login.id }, access), /different website/)
  await assert.rejects(store.request({ ...request, origin: 'http://checkout.example.test' }, access), /HTTPS/)
  const result = await store.request(request, access)
  assert.equal(result.filled, true)
  assert.equal(result.submitted, false)
  assert.match(String(result.next), /Stop here/)
  assert.doesNotMatch(JSON.stringify(result), /42424242|12\/31/)
  await assert.rejects(store.request(request, access), /declined/)
  await assert.rejects(store.request(request, { ...access, confirm: async () => 'always' }), /declined/)
  assert.equal('allowedAgents' in (await store.list())[1], false)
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
  const agent = { id: 'chat:one', label: 'chat one' }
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

test('Always allow on save survives reopening, stays with one agent and key, and is revocable', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'noop-vault-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const open = () => new VaultStore(directory, storage, () => 'owner')
  const store = open()
  const draft = { kind: 'env' as const, label: 'REPORT_KEY', hint: '', origin: 'https://api.example.test', secret: 'demo-key' }
  const agent = reports
  const sent = t.mock.method(globalThis, 'fetch', async () => Response.json({ ok: true }))
  let prompts = 0
  let decision: VaultApproval = 'deny'
  const access = {
    confirm: async () => { prompts++; return decision },
    prepareFill: () => assert.fail('No form access requested'),
  }
  const api = { method: 'GET', path: '/reports' }
  const pending = store.request({
    action: 'suggest', agent,
    suggestion: { kind: 'env', label: draft.label, threadId: 'one', turnId: 'turn', waitForSave: true, api },
  }, access)
  const [card] = store.cards()
  const [item] = await store.save({ ...draft, apiApproval: 'always' }, card.id)
  assert.equal((await pending).status, 200)
  const [, otherKey] = await store.save({ ...draft, label: 'OTHER_KEY' })
  const request = { action: 'request' as const, caller: 'chat one', agent, id: item.id, ...api }
  const reopened = open()
  const [saved] = await reopened.list()
  assert.ok(saved.kind === 'env')
  assert.deepEqual(saved.allowedAgents, [agent])
  const search = await reopened.request({ action: 'search', query: 'REPORT_KEY' }, access)
  assert.doesNotMatch(JSON.stringify(search), /allowedAgents|Reports \(Bot\)/)
  await reopened.save({ ...item, hint: 'Reports only' })
  await reopened.request({ ...request, caller: 'chat two', method: 'POST', path: '/export', body: '{}' }, access)
  assert.equal(prompts, 0)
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
