import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { Ellipsis } from 'lucide-react'
import { Button } from '../ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '../ui/popover'

export type UnifiedComposerControl = {
  id: string
  content: ReactNode
  /** Lower priorities collapse into the Ellipsis menu first; undefined pins beside Send. */
  priority?: number
  overflow?: (close: () => void) => ReactNode
}

type ToolbarLayout = {
  compact: boolean
  hidden: string[]
}

/**
 * 1:1 port of Orca's `NativeChatComposerToolbar` responsive priority-overflow bar.
 */
export function UnifiedComposerToolbar({
  left,
  right,
  primary,
  focusComposer,
}: {
  left: UnifiedComposerControl[]
  right: UnifiedComposerControl[]
  primary: ReactNode
  focusComposer?: () => void
}) {
  const rootRef = useRef<HTMLDivElement | null>(null)
  const primaryRef = useRef<HTMLDivElement | null>(null)
  const moreRef = useRef<HTMLDivElement | null>(null)
  const [layout, setLayout] = useState<ToolbarLayout>({
    compact: false,
    hidden: [],
  })
  const [open, setOpen] = useState(false)
  const controls = [...left, ...right]
  // measure() reads the latest props through a ref so it stays referentially
  // stable. Re-measuring on every render (callers pass fresh arrays each time)
  // used to force two synchronous layouts per render, which made window
  // resizing janky. Measurement now runs only when the control set changes or a
  // ResizeObserver reports a size change. See AGENTS.md "Resize performance".
  const latestRef = useRef({ left, right, open })
  latestRef.current = { left, right, open }
  const controlsKey = `${controls
    .map((item) => `${item.id}:${item.priority ?? ''}`)
    .join('|')}|${open}`

  const measure = useCallback(() => {
    const bar = rootRef.current
    if (!bar || bar.clientWidth === 0) return
    const { left, right, open } = latestRef.current
    const controls = [...left, ...right]

    const nodes = Array.from(
      bar.querySelectorAll<HTMLElement>('[data-composer-control]')
    )
    const widths = new Map<string, number>()
    const gap = (el: Element | null) =>
      el ? Number.parseFloat(getComputedStyle(el).columnGap) || 0 : 0
    const leftGap = gap(bar.firstElementChild)
    const rightGap = gap(bar.lastElementChild)
    const groupGap = gap(bar)
    const primaryWidth = primaryRef.current?.getBoundingClientRect().width ?? 0
    const moreWidth = moreRef.current?.getBoundingClientRect().width ?? 28

    const required = (hidden: string[]) => {
      const leading = left.filter((item) => !hidden.includes(item.id))
      const trailing = right.filter((item) => !hidden.includes(item.id))
      const more = hidden.length > 0 || open
      return (
        [...leading, ...trailing].reduce(
          (sum, item) => sum + (widths.get(item.id) ?? 0),
          0
        ) +
        primaryWidth +
        (more ? moreWidth : 0) +
        Math.max(0, leading.length + Number(more) - 1) * leftGap +
        trailing.length * rightGap +
        (leading.length > 0 || more ? groupGap : 0)
      )
    }

    let next: ToolbarLayout = { compact: false, hidden: [] }
    for (const compact of [false, true]) {
      bar.dataset.compact = String(compact)
      for (const node of nodes) {
        if (node.dataset.composerControl) {
          widths.set(
            node.dataset.composerControl,
            node.getBoundingClientRect().width
          )
        }
      }
      next = { compact, hidden: [] }
      if (required(next.hidden) <= bar.clientWidth) {
        break
      }
      if (compact) {
        const activeId = nodes.find((node) =>
          node.querySelector('[aria-expanded="true"]')
        )?.dataset.composerControl
        const candidates = controls
          .filter(
            (item) =>
              item.priority !== undefined &&
              item.id !== activeId &&
              !next.hidden.includes(item.id)
          )
          .sort((a, b) => a.priority! - b.priority!)
        for (const item of candidates) {
          if (required(next.hidden) <= bar.clientWidth) break
          next.hidden.push(item.id)
        }
      }
    }

    bar.dataset.compact = String(next.compact)
    setLayout((prev) =>
      prev.compact === next.compact &&
      prev.hidden.join(',') === next.hidden.join(',')
        ? prev
        : next
    )
  }, [])

  useLayoutEffect(() => {
    const bar = rootRef.current
    if (!bar || typeof ResizeObserver === 'undefined') return
    // resize-perf: ResizeObserver delivers at most once per frame and only on a
    // real size change. Observing each control also catches label changes
    // (e.g. a new model name) without re-measuring on every render.
    const observer = new ResizeObserver(() => measure())
    observer.observe(bar)
    if (primaryRef.current) observer.observe(primaryRef.current)
    for (const node of bar.querySelectorAll('[data-composer-control]')) {
      observer.observe(node)
    }
    measure()
    return () => observer.disconnect()
  }, [controlsKey, measure])

  const renderControl = (item: UnifiedComposerControl) => {
    const hidden = layout.hidden.includes(item.id)
    return (
      <div
        key={item.id}
        data-composer-control={item.id}
        aria-hidden={hidden || undefined}
        inert={hidden || undefined}
        className={`ucu:inline-flex ucu:w-max ucu:shrink-0 ${
          hidden ? 'ucu:pointer-events-none ucu:invisible ucu:absolute' : ''
        }`}
      >
        {item.content}
      </div>
    )
  }

  const showMore = layout.hidden.length > 0 || open

  return (
    <div
      ref={rootRef}
      data-compact={layout.compact}
      data-testid="chat-control-strip"
      className="ucu:group/toolbar ucu:flex ucu:w-full ucu:items-center ucu:justify-between ucu:gap-2 ucu:text-muted-foreground ucu:data-[compact=true]:[&_[data-composer-compact-icon]]:block ucu:data-[compact=false]:[&_[data-composer-compact-icon]]:hidden ucu:data-[compact=true]:[&_[data-composer-label]]:invisible ucu:data-[compact=true]:[&_[data-composer-label]]:absolute ucu:data-[compact=true]:[&_[data-composer-label]]:w-max"
    >
      <div className="ucu:flex ucu:shrink-0 ucu:items-center ucu:gap-0.5">
        {left.map(renderControl)}
        <Popover open={open} onOpenChange={setOpen}>
          <div
            ref={moreRef}
            inert={!showMore || undefined}
            aria-hidden={!showMore || undefined}
            className={
              showMore
                ? 'ucu:inline-flex ucu:shrink-0'
                : 'ucu:pointer-events-none ucu:invisible ucu:absolute'
            }
          >
            <PopoverTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label="More chat controls"
              >
                <Ellipsis className="ucu:size-4" />
              </Button>
            </PopoverTrigger>
          </div>
          <PopoverContent
            side="top"
            align="start"
            className="ucu:w-64"
            onCloseAutoFocus={(event) => {
              if (focusComposer) {
                event.preventDefault()
                focusComposer()
              }
            }}
          >
            <div className="ucu:flex ucu:flex-col ucu:gap-1.5">
              {controls
                .filter((item) => layout.hidden.includes(item.id))
                .map((item) => (
                  <div key={item.id} className="ucu:flex ucu:items-center">
                    {item.overflow?.(() => setOpen(false)) ?? item.content}
                  </div>
                ))}
            </div>
          </PopoverContent>
        </Popover>
      </div>

      <div className="ucu:ml-auto ucu:flex ucu:shrink-0 ucu:items-center ucu:gap-1.5">
        {right.map(renderControl)}
        <div ref={primaryRef} className="ucu:inline-flex ucu:shrink-0">
          {primary}
        </div>
      </div>
    </div>
  )
}
