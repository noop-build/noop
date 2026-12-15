export type DesktopAgentProtocolAvailability =
  | { available: true }
  | { available: false; message: string }

const PUBLIC_STARTUP_REASON_MAX_LENGTH = 600

/** `message` is the technical reason, shown under "Show details" on the failure screen. */
export function unavailableDesktopAgentProtocol(
  message: unknown
): Extract<DesktopAgentProtocolAvailability, { available: false }> {
  const source = String(message ?? '')
  const firstLine = source
    .split(/[\r\n]+/)
    .map((line) => line.trim())
    .find(Boolean)
  const reason = truncatePublicStartupReason(
    redactStartupSecrets(firstLine || 'The local agent runtime did not become ready.')
  )
  return { available: false, message: reason }
}

/** Whether the runtime's `initialize` answer is a usable Agent Protocol (threads and turns). */
export function agentProtocolAvailabilityFromInitialize(
  envelope: unknown
): DesktopAgentProtocolAvailability {
  if (isRecord(envelope) && isRecord(envelope.error)) {
    return unavailableDesktopAgentProtocol(publicProtocolError(envelope.error))
  }
  const capabilities =
    isRecord(envelope) &&
    isRecord(envelope.result) &&
    isRecord(envelope.result.capabilities)
      ? envelope.result.capabilities
      : null
  if (capabilities?.threads !== true || capabilities.turns !== true) {
    return unavailableDesktopAgentProtocol(
      'Agent Protocol returned incompatible capabilities.'
    )
  }
  return { available: true }
}

function redactStartupSecrets(value: string) {
  return value
    .replace(
      /\b(Bearer)\s+[^\s,;]+/gi,
      '$1 [redacted]'
    )
    .replace(
      /\b(OPENAI_API_KEY|OPENROUTER_API_KEY|COPILOT_GITHUB_TOKEN|NOOP_[A-Z0-9_]*(?:TOKEN|SECRET|KEY)|api[_-]?key|token|secret|password|credential)\b(\s*(?:=|:)\s*)(?:"[^"]*"|'[^']*'|[^\s,;"']+)/gi,
      '$1$2[redacted]'
    )
    .replace(
      /([?&](?:api[_-]?key|token|secret|password|credential)=[^&#\s]+)/gi,
      (match) => `${match.slice(0, match.indexOf('=') + 1)}[redacted]`
    )
    .replace(/\b(?:sk-[A-Za-z0-9_-]+|gh[opsu]_[A-Za-z0-9_]+)\b/g, '[redacted]')
}

function truncatePublicStartupReason(value: string) {
  if (value.length <= PUBLIC_STARTUP_REASON_MAX_LENGTH) return value
  return `${value.slice(0, PUBLIC_STARTUP_REASON_MAX_LENGTH - 1).trimEnd()}…`
}

function publicProtocolError(error: Record<string, unknown>) {
  const details = isRecord(error.data) ? error.data : null
  // The daemon sets `data.reason` to the error code; only a real reason is worth showing.
  return [
    typeof details?.reason === 'string' && details.reason !== error.code
      ? details.reason
      : null,
    typeof error.message === 'string' ? error.message : null,
  ]
    .filter((value): value is string => Boolean(value))
    .join(': ')
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
