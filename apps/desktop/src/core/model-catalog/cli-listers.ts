import { readFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type {
  HarnessModel,
  HarnessModelCapabilities,
  HarnessModelSource,
  ModelLister,
  ModelListContext,
} from '@noop-build/agent-runtime-contracts' with { 'resolution-mode': 'import' }
import { userOpenCodePaths } from '@noop-build/unified-agent-runtime/harness-environment'
import {
  AGENT_CLI_MODEL_READERS,
  CLI_MODEL_LIST_AGENT_IDS,
  compactCapabilities,
  type AgentCliModelsReader,
  type CliModelListAgentId,
  type DesktopAgentCliModel,
} from '../agent-cli-models'
import { canonicalModelId } from './ids'

/**
 * Native model id of a harness's own default: no model is passed and the CLI
 * picks its configured one (OpenCode's "OpenCode default" row, the universal fallback).
 */
export const HARNESS_DEFAULT_MODEL = 'default'

/** The binary, env and cwd a harness's driver runs with; what its lister must run the CLI with too. */
export type CliModelListerLane = {
  binaryPath: string
  env: NodeJS.ProcessEnv
  cwd?: string
}

export type CliModelListersDeps = {
  /**
   * The lane the driver uses for this harness (per Copilot account when
   * `ctx.accountRef` is set). Null when the CLI is not installed.
   */
  resolveLane(
    harness: CliModelListAgentId,
    ctx: ModelListContext
  ): Promise<CliModelListerLane | null>
  /** Env whose overrides pick config locations (PI_CODING_AGENT_DIR, OPENCODE_CONFIG, HERMES_HOME, COPILOT_HOME...). Default process.env. */
  env?: () => NodeJS.ProcessEnv
  homeDir?: string
  /** Test seam; defaults to AGENT_CLI_MODEL_READERS. */
  readers?: Partial<Record<CliModelListAgentId, AgentCliModelsReader>>
}

const LABELS: Record<CliModelListAgentId, string> = {
  opencode: 'OpenCode',
  grok: 'Grok',
  cursor: 'Cursor Agent',
  pi: 'Pi',
  copilot: 'GitHub Copilot',
  hermes: 'Hermes',
}

/**
 * The six harnesses whose model list comes from the CLI itself (list command,
 * Pi RPC, or an unprompted ACP session/new), as catalog listers. Copilot is
 * per account: register it with the account refs; it reads `ctx.accountRef`.
 */
export function createCliModelListers(deps: CliModelListersDeps): ModelLister[] {
  const homeDir = () => deps.homeDir ?? os.homedir()
  const envFor = (ctx: ModelListContext): NodeJS.ProcessEnv =>
    (ctx.env as NodeJS.ProcessEnv | undefined) ?? deps.env?.() ?? process.env
  return CLI_MODEL_LIST_AGENT_IDS.map((harness): ModelLister => ({
    harness,
    async list(ctx) {
      const lane = await deps.resolveLane(harness, ctx)
      if (!lane) throw new Error(`${LABELS[harness]} is not installed.`)
      ctx.signal?.throwIfAborted()
      const reader = deps.readers?.[harness] ?? AGENT_CLI_MODEL_READERS[harness]
      const rows = await reader({
        binaryPath: lane.binaryPath,
        env: lane.env,
        ...(lane.cwd ? { cwd: lane.cwd } : {}),
      })
      if (rows.length === 0) throw new Error(`${LABELS[harness]} reported no available models.`)
      const extras =
        harness === 'grok' ? await readGrokModelDetails(path.join(homeDir(), '.grok')) : undefined
      return rows.map((row) =>
        desktopAgentCliModelToHarnessModel(harness, row, {
          ...(ctx.accountRef ? { accountRef: ctx.accountRef } : {}),
          ...(extras ? { details: extras } : {}),
        })
      )
    },
    watchPaths: (ctx) => cliModelWatchPaths(harness, envFor(ctx), homeDir(), ctx.projectPath),
  }))
}

/**
 * Config files whose change changes a harness's list. Only files the user
 * edits: caches and token files the CLIs rewrite on every run (Grok
 * `models_cache.json`, `auth.json` refreshes, the OpenCode DB) would make
 * each refresh trigger the next.
 */
export function cliModelWatchPaths(
  harness: CliModelListAgentId,
  env: NodeJS.ProcessEnv,
  homeDir: string,
  projectPath?: string
): string[] {
  switch (harness) {
    case 'pi': {
      const dir = env.PI_CODING_AGENT_DIR?.trim() || path.join(homeDir, '.pi', 'agent')
      return [path.join(dir, 'models.json'), path.join(dir, 'settings.json')]
    }
    case 'opencode': {
      const configHome = env.XDG_CONFIG_HOME?.trim() || path.join(homeDir, '.config')
      const paths = [
        ...userOpenCodePaths({ ...env, XDG_CONFIG_HOME: configHome }).configs,
        ...(projectPath
          ? [
              path.join(projectPath, 'opencode.json'),
              path.join(projectPath, 'opencode.jsonc'),
              path.join(projectPath, '.opencode', 'opencode.json'),
              path.join(projectPath, '.opencode', 'opencode.jsonc'),
            ]
          : []),
      ]
      const custom = env.OPENCODE_CONFIG?.trim()
      return custom ? [...paths, custom] : paths
    }
    case 'grok':
      return [path.join(homeDir, '.grok', 'config.toml')]
    case 'cursor':
      return [path.join(homeDir, '.cursor', 'cli-config.json')]
    case 'hermes': {
      const home = env.HERMES_HOME?.trim() || path.join(homeDir, '.hermes')
      return [path.join(home, 'config.yaml'), path.join(home, '.env')]
    }
    case 'copilot': {
      const home = env.COPILOT_HOME?.trim() || path.join(homeDir, '.copilot')
      return [
        path.join(home, 'config.json'),
        path.join(home, 'settings.json'),
        env.COPILOT_PROVIDERS_CONFIG?.trim() || path.join(home, 'providers.json'),
      ]
    }
  }
}

/** What Grok's own files say about a model, keyed by its native id. */
export type GrokModelDetail = {
  displayName?: string
  provider?: string
  capabilities?: HarnessModelCapabilities
}

/**
 * Grok's `models_cache.json` (built-in models: name, context window, reasoning
 * efforts) and the `[model.<id>]` tables of `config.toml` (user models such as
 * a Sub2api gateway: name, context_window). Never copies key fields.
 */
export async function readGrokModelDetails(grokHome: string): Promise<Map<string, GrokModelDetail>> {
  const details = new Map<string, GrokModelDetail>()
  const cache = await readFile(path.join(grokHome, 'models_cache.json'), 'utf8')
    .then((text) => record(JSON.parse(text)))
    .catch(() => ({}) as Record<string, unknown>)
  for (const [id, raw] of Object.entries(record(cache.models))) {
    const info = record(record(raw).info)
    const efforts = Array.isArray(info.reasoning_efforts)
      ? info.reasoning_efforts.flatMap((effort) => {
          const value = record(effort).value
          return typeof value === 'string' && value ? [value] : []
        })
      : []
    const capabilities = compactCapabilities({
      reasoning: typeof info.supports_reasoning_effort === 'boolean' ? info.supports_reasoning_effort : undefined,
      reasoningEfforts: efforts.length > 0 ? efforts : undefined,
      contextWindow: positive(info.context_window),
      maxOutput: positive(info.max_completion_tokens),
    })
    details.set(id, {
      ...(typeof info.name === 'string' && info.name.trim() ? { displayName: info.name.trim() } : {}),
      ...(typeof info.model_family === 'string' && info.model_family ? { provider: info.model_family } : {}),
      ...(capabilities ? { capabilities } : {}),
    })
  }
  const toml = await readFile(path.join(grokHome, 'config.toml'), 'utf8').catch(() => '')
  for (const table of parseGrokModelTables(toml)) {
    const capabilities = compactCapabilities({ contextWindow: positive(table.context_window) })
    details.set(table.id, {
      ...details.get(table.id),
      ...(typeof table.name === 'string' && table.name.trim() ? { displayName: table.name.trim() } : {}),
      provider: 'custom',
      ...(capabilities ? { capabilities } : {}),
    })
  }
  return details
}

/** `[model.<id>]` tables with their plain string/number values (just enough TOML for these tables). */
export function parseGrokModelTables(toml: string): Array<{ id: string } & Record<string, unknown>> {
  const tables: Array<{ id: string } & Record<string, unknown>> = []
  let current: ({ id: string } & Record<string, unknown>) | null = null
  for (const rawLine of toml.split('\n')) {
    const line = rawLine.trim()
    const header = /^\[([^\]]+)\]$/.exec(line)
    if (header) {
      const match = /^model\.(?:"([^"]+)"|([A-Za-z0-9_.-]+))$/.exec(header[1]!.trim())
      current = match ? { id: (match[1] ?? match[2])! } : null
      if (current) tables.push(current)
      continue
    }
    if (!current || line.startsWith('[')) continue
    const pair = /^([A-Za-z0-9_-]+)\s*=\s*(?:"((?:[^"\\]|\\.)*)"|(-?\d+(?:\.\d+)?))\s*(?:#.*)?$/.exec(line)
    if (!pair) continue
    current[pair[1]!] = pair[2] !== undefined ? pair[2] : Number(pair[3])
  }
  return tables
}

