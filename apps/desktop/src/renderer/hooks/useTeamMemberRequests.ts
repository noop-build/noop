import { useEffect, useMemo, useState } from 'react'
import type {
  AgentApproval,
  AgentProtocolEvent,
  AgentUserInput,
} from 'noop-ui/agent'
import type {
  UnifiedAgentProtocolClient,
} from 'noop-ui/workspace'

/**
 * Pending approvals and questions of a team's member threads, for the leader
 * chat. The chat hook only follows the selected thread, so each member thread
 * is read once (its side events) and then followed live from that cursor.
 * An entry leaves as soon as its approval or question is no longer pending,
 * whichever chat answered it.
 */
export function useTeamMemberRequests(client: UnifiedAgentProtocolClient, threadIds: readonly string[]) {
  const [approvals, setApprovals] = useState<Record<string, AgentApproval>>({})
  const [userInputs, setUserInputs] = useState<Record<string, AgentUserInput>>({})
  const key = threadIds.join('\n')

  useEffect(() => {
    setApprovals({})
    setUserInputs({})
    if (!key) return
    let active = true
    const unsubscribes: Array<() => void> = []
    const apply = (events: readonly AgentProtocolEvent[]) => {
      if (!active) return
      const approvalEvents = events.flatMap((e) => (e.event.type === 'approval.changed' ? [e.event.approval] : []))
      const inputEvents = events.flatMap((e) => (e.event.type === 'userInput.changed' ? [e.event.request] : []))
      if (approvalEvents.length > 0) {
        setApprovals((current) => {
          const next = { ...current }
          for (const approval of approvalEvents) next[approval.approvalId] = approval
          return next
        })
      }
      if (inputEvents.length > 0) {
        setUserInputs((current) => {
          const next = { ...current }
          for (const request of inputEvents) next[request.inputRequestId] = request
          return next
        })
      }
    }
    for (const threadId of key.split('\n')) {
      void client
        .request('events/read', { threadId, metadataOnly: true })
        .then((read) => {
          if (!active) return
          apply(read.events)
          unsubscribes.push(
            client.subscribe({ threadId, cursor: read.cursor }, (notification) => {
              if (notification.method === 'events/batch') apply(notification.params.events)
            }, (error) => console.warn('[team] member request stream failed', threadId, error))
          )
        })
        .catch((error: unknown) => console.warn('[team] failed to read member requests', threadId, error))
    }
    return () => {
      active = false
      for (const unsubscribe of unsubscribes) unsubscribe()
    }
  }, [client, key])

  const pendingApprovals = useMemo(
    () => Object.values(approvals).filter((a) => a.status === 'pending'),
    [approvals]
  )
  const pendingUserInputs = useMemo(
    () => Object.values(userInputs).filter((r) => r.status === 'pending'),
    [userInputs]
  )
  return { approvals: pendingApprovals, userInputs: pendingUserInputs }
}
