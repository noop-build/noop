import { isPlainObject, parseJsonc } from '@noop-build/unified-agent-runtime/unifier'

/** A server read from a paste, values included; the user still picks which env values are secret. */
export type McpPasteCandidate = {
  name: string
  transport:
    | { type: 'stdio'; command: string; args: string[]; env: Record<string, string> }
    | { type: 'http'; url: string; headers: Record<string, string> }
}

export type McpPasteRefusal =
  | 'mcp_paste_empty'
  | 'mcp_paste_unrecognized'
  | 'mcp_paste_invalid_json'
  | 'mcp_paste_missing_name'
  | 'mcp_paste_missing_command'
  /** SSE and WebSocket servers: Noop runs streamable HTTP and command servers only. */
  | 'mcp_paste_transport_unsupported'
  /** A value the agent fills in itself (`${VAR}`, `{env:VAR}`, `$VAR`, a bearer token env var). */
  | 'mcp_paste_env_reference'
  | 'mcp_paste_own_oauth_client'
  /** `claude mcp add-json <name> -`: the JSON is read from stdin, so it is not in the paste. */
  | 'mcp_paste_stdin'
  /** A working folder or tool allow/deny list, which Noop servers do not have. */
  | 'mcp_paste_unsupported_field'

export type McpPasteResult =
  | { ok: true; candidates: McpPasteCandidate[] }
  | { ok: false; code: McpPasteRefusal; detail?: string }

class Refusal extends Error {
  constructor(
    readonly code: McpPasteRefusal,
    readonly detail?: string
  ) {
    super(code)
  }
}

/**
 * Reads what the user pasted into the add field: a URL, a start command line,
 * an `mcpServers` JSON/JSONC block, a single entry object or a copied
 * `"name": { … }` fragment, or a `claude mcp add`, `claude mcp add-json` or
 * `codex mcp add` command line.
 */
export function parseMcpServersPaste(text: string): McpPasteResult {
  try {
    const candidates = parse(text)
    for (const candidate of candidates) assertNoEnvReference(candidate)
    return { ok: true, candidates }
  } catch (error) {
    if (error instanceof Refusal) {
      return { ok: false, code: error.code, ...(error.detail ? { detail: error.detail } : {}) }
    }
    throw error
  }
}

function parse(text: string): McpPasteCandidate[] {
  const trimmed = text.trim()
  if (!trimmed) throw new Refusal('mcp_paste_empty')
  if (trimmed.startsWith('{') || trimmed.startsWith('"')) return parseJsonPaste(trimmed)
  const tokens = tokenizeCommandLine(trimmed.replace(/^\$\s+/, ''))
  if (tokens.length === 0) throw new Refusal('mcp_paste_empty')
  if (tokens[0] === 'claude' && tokens[1] === 'mcp' && tokens[2] === 'add') {
    return [parseClaudeMcpAdd(tokens.slice(3))]
  }
  if (tokens[0] === 'claude' && tokens[1] === 'mcp' && tokens[2] === 'add-json') {
    return [parseClaudeMcpAddJson(tokens.slice(3))]
  }
  if (tokens[0] === 'codex' && tokens[1] === 'mcp' && tokens[2] === 'add') {
    return [parseCodexMcpAdd(tokens.slice(3))]
  }
  if (tokens.length === 1 && isHttpUrl(tokens[0]!)) {
    return [{ name: nameFromUrl(tokens[0]!), transport: { type: 'http', url: tokens[0]!, headers: {} } }]
  }
  return [parseStartCommand(tokens)]
}

// ---------------------------------------------------------------------------
// JSON

function parseJsonPaste(text: string): McpPasteCandidate[] {
  let parsed: unknown
  try {
    parsed = parseJsonc(text.startsWith('"') ? `{${text}}` : text)
  } catch {
    throw new Refusal('mcp_paste_invalid_json')
  }
  if (!isPlainObject(parsed)) throw new Refusal('mcp_paste_unrecognized')
  const map = isPlainObject(parsed.mcpServers)
    ? parsed.mcpServers
    : isPlainObject(parsed.servers)
      ? parsed.servers
      : null
  if (map) return entriesOf(map)
  if (looksLikeEntry(parsed)) return [entryToCandidate(undefined, parsed)]
  if (Object.keys(parsed).length > 0 && Object.values(parsed).every((value) => isPlainObject(value) && looksLikeEntry(value))) {
    return entriesOf(parsed)
  }
  throw new Refusal('mcp_paste_unrecognized')
}

function entriesOf(map: Record<string, unknown>): McpPasteCandidate[] {
  const candidates = Object.entries(map).map(([name, entry]) => {
    if (!isPlainObject(entry)) throw new Refusal('mcp_paste_unrecognized')
    return entryToCandidate(name, entry)
  })
  if (candidates.length === 0) throw new Refusal('mcp_paste_unrecognized')
  return candidates
}

