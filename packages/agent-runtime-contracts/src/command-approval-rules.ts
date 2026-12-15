import type {
  AgentApprovalAction,
  AgentApprovalChoice,
  JsonObject,
} from './canonical-model.js'

/**
 * Noop-owned "always allow commands starting with <prefix>" rules.
 *
 * Rules live in Noop's own store (`<NOOP_HOME>/approval-rules.json`) and are
 * applied by the App Server before an approval reaches the user. They are
 * never written into a harness config (`~/.claude/settings.json`,
 * `~/.codex/config.toml`, Codex execpolicy rules, ...).
 *
 * Matching is an exact token-prefix match on a command without shell control
 * syntax: `git status` matches `git status --short` but never `git statusx`
 * or `git status; rm -rf /`.
 */

export type CommandApprovalRuleScope =
  | { kind: 'project'; root: string }
  | { kind: 'global' }

export type CommandApprovalRule = {
  id: string
  prefix: string[]
  scope: CommandApprovalRuleScope
  createdAt: string
}

export type CommandApprovalRulesFile = {
  version: 1
  rules: CommandApprovalRule[]
}

/** Choice ids the App Server adds to command approvals; drivers never see them. */
export const COMMAND_RULE_CHOICE_PROJECT = 'noop-rule-project'
export const COMMAND_RULE_CHOICE_GLOBAL = 'noop-rule-global'

/**
 * Prefixes that amount to "allow everything". Mirrors Codex's
 * `BANNED_PREFIX_SUGGESTIONS` (codex-rs/core/src/exec_policy.rs) and adds:
 * - bare `npm`/`pnpm`/`yarn`/`bun`/`cargo`/`go`/`docker`/`gh` (no subcommand
 *   means any subcommand, including ones that run arbitrary scripts);
 * - `npm exec`/`pnpm exec`/`pnpm dlx`/`yarn dlx`/`bunx`/`npx`/`uvx`/`pipx run`
 *   (download-and-run wrappers);
 * - `bash`/`sh`/`zsh` without an absolute path is already in Codex's list.
 */
const BANNED_EXACT_PREFIXES: ReadonlyArray<ReadonlyArray<string>> = [
  ['/bin/bash'], ['/bin/bash', '-c'], ['/bin/bash', '-lc'],
  ['/bin/sh'], ['/bin/sh', '-c'], ['/bin/sh', '-lc'],
  ['/bin/zsh'], ['/bin/zsh', '-c'], ['/bin/zsh', '-lc'],
  ['Rscript'],
  ['bash'], ['bash', '-c'], ['bash', '-lc'],
  ['bun'], ['bun', '-e'], ['bun', 'run'], ['bun', 'x'],
  ['cmd'], ['cmd', '/c'], ['cmd', '/k'],
  ['cmd.exe'], ['cmd.exe', '/c'], ['cmd.exe', '/k'],
  ['dash'], ['dash', '-c'],
  ['deno'], ['deno', 'eval'], ['deno', 'run'],
  ['fish'], ['fish', '-c'],
  ['git'],
  ['julia'], ['julia', '-e'],
  ['ksh'], ['ksh', '-c'],
  ['lua'], ['lua', '-e'],
  ['node'], ['node', '-e'], ['node', '--eval'],
  ['nodejs'], ['nodejs', '-e'],
  ['npm'], ['npm', 'run'], ['npm', 'exec'],
  ['pnpm'], ['pnpm', 'run'], ['pnpm', 'exec'], ['pnpm', 'dlx'],
  ['yarn'], ['yarn', 'run'], ['yarn', 'exec'], ['yarn', 'dlx'],
  ['cargo'], ['go'], ['docker'], ['gh'],
  ['osascript'],
  ['perl'], ['perl', '-e'],
  ['php'], ['php', '-r'],
  ['powershell'], ['powershell', '-Command'], ['powershell', '-EncodedCommand'],
  ['powershell', '-File'], ['powershell', '-c'],
  ['powershell.exe'], ['powershell.exe', '-Command'],
  ['powershell.exe', '-EncodedCommand'], ['powershell.exe', '-File'],
  ['powershell.exe', '-c'],
  ['pwsh'], ['pwsh', '-Command'], ['pwsh', '-EncodedCommand'], ['pwsh', '-File'],
  ['pwsh', '-c'], ['pwsh', '-e'], ['pwsh', '-ec'], ['pwsh', '-f'],
  ['py'], ['py', '-3'],
  ['pypy'], ['pypy3'],
  ['python'], ['python', '-'], ['python', '-c'],
  ['python3'], ['python3', '-'], ['python3', '-c'],
  ['pythonw'], ['pyw'],
  ['pipx', 'run'],
  ['rm'],
  ['ruby'], ['ruby', '-e'],
  ['sh'], ['sh', '-c'], ['sh', '-lc'],
  ['zsh'], ['zsh', '-c'], ['zsh', '-lc'],
]

