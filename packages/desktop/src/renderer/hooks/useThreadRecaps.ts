import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { AgentThread } from '@noop-build/unified-chat-ui'
import type {
  DesktopLocalAgentId,
  OrchestrationSnapshot,
  ThreadRecapSnapshot,
  ThreadRecapSyncRequest,
} from '../../shared/desktop-api'
import { teamSenderName } from '@noop-build/unified-chat-ui'
import {
  computeThreadRecapMilestone,
  filterThreadForRecap,
  largestFibonacciMilestone,
} from '../../shared/thread-recap-model'

const TEAM_RECAP_PREFIX = 'team:'
const TEAM_RECAP_MAX_MESSAGES = 16
const TEAM_RECAP_MAX_BODY = 500

const EMPTY_RECAP_SNAPSHOT: ThreadRecapSnapshot = {
  recaps: {},
  generatingThreadIds: [],
}

export function useThreadRecaps(options: {
  threads: readonly AgentThread[]
  resolveAgentForThread: (thread: AgentThread) => DesktopLocalAgentId
  projectRootsById: ReadonlyMap<string, string>
  /** Teams to name: each group chat is recapped as thread `team:<teamId>`. */
  orchestration?: Pick<OrchestrationSnapshot, 'teams' | 'parties' | 'messages'>
}) {
  const [snapshot, setSnapshot] =
    useState<ThreadRecapSnapshot>(EMPTY_RECAP_SNAPSHOT)
  const dispatchedMilestonesRef = useRef<Map<string, string>>(new Map())

  useEffect(() => {
    let mounted = true
    const api = window.noopDesktop.threadRecap
    if (!api) return
    const unsub = api.onChange((next) => {
      if (mounted) setSnapshot(next)
    })
    void api
      .getSnapshot()
      .then((initial) => {
        if (!mounted) return
        setSnapshot(initial)
      })
      .catch(() => undefined)
    return () => {
      mounted = false
      unsub()
    }
  }, [])

  // Watch all active threads and trigger non-blocking Fibonacci recap jobs
  // whenever Turn 1 prompt arrives (`prompt:1`) or a Fibonacci turn completes (`turn:1,2,3,5,8,13...`)
  useEffect(() => {
    const api = window.noopDesktop.threadRecap
    if (!api || options.threads.length === 0) return

    const toSync: ThreadRecapSyncRequest[] = []
    for (const thread of options.threads) {
      if (thread.status.state === 'closed') continue
      const milestone = computeThreadRecapMilestone(thread)
      if (!milestone.shouldTrigger || !milestone.milestoneKey) continue

      const existing = snapshot.recaps[thread.threadId]
      if (existing?.milestoneKey === milestone.milestoneKey) {
        dispatchedMilestonesRef.current.set(
          thread.threadId,
          milestone.milestoneKey
        )
        continue
      }

      if (
        dispatchedMilestonesRef.current.get(thread.threadId) ===
        milestone.milestoneKey
      ) {
        continue
      }

      const filtered = filterThreadForRecap(thread)
      if (filtered.turns.length === 0) continue

      dispatchedMilestonesRef.current.set(
        thread.threadId,
        milestone.milestoneKey
      )
      toSync.push({
        threadId: thread.threadId,
        milestoneKey: milestone.milestoneKey,
        totalTurnCount: filtered.totalTurnCount,
        completedTurnCount: filtered.completedTurnCount,
        nativeTitle: filtered.nativeTitle,
        goalObjective: filtered.goalObjective,
        turns: filtered.turns,
        agentId: options.resolveAgentForThread(thread),
        workspaceRoot: options.projectRootsById.get(thread.projectId) ?? null,
      })
    }

    if (toSync.length > 0) {
      void api.sync(toSync).catch(() => undefined)
    }
  }, [
    options.projectRootsById,
    options.resolveAgentForThread,
    options.threads,
    snapshot.recaps,
  ])

  // Name each group chat from its team messages, through the same recap pipeline,
  // at Fibonacci message counts (`msg:1,2,3,5,8...`).
  const orchestration = options.orchestration
  useEffect(() => {
    const api = window.noopDesktop.threadRecap
    if (!api || !orchestration) return

    const toSync: ThreadRecapSyncRequest[] = []
    for (const team of orchestration.teams) {
      const parties = orchestration.parties.filter((p) => p.teamId === team.teamId)
      if (!parties.some((p) => p.role === 'member')) continue
      const messages = orchestration.messages
        .filter((m) => m.teamId === team.teamId)
        .sort((a, b) => a.sequence - b.sequence)
      if (messages.length === 0) continue

      const threadId = TEAM_RECAP_PREFIX + team.teamId
      const milestoneKey = `msg:${largestFibonacciMilestone(messages.length)}`
      if (snapshot.recaps[threadId]?.milestoneKey === milestoneKey) {
        dispatchedMilestonesRef.current.set(threadId, milestoneKey)
        continue
      }
      if (dispatchedMilestonesRef.current.get(threadId) === milestoneKey) continue
      dispatchedMilestonesRef.current.set(threadId, milestoneKey)

      toSync.push({
        threadId,
        milestoneKey,
        totalTurnCount: messages.length,
        completedTurnCount: messages.length,
        nativeTitle: null,
        goalObjective: null,
        turns: messages.slice(0, TEAM_RECAP_MAX_MESSAGES).map((m, i) => {
          const body = m.body.slice(0, TEAM_RECAP_MAX_BODY)
          return {
            turnNumber: i + 1,
            status: 'completed',
            user: m.from === 'user' ? body : '',
            assistant: m.from === 'user' ? '' : `${teamSenderName(m.from, parties)}: ${body}`,
          }
        }),
        agentId: null,
        workspaceRoot: null,
      })
    }

    if (toSync.length > 0) {
      void api.sync(toSync).catch(() => undefined)
    }
  }, [orchestration, snapshot.recaps])

  // teamId → generated group title; the deterministic digest (just the first
  // message) does not count, so the party names stay the fallback.
  const teamTitles = useMemo(() => {
    const titles: Record<string, string> = {}
    for (const team of orchestration?.teams ?? []) {
      const recap = snapshot.recaps[TEAM_RECAP_PREFIX + team.teamId]
      if (recap && recap.source !== 'filtered-digest' && recap.title.trim()) {
        titles[team.teamId] = recap.title.trim()
      }
    }
    return titles
  }, [orchestration?.teams, snapshot.recaps])

  const refreshThreadRecap = useCallback(
    async (thread: AgentThread) => {
      const api = window.noopDesktop.threadRecap
      if (!api) return
      const milestone = computeThreadRecapMilestone(thread)
      const filtered = filterThreadForRecap(thread)
      if (filtered.turns.length === 0) return
      await api.sync([
        {
          threadId: thread.threadId,
          milestoneKey: milestone.milestoneKey || `manual:${filtered.totalTurnCount}`,
          totalTurnCount: filtered.totalTurnCount,
          completedTurnCount: filtered.completedTurnCount,
          nativeTitle: filtered.nativeTitle,
          goalObjective: filtered.goalObjective,
          turns: filtered.turns,
          agentId: options.resolveAgentForThread(thread),
          workspaceRoot: options.projectRootsById.get(thread.projectId) ?? null,
          force: true,
        },
      ])
    },
    [options.projectRootsById, options.resolveAgentForThread]
  )

  const generatingSet = useMemo(
    () => new Set(snapshot.generatingThreadIds),
    [snapshot.generatingThreadIds]
  )

  return {
    recaps: snapshot.recaps,
    generatingThreadIds: generatingSet,
    teamTitles,
    refreshThreadRecap,
  }
}
