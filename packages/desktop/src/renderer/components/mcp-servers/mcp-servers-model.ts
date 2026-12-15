import type { DiscoveredMcpBlocker } from '../../../core/mcp-servers/discovery'
import type { HostMcpErrorCode } from '../../../core/mcp-servers/errors'
import type { McpPasteRefusal } from '../../../core/mcp-servers/paste-parser'
import type { HostMcpServerProblem } from '../../../core/mcp-servers/service'
import type { HostMcpServerView } from '../../../core/mcp-servers/store'
import {
  hostMcpWorkspaceKey,
  isHostMcpServerOnForWorkspace,
  type HostMcpServer,
  type HostMcpWorkspaces,
} from '../../../core/mcp-servers/types'
import { ipcErrorMessage } from '@noop-build/unified-chat-ui'
import { hostMcpErrorCode } from '../../../shared/host-mcp-ipc'
import { DESKTOP_LOCAL_AGENT_CATALOG } from '../../../shared/local-agents'

export type McpWorkspace = { projectId: string; root: string; displayName: string }
export type McpAgent = { id: string; name: string }

/**
 * Workspaces with names a person can tell apart: a bot's folder
 * (`<NOOP_HOME>/bots/<botId>/workspace`) is "<bot name>'s workspace", and
 * rows that still share a name get a short parent path appended.
 */
export function labelMcpWorkspaces(
  projects: readonly McpWorkspace[],
  bots: ReadonlyArray<{ botId: string; name: string }>
): McpWorkspace[] {
  const named = projects.map((project) => {
    const match = /[/\\]bots[/\\]([^/\\]+)[/\\]workspace[/\\]?$/.exec(project.root)
    const bot = match ? bots.find((candidate) => candidate.botId === match[1]) : undefined
    return bot ? { ...project, displayName: `${bot.name}'s workspace` } : project
  })
  const counts = new Map<string, number>()
  for (const project of named) counts.set(project.displayName, (counts.get(project.displayName) ?? 0) + 1)
  return named.map((project) =>
    (counts.get(project.displayName) ?? 0) > 1 ? { ...project, displayName: `${project.displayName} (${shortParentPath(project.root)})` } : project
  )
}

/** `/Users/me/code/app` -> `~/code`; deeper parents keep only their last folder: `~/…/parent`. */
function shortParentPath(root: string) {
  const parts = root.replace(/[/\\]+$/, '').split(/[/\\]/)
  parts.pop()
  const parent = parts.join('/').replace(/^\/(?:Users|home)\/[^/]+/, '~')
  const segments = parent.split('/')
  return segments.length > 3 ? `${segments[0]}/…/${segments[segments.length - 1]}` : parent
}

export const BLOCKER_TEXT: Record<DiscoveredMcpBlocker, string> = {
  sse: "Uses SSE, which Noop doesn't run",
  agent_fills_values: 'Uses values only that agent fills in',
  own_oauth_client: 'Has its own OAuth client',
  tool_filters: 'Has its own tool filters',
  working_folder: 'Runs in its own folder',
  name_unsupported: "Its name has characters agents don't accept",
}

/** A short message for a paste refusal; null when nothing should show (empty field). */
export function pasteRefusalText(code: McpPasteRefusal): string | null {
  switch (code) {
    case 'mcp_paste_empty':
      return null
    case 'mcp_paste_invalid_json':
      return "That JSON isn't valid."
    case 'mcp_paste_env_reference':
      return 'This uses a value only the agent fills in. Enter the actual value instead.'
    case 'mcp_paste_own_oauth_client':
      return "This connector has its own OAuth client, which Noop can't use."
    case 'mcp_paste_transport_unsupported':
      return "Noop doesn't run SSE servers."
    default:
      return "Noop couldn't read that."
  }
}

