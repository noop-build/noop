import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { closeSync, openSync, readSync } from 'node:fs'
import {
  createInterface,
  type Interface as ReadlineInterface,
} from 'node:readline'

type JsonRpcNotification = {
  method: string
  params?: unknown
}

type JsonRpcResponse = {
  id?: number
  result?: unknown
  error?: {
    code?: number
    message?: string
  }
}

type PendingRequest = {
  resolve(value: unknown): void
  reject(error: Error): void
  timeout: ReturnType<typeof setTimeout>
}

type LoginResponse = {
  type: 'chatgptDeviceCode'
  loginId: string
  verificationUrl: string
  userCode: string
}

type AccountReadResponse = {
  account: CodexConnectedAccount | null
}

type ModelListResponse = {
  data?: unknown[]
  nextCursor?: string | null
}

export type CodexConnectedAccount =
  | {
      type: 'chatgpt'
      email?: string
      planType?: string
      id?: string
    }
  | {
      type: 'apiKey'
    }

export type CodexConnectedModel = {
  id: string
  model: string
  displayName: string
  hidden: boolean
  isDefault: boolean
  /** `supportedReasoningEfforts[].reasoningEffort` from `model/list`, when reported. */
  reasoningEfforts?: string[]
  /** `inputModalities` from `model/list` (e.g. `text`, `image`), when reported. */
  inputModalities?: string[]
}

export type DesktopCodexLoginStatus =
  | { state: 'idle' }
  | {
      state: 'waiting'
      loginId: string
      verificationUrl: string
      userCode: string
    }
  | {
      state: 'verifying'
      loginId: string
      verificationUrl: string
      userCode: string
    }
  | {
      state: 'connected'
      loginId: string
      account: CodexConnectedAccount
      models: CodexConnectedModel[]
    }
  | { state: 'error'; message: string }

type ActiveLogin = {
  client: CodexAppServerJsonlClient
  connected: Promise<DesktopCodexLoginStatus>
  rejectConnected(error: Error): void
  resolveConnected(status: DesktopCodexLoginStatus): void
  loginId: string
  verificationUrl: string
  userCode: string
  unsubscribe(): void
  unsubscribeExit(): void
}

const DEFAULT_STARTUP_TIMEOUT_MS = 10_000
const DEFAULT_REQUEST_TIMEOUT_MS = 30_000
const DEFAULT_SHUTDOWN_TIMEOUT_MS = 2_000
const CODEX_LOGIN_DISABLED_MESSAGE = 'Codex device login is disabled.'
const CODEX_LOGIN_FAILED_MESSAGE = 'Codex sign-in failed.'

function loginFailedMessage(error: unknown) {
  const detail = error instanceof Error ? error.message.trim() : ''
  return detail && detail !== CODEX_LOGIN_FAILED_MESSAGE
    ? `${CODEX_LOGIN_FAILED_MESSAGE.slice(0, -1)}: ${detail}`
    : CODEX_LOGIN_FAILED_MESSAGE
}

class CodexAppServerRequestError extends Error {
  constructor(
    readonly code: number | null,
    message: string
  ) {
    super(message)
  }
}

export class DesktopCodexCompatibilityError extends Error {
  readonly code = 'codex_app_server_incompatible'

  constructor() {
    super('Selected Codex does not support the required app-server protocol.')
  }
}

