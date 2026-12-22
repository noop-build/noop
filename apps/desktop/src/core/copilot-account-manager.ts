import { spawn } from 'node:child_process'
import { cliStorageEnvironment, COPILOT_ACP_ARGS } from '@noop-build/unified-agent-runtime/harness-environment'
import { randomUUID } from 'node:crypto'
import os from 'node:os'
import { createInterface } from 'node:readline'
import { readFile, rm } from 'node:fs/promises'
import {
  isFileMissing,
  writePrivate,
  type SafeStorage,
} from './account-registry-store'
import type { NoopHome } from './noop-home'

/** The `copilot` CLI's own login; always present, never stored by Noop. */
export const LOCAL_COPILOT_CLI_ACCOUNT_REF = 'copilot-local'

export const COPILOT_PROVIDER_TYPES = ['openai', 'azure', 'anthropic', 'google'] as const
export type CopilotProviderType = (typeof COPILOT_PROVIDER_TYPES)[number]

export type DesktopCopilotAccountStatus =
  | 'checking'
  | 'connected'
  | 'reauth_required'
  | 'expired'
  | 'unavailable'
  | 'unchecked'

/** Premium request balance from GitHub's `copilot_internal/user`; token accounts only. */
export type DesktopCopilotQuota = {
  premiumRemaining: number | null
  premiumEntitlement: number | null
  premiumUnlimited: boolean | null
  /** e.g. "2026-12-01" */
  resetDate: string | null
  plan: string | null
}

type AccountCheck = {
  status: DesktopCopilotAccountStatus
  statusDetail: string | null
  quota?: DesktopCopilotQuota | null
}

export type DesktopCopilotAccount = {
  accountRef: string
  kind: 'localCli' | 'token' | 'byok'
  label: string
  detail: string | null
  status: DesktopCopilotAccountStatus
  /** Short, non-secret note about the status, e.g. "Expires 2027-01-05". */
  statusDetail: string | null
  quota?: DesktopCopilotQuota | null
  isDefault: boolean
  isLocal?: boolean
}

export type DesktopCopilotAccountsStatus = {
  defaultAccountRef: string
  accounts: DesktopCopilotAccount[]
}

export type DesktopCopilotByokInput = {
  label?: string
  providerType: CopilotProviderType
  baseUrl: string
  apiKey?: string
  model: string
}

/** One extra `copilot` runtime lane per stored account (see `copilotAccountLanes`). */
export type CopilotAccountRuntimeDescriptor = {
  accountRef: string
  configRef: string
  environment: Record<string, string>
}

export class DesktopCopilotCredentialStoreUnavailableError extends Error {}

type CopilotAccountRecord =
  | {
      accountRef: string
      kind: 'token'
      label: string | null
      /** Non-secret display hint: token prefix plus a few chars, rest redacted. */
      tokenHint?: string
      createdAt: string
    }
  | {
      accountRef: string
      kind: 'byok'
      label: string | null
      providerType: CopilotProviderType
      baseUrl: string
      model: string
      hasApiKey: boolean
      createdAt: string
    }

type Registry = {
  version: 1
  defaultAccountRef: string | null
  accounts: CopilotAccountRecord[]
}

/**
 * Copilot CLI accepts fine-grained PATs (`github_pat_`) and OAuth tokens from
 * the Copilot CLI / gh apps (`gho_`, `ghu_`); classic PATs are rejected
 * (`copilot login --help`).
 */
export function validateCopilotGitHubToken(raw: string): string {
  const token = raw.trim()
  if (!token) throw new Error('GitHub token is required.')
  if (token.startsWith('ghp_')) {
    throw new Error(
      'Classic personal access tokens (ghp_) are not supported by Copilot CLI. Use a fine-grained token (github_pat_) with the "Copilot Requests" permission.'
    )
  }
  if (!/^(github_pat_|gho_|ghu_)/.test(token)) {
    throw new Error(
      'Expected a fine-grained personal access token (github_pat_) or a GitHub OAuth token (gho_, ghu_).'
    )
  }
  return token
}

/** `github_pat_11ABCD...` -> `github_pat_11AB••••••••`; only the prefix and 4 chars stay visible. */
export function redactCopilotGitHubToken(token: string): string {
  const prefix = /^(github_pat_|gho_|ghu_)/.exec(token)?.[1] ?? ''
  return `${prefix}${token.slice(prefix.length, prefix.length + 4)}••••••••`
}

