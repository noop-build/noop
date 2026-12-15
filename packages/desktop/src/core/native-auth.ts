import { randomBytes } from 'node:crypto'
import { chmod, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

export type DesktopAuthUser = {
  id: string
  email: string
  name: string
  image: string | null
}

export type DesktopAuthStatus =
  | { state: 'signedOut'; user: null; message: null }
  | { state: 'signingIn'; user: null; message: null }
  | { state: 'signedIn'; user: DesktopAuthUser | null; message: null }
  | { state: 'error'; user: null; message: string }
  | { state: 'unavailable'; user: null; message: string }

type DesktopCredentialBundle = {
  version: 1
  deviceKey: string
  accessToken: string
  refreshToken: string
  accessTokenExpiresAt: number
  refreshTokenExpiresAt: number
  user: DesktopAuthUser | null
}

type NativeTokenResponse = {
  accessToken: string
  refreshToken: string
  accessTokenExpiresIn: number
  refreshTokenExpiresIn: number
}

type SafeStorage = {
  isEncryptionAvailable(): boolean
  encryptString(plainText: string): Buffer
  decryptString(encrypted: Buffer): string
  getSelectedStorageBackend?(): string
}

type Fetch = typeof globalThis.fetch

const CREDENTIAL_FILE_NAME = 'desktop-auth.v1.enc'
const ACCESS_REFRESH_WINDOW_MS = 60_000
const AUTH_HEALTH_CHECK_TIMEOUT_MS = 2_000
const AUTH_HEALTH_CHECK_INTERVAL_MS = 15_000
const AUTH_SERVICE_UNREACHABLE_MESSAGE = 'Auth server is not reachable.'

export class DesktopSecureStorageUnavailableError extends Error {}

function isCredentialBundle(value: unknown): value is DesktopCredentialBundle {
  if (!value || typeof value !== 'object') return false
  const candidate = value as Partial<DesktopCredentialBundle>
  return (
    candidate.version === 1 &&
    typeof candidate.deviceKey === 'string' &&
    candidate.deviceKey.length >= 32 &&
    typeof candidate.accessToken === 'string' &&
    typeof candidate.refreshToken === 'string' &&
    typeof candidate.accessTokenExpiresAt === 'number' &&
    typeof candidate.refreshTokenExpiresAt === 'number' &&
    (candidate.user === null ||
      (typeof candidate.user === 'object' &&
        typeof candidate.user.id === 'string' &&
        typeof candidate.user.email === 'string' &&
        typeof candidate.user.name === 'string'))
  )
}

function publicStorageError() {
  return 'Secure credential storage is unavailable on this device.'
}

export class DesktopCredentialStore {
  readonly filePath: string

  constructor(
    userDataDirectory: string,
    private readonly safeStorage: SafeStorage,
    private readonly platform = process.platform
  ) {
    this.filePath = path.join(userDataDirectory, CREDENTIAL_FILE_NAME)
  }

  assertAvailable() {
    if (!this.safeStorage.isEncryptionAvailable()) {
      throw new DesktopSecureStorageUnavailableError(publicStorageError())
    }
    if (
      this.platform === 'linux' &&
      this.safeStorage.getSelectedStorageBackend?.() === 'basic_text'
    ) {
      throw new DesktopSecureStorageUnavailableError(publicStorageError())
    }
  }

  async load(): Promise<DesktopCredentialBundle | null> {
    let encrypted: Buffer
    try {
      encrypted = await readFile(this.filePath)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
      throw error
    }

    this.assertAvailable()
    try {
      const parsed = JSON.parse(this.safeStorage.decryptString(encrypted)) as unknown
      if (!isCredentialBundle(parsed)) throw new Error('Invalid credential bundle.')
      return parsed
    } catch {
      await this.clear()
      return null
    }
  }

  async save(bundle: DesktopCredentialBundle) {
    this.assertAvailable()
    const directory = path.dirname(this.filePath)
    await mkdir(directory, { recursive: true, mode: 0o700 })
    const temporaryPath = `${this.filePath}.${randomBytes(8).toString('hex')}.tmp`
    const encrypted = this.safeStorage.encryptString(JSON.stringify(bundle))
    try {
      await writeFile(temporaryPath, encrypted, { flag: 'wx', mode: 0o600 })
      await chmod(temporaryPath, 0o600)
      await rename(temporaryPath, this.filePath)
      await chmod(this.filePath, 0o600)
    } finally {
      await unlink(temporaryPath).catch(() => undefined)
    }
  }

  async clear() {
    await unlink(this.filePath).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error
    })
  }
}