function wait(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function waitForExit(
  child: ChildProcessWithoutNullStreams,
  timeoutMs: number
) {
  if (child.exitCode !== null || child.signalCode !== null) {
    return Promise.resolve()
  }
  return Promise.race([
    new Promise<void>((resolve) => child.once('exit', () => resolve())),
    wait(timeoutMs).then(() => undefined),
  ])
}

function appendBounded(current: string, chunk: unknown, limitBytes = 8_000) {
  const next = Buffer.concat([Buffer.from(current), Buffer.from(String(chunk))])
  return next
    .subarray(Math.max(0, next.byteLength - limitBytes))
    .toString('utf8')
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function isHttpsVerificationUrl(value: string) {
  try {
    const parsed = new URL(value)
    return parsed.protocol === 'https:' && !parsed.username && !parsed.password
  } catch {
    return false
  }
}

function parseDeviceLoginResponse(value: unknown): LoginResponse | null {
  if (!isPlainRecord(value)) return null
  const response = value as Partial<LoginResponse>
  if (
    response.type !== 'chatgptDeviceCode' ||
    typeof response.loginId !== 'string' ||
    !response.loginId.trim() ||
    typeof response.verificationUrl !== 'string' ||
    !isHttpsVerificationUrl(response.verificationUrl) ||
    typeof response.userCode !== 'string' ||
    !/^[A-Z0-9-]{4,32}$/.test(response.userCode)
  ) {
    return null
  }
  return {
    type: 'chatgptDeviceCode',
    loginId: response.loginId,
    verificationUrl: response.verificationUrl,
    userCode: response.userCode,
  }
}

function parseConnectedAccount(value: unknown): CodexConnectedAccount | null {
  if (!isPlainRecord(value)) return null
  const response = value as AccountReadResponse
  if (!isPlainRecord(response.account)) return null
  if (response.account.type === 'apiKey') return { type: 'apiKey' }
  if (response.account.type !== 'chatgpt') return null
  return {
    type: 'chatgpt',
    ...(typeof response.account.email === 'string'
      ? { email: response.account.email }
      : {}),
    ...(typeof response.account.planType === 'string'
      ? { planType: response.account.planType }
      : {}),
    ...(typeof response.account.id === 'string'
      ? { id: response.account.id }
      : {}),
  }
}

function normalizeModel(value: unknown): CodexConnectedModel | null {
  if (!isPlainRecord(value)) return null
  const id = typeof value.id === 'string' ? value.id.trim() : ''
  const model = typeof value.model === 'string' ? value.model.trim() : id
  if (!id || !model) return null
  return {
    id,
    model,
    displayName:
      typeof value.displayName === 'string' && value.displayName.trim()
        ? value.displayName.trim()
        : model,
    hidden: value.hidden === true,
    isDefault: value.isDefault === true,
    ...(Array.isArray(value.supportedReasoningEfforts)
      ? {
          reasoningEfforts: value.supportedReasoningEfforts.flatMap((option) =>
            isPlainRecord(option) && typeof option.reasoningEffort === 'string'
              ? [option.reasoningEffort]
              : []
          ),
        }
      : {}),
    ...(Array.isArray(value.inputModalities)
      ? {
          inputModalities: value.inputModalities.filter(
            (modality): modality is string => typeof modality === 'string'
          ),
        }
      : {}),
  }
}

function resolveCodexProcessInvocation(binaryPath: string) {
  if (process.platform !== 'win32' || !hasNodeShebang(binaryPath)) {
    return {
      command: binaryPath,
      args: ['app-server'],
    }
  }
  return {
    command: process.execPath,
    args: [binaryPath, 'app-server'],
  }
}

function hasNodeShebang(binaryPath: string) {
  let descriptor: number | undefined
  try {
    descriptor = openSync(binaryPath, 'r')
    const buffer = Buffer.alloc(128)
    const length = readSync(descriptor, buffer, 0, buffer.length, 0)
    const firstLine = buffer
      .subarray(0, length)
      .toString('utf8')
      .split(/\r?\n/, 1)[0]
    return /^#!\s*\/usr\/bin\/env\s+node(?:\s|$)/.test(firstLine)
  } catch {
    return false
  } finally {
    if (descriptor !== undefined) closeSync(descriptor)
  }
}

class CodexAppServerJsonlClient {
  private readonly pending = new Map<number, PendingRequest>()
  private readonly notifications = new Set<
    (notification: JsonRpcNotification) => void
  >()
  private readonly unexpectedExitHandlers = new Set<(error: Error) => void>()
  private readonly lines: ReadlineInterface
  private nextRequestId = 1
  private stderr = ''
  private closed = false
  private readonly ownsProcessGroup = process.platform !== 'win32'

  constructor(
    private readonly child: ChildProcessWithoutNullStreams,
    private readonly requestTimeoutMs: number,
    private readonly shutdownTimeoutMs: number
  ) {
    this.lines = createInterface({ input: child.stdout, crlfDelay: Infinity })
    child.stderr.on('data', (chunk) => {
      this.stderr = appendBounded(this.stderr, chunk)
    })
    this.lines.on('line', (line) => this.handleRawMessage(line))
    child.once('error', (error) => this.handleUnexpectedExit(error))
    child.once('exit', () => {
      if (this.closed) return
      const lastStderrLine =
        this.stderr
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter(Boolean)
          .at(-1)
          ?.slice(0, 300) ?? ''
      this.handleUnexpectedExit(
        new Error(
          `Codex exited before sign-in finished.${lastStderrLine ? ` ${lastStderrLine}` : ''}`
        )
      )
    })
  }

  get processId() {
    const pid = this.child.pid
    if (pid === undefined)
      throw new Error('Codex app-server process has no pid.')
    return pid
  }

  onNotification(handler: (notification: JsonRpcNotification) => void) {
    this.notifications.add(handler)
    return () => this.notifications.delete(handler)
  }

  onUnexpectedExit(handler: (error: Error) => void) {
    this.unexpectedExitHandlers.add(handler)
    return () => this.unexpectedExitHandlers.delete(handler)
  }

  notify(method: string, params?: unknown) {
    this.write({
      method,
      ...(params === undefined ? {} : { params }),
    })
  }

  request(method: string, params?: unknown, timeoutMs = this.requestTimeoutMs) {
    if (this.closed) throw new Error('Codex app-server client is closed.')
    const id = this.nextRequestId++
    return new Promise<unknown>((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error('Codex did not respond in time.'))
      }, timeoutMs)
      timeout.unref()
      this.pending.set(id, { resolve, reject, timeout })
      try {
        this.write({ id, method, params })
      } catch (error) {
        clearTimeout(timeout)
        this.pending.delete(id)
        reject(error as Error)
      }
    })
  }

  async close() {
    if (this.closed) return
    this.closed = true
    this.lines.close()
    this.failAllPending(new Error('Codex app-server client closed.'))
    if (this.child.stdin.writable) this.child.stdin.end()
    if (this.child.exitCode !== null || this.child.signalCode !== null) return
    this.signal('SIGTERM')
    await waitForExit(this.child, this.shutdownTimeoutMs)
    if (this.child.exitCode === null && this.child.signalCode === null) {
      this.signal('SIGKILL')
    }
  }

  private signal(signal: NodeJS.Signals) {
    try {
      if (this.ownsProcessGroup) process.kill(-this.processId, signal)
      else this.child.kill(signal)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error
    }
  }

  private write(payload: Record<string, unknown>) {
    if (!this.child.stdin.writable) {
      throw new Error('Codex app-server stdin is closed.')
    }
    this.child.stdin.write(`${JSON.stringify(payload)}\n`)
  }

  private handleRawMessage(raw: string) {
    const trimmed = raw.trim()
    if (!trimmed) return
    let parsed: JsonRpcResponse | JsonRpcNotification
    try {
      parsed = JSON.parse(trimmed) as JsonRpcResponse | JsonRpcNotification
    } catch {
      return
    }
    if ('id' in parsed && typeof parsed.id === 'number') {
      const pending = this.pending.get(parsed.id)
      if (!pending) return
      this.pending.delete(parsed.id)
      clearTimeout(pending.timeout)
      if ('error' in parsed && parsed.error) {
        pending.reject(
          new CodexAppServerRequestError(
            typeof parsed.error.code === 'number' ? parsed.error.code : null,
            parsed.error.message || 'Codex app-server request failed.'
          )
        )
      } else {
        pending.resolve(parsed.result)
      }
      return
    }
    if ('method' in parsed && typeof parsed.method === 'string') {
      for (const handler of this.notifications) handler(parsed)
    }
  }

  private failAllPending(error: Error) {
    for (const [id, pending] of this.pending) {
      this.pending.delete(id)
      clearTimeout(pending.timeout)
      pending.reject(error)
    }
  }

  private handleUnexpectedExit(error: Error) {
    if (this.closed) return
    this.closed = true
    this.lines.close()
    this.failAllPending(error)
    for (const handler of this.unexpectedExitHandlers) handler(error)
    this.unexpectedExitHandlers.clear()
    this.notifications.clear()
  }
}