export class DesktopCopilotAccountManager {
  #registry: Registry = { version: 1, defaultAccountRef: null, accounts: [] }
  #operation = Promise.resolve()
  #checks = new Map<string, AccountCheck>()

  constructor(
    private readonly args: {
      noopHome: NoopHome
      safeStorage?: SafeStorage
      platform?: NodeJS.Platform
      onStatusChange?: (status: DesktopCopilotAccountsStatus) => void
      /** Installed `copilot` binary; when omitted the local CLI login is not checked. */
      resolveLocalCliBinary?: () => string | null
      fetch?: typeof fetch
    }
  ) {}

  async initialize() {
    await this.#serialize(async () => {
      this.#registry = await this.#loadRegistry()
    })
    this.#checkLocalCli()
    for (const account of this.#registry.accounts) {
      if (account.kind !== 'token') continue
      void this.#readCredential(account.accountRef).then(
        (token) => this.#checkToken(account.accountRef, token),
        () =>
          this.#setCheck(account.accountRef, {
            status: 'unavailable',
            statusDetail: 'Stored token could not be read',
          })
      )
    }
    return this.status()
  }

  #checkToken(accountRef: string, token: string) {
    this.#checks.set(accountRef, { status: 'checking', statusDetail: null })
    return checkCopilotGitHubToken(token, this.args.fetch ?? fetch).then((check) =>
      this.#setCheck(accountRef, check)
    )
  }

  #checkLocalCli() {
    if (!this.args.resolveLocalCliBinary) return
    const binary = this.args.resolveLocalCliBinary()
    if (!binary) {
      this.#checks.set(LOCAL_COPILOT_CLI_ACCOUNT_REF, {
        status: 'unavailable',
        statusDetail: 'Copilot CLI not found',
      })
      return
    }
    this.#checks.set(LOCAL_COPILOT_CLI_ACCOUNT_REF, { status: 'checking', statusDetail: null })
    void probeCopilotCliLogin(binary, this.args.noopHome).then((check) =>
      this.#setCheck(LOCAL_COPILOT_CLI_ACCOUNT_REF, check)
    )
  }

  #setCheck(accountRef: string, check: AccountCheck) {
    if (
      accountRef !== LOCAL_COPILOT_CLI_ACCOUNT_REF &&
      !this.#registry.accounts.some((account) => account.accountRef === accountRef)
    ) {
      return
    }
    this.#checks.set(accountRef, check)
    this.#changed()
  }

  #check(accountRef: string, kind: DesktopCopilotAccount['kind']): AccountCheck {
    return (
      this.#checks.get(accountRef) ??
      (kind === 'byok'
        ? { status: 'unchecked', statusDetail: 'Not checked' }
        : kind === 'localCli'
          ? { status: 'unchecked', statusDetail: 'Uses CLI login' }
          : { status: 'checking', statusDetail: null })
    )
  }

  status(): DesktopCopilotAccountsStatus {
    const defaultAccountRef =
      this.#registry.defaultAccountRef ?? LOCAL_COPILOT_CLI_ACCOUNT_REF
    return {
      defaultAccountRef,
      accounts: [
        {
          accountRef: LOCAL_COPILOT_CLI_ACCOUNT_REF,
          kind: 'localCli',
          label: 'Local Copilot CLI',
          detail:
            'Built in: uses whatever account the installed `copilot` CLI is logged in to. Manage that login in the `copilot` CLI itself.',
          ...this.#check(LOCAL_COPILOT_CLI_ACCOUNT_REF, 'localCli'),
          isDefault: defaultAccountRef === LOCAL_COPILOT_CLI_ACCOUNT_REF,
          isLocal: true,
        },
        ...this.#registry.accounts.map((account) => ({
          accountRef: account.accountRef,
          kind: account.kind,
          label:
            account.label ??
            (account.kind === 'token' ? 'GitHub token' : 'Custom provider'),
          detail:
            account.kind === 'token'
              ? (account.tokenHint ?? null)
              : `${account.providerType} · ${account.model}`,
          ...this.#check(account.accountRef, account.kind),
          isDefault: account.accountRef === defaultAccountRef,
        })),
      ],
    }
  }

  async addToken(input: { token: string; label?: string }) {
    const token = validateCopilotGitHubToken(input.token)
    return this.#serialize(async () => {
      const accountRef = createAccountRef()
      await this.#storeCredential(accountRef, token)
      this.#registry.accounts.push({
        accountRef,
        kind: 'token',
        label: input.label?.trim() || null,
        tokenHint: redactCopilotGitHubToken(token),
        createdAt: new Date().toISOString(),
      })
      await this.#saveRegistry()
      void this.#checkToken(accountRef, token)
      this.#changed()
      return this.status()
    })
  }

  async addByok(input: DesktopCopilotByokInput) {
    if (!COPILOT_PROVIDER_TYPES.includes(input.providerType)) {
      throw new Error('Provider type is invalid.')
    }
    const baseUrl = input.baseUrl.trim()
    if (!/^https?:\/\/\S+$/.test(baseUrl)) {
      throw new Error('Provider base URL must start with http:// or https://.')
    }
    const model = input.model.trim()
    if (!model) throw new Error('Model is required.')
    const apiKey = input.apiKey?.trim() ?? ''
    return this.#serialize(async () => {
      const accountRef = createAccountRef()
      if (apiKey) await this.#storeCredential(accountRef, apiKey)
      this.#registry.accounts.push({
        accountRef,
        kind: 'byok',
        label: input.label?.trim() || null,
        providerType: input.providerType,
        baseUrl,
        model,
        hasApiKey: Boolean(apiKey),
        createdAt: new Date().toISOString(),
      })
      await this.#saveRegistry()
      this.#changed()
      return this.status()
    })
  }

  async remove(accountRef: string) {
    return this.#serialize(async () => {
      this.#requireAccount(accountRef)
      this.#registry.accounts = this.#registry.accounts.filter(
        (account) => account.accountRef !== accountRef
      )
      if (this.#registry.defaultAccountRef === accountRef) {
        this.#registry.defaultAccountRef = null
      }
      this.#checks.delete(accountRef)
      await rm(this.args.noopHome.accounts.copilot.accountRoot(accountRef), {
        recursive: true,
        force: true,
      })
      await this.#saveRegistry()
      this.#changed()
      return this.status()
    })
  }

  async setDefault(accountRef: string) {
    return this.#serialize(async () => {
      if (accountRef === LOCAL_COPILOT_CLI_ACCOUNT_REF) {
        this.#registry.defaultAccountRef = null
      } else {
        this.#requireAccount(accountRef)
        this.#registry.defaultAccountRef = accountRef
      }
      await this.#saveRegistry()
      this.#changed()
      return this.status()
    })
  }

  /** Stored accounts with their decrypted credential as `copilot` CLI environment variables. */
  async runtimeAccounts(): Promise<CopilotAccountRuntimeDescriptor[]> {
    const accounts = await Promise.all(
      this.#registry.accounts.map(
        async (account): Promise<CopilotAccountRuntimeDescriptor | null> => {
          let environment: Record<string, string>
          if (account.kind === 'token') {
            // An unreadable credential leaves that account out instead of
            // blocking the runtime.
            const token = await this.#readCredential(account.accountRef).catch(() => null)
            if (token === null) return null
            // When COPILOT_GITHUB_TOKEN is rejected, Copilot CLI falls back to
            // the `gh` CLI login (`gh auth token`). Pinning GH_TOKEN to the same
            // token makes that fallback return this account's token too, so a
            // bad token fails instead of running on the machine's own login.
            environment = { COPILOT_GITHUB_TOKEN: token, GH_TOKEN: token }
          } else {
            environment = {
              COPILOT_PROVIDER_TYPE: account.providerType,
              COPILOT_PROVIDER_BASE_URL: account.baseUrl,
              COPILOT_MODEL: account.model,
            }
            if (account.hasApiKey) {
              const apiKey = await this.#readCredential(account.accountRef).catch(() => null)
              if (apiKey === null) return null
              environment.COPILOT_PROVIDER_API_KEY = apiKey
            }
          }
          return {
            accountRef: account.accountRef,
            configRef: `copilot-account:${account.accountRef}`,
            environment,
          }
        }
      )
    )
    return accounts.filter(
      (account): account is CopilotAccountRuntimeDescriptor => account !== null
    )
  }

  #assertStorageAvailable() {
    const store = this.args.safeStorage
    if (
      !store?.isEncryptionAvailable() ||
      ((this.args.platform ?? process.platform) === 'linux' &&
        store.getSelectedStorageBackend?.() === 'basic_text')
    ) {
      throw new DesktopCopilotCredentialStoreUnavailableError(
        'Secure Copilot credential storage is unavailable.'
      )
    }
  }

  async #storeCredential(accountRef: string, secret: string) {
    this.#assertStorageAvailable()
    const encrypted = this.args.safeStorage!.encryptString(secret)
    await writePrivate(this.args.noopHome.accounts.copilot.credential(accountRef), encrypted)
  }

  async #readCredential(accountRef: string): Promise<string> {
    this.#assertStorageAvailable()
    const encrypted = await readFile(this.args.noopHome.accounts.copilot.credential(accountRef))
    return this.args.safeStorage!.decryptString(encrypted)
  }

  async #loadRegistry(): Promise<Registry> {
    try {
      const parsed = JSON.parse(
        await readFile(this.args.noopHome.accounts.copilot.registry, 'utf8')
      ) as Registry
      if (
        parsed.version !== 1 ||
        !Array.isArray(parsed.accounts) ||
        (parsed.defaultAccountRef !== null && typeof parsed.defaultAccountRef !== 'string') ||
        parsed.accounts.some(
          (account) =>
            !account ||
            typeof account !== 'object' ||
            typeof account.accountRef !== 'string' ||
            (account.kind !== 'token' && account.kind !== 'byok')
        )
      ) {
        throw new Error('Copilot account registry is invalid.')
      }
      return parsed
    } catch (error) {
      if (isFileMissing(error)) {
        return { version: 1, defaultAccountRef: null, accounts: [] }
      }
      throw error
    }
  }

  async #saveRegistry() {
    await writePrivate(
      this.args.noopHome.accounts.copilot.registry,
      `${JSON.stringify(this.#registry, null, 2)}\n`
    )
  }

  #requireAccount(accountRef: string) {
    const account = this.#registry.accounts.find((candidate) => candidate.accountRef === accountRef)
    if (!account) throw new Error('Copilot account does not exist.')
    return account
  }

  #serialize<T>(operation: () => Promise<T>) {
    const next = this.#operation.then(operation, operation)
    this.#operation = next.then(
      () => undefined,
      () => undefined
    )
    return next
  }

  #changed() {
    this.args.onStatusChange?.(this.status())
  }
}

