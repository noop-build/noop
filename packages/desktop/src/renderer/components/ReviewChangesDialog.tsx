import { FileSearch, Loader2, X } from 'lucide-react'
import { Dialog as DialogPrimitive } from 'radix-ui'
import { useEffect, useState } from 'react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { cn } from '@/lib/utils'
import type { ReviewFinding, ReviewRunResult, ReviewTarget } from '../../core/review'
import type {
  DesktopLocalAgentId,
  DesktopLocalAgentStatus,
} from '../../shared/desktop-api'
import {
  REVIEW_PRIORITY_DESCRIPTIONS,
  REVIEW_PRIORITY_LABELS,
  defaultReviewerHarness,
  projectRelativePath,
} from '../../shared/review-ui-model'
import { LocalAgentIcon } from './LocalAgentIcon'
import { ipcErrorMessage } from '@noop-build/unified-chat-ui'

export type ReviewChangesTarget = {
  projectId: string
  projectRoot: string
  projectName: string
  /** Harness of the chat whose work is being reviewed. */
  currentAgentId: DesktopLocalAgentId
  /** Model of the chat being reviewed; reused when the reviewer is the same harness. */
  currentModelRef?: string | null
}

type TargetKind = ReviewTarget['type']

const TARGET_OPTIONS: Array<{ kind: TargetKind; label: string }> = [
  { kind: 'uncommittedChanges', label: 'Uncommitted changes' },
  { kind: 'baseBranch', label: 'Against a branch' },
  { kind: 'commit', label: 'A commit' },
  { kind: 'custom', label: 'Custom focus' },
]

/**
 * Cross-harness code review: a different harness (e.g. Codex reviewing
 * Claude's work) reviews the project's changes on a fresh session and the
 * findings render grouped by priority.
 */
