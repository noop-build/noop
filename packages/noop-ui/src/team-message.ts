// A Noop team-message batch: the turn input Noop sends into a bot team chat to
// deliver team messages (Desktop main's formatTeamBatch). Main writes the
// banner; the UI recognizes it so a delivered batch is not shown as something
// the user said. No Node or DOM imports. Desktop main keeps its own copy of the
// banner, quiet marker and batch count (packages/desktop/src/shared/team-message.ts)
// because its CommonJS build cannot import this TypeScript-source package.

/** The first line of every batch: `──── Noop team messages · N for <you> ────`. */
export function teamMessageBanner(count: number, you: string): string {
  return `──── Noop team messages · ${count} for ${you} ────`
}

const BANNER_LINE = /^──── Noop team messages · (\d+) for (.+) ────$/

/** The message count of a team-message batch (its first line is the banner), or null when `text` is not one. */
export function teamMessageBatchCount(text: string): number | null {
  const match = BANNER_LINE.exec(text.trimStart().split('\n', 1)[0] ?? '')
  return match ? Number(match[1]) : null
}

/** Extract the human-facing messages from the batch emitted by formatTeamBatch. */
export function parseTeamMessages(text: string) {
  const batch = text.trim()
  if (!batch.startsWith('──── Noop team messages · ')) return null
  const lines = batch.split('\n', 2)
  const banner = BANNER_LINE.exec(lines[0] ?? '')
  if (!banner || !lines[1]?.startsWith('Team: ')) return null

  const leader = /(?:^Team: | · )leader = (.+?) \(/.exec(lines[1])?.[1]
  const displayName = (address: string) => address === 'leader' ? leader ?? address : address
  const footer = batch.lastIndexOf('\n\nReply to one: noop-orch reply --id <message_id> --body "..."\n')
  if (footer < 0) return null
  const content = batch.slice(0, footer)
  const headers = [...content.matchAll(/^\[(\d+)\] From (.+?) · (?:to )?(.+?)(?: · mentions (.+?))? · (\w+) (msg-[\w-]+)(?: · [^\n]*)?\n/gm)]
  if (headers.length !== Number(banner[1]) || !headers.length ||
      headers.some((header, index) => Number(header[1]) !== index + 1)) return null

  return headers.map((header, index) => ({
    id: header[6]!,
    sender: header[2] === 'the user' ? 'You' : displayName(header[2]!),
    recipient: header[4] && header[4] !== 'nobody'
      ? header[4].split(', ').map(displayName).join(', ')
      : displayName(header[3] === 'you' ? banner[2]! : header[3] === 'the team channel' ? 'Team' : header[3]!),
    kind: header[5]!,
    body: content.slice(header.index! + header[0].length, headers[index + 1]?.index).trimEnd(),
  }))
}

const LIST_ITEM = /^\s*(?:[-*+]|\d+[.)])\s/

/**
 * A team message body as markdown that keeps its line breaks. Bots write
 * reports as plain lines (`Outcome: ...`, `Files changed:`, `- a.ts`), and
 * markdown would join them into one paragraph and pull a label that follows a
 * list into the last list item. Outside code fences, a line after a list
 * starts a new block and any other single line break becomes a hard break.
 */
export function teamBodyMarkdown(body: string): string {
  const lines = body.split('\n')
  const out: string[] = []
  let fenced = false
  for (const line of lines) {
    const fence = /^\s*(```|~~~)/.test(line)
    const prev = out[out.length - 1]
    if (!fenced && !fence && prev !== undefined && prev.trim() && line.trim() && !/^\s*(```|~~~)/.test(prev)) {
      const indented = /^\s/.test(line)
      if (LIST_ITEM.test(prev) || /^\s/.test(prev)) {
        // After a list item (or its indented continuation), an unindented plain line is a new block.
        if (!indented && !LIST_ITEM.test(line)) out.push('')
      } else if (!LIST_ITEM.test(line)) {
        out[out.length - 1] = `${prev}  `
      }
    }
    if (fence) fenced = !fenced
    out.push(line)
  }
  return out.join('\n')
}

/** The whole final message of a bot that has nothing to say after a team-message batch. */
export const TEAM_QUIET_MARKER = 'NO_REPLY'

/** True only when the whole message, trimmed, is exactly the quiet marker; any other text is a real reply. */
export function isQuietReply(text: string): boolean {
  return text.trim() === TEAM_QUIET_MARKER
}

type TurnItemLike = { type: string; text?: unknown; content?: unknown }

function userMessageText(item: TurnItemLike) {
  if (!Array.isArray(item.content)) return ''
  return (item.content as Array<{ type?: unknown; text?: unknown }>)
    .map((part) => (part.type === 'text' && typeof part.text === 'string' ? part.text : ''))
    .join('')
}

/**
 * The index of a turn's quiet final reply in `items`, or -1. A reply is quiet
 * only in a turn whose every user message is a team-message batch (a turn the user
 * started or steered is never hidden) and only when the turn's last agent
 * message is exactly the quiet marker.
 */
export function quietReplyIndex(items: readonly TurnItemLike[]): number {
  let last = items.length - 1
  while (last >= 0 && items[last]!.type !== 'agentMessage') last--
  const reply = items[last]?.text
  if (typeof reply !== 'string' || !isQuietReply(reply)) return -1
  const inputs = items.filter((item) => item.type === 'userMessage')
  return inputs.length > 0 && inputs.every((item) => teamMessageBatchCount(userMessageText(item)) !== null) ? last : -1
}
