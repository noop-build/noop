import { useCallback, useEffect, useState } from 'react'
import type {
  DesktopGitStatusSnapshot,
  OrchestrationSnapshot,
} from '../../shared/desktop-api'

const EMPTY_ORCHESTRATION: OrchestrationSnapshot = {
  teams: [],
  parties: [],
  messages: [],
  lineage: {},
}

export function useOrchestrationState(activeProjectId: string | null) {
  const [snapshot, setSnapshot] = useState<OrchestrationSnapshot>(EMPTY_ORCHESTRATION)
  const [gitStatus, setGitStatus] = useState<DesktopGitStatusSnapshot | null>(null)
  const [gitLoading, setGitLoading] = useState(false)

  const refreshGitStatus = useCallback(
    async (projectId = activeProjectId) => {
      if (!projectId) return
      setGitLoading(true)
      try {
        const status = await window.noopDesktop.workspace.gitStatus(projectId)
        setGitStatus(status)
      } catch {
        setGitStatus(null)
      } finally {
        setGitLoading(false)
      }
    },
    [activeProjectId]
  )

  useEffect(() => {
    let mounted = true
    const unsubOrch = window.noopDesktop.orchestration.onChange((next) => {
      if (mounted) setSnapshot(next)
    })
    void window.noopDesktop.orchestration
      .getSnapshot()
      .then((initialOrch) => {
        if (mounted) setSnapshot(initialOrch)
      })
      .catch(() => undefined)
    return () => {
      mounted = false
      unsubOrch()
    }
  }, [])

  useEffect(() => {
    void refreshGitStatus(activeProjectId)
  }, [activeProjectId, refreshGitStatus])

  return {
    snapshot,
    gitStatus,
    gitLoading,
    refreshGitStatus,
    handoff: window.noopDesktop.orchestration.handoff,
    recordLineage: window.noopDesktop.orchestration.recordLineage,
    postToTeam: window.noopDesktop.orchestration.postToTeam,
    stopParty: window.noopDesktop.orchestration.stopParty,
    steerPendingMessage: window.noopDesktop.orchestration.steerPendingMessage,
    dropPendingMessage: window.noopDesktop.orchestration.dropPendingMessage,
    addBots: window.noopDesktop.orchestration.addBots,
  }
}
