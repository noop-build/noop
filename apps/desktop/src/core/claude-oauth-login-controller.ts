import { type ChildProcessWithoutNullStreams, spawn } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

/**
 * Claude Code has no ChatGPT-style device-code flow (see codex-login-controller.ts
 * for that shape). `claude setup-token` runs an Authorization Code + PKCE OAuth
 * flow against claude.com: it opens (or prints) a browser URL, and once the user
 * finishes signing in there, the callback page shows them a one-time code they
 * must copy and paste back into this process's stdin — there is no automatic
 * completion notification. This controller drives that CLI interaction headlessly
 * (spawned with piped stdio instead of a TTY) so the desktop app can surface it as
 * a normal "paste the code you were given" step instead of a terminal prompt.
 */
export type ClaudeOAuthIdentity = {
  email: string | null
  subscriptionType: string | null
}

export type DesktopClaudeOAuthLoginStatus =
  | { state: 'idle' }
  | { state: 'waiting'; verificationUrl: string }
  | { state: 'verifying' }
  | { state: 'connected'; oauthToken: string; identity: ClaudeOAuthIdentity }
  | { state: 'error'; message: string }

export type ClaudeOAuthSpawnFn = typeof spawn

const AUTHORIZE_URL_PATTERN = /https:\/\/claude\.com\/cai\/oauth\/authorize\S*/
// Anthropic long-lived OAuth tokens use the `sk-ant-oat##-` prefix (parallel to
// `sk-ant-api##-` for API keys).
const OAUTH_TOKEN_PATTERN = /sk-ant-oat[A-Za-z0-9_-]{2}-[A-Za-z0-9_-]{10,}/
const LOGIN_START_TIMEOUT_MS = 5 * 60_000
const CODE_VERIFY_TIMEOUT_MS = 30_000

// eslint-disable-next-line no-control-regex
const ANSI_PATTERN = /\x1b\[[0-9;?]*[A-Za-z]|\x1b\][^\x07]*\x07/g

function stripAnsi(text: string) {
  return text.replace(ANSI_PATTERN, '')
}

function appendBounded(current: string, chunk: unknown, limitBytes = 32_000) {
  const next = Buffer.concat([Buffer.from(current), Buffer.from(String(chunk))])
  return next.subarray(Math.max(0, next.byteLength - limitBytes)).toString('utf8')
}

function sanitizeClaudeAuthEnvironment(env: NodeJS.ProcessEnv) {
  const { ANTHROPIC_API_KEY: _apiKey, CLAUDE_CODE_OAUTH_TOKEN: _oauthToken, ...safe } = env
  return safe
}

