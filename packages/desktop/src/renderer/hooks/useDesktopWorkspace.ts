import { useCallback, useEffect, useState } from 'react'
import type { DesktopWorkspaceStatus } from '../../shared/desktop-api'
import { ipcErrorMessage } from '@noop-build/unified-chat-ui'

export function useDesktopWorkspace() {
  const [status, setStatus] = useState<DesktopWorkspaceStatus | null>(null)
  const [operation, setOperation] = useState<
    | 'loading'
    | 'choosing'
    | 'selecting'
    | 'refreshing'
    | 'starting-preview'
    | 'stopping-preview'
    | null
  >('loading')
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let active = true
    const unsubscribe = window.noopDesktop.workspace.onStatusChange((next) => {
      if (active) setStatus(next)
    })
    void window.noopDesktop.workspace
      .getStatus()
      .then((next) => {
        if (!active) return
        setStatus(next)
        setError(null)
      })
      .catch((cause) => {
        if (!active) return
        setError(messageFor(cause))
      })
      .finally(() => {
        if (active) setOperation(null)
      })
    return () => {
      active = false
      unsubscribe()
    }
  }, [])

  const run = useCallback(
    async (
      nextOperation: Exclude<typeof operation, 'loading' | null>,
      action: () => Promise<DesktopWorkspaceStatus>
    ) => {
      setOperation(nextOperation)
      setError(null)
      try {
        const next = await action()
        setStatus(next)
        return next
      } catch (cause) {
        setError(messageFor(cause))
        throw cause
      } finally {
        setOperation(null)
      }
    },
    []
  )

  return {
    status,
    operation,
    error,
    refresh: () =>
      run('refreshing', () => window.noopDesktop.workspace.refresh()),
    select: (projectId: string) =>
      run('selecting', () =>
        window.noopDesktop.workspace.select(projectId)
      ),
    revealInFinder: (input?: { projectId?: string; relativePath?: string }) =>
      window.noopDesktop.workspace.revealInFinder(input),
    startPreview: () =>
      run('starting-preview', () =>
        window.noopDesktop.workspace.startPreview()
      ),
    stopPreview: () =>
      run('stopping-preview', () =>
        window.noopDesktop.workspace.stopPreview()
      ),
  }
}

function messageFor(value: unknown) {
  return ipcErrorMessage(value, 'The Desktop workspace operation failed.')
}