/**
 * Extra `copilot` universal-driver lanes, one per stored account. The plain
 * `{ driverId: 'copilot', binary }` lane stays as the local-CLI lane.
 */
export async function copilotAccountLanes(
  manager: DesktopCopilotAccountManager | null,
  agents: ReadonlyArray<{ id: string; executablePath: string }>
) {
  const copilot = agents.find((agent) => agent.id === 'copilot')
  if (!manager || !copilot) return []
  const accounts = await manager.runtimeAccounts().catch(() => [])
  return accounts.map((account) => ({
    driverId: 'copilot',
    binary: copilot.executablePath,
    configRef: account.configRef,
    accountRef: `copilot:${account.accountRef}`,
    environment: account.environment,
  }))
}

/**
 * Asks GitHub who owns the token (`GET /user`). The token goes only to
 * api.github.com. 401 means GitHub rejects it (revoked or expired).
 */
export async function checkCopilotGitHubToken(
  token: string,
  fetchImpl: typeof fetch
): Promise<AccountCheck> {
  let response: Response
  try {
    response = await fetchImpl('https://api.github.com/user', {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'User-Agent': 'noop-desktop',
      },
      signal: AbortSignal.timeout(15_000),
    })
  } catch {
    return { status: 'unavailable', statusDetail: 'GitHub unreachable' }
  }
  if (response.status === 401) {
    return { status: 'reauth_required', statusDetail: 'GitHub rejected this token' }
  }
  if (!response.ok) {
    return { status: 'unavailable', statusDetail: `GitHub returned ${response.status}` }
  }
  const quota = await fetchCopilotQuota(token, fetchImpl)
  const expiration = response.headers.get('github-authentication-token-expiration')
  const expiresAt = expiration ? parseGitHubExpiration(expiration) : null
  if (!expiresAt) return { status: 'connected', statusDetail: null, quota }
  const day = expiresAt.toISOString().slice(0, 10)
  return expiresAt.getTime() <= Date.now()
    ? { status: 'expired', statusDetail: `Expired ${day}`, quota }
    : { status: 'connected', statusDetail: `Expires ${day}`, quota }
}

