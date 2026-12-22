import { spawn, type ChildProcess } from 'node:child_process'
import { mkdir } from 'node:fs/promises'
import path from 'node:path'
import {
  clearDesktopOpenCodeCopilotCredential,
  readDesktopOpenCodeCopilotCredential,
} from './opencode-copilot-credential'

export type DesktopOpenCodeAccessStatus =
  | { state: 'required' }
  | {
      state: 'waiting'
      verificationUrl: string
      userCode: string
    }
  | { state: 'connected' }
  | { state: 'error'; message: string }

const AUTH_ARGS = [
  'auth',
  'login',
  '--provider',
  'github-copilot',
  '--method',
  'Login with GitHub Copilot',
] as const
const OUTPUT_LIMIT = 16 * 1024
const GITHUB_DEVICE_VERIFICATION_URL = 'https://github.com/login/device'

export class DesktopOpenCodeAccessController {
  readonly #binaryPath: string
  readonly #home: string
  readonly #onCredentialChanged: (token: string | null) => Promise<void>
  readonly #onStatusChange: (status: DesktopOpenCodeAccessStatus) => void
  #status: DesktopOpenCodeAccessStatus = { state: 'required' }
  #credential: string | null = null
  #loginProcess: ChildProcess | null = null
  #loginExit: Promise<void> | null = null
  #cancelRequested = false
  #output = ''
  #deploymentSelected = false

  constructor(options: {
    binaryPath: string
    home: string
    onCredentialChanged(token: string | null): Promise<void>
    onStatusChange?(status: DesktopOpenCodeAccessStatus): void
  }) {
    this.#binaryPath = options.binaryPath
    this.#home = options.home
    this.#onCredentialChanged = options.onCredentialChanged
    this.#onStatusChange = options.onStatusChange ?? (() => undefined)
  }

  async initialize() {
    const credential = await readDesktopOpenCodeCopilotCredential(this.#home)
    if (credential.state === 'connected') {
      this.#credential = credential.token
      return this.#setStatus({ state: 'connected' })
    }
    this.#credential = null
    return this.#setStatus(
      credential.state === 'invalid'
        ? {
            state: 'error',
            message: 'OpenCode GitHub Copilot authentication is invalid.',
          }
        : { state: 'required' }
    )
  }

  status() {
    return this.#status
  }

  credential() {
    return this.#credential
  }

  loginProcessId() {
    return this.#loginProcess?.pid ?? null
  }