/**
 * One CLI list row as a catalog model. Native ids stay exactly as the CLI
 * takes them; `provider` is where the harness says the model comes from:
 * OpenCode/Pi `provider/id` → its first segment, Hermes `provider:id` → its
 * prefix, Grok from its files (`custom` for config.toml models, else `xai`),
 * Cursor `cursor`, Copilot `github-copilot`. An empty id (OpenCode default)
 * becomes HARNESS_DEFAULT_MODEL under the harness itself.
 */
export function desktopAgentCliModelToHarnessModel(
  harness: CliModelListAgentId,
  row: DesktopAgentCliModel,
  options: {
    accountRef?: string
    source?: HarnessModelSource
    details?: ReadonlyMap<string, GrokModelDetail>
  } = {}
): HarnessModel {
  const native = row.id || HARNESS_DEFAULT_MODEL
  const detail = options.details?.get(row.id)
  const provider = row.id ? providerSlug(cliModelProvider(harness, row.id, detail)) : harness
  const capabilities = { ...detail?.capabilities, ...row.capabilities }
  const displayName =
    detail?.displayName && (row.displayName === row.id || !row.displayName)
      ? detail.displayName
      : row.displayName || native
  return {
    id: canonicalModelId(harness, provider, native),
    harness,
    provider,
    model: native,
    displayName,
    capabilities,
    source: options.source ?? 'cli',
    ...(row.isDefault ? { isDefault: true } : {}),
    ...(options.accountRef ? { accountRef: options.accountRef } : {}),
  }
}

