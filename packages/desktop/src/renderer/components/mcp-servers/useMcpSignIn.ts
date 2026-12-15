import { useCallback, useEffect, useRef, useState } from 'react'
import { announceMcpChange } from './change-notices'
import { errorText, signInCauseText } from './mcp-servers-model'

export type McpSignInOutcome = { serverId: string; ok: boolean; text: string | null }

export type McpSignIn = {
  /** The server whose sign-in is starting or waiting on the browser. */
  pendingServerId: string | null
  /** True until main has opened the browser. */
  starting: boolean
  outcome: McpSignInOutcome | null
  start(serverId: string, name: string): Promise<void>
  cancel(): void
}

/** One sign-in at a time: main opens the browser, and the result arrives through `onChanged`. */
export function useMcpSignIn(): McpSignIn {
  const [pendingServerId, setPendingServerId] = useState<string | null>(null)
  const [starting, setStarting] = useState(false)
  const [outcome, setOutcome] = useState<McpSignInOutcome | null>(null)
  const attempt = useRef<{ serverId: string; name: string; attemptId: string | null } | null>(null)

  useEffect(
    () =>
      window.noopDesktop.mcpServers.onChanged((event) => {
        const current = attempt.current
        if (!event.signIn || !current || event.signIn.attemptId !== current.attemptId) return
        attempt.current = null
        setPendingServerId(null)
        const result = event.signIn.result
        if (result.ok) {
          setOutcome({ serverId: current.serverId, ok: true, text: null })
          announceMcpChange(`Signed in to ${current.name}`)
          return
        }
        const text =
          result.code === 'mcp_sign_in_timeout'
            ? 'Sign-in timed out. Try again.'
            : result.code === 'mcp_sign_in_denied'
              ? 'Sign-in was declined.'
              : ['Sign-in failed.', signInCauseText(result.message)].filter(Boolean).join(' ')
        setOutcome({ serverId: current.serverId, ok: false, text })
      }),
    []
  )

  const start = useCallback(async (serverId: string, name: string) => {
    const previous = attempt.current
    if (previous?.attemptId) void window.noopDesktop.mcpServers.signIn.cancel(previous.attemptId).catch(() => undefined)
    attempt.current = { serverId, name, attemptId: null }
    setPendingServerId(serverId)
    setStarting(true)
    setOutcome(null)
    try {
      const { attemptId } = await window.noopDesktop.mcpServers.signIn.start(serverId)
      if (attempt.current?.serverId === serverId) attempt.current.attemptId = attemptId
    } catch (error) {
      attempt.current = null
      setPendingServerId(null)
      setOutcome({ serverId, ok: false, text: ['Sign-in failed.', errorText(error, '')].filter(Boolean).join(' ') })
    } finally {
      setStarting(false)
    }
  }, [])

  const cancel = useCallback(() => {
    const current = attempt.current
    attempt.current = null
    setPendingServerId(null)
    setOutcome(null)
    if (current?.attemptId) void window.noopDesktop.mcpServers.signIn.cancel(current.attemptId).catch(() => undefined)
  }, [])

  return { pendingServerId, starting, outcome, start, cancel }
}
