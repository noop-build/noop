import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import type { AgentProtocolEvent, AgentTurnStructuredOutput } from '@noop-build/agent-runtime-contracts' with { 'resolution-mode': 'import' }
import {
  AppServerClient,
  connectOrStartAppServer,
  NOOP_BUILD_VERSION,
  shutdownAppServerDaemon,
  type AppServerLaunch,
  type WatchOutcome,
} from '../app-server-daemon/client'
import { DaemonAlreadyRunningError, startAppServerDaemon } from '../app-server-daemon/daemon'
import type { RuntimeConfigSource } from '../app-server-daemon/protocol'
import { discoverRuntimeConfig } from '../app-server-daemon/runtime-discovery'
import type { BotRecord, CreateBotInput, UpdateBotPatch } from '../core/bots'
import type { ClaudeUsage } from '../core/claude-usage'
import { NATIVE_UI_BIN_ENV, NATIVE_UI_DEFAULT_BIN, resolveNativeUiBin } from '../core/native-ui-launcher'
import { resolveNoopHome, type NoopHome } from '../core/noop-home'
import { resolveUnblockedModelRef } from '../core/orchestration-coordinator'
import { DESKTOP_LOCAL_AGENT_IDS, isDesktopLocalAgentId, type DesktopLocalAgentId } from '../shared/local-agents'
import { runMcpBridge } from './mcp-bridge'

export class CliUsageError extends Error {}

export type BotFlags = {
  name?: string
  charter?: string
  intro?: string
  harness?: string
  model?: string
  capabilities?: string[]
  emoji?: string
  harnessConfigFile?: string
}

export type CliCommand =
  /** scope: 'root' or a catalog command name ('exec', 'app-server daemon', 'bots create', ...). */
  | { kind: 'help'; scope: string; json: boolean; text: string }
  | { kind: 'app-server'; stdio: boolean }
  | { kind: 'daemon'; action: 'start' | 'stop' | 'status' }
  | { kind: 'generate-json-schema'; out: string | null }
  | { kind: 'claude-usage'; json: boolean }
  | {
      kind: 'exec'
      prompt: string | null
      resumeThreadId: string | null
      agent: DesktopLocalAgentId
      bot: string | null
      model: string | null
      cd: string | null
      json: boolean
      remote: string | null
      threadIdFile: string | null
      ephemeral: boolean
      /** JSON-only output mode (--output-*); null for a plain turn. */
      output: ExecOutput | null
    }
  | { kind: 'bots-list'; json: boolean }
  | { kind: 'threads-close'; threadId: string }
  | { kind: 'bots-get'; bot: string; json: boolean }
  | { kind: 'bots-folder'; bot: string }
  | { kind: 'bots-create'; flags: BotFlags; json: boolean }
  | { kind: 'bots-update'; bot: string; flags: BotFlags; json: boolean }
  | { kind: 'bots-delete'; bot: string }
  | { kind: 'mcp-bridge'; url: string }
  | { kind: 'native-ui' }

export type ExecOutputSchemaSource =
  | { kind: 'inline'; schema: Record<string, unknown> }
  | { kind: 'file'; path: string }
  | { kind: 'stdin' }

export type ExecOutput = {
  /** null: --output-json, any single JSON value. */
  schema: ExecOutputSchemaSource | null
  pretty: boolean
  /** Follow-up turns allowed to fix an invalid result. */
  repair: number
}

/** Exit code when the final message is still not valid JSON (for the schema) after the repair turns. */
export const EXIT_INVALID_OUTPUT = 3

/** One flag of a help-catalog command. `name` lists aliases comma-separated ("-m, --model"). */
export type CliHelpFlag = {
  name: string
  /** Placeholder for the flag's value; absent for a boolean flag. */
  value?: string
  required: boolean
  description: string
  /** Allowed values, when the flag takes one of a fixed set. */
  choices?: readonly string[]
  /** Section heading in the human help (default "Options"). */
  group?: string
}

export type CliHelpCommand = {
  name: string
  usage: string
  summary: string
  description?: string
  flags: CliHelpFlag[]
  constraints?: string[]
  stdout?: string
  stderr?: string
  exitCodes?: { code: number; meaning: string }[]
  examples?: string[]
  /** How the command's options map onto Agent Protocol requests (exec only). */
  protocol?: {
    method: string
    options: Record<string, string>
    result: string
  }
}

export type CliHelpCatalog = {
  cli: 'noop'
  helpFormat: 1
  usage: string
  notes: string[]
  commands: CliHelpCommand[]
}

const HARNESS_CHOICES = [...DESKTOP_LOCAL_AGENT_IDS]


const GENERIC_EXIT_CODES = [
  { code: 0, meaning: 'success' },
  { code: 1, meaning: 'error' },
  { code: 2, meaning: 'usage error' },
]

const EXEC_FLAGS: CliHelpFlag[] = [
  { name: '--agent', value: '<harness>', required: false, choices: HARNESS_CHOICES, description: 'Harness to run (default: codex).' },
  {
    name: '--bot',
    value: '<id|name>',
    required: false,
    description: 'Run as one of your bots: its harness, account, model, instructions and memory, in its own folder.',
  },
  { name: '-m, --model', value: '<model>', required: false, description: 'Model ref (bare Codex names get codex/openai/).' },
  { name: '-C, --cd', value: '<dir>', required: false, description: 'Working directory of the thread; must exist (default: cwd; not with --bot).' },
  { name: '--json', required: false, description: 'Print Agent Protocol events as JSONL instead of the final message.' },
  { name: '--thread-id-file', value: '<path>', required: false, description: 'Write the thread id before starting the turn.' },
  { name: '--ephemeral', required: false, description: 'Close the thread after this invocation, including on failure. This removes it from the sidebar.' },
  { name: '--remote', value: 'unix://PATH', required: false, description: 'Use the daemon on this socket (never started for you).' },
  { name: '-h, --help', required: false, description: 'Show this help; add --json for the machine-readable catalog.' },
  {
    name: '--output-schema',
    value: '<file|->',
    required: false,
    group: 'Structured output (JSON-only mode)',
    description: 'The final message must be JSON matching this JSON Schema. "-" reads the schema from stdin (then PROMPT must be an argument).',
  },
  {
    name: '--output-schema-json',
    value: '<json>',
    required: false,
    group: 'Structured output (JSON-only mode)',
    description: 'The same, with the schema inline.',
  },
  {
    name: '--output-json',
    required: false,
    group: 'Structured output (JSON-only mode)',
    description: 'The final message must be one JSON value (no schema).',
  },
  {
    name: '--output-pretty',
    required: false,
    group: 'Structured output (JSON-only mode)',
    description: 'Indent the printed JSON (default compact).',
  },
  {
    name: '--output-repair',
    value: '<n>',
    required: false,
    group: 'Structured output (JSON-only mode)',
    description: 'Follow-up turns asking the agent to fix invalid JSON (default 1, 0 disables).',
  },
]

const EXEC_STDOUT =
  'Default: the final agent message. JSON-only mode (--output-schema, --output-schema-json or --output-json): only the final JSON value and a newline. ' +
  'With --json (and without --help): Agent Protocol events as JSONL, ending with the terminal turn.changed; the output constraint still applies, ' +
  'the turn.changed event of the finished turn carries turn.structuredOutput, and a repair turn streams its events too. ' +
  'For Claude, usage.updated reports turn counts in event.usage.last and running counts in event.usage.total.'
const EXEC_STDERR = 'Progress, notices and errors. In JSON-only mode, everything except the final JSON value.'
const EXEC_EXIT_CODES = [
  { code: 0, meaning: 'the turn completed (not that the task succeeded; read the final message)' },
  { code: 1, meaning: 'failed or cancelled, or stopped for an approval or a question (exec cannot answer it)' },
  { code: 2, meaning: 'usage error' },
  {
    code: EXIT_INVALID_OUTPUT,
    meaning: 'the final message was not valid JSON (for the schema) after the repair turns; stdout is empty and the errors are on stderr',
  },
  { code: 130, meaning: 'interrupted' },
]
const EXEC_CONSTRAINTS = [
  '--bot is mutually exclusive with --agent and with -C/--cd.',
  'Pass the prompt as one argument (quote it), or omit it (or pass "-") to read it from stdin.',
  '--output-schema and --output-schema-json are mutually exclusive; a schema must be a JSON object (else exit 2 before any turn starts).',
  '--output-schema - reads the schema from stdin, so PROMPT must then be an argument.',
  '--output-pretty and --output-repair need --output-schema, --output-schema-json or --output-json.',
  '--output-pretty does not apply with --json.',
]
const EXEC_PROTOCOL = {
  method: 'turn/start',
  options: {
    outputSchema: 'JSON Schema object sent as TurnStartRequest.options.outputSchema when --output-schema or --output-schema-json is used',
    outputJson: 'boolean sent as TurnStartRequest.options.outputJson (true for --output-json, and implied by a schema flag)',
  },
  result:
    'On the finished turn, turn.structuredOutput is { mode: "native" | "validated", ok, value?, errors? }. ' +
    'In JSON-only mode stdout is turn.structuredOutput.value.',
}

