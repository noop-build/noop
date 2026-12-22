export const DEFAULT_LEFT_SIDEBAR_WIDTH = 256
export const MIN_LEFT_SIDEBAR_WIDTH = 196
export const MAX_LEFT_SIDEBAR_WIDTH = 480

export const DEFAULT_RIGHT_SIDEBAR_WIDTH = 340
export const MIN_RIGHT_SIDEBAR_WIDTH = 260
export const MAX_RIGHT_SIDEBAR_WIDTH = 920

export const ACTIVITY_RAIL_WIDTH = 0
export const MIN_CENTER_WORKSPACE_WIDTH = 360

export function clampSidebarWidth(
  width: number,
  minWidth: number,
  maxWidth: number
): number {
  const effectiveMax = Math.max(minWidth, maxWidth)
  if (!Number.isFinite(width)) return minWidth
  return Math.round(Math.min(effectiveMax, Math.max(minWidth, width)))
}

export function computeNextSidebarWidth(input: {
  clientX: number
  startX: number
  startWidth: number
  deltaSign: 1 | -1
  minWidth: number
  maxWidth: number
}): number {
  const delta = (input.clientX - input.startX) * input.deltaSign
  return clampSidebarWidth(
    input.startWidth + delta,
    input.minWidth,
    input.maxWidth
  )
}

export function resolveDynamicSidebarMaxWidth(input: {
  side: 'left' | 'right'
  viewportWidth: number
  otherSidebarWidth: number
  otherSidebarOpen: boolean
  railWidth?: number
  minCenterWidth?: number
}): number {
  const railWidth = input.railWidth ?? ACTIVITY_RAIL_WIDTH
  const minCenterWidth = input.minCenterWidth ?? MIN_CENTER_WORKSPACE_WIDTH
  const hardMax =
    input.side === 'left' ? MAX_LEFT_SIDEBAR_WIDTH : MAX_RIGHT_SIDEBAR_WIDTH
  const hardMin =
    input.side === 'left' ? MIN_LEFT_SIDEBAR_WIDTH : MIN_RIGHT_SIDEBAR_WIDTH

  if (!Number.isFinite(input.viewportWidth) || input.viewportWidth <= 0) {
    return hardMax
  }

  const otherReserved = input.otherSidebarOpen ? input.otherSidebarWidth : 0
  const available =
    input.viewportWidth - railWidth - minCenterWidth - otherReserved
  return Math.max(hardMin, Math.min(hardMax, Math.floor(available)))
}

export function resolveRenderedSidebarWidths(input: {
  leftWidth: number
  rightWidth: number
  rightOpen: boolean
  viewportWidth: number
  railWidth?: number
  minCenterWidth?: number
}): { leftWidth: number; rightWidth: number } {
  const railWidth = input.railWidth ?? ACTIVITY_RAIL_WIDTH
  const minCenterWidth = input.minCenterWidth ?? MIN_CENTER_WORKSPACE_WIDTH

  let left = clampSidebarWidth(
    input.leftWidth,
    MIN_LEFT_SIDEBAR_WIDTH,
    MAX_LEFT_SIDEBAR_WIDTH
  )
  let right = clampSidebarWidth(
    input.rightWidth,
    MIN_RIGHT_SIDEBAR_WIDTH,
    MAX_RIGHT_SIDEBAR_WIDTH
  )

  if (!Number.isFinite(input.viewportWidth) || input.viewportWidth <= 0) {
    return { leftWidth: left, rightWidth: right }
  }

  const budget = input.viewportWidth - railWidth - minCenterWidth
  if (!input.rightOpen) {
    left = clampSidebarWidth(
      left,
      MIN_LEFT_SIDEBAR_WIDTH,
      Math.max(MIN_LEFT_SIDEBAR_WIDTH, budget)
    )
    return { leftWidth: left, rightWidth: right }
  }

  if (left + right > budget) {
    const overflow = left + right - budget
    const rightShrink = Math.min(right - MIN_RIGHT_SIDEBAR_WIDTH, overflow)
    right -= rightShrink
    const remainingOverflow = overflow - rightShrink
    if (remainingOverflow > 0) {
      left = Math.max(MIN_LEFT_SIDEBAR_WIDTH, left - remainingOverflow)
    }
  }

  return { leftWidth: Math.round(left), rightWidth: Math.round(right) }
}

export function parseStoredSidebarWidth(
  raw: string | null,
  fallback: number,
  minWidth: number,
  maxWidth: number
): number {
  if (!raw) return fallback
  const parsed = Number(raw)
  if (!Number.isFinite(parsed)) return fallback
  return clampSidebarWidth(parsed, minWidth, maxWidth)
}

/** Center workspace floor for a given viewport, matching the desktop breakpoints. */
export function resolveMinCenterWidth(viewportWidth: number): number {
  return viewportWidth >= 1181 ? 360 : viewportWidth >= 1021 ? 340 : 320
}

export type DesktopSidebarLayout = {
  minCenterWidth: number
  leftWidth: number
  rightWidth: number
  leftMaxWidth: number
  rightMaxWidth: number
}

/** Everything the desktop shell derives from the window width, in one pure step. */
export function resolveDesktopSidebarLayout(input: {
  leftWidth: number
  rightWidth: number
  rightOpen: boolean
  viewportWidth: number
}): DesktopSidebarLayout {
  const minCenterWidth = resolveMinCenterWidth(input.viewportWidth)
  const rendered = resolveRenderedSidebarWidths({
    leftWidth: input.leftWidth,
    rightWidth: input.rightWidth,
    rightOpen: input.rightOpen,
    viewportWidth: input.viewportWidth,
    railWidth: 0,
    minCenterWidth,
  })
  return {
    minCenterWidth,
    leftWidth: rendered.leftWidth,
    rightWidth: rendered.rightWidth,
    leftMaxWidth: resolveDynamicSidebarMaxWidth({
      side: 'left',
      viewportWidth: input.viewportWidth,
      otherSidebarWidth: rendered.rightWidth,
      otherSidebarOpen: input.rightOpen,
      railWidth: 0,
      minCenterWidth,
    }),
    rightMaxWidth: resolveDynamicSidebarMaxWidth({
      side: 'right',
      viewportWidth: input.viewportWidth,
      otherSidebarWidth: rendered.leftWidth,
      otherSidebarOpen: true,
      railWidth: 0,
      minCenterWidth,
    }),
  }
}

/**
 * Whether a window resize changed anything that is actually painted.
 *
 * Only the rendered sidebar widths (and the breakpoint behind them) affect
 * layout. The max widths only feed aria-valuemax and keyboard clamping, and the
 * drag path reads them live through getters, so they are deliberately left out:
 * otherwise every pixel of a window resize would re-render the whole app shell.
 */
export function desktopSidebarLayoutChanged(
  previous: DesktopSidebarLayout,
  next: DesktopSidebarLayout
): boolean {
  return (
    previous.minCenterWidth !== next.minCenterWidth ||
    previous.leftWidth !== next.leftWidth ||
    previous.rightWidth !== next.rightWidth
  )
}
