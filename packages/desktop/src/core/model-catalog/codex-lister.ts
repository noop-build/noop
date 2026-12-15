import type { HarnessModel, ModelLister } from '@noop-build/agent-runtime-contracts' with {
  'resolution-mode': 'import'
}
import type { CodexConnectedModel } from '../codex-login-controller'
import { canonicalModelId } from './ids'

export const CODEX_HARNESS = 'codex'
const CODEX_PROVIDER = 'openai'

export type CodexModelSource = {
  /** Account refs that have a model list (connected accounts). */
  accounts(): readonly string[]
  /** The account's app-server `model/list` rows as last probed. */
  models(accountRef: string): readonly CodexConnectedModel[]
  /** Why the account has no list (e.g. `reauth_required`), when it has none. */
  unavailableReason?(accountRef: string): string | null
}

/**
 * Codex models per account, projected from the account manager's app-server
 * `model/list` probe (no extra app-server is spawned). `model` is the native id
 * Codex takes; the driver strips the `codex/openai/` canonical prefix.
 */
export function createCodexModelLister(source: CodexModelSource): ModelLister {
  return {
    harness: CODEX_HARNESS,
    async list(ctx) {
      const accountRef = ctx.accountRef
      if (!accountRef) throw new Error('Codex models are listed per account.')
      const rows = source.models(accountRef)
      if (rows.length === 0) {
        const reason = source.unavailableReason?.(accountRef)
        if (reason) throw new Error(reason)
      }
      return rows.filter((row) => !row.hidden).map((row) => codexHarnessModel(row, accountRef))
    },
  }
}

export function codexHarnessModel(row: CodexConnectedModel, accountRef?: string): HarnessModel {
  const efforts = row.reasoningEfforts ?? []
  return {
    id: canonicalModelId(CODEX_HARNESS, CODEX_PROVIDER, row.model),
    harness: CODEX_HARNESS,
    provider: CODEX_PROVIDER,
    model: row.model,
    displayName: row.displayName,
    capabilities: {
      ...(row.reasoningEfforts ? { reasoning: efforts.length > 0, reasoningEfforts: efforts } : {}),
      ...(row.inputModalities ? { images: row.inputModalities.includes('image') } : {}),
    },
    source: 'api',
    ...(row.isDefault ? { isDefault: true } : {}),
    ...(accountRef ? { accountRef } : {}),
  }
}