function looksLikeEntry(value: Record<string, unknown>): boolean {
  return ['command', 'url', 'httpUrl', 'serverUrl'].some((key) => value[key] !== undefined)
}

/** One `mcpServers` entry (Claude, Cursor, Gemini, VS Code and the other `mcpServers`-style agents). */
export function entryToCandidate(name: string | undefined, entry: Record<string, unknown>): McpPasteCandidate {
  const type = typeof entry.type === 'string' ? entry.type.trim().toLowerCase() : ''
  if (type === 'sse' || type === 'ws' || type === 'websocket') {
    throw new Refusal('mcp_paste_transport_unsupported', type)
  }
  if (isPlainObject(entry.oauth)) throw new Refusal('mcp_paste_own_oauth_client')
  for (const field of ['cwd', 'includeTools', 'excludeTools', 'enabledTools', 'disabledTools', 'alwaysAllow']) {
    if (entry[field] !== undefined) throw new Refusal('mcp_paste_unsupported_field', field)
  }
  const url = stringField(entry.url) ?? stringField(entry.httpUrl) ?? stringField(entry.serverUrl)
  if (url && entry.command === undefined) {
    if (!isHttpUrl(url)) throw new Refusal('mcp_paste_unrecognized')
    return {
      name: name?.trim() || nameFromUrl(url),
      transport: { type: 'http', url, headers: stringRecord(entry.headers) },
    }
  }
  const commandLine = Array.isArray(entry.command)
    ? entry.command.filter((part): part is string => typeof part === 'string')
    : typeof entry.command === 'string'
      ? [entry.command.trim(), ...stringArray(entry.args)]
      : []
  const [command, ...args] = commandLine
  if (!command) throw new Refusal('mcp_paste_missing_command')
  return {
    name: name?.trim() || nameFromCommand(command, args),
    transport: {
      type: 'stdio',
      command,
      args,
      env: stringRecord(isPlainObject(entry.env) ? entry.env : entry.environment),
    },
  }
}

// ---------------------------------------------------------------------------
// Command lines

/** `claude mcp add [options] <name> <commandOrUrl> [args...]` (Claude Code 2.1). */
function parseClaudeMcpAdd(tokens: string[]): McpPasteCandidate {
  let transport = ''
  const env: Record<string, string> = {}
  const headers: Record<string, string> = {}
  const positionals: string[] = []
  let index = 0
  while (index < tokens.length) {
    const token = tokens[index]!
    if (token === '--') {
      positionals.push(...tokens.slice(index + 1))
      break
    }
    // Claude's own options apply anywhere before `--`; any other token is positional.
    const [flag, inline] = splitFlag(token)
    if (flag === '-t' || flag === '--transport') {
      ;[transport, index] = optionValue(tokens, index, inline)
    } else if (flag === '-s' || flag === '--scope' || flag === '--callback-port') {
      ;[, index] = optionValue(tokens, index, inline)
    } else if (flag === '--client-id' || flag === '--client-secret') {
      throw new Refusal('mcp_paste_own_oauth_client')
    } else if (flag === '-e' || flag === '--env') {
      index = variadic(tokens, index, inline, isEnvAssignment, (value) => {
        const [key, ...rest] = value.split('=')
        env[key!] = rest.join('=')
      })
    } else if (flag === '-H' || flag === '--header') {
      index = variadic(tokens, index, inline, isHeaderLine, (value) => {
        const colon = value.indexOf(':')
        headers[value.slice(0, colon).trim()] = value.slice(colon + 1).trim()
      })
    } else {
      positionals.push(token)
      index += 1
    }
  }
  const [name, commandOrUrl, ...args] = positionals
  if (!name) throw new Refusal('mcp_paste_missing_name')
  if (!commandOrUrl) throw new Refusal('mcp_paste_missing_command')
  const kind = transport.toLowerCase()
  if (kind === 'sse') throw new Refusal('mcp_paste_transport_unsupported', 'sse')
  if (kind === 'http' || (!kind && isHttpUrl(commandOrUrl) && args.length === 0)) {
    if (!isHttpUrl(commandOrUrl)) throw new Refusal('mcp_paste_unrecognized')
    return { name, transport: { type: 'http', url: commandOrUrl, headers } }
  }
  return { name, transport: { type: 'stdio', command: commandOrUrl, args, env } }
}