async function startCodexAppServer(args: {
  binaryPath: string
  codexHome: string
  env: NodeJS.ProcessEnv
  requestTimeoutMs: number
  startupTimeoutMs: number
  shutdownTimeoutMs: number
}) {
  const invocation = resolveCodexProcessInvocation(args.binaryPath)
  const child = spawn(invocation.command, invocation.args, {
    detached: process.platform !== 'win32',
    env: {
      ...args.env,
      CODEX_HOME: args.codexHome,
    },
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  })
  const client = new CodexAppServerJsonlClient(
    child,
    args.requestTimeoutMs,
    args.shutdownTimeoutMs
  )
  try {
    await client.request(
      'initialize',
      {
        clientInfo: { name: 'noop-desktop', version: '0.1.0' },
        capabilities: null,
      },
      args.startupTimeoutMs
    )
    client.notify('initialized')
    return client
  } catch (error) {
    await client.close()
    throw error
  }
}

export class DesktopCodexLoginController {
  private active: ActiveLogin | null = null
  private current: DesktopCodexLoginStatus = { state: 'idle' }
  private starting: Promise<DesktopCodexLoginStatus> | null = null

  constructor(
    private readonly args: {
      binaryPath: string
      codexHome: string
      env?: NodeJS.ProcessEnv
      loginEnabled?: boolean
      requestTimeoutMs?: number
      startupTimeoutMs?: number
      shutdownTimeoutMs?: number
    }
  ) {}