/** A field-level message for a save error, or null when the code has none. */
export function saveErrorText(code: HostMcpErrorCode | null): string | null {
  switch (code) {
    case 'mcp_server_name_taken':
      return 'Another connector already has this name.'
    case 'mcp_server_name_invalid':
      return 'Use letters, numbers, - and _ only (up to 64).'
    case 'mcp_secure_storage_unavailable':
      return "Noop can't save secrets on this computer."
    default:
      return null
  }
}

/** The fixed message for a HostMcpError code, or null when the code has none. */
export function codeText(code: HostMcpErrorCode | null): string | null {
  switch (code) {
    case 'mcp_server_gone':
      return 'This connector no longer exists. It may have been removed.'
    case 'mcp_server_invalid':
      return "This connector's settings are not valid. Check the command or URL."
    case 'mcp_secret_missing':
      return 'A saved secret for this connector is missing. Enter it again and save.'
    case 'mcp_discovery_stale':
      return "The agent's own settings changed since Noop read it. Refresh and try again."
    case 'mcp_not_movable':
      return "This connector can't be moved into Noop."
    case 'mcp_move_file_changed':
      return "The agent's config file changed while Noop was editing it. Try again."
    case 'mcp_move_unsupported_file':
    case 'mcp_move_splice_mismatch':
      return "Noop couldn't safely edit the agent's config file. Move this connector by hand."
    case 'mcp_sign_in_not_url':
      return 'Only connectors with a URL support sign-in.'
    case 'mcp_shared_process_http':
      return 'Only connectors that run a command can share one process.'
    default:
      return saveErrorText(code)
  }
}

/** A sign-in failure's cause with the network error in plain words; '' when there is none. */
export function signInCauseText(cause: string | undefined): string {
  return (cause ?? '').replace(/\bfetch failed\.?/, 'Could not reach the server.').trim()
}

/** Any IPC failure as one line: the known message for its code, else the main process's message. Never shows a code. */
export function errorText(error: unknown, fallback: string): string {
  const code = hostMcpErrorCode(error)
  const message = error instanceof Error ? ipcErrorMessage(error).replace(/^mcp_[a-z_]+: /, '') : ''
  // HostMcpError defaults its message to the code.
  const carried = code && message === code ? '' : message
  if (code === 'mcp_server_invalid') return carried || codeText(code)!
  if (code === 'mcp_sign_in_failed') return signInCauseText(carried) || fallback
  return codeText(code) ?? (carried || fallback)
}

const AGENT_NAME_OVERRIDES: Record<string, string> = { 'claude-desktop': 'Claude Desktop' }

export function agentName(id: string, agents: readonly McpAgent[]): string {
  return (
    agents.find((agent) => agent.id === id)?.name ??
    DESKTOP_LOCAL_AGENT_CATALOG.find((entry) => entry.id === id)?.name ??
    AGENT_NAME_OVERRIDES[id] ??
    id
  )
}