function parseTokenResponse(value: unknown): NativeTokenResponse {
  const data =
    value && typeof value === 'object' && 'data' in value
      ? (value as { data?: unknown }).data
      : null
  if (!data || typeof data !== 'object') {
    throw new Error('Native auth returned an invalid token response.')
  }
  const candidate = data as Partial<NativeTokenResponse>
  if (
    typeof candidate.accessToken !== 'string' ||
    typeof candidate.refreshToken !== 'string' ||
    typeof candidate.accessTokenExpiresIn !== 'number' ||
    typeof candidate.refreshTokenExpiresIn !== 'number'
  ) {
    throw new Error('Native auth returned an invalid token response.')
  }
  return candidate as NativeTokenResponse
}

export class DesktopNativeAuthController {
  private bundle: DesktopCredentialBundle | null = null
  private status: DesktopAuthStatus = {
    state: 'signedOut',
    user: null,
    message: null,
  }
  private pendingState: string | null = null
  private refreshPromise: Promise<boolean> | null = null
  private authGeneration = 0
  private storeMutationTail: Promise<void> = Promise.resolve()
  private authServiceAvailable: boolean | null = null
  private storageAvailable = true
  private availabilityTimer: NodeJS.Timeout | null = null
  private readonly listeners = new Set<(status: DesktopAuthStatus) => void>()

  constructor(
    private readonly args: {
      authServiceUrl: string
      callbackUrl: string
      productBffUrl?: string
      store: DesktopCredentialStore
      fetch?: Fetch
      now?: () => number
    }
  ) {}

  private now() {
    return this.args.now?.() ?? Date.now()
  }

  private fetch() {
    return this.args.fetch ?? globalThis.fetch
  }

  private setStatus(status: DesktopAuthStatus) {
    this.status = status
    for (const listener of this.listeners) listener(status)
  }

  private enqueueStoreMutation<T>(mutation: () => Promise<T>): Promise<T> {
    const result = this.storeMutationTail.then(mutation, mutation)
    this.storeMutationTail = result.then(
      () => undefined,
      () => undefined
    )
    return result
  }

  private invalidateCredentials(status: DesktopAuthStatus) {
    this.authGeneration += 1
    this.bundle = null
    this.pendingState = null
    this.setStatus(status)
    return {
      generation: this.authGeneration,
      clear: this.enqueueStoreMutation(() => this.args.store.clear()),
    }
  }

  getStatus(): DesktopAuthStatus {
    return structuredClone(this.status)
  }

  async getAccessToken() {
    if (!this.bundle) return null
    if (this.bundle.accessTokenExpiresAt <= this.now() + ACCESS_REFRESH_WINDOW_MS) {
      if (!(await this.refreshSession())) return null
    }
    return this.bundle?.accessToken ?? null
  }

