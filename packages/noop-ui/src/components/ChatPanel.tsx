import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type DragEvent,
  type HTMLAttributes,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
} from 'react'
import { X } from 'lucide-react'
import { ChatRoot, type ChatRootProps } from './ChatRoot'
import { Button } from './ui/button'
import { cn } from '../lib/utils'

export type ChatPanelProps = Omit<
  HTMLAttributes<HTMLElement>,
  'onKeyDown' | 'onDragOver' | 'onDragLeave' | 'onDrop' | 'children'
> &
  Pick<ChatRootProps, 'theme' | 'scheme' | 'accent' | 'host'> & {
    /** Hidden with CSS when false, so the conversation and width survive. */
    open: boolean
    /** Called on Escape inside the panel. */
    onClose?: () => void
    /** Set false while a host dialog owns Escape (default true). */
    escapeCloses?: boolean
    /** The section's accessible name (default "Chat"). */
    label?: string
    /** The resize handle's accessible name (default "Resize chat"). */
    resizeLabel?: string
    defaultWidth?: number
    minWidth?: number
    maxWidth?: number
    /** Width the host's main area keeps while resizing (default 320). */
    mainMinWidth?: number
    /** Remembers the width in localStorage under this key. */
    storageKey?: string
    onResizeEnd?: (width: number) => void
    /** Files dropped anywhere on the panel outside the composer. */
    onDropFiles?: (files: File[]) => void
    children?: ReactNode
  }

const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), max)

/** A chat docked to the trailing edge of the host's flex row, resizable from its inline-start edge. */
export function ChatPanel({
  open,
  onClose,
  escapeCloses = true,
  label = 'Chat',
  resizeLabel = 'Resize chat',
  defaultWidth = 400,
  minWidth = 320,
  maxWidth,
  mainMinWidth = 320,
  storageKey,
  onResizeEnd,
  onDropFiles,
  theme,
  scheme,
  accent,
  host,
  className,
  style,
  children,
  ...rest
}: ChatPanelProps) {
  const sectionRef = useRef<HTMLElement>(null)
  const drag = useRef<{ startX: number; startWidth: number; max: number; dir: number; last: number } | null>(null)
  const [width, setWidth] = useState(defaultWidth)
  // What the handle reports: the width on screen and the widest it can go right now.
  const [range, setRange] = useState({ now: defaultWidth, max: maxWidth })
  const [dragging, setDragging] = useState(false)

  useLayoutEffect(() => {
    if (!storageKey) return
    const saved = Number(localStorage.getItem(storageKey))
    if (saved > 0) setWidth(clamp(saved, minWidth, maxWidth ?? Infinity))
    // Once, on mount.
  }, [])

  const maxNow = () => {
    const parent = sectionRef.current?.parentElement?.clientWidth ?? Infinity
    return Math.max(minWidth, Math.min(maxWidth ?? Infinity, parent - mainMinWidth))
  }
  // The panel sits on the right in LTR, so moving left widens it; RTL mirrors that.
  // The width on screen: the CSS clamp narrows a preferred width the row has no room for.
  const shown = () => Math.round(sectionRef.current?.getBoundingClientRect().width || width)
  useEffect(() => {
    const section = sectionRef.current
    if (!section?.parentElement) return
    // resize-perf: two width reads; the setState keeps the old object unless a rounded value changed.
    const observer = new ResizeObserver(() => {
      // A closed panel has no size; keep the last values.
      if (section.clientWidth === 0) return
      const now = shown()
      const max = maxNow()
      setRange((range) => (range.now === now && range.max === max ? range : { now, max }))
    })
    observer.observe(section)
    observer.observe(section.parentElement)
    return () => observer.disconnect()
    // Once, on mount: both helpers read the DOM.
  }, [])
  const direction = () => (sectionRef.current && getComputedStyle(sectionRef.current).direction === 'rtl' ? -1 : 1)

  const commit = (next: number) => {
    setWidth(next)
    if (storageKey) localStorage.setItem(storageKey, String(next))
    onResizeEnd?.(next)
  }

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return
    event.preventDefault()
    event.currentTarget.setPointerCapture(event.pointerId)
    const max = maxNow()
    const start = shown()
    drag.current = { startX: event.clientX, startWidth: start, max, dir: direction(), last: start }
  }
  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const d = drag.current
    if (!d) return
    d.last = clamp(d.startWidth + (d.startX - event.clientX) * d.dir, minWidth, d.max)
    // Straight to the DOM: no React render per move.
    sectionRef.current?.style.setProperty('--chat-panel-width', `${d.last}px`)
  }
  const onPointerEnd = () => {
    const d = drag.current
    if (!d) return
    drag.current = null
    // A click without movement keeps the preferred width, even while it is shown narrower.
    if (d.last !== d.startWidth) commit(d.last)
  }

  const onHandleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const dir = direction()
    const steps: Record<string, number> = {
      ArrowLeft: 16 * dir,
      ArrowRight: -16 * dir,
      ArrowUp: 16,
      ArrowDown: -16,
      PageUp: 64,
      PageDown: -64,
    }
    const max = maxNow()
    let next: number
    if (event.key === 'Home') next = minWidth
    else if (event.key === 'End') next = max
    else if (event.key in steps) next = clamp(shown() + steps[event.key]!, minWidth, max)
    else return
    event.preventDefault()
    commit(next)
  }

  const hasFiles = (event: DragEvent) => event.dataTransfer.types.includes('Files')

  return (
    <section
      {...rest}
      ref={sectionRef}
      aria-label={label}
      style={
        {
          ...style,
          '--chat-panel-width': `${width}px`,
          // The preferred width, narrowed while the row cannot fit it beside mainMinWidth.
          width: `clamp(${minWidth}px, var(--chat-panel-width), max(${minWidth}px, ${
            maxWidth ? `min(${maxWidth}px, 100% - ${mainMinWidth}px)` : `100% - ${mainMinWidth}px`
          }))`,
        } as CSSProperties
      }
      className={cn('ucu:max-w-full ucu:min-h-0 ucu:flex-none ucu:flex-col', open ? 'ucu:flex' : 'ucu:hidden', className)}
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || !onClose || !escapeCloses) return
        // Only the panel closes, not a host drawer behind it.
        event.stopPropagation()
        onClose()
      }}
      onDragOver={(event) => {
        if (!onDropFiles || !hasFiles(event)) return
        event.preventDefault()
        setDragging(true)
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false)
      }}
      onDrop={(event) => {
        setDragging(false)
        // The composer attaches drops on itself and marks them handled.
        if (!onDropFiles || event.defaultPrevented || !hasFiles(event)) return
        event.preventDefault()
        onDropFiles([...event.dataTransfer.files])
      }}
    >
      {/* Border, handle and outline sit inside ChatRoot so they follow the panel's theme. */}
      <ChatRoot
        theme={theme}
        scheme={scheme}
        accent={accent}
        host={host}
        className={cn(
          'ucu:@container/chat ucu:relative ucu:flex ucu:min-h-0 ucu:flex-1 ucu:flex-col ucu:border-s ucu:border-border ucu:bg-background',
          dragging && 'ucu:outline-2 ucu:-outline-offset-2 ucu:outline-primary',
        )}
      >
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label={resizeLabel}
          aria-valuenow={range.now}
          aria-valuemin={minWidth}
          aria-valuemax={range.max}
          tabIndex={0}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerEnd}
          onPointerCancel={onPointerEnd}
          onKeyDown={onHandleKeyDown}
          className="ucu:absolute ucu:inset-y-0 ucu:-start-1 ucu:z-10 ucu:w-2 ucu:cursor-col-resize ucu:touch-none ucu:outline-none ucu:after:absolute ucu:after:inset-y-0 ucu:after:start-0.75 ucu:after:w-0.5 ucu:after:transition-colors ucu:hover:after:bg-primary ucu:focus-visible:after:bg-primary"
        />
        {children}
      </ChatRoot>
    </section>
  )
}