export function ReviewChangesDialog({
  target,
  availableAgents,
  onClose,
  onInlineCodexReview,
}: {
  target: ReviewChangesTarget | null
  availableAgents: readonly DesktopLocalAgentStatus[]
  onClose: () => void
  /** The existing Codex `review/start` inside the current Codex chat. */
  onInlineCodexReview?: () => Promise<void>
}) {
  const readyAgents = availableAgents.filter((agent) => agent.availability === 'detected')
  const [reviewer, setReviewer] = useState<string>('codex')
  const [kind, setKind] = useState<TargetKind>('uncommittedChanges')
  const [branch, setBranch] = useState('main')
  const [sha, setSha] = useState('')
  const [instructions, setInstructions] = useState('')
  const [running, setRunning] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [run, setRun] = useState<ReviewRunResult | null>(null)

  useEffect(() => {
    if (!target) return
    setReviewer(
      defaultReviewerHarness(
        target.currentAgentId,
        readyAgents.map((agent) => agent.id)
      )
    )
    setKind('uncommittedChanges')
    setError(null)
    setRun(null)
    setRunning(false)
    // Reset only when a new review target opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target])

  const reviewTarget = (): ReviewTarget | null => {
    if (kind === 'uncommittedChanges') return { type: 'uncommittedChanges' }
    if (kind === 'baseBranch') return branch.trim() ? { type: 'baseBranch', branch: branch.trim() } : null
    if (kind === 'commit') return sha.trim() ? { type: 'commit', sha: sha.trim(), title: null } : null
    return instructions.trim() ? { type: 'custom', instructions: instructions.trim() } : null
  }

  const start = async () => {
    const selected = reviewTarget()
    if (!target || !selected || running) return
    setRunning(true)
    setError(null)
    setRun(null)
    try {
      setRun(
        await window.noopDesktop.review.run({
          harness: reviewer,
          ...(reviewer === target.currentAgentId && target.currentModelRef
            ? { modelRef: target.currentModelRef }
            : {}),
          target: selected,
          projectRoot: target.projectRoot,
        })
      )
    } catch (caught) {
      setError(ipcErrorMessage(caught))
    } finally {
      setRunning(false)
    }
  }

  const reviewerName =
    readyAgents.find((agent) => agent.id === reviewer)?.name ?? reviewer

  return (
    <DialogPrimitive.Root
      open={Boolean(target)}
      onOpenChange={(open) => {
        if (!open && !running) onClose()
      }}
    >
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-black/55 backdrop-blur-[1px]" />
        <DialogPrimitive.Content
          data-testid="review-changes-dialog"
          className="fixed top-1/2 left-1/2 z-50 flex max-h-[min(720px,calc(100vh-48px))] w-[min(640px,calc(100vw-32px))] -translate-x-1/2 -translate-y-1/2 flex-col rounded-xl border border-border bg-card p-5 text-card-foreground shadow-2xl outline-none"
        >
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <DialogPrimitive.Title className="flex items-center gap-2 text-sm font-semibold text-foreground">
                <FileSearch className="size-4 text-primary" />
                Review changes
              </DialogPrimitive.Title>
              <DialogPrimitive.Description className="mt-1 text-xs text-muted-foreground">
                A second harness reviews {target?.projectName ?? 'the project'} on a fresh,
                read-only session. This runs a real agent turn and uses model credits.
              </DialogPrimitive.Description>
            </div>
            <DialogPrimitive.Close asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label="Close review dialog"
                disabled={running}
              >
                <X className="size-4" />
              </Button>
            </DialogPrimitive.Close>
          </div>

          <div className="mt-4 min-h-0 space-y-3.5 overflow-y-auto">
            <div className="space-y-1.5">
              <span className="block text-[11px] font-medium text-muted-foreground">Reviewer</span>
              <div className="flex flex-wrap gap-1.5">
                {(readyAgents.length > 0
                  ? readyAgents
                  : [{ id: reviewer as DesktopLocalAgentId, name: reviewer }]
                ).map((agent) => (
                  <button
                    key={agent.id}
                    type="button"
                    disabled={running}
                    onClick={() => setReviewer(agent.id)}
                    className={cn(
                      'inline-flex cursor-pointer items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs font-medium transition-colors disabled:cursor-default',
                      reviewer === agent.id
                        ? 'border-primary bg-coral-soft text-foreground'
                        : 'border-border-subtle bg-inset text-muted-foreground hover:border-border hover:text-foreground'
                    )}
                  >
                    <LocalAgentIcon agentId={agent.id as DesktopLocalAgentId} size={14} />
                    <span>{agent.name}</span>
                    {agent.id === target?.currentAgentId ? (
                      <span className="text-[10px] text-muted-foreground">(this chat)</span>
                    ) : null}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-1.5">
              <span className="block text-[11px] font-medium text-muted-foreground">What to review</span>
              <div className="grid grid-cols-4 gap-1.5 text-xs">
                {TARGET_OPTIONS.map((option) => (
                  <button
                    key={option.kind}
                    type="button"
                    disabled={running}
                    onClick={() => setKind(option.kind)}
                    className={cn(
                      'cursor-pointer rounded-md border px-2 py-1.5 text-left font-medium transition-colors disabled:cursor-default',
                      kind === option.kind
                        ? 'border-primary bg-coral-soft text-foreground'
                        : 'border-border-subtle bg-inset text-muted-foreground hover:text-foreground'
                    )}
                  >
                    {option.label}
                  </button>
                ))}
              </div>
              {kind === 'baseBranch' ? (
                <Input
                  aria-label="Base branch"
                  value={branch}
                  disabled={running}
                  onChange={(event) => setBranch(event.target.value)}
                  placeholder="main"
                  className="h-8 text-xs"
                />
              ) : kind === 'commit' ? (
                <Input
                  aria-label="Commit SHA"
                  value={sha}
                  disabled={running}
                  onChange={(event) => setSha(event.target.value)}
                  placeholder="Commit SHA"
                  className="h-8 font-mono text-xs"
                />
              ) : kind === 'custom' ? (
                <Textarea
                  aria-label="Review instructions"
                  value={instructions}
                  disabled={running}
                  onChange={(event) => setInstructions(event.target.value)}
                  placeholder="What should the reviewer focus on? (uncommitted changes are included)"
                  className="min-h-16 text-xs"
                />
              ) : null}
            </div>

            {error ? (
              <p role="alert" className="rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-xs text-destructive">
                {error}
              </p>
            ) : null}

            {run && target ? <ReviewFindings run={run} target={target} /> : null}
          </div>

          <div className="mt-4 flex items-center justify-between gap-2 border-t border-border-subtle pt-3.5">
            {onInlineCodexReview && target?.currentAgentId === 'codex' ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={running}
                onClick={() => {
                  onClose()
                  void onInlineCodexReview()
                }}
              >
                Review inline in this Codex chat
              </Button>
            ) : (
              <span />
            )}
            <Button
              type="button"
              size="sm"
              data-testid="review-changes-start"
              disabled={running || !reviewTarget()}
              onClick={() => void start()}
            >
              {running ? <Loader2 className="size-3.5 animate-spin" /> : null}
              {running ? `Reviewing with ${reviewerName}…` : run ? 'Review again' : `Review with ${reviewerName}`}
            </Button>
          </div>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  )
}

function ReviewFindings({
  run,
  target,
}: {
  run: ReviewRunResult
  target: ReviewChangesTarget
}) {
  const { result } = run
  const correct = result.overall_correctness === 'patch is correct' && !result.parseError
  return (
    <section className="space-y-3" data-testid="review-findings">
      <div className="rounded-lg border border-border-subtle bg-inset p-3">
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant={correct ? 'secondary' : 'destructive'}>
            {result.parseError ? 'Unreadable review' : correct ? 'Looks correct' : 'Issues found'}
          </Badge>
          <span className="text-[11px] text-muted-foreground">
            {run.harness} · {run.target}
            {run.truncated ? ' · diff truncated' : ''}
            {run.approvals ? (
              <span
                title={run.approvals.answered
                  .map((entry) => `${entry.decision === 'allow' ? 'Allowed' : 'Denied'}: ${entry.subject}`)
                  .join('\n')}
              >
                {` · auto-answered ${run.approvals.allowed + run.approvals.denied} approval${
                  run.approvals.allowed + run.approvals.denied === 1 ? '' : 's'
                } (${run.approvals.allowed} allowed, ${run.approvals.denied} denied)`}
              </span>
            ) : null}
            {result.parseError ? '' : ` · confidence ${Math.round(result.overall_confidence_score * 100)}%`}
          </span>
        </div>
        {result.overall_explanation ? (
          <p className="mt-2 text-xs leading-relaxed whitespace-pre-wrap text-ink-secondary">
            {result.overall_explanation}
          </p>
        ) : null}
      </div>
      {result.findings.length === 0 ? (
        <p className="text-xs text-muted-foreground">No findings.</p>
      ) : (
        ([0, 1, 2, 3] as const).map((priority) => {
          const findings = result.findings.filter((finding) => finding.priority === priority)
          if (findings.length === 0) return null
          return (
            <div key={priority} className="space-y-1.5">
              <h3 className="text-[11px] font-semibold text-muted-foreground">
                {REVIEW_PRIORITY_LABELS[priority]} · {REVIEW_PRIORITY_DESCRIPTIONS[priority]} ({findings.length})
              </h3>
              {findings.map((finding, index) => (
                <FindingRow key={`${priority}-${index}`} finding={finding} target={target} />
              ))}
            </div>
          )
        })
      )}
    </section>
  )
}

function FindingRow({
  finding,
  target,
}: {
  finding: ReviewFinding
  target: ReviewChangesTarget
}) {
  const location = finding.code_location
  const relativePath = location ? projectRelativePath(location.file, target.projectRoot) : null
  const range = location
    ? location.line_range.start === location.line_range.end
      ? `${location.line_range.start}`
      : `${location.line_range.start}-${location.line_range.end}`
    : null
  return (
    <article className="rounded-lg border border-border-subtle bg-card px-3 py-2.5" data-testid="review-finding">
      <div className="flex items-start justify-between gap-3">
        <strong className="min-w-0 text-xs font-medium text-foreground">
          {finding.title.replace(/^\[P[0-3]\]\s*/i, '')}
        </strong>
        <span className="shrink-0 text-[10px] text-muted-foreground">
          {Math.round(finding.confidence_score * 100)}%
        </span>
      </div>
      {relativePath && range ? (
        <button
          type="button"
          title="Reveal in Finder"
          className="mt-0.5 block max-w-full cursor-pointer truncate font-mono text-[11px] text-primary hover:underline"
          onClick={() =>
            void window.noopDesktop.workspace.revealInFinder({
              projectId: target.projectId,
              relativePath,
            })
          }
        >
          {relativePath}:{range}
        </button>
      ) : null}
      {finding.body ? (
        <p className="mt-1.5 text-xs leading-relaxed whitespace-pre-wrap text-ink-secondary">
          {finding.body}
        </p>
      ) : null}
    </article>
  )
}
