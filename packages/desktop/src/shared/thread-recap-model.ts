import type { ThreadReadResponse } from '@noop-build/agent-protocol/generated' with { 'resolution-mode': 'import' }

export type RecapSourceKind =
  | 'native-sdk'
  | 'noop-cloud'
  | 'copilot-free'
  | 'filtered-digest'

export type ThreadRecapRecord = {
  threadId: string
  title: string
  recap: string
  milestoneKey: string
  turnCount: number
  completedTurnCount: number
  source: RecapSourceKind
  model: string | null
  updatedAt: string
}

export type ThreadRecapSnapshot = {
  recaps: Record<string, ThreadRecapRecord>
  generatingThreadIds: string[]
}

export type FilteredRecapTurn = {
  turnNumber: number
  status: string
  user: string
  assistant: string
}

export type FilteredThreadForRecap = {
  threadId: string
  nativeTitle: string | null
  goalObjective: string | null
  totalTurnCount: number
  completedTurnCount: number
  turns: FilteredRecapTurn[]
}

export type ThreadRecapMilestone = {
  shouldTrigger: boolean
  milestoneKey: string
  phase: 'none' | 'initial_prompt' | 'fibonacci_turn'
  milestoneTurn: number
  totalTurnCount: number
  completedTurnCount: number
}

type RecapThreadInput = Pick<
  ThreadReadResponse['thread'],
  'threadId' | 'title' | 'preview' | 'turns'
> & {
  goal?: {
    objective: string
    status: string
  }
}

const MAX_TURN_USER_CHARS = 420
const MAX_TURN_ASSISTANT_CHARS = 560
const MAX_FILTERED_TURNS = 16

/**
 * Generates Fibonacci numbers >= 1 (`1, 2, 3, 5, 8, 13, 21, 34, 55, 89...`) up to `limit`.
 */
export function fibonacciMilestonesUpTo(limit: number): number[] {
  if (limit < 1) return []
  const seq: number[] = [1]
  let a = 1
  let b = 2
  while (b <= limit) {
    seq.push(b)
    const next = a + b
    a = b
    b = next
  }
  return seq
}

export function isFibonacciMilestone(turnNumber: number): boolean {
  if (!Number.isInteger(turnNumber) || turnNumber < 1) return false
  let a = 1
  let b = 2
  if (turnNumber === 1) return true
  while (b < turnNumber) {
    const next = a + b
    a = b
    b = next
  }
  return b === turnNumber
}

/**
 * Returns the largest Fibonacci number `<= count` from `{1, 2, 3, 5, 8, 13, 21, 34, ...}`.
 * Returns `0` when `count < 1`.
 */
export function largestFibonacciMilestone(count: number): number {
  const n = Math.floor(count)
  if (n < 1) return 0
  let a = 1
  let b = 2
  while (b <= n) {
    const next = a + b
    a = b
    b = next
  }
  return a
}

/**
 * Computes the non-blocking concurrent recap trigger milestone for a conversation:
 * 1. As soon as Turn #1's prompt is submitted (even while the agent is still working!),
 *    triggers `prompt:1` so the Canvas node gets an immediate semantic recap in parallel.
 * 2. As turns settle, triggers on the Fibonacci sequence `1, 2, 3, 5, 8, 13, 21, 34...`
 *    keyed as `turn:1`, `turn:2`, `turn:3`, `turn:5`, `turn:8`, etc.
 *    Intermediate turns (e.g. 4, 6, 7, 9..12) map to the previous Fibonacci milestone,
 *    so they never trigger redundant model calls!
 */
export function computeThreadRecapMilestone(
  thread: RecapThreadInput
): ThreadRecapMilestone {
  const rawTurns = thread.turns?.data ?? []
  if (rawTurns.length === 0) {
    return {
      shouldTrigger: false,
      milestoneKey: '',
      phase: 'none',
      milestoneTurn: 0,
      totalTurnCount: 0,
      completedTurnCount: 0,
    }
  }

  let completedTurnCount = 0
  let hasAnyPromptOrAnswer = false

  for (const turn of rawTurns) {
    const settled =
      turn.status === 'completed' ||
      turn.status === 'failed' ||
      turn.status === 'interrupted'
    if (settled) {
      completedTurnCount += 1
    }
    if (!hasAnyPromptOrAnswer) {
      for (const item of turn.items) {
        if (item.type === 'userMessage') {
          const text = extractCleanUserText(item.content)
          if (text) {
            hasAnyPromptOrAnswer = true
            break
          }
        } else if (item.type === 'agentMessage' && item.text.trim()) {
          hasAnyPromptOrAnswer = true
          break
        }
      }
    }
  }

  if (!hasAnyPromptOrAnswer) {
    return {
      shouldTrigger: false,
      milestoneKey: '',
      phase: 'none',
      milestoneTurn: 0,
      totalTurnCount: rawTurns.length,
      completedTurnCount,
    }
  }

  if (completedTurnCount === 0) {
    return {
      shouldTrigger: true,
      milestoneKey: 'prompt:1',
      phase: 'initial_prompt',
      milestoneTurn: 1,
      totalTurnCount: rawTurns.length,
      completedTurnCount: 0,
    }
  }

  const fib = largestFibonacciMilestone(completedTurnCount)
  return {
    shouldTrigger: fib >= 1,
    milestoneKey: `turn:${fib}`,
    phase: 'fibonacci_turn',
    milestoneTurn: fib,
    totalTurnCount: rawTurns.length,
    completedTurnCount,
  }
}

