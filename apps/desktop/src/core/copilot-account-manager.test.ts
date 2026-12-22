import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import {
  checkCopilotGitHubToken,
  DesktopCopilotAccountManager,
  LOCAL_COPILOT_CLI_ACCOUNT_REF,
} from './copilot-account-manager.ts'
import { resolveNoopHome } from './noop-home.ts'

function memoryStorage() {
  return {
    isEncryptionAvailable: () => true,
    encryptString: (value: string) => Buffer.from(value, 'utf8'),
    decryptString: (value: Buffer) => value.toString('utf8'),
  }
}

async function withManager(run: (manager: DesktopCopilotAccountManager) => Promise<void>) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'noop-copilot-accounts-'))
  try {
    const manager = new DesktopCopilotAccountManager({
      noopHome: resolveNoopHome({ homePath: root }),
      safeStorage: memoryStorage(),
      fetch: (async () => new Response(null, { status: 200 })) as typeof fetch,
    })
    await manager.initialize()
    await run(manager)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

test('token and BYOK accounts become runtime lanes; the local CLI stays default until changed', async () => {
  await withManager(async (manager) => {
    await assert.rejects(manager.addToken({ token: 'ghp_classic' }), /Classic personal access tokens/)
    const withToken = await manager.addToken({ token: 'github_pat_abc', label: 'Work' })
    assert.equal(withToken.defaultAccountRef, LOCAL_COPILOT_CLI_ACCOUNT_REF)
    const tokenRef = withToken.accounts[1]!.accountRef
    assert.equal(withToken.accounts[1]!.detail, 'github_pat_abc••••••••')
    const withByok = await manager.addByok({
      providerType: 'openai',
      baseUrl: 'http://localhost:11434/v1',
      model: 'llama3',
    })
    const byokRef = withByok.accounts[2]!.accountRef

    assert.deepEqual(await manager.runtimeAccounts(), [
      {
        accountRef: tokenRef,
        configRef: `copilot-account:${tokenRef}`,
        environment: { COPILOT_GITHUB_TOKEN: 'github_pat_abc', GH_TOKEN: 'github_pat_abc' },
      },
      {
        accountRef: byokRef,
        configRef: `copilot-account:${byokRef}`,
        environment: {
          COPILOT_PROVIDER_TYPE: 'openai',
          COPILOT_PROVIDER_BASE_URL: 'http://localhost:11434/v1',
          COPILOT_MODEL: 'llama3',
        },
      },
    ])

    assert.equal((await manager.setDefault(tokenRef)).defaultAccountRef, tokenRef)
    const afterRemove = await manager.remove(tokenRef)
    assert.equal(afterRemove.defaultAccountRef, LOCAL_COPILOT_CLI_ACCOUNT_REF)
    assert.equal((await manager.runtimeAccounts()).length, 1)
  })
})

test('token status comes from GitHub /user: 200 with expiry, past expiry, 401, network error', async () => {
  const seen: Array<{ url: string; auth: string | null }> = []
  const respond =
    (status: number, headers: Record<string, string> = {}) =>
    async (url: string | URL | Request, init?: RequestInit) => {
      seen.push({ url: String(url), auth: new Headers(init?.headers).get('authorization') })
      return new Response(null, { status, headers })
    }
  const check = (fetchImpl: unknown) =>
    checkCopilotGitHubToken('github_pat_abc', fetchImpl as typeof fetch)

  assert.deepEqual(
    await check(respond(200, { 'github-authentication-token-expiration': '2999-01-05 00:00:00 UTC' })),
    { status: 'connected', statusDetail: 'Expires 2999-01-05', quota: null }
  )
  assert.deepEqual(seen[0], { url: 'https://api.github.com/user', auth: 'Bearer github_pat_abc' })
  assert.deepEqual(
    await check(respond(200, { 'github-authentication-token-expiration': '2020-01-05 10:00:00 -0800' })),
    { status: 'expired', statusDetail: 'Expired 2020-01-05', quota: null }
  )
  assert.equal((await check(respond(200))).status, 'connected')
  assert.equal((await check(respond(401))).status, 'reauth_required')
  assert.equal(
    (
      await check(async () => {
        throw new TypeError('fetch failed')
      })
    ).status,
    'unavailable'
  )
})

test('token check maps the copilot_internal premium quota; a failing quota endpoint keeps status', async () => {
  const quotaBody = {
    copilot_plan: 'individual',
    quota_reset_date: '2026-12-01',
    quota_snapshots: {
      premium_interactions: {
        unlimited: false,
        entitlement: 1500,
        remaining: 1406,
        percent_remaining: 93.7,
        overage_permitted: false,
      },
      chat: { unlimited: true },
    },
  }
  const seen: Array<{ url: string; auth: string | null }> = []
  const github = (quotaStatus: number) =>
    (async (url: string | URL | Request, init?: RequestInit) => {
      seen.push({ url: String(url), auth: new Headers(init?.headers).get('authorization') })
      if (String(url).endsWith('/copilot_internal/user')) {
        return quotaStatus === 200
          ? Response.json(quotaBody)
          : new Response(null, { status: quotaStatus })
      }
      return new Response(null, { status: 200 })
    }) as typeof fetch

  assert.deepEqual(await checkCopilotGitHubToken('gho_abc', github(200)), {
    status: 'connected',
    statusDetail: null,
    quota: {
      premiumRemaining: 1406,
      premiumEntitlement: 1500,
      premiumUnlimited: false,
      resetDate: '2026-12-01',
      plan: 'individual',
    },
  })
  assert.deepEqual(seen[1], {
    url: 'https://api.github.com/copilot_internal/user',
    auth: 'token gho_abc',
  })
  assert.deepEqual(await checkCopilotGitHubToken('github_pat_abc', github(403)), {
    status: 'connected',
    statusDetail: null,
    quota: null,
  })
})

test('an added token starts as checking and is updated through onStatusChange', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'noop-copilot-accounts-'))
  try {
    let resolveConnected!: (status: string) => void
    const connected = new Promise<string>((resolve) => (resolveConnected = resolve))
    const manager = new DesktopCopilotAccountManager({
      noopHome: resolveNoopHome({ homePath: root }),
      safeStorage: memoryStorage(),
      fetch: (async () => new Response(null, { status: 200 })) as typeof fetch,
      onStatusChange: (status) => {
        const token = status.accounts.find((account) => account.kind === 'token')
        if (token && token.status !== 'checking') resolveConnected(token.status)
      },
    })
    await manager.initialize()
    const added = await manager.addToken({ token: 'github_pat_abc' })
    assert.equal(added.accounts[0]!.status, 'unchecked')
    assert.equal(added.accounts[1]!.status, 'checking')
    assert.equal(await connected, 'connected')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
