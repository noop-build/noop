import { useSyncExternalStore } from 'react'
import type { NoticeToasterProps } from '@noop-build/unified-chat-ui'

type Notice = NoticeToasterProps['warnings'][number]

/** Toasts for MCP server changes, fed into the app's NoticeToaster next to the agents' notices. */
let notices: readonly Notice[] = []
const listeners = new Set<() => void>()

/** Shows "<what>. Applies to new sessions." */
export function announceMcpChange(what: string) {
  notices = [
    ...notices.slice(-19),
    { code: 'noop_host_mcp_change', severity: 'info', recoverable: true, message: `${what}. Applies to new sessions.` },
  ]
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function useMcpChangeNotices(): readonly Notice[] {
  return useSyncExternalStore(subscribe, () => notices)
}
