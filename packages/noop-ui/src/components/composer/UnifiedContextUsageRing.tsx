import { useCallback, useEffect, useRef, useState } from 'react'
import { Popover, PopoverContent, PopoverTrigger } from '../ui/popover'
import { Progress } from '../ui/progress'
import {
  formatContextTokenCount,
  type ComposerContextUsageRow,
  type ComposerContextUsageSummary,
} from '../../composer-model'
import { cn } from '../../lib/utils'

const RING_SIZE = 16
const RING_STROKE = 2
const RING_RADIUS = (RING_SIZE - RING_STROKE) / 2
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS
const CRITICAL_PERCENTAGE = 90
/** Long enough that a pointer crossing the ring toward dictation doesn't flash the card. */
const HOVER_OPEN_DELAY_MS = 150
/** Long enough for the pointer to cross the gap between the ring and the card. */
const HOVER_CLOSE_DELAY_MS = 100

function keyContextUsageRows(
  rows: readonly ComposerContextUsageRow[] = []
): Array<{ key: string; row: ComposerContextUsageRow }> {
  const seen = new Map<string, number>()
  return rows.map((row) => {
    const repeat = seen.get(row.name) ?? 0
    seen.set(row.name, repeat + 1)
    return { key: `${repeat}:${row.name}`, row }
  })
}

function ContextUsageRowList({
  rows,
  className,
}: {
  rows: ReturnType<typeof keyContextUsageRows>
  className?: string
}) {
  return (
    <ul className={cn('ucu:space-y-1 ucu:text-xs', className)}>
      {rows.map(({ key, row }) => (
        <li key={key} className="ucu:flex ucu:items-baseline ucu:justify-between ucu:gap-3">
          <span
            className={cn(
              'ucu:min-w-0 ucu:truncate',
              row.deferred ? 'ucu:text-muted-foreground' : 'ucu:text-foreground'
            )}
          >
            {row.name}
          </span>
          <span className="ucu:shrink-0 ucu:tabular-nums ucu:text-muted-foreground">
            {row.deferred && typeof row.tokens === 'number'
              ? formatContextTokenCount(row.tokens)
              : `${row.percentage}%`}
          </span>
        </li>
      ))}
    </ul>
  )
}

/**
 * 1:1 port of Orca's `NativeChatContextUsageRing`:
 * Bottom-right composer ring for context-window usage; hover, click, tap, or Enter
 * opens the breakdown card without stealing focus from the composer textarea.
 */
