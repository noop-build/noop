/**
 * Runtime notice routing for the chat surface.
 *
 * Agents emit `warning.raised` for very different things: a provider retry
 * that is in flight, a config/deprecation warning from the CLI, or a
 * protocol diagnostic only a developer cares about. Only the first belongs
 * inline above the transcript; config-style notices are not
 * part of the conversation and are shown as dismissible toasts instead.
 *
 * Everything here is pure so it can be unit tested without React or a DOM.
 */
import type { AgentWarning } from './types'

export type NoticeChannel =
  /** Inline "retrying…" banner while a provider retry is in flight. */
  | 'retry'
  /** Dismissible toast (config, deprecation, MCP health, failed hooks…). */
  | 'toast'
  /** Developer diagnostics; kept in `warnings` but never surfaced in chat. */
  | 'diagnostic'

export type NoticeSeverity = AgentWarning['severity']

export type NoticeSegment = { text: string; code: boolean }

export type NoticeDetail = {
  /** e.g. `user`, `project` – the config layer Codex prints before the path. */
  scope?: string
  /** Full path as reported by the agent. */
  path?: string
  /** Path with the home directory collapsed to `~` for display. */
  displayPath?: string
  segments: NoticeSegment[]
}

export type ToastNotice = {
  /** Stable content key; identical messages share it regardless of code. */
  key: string
  code: string
  severity: NoticeSeverity
  title: string
  summary: NoticeSegment[]
  details: NoticeDetail[]
  /** Raw message, for copy / screen readers. */
  message: string
}

const DIAGNOSTIC_CODES = new Set([
  'item_delta_without_snapshot',
  'missing_item_identity',
  'runtime_event_not_projected',
  'unbound_server_request_resolution',
  'unsupported_optional_notification',
  'unsupported_required_item',
  'unsupported_server_request',
  'driver_event_stream_failed',
])

/** Codes emitted by the Codex driver for native `warning`-style methods. */
const CODEX_NOTICE_CODES = new Set([
  'config_warning',
  'deprecation_notice',
  'guardian_warning',
  'provider_warning',
  // Only the Codex driver emits these.
  'mcp_server_startup_failed',
  'mcp_server_auth_required',
])

export function classifyNotice(warning: Pick<AgentWarning, 'code' | 'severity' | 'recoverable'>): NoticeChannel {
  const code = warning.code
  if (
    DIAGNOSTIC_CODES.has(code) ||
    code.startsWith('runtime.') ||
    code.includes('_unmapped_') ||
    code.startsWith('compatibility')
  ) {
    return 'diagnostic'
  }
  // Failed tools/commands already render as failed items in the transcript.
  if (/(^|_)(tool|command)(_execution)?_failed$/.test(code)) return 'diagnostic'
  if (code === 'model_verification') {
    return warning.severity === 'error' ? 'toast' : 'diagnostic'
  }
  if (code.includes('retry')) return 'retry'
  if (code.startsWith('hook')) return 'toast'
  // The harness never started, so no turn will show the failure.
  if (code === 'session_start_failed') return 'toast'
  if (warning.severity === 'error') {
    // A recoverable provider error means the CLI is retrying (Codex
    // `willRetry`). Non-recoverable errors fail the turn, which the
    // transcript already shows.
    return warning.recoverable ? 'retry' : 'diagnostic'
  }
  return 'toast'
}

export function normalizeNoticeMessage(message: string): string {
  return message.replace(/\s+/g, ' ').trim()
}