  status(): DesktopCodexLoginStatus {
    return structuredClone(this.current)
  }

  processIds() {
    return this.active ? [this.active.client.processId] : []
  }

  async initialize(): Promise<DesktopCodexLoginStatus> {
    if (this.active || this.starting) return this.status()
    let client: CodexAppServerJsonlClient | null = null
    try {
      client = await startCodexAppServer({
        binaryPath: this.args.binaryPath,
        codexHome: this.args.codexHome,
        env: this.args.env ?? process.env,
        requestTimeoutMs:
          this.args.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS,
        startupTimeoutMs:
          this.args.startupTimeoutMs ?? DEFAULT_STARTUP_TIMEOUT_MS,
        shutdownTimeoutMs:
          this.args.shutdownTimeoutMs ?? DEFAULT_SHUTDOWN_TIMEOUT_MS,
      })
      const account = parseConnectedAccount(
        await client.request('account/read', { refreshToken: true })
      )
      if (!account) return this.status()
      const models = await this.listModels(client)
      if (models.length === 0) return this.status()
      this.current = {
        state: 'connected',
        loginId: 'existing-account',
        account,
        models,
      }
      return this.status()
    } catch (error) {
      if (
        error instanceof CodexAppServerRequestError &&
        error.code === -32601
      ) {
        throw new DesktopCodexCompatibilityError()
      }
      this.current = { state: 'idle' }
      return this.status()
    } finally {
      await client?.close().catch(() => undefined)
    }
  }

  async start() {
    if (this.args.loginEnabled === false) {
      throw new Error(CODEX_LOGIN_DISABLED_MESSAGE)
    }
    if (this.starting || this.active) {
      throw new Error('Codex device login is already active.')
    }
    this.starting = this.startUnsafe()
    try {
      return await this.starting
    } finally {
      this.starting = null
    }
  }

  private async startUnsafe(): Promise<DesktopCodexLoginStatus> {
    let client: CodexAppServerJsonlClient | null = null
    try {
      client = await startCodexAppServer({
        binaryPath: this.args.binaryPath,
        codexHome: this.args.codexHome,
        env: this.args.env ?? process.env,
        requestTimeoutMs:
          this.args.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS,
        startupTimeoutMs:
          this.args.startupTimeoutMs ?? DEFAULT_STARTUP_TIMEOUT_MS,
        shutdownTimeoutMs:
          this.args.shutdownTimeoutMs ?? DEFAULT_SHUTDOWN_TIMEOUT_MS,
      })
      const login = parseDeviceLoginResponse(
        await client.request('account/login/start', {
          type: 'chatgptDeviceCode',
        })
      )
      if (!login) throw new Error('Codex app-server login response is invalid.')

      let resolveConnected!: (status: DesktopCodexLoginStatus) => void
      let rejectConnected!: (error: Error) => void
      const connected = new Promise<DesktopCodexLoginStatus>(
        (resolve, reject) => {
          resolveConnected = resolve
          rejectConnected = reject
        }
      )
      connected.catch(() => undefined)
      const active: ActiveLogin = {
        client,
        connected,
        rejectConnected,
        resolveConnected,
        loginId: login.loginId,
        verificationUrl: login.verificationUrl,
        userCode: login.userCode,
        unsubscribe: () => undefined,
        unsubscribeExit: () => undefined,
      }
      active.unsubscribe = client.onNotification((notification) => {
        if (notification.method !== 'account/login/completed') return
        const params = notification.params
        if (!isPlainRecord(params) || params.loginId !== active.loginId) return
        void this.complete(active, params)
      })
      active.unsubscribeExit = client.onUnexpectedExit((error) => {
        this.failActiveLogin(active, error)
      })
      this.active = active
      this.current = {
        state: 'waiting',
        loginId: login.loginId,
        verificationUrl: login.verificationUrl,
        userCode: login.userCode,
      }
      return this.status()
    } catch (error) {
      await client?.close().catch(() => undefined)
      const message = loginFailedMessage(error)
      this.current = { state: 'error', message }
      throw new Error(message)
    }
  }

