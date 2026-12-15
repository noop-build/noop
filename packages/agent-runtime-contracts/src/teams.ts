// Bot teams as clients see them (docs/design/bot-messaging.md): one team per
// leader thread, every party a bot, messages addressed by name. Types only.
import type { AgentHarnessId } from './harness-catalog.js'

/**
 * A party's status as clients see it. Only the lifecycle (starting, stopped,
 * failed, not started) is stored; working/idle is whether its thread runs a
 * turn right now, as the runtime reported it.
 */
export type TeamPartyStatus = 'not started' | 'starting' | 'working' | 'idle' | 'stopped' | 'failed'

/** `assignment` is the task a leader gave with `recruit`: the member's first message, not something said in the channel. */
export type TeamMessageKind = 'message' | 'assignment' | 'question' | 'done' | 'decline' | 'escalation'

export type Team = {
  teamId: string
  leaderThreadId: string
  projectId: string
  createdAt: string
  endedAt: string | null
  /** The loop guard is holding member-to-member messages until the leader or the user writes. */
  loopHeld: boolean
}

export type TeamParty = {
  /** The bot's name, unique in the team; the leader is also reachable as `leader`. */
  name: string
  teamId: string
  role: 'leader' | 'member'
  /** Always set: every party is a bot, temporary or lasting. */
  botId: string
  temporary: boolean
  agentId: AgentHarnessId
  modelRef: string | null
  threadId: string | null
  status: TeamPartyStatus
  /** The member's current task text; null when it has none (and for the leader). */
  assignment: string | null
  lastError: string | null
  /**
   * Set while the party's account is at its usage or rate limit: when it resets
   * (ISO), or `unknown`. Messages to it are held meanwhile.
   */
  limitedUntil: string | null
  createdAt: string
  updatedAt: string
}

export type TeamMessage = {
  messageId: string
  sequence: number
  teamId: string
  /** `leader`, a member name, or `user` (a channel post from the app). */
  from: string
  /** `leader`, a member name, or `team`. */
  to: string
  kind: TeamMessageKind
  body: string
  replyTo: string | null
  /** User posts only: the parties @-mentioned to handle it; empty = the leader. */
  mentions: string[]
  /** Everyone the message was addressed to when it was sent. */
  recipients: string[]
  /** Recipients not yet delivered to; empty = fully delivered. */
  pendingFor: string[]
  createdAt: string
}

export type CanvasLineageRelation = 'root' | 'handoff' | 'fork'

export type CanvasLineageRecord = {
  threadId: string
  projectId: string
  /**
   * When null, this conversation attaches directly under its Project Root Node (`project:<projectId>`).
   * When set to a threadId, this conversation attaches as a child node under `thread:<parentThreadId>`.
   */
  parentThreadId: string | null
  relation: CanvasLineageRelation
  forkedFromThreadId: string | null
  forkedFromTurnId: string | null
  handoffFromTurnId: string | null
  handoffSummary: string | null
  handoffSummaryConsumed?: boolean
  createdAt: string
}

export type OrchestrationSnapshot = {
  teams: Team[]
  parties: TeamParty[]
  messages: TeamMessage[]
  lineage: Record<string, CanvasLineageRecord>
}
