import type { StatusTone } from '@noop-ui/mobile/StatusDot'
import type { ConnectionState } from './connection-state'
import { isConnectionDialing, type ConnectionVerdict } from './connection-health'

const stateTones: Record<ConnectionState, StatusTone> = {
  connected: 'success',
  connecting: 'warning',
  handshaking: 'warning',
  reconnecting: 'warning',
  disconnected: 'muted',
  'auth-failed': 'danger'
}

// Prefer verdict severity over transport state: reconnecting can already mean a user-visible error, so the dot must match the label.
export function connectionStatusTone(
  state: ConnectionState,
  verdict?: ConnectionVerdict
): StatusTone {
  if (verdict?.kind === 'unreachable' || verdict?.kind === 'auth-failed') {
    return 'danger'
  }
  if (verdict?.kind === 'warning' || (verdict && isConnectionDialing(verdict))) {
    return 'warning'
  }
  return stateTones[state] ?? 'muted'
}
