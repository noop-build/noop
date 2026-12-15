import { createHash } from 'node:crypto'
import { chmod, mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { isAgentHarnessId, type AgentHarnessId } from './catalog.js'
import {
  isPlainObject,
  parseJsonc,
  parseSimpleYaml,
  parseToml,
} from './config-parsers.js'

/**
 * Canonical value representation for environment variables and HTTP headers.
 * Distinguishes environment variable references (`${VAR}`, `{env:VAR}`, `${env:VAR}`,
 * Codex `env_vars` / `bearer_token_env_var` / `env_http_headers`) from literal values,
 * redacting literal values for UI display while keeping unified execution specs faithful.
 */
export type CanonicalSecretOrEnvValue =
  | {
      kind: 'envRef'
      envVar: string
      defaultValue?: string
    }
  | {
      kind: 'literal'
      value: string
    }

export type UnifiedMcpOAuthSpec =
  | { mode: 'disabled' }
  | {
      mode: 'oauth'
      providerHint?: 'oauth' | 'chatgpt'
      clientId?: CanonicalSecretOrEnvValue
      clientSecret?: CanonicalSecretOrEnvValue
      scopes?: string[]
      oauthResource?: string
      authServerMetadataUrl?: string
    }

export type UnifiedMcpTransportSpec =
  | {
      type: 'stdio'
      command: string
      args: string[]
      cwd?: string
      env: Record<string, CanonicalSecretOrEnvValue>
    }
  | {
      type: 'http' | 'sse'
      url: string
      headers: Record<string, CanonicalSecretOrEnvValue>
      bearerTokenEnvVar?: string
      oauth?: UnifiedMcpOAuthSpec
    }

export type UnifiedMcpSourceProvenance = {
  harnessId: AgentHarnessId | 'claude-desktop'
  scope: 'global' | 'project' | 'account-lane'
  configPath: string
  rawServerKey: string
  projectScopePath?: string
  enabledInSource: boolean
  extractedAt: string
}

export type UnifiedMcpServerEntry = {
  /** Stable unified server key in Noop's MCP registry (`~/.noop/mcp/registry.v1.json`). */
  id: string
  /** Original server name (e.g. `notion`, `github`, `context7`). */
  name: string
  /** Enabled in Noop's unified MCP catalog. */
  enabled: boolean
  /** Structural fingerprint of transport + command/args or url. */
  fingerprint: string
  /** Canonical transport & auth specification. */
  transport: UnifiedMcpTransportSpec
  /** Startup timeout in milliseconds, if specified by any harness. */
  startupTimeoutMs?: number
  /** Tool execution timeout in milliseconds, if specified by any harness. */
  toolTimeoutMs?: number
  /** Merged tool allowlist, if specified. */
  enabledTools?: string[]
  /** Merged tool denylist, if specified. */
  disabledTools?: string[]
  /** First timestamp this MCP server was added into Noop's registry. */
  firstSeenAt: string
  /** Last timestamp this MCP server was verified/updated during a scan. */
  updatedAt: string
  /** Every agent harness config file that registered this MCP server. */
  sources: UnifiedMcpSourceProvenance[]
}

export type UnifiedMcpExtractionDiagnostics = {
  scannedFiles: number
  parsedFiles: number
  extractedDefinitions: number
  warnings: Array<{
    harnessId: string
    configPath: string
    message: string
  }>
}

export type UnifiedMcpRegistry = {
  version: 1
  updatedAt: string
  scannedAgentIds: AgentHarnessId[]
  diagnostics: UnifiedMcpExtractionDiagnostics
  servers: Record<string, UnifiedMcpServerEntry>
}

/**
 * Redacted, UI-safe projection of `UnifiedMcpRegistry` so raw inline API keys or
 * bearer tokens inside user config files are never exposed over renderer IPC.
 */
export type PublicUnifiedMcpServerSummary = {
  id: string
  name: string
  enabled: boolean
  transportType: 'stdio' | 'http' | 'sse'
  endpointSummary: string
  command?: string
  args?: string[]
  url?: string
  envKeys: Array<{ key: string; kind: 'envRef' | 'literal'; envVar?: string }>
  headerKeys: Array<{ key: string; kind: 'envRef' | 'literal'; envVar?: string }>
  bearerTokenEnvVar?: string
  oauthMode?: 'disabled' | 'oauth'
  harnesses: string[]
  sources: UnifiedMcpSourceProvenance[]
}

export type PublicUnifiedMcpStatus = {
  registryPath: string
  updatedAt: string | null
  totalServers: number
  scannedFiles: number
  warningsCount: number
  servers: PublicUnifiedMcpServerSummary[]
}

export type SyncUnifiedMcpRegistryOptions = {
  /** Path to `~/.noop/mcp/registry.v1.json`. */
  registryPath: string
  /** Active / detected / managed agent harness IDs to extract MCP registrations from. */
  agentIds: readonly AgentHarnessId[]
  /** User home directory (defaults to `os.homedir()`). */
  homePath?: string
  /** Platform override (`darwin`, `linux`, `win32`). */
  platform?: NodeJS.Platform
  /** Environment variables (for `XDG_CONFIG_HOME`, `CODEX_HOME`, `HERMES_HOME`, etc.). */
  env?: NodeJS.ProcessEnv
  /** Connected Codex account lane homes (e.g. `~/.codex` and isolated lane homes). */
  extraCodexHomes?: readonly string[]
  /** Connected Claude config dirs (e.g. `~/.claude` and isolated lane dirs). */
  extraClaudeConfigDirs?: readonly string[]
  /** Optional workspace roots to also extract project-scoped MCP configs (`.mcp.json`, `.codex/config.toml`, `opencode.jsonc`, `.cursor/mcp.json`). */
  workspaceRoots?: readonly string[]
  /** Whether to also inspect Claude Desktop's config when `claude` is active (default `true`). */
  includeClaudeDesktop?: boolean
}

type ConfigCandidateSpec = {
  harnessId: AgentHarnessId | 'claude-desktop'
  scope: 'global' | 'project' | 'account-lane'
  filePath: string
  format: 'jsonc' | 'toml' | 'yaml'
  adapter:
    | 'claude-json'
    | 'mcpServers-json'
    | 'vscode-servers-json'
    | 'opencode-mcp-json'
    | 'crush-mcp-json'
    | 'codex-toml'
    | 'kimi-toml'
    | 'hermes-yaml'
    | 'goose-yaml'
    | 'continue-yaml'
    | 'zcode-json'
}

type RawExtractedServer = {
  name: string
  enabled: boolean
  transport: UnifiedMcpTransportSpec
  startupTimeoutMs?: number
  toolTimeoutMs?: number
  enabledTools?: string[]
  disabledTools?: string[]
  provenance: UnifiedMcpSourceProvenance
}

/**
 * Resolves all native MCP configuration file candidates for a given agent harness.
 */
export function getHarnessMcpConfigCandidates(input: {
  agentId: AgentHarnessId
  homePath: string
  platform: NodeJS.Platform
  env: NodeJS.ProcessEnv
}): ConfigCandidateSpec[] {
  const { agentId, homePath, platform, env } = input
  const xdgConfig =
    env.XDG_CONFIG_HOME?.trim() || path.join(homePath, '.config')
  const appSupport =
    platform === 'darwin'
      ? path.join(homePath, 'Library', 'Application Support')
      : platform === 'win32'
        ? env.APPDATA?.trim() || path.join(homePath, 'AppData', 'Roaming')
        : xdgConfig

  switch (agentId) {
    case 'codex': {
      const codexHome =
        env.CODEX_HOME?.trim() || path.join(homePath, '.codex')
      const out: ConfigCandidateSpec[] = [
        {
          harnessId: 'codex',
          scope: 'global',
          filePath: path.join(codexHome, 'config.toml'),
          format: 'toml',
          adapter: 'codex-toml',
        },
      ]
      const defaultCodexHome = path.join(homePath, '.codex')
      if (path.resolve(codexHome) !== path.resolve(defaultCodexHome)) {
        out.push({
          harnessId: 'codex',
          scope: 'global',
          filePath: path.join(defaultCodexHome, 'config.toml'),
          format: 'toml',
          adapter: 'codex-toml',
        })
      }
      return out
    }

    case 'claude':
      return [
        {
          harnessId: 'claude',
          scope: 'global',
          filePath: path.join(homePath, '.claude.json'),
          format: 'jsonc',
          adapter: 'claude-json',
        },
        {
          harnessId: 'claude',
          scope: 'global',
          filePath: path.join(homePath, '.claude', 'settings.json'),
          format: 'jsonc',
          adapter: 'mcpServers-json',
        },
        {
          harnessId: 'claude',
          scope: 'global',
          filePath: path.join(homePath, '.claude', '.mcp.json'),
          format: 'jsonc',
          adapter: 'mcpServers-json',
        },
      ]

    case 'opencode':
      return [
        {
          harnessId: 'opencode',
          scope: 'global',
          filePath: path.join(xdgConfig, 'opencode', 'opencode.jsonc'),
          format: 'jsonc',
          adapter: 'opencode-mcp-json',
        },
        {
          harnessId: 'opencode',
          scope: 'global',
          filePath: path.join(xdgConfig, 'opencode', 'opencode.json'),
          format: 'jsonc',
          adapter: 'opencode-mcp-json',
        },
        {
          harnessId: 'opencode',
          scope: 'global',
          filePath: path.join(xdgConfig, 'opencode', 'config.json'),
          format: 'jsonc',
          adapter: 'opencode-mcp-json',
        },
        {
          harnessId: 'opencode',
          scope: 'global',
          filePath: path.join(homePath, '.opencode.json'),
          format: 'jsonc',
          adapter: 'opencode-mcp-json',
        },
      ]

    case 'cursor':
      return [
        {
          harnessId: 'cursor',
          scope: 'global',
          filePath: path.join(homePath, '.cursor', 'mcp.json'),
          format: 'jsonc',
          adapter: 'mcpServers-json',
        },
      ]

    case 'gemini':
      return [
        {
          harnessId: 'gemini',
          scope: 'global',
          filePath: path.join(homePath, '.gemini', 'settings.json'),
          format: 'jsonc',
          adapter: 'mcpServers-json',
        },
        {
          harnessId: 'gemini',
          scope: 'global',
          filePath: path.join(homePath, '.gemini', 'mcp_config.json'),
          format: 'jsonc',
          adapter: 'mcpServers-json',
        },
      ]

    case 'antigravity':
      return [
        {
          harnessId: 'antigravity',
          scope: 'global',
          filePath: path.join(homePath, '.gemini', 'config', 'mcp_config.json'),
          format: 'jsonc',
          adapter: 'mcpServers-json',
        },
        {
          harnessId: 'antigravity',
          scope: 'global',
          filePath: path.join(
            homePath,
            '.gemini',
            'antigravity',
            'mcp_config.json'
          ),
          format: 'jsonc',
          adapter: 'mcpServers-json',
        },
      ]

    case 'copilot':
      return [
        {
          harnessId: 'copilot',
          scope: 'global',
          filePath: path.join(homePath, '.copilot', 'mcp-config.json'),
          format: 'jsonc',
          adapter: 'mcpServers-json',
        },
        {
          harnessId: 'copilot',
          scope: 'global',
          filePath: path.join(homePath, '.vscode', 'mcp.json'),
          format: 'jsonc',
          adapter: 'vscode-servers-json',
        },
      ]

    case 'hermes': {
      const hermesHome =
        env.HERMES_HOME?.trim() || path.join(homePath, '.hermes')
      return [
        {
          harnessId: 'hermes',
          scope: 'global',
          filePath: path.join(hermesHome, 'config.yaml'),
          format: 'yaml',
          adapter: 'hermes-yaml',
        },
      ]
    }

    case 'goose':
      return [
        {
          harnessId: 'goose',
          scope: 'global',
          filePath: path.join(xdgConfig, 'goose', 'config.yaml'),
          format: 'yaml',
          adapter: 'goose-yaml',
        },
      ]

    case 'kimi':
      return [
        {
          harnessId: 'kimi',
          scope: 'global',
          filePath: path.join(homePath, '.kimi', 'config.toml'),
          format: 'toml',
          adapter: 'kimi-toml',
        },
        {
          harnessId: 'kimi',
          scope: 'global',
          filePath: path.join(homePath, '.kimi', 'mcp.json'),
          format: 'jsonc',
          adapter: 'mcpServers-json',
        },
        {
          harnessId: 'kimi',
          scope: 'global',
          filePath: path.join(homePath, '.kimi-code', 'mcp.json'),
          format: 'jsonc',
          adapter: 'mcpServers-json',
        },
      ]

    case 'qwen-code':
      return [
        {
          harnessId: 'qwen-code',
          scope: 'global',
          filePath: path.join(homePath, '.qwen', 'settings.json'),
          format: 'jsonc',
          adapter: 'mcpServers-json',
        },
      ]

    case 'kilo':
      return [
        {
          harnessId: 'kilo',
          scope: 'global',
          filePath: path.join(xdgConfig, 'kilo', 'kilo.jsonc'),
          format: 'jsonc',
          adapter: 'opencode-mcp-json',
        },
        {
          harnessId: 'kilo',
          scope: 'global',
          filePath: path.join(xdgConfig, 'kilo', 'kilo.json'),
          format: 'jsonc',
          adapter: 'opencode-mcp-json',
        },
      ]

    case 'kiro':
      return [
        {
          harnessId: 'kiro',
          scope: 'global',
          filePath: path.join(homePath, '.kiro', 'settings', 'mcp.json'),
          format: 'jsonc',
          adapter: 'mcpServers-json',
        },
      ]

    case 'crush':
      return [
        {
          harnessId: 'crush',
          scope: 'global',
          filePath: path.join(xdgConfig, 'crush', 'crush.json'),
          format: 'jsonc',
          adapter: 'crush-mcp-json',
        },
      ]

    case 'grok':
      return [
        {
          harnessId: 'grok',
          scope: 'global',
          filePath: path.join(homePath, '.grok', 'config.toml'),
          format: 'toml',
          adapter: 'codex-toml',
        },
      ]

    case 'amp':
      return [
        {
          harnessId: 'amp',
          scope: 'global',
          filePath: path.join(xdgConfig, 'amp', 'settings.json'),
          format: 'jsonc',
          adapter: 'mcpServers-json',
        },
        {
          harnessId: 'amp',
          scope: 'global',
          filePath: path.join(homePath, '.amp', 'settings.json'),
          format: 'jsonc',
          adapter: 'mcpServers-json',
        },
      ]

    case 'droid':
      return [
        {
          harnessId: 'droid',
          scope: 'global',
          filePath: path.join(homePath, '.factory', 'mcp.json'),
          format: 'jsonc',
          adapter: 'mcpServers-json',
        },
        {
          harnessId: 'droid',
          scope: 'global',
          filePath: path.join(homePath, '.factory', 'settings.json'),
          format: 'jsonc',
          adapter: 'mcpServers-json',
        },
      ]

    case 'cline':
      return [
        {
          harnessId: 'cline',
          scope: 'global',
          filePath: path.join(homePath, '.cline', 'mcp_settings.json'),
          format: 'jsonc',
          adapter: 'mcpServers-json',
        },
        {
          harnessId: 'cline',
          scope: 'global',
          filePath: path.join(
            appSupport,
            'Code',
            'User',
            'globalStorage',
            'saoudrizwan.claude-dev',
            'settings',
            'mcp_settings.json'
          ),
          format: 'jsonc',
          adapter: 'mcpServers-json',
        },
      ]

    case 'continue':
      return [
        {
          harnessId: 'continue',
          scope: 'global',
          filePath: path.join(homePath, '.continue', 'config.yaml'),
          format: 'yaml',
          adapter: 'continue-yaml',
        },
        {
          harnessId: 'continue',
          scope: 'global',
          filePath: path.join(homePath, '.continue', 'config.json'),
          format: 'jsonc',
          adapter: 'mcpServers-json',
        },
      ]

    case 'pi':
      return [
        {
          harnessId: 'pi',
          scope: 'global',
          filePath: path.join(homePath, '.pi', 'agent', 'mcp.json'),
          format: 'jsonc',
          adapter: 'mcpServers-json',
        },
        {
          harnessId: 'pi',
          scope: 'global',
          filePath: path.join(homePath, '.pi', 'mcp.json'),
          format: 'jsonc',
          adapter: 'mcpServers-json',
        },
      ]

    case 'zcode':
      return [
        {
          harnessId: 'zcode',
          scope: 'global',
          filePath: path.join(homePath, '.zcode', 'cli', 'config.json'),
          format: 'jsonc',
          adapter: 'zcode-json',
        },
      ]

    case 'aug':
      return [
        {
          harnessId: 'aug',
          scope: 'global',
          filePath: path.join(homePath, '.augment', 'settings.json'),
          format: 'jsonc',
          adapter: 'mcpServers-json',
        },
      ]

    case 'trae':
      return [
        {
          harnessId: 'trae',
          scope: 'global',
          filePath: path.join(homePath, '.trae', 'mcp.json'),
          format: 'jsonc',
          adapter: 'mcpServers-json',
        },
      ]

    case 'qoder':
      return [
        {
          harnessId: 'qoder',
          scope: 'global',
          filePath: path.join(homePath, '.qoder', 'mcp.json'),
          format: 'jsonc',
          adapter: 'mcpServers-json',
        },
      ]

    case 'qoder-cn':
      return [
        {
          harnessId: 'qoder-cn',
          scope: 'global',
          filePath: path.join(homePath, '.qoder-cn', 'mcp.json'),
          format: 'jsonc',
          adapter: 'mcpServers-json',
        },
      ]

    default:
      return [
        {
          harnessId: agentId,
          scope: 'global',
          filePath: path.join(homePath, `.${agentId}`, 'mcp.json'),
          format: 'jsonc',
          adapter: 'mcpServers-json',
        },
      ]
  }
}

export type ExtractUnifiedMcpServersOptions = Omit<SyncUnifiedMcpRegistryOptions, 'registryPath'>

/** What the agents' config files define now, merged across files; no registry is read or written. */
export type ExtractedUnifiedMcpServers = Omit<UnifiedMcpRegistry, 'version' | 'updatedAt'>

/**
 * Extracts MCP server definitions from the agents' config files and merges them
 * (one entry per server, with provenance), without reading or writing a registry.
 */
export async function extractUnifiedMcpServers(
  options: ExtractUnifiedMcpServersOptions
): Promise<ExtractedUnifiedMcpServers> {
  const now = new Date().toISOString()
  const { agentIds, servers, diagnostics } = await readAgentMcpServers(options, now)
  return { scannedAgentIds: agentIds, diagnostics, servers: mergeExtractedMcpServers({}, servers, now) }
}

/**
 * Extracts MCP server definitions from all active/added agent harnesses and merges
 * them non-destructively (additive union + provenance tracking) into Noop's unified
 * MCP registry (`~/.noop/mcp/registry.v1.json`).
 */
export async function syncUnifiedMcpRegistry(
  options: SyncUnifiedMcpRegistryOptions
): Promise<UnifiedMcpRegistry> {
  const registryPath = path.resolve(options.registryPath)
  const now = new Date().toISOString()
  const { agentIds, servers, diagnostics } = await readAgentMcpServers(options, now)

  // Load existing registry so previously collected MCP registrations survive
  // (additive collection union, with live updates for matching entries)
  const existingRegistry = await readUnifiedMcpRegistry(registryPath)
  const registry: UnifiedMcpRegistry = {
    version: 1,
    updatedAt: now,
    scannedAgentIds: agentIds,
    diagnostics,
    servers: mergeExtractedMcpServers(existingRegistry?.servers ?? {}, servers, now),
  }

  await writePrivateAtomicJson(registryPath, registry)
  return registry
}

async function readAgentMcpServers(options: ExtractUnifiedMcpServersOptions, now: string) {
  const homePath = path.resolve(options.homePath ?? os.homedir())
  const platform = options.platform ?? process.platform
  const env = options.env ?? process.env
  const agentIds = uniqueHarnessIds(options.agentIds)
  const candidates = collectMcpConfigCandidates({ ...options, homePath, platform, env, agentIds })
  return { agentIds, ...(await extractMcpServers(candidates, now)) }
}

/** Merges freshly extracted servers into `base` (copied, not changed); returns the entries sorted by id. */
function mergeExtractedMcpServers(
  base: Record<string, UnifiedMcpServerEntry>,
  extractedList: Awaited<ReturnType<typeof extractMcpServers>>['servers'],
  now: string
): Record<string, UnifiedMcpServerEntry> {
  const mergedServers: Record<string, UnifiedMcpServerEntry> = {}
  for (const [id, entry] of Object.entries(base)) {
    mergedServers[id] = structuredClone(entry)
  }

  for (const extracted of extractedList) {
    const fingerprint = computeTransportFingerprint(extracted.transport)
    const normalizedBaseId = sanitizeServerId(extracted.name)

    // Find matching entry:
    // 1. Exact ID match with identical fingerprint -> merge sources & enrich fields
    // 2. Any entry with identical fingerprint & same logical name -> merge
    // 3. Same ID but DIFFERENT fingerprint (e.g. two harnesses define `docs` pointing to different endpoints)
    //    -> if the existing entry came from the SAME configPath + rawServerKey, update it in place!
    //       Otherwise, disambiguate as `<name>--<harnessId>` so neither harness's MCP definition is lost.
    let targetId: string | null = null
    const direct = mergedServers[normalizedBaseId]

    if (!direct) {
      targetId = normalizedBaseId
    } else if (direct.fingerprint === fingerprint) {
      targetId = normalizedBaseId
    } else if (
      direct.sources.length === 1 &&
      direct.sources[0]!.configPath === extracted.provenance.configPath &&
      direct.sources[0]!.rawServerKey === extracted.provenance.rawServerKey
    ) {
      // User edited that single source config in place -> update canonical entry
      targetId = normalizedBaseId
    } else {
      // Check if an existing disambiguated entry already matches this fingerprint or source
      const matchingAlt = Object.values(mergedServers).find(
        (entry) =>
          entry.name === extracted.name &&
          (entry.fingerprint === fingerprint ||
            entry.sources.some(
              (s) =>
                s.configPath === extracted.provenance.configPath &&
                s.rawServerKey === extracted.provenance.rawServerKey
            ))
      )
      if (matchingAlt) {
        targetId = matchingAlt.id
      } else {
        const harnessSlug = sanitizeServerId(extracted.provenance.harnessId)
        let candidateId = `${normalizedBaseId}--${harnessSlug}`
        let suffix = 2
        while (
          mergedServers[candidateId] &&
          mergedServers[candidateId]!.fingerprint !== fingerprint
        ) {
          candidateId = `${normalizedBaseId}--${harnessSlug}-${suffix}`
          suffix += 1
        }
        targetId = candidateId
      }
    }

    const existing = mergedServers[targetId]
    if (!existing) {
      mergedServers[targetId] = {
        id: targetId,
        name: extracted.name,
        enabled: extracted.enabled,
        fingerprint,
        transport: extracted.transport,
        ...(extracted.startupTimeoutMs !== undefined
          ? { startupTimeoutMs: extracted.startupTimeoutMs }
          : {}),
        ...(extracted.toolTimeoutMs !== undefined
          ? { toolTimeoutMs: extracted.toolTimeoutMs }
          : {}),
        ...(extracted.enabledTools?.length
          ? { enabledTools: extracted.enabledTools }
          : {}),
        ...(extracted.disabledTools?.length
          ? { disabledTools: extracted.disabledTools }
          : {}),
        firstSeenAt: now,
        updatedAt: now,
        sources: [extracted.provenance],
      }
      continue
    }

    existing.fingerprint = fingerprint
    existing.transport = mergeTransportSpecs(
      existing.transport,
      extracted.transport
    )
    existing.enabled = existing.enabled || extracted.enabled
    if (extracted.startupTimeoutMs !== undefined) {
      existing.startupTimeoutMs = Math.max(
        existing.startupTimeoutMs ?? 0,
        extracted.startupTimeoutMs
      )
    }
    if (extracted.toolTimeoutMs !== undefined) {
      existing.toolTimeoutMs = Math.max(
        existing.toolTimeoutMs ?? 0,
        extracted.toolTimeoutMs
      )
    }
    if (extracted.enabledTools?.length) {
      existing.enabledTools = mergeStringLists(
        existing.enabledTools,
        extracted.enabledTools
      )
    }
    if (extracted.disabledTools?.length) {
      existing.disabledTools = mergeStringLists(
        existing.disabledTools,
        extracted.disabledTools
      )
    }
    existing.updatedAt = now

    const existingSourceIdx = existing.sources.findIndex(
      (s) =>
        s.harnessId === extracted.provenance.harnessId &&
        s.configPath === extracted.provenance.configPath &&
        s.rawServerKey === extracted.provenance.rawServerKey &&
        s.projectScopePath === extracted.provenance.projectScopePath
    )
    if (existingSourceIdx >= 0) {
      existing.sources[existingSourceIdx] = extracted.provenance
    } else {
      existing.sources.push(extracted.provenance)
    }
  }

  return Object.fromEntries(
    Object.entries(mergedServers).sort(([a], [b]) => a.localeCompare(b))
  )
}

function uniqueHarnessIds(agentIds: readonly AgentHarnessId[]): AgentHarnessId[] {
  return [...new Set(agentIds.filter((id) => isAgentHarnessId(id)))]
}

type McpConfigCandidateOptions = Pick<
  SyncUnifiedMcpRegistryOptions,
  'extraCodexHomes' | 'extraClaudeConfigDirs' | 'workspaceRoots' | 'includeClaudeDesktop'
> & {
  agentIds: readonly AgentHarnessId[]
  homePath: string
  platform: NodeJS.Platform
  env: NodeJS.ProcessEnv
}

/** Every MCP config file the harnesses read: global, account-lane and project scope. */
function collectMcpConfigCandidates(options: McpConfigCandidateOptions): ConfigCandidateSpec[] {
  const { homePath, platform, env } = options
  const uniqueAgentIds = options.agentIds
  const agentSet = new Set<AgentHarnessId>(uniqueAgentIds)
  const candidates: ConfigCandidateSpec[] = []
  const seenCandidatePaths = new Set<string>()
  const addCandidate = (spec: ConfigCandidateSpec) => {
    const normalized = path.resolve(spec.filePath)
    const key = `${spec.harnessId}::${normalized}`
    if (seenCandidatePaths.has(key)) return
    seenCandidatePaths.add(key)
    candidates.push({ ...spec, filePath: normalized })
  }

  for (const agentId of uniqueAgentIds) {
    for (const spec of getHarnessMcpConfigCandidates({
      agentId,
      homePath,
      platform,
      env,
    })) {
      addCandidate(spec)
    }
  }

  // Claude Desktop global MCP config if `claude` is active
  if (options.includeClaudeDesktop !== false && agentSet.has('claude')) {
    const claudeDesktopPath =
      platform === 'darwin'
        ? path.join(
            homePath,
            'Library',
            'Application Support',
            'Claude',
            'claude_desktop_config.json'
          )
        : platform === 'win32'
          ? path.join(
              env.APPDATA?.trim() || path.join(homePath, 'AppData', 'Roaming'),
              'Claude',
              'claude_desktop_config.json'
            )
          : path.join(
              env.XDG_CONFIG_HOME?.trim() || path.join(homePath, '.config'),
              'Claude',
              'claude_desktop_config.json'
            )
    addCandidate({
      harnessId: 'claude-desktop',
      scope: 'global',
      filePath: claudeDesktopPath,
      format: 'jsonc',
      adapter: 'mcpServers-json',
    })
  }

  // Extra Codex account lane homes
  for (const codexHome of options.extraCodexHomes ?? []) {
    if (!codexHome.trim()) continue
    addCandidate({
      harnessId: 'codex',
      scope: 'account-lane',
      filePath: path.join(codexHome, 'config.toml'),
      format: 'toml',
      adapter: 'codex-toml',
    })
  }

  // Extra Claude account config dirs
  for (const claudeDir of options.extraClaudeConfigDirs ?? []) {
    if (!claudeDir.trim()) continue
    addCandidate({
      harnessId: 'claude',
      scope: 'account-lane',
      filePath: path.join(claudeDir, '.claude.json'),
      format: 'jsonc',
      adapter: 'claude-json',
    })
    addCandidate({
      harnessId: 'claude',
      scope: 'account-lane',
      filePath: path.join(claudeDir, 'settings.json'),
      format: 'jsonc',
      adapter: 'mcpServers-json',
    })
  }

  // Project-scoped MCP configurations in attached workspaces
  for (const wsRoot of options.workspaceRoots ?? []) {
    if (!wsRoot.trim()) continue
    if (agentSet.has('claude')) {
      addCandidate({
        harnessId: 'claude',
        scope: 'project',
        filePath: path.join(wsRoot, '.mcp.json'),
        format: 'jsonc',
        adapter: 'mcpServers-json',
      })
    }
    if (agentSet.has('codex')) {
      addCandidate({
        harnessId: 'codex',
        scope: 'project',
        filePath: path.join(wsRoot, '.codex', 'config.toml'),
        format: 'toml',
        adapter: 'codex-toml',
      })
    }
    if (agentSet.has('opencode')) {
      addCandidate({
        harnessId: 'opencode',
        scope: 'project',
        filePath: path.join(wsRoot, 'opencode.jsonc'),
        format: 'jsonc',
        adapter: 'opencode-mcp-json',
      })
      addCandidate({
        harnessId: 'opencode',
        scope: 'project',
        filePath: path.join(wsRoot, 'opencode.json'),
        format: 'jsonc',
        adapter: 'opencode-mcp-json',
      })
      addCandidate({
        harnessId: 'opencode',
        scope: 'project',
        filePath: path.join(wsRoot, '.opencode', 'opencode.jsonc'),
        format: 'jsonc',
        adapter: 'opencode-mcp-json',
      })
    }
    if (agentSet.has('cursor')) {
      addCandidate({
        harnessId: 'cursor',
        scope: 'project',
        filePath: path.join(wsRoot, '.cursor', 'mcp.json'),
        format: 'jsonc',
        adapter: 'mcpServers-json',
      })
    }
    if (agentSet.has('gemini')) {
      addCandidate({
        harnessId: 'gemini',
        scope: 'project',
        filePath: path.join(wsRoot, '.gemini', 'settings.json'),
        format: 'jsonc',
        adapter: 'mcpServers-json',
      })
    }
    if (agentSet.has('copilot')) {
      addCandidate({
        harnessId: 'copilot',
        scope: 'project',
        filePath: path.join(wsRoot, '.vscode', 'mcp.json'),
        format: 'jsonc',
        adapter: 'vscode-servers-json',
      })
    }
  }

  return candidates
}

/** The MCP servers the candidate files define (a missing file is skipped). */
async function extractMcpServers(candidates: readonly ConfigCandidateSpec[], now: string) {
  const diagnostics: UnifiedMcpExtractionDiagnostics = {
    scannedFiles: 0,
    parsedFiles: 0,
    extractedDefinitions: 0,
    warnings: [],
  }

  const extractedList: RawExtractedServer[] = []

  for (const candidate of candidates) {
    let rawText: string
    try {
      rawText = await readFile(candidate.filePath, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue
      diagnostics.warnings.push({
        harnessId: candidate.harnessId,
        configPath: candidate.filePath,
        message: error instanceof Error ? error.message : String(error),
      })
      continue
    }

    diagnostics.scannedFiles += 1
    let parsedDoc: unknown
    try {
      parsedDoc =
        candidate.format === 'toml'
          ? parseToml(rawText)
          : candidate.format === 'yaml'
            ? parseSimpleYaml(rawText)
            : parseJsonc(rawText)
      diagnostics.parsedFiles += 1
    } catch (error) {
      diagnostics.warnings.push({
        harnessId: candidate.harnessId,
        configPath: candidate.filePath,
        message: `Failed to parse ${candidate.format.toUpperCase()}: ${error instanceof Error ? error.message : String(error)}`,
      })
      continue
    }

    if (!isPlainObject(parsedDoc)) continue

    const extractedFromFile = extractServersFromParsedDocument(
      parsedDoc,
      candidate,
      now
    )
    diagnostics.extractedDefinitions += extractedFromFile.length
    extractedList.push(...extractedFromFile)
  }

  return { servers: extractedList, diagnostics }
}

/**
 * The MCP server names an agent's own config defines for a session: its
 * user-level files, the account lane's config dir, and the project files
 * under `workspaceRoot`. Noop leaves a server of such a name to the agent.
 */
export async function readHarnessMcpServerNames(input: {
  agentId: AgentHarnessId
  workspaceRoot: string
  /** The account lane's config dir (CODEX_HOME, CLAUDE_CONFIG_DIR). */
  agentHome?: string
  homePath?: string
  platform?: NodeJS.Platform
  env?: NodeJS.ProcessEnv
}): Promise<Set<string>> {
  const candidates = collectMcpConfigCandidates({
    agentIds: [input.agentId],
    homePath: path.resolve(input.homePath ?? os.homedir()),
    platform: input.platform ?? process.platform,
    env: input.env ?? process.env,
    workspaceRoots: [input.workspaceRoot],
    ...(input.agentHome && input.agentId === 'codex' ? { extraCodexHomes: [input.agentHome] } : {}),
    ...(input.agentHome && input.agentId === 'claude' ? { extraClaudeConfigDirs: [input.agentHome] } : {}),
    includeClaudeDesktop: false,
  })
  const { servers } = await extractMcpServers(candidates, new Date().toISOString())
  return new Set(servers.map((server) => server.name))
}

export async function readUnifiedMcpRegistry(
  registryPath: string
): Promise<UnifiedMcpRegistry | null> {
  try {
    const parsed = JSON.parse(await readFile(registryPath, 'utf8')) as unknown
    if (
      isPlainObject(parsed) &&
      parsed.version === 1 &&
      isPlainObject(parsed.servers)
    ) {
      return parsed as unknown as UnifiedMcpRegistry
    }
    return null
  } catch {
    return null
  }
}

/**
 * Converts the internal `UnifiedMcpRegistry` into a redacted, UI-safe status object
 * suitable for Electron renderer IPC display.
 */
export function toPublicUnifiedMcpStatus(
  registryPath: string,
  registry: UnifiedMcpRegistry | null
): PublicUnifiedMcpStatus {
  if (!registry) {
    return {
      registryPath,
      updatedAt: null,
      totalServers: 0,
      scannedFiles: 0,
      warningsCount: 0,
      servers: [],
    }
  }

  const entries = Object.values(registry.servers)
  const servers: PublicUnifiedMcpServerSummary[] = entries.map((entry) => {
    const harnesses = [
      ...new Set(entry.sources.map((source) => source.harnessId)),
    ]
    if (entry.transport.type === 'stdio') {
      const cmdPreview = [entry.transport.command, ...entry.transport.args]
        .join(' ')
        .trim()
      return {
        id: entry.id,
        name: entry.name,
        enabled: entry.enabled,
        transportType: 'stdio',
        endpointSummary: cmdPreview,
        command: entry.transport.command,
        args: entry.transport.args,
        envKeys: Object.entries(entry.transport.env).map(([key, val]) =>
          val.kind === 'envRef'
            ? { key, kind: 'envRef', envVar: val.envVar }
            : { key, kind: 'literal' }
        ),
        headerKeys: [],
        harnesses,
        sources: entry.sources,
      }
    }

    return {
      id: entry.id,
      name: entry.name,
      enabled: entry.enabled,
      transportType: entry.transport.type,
      endpointSummary: entry.transport.url,
      url: entry.transport.url,
      envKeys: [],
      headerKeys: Object.entries(entry.transport.headers).map(([key, val]) =>
        val.kind === 'envRef'
          ? { key, kind: 'envRef', envVar: val.envVar }
          : { key, kind: 'literal' }
      ),
      ...(entry.transport.bearerTokenEnvVar
        ? { bearerTokenEnvVar: entry.transport.bearerTokenEnvVar }
        : {}),
      ...(entry.transport.oauth
        ? { oauthMode: entry.transport.oauth.mode }
        : {}),
      harnesses,
      sources: entry.sources,
    }
  })

  return {
    registryPath,
    updatedAt: registry.updatedAt,
    totalServers: servers.length,
    scannedFiles: registry.diagnostics.scannedFiles,
    warningsCount: registry.diagnostics.warnings.length,
    servers,
  }
}

// ============================================================================
// Per-Harness Extraction Adapters
// ============================================================================

function extractServersFromParsedDocument(
  doc: Record<string, unknown>,
  spec: ConfigCandidateSpec,
  extractedAt: string
): RawExtractedServer[] {
  switch (spec.adapter) {
    case 'claude-json':
      return extractClaudeJson(doc, spec, extractedAt)
    case 'mcpServers-json':
      return extractStandardMcpServersMap(
        isPlainObject(doc.mcpServers) ? doc.mcpServers : null,
        spec,
        extractedAt
      )
    case 'vscode-servers-json': {
      const serversMap = isPlainObject(doc.servers)
        ? doc.servers
        : isPlainObject(doc.mcpServers)
          ? doc.mcpServers
          : null
      return extractStandardMcpServersMap(serversMap, spec, extractedAt)
    }
    case 'opencode-mcp-json':
      return extractOpenCodeMcpMap(
        isPlainObject(doc.mcp) ? doc.mcp : null,
        spec,
        extractedAt
      )
    case 'crush-mcp-json':
      return extractStandardMcpServersMap(
        isPlainObject(doc.mcp) ? doc.mcp : null,
        spec,
        extractedAt
      )
    case 'zcode-json': {
      const mcpBlock = isPlainObject(doc.mcp) ? doc.mcp : null
      const servers =
        mcpBlock && isPlainObject(mcpBlock.servers)
          ? mcpBlock.servers
          : isPlainObject(doc.mcpServers)
            ? doc.mcpServers
            : null
      return extractStandardMcpServersMap(servers, spec, extractedAt)
    }
    case 'codex-toml':
      return extractCodexToml(doc, spec, extractedAt)
    case 'kimi-toml':
      return extractKimiToml(doc, spec, extractedAt)
    case 'hermes-yaml':
      return extractHermesYaml(doc, spec, extractedAt)
    case 'goose-yaml':
      return extractGooseYaml(doc, spec, extractedAt)
    case 'continue-yaml':
      return extractContinueYaml(doc, spec, extractedAt)
  }
}

function extractClaudeJson(
  doc: Record<string, unknown>,
  spec: ConfigCandidateSpec,
  extractedAt: string
): RawExtractedServer[] {
  const results: RawExtractedServer[] = []
  // 1. User-scoped global `mcpServers` in `~/.claude.json`
  if (isPlainObject(doc.mcpServers)) {
    results.push(
      ...extractStandardMcpServersMap(doc.mcpServers, spec, extractedAt)
    )
  }
  // 2. Local per-project `projects[projectPath].mcpServers` inside `~/.claude.json`
  if (isPlainObject(doc.projects)) {
    for (const [projectPath, projectEntry] of Object.entries(doc.projects)) {
      if (!isPlainObject(projectEntry)) continue
      if (!isPlainObject(projectEntry.mcpServers)) continue
      const disabledSet = new Set(
        readStringArray(projectEntry.disabledMcpjsonServers) ?? []
      )
      const subResults = extractStandardMcpServersMap(
        projectEntry.mcpServers,
        { ...spec, scope: 'project' },
        extractedAt,
        projectPath
      )
      for (const item of subResults) {
        if (disabledSet.has(item.name)) {
          item.enabled = false
          item.provenance.enabledInSource = false
        }
        results.push(item)
      }
    }
  }
  return results
}

function extractStandardMcpServersMap(
  serversMap: Record<string, unknown> | null,
  spec: ConfigCandidateSpec,
  extractedAt: string,
  projectScopePath?: string
): RawExtractedServer[] {
  if (!serversMap) return []
  const out: RawExtractedServer[] = []

  for (const [rawKey, rawVal] of Object.entries(serversMap)) {
    if (!rawKey.trim() || rawKey === 'workspace') continue
    if (!isPlainObject(rawVal)) continue

    const enabled =
      rawVal.disabled === true
        ? false
        : rawVal.disable === true
          ? false
          : typeof rawVal.enabled === 'boolean'
            ? rawVal.enabled
            : true

    const typeTag =
      typeof rawVal.type === 'string' ? rawVal.type.trim().toLowerCase() : ''

    // Remote URL variants (`url`, `httpUrl`, `serverUrl`)
    const urlCandidate =
      readNonEmptyString(rawVal.url) ??
      readNonEmptyString(rawVal.httpUrl) ??
      readNonEmptyString(rawVal.serverUrl)

    const commandCandidate = readNonEmptyString(rawVal.command)
    const commandArrayCandidate = Array.isArray(rawVal.command)
      ? readStringArray(rawVal.command)
      : null

    let transport: UnifiedMcpTransportSpec | null = null

    if (
      urlCandidate &&
      !commandCandidate &&
      !commandArrayCandidate?.length
    ) {
      const remoteType: 'http' | 'sse' =
        typeTag === 'sse' ||
        (rawVal.url !== undefined &&
          rawVal.httpUrl === undefined &&
          (spec.harnessId === 'gemini' || spec.harnessId === 'qwen-code') &&
          typeTag !== 'http' &&
          typeTag !== 'streamable-http')
          ? 'sse'
          : 'http'

      const headers = parseStringRecordToCanonical(rawVal.headers)
      let oauth: UnifiedMcpOAuthSpec | undefined
      if (rawVal.oauth === false) {
        oauth = { mode: 'disabled' }
      } else if (isPlainObject(rawVal.oauth)) {
        oauth = {
          mode: 'oauth',
          ...(typeof rawVal.oauth.clientId === 'string'
            ? { clientId: parseEnvOrLiteralValue(rawVal.oauth.clientId) }
            : {}),
          ...(typeof rawVal.oauth.clientSecret === 'string'
            ? {
                clientSecret: parseEnvOrLiteralValue(
                  rawVal.oauth.clientSecret
                ),
              }
            : {}),
          ...(Array.isArray(rawVal.oauth.scopes)
            ? { scopes: readStringArray(rawVal.oauth.scopes) }
            : typeof rawVal.oauth.scope === 'string'
              ? { scopes: rawVal.oauth.scope.split(/\s+/).filter(Boolean) }
              : {}),
          ...(typeof rawVal.authServerMetadataUrl === 'string'
            ? { authServerMetadataUrl: rawVal.authServerMetadataUrl }
            : {}),
        }
      }

      transport = {
        type: remoteType,
        url: urlCandidate,
        headers,
        ...(oauth ? { oauth } : {}),
      }
    } else if (commandCandidate) {
      const args = readStringArray(rawVal.args) ?? []
      const envMap = parseStringRecordToCanonical(
        isPlainObject(rawVal.env) ? rawVal.env : rawVal.environment
      )
      const cwd = readNonEmptyString(rawVal.cwd)
      transport = {
        type: 'stdio',
        command: commandCandidate,
        args,
        ...(cwd ? { cwd } : {}),
        env: envMap,
      }
    } else if (commandArrayCandidate && commandArrayCandidate.length > 0) {
      const [cmd, ...args] = commandArrayCandidate
      const envMap = parseStringRecordToCanonical(
        isPlainObject(rawVal.environment) ? rawVal.environment : rawVal.env
      )
      const cwd = readNonEmptyString(rawVal.cwd)
      transport = {
        type: 'stdio',
        command: cmd!,
        args,
        ...(cwd ? { cwd } : {}),
        env: envMap,
      }
    }

    if (!transport) continue

    const timeoutNum =
      typeof rawVal.timeout === 'number' && Number.isFinite(rawVal.timeout)
        ? rawVal.timeout > 1000
          ? rawVal.timeout
          : rawVal.timeout * 1000
        : undefined

    const enabledTools =
      readStringArray(rawVal.enabledTools) ??
      readStringArray(rawVal.includeTools) ??
      readStringArray(rawVal.alwaysAllow)
    const disabledTools =
      readStringArray(rawVal.disabledTools) ??
      readStringArray(rawVal.excludeTools)

    out.push({
      name: rawKey.trim(),
      enabled,
      transport,
      ...(timeoutNum !== undefined ? { toolTimeoutMs: timeoutNum } : {}),
      ...(enabledTools?.length ? { enabledTools } : {}),
      ...(disabledTools?.length ? { disabledTools } : {}),
      provenance: {
        harnessId: spec.harnessId,
        scope: spec.scope,
        configPath: spec.filePath,
        rawServerKey: rawKey,
        ...(projectScopePath ? { projectScopePath } : {}),
        enabledInSource: enabled,
        extractedAt,
      },
    })
  }

  return out
}

function extractOpenCodeMcpMap(
  mcpMap: Record<string, unknown> | null,
  spec: ConfigCandidateSpec,
  extractedAt: string
): RawExtractedServer[] {
  if (!mcpMap) return []
  const out: RawExtractedServer[] = []

  for (const [rawKey, rawVal] of Object.entries(mcpMap)) {
    if (!rawKey.trim() || !isPlainObject(rawVal)) continue
    const enabled =
      typeof rawVal.enabled === 'boolean' ? rawVal.enabled : true
    const entryType =
      typeof rawVal.type === 'string' ? rawVal.type.trim().toLowerCase() : ''

    let transport: UnifiedMcpTransportSpec | null = null
    if (entryType === 'remote' || (!entryType && typeof rawVal.url === 'string')) {
      const url = readNonEmptyString(rawVal.url)
      if (!url) continue
      const headers = parseStringRecordToCanonical(rawVal.headers)
      let oauth: UnifiedMcpOAuthSpec | undefined
      if (rawVal.oauth === false) {
        oauth = { mode: 'disabled' }
      } else if (isPlainObject(rawVal.oauth)) {
        oauth = {
          mode: 'oauth',
          ...(typeof rawVal.oauth.clientId === 'string'
            ? { clientId: parseEnvOrLiteralValue(rawVal.oauth.clientId) }
            : {}),
          ...(typeof rawVal.oauth.clientSecret === 'string'
            ? {
                clientSecret: parseEnvOrLiteralValue(
                  rawVal.oauth.clientSecret
                ),
              }
            : {}),
          ...(typeof rawVal.oauth.scope === 'string'
            ? { scopes: rawVal.oauth.scope.split(/\s+/).filter(Boolean) }
            : {}),
        }
      }
      transport = {
        type: 'http',
        url,
        headers,
        ...(oauth ? { oauth } : {}),
      }
    } else {
      const cmdArray = Array.isArray(rawVal.command)
        ? readStringArray(rawVal.command)
        : typeof rawVal.command === 'string'
          ? [
              rawVal.command.trim(),
              ...(readStringArray(rawVal.args) ?? []),
            ].filter(Boolean)
          : null
      if (!cmdArray || cmdArray.length === 0) continue
      const [command, ...args] = cmdArray
      const envMap = parseStringRecordToCanonical(
        isPlainObject(rawVal.environment) ? rawVal.environment : rawVal.env
      )
      const cwd = readNonEmptyString(rawVal.cwd)
      transport = {
        type: 'stdio',
        command: command!,
        args,
        ...(cwd ? { cwd } : {}),
        env: envMap,
      }
    }

    const timeoutMs =
      typeof rawVal.timeout === 'number' && Number.isFinite(rawVal.timeout)
        ? rawVal.timeout
        : undefined

    out.push({
      name: rawKey.trim(),
      enabled,
      transport,
      ...(timeoutMs !== undefined ? { toolTimeoutMs: timeoutMs } : {}),
      provenance: {
        harnessId: spec.harnessId,
        scope: spec.scope,
        configPath: spec.filePath,
        rawServerKey: rawKey,
        enabledInSource: enabled,
        extractedAt,
      },
    })
  }

  return out
}

function extractCodexToml(
  doc: Record<string, unknown>,
  spec: ConfigCandidateSpec,
  extractedAt: string
): RawExtractedServer[] {
  const serversTable = isPlainObject(doc.mcp_servers)
    ? doc.mcp_servers
    : isPlainObject(doc.mcpServers)
      ? doc.mcpServers
      : null
  if (!serversTable) return []

  const out: RawExtractedServer[] = []

  for (const [rawKey, rawVal] of Object.entries(serversTable)) {
    if (!rawKey.trim() || !isPlainObject(rawVal)) continue
    const enabled =
      typeof rawVal.enabled === 'boolean' ? rawVal.enabled : true

    const url = readNonEmptyString(rawVal.url)
    const command = readNonEmptyString(rawVal.command)

    let transport: UnifiedMcpTransportSpec | null = null

    if (url && !command) {
      const headers = parseStringRecordToCanonical(rawVal.http_headers)
      if (isPlainObject(rawVal.env_http_headers)) {
        for (const [headerName, envVarName] of Object.entries(
          rawVal.env_http_headers
        )) {
          if (typeof envVarName === 'string' && envVarName.trim()) {
            headers[headerName] = {
              kind: 'envRef',
              envVar: envVarName.trim(),
            }
          }
        }
      }
      const bearerTokenEnvVar = readNonEmptyString(rawVal.bearer_token_env_var)
      const authMode = readNonEmptyString(rawVal.auth)
      const scopes = readStringArray(rawVal.scopes)
      const oauthResource = readNonEmptyString(rawVal.oauth_resource)
      const oauth: UnifiedMcpOAuthSpec | undefined =
        authMode === 'oauth' ||
        authMode === 'chatgpt' ||
        Boolean(scopes?.length) ||
        Boolean(oauthResource)
          ? {
              mode: 'oauth',
              ...(authMode === 'oauth' || authMode === 'chatgpt'
                ? { providerHint: authMode }
                : {}),
              ...(scopes?.length ? { scopes } : {}),
              ...(oauthResource ? { oauthResource } : {}),
            }
          : undefined

      transport = {
        type: 'http',
        url,
        headers,
        ...(bearerTokenEnvVar ? { bearerTokenEnvVar } : {}),
        ...(oauth ? { oauth } : {}),
      }
    } else if (command) {
      const args = readStringArray(rawVal.args) ?? []
      const envMap = parseStringRecordToCanonical(rawVal.env)
      // Codex `env_vars = ["LOCAL_TOKEN"]` forwards named host environment variables
      if (Array.isArray(rawVal.env_vars)) {
        for (const entry of rawVal.env_vars) {
          if (typeof entry === 'string' && entry.trim()) {
            const varName = entry.trim()
            envMap[varName] ??= { kind: 'envRef', envVar: varName }
          } else if (
            isPlainObject(entry) &&
            typeof entry.name === 'string' &&
            entry.name.trim()
          ) {
            const varName = entry.name.trim()
            envMap[varName] ??= { kind: 'envRef', envVar: varName }
          }
        }
      }
      const cwd = readNonEmptyString(rawVal.cwd)
      transport = {
        type: 'stdio',
        command,
        args,
        ...(cwd ? { cwd } : {}),
        env: envMap,
      }
    }

    if (!transport) continue

    const startupTimeoutMs =
      typeof rawVal.startup_timeout_ms === 'number' &&
      Number.isFinite(rawVal.startup_timeout_ms)
        ? rawVal.startup_timeout_ms
        : typeof rawVal.startup_timeout_sec === 'number' &&
            Number.isFinite(rawVal.startup_timeout_sec)
          ? rawVal.startup_timeout_sec * 1000
          : undefined

    const toolTimeoutMs =
      typeof rawVal.tool_timeout_sec === 'number' &&
      Number.isFinite(rawVal.tool_timeout_sec)
        ? rawVal.tool_timeout_sec * 1000
        : undefined

    const enabledTools = readStringArray(rawVal.enabled_tools)
    const disabledTools = readStringArray(rawVal.disabled_tools)

    out.push({
      name: rawKey.trim(),
      enabled,
      transport,
      ...(startupTimeoutMs !== undefined ? { startupTimeoutMs } : {}),
      ...(toolTimeoutMs !== undefined ? { toolTimeoutMs } : {}),
      ...(enabledTools?.length ? { enabledTools } : {}),
      ...(disabledTools?.length ? { disabledTools } : {}),
      provenance: {
        harnessId: spec.harnessId,
        scope: spec.scope,
        configPath: spec.filePath,
        rawServerKey: rawKey,
        enabledInSource: enabled,
        extractedAt,
      },
    })
  }

  return out
}

function extractKimiToml(
  doc: Record<string, unknown>,
  spec: ConfigCandidateSpec,
  extractedAt: string
): RawExtractedServer[] {
  const servers = isPlainObject(doc.mcp_servers) ? doc.mcp_servers : null
  if (!servers) return []
  // Kimi TOML supports both OpenCode-like (`command = ["npx", ...]`, `environment`) and Codex-like shapes
  const openCodeExtracted = extractOpenCodeMcpMap(servers, spec, extractedAt)
  if (openCodeExtracted.length > 0) return openCodeExtracted
  return extractCodexToml(doc, spec, extractedAt)
}

function extractHermesYaml(
  doc: Record<string, unknown>,
  spec: ConfigCandidateSpec,
  extractedAt: string
): RawExtractedServer[] {
  const mcpServers = isPlainObject(doc.mcp_servers)
    ? doc.mcp_servers
    : isPlainObject(doc.mcpServers)
      ? doc.mcpServers
      : null
  return extractStandardMcpServersMap(mcpServers, spec, extractedAt)
}

function extractGooseYaml(
  doc: Record<string, unknown>,
  spec: ConfigCandidateSpec,
  extractedAt: string
): RawExtractedServer[] {
  const extensions = isPlainObject(doc.extensions) ? doc.extensions : null
  if (!extensions) return []
  const out: RawExtractedServer[] = []

  for (const [extKey, rawExt] of Object.entries(extensions)) {
    if (!isPlainObject(rawExt)) continue
    const extType =
      typeof rawExt.type === 'string' ? rawExt.type.trim().toLowerCase() : ''
    // Skip Goose built-in non-MCP extensions (`builtin`)
    if (extType === 'builtin') continue

    const enabled =
      typeof rawExt.enabled === 'boolean' ? rawExt.enabled : true
    const name = readNonEmptyString(rawExt.name) ?? extKey
    const uri = readNonEmptyString(rawExt.uri) ?? readNonEmptyString(rawExt.url)
    const cmd =
      readNonEmptyString(rawExt.cmd) ?? readNonEmptyString(rawExt.command)

    let transport: UnifiedMcpTransportSpec | null = null
    if (uri && (extType === 'sse' || extType === 'streamable_http' || extType === 'http' || !cmd)) {
      transport = {
        type: extType === 'sse' ? 'sse' : 'http',
        url: uri,
        headers: parseStringRecordToCanonical(rawExt.headers),
      }
    } else if (cmd) {
      const args = readStringArray(rawExt.args) ?? []
      const envs = parseStringRecordToCanonical(
        isPlainObject(rawExt.envs) ? rawExt.envs : rawExt.env
      )
      if (Array.isArray(rawExt.env_keys)) {
        for (const k of rawExt.env_keys) {
          if (typeof k === 'string' && k.trim()) {
            envs[k.trim()] ??= { kind: 'envRef', envVar: k.trim() }
          }
        }
      }
      transport = {
        type: 'stdio',
        command: cmd,
        args,
        env: envs,
      }
    }

    if (!transport) continue
    out.push({
      name,
      enabled,
      transport,
      provenance: {
        harnessId: spec.harnessId,
        scope: spec.scope,
        configPath: spec.filePath,
        rawServerKey: extKey,
        enabledInSource: enabled,
        extractedAt,
      },
    })
  }
  return out
}

function extractContinueYaml(
  doc: Record<string, unknown>,
  spec: ConfigCandidateSpec,
  extractedAt: string
): RawExtractedServer[] {
  if (isPlainObject(doc.mcpServers)) {
    return extractStandardMcpServersMap(doc.mcpServers, spec, extractedAt)
  }
  if (!Array.isArray(doc.mcpServers)) return []
  const synthesizedMap: Record<string, unknown> = {}
  for (const item of doc.mcpServers) {
    if (!isPlainObject(item)) continue
    const name = readNonEmptyString(item.name)
    if (!name) continue
    synthesizedMap[name] = item
  }
  return extractStandardMcpServersMap(synthesizedMap, spec, extractedAt)
}

// ============================================================================
// Normalization, Fingerprinting & Env Interpolation Helpers
// ============================================================================

/**
 * Recognizes cross-harness environment variable reference syntaxes:
 * - Claude Code: `${VAR}` or `${VAR:-default}`
 * - Cursor / VS Code: `${env:VAR}`
 * - OpenCode / Kilo: `{env:VAR}`
 */
export function parseEnvOrLiteralValue(raw: string): CanonicalSecretOrEnvValue {
  const trimmed = raw.trim()

  // `${env:VAR}`
  const cursorEnvMatch = /^\$\{env:([A-Za-z_][A-Za-z0-9_]*)\}$/.exec(trimmed)
  if (cursorEnvMatch?.[1]) {
    return { kind: 'envRef', envVar: cursorEnvMatch[1] }
  }

  // `{env:VAR}`
  const openCodeEnvMatch = /^\{env:([A-Za-z_][A-Za-z0-9_]*)\}$/.exec(trimmed)
  if (openCodeEnvMatch?.[1]) {
    return { kind: 'envRef', envVar: openCodeEnvMatch[1] }
  }

  // `${VAR}` or `${VAR:-default}`
  const claudeEnvMatch =
    /^\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}$/.exec(trimmed)
  if (claudeEnvMatch?.[1]) {
    return {
      kind: 'envRef',
      envVar: claudeEnvMatch[1],
      ...(claudeEnvMatch[2] !== undefined
        ? { defaultValue: claudeEnvMatch[2] }
        : {}),
    }
  }

  // `Bearer {env:TOKEN}` or `Bearer ${TOKEN}` -> keep as envRef if header is Authorization
  const bearerOpenCode = /^Bearer\s+\{env:([A-Za-z_][A-Za-z0-9_]*)\}$/i.exec(
    trimmed
  )
  if (bearerOpenCode?.[1]) {
    return { kind: 'envRef', envVar: bearerOpenCode[1] }
  }
  const bearerClaude =
    /^Bearer\s+\$\{(?:env:)?([A-Za-z_][A-Za-z0-9_]*)\}$/i.exec(trimmed)
  if (bearerClaude?.[1]) {
    return { kind: 'envRef', envVar: bearerClaude[1] }
  }

  return { kind: 'literal', value: raw }
}

function parseStringRecordToCanonical(
  raw: unknown
): Record<string, CanonicalSecretOrEnvValue> {
  if (!isPlainObject(raw)) return {}
  const out: Record<string, CanonicalSecretOrEnvValue> = {}
  for (const [key, val] of Object.entries(raw)) {
    if (!key.trim()) continue
    if (typeof val === 'string') {
      out[key] = parseEnvOrLiteralValue(val)
    } else if (typeof val === 'number' || typeof val === 'boolean') {
      out[key] = { kind: 'literal', value: String(val) }
    }
  }
  return out
}

function computeTransportFingerprint(transport: UnifiedMcpTransportSpec): string {
  const payload =
    transport.type === 'stdio'
      ? {
          type: 'stdio',
          command: transport.command.trim(),
          args: transport.args.map((a) => a.trim()),
          cwd: transport.cwd?.trim() || null,
        }
      : {
          type: transport.type,
          url: normalizeUrlForFingerprint(transport.url),
        }
  return createHash('sha256')
    .update(JSON.stringify(payload))
    .digest('hex')
    .slice(0, 16)
}

function normalizeUrlForFingerprint(rawUrl: string): string {
  const trimmed = rawUrl.trim()
  return trimmed.endsWith('/') ? trimmed.slice(0, -1) : trimmed
}

function mergeTransportSpecs(
  existing: UnifiedMcpTransportSpec,
  incoming: UnifiedMcpTransportSpec
): UnifiedMcpTransportSpec {
  if (existing.type === 'stdio' && incoming.type === 'stdio') {
    const mergedEnv: Record<string, CanonicalSecretOrEnvValue> = {
      ...existing.env,
    }
    for (const [key, val] of Object.entries(incoming.env)) {
      const current = mergedEnv[key]
      // Prefer envRef over hardcoded literal when merging across harnesses, or fill missing keys
      if (!current || (current.kind === 'literal' && val.kind === 'envRef')) {
        mergedEnv[key] = val
      }
    }
    return {
      type: 'stdio',
      command: incoming.command,
      args: incoming.args,
      ...(incoming.cwd ?? existing.cwd
        ? { cwd: incoming.cwd ?? existing.cwd }
        : {}),
      env: mergedEnv,
    }
  }

  if (existing.type !== 'stdio' && incoming.type !== 'stdio') {
    const mergedHeaders: Record<string, CanonicalSecretOrEnvValue> = {
      ...existing.headers,
    }
    for (const [key, val] of Object.entries(incoming.headers)) {
      const current = mergedHeaders[key]
      if (!current || (current.kind === 'literal' && val.kind === 'envRef')) {
        mergedHeaders[key] = val
      }
    }
    const bearerTokenEnvVar =
      incoming.bearerTokenEnvVar ?? existing.bearerTokenEnvVar
    const oauth = incoming.oauth ?? existing.oauth
    return {
      type: incoming.type,
      url: incoming.url,
      headers: mergedHeaders,
      ...(bearerTokenEnvVar ? { bearerTokenEnvVar } : {}),
      ...(oauth ? { oauth } : {}),
    }
  }

  return incoming
}

function sanitizeServerId(raw: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
  return cleaned || 'mcp-server'
}

function readNonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function readStringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined
  const items = value
    .filter((item): item is string => typeof item === 'string')
    .map((item) => item.trim())
    .filter(Boolean)
  return items
}

function mergeStringLists(
  left: string[] | undefined,
  right: string[] | undefined
): string[] {
  return [...new Set([...(left ?? []), ...(right ?? [])])]
}

async function writePrivateAtomicJson(
  filePath: string,
  data: unknown
): Promise<void> {
  const dir = path.dirname(filePath)
  await mkdir(dir, { recursive: true, mode: 0o700 })
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`
  await writeFile(tmpPath, `${JSON.stringify(data, null, 2)}\n`, {
    encoding: 'utf8',
    mode: 0o600,
  })
  await chmod(tmpPath, 0o600).catch(() => undefined)
  await rename(tmpPath, filePath)
}
