export const CODEX_ACCOUNT_KINDS = ['chatgpt', 'noop', 'byok'] as const

export type CodexAccountKind = (typeof CODEX_ACCOUNT_KINDS)[number]

export const OPENAI_API_KEY_ACCOUNT_REF = 'acct-openai-key'

export function isCodexAccountKind(value: unknown): value is CodexAccountKind {
  return value === 'chatgpt' || value === 'noop' || value === 'byok'
}

export function parseCodexAccountKind(value: unknown): CodexAccountKind {
  return isCodexAccountKind(value) ? value : 'chatgpt'
}

export function defaultAccountRefAfterAdding(
  currentDefault: string | null,
  addedAccountRef: string
) {
  return currentDefault ?? addedAccountRef
}

export function isManagedCodexAccountRef(accountRef: string) {
  return accountRef === OPENAI_API_KEY_ACCOUNT_REF
}
