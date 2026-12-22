import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ChevronsDown, ChevronsUp } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { createFrameThrottle } from '../../shared/frame-throttle'
import { useViewportDerivedValue } from '../hooks/useViewportDerivedValue'
import type { DesktopSection } from './ActivityRail'

/** Where a step's anchor lives: an app section, or the Canvas pane beside the chat view. */
export type ProductTourPlace = DesktopSection | 'canvas'

export type ProductTourStep = {
  /** Where the step's anchor lives; the user is guided to open it first. */
  place: ProductTourPlace
  /** Matches the anchor's `data-tour` attribute. */
  target: string
  /** A CSS selector for anchors in shared packages that carry no `data-tour`. */
  selector?: string
  title: string
  body: string
}

export const PRODUCT_TOUR_STEPS: readonly ProductTourStep[] = [
  {
    place: 'agent',
    target: 'composer',
    selector: '[data-composer-field]',
    title: 'Chat with any agent',
    body: 'Type a task here to hand it to a coding agent. Below the box, pick the model and how much the agent may do without asking. Type / for commands.',
  },
  {
    place: 'canvas',
    target: 'canvas',
    title: 'See all your agents at once',
    body: 'Canvas maps every bot and chat as a tree and shows which agents are running right now. Click a node to open its chat.',
  },
  {
    place: 'bots',
    target: 'new-bot',
    title: 'Create a bot',
    body: 'A bot is a teammate with its own charter, memory, and default agent. After the tour, start one with New bot.',
  },
  {
    place: 'bots',
    target: 'bot-teams',
    title: 'Work as a team',
    body: 'In any bot chat, ask the bot to bring in teammates. It recruits other bots into a group, and their replies show up in the same chat.',
  },
  {
    place: 'settings',
    target: 'harnesses',
    title: 'Manage your agents',
    body: 'Bots run on the coding agents installed on your machine. Turn agents on or off here, and scan for newly installed CLIs.',
  },
]

/**
 * The sidebar entry the user clicks to open each place a step can live in. The chat view has
 * no entry: the app opens it when the tour starts, and Canvas steps keep it open.
 */
const PLACE_ENTRIES: Partial<Record<ProductTourPlace, { target: string; label: string; hint: string }>> = {
  canvas: { target: 'nav-canvas', label: 'Canvas', hint: 'Click Canvas in the sidebar to continue.' },
  bots: { target: 'nav-bots', label: 'Bots', hint: 'Click Bots in the sidebar to continue.' },
  settings: {
    target: 'nav-settings',
    label: 'Settings',
    hint: 'Click the gear button at the bottom of the sidebar to continue.',
  },
}

/** Frames to wait for a step's anchor to mount after the section changes. */
const ANCHOR_WAIT_FRAMES = 30
const PAD = 6
const GAP = 12
const CARD_WIDTH = 300
const CARD_HEIGHT_ESTIMATE = 180
const EDGE = 16

type Rect = { top: number; left: number; width: number; height: number }

/**
 * What the spotlight shows:
 * - `navigate`: the step's section is not open; the hole is the sidebar entry the user must click.
 * - `scroll`: the anchor is out of view; the hole is its scroll container and the user scrolls.
 * - `show`: the anchor itself, explained with Next.
 * Only `navigate` and `scroll` let pointer input through the hole.
 *
 * Buttons, the same on every step:
 * - Skip ends the tour (hidden on the last step, where Finish does the same).
 * - Back returns to the previous step (hidden on the first step).
 * - Next advances in `show`; in `navigate` and `scroll` it never acts for the user and
 *   only points at what they have to do. On the last step it is Finish and always ends the tour.
 */
type View =
  | { kind: 'navigate' | 'show'; rect: Rect | null }
  | { kind: 'scroll'; rect: Rect; direction: 'up' | 'down' }

/**
 * A spotlight + tooltip walk over the real UI. The tour never switches pages or
 * scrolls for the user: when a step lives elsewhere it points at the sidebar
 * entry to click, and when the anchor is out of view it asks the user to scroll.
 */
