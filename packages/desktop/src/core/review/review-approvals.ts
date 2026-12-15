import type { AgentApproval, AgentApprovalChoice } from '@noop-build/agent-runtime-contracts' with {
  'resolution-mode': 'import',
}

// Desktop main may import only TYPES from agent-runtime-contracts (it ships
// .ts sources only), so the small command parsing below is local.

/**
 * How a review session answers an approval raised on its own reviewer thread.
 * A review is read-only: clearly read-only commands (git show/diff/log, cat,
 * rg, ...) are allowed once; everything else (edits, writes, network, unknown
 * binaries, shell redirection or substitution) is denied, and the reviewer
 * writes its review from the diff in the prompt.
 */
export type ReviewApprovalDecision = {
  decision: 'allow' | 'deny'
  /** The shell command, when the approval runs one. */
  command: string | null
  /** Short description for the review result (command, tool name, or action type). */
  subject: string
}

export type ReviewApprovalSummary = {
  allowed: number
  denied: number
  /** Most recent answered approvals, capped at REVIEW_APPROVAL_LOG_MAX. */
  answered: Array<{ decision: 'allow' | 'deny'; subject: string }>
}

export const REVIEW_APPROVAL_LOG_MAX = 20
const SUBJECT_MAX_CHARS = 200

const RULE_CHOICE_IDS = new Set(['noop-rule-project', 'noop-rule-global'])
const SHELL_TOOL_NAMES = new Set(['bash', 'shell', 'terminal', 'exec_command', 'run_shell_command'])
/** Harness tools that only read the workspace (ACP `read`/`search` kinds map to read/grep). */
const READ_ONLY_TOOL_NAMES = new Set(['read', 'view', 'grep', 'glob', 'ls', 'list'])
const SHELL_WRAPPERS = new Set(['bash', 'sh', 'zsh', '/bin/bash', '/bin/sh', '/bin/zsh'])

const GIT_READ_ONLY_SUBCOMMANDS = new Set([
  'show',
  'diff',
  'log',
  'status',
  'blame',
  'rev-parse',
  'merge-base',
  'ls-files',
  'ls-tree',
  'cat-file',
  'shortlog',
  'describe',
  'rev-list',
  'name-rev',
  'grep',
])
const SIMPLE_READ_ONLY_COMMANDS = new Set([
  'cat',
  'head',
  'tail',
  'wc',
  'ls',
  'pwd',
  'echo',
  'printf',
  'grep',
  'nl',
  'stat',
  'file',
  'tree',
  'cd',
  'true',
])
const FIND_WRITING_FLAGS = new Set([
  '-exec',
  '-execdir',
  '-ok',
  '-okdir',
  '-delete',
  '-fprint',
  '-fprint0',
  '-fprintf',
  '-fls',
])

export function classifyReviewApproval(approval: Pick<AgentApproval, 'action'>): ReviewApprovalDecision {
  const action = approval.action
  const command = commandOf(action)
  if (command !== null) {
    return {
      decision: isReadOnlyCommandLine(command) ? 'allow' : 'deny',
      command,
      subject: bounded(command),
    }
  }
  if (action.type === 'toolCall') {
    const name = action.tool.name.toLowerCase()
    return {
      decision: READ_ONLY_TOOL_NAMES.has(name) ? 'allow' : 'deny',
      command: null,
      subject: bounded(action.tool.displayName || action.tool.name),
    }
  }
  return { decision: 'deny', command: null, subject: action.type }
}

/** The driver's choice for a review decision: allow once, or a non-interrupting deny once. */
export function reviewApprovalChoice(
  choices: readonly AgentApprovalChoice[],
  decision: 'allow' | 'deny'
): AgentApprovalChoice | null {
  const driver = choices.filter((choice) => !RULE_CHOICE_IDS.has(choice.choiceId))
  if (decision === 'allow') {
    return (
      driver.find((c) => c.decision === 'allow' && c.scope === 'once') ??
      driver.find((c) => c.decision === 'allow' && c.scope !== 'policy') ??
      null
    )
  }
  return (
    driver.find((c) => c.decision === 'deny' && c.scope === 'once' && !c.interruptsTurn) ??
    driver.find((c) => c.decision === 'deny' && c.scope === 'once') ??
    driver.find((c) => c.decision === 'deny') ??
    driver.find((c) => c.decision === 'cancel') ??
    null
  )
}

export function emptyReviewApprovalSummary(): ReviewApprovalSummary {
  return { allowed: 0, denied: 0, answered: [] }
}

export function recordReviewApproval(summary: ReviewApprovalSummary, decision: ReviewApprovalDecision) {
  if (decision.decision === 'allow') summary.allowed += 1
  else summary.denied += 1
  summary.answered.push({ decision: decision.decision, subject: decision.subject })
  if (summary.answered.length > REVIEW_APPROVAL_LOG_MAX) summary.answered.shift()
}

