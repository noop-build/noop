import path from 'node:path'
import {
  desktopLocalAgentCatalogEntry,
  isDesktopLocalAgentId,
  type DesktopLocalAgentId,
} from '../shared/local-agents'

export type DesktopAgentReadinessFix =
  | { kind: 'login' }
  | { kind: 'api-key'; envName: string }

/** Which sign-in case a check found; every finished check sets it. */
export type DesktopAgentAuth =
  | 'signed-in'
  | 'api-key'
  | 'key-rejected'
  | 'unconfirmed'
  | 'signed-out'
  | 'unknown'

export type DesktopAgentReadiness = {
  state: 'checking' | 'ready' | 'not-ready' | 'unknown'
  auth?: DesktopAgentAuth
  reason?: string
  fixes?: DesktopAgentReadinessFix[]
}

/** How a harness's own sign-in is confirmed. */
export type AgentLoginCheck =
  /** Noop's account / credential status for this harness (main answers it). */
  | { kind: 'noop-account' }
  /** The harness's status command; `signedIn` reads its stdout. */
  | { kind: 'command'; args: readonly string[]; signedIn(stdout: string): boolean }
  /** The credential file the harness writes on sign-in; `signedIn` reads its content. */
  | { kind: 'file'; path(homePath: string): string; signedIn(content: string): boolean }

export type AgentReadinessSpec = {
  login?: { check: AgentLoginCheck; loginCommand?: readonly string[] }
  apiKeyEnv?: readonly string[]
}

/**
 * Only checks verified against the installed CLI (or Noop's own account
 * managers) are listed; every other harness reports `unknown`.
 */
export const AGENT_READINESS_TABLE: Partial<Record<DesktopLocalAgentId, AgentReadinessSpec>> = {
  codex: { login: { check: { kind: 'noop-account' } } },
  claude: {
    login: { check: { kind: 'noop-account' }, loginCommand: ['auth', 'login'] },
    apiKeyEnv: ['ANTHROPIC_API_KEY'],
  },
  opencode: { login: { check: { kind: 'noop-account' } } },
  // Copilot lanes scrub host GitHub tokens, so there is no API-key option.
  copilot: {
    login: { check: { kind: 'noop-account' }, loginCommand: ['login', '--web-flow'] },
  },
  cursor: {
    login: {
      check: {
        kind: 'command',
        args: ['status', '--format', 'json'],
        signedIn: (stdout) => (JSON.parse(stdout) as { isAuthenticated?: unknown }).isAuthenticated === true,
      },
      loginCommand: ['login'],
    },
    apiKeyEnv: ['CURSOR_API_KEY'],
  },
  grok: {
    login: {
      check: {
        kind: 'file',
        path: (homePath) => path.join(homePath, '.grok', 'auth.json'),
        signedIn: grokAuthFileSignedIn,
      },
      // The default is device-code auth, which needs a terminal; --oauth uses the browser.
      loginCommand: ['login', '--oauth'],
    },
    apiKeyEnv: ['XAI_API_KEY'],
  },
}

/**
 * How a key is checked without running a model: a provider request or a
 * harness command. Verified with an invalid key against each one (Cursor also
 * with a valid key). A key is only called rejected on a definite answer; any
 * other answer, a network error or a timeout leaves it accepted. `baseUrlEnv` names the variable that points the harness
 * at another endpoint, where this probe would say nothing about the key.
 */
export type AgentApiKeyProbe =
  | {
      url: string
      headers(key: string): Record<string, string>
      rejectedStatuses: readonly number[]
      baseUrlEnv?: string
    }
  /** A harness command run with the key in its env; `rejected` reads its stdout and stderr. */
  | { args: readonly string[]; rejected(output: string): boolean }