/**
 * Strips all tool calls (`toolCall`, `commandExecution`, `fileChange`, `webSearch`,
 * `reasoning`, commentary chatter, and harness dispatch wrappers), keeping ONLY
 * clean human prompts and final assistant prose for ultra-fast, low-token recap generation.
 */
export function filterThreadForRecap(
  thread: RecapThreadInput
): FilteredThreadForRecap {
  const rawTurns = thread.turns?.data ?? []
  const extracted: FilteredRecapTurn[] = []
  let completedTurnCount = 0

  for (let idx = 0; idx < rawTurns.length; idx++) {
    const turn = rawTurns[idx]!
    if (
      turn.status === 'completed' ||
      turn.status === 'failed' ||
      turn.status === 'interrupted'
    ) {
      completedTurnCount += 1
    }

    const userParts: string[] = []
    const finalAssistantParts: string[] = []
    const fallbackAssistantParts: string[] = []

    for (const item of turn.items) {
      if (item.type === 'userMessage') {
        const text = extractCleanUserText(item.content)
        if (text) userParts.push(text)
      } else if (item.type === 'agentMessage') {
        const cleaned = sanitizeDialogueProse(item.text)
        if (!cleaned) continue
        if (item.phase === 'commentary') {
          fallbackAssistantParts.push(cleaned)
        } else {
          finalAssistantParts.push(cleaned)
        }
      }
      // Deliberately drop: toolCall, commandExecution, fileChange, reasoning,
      // webSearch, imageView, imageGeneration, hookPrompt, contextCompaction!
    }

    const userText = clampMiddleOrTail(
      userParts.join(' '),
      idx === 0 || idx >= rawTurns.length - 3
        ? MAX_TURN_USER_CHARS
        : Math.floor(MAX_TURN_USER_CHARS * 0.65)
    )
    const chosenAssistant =
      finalAssistantParts.length > 0
        ? finalAssistantParts.join(' ')
        : turn.status !== 'completed'
          ? fallbackAssistantParts.slice(-1).join(' ')
          : ''
    const assistantText = clampMiddleOrTail(
      chosenAssistant,
      idx >= rawTurns.length - 3
        ? MAX_TURN_ASSISTANT_CHARS
        : Math.floor(MAX_TURN_ASSISTANT_CHARS * 0.6)
    )

    if (userText || assistantText) {
      extracted.push({
        turnNumber: idx + 1,
        status: turn.status,
        user: userText,
        assistant: assistantText,
      })
    }
  }

  // If conversation is very long (> MAX_FILTERED_TURNS), keep Turn #1 + Fibonacci anchors + latest 6 turns
  let selectedTurns = extracted
  if (extracted.length > MAX_FILTERED_TURNS) {
    const tailStart = extracted.length - 6
    selectedTurns = extracted.filter(
      (t, i) =>
        i === 0 || i >= tailStart || isFibonacciMilestone(t.turnNumber)
    )
    if (selectedTurns.length > MAX_FILTERED_TURNS) {
      selectedTurns = [
        selectedTurns[0]!,
        ...selectedTurns.slice(-(MAX_FILTERED_TURNS - 1)),
      ]
    }
  }

  const rawTitle = thread.title?.trim() || null
  const cleanNativeTitle =
    rawTitle && !isBoilerplateHarnessText(rawTitle) ? rawTitle : null

  return {
    threadId: thread.threadId,
    nativeTitle: cleanNativeTitle,
    goalObjective: thread.goal?.objective?.trim() || null,
    totalTurnCount: rawTurns.length,
    completedTurnCount,
    turns: selectedTurns,
  }
}