const BOT_NAME_FLAG: CliHelpFlag = { name: '--name', value: '<name>', required: false, description: 'Bot name.' }
const BOT_HARNESS_FLAG: CliHelpFlag = { name: '--harness', value: '<harness>', required: false, choices: HARNESS_CHOICES, description: 'Harness the bot runs on.' }
const BOT_JSON_FLAG: CliHelpFlag = { name: '--json', required: false, description: 'Print the bot record as JSON.' }
const BOT_OPTIONAL_FLAGS: CliHelpFlag[] = [
  BOT_JSON_FLAG,
  { name: '--harness-config', value: '<file|->', required: false, description: 'Claude tool policy and settings as JSON. Use - for stdin. Replaces the whole configuration.' },
  { name: '--charter', value: '<text>', required: false, description: 'Instructions for the bot.' },
  { name: '--intro', value: '<sentence>', required: false, description: 'One sentence shown beside the bot in the picker; the bot keeps it current from its memory.' },
  { name: '--model', value: '<ref>', required: false, description: 'Model ref.' },
  { name: '--capabilities', value: '<a,b>', required: false, description: 'Comma-separated capability labels.' },
  { name: '--emoji', value: '<e>', required: false, description: 'Avatar emoji.' },
]
const BOT_REF_FLAG: CliHelpFlag = { name: '--bot', value: '<id|name>', required: true, description: 'The bot by id or name.' }
const BOTS_STDERR = 'Errors.'

/**
 * The single source of truth for `noop` help: the human `--help` text and the
 * `--help --json` catalog are both generated from it. `mcp-bridge` is internal and left out.
 */
export const CLI_CATALOG: CliHelpCatalog = {
  cli: 'noop',
  helpFormat: 1,
  usage: 'noop <command> [options]',
  notes: [
    'Run `noop <command> --help` for command options.',
    'Add `--json` to any help command (`noop --help --json`, `noop exec --help --json`) for this machine-readable catalog; `noop --json` alone prints it too.',
    '`noop exec --output-schema <file|->` / `--output-schema-json <json>` / `--output-json` prints only the final JSON value on stdout (progress on stderr).',
  ],
  commands: [
    {
      name: 'app-server',
      usage: 'noop app-server [--listen stdio://]',
      summary: 'Run the Noop App Server daemon in the foreground.',
      description:
        'Runs the Noop App Server daemon: the local runtime host (agent harnesses and the thread store) plus your bots, sidebar and memory, ' +
        'served as JSONL JSON-RPC. Noop Desktop and `noop exec` are its clients; there is one daemon per NOOP_HOME (a second one refuses to start). ' +
        'Transport: unix://~/.noop/run/app-server-<hash of NOOP_HOME>.sock (mode 0600; `noop app-server daemon status` prints it). ' +
        'stdio:// connects stdin/stdout to the NOOP_HOME daemon (started in the background if none runs) and exits when stdin closes.',
      flags: [{ name: '--listen', value: 'stdio://', required: false, description: 'Connect stdin/stdout to the NOOP_HOME daemon instead of running one.' }],
      stdout: 'Nothing, except with --listen stdio:// (the JSONL JSON-RPC connection).',
      stderr: 'The listening socket, logs and errors.',
      constraints: ['The foreground daemon exits 1 when it did not drain before its shutdown deadline; --listen stdio:// exits 0 when stdin closes.'],
      exitCodes: GENERIC_EXIT_CODES,
    },
    {
      name: 'app-server daemon',
      usage: 'noop app-server daemon start|stop|status',
      summary: 'Manage the background daemon.',
      description:
        '`daemon start` starts it in the background (Desktop and `noop exec` do this on their own); `daemon stop` asks it to shut down. ' +
        'While Noop Desktop runs, it starts a new daemon at once; quit Desktop to stop it for good. `daemon status` prints its pid, socket and runtime state.',
      flags: [],
      stdout: 'One status line.',
      stderr: 'Errors.',
      constraints: ['`daemon status` exits 1 when no daemon runs; `daemon stop` exits 0 then.'],
      exitCodes: GENERIC_EXIT_CODES,
    },
    {
      name: 'app-server generate-json-schema',
      usage: 'noop app-server generate-json-schema [--out DIR]',
      summary: 'Print or write the Agent Protocol JSON schema.',
      description: 'Prints the Agent Protocol JSON Schema, or writes DIR/noop-agent-protocol.schema.json. Needs no daemon.',
      flags: [{ name: '--out', value: 'DIR', required: false, description: 'Write DIR/noop-agent-protocol.schema.json instead of printing.' }],
      stdout: 'The schema (without --out).',
      stderr: 'The written path (with --out) and errors.',
      exitCodes: GENERIC_EXIT_CODES,
    },
    {
      name: 'exec',
      usage: 'noop exec [options] [PROMPT]',
      summary: "Run one agent turn headlessly and print the agent's final message.",
      description:
        'Runs one turn on the Noop App Server daemon (started in the background if it is not running) and prints the agent\'s final message. ' +
        'Progress goes to stderr. Reads the prompt from stdin when PROMPT is omitted or is "-".',
      flags: EXEC_FLAGS,
      constraints: EXEC_CONSTRAINTS,
      stdout: EXEC_STDOUT,
      stderr: EXEC_STDERR,
      exitCodes: EXEC_EXIT_CODES,
      examples: [
        'noop exec --agent codex --output-schema schema.json "Is 2+2=4? Set ok."',
        'echo \'{"type":"object"}\' | noop exec --output-schema - "Describe this repo"',
        'noop exec --output-json "List three colors as a JSON array" | jq .',
      ],
      protocol: EXEC_PROTOCOL,
    },
    {
      name: 'exec resume',
      usage: 'noop exec resume <THREAD_ID> [options] [PROMPT]',
      summary: 'Run one more turn on an existing thread.',
      description: 'Runs one more turn on any thread, including one Desktop started. Takes the exec options except --bot (the thread keeps its bot).',
      flags: EXEC_FLAGS.filter((flag) => flag.name !== '--bot'),
      constraints: EXEC_CONSTRAINTS.filter((constraint) => !constraint.startsWith('--bot')),
      stdout: EXEC_STDOUT,
      stderr: EXEC_STDERR,
      exitCodes: EXEC_EXIT_CODES,
      examples: ['noop exec resume <THREAD_ID> --output-json "Now list them as an object keyed by color"'],
      protocol: EXEC_PROTOCOL,
    },
    {
      name: 'usage claude',
      usage: 'noop usage claude [--json]',
      summary: 'Show local Claude plan limits and recent Noop token usage by bot.',
      description: 'Runs the local Claude Code /usage command and shows the last 24 hours of Claude usage recorded in this Noop profile. No model call is made.',
      flags: [{ name: '--json', required: false, description: 'Print usage as JSON with UTC timestamps.' }],
      exitCodes: GENERIC_EXIT_CODES,
    },
    {
      name: 'threads close',
      usage: 'noop threads close <THREAD_ID>',
      summary: 'Close a thread and remove it from the sidebar.',
      flags: [],
      stdout: 'Nothing.',
      stderr: 'Errors.',
      exitCodes: GENERIC_EXIT_CODES,
    },
    {
      name: 'bots list',
      usage: 'noop bots list [--json]',
      summary: 'List your bots.',
      description: 'Bots live in the Noop App Server daemon, shared with Noop Desktop.',
      flags: [{ name: '--json', required: false, description: 'Print the bots as a JSON array.' }],
      stdout: 'One tab-separated line per bot (id, name, harness, model, capabilities), or a JSON array with --json.',
      stderr: BOTS_STDERR,
      exitCodes: GENERIC_EXIT_CODES,
    },
    {
      name: 'bots get',
      usage: 'noop bots get --bot <id|name> [--json]',
      summary: 'Show one bot.',
      flags: [BOT_REF_FLAG, BOT_JSON_FLAG],
      stdout: 'One tab-separated bot line, or the bot record with --json.',
      stderr: BOTS_STDERR,
      exitCodes: GENERIC_EXIT_CODES,
    },
    {
      name: 'bots folder',
      usage: 'noop bots folder --bot <id|name>',
      summary: 'Show the absolute path of the bot workspace.',
      flags: [BOT_REF_FLAG],
      stdout: 'Absolute directory path.',
      stderr: BOTS_STDERR,
      exitCodes: GENERIC_EXIT_CODES,
    },
    {
      name: 'bots create',
      usage: 'noop bots create --name <name> --harness <harness> [--charter <text>] [--intro <sentence>] [--model <ref>] [--capabilities a,b] [--emoji <e>] [--harness-config <file|->] [--json]',
      summary: 'Create a bot.',
      flags: [{ ...BOT_NAME_FLAG, required: true }, { ...BOT_HARNESS_FLAG, required: true }, ...BOT_OPTIONAL_FLAGS],
      stdout: '"Created <id> (<name>, <harness>).", or the bot record with --json.',
      stderr: BOTS_STDERR,
      exitCodes: GENERIC_EXIT_CODES,
    },
    {
      name: 'bots update',
      usage: 'noop bots update --bot <id|name> [--name] [--charter] [--intro] [--harness] [--model] [--capabilities] [--emoji] [--harness-config <file|->] [--json]',
      summary: 'Change a bot.',
      flags: [BOT_REF_FLAG, BOT_NAME_FLAG, BOT_HARNESS_FLAG, ...BOT_OPTIONAL_FLAGS],
      constraints: ['bots update needs at least one of --name, --charter, --intro, --harness, --model, --capabilities, --emoji, --harness-config.'],
      stdout: '"Updated <id> (<name>).", or the bot record with --json.',
      stderr: BOTS_STDERR,
      exitCodes: GENERIC_EXIT_CODES,
    },
    {
      name: 'bots delete',
      usage: 'noop bots delete --bot <id|name>',
      summary: 'Delete a bot.',
      flags: [{ ...BOT_REF_FLAG, description: 'The bot to delete, by id or name.' }],
      stdout: '"Deleted <id> (<name>).", or the bot record with --json.',
      stderr: BOTS_STDERR,
      exitCodes: GENERIC_EXIT_CODES,
    },
    {
      name: 'native-ui',
      usage: 'noop native-ui',
      summary: 'Experimental: open the native Noop UI (Rust + GPUI) on this profile.',
      description:
        'Experimental. Opens the native client from native/ in this repository against the NOOP_HOME daemon (started in the background if it is not running). ' +
        `It runs the binary at $${NATIVE_UI_BIN_ENV}, else ${NATIVE_UI_DEFAULT_BIN}. ` +
        'When there is no binary there, it prints how to build one.',
      flags: [],
      stdout: 'Nothing.',
      stderr: 'Build instructions when the binary is missing, and errors.',
      exitCodes: [
        { code: 0, meaning: 'the native UI exited normally' },
        { code: 1, meaning: 'error, or no binary found' },
        { code: 2, meaning: 'usage error' },
      ],
    },
  ],
}