/**
 * Premium request balance from `GET /copilot_internal/user`, the internal
 * endpoint Copilot clients use. Any failure (e.g. a token type the endpoint
 * does not accept) yields null and never changes the account status.
 */
async function fetchCopilotQuota(
  token: string,
  fetchImpl: typeof fetch
): Promise<DesktopCopilotQuota | null> {
  try {
    const response = await fetchImpl('https://api.github.com/copilot_internal/user', {
      headers: {
        Authorization: `token ${token}`,
        Accept: 'application/json',
        'User-Agent': 'noop-desktop',
      },
      signal: AbortSignal.timeout(15_000),
    })
    if (!response.ok) return null
    const body = (await response.json()) as {
      copilot_plan?: unknown
      quota_reset_date?: unknown
      quota_snapshots?: { premium_interactions?: Record<string, unknown> }
    }
    const premium = body?.quota_snapshots?.premium_interactions
    const num = (value: unknown) =>
      typeof value === 'number' && Number.isFinite(value) ? value : null
    const str = (value: unknown) => (typeof value === 'string' && value ? value : null)
    return {
      premiumRemaining: num(premium?.remaining),
      premiumEntitlement: num(premium?.entitlement),
      premiumUnlimited: typeof premium?.unlimited === 'boolean' ? premium.unlimited : null,
      resetDate: str(body?.quota_reset_date),
      plan: str(body?.copilot_plan),
    }
  } catch {
    return null
  }
}

