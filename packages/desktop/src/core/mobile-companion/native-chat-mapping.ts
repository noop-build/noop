// Pure conversion from Noop canonical thread items to the phone's native-chat messages.
// The phone's types live in the repo-root `src/shared/native-chat` (outside this package's
// rootDir), so the shapes used here are restated structurally; the integration test checks
// them against the phone's own readers.
import type {
  AgentItem,
  AgentThread,
  AgentTurn
} from '@noop-build/agent-runtime-contracts' with { 'resolution-mode': 'import' }

export type NativeChatBlock =
  | { type: 'text'; text: string; tone?: 'error'; presentation?: typeof TURN_NOTICE_PRESENTATION }
  | {
      type: 'tool-call'
      name: string
      input: unknown
      callId: string
      state: 'running' | 'completed' | 'failed'
    }
  | {
      type: 'tool-result'
      output: string
      callId: string
      isError?: boolean
      editPatch?: NativeChatEditPatch
    }

export type NativeChatEditPatch = {
  filePath?: string
  hunks: Array<{
    oldStart: number
    oldLines: number
    newStart: number
    newLines: number
    lines: string[]
  }>
}

export type NativeChatMessage = {
  id: string
  role: 'user' | 'assistant' | 'tool' | 'reasoning' | 'system'
  blocks: NativeChatBlock[]
  timestamp: number | null
  source: 'transcript'
  turnId?: string
  /** Position in the host's list; the phone orders rows by it instead of by clock and id. */
  transcriptOrder?: number
}

export type NativeChatTurnLifecycle = {
  state: 'working' | 'completed' | 'interrupted'
  turnId: string
  timestamp: number | null
}

export const ACTIVE_TURN_STATUSES: readonly AgentTurn['status'][] = [
  'accepted',
  'queued',
  'inProgress'
]

/** The phone's own marker for a stopped turn (NATIVE_CHAT_INTERRUPTED_STATUS_TEXT). */
const INTERRUPTED_STATUS_TEXT = 'Conversation interrupted'
/** The phone's AGENT_SESSION_TURN_NOTICE_PRESENTATION: a turn row its settled-turn fold never
 *  hides. Without it the fold tucks the interrupted row behind "Worked for" as soon as the turn
 *  is timed (live) or a later turn starts. */
const TURN_NOTICE_PRESENTATION = 'turn-notice'

export function threadToMessages(thread: AgentThread): NativeChatMessage[] {
  return (thread.turns?.data ?? [])
    .flatMap((turn) => [
      ...turn.items.flatMap((item) => itemToMessages(item, turn)),
      ...turnOutcomeMessages(turn)
    ])
    .map((message, index) => ({ ...message, transcriptOrder: index }))
}

/** A system row closing an interrupted or failed turn, worded as the desktop shows it. */
function turnOutcomeMessages(turn: AgentTurn): NativeChatMessage[] {
  const text: Extract<NativeChatBlock, { type: 'text' }> | null =
    turn.status === 'interrupted' || turn.status === 'cancelled'
      ? { type: 'text', text: INTERRUPTED_STATUS_TEXT, presentation: TURN_NOTICE_PRESENTATION }
      : turn.status === 'failed'
        ? {
            type: 'text',
            text: [`Turn failed (${turn.error?.code ?? 'unknown'})`, turn.error?.message?.trim()]
              .filter(Boolean)
              .join('\n')
              .slice(0, 4_000),
            tone: 'error'
          }
        : null
  if (!text) return []
  return [
    {
      id: `${turn.turnId}:outcome`,
      role: 'system',
      blocks: [text],
      timestamp: toMs(turn.completedAt) ?? toMs(turn.startedAt),
      source: 'transcript',
      turnId: turn.turnId
    }
  ]
}

