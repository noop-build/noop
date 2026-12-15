// A Noop team-message batch: the turn input Noop sends into a bot team chat to
// deliver team messages (core/orchestration-prompts formatTeamBatch). Main
// writes the banner; the UI (@noop-build/unified-chat-ui team-message) parses
// it. Main's CommonJS build cannot import that TypeScript-source package, so
// main keeps this copy of the banner, the quiet marker and the batch count;
// team-message.test.ts checks both sides agree. No Node or DOM imports.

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

/** The whole final message of a bot that has nothing to say after a team-message batch. */
export const TEAM_QUIET_MARKER = 'NO_REPLY'
