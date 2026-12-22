import { Bookmark } from 'lucide-react'
import { useEffect, useRef, useState, type KeyboardEvent, type RefObject } from 'react'
import {
  TICK_WIDTHS,
  railTurns,
  readTurnBookmarks,
  tickWidth,
  toggleTurnBookmark,
  turnPreview,
} from '../turn-rail-model'
import type { AgentTurn } from '../types'
import { cn } from '../lib/utils'

/** Half the tallest preview card plus a margin: keeps the card inside the transcript. */
const CARD_EDGE = 84

/**
 * One tick per turn in the transcript's left gutter. Pointing at a tick widens it
 * and previews the turn; a click scrolls there. Ticks of the turns on screen are
 * darker. It hides when the gutter is too small, e.g. with the right sidebar open.
 */
export function TurnRail({
  threadId,
  turns: allTurns,
  viewportRef,
  onNavigate,
}: {
  threadId: string
  turns: readonly AgentTurn[]
  viewportRef: RefObject<HTMLDivElement | null>
  /** Called before the transcript scrolls to a turn. */
  onNavigate: () => void
}) {
  const turns = railTurns(allTurns)
  const navRef = useRef<HTMLElement | null>(null)
  const [pointed, setPointed] = useState<{ index: number; y: number } | null>(null)
  const [onScreen, setOnScreen] = useState<ReadonlySet<string>>(new Set())
  const [bookmarks, setBookmarks] = useState(() => readTurnBookmarks(localStorage, threadId))

  // The observer reports only turns that enter or leave the screen, so scrolling stays cheap.
  const turnKey = turns.map((turn) => turn.turnId).join('\n')
  useEffect(() => {
    const viewport = viewportRef.current
    if (!viewport) return
    setOnScreen(new Set())
    const observer = new IntersectionObserver(
      (entries) =>
        setOnScreen((current) => {
          const next = new Set(current)
          for (const entry of entries) {
            const id = (entry.target as HTMLElement).dataset.turnId!
            if (entry.isIntersecting) next.add(id)
            else next.delete(id)
          }
          return next
        }),
      { root: viewport }
    )
    for (const section of viewport.querySelectorAll('[data-turn-id]')) observer.observe(section)
    return () => observer.disconnect()
  }, [turnKey, viewportRef])

  if (turns.length < 2) return null

  const pointAt = (index: number, tick: HTMLElement) => {
    const box = tick.getBoundingClientRect()
    setPointed({ index, y: box.top + box.height / 2 - navRef.current!.getBoundingClientRect().top })
  }

  const goTo = (turnId: string) => {
    const viewport = viewportRef.current
    const section = viewport?.querySelector(`[data-turn-id="${CSS.escape(turnId)}"]`)
    if (!viewport || !section) return
    onNavigate()
    viewport.scrollTop +=
      section.getBoundingClientRect().top - viewport.getBoundingClientRect().top - 24
  }

  const moveFocus = (event: KeyboardEvent<HTMLElement>) => {
    const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0
    if (!step) return
    const ticks = [...navRef.current!.querySelectorAll<HTMLElement>('[data-turn-tick]')]
    const from = ticks.indexOf(document.activeElement as HTMLElement)
    if (from < 0) return
    event.preventDefault()
    ticks[from + step]?.focus()
  }

  const pointedIndex = pointed && pointed.index < turns.length ? pointed.index : null
  const pointedTurn = pointedIndex === null ? null : turns[pointedIndex]!
  const preview = pointedTurn && turnPreview(pointedTurn)
  const bookmarked = pointedTurn ? bookmarks.includes(pointedTurn.turnId) : false
  const lastOnScreen = turns.reduce((last, turn, index) => (onScreen.has(turn.turnId) ? index : last), -1)
  const tabStop = pointedIndex ?? (lastOnScreen < 0 ? turns.length - 1 : lastOnScreen)

  return (
    <nav
      ref={navRef}
      aria-label="Turns in this chat"
      data-testid="turn-rail"
      className="pointer-events-none absolute inset-y-0 left-2 z-10 hidden w-10 flex-col justify-center py-6 @min-[816px]/chat:flex"
      onPointerLeave={() => setPointed(null)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setPointed(null)
      }}
      onKeyDown={moveFocus}
    >
      {turns.map((turn, index) => (
        <button
          key={turn.turnId}
          type="button"
          data-turn-tick
          tabIndex={index === tabStop ? 0 : -1}
          aria-label={`Go to message ${index + 1} of ${turns.length}`}
          aria-current={index === lastOnScreen ? 'location' : undefined}
          className="pointer-events-auto flex min-h-0 w-10 shrink basis-2.5 cursor-pointer items-center pl-2 outline-none"
          onPointerEnter={(event) => pointAt(index, event.currentTarget)}
          onFocus={(event) => pointAt(index, event.currentTarget)}
          onClick={() => goTo(turn.turnId)}
        >
          <span
            className={cn(
              'h-0.5 origin-left bg-foreground/20 transition-transform duration-100 ease-out motion-reduce:transition-none',
              pointedIndex === null && onScreen.has(turn.turnId) && 'bg-foreground/60',
              bookmarks.includes(turn.turnId) && 'bg-[var(--chat-accent,var(--color-primary))]',
              index === pointedIndex && 'bg-foreground'
            )}
            style={{
              width: TICK_WIDTHS[0],
              transform: `scaleX(${tickWidth(index, pointedIndex) / TICK_WIDTHS[0]})`,
            }}
          />
        </button>
      ))}
      {pointed && pointedTurn && preview ? (
        <div
          className="pointer-events-auto absolute left-10 -translate-y-1/2 pl-1.5"
          style={{ top: `clamp(${CARD_EDGE}px, ${pointed.y}px, calc(100% - ${CARD_EDGE}px))` }}
        >
          <div
            data-testid="turn-rail-card"
            className="flex w-[336px] items-start gap-2 rounded-[14px] border bg-popover px-2.5 py-2.5 text-[13px] leading-[1.7] text-popover-foreground shadow-lg"
          >
            <button
              type="button"
              tabIndex={-1}
              className="min-w-0 flex-1 cursor-pointer text-left"
              onClick={() => goTo(pointedTurn.turnId)}
            >
              <span className="block truncate font-semibold">{preview.title}</span>
              {preview.paragraphs.map((segments, index) => (
                <span key={index} className={cn('line-clamp-2 [overflow-wrap:anywhere]', index > 0 && 'mt-2')}>
                  {segments.map((segment, part) => (
                    <span key={part} className={segment.bold ? 'font-semibold' : undefined}>
                      {segment.text}
                    </span>
                  ))}
                </span>
              ))}
            </button>
            <button
              type="button"
              tabIndex={-1}
              aria-label={bookmarked ? 'Remove bookmark' : 'Bookmark this message'}
              aria-pressed={bookmarked}
              className="mt-0.5 shrink-0 cursor-pointer rounded-sm p-0.5 text-muted-foreground hover:text-foreground"
              onClick={() =>
                setBookmarks(toggleTurnBookmark(localStorage, threadId, pointedTurn.turnId))
              }
            >
              <Bookmark
                size={14}
                aria-hidden="true"
                className={bookmarked ? 'fill-current text-[var(--chat-accent,var(--color-primary))]' : undefined}
              />
            </button>
          </div>
        </div>
      ) : null}
    </nav>
  )
}