  onStatusChange(listener: (status: DesktopAuthStatus) => void) {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  async initialize() {
    try {
      this.bundle = await this.args.store.load()
    } catch (error) {
      if (error instanceof DesktopSecureStorageUnavailableError) {
        this.storageAvailable = false
        this.setStatus({
          state: 'unavailable',
          user: null,
          message: publicStorageError(),
        })
        return
      }
      throw error
    }

    if (!this.bundle) {
      await this.refreshServiceAvailability()
      return
    }
    if (this.bundle.refreshTokenExpiresAt <= this.now()) {
      await this.invalidateCredentials({
        state: 'signedOut',
        user: null,
        message: null,
      }).clear
      await this.refreshServiceAvailability()
      return
    }
    if (this.bundle.accessTokenExpiresAt <= this.now() + ACCESS_REFRESH_WINDOW_MS) {
      if (!(await this.refreshSession())) return
    }
    if (!this.bundle.user) {
      await this.hydrateUser()
    }
    this.setStatus({
      state: 'signedIn',
      user: this.bundle.user,
      message: null,
    })
  }

  async refreshServiceAvailability() {
    if (!this.storageAvailable) return false

    let available = false
    try {
      const response = await this.fetch()(
        new URL('/api/health', this.args.authServiceUrl),
        {
          headers: { accept: 'application/json' },
          signal: AbortSignal.timeout(AUTH_HEALTH_CHECK_TIMEOUT_MS),
        }
      )
      const body = response.ok
        ? ((await response.json()) as { ok?: unknown; service?: unknown })
        : null
      available = body?.ok === true && body.service === 'auth'
    } catch {
      available = false
    }

    this.authServiceAvailable = available
    if (!this.bundle && this.status.state !== 'signingIn') {
      if (available) {
        if (
          this.status.state === 'unavailable' &&
          this.status.message === AUTH_SERVICE_UNREACHABLE_MESSAGE
        ) {
          this.setStatus({ state: 'signedOut', user: null, message: null })
        }
      } else if (
        this.status.state === 'signedOut' ||
        this.status.state === 'error'
      ) {
        this.setStatus({
          state: 'unavailable',
          user: null,
          message: AUTH_SERVICE_UNREACHABLE_MESSAGE,
        })
      }
    }
    return available
  }

  startServiceAvailabilityMonitor() {
    if (this.availabilityTimer) return
    this.availabilityTimer = setInterval(() => {
      void this.refreshServiceAvailability()
    }, AUTH_HEALTH_CHECK_INTERVAL_MS)
    this.availabilityTimer.unref()
  }

  stopServiceAvailabilityMonitor() {
    if (!this.availabilityTimer) return
    clearInterval(this.availabilityTimer)
    this.availabilityTimer = null
  }

  async prepareLoginUrl() {
    if (!(await this.refreshServiceAvailability())) {
      throw new Error(AUTH_SERVICE_UNREACHABLE_MESSAGE)
    }
    return this.buildLoginUrl()
  }

  buildLoginUrl() {
    this.args.store.assertAvailable()
    if (this.authServiceAvailable === false) {
      throw new Error(AUTH_SERVICE_UNREACHABLE_MESSAGE)
    }
    this.pendingState = randomBytes(32).toString('base64url')
    const callback = new URL('/api/desktop/auth/callback', this.args.authServiceUrl)
    callback.searchParams.set('redirect_uri', this.args.callbackUrl)
    callback.searchParams.set('state', this.pendingState)
    const login = new URL('/login', this.args.authServiceUrl)
    login.searchParams.set('app', 'desktop')
    login.searchParams.set('callbackURL', callback.toString())
    return login.toString()
  }

  async consumeDeepLink(candidate: string) {
    let url: URL
    try {
      url = new URL(candidate)
    } catch {
      return false
    }
    const expected = new URL(this.args.callbackUrl)
    if (
      url.protocol !== expected.protocol ||
      url.hostname !== expected.hostname ||
      url.port !== expected.port ||
      url.pathname !== expected.pathname ||
      url.username ||
      url.password
    ) {
      return false
    }

    const codeValues = url.searchParams.getAll('code')
    const stateValues = url.searchParams.getAll('state')
    const code = codeValues.length === 1 ? codeValues[0] : null
    const state = stateValues.length === 1 ? stateValues[0] : null
    if (!code || !state || !this.pendingState || state !== this.pendingState) {
      return false
    }

    const operationGeneration = this.authGeneration + 1
    this.authGeneration = operationGeneration
    this.pendingState = null
    this.bundle = null
    this.setStatus({ state: 'signingIn', user: null, message: null })
    const clearPreviousCredentials = this.enqueueStoreMutation(() =>
      this.args.store.clear()
    )
    const deviceKey = randomBytes(32).toString('base64url')
    try {
      const response = await this.fetch()(
        new URL('/api/desktop/auth/exchange', this.args.authServiceUrl),
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          signal: AbortSignal.timeout(15_000),
          body: JSON.stringify({
            code,
            deviceAssertion: {
              deviceKey,
              platform: process.platform,
              label: `${os.hostname()} Noop Desktop`,
            },
            trustDevice: true,
          }),
        }
      )
      if (!response.ok) throw new Error(`Desktop auth exchange failed (${response.status}).`)
      const tokens = parseTokenResponse(await response.json())
      const now = this.now()
      const user = await this.loadUser(tokens.accessToken)
      const nextBundle: DesktopCredentialBundle = {
        version: 1,
        deviceKey,
        accessToken: tokens.accessToken,
        refreshToken: tokens.refreshToken,
        accessTokenExpiresAt: now + tokens.accessTokenExpiresIn * 1000,
        refreshTokenExpiresAt: now + tokens.refreshTokenExpiresIn * 1000,
        user,
      }
      await clearPreviousCredentials
      const committed = await this.enqueueStoreMutation(async () => {
        if (this.authGeneration !== operationGeneration) return false
        await this.args.store.save(nextBundle)
        if (this.authGeneration !== operationGeneration) return false
        this.bundle = nextBundle
        this.setStatus({ state: 'signedIn', user, message: null })
        return true
      })
      if (!committed) return false
      return true
    } catch {
      if (this.authGeneration === operationGeneration) {
        await this.invalidateCredentials({
          state: 'error',
          user: null,
          message: 'Sign in could not be completed. Please try again.',
        }).clear.catch(() => undefined)
      }
      return false
    }
  }

