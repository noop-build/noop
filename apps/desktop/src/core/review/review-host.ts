import { randomUUID } from 'node:crypto'
import type { AgentApproval } from '@noop-build/agent-runtime-contracts' with {
  'resolution-mode': 'import',
}
import {
  classifyReviewApproval,
  emptyReviewApprovalSummary,
  recordReviewApproval,
  reviewApprovalChoice,
  type ReviewApprovalSummary,
} from './review-approvals'
import type { ReviewHost } from './review-runner'
import { gitExec, type GitExec } from './review-target'

/** One Agent Protocol request against the local App Server; resolves to `result`, throws on error. */
export type AgentProtocolCall = (
  method: string,
  params: Record<string, unknown>
) => Promise<Record<string, unknown>>

const TERMINAL_TURN_STATUSES = new Set(['completed', 'failed', 'interrupted', 'cancelled'])

/**
 * The real ReviewHost: every review runs on a FRESH thread of the reviewer
 * harness in the reviewed project, so it never sees (or pollutes) the chat
 * whose work it reviews. The thread is closed once the reply is read.
 */
export function createAgentProtocolReviewHost(deps: {
  call: AgentProtocolCall
  /** The open Noop project whose root contains `cwd`. */
  projectIdForCwd: (cwd: string) => string | null
  /** The App Server accountRef that selects the reviewer harness. */
  accountRefForHarness: (harness: string, accountRef?: string) => string | null
  git?: GitExec
  pollIntervalMs?: number
  timeoutMs?: number
  sleep?: (ms: number) => Promise<void>
}): ReviewHost {
  const pollIntervalMs = deps.pollIntervalMs ?? 1_500
  const timeoutMs = deps.timeoutMs ?? 20 * 60_000
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)))

  const startThread = async (input: {
    harness: string
    accountRef?: string
    modelRef?: string
    cwd: string
  }) => {
    const projectId = deps.projectIdForCwd(input.cwd)
    if (!projectId) throw new Error(`No open Noop project contains ${input.cwd}.`)
    const accountRef = deps.accountRefForHarness(input.harness, input.accountRef)
    const started = await deps.call('thread/start', {
      projectId,
      // The reviewer runs in the repo under review, which need not be its project's folder (a member's work folder).
      cwd: input.cwd,
      ...(accountRef ? { accountRef } : {}),
      ...(input.modelRef ? { modelRef: input.modelRef } : {}),
      idempotencyKey: `review-thread-${randomUUID()}`,
    })
    if (typeof started.threadId !== 'string') throw new Error('thread/start returned no thread.')
    return started.threadId
  }

  /**
   * Nobody watches a reviewer thread, so the review answers its approvals
   * itself: read-only commands are allowed once, everything else is denied
   * (see classifyReviewApproval). Approvals arrive as `approval.changed` events.
   */
  const answerApprovals = async (
    threadId: string,
    state: { cursor: string | undefined; answered: Set<string>; summary: ReviewApprovalSummary }
  ) => {
    const read = await deps.call('events/read', {
      threadId,
      ...(state.cursor ? { cursor: state.cursor } : {}),
    })
    if (typeof read.cursor === 'string') state.cursor = read.cursor
    const events = Array.isArray(read.events) ? read.events.filter(isRecord) : []
    const pending = new Map<string, AgentApproval>()
    for (const entry of events) {
      // events/read returns envelopes ({ cursor, event: {...} }); accept a bare event too.
      const event = isRecord(entry.event) ? entry.event : entry
      if (event.type !== 'approval.changed' || !isRecord(event.approval)) continue
      const approval = event.approval as unknown as AgentApproval
      if (approval.status === 'pending') pending.set(approval.approvalId, approval)
      else pending.delete(approval.approvalId)
    }
    for (const approval of pending.values()) {
      if (state.answered.has(approval.approvalId)) continue
      state.answered.add(approval.approvalId)
      const decision = classifyReviewApproval(approval)
      const choice = reviewApprovalChoice(approval.choices ?? [], decision.decision)
      if (!choice) continue
      const responded = await deps
        .call('approval/respond', {
          threadId,
          approvalId: approval.approvalId,
          choiceId: choice.choiceId,
          idempotencyKey: `review-approval-${approval.approvalId}`,
        })
        .then(
          () => true,
          // The approval resolved or expired between events/read and now.
          () => false
        )
      if (!responded) continue
      recordReviewApproval(state.summary, {
        ...decision,
        decision: choice.decision === 'allow' ? 'allow' : 'deny',
      })
    }
  }

  const awaitReply = async (
    threadId: string,
    turnId: string | null
  ): Promise<{ text: string; approvals: ReviewApprovalSummary }> => {
    const deadline = Date.now() + timeoutMs
    const approvals = { cursor: undefined as string | undefined, answered: new Set<string>(), summary: emptyReviewApprovalSummary() }
    try {
      while (true) {
        const read = await deps.call('thread/read', { threadId })
        const thread = isRecord(read.thread) ? read.thread : {}
        const turns =
          isRecord(thread.turns) && Array.isArray(thread.turns.data)
            ? thread.turns.data.filter(isRecord)
            : []
        const turn = turnId ? turns.find((t) => t.turnId === turnId) : turns.at(-1)
        if (turn && TERMINAL_TURN_STATUSES.has(String(turn.status))) {
          const text = replyText(turn)
          if (turn.status !== 'completed' && !text) {
            throw new Error(`The reviewer turn ended as ${String(turn.status)} without a reply.`)
          }
          return { text, approvals: approvals.summary }
        }
        const blockers = isRecord(thread.status) && Array.isArray(thread.status.blockers) ? thread.status.blockers : []
        if (blockers.includes('approval')) await answerApprovals(threadId, approvals)
        if (Date.now() > deadline) throw new Error('The reviewer did not finish in time.')
        await sleep(pollIntervalMs)
      }
    } finally {
      await deps
        .call('thread/close', { threadId, idempotencyKey: `review-close-${randomUUID()}` })
        .catch(() => undefined)
    }
  }

  return {
    git: deps.git ?? gitExec,
    async runTurn(input) {
      const threadId = await startThread(input)
      await deps.call('turn/start', {
        threadId,
        input: { schemaVersion: '1', parts: [{ type: 'text', text: input.prompt }] },
        ...(input.modelRef ? { options: { modelRef: input.modelRef } } : {}),
        idempotencyKey: `review-turn-${randomUUID()}`,
      })
      return awaitReply(threadId, null)
    },
    async runCodexNativeReview(input) {
      const threadId = await startThread({ ...input, harness: 'codex' })
      const turnId = `turn_${randomUUID()}`
      await deps.call('review/start', {
        threadId,
        turnId,
        idempotencyKey: `review-native-${randomUUID()}`,
      })
      return awaitReply(threadId, turnId)
    },
  }
}

/** Codex's exited-review item, else the final (non-commentary) assistant replies. */
function replyText(turn: Record<string, unknown>) {
  const items = Array.isArray(turn.items) ? turn.items.filter(isRecord) : []
  const review = [...items]
    .reverse()
    .find(
      (item) => item.type === 'reviewMode' && item.transition === 'exited' && typeof item.review === 'string'
    )
  if (review) return String(review.review)
  const replies = items.filter((item) => item.type === 'agentMessage' && typeof item.text === 'string')
  const final = replies.filter((item) => item.phase !== 'commentary')
  return (final.length > 0 ? final : replies).map((item) => String(item.text)).join('\n\n')
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