/**
 * Wrappers that run another arbitrary command: refused at any prefix length,
 * because `sudo rm`, `xargs sh`, `npx some-package` all hand control to
 * something the rule never named.
 */
const BANNED_LEADING_WRAPPERS = new Set([
  'sudo', 'doas', 'su', 'env', 'xargs', 'eval', 'exec', 'command', 'builtin',
  'nohup', 'nice', 'time', 'timeout', 'watch', 'npx', 'bunx', 'uvx', 'osascript',
])

/**
 * Shell control syntax. A prefix containing any of these, or a command
 * containing any of these, never takes part in a rule: the rule could not
 * bound what actually runs. Adds `&`, `>`, `<` and newlines to the
 * `;`/`&&`/`|`/backtick/`$(` set because each chains or redirects too.
 */
const SHELL_METACHARACTERS = /[;&|`<>\n\r]|\$\(/

/** Tools whose first argument is a subcommand, so the proposal keeps it. */
const SUBCOMMAND_TOOLS = new Set([
  'git', 'npm', 'pnpm', 'yarn', 'bun', 'cargo', 'go', 'docker', 'kubectl',
  'gh', 'make', 'uv', 'pip', 'pip3', 'brew', 'deno', 'swift', 'dotnet',
  'gradle', './gradlew', 'mvn', 'terraform', 'rustup', 'poetry',
])

const SHELL_WRAPPERS = new Set([
  'bash', 'sh', 'zsh', '/bin/bash', '/bin/sh', '/bin/zsh', '/usr/bin/bash',
  '/usr/bin/zsh',
])

export type CommandPrefixValidation =
  | { ok: true; prefix: string[] }
  | { ok: false; reason: string }

export function formatCommandPrefix(prefix: readonly string[]) {
  return prefix.join(' ')
}

export function validateCommandPrefix(
  prefix: readonly string[]
): CommandPrefixValidation {
  const tokens = prefix.map((token) => token.trim()).filter(Boolean)
  if (tokens.length === 0) {
    return { ok: false, reason: 'The prefix is empty.' }
  }
  if (tokens.some((token) => SHELL_METACHARACTERS.test(token))) {
    return {
      ok: false,
      reason: 'The prefix contains shell control characters.',
    }
  }
  if (BANNED_LEADING_WRAPPERS.has(baseCommandName(tokens[0]!))) {
    return {
      ok: false,
      reason: `\`${tokens[0]}\` runs arbitrary commands and cannot be always allowed.`,
    }
  }
  if (
    BANNED_EXACT_PREFIXES.some(
      (banned) =>
        banned.length === tokens.length &&
        banned.every((token, index) => token === tokens[index])
    )
  ) {
    return {
      ok: false,
      reason: `\`${formatCommandPrefix(tokens)}\` is too broad to always allow.`,
    }
  }
  return { ok: true, prefix: tokens }
}

/**
 * Splits a command line into words (single/double quotes, backslash escapes).
 * Returns null when the command carries shell control syntax outside quotes
 * or quotes are unbalanced, so callers treat it as un-ruleable.
 */
export function tokenizeCommand(command: string): string[] | null {
  const tokens: string[] = []
  let current = ''
  let hasToken = false
  let quote: '"' | "'" | null = null
  for (let index = 0; index < command.length; index += 1) {
    const char = command[index]!
    if (quote) {
      if (char === quote) {
        quote = null
      } else if (quote === '"' && (char === '`' || (char === '$' && command[index + 1] === '('))) {
        return null
      } else if (quote === '"' && char === '\\' && index + 1 < command.length) {
        index += 1
        current += command[index]
      } else {
        current += char
      }
      continue
    }
    if (char === "'" || char === '"') {
      quote = char
      hasToken = true
      continue
    }
    if (char === '\\' && index + 1 < command.length) {
      index += 1
      current += command[index]
      hasToken = true
      continue
    }
    if (char === ' ' || char === '\t') {
      if (hasToken) tokens.push(current)
      current = ''
      hasToken = false
      continue
    }
    if (SHELL_METACHARACTERS.test(char) || (char === '$' && command[index + 1] === '(')) {
      return null
    }
    current += char
    hasToken = true
  }
  if (quote) return null
  if (hasToken) tokens.push(current)
  return tokens
}

