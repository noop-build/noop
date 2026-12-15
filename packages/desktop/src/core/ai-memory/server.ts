import { spawn, type ChildProcess } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { AI_MEMORY_DEFAULT_SERVER_URL, checkAiMemoryHealth } from './cli'

/**
 * The ai-memory server as Noop's own child process (memory-ai-memory.md §11,
 * item 1). A LaunchAgent cannot read ~/Desktop, ~/Documents or ~/Downloads on
 * macOS, and the server reads every session's working directory, so it hangs
 * there. A child of Noop inherits Noop's access instead. The server serves the
 * default data directory (`~/Library/Application Support/ai-memory`), the one
 * `setup` initialises and the hooks write to.
 */

/** What setup's LaunchAgent would run (packaging/launchd/com.github.akitaonrails.ai-memory.plist). */
export const AI_MEMORY_SERVE_ARGS = ['serve', '--transport', 'http', '--enable-web'] as const

/**
 * The model provider for the whole server (memory-ai-memory.md §7). One
 * provider serves every bot; without one, ai-memory captures but learns
 * nothing.
 */
export type AiMemoryProvider =
  | { provider: 'codex'; codexHome: string; codexExecutable: string }
  | { provider: 'cursor'; cursorAgent: string }
  | { provider: 'copilot'; githubToken: string }
  | { provider: 'opencode'; apiKey: string }

export type AiMemoryProviderSources = {
  /** A Codex home whose auth.json holds a ChatGPT access token, and the codex binary. */
  codex: { codexHome: string; codexExecutable: string } | null
  /** The logged-in Cursor Agent CLI. */
  cursorAgent: string | null
  /** A GitHub token with Copilot access. */
  copilotToken: string | null
  /** An OpenCode Go/Zen key. */
  opencodeApiKey: string | null
}

/**
 * Cursor first (the logged-in Cursor Agent CLI, model `auto`), then Codex
 * (reuses the CLI login), Copilot, OpenCode. Claude subscriptions cannot serve.
 */
export function chooseAiMemoryProvider(sources: AiMemoryProviderSources): AiMemoryProvider | null {
  if (sources.cursorAgent) return { provider: 'cursor', cursorAgent: sources.cursorAgent }
  if (sources.codex) return { provider: 'codex', ...sources.codex }
  if (sources.copilotToken) return { provider: 'copilot', githubToken: sources.copilotToken }
  if (sources.opencodeApiKey) return { provider: 'opencode', apiKey: sources.opencodeApiKey }
  return null
}

/** True when `<codexHome>/auth.json` carries the access token ai-memory's `codex` provider reads. */
export async function codexHomeHasAccessToken(codexHome: string) {
  try {
    const auth = JSON.parse(await readFile(path.join(codexHome, 'auth.json'), 'utf8')) as {
      tokens?: { access_token?: unknown }
    }
    return typeof auth.tokens?.access_token === 'string' && auth.tokens.access_token.length > 0
  } catch {
    return false
  }
}

/**
 * Review and consolidation settings that fit Noop's short task sessions
 * (§11 item 6). Environment variables win over `config.toml`
 * (docs/config-properties.md, "Order of precedence").
 */
export const AI_MEMORY_THRESHOLD_ENV: Readonly<Record<string, string>> = {
  // Review sessions of 30 s or more; the default 120 s skipped 41-96 s task runs.
  AI_MEMORY_AUTO_IMPROVE__MIN_SESSION_DURATION_SECS: '30',
  // Check for finished sessions every 10 minutes instead of hourly.
  AI_MEMORY_AUTO_IMPROVE__SCHEDULER__INTERVAL_SECS: '600',
  // Rewrite the session page with the provider at SessionEnd.
  AI_MEMORY_CONSOLIDATE_ON_SESSION_END: 'true',
}

/** The server child's own variables: thresholds plus the provider's. */
export function aiMemoryServerEnv(provider: AiMemoryProvider | null): Record<string, string> {
  const env: Record<string, string> = { ...AI_MEMORY_THRESHOLD_ENV }
  if (!provider) return env
  env.AI_MEMORY_LLM_PROVIDER = provider.provider
  if (provider.provider === 'codex') {
    env.CODEX_HOME = provider.codexHome
    env.AI_MEMORY_CODEX_EXECUTABLE = provider.codexExecutable
  } else if (provider.provider === 'cursor') {
    env.AI_MEMORY_CURSOR_AGENT = provider.cursorAgent
    // Cursor's own model routing; ai-memory's default (cursor-grok-4.6-high) is refused by teams limited to Auto.
    env.AI_MEMORY_LLM_MODEL = 'auto'
  } else if (provider.provider === 'copilot') {
    env.COPILOT_GITHUB_TOKEN = provider.githubToken
  } else {
    env.OPENCODE_API_KEY = provider.apiKey
  }
  return env
}

/** What the user sees when Noop's server child quits after it was up. Details go to the log only. */
export const AI_MEMORY_SERVER_QUIT_WARNING =
  'Memory stopped recording because its server quit. Turn memory off and on again to restart it.'