export type ChatPanelHeaderProps = {
  icon?: ReactNode
  title: string
  /** Shown in a <kbd>, e.g. "⌘L". */
  shortcut?: string
  /** Controls before the close button. */
  actions?: ReactNode
  /** Shows a close button. */
  onClose?: () => void
  className?: string
}

export function ChatPanelHeader({ icon, title, shortcut, actions, onClose, className }: ChatPanelHeaderProps) {
  return (
    <div className={cn('ucu:flex ucu:items-center ucu:gap-2 ucu:border-b ucu:border-border ucu:px-4 ucu:py-2', className)}>
      {icon}
      <strong className="ucu:text-sm ucu:font-semibold ucu:text-foreground">{title}</strong>
      {shortcut ? <kbd className="ucu:text-xs ucu:text-muted-foreground">{shortcut}</kbd> : null}
      <span className="ucu:flex-1" />
      {actions}
      {onClose ? (
        <Button variant="ghost" size="icon-sm" aria-label="Close" onClick={onClose}>
          <X aria-hidden="true" />
        </Button>
      ) : null}
    </div>
  )
}

export type ChatPanelBodyProps = HTMLAttributes<HTMLDivElement>

/** The panel's scrolling message area; follows new content while the user is at the bottom. */
export const ChatPanelBody = forwardRef<HTMLDivElement, ChatPanelBodyProps>(function ChatPanelBody(
  { className, children, onScroll, ...rest },
  ref,
) {
  const outerRef = useRef<HTMLDivElement>(null)
  const innerRef = useRef<HTMLDivElement>(null)
  const atBottom = useRef(true)
  useImperativeHandle(ref, () => outerRef.current!)

  useEffect(() => {
    const outer = outerRef.current
    const inner = innerRef.current
    if (!outer || !inner) return
    let shownHeight = 0
    const toBottom = () => {
      outer.scrollTop = outer.scrollHeight
    }
    toBottom()
    // resize-perf: ref and scrollTop writes only, no React state.
    const observer = new ResizeObserver(() => {
      const height = outer.clientHeight
      // Coming back from display:none starts at the newest message.
      if (shownHeight === 0 && height > 0) atBottom.current = true
      shownHeight = height
      if (atBottom.current) toBottom()
    })
    observer.observe(outer)
    observer.observe(inner)
    return () => observer.disconnect()
  }, [])

  return (
    <div
      {...rest}
      ref={outerRef}
      aria-live="polite"
      onScroll={(event) => {
        const el = event.currentTarget
        // A hidden panel reports zero sizes; keep the last answer.
        if (el.clientHeight > 0) atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight <= 40
        onScroll?.(event)
      }}
      className={cn('ucu:min-h-0 ucu:flex-1 ucu:overflow-y-auto', className)}
    >
      <div ref={innerRef}>{children}</div>
    </div>
  )
})