export function ProductTour({
  steps = PRODUCT_TOUR_STEPS,
  section,
  canvasOpen,
  onClose,
}: {
  steps?: readonly ProductTourStep[]
  /** The section currently open in the app. */
  section: DesktopSection
  /** Whether the Canvas pane is open beside the chat view. */
  canvasOpen: boolean
  /** Finished, skipped, or dismissed with Esc. */
  onClose: () => void
}) {
  const [index, setIndex] = useState(0)
  const [view, setView] = useState<View>({ kind: 'show', rect: null })
  // Width and height: a height-only resize also moves the anchors.
  const viewportSize = useViewportDerivedValue(
    (width) => `${width}x${window.innerHeight}`,
    (previous, next) => previous !== next
  )
  const closeRef = useRef(onClose)
  closeRef.current = onClose
  const nextButtonRef = useRef<HTMLButtonElement>(null)
  const spotRef = useRef<HTMLDivElement>(null)
  const dialogRef = useRef<HTMLDivElement>(null)
  /** The sidebar entry to click while `view.kind === 'navigate'`; part of the focus trap. */
  const entryRef = useRef<HTMLElement | null>(null)
  /** The container the user scrolls while `view.kind === 'scroll'`. */
  const scrollerRef = useRef<HTMLElement | null>(null)
  const step = steps[index]!
  const last = index === steps.length - 1
  const entry = PLACE_ENTRIES[step.place]
  // Chat view steps also count with Canvas open beside it; Canvas steps need the pane.
  const atPlace = step.place === 'canvas' ? canvasOpen : section === step.place

  // Layout effect: the new step's spotlight is measured before paint, so a step change never
  // shows the new card over the previous step's spotlight.
  useLayoutEffect(() => {
    if (!atPlace) {
      const el = entry ? findAnchor(entry.target) : null
      entryRef.current = el
      setView({ kind: 'navigate', rect: el ? measure(el) : null })
      return
    }
    entryRef.current = null
    scrollerRef.current = null
    let frame = 0
    let waited = 0
    let stopWatching = () => {}
    const find = () => {
      const el = step.selector
        ? document.querySelector<HTMLElement>(step.selector)
        : findAnchor(step.target)
      if (!el) {
        // Never keep the previous step's view while waiting: explain the step without a
        // spotlight (Next works), and add the spotlight if the anchor mounts in time.
        if (waited === 0) setView({ kind: 'show', rect: null })
        if (waited++ < ANCHOR_WAIT_FRAMES) frame = window.requestAnimationFrame(find)
        return
      }
      const scroller = scrollParent(el)
      if (!scroller || scrollDirection(el, scroller) === null) {
        setView({ kind: 'show', rect: measure(el) })
        return
      }
      scrollerRef.current = scroller
      const containerRect = measure(scroller)
      let direction = scrollDirection(el, scroller)!
      setView({ kind: 'scroll', rect: containerRect, direction })
      // One layout read per frame while the user scrolls; stops once the anchor is in view.
      const onScroll = createFrameThrottle(() => {
        const next = scrollDirection(el, scroller)
        if (next === direction) return
        if (next === null) {
          stopWatching()
          scrollerRef.current = null
          setView({ kind: 'show', rect: measure(el) })
          return
        }
        // Scrolled past it: point back the other way.
        direction = next
        setView({ kind: 'scroll', rect: containerRect, direction })
      })
      scroller.addEventListener('scroll', onScroll, { passive: true })
      stopWatching = () => {
        scroller.removeEventListener('scroll', onScroll)
        onScroll.cancel()
      }
    }
    find()
    return () => {
      window.cancelAnimationFrame(frame)
      stopWatching()
    }
  }, [atPlace, section, step.selector, step.target, entry, viewportSize])

  useEffect(() => {
    // Next frame: a menu that opened the tour (Help → Product Tour) returns focus to its trigger on close.
    const frame = window.requestAnimationFrame(() => {
      if (view.kind === 'navigate') entryRef.current?.focus()
      else nextButtonRef.current?.focus()
    })
    return () => window.cancelAnimationFrame(frame)
  }, [index, view.kind])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Tab') {
        // Keep focus on the card (and the entry to click); the overlay blocks the rest of the app.
        const focusable: HTMLElement[] = Array.from(dialogRef.current?.querySelectorAll<HTMLElement>('button') ?? [])
        if (entryRef.current) focusable.unshift(entryRef.current)
        if (focusable.length === 0) return
        const at = focusable.indexOf(document.activeElement as HTMLElement)
        const next = event.shiftKey ? (at <= 0 ? focusable.length - 1 : at - 1) : (at + 1) % focusable.length
        event.preventDefault()
        focusable[next]!.focus()
        return
      }
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      closeRef.current()
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [])

  const spot = view.rect ? clampToViewport(view.rect) : null
  const card = view.kind === 'scroll' && spot ? scrollCardPosition(spot, view.direction) : cardPosition(spot)
  const title = view.kind === 'navigate' ? `Open ${entry?.label ?? step.place}` : step.title
  const body =
    view.kind === 'navigate'
      ? (entry?.hint ?? 'Open this section to continue.')
      : view.kind === 'scroll'
        ? `Scroll ${view.direction} to continue.`
        : step.body
  const ScrollIcon = view.kind === 'scroll' && view.direction === 'up' ? ChevronsUp : ChevronsDown

  const onNext = () => {
    if (last) onClose()
    else if (view.kind === 'show') setIndex(index + 1)
    else nudge()
  }

  // A click the tour blocks still gets an answer: it points at what moves the tour on,
  // Next while explaining, the spotlight while the user has to act.
  const nudge = () => {
    const target = view.kind === 'show' ? nextButtonRef.current : spotRef.current
    if (view.kind === 'show') nextButtonRef.current?.focus()
    if (view.kind === 'navigate') entryRef.current?.focus()
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    target?.animate(
      [
        { transform: 'scale(1)' },
        { transform: 'scale(1.06)' },
        { transform: 'scale(1)' },
      ],
      { duration: 360, iterations: 2, easing: 'ease-in-out' }
    )
  }

  return (
    <div className="pointer-events-none fixed inset-0 z-[60]" data-testid="product-tour" data-tour-view={view.kind}>
      {spot ? (
        <>
          <div
            ref={spotRef}
            aria-hidden="true"
            className="absolute rounded-lg transition-all duration-200"
            style={{
              top: spot.top,
              left: spot.left,
              width: spot.width,
              height: spot.height,
              // The ring and the dim layer share one box-shadow; a Tailwind ring class would be overridden.
              boxShadow: '0 0 0 2px var(--color-primary), 0 0 0 9999px rgb(0 0 0 / 0.55)',
              // `show` explains the anchor; clicks on it would leave the tour behind.
              pointerEvents: view.kind === 'show' ? 'auto' : 'none',
            }}
            onClick={nudge}
          />
          {/* Transparent blockers around the hole: the user can only act through it. */}
          <div aria-hidden="true" className="pointer-events-auto absolute inset-x-0 top-0" style={{ height: spot.top }} onClick={nudge} />
          <div
            aria-hidden="true"
            className="pointer-events-auto absolute inset-x-0 bottom-0"
            style={{ top: spot.top + spot.height }}
            onClick={nudge}
          />
          <div
            aria-hidden="true"
            className="pointer-events-auto absolute left-0"
            style={{ top: spot.top, height: spot.height, width: spot.left }}
            onClick={nudge}
          />
          <div
            aria-hidden="true"
            className="pointer-events-auto absolute right-0"
            style={{ top: spot.top, height: spot.height, left: spot.left + spot.width }}
            onClick={nudge}
          />
        </>
      ) : (
        <div aria-hidden="true" className="pointer-events-auto absolute inset-0 bg-black/55" onClick={nudge} />
      )}
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="product-tour-title"
        aria-describedby="product-tour-body"
        tabIndex={-1}
        // The card sits over the scroll area; wheel over it still scrolls the page.
        onWheel={(event) => scrollerRef.current?.scrollBy({ top: event.deltaY, left: event.deltaX })}
        className="pointer-events-auto absolute grid gap-3 rounded-xl border bg-card p-4 text-foreground shadow-lg outline-none"
        style={{ width: CARD_WIDTH, ...card }}
      >
        <div className="grid gap-1.5">
          <span className="text-[11px] font-medium text-muted-foreground">
            {index + 1} of {steps.length}
          </span>
          <h2 id="product-tour-title" className="text-sm font-semibold">
            {title}
          </h2>
          <p
            id="product-tour-body"
            className={cn(
              'flex items-center gap-1.5 text-xs leading-relaxed',
              // An instruction the user has to act on, not an explanation.
              view.kind === 'show' ? 'text-ink-secondary' : 'font-medium text-foreground'
            )}
          >
            {view.kind === 'scroll' ? (
              <ScrollIcon className="size-3.5 shrink-0 text-primary motion-safe:animate-bounce" aria-hidden="true" />
            ) : null}
            {body}
          </p>
        </div>
        <div className="flex items-center justify-between gap-2">
          {last ? (
            <span />
          ) : (
            <Button type="button" variant="ghost" size="sm" onClick={onClose}>
              Skip
            </Button>
          )}
          <div className="flex items-center gap-2">
            {index > 0 ? (
              <Button type="button" variant="outline" size="sm" onClick={() => setIndex(index - 1)}>
                Back
              </Button>
            ) : null}
            <Button ref={nextButtonRef} type="button" size="sm" onClick={onNext}>
              {last ? 'Finish' : 'Next'}
            </Button>
          </div>
        </div>
      </div>
    </div>
  )
}

