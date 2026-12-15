import assert from 'node:assert/strict'
import test from 'node:test'
import {
  DEFAULT_LEFT_SIDEBAR_WIDTH,
  DEFAULT_RIGHT_SIDEBAR_WIDTH,
  MAX_LEFT_SIDEBAR_WIDTH,
  MAX_RIGHT_SIDEBAR_WIDTH,
  MIN_LEFT_SIDEBAR_WIDTH,
  MIN_RIGHT_SIDEBAR_WIDTH,
  clampSidebarWidth,
  computeNextSidebarWidth,
  desktopSidebarLayoutChanged,
  resolveDesktopSidebarLayout,
  resolveMinCenterWidth,
  parseStoredSidebarWidth,
  resolveDynamicSidebarMaxWidth,
  resolveRenderedSidebarWidths,
} from './sidebar-resize'

test('computeNextSidebarWidth grows left sidebar when dragging right and clamps bounds', () => {
  assert.equal(
    computeNextSidebarWidth({
      clientX: 360,
      startX: 300,
      startWidth: 248,
      deltaSign: 1,
      minWidth: MIN_LEFT_SIDEBAR_WIDTH,
      maxWidth: MAX_LEFT_SIDEBAR_WIDTH,
    }),
    308
  )

  assert.equal(
    computeNextSidebarWidth({
      clientX: 50,
      startX: 300,
      startWidth: 248,
      deltaSign: 1,
      minWidth: MIN_LEFT_SIDEBAR_WIDTH,
      maxWidth: MAX_LEFT_SIDEBAR_WIDTH,
    }),
    MIN_LEFT_SIDEBAR_WIDTH
  )
})

test('computeNextSidebarWidth grows right sidebar when dragging left and clamps bounds', () => {
  assert.equal(
    computeNextSidebarWidth({
      clientX: 900,
      startX: 1000,
      startWidth: 332,
      deltaSign: -1,
      minWidth: MIN_RIGHT_SIDEBAR_WIDTH,
      maxWidth: MAX_RIGHT_SIDEBAR_WIDTH,
    }),
    432
  )

  assert.equal(
    computeNextSidebarWidth({
      clientX: 1400,
      startX: 1000,
      startWidth: 332,
      deltaSign: -1,
      minWidth: MIN_RIGHT_SIDEBAR_WIDTH,
      maxWidth: MAX_RIGHT_SIDEBAR_WIDTH,
    }),
    MIN_RIGHT_SIDEBAR_WIDTH
  )
})

test('resolveDynamicSidebarMaxWidth reserves center workspace and opposite sidebar', () => {
  const maxLeft = resolveDynamicSidebarMaxWidth({
    side: 'left',
    viewportWidth: 1100,
    otherSidebarWidth: 360,
    otherSidebarOpen: true,
    railWidth: 56,
    minCenterWidth: 360,
  })
  // 1100 - 56 - 360 - 360 = 324
  assert.equal(maxLeft, 324)

  const maxLeftWhenRightClosed = resolveDynamicSidebarMaxWidth({
    side: 'left',
    viewportWidth: 1100,
    otherSidebarWidth: 360,
    otherSidebarOpen: false,
    railWidth: 56,
    minCenterWidth: 360,
  })
  assert.equal(maxLeftWhenRightClosed, MAX_LEFT_SIDEBAR_WIDTH)
})

test('resolveRenderedSidebarWidths shrinks sidebars gracefully on narrow windows', () => {
  const fitted = resolveRenderedSidebarWidths({
    leftWidth: 420,
    rightWidth: 500,
    rightOpen: true,
    viewportWidth: 980,
    railWidth: 52,
    minCenterWidth: 340,
  })
  // Budget = 980 - 52 - 340 = 588
  assert.equal(fitted.leftWidth + fitted.rightWidth, 588)
  assert.ok(fitted.leftWidth >= MIN_LEFT_SIDEBAR_WIDTH)
  assert.ok(fitted.rightWidth >= MIN_RIGHT_SIDEBAR_WIDTH)
})

test('parseStoredSidebarWidth falls back safely on missing or invalid storage', () => {
  assert.equal(
    parseStoredSidebarWidth(
      null,
      DEFAULT_LEFT_SIDEBAR_WIDTH,
      MIN_LEFT_SIDEBAR_WIDTH,
      MAX_LEFT_SIDEBAR_WIDTH
    ),
    DEFAULT_LEFT_SIDEBAR_WIDTH
  )
  assert.equal(
    parseStoredSidebarWidth(
      'not-a-number',
      DEFAULT_RIGHT_SIDEBAR_WIDTH,
      MIN_RIGHT_SIDEBAR_WIDTH,
      MAX_RIGHT_SIDEBAR_WIDTH
    ),
    DEFAULT_RIGHT_SIDEBAR_WIDTH
  )
  assert.equal(
    parseStoredSidebarWidth(
      '9999',
      DEFAULT_RIGHT_SIDEBAR_WIDTH,
      MIN_RIGHT_SIDEBAR_WIDTH,
      MAX_RIGHT_SIDEBAR_WIDTH
    ),
    MAX_RIGHT_SIDEBAR_WIDTH
  )
  assert.equal(clampSidebarWidth(NaN, 196, 480), 196)
})

test('window resizes that do not change the painted layout do not count as layout changes', () => {
  // Resize-perf guard: the app shell re-renders only when this returns true, so
  // a wide window being resized must stay "unchanged" for every pixel.
  let previous = resolveDesktopSidebarLayout({
    leftWidth: DEFAULT_LEFT_SIDEBAR_WIDTH,
    rightWidth: DEFAULT_RIGHT_SIDEBAR_WIDTH,
    rightOpen: true,
    viewportWidth: 1200,
  })
  for (let viewportWidth = 1201; viewportWidth <= 2400; viewportWidth += 1) {
    const next = resolveDesktopSidebarLayout({
      leftWidth: DEFAULT_LEFT_SIDEBAR_WIDTH,
      rightWidth: DEFAULT_RIGHT_SIDEBAR_WIDTH,
      rightOpen: true,
      viewportWidth,
    })
    assert.equal(
      desktopSidebarLayoutChanged(previous, next),
      false,
      `layout changed at ${viewportWidth}px`
    )
    previous = next
  }
})

test('desktopSidebarLayoutChanged ignores max widths but reports clamped sidebar widths', () => {
  const wide = resolveDesktopSidebarLayout({
    leftWidth: 256,
    rightWidth: 837,
    rightOpen: true,
    viewportWidth: 1700,
  })
  const narrower = resolveDesktopSidebarLayout({
    leftWidth: 256,
    rightWidth: 837,
    rightOpen: true,
    viewportWidth: 1300,
  })
  assert.equal(wide.rightWidth, 837)
  assert.ok(narrower.rightWidth < 837, 'right sidebar is clamped in a narrow window')
  assert.equal(desktopSidebarLayoutChanged(wide, narrower), true)
  assert.equal(
    desktopSidebarLayoutChanged(wide, { ...wide, leftMaxWidth: 1, rightMaxWidth: 1 }),
    false
  )
})

test('resolveMinCenterWidth follows the desktop breakpoints', () => {
  assert.equal(resolveMinCenterWidth(1000), 320)
  assert.equal(resolveMinCenterWidth(1021), 340)
  assert.equal(resolveMinCenterWidth(1181), 360)
})
