import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { CircleAlert, Info, TriangleAlert, X } from 'lucide-react'
import {
  persistDismissedNotice,
  readDismissedNotices,
  selectToastNotices,
  toastAutoDismissMs,
  type NoticeSegment,
  type NoticeSeverity,
  type ToastNotice,
} from '../notice-model'
import type { AgentWarning } from '../types'
import { cn } from '../lib/utils'

const MAX_VISIBLE = 3
const EXIT_MS = 160

type KeyValueStorage = Pick<Storage, 'getItem' | 'setItem'>

function browserStorage(): KeyValueStorage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage
  } catch {
    return null
  }
}

function prefersReducedMotion() {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  )
}

const SEVERITY_STYLE: Record<
  NoticeSeverity,
  { icon: typeof Info; accent: string; chip: string; code: string }
> = {
  warning: {
    icon: TriangleAlert,
    accent: 'ucu:before:bg-warning',
    chip: 'ucu:bg-warning-soft ucu:text-warning ucu:ring-warning-border',
    code: 'ucu:text-warning',
  },
  error: {
    icon: CircleAlert,
    accent: 'ucu:before:bg-destructive',
    chip: 'ucu:bg-danger-soft ucu:text-destructive ucu:ring-danger-border',
    code: 'ucu:text-destructive-foreground',
  },
  info: {
    icon: Info,
    accent: 'ucu:before:bg-ink-icon',
    chip: 'ucu:bg-accent ucu:text-ink-icon ucu:ring-border',
    code: 'ucu:text-foreground',
  },
}

export type NoticeToasterProps = {
  /** Raw agent warnings; only `toast`-channel notices are shown. */
  warnings: readonly AgentWarning[]
  /** Injected for tests; defaults to `window.localStorage`. */
  storage?: KeyValueStorage | null
  className?: string
}

/**
 * Bottom-right stack of dismissible runtime notices (config/deprecation
 * warnings, MCP health, failed hooks). Newest sits at the bottom and older
 * ones are pushed up. Every toast auto-dismisses (paused while hovered);
 * identical messages are shown once, and closing one with the X remembers it
 * across sessions.
 */
export function NoticeToaster({ warnings, storage, className }: NoticeToasterProps) {
  const storageRef = useRef<KeyValueStorage | null>(
    storage === undefined ? browserStorage() : storage
  )
  const [dismissed, setDismissed] = useState<ReadonlySet<string>>(
    () => new Set(readDismissedNotices(storageRef.current))
  )
  const [toasts, setToasts] = useState<ToastNotice[]>([])

  // Accumulate (rather than derive) so a still-open warning does not vanish
  // when the capped `warnings` buffer rolls over.
  useEffect(() => {
    const incoming = selectToastNotices(warnings, dismissed)
    if (incoming.length === 0) return
    setToasts((current) => {
      const known = new Set(current.map((toast) => toast.key))
      const fresh = incoming.filter((toast) => !known.has(toast.key))
      return fresh.length === 0 ? current : [...current, ...fresh]
    })
  }, [warnings, dismissed])

  const dismiss = useCallback((key: string, remember: boolean) => {
    if (remember) persistDismissedNotice(storageRef.current, key)
    setDismissed((current) => new Set(current).add(key))
    setToasts((current) => current.filter((toast) => toast.key !== key))
  }, [])

  if (toasts.length === 0) return null
  const visible = toasts.slice(-MAX_VISIBLE)
  const hidden = toasts.length - visible.length

  return (
    <section
      aria-label="Notifications"
      className={cn(
        'ucu-root ucu:pointer-events-none ucu:fixed ucu:bottom-4 ucu:right-4 ucu:z-[70] ucu:flex ucu:w-[min(320px,calc(100vw-2rem))] ucu:flex-col ucu:items-stretch ucu:gap-1.5 app-no-drag',
        className
      )}
      data-testid="notice-toaster"
    >
      {hidden > 0 ? (
        <p className="ucu:pointer-events-auto ucu:self-end ucu:rounded-full ucu:border ucu:border-border-subtle ucu:bg-popover/90 ucu:px-2 ucu:py-px ucu:text-(length:--chat-text-2xs) ucu:text-muted-foreground ucu:shadow-sm ucu:backdrop-blur">
          +{hidden} more
        </p>
      ) : null}
      {visible.map((toast) => (
        <NoticeToast key={toast.key} toast={toast} onDismiss={dismiss} />
      ))}
    </section>
  )
}

