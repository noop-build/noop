export type ClaudeCredential =
  | { type: 'apiKey'; apiKey: string }
  | { type: 'oauth'; oauthToken: string }
  | { type: 'localCli' }

/**
 * Each account's credential is threaded into the spawned `claude` process env,
 * never the driver's own process env, so one account's key/token can never leak
 * into another's. `apiKey` accounts (v1's original — see
 * docs/verification/claude-driver-integration.md) map to ANTHROPIC_API_KEY;
 * `oauth` accounts (a Claude subscription signed in via `claude setup-token`,
 * see claude-oauth-login-controller.ts in packages/desktop) map to
 * CLAUDE_CODE_OAUTH_TOKEN; `localCli` is the user's own `claude` and runs with
 * the original credential store and an isolated transcript directory.
 */
const CREDENTIAL_ENV_NAMES = new Set([
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'CLAUDE_CODE_OAUTH_TOKEN',
  'CLAUDE_CONFIG_DIR',
  'CLAUDE_SECURESTORAGE_CONFIG_DIR',
])

function withoutNoopInternals(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(
    Object.entries(env).filter(
      ([name, value]) =>
        value !== undefined &&
        !name.startsWith('NOOP_RUNTIME_') &&
        !name.startsWith('NOOP_CLAUDE_')
    )
  )
}

function withoutCredentials(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(
    Object.entries(env).filter(([name]) => !CREDENTIAL_ENV_NAMES.has(name))
  )
}

export function claudeEnvironment(
  hostEnvironment: NodeJS.ProcessEnv,
  input: { credential: ClaudeCredential; claudeConfigDir: string }
): NodeJS.ProcessEnv {
  const safe = withoutNoopInternals(hostEnvironment)
  if (input.credential.type === 'localCli') {
    return {
      ...safe,
      // An empty override selects the default macOS Keychain service.
      CLAUDE_SECURESTORAGE_CONFIG_DIR: safe.CLAUDE_SECURESTORAGE_CONFIG_DIR ?? safe.CLAUDE_CONFIG_DIR ?? '',
      CLAUDE_CONFIG_DIR: input.claudeConfigDir,
    }
  }
  // A Noop-managed account must run on its own credential, so host Claude
  // credentials are dropped for this lane only.
  return {
    ...withoutCredentials(safe),
    ...(input.credential.type === 'oauth'
      ? { CLAUDE_CODE_OAUTH_TOKEN: input.credential.oauthToken }
      : { ANTHROPIC_API_KEY: input.credential.apiKey }),
    CLAUDE_CONFIG_DIR: input.claudeConfigDir,
  }
}

/**
 * Build the env for one SDK `query()` call. Extra driver env never carries a
 * Claude credential: a lane runs on its own credential or the user's host env.
 */
export function resolveClaudeSessionEnvironment(
  hostEnvironment: NodeJS.ProcessEnv,
  input: {
    credential: ClaudeCredential
    claudeConfigDir: string
    extra?: Record<string, string>
  }
): NodeJS.ProcessEnv {
  return claudeEnvironment(
    { ...hostEnvironment, ...withoutCredentials(input.extra ?? {}) },
    { credential: input.credential, claudeConfigDir: input.claudeConfigDir }
  )
}
