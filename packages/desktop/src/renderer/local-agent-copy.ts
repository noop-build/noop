import type { DesktopAgentAuth, DesktopLocalAgentStatus } from '../shared/desktop-api'

export type LocalAgentStatusDot = 'success' | 'warning' | 'destructive' | 'faint'

const AUTH_STATUS: Record<DesktopAgentAuth, { dot: LocalAgentStatusDot; text: string }> = {
  'signed-in': { dot: 'success', text: 'Signed in' },
  'api-key': { dot: 'success', text: 'Using API key' },
  'key-rejected': { dot: 'warning', text: 'API key rejected or expired' },
  unconfirmed: { dot: 'warning', text: "Couldn't check sign-in" },
  'signed-out': { dot: 'destructive', text: 'Not signed in' },
  unknown: { dot: 'faint', text: 'Sign-in not checked' },
}

/**
 * The row's status line. An installed agent shows its sign-in state; a re-check
 * keeps the previous result (main keeps `auth` while `checking`).
 */
export function localAgentStatus(agent: DesktopLocalAgentStatus): {
  dot: LocalAgentStatusDot
  text: string
  checking: boolean
} {
  if (agent.management === 'coming-soon') return { dot: 'warning', text: 'Coming soon', checking: false }
  if (!agent.detected) return { dot: 'faint', text: 'Not found', checking: false }
  if (agent.signInFailure) {
    return {
      dot: 'warning',
      text: agent.signInFailure.reason ?? 'Sign-in did not complete',
      checking: false,
    }
  }
  const readiness = agent.readiness
  if (readiness?.auth) return { ...AUTH_STATUS[readiness.auth], checking: false }
  if (readiness?.state === 'checking') return { dot: 'faint', text: 'Checking…', checking: true }
  // Not checked yet. A disabled agent keeps its last result.
  return { ...AUTH_STATUS.unknown, checking: false }
}
