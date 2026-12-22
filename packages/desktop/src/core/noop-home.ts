import { createHash } from 'node:crypto'
import path from 'node:path'

export type NoopHome = ReturnType<typeof resolveNoopHome>

export function resolveNoopHome(input: {
  env?: NodeJS.ProcessEnv
  homePath: string
}) {
  const configured = input.env?.NOOP_HOME?.trim()
  const root = path.resolve(configured || path.join(input.homePath, '.noop'))
  const codexAccountsRoot = path.join(root, 'accounts', 'codex')
  const claudeAccountsRoot = path.join(root, 'accounts', 'claude')
  const copilotAccountsRoot = path.join(root, 'accounts', 'copilot')
  const localRuntimeRoot = path.join(root, 'runtime', 'local-desktop')
  const codexDriversRoot = path.join(localRuntimeRoot, 'drivers', 'codex')
  const claudeDriversRoot = path.join(localRuntimeRoot, 'drivers', 'claude')
  const rootHash = createHash('sha256').update(root).digest('hex').slice(0, 16)

  return {
    root,
    config: {
      root: path.join(root, 'config'),
      driverPreference: path.join(
        root,
        'config',
        'desktop-driver-preference.json'
      ),
      appearance: path.join(root, 'config', 'desktop-appearance.json'),
      /** Noop's overlay on harness config (default models); never written into the harness's own files. */
      harnessOverrides: path.join(root, 'config', 'harness-overrides.json'),
      agentHooks: path.join(root, 'config', 'agent-hooks.json'),
    },
    /** Noop's copy of ai-memory's skills (core/ai-memory/cli.ts aiMemorySkillPaths). */
    aiMemorySkills: path.join(root, 'ai-memory', 'skills'),
    /** Noop's ai-memory plugin for the Cursor Agent CLI (core/ai-memory/hooks.ts writeAiMemoryCursorPlugin). */
    aiMemoryCursorPlugin: path.join(root, 'ai-memory', 'cursor-plugin'),
    /** ai-memory's generated OpenCode plugin and Pi extension (core/ai-memory/hooks.ts writeAiMemoryGeneratedPlugin). */
    aiMemoryOpenCodePlugin: path.join(root, 'ai-memory', 'opencode', 'ai-memory.ts'),
    aiMemoryPiExtension: path.join(root, 'ai-memory', 'pi', 'ai-memory-pi.ts'),
    accounts: {
      codex: {
        root: codexAccountsRoot,
        registry: path.join(codexAccountsRoot, 'registry.v1.json'),
        apiKey: path.join(
          codexAccountsRoot,
          'desktop-codex-openai-api-key.v1.enc'
        ),
        accountRoot: (accountRef: string) =>
          path.join(codexAccountsRoot, validAccountRef(accountRef)),
        credential: (accountRef: string) =>
          path.join(
            codexAccountsRoot,
            validAccountRef(accountRef),
            'credential.v1.enc'
          ),
        // Lives under Noop's home even for the user's own ~/.codex account.
        quota: (accountRef: string) =>
          path.join(codexAccountsRoot, validAccountRef(accountRef), 'quota.json'),
      },
      claude: {
        root: claudeAccountsRoot,
        registry: path.join(claudeAccountsRoot, 'registry.v1.json'),
        accountRoot: (accountRef: string) =>
          path.join(claudeAccountsRoot, validAccountRef(accountRef)),
        credential: (accountRef: string) =>
          path.join(
            claudeAccountsRoot,
            validAccountRef(accountRef),
            'credential.v1.enc'
          ),
      },
      copilot: {
        root: copilotAccountsRoot,
        registry: path.join(copilotAccountsRoot, 'registry.v1.json'),
        accountRoot: (accountRef: string) =>
          path.join(copilotAccountsRoot, validAccountRef(accountRef)),
        credential: (accountRef: string) =>
          path.join(
            copilotAccountsRoot,
            validAccountRef(accountRef),
            'credential.v1.enc'
          ),
      },
    },
    runtime: {
      localDesktop: {
        root: localRuntimeRoot,
        state: path.join(localRuntimeRoot, 'state'),
        fallbackCodexHome: path.join(codexDriversRoot, 'default', 'home'),
        codexHome: (accountRef: string) =>
          path.join(
            codexDriversRoot,
            validAccountRef(accountRef),
            'home'
          ),
        openCodeHome: path.join(
          localRuntimeRoot,
          'drivers',
          'opencode',
          'home'
        ),
        fallbackClaudeHome: path.join(claudeDriversRoot, 'default', 'home'),
        claudeHome: (accountRef: string) =>
          path.join(
            claudeDriversRoot,
            validAccountRef(accountRef),
            'home'
          ),
      },
    },
    /**
     * The `noop app-server` daemon (src/app-server-daemon): its socket (also the
     * one-daemon-per-NOOP_HOME lock) and log. The socket is named after
     * NOOP_HOME and lives under the user's ~/.noop/run (a named pipe on
     * Windows), not inside NOOP_HOME: a unix socket path is capped near 104
     * bytes, far less than a directory path.
     */
    run: {
      root: path.join(root, 'run'),
      appServerSocket:
        process.platform === 'win32'
          ? `\\\\.\\pipe\\noop-app-server-${rootHash}`
          : path.join(input.homePath, '.noop', 'run', `app-server-${rootHash}.sock`),
      appServerLog: path.join(root, 'run', 'app-server.log'),
    },
    identity: {
      root: path.join(root, 'identity'),
      desktopAuth: path.join(root, 'identity', 'desktop-auth.v1.enc'),
      mobileCompanionHostKey: path.join(
        root,
        'identity',
        'mobile-companion-host-key.v1.enc'
      ),
      mobileDevices: path.join(root, 'identity', 'mobile-devices.json'),
    },
    workspaces: {
      root: path.join(root, 'workspaces'),
      desktopCatalog: path.join(
        root,
        'workspaces',
        'desktop-workspace.v2.json'
      ),
    },
    skills: {
      root: path.join(root, 'skills'),
      manifest: path.join(root, 'config', 'unified-skills.v1.json'),
    },
    mcp: {
      root: path.join(root, 'mcp'),
      registry: path.join(root, 'mcp', 'registry.v1.json'),
      /** Noop's own MCP server list (integrations/mcp/store.ts); no secrets. */
      servers: path.join(root, 'mcp', 'servers.v1.json'),
      /** Header values, secret env values and OAuth state of those servers, encrypted. */
      credentials: path.join(root, 'mcp', 'credentials.v1.enc'),
    },
    logs: path.join(root, 'logs'),
    cache: path.join(root, 'cache'),
  }
}

function validAccountRef(value: string) {
  if (!/^[a-z0-9][a-z0-9-]{7,80}$/.test(value)) {
    throw new Error('Account reference is invalid.')
  }
  return value
}
