import { randomBytes } from 'node:crypto'

/**
 * Main-agent guard for `noop-orch`.
 *
 * Every process a harness spawns for a chat inherits its
 * NOOP_ORCHESTRATION_HANDLE, including the harness's own subagents (Codex
 * spawn_agent / memory consolidation, Claude Task, Cursor Task, Pi subagents,
 * OpenCode task sessions).
 * Only the chat's main agent may run mutating commands; this module holds the
 * pieces the coordinator uses to decide that from native harness signals.
 */

/** A flag given more than once arrives as an array. */
export type CliFlags = Record<string, string | true | string[]>

/** Native identity the `noop-orch` shim forwards from its own process env (never from argv). */
export type NativeCallerIdentity = {
  CODEX_THREAD_ID?: string
  CODEX_TOOL_CALL_ID?: string
  CODEX_SESSION_ID?: string
  NOOP_ORCH_CALL?: string
  CURSOR_CONVERSATION_ID?: string
  CURSOR_REQUEST_ID?: string
  PI_SESSION_ID?: string
  OPENCODE_SESSION_ID?: string
}

export const NATIVE_IDENTITY_KEYS = [
  'CODEX_THREAD_ID',
  'CODEX_TOOL_CALL_ID',
  'CODEX_SESSION_ID',
  'NOOP_ORCH_CALL',
  'CURSOR_CONVERSATION_ID',
  'CURSOR_REQUEST_ID',
  'PI_SESSION_ID',
  'OPENCODE_SESSION_ID',
] as const satisfies ReadonlyArray<keyof NativeCallerIdentity>

export function parseNativeIdentity(value: unknown): NativeCallerIdentity {
  const native: NativeCallerIdentity = {}
  if (!value || typeof value !== 'object') return native
  const record = value as Record<string, unknown>
  for (const key of NATIVE_IDENTITY_KEYS) {
    const v = record[key]
    if (typeof v === 'string' && v.trim()) native[key] = v.trim()
  }
  return native
}

/** Commands that dispatch or write; only the main agent of a chat may run them, during its own active turn. */
export const MUTATING_CLI_COMMANDS = new Set([
  'recruit',
  'stop',
  'send',
  'reply',
  'done',
  'decline',
  'bot-create',
  'bot-update',
  'handoff',
  'review',
])

export function isMutatingCliCommand(command: string, args: string[], flags: CliFlags): boolean {
  if (flags.help === true) return false
  if (MUTATING_CLI_COMMANDS.has(command)) return true
  if (command === 'vault') return args[0] !== 'search'
  if (command === 'memory' || command === 'schedule') return args[0] !== 'list'
  // `labels` without `--set` only reads.
  if (command === 'labels') return flags.set !== undefined
  // `intro` without `--set` only reads.
  if (command === 'intro') return flags.set !== undefined
  return false
}

/** The shim's boolean flags; every other `--flag` takes a value. Keep in sync with CLI_SCRIPT. */
export const CLI_BOOLEAN_FLAGS = ['all', 'team', 'question', 'json', 'help'] as const

/** Parses `noop-orch` argv the way the shim does. */
export function parseCliArgv(argv: readonly string[]): { command: string; args: string[]; flags: CliFlags } {
  let rest = [...argv]
  if (rest[0] === 'orchestration') rest = rest.slice(1)
  let command = rest[0] ?? ''
  if (command === '--help' || command === '-h' || command === '') command = 'help'
  const args: string[] = []
  const flags: CliFlags = {}
  const booleans = new Set<string>(CLI_BOOLEAN_FLAGS)
  for (let i = 1; i < rest.length; i++) {
    const arg = rest[i]!
    if (arg === '-h') {
      flags.help = true
      continue
    }
    if (!arg.startsWith('--')) {
      args.push(arg)
      continue
    }
    const name = arg.slice(2)
    if (booleans.has(name)) {
      flags[name] = true
      continue
    }
    if (i + 1 >= rest.length) break
    flags[name] = rest[++i]!
  }
  return { command, args, flags }
}

/**
 * Whether a shell command invokes `noop-orch` anywhere (`noop-orch …`,
 * `…/noop-orch`, after `&&`/`;`/`|`/`$(`, behind env prefixes). Kept in sync
 * with the copies in CLI_SCRIPT and the Claude driver.
 */
export const NOOP_ORCH_TOKEN_PATTERN = /(^|[^A-Za-z0-9_.-])noop-orch($|[^A-Za-z0-9_.-])/

export function commandInvokesNoopOrch(command: string): boolean {
  return NOOP_ORCH_TOKEN_PATTERN.test(command)
}

/**
 * The `noop-orch` invocations in a shell command, each as the argv after
 * `noop-orch`. A small lexer, not a shell: quotes group words, and `;`, `&`,
 * `|`, newlines, parentheses, backticks and `$(` end a simple command. A
 * quoted word that itself invokes noop-orch (`bash -c "noop-orch send …"`) is
 * lexed again.
 */
export function noopOrchInvocations(command: string, depth = 0): string[][] {
  const invocations: string[][] = []
  for (const words of simpleCommands(command)) {
    const at = words.findIndex((word) => basename(word) === 'noop-orch')
    if (at !== -1) {
      invocations.push(words.slice(at + 1))
      continue
    }
    if (depth < 2) {
      for (const word of words) {
        if (/\s/.test(word) && commandInvokesNoopOrch(word)) {
          invocations.push(...noopOrchInvocations(word, depth + 1))
        }
      }
    }
  }
  return invocations
}