/** `claude mcp add-json [options] <name> <json>` (Claude Code 2.1). */
function parseClaudeMcpAddJson(tokens: string[]): McpPasteCandidate {
  const positionals: string[] = []
  for (let index = 0; index < tokens.length; index += 1) {
    const [flag, inline] = splitFlag(tokens[index]!)
    if (flag === '-s' || flag === '--scope') {
      if (inline === undefined) index += 1
    } else if (flag === '--client-secret') {
      throw new Refusal('mcp_paste_own_oauth_client')
    } else {
      positionals.push(tokens[index]!)
    }
  }
  const [name, json] = positionals
  if (!name) throw new Refusal('mcp_paste_missing_name')
  if (json === '-') throw new Refusal('mcp_paste_stdin')
  if (!json) throw new Refusal('mcp_paste_missing_command')
  let entry: unknown
  try {
    entry = parseJsonc(json)
  } catch {
    throw new Refusal('mcp_paste_invalid_json')
  }
  if (!isPlainObject(entry)) throw new Refusal('mcp_paste_invalid_json')
  return entryToCandidate(name, entry)
}

/** `codex mcp add [OPTIONS] <NAME> (--url <URL> | -- <COMMAND>...)` (codex-cli 0.171). */
function parseCodexMcpAdd(tokens: string[]): McpPasteCandidate {
  let url = ''
  let name = ''
  const env: Record<string, string> = {}
  const commandLine: string[] = []
  let index = 0
  while (index < tokens.length) {
    const token = tokens[index]!
    if (token === '--') {
      commandLine.push(...tokens.slice(index + 1))
      break
    }
    const [flag, inline] = splitFlag(token)
    let value: string
    switch (flag) {
      case '--url':
        ;[url, index] = optionValue(tokens, index, inline)
        break
      case '--env':
        ;[value, index] = optionValue(tokens, index, inline)
        if (!isEnvAssignment(value)) throw new Refusal('mcp_paste_unrecognized', value)
        env[value.slice(0, value.indexOf('='))] = value.slice(value.indexOf('=') + 1)
        break
      case '-c':
      case '--config':
      case '--enable':
      case '--disable':
      case '--oauth-client-registration':
      case '--oauth-resource':
        ;[, index] = optionValue(tokens, index, inline)
        break
      case '--bearer-token-env-var':
        throw new Refusal('mcp_paste_env_reference', '--bearer-token-env-var')
      case '--oauth-client-id':
      case '--oauth-client-secret':
        throw new Refusal('mcp_paste_own_oauth_client')
      default:
        if (!name) {
          name = token
          index += 1
        } else {
          commandLine.push(...tokens.slice(index))
          index = tokens.length
        }
    }
  }
  if (!name) throw new Refusal('mcp_paste_missing_name')
  if (url) {
    if (!isHttpUrl(url)) throw new Refusal('mcp_paste_unrecognized')
    return { name, transport: { type: 'http', url, headers: {} } }
  }
  const [command, ...args] = commandLine
  if (!command) throw new Refusal('mcp_paste_missing_command')
  return { name, transport: { type: 'stdio', command, args, env } }
}

/** `[KEY=value ...] command [args...]`. */
function parseStartCommand(tokens: string[]): McpPasteCandidate {
  const env: Record<string, string> = {}
  let index = 0
  while (index < tokens.length && isEnvAssignment(tokens[index]!)) {
    const token = tokens[index]!
    env[token.slice(0, token.indexOf('='))] = token.slice(token.indexOf('=') + 1)
    index += 1
  }
  const [command, ...args] = tokens.slice(index)
  if (!command) throw new Refusal('mcp_paste_missing_command')
  return { name: nameFromCommand(command, args), transport: { type: 'stdio', command, args, env } }
}

function splitFlag(token: string): [string, string | undefined] {
  if (!token.startsWith('--')) return [token, undefined]
  const equals = token.indexOf('=')
  return equals < 0 ? [token, undefined] : [token.slice(0, equals), token.slice(equals + 1)]
}

function optionValue(tokens: string[], index: number, inline: string | undefined): [string, number] {
  if (inline !== undefined) return [inline, index + 1]
  const value = tokens[index + 1]
  if (value === undefined) throw new Refusal('mcp_paste_unrecognized', tokens[index])
  return [value, index + 2]
}

/** Commander variadic options (`-e A=1 B=2`): take the following values while they fit. */
function variadic(
  tokens: string[],
  index: number,
  inline: string | undefined,
  accepts: (value: string) => boolean,
  take: (value: string) => void
): number {
  let next = index + 1
  const first = inline ?? tokens[next]
  if (first === undefined || !accepts(first)) throw new Refusal('mcp_paste_unrecognized', tokens[index])
  take(first)
  if (inline === undefined) next += 1
  while (next < tokens.length && accepts(tokens[next]!)) {
    take(tokens[next]!)
    next += 1
  }
  return next
}

function isEnvAssignment(value: string): boolean {
  return /^[A-Za-z_][A-Za-z0-9_]*=/.test(value)
}

