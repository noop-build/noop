import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import {
  isPlainObject,
  parseJsonc,
  extractUnifiedMcpServers,
  parseToml,
  type ExtractUnifiedMcpServersOptions,
  type UnifiedMcpServerEntry,
} from '@noop-build/unified-agent-runtime/unifier'
import { removeMcpEntries, writeConfigWithBackup, type McpEntryLocation } from './config-splice'
import { HostMcpError } from './errors'
import { entryToCandidate, hasEnvReference, type McpPasteCandidate } from './paste-parser'
import { isValidHostMcpServerName, type HostMcpServerStore } from './store'
import { ALL_WORKSPACES, hostMcpWorkspaceKey, type HostMcpServer, type HostMcpWorkspaces } from './types'

export type McpDiscoveryOptions = Omit<ExtractUnifiedMcpServersOptions, 'includeClaudeDesktop'> & {
  homePath: string
}

/** Why Noop cannot run a server exactly as the agent does, so it stays in the agent. */
export type DiscoveredMcpBlocker =
  | 'sse'
  /** `${VAR}`, `{env:VAR}`, Gemini `$VAR`, Codex `bearer_token_env_var` / `env_http_headers` / `env_vars`. */
  | 'agent_fills_values'
  | 'own_oauth_client'
  | 'tool_filters'
  | 'working_folder'
  /** Not a name Noop can give agents (letters, digits, `-` and `_` only). */
  | 'name_unsupported'

export type DiscoveredMcpSource = {
  harnessId: string
  configPath: string
  scope: 'global' | 'project' | 'account-lane'
  /** Claude project-local servers (`~/.claude.json` `projects[path].mcpServers`): that folder. */
  projectScopePath?: string
  enabledInSource: boolean
  /** sha256 of the file as listed; Copy and Move refuse when it changed since. */
  fileHash: string
}

/** One row of "In your agents". UI-safe: no env or header values. */
export type DiscoveredMcpServerRow = {
  key: string
  name: string
  transportType: 'stdio' | 'http' | 'sse'
  transportSummary: string
  envKeys: string[]
  headerKeys: string[]
  harnesses: string[]
  sources: DiscoveredMcpSource[]
  /** Noop can run it exactly as the agent does, so Copy and Move are offered. */
  movable: boolean
  blockers: DiscoveredMcpBlocker[]
  /** Noop's list already has a server with this name. */
  inNoop: boolean
}

export type MoveResult = {
  server: HostMcpServer
  removedFrom: string[]
  /** Files that define a server of this name differently, or are not an agent's (Claude Desktop): left alone. */
  keptIn: Array<{ configPath: string; reason: 'different_definition' | 'not_an_agent' }>
}

type Discovered = { row: DiscoveredMcpServerRow; entry: UnifiedMcpServerEntry }

/** Servers defined in the agents' own config files, as rows for "In your agents". */
export async function discoverAgentMcpServers(
  options: McpDiscoveryOptions,
  store: HostMcpServerStore
): Promise<DiscoveredMcpServerRow[]> {
  const names = new Set((await store.list()).map((server) => server.name))
  return (await discover(options, names)).map((item) => item.row)
}

/** Adds a listed server to Noop's list. */
export async function copyDiscoveredMcpServer(input: {
  options: McpDiscoveryOptions
  store: HostMcpServerStore
  row: DiscoveredMcpServerRow
}): Promise<HostMcpServer> {
  const found = await rediscover(input.options, input.store, input.row)
  return input.store.add(toServerInput(found, input.options).input)
}

/**
 * Copy, then remove the identical entries from the agents' files. Every
 * splice is computed and checked before anything is written, so a refusal
 * leaves both Noop's list and the files alone.
 */
