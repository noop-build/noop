import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { CLAUDE_CLI_DEFAULT_MODEL, isAllowedModel } from '@noop-build/unified-agent-runtime/catalog'
import { isPlainObject, parseToml } from '@noop-build/unified-agent-runtime/unifier'
import { writeFileAtomic } from './bots/fs-utils'

/**
 * Noop's own overlay on a harness's config, kept under NOOP_HOME and applied
 * when Noop starts work, never written into the harness's config files. A
 * per-turn model or effort choice wins over it, and an unset value falls
 * through to the user's own harness config.
 */
export const HARNESS_OVERRIDE_IDS = ['codex', 'claude', 'opencode'] as const
export type HarnessOverrideId = (typeof HARNESS_OVERRIDE_IDS)[number]
export type HarnessOverride = { model?: string; effort?: string }
export type HarnessOverrides = Partial<Record<HarnessOverrideId, HarnessOverride>>

/**
 * The reasoning efforts each harness takes as a launch default: Codex's
 * `model_reasoning_effort` (app-server `ReasoningEffort`), Claude's SDK
 * `effort`. OpenCode has none.
 */
export const HARNESS_EFFORTS = {
  codex: ['none', 'minimal', 'low', 'medium', 'high', 'xhigh'],
  claude: ['low', 'medium', 'high', 'xhigh', 'max'],
  opencode: [],
} as const satisfies Record<HarnessOverrideId, readonly string[]>
export type ClaudeEffort = (typeof HARNESS_EFFORTS.claude)[number]

export function isHarnessEffort(harness: HarnessOverrideId, value: unknown): value is string {
  return typeof value === 'string' && (HARNESS_EFFORTS[harness] as readonly string[]).includes(value)
}

export function isHarnessOverrideId(value: unknown): value is HarnessOverrideId {
  return HARNESS_OVERRIDE_IDS.includes(value as HarnessOverrideId)
}

export class HarnessOverridesStore {
  readonly #filePath: string
  #overrides: HarnessOverrides = {}

  constructor(filePath: string) {
    this.#filePath = filePath
  }

  async initialize() {
    let source: string
    try {
      source = await readFile(this.#filePath, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return this.#overrides
      throw error
    }
    const parsed = JSON.parse(source) as Record<string, { model?: unknown; effort?: unknown } | undefined>
    for (const harness of HARNESS_OVERRIDE_IDS) {
      const entry: HarnessOverride = {}
      const model = parsed[harness]?.model
      if (typeof model === 'string' && model.trim()) entry.model = model.trim()
      const effort = parsed[harness]?.effort
      if (isHarnessEffort(harness, effort)) entry.effort = effort
      if (Object.keys(entry).length > 0) this.#overrides[harness] = entry
    }
    return this.#overrides
  }

  status(): HarnessOverrides {
    return this.#overrides
  }

  /** Sets the harness's default model; null clears it (the harness's own config applies). */
  async setModel(harness: HarnessOverrideId, model: string | null) {
    return await this.#setField(harness, 'model', model?.trim() || null)
  }

  /** Sets the harness's default reasoning effort; null clears it (the harness's own config applies). */
  async setEffort(harness: HarnessOverrideId, effort: string | null) {
    if (effort !== null && !isHarnessEffort(harness, effort)) {
      throw new Error(`Unsupported ${harness} reasoning effort: ${effort}`)
    }
    return await this.#setField(harness, 'effort', effort)
  }

  async #setField(harness: HarnessOverrideId, field: keyof HarnessOverride, value: string | null) {
    const entry: HarnessOverride = { ...this.#overrides[harness] }
    if (value) entry[field] = value
    else delete entry[field]
    const next: HarnessOverrides = { ...this.#overrides }
    if (Object.keys(entry).length > 0) next[harness] = entry
    else delete next[harness]
    await writeFileAtomic(this.#filePath, `${JSON.stringify(next, null, 2)}\n`)
    this.#overrides = next
    return next
  }
}

/** Codex `-c` values for the overlay's launch defaults: `model_reasoning_effort` when an effort is set. */
export function overlayCodexConfigOverrides(overrides: HarnessOverrides): string[] {
  const effort = overrides.codex?.effort
  return effort ? [`model_reasoning_effort=${JSON.stringify(effort)}`] : []
}

/**
 * The thread modelRef for a harness's overlay model, in the form the App
 * Server takes (`codex/openai/<model>`, `claude/anthropic/<model>`, else the
 * native id). Null when unset, not allowlisted, or Claude's own `default` row.
 */
export function overlayModelRef(overrides: HarnessOverrides, agentId: string): string | null {
  if (!isHarnessOverrideId(agentId)) return null
  const model = overrides[agentId]?.model
  if (!model || !isAllowedModel(model)) return null
  if (agentId === 'codex') return `codex/openai/${model}`
  if (agentId === 'claude') return model === CLAUDE_CLI_DEFAULT_MODEL ? null : `claude/anthropic/${model}`
  return model
}

/**
 * The `model_reasoning_effort` a Codex `config.toml` sets: the active
 * `profile`'s value, else the top-level one. Null when unset or unreadable.
 */
export function codexConfigReasoningEffort(source: string): string | null {
  let config: Record<string, unknown>
  try {
    config = parseToml(source)
  } catch {
    return null
  }
  const profiles = isPlainObject(config.profiles) ? config.profiles : {}
  const profile = typeof config.profile === 'string' ? profiles[config.profile] : undefined
  const effort = (isPlainObject(profile) ? profile.model_reasoning_effort : undefined) ?? config.model_reasoning_effort
  return typeof effort === 'string' && effort.trim() ? effort.trim() : null
}

/** Reads, never writes, the user's Codex effort from `<codexHome>/config.toml`. */
export async function readCodexConfigReasoningEffort(codexHome: string): Promise<string | null> {
  const source = await readFile(path.join(codexHome, 'config.toml'), 'utf8').catch(() => null)
  return source === null ? null : codexConfigReasoningEffort(source)
}