/**
 * Words of the command that actually runs: unwraps one level of
 * `bash -lc '<script>'` (Codex reports commands that way) and rejects
 * scripts with control syntax.
 */
export function commandWords(command: string): string[] | null {
  const tokens = tokenizeCommand(command.trim())
  if (!tokens || tokens.length === 0) return null
  if (
    tokens.length === 3 &&
    SHELL_WRAPPERS.has(tokens[0]!) &&
    (tokens[1] === '-c' || tokens[1] === '-lc')
  ) {
    const inner = tokenizeCommand(tokens[2]!.trim())
    return inner && inner.length > 0 ? inner : null
  }
  return tokens
}

/**
 * The prefix offered in the approval UI. Prefers the harness's own proposal
 * (Codex `proposedExecpolicyAmendment`) when it passes validation; otherwise
 * keeps the subcommand for tools like `git`/`pnpm` (`pnpm test`,
 * `git status`) and the bare program name for everything else (`ls`, `rg`).
 */
export function deriveCommandPrefixProposal(
  command: string,
  nativeProposal?: readonly string[]
): string[] | null {
  if (nativeProposal && nativeProposal.length > 0) {
    const native = validateCommandPrefix(nativeProposal)
    if (native.ok) return native.prefix
  }
  const words = commandWords(command)
  if (!words) return null
  const [first, second] = words
  const secondIsSubcommand = second !== undefined && !second.startsWith('-')
  const candidates: string[][] = []
  if (SUBCOMMAND_TOOLS.has(first!) && secondIsSubcommand) {
    candidates.push([first!, second!])
  }
  candidates.push([first!])
  for (const candidate of candidates) {
    const validation = validateCommandPrefix(candidate)
    if (validation.ok) return validation.prefix
  }
  return null
}

/** The shell command an approval would run, for command and shell-tool approvals. */
export function commandFromApprovalAction(
  action: AgentApprovalAction
): string | null {
  if (action.type === 'command') return action.command || null
  if (action.type !== 'toolCall') return null
  const name = action.tool.name.toLowerCase()
  const args =
    action.arguments &&
    typeof action.arguments === 'object' &&
    !Array.isArray(action.arguments)
      ? (action.arguments as JsonObject)
      : null
  if (!['bash', 'shell', 'terminal', 'exec_command', 'run_shell_command'].includes(name)) {
    return null
  }
  const command = args?.command ?? args?.cmd
  if (typeof command === 'string') return command
  if (Array.isArray(command) && command.every((part) => typeof part === 'string')) {
    return (command as string[]).join(' ')
  }
  return null
}

export function commandMatchesPrefix(
  command: string,
  prefix: readonly string[]
): boolean {
  if (!validateCommandPrefix(prefix).ok) return false
  const words = commandWords(command)
  if (!words || words.length < prefix.length) return false
  return prefix.every((token, index) => words[index] === token)
}

export function findMatchingCommandRule(
  rules: readonly CommandApprovalRule[],
  command: string,
  workspaceRoot: string | undefined
): CommandApprovalRule | null {
  const root = workspaceRoot ? normalizeRoot(workspaceRoot) : null
  return (
    rules.find(
      (rule) =>
        (rule.scope.kind === 'global' ||
          (root !== null && normalizeRoot(rule.scope.root) === root)) &&
        commandMatchesPrefix(command, rule.prefix)
    ) ?? null
  )
}

export function parseCommandApprovalRulesFile(
  value: unknown
): CommandApprovalRulesFile {
  const rules: CommandApprovalRule[] = []
  const entries =
    isRecord(value) && Array.isArray(value.rules) ? value.rules : []
  for (const entry of entries) {
    if (!isRecord(entry) || typeof entry.id !== 'string') continue
    if (!Array.isArray(entry.prefix) || !entry.prefix.every((t) => typeof t === 'string')) continue
    const validation = validateCommandPrefix(entry.prefix as string[])
    if (!validation.ok) continue
    const scope = isRecord(entry.scope) ? entry.scope : null
    const parsedScope: CommandApprovalRuleScope | null =
      scope?.kind === 'global'
        ? { kind: 'global' }
        : scope?.kind === 'project' && typeof scope.root === 'string' && scope.root
          ? { kind: 'project', root: scope.root }
          : null
    if (!parsedScope) continue
    rules.push({
      id: entry.id,
      prefix: validation.prefix,
      scope: parsedScope,
      createdAt: typeof entry.createdAt === 'string' ? entry.createdAt : '',
    })
  }
  return { version: 1, rules }
}

