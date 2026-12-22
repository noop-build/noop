import { useLayoutEffect, useRef, type ReactNode } from 'react'
import { cn } from '@/lib/utils'

const FOCUSABLE =
  'input:not([disabled]), textarea:not([disabled]), select:not([disabled]), button:not([disabled]), [tabindex]:not([tabindex="-1"])'

/**
 * Non-modal native `<dialog>` for panels that float over one pane while the
 * rest of the window stays usable (dialog guide, Rule 2). `show()` keeps it in
 * normal positioning (not the top layer), and `closedby="closerequest"` makes
 * Esc close it without a hand-written key handler. Electron's Chromium supports
 * `closedby`, so no fallback is needed here.
 */
export function PaneDialog({
  label,
  onClose,
  className,
  children,
}: {
  label: string
  onClose: () => void
  className?: string
  children: ReactNode
}) {
  const ref = useRef<HTMLDialogElement | null>(null)
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose

  // Layout effect: show() before the first paint, so the panel never flashes
  // hidden (an unopened <dialog> is display: none).
  useLayoutEffect(() => {
    const dialog = ref.current
    if (!dialog) return
    const opener =
      document.activeElement instanceof HTMLElement ? document.activeElement : null
    const handleClose = () => onCloseRef.current()
    dialog.addEventListener('close', handleClose)
    if (!dialog.open) dialog.show()
    // React's autoFocus runs while the dialog is still closed, so move focus in
    // once it is shown.
    if (!dialog.contains(document.activeElement)) {
      dialog.querySelector<HTMLElement>(FOCUSABLE)?.focus()
    }
    return () => {
      dialog.removeEventListener('close', handleClose)
      // Closing by unmount (Cancel, Save) skips the native focus return, so put
      // focus back on the opener unless something else has already taken it.
      const active = document.activeElement
      const focusLost = !active || active === document.body || dialog.contains(active)
      if (focusLost && opener?.isConnected) opener.focus({ preventScroll: true })
    }
  }, [])

  return (
    <dialog
      ref={ref}
      aria-label={label}
      {...({ closedby: 'closerequest' } as Record<string, string>)}
      className={cn(
        'm-0 h-auto max-h-none w-auto max-w-none border-0 bg-transparent p-0 text-inherit',
        className
      )}
    >
      {children}
    </dialog>
  )
}