/** "A", "A and B", "A, B and C". */
export function joinNames(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? ''
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`
}

export function serverAddress(server: HostMcpServer): string {
  return server.transport.type === 'http'
    ? server.transport.url
    : [server.transport.command, ...server.transport.args.map(quoteArg)].join(' ')
}

export function workspaceKey(workspace: McpWorkspace): string {
  return hostMcpWorkspaceKey(workspace.projectId, workspace.root)
}

/** "All agents · All workspaces", "All but Codex · 2 workspaces". */
export function audienceSummary(
  server: HostMcpServer,
  agents: readonly McpAgent[],
  workspaces: readonly McpWorkspace[]
): string {
  const on = agents.filter((agent) => !server.agentsOff.includes(agent.id))
  const off = agents.filter((agent) => server.agentsOff.includes(agent.id))
  let agentPart: string
  if (off.length === 0) agentPart = 'All agents'
  else if (on.length === 0) agentPart = 'No agents'
  else if (off.length === 1) agentPart = `All but ${off[0]!.name}`
  else if (on.length === 1) agentPart = `${on[0]!.name} only`
  else agentPart = `${on.length} agents`

  const onCount = workspaces.filter((workspace) => isHostMcpServerOnForWorkspace(server, workspaceKey(workspace))).length
  let workspacePart: string
  if (server.workspaces.later && onCount === workspaces.length) workspacePart = 'All workspaces'
  else if (!server.workspaces.later && onCount === 0) workspacePart = 'No workspaces'
  else workspacePart = `${onCount} workspace${onCount === 1 ? '' : 's'}`
  return `${agentPart} · ${workspacePart}`
}

/** The workspaces choice after one checklist item changes. Changing "later" pins every listed workspace first, so none of them flips. */
export function nextWorkspaces(
  server: HostMcpServer,
  workspaces: readonly McpWorkspace[],
  change: { key: string; on: boolean } | { later: boolean }
): HostMcpWorkspaces {
  if ('later' in change) {
    const keys = workspaces.map(workspaceKey)
    return {
      later: change.later,
      on: [...new Set([...server.workspaces.on, ...keys.filter((key) => isHostMcpServerOnForWorkspace(server, key))])],
      off: [...new Set([...server.workspaces.off, ...keys.filter((key) => !isHostMcpServerOnForWorkspace(server, key))])],
    }
  }
  const on = server.workspaces.on.filter((key) => key !== change.key)
  const off = server.workspaces.off.filter((key) => key !== change.key)
  return { later: server.workspaces.later, on: change.on ? [...on, change.key] : on, off: change.on ? off : [...off, change.key] }
}

export type ServerStatus =
  | { kind: 'checking' }
  | { kind: 'none' }
  | { kind: 'signed_in' }
  | { kind: 'needs_sign_in' }
  | { kind: 'command_not_found' }
  | { kind: 'unreachable'; detail?: string }

export function serverStatus(server: HostMcpServerView, problem: HostMcpServerProblem | undefined): ServerStatus {
  if (!problem) return { kind: 'checking' }
  if (problem.status === 'command_not_found') return { kind: 'command_not_found' }
  if (problem.status === 'needs_sign_in') return { kind: 'needs_sign_in' }
  if (problem.status === 'unreachable') return { kind: 'unreachable', detail: problem.detail }
  if (server.auth === 'oauth' && server.signedIn) return { kind: 'signed_in' }
  return { kind: 'none' }
}

/** A URL server whose access Noop handles by signing in, rather than with saved headers. */
export function usesSignIn(server: HostMcpServerView, problem: HostMcpServerProblem | undefined): boolean {
  return (
    server.transport.type === 'http' &&
    server.auth !== 'headers' &&
    (server.auth === 'oauth' || server.signedIn || problem?.status === 'needs_sign_in')
  )
}

/** An `Authorization` value typed as a bare token gets `Bearer `; one that names a scheme is kept. */
export function normalizeHeaderValue(key: string, value: string): string {
  const trimmed = value.trim()
  if (key.trim().toLowerCase() !== 'authorization' || !trimmed || /\s/.test(trimmed)) return trimmed
  return `Bearer ${trimmed}`
}

function quoteArg(arg: string): string {
  if (arg === '') return '""'
  if (!/[\s"'\\]/.test(arg)) return arg
  return `"${arg.replace(/(["\\])/g, '\\$1')}"`
}

/** Splits the Arguments line on spaces, keeping quoted parts together (the reverse of `serverAddress`). */
export function splitArgs(line: string): string[] {
  const args: string[] = []
  let current = ''
  let quote: '"' | "'" | null = null
  let started = false
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index]!
    if (quote) {
      if (char === quote) quote = null
      else if (char === '\\' && quote === '"' && index + 1 < line.length) current += line[++index]
      else current += char
    } else if (char === '"' || char === "'") {
      quote = char
      started = true
    } else if (/\s/.test(char)) {
      if (started) args.push(current)
      current = ''
      started = false
    } else {
      current += char
      started = true
    }
  }
  if (started) args.push(current)
  return args
}

export function joinArgs(args: readonly string[]): string {
  return args.map(quoteArg).join(' ')
}
