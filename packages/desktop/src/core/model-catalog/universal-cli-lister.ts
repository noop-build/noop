import type { HarnessModel, ModelLister } from '@noop-build/agent-runtime-contracts' with { 'resolution-mode': 'import' }
import { AGENT_HARNESS_IDS } from '@noop-build/unified-agent-runtime/catalog'
import { CLI_MODEL_LIST_AGENT_IDS } from '../agent-cli-models'
import { HARNESS_DEFAULT_MODEL } from './cli-listers'
import { canonicalModelId } from './ids'

/** Harnesses listed elsewhere: their own CLI lister, or Codex/Claude account listers. */
const HARNESSES_WITH_OWN_LISTER: ReadonlySet<string> = new Set<string>([
  ...CLI_MODEL_LIST_AGENT_IDS,
  'codex',
  'claude',
])

/** The one row a harness without a model list gets: its own default, nothing passed to the CLI. */
export function universalDefaultModel(harness: string): HarnessModel {
  return {
    id: canonicalModelId(harness, harness, HARNESS_DEFAULT_MODEL),
    harness,
    provider: harness,
    model: HARNESS_DEFAULT_MODEL,
    displayName: 'Default',
    capabilities: {},
    source: 'static',
    isDefault: true,
  }
}

/**
 * Lister for a universal-cli harness (aider, goose, gemini, amp, droid, ...).
 * None of them has a list command that is safe to run unattended (no login
 * prompt, no session), so it spawns nothing and never fails.
 */
export function createUniversalCliModelLister(harness: string): ModelLister {
  const model = universalDefaultModel(harness)
  return {
    harness,
    list: async () => [model],
  }
}

/**
 * For ModelCatalogService.registerFallback: a lister for every catalog
 * harness without its own; undefined (unsupported) for unknown ids.
 */
export function universalCliFallbackLister(harness: string): ModelLister | undefined {
  if (HARNESSES_WITH_OWN_LISTER.has(harness)) return undefined
  if (!(AGENT_HARNESS_IDS as readonly string[]).includes(harness)) return undefined
  return createUniversalCliModelLister(harness)
}
