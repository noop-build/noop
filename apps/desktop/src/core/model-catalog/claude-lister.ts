import type { HarnessModel, ModelLister } from '@noop-build/agent-runtime-contracts' with {
  'resolution-mode': 'import'
}
import type { DesktopClaudeModel } from '../claude-account-manager'
import { canonicalModelId } from './ids'

export const CLAUDE_HARNESS = 'claude'
const CLAUDE_PROVIDER = 'anthropic'

export type ClaudeModelSource = {
  accounts(): readonly string[]
  /** The Claude CLI's model rows for the account, as last read. */
  models(accountRef: string): readonly DesktopClaudeModel[]
  modelsError(accountRef: string): string | null
  /** Asks the account manager to re-read lists whose cache key changed (background). */
  refresh?(accountRef: string): void
  /** The account's Claude config files (settings.json) to watch, read-only. */
  settingsPaths?(accountRef: string): readonly string[] | Promise<readonly string[]>
}

/**
 * Claude models per account, projected from the account manager's CLI read
 * (`initialize` control request; no model turn). `list` also nudges the
 * manager, which re-reads only when the account's cache key changed and then
 * reports back (main.ts invalidates the catalog on that report).
 */
export function createClaudeModelLister(source: ClaudeModelSource): ModelLister {
  return {
    harness: CLAUDE_HARNESS,
    async list(ctx) {
      const accountRef = ctx.accountRef
      if (!accountRef) throw new Error('Claude models are listed per account.')
      source.refresh?.(accountRef)
      const rows = source.models(accountRef)
      if (rows.length === 0) {
        const error = source.modelsError(accountRef)
        if (error) throw new Error(error)
      }
      const defaultValue = rows.some((row) => row.value === 'default')
        ? 'default'
        : rows[0]?.value
      return rows.map((row) => claudeHarnessModel(row, row.value === defaultValue, accountRef))
    },
    ...(source.settingsPaths
      ? {
          watchPaths: (ctx) => (ctx.accountRef ? source.settingsPaths!(ctx.accountRef) : []),
        }
      : {}),
  }
}

export function claudeHarnessModel(
  row: DesktopClaudeModel,
  isDefault: boolean,
  accountRef?: string
): HarnessModel {
  const efforts = row.supportedEffortLevels
  return {
    id: canonicalModelId(CLAUDE_HARNESS, CLAUDE_PROVIDER, row.value),
    harness: CLAUDE_HARNESS,
    provider: CLAUDE_PROVIDER,
    model: row.value,
    displayName: row.displayName,
    capabilities: {
      ...(row.supportsEffort !== undefined || efforts
        ? { reasoning: row.supportsEffort ?? (efforts?.length ?? 0) > 0 }
        : {}),
      ...(efforts ? { reasoningEfforts: efforts } : {}),
    },
    source: 'cli',
    ...(isDefault ? { isDefault: true } : {}),
    ...(accountRef ? { accountRef } : {}),
  }
}