function commandOf(action: AgentApproval['action']): string | null {
  if (action.type === 'command') return action.command || null
  if (action.type !== 'toolCall' || !SHELL_TOOL_NAMES.has(action.tool.name.toLowerCase())) return null
  const args = action.arguments
  if (typeof args !== 'object' || args === null || Array.isArray(args)) return null
  const command = (args as Record<string, unknown>).command ?? (args as Record<string, unknown>).cmd
  if (typeof command === 'string') return command
  if (Array.isArray(command) && command.every((part) => typeof part === 'string')) return command.join(' ')
  return null
}

/**
 * True only when every part of the command line (split on `&&`, `||`, `;`,
 * `|`) is a known read-only command. Redirection, `$(`, backticks, `&`,
 * newlines and unbalanced quotes make the whole line not read-only.
 */
export function isReadOnlyCommandLine(commandLine: string): boolean {
  const segments = splitCommandLine(commandLine.trim())
  if (!segments || segments.length === 0) return false
  return segments.every((words) => {
    if (words.length === 3 && SHELL_WRAPPERS.has(words[0]!) && (words[1] === '-c' || words[1] === '-lc')) {
      return isReadOnlyCommandLine(words[2]!)
    }
    return isReadOnlyWords(words)
  })
}

function isReadOnlyWords(words: string[]): boolean {
  const [program, ...args] = words
  if (!program) return false
  const name = program.split('/').at(-1)!
  if (name === 'git') return isReadOnlyGit(args)
  if (name === 'rg') return !args.some((arg) => arg === '--pre' || arg.startsWith('--pre='))
  if (name === 'find') return !args.some((arg) => FIND_WRITING_FLAGS.has(arg))
  if (name === 'sed') return isReadOnlySed(args)
  return SIMPLE_READ_ONLY_COMMANDS.has(name)
}

function isReadOnlyGit(args: string[]): boolean {
  let index = 0
  while (index < args.length) {
    const arg = args[index]!
    if (arg === '-C') index += 2
    else if (arg === '--no-pager' || arg === '-P') index += 1
    else break
  }
  const sub = args[index]
  if (!sub || !GIT_READ_ONLY_SUBCOMMANDS.has(sub)) return false
  // `--output` writes a file and `--ext-diff` / `--textconv` run external programs.
  return !args
    .slice(index + 1)
    .some((arg) => arg.startsWith('--output') || arg === '--ext-diff' || arg === '--textconv')
}

/** Only `sed -n '<line range>p' [files]`: no in-place edits and no `w`/`e` scripts. */
function isReadOnlySed(args: string[]): boolean {
  if (args[0] !== '-n') return false
  const script = args[1]
  return script !== undefined && /^(\d+|\$)(,(\d+|\$))?p$/.test(script) && args.slice(2).every((a) => !a.startsWith('-'))
}

/** Splits on `&&`, `||`, `;`, `|` outside quotes; null on redirection, substitution or bad quoting. */
function splitCommandLine(line: string): string[][] | null {
  const segments: string[][] = []
  let words: string[] = []
  let current = ''
  let hasWord = false
  let quote: '"' | "'" | null = null
  const endWord = () => {
    if (hasWord) words.push(current)
    current = ''
    hasWord = false
  }
  const endSegment = () => {
    endWord()
    if (words.length === 0) return false
    segments.push(words)
    words = []
    return true
  }
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index]!
    if (quote) {
      if (char === quote) quote = null
      else if (quote === '"' && (char === '`' || (char === '$' && line[index + 1] === '('))) return null
      else if (quote === '"' && char === '\\' && index + 1 < line.length) current += line[++index]
      else current += char
      continue
    }
    if (char === "'" || char === '"') {
      quote = char
      hasWord = true
    } else if (char === '\\' && index + 1 < line.length) {
      current += line[++index]
      hasWord = true
    } else if (char === ' ' || char === '\t') {
      endWord()
    } else if (char === ';') {
      if (!endSegment()) return null
    } else if (char === '|' || char === '&') {
      const doubled = line[index + 1] === char
      // A lone `&` backgrounds a job; `|&` and `&>` redirect.
      if (char === '&' && !doubled) return null
      if (doubled) index += 1
      if (!endSegment()) return null
    } else if (char === '>' || char === '<' || char === '`' || char === '\n' || char === '\r' || char === '(' || char === ')') {
      return null
    } else if (char === '$' && line[index + 1] === '(') {
      return null
    } else {
      current += char
      hasWord = true
    }
  }
  if (quote) return null
  if (!endSegment()) return null
  return segments
}

function bounded(text: string) {
  const trimmed = text.trim()
  return trimmed.length > SUBJECT_MAX_CHARS ? `${trimmed.slice(0, SUBJECT_MAX_CHARS)}…` : trimmed
}
