import { decodeAgentChildWorkViews } from '../../vendor/orca/shared/agent-status/child-work/agent-status-child-work-view-wire'
import { decodeAgentSubagentsField } from '../../vendor/orca/shared/agent-status/contracts/agent-status-subagent-snapshot'
import { buildRunningAgentChildRowModels } from '../../vendor/orca/shared/running-agent-child-rows'
import type { RuntimeWorktreeAgentRow } from '../../vendor/orca/shared/runtime-types'

/** Read the optional catalog fields permissively, including hosts with no child roster. */
export function worktreeAgentChildRows(agent: RuntimeWorktreeAgentRow, live: boolean) {
  return buildRunningAgentChildRowModels(
    {
      children: decodeAgentChildWorkViews(agent.children),
      subagents: decodeAgentSubagentsField(agent.subagents)
    },
    {
      parentEvidenceFresh: agent.subagentObservation === 'live',
      transportObservation: live ? 'live' : 'unverifiable',
      parentObservedAt: agent.updatedAt,
      hostClockOffsetMs: 0
    }
  )
}