/** The help catalog for a scope: the whole CLI, or one command and its subcommands. */
export function cliHelpCatalog(scope: string): CliHelpCatalog {
  if (scope === 'root') return CLI_CATALOG
  return { ...CLI_CATALOG, commands: CLI_CATALOG.commands.filter((command) => command.name === scope || command.name.startsWith(`${scope} `)) }
}

const HELP_WIDTH = 78

function wrapText(text: string, width: number, indent = ''): string[] {
  const lines: string[] = []
  let line = ''
  // A bracketed usage group (`[--charter <text>]`) stays on one line.
  for (const word of text.match(/\[[^\]]*\]|\S+/g) ?? []) {
    if (line && indent.length + line.length + 1 + word.length > width) {
      lines.push(indent + line)
      line = word
    } else line = line ? `${line} ${word}` : word
  }
  if (line) lines.push(indent + line)
  return lines
}

/** A two-column list: labels padded to one column, text wrapped beside them. */
function helpTable(rows: [string, string][], minColumn = 0): string[] {
  const column = Math.min(Math.max(minColumn, ...rows.map(([label]) => label.length + 2)), 32)
  const pad = ' '.repeat(2 + column)
  const lines: string[] = []
  for (const [label, text] of rows) {
    const wrapped = wrapText(text, HELP_WIDTH, pad)
    if (label.length + 2 > column) lines.push(`  ${label}`, ...wrapped)
    else lines.push(`  ${label.padEnd(column)}${wrapped[0]!.slice(pad.length)}`, ...wrapped.slice(1))
  }
  return lines
}

function uniqueBy<T>(items: T[], key: (item: T) => string): T[] {
  const seen = new Set<string>()
  return items.filter((item) => (seen.has(key(item)) ? false : (seen.add(key(item)), true)))
}

/** A root help row: the usage, or `<name> [options]` when the usage is too long for the column. */
function rootSynopsis(command: CliHelpCommand) {
  const usage = command.usage.replace(/^noop /, '')
  return usage.length <= 44 ? usage : `${command.name} [options]`
}

