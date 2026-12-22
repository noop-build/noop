import { createHash, randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { readFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {
  isFileMissing,
  writePrivate,
  type SafeStorage,
} from './account-registry-store'
import {
  DesktopClaudeOAuthLoginController,
  type ClaudeOAuthSpawnFn,
  type DesktopClaudeOAuthLoginStatus,
} from './claude-oauth-login-controller'
import type { NoopHome } from './noop-home'
import { agentCliModelsCacheKey } from './agent-cli-models'

export const LOCAL_CLAUDE_CLI_ACCOUNT_REF = 'claude-local'

export type DesktopClaudeAccount = {
  accountRef: string
  kind: 'apiKey' | 'oauth' | 'localCli'
  label: string | null
  email: string | null
  planType: string | null
  status: 'connected' | 'reauth_required'
  isDefault: boolean
  isLocal?: boolean
  /** Present when local CLI auth status was inconclusive; never hides the account. */
  authHint?: string | null
  /** Models the Claude CLI reports for this account (empty until read, or when reading failed). */
  models: DesktopClaudeModel[]
  modelsError: string | null
}

/** One row of the Claude CLI's model list (the SDK's `ModelInfo`); `value` is the key the CLI accepts. */
export type DesktopClaudeModel = {
  value: string
  resolvedModel: string | null
  displayName: string
  description: string
  /** SDK `ModelInfo.supportsEffort` / `supportedEffortLevels`, when the CLI reports them. */
  supportsEffort?: boolean
  supportedEffortLevels?: string[]
}

export type ClaudeModelsReader = (input: {
  binaryPath: string
  env: NodeJS.ProcessEnv
}) => Promise<DesktopClaudeModel[]>

export type DesktopClaudeAccountLogin =
  | { state: 'idle' }
  | { state: 'waiting'; verificationUrl: string }
  | { state: 'verifying' }
  | { state: 'error'; message: string }

export type DesktopClaudeAccountsStatus = {
  defaultAccountRef: string | null
  accounts: DesktopClaudeAccount[]
  login: DesktopClaudeAccountLogin
}

export type ClaudeAccountRuntimeDescriptor = {
  accountRef: string
  configRef: string
  claudeConfigDir: string
  credential:
    | { type: 'apiKey'; apiKey: string }
    | { type: 'oauth'; oauthToken: string }
    | { type: 'localCli' }
}

export class DesktopClaudeCredentialStoreUnavailableError extends Error {}

type ClaudeAccountRecord = {
  accountRef: string
  kind: 'apiKey' | 'oauth'
  label: string | null
  email: string | null
  planType: string | null
  createdAt: string
  updatedAt: string
}

type Registry = {
  version: 1
  defaultAccountRef: string | null
  accounts: ClaudeAccountRecord[]
}

type ActiveLogin = {
  controller: DesktopClaudeOAuthLoginController
}

type LocalCliAccount = {
  email: string | null
  planType: string | null
  authHint: string | null
}

const LOCAL_CLI_INCONCLUSIVE_HINT =
  'Could not confirm the local Claude CLI login. Turns will still use the CLI’s own credentials.'
const LOCAL_CLI_SIGNED_OUT_HINT =
  'The local Claude CLI does not appear to be signed in. Run `claude auth login` if a turn fails.'

const LOCAL_CLI_PROBE_TIMEOUT_MS = 8_000
const MODELS_READ_TIMEOUT_MS = 20_000

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function extractJsonObject(text: string): string | null {
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start < 0 || end <= start) return null
  return text.slice(start, end + 1)
}

/** Best-effort parse of `claude auth status --json` (top-level or `{ account }`). */
export function parseClaudeAuthStatusIdentity(raw: string): {
  loggedIn: boolean | null
  email: string | null
  planType: string | null
} {
  try {
    const json = extractJsonObject(raw)
    if (!json) return { loggedIn: null, email: null, planType: null }
    const parsed: unknown = JSON.parse(json)
    const record = isPlainRecord(parsed) ? parsed : {}
    const account = isPlainRecord(record.account) ? record.account : record
    const email =
      typeof account.email === 'string'
        ? account.email
        : typeof record.email === 'string'
          ? record.email
          : null
    const planType =
      typeof account.subscriptionType === 'string'
        ? account.subscriptionType
        : typeof record.subscriptionType === 'string'
          ? record.subscriptionType
          : typeof record.planType === 'string'
            ? record.planType
            : null
    const loggedIn = typeof record.loggedIn === 'boolean' ? record.loggedIn : null
    return { loggedIn, email, planType }
  } catch {
    return { loggedIn: null, email: null, planType: null }
  }
}

/**
 * Host Claude credentials a Noop-managed account lane replaces with its own
 * (same rule as unified-agent-runtime drivers/claude/credentials.ts). The user's own `claude`
 * (`localCli`) keeps them and runs with the host env as-is.
 */
function withoutClaudeCredentialEnvironment(
  env: NodeJS.ProcessEnv
): NodeJS.ProcessEnv {
  return Object.fromEntries(
    Object.entries(env).filter(
      ([name, value]) =>
        value !== undefined &&
        name !== 'ANTHROPIC_API_KEY' &&
        name !== 'ANTHROPIC_AUTH_TOKEN' &&
        name !== 'CLAUDE_CODE_OAUTH_TOKEN' &&
        name !== 'CLAUDE_CONFIG_DIR'
    )
  )
}

function defaultClaudeCliConfigDir() {
  return path.join(os.homedir(), '.claude')
}

export class DesktopClaudeAccountManager {
  #registry: Registry = { version: 1, defaultAccountRef: null, accounts: [] }
  #operation = Promise.resolve()
  #activeLogin: ActiveLogin | null = null
  #loginStatus: DesktopClaudeAccountLogin = { state: 'idle' }
  #localCliAccount: LocalCliAccount | null = null
  #models = new Map<string, { models: DesktopClaudeModel[]; error: string | null }>()
  /** Cache key each account's list was last read under; unchanged keys are not re-read. */
  #modelKeys = new Map<string, string>()

  constructor(
    private readonly args: {
      noopHome: NoopHome
      safeStorage?: SafeStorage
      platform?: NodeJS.Platform
      resolveBinaryPath?: () => Promise<string | null>
      /** Opt-in detection of the user's own `claude auth status` sign-in. */
      detectLocalCli?: boolean
      env?: NodeJS.ProcessEnv
      /** Test-only hook; defaults to the real `node:child_process.spawn`. */
      spawn?: ClaudeOAuthSpawnFn
      onStatusChange?: () => void
      /** Reads each account's model list from the Claude CLI; omitted means no models are read. */
      readModels?: ClaudeModelsReader
      /** Called when a model list read finishes (models never change the runtime's accounts). */
      onModelsChange?: () => void
    }
  ) {}

  async initialize() {
    await this.#serialize(async () => {
      this.#registry = await this.#loadRegistry()
      if (this.args.detectLocalCli) {
        this.#localCliAccount = await this.#probeLocalCliAuth()
      }
    })
    this.#refreshModels()
    return this.status()
  }

  async refreshLocalCli() {
    if (this.args.detectLocalCli) {
      this.#localCliAccount = await this.#probeLocalCliAuth()
      this.#changed()
      this.#refreshModels([LOCAL_CLAUDE_CLI_ACCOUNT_REF])
    }
    return this.status()
  }

  /** Re-reads model lists whose cache key changed (all accounts, or the given ones), in the background. */
  refreshModels(accountRefs?: string[]) {
    this.#refreshModels(accountRefs)
  }

  /** The last model-list read error for one account, if any. */
  modelsError(accountRef: string): string | null {
    return this.#models.get(accountRef)?.error ?? null
  }

  /** The Claude CLI's model list for one account, as last read. */
  models(accountRef: string): DesktopClaudeModel[] {
    return this.#models.get(accountRef)?.models ?? []
  }

  status(): DesktopClaudeAccountsStatus {
    const effectiveDefault =
      this.#registry.defaultAccountRef ??
      (this.#localCliAccount ? LOCAL_CLAUDE_CLI_ACCOUNT_REF : null)
    const managed: DesktopClaudeAccount[] = this.#registry.accounts.map((account) => ({
      accountRef: account.accountRef,
      kind: account.kind,
      label: account.label,
      email: account.email,
      planType: account.planType,
      status: 'connected',
      isDefault: account.accountRef === effectiveDefault,
      ...this.#modelsStatus(account.accountRef),
    }))
    const localList: DesktopClaudeAccount[] = this.#localCliAccount
      ? [
          {
            accountRef: LOCAL_CLAUDE_CLI_ACCOUNT_REF,
            kind: 'localCli',
            label: this.#localCliAccount.email ?? 'Local Claude CLI',
            email: this.#localCliAccount.email,
            planType: this.#localCliAccount.planType,
            status: 'connected',
            isDefault: effectiveDefault === LOCAL_CLAUDE_CLI_ACCOUNT_REF,
            isLocal: true,
            authHint: this.#localCliAccount.authHint,
            ...this.#modelsStatus(LOCAL_CLAUDE_CLI_ACCOUNT_REF),
          },
        ]
      : []
    return {
      defaultAccountRef: effectiveDefault,
      accounts: [...localList, ...managed],
      login: structuredClone(this.#loginStatus),
    }
  }

  async add(input: { apiKey: string; accountRef?: string; label?: string }) {
    return this.#serialize(async () => {
      const apiKey = input.apiKey.trim()
      if (!apiKey) throw new Error('Claude API key is required.')
      const accountRef = input.accountRef ?? createAccountRef()
      if (this.#registry.accounts.some((account) => account.accountRef === accountRef)) {
        throw new Error('Claude account already exists.')
      }
      await this.#storeCredential(accountRef, apiKey)
      const now = new Date().toISOString()
      this.#registry.accounts.push({
        accountRef,
        kind: 'apiKey',
        label: input.label?.trim() || null,
        email: null,
        planType: null,
        createdAt: now,
        updatedAt: now,
      })
      if (!this.#registry.defaultAccountRef && !this.#localCliAccount) {
        this.#registry.defaultAccountRef = accountRef
      }
      await this.#saveRegistry()
      this.#changed()
      this.#refreshModels([accountRef])
      return this.status()
    })
  }

  /** Starts the `claude setup-token` OAuth flow; resolves once the login URL is ready to show. */
  async startOAuthLogin() {
    if (this.#activeLogin) throw new Error('Another Claude account login is already active.')
    const binaryPath = await this.args.resolveBinaryPath?.()
    if (!binaryPath) {
      throw new Error('Claude Code is not installed. Install the `claude` CLI and try again.')
    }
    const controller = new DesktopClaudeOAuthLoginController({
      binaryPath,
      env: this.args.env,
      spawn: this.args.spawn,
    })
    this.#activeLogin = { controller }
    try {
      const started = await controller.start()
      if (started.state !== 'waiting') throw new Error('Claude OAuth login failed to start.')
      this.#loginStatus = { state: 'waiting', verificationUrl: started.verificationUrl }
      this.#changed()
      return this.status()
    } catch (error) {
      this.#activeLogin = null
      const message = error instanceof Error ? error.message : 'Claude OAuth login failed to start.'
      this.#loginStatus = { state: 'error', message }
      this.#changed()
      throw error
    }
  }

  /** Submits the code the user pasted back from the browser and, on success, saves the new account. */
  async submitOAuthCode(code: string) {
    const active = this.#activeLogin
    if (!active) throw new Error('Claude OAuth login is not active.')
    this.#loginStatus = { state: 'verifying' }
    this.#changed()
    let result: DesktopClaudeOAuthLoginStatus
    try {
      result = await active.controller.submitCode(code)
    } catch (error) {
      this.#activeLogin = null
      const message = error instanceof Error ? error.message : 'Claude OAuth login failed.'
      this.#loginStatus = { state: 'error', message }
      this.#changed()
      throw error
    }
    if (result.state !== 'connected') {
      this.#activeLogin = null
      const message = 'Claude OAuth login did not complete.'
      this.#loginStatus = { state: 'error', message }
      this.#changed()
      throw new Error(message)
    }
    return this.#serialize(async () => {
      const accountRef = createAccountRef()
      await this.#storeCredential(accountRef, result.oauthToken)
      const now = new Date().toISOString()
      this.#registry.accounts.push({
        accountRef,
        kind: 'oauth',
        label: result.identity.email,
        email: result.identity.email,
        planType: result.identity.subscriptionType,
        createdAt: now,
        updatedAt: now,
      })
      if (!this.#registry.defaultAccountRef && !this.#localCliAccount) {
        this.#registry.defaultAccountRef = accountRef
      }
      await this.#saveRegistry()
      this.#activeLogin = null
      this.#loginStatus = { state: 'idle' }
      this.#changed()
      this.#refreshModels([accountRef])
      return this.status()
    })
  }

  async cancelOAuthLogin() {
    const active = this.#activeLogin
    this.#activeLogin = null
    this.#loginStatus = { state: 'idle' }
    this.#changed()
    await active?.controller.cancel()
    return this.status()
  }

  async remove(accountRef: string) {
    return this.#serialize(async () => {
      this.#requireAccount(accountRef)
      this.#registry.accounts = this.#registry.accounts.filter(
        (account) => account.accountRef !== accountRef
      )
      if (this.#registry.defaultAccountRef === accountRef) {
        this.#registry.defaultAccountRef = this.#localCliAccount
          ? null
          : this.#registry.accounts[0]?.accountRef ?? null
      }
      await rm(this.args.noopHome.accounts.claude.accountRoot(accountRef), {
        recursive: true,
        force: true,
      })
      this.#models.delete(accountRef)
      this.#modelKeys.delete(accountRef)
      await this.#saveRegistry()
      this.#changed()
      return this.status()
    })
  }

  async setDefault(accountRef: string) {
    return this.#serialize(async () => {
      if (accountRef === LOCAL_CLAUDE_CLI_ACCOUNT_REF && this.#localCliAccount) {
        this.#registry.defaultAccountRef = null
        await this.#saveRegistry()
        this.#changed()
        return this.status()
      }
      this.#requireAccount(accountRef)
      this.#registry.defaultAccountRef = accountRef
      await this.#saveRegistry()
      this.#changed()
      return this.status()
    })
  }

  /** Connected accounts, with their decrypted credential, for the runtime supervisor. */
  async runtimeAccounts(): Promise<ClaudeAccountRuntimeDescriptor[]> {
    const accounts: Array<ClaudeAccountRuntimeDescriptor | null> = await Promise.all(
      this.#registry.accounts.map(async (account): Promise<ClaudeAccountRuntimeDescriptor | null> => {
        // An unreadable credential leaves that account out (the user signs in
        // again) instead of blocking the runtime.
        const secret = await this.#readCredential(account.accountRef).catch(
          () => null
        )
        if (secret === null) return null
        return {
          accountRef: account.accountRef,
          configRef: configRef(account.accountRef),
          claudeConfigDir: this.args.noopHome.runtime.localDesktop.claudeHome(account.accountRef),
          credential:
            account.kind === 'oauth'
              ? { type: 'oauth', oauthToken: secret }
              : { type: 'apiKey', apiKey: secret },
        }
      })
    )
    const managed = accounts.filter((account): account is ClaudeAccountRuntimeDescriptor => account !== null)
    const localDescriptor: ClaudeAccountRuntimeDescriptor[] = this.#localCliAccount
      ? [
          {
            accountRef: LOCAL_CLAUDE_CLI_ACCOUNT_REF,
            configRef: configRef(LOCAL_CLAUDE_CLI_ACCOUNT_REF),
            claudeConfigDir: defaultClaudeCliConfigDir(),
            credential: { type: 'localCli' },
          },
        ]
      : []
    return [...localDescriptor, ...managed]
  }

  #modelsStatus(accountRef: string): Pick<DesktopClaudeAccount, 'models' | 'modelsError'> {
    const entry = this.#models.get(accountRef)
    return { models: entry?.models ?? [], modelsError: entry?.error ?? null }
  }

  /**
   * Reads the model list in the background, with the binary and per-account
   * env turns run with, so the list matches what the account's plan allows.
   */
  #refreshModels(accountRefs?: string[]) {
    const readModels = this.args.readModels
    if (!readModels) return
    void (async () => {
      const binaryPath = await this.args.resolveBinaryPath?.().catch(() => null)
      const accounts = (await this.runtimeAccounts().catch(() => [])).filter(
        (account) => !accountRefs || accountRefs.includes(account.accountRef)
      )
      if (accounts.length === 0) return
      let changed = false
      await Promise.all(
        accounts.map(async (account) => {
          if (!binaryPath) {
            this.#modelKeys.delete(account.accountRef)
            this.#models.set(account.accountRef, {
              models: [],
              error: 'Claude Code is not installed. Install the `claude` CLI and try again.',
            })
            changed = true
            return
          }
          const env = claudeAccountEnvironment(this.args.env ?? process.env, account)
          const cacheKey = await claudeModelsCacheKey(binaryPath, account, env)
          if (this.#modelKeys.get(account.accountRef) === cacheKey) return
          this.#modelKeys.set(account.accountRef, cacheKey)
          changed = true
          try {
            const models = await readModels({ binaryPath, env })
            this.#models.set(account.accountRef, { models, error: null })
          } catch (error) {
            this.#models.set(account.accountRef, {
              models: [],
              error: error instanceof Error ? error.message : 'Could not read Claude models.',
            })
          }
        })
      )
      if (changed) this.args.onModelsChange?.()
    })()
  }

  /**
   * If the `claude` binary exists, always return a local-CLI account.
   * Auth status is a hint only — an inconclusive or signed-out probe must
   * not hide the mainline path that uses the CLI's own login.
   */
  async #probeLocalCliAuth(): Promise<LocalCliAccount | null> {
    const binaryPath = await this.args.resolveBinaryPath?.().catch(() => null)
    if (!binaryPath) return null
    return await this.#readLocalCliAuthStatus(binaryPath)
  }

  async #readLocalCliAuthStatus(binaryPath: string): Promise<LocalCliAccount> {
    const spawnFn = this.args.spawn ?? spawn
    const env = this.args.env ?? process.env
    return new Promise((resolve) => {
      let stdout = ''
      let settled = false
      const finish = (result: LocalCliAccount) => {
        if (settled) return
        settled = true
        resolve(result)
      }
      const child = spawnFn(binaryPath, ['auth', 'status', '--json'], {
        env,
        stdio: ['ignore', 'pipe', 'ignore'],
      })
      const timer = setTimeout(() => {
        try {
          child.kill('SIGTERM')
        } catch {
          // ignore
        }
        finish({
          email: null,
          planType: null,
          authHint: LOCAL_CLI_INCONCLUSIVE_HINT,
        })
      }, LOCAL_CLI_PROBE_TIMEOUT_MS)
      child.stdout?.on('data', (chunk: Buffer | string) => {
        stdout += String(chunk)
      })
      child.once('error', () => {
        clearTimeout(timer)
        finish({
          email: null,
          planType: null,
          authHint: LOCAL_CLI_INCONCLUSIVE_HINT,
        })
      })
      child.once('exit', (code) => {
        clearTimeout(timer)
        if (settled) return
        const identity = parseClaudeAuthStatusIdentity(stdout)
        if (code !== 0) {
          finish({
            email: identity.email,
            planType: identity.planType,
            authHint: LOCAL_CLI_INCONCLUSIVE_HINT,
          })
          return
        }
        if (identity.loggedIn === true) {
          finish({
            email: identity.email,
            planType: identity.planType,
            authHint: null,
          })
          return
        }
        if (identity.loggedIn === false) {
          finish({
            email: identity.email,
            planType: identity.planType,
            authHint: LOCAL_CLI_SIGNED_OUT_HINT,
          })
          return
        }
        finish({
          email: identity.email,
          planType: identity.planType,
          authHint: LOCAL_CLI_INCONCLUSIVE_HINT,
        })
      })
    })
  }

  #assertStorageAvailable() {
    const store = this.args.safeStorage
    if (
      !store?.isEncryptionAvailable() ||
      ((this.args.platform ?? process.platform) === 'linux' &&
        store.getSelectedStorageBackend?.() === 'basic_text')
    ) {
      throw new DesktopClaudeCredentialStoreUnavailableError(
        'Secure Claude credential storage is unavailable.'
      )
    }
  }

  async #storeCredential(accountRef: string, secret: string) {
    this.#assertStorageAvailable()
    const encrypted = this.args.safeStorage!.encryptString(secret)
    await writePrivate(this.args.noopHome.accounts.claude.credential(accountRef), encrypted)
  }

  async #readCredential(accountRef: string): Promise<string> {
    this.#assertStorageAvailable()
    const encrypted = await readFile(this.args.noopHome.accounts.claude.credential(accountRef))
    return this.args.safeStorage!.decryptString(encrypted)
  }

  async #loadRegistry(): Promise<Registry> {
    try {
      const parsed = JSON.parse(
        await readFile(this.args.noopHome.accounts.claude.registry, 'utf8')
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
            (account.kind !== 'apiKey' && account.kind !== 'oauth')
        )
      ) {
        throw new Error('Claude account registry is invalid.')
      }
      return {
        ...parsed,
        accounts: parsed.accounts.map((account) => ({
          ...account,
          email: account.email ?? null,
          planType: account.planType ?? null,
        })),
      }
    } catch (error) {
      if (isFileMissing(error)) {
        return { version: 1, defaultAccountRef: null, accounts: [] }
      }
      throw error
    }
  }

  async #saveRegistry() {
    await writePrivate(
      this.args.noopHome.accounts.claude.registry,
      `${JSON.stringify(this.#registry, null, 2)}\n`
    )
  }

  #requireAccount(accountRef: string) {
    const account = this.#registry.accounts.find((candidate) => candidate.accountRef === accountRef)
    if (!account) throw new Error('Claude account does not exist.')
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
    this.args.onStatusChange?.()
  }
}

