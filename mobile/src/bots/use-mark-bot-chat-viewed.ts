import { useEffect, useRef } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { botsListKey, markBotChatViewed } from './bots-list-query'
import type { MobileSessionTab } from '../session/tabs/mobile-session-tabs'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'

/** The bot chat shown on the phone counts as viewed on the desktop: once when it is shown, and again
 *  whenever the desktop reports it unread (new activity) while it stays shown. */
export function useMarkBotChatViewed(
  client: RpcClient | null,
  hostId: string,
  connected: boolean,
  tab: MobileSessionTab | undefined
): void {
  const queryClient = useQueryClient()
  const sentRef = useRef<{ id: string; activity: number } | null>(null)
  const id = tab?.type === 'terminal' ? tab.id : null
  const unread = tab?.type === 'terminal' && tab.unread === true
  const activity = (tab?.type === 'terminal' ? tab.agentStatus?.updatedAt : undefined) ?? 0
  useEffect(() => {
    if (!client || !connected || !id) {
      return
    }
    const last = sentRef.current
    if (last?.id === id && (!unread || last.activity === activity)) {
      return
    }
    sentRef.current = { id, activity }
    void markBotChatViewed(client, id)
      // All Bots' unread dot reads bots.list.
      .then(() => queryClient.invalidateQueries({ queryKey: botsListKey(hostId) }))
      .catch((error: unknown) => console.warn('[bots] mark chat viewed failed', error))
  }, [activity, client, connected, hostId, id, queryClient, unread])
}
