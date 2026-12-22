import type {
  EventsReadResponse,
  ThreadReadResponse,
} from '@noop-build/agent-protocol/generated'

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
