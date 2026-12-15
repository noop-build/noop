import type { ReactNode } from 'react'
import { Loader2 } from 'lucide-react'
import { Switch } from '@/components/ui/switch'
import { cn } from '@/lib/utils'
import type { DesktopLocalAgentStatus } from '../../shared/desktop-api'
import { localAgentStatus } from '../local-agent-copy'
import { AgentReadinessNotice } from './AgentReadinessNotice'
import { LocalAgentIcon } from './LocalAgentIcon'

export function LocalAgentRow({
  agent,
  action,
  selected = false,
  testId,
  note,
}: {
  agent: DesktopLocalAgentStatus
  action: ReactNode
  selected?: boolean
  testId: string
  note?: ReactNode
}) {
  const status = localAgentStatus(agent)
  return (
    <article
      data-selected={selected}
      data-testid={testId}
      className={cn(
        'grid min-h-[52px] grid-cols-[32px_minmax(0,1fr)_auto] items-center gap-3 px-3 py-2 transition-colors not-first:border-t not-first:border-border-subtle hover:bg-accent/60',
        selected && 'bg-primary/8 hover:bg-primary/12'
      )}
    >
      <LocalAgentIcon agentId={agent.id} />
      <div className="min-w-0">
        <h3 className="m-0 flex min-w-0 items-center gap-1.5 text-[13px] leading-tight font-semibold text-foreground">
          <span className="truncate" title={agent.executablePath ?? undefined}>
            {agent.name}
          </span>
        </h3>
        <p
          data-status={status.dot}
          className="mt-1 inline-flex max-w-full items-center gap-2 truncate text-[11px] leading-tight text-muted-foreground"
        >
          <span
            aria-hidden="true"
            className={cn(
              'size-1.5 shrink-0 rounded-full',
              status.dot === 'success' && 'bg-success',
              status.dot === 'warning' && 'bg-warning',
              status.dot === 'destructive' && 'bg-destructive',
              status.dot === 'faint' && 'bg-faint'
            )}
          />
          {status.checking ? (
            <Loader2 className="size-3 shrink-0 animate-spin" aria-hidden="true" />
          ) : null}
          <span className="truncate" title={agent.readiness?.reason}>
            {status.text}
          </span>
        </p>
        {note}
        <AgentReadinessNotice agent={agent} />
      </div>
      {action ? <div className="flex items-center justify-end">{action}</div> : null}
    </article>
  )
}

export function LocalAgentSwitch({
  checked,
  disabled,
  label,
  onChange,
}: {
  checked: boolean
  disabled?: boolean
  label: string
  onChange: () => void
}) {
  return (
    <Switch
      checked={checked}
      disabled={disabled}
      aria-label={label}
      onCheckedChange={() => onChange()}
    />
  )
}
