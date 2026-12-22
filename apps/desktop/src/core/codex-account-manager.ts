import type { CodexQuota } from '@noop-build/local-runtime-host' with { 'resolution-mode': 'import' }
import type { CodexAccountKind } from '@noop-build/agent-runtime-contracts' with {
  'resolution-mode': 'import'
}
import {
  defaultAccountRefAfterAdding,
  LOCAL_CODEX_ACCOUNT_REF,
  OPENAI_API_KEY_ACCOUNT_REF,
  parseCodexAccountKind,
} from './codex-profile-ids'
import { randomUUID } from 'node:crypto'
import { chmod, mkdir, readFile, rm, unlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { atomicWrite, ignoreMissing } from './account-registry-store'
import {
  DesktopCodexLoginController,
  type CodexConnectedModel,
  type DesktopCodexLoginStatus,
} from './codex-login-controller'
import type { NoopHome } from './noop-home'

export type DesktopCodexAccount = {
  accountRef: string
  kind: CodexAccountKind
  email: string | null
  planType: string | null
  status: 'checking' | 'connected' | 'reauth_required' | 'unavailable'
  isLocal: boolean
  models: Array<{
    id: string
    model: string
    displayName: string
    isDefault: boolean
  }>
  isDefault: boolean
  quota?: CodexQuota | null
  accessTokenExpiresAt: string | null
}

export type DesktopCodexAccountLogin =
  | { state: 'idle' }
  | {
      state: 'waiting' | 'verifying'
      accountRef: string
      verificationUrl: string
      userCode: string
      mode: 'add' | 'reauth'
    }
  | { state: 'error'; accountRef: string | null; message: string }

export type DesktopCodexAccountsStatus = {
  defaultAccountRef: string | null
  accounts: DesktopCodexAccount[]
  login: DesktopCodexAccountLogin
}

export type CodexAccountRuntimeDescriptor = {
  accountRef: string
  configRef: string
  codexHome: string
  quotaFile: string
  kind: CodexAccountKind
}

type CodexAccountRecord = {
  accountRef: string
  kind: CodexAccountKind
  localHome?: string
  email: string | null
  providerAccountId: string | null
  planType: string | null
  createdAt: string
  updatedAt: string
  lastVerifiedAt: string | null
}

type Registry = {
  version: 1
  defaultAccountRef: string | null
  accounts: CodexAccountRecord[]
}

type ActiveLogin = {
  accountRef: string
  mode: 'add' | 'reauth'
  controller: DesktopCodexLoginController
  completion: Promise<void>
}

const CONFIG_TOML = 'cli_auth_credentials_store = "file"\n'

export class DesktopCodexAccountManager {
  readonly #status = new Map<
    string,
    {
      status: DesktopCodexAccount['status']
      models: CodexConnectedModel[]
    }
  >()
  #registry: Registry = {
    version: 1,
    defaultAccountRef: null,
    accounts: [],
  }
  #activeLogin: ActiveLogin | null = null
  #loginStatus: DesktopCodexAccountLogin = { state: 'idle' }
  #operation = Promise.resolve()

  constructor(
    private readonly args: {
      noopHome: NoopHome
      // The user's own Codex home ($CODEX_HOME or ~/.codex). Noop registers it
      // as the primary account and never copies or rewrites its login.
      localCodexHome?: string
      binaryPath: string
      env?: NodeJS.ProcessEnv
      loginEnabled?: boolean
      onStatusChange?: () => void
    }
  ) {}

  async initialize() {
    await this.#serialize(async () => {
      this.#registry = await this.#loadRegistry()
      if (this.args.localCodexHome) {
        await this.#registerLocalAccount(this.args.localCodexHome)
      }
      for (const account of this.#registry.accounts) {
        this.#status.set(account.accountRef, {
          status: 'checking',
          models: [],
        })
      }
      for (const account of this.#registry.accounts) {
        await this.#probe(account)
      }
      await this.#removeDuplicateAccounts()
    })
    return this.status()
  }

  status(): DesktopCodexAccountsStatus {
    return {
      defaultAccountRef: this.#registry.defaultAccountRef,
      accounts: this.#registry.accounts.map((account) => {
        const current = this.#status.get(account.accountRef) ?? {
          status: 'unavailable' as const,
          models: [],
        }
        return {
          accountRef: account.accountRef,
          kind: account.kind,
          email: account.email,
          planType: account.planType,
          status: current.status,
          isLocal: Boolean(account.localHome),
          models: current.models.map(publicModel),
          isDefault: account.accountRef === this.#registry.defaultAccountRef,
          accessTokenExpiresAt: null,
        }
      }),
      login: structuredClone(this.#loginStatus),
    }
  }

  async statusWithQuotas(): Promise<DesktopCodexAccountsStatus> {
    const status = this.status()
    await Promise.all(status.accounts.map(async account => {
      try {
        const record = this.#requireAccount(account.accountRef)
        const raw = JSON.parse(await readFile(this.args.noopHome.accounts.codex.quota(record.accountRef), 'utf8')) as CodexQuota
        account.quota = Array.isArray(raw.buckets) && typeof raw.fetchedAt === 'string' ? raw : null
      } catch { account.quota = null }
      if (account.kind === 'chatgpt') {
        account.accessTokenExpiresAt = await this.#accessTokenExpiry(account.accountRef)
      }
    }))
    return status
  }

  async #accessTokenExpiry(accountRef: string): Promise<string | null> {
    try {
      const account = this.#requireAccount(accountRef)
      const auth = JSON.parse(
        await readFile(path.join(this.#accountHome(account), 'auth.json'), 'utf8')
      ) as { tokens?: { access_token?: unknown } }
      const token = auth.tokens?.access_token
      if (typeof token !== 'string') return null
      const parts = token.split('.')
      if (parts.length !== 3) return null
      const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as { exp?: unknown }
      if (typeof payload.exp !== 'number' || !Number.isFinite(payload.exp)) return null
      return new Date(payload.exp * 1000).toISOString()
    } catch {
      return null
    }
  }

  /** The account's `model/list` rows as last probed (empty until connected). */
  models(accountRef: string): CodexConnectedModel[] {
    return this.#status.get(accountRef)?.models ?? []
  }

  runtimeAccounts(): CodexAccountRuntimeDescriptor[] {
    return this.#registry.accounts.flatMap((account) => {
      if (this.#status.get(account.accountRef)?.status !== 'connected') return []
      return [
        {
          accountRef: account.accountRef,
          configRef: configRef(account.accountRef),
          codexHome: this.#accountHome(account),
          quotaFile: this.args.noopHome.accounts.codex.quota(account.accountRef),
          kind: account.kind,
        },
      ]
    })
  }

  async startAdd() {
    return this.#startLogin('add', createAccountRef())
  }

  async startReauth(accountRef: string) {
    const account = this.#requireAccount(accountRef)
    if (account.localHome) {
      // The user signs in to their own Codex themselves (`codex login`);
      // reconnecting only re-reads that login.
      await this.#serialize(() => this.#probe(account))
      return this.status()
    }
    return this.#startLogin('reauth', accountRef)
  }

  waitForLoginCompletion() {
    const active = this.#activeLogin
    if (!active) throw new Error('Codex account login is not active.')
    return active.completion
  }

  async cancelLogin() {
    const active = this.#activeLogin
    this.#activeLogin = null
    if (!active) {
      this.#loginStatus = { state: 'idle' }
      this.#changed()
      return this.status()
    }
    await active.controller.cancel()
    if (active.mode === 'add') {
      await rm(this.args.noopHome.runtime.localDesktop.codexHome(active.accountRef), {
        recursive: true,
        force: true,
      })
    }
    this.#loginStatus = { state: 'idle' }
    this.#changed()
    return this.status()
  }

  async setDefault(accountRef: string) {
    return this.#serialize(async () => {
      this.#requireAccount(accountRef)
      this.#registry.defaultAccountRef = accountRef
      await this.#saveRegistry()
      this.#changed()
      return this.status()
    })
  }

  async remove(accountRef: string) {
    if (accountRef === OPENAI_API_KEY_ACCOUNT_REF) {
      throw new Error('Remove the OpenAI API key to disconnect this profile.')
    }
    return this.#serialize(async () => {
      if (this.#requireAccount(accountRef).localHome) {
        throw new Error('Your own Codex login cannot be removed.')
      }
      await this.#deleteAccount(accountRef)
      await this.#saveRegistry()
      this.#changed()
      return this.status()
    })
  }

  async syncManagedAccount(input: {
    accountRef: typeof OPENAI_API_KEY_ACCOUNT_REF
    kind: Extract<CodexAccountKind, 'byok'>
    present: boolean
    connected: boolean
  }) {
    return this.#serialize(async () => {
      const existing = this.#registry.accounts.find(
        (account) => account.accountRef === input.accountRef
      )
      if (!input.present) {
        if (!existing) return this.status()
        this.#registry.accounts = this.#registry.accounts.filter(
          (account) => account.accountRef !== input.accountRef
        )
        if (this.#registry.defaultAccountRef === input.accountRef) {
          this.#registry.defaultAccountRef =
            this.#registry.accounts[0]?.accountRef ?? null
        }
        this.#status.delete(input.accountRef)
        await rm(
          this.args.noopHome.runtime.localDesktop.codexHome(input.accountRef),
          { recursive: true, force: true }
        )
        await this.#saveRegistry()
        this.#changed()
        return this.status()
      }

      const now = new Date().toISOString()
      const record: CodexAccountRecord = {
        accountRef: input.accountRef,
        kind: input.kind,
        email: existing?.email ?? null,
        providerAccountId: null,
        planType: 'apiKey',
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
        lastVerifiedAt: input.connected ? now : existing?.lastVerifiedAt ?? null,
      }
      if (existing) Object.assign(existing, record)
      else this.#registry.accounts.push(record)
      this.#registry.defaultAccountRef = defaultAccountRefAfterAdding(
        this.#registry.defaultAccountRef,
        input.accountRef
      )
      this.#status.set(input.accountRef, {
        status: input.connected ? 'connected' : 'unavailable',
        models: [],
      })
      await this.#ensureHome(input.accountRef)
      await this.#saveRegistry()
      this.#changed()
      return this.status()
    })
  }

  async #startLogin(mode: 'add' | 'reauth', accountRef: string) {
    if (this.#activeLogin) {
      throw new Error('Another Codex account login is already active.')
    }
    const existing = mode === 'reauth' ? this.#requireAccount(accountRef) : null
    if (existing && existing.kind !== 'chatgpt') {
      throw new Error('This profile does not use ChatGPT login.')
    }
    const home = await this.#ensureHome(accountRef)
    await unlink(path.join(home, 'auth.json')).catch(ignoreMissing)
    const controller = new DesktopCodexLoginController({
      binaryPath: this.args.binaryPath,
      codexHome: home,
      env: this.args.env,
      loginEnabled: this.args.loginEnabled,
    })
    const waiting = await controller.start()
    if (waiting.state !== 'waiting') {
      await controller.dispose()
      throw new Error('Codex account login did not enter waiting state.')
    }
    this.#loginStatus = {
      state: 'waiting',
      accountRef,
      verificationUrl: waiting.verificationUrl,
      userCode: waiting.userCode,
      mode,
    }
    const active = {
      accountRef,
      mode,
      controller,
      completion: Promise.resolve(),
    } as ActiveLogin
    active.completion = this.#completeLogin(active)
    active.completion.catch(() => undefined)
    this.#activeLogin = active
    this.#changed()
    return this.status()
  }

  async #completeLogin(active: ActiveLogin) {
    try {
      const connected = await active.controller.waitForConnected()
      if (connected.state !== 'connected') {
        throw new Error('Codex account verification failed.')
      }
      this.#loginStatus = {
        state: 'verifying',
        accountRef: active.accountRef,
        verificationUrl:
          this.#loginStatus.state === 'waiting'
            ? this.#loginStatus.verificationUrl
            : '',
        userCode:
          this.#loginStatus.state === 'waiting'
            ? this.#loginStatus.userCode
            : '',
        mode: active.mode,
      }
      this.#changed()
      await this.#storeConnectedAccount(active.accountRef, connected)
      this.#loginStatus = { state: 'idle' }
    } catch (error) {
      this.#loginStatus = {
        state: 'error',
        accountRef: active.accountRef,
        message:
          error instanceof Error ? error.message : 'Codex account login failed.',
      }
      if (active.mode === 'add') {
        await rm(
          this.args.noopHome.runtime.localDesktop.codexHome(active.accountRef),
          { recursive: true, force: true }
        )
      }
      throw error
    } finally {
      await active.controller.dispose().catch(() => undefined)
      if (this.#activeLogin === active) this.#activeLogin = null
      this.#changed()
    }
  }

  async #storeConnectedAccount(
    accountRef: string,
    connected: Extract<DesktopCodexLoginStatus, { state: 'connected' }>
  ) {
    const now = new Date().toISOString()
    const current = this.#registry.accounts.find(
      (account) => account.accountRef === accountRef
    )
    const authPath = path.join(
      this.args.noopHome.runtime.localDesktop.codexHome(accountRef),
      'auth.json'
    )
    const parsed = JSON.parse(await readFile(authPath, 'utf8')) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('Codex account credential file is invalid.')
    }
    const account = connected.account
    const record: CodexAccountRecord = {
      accountRef,
      kind: current?.kind ?? 'chatgpt',
      email:
        account.type === 'chatgpt' && account.email ? account.email : null,
      providerAccountId:
        account.type === 'chatgpt' && account.id ? account.id : null,
      planType:
        account.type === 'chatgpt' && account.planType
          ? account.planType
          : null,
      createdAt: current?.createdAt ?? now,
      updatedAt: now,
      lastVerifiedAt: now,
    }
    if (current) Object.assign(current, record)
    else this.#registry.accounts.push(record)
    this.#registry.defaultAccountRef = defaultAccountRefAfterAdding(
      this.#registry.defaultAccountRef,
      accountRef
    )
    this.#status.set(accountRef, {
      status: 'connected',
      models: connected.models,
    })
    await this.#removeDuplicateAccounts(accountRef)
    await this.#saveRegistry()
  }

  async #deleteAccount(accountRef: string) {
    this.#registry.accounts = this.#registry.accounts.filter(
      (account) => account.accountRef !== accountRef
    )
    if (this.#registry.defaultAccountRef === accountRef) {
      this.#registry.defaultAccountRef =
        this.#registry.accounts[0]?.accountRef ?? null
    }
    this.#status.delete(accountRef)
    await Promise.all([
      rm(this.args.noopHome.accounts.codex.accountRoot(accountRef), {
        recursive: true,
        force: true,
      }),
      rm(this.args.noopHome.runtime.localDesktop.codexHome(accountRef), {
        recursive: true,
        force: true,
      }),
    ])
  }

  // Several records for one ChatGPT login (same email) are one account. Keep
  // the user's own Codex login, else the one just signed in, else the most
  // recently verified, and drop the rest, but only once the kept record is
  // connected, so a working credential is never thrown away for a broken one.
  async #removeDuplicateAccounts(preferredRef?: string) {
    const groups = new Map<string, CodexAccountRecord[]>()
    for (const account of this.#registry.accounts) {
      if (account.kind !== 'chatgpt' || !account.email) continue
      const key = account.email.toLowerCase()
      groups.set(key, [...(groups.get(key) ?? []), account])
    }
    let removed = false
    for (const group of groups.values()) {
      if (group.length < 2) continue
      const connected = group.filter(
        (account) =>
          this.#status.get(account.accountRef)?.status === 'connected'
      )
      const keep =
        group.find((account) => account.localHome) ??
        connected.find((account) => account.accountRef === preferredRef) ??
        [...connected].sort((a, b) =>
          (b.lastVerifiedAt ?? '').localeCompare(a.lastVerifiedAt ?? '')
        )[0]
      if (
        !keep ||
        this.#status.get(keep.accountRef)?.status !== 'connected'
      ) {
        continue
      }
      for (const account of group) {
        if (account === keep || account.localHome) continue
        if (this.#registry.defaultAccountRef === account.accountRef) {
          this.#registry.defaultAccountRef = keep.accountRef
        }
        await this.#deleteAccount(account.accountRef)
        removed = true
      }
    }
    if (!removed) return
    await this.#saveRegistry()
    this.#changed()
  }

  async #probe(account: CodexAccountRecord) {
    if (account.kind !== 'chatgpt') {
      this.#status.set(account.accountRef, {
        status: 'unavailable',
        models: [],
      })
      return
    }
    try {
      const controller = new DesktopCodexLoginController({
        binaryPath: this.args.binaryPath,
        codexHome: this.#accountHome(account),
        env: this.args.env,
      })
      const result = await controller.initialize()
      await controller.dispose()
      if (result.state !== 'connected') {
        this.#status.set(account.accountRef, {
          status: 'reauth_required',
          models: [],
        })
        return
      }
      const now = new Date().toISOString()
      account.email =
        result.account.type === 'chatgpt' && result.account.email
          ? result.account.email
          : account.email
      account.planType =
        result.account.type === 'chatgpt' && result.account.planType
          ? result.account.planType
          : account.planType
      account.lastVerifiedAt = now
      account.updatedAt = now
      this.#status.set(account.accountRef, {
        status: 'connected',
        models: result.models,
      })
      await this.#saveRegistry()
    } catch {
      this.#status.set(account.accountRef, {
        status: 'unavailable',
        models: [],
      })
    } finally {
      this.#changed()
    }
  }

  async #registerLocalAccount(localHome: string) {
    const existing = this.#registry.accounts.find(
      (account) => account.accountRef === LOCAL_CODEX_ACCOUNT_REF
    )
    if (existing) {
      existing.localHome = localHome
    } else {
      const now = new Date().toISOString()
      this.#registry.accounts.unshift({
        accountRef: LOCAL_CODEX_ACCOUNT_REF,
        kind: 'chatgpt',
        localHome,
        email: null,
        providerAccountId: null,
        planType: null,
        createdAt: now,
        updatedAt: now,
        lastVerifiedAt: null,
      })
      // The user's own Codex is the primary account; extra device-login
      // accounts are secondary.
      this.#registry.defaultAccountRef = LOCAL_CODEX_ACCOUNT_REF
    }
    await this.#saveRegistry()
  }

  async #ensureHome(accountRef: string) {
    const home = this.args.noopHome.runtime.localDesktop.codexHome(accountRef)
    await mkdir(home, { recursive: true, mode: 0o700 })
    await chmod(home, 0o700)
    const configPath = path.join(home, 'config.toml')
    await writeFile(configPath, CONFIG_TOML, {
      encoding: 'utf8',
      flag: 'wx',
      mode: 0o600,
    }).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'EEXIST') throw error
    })
    await chmod(configPath, 0o600)
    return home
  }

  async #loadRegistry(): Promise<Registry> {
    try {
      const parsed = JSON.parse(
        await readFile(this.args.noopHome.accounts.codex.registry, 'utf8')
      ) as Registry
      if (
        parsed.version !== 1 ||
        !Array.isArray(parsed.accounts) ||
        (parsed.defaultAccountRef !== null &&
          typeof parsed.defaultAccountRef !== 'string') ||
        parsed.accounts.some(
          (account) =>
            !account ||
            typeof account !== 'object' ||
            typeof account.accountRef !== 'string' ||
            (account.localHome !== undefined &&
              (typeof account.localHome !== 'string' || !account.localHome))
        )
      ) {
        throw new Error('Codex account registry is invalid.')
      }
      // The Noop-hosted lane was removed from local Desktop; drop leftover
      // entries from earlier sign-ins so they don't show as unremovable.
      const accounts = parsed.accounts
        .map((account) => ({
          ...account,
          kind: parseCodexAccountKind(
            (account as CodexAccountRecord).kind
          ),
        }))
        .filter((account) => account.kind !== 'noop')
      return {
        version: 1,
        defaultAccountRef: accounts.some(
          (account) => account.accountRef === parsed.defaultAccountRef
        )
          ? parsed.defaultAccountRef
          : (accounts[0]?.accountRef ?? null),
        accounts,
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return { version: 1, defaultAccountRef: null, accounts: [] }
      }
      throw error
    }
  }

  async #saveRegistry() {
    await mkdir(this.args.noopHome.accounts.codex.root, {
      recursive: true,
      mode: 0o700,
    })
    await atomicWrite(
      this.args.noopHome.accounts.codex.registry,
      `${JSON.stringify(this.#registry, null, 2)}\n`
    )
  }

  #requireAccount(accountRef: string) {
    const account = this.#registry.accounts.find(
      (candidate) => candidate.accountRef === accountRef
    )
    if (!account) throw new Error('Codex account does not exist.')
    return account
  }

  #accountHome(account: CodexAccountRecord) {
    return account.localHome ?? this.args.noopHome.runtime.localDesktop.codexHome(account.accountRef)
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

function createAccountRef() {
  return `acct-${randomUUID()}`
}

function configRef(accountRef: string) {
  return `codex-account:${accountRef}`
}

function publicModel(model: CodexConnectedModel) {
  return {
    id: model.id,
    model: model.model,
    displayName: model.displayName,
    isDefault: model.isDefault,
  }
}