/** The human `--help` text for a scope, generated from CLI_CATALOG. */
export function cliHelpText(scope: string): string {
  const catalog = cliHelpCatalog(scope)
  if (scope === 'root') {
    return [
      `Usage: ${catalog.usage}`,
      '',
      'Commands:',
      ...helpTable(catalog.commands.map((command) => [rootSynopsis(command), command.summary])),
      '',
      ...catalog.notes.flatMap((note) => wrapText(note, HELP_WIDTH)),
      '',
    ].join('\n')
  }
  const { commands } = catalog
  const out = commands.flatMap((command, index) => {
    const [first, ...more] = wrapText(command.usage, HELP_WIDTH - 7, '    ')
    return [`${index === 0 ? 'Usage: ' : '       '}${first!.trimStart()}`, ...more.map((line) => `       ${line}`)]
  })
  for (const description of uniqueBy(commands.flatMap((command) => command.description ?? []), (text) => text)) {
    out.push('', ...wrapText(description, HELP_WIDTH))
  }
  const flags = uniqueBy(commands.flatMap((command) => command.flags), (flag) => flag.name)
  for (const group of uniqueBy(flags.map((flag) => flag.group ?? 'Options'), (name) => name)) {
    const rows = flags
      .filter((flag) => (flag.group ?? 'Options') === group)
      // `choices` (the harness ids) stay in the JSON catalog; listed here they would bury the options.
      .map((flag): [string, string] => [flag.value ? `${flag.name} ${flag.value}` : flag.name, flag.description])
    out.push('', `${group}:`, ...helpTable(rows, 24))
  }
  const constraints = uniqueBy(commands.flatMap((command) => command.constraints ?? []), (text) => text)
  if (constraints.length > 0) out.push('', 'Rules:', ...constraints.flatMap((text) => wrapText(text, HELP_WIDTH - 2, '    ').map((line, i) => (i === 0 ? `  - ${line.trimStart()}` : line))))
  for (const stream of ['stdout', 'stderr'] as const) {
    const described = commands.filter((command) => command[stream])
    const distinct = uniqueBy(described, (command) => command[stream]!)
    for (const command of distinct.length === 1 ? distinct : described) {
      out.push('', ...wrapText(`${distinct.length === 1 ? stream : `${stream} of \`${command.name}\``}: ${command[stream]}`, HELP_WIDTH))
    }
  }
  const exitCodes = uniqueBy(commands.flatMap((command) => command.exitCodes ?? []), (code) => `${code.code}`)
  if (exitCodes.length > 0) out.push('', 'Exit codes:', ...helpTable(exitCodes.map((code) => [String(code.code), code.meaning]), 5))
  const examples = commands.flatMap((command) => command.examples ?? [])
  if (examples.length > 0) out.push('', 'Examples:', ...examples.map((example) => `  ${example}`))
  out.push('', 'Add --json to this help command for the machine-readable catalog.', '')
  return out.join('\n')
}

export function cliHelpJson(scope: string): string {
  return `${JSON.stringify(cliHelpCatalog(scope), null, 2)}\n`
}

function helpCommand(scope: string, args: readonly string[]): CliCommand {
  return { kind: 'help', scope, json: args.includes('--json'), text: cliHelpText(scope) }
}

const isHelpFlag = (arg: string) => arg === '-h' || arg === '--help'

export function parseCliArgs(argv: readonly string[]): CliCommand {
  const [command, ...rest] = argv
  // Root `--json` has no other meaning, so `noop --json` alone prints the catalog too.
  if (!command || isHelpFlag(command) || command === 'help' || (command === '--json' && rest.every((arg) => isHelpFlag(arg)))) {
    return helpCommand('root', argv)
  }
  if (command === 'app-server') return parseAppServerArgs(rest)
  if (command === 'exec') return parseExecArgs(rest)
  if (command === 'bots') return parseBotsArgs(rest)
  if (command === 'usage') {
    if (rest.some(isHelpFlag)) return helpCommand('usage claude', rest)
    if (rest[0] !== 'claude' || rest.slice(1).some((arg) => arg !== '--json')) {
      throw new CliUsageError('Usage: noop usage claude [--json]')
    }
    return { kind: 'claude-usage', json: rest.includes('--json') }
  }
  if (command === 'threads') {
    if (rest.some(isHelpFlag)) return helpCommand('threads close', rest)
    if (rest[0] !== 'close' || rest.length !== 2 || !rest[1]) throw new CliUsageError('Usage: noop threads close <THREAD_ID>')
    return { kind: 'threads-close', threadId: rest[1] }
  }
  if (command === 'native-ui') {
    if (rest.some(isHelpFlag)) return helpCommand('native-ui', rest)
    if (rest.length > 0) throw new CliUsageError('Usage: noop native-ui')
    return { kind: 'native-ui' }
  }
  // Internal: the stdio bridge the daemon hands agents that cannot take URL MCP servers.
  if (command === 'mcp-bridge') {
    if (rest.length !== 1) throw new CliUsageError('Usage: noop mcp-bridge <url>')
    return { kind: 'mcp-bridge', url: rest[0]! }
  }
  throw new CliUsageError(`Unknown command: ${command}`)
}

function parseAppServerArgs(args: readonly string[]): CliCommand {
  if (args.some(isHelpFlag)) {
    const sub = args[0] === 'daemon' || args[0] === 'generate-json-schema' ? `app-server ${args[0]}` : 'app-server'
    return helpCommand(sub, args)
  }
  if (args[0] === 'generate-json-schema') {
    let out: string | null = null
    for (let i = 1; i < args.length; i++) {
      const arg = args[i]!
      if (arg === '--out') out = path.resolve(flagValue(args, i++, arg))
      else throw new CliUsageError(`Unknown argument: ${arg}`)
    }
    return { kind: 'generate-json-schema', out }
  }
  if (args[0] === 'daemon') {
    const action = args[1]
    if ((action !== 'start' && action !== 'stop' && action !== 'status') || args.length > 2) {
      throw new CliUsageError('Usage: noop app-server daemon start|stop|status')
    }
    return { kind: 'daemon', action }
  }
  let stdio = false
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!
    if (arg !== '--listen') throw new CliUsageError(`Unknown argument: ${arg}`)
    const value = flagValue(args, i++, arg)
    if (value !== 'stdio://') throw new CliUsageError(`Unsupported listen URL: ${value} (use stdio://).`)
    stdio = true
  }
  return { kind: 'app-server', stdio }
}

function parseExecArgs(args: readonly string[]): CliCommand {
  // Help wins over everything, and `--json` anywhere makes it the JSON catalog (never a turn).
  if (args.some(isHelpFlag)) return helpCommand('exec', args)
  const positionals: string[] = []
  let agent: string | null = null
  let bot: string | null = null
  let model: string | null = null
  let cd: string | null = null
  let json = false
  let remote: string | null = null
  let threadIdFile: string | null = null
  let ephemeral = false
  let schemaFile: string | null = null
  let schemaJson: string | null = null
  let outputJson = false
  let pretty = false
  let repair: string | null = null
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!
    if (arg === '--output-schema') schemaFile = flagValue(args, i++, arg)
    else if (arg === '--output-schema-json') schemaJson = flagValue(args, i++, arg)
    else if (arg === '--output-json') outputJson = true
    else if (arg === '--output-pretty') pretty = true
    else if (arg === '--output-repair') repair = flagValue(args, i++, arg)
    else if (arg === '--agent') agent = flagValue(args, i++, arg)
    else if (arg === '--bot') bot = flagValue(args, i++, arg)
    else if (arg === '-m' || arg === '--model') model = flagValue(args, i++, arg)
    else if (arg === '-C' || arg === '--cd') cd = flagValue(args, i++, arg)
    else if (arg === '--json') json = true
    else if (arg === '--thread-id-file') threadIdFile = flagValue(args, i++, arg)
    else if (arg === '--ephemeral') ephemeral = true
    else if (arg === '--remote') remote = flagValue(args, i++, arg)
    else if (arg.startsWith('-') && arg !== '-') throw new CliUsageError(`Unknown argument: ${arg}`)
    else positionals.push(arg)
  }
  if (agent !== null && bot !== null) throw new CliUsageError('--bot runs on the bot’s own harness; drop --agent.')
  if (cd !== null && bot !== null) throw new CliUsageError('--bot runs in the bot’s own folder; drop -C.')
  const harness = agent ?? 'codex'
  if (!isDesktopLocalAgentId(harness)) throw new CliUsageError(`Unknown agent: ${harness}`)
  if (remote !== null && !/^unix:\/\/./.test(remote)) throw new CliUsageError('--remote must be unix://PATH.')
  let resumeThreadId: string | null = null
  if (positionals[0] === 'resume') {
    positionals.shift()
    resumeThreadId = positionals.shift() ?? null
    if (!resumeThreadId) throw new CliUsageError('exec resume needs a thread id.')
    if (bot !== null) throw new CliUsageError('exec resume keeps the thread’s bot; drop --bot.')
  }
  if (positionals.length > 1) {
    throw new CliUsageError('Pass the prompt as one argument (quote it).')
  }
  const prompt = positionals[0] ?? null
  if (schemaFile !== null && schemaJson !== null) {
    throw new CliUsageError('Pass one of --output-schema and --output-schema-json.')
  }
  let schema: ExecOutputSchemaSource | null = null
  if (schemaJson !== null) schema = { kind: 'inline', schema: parseOutputSchema(schemaJson, '--output-schema-json') }
  else if (schemaFile === '-') {
    if (prompt === null || prompt === '-') {
      throw new CliUsageError('--output-schema - reads the schema from stdin, so pass the prompt as an argument.')
    }
    schema = { kind: 'stdin' }
  } else if (schemaFile !== null) schema = { kind: 'file', path: path.resolve(schemaFile) }
  const jsonOnly = schema !== null || outputJson
  if (!jsonOnly && (pretty || repair !== null)) {
    throw new CliUsageError('--output-pretty and --output-repair need --output-schema, --output-schema-json or --output-json.')
  }
  if (pretty && json) throw new CliUsageError('--output-pretty does not apply with --json (stdout is the event JSONL).')
  if (repair !== null && !/^\d+$/.test(repair)) throw new CliUsageError('--output-repair needs a whole number (0 disables).')
  return {
    kind: 'exec',
    prompt,
    resumeThreadId,
    agent: harness,
    bot,
    model,
    cd: cd === null ? null : path.resolve(cd),
    json,
    remote,
    threadIdFile,
    ephemeral,
    output: jsonOnly ? { schema, pretty, repair: repair === null ? 1 : Number(repair) } : null,
  }
}

/** A JSON Schema must be a JSON object; anything else is a usage error. */
export function parseOutputSchema(text: string, source: string): Record<string, unknown> {
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch (error) {
    throw new CliUsageError(`${source}: not valid JSON (${error instanceof Error ? error.message : String(error)}).`)
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new CliUsageError(`${source}: a JSON Schema must be a JSON object.`)
  }
  return value as Record<string, unknown>
}

function parseBotsArgs(args: readonly string[]): CliCommand {
  const [action, ...rest] = args
  if (!action || isHelpFlag(action) || rest.some(isHelpFlag)) {
    const known = action && ['list', 'create', 'update', 'get', 'folder', 'delete'].includes(action)
    return helpCommand(known ? `bots ${action}` : 'bots', args)
  }
  const flags: BotFlags = {}
  let bot: string | null = null
  let json = false
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i]!
    if (arg === '--json' && ['list', 'get', 'create', 'update'].includes(action)) json = true
    else if ((action === 'create' || action === 'update') && arg === '--harness-config') flags.harnessConfigFile = flagValue(rest, i++, arg)
    else if (arg === '--bot' && action !== 'list' && action !== 'create') bot = flagValue(rest, i++, arg)
    else if ((action === 'create' || action === 'update') && arg === '--name') flags.name = flagValue(rest, i++, arg)
    else if ((action === 'create' || action === 'update') && arg === '--charter') flags.charter = flagValue(rest, i++, arg)
    else if ((action === 'create' || action === 'update') && arg === '--intro') flags.intro = flagValue(rest, i++, arg)
    else if ((action === 'create' || action === 'update') && arg === '--harness') flags.harness = flagValue(rest, i++, arg)
    else if ((action === 'create' || action === 'update') && arg === '--model') flags.model = flagValue(rest, i++, arg)
    else if ((action === 'create' || action === 'update') && arg === '--emoji') flags.emoji = flagValue(rest, i++, arg)
    else if ((action === 'create' || action === 'update') && arg === '--capabilities') {
      flags.capabilities = flagValue(rest, i++, arg)
        .split(',')
        .map((value) => value.trim())
        .filter(Boolean)
    } else throw new CliUsageError(`Unknown argument: ${arg}`)
  }
  if (flags.harness !== undefined && !isDesktopLocalAgentId(flags.harness)) {
    throw new CliUsageError(`Unknown harness: ${flags.harness}`)
  }
  if (action === 'list') return { kind: 'bots-list', json }
  if (action === 'create') {
    if (!flags.name || !flags.harness) throw new CliUsageError('bots create needs --name and --harness.')
    return { kind: 'bots-create', flags, json }
  }
  if (action === 'update' || action === 'delete' || action === 'get' || action === 'folder') {
    if (!bot) throw new CliUsageError(`bots ${action} needs --bot <id|name>.`)
    if (action === 'get') return { kind: 'bots-get', bot, json }
    if (action === 'folder') return { kind: 'bots-folder', bot }
    if (action === 'delete') return { kind: 'bots-delete', bot }
    if (Object.keys(flags).length === 0) {
      throw new CliUsageError('bots update needs at least one of --name, --charter, --intro, --harness, --model, --capabilities, --emoji, --harness-config.')
    }
    return { kind: 'bots-update', bot, flags, json }
  }
  throw new CliUsageError(`Unknown bots command: ${action}`)
}

