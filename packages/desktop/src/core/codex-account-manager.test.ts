import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { OPENAI_API_KEY_ACCOUNT_REF } from '@noop-build/agent-runtime-contracts'
import { DesktopCodexAccountManager } from './codex-account-manager.ts'
import { LOCAL_CODEX_ACCOUNT_REF } from './codex-profile-ids.ts'
import { resolveNoopHome } from './noop-home.ts'

test('BYOK becomes an extra profile and does not steal an existing default', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'noop-codex-profiles-'))
  try {
    const manager = new DesktopCodexAccountManager({
      noopHome: resolveNoopHome({ homePath: root }),
      binaryPath: path.join(root, 'codex'),
    })
    await manager.syncManagedAccount({
      accountRef: OPENAI_API_KEY_ACCOUNT_REF,
      kind: 'byok',
      present: true,
      connected: true,
    })
    assert.equal(manager.status().defaultAccountRef, OPENAI_API_KEY_ACCOUNT_REF)
    assert.equal(manager.status().accounts.length, 1)
    assert.equal(manager.status().accounts[0]?.kind, 'byok')

    const restored = new DesktopCodexAccountManager({
      noopHome: resolveNoopHome({ homePath: root }),
      binaryPath: path.join(root, 'codex'),
    })
    await restored.initialize()
    assert.equal(
      restored.status().accounts.find((account) => account.kind === 'byok')
        ?.status,
      'unavailable'
    )
    await restored.syncManagedAccount({
      accountRef: OPENAI_API_KEY_ACCOUNT_REF,
      kind: 'byok',
      present: true,
      connected: true,
    })
    assert.equal(restored.status().accounts[0]?.status, 'connected')

    await restored.syncManagedAccount({
      accountRef: OPENAI_API_KEY_ACCOUNT_REF,
      kind: 'byok',
      present: false,
      connected: false,
    })
    assert.equal(restored.status().accounts.length, 0)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('leftover Noop-hosted accounts are dropped when the registry loads', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'noop-codex-hosted-'))
  try {
    const noopHome = resolveNoopHome({ homePath: root })
    await mkdir(noopHome.accounts.codex.root, { recursive: true })
    await writeFile(
      noopHome.accounts.codex.registry,
      JSON.stringify({
        version: 1,
        defaultAccountRef: 'acct-noop-hosted',
        accounts: [
          { accountRef: 'acct-noop-hosted', kind: 'noop' },
          { accountRef: OPENAI_API_KEY_ACCOUNT_REF, kind: 'byok' },
        ],
      })
    )
    const manager = new DesktopCodexAccountManager({
      noopHome,
      binaryPath: path.join(root, 'codex'),
    })
    await manager.initialize()
    assert.deepEqual(
      manager.status().accounts.map((account) => account.accountRef),
      [OPENAI_API_KEY_ACCOUNT_REF]
    )
    assert.equal(manager.status().defaultAccountRef, OPENAI_API_KEY_ACCOUNT_REF)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('the managed BYOK profile cannot be removed as a ChatGPT account', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'noop-codex-managed-remove-'))
  try {
    const manager = new DesktopCodexAccountManager({
      noopHome: resolveNoopHome({ homePath: root }),
      binaryPath: path.join(root, 'codex'),
    })
    await manager.syncManagedAccount({
      accountRef: OPENAI_API_KEY_ACCOUNT_REF,
      kind: 'byok',
      present: true,
      connected: true,
    })
    await assert.rejects(
      () => manager.remove(OPENAI_API_KEY_ACCOUNT_REF),
      /Remove the OpenAI API key/
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('ChatGPT account status exposes the access token expiry without exposing the token', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'noop-codex-expiry-'))
  try {
    const noopHome = resolveNoopHome({ homePath: root })
    const accountRef = 'acct-expiry-test'
    const expiresAt = '2026-10-04T13:32:45.000Z'
    const token = `header.${Buffer.from(JSON.stringify({ exp: Date.parse(expiresAt) / 1000 })).toString('base64url')}.signature`
    const codexHome = noopHome.runtime.localDesktop.codexHome(accountRef)
    await mkdir(codexHome, { recursive: true })
    await mkdir(noopHome.accounts.codex.root, { recursive: true })
    await writeFile(path.join(codexHome, 'auth.json'), JSON.stringify({ tokens: { access_token: token } }))
    await writeFile(noopHome.accounts.codex.registry, JSON.stringify({
      version: 1,
      defaultAccountRef: accountRef,
      accounts: [{
        accountRef,
        kind: 'chatgpt',
        email: null,
        providerAccountId: null,
        planType: null,
        createdAt: expiresAt,
        updatedAt: expiresAt,
        lastVerifiedAt: null,
      }],
    }))
    const manager = new DesktopCodexAccountManager({
      noopHome,
      binaryPath: path.join(root, 'missing-codex'),
    })
    await manager.initialize()
    const account = (await manager.statusWithQuotas()).accounts[0]
    assert.equal(account?.accessTokenExpiresAt, expiresAt)
    assert.equal(JSON.stringify(account).includes(token), false)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('the user own Codex home is the primary account and is never removed', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'noop-codex-local-'))
  try {
    const noopHome = resolveNoopHome({ homePath: root })
    await mkdir(noopHome.accounts.codex.root, { recursive: true })
    await writeFile(noopHome.accounts.codex.registry, JSON.stringify({
      version: 1,
      defaultAccountRef: 'acct-managed',
      accounts: [{
        accountRef: 'acct-managed',
        kind: 'chatgpt',
        email: null,
        providerAccountId: null,
        planType: null,
        createdAt: '2026-11-01T00:00:00.000Z',
        updatedAt: '2026-11-01T00:00:00.000Z',
        lastVerifiedAt: null,
      }],
    }))
    const localCodexHome = path.join(root, '.codex')
    const manager = new DesktopCodexAccountManager({
      noopHome,
      localCodexHome,
      binaryPath: path.join(root, 'missing-codex'),
    })
    const status = await manager.initialize()
    assert.equal(status.defaultAccountRef, LOCAL_CODEX_ACCOUNT_REF)
    assert.deepEqual(
      status.accounts.map((account) => [account.accountRef, account.isLocal]),
      [[LOCAL_CODEX_ACCOUNT_REF, true], ['acct-managed', false]]
    )
    await assert.rejects(
      () => manager.remove(LOCAL_CODEX_ACCOUNT_REF),
      /cannot be removed/
    )

    const quotaFile = noopHome.accounts.codex.quota(LOCAL_CODEX_ACCOUNT_REF)
    assert.equal(quotaFile.startsWith(root + path.sep), true)
    assert.equal(quotaFile.startsWith(localCodexHome + path.sep), false)
    const quota = { fetchedAt: '2026-11-01T00:00:00.000Z', buckets: [] }
    await mkdir(path.dirname(quotaFile), { recursive: true })
    await writeFile(quotaFile, JSON.stringify(quota))
    const local = (await manager.statusWithQuotas()).accounts.find(
      (account) => account.accountRef === LOCAL_CODEX_ACCOUNT_REF
    )
    assert.deepEqual(local?.quota, quota)

    await manager.setDefault('acct-managed')
    const restored = new DesktopCodexAccountManager({
      noopHome,
      localCodexHome,
      binaryPath: path.join(root, 'missing-codex'),
    })
    assert.equal((await restored.initialize()).defaultAccountRef, 'acct-managed')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