/** FNV-1a (32-bit) – small, dependency-free, stable across sessions. */
function fnv1a(input: string): string {
  let hash = 0x811c9dc5
  for (let index = 0; index < input.length; index += 1) {
    hash ^= input.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(16).padStart(8, '0')
}

export function noticeKey(warning: Pick<AgentWarning, 'message'>): string {
  return `notice:${fnv1a(normalizeNoticeMessage(warning.message))}`
}

export function splitInlineCode(text: string): NoticeSegment[] {
  const segments: NoticeSegment[] = []
  const pattern = /`([^`]+)`/g
  let last = 0
  for (const match of text.matchAll(pattern)) {
    const start = match.index ?? 0
    if (start > last) segments.push({ text: text.slice(last, start), code: false })
    segments.push({ text: match[1]!, code: true })
    last = start + match[0].length
  }
  if (last < text.length) segments.push({ text: text.slice(last), code: false })
  return segments
}

export function collapseHomeDir(path: string): string {
  return path.replace(/^\/(?:Users|home)\/[^/]+(?=\/|$)/, '~').replace(/^[A-Za-z]:\\Users\\[^\\]+/, '~')
}

const PROVIDER_PREFIX = /^(Codex|Claude Code|Claude|OpenCode|Hermes|Copilot|Grok|Pi)\b/

function providerLabel(code: string, message: string): string {
  // Notices Noop itself raises (e.g. a Settings change), even when they name an agent.
  if (code.startsWith('noop_')) return 'Noop'
  const fromMessage = PROVIDER_PREFIX.exec(message.trim())?.[1]
  if (fromMessage) return fromMessage
  if (CODEX_NOTICE_CODES.has(code)) return 'Codex'
  if (code.startsWith('claude_')) return 'Claude'
  if (code.startsWith('opencode_')) return 'OpenCode'
  if (code.startsWith('hermes_')) return 'Hermes'
  if (code.startsWith('pi_')) return 'Pi'
  return 'Agent'
}

function noticeKind(warning: Pick<AgentWarning, 'code' | 'severity' | 'message'>): string {
  const { code, message } = warning
  // Before the message checks: an MCP failure's cause can mention config.toml.
  if (code.includes('mcp_server')) return 'connector issue'
  if (code === 'config_warning' || /configuration setting|config\.toml/i.test(message)) {
    return 'config warning'
  }
  if (code === 'deprecation_notice' || /deprecat/i.test(message)) return 'deprecation notice'
  if (code === 'guardian_warning') return 'safety warning'
  if (code.startsWith('hook')) return 'hook failed'
  if (warning.severity === 'error') return 'error'
  if (warning.severity === 'info') return 'notice'
  return 'warning'
}

export function buildToastNotice(warning: AgentWarning): ToastNotice {
  const lines = warning.message.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
  const [first = warning.message.trim(), ...rest] = lines
  const details: NoticeDetail[] = rest.map((line) => {
    // Codex: `user (/Users/me/.codex/config.toml): \`features.x\` is ignored.`
    const layered = /^([\w-]+)\s+\(([^)]+)\):\s*(.*)$/.exec(line)
    if (layered) {
      const [, scope, path, text] = layered
      return {
        scope,
        path,
        displayPath: collapseHomeDir(path!),
        segments: splitInlineCode(text!),
      }
    }
    return { segments: splitInlineCode(line) }
  })
  return {
    key: noticeKey(warning),
    code: warning.code,
    severity: warning.severity,
    title: `${providerLabel(warning.code, warning.message)} ${noticeKind(warning)}`,
    summary: splitInlineCode(first),
    details,
    message: warning.message,
  }
}

/**
 * Turn raw warnings into the toasts that should be visible: only the `toast`
 * channel, one per content key (the newest wins), minus anything dismissed.
 */
export function selectToastNotices(
  warnings: readonly AgentWarning[],
  dismissed: ReadonlySet<string>
): ToastNotice[] {
  const byKey = new Map<string, ToastNotice>()
  for (const warning of warnings) {
    if (classifyNotice(warning) !== 'toast') continue
    const toast = buildToastNotice(warning)
    if (dismissed.has(toast.key)) continue
    byKey.delete(toast.key)
    byKey.set(toast.key, toast)
  }
  return [...byKey.values()]
}

/** Every toast auto-dismisses; more severe notices stay up a bit longer. */
export function toastAutoDismissMs(severity: NoticeSeverity): number {
  if (severity === 'error') return 10000
  if (severity === 'warning') return 8000
  return 5000
}

type KeyValueStorage = Pick<Storage, 'getItem' | 'setItem'>

export const DISMISSED_NOTICES_STORAGE_KEY = 'noop.dismissedNotices.v1'
const MAX_DISMISSED = 200

/** Persisted set of dismissed notice keys (newest last, capped). */
export function readDismissedNotices(storage: KeyValueStorage | null | undefined): string[] {
  if (!storage) return []
  try {
    const raw = storage.getItem(DISMISSED_NOTICES_STORAGE_KEY)
    const parsed: unknown = raw ? JSON.parse(raw) : []
    return Array.isArray(parsed) ? parsed.filter((entry): entry is string => typeof entry === 'string') : []
  } catch {
    return []
  }
}

export function persistDismissedNotice(
  storage: KeyValueStorage | null | undefined,
  key: string
): string[] {
  const next = [...readDismissedNotices(storage).filter((entry) => entry !== key), key].slice(-MAX_DISMISSED)
  if (storage) {
    try {
      storage.setItem(DISMISSED_NOTICES_STORAGE_KEY, JSON.stringify(next))
    } catch {
      // Storage full or unavailable: dismissal still applies for this session.
    }
  }
  return next
}