function flagValue(args: readonly string[], index: number, flag: string) {
  const value = args[index + 1]
  if (value === undefined) throw new CliUsageError(`${flag} needs a value.`)
  return value
}

const TERMINAL_TURN_STATUSES = new Set(['completed', 'interrupted', 'failed', 'cancelled'])

export function exitCodeForTurnStatus(status: string): number {
  if (status === 'completed') return 0
  if (status === 'interrupted') return 130
  return 1
}

/** Codex model refs are `codex/openai/<model>`; accept a bare Codex model name too. */
function normalizeModelRef(agent: DesktopLocalAgentId, model: string | null) {
  if (!model) return null
  return agent === 'codex' && !model.includes('/') ? `codex/openai/${model}` : model
}

function claudeUsageText(usage: ClaudeUsage) {
  const window = (value: ClaudeUsage['fiveHour']) => value
    ? `${value.usedPercent}% used · resets ${new Date(value.resetsAt).toLocaleString()}`
    : 'unavailable'
  return [
    `Claude Code · local CLI · ${usage.planTier?.replaceAll('_', ' ') ?? usage.subscriptionType ?? 'plan unavailable'}`,
    `5-hour   ${window(usage.fiveHour)}`,
    `Weekly   ${window(usage.weekly)}`,
    usage.fetchedAt ? `Claude snapshot ${new Date(usage.fetchedAt).toLocaleString()}` : 'No matching Claude snapshot.',
    ...(usage.refreshFailed ? ['Claude could not refresh usage.'] : []),
    `Noop · last 24h · ${usage.recent.totalTokens.toLocaleString()} tokens including cache reads`,
    ...usage.recent.bots.map((row) =>
      `  ${row.botId ?? 'Direct sessions'}  ${row.totalTokens.toLocaleString()} total · ${row.cachedInputTokens.toLocaleString()} cache read · ${row.outputTokens.toLocaleString()} output`),
  ].join('\n') + '\n'
}

export async function main(argv: readonly string[]): Promise<number> {
  try {
    const command = parseCliArgs(argv)
    if (command.kind === 'help') {
      process.stdout.write(command.json ? cliHelpJson(command.scope) : command.text)
      return 0
    }
    if (command.kind === 'generate-json-schema') {
      await generateJsonSchema(command.out)
      return 0
    }
    if (command.kind === 'mcp-bridge') return await runMcpBridge(command.url)
    const home = resolveNoopHome({ env: process.env, homePath: os.homedir() })
    if (command.kind === 'claude-usage') {
      const client = await connectDaemon(home, null)
      try {
        const usage = await client.request('usage/claude', {})
        process.stdout.write(command.json ? JSON.stringify(usage, null, 2) + '\n' : claudeUsageText(usage))
        return 0
      } finally {
        client.close()
      }
    }
    if (command.kind === 'app-server') return await runAppServer(home, command.stdio)
    if (command.kind === 'daemon') return await runDaemonCommand(home, command.action)
    if (command.kind === 'exec') return await runExec(home, command)
    if (command.kind === 'native-ui') return await runNativeUi(home)
    if (command.kind === 'threads-close') {
      const client = await connectDaemon(home, null)
      try {
        await initializeExecClient(client)
        await closeThread(client, command.threadId)
        return 0
      } finally {
        client.close()
      }
    }
    return await runBotsCommand(home, command)
  } catch (error) {
    process.stderr.write(`noop: ${error instanceof Error ? error.message : String(error)}\n`)
    return error instanceof CliUsageError ? 2 : 1
  }
}

/** `noop native-ui`: the experimental native client on the NOOP_HOME daemon's socket. */
async function runNativeUi(home: NoopHome): Promise<number> {
  const bin = resolveNativeUiBin()
  if (!existsSync(bin)) {
    process.stderr.write(
      `noop: no native UI binary at ${bin}.\n` +
        'Build it from this repository (see native/README.md):\n' +
        '  cd native && CARGO_TARGET_DIR=~/Library/Caches/agent-builds/noop-native/target cargo build --release -p noop_ui --bin noop_native\n' +
        `or set ${NATIVE_UI_BIN_ENV} to the binary's path.\n`
    )
    return 1
  }
  ;(await connectDaemon(home, null)).close()
  const child = spawn(bin, ['--socket', home.run.appServerSocket], { stdio: 'inherit' })
  return await new Promise<number>((resolve, reject) => {
    child.once('error', reject)
    child.once('exit', (code) => resolve(code ?? 1))
  })
}

async function generateJsonSchema(out: string | null) {
  // A static require, so esbuild bundles the schema into the packaged CLI.
  const schema = `${JSON.stringify(require('../../../agent-protocol/src/generated/protocol.schema.json'), null, 2)}\n`
  if (!out) {
    process.stdout.write(schema)
    return
  }
  await mkdir(out, { recursive: true })
  const target = path.join(out, 'noop-agent-protocol.schema.json')
  await writeFile(target, schema)
  process.stderr.write(`Wrote ${target}\n`)
}