function findAnchor(target: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(`[data-tour="${CSS.escape(target)}"]`)
}

function measure(el: Element): Rect {
  const box = el.getBoundingClientRect()
  return { top: box.top, left: box.left, width: box.width, height: box.height }
}

/** The nearest ancestor that actually scrolls vertically. */
function scrollParent(el: HTMLElement): HTMLElement | null {
  for (let node = el.parentElement; node; node = node.parentElement) {
    const { overflowY } = window.getComputedStyle(node)
    if ((overflowY === 'auto' || overflowY === 'scroll') && node.scrollHeight > node.clientHeight) return node
  }
  return null
}

/**
 * `null` when the anchor is in view: its top (usually its heading) visible and
 * at least 80% of it on screen (80% of the container for an anchor taller than
 * it), a band wide enough that one wheel flick does not jump past it.
 * Otherwise the way the user has to scroll.
 */
function scrollDirection(el: HTMLElement, scroller: HTMLElement): 'up' | 'down' | null {
  const box = el.getBoundingClientRect()
  const frame = scroller.getBoundingClientRect()
  if (box.top < frame.top - 1) return 'up'
  const visible = Math.min(box.bottom, frame.bottom) - box.top
  return visible >= Math.min(box.height, frame.height) * 0.8 ? null : 'down'
}

