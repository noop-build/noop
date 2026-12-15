/**
 * Per-thread accent palette. `base` tints the thread's sidebar/avatar marker,
 * `accent` drives the composer's primary action, `bubble` fills the user
 * message bubble. Text on accent and bubble is always white.
 */
export const CHAT_ACCENTS = [
  { id: 'violet', label: 'Violet', base: '#956ff5', accent: '#8966e1', bubble: '#7d5bd1' },
  { id: 'blue', label: 'Blue', base: '#4a90f7', accent: '#3f82e8', bubble: '#3473d6' },
  { id: 'teal', label: 'Teal', base: '#4fb7a9', accent: '#3aa596', bubble: '#2f9284' },
  { id: 'green', label: 'Green', base: '#50c07c', accent: '#3fae6b', bubble: '#33995c' },
  { id: 'amber', label: 'Amber', base: '#ec9e37', accent: '#e08f26', bubble: '#cc7f1c' },
  { id: 'orange', label: 'Orange', base: '#f27c30', accent: '#e86e22', bubble: '#d6611a' },
  { id: 'coral', label: 'Coral', base: '#ef6a5b', accent: '#e0584a', bubble: '#c83d2e' },
  { id: 'pink', label: 'Pink', base: '#e868a2', accent: '#dc5a95', bubble: '#c94b84' },
  { id: 'graphite', label: 'Graphite', base: '#7a7e86', accent: '#63676e', bubble: '#52565c' },
] as const

export type ChatAccent = (typeof CHAT_ACCENTS)[number]
export type ChatAccentId = ChatAccent['id']

export function getChatAccent(id: ChatAccentId): ChatAccent {
  return CHAT_ACCENTS.find((accent) => accent.id === id) ?? CHAT_ACCENTS[0]
}

/** Stable automatic color for a thread without an explicit choice. */
export function defaultChatAccentForThread(threadId: string): ChatAccentId {
  let hash = 0
  for (let i = 0; i < threadId.length; i += 1) {
    hash = (hash * 31 + threadId.charCodeAt(i)) | 0
  }
  return CHAT_ACCENTS[Math.abs(hash) % CHAT_ACCENTS.length].id
}
