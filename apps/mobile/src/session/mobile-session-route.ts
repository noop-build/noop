import type { ExecutionHostId } from '../../vendor/orca/shared/execution-host'
import {
  HOST_SESSION_ROUTE,
  STANDALONE_SESSION_PARAM,
  type HostStackRouteTarget
} from '../navigation/host-stack-navigation'

export type MobileSessionRouteParams = {
  hostId: string
  worktreeId: string
  paneKey?: string
  name?: string
  /** The server a `runtime:` workspace runs on; absent for the desktop's own workspaces. */
  executionHost?: ExecutionHostId
  /** Opens in place of the host's list, so Back returns to the opener. */
  standalone?: boolean
  /** The bot whose chat this is (All Bots); the header shows its avatar and name. */
  botId?: string
}

// Leave identities raw because the navigator owns parameter encoding.
export function mobileSessionRouteTarget({
  hostId,
  worktreeId,
  name,
  paneKey,
  executionHost,
  standalone,
  botId
}: MobileSessionRouteParams): HostStackRouteTarget {
  return {
    name: HOST_SESSION_ROUTE,
    params: {
      hostId,
      worktreeId,
      ...(name ? { name } : {}),
      ...(paneKey ? { paneKey } : {}),
      ...(executionHost ? { executionHost } : {}),
      ...(standalone ? { [STANDALONE_SESSION_PARAM]: '1' } : {}),
      ...(botId ? { botId } : {})
    }
  }
}