/** Account identity, credential digest, and stats of the binary and the account's Claude config files. */
function claudeModelsCacheKey(
  binaryPath: string,
  account: ClaudeAccountRuntimeDescriptor,
  env: NodeJS.ProcessEnv
) {
  const credential =
    account.credential.type === 'oauth'
      ? account.credential.oauthToken
      : account.credential.type === 'apiKey'
        ? account.credential.apiKey
        : ''
  return agentCliModelsCacheKey({
    parts: [
      'claude',
      account.accountRef,
      account.credential.type,
      createHash('sha256').update(credential).digest('hex'),
    ],
    env,
    envNames: ['ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN', 'CLAUDE_CONFIG_DIR'],
    files: [
      binaryPath,
      path.join(account.claudeConfigDir, 'settings.json'),
      path.join(account.claudeConfigDir, '.credentials.json'),
      account.credential.type === 'localCli' ? path.join(os.homedir(), '.claude.json') : null,
    ],
  })
}

/** The env a turn for this account runs with (see unified-agent-runtime drivers/claude/credentials.ts). */
function claudeAccountEnvironment(
  env: NodeJS.ProcessEnv,
  account: ClaudeAccountRuntimeDescriptor
): NodeJS.ProcessEnv {
  if (account.credential.type === 'localCli') return env
  return {
    ...withoutClaudeCredentialEnvironment(env),
    ...(account.credential.type === 'oauth'
      ? { CLAUDE_CODE_OAUTH_TOKEN: account.credential.oauthToken }
      : { ANTHROPIC_API_KEY: account.credential.apiKey }),
    CLAUDE_CONFIG_DIR: account.claudeConfigDir,
  }
}