/** `noop app-server`: the daemon in the foreground; stdio:// is a connection to the NOOP_HOME daemon. */
async function runAppServer(home: NoopHome, stdio: boolean): Promise<number> {
  if (stdio) return await proxyStdio(home)
  // Desktop starts its daemon with discovery off: only Desktop configures it.
  const discovery = process.env.NOOP_APP_SERVER_DISCOVERY !== '0'
  delete process.env.NOOP_APP_SERVER_DISCOVERY
  // A stray rejection is logged, not a crash that ends every running turn.
  process.on('unhandledRejection', (reason) => console.error('[app-server] unhandled rejection', reason))
  let daemon
  try {
    daemon = await startAppServerDaemon({
      home,
      ...(discovery ? { discoverRuntimeConfig: () => discoverRuntimeConfig(home) } : {}),
    })
  } catch (error) {
    if (error instanceof DaemonAlreadyRunningError) {
      throw new Error(`${error.message} Stop it with \`noop app-server daemon stop\` first.`)
    }
    throw error
  }
  process.on('SIGINT', () => void daemon.close('sigint'))
  process.on('SIGTERM', () => void daemon.close('sigterm'))
  process.stderr.write(`noop app-server (pid ${process.pid}, build ${NOOP_BUILD_VERSION}) listening on unix://${daemon.socketPath}\n`)
  // close() is bounded by the shutdown deadline; whatever still runs ends with this process.
  const { drained } = await daemon.closed
  return drained ? 0 : 1
}

/** `--listen stdio://`: stdin and stdout become one more connection to the NOOP_HOME daemon, like `codex app-server proxy`. */
async function proxyStdio(home: NoopHome): Promise<number> {
  ;(await connectDaemon(home, null)).close()
  const socket = net.connect(home.run.appServerSocket)
  await new Promise<void>((resolve, reject) => {
    socket.once('connect', resolve)
    socket.once('error', reject)
  })
  socket.on('error', () => undefined)
  let stdinEnded = false
  process.stdin.once('end', () => {
    stdinEnded = true
  })
  process.stdin.pipe(socket)
  socket.pipe(process.stdout)
  await new Promise<void>((resolve) => socket.once('close', () => resolve()))
  return stdinEnded ? 0 : 1
}

/** How a client starts the daemon in the background: this same CLI entry, `app-server` on the NOOP_HOME socket. */
function cliDaemonLaunch(): AppServerLaunch {
  return {
    command: process.execPath,
    args: [...process.execArgv, process.argv[1]!, 'app-server'],
    // bin.ts dropped it from this process; an Electron execPath needs it to run as Node (plain node ignores it).
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
  }
}

async function connectDaemon(home: NoopHome, remote: string | null): Promise<AppServerClient> {
  if (remote) {
    const socketPath = path.resolve(remote.slice('unix://'.length))
    try {
      return await AppServerClient.connect(socketPath)
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code === 'ENOENT' || code === 'ECONNREFUSED') {
        throw new Error(
          `No noop app-server is listening on ${socketPath}.`
        )
      }
      throw error
    }
  }
  return await connectOrStartAppServer({
    socketPath: home.run.appServerSocket,
    logFile: home.run.appServerLog,
    launch: cliDaemonLaunch,
    version: NOOP_BUILD_VERSION,
  })
}

async function runDaemonCommand(home: NoopHome, action: 'start' | 'stop' | 'status'): Promise<number> {
  const socketPath = home.run.appServerSocket
  if (action === 'start') {
    const client = await connectDaemon(home, null)
    const status = await client.request('daemon/status', {})
    client.close()
    process.stdout.write(`noop app-server running (pid ${status.pid}) on unix://${status.socketPath}\n`)
    return 0
  }
  let client: AppServerClient
  try {
    client = await AppServerClient.connect(socketPath)
  } catch {
    process.stdout.write(`noop app-server is not running (no daemon on unix://${socketPath}).\n`)
    return action === 'status' ? 1 : 0
  }
  if (action === 'status') {
    const status = await client.request('daemon/status', {})
    client.close()
    const runtime =
      status.runtime.state === 'unconfigured'
        ? 'not started'
        : `${status.runtime.state} (${CONFIGURED_BY[status.runtime.configuredBy]})${
            status.runtime.state === 'failed' ? `: ${status.runtime.message}` : ''
          }`
    process.stdout.write(
      `noop app-server running (pid ${status.pid}) on unix://${status.socketPath}\nbuild: ${status.version}\nruntime: ${runtime}\nclients: ${status.connections}\n`
    )
    return 0
  }
  const { pid } = await client.request('daemon/status', {})
  if (!(await shutdownAppServerDaemon(client))) {
    client.close()
    process.stderr.write(`noop: the app-server (pid ${pid}) did not stop in time.\n`)
    return 1
  }
  process.stdout.write(
    `noop app-server (pid ${pid}) stopped. If Noop Desktop is running, it starts a new one; quit Desktop to stop it for good.\n`
  )
  return 0
}

export type ProtocolItem = {
  itemId: string
  turnId: string
  type: string
  status?: string
  text?: string
  phase?: string
  command?: string
  changes?: Array<{ path?: { path?: string } | string }>
  tool?: { name?: string; displayName?: string }
  arguments?: unknown
  query?: string
}

/** Cursor's file-writing tools: the universal CLI driver keeps them as toolCall items with the tool's args. */
const CURSOR_FILE_EDIT_TOOLS = new Set(['editToolCall', 'writeToolCall'])

type WatchedEvent = AgentProtocolEvent & {
  event: {
    type: string
    turn?: {
      turnId: string
      status: string
      error?: { message: string }
      items?: ProtocolItem[]
      structuredOutput?: AgentTurnStructuredOutput
    }
    item?: ProtocolItem
    warning?: { message: string; severity: string }
    approval?: {
      status: string
      autoReview?: { status: string }
      action?: { type: string; command?: string; host?: string; tool?: { name?: string } }
    }
    request?: { status: string; autoResolutionMs?: number; questions?: Array<{ header?: string; prompt?: string }> }
  }
}

/**
 * The approval or question a turn now waits on, which `noop exec` has no one
 * to answer; null for every other event. One that resolves on its own (an
 * auto-review in progress, an input request with a timeout) is not one.
 */
export function unanswerableRequest(event: WatchedEvent['event']): string | null {
  const { approval, request } = event
  if (event.type === 'approval.changed' && approval?.status === 'pending' && approval.autoReview?.status !== 'inProgress') {
    const action = approval.action
    const what =
      action?.type === 'command' ? `run \`${action.command ?? ''}\`` :
      action?.type === 'networkAccess' ? `reach ${action.host ?? 'the network'}` :
      action?.type === 'toolCall' ? `call ${action.tool?.name ?? 'a tool'}` :
      action?.type === 'fileChange' ? 'change files' :
      (action?.type ?? 'continue')
    return `the agent needs approval to ${what}`
  }
  if (event.type === 'userInput.changed' && request?.status === 'pending' && request.autoResolutionMs === undefined) {
    const asked = (request.questions ?? []).map((question) => question.prompt || question.header).filter(Boolean)
    return `the agent asked: ${asked.join(' / ') || '(a question with no text)'}`
  }
  return null
}

const CONFIGURED_BY: Record<RuntimeConfigSource, string> = {
  desktop: 'configured by Noop Desktop',
  discovered: 'configured from local harness discovery',
}

/** Why `noop exec` stopped watching before the turn finished, in the user's words. */
const UNFINISHED_TURN_MESSAGES: Record<WatchOutcome, string> = {
  'runtime-restarted': 'The runtime restarted (Noop Desktop reconfigured it) before the turn finished.',
  'runtime-stopped': 'The runtime was stopped before the turn finished.',
  'daemon-shutdown': 'The noop app-server shut down (Noop Desktop quit or `noop app-server daemon stop`) before the turn finished.',
  'connection-closed': 'The connection to the noop app-server closed before the turn finished.',
}

/** One stderr line per command, file edit, tool call or search, the first time the item shows up. */
export function progressLine(item: ProtocolItem): string | null {
  if (item.type === 'commandExecution' && item.command) return `$ ${item.command}`
  if (item.type === 'fileChange') {
    const paths = (item.changes ?? [])
      .map((change) => (typeof change.path === 'string' ? change.path : change.path?.path))
      .filter((value): value is string => Boolean(value))
    return paths.length > 0 ? `edit ${paths.join(', ')}` : null
  }
  if (item.type === 'toolCall' && item.tool?.name && CURSOR_FILE_EDIT_TOOLS.has(item.tool.name)) {
    const args = item.arguments
    const filePath = typeof args === 'object' && args !== null && 'path' in args ? args.path : undefined
    if (typeof filePath === 'string' && filePath) return `edit ${filePath}`
  }
  if (item.type === 'toolCall' && item.tool?.name) return `tool ${item.tool.displayName ?? item.tool.name}`
  if (item.type === 'webSearch') return item.query ? `search ${item.query}` : 'search'
  return null
}

