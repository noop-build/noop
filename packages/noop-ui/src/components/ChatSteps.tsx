import { useEffect, useRef, useState, type ReactNode } from 'react'
import { AlertCircle, Check, ChevronRight } from 'lucide-react'
import { Shimmer } from './ai-elements/shimmer'
import { cn } from '../lib/utils'

export type ChatStepsItem = {
  key: string
  state: 'active' | 'done' | 'error'
  label: ReactNode
  icon?: ReactNode
  body?: ReactNode
}

/** The agent's work as a vertical timeline; folds behind a summary once the turn settles. */
export function ChatSteps({ items, live }: { items: ChatStepsItem[]; live: boolean }) {
  // Only the user sets this, so a list that settles starts closed and later keeps their choice.
  const [open, setOpen] = useState(false)
  const foldable = !live && items.length >= 2
  const failed = items.filter((item) => item.state === 'error').length
  // Rows animate in only when appended to a list already on screen, not on mount or when the "Thinking…" row is
  // replaced by the step that follows it.
  const shown = useRef(items.length)
  useEffect(() => {
    shown.current = items.length
  })
  const expanded = !foldable || open
  return (
    <div data-chat-steps="" className="ucu:min-w-0">
      {foldable ? (
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className="ucu:group ucu:flex ucu:min-w-0 ucu:cursor-pointer ucu:items-center ucu:gap-2 ucu:rounded-xs ucu:text-left ucu:text-sm ucu:text-muted-foreground ucu:transition-colors ucu:hover:text-foreground"
        >
          <span className="ucu:flex ucu:size-4 ucu:shrink-0 ucu:items-center ucu:justify-center">
            <ChevronRight
              aria-hidden="true"
              className="ucu:size-3.5 ucu:transition-transform ucu:group-aria-expanded:rotate-90 ucu:motion-reduce:transition-none"
            />
          </span>
          <span className="ucu:min-w-0">
            Worked through {items.length} steps{failed > 0 ? `, ${failed} failed` : ''}
          </span>
        </button>
      ) : null}
      {/* A grid row going from 1fr to 0fr folds the list at whatever height it has now; a measured height would be
          stale, because the list grows while it is open. */}
      <div
        className={cn(
          'ucu:grid ucu:transition-[grid-template-rows] ucu:duration-200 ucu:ease-out ucu:motion-reduce:transition-none',
          expanded ? 'ucu:grid-rows-[1fr]' : 'ucu:grid-rows-[0fr]',
        )}
      >
        <div className="ucu:min-h-0 ucu:overflow-hidden" inert={!expanded}>
          <ol className={cn('ucu:flex ucu:flex-col', foldable && 'ucu:pt-2')}>
            {items.map((item, index) => (
              <ChatStepRow key={item.key} item={item} last={index === items.length - 1} appended={index >= shown.current} />
            ))}
          </ol>
        </div>
      </div>
    </div>
  )
}

function ChatStepRow({ item, last, appended }: { item: ChatStepsItem; last: boolean; appended: boolean }) {
  const { state, label, icon, body } = item
  // Decided at mount, so a re-render while the row streams does not cut the entrance short.
  const [enter] = useState(appended)
  return (
    <li
      data-step-state={state}
      className={cn(
        'ucu:grid ucu:grid-cols-[16px_minmax(0,1fr)] ucu:gap-x-2 ucu:text-sm',
        enter &&
          'ucu:motion-safe:animate-in ucu:motion-safe:fade-in-0 ucu:motion-safe:slide-in-from-top-[3px] ucu:motion-safe:duration-200 ucu:motion-safe:ease-out',
      )}
    >
      <div aria-hidden="true" className="ucu:relative ucu:flex ucu:justify-center">
        {/* Row spacing is padding inside the content cell, so this cell spans it and the connector reaches the next node's centre. */}
        {last ? null : (
          <span className="ucu:absolute ucu:top-[0.5lh] ucu:-bottom-[0.5lh] ucu:left-1/2 ucu:w-px ucu:-translate-x-1/2 ucu:bg-border-strong" />
        )}
        <span className="ucu:relative ucu:flex ucu:h-[1lh] ucu:items-center">
          <StepNode state={state} icon={icon} />
        </span>
      </div>
      <div className={cn('ucu:min-w-0', !last && 'ucu:pb-2.5')}>
        <div
          className={cn(
            'ucu:wrap-anywhere',
            state === 'done' && 'ucu:text-ink-secondary',
            state === 'active' && 'ucu:text-foreground',
            state === 'error' && 'ucu:text-destructive',
          )}
        >
          {state === 'active' && typeof label === 'string' ? (
            <Shimmer as="span" duration={1}>
              {label}
            </Shimmer>
          ) : (
            label
          )}
        </div>
        {body ? <div className="ucu:mt-0.5 ucu:text-xs ucu:leading-relaxed ucu:text-muted-foreground">{body}</div> : null}
      </div>
    </li>
  )
}

function StepNode({ state, icon }: { state: ChatStepsItem['state']; icon?: ReactNode }) {
  // Nodes sit on the chat background so the connector never shows through them.
  if (state === 'error' || icon) {
    return (
      <span
        className={cn(
          'ucu:flex ucu:size-4 ucu:items-center ucu:justify-center ucu:rounded-full ucu:bg-background ucu:[&_svg]:size-3.5',
          state === 'error' ? 'ucu:text-destructive' : state === 'active' ? 'ucu:text-foreground' : 'ucu:text-muted-foreground',
        )}
      >
        {state === 'error' ? <AlertCircle /> : icon}
      </span>
    )
  }
  if (state === 'active') {
    return (
      <span className="ucu:relative ucu:flex ucu:size-1.5">
        <span className="ucu:absolute ucu:inset-0 ucu:animate-ping ucu:rounded-full ucu:bg-primary/40 ucu:[animation-duration:1.6s] ucu:motion-reduce:hidden" />
        <span className="ucu:relative ucu:size-1.5 ucu:rounded-full ucu:bg-primary ucu:ring-2 ucu:ring-background" />
      </span>
    )
  }
  // A tick, not a dot: a lone finished step must not read as a bullet of the answer below it.
  return (
    <span className="ucu:flex ucu:size-3.5 ucu:items-center ucu:justify-center ucu:rounded-full ucu:bg-background ucu:text-ink-icon">
      <Check className="ucu:size-3" strokeWidth={2.5} />
    </span>
  )
}
