// No Node or DOM imports: the renderer bundles this file and `tsx --test` runs its tests.

export type MentionPartyLike = {
  name: string
  role: 'leader' | 'member'
  status: string
  lastError?: string | null
}

export type MentionQuery = {
  /** Index of the `@` in the text. */
  start: number
  /** Text typed after the `@`, up to the caret. */
  query: string
}

/**
 * The `@query` the caret is in, or null. An `@` only starts a mention at the
 * start of the text or after whitespace, so `me@example.com` never opens the list.
 * The query runs to the caret and may hold spaces, because bot names do
 * ("UI Polish-worker"); the list closes by itself once no name matches.
 */
export function findMentionQuery(text: string, caret: number): MentionQuery | null {
  const before = text.slice(0, caret)
  const match = /(^|\s)@([^@\n]*)$/.exec(before)
  if (!match) return null
  const query = match[2] ?? ''
  return { start: caret - query.length - 1, query }
}

/** Why a party cannot be mentioned, or null when it can: the leader always can; stopped and failed members cannot. */
export function mentionUnavailableReason(party: MentionPartyLike): string | null {
  if (party.role === 'leader') return null
  if (party.status === 'stopped') return 'stopped'
  if (party.status !== 'failed') return null
  const error = party.lastError?.trim().split('\n', 1)[0]
  return error ? `failed: ${error}` : 'failed'
}

/**
 * Parties whose name contains the query, minus ones already mentioned:
 * the leader first, then live members, then unavailable members (shown, not pickable).
 */
export function mentionCandidates<P extends MentionPartyLike>(
  parties: readonly P[],
  query: string,
  picked: readonly string[]
): P[] {
  const needle = query.toLowerCase()
  const rank = (party: P) => (party.role === 'leader' ? 0 : mentionUnavailableReason(party) === null ? 1 : 2)
  return parties
    .filter((party) => !picked.includes(party.name))
    .filter((party) => party.name.toLowerCase().includes(needle))
    .sort((a, b) => rank(a) - rank(b))
}

/** Removes the `@query` token from the text and adds the picked name as a mention. */
export function applyMentionPick(
  text: string,
  mention: MentionQuery,
  name: string,
  mentions: readonly string[]
): { text: string; caret: number; mentions: string[] } {
  const end = mention.start + 1 + mention.query.length
  const head = text.slice(0, mention.start)
  const tail = text.slice(end).replace(/^ /, '')
  return {
    text: head + tail,
    caret: head.length,
    mentions: mentions.includes(name) ? [...mentions] : [...mentions, name],
  }
}