async function readBot(client: Pick<AppServerClient, 'request'>, ref: string): Promise<BotRecord> {
  const { bots } = await client.request('bot/list', {})
  const trimmed = ref.trim()
  const bot =
    bots.find((candidate) => candidate.botId === trimmed && !candidate.temporary) ??
    bots.find((candidate) => candidate.name.toLowerCase() === trimmed.toLowerCase() && !candidate.temporary)
  if (!bot) throw new Error(`No bot "${ref}". See \`noop bots list\`.`)
  return bot
}

async function runExec(home: NoopHome, command: Extract<CliCommand, { kind: 'exec' }>): Promise<number> {
  if (command.cd !== null) {
    const entry = await stat(command.cd).catch(() => null)
    if (!entry) throw new CliUsageError(`-C ${command.cd}: no such directory.`)
    if (!entry.isDirectory()) throw new CliUsageError(`-C ${command.cd}: not a directory.`)
  }
  const outputSchema = await loadOutputSchema(command.output?.schema ?? null)
  const prompt = command.prompt === null || command.prompt === '-' ? await readStdin() : command.prompt
  if (!prompt.trim()) throw new CliUsageError('No prompt provided.')

  const client = await connectDaemon(home, command.remote)
  try {
    return await runExecSession(client, command, prompt, outputSchema, {
      stdout: (text) => process.stdout.write(text),
      stderr: (text) => process.stderr.write(text),
    })
  } finally {
    client.close()
  }
}

async function loadOutputSchema(source: ExecOutputSchemaSource | null): Promise<Record<string, unknown> | null> {
  if (!source) return null
  if (source.kind === 'inline') return source.schema
  if (source.kind === 'stdin') return parseOutputSchema(await readStdin(), '--output-schema -')
  const text = await readFile(source.path, 'utf8').catch((error: NodeJS.ErrnoException) => {
    throw new CliUsageError(`--output-schema ${source.path}: ${error.code === 'ENOENT' ? 'no such file' : error.message}.`)
  })
  return parseOutputSchema(text, `--output-schema ${source.path}`)
}

/** What `noop exec` needs from its daemon connection; AppServerClient, or a fake in tests. */
export type ExecClient = Pick<AppServerClient, 'agentRequest' | 'notify' | 'request' | 'watchEvents'>
export type ExecIo = { stdout(text: string): void; stderr(text: string): void }

type SettledTurn =
  | { kind: 'blocked'; reason: string }
  | {
      kind: 'final'
      status: string
      error?: { message: string }
      message?: ProtocolItem
      structuredOutput?: AgentTurnStructuredOutput
    }

export type StructuredResult = { ok: true; value: unknown } | { ok: false; errors: string[] }

/**
 * The JSON result of a JSON-only turn: the runtime's `turn.structuredOutput`
 * when it holds a value, otherwise our own parse and validation of the final
 * message (a runtime that does not annotate turns, or one that found it invalid).
 */
export async function resolveStructuredResult(
  structuredOutput: AgentTurnStructuredOutput | undefined,
  messageText: string | undefined,
  schema: Record<string, unknown> | null
): Promise<StructuredResult> {
  if (structuredOutput?.ok && 'value' in structuredOutput) return { ok: true, value: structuredOutput.value }
  // An ES module: this CommonJS file loads it with import(), like daemon.ts loads the runtime host.
  const { extractJsonValue, validateStructuredOutput } = await import('@noop-build/agent-runtime-contracts/structured-output')
  const extracted = extractJsonValue(messageText ?? '')
  const local: StructuredResult = !extracted.ok
    ? { ok: false, errors: [extracted.error] }
    : (() => {
        const validation = validateStructuredOutput(extracted.value, schema ?? undefined)
        return validation.ok ? { ok: true as const, value: extracted.value } : { ok: false as const, errors: validation.errors }
      })()
  if (local.ok) return local
  const runtimeErrors = structuredOutput && !structuredOutput.ok ? structuredOutput.errors ?? [] : []
  return { ok: false, errors: runtimeErrors.length > 0 ? runtimeErrors : local.errors }
}

async function initializeExecClient(client: ExecClient) {
  await client.agentRequest('initialize', {
    protocolVersion: '1',
    clientInfo: { name: 'noop-exec', title: 'Noop exec', version: '0.1.0' },
  })
  client.notify('initialized', {})
}

async function closeThread(client: ExecClient, threadId: string) {
  await client.agentRequest('thread/close', { threadId, idempotencyKey: randomUUID() })
}

export async function runExecSession(
  client: ExecClient,
  command: Extract<CliCommand, { kind: 'exec' }>,
  prompt: string,
  outputSchema: Record<string, unknown> | null,
  io: ExecIo
): Promise<number> {
  await initializeExecClient(client)
  const bot = command.bot ? await readBot(client, command.bot) : null
  const agent = bot ? toLocalAgent(bot.harness) : command.agent
  // A superseded model is never sent. The daemon's App Server applies the
  // NOOP_TEST_MODEL_CAP test cap to this thread like any other.
  const modelRef = resolveUnblockedModelRef(
    agent,
    normalizeModelRef(agent, command.model) ?? bot?.modelRef ?? null,
    [],
    []
  )
  let threadId: string
  let cursor: string | undefined
  if (command.resumeThreadId) {
    threadId = (
      await client.agentRequest<{ threadId: string }>('thread/resume', {
        threadId: command.resumeThreadId,
        idempotencyKey: randomUUID(),
      })
    ).threadId
    cursor = (await client.agentRequest<{ cursor: string | null }>('events/subscribe', { threadId })).cursor ?? undefined
  } else {
    threadId = (
      await client.agentRequest<{ threadId: string }>('thread/start', {
        // A bot runs in its own project and folder, on the account the daemon picks for it.
        ...(bot ? {} : { cwd: command.cd ?? process.cwd() }),
        // The daemon picks the account: the bot's, or the harness's default.
        ...(bot ? { botId: bot.botId } : { harness: agent }),
        ...(modelRef ? { modelRef } : {}),
        idempotencyKey: randomUUID(),
      })
    ).threadId
  }
  if (!command.json) io.stderr(`thread ${threadId}${bot ? ` (bot ${bot.name})` : ''}\n`)
  const output = command.output
  const options = {
    ...(modelRef ? { modelRef } : {}),
    ...(output ? { outputJson: true, ...(outputSchema ? { outputSchema } : {}) } : {}),
  }

  let turnId: string | null = null
  let interrupting = false
  const onSigint = () => {
    if (interrupting || !turnId) process.exit(130)
    interrupting = true
    void client
      .agentRequest('turn/interrupt', { threadId, turnId, idempotencyKey: randomUUID() })
      .catch(() => process.exit(130))
  }
  process.on('SIGINT', onSigint)
  try {
    if (command.threadIdFile !== null) await writeFile(command.threadIdFile, threadId + '\n')
    let text = prompt
    let repairsLeft = output?.repair ?? 0
    for (;;) {
      turnId = (
        await client.agentRequest<{ turnId: string }>('turn/start', {
          threadId,
          input: { schemaVersion: '1', parts: [{ type: 'text', text }] },
          ...(Object.keys(options).length > 0 ? { options } : {}),
          idempotencyKey: randomUUID(),
        })
      ).turnId
      const settled = await watchTurn(client, io, command.json, threadId, turnId, cursor)
      if (settled.kind === 'blocked') {
        io.stderr(`noop: ${settled.reason}; exec cannot answer it, so the turn is interrupted.\n`)
        await Promise.race([
          client.agentRequest('turn/interrupt', { threadId, turnId, idempotencyKey: randomUUID() }).catch(() => undefined),
          new Promise((resolve) => setTimeout(resolve, 5_000).unref()),
        ])
        return 1
      }
      const failure = settled.status === 'completed' ? null : `turn ${settled.status}${settled.error ? `: ${settled.error.message}` : ''}\n`
      if (failure) io.stderr(failure)
      if (!output) {
        if (!command.json && settled.message?.text) io.stdout(`${settled.message.text}\n`)
        return exitCodeForTurnStatus(settled.status)
      }
      // JSON-only mode: a turn that did not complete prints nothing on stdout.
      if (failure) return exitCodeForTurnStatus(settled.status)
      const result = await resolveStructuredResult(settled.structuredOutput, settled.message?.text, outputSchema)
      if (result.ok) {
        if (!command.json) io.stdout(`${JSON.stringify(result.value, null, output.pretty ? 2 : undefined)}\n`)
        return 0
      }
      if (repairsLeft <= 0) {
        io.stderr(`noop: the final message is not valid JSON${outputSchema ? ' for the schema' : ''}:\n`)
        for (const error of result.errors) io.stderr(`  ${error}\n`)
        return EXIT_INVALID_OUTPUT
      }
      repairsLeft--
      io.stderr(`noop: the final message is not valid JSON (${result.errors.join('; ')}); asking the agent to fix it.\n`)
      // Only events after this point belong to the repair turn.
      cursor = (await client.agentRequest<{ cursor: string | null }>('events/subscribe', { threadId })).cursor ?? undefined
      const { buildRepairPrompt } = await import('@noop-build/agent-runtime-contracts/structured-output')
      text = buildRepairPrompt(result.errors, outputSchema ?? undefined)
    }
  } finally {
    process.off('SIGINT', onSigint)
    if (command.ephemeral) await closeThread(client, threadId)
  }
}

