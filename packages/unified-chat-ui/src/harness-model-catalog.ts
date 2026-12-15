import type {
  HarnessModel,
  HarnessModelCapabilities,
  HarnessModelCatalogEntry,
} from '@noop-build/agent-runtime-contracts'
import type { HarnessModelChoice } from './catalog'

/**
 * Renderer-side view of Desktop's cross-harness model catalog
 * (`window.noopDesktop.models`). This module is the one place that maps
 * catalog models (canonical `${harness}/${provider}/${model}` ids) to the
 * refs the composer already stores and sends: the harness-native model id
 * (`modelsByAgent[harness]`), or a thread `modelRef` such as
 * `claude/anthropic/<model>` / `codex/<lane>/openai/<model>`.
 */

/** Harnesses whose picker stays on their own per-account lists (Codex model/list, Claude accounts). */
const ACCOUNT_LISTED_HARNESSES: ReadonlySet<string> = new Set(['codex', 'claude'])

export function parseCanonicalModelId(
  id: string
): { harness: string; provider: string; model: string } | null {
  const first = id.indexOf('/')
  const second = first < 0 ? -1 : id.indexOf('/', first + 1)
  if (first <= 0 || second <= first + 1 || second === id.length - 1) return null
  return {
    harness: id.slice(0, first),
    provider: id.slice(first + 1, second),
    model: id.slice(second + 1),
  }
}

/** The ref the composer stores for a canonical id: the harness-native model id. */
export function modelRefFromCanonicalId(
  id: string
): { harness: string; model: string } | null {
  const parsed = parseCanonicalModelId(id)
  return parsed ? { harness: parsed.harness, model: parsed.model } : null
}

/**
 * The value the composer stores and sends for a catalog model. A harness's own
 * default row (`model: 'default'` under `provider === harness`: OpenCode's
 * "OpenCode default", the universal-cli 'Default') maps to the empty ref, which
 * the send path already treats as "send no model, let the CLI use its own
 * default". Same rule as Desktop's `harnessModelToDesktopAgentCliModel`.
 */
export function composerRefForCatalogModel(
  model: Pick<HarnessModel, 'harness' | 'provider' | 'model'>
): string {
  return model.model === 'default' && model.provider === model.harness ? '' : model.model
}

function readyEntries(
  entries: readonly HarnessModelCatalogEntry[]
): HarnessModelCatalogEntry[] {
  return entries.filter((entry) => entry.status === 'ready' && entry.models.length > 0)
}

/**
 * Per-harness picker rows from the catalog, keyed like the existing
 * `agentModels` (row id = native model id, the value the driver expects).
 * Codex and Claude keep their per-account lists and are left out. When a
 * harness has several entries (per-account lists), the account-less entry
 * wins, else the first ready one.
 */
export function catalogAgentModels(
  entries: readonly HarnessModelCatalogEntry[]
): Record<string, HarnessModelChoice[]> {
  const byHarness = new Map<string, HarnessModelCatalogEntry>()
  for (const entry of readyEntries(entries)) {
    if (ACCOUNT_LISTED_HARNESSES.has(entry.harness)) continue
    const current = byHarness.get(entry.harness)
    if (!current || (current.accountRef && !entry.accountRef)) {
      byHarness.set(entry.harness, entry)
    }
  }
  const lists: Record<string, HarnessModelChoice[]> = {}
  for (const [harness, entry] of byHarness) {
    const seen = new Set<string>()
    const rows: HarnessModelChoice[] = []
    for (const model of entry.models) {
      const ref = composerRefForCatalogModel(model)
      if (seen.has(ref)) continue
      seen.add(ref)
      rows.push({
        id: ref,
        displayName: model.displayName,
        isDefault: model.isDefault === true,
      })
    }
    lists[harness] = rows
  }
  return lists
}

/** Catalog lists win per harness; harnesses the catalog has nothing for keep the snapshot list. */
export function mergeAgentModels(
  snapshot: Partial<Record<string, readonly HarnessModelChoice[]>>,
  catalog: Partial<Record<string, readonly HarnessModelChoice[]>>
): Partial<Record<string, readonly HarnessModelChoice[]>> {
  const merged: Partial<Record<string, readonly HarnessModelChoice[]>> = { ...snapshot }
  for (const [harness, rows] of Object.entries(catalog)) {
    if (rows && rows.length > 0) merged[harness] = rows
  }
  return merged
}

export type HarnessModelIndex = ReadonlyMap<string, HarnessModel>

function indexKey(harness: string, model: string): string {
  return `${harness}\u0000${model}`
}

export function buildHarnessModelIndex(
  entries: readonly HarnessModelCatalogEntry[]
): HarnessModelIndex {
  const index = new Map<string, HarnessModel>()
  for (const entry of readyEntries(entries)) {
    for (const model of entry.models) {
      for (const ref of new Set([model.model, composerRefForCatalogModel(model)])) {
        const key = indexKey(model.harness, ref)
        if (!index.has(key)) index.set(key, model)
      }
    }
  }
  return index
}

