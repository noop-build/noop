import type { CodexAccountKind } from '@noop-build/agent-runtime-contracts' with {
  'resolution-mode': 'import'
}

export const OPENAI_API_KEY_ACCOUNT_REF = 'acct-openai-key'
export const LOCAL_CODEX_ACCOUNT_REF = 'acct-local-codex'

export function parseCodexAccountKind(value: unknown): CodexAccountKind {
  return value === 'chatgpt' || value === 'noop' || value === 'byok'
    ? value
    : 'chatgpt'
}

export function defaultAccountRefAfterAdding(
  currentDefault: string | null,
  addedAccountRef: string
) {
  return currentDefault ?? addedAccountRef
}
