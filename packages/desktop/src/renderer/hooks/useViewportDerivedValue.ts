import { useEffect, useReducer, useRef } from 'react'
import { createFrameThrottle } from '../../shared/frame-throttle'

type ViewportListener = (viewportWidth: number) => void

const listeners = new Set<ViewportListener>()
let detachWindowListener: (() => void) | null = null

// resize-perf: the single window `resize` listener for the renderer. It is
// rAF-coalesced and fans out to subscribers, which decide whether to re-render.
function subscribeViewportWidth(listener: ViewportListener): () => void {
  listeners.add(listener)
  if (!detachWindowListener) {
    const notify = createFrameThrottle(() => {
      const width = window.innerWidth
      for (const current of listeners) current(width)
    })
    window.addEventListener('resize', notify, { passive: true })
    detachWindowListener = () => {
      window.removeEventListener('resize', notify)
      notify.cancel()
    }
  }
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0 && detachWindowListener) {
      detachWindowListener()
      detachWindowListener = null
    }
  }
}

export type ViewportDerivedValueOptions<T> = {
  /**
   * Applies a changed value straight to the DOM (e.g. CSS custom properties)
   * while the window is being resized, so the frame paints correctly without a
   * React render. When provided, the React re-render is deferred until the
   * resize has settled for `settleMs`.
   */
  applyDuringResize?: (next: T) => void
  settleMs?: number
}

/**
 * Derives a value from the window width without re-rendering on every resize.
 *
 * The value is recomputed during render from the live `window.innerWidth`.
 * Window resizes are handled at most once per frame and only cause work when
 * `hasChanged(previous, next)` says the derived value actually differs:
 * either an immediate re-render, or (with `applyDuringResize`) an imperative
 * DOM update per frame plus a single re-render once the resize settles.
 */
export function useViewportDerivedValue<T>(
  derive: (viewportWidth: number) => T,
  hasChanged: (previous: T, next: T) => boolean,
  options: ViewportDerivedValueOptions<T> = {}
): T {
  const value = derive(window.innerWidth)
  const latestRef = useRef({ derive, hasChanged, options, value })
  const appliedRef = useRef(value)
  const [, forceRender] = useReducer((count: number) => count + 1, 0)

  useEffect(() => {
    latestRef.current = { derive, hasChanged, options, value }
    appliedRef.current = value
  })

  useEffect(() => {
    let settleTimer: ReturnType<typeof setTimeout> | null = null
    const settle = () => {
      settleTimer = null
      const latest = latestRef.current
      if (latest.hasChanged(latest.value, latest.derive(window.innerWidth))) {
        forceRender()
      }
    }
    const unsubscribe = subscribeViewportWidth((viewportWidth) => {
      const latest = latestRef.current
      const next = latest.derive(viewportWidth)
      const apply = latest.options.applyDuringResize
      if (!apply) {
        if (latest.hasChanged(latest.value, next)) forceRender()
        return
      }
      if (latest.hasChanged(appliedRef.current, next)) {
        apply(next)
        appliedRef.current = next
      }
      if (settleTimer !== null) clearTimeout(settleTimer)
      settleTimer = setTimeout(settle, latest.options.settleMs ?? 150)
    })
    return () => {
      unsubscribe()
      if (settleTimer !== null) clearTimeout(settleTimer)
    }
  }, [])

  return value
}
