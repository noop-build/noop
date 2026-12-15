import type {
  EventsReadResponse,
  ThreadReadResponse,
} from '@noop-build/agent-protocol/generated'
import type {
  AgentHarnessId,
  AgentHarnessRuntimeStatus,
  CodexProfileKind,
} from './catalog'

export type {
  AgentHarnessId,
  AgentHarnessRuntimeStatus,
  CodexProfileKind,
}

export type ThreadGoalSummary = {
  objective: string
  status:
    | 'active'
    | 'paused'
    | 'blocked'
    | 'usageLimited'
    | 'budgetLimited'
    | 'complete'
  tokenBudget?: number
  tokensUsed: number
  timeUsedMs: number
  createdAt: string
  updatedAt: string
}

export type AgentThread = ThreadReadResponse['thread'] & {
  goal?: ThreadGoalSummary
}
export type AgentTurn = NonNullable<AgentThread['turns']>['data'][number]
export type AgentItem = AgentTurn['items'][number]
export type AgentToolCall = Extract<AgentItem, { type: 'toolCall' }>
export type AgentProtocolEvent = EventsReadResponse['events'][number]
export type AgentApproval = Extract<
  AgentProtocolEvent['event'],
  { type: 'approval.changed' }
>['approval']
export type AgentUserInput = Extract<
  AgentProtocolEvent['event'],
  { type: 'userInput.changed' }
>['request']
export type AgentUsage = Extract<
  AgentProtocolEvent['event'],
  { type: 'usage.updated' }
>['usage']
export type AgentWarning = Extract<
  AgentProtocolEvent['event'],
  { type: 'warning.raised' }
>['warning']

export type UnifiedCodexAccountSummary = {
  accountRef: string
  email: string | null
  kind?: CodexProfileKind
  planType?: string | null
  isDefault?: boolean
  status: 'checking' | 'connected' | 'reauth_required' | 'unavailable'
  models?: Array<{
    id: string
    model: string
    displayName: string
    isDefault: boolean
  }>
}

export type UnifiedClaudeAccountSummary = {
  accountRef: string
  label?: string | null
  email?: string | null
  isDefault?: boolean
  /** The Claude CLI's model list for this account (`value` is the key the CLI accepts). */
  models?: Array<{
    value: string
    resolvedModel?: string | null
    displayName: string
  }>
}

export type UnifiedOrchestrationWorkerSummary = {
  dispatchId: string
  agentId: AgentHarnessId
  threadId: string | null
  status: 'starting' | 'working' | 'waiting' | 'completed' | 'failed' | 'stopped'
}