  private failActiveLogin(active: ActiveLogin, cause: Error) {
    if (this.active !== active) return
    active.unsubscribe()
    active.unsubscribeExit()
    this.active = null
    const message = loginFailedMessage(cause)
    this.current = { state: 'error', message }
    active.rejectConnected(new Error(message))
  }

  private async complete(active: ActiveLogin, params: Record<string, unknown>) {
    if (this.active !== active) return
    try {
      if (params.success !== true) {
        throw new Error(
          typeof params.error === 'string' && params.error.trim()
            ? params.error
            : CODEX_LOGIN_FAILED_MESSAGE
        )
      }
      this.current = {
        state: 'verifying',
        loginId: active.loginId,
        verificationUrl: active.verificationUrl,
        userCode: active.userCode,
      }
      const account = parseConnectedAccount(
        await active.client.request('account/read', { refreshToken: true })
      )
      if (!account) throw new Error('Codex did not return an account.')
      const models = await this.listModels(active.client)
      if (models.length === 0) {
        throw new Error('Codex did not return any models.')
      }
      active.unsubscribe()
      active.unsubscribeExit()
      await active.client.close()
      if (this.active === active) this.active = null
      const connected: DesktopCodexLoginStatus = {
        state: 'connected',
        loginId: active.loginId,
        account,
        models,
      }
      this.current = connected
      active.resolveConnected(this.status())
    } catch (error) {
      active.unsubscribe()
      active.unsubscribeExit()
      await active.client.close().catch(() => undefined)
      if (this.active === active) this.active = null
      const message = loginFailedMessage(error)
      this.current = { state: 'error', message }
      active.rejectConnected(new Error(message))
    }
  }

  private async listModels(client: CodexAppServerJsonlClient) {
    const models: CodexConnectedModel[] = []
    let cursor: string | null = null
    for (let page = 0; page < 100; page += 1) {
      const response = (await client.request('model/list', {
        includeHidden: false,
        ...(cursor ? { cursor } : {}),
      })) as ModelListResponse
      for (const value of response.data ?? []) {
        const model = normalizeModel(value)
        if (model && !model.hidden) models.push(model)
      }
      cursor =
        typeof response.nextCursor === 'string' && response.nextCursor.trim()
          ? response.nextCursor.trim()
          : null
      if (!cursor) return models
    }
    throw new Error('Codex returned too many models.')
  }

  async waitForConnected() {
    if (this.current.state === 'connected') return this.status()
    if (this.current.state === 'error') throw new Error(this.current.message)
    if (!this.active) throw new Error('Codex device login is not active.')
    return this.active.connected
  }

  async cancel() {
    const active = this.active
    this.active = null
    if (!active) {
      this.current = { state: 'idle' }
      return this.status()
    }
    active.unsubscribe()
    active.unsubscribeExit()
    await active.client
      .request('account/login/cancel', { loginId: active.loginId })
      .catch(() => undefined)
    await active.client.close().catch(() => undefined)
    active.rejectConnected(new Error('Codex device login canceled.'))
    this.current = { state: 'idle' }
    return this.status()
  }

  dispose() {
    return this.cancel()
  }
}
