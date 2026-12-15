import { ChevronDown } from 'lucide-react'
import { useState } from 'react'
import type {
  WorkspaceAttentionSession,
  WorkspaceAttentionSummary,
} from '../attention-summary'
import { LocalAgentIcon } from './LocalAgentIcon'
import { cn } from '../lib/utils'

export type WorkspaceAttentionCardProps = {
  summary: WorkspaceAttentionSummary
  onSelectSession?: (session: WorkspaceAttentionSession) => void
  onContinueUncommittedWork?: () => void
  className?: string
}

export function WorkspaceAttentionCard({
  summary,
  onSelectSession,
  onContinueUncommittedWork,
  className,
}: WorkspaceAttentionCardProps) {
  const [expanded, setExpanded] = useState(false)

  if (!summary.hasContent) {
    return null
  }

  const hasWaiting = summary.waitingSessions.length > 0
  const primarySession = hasWaiting
    ? summary.waitingSessions[0]!
    : (summary.workingSessions[0] ?? null)
  const additionalSessions = hasWaiting
    ? summary.waitingSessions.slice(1)
    : summary.workingSessions.slice(1)
  const moreSessionsLabel = hasWaiting
    ? summary.moreWaitingLabel
    : summary.moreWorkingLabel

  return (
    <div
      data-testid="workspace-attention-card"
      className={cn(
        'flex flex-col gap-1.5 rounded-xl border border-border/80 bg-card/75 px-4 py-3 text-left shadow-2xs',
        className
      )}
    >
      {primarySession ? (
        <button
          type="button"
          data-testid="workspace-attention-primary"
          onClick={() => onSelectSession?.(primarySession)}
          className="-mx-2 flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1 text-left text-[13.5px] leading-snug transition-colors outline-none hover:bg-foreground/[0.06] focus-visible:ring-1 focus-visible:ring-ring"
        >
          <span
            className={cn(
              'shrink-0 font-medium',
              primarySession.state === 'waiting'
                ? 'text-warning'
                : 'text-success'
            )}
          >
            {primarySession.state === 'waiting' ? 'Waiting' : 'Working'}
          </span>
          <LocalAgentIcon agentId={primarySession.agentId} size={14} />
          <span className="min-w-0 truncate font-medium text-foreground">
            {primarySession.title}
          </span>
          <span className="shrink-0 text-muted-foreground">
            {primarySession.state === 'waiting'
              ? primarySession.reason
              : primarySession.agentShortName}
          </span>
        </button>
      ) : null}

      {additionalSessions.length > 0 && moreSessionsLabel ? (
        <div className="flex flex-col">
          <button
            type="button"
            aria-expanded={expanded}
            data-testid="workspace-attention-more-toggle"
            onClick={() => setExpanded((prev) => !prev)}
            className="-mx-2 inline-flex w-fit max-w-full cursor-pointer items-center gap-1.5 rounded-lg px-2 py-1 text-left text-[13.5px] leading-snug text-foreground/95 transition-colors outline-none hover:bg-foreground/[0.06] hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring"
          >
            <span className="truncate">{moreSessionsLabel}</span>
            <ChevronDown
              aria-hidden="true"
              className={cn(
                'size-3.5 shrink-0 text-muted-foreground transition-transform duration-150',
                expanded && 'rotate-180'
              )}
            />
          </button>

          {expanded ? (
            <div
              data-testid="workspace-attention-more-list"
              className="mt-1 ml-1 flex flex-col gap-0.5 border-l border-border-subtle pl-3"
            >
              {additionalSessions.map((session) => (
                <button
                  key={session.threadId}
                  type="button"
                  data-testid="workspace-attention-more-item"
                  onClick={() => onSelectSession?.(session)}
                  className="-mx-1.5 flex cursor-pointer items-center gap-2 rounded-md px-1.5 py-1 text-left text-[12.5px] leading-snug transition-colors outline-none hover:bg-foreground/[0.06] focus-visible:ring-1 focus-visible:ring-ring"
                >
                  <LocalAgentIcon agentId={session.agentId} size={14} />
                  <span className="min-w-0 flex-1 truncate font-medium text-foreground">
                    {session.title}
                  </span>
                  <span className="shrink-0 text-xs text-muted-foreground">
                    {session.reason}
                  </span>
                </button>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}

      {summary.uncommittedFileCount > 0 ? (
        <button
          type="button"
          data-testid="workspace-attention-uncommitted"
          onClick={onContinueUncommittedWork}
          className="-mx-2 flex cursor-pointer items-baseline gap-2 rounded-lg px-2 py-1 text-left text-[13.5px] leading-snug transition-colors outline-none hover:bg-foreground/[0.06] focus-visible:ring-1 focus-visible:ring-ring"
        >
          <span className="font-normal text-foreground">
            Continue uncommitted work
          </span>
          <span className="shrink-0 text-muted-foreground tabular-nums">
            {summary.uncommittedFileCount}{' '}
            {summary.uncommittedFileCount === 1 ? 'file' : 'files'}
          </span>
        </button>
      ) : null}
    </div>
  )
}
