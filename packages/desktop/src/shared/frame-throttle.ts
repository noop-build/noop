export type FrameScheduler = {
  request: (callback: () => void) => number
  cancel: (handle: number) => void
}

export type FrameThrottled<Args extends unknown[]> = ((...args: Args) => void) & {
  /** Drops a pending frame without running it. */
  cancel: () => void
}

/**
 * Coalesces bursts of high-frequency events (window `resize`, pointer moves,
 * ResizeObserver callbacks) into at most one call per animation frame, using
 * the latest arguments. Resize-sensitive code must route its work through
 * this instead of doing layout reads or React state updates per event.
 */
export function createFrameThrottle<Args extends unknown[]>(
  fn: (...args: Args) => void,
  scheduler: FrameScheduler = browserFrameScheduler()
): FrameThrottled<Args> {
  let handle: number | null = null
  let latestArgs: Args | null = null

  const throttled = ((...args: Args) => {
    latestArgs = args
    if (handle !== null) return
    handle = scheduler.request(() => {
      handle = null
      const callArgs = latestArgs as Args
      latestArgs = null
      fn(...callArgs)
    })
  }) as FrameThrottled<Args>

  throttled.cancel = () => {
    if (handle !== null) scheduler.cancel(handle)
    handle = null
    latestArgs = null
  }

  return throttled
}

function browserFrameScheduler(): FrameScheduler {
  return {
    request: (callback) => globalThis.requestAnimationFrame(() => callback()),
    cancel: (handle) => globalThis.cancelAnimationFrame(handle),
  }
}