function NoticeToast({
  toast,
  onDismiss,
}: {
  toast: ToastNotice
  onDismiss: (key: string, remember: boolean) => void
}) {
  const [leaving, setLeaving] = useState(false)
  const [paused, setPaused] = useState(false)
  const leaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const style = SEVERITY_STYLE[toast.severity]
  const Icon = style.icon

  const close = useCallback(
    (remember: boolean) => {
      if (leaveTimer.current) return
      if (prefersReducedMotion()) {
        onDismiss(toast.key, remember)
        return
      }
      setLeaving(true)
      leaveTimer.current = setTimeout(() => onDismiss(toast.key, remember), EXIT_MS)
    },
    [onDismiss, toast.key]
  )

  useEffect(
    () => () => {
      if (leaveTimer.current) clearTimeout(leaveTimer.current)
    },
    []
  )

  const autoMs = toastAutoDismissMs(toast.severity)
  useEffect(() => {
    if (paused || leaving) return
    // Auto-dismissed notices are hidden for this session only.
    const timer = setTimeout(() => close(false), autoMs)
    return () => clearTimeout(timer)
  }, [autoMs, close, leaving, paused])

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') {
      event.stopPropagation()
      close(true)
    }
  }

  return (
    <div
      role={toast.severity === 'info' ? 'status' : 'alert'}
      aria-live={toast.severity === 'info' ? 'polite' : 'assertive'}
      aria-atomic="true"
      tabIndex={-1}
      onKeyDown={onKeyDown}
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      data-severity={toast.severity}
      data-testid="notice-toast"
      className={cn(
        'ucu:group ucu:pointer-events-auto ucu:relative ucu:grid ucu:grid-cols-[20px_1fr] ucu:gap-x-2 ucu:overflow-hidden ucu:rounded-lg ucu:border ucu:border-border ucu:bg-popover/95 ucu:py-2 ucu:pl-3 ucu:pr-7 ucu:text-popover-foreground ucu:shadow-[0_16px_40px_-16px_rgba(0,0,0,0.6),0_2px_6px_-2px_rgba(0,0,0,0.3)] ucu:backdrop-blur-md ucu:outline-none',
        'ucu:before:absolute ucu:before:inset-y-0 ucu:before:left-0 ucu:before:w-[3px]',
        style.accent,
        'ucu:focus-visible:ring-2 ucu:focus-visible:ring-ring/60',
        'ucu:motion-safe:animate-in ucu:motion-safe:fade-in-0 ucu:motion-safe:slide-in-from-bottom-3 ucu:motion-safe:duration-200 ucu:motion-safe:ease-out',
        leaving &&
          'ucu:motion-safe:animate-out ucu:motion-safe:fade-out-0 ucu:motion-safe:slide-out-to-right-6 ucu:motion-safe:duration-150 ucu:motion-safe:ease-in'
      )}
    >
      <span
        aria-hidden="true"
        className={cn('ucu:mt-px ucu:grid ucu:size-5 ucu:place-items-center ucu:rounded-md ucu:ring-1 ucu:ring-inset', style.chip)}
      >
        <Icon size={12} strokeWidth={2.2} />
      </span>
      <div className="ucu:grid ucu:min-w-0 ucu:gap-0.5">
        <p className="ucu:text-[length:calc(var(--chat-text-md)*23/28)] ucu:font-semibold ucu:leading-5 ucu:tracking-tight ucu:text-foreground">
          {toast.title}
        </p>
        <p className="ucu:text-(length:--chat-text-xs) ucu:leading-snug ucu:text-ink-secondary">
          <Segments segments={toast.summary} codeClass={style.code} />
        </p>
        {toast.details.length > 0 ? (
          <ul className="ucu:mt-1 ucu:grid ucu:gap-1">
            {toast.details.map((detail, index) => (
              <li
                key={index}
                className="ucu:grid ucu:min-w-0 ucu:gap-0.5 ucu:rounded-md ucu:border ucu:border-border-subtle ucu:bg-inset ucu:px-2 ucu:py-1.5"
              >
                {detail.path ? (
                  <span className="ucu:flex ucu:min-w-0 ucu:items-center ucu:gap-1.5 ucu:text-(length:--chat-text-2xs) ucu:text-muted-foreground">
                    {detail.scope ? (
                      <span className="ucu:shrink-0 ucu:rounded-sm ucu:bg-accent ucu:px-1 ucu:py-px ucu:font-medium ucu:uppercase ucu:tracking-wide ucu:text-[length:calc(var(--chat-text-md)*9/14)] ucu:text-ink-icon">
                        {detail.scope}
                      </span>
                    ) : null}
                    <span className="ucu:truncate ucu:font-mono" title={detail.path}>
                      {detail.displayPath}
                    </span>
                  </span>
                ) : null}
                <span className="ucu:text-[length:calc(var(--chat-text-md)*3/4)] ucu:leading-snug ucu:text-ink-secondary">
                  <Segments segments={detail.segments} codeClass={style.code} />
                </span>
              </li>
            ))}
          </ul>
        ) : null}
      </div>
      <button
        type="button"
        aria-label={`Dismiss: ${toast.title}`}
        title="Dismiss"
        onClick={() => close(true)}
        className="ucu:absolute ucu:right-1.5 ucu:top-1.5 ucu:grid ucu:size-5 ucu:place-items-center ucu:rounded ucu:text-muted-foreground ucu:transition-colors ucu:hover:bg-accent ucu:hover:text-foreground ucu:focus-visible:outline-none ucu:focus-visible:ring-2 ucu:focus-visible:ring-ring/60"
      >
        <X size={12} aria-hidden="true" />
      </button>
    </div>
  )
}

function Segments({ segments, codeClass }: { segments: NoticeSegment[]; codeClass: string }) {
  return (
    <>
      {segments.map((segment, index) =>
        segment.code ? (
          <code
            key={index}
            className={cn(
              'ucu:rounded-[5px] ucu:border ucu:border-border-subtle ucu:bg-accent/70 ucu:px-1 ucu:py-px ucu:font-mono ucu:text-[0.92em] ucu:break-all',
              codeClass
            )}
          >
            {segment.text}
          </code>
        ) : (
          <span key={index}>{segment.text}</span>
        )
      )}
    </>
  )
}
