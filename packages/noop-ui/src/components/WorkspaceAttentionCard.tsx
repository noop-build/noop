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
        'ucu:flex ucu:flex-col ucu:gap-1.5 ucu:rounded-xl ucu:border ucu:border-border/80 ucu:bg-card/75 ucu:px-4 ucu:py-3 ucu:text-left ucu:shadow-2xs',
        className
      )}
    >
      {primarySession ? (
        <button
          type="button"
          data-testid="workspace-attention-primary"
          onClick={() => onSelectSession?.(primarySession)}
          className="ucu:-mx-2 ucu:flex ucu:cursor-pointer ucu:items-center ucu:gap-2 ucu:rounded-lg ucu:px-2 ucu:py-1 ucu:text-left ucu:text-[13.5px] ucu:leading-snug ucu:transition-colors ucu:outline-none ucu:hover:bg-foreground/[0.06] ucu:focus-visible:ring-1 ucu:focus-visible:ring-ring"
        >
          <span
            className={cn(
              'ucu:shrink-0 ucu:font-medium',
              primarySession.state === 'waiting'
                ? 'ucu:text-warning'
                : 'ucu:text-success'
            )}
          >
            {primarySession.state === 'waiting' ? 'Waiting' : 'Working'}
          </span>
          <LocalAgentIcon agentId={primarySession.agentId} size={14} />
          <span className="ucu:min-w-0 ucu:truncate ucu:font-medium ucu:text-foreground">
            {primarySession.title}
          </span>
          <span className="ucu:shrink-0 ucu:text-muted-foreground">
            {primarySession.state === 'waiting'
              ? primarySession.reason
              : primarySession.agentShortName}
          </span>
        </button>
      ) : null}

      {additionalSessions.length > 0 && moreSessionsLabel ? (
        <div className="ucu:flex ucu:flex-col">
          <button
            type="button"
            aria-expanded={expanded}
            data-testid="workspace-attention-more-toggle"
            onClick={() => setExpanded((prev) => !prev)}
            className="ucu:-mx-2 ucu:inline-flex ucu:w-fit ucu:max-w-full ucu:cursor-pointer ucu:items-center ucu:gap-1.5 ucu:rounded-lg ucu:px-2 ucu:py-1 ucu:text-left ucu:text-[13.5px] ucu:leading-snug ucu:text-foreground/95 ucu:transition-colors ucu:outline-none ucu:hover:bg-foreground/[0.06] ucu:hover:text-foreground ucu:focus-visible:ring-1 ucu:focus-visible:ring-ring"
          >
            <span className="ucu:truncate">{moreSessionsLabel}</span>
            <ChevronDown
              aria-hidden="true"
              className={cn(
                'ucu:size-3.5 ucu:shrink-0 ucu:text-muted-foreground ucu:transition-transform ucu:duration-150',
                expanded && 'ucu:rotate-180'
              )}
            />
          </button>

          {expanded ? (
            <div
              data-testid="workspace-attention-more-list"
              className="ucu:mt-1 ucu:ml-1 ucu:flex ucu:flex-col ucu:gap-0.5 ucu:border-l ucu:border-border-subtle ucu:pl-3"
            >
              {additionalSessions.map((session) => (
                <button
                  key={session.threadId}
                  type="button"
                  data-testid="workspace-attention-more-item"
                  onClick={() => onSelectSession?.(session)}
                  className="ucu:-mx-1.5 ucu:flex ucu:cursor-pointer ucu:items-center ucu:gap-2 ucu:rounded-md ucu:px-1.5 ucu:py-1 ucu:text-left ucu:text-[12.5px] ucu:leading-snug ucu:transition-colors ucu:outline-none ucu:hover:bg-foreground/[0.06] ucu:focus-visible:ring-1 ucu:focus-visible:ring-ring"
                >
                  <LocalAgentIcon agentId={session.agentId} size={14} />
                  <span className="ucu:min-w-0 ucu:flex-1 ucu:truncate ucu:font-medium ucu:text-foreground">
                    {session.title}
                  </span>
                  <span className="ucu:shrink-0 ucu:text-xs ucu:text-muted-foreground">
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
          className="ucu:-mx-2 ucu:flex ucu:cursor-pointer ucu:items-baseline ucu:gap-2 ucu:rounded-lg ucu:px-2 ucu:py-1 ucu:text-left ucu:text-[13.5px] ucu:leading-snug ucu:transition-colors ucu:outline-none ucu:hover:bg-foreground/[0.06] ucu:focus-visible:ring-1 ucu:focus-visible:ring-ring"
        >
          <span className="ucu:font-normal ucu:text-foreground">
            Continue uncommitted work
          </span>
          <span className="ucu:shrink-0 ucu:text-muted-foreground ucu:tabular-nums">
            {summary.uncommittedFileCount}{' '}
            {summary.uncommittedFileCount === 1 ? 'file' : 'files'}
          </span>
        </button>
      ) : null}
    </div>
  )
}