/**
 * How a shell command uses noop-orch: `mutating` lists the mutating
 * subcommands it runs. A command that names noop-orch but cannot be read
 * counts as one mutating call (fail closed).
 */
export function classifyNoopOrchCommand(command: string): {
  invokes: boolean
  mutating: string[]
} {
  if (!commandInvokesNoopOrch(command)) return { invokes: false, mutating: [] }
  const invocations = noopOrchInvocations(command)
  if (invocations.length === 0) return { invokes: true, mutating: ['noop-orch'] }
  const mutating: string[] = []
  for (const argv of invocations) {
    const parsed = parseCliArgv(argv)
    if (isMutatingCliCommand(parsed.command, parsed.args, parsed.flags)) mutating.push(parsed.command)
  }
  return { invokes: true, mutating }
}

function basename(word: string): string {
  const slash = word.lastIndexOf('/')
  return slash === -1 ? word : word.slice(slash + 1)
}

function simpleCommands(command: string): string[][] {
  const commands: string[][] = []
  let words: string[] = []
  let word = ''
  let inWord = false
  const endWord = () => {
    if (inWord) words.push(word)
    word = ''
    inWord = false
  }
  const endCommand = () => {
    endWord()
    if (words.length > 0) commands.push(words)
    words = []
  }
  for (let i = 0; i < command.length; i++) {
    const ch = command[i]!
    if (ch === "'") {
      const close = command.indexOf("'", i + 1)
      const end = close === -1 ? command.length : close
      word += command.slice(i + 1, end)
      inWord = true
      i = end
      continue
    }
    if (ch === '"') {
      inWord = true
      let j = i + 1
      for (; j < command.length && command[j] !== '"'; j++) {
        if (command[j] === '\\' && j + 1 < command.length) j++
        word += command[j]
      }
      i = j
      continue
    }
    if (ch === '\\' && i + 1 < command.length) {
      if (command[i + 1] !== '\n') {
        word += command[i + 1]
        inWord = true
      }
      i++
      continue
    }
    if (ch === '$' && command[i + 1] === '(') {
      endCommand()
      i++
      continue
    }
    if (ch === ';' || ch === '&' || ch === '|' || ch === '\n' || ch === '(' || ch === ')' || ch === '`') {
      endCommand()
      continue
    }
    if (ch === ' ' || ch === '\t' || ch === '\r') {
      endWord()
      continue
    }
    word += ch
    inWord = true
  }
  endCommand()
  return commands
}

/** The line a main-agent hook prepends; a newline keeps cd/&&/heredocs of the original intact. */
export function withCallNonce(command: string, nonce: string): string {
  return `export NOOP_ORCH_CALL=${nonce}\n${command}`
}

export function subagentDenial(command: string, detail: string): string {
  return `noop-orch: subagents cannot lead — ${command} must be run by the main agent of this chat (detected: ${detail})`
}

export type CallNonceGrant = {
  threadId: string
  harness: 'claude' | 'cursor'
  /** The Noop turn active when the hook minted it. */
  turnId: string | null
  /** Claude session id or Cursor conversation id of the agent that made the call. */
  nativeSessionId: string | null
  toolUseId: string | null
  expiresAt: number
  /** One use per mutating noop-orch call in the hooked shell command. */
  usesLeft: number
}

const NONCE_TTL_MS = 120_000

/**
 * One-time NOOP_ORCH_CALL nonces, minted by the coordinator when a harness
 * hook sees the main agent's own shell call, consumed by the CLI call it
 * prefixes. Lives in the coordinator (desktop main), so the bridge can check
 * it without any cross-process state.
 */
export class CallNonceRegistry {
  readonly #grants = new Map<string, CallNonceGrant>()
  readonly #now: () => number

  constructor(now: () => number = Date.now) {
    this.#now = now
  }

  mint(grant: Omit<CallNonceGrant, 'expiresAt' | 'usesLeft'> & { uses?: number }): string {
    this.#prune()
    const nonce = randomBytes(24).toString('base64url')
    const { uses, ...rest } = grant
    this.#grants.set(nonce, {
      ...rest,
      expiresAt: this.#now() + NONCE_TTL_MS,
      usesLeft: Math.max(1, uses ?? 1),
    })
    return nonce
  }

  /** Consumes one use when the nonce exists, is unexpired and `accept` returns null; else returns why not. */
  consume(nonce: string | undefined, accept: (grant: CallNonceGrant) => string | null): string | null {
    if (!nonce) return 'no NOOP_ORCH_CALL'
    const grant = this.#grants.get(nonce)
    if (!grant) return 'unknown or already used NOOP_ORCH_CALL'
    if (grant.expiresAt <= this.#now()) {
      this.#grants.delete(nonce)
      return 'expired NOOP_ORCH_CALL'
    }
    const rejected = accept(grant)
    if (rejected) return rejected
    grant.usesLeft -= 1
    if (grant.usesLeft <= 0) this.#grants.delete(nonce)
    return null
  }

  #prune() {
    const now = this.#now()
    for (const [nonce, grant] of this.#grants) {
      if (grant.expiresAt <= now) this.#grants.delete(nonce)
    }
  }
}