function clampToViewport(rect: Rect): Rect {
  const top = Math.max(rect.top - PAD, EDGE / 2)
  const left = Math.max(rect.left - PAD, EDGE / 2)
  const bottom = Math.min(rect.top + rect.height + PAD, window.innerHeight - EDGE / 2)
  const right = Math.min(rect.left + rect.width + PAD, window.innerWidth - EDGE / 2)
  return { top, left, width: Math.max(right - left, 0), height: Math.max(bottom - top, 0) }
}

/** Bottom-center (or top-center) of the scroll area, on the side the user has to scroll toward. */
function scrollCardPosition(spot: Rect, direction: 'up' | 'down'): { top: number; left: number } {
  const top =
    direction === 'up' ? spot.top + EDGE : Math.max(spot.top + spot.height - CARD_HEIGHT_ESTIMATE - EDGE, EDGE)
  const left = Math.min(Math.max(spot.left + (spot.width - CARD_WIDTH) / 2, EDGE), window.innerWidth - CARD_WIDTH - EDGE)
  return { top, left }
}

/**
 * Right of the spotlight, else left, else below, else above, else the bottom
 * corner on the wider side, so it covers as little of the anchor as possible.
 */
function cardPosition(spot: Rect | null): { top: number; left: number } {
  const vw = window.innerWidth
  const vh = window.innerHeight
  if (!spot) return { top: (vh - CARD_HEIGHT_ESTIMATE) / 2, left: (vw - CARD_WIDTH) / 2 }
  const clampTop = (top: number) => Math.min(Math.max(top, EDGE), vh - CARD_HEIGHT_ESTIMATE - EDGE)
  const clampLeft = (left: number) => Math.min(Math.max(left, EDGE), vw - CARD_WIDTH - EDGE)
  const right = spot.left + spot.width + GAP
  if (right + CARD_WIDTH <= vw - EDGE) return { top: clampTop(spot.top), left: right }
  if (spot.left - GAP - CARD_WIDTH >= EDGE) return { top: clampTop(spot.top), left: spot.left - GAP - CARD_WIDTH }
  const below = spot.top + spot.height + GAP
  if (below + CARD_HEIGHT_ESTIMATE <= vh - EDGE) return { top: below, left: clampLeft(spot.left) }
  if (spot.top - GAP - CARD_HEIGHT_ESTIMATE >= EDGE) {
    return { top: spot.top - GAP - CARD_HEIGHT_ESTIMATE, left: clampLeft(spot.left) }
  }
  const roomLeft = spot.left
  const roomRight = vw - spot.left - spot.width
  return { top: vh - CARD_HEIGHT_ESTIMATE - EDGE, left: roomLeft > roomRight ? EDGE : vw - CARD_WIDTH - EDGE }
}