function isHeaderLine(value: string): boolean {
  return /^[!#$%&'*+.^_`|~0-9A-Za-z-]+:(?!\/\/)/.test(value)
}

/** POSIX-shell-like word splitting: quotes, backslash escapes and line continuations. */
export function tokenizeCommandLine(text: string): string[] {
  const tokens: string[] = []
  let current = ''
  let inToken = false
  let index = 0
  while (index < text.length) {
    const ch = text[index]!
    if (ch === '\\') {
      const next = text[index + 1]
      if (next === '\n') index += 2
      else if (next === '\r' && text[index + 2] === '\n') index += 3
      else {
        current += next ?? ''
        inToken = true
        index += 2
      }
      continue
    }
    if (ch === "'") {
      const end = text.indexOf("'", index + 1)
      if (end < 0) throw new Refusal('mcp_paste_unrecognized', 'unclosed quote')
      current += text.slice(index + 1, end)
      inToken = true
      index = end + 1
      continue
    }
    if (ch === '"') {
      index += 1
      while (index < text.length && text[index] !== '"') {
        if (text[index] === '\\' && /["\\$`\n]/.test(text[index + 1] ?? '')) {
          if (text[index + 1] !== '\n') current += text[index + 1]
          index += 2
        } else {
          current += text[index]
          index += 1
        }
      }
      if (index >= text.length) throw new Refusal('mcp_paste_unrecognized', 'unclosed quote')
      inToken = true
      index += 1
      continue
    }
    if (/\s/.test(ch)) {
      if (inToken) tokens.push(current)
      current = ''
      inToken = false
      index += 1
      continue
    }
    current += ch
    inToken = true
    index += 1
  }
  if (inToken) tokens.push(current)
  return tokens
}

// ---------------------------------------------------------------------------
// Helpers

/** Whether a value is filled in by the agent from the environment rather than written out. */
export function hasEnvReference(value: string): boolean {
  return /\$\{[^}]*\}|\{env:[^}]*\}|\$[A-Za-z_][A-Za-z0-9_]*/.test(value)
}

function assertNoEnvReference(candidate: McpPasteCandidate) {
  const values =
    candidate.transport.type === 'http'
      ? [candidate.transport.url, ...Object.values(candidate.transport.headers)]
      : [candidate.transport.command, ...candidate.transport.args, ...Object.values(candidate.transport.env)]
  const found = values.find(hasEnvReference)
  if (found !== undefined) throw new Refusal('mcp_paste_env_reference')
}

function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value)
    return url.protocol === 'http:' || url.protocol === 'https:'
  } catch {
    return false
  }
}

function stringField(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function stringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []
}

function stringRecord(value: unknown): Record<string, string> {
  if (!isPlainObject(value)) return {}
  const out: Record<string, string> = {}
  for (const [key, item] of Object.entries(value)) {
    if (typeof item === 'string' || typeof item === 'number' || typeof item === 'boolean') out[key] = String(item)
  }
  return out
}

const NAME_NOISE = new Set(['mcp', 'www', 'api', 'app', 'server', 'com', 'dev', 'io', 'ai', 'net', 'org', 'co', 'localhost'])

/** `https://mcp.sentry.dev/mcp` -> `sentry`. */
export function nameFromUrl(value: string): string {
  const host = new URL(value).hostname
  const label = host.split('.').find((part) => !NAME_NOISE.has(part) && !/^\d+$/.test(part))
  return sanitizeName(label ?? 'server')
}

const PACKAGE_RUNNERS = new Set(['npx', 'bunx', 'uvx', 'pipx', 'dlx'])

/** `npx -y @modelcontextprotocol/server-filesystem /tmp` -> `filesystem`. */
export function nameFromCommand(command: string, args: string[]): string {
  const base = command.split(/[\\/]/).pop() ?? command
  let source = base
  if (PACKAGE_RUNNERS.has(base) || ((base === 'pnpm' || base === 'yarn') && args[0] === 'dlx')) {
    const runnerArgs = base === 'pnpm' || base === 'yarn' ? args.slice(1) : args
    const pkg = runnerArgs.find((arg) => !arg.startsWith('-'))
    if (pkg) source = pkg.replace(/^@[^/]+\//, '').replace(/@[^@]*$/, '')
  } else if ((base === 'node' || base === 'python' || base === 'python3' || base === 'deno') && args.length > 0) {
    const script = args.find((arg) => !arg.startsWith('-'))
    if (script) source = (script.split(/[\\/]/).pop() ?? script).replace(/\.[^.]+$/, '')
  }
  const stripped = source
    .replace(/^(mcp-server-|server-|mcp-)/, '')
    .replace(/(-mcp-server|-server|-mcp)$/, '')
  return sanitizeName(stripped || source)
}

function sanitizeName(value: string): string {
  const cleaned = value.replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64)
  return cleaned || 'server'
}