  async refreshSession() {
    if (!this.bundle) return false
    if (this.refreshPromise) return await this.refreshPromise
    this.refreshPromise = this.performRefresh().finally(() => {
      this.refreshPromise = null
    })
    return await this.refreshPromise
  }

  private async performRefresh() {
    const current = this.bundle
    const operationGeneration = this.authGeneration
    if (!current || current.refreshTokenExpiresAt <= this.now()) {
      if (this.authGeneration === operationGeneration) {
        await this.invalidateCredentials({
          state: 'signedOut',
          user: null,
          message: null,
        }).clear
      }
      return false
    }
    try {
      const response = await this.fetch()(
        new URL('/api/desktop/auth/refresh', this.args.authServiceUrl),
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          signal: AbortSignal.timeout(15_000),
          body: JSON.stringify({
            refreshToken: current.refreshToken,
            deviceAssertion: {
              deviceKey: current.deviceKey,
              platform: process.platform,
            },
          }),
        }
      )
      if (!response.ok) throw new Error(`Desktop auth refresh failed (${response.status}).`)
      const tokens = parseTokenResponse(await response.json())
      const now = this.now()
      return await this.enqueueStoreMutation(async () => {
        if (this.authGeneration !== operationGeneration || !this.bundle) {
          return false
        }
        const user =
          this.bundle.user ?? (await this.loadUser(tokens.accessToken))
        const nextBundle: DesktopCredentialBundle = {
          ...this.bundle,
          accessToken: tokens.accessToken,
          refreshToken: tokens.refreshToken,
          accessTokenExpiresAt: now + tokens.accessTokenExpiresIn * 1000,
          refreshTokenExpiresAt: now + tokens.refreshTokenExpiresIn * 1000,
          user,
        }
        await this.args.store.save(nextBundle)
        if (this.authGeneration !== operationGeneration) return false
        this.bundle = nextBundle
        this.setStatus({ state: 'signedIn', user: nextBundle.user, message: null })
        return true
      })
    } catch {
      if (this.authGeneration === operationGeneration) {
        await this.invalidateCredentials({
          state: 'signedOut',
          user: null,
          message: null,
        }).clear.catch(() => undefined)
        await this.refreshServiceAvailability()
      }
      return false
    }
  }

  async signOut() {
    const current = this.bundle
    const invalidated = this.invalidateCredentials({
      state: 'signedOut',
      user: null,
      message: null,
    })
    const revoke = (async () => {
      if (current) {
        await this.fetch()(
          new URL('/api/desktop/device/revoke', this.args.authServiceUrl),
          {
            method: 'POST',
            headers: { authorization: `Bearer ${current.refreshToken}` },
            signal: AbortSignal.timeout(5_000),
          }
        )
      }
    })()
    const [, clearResult] = await Promise.allSettled([
      revoke,
      invalidated.clear,
    ])
    if (
      clearResult.status === 'rejected' &&
      this.authGeneration === invalidated.generation
    ) {
      this.setStatus({
        state: 'unavailable',
        user: null,
        message: 'Secure credentials could not be removed from this device.',
      })
      return
    }
    await this.refreshServiceAvailability()
  }

  private async hydrateUser() {
    const current = this.bundle
    if (!current) return
    const user = await this.loadUser(current.accessToken)
    if (!user || this.bundle !== current) return
    const nextBundle = { ...current, user }
    await this.enqueueStoreMutation(async () => {
      if (this.bundle !== current) return
      await this.args.store.save(nextBundle)
      if (this.bundle !== current) return
      this.bundle = nextBundle
    })
  }

  private async loadUser(accessToken: string): Promise<DesktopAuthUser | null> {
    const origin = this.args.productBffUrl?.trim()
    if (!origin) return null
    try {
      const response = await this.fetch()(
        new URL('/api/web/session', origin),
        {
          headers: {
            accept: 'application/json',
            authorization: `Bearer ${accessToken}`,
          },
          signal: AbortSignal.timeout(10_000),
        }
      )
      if (!response.ok) return null
      return parseDesktopAuthUser(await response.json())
    } catch {
      return null
    }
  }
}

export function parseDesktopAuthUser(value: unknown): DesktopAuthUser | null {
  const payload =
    value && typeof value === 'object' ? (value as { user?: unknown }).user : null
  if (!payload || typeof payload !== 'object') return null
  const candidate = payload as Partial<DesktopAuthUser>
  if (
    typeof candidate.id !== 'string' ||
    !candidate.id ||
    typeof candidate.email !== 'string' ||
    typeof candidate.name !== 'string'
  ) {
    return null
  }
  return {
    id: candidate.id,
    email: candidate.email,
    name: candidate.name,
    image: typeof candidate.image === 'string' ? candidate.image : null,
  }
}
