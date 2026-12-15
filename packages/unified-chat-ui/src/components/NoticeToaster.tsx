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
    accent: 'before:bg-warning',
    chip: 'bg-warning-soft text-warning ring-warning-border',
    code: 'text-warning',
  },
  error: {
    icon: CircleAlert,
    accent: 'before:bg-destructive',
    chip: 'bg-danger-soft text-destructive ring-danger-border',
    code: 'text-destructive-foreground',
  },
  info: {
    icon: Info,
    accent: 'before:bg-ink-icon',
    chip: 'bg-accent text-ink-icon ring-border',
    code: 'text-foreground',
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
        'pointer-events-none fixed bottom-4 right-4 z-[70] flex w-[min(320px,calc(100vw-2rem))] flex-col items-stretch gap-1.5 app-no-drag',
        className
      )}
      data-testid="notice-toaster"
    >
      {hidden > 0 ? (
        <p className="pointer-events-auto self-end rounded-full border border-border-subtle bg-popover/90 px-2 py-px text-[10px] text-muted-foreground shadow-sm backdrop-blur">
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
        'group pointer-events-auto relative grid grid-cols-[20px_1fr] gap-x-2 overflow-hidden rounded-lg border border-border bg-popover/95 py-2 pl-3 pr-7 text-popover-foreground shadow-[0_16px_40px_-16px_rgba(0,0,0,0.6),0_2px_6px_-2px_rgba(0,0,0,0.3)] backdrop-blur-md outline-none',
        'before:absolute before:inset-y-0 before:left-0 before:w-[3px]',
        style.accent,
        'focus-visible:ring-2 focus-visible:ring-ring/60',
        'motion-safe:animate-in motion-safe:fade-in-0 motion-safe:slide-in-from-bottom-3 motion-safe:duration-200 motion-safe:ease-out',
        leaving &&
          'motion-safe:animate-out motion-safe:fade-out-0 motion-safe:slide-out-to-right-6 motion-safe:duration-150 motion-safe:ease-in'
      )}
    >
      <span
        aria-hidden="true"
        className={cn('mt-px grid size-5 place-items-center rounded-md ring-1 ring-inset', style.chip)}
      >
        <Icon size={12} strokeWidth={2.2} />
      </span>
      <div className="grid min-w-0 gap-0.5">
        <p className="text-[11.5px] font-semibold leading-5 tracking-tight text-foreground">
          {toast.title}
        </p>
        <p className="text-[11px] leading-snug text-ink-secondary">
          <Segments segments={toast.summary} codeClass={style.code} />
        </p>
        {toast.details.length > 0 ? (
          <ul className="mt-1 grid gap-1">
            {toast.details.map((detail, index) => (
              <li
                key={index}
                className="grid min-w-0 gap-0.5 rounded-md border border-border-subtle bg-inset px-2 py-1.5"
              >
                {detail.path ? (
                  <span className="flex min-w-0 items-center gap-1.5 text-[10px] text-muted-foreground">
                    {detail.scope ? (
                      <span className="shrink-0 rounded-sm bg-accent px-1 py-px font-medium uppercase tracking-wide text-[9px] text-ink-icon">
                        {detail.scope}
                      </span>
                    ) : null}
                    <span className="truncate font-mono" title={detail.path}>
                      {detail.displayPath}
                    </span>
                  </span>
                ) : null}
                <span className="text-[10.5px] leading-snug text-ink-secondary">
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
        className="absolute right-1.5 top-1.5 grid size-5 place-items-center rounded text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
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
              'rounded-[5px] border border-border-subtle bg-accent/70 px-1 py-px font-mono text-[0.92em] break-all',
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