  async start() {
    if (
      this.#loginProcess ||
      this.#status.state === 'connected' ||
      this.#status.state === 'waiting'
    ) {
      return this.#status
    }
    await Promise.all([
      mkdir(path.join(this.#home, 'data'), { recursive: true, mode: 0o700 }),
      mkdir(path.join(this.#home, 'config'), { recursive: true, mode: 0o700 }),
      clearDesktopOpenCodeCopilotCredential(this.#home),
    ])
    this.#credential = null
    this.#cancelRequested = false
    this.#output = ''
    this.#deploymentSelected = false
    const child = spawn(this.#binaryPath, [...AUTH_ARGS], {
      env: openCodeLoginEnvironment(process.env, this.#home),
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    })
    this.#loginProcess = child
    child.stdout?.setEncoding('utf8')
    child.stderr?.setEncoding('utf8')
    child.stdout?.on('data', (chunk: string) => this.#acceptOutput(chunk, child))
    child.stderr?.on('data', (chunk: string) => this.#acceptOutput(chunk, child))
    child.once('error', () => {
      if (this.#loginProcess !== child) return
      this.#loginProcess = null
      this.#setStatus({
        state: 'error',
        message: 'OpenCode GitHub Copilot login could not start.',
      })
    })
    this.#loginExit = new Promise<void>((resolve) => {
      child.once('exit', (code) => {
        resolve()
        void this.#finishLogin(child, code)
      })
    })
    return this.#status
  }

  async cancel() {
    const child = this.#loginProcess
    if (!child) return this.#status
    this.#cancelRequested = true
    child.kill('SIGTERM')
    if (!(await exitsWithin(this.#loginExit, 2_000))) {
      child.kill('SIGKILL')
      await exitsWithin(this.#loginExit, 1_000)
    }
    if (this.#loginProcess === child) this.#loginProcess = null
    if (this.#status.state !== 'connected') {
      this.#setStatus({ state: 'required' })
    }
    return this.#status
  }

  async disconnect(
    onCredentialChanged: (token: null) => Promise<void> =
      this.#onCredentialChanged
  ) {
    await this.cancel()
    await clearDesktopOpenCodeCopilotCredential(this.#home)
    this.#credential = null
    try {
      await onCredentialChanged(null)
      return this.#setStatus({ state: 'required' })
    } catch {
      return this.#setStatus({
        state: 'error',
        message: 'OpenCode runtime restart failed after disconnect.',
      })
    }
  }

  async dispose() {
    await this.cancel()
  }

  #acceptOutput(chunk: string, child: ChildProcess) {
    if (this.#loginProcess !== child) return
    // Tail is right here: the buffer is only scanned for the latest interactive
    // prompt and device code, never shown as an error.
    this.#output = `${this.#output}${chunk}`.slice(-OUTPUT_LIMIT)
    const output = stripAnsi(this.#output)
    if (
      !this.#deploymentSelected &&
      output.includes('Select GitHub deployment type')
    ) {
      this.#deploymentSelected = true
      child.stdin?.write('\r')
    }
    const deviceLogin = parseDesktopOpenCodeDeviceLoginOutput(output)
    if (!deviceLogin) return
    this.#setStatus({ state: 'waiting', ...deviceLogin })
  }

  async #finishLogin(child: ChildProcess, code: number | null) {
    if (this.#loginProcess !== child) return
    this.#loginProcess = null
    this.#loginExit = null
    if (this.#cancelRequested) return
    if (code !== 0) {
      this.#setStatus({
        state: 'error',
        message: 'OpenCode GitHub Copilot login ended before completion.',
      })
      return
    }
    const credential = await readDesktopOpenCodeCopilotCredential(this.#home)
    if (credential.state !== 'connected') {
      this.#setStatus({
        state: 'error',
        message: 'OpenCode GitHub Copilot login did not save valid authentication.',
      })
      return
    }
    try {
      await this.#onCredentialChanged(credential.token)
      this.#credential = credential.token
      this.#setStatus({ state: 'connected' })
    } catch {
      this.#setStatus({
        state: 'error',
        message: 'OpenCode runtime restart failed after connection.',
      })
    }
  }

  #setStatus(status: DesktopOpenCodeAccessStatus) {
    this.#status = status
    this.#onStatusChange(status)
    return status
  }
}

function openCodeLoginEnvironment(
  environment: NodeJS.ProcessEnv,
  home: string
) {
  const safe = Object.fromEntries(
    Object.entries(environment).filter(
      ([name]) =>
        name !== 'COPILOT_GITHUB_TOKEN' &&
        name !== 'OPENCODE_CONFIG_CONTENT' &&
        !name.startsWith('NOOP_RUNTIME_')
    )
  )
  return {
    ...safe,
    XDG_DATA_HOME: path.join(home, 'data'),
    XDG_CONFIG_HOME: path.join(home, 'config'),
    OPENCODE_CLIENT: 'noop',
    OPENCODE_DISABLE_AUTOUPDATE: 'true',
    OPENCODE_DISABLE_TERMINAL_TITLE: 'true',
  }
}

export function parseDesktopOpenCodeDeviceLoginOutput(output: string) {
  const clean = stripAnsi(output)
  const userCode = clean.match(/\b[A-Z0-9]{4}-[A-Z0-9]{4}\b/)?.[0]
  if (!userCode) return null
  for (const candidate of clean.match(/https:\/\/[^\s]+/g) ?? []) {
    if (
      isDesktopOpenCodeDeviceVerificationUrl(
        candidate.replace(/[),.;]+$/, '')
      )
    ) {
      return {
        verificationUrl: GITHUB_DEVICE_VERIFICATION_URL,
        userCode,
      }
    }
  }
  return null
}

export function isDesktopOpenCodeDeviceVerificationUrl(value: string) {
  return value === GITHUB_DEVICE_VERIFICATION_URL
}

function stripAnsi(value: string) {
  return value.replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, '')
}

function exitsWithin(exit: Promise<void> | null, timeoutMs: number) {
  if (!exit) return Promise.resolve(true)
  return new Promise<boolean>((resolve) => {
    const timeout = setTimeout(() => resolve(false), timeoutMs)
    void exit.then(() => {
      clearTimeout(timeout)
      resolve(true)
    })
  })
}