/** Streams the thread's events from `cursor` until `turnId` finishes or stops on a request exec cannot answer. */
async function watchTurn(
  client: ExecClient,
  io: ExecIo,
  json: boolean,
  threadId: string,
  turnId: string,
  cursor: string | undefined
): Promise<SettledTurn> {
  const messages = new Map<string, ProtocolItem>()
  const reported = new Set<string>()
  const collect = (item: ProtocolItem | undefined) => {
    if (item?.type === 'agentMessage' && item.turnId === turnId) messages.set(item.itemId, item)
  }
  let final: { status: string; error?: { message: string }; structuredOutput?: AgentTurnStructuredOutput } | null = null
  let blocked: string | null = null
  const stop = new AbortController()
  const outcome = await client.watchEvents({
    threadId,
    ...(cursor ? { cursor } : {}),
    signal: stop.signal,
    onEvents: ({ events }) => {
      for (const entry of events as WatchedEvent[]) {
        if (final || blocked) return
        const event = entry.event
        if (json) io.stdout(`${JSON.stringify(entry)}\n`)
        blocked = unanswerableRequest(event)
        if (blocked) {
          stop.abort()
          return
        }
        if (event.type === 'item.changed' && event.item) {
          collect(event.item)
          const line = event.item.turnId === turnId && !reported.has(event.item.itemId) ? progressLine(event.item) : null
          if (line && !json) {
            reported.add(event.item.itemId)
            io.stderr(`${line}\n`)
          }
        }
        if (event.type === 'warning.raised' && event.warning && !json) {
          io.stderr(`warning: ${event.warning.message}\n`)
        }
        if (event.type === 'turn.changed' && event.turn?.turnId === turnId && TERMINAL_TURN_STATUSES.has(event.turn.status)) {
          for (const item of event.turn.items ?? []) collect(item)
          final = {
            status: event.turn.status,
            ...(event.turn.error ? { error: event.turn.error } : {}),
            ...(event.turn.structuredOutput ? { structuredOutput: event.turn.structuredOutput } : {}),
          }
          // The terminal turn event is the last thing this turn prints.
          stop.abort()
          return
        }
      }
    },
  })
  if (blocked) return { kind: 'blocked', reason: blocked }
  if (!final) throw new Error(UNFINISHED_TURN_MESSAGES[outcome])
  const settled = final as { status: string; error?: { message: string }; structuredOutput?: AgentTurnStructuredOutput }
  const all = [...messages.values()]
  const message = all.filter((item) => item.phase === 'final').at(-1) ?? all.at(-1)
  return { kind: 'final', ...settled, ...(message ? { message } : {}) }
}

function toLocalAgent(harness: string): DesktopLocalAgentId {
  if (!isDesktopLocalAgentId(harness)) throw new Error(`This bot runs on ${harness}, which this CLI cannot run.`)
  return harness
}

export function formatBotListLine(bot: BotRecord): string {
  const model = bot.modelRef ?? '-'
  const labels = bot.capabilities.length > 0 ? bot.capabilities.join(',') : '-'
  return `${bot.botId}\t${bot.name}\t${bot.harness}\t${model}\t${labels}`
}

async function runBotsCommand(
  home: NoopHome,
  command: Extract<CliCommand, { kind: 'bots-list' | 'bots-get' | 'bots-folder' | 'bots-create' | 'bots-update' | 'bots-delete' }>
): Promise<number> {
  const client = await connectDaemon(home, null)
  try {
    if (command.kind === 'bots-list') {
      const { bots } = await client.request('bot/list', {})
      const visible = bots.filter((bot) => !bot.temporary)
      if (command.json) {
        process.stdout.write(`${JSON.stringify(visible, null, 2)}\n`)
      } else if (visible.length === 0) {
        process.stdout.write('No bots yet. Create one with `noop bots create --name <name> --harness <harness>`.\n')
      } else {
        for (const bot of visible) {
          process.stdout.write(`${formatBotListLine(bot)}\n`)
        }
      }
      return 0
    }
    const configFile = 'flags' in command ? command.flags.harnessConfigFile : undefined
    const config: Pick<CreateBotInput, 'harnessConfig'> = {}
    if (configFile !== undefined) {
      const text = configFile === '-' ? await readStdin() : await readFile(configFile, 'utf8')
      try {
        config.harnessConfig = JSON.parse(text)
      } catch {
        throw new CliUsageError('--harness-config needs valid JSON.')
      }
    }
    if (command.kind === 'bots-create') {
      const bot = await client.request('bot/create', { input: { ...createInput(command.flags), ...config } })
      if (command.json) process.stdout.write(JSON.stringify(bot) + '\n')
      else process.stdout.write(`Created ${bot.botId} (${bot.name}, ${bot.harness}).\n`)
      return 0
    }
    const bot = await readBot(client, command.bot)
    if (command.kind === 'bots-get') {
      process.stdout.write((command.json ? JSON.stringify(bot) : formatBotListLine(bot)) + '\n')
      return 0
    }
    if (command.kind === 'bots-folder') {
      const { root } = await client.request('bot/folder', { botId: bot.botId })
      process.stdout.write(root + '\n')
      return 0
    }
    if (command.kind === 'bots-delete') {
      await client.request('bot/delete', { botId: bot.botId })
      process.stdout.write(`Deleted ${bot.botId} (${bot.name}).\n`)
      return 0
    }
    const updated = await client.request('bot/update', { botId: bot.botId, patch: { ...updatePatch(command.flags), ...config } })
    if (command.json) process.stdout.write(JSON.stringify(updated) + '\n')
    else process.stdout.write(`Updated ${updated.botId} (${updated.name}).\n`)
    return 0
  } finally {
    client.close()
  }
}

function createInput(flags: BotFlags): CreateBotInput {
  return {
    name: flags.name!,
    charter: flags.charter ?? '',
    harness: flags.harness as CreateBotInput['harness'],
    modelRef: flags.model ?? null,
    capabilities: flags.capabilities ?? [],
    ...(flags.intro ? { intro: flags.intro } : {}),
    ...(flags.emoji ? { emoji: flags.emoji } : {}),
    createdBy: 'user',
  }
}

function updatePatch(flags: BotFlags): UpdateBotPatch {
  return {
    ...(flags.name !== undefined ? { name: flags.name } : {}),
    ...(flags.charter !== undefined ? { charter: flags.charter } : {}),
    ...(flags.intro !== undefined ? { intro: flags.intro } : {}),
    ...(flags.harness !== undefined ? { harness: flags.harness as UpdateBotPatch['harness'] } : {}),
    ...(flags.model !== undefined ? { modelRef: flags.model } : {}),
    ...(flags.capabilities !== undefined ? { capabilities: flags.capabilities } : {}),
    ...(flags.emoji !== undefined ? { emoji: flags.emoji } : {}),
  }
}

async function readStdin() {
  if (process.stdin.isTTY) throw new CliUsageError('No prompt provided.')
  let text = ''
  process.stdin.setEncoding('utf8')
  for await (const chunk of process.stdin) text += chunk
  return text
}
