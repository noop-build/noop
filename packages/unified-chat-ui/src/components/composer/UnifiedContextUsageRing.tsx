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
    <ul className={cn('space-y-1 text-xs', className)}>
      {rows.map(({ key, row }) => (
        <li key={key} className="flex items-baseline justify-between gap-3">
          <span
            className={cn(
              'min-w-0 truncate',
              row.deferred ? 'text-muted-foreground' : 'text-foreground'
            )}
          >
            {row.name}
          </span>
          <span className="shrink-0 tabular-nums text-muted-foreground">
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
      className="flex"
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
              'flex size-7 cursor-pointer items-center justify-center rounded-md text-muted-foreground outline-none transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:ring-2 focus-visible:ring-ring',
              critical && 'text-destructive'
            )}
          >
            <svg
              width={RING_SIZE}
              height={RING_SIZE}
              viewBox={`0 0 ${RING_SIZE} ${RING_SIZE}`}
              aria-hidden="true"
              className="-rotate-90"
            >
              <circle
                cx={RING_SIZE / 2}
                cy={RING_SIZE / 2}
                r={RING_RADIUS}
                fill="none"
                stroke="currentColor"
                strokeWidth={RING_STROKE}
                className="opacity-25"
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
          className="w-72 p-4"
          onPointerEnter={(event) => {
            if (event.pointerType === 'mouse') setOpenAfterHover(true)
          }}
          onPointerLeave={(event) => {
            if (event.pointerType === 'mouse') setOpenAfterHover(false)
          }}
          onOpenAutoFocus={(event) => event.preventDefault()}
          onCloseAutoFocus={(event) => event.preventDefault()}
        >
          <div className="flex items-baseline justify-between gap-3 text-sm">
            <span className="font-medium text-foreground">Context</span>
            <span className="tabular-nums text-muted-foreground">
              {used}/{windowLabel}
            </span>
          </div>
          <Progress value={filled} aria-label={ariaLabel} className="mt-2 h-1.5" />
          {counted.length > 0 ? (
            <ContextUsageRowList rows={counted} className="mt-3" />
          ) : null}
          {deferred.length > 0 ? (
            <div className="mt-3 border-t border-border pt-3">
              <p className="text-[11px] text-muted-foreground">
                Loaded on demand. Not counted in the used total.
              </p>
              <ContextUsageRowList rows={deferred} className="mt-2" />
            </div>
          ) : null}
          {usage.estimated ? (
            <p className="mt-3 text-[11px] text-muted-foreground">
              Estimated from the last response.
            </p>
          ) : null}
        </PopoverContent>
      </Popover>
    </div>
  )
}