/** Adds a rule; throws when the prefix is banned or malformed. Idempotent per prefix+scope. */
export function addCommandApprovalRule(
  file: CommandApprovalRulesFile,
  input: { id: string; prefix: readonly string[]; scope: CommandApprovalRuleScope; createdAt: string }
): { file: CommandApprovalRulesFile; rule: CommandApprovalRule } {
  const validation = validateCommandPrefix(input.prefix)
  if (!validation.ok) throw new Error(validation.reason)
  const scope: CommandApprovalRuleScope =
    input.scope.kind === 'project'
      ? { kind: 'project', root: normalizeRoot(input.scope.root) }
      : { kind: 'global' }
  const existing = file.rules.find(
    (rule) =>
      formatCommandPrefix(rule.prefix) === formatCommandPrefix(validation.prefix) &&
      rule.scope.kind === scope.kind &&
      (scope.kind === 'global' ||
        (rule.scope.kind === 'project' && normalizeRoot(rule.scope.root) === scope.root))
  )
  if (existing) return { file, rule: existing }
  const rule: CommandApprovalRule = {
    id: input.id,
    prefix: validation.prefix,
    scope,
    createdAt: input.createdAt,
  }
  return { file: { version: 1, rules: [...file.rules, rule] }, rule }
}

export function removeCommandApprovalRule(
  file: CommandApprovalRulesFile,
  ruleId: string
): CommandApprovalRulesFile {
  return { version: 1, rules: file.rules.filter((rule) => rule.id !== ruleId) }
}

/**
 * The "always allow" choices the App Server appends to a command approval.
 * Empty when the command cannot be bounded by a safe prefix.
 */
export function commandRuleChoices(input: {
  action: AgentApprovalAction
  nativeProposal?: readonly string[]
  suppress?: boolean
  workspaceRoot?: string
}): AgentApprovalChoice[] {
  if (input.suppress) return []
  const command = commandFromApprovalAction(input.action)
  if (!command) return []
  const prefix = deriveCommandPrefixProposal(command, input.nativeProposal)
  if (!prefix || !commandMatchesPrefix(command, prefix)) return []
  const label = formatCommandPrefix(prefix)
  const choice = (
    choiceId: string,
    scope: CommandApprovalRuleScope,
    suffix: string
  ): AgentApprovalChoice => ({
    choiceId,
    label: `Always allow \`${label}\`${suffix}`,
    decision: 'allow',
    scope: 'policy',
    interruptsTurn: false,
    amendment: {
      kind: 'commandPolicy',
      value: { prefix, scope } as unknown as JsonObject,
    },
  })
  return [
    ...(input.workspaceRoot
      ? [choice(COMMAND_RULE_CHOICE_PROJECT, { kind: 'project', root: input.workspaceRoot }, ' in this project')]
      : []),
    choice(COMMAND_RULE_CHOICE_GLOBAL, { kind: 'global' }, ' in all projects'),
  ]
}

/** Reads the rule a `commandRuleChoices` choice carries, or null for other choices. */
export function commandRuleFromChoice(
  choice: AgentApprovalChoice
): { prefix: string[]; scope: CommandApprovalRuleScope } | null {
  if (
    choice.choiceId !== COMMAND_RULE_CHOICE_PROJECT &&
    choice.choiceId !== COMMAND_RULE_CHOICE_GLOBAL
  ) {
    return null
  }
  if (choice.amendment?.kind !== 'commandPolicy') return null
  const parsed = parseCommandApprovalRulesFile({
    rules: [{ id: 'choice', ...choice.amendment.value }],
  }).rules[0]
  return parsed ? { prefix: parsed.prefix, scope: parsed.scope } : null
}

/** The driver's own one-shot allow choice, used when Noop answers on the user's behalf. */
export function driverAllowOnceChoice(
  choices: readonly AgentApprovalChoice[]
): AgentApprovalChoice | null {
  const driverChoices = choices.filter(
    (choice) =>
      choice.choiceId !== COMMAND_RULE_CHOICE_PROJECT &&
      choice.choiceId !== COMMAND_RULE_CHOICE_GLOBAL
  )
  return (
    driverChoices.find((c) => c.decision === 'allow' && c.scope === 'once') ??
    driverChoices.find((c) => c.decision === 'allow' && c.scope !== 'policy') ??
    null
  )
}

function baseCommandName(token: string) {
  return token.split('/').at(-1) ?? token
}

function normalizeRoot(root: string) {
  const trimmed = root.trim()
  return trimmed.length > 1 ? trimmed.replace(/[\\/]+$/, '') : trimmed
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