export async function moveDiscoveredMcpServer(input: {
  options: McpDiscoveryOptions
  store: HostMcpServerStore
  row: DiscoveredMcpServerRow
}): Promise<MoveResult> {
  const found = await rediscover(input.options, input.store, input.row)
  const serverInput = toServerInput(found, input.options)
  const keptIn: MoveResult['keptIn'] = []
  const byFile = new Map<string, { hash: string; locations: McpEntryLocation[] }>()
  for (const source of found.entry.sources) {
    if (source.harnessId === 'claude-desktop') {
      keptIn.push({ configPath: source.configPath, reason: 'not_an_agent' })
      continue
    }
    const listed = found.row.sources.find((item) => item.configPath === source.configPath)!
    const text = await readFile(source.configPath, 'utf8')
    if (sha256(text) !== listed.fileHash) throw new HostMcpError('mcp_discovery_stale')
    const located = locateEntry(text, source.configPath, source.rawServerKey, source.projectScopePath)
    if (!isDeepStrictEqual(located.candidate.transport, serverInput.candidate.transport)) {
      keptIn.push({ configPath: source.configPath, reason: 'different_definition' })
      continue
    }
    const plan = byFile.get(source.configPath) ?? { hash: listed.fileHash, locations: [] }
    plan.locations.push(located.location)
    byFile.set(source.configPath, plan)
  }
  const edits: Array<{ configPath: string; before: string; after: string }> = []
  for (const [configPath, plan] of byFile) {
    const before = await readFile(configPath, 'utf8')
    if (sha256(before) !== plan.hash) throw new HostMcpError('mcp_discovery_stale')
    edits.push({ configPath, before, after: removeMcpEntries(before, plan.locations) })
  }
  const server = await input.store.add(serverInput.input)
  for (const edit of edits) await writeConfigWithBackup(edit.configPath, edit.before, edit.after)
  return { server, removedFrom: edits.map((edit) => edit.configPath), keptIn }
}

async function discover(options: McpDiscoveryOptions, noopNames: Set<string>): Promise<Discovered[]> {
  const servers = Object.values((await extractUnifiedMcpServers({ ...options, includeClaudeDesktop: true })).servers)
  const hashes = new Map<string, string>()
  for (const entry of servers) {
    for (const source of entry.sources) {
      if (!hashes.has(source.configPath)) {
        hashes.set(source.configPath, sha256(await readFile(source.configPath, 'utf8')))
      }
    }
  }
  return servers.map((entry) => {
    const blockers = blockersOf(entry)
    const transport = entry.transport
    return {
      entry,
      row: {
        key: entry.id,
        name: entry.name,
        transportType: transport.type,
        transportSummary:
          transport.type === 'stdio' ? [transport.command, ...transport.args].join(' ') : transport.url,
        envKeys: transport.type === 'stdio' ? Object.keys(transport.env) : [],
        headerKeys: transport.type === 'stdio' ? [] : Object.keys(transport.headers),
        harnesses: [...new Set(entry.sources.map((source) => source.harnessId))],
        sources: entry.sources.map((source) => ({
          harnessId: source.harnessId,
          configPath: source.configPath,
          scope: source.scope,
          ...(source.projectScopePath ? { projectScopePath: source.projectScopePath } : {}),
          enabledInSource: source.enabledInSource,
          fileHash: hashes.get(source.configPath)!,
        })),
        movable: blockers.length === 0,
        blockers,
        inNoop: noopNames.has(entry.name),
      },
    }
  })
}

async function rediscover(
  options: McpDiscoveryOptions,
  store: HostMcpServerStore,
  row: DiscoveredMcpServerRow
): Promise<Discovered> {
  const names = new Set((await store.list()).map((server) => server.name))
  const found = (await discover(options, names)).find((item) => item.row.key === row.key)
  const sameFiles =
    found &&
    found.row.sources.length === row.sources.length &&
    found.row.sources.every((source) =>
      row.sources.some((listed) => listed.configPath === source.configPath && listed.fileHash === source.fileHash)
    )
  if (!found || !sameFiles) throw new HostMcpError('mcp_discovery_stale')
  if (!found.row.movable) throw new HostMcpError('mcp_not_movable')
  return found
}

function blockersOf(entry: UnifiedMcpServerEntry): DiscoveredMcpBlocker[] {
  const blockers = new Set<DiscoveredMcpBlocker>()
  const transport = entry.transport
  if (!isValidHostMcpServerName(entry.name)) blockers.add('name_unsupported')
  if (entry.enabledTools?.length || entry.disabledTools?.length) blockers.add('tool_filters')
  if (transport.type === 'sse') blockers.add('sse')
  if (transport.type === 'stdio') {
    if (transport.cwd) blockers.add('working_folder')
    const values = Object.values(transport.env)
    if (
      values.some((value) => value.kind === 'envRef' || hasEnvReference(value.value)) ||
      [transport.command, ...transport.args].some(hasEnvReference)
    ) {
      blockers.add('agent_fills_values')
    }
  } else {
    const values = Object.values(transport.headers)
    if (
      transport.bearerTokenEnvVar ||
      values.some((value) => value.kind === 'envRef' || hasEnvReference(value.value)) ||
      hasEnvReference(transport.url)
    ) {
      blockers.add('agent_fills_values')
    }
    const oauth = transport.oauth
    if (oauth?.mode === 'oauth' && (oauth.clientId || oauth.clientSecret || oauth.authServerMetadataUrl)) {
      blockers.add('own_oauth_client')
    }
  }
  return [...blockers]
}