export function UnifiedContextUsageRing({
  usage,
}: {
  usage: ComposerContextUsageSummary
}) {
  const [open, setOpenState] = useState(false)
  const cancelHoverRef = useRef<(() => void) | null>(null)

  const dropPendingHover = useCallback(() => {
    cancelHoverRef.current?.()
    cancelHoverRef.current = null
  }, [])

  useEffect(() => dropPendingHover, [dropPendingHover])

  const setOpen = useCallback(
    (next: boolean) => {
      dropPendingHover()
      setOpenState(next)
    },
    [dropPendingHover]
  )

  const setOpenAfterHover = useCallback(
    (next: boolean) => {
      dropPendingHover()
      const onKeyDown = (event: KeyboardEvent) => {
        if (event.key === 'Escape') {
          dropPendingHover()
        }
      }
      const timer = setTimeout(
        () => setOpen(next),
        next ? HOVER_OPEN_DELAY_MS : HOVER_CLOSE_DELAY_MS
      )
      document.addEventListener('keydown', onKeyDown, true)
      cancelHoverRef.current = () => {
        clearTimeout(timer)
        document.removeEventListener('keydown', onKeyDown, true)
      }
    },
    [dropPendingHover, setOpen]
  )

  const pct = Math.round(usage.percentage)
  const filled = Math.max(0, Math.min(100, pct))
  const critical = pct >= CRITICAL_PERCENTAGE
  const used = formatContextTokenCount(usage.usedTokens)
  const windowLabel = formatContextTokenCount(usage.windowTokens)
  const ariaLabel = `Context ${used} of ${windowLabel} tokens, ${pct}% used`

  const keyedRows = keyContextUsageRows(usage.rows)
  const counted = keyedRows.filter(({ row }) => !row.deferred)
  const deferred = keyedRows.filter(({ row }) => row.deferred)

  return (
    <div
      className="ucu:flex"
      onPointerEnter={(event) => {
        if (event.pointerType === 'mouse') setOpenAfterHover(true)
      }}
      onPointerLeave={(event) => {
        if (event.pointerType === 'mouse') setOpenAfterHover(false)
      }}
      onContextMenu={() => setOpen(false)}
    >
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <button
            type="button"
            aria-label={ariaLabel}
            aria-expanded={open}
            data-testid="chat-context-usage-indicator"
            data-native-chat-context-usage={pct}
            data-native-chat-context-usage-estimated={
              usage.estimated ? 'true' : undefined
            }
            onMouseDown={(event) => event.preventDefault()}
            onClick={(event) => {
              event.preventDefault()
              setOpen(true)
            }}
            className={cn(
              'ucu:flex ucu:size-7 ucu:cursor-pointer ucu:items-center ucu:justify-center ucu:rounded-md ucu:text-muted-foreground ucu:outline-none ucu:transition-colors ucu:hover:bg-accent ucu:hover:text-accent-foreground ucu:focus-visible:ring-2 ucu:focus-visible:ring-ring',
              critical && 'ucu:text-destructive'
            )}
          >
            <svg
              width={RING_SIZE}
              height={RING_SIZE}
              viewBox={`0 0 ${RING_SIZE} ${RING_SIZE}`}
              aria-hidden="true"
              className="ucu:-rotate-90"
            >
              <circle
                cx={RING_SIZE / 2}
                cy={RING_SIZE / 2}
                r={RING_RADIUS}
                fill="none"
                stroke="currentColor"
                strokeWidth={RING_STROKE}
                className="ucu:opacity-25"
              />
              <circle
                cx={RING_SIZE / 2}
                cy={RING_SIZE / 2}
                r={RING_RADIUS}
                fill="none"
                stroke="currentColor"
                strokeWidth={RING_STROKE}
                strokeLinecap="round"
                strokeDasharray={RING_CIRCUMFERENCE}
                strokeDashoffset={RING_CIRCUMFERENCE * (1 - filled / 100)}
              />
            </svg>
          </button>
        </PopoverTrigger>
        <PopoverContent
          aria-label={ariaLabel}
          side="top"
          align="end"
          sideOffset={8}
          data-testid="chat-context-usage-popover"
          className="ucu:w-72 ucu:p-4"
          onPointerEnter={(event) => {
            if (event.pointerType === 'mouse') setOpenAfterHover(true)
          }}
          onPointerLeave={(event) => {
            if (event.pointerType === 'mouse') setOpenAfterHover(false)
          }}
          onOpenAutoFocus={(event) => event.preventDefault()}
          onCloseAutoFocus={(event) => event.preventDefault()}
        >
          <div className="ucu:flex ucu:items-baseline ucu:justify-between ucu:gap-3 ucu:text-sm">
            <span className="ucu:font-medium ucu:text-foreground">Context</span>
            <span className="ucu:tabular-nums ucu:text-muted-foreground">
              {used}/{windowLabel}
            </span>
          </div>
          <Progress value={filled} aria-label={ariaLabel} className="ucu:mt-2 ucu:h-1.5" />
          {counted.length > 0 ? (
            <ContextUsageRowList rows={counted} className="ucu:mt-3" />
          ) : null}
          {deferred.length > 0 ? (
            <div className="ucu:mt-3 ucu:border-t ucu:border-border ucu:pt-3">
              <p className="ucu:text-[11px] ucu:text-muted-foreground">
                Loaded on demand. Not counted in the used total.
              </p>
              <ContextUsageRowList rows={deferred} className="ucu:mt-2" />
            </div>
          ) : null}
          {usage.estimated ? (
            <p className="ucu:mt-3 ucu:text-[11px] ucu:text-muted-foreground">
              Estimated from the last response.
            </p>
          ) : null}
        </PopoverContent>
      </Popover>
    </div>
  )
}
