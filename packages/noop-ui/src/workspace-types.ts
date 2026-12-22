// Account and worker summaries the workspace components read. Agent Protocol types are in ./types.
import type { AgentHarnessId, CodexProfileKind } from './catalog'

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