/**
 * The catalog model behind a stored ref: a native id (`sub2api/gpt-6-luna`),
 * a canonical id, or a thread modelRef (`claude/anthropic/claude-sonnet-5-5`,
 * `codex/noop/openai/gpt-6-luna`). Leading path segments are dropped one at a
 * time until a native id of the harness matches.
 */
export function findCatalogModel(
  index: HarnessModelIndex,
  harness: string,
  ref: string | null | undefined
): HarnessModel | null {
  if (ref === null || ref === undefined) return null
  let candidate = ref
  for (;;) {
    const hit = index.get(indexKey(harness, candidate))
    if (hit) return hit
    const slash = candidate.indexOf('/')
    if (slash < 0) return null
    candidate = candidate.slice(slash + 1)
  }
}

/** Canonical catalog id for a stored ref, or null when the catalog does not list it. */
export function canonicalIdForModelRef(
  index: HarnessModelIndex,
  harness: string,
  ref: string | null | undefined
): string | null {
  return findCatalogModel(index, harness, ref)?.id ?? null
}

/** Compact token count for badges: `400K`, `1M`, `1.5M`, `8K`. */
export function formatModelTokenCount(tokens: number): string {
  const safe = Math.max(0, Math.round(tokens))
  if (safe >= 1_000_000) {
    const millions = Math.round(safe / 100_000) / 10
    return `${Number.isInteger(millions) ? millions : millions.toFixed(1)}M`
  }
  if (safe >= 1_000) return `${Math.round(safe / 1_000)}K`
  return String(safe)
}

export type ModelCapabilityBadge = {
  key: 'reasoning' | 'images' | 'tools' | 'context'
  label: string
  title: string
}

export function modelCapabilityBadges(
  capabilities: HarnessModelCapabilities | undefined
): ModelCapabilityBadge[] {
  if (!capabilities) return []
  const badges: ModelCapabilityBadge[] = []
  if (capabilities.reasoning) {
    const efforts = capabilities.reasoningEfforts?.length
      ? `: ${capabilities.reasoningEfforts.join(', ')}`
      : ''
    badges.push({ key: 'reasoning', label: 'Reasoning', title: `Reasoning${efforts}` })
  }
  if (capabilities.images) {
    badges.push({ key: 'images', label: 'Vision', title: 'Accepts images' })
  }
  if (capabilities.tools) {
    badges.push({ key: 'tools', label: 'Tools', title: 'Tool calling' })
  }
  if (capabilities.contextWindow && capabilities.contextWindow > 0) {
    const maxOutput =
      capabilities.maxOutput && capabilities.maxOutput > 0
        ? ` · max output ${formatModelTokenCount(capabilities.maxOutput)} tokens`
        : ''
    badges.push({
      key: 'context',
      label: formatModelTokenCount(capabilities.contextWindow),
      title: `Context window ${formatModelTokenCount(capabilities.contextWindow)} tokens${maxOutput}`,
    })
  }
  return badges
}

export type ModelChoiceGroup<T> = { label: string | null; choices: T[] }

/**
 * Groups picker rows by provider, in first-seen order, only when the harness
 * lists more than one provider; otherwise one unlabelled group.
 */
export function groupModelChoicesByProvider<T extends { group?: string }>(
  choices: readonly T[]
): ModelChoiceGroup<T>[] {
  const groups = new Map<string, T[]>()
  for (const choice of choices) {
    const key = choice.group ?? ''
    const list = groups.get(key)
    if (list) list.push(choice)
    else groups.set(key, [choice])
  }
  const labelled = [...groups.keys()].filter(Boolean)
  if (labelled.length <= 1) return [{ label: null, choices: [...choices] }]
  return [...groups.entries()].map(([label, list]) => ({
    label: label || 'Other',
    choices: list,
  }))
}

export type CatalogComposerModelChoice = {
  id: string
  label: string
  isDefault: boolean
  group?: string
  capabilities?: HarnessModelCapabilities
}

/**
 * Composer picker rows for the active harness: the existing choice ids (the
 * refs the driver expects) enriched from the catalog with the provider group
 * and capabilities. Rows the catalog does not list stay plain.
 */
export function toComposerModelChoices(
  harness: string,
  choices: readonly HarnessModelChoice[],
  index: HarnessModelIndex
): CatalogComposerModelChoice[] {
  return choices.map((choice) => {
    const model = findCatalogModel(index, harness, choice.id)
    return {
      id: choice.id,
      label: choice.displayName,
      isDefault: choice.isDefault,
      ...(model ? { group: model.provider, capabilities: model.capabilities } : {}),
    }
  })
}