export const AGENT_API_KEY_PROBES: Readonly<Record<string, AgentApiKeyProbe>> = {
  ANTHROPIC_API_KEY: {
    url: 'https://api.anthropic.com/v1/models',
    headers: (key) => ({ 'x-api-key': key, 'anthropic-version': '2023-06-01' }),
    rejectedStatuses: [401, 403],
    baseUrlEnv: 'ANTHROPIC_BASE_URL',
  },
  XAI_API_KEY: {
    url: 'https://api.x.ai/v1/models',
    headers: (key) => ({ Authorization: `Bearer ${key}` }),
    // xAI answers 400 "Incorrect API key provided".
    rejectedStatuses: [400, 401, 403],
  },
  // Cursor's HTTP API refuses valid service tokens, so the CLI itself is asked:
  // `cursor-agent models` prints "The provided API key is invalid." for a bad key.
  CURSOR_API_KEY: {
    args: ['models'],
    rejected: (output) => /API key is invalid/i.test(output),
  },
}

/** Grok keeps one entry per issuer; an expired key still works while it has a refresh token. */
function grokAuthFileSignedIn(content: string): boolean {
  const parsed = JSON.parse(content) as unknown
  if (!parsed || typeof parsed !== 'object') return false
  return Object.values(parsed).some((entry) => {
    if (!entry || typeof entry !== 'object') return false
    const { key, refresh_token: refreshToken, expires_at: expiresAt } = entry as Record<string, unknown>
    if (typeof key !== 'string' || !key) return false
    if (typeof refreshToken === 'string' && refreshToken) return true
    return typeof expiresAt === 'string' && Date.parse(expiresAt) > Date.now()
  })
}

export const AGENT_STATUS_COMMAND_TIMEOUT_MS = 10_000

export type AgentReadinessDeps = {
  executablePath: string | null
  /** The env the harness is spawned with (host env merged with stored keys). */
  env: Readonly<Record<string, string | undefined>>
  homePath: string
  /** Runs a status command; rejects on spawn failure or timeout. */
  runCommand(
    file: string,
    args: readonly string[],
    options: { env: Readonly<Record<string, string | undefined>>; timeoutMs: number }
  ): Promise<{ exitCode: number | null; stdout: string; stderr: string }>
  /** A file's text, or null when it cannot be read. */
  readTextFile(filePath: string): Promise<string | null>
  /** The HTTP status of a GET; rejects on a network error or timeout. */
  fetchStatus(url: string, headers: Record<string, string>): Promise<number>
  /** Noop's account status: true signed in, false not, null cannot tell. */
  noopAccountSignedIn(agentId: DesktopLocalAgentId): Promise<boolean | null>
}

export function agentApiKeyEnvNames(agentId: string): readonly string[] {
  return isDesktopLocalAgentId(agentId) ? (AGENT_READINESS_TABLE[agentId]?.apiKeyEnv ?? []) : []
}

export function agentLoginCommand(agentId: string): readonly string[] | null {
  return isDesktopLocalAgentId(agentId) ? (AGENT_READINESS_TABLE[agentId]?.login?.loginCommand ?? null) : null
}

const SIGN_IN_REASON_MAX_LENGTH = 200

