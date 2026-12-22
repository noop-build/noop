import type { StructuredAgentSessionState } from '../../../../vendor/orca/shared/agent-session/structured-agent-session-reducer'
import {
  runningStructuredAgentSessionTurnId,
  structuredAgentSessionHostSaysWorking
} from '../../../../vendor/orca/shared/agent-session/view/structured-agent-session-live-turn'
import { isStructuredAgentSessionMainAgentWorking } from '../../../../vendor/orca/shared/agent-session/view/structured-agent-session-main-agent-working'

export function mobileStructuredAgentSessionWorking(state: StructuredAgentSessionState): boolean {
  return structuredAgentSessionHostSaysWorking(state.working, () =>
    isStructuredAgentSessionMainAgentWorking(
      runningStructuredAgentSessionTurnId(state),
      state.submissions,
      state.fence
    )
  )
}