function toServerInput(found: Discovered, options: McpDiscoveryOptions) {
  const { entry } = found
  const transport = entry.transport
  const literal = (record: Record<string, { kind: string; value?: string }>) =>
    Object.fromEntries(Object.entries(record).map(([key, value]) => [key, value.value ?? '']))
  const candidate: McpPasteCandidate =
    transport.type === 'stdio'
      ? {
          name: entry.name,
          transport: { type: 'stdio', command: transport.command, args: transport.args, env: literal(transport.env) },
        }
      : { name: entry.name, transport: { type: 'http', url: transport.url, headers: literal(transport.headers) } }

  const agentSources = entry.sources.filter((source) => source.harnessId !== 'claude-desktop')
  const harnesses = [...new Set(agentSources.map((source) => source.harnessId))]
  const agentsOff = harnesses.filter((harness) =>
    agentSources.filter((source) => source.harnessId === harness).every((source) => !source.enabledInSource)
  )

  let workspaces: HostMcpWorkspaces = ALL_WORKSPACES
  if (agentSources.length > 0 && agentSources.every((source) => source.scope === 'project')) {
    const folders = agentSources.map(
      (source) => source.projectScopePath ?? workspaceRootOf(source.configPath, options.workspaceRoots ?? [])
    )
    workspaces = { later: false, on: [...new Set(folders.map((folder) => hostMcpWorkspaceKey(null, path.resolve(folder))))], off: [] }
  }

  // Values copied from the agent's file stay as they were there: headers go to
  // the credentials file (as every header does), env values stay plain.
  const input = {
    name: entry.name,
    transport:
      candidate.transport.type === 'stdio'
        ? { ...candidate.transport, secretEnvKeys: [] }
        : candidate.transport,
    workspaces,
    agentsOff,
  }
  return { input, candidate }
}

function workspaceRootOf(configPath: string, roots: readonly string[]): string {
  const matches = roots
    .map((root) => path.resolve(root))
    .filter((root) => configPath.startsWith(root + path.sep))
    .sort((a, b) => b.length - a.length)
  return matches[0] ?? path.dirname(configPath)
}

/** Finds the entry in its file: its location for the splice and its definition for the identity check. */
function locateEntry(
  text: string,
  configPath: string,
  key: string,
  projectScopePath: string | undefined
): { location: McpEntryLocation; candidate: McpPasteCandidate } {
  if (configPath.endsWith('.toml')) {
    const doc = parseToml(text)
    for (const table of ['mcp_servers', 'mcpServers']) {
      const map = doc[table]
      if (isPlainObject(map) && isPlainObject(map[key])) {
        return { location: { format: 'toml', table, key }, candidate: codexEntryToCandidate(key, map[key]) }
      }
    }
    throw new HostMcpError('mcp_discovery_stale')
  }
  if (/\.ya?ml$/.test(configPath)) throw new HostMcpError('mcp_move_unsupported_file', configPath)
  const doc = parseJsonc(text)
  const paths = projectScopePath
    ? [['projects', projectScopePath, 'mcpServers', key]]
    : [['mcpServers', key], ['servers', key], ['mcp', key], ['mcp', 'servers', key]]
  for (const entryPath of paths) {
    let cursor: unknown = doc
    for (const segment of entryPath) cursor = isPlainObject(cursor) ? cursor[segment] : undefined
    if (isPlainObject(cursor)) {
      let candidate: McpPasteCandidate
      try {
        candidate = entryToCandidate(key, cursor)
      } catch {
        throw new HostMcpError('mcp_move_unsupported_file', configPath)
      }
      return { location: { format: 'json', path: entryPath }, candidate }
    }
  }
  throw new HostMcpError('mcp_discovery_stale')
}

function codexEntryToCandidate(name: string, entry: Record<string, unknown>): McpPasteCandidate {
  const strings = (value: unknown) =>
    isPlainObject(value)
      ? Object.fromEntries(Object.entries(value).filter((item): item is [string, string] => typeof item[1] === 'string'))
      : {}
  if (typeof entry.url === 'string' && entry.command === undefined) {
    return { name, transport: { type: 'http', url: entry.url, headers: strings(entry.http_headers) } }
  }
  return {
    name,
    transport: {
      type: 'stdio',
      command: typeof entry.command === 'string' ? entry.command : '',
      args: Array.isArray(entry.args) ? entry.args.filter((arg): arg is string => typeof arg === 'string') : [],
      env: strings(entry.env),
    },
  }
}

function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex')
}