/** What the user sees when the server could not be started. Details go to the log only. */
export const AI_MEMORY_SERVER_START_FAILED_WARNING =
  'Memory could not start its server. Turn memory off and on again to retry.'
/** A server was already running (the user's own), so Noop's provider and thresholds do not reach it. */
export const AI_MEMORY_EXTERNAL_SERVER_WARNING =
  "Memory is using an ai-memory server that was already running. Noop's model and review timing do not apply to it; change them in that server's own configuration."

/** The warning to show once the server is up (or already was), or null when nothing is wrong. */
export function aiMemoryStartWarning(
  outcome: 'external' | 'started',
  provider: AiMemoryProvider | null,
  noProviderWarning: string
) {
  if (outcome === 'external') return AI_MEMORY_EXTERNAL_SERVER_WARNING
  return provider ? null : noProviderWarning
}

/** Logs why starting memory failed and returns the error the user sees instead of the raw output. */
export function aiMemoryStartFailure(error: unknown) {
  console.error('[ai-memory] server start failed:', error instanceof Error ? error.message : String(error))
  return new Error(AI_MEMORY_SERVER_START_FAILED_WARNING)
}

export type AiMemoryServerSpawn = (binary: string, args: readonly string[], env: NodeJS.ProcessEnv) => ChildProcess

const spawnServer: AiMemoryServerSpawn = (binary, args, env) =>
  spawn(binary, [...args], { env, stdio: ['ignore', 'ignore', 'pipe'] })

const STDERR_TAIL_BYTES = 4_000

/**
 * Starts the server unless one already answers `/healthz` (the user's own
 * install, which Noop then uses as it is), waits until it answers, and
 * reports an unexpected exit through `onExit` with the user-facing warning;
 * the exit reason and stderr tail are logged. No restarts.
 */
export class AiMemoryServer {
  readonly #spawn: AiMemoryServerSpawn
  readonly #health: (url: string) => Promise<boolean>
  readonly #serverUrl: string
  readonly #readyTimeoutMs: number
  #child: ChildProcess | null = null
  #stopping = false

  constructor(
    options: {
      spawn?: AiMemoryServerSpawn
      health?: (url: string) => Promise<boolean>
      serverUrl?: string
      readyTimeoutMs?: number
    } = {}
  ) {
    this.#spawn = options.spawn ?? spawnServer
    this.#health = options.health ?? ((url) => checkAiMemoryHealth(url))
    this.#serverUrl = options.serverUrl ?? AI_MEMORY_DEFAULT_SERVER_URL
    this.#readyTimeoutMs = options.readyTimeoutMs ?? 20_000
  }

  get running() {
    return this.#child !== null
  }

  /**
   * Resolves `'external'` when another server already answers, `'started'`
   * once Noop's child answers. Throws, with the end of its stderr, when the
   * child exits or does not answer in time.
   */
  async start(input: {
    binary: string
    env: Record<string, string>
    onExit: (message: string) => void
  }): Promise<'external' | 'started'> {
    if (this.#child) return 'started'
    if (await this.#health(this.#serverUrl)) return 'external'
    this.#stopping = false
    const child = this.#spawn(input.binary, AI_MEMORY_SERVE_ARGS, { ...process.env, ...input.env })
    this.#child = child
    let stderr = ''
    child.stderr?.setEncoding('utf8')
    child.stderr?.on('data', (chunk: string) => {
      stderr = (stderr + chunk).slice(-STDERR_TAIL_BYTES)
    })
    let exited: string | null = null
    let ready = false
    const describeExit = (code: number | null, signal: NodeJS.Signals | null) =>
      `ai-memory server exited (${signal ?? `code ${code}`})${stderr.trim() ? `: ${stderr.trim()}` : ''}`
    child.once('error', (error) => {
      exited = `ai-memory server failed to start: ${error.message}`
    })
    child.once('exit', (code, signal) => {
      if (this.#child === child) this.#child = null
      exited ??= describeExit(code, signal)
      if (ready && !this.#stopping) {
        console.error(`[ai-memory] ${exited}`)
        input.onExit(AI_MEMORY_SERVER_QUIT_WARNING)
      }
    })
    const deadline = Date.now() + this.#readyTimeoutMs
    while (Date.now() < deadline) {
      if (exited) throw new Error(exited)
      if (await this.#health(this.#serverUrl)) {
        ready = true
        return 'started'
      }
      await new Promise((resolve) => setTimeout(resolve, 200))
    }
    this.stop()
    throw new Error(`ai-memory server did not answer ${this.#serverUrl}/healthz within ${this.#readyTimeoutMs / 1000}s.`)
  }

  /**
   * Stops Noop's child, if it started one, and resolves once it has exited
   * (SIGKILL after 5s), so a restart never finds the old one still answering.
   * A user's own server is left alone.
   */
  stop(): Promise<void> {
    const child = this.#child
    if (!child) return Promise.resolve()
    this.#stopping = true
    this.#child = null
    const exited = new Promise<void>((resolve) => {
      const timer = setTimeout(() => child.kill('SIGKILL'), 5_000)
      child.once('exit', () => {
        clearTimeout(timer)
        resolve()
      })
    })
    child.kill('SIGTERM')
    return exited
  }
}