/** GitHub sends e.g. `2027-01-05 00:00:00 UTC` or `2027-01-05 10:20:30 -0800`. */
function parseGitHubExpiration(value: string): Date | null {
  const match = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2}) (UTC|[+-]\d{4})$/.exec(value.trim())
  if (!match) return null
  const [, day, time, zone] = match
  const offset = zone === 'UTC' ? 'Z' : `${zone!.slice(0, 3)}:${zone!.slice(3)}`
  const date = new Date(`${day}T${time}${offset}`)
  return Number.isNaN(date.getTime()) ? null : date
}

/**
 * Starts `copilot --acp` and opens a session without prompting, so no model
 * request is spent. Copilot CLI answers `session/new` with "Authentication
 * required" when none of its logins (keychain, env tokens, `gh`) work.
 * The empty session created by the login check belongs to Noop.
 */
export function probeCopilotCliLogin(binary: string, home: NoopHome): Promise<AccountCheck> {
  return new Promise((resolve) => {
    let settled = false
    const child = spawn(binary, COPILOT_ACP_ARGS, {
      env: { ...process.env, ...cliStorageEnvironment(home.runtime.localDesktop.state, 'copilot') },
      stdio: ['pipe', 'pipe', 'ignore'],
    })
    const finish = (check: AccountCheck) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      child.kill()
      resolve(check)
    }
    const timer = setTimeout(
      () => finish({ status: 'unavailable', statusDetail: 'Copilot CLI did not respond' }),
      30_000
    )
    child.on('error', () =>
      finish({ status: 'unavailable', statusDetail: 'Copilot CLI could not start' })
    )
    child.on('exit', () =>
      finish({ status: 'unavailable', statusDetail: 'Copilot CLI exited' })
    )
    const send = (message: object) => child.stdin.write(`${JSON.stringify(message)}\n`)
    createInterface({ input: child.stdout }).on('line', (line) => {
      let message: { id?: number; result?: unknown; error?: { message?: string } }
      try {
        message = JSON.parse(line)
      } catch {
        return
      }
      if (message.id === 1) {
        send({
          jsonrpc: '2.0',
          id: 2,
          method: 'session/new',
          params: { cwd: os.tmpdir(), mcpServers: [] },
        })
      } else if (message.id === 2) {
        if (message.result) finish({ status: 'connected', statusDetail: null })
        else if (/auth/i.test(message.error?.message ?? ''))
          finish({ status: 'reauth_required', statusDetail: 'Run `copilot login`' })
        else finish({ status: 'unavailable', statusDetail: 'Copilot CLI check failed' })
      }
    })
    child.stdin.on('error', () => undefined)
    send({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: 1, clientCapabilities: {} },
    })
  })
}

function createAccountRef() {
  return `acct-${randomUUID()}`
}
