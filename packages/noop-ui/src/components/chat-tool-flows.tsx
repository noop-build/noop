import { useEffect, useRef, type ButtonHTMLAttributes, type ReactNode } from 'react'
import type { UIMessage } from 'ai'
import { toolFlowPhase, type ToolFlowPart } from '../tool-flow-model'
import {
  ToolStatusLine,
  type ChatStepView,
  type ChatToolRenderer,
  type ChatToolRendererProps,
  type ChatToolStepProps,
} from './ChatMessages'
import { Button } from './ui/button'
import { cn } from '../lib/utils'

export type StepToolOptions<M extends UIMessage = UIMessage, NAME extends string = string> = {
  /** What the tool is doing, while it runs. */
  running: (props: ChatToolStepProps<M, NAME>) => ReactNode
  /** What it did. Omit to drop the step once the tool is done. */
  done?: (props: ChatToolStepProps<M, NAME>) => ReactNode
  /** Replaces the default (the part's errorText). */
  error?: (props: ChatToolStepProps<M, NAME>) => ReactNode
  icon?: ReactNode
}

/** A tool shown as a step of the turn's timeline: what it is doing, then what it did. */
export function stepTool<M extends UIMessage = UIMessage, NAME extends string = string>({
  running,
  done,
  error,
  icon,
}: StepToolOptions<M, NAME>): ChatToolRenderer<M, NAME> {
  const step = (props: ChatToolStepProps<M, NAME>): ChatStepView | null => {
    switch (toolFlowPhase(props.part as ToolFlowPart)) {
      case 'running':
      case 'saving':
        return { state: 'active', label: running(props), icon }
      case 'done':
        return done ? { state: 'done', label: done(props), icon } : null
      case 'error':
        return { state: 'error', label: error ? error(props) : (props.part as { errorText?: string }).errorText, icon }
      default:
        return null
    }
  }
  // Reached only when there is no step: a done tool without `done` vanishes, anything else gets the default card.
  const render = (props: ChatToolRendererProps<M, NAME>) =>
    toolFlowPhase(props.part as ToolFlowPart) === 'done' ? null : undefined
  return Object.assign(render, { step })
}

export type ApprovalToolOptions<M extends UIMessage = UIMessage, NAME extends string = string> = {
  /** Step text while the input streams or waits. */
  running: (props: ChatToolStepProps<M, NAME>) => ReactNode
  /** The change awaiting the user, usually a `ChatApprovalCard` calling `props.approve` / `props.deny`. */
  card: (props: ChatToolRendererProps<M, NAME>) => ReactNode
  /** Status line text after approving, until the output arrives. */
  saving?: ReactNode
  /** The saved change. */
  done: (props: ChatToolRendererProps<M, NAME>) => ReactNode
  /** Replaces the default "Not saved: <errorText>" alert. */
  error?: (props: ChatToolRendererProps<M, NAME>) => ReactNode
  /** What to leave after the user declined without a reason, usually a `ToolStatusLine`; omit to show nothing. */
  denied?: (props: ChatToolRendererProps<M, NAME>) => ReactNode
}

/** A tool that changes data only after the user approves its card, then shows what became of it. */
export function approvalTool<M extends UIMessage = UIMessage, NAME extends string = string>({
  running,
  card,
  saving = 'Saving…',
  done,
  error,
  denied,
}: ApprovalToolOptions<M, NAME>): ChatToolRenderer<M, NAME> {
  // The "preparing" line joins the timeline; the card and everything after it stay in the message.
  const step = (props: ChatToolStepProps<M, NAME>): ChatStepView | null =>
    toolFlowPhase(props.part as ToolFlowPart) === 'running' ? { state: 'active', label: running(props) } : null
  const render = (props: ChatToolRendererProps<M, NAME>) => {
    switch (toolFlowPhase(props.part as ToolFlowPart)) {
      case 'card':
        return card(props)
      case 'saving':
        return <ToolStatusLine>{saving}</ToolStatusLine>
      case 'done':
        return done(props)
      case 'error':
        return error ? (
          error(props)
        ) : (
          <ToolStatusLine role="alert" tone="danger" wrap>
            Not saved: {(props.part as { errorText?: string }).errorText}
          </ToolStatusLine>
        )
      case 'denied':
        return denied ? denied(props) : null
      default:
        return null
    }
  }
  return Object.assign(render, { step })
}

/** Extra props for the confirm button (a class, data attributes); the card keeps its own behaviour. */
export type ChatApprovalCardConfirmButtonProps = Omit<
  ButtonHTMLAttributes<HTMLButtonElement>,
  'type' | 'disabled' | 'onClick' | 'children'
> &
  Record<`data-${string}`, string | undefined>

export type ChatApprovalCardProps = {
  /** The host's depiction of the change. */
  children?: ReactNode
  confirmLabel: string
  denyLabel?: string
  onConfirm: () => void
  onDeny: () => void
  /** Disables confirm and says why (as its title and in muted text beside it). */
  disabledReason?: string
  tone?: 'primary' | 'danger'
  /** Focuses confirm on mount so Enter approves; skipped while the user is typing or for `danger`. */
  autoFocusConfirm?: boolean
  confirmButtonProps?: ChatApprovalCardConfirmButtonProps
  className?: string
  'aria-label'?: string
}

/** A change awaiting the user: the host's depiction, then confirm and a quiet deny. */
export function ChatApprovalCard({
  children,
  confirmLabel,
  denyLabel = 'Not now',
  onConfirm,
  onDeny,
  disabledReason,
  tone = 'primary',
  autoFocusConfirm = true,
  confirmButtonProps,
  className,
  'aria-label': ariaLabel,
}: ChatApprovalCardProps) {
  const confirmRef = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (!autoFocusConfirm || tone === 'danger') return
    const active = document.activeElement
    const typing = (active instanceof HTMLTextAreaElement || active instanceof HTMLInputElement) && active.value.trim() !== ''
    // No focus ring: it appears once the user moves focus with the keyboard.
    if (!typing) confirmRef.current?.focus({ focusVisible: false } as FocusOptions)
    // Once, when the card appears.
  }, [])
  return (
    <section data-chat-ui="" aria-label={ariaLabel} className={cn('ucu:flex ucu:flex-col ucu:items-start ucu:gap-2', className)}>
      {children}
      <div className="ucu:flex ucu:flex-wrap ucu:items-center ucu:gap-2">
        <Button
          {...confirmButtonProps}
          ref={confirmRef}
          size="sm"
          variant={tone === 'danger' ? 'destructive' : 'default'}
          disabled={Boolean(disabledReason)}
          title={disabledReason ?? confirmButtonProps?.title}
          onClick={onConfirm}
        >
          {confirmLabel}
        </Button>
        <Button size="sm" variant="ghost" onClick={onDeny}>
          {denyLabel}
        </Button>
        {disabledReason ? <span className="ucu:text-xs ucu:text-muted-foreground">{disabledReason}</span> : null}
      </div>
    </section>
  )
}
