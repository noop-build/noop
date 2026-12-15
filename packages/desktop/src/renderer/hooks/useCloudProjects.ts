import { useCallback, useEffect, useState } from 'react'
import type { DesktopCloudProjectsStatus } from '../../shared/desktop-api'
import { ipcErrorMessage } from '@noop-build/unified-chat-ui'

const INITIAL_CLOUD_STATUS: DesktopCloudProjectsStatus = {
  available: false,
  signedIn: false,
  loading: false,
  projects: [],
  activeCloudProjectId: null,
  sandboxState: 'absent',
  preview: { status: 'stopped' },
  files: [],
  filesTruncated: false,
  error: null,
}

export function useCloudProjects() {
  const [status, setStatus] =
    useState<DesktopCloudProjectsStatus>(INITIAL_CLOUD_STATUS)
  const [operation, setOperation] = useState<
    | 'refreshing'
    | 'creating'
    | 'selecting'
    | 'removing'
    | 'starting-preview'
    | 'stopping-preview'
    | null
  >(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!window.noopDesktop.cloudProjects) return
    let active = true
    const unsubscribe = window.noopDesktop.cloudProjects.onStatusChange(
      (next) => {
        if (active) setStatus(next)
      }
    )
    void window.noopDesktop.cloudProjects
      .getStatus()
      .then((next) => {
        if (active) setStatus(next)
      })
      .catch(() => undefined)
    return () => {
      active = false
      unsubscribe()
    }
  }, [])

  const run = useCallback(
    async (
      nextOperation: NonNullable<typeof operation>,
      action: () => Promise<DesktopCloudProjectsStatus>
    ) => {
      setOperation(nextOperation)
      setError(null)
      try {
        const next = await action()
        setStatus(next)
        return next
      } catch (cause) {
        setError(ipcErrorMessage(cause, 'Cloud project operation failed.'))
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
    error: error ?? status.error,
    refresh: () =>
      run('refreshing', () => window.noopDesktop.cloudProjects.refresh()),
    createProject: (input?: { title?: string }) =>
      run('creating', () => window.noopDesktop.cloudProjects.create(input)),
    removeProject: (projectId: string) =>
      run('removing', () =>
        window.noopDesktop.cloudProjects.remove(projectId)
      ),
    selectProject: (projectId: string | null) =>
      run('selecting', () =>
        window.noopDesktop.cloudProjects.select(projectId)
      ),
    startPreview: (projectId?: string) =>
      run('starting-preview', () =>
        window.noopDesktop.cloudProjects.startPreview(projectId)
      ),
    stopPreview: (projectId?: string) =>
      run('stopping-preview', () =>
        window.noopDesktop.cloudProjects.stopPreview(projectId)
      ),
  }
}