/** The reverse, for callers still on the DesktopAgentCliModel shape. */
export function harnessModelToDesktopAgentCliModel(model: HarnessModel): DesktopAgentCliModel {
  const harnessDefault = model.model === HARNESS_DEFAULT_MODEL && model.provider === model.harness
  return {
    id: harnessDefault ? '' : model.model,
    displayName: model.displayName,
    isDefault: Boolean(model.isDefault),
    ...(Object.keys(model.capabilities).length > 0 ? { capabilities: model.capabilities } : {}),
  }
}

function cliModelProvider(
  harness: CliModelListAgentId,
  id: string,
  detail: GrokModelDetail | undefined
): string {
  switch (harness) {
    case 'opencode':
    case 'pi':
      return id.includes('/') ? id.slice(0, id.indexOf('/')) : harness
    case 'hermes':
      return id.includes(':') ? id.slice(0, id.indexOf(':')) : harness
    case 'grok':
      return detail?.provider ?? 'xai'
    case 'cursor':
      return 'cursor'
    case 'copilot':
      return 'github-copilot'
  }
}

/** Canonical ids reserve '/' as the separator; a provider never carries one. */
function providerSlug(provider: string) {
  return provider.trim().replaceAll('/', '-') || 'unknown'
}

function positive(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined
}

function record(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}