function extractOAuthToken(text: string): string | null {
  return OAUTH_TOKEN_PATTERN.exec(stripAnsi(text))?.[0] ?? null
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

/** Reads whatever identity fields `claude auth status --json` happens to expose.
 * Best-effort only — a shape mismatch degrades to an unlabeled account rather
 * than failing the login, since the account is already usable without it. */
function parseIdentity(raw: string): ClaudeOAuthIdentity {
  try {
    const parsed: unknown = JSON.parse(raw)
    const record = isPlainRecord(parsed) ? parsed : {}
    const account = isPlainRecord(record.account) ? record.account : record
    const email =
      typeof account.email === 'string'
        ? account.email
        : typeof record.email === 'string'
          ? record.email
          : null
    const subscriptionType =
      typeof account.subscriptionType === 'string'
        ? account.subscriptionType
        : typeof record.subscriptionType === 'string'
          ? record.subscriptionType
          : typeof record.planType === 'string'
            ? record.planType
            : null
    return { email, subscriptionType }
  } catch {
    return { email: null, subscriptionType: null }
  }
}

export class DesktopClaudeOAuthLoginController {
  #current: DesktopClaudeOAuthLoginStatus = { state: 'idle' }
  #child: ChildProcessWithoutNullStreams | null = null
  #stagingDir: string | null = null
  #stdout = ''
  #resolveConnected: ((status: DesktopClaudeOAuthLoginStatus) => void) | null = null
  #rejectConnected: ((error: Error) => void) | null = null
  #connected: Promise<DesktopClaudeOAuthLoginStatus> | null = null

  constructor(
    private readonly args: {
      binaryPath: string
      env?: NodeJS.ProcessEnv
      spawn?: ClaudeOAuthSpawnFn
    }
  ) {}

  status() {
    return structuredClone(this.#current)
  }

  async start(): Promise<DesktopClaudeOAuthLoginStatus> {
    if (this.#child) throw new Error('Claude OAuth login is already active.')
    const spawnFn = this.args.spawn ?? spawn
    this.#stagingDir = await mkdtemp(path.join(os.tmpdir(), 'noop-claude-oauth-'))
    const child = spawnFn(this.args.binaryPath, ['setup-token'], {
      env: {
        ...sanitizeClaudeAuthEnvironment(this.args.env ?? process.env),
        CLAUDE_CONFIG_DIR: this.#stagingDir,
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    }) as ChildProcessWithoutNullStreams
    this.#child = child
    this.#stdout = ''

    this.#connected = new Promise((resolve, reject) => {
      this.#resolveConnected = resolve
      this.#rejectConnected = reject
    })
    this.#connected.catch(() => undefined)

    try {
      const verificationUrl = await this.#waitForUrl(child)
      this.#current = { state: 'waiting', verificationUrl }
      child.once('exit', (code) => {
        void this.#handleExit(code)
      })
      return this.status()
    } catch (error) {
      await this.#cleanup()
      const message = error instanceof Error ? error.message : 'Claude OAuth login failed to start.'
      this.#current = { state: 'error', message }
      throw error instanceof Error ? error : new Error(message)
    }
  }

  #waitForUrl(child: ChildProcessWithoutNullStreams) {
    return new Promise<string>((resolve, reject) => {
      let settled = false
      const timeout = setTimeout(() => {
        if (settled) return
        settled = true
        reject(new Error('Timed out waiting for the Claude login URL.'))
      }, LOGIN_START_TIMEOUT_MS)
      timeout.unref()
      const finish = (fn: () => void) => {
        if (settled) return
        settled = true
        clearTimeout(timeout)
        fn()
      }
      child.stdout.on('data', (chunk) => {
        this.#stdout = appendBounded(this.#stdout, chunk)
        const match = AUTHORIZE_URL_PATTERN.exec(stripAnsi(this.#stdout))
        if (match) finish(() => resolve(match[0]))
      })
      child.stderr.on('data', (chunk) => {
        this.#stdout = appendBounded(this.#stdout, chunk)
      })
      child.once('error', (error) => finish(() => reject(error)))
      child.once('exit', (code) => {
        finish(() =>
          reject(new Error(`Claude Code exited before showing a sign-in link${typeof code === 'number' ? ` (exit code ${code})` : ''}.`))
        )
      })
    })
  }

  async submitCode(code: string): Promise<DesktopClaudeOAuthLoginStatus> {
    const child = this.#child
    if (!child || this.#current.state !== 'waiting' || !this.#connected) {
      throw new Error('Claude OAuth login is not waiting for a code.')
    }
    const trimmed = code.trim()
    if (!trimmed) throw new Error('Authorization code is required.')
    if (!child.stdin.writable) throw new Error('Claude Code is no longer waiting for the sign-in code.')
    this.#current = { state: 'verifying' }
    child.stdin.write(`${trimmed}\n`)
    const timeout = setTimeout(() => {
      if (this.#current.state !== 'verifying') return
      const message = 'Claude did not accept the authorization code in time.'
      this.#current = { state: 'error', message }
      this.#rejectConnected?.(new Error(message))
      void this.#cleanup()
    }, CODE_VERIFY_TIMEOUT_MS)
    timeout.unref()
    try {
      return await this.#connected
    } finally {
      clearTimeout(timeout)
    }
  }

  async #handleExit(code: number | null) {
    if (this.#current.state === 'idle' || this.#current.state === 'error') return
    try {
      if (code !== 0) {
        throw new Error(`Claude Code exited before sign-in finished${typeof code === 'number' ? ` (exit code ${code})` : ''}.`)
      }
      const token = extractOAuthToken(this.#stdout) ?? (await this.#readTokenFromStaging())
      if (!token) throw new Error('Claude Code did not return a sign-in token.')
      const identity = await this.#fetchIdentity(token)
      const connected: DesktopClaudeOAuthLoginStatus = { state: 'connected', oauthToken: token, identity }
      this.#current = connected
      this.#resolveConnected?.(connected)
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Claude OAuth login failed.'
      this.#current = { state: 'error', message }
      this.#rejectConnected?.(error instanceof Error ? error : new Error(message))
    } finally {
      await this.#cleanup()
    }
  }

  async #readTokenFromStaging(): Promise<string | null> {
    if (!this.#stagingDir) return null
    try {
      const raw = await readFile(path.join(this.#stagingDir, '.credentials.json'), 'utf8')
      return extractOAuthToken(raw)
    } catch {
      return null
    }
  }

  async #fetchIdentity(token: string): Promise<ClaudeOAuthIdentity> {
    try {
      const spawnFn = this.args.spawn ?? spawn
      const child = spawnFn(this.args.binaryPath, ['auth', 'status', '--json'], {
        env: {
          ...sanitizeClaudeAuthEnvironment(this.args.env ?? process.env),
          CLAUDE_CODE_OAUTH_TOKEN: token,
          CLAUDE_CONFIG_DIR: this.#stagingDir ?? os.tmpdir(),
        },
        stdio: ['pipe', 'pipe', 'pipe'],
      }) as ChildProcessWithoutNullStreams
      let out = ''
      child.stdout.on('data', (chunk) => {
        out = appendBounded(out, chunk, 8_000)
      })
      await new Promise<void>((resolve) => {
        child.once('exit', () => resolve())
        child.once('error', () => resolve())
      })
      return parseIdentity(out)
    } catch {
      return { email: null, subscriptionType: null }
    }
  }

  async cancel() {
    const child = this.#child
    this.#current = { state: 'idle' }
    this.#rejectConnected?.(new Error('Claude OAuth login canceled.'))
    if (child && child.exitCode === null && child.signalCode === null) {
      child.kill('SIGTERM')
    }
    await this.#cleanup()
    return this.status()
  }

  async #cleanup() {
    const child = this.#child
    this.#child = null
    this.#resolveConnected = null
    this.#rejectConnected = null
    this.#connected = null
    if (child && child.stdin.writable) child.stdin.end()
    const stagingDir = this.#stagingDir
    this.#stagingDir = null
    if (stagingDir) await rm(stagingDir, { recursive: true, force: true }).catch(() => undefined)
  }
}