/**
 * Asks the Claude CLI for its model list the way the Agent SDK's
 * `supportedModels()` does: start it in stream-json mode, send only the
 * `initialize` control request, take `models` from the response, and stop it.
 * No user message is sent, so no model turn runs.
 */
export const readClaudeCliModels: ClaudeModelsReader = ({ binaryPath, env }) =>
  new Promise((resolve, reject) => {
    const requestId = `noop-models-${randomUUID()}`
    const child = spawn(
      binaryPath,
      ['--output-format', 'stream-json', '--input-format', 'stream-json', '--verbose'],
      { env, cwd: os.homedir(), stdio: ['pipe', 'pipe', 'pipe'] }
    )
    let stdout = ''
    let stderr = ''
    let settled = false
    const finish = (error: Error | null, models?: DesktopClaudeModel[]) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      child.stdin.end()
      child.kill('SIGTERM')
      if (error) reject(error)
      else resolve(models ?? [])
    }
    const timer = setTimeout(
      () => finish(new Error('Timed out reading models from the Claude CLI.')),
      MODELS_READ_TIMEOUT_MS
    )
    child.stderr.on('data', (chunk: Buffer | string) => {
      stderr += String(chunk)
    })
    child.stdout.on('data', (chunk: Buffer | string) => {
      stdout += String(chunk)
      let newline: number
      while ((newline = stdout.indexOf('\n')) >= 0) {
        const line = stdout.slice(0, newline)
        stdout = stdout.slice(newline + 1)
        let message: unknown
        try {
          message = JSON.parse(line)
        } catch {
          continue
        }
        if (!isPlainRecord(message) || message.type !== 'control_response') continue
        const response = isPlainRecord(message.response) ? message.response : {}
        if (response.request_id !== requestId) continue
        if (response.subtype !== 'success') {
          finish(
            new Error(
              typeof response.error === 'string'
                ? response.error
                : 'The Claude CLI rejected the model list request.'
            )
          )
          return
        }
        const payload = isPlainRecord(response.response) ? response.response : {}
        const rows = Array.isArray(payload.models) ? payload.models : []
        finish(
          null,
          rows.filter(isPlainRecord).flatMap((row) =>
            typeof row.value === 'string' && row.value
              ? [
                  {
                    value: row.value,
                    resolvedModel:
                      typeof row.resolvedModel === 'string' ? row.resolvedModel : null,
                    displayName:
                      typeof row.displayName === 'string' ? row.displayName : row.value,
                    description: typeof row.description === 'string' ? row.description : '',
                    ...(typeof row.supportsEffort === 'boolean'
                      ? { supportsEffort: row.supportsEffort }
                      : {}),
                    ...(Array.isArray(row.supportedEffortLevels)
                      ? {
                          supportedEffortLevels: row.supportedEffortLevels.filter(
                            (level): level is string => typeof level === 'string'
                          ),
                        }
                      : {}),
                  },
                ]
              : []
          )
        )
        return
      }
    })
    child.stdin.on('error', () => undefined)
    child.once('error', (error) => finish(error))
    child.once('exit', (code) =>
      finish(
        new Error(
          stderr.trim().split('\n').at(-1) ||
            `The Claude CLI exited (${code ?? 'signal'}) before listing models.`
        )
      )
    )
    child.stdin.write(
      `${JSON.stringify({ type: 'control_request', request_id: requestId, request: { subtype: 'initialize' } })}\n`
    )
  })

function createAccountRef() {
  return `acct-${randomUUID()}`
}

function configRef(accountRef: string) {
  return `claude-account:${accountRef}`
}