export function buildDeterministicFilteredRecap(
  filtered: FilteredThreadForRecap
): { title: string; recap: string } {
  const firstUser = filtered.turns[0]?.user ?? ''
  const latestTurn = filtered.turns.at(-1)
  const latestSettledAssistant = [...filtered.turns]
    .reverse()
    .find((t) => t.assistant.trim().length > 0)?.assistant

  const title =
    filtered.nativeTitle ||
    deriveConciseTitleFromText(filtered.goalObjective || firstUser) ||
    'New conversation'

  if (filtered.turns.length === 0) {
    return {
      title,
      recap: filtered.goalObjective || 'Waiting for instructions…',
    }
  }

  const segments: string[] = []
  const goalSnippet = clampText(filtered.goalObjective || firstUser, 110)
  if (goalSnippet) {
    segments.push(goalSnippet)
  }

  if (latestSettledAssistant) {
    const outcomeSnippet = clampText(latestSettledAssistant, 165)
    if (outcomeSnippet && outcomeSnippet !== goalSnippet) {
      segments.push(outcomeSnippet)
    }
  } else if (latestTurn && latestTurn.user && latestTurn.user !== firstUser) {
    segments.push(clampText(latestTurn.user, 130))
  }

  return {
    title,
    recap: segments.join(' — ').slice(0, 300) || title,
  }
}

export function stripHarnessDispatchBoilerplate(raw: string): string {
  let text = raw.trim()
  if (!text) return ''

  // Unwrap `[Noop Multi-Agent Dispatch] ... Task Specification:\n<actual>`
  const specMarker = 'Task Specification:'
  if (text.startsWith('[Noop Multi-Agent Dispatch]')) {
    const idx = text.indexOf(specMarker)
    if (idx >= 0) {
      text = text.slice(idx + specMarker.length).trim()
    }
  }

  // Unwrap `Context handed off from previous agent session:\n...\n\nHandoff task:\n<actual>` or `\n\nTask:\n<actual>`
  if (text.startsWith('Context handed off from previous agent session:')) {
    for (const marker of ['\n\nHandoff task:\n', '\n\nTask:\n']) {
      const idx = text.lastIndexOf(marker)
      if (idx >= 0) {
        text = text.slice(idx + marker.length).trim()
        break
      }
    }
  }

  // Unwrap `[Decision Gate ... Resolved]\nAnswer: ...`
  if (text.startsWith('[Decision Gate ')) {
    const lines = text.split('\n').slice(1)
    text = lines
      .filter((line) => !line.startsWith('Please continue your task'))
      .join(' ')
      .trim()
  }

  return text
}

function isBoilerplateHarnessText(text: string): boolean {
  const t = text.trim()
  return (
    t.startsWith('[Noop Multi-Agent Dispatch]') ||
    t.startsWith('Context handed off from previous agent session:') ||
    t.startsWith('[Decision Gate ')
  )
}

function extractCleanUserText(
  content: ReadonlyArray<{ type: string; text?: string }>
): string {
  const joined = content
    .filter((p) => p.type === 'text' && typeof p.text === 'string')
    .map((p) => p.text!)
    .join('\n')
  const unwrapped = stripHarnessDispatchBoilerplate(joined)
  return sanitizeDialogueProse(unwrapped)
}

export function sanitizeDialogueProse(raw: string): string {
  if (!raw) return ''
  return (
    raw
      // Replace fenced code blocks with compact marker so code dumps never bloat recap prompts
      .replace(/```[\s\S]*?```/g, ' [code] ')
      // Strip markdown heading hashes and blockquote markers
      .replace(/^\s{0,3}#{1,6}\s+/gm, '')
      .replace(/^\s*>\s?/gm, '')
      // Convert markdown links `[label](url)` -> `label`
      .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
      // Strip inline backticks and bold/italic markers for clean card prose
      .replace(/\*\*([^*]+)\*\*/g, '$1')
      .replace(/`([^`]+)`/g, '$1')
      // Collapse bullet prefixes and whitespace
      .replace(/^\s*[-*•]\s+/gm, '')
      .replace(/\s+/g, ' ')
      .trim()
  )
}

function deriveConciseTitleFromText(text: string): string {
  const clean = sanitizeDialogueProse(stripHarnessDispatchBoilerplate(text))
  if (!clean) return ''
  const firstClause = clean.split(/[。.!?！？\n;；]/)[0]?.trim() || clean
  if (firstClause.length <= 44) return firstClause
  return `${firstClause.slice(0, 42).trim()}…`
}

function clampText(text: string, maxChars: number): string {
  const clean = text.replace(/\s+/g, ' ').trim()
  if (clean.length <= maxChars) return clean
  return `${clean.slice(0, maxChars - 1).trim()}…`
}

function clampMiddleOrTail(text: string, maxChars: number): string {
  const clean = text.replace(/\s+/g, ' ').trim()
  if (clean.length <= maxChars) return clean
  return `${clean.slice(0, maxChars - 1).trim()}…`
}
