// A `noop-orch` team command an agent ran in its shell, read from its OUTPUT
// so the transcript can show what it sent. Agents write command lines no
// reader can parse (heredocs, `&&` chains), so the command is only checked for
// `noop-orch`; the facts come from the receipts the shim prints and from the
// orchestration snapshot. Receipt shapes are the shim's in
// core/orchestration-coordinator (CLI_SCRIPT):
// - plain: the result as `key=value` pairs on one line (values with spaces,
//   quotes or `=` are JSON strings), then `Next: ...`. send/reply/done/decline
//   start `messageId=msg-…`; recruit starts `name=… team=… state=ready|failed`.
// - `--json`: the whole response on one line, `{"ok":true,"result":{…}}`.
// An error is one line on stderr and exit 1. No Node or DOM imports.

export type TeamCommandStatus = 'running' | 'succeeded' | 'failed' | 'interrupted'

export type TeamCommandReceipt =
  | { kind: 'message'; messageId: string }
  | { kind: 'recruit'; name: string; teamId: string; failed: boolean; lastError: string | null }

export type TeamCommandRead = {
  receipts: TeamCommandReceipt[]
  /** A failed send/reply/done/decline/recruit that printed no receipt. */
  failure: { subcommand: string; reason: string } | null
  /** The command is one `noop-orch` call and nothing else. */
  single: boolean
}

/** The `key=value` pairs of one receipt line, or null when it is not one. */
function parsePairs(line: string): Record<string, string> | null {
  const pairs: Record<string, string> = {}
  for (const match of line.matchAll(/(\w+)=("(?:[^"\\]|\\.)*"|\S+)/g)) {
    let value = match[2]!
    if (value.startsWith('"')) {
      try { value = String(JSON.parse(value)) } catch { return null }
    }
    pairs[match[1]!] = value
  }
  return pairs
}

function toReceipt(result: Record<string, unknown>): TeamCommandReceipt | null {
  // `inbox` rows also carry a messageId, but always with `from`.
  if (typeof result.messageId === 'string' && !('from' in result)) {
    return { kind: 'message', messageId: result.messageId }
  }
  if (
    typeof result.name === 'string' &&
    typeof result.team === 'string' &&
    (result.state === 'ready' || result.state === 'failed')
  ) {
    return {
      kind: 'recruit',
      name: result.name,
      teamId: result.team,
      failed: result.state === 'failed',
      lastError: typeof result.lastError === 'string' ? result.lastError : null,
    }
  }
  return null
}

/** Every send/reply/done/decline/recruit receipt in a command's output, in order. */
export function extractTeamCommandReceipts(output: string): TeamCommandReceipt[] {
  const receipts: TeamCommandReceipt[] = []
  for (const raw of output.split('\n')) {
    const line = raw.trim()
    let result: Record<string, unknown> | null = null
    if (line.startsWith('{')) {
      try {
        const body = JSON.parse(line) as { ok?: unknown; result?: unknown }
        if (body.ok === true && body.result && typeof body.result === 'object') result = body.result as Record<string, unknown>
      } catch {
        // Not a receipt.
      }
    } else if (/^(messageId|name)=/.test(line)) {
      result = parsePairs(line)
    }
    const receipt = result ? toReceipt(result) : null
    if (receipt) receipts.push(receipt)
  }
  return receipts
}

/**
 * Whether the command is one `noop-orch` call and nothing else: heredoc bodies
 * and quoted text are dropped, then any chain, pipe, separator or other
 * substitution left means it does more.
 */
export function isSingleNoopOrchCall(command: string): boolean {
  const text = command.trim()
  if (!/^(\S*\/)?noop-orch\s/.test(text)) return false
  const bare = text
    .replace(/<<-?\s*(['"]?)(\w+)\1[^\n]*\n[\s\S]*?\n\s*\2[ \t]*(?=\n|$)/g, '')
    .replace(/\\\n/g, ' ')
    .replace(/"(?:[^"\\]|\\[\s\S])*"|'[^']*'/g, '')
  return !/[;&|\n`]|\$\(/.test(bare)
}

function lastLine(text: string): string | null {
  return text.split('\n').map((l) => l.trim()).filter(Boolean).at(-1) ?? null
}

/**
 * What a shell command did on the team, or null when it shows nothing (not a
 * `noop-orch` call, still running, or no receipt and no failure to report).
 */
export function readTeamCommand(input: {
  command: string
  output: string
  status: TeamCommandStatus
}): TeamCommandRead | null {
  if (!input.command.includes('noop-orch')) return null
  const receipts = extractTeamCommandReceipts(input.output)
  if (receipts.length > 0) return { receipts, failure: null, single: isSingleNoopOrchCall(input.command) }
  if (input.status !== 'failed') return null
  const subcommand = /noop-orch\s+(send|reply|done|decline|recruit)\b/.exec(input.command)?.[1]
  if (!subcommand) return null
  return { receipts: [], failure: { subcommand, reason: lastLine(input.output) ?? 'The command failed' }, single: false }
}