/** Messages for one item; ids derive from the itemId so re-sent snapshots replace in place. */
export function itemToMessages(item: AgentItem, turn?: AgentTurn): NativeChatMessage[] {
  if (item.visibility === 'internal') return []
  const timestamp = toMs(item.createdAt) ?? toMs(turn?.startedAt)
  const base = { timestamp, source: 'transcript' as const, turnId: item.turnId }
  const text = (role: NativeChatMessage['role'], value: string): NativeChatMessage[] =>
    value.trim() ? [{ ...base, id: item.itemId, role, blocks: [{ type: 'text', text: value }] }] : []

  switch (item.type) {
    case 'userMessage':
      return text(
        'user',
        item.content
          .flatMap((part) => (part.type === 'text' ? [part.text] : []))
          .join('\n')
      )
    case 'agentMessage':
      return text('assistant', item.text)
    case 'reasoning':
      return text(
        'reasoning',
        (item.summary.length > 0 ? item.summary : item.content).join('\n\n')
      )
    case 'plan':
      return text(
        'assistant',
        [item.text, ...item.steps.map((step) => `- [${step.status === 'completed' ? 'x' : ' '}] ${step.text}`)]
          .filter((line) => line.trim())
          .join('\n')
      )
    case 'commandExecution': {
      const failed = item.status === 'failed' || (item.exitCode !== undefined && item.exitCode !== 0)
      return toolMessages(item, base, 'Bash', { command: item.command }, item.output?.preview, failed)
    }
    case 'toolCall': {
      const output = item.output?.content
        .map((part) =>
          part.type === 'text'
            ? part.text
            : part.type === 'data'
              ? JSON.stringify(part.value)
              : `[${part.type}]`
        )
        .join('\n')
      return toolMessages(
        item,
        base,
        item.tool.displayName ?? item.tool.name,
        item.arguments ?? {},
        output,
        item.status === 'failed' || item.output?.success === false
      )
    }
    case 'fileChange': {
      const paths = item.changes.map((change) => change.path.displayPath ?? change.path.relativePath)
      const single = item.changes.length === 1 ? item.changes[0] : undefined
      const hunks = single?.diff ? parseUnifiedDiffHunks(single.diff.preview) : []
      const output =
        item.changes.map((change, index) => `${change.changeKind} ${paths[index]}`).join('\n') ||
        item.aggregateDiff?.preview
      const messages = toolMessages(
        item,
        base,
        'Edit',
        single ? { file_path: paths[0] } : { files: paths },
        output,
        item.status === 'failed'
      )
      const result = messages[1]?.blocks[0]
      if (result?.type === 'tool-result' && hunks.length > 0) {
        result.editPatch = { filePath: paths[0], hunks }
      }
      return messages
    }
    case 'webSearch':
      return toolMessages(
        item,
        base,
        'WebSearch',
        { query: item.query ?? '' },
        item.results?.map((result) => `${result.title ?? result.url}\n${result.url}`).join('\n\n'),
        item.status === 'failed'
      )
    default:
      return []
  }
}

function toolMessages(
  item: AgentItem,
  base: Omit<NativeChatMessage, 'id' | 'role' | 'blocks'>,
  name: string,
  input: unknown,
  output: string | undefined,
  isError: boolean
): NativeChatMessage[] {
  const finished = item.status !== 'pending' && item.status !== 'inProgress'
  const call: NativeChatMessage = {
    ...base,
    id: item.itemId,
    role: 'assistant',
    blocks: [
      {
        type: 'tool-call',
        name,
        input,
        callId: item.itemId,
        state: !finished ? 'running' : isError || item.status !== 'completed' ? 'failed' : 'completed'
      }
    ]
  }
  if (output === undefined && !finished) return [call]
  return [
    call,
    {
      ...base,
      id: `${item.itemId}:result`,
      role: 'tool',
      blocks: [
        {
          type: 'tool-result',
          output: output ?? '',
          callId: item.itemId,
          ...(isError ? { isError: true } : {})
        }
      ]
    }
  ]
}

/** The latest turn's boundary, in the phone's lifecycle vocabulary. */
export function threadLifecycle(thread: AgentThread): NativeChatTurnLifecycle | undefined {
  const turn = thread.turns?.data.at(-1)
  if (!turn) return undefined
  if (ACTIVE_TURN_STATUSES.includes(turn.status)) {
    return { state: 'working', turnId: turn.turnId, timestamp: toMs(turn.startedAt) }
  }
  return {
    state: turn.status === 'interrupted' || turn.status === 'cancelled' ? 'interrupted' : 'completed',
    turnId: turn.turnId,
    timestamp: toMs(turn.completedAt) ?? toMs(turn.startedAt)
  }
}

/** Hunks of a single-file unified diff; [] when the text has none. */
export function parseUnifiedDiffHunks(diff: string): NativeChatEditPatch['hunks'] {
  const hunks: NativeChatEditPatch['hunks'] = []
  let current: NativeChatEditPatch['hunks'][number] | null = null
  for (const line of diff.split('\n')) {
    const header = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line)
    if (header) {
      current = {
        oldStart: Number(header[1]),
        oldLines: header[2] === undefined ? 1 : Number(header[2]),
        newStart: Number(header[3]),
        newLines: header[4] === undefined ? 1 : Number(header[4]),
        lines: []
      }
      hunks.push(current)
    } else if (current && /^[ +-]/.test(line) && !/^(\+\+\+|---) /.test(line)) {
      current.lines.push(line)
    }
  }
  return hunks
}

export function toMs(value: string | undefined): number | null {
  if (!value) return null
  const ms = Date.parse(value)
  return Number.isNaN(ms) ? null : ms
}