/** The last non-empty line a login command printed, ANSI stripped and capped, or null when it printed nothing. */
export function lastOutputLine(output: string): string | null {
  const lines = output
    .replace(/\x1b\[[0-9;?]*[ -\/]*[@-~]/g, '')
    .split(/\r?\n|\r/)
    .map((line) => line.trim())
    .filter(Boolean)
  const line = lines.at(-1)
  if (!line) return null
  return line.length > SIGN_IN_REASON_MAX_LENGTH ? `${line.slice(0, SIGN_IN_REASON_MAX_LENGTH - 1)}…` : line
}

export async function checkAgentReadiness(
  agentId: string,
  deps: AgentReadinessDeps,
  table: Partial<Record<DesktopLocalAgentId, AgentReadinessSpec>> = AGENT_READINESS_TABLE
): Promise<DesktopAgentReadiness> {
  const spec = isDesktopLocalAgentId(agentId) ? table[agentId] : undefined
  if (!spec || !isDesktopLocalAgentId(agentId)) return { state: 'unknown', auth: 'unknown' }
  const name = desktopLocalAgentCatalogEntry(agentId).name

  let login: 'signed-in' | 'signed-out' | 'failed' | 'unknown' | null = null
  if (spec.login) {
    login = await checkLogin(agentId, spec.login.check, deps)
  }

  const envNames = spec.apiKeyEnv ?? []
  const presentKeys = envNames.filter((envName) => deps.env[envName]?.trim())
  const rejectedKeys = (
    await Promise.all(
      presentKeys.map(async (envName) => ((await apiKeyRejected(envName, deps)) ? envName : null))
    )
  ).filter((envName): envName is string => envName !== null)
  // A harness uses a key in its env ahead of its own sign-in, so a rejected key
  // breaks it even when signed in.
  if (rejectedKeys.length === 0) {
    if (login === 'signed-in') return { state: 'ready', auth: 'signed-in' }
    if (presentKeys.length > 0) return { state: 'ready', auth: 'api-key' }
    if (login === 'unknown') return { state: 'unknown', auth: 'unknown' }
  }

  const missingKeys =
    rejectedKeys.length > 0
      ? `${rejectedKeys.join(' and ')} ${rejectedKeys.length > 1 ? 'were' : 'was'} rejected (invalid or expired)`
      : envNames.length > 0
        ? `no ${envNames.join(' or ')} found`
        : null
  const reason =
    login === 'failed'
      ? `${name}: could not confirm sign-in${missingKeys ? ` and ${missingKeys}` : ''}`
      : login === 'signed-out'
        ? `${name}: not signed in${missingKeys ? ` and ${missingKeys}` : ''}`
        : `${name}: ${missingKeys}`
  const fixes: DesktopAgentReadinessFix[] = [
    ...(spec.login?.loginCommand && deps.executablePath && login !== 'signed-in'
      ? [{ kind: 'login' as const }]
      : []),
    ...envNames.map((envName) => ({ kind: 'api-key' as const, envName })),
  ]
  const auth: DesktopAgentAuth =
    rejectedKeys.length > 0 ? 'key-rejected' : login === 'failed' ? 'unconfirmed' : 'signed-out'
  return { state: 'not-ready', auth, reason, fixes }
}

/** Whether the provider definitely rejects this key (see AGENT_API_KEY_PROBES). */
async function apiKeyRejected(envName: string, deps: AgentReadinessDeps): Promise<boolean> {
  const probe = AGENT_API_KEY_PROBES[envName]
  const key = deps.env[envName]?.trim()
  if (!probe || !key) return false
  if ('args' in probe) {
    if (!deps.executablePath) return false
    const result = await deps
      .runCommand(deps.executablePath, probe.args, { env: deps.env, timeoutMs: AGENT_STATUS_COMMAND_TIMEOUT_MS })
      .catch(() => null)
    return result !== null && probe.rejected(`${result.stdout}\n${result.stderr}`)
  }
  if (probe.baseUrlEnv && deps.env[probe.baseUrlEnv]?.trim()) return false
  const status = await deps.fetchStatus(probe.url, probe.headers(key)).catch(() => null)
  return status !== null && probe.rejectedStatuses.includes(status)
}

async function checkLogin(
  agentId: DesktopLocalAgentId,
  check: AgentLoginCheck,
  deps: AgentReadinessDeps
): Promise<'signed-in' | 'signed-out' | 'failed' | 'unknown'> {
  if (check.kind === 'noop-account') {
    const signedIn = await deps.noopAccountSignedIn(agentId)
    return signedIn === null ? 'unknown' : signedIn ? 'signed-in' : 'signed-out'
  }
  if (check.kind === 'file') {
    const content = await deps.readTextFile(check.path(deps.homePath))
    if (content === null) return 'signed-out'
    try {
      return check.signedIn(content) ? 'signed-in' : 'signed-out'
    } catch {
      return 'failed'
    }
  }
  if (!deps.executablePath) return 'failed'
  try {
    const result = await deps.runCommand(deps.executablePath, check.args, {
      env: deps.env,
      timeoutMs: AGENT_STATUS_COMMAND_TIMEOUT_MS,
    })
    if (result.exitCode !== 0) return 'failed'
    return check.signedIn(result.stdout) ? 'signed-in' : 'signed-out'
  } catch {
    return 'failed'
  }
}
