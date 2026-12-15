import type { ReviewApprovalSummary } from './review-approvals'
import { buildReviewPrompt } from './review-prompt'
import { parseReviewResult, type ReviewResult } from './review-result'
import { buildReviewInput, describeReviewTarget, type GitExec, type ReviewTarget } from './review-target'

export type ReviewHost = {
  git: GitExec
  /** Generic path: run ONE turn on a FRESH session with read-only intent; return the final assistant text. */
  runTurn: (input: {
    harness: string
    accountRef?: string
    modelRef?: string
    cwd: string
    prompt: string
  }) => Promise<ReviewTurnReply>
  /** Codex native path (Codex app-server `review/start`). */
  runCodexNativeReview?: (input: {
    accountRef?: string
    modelRef?: string
    cwd: string
    target: ReviewTarget
  }) => Promise<ReviewTurnReply>
}

export type ReviewTurnReply = {
  text: string
  /** Approvals the host answered on the reviewer thread while it ran. */
  approvals?: ReviewApprovalSummary
}

export type ReviewRunRequest = {
  /** e.g. 'claude' | 'codex' | 'opencode' | 'cursor' */
  harness: string
  accountRef?: string
  modelRef?: string
  target: ReviewTarget
  cwd: string
}

export type ReviewRunResult = {
  result: ReviewResult
  harness: string
  path: 'native' | 'prompt'
  /** Human-readable description of the reviewed target. */
  target: string
  /** True when the diff sent to the reviewer was cut to REVIEW_DIFF_MAX_CHARS (always false on the native path). */
  truncated: boolean
  /** Approvals auto-answered on the reviewer thread (absent when the host answered none). */
  approvals?: ReviewApprovalSummary
}

/** Cursor review runs default to Cursor's Auto (cost-optimised) model. */
export const CURSOR_REVIEW_DEFAULT_MODEL = 'auto-smart[optimize_for=cost]'

function answeredApprovals(reply: ReviewTurnReply) {
  const summary = reply.approvals
  return summary && summary.allowed + summary.denied > 0 ? { approvals: summary } : {}
}

/**
 * Codex reviewing uncommitted changes uses its native `review/start`: Codex
 * computes the diff itself, so it never hits our prompt-size bound. The App
 * Server's `review/start` only carries the uncommitted-changes target, so
 * other targets, other harnesses, and Codex without the native hook get the
 * rubric prompt with a bounded diff on a fresh session.
 */
export async function runReview(request: ReviewRunRequest, host: ReviewHost): Promise<ReviewRunResult> {
  const { harness, accountRef, target, cwd } = request
  const modelRef = request.modelRef ?? (harness === 'cursor' ? CURSOR_REVIEW_DEFAULT_MODEL : undefined)
  if (harness === 'codex' && host.runCodexNativeReview && target.type === 'uncommittedChanges') {
    const reply = await host.runCodexNativeReview({ accountRef, modelRef, cwd, target })
    return {
      result: parseReviewResult(reply.text),
      harness,
      path: 'native',
      target: describeReviewTarget(target),
      truncated: false,
      ...answeredApprovals(reply),
    }
  }
  const input = await buildReviewInput(target, cwd, host.git)
  const prompt = buildReviewPrompt({
    targetDescription: input.description,
    diff: input.diff,
    customInstructions: target.type === 'custom' ? target.instructions : undefined,
    repoPath: cwd,
  })
  const reply = await host.runTurn({ harness, accountRef, modelRef, cwd, prompt })
  return {
    result: parseReviewResult(reply.text),
    harness,
    path: 'prompt',
    target: input.description,
    truncated: input.truncated,
    ...answeredApprovals(reply),
  }
}
