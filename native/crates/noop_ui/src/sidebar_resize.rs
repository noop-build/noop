//! Sidebar widths: `packages/desktop/src/shared/sidebar-resize.ts`, plus the right
//! sidebar's own stored-width and "Wide Canvas view" rules (`RightSidebar.tsx`).

pub const DEFAULT_LEFT_SIDEBAR_WIDTH: f64 = 256.;
pub const MIN_LEFT_SIDEBAR_WIDTH: f64 = 196.;
pub const MAX_LEFT_SIDEBAR_WIDTH: f64 = 480.;
pub const DEFAULT_RIGHT_SIDEBAR_WIDTH: f64 = 340.;
pub const MIN_RIGHT_SIDEBAR_WIDTH: f64 = 260.;
pub const MAX_RIGHT_SIDEBAR_WIDTH: f64 = 920.;
/// `RIGHT_SIDEBAR_WIDE_CANVAS_WIDTH`.
pub const WIDE_CANVAS_WIDTH: f64 = 540.;
/// `isWide`: at least this wide shows "Restore compact sidebar".
pub const WIDE_FROM: f64 = 460.;
/// `RIGHT_SIDEBAR_WIDTH_KEY` / `RIGHT_SIDEBAR_TAB_KEY` (DesktopApp.tsx localStorage).
pub const RIGHT_SIDEBAR_WIDTH_KEY: &str = "noop.desktop.right-sidebar-width.v1";
pub const RIGHT_SIDEBAR_TAB_KEY: &str = "noop.desktop.right-sidebar-tab.v1";
/// `LEFT_SIDEBAR_WIDTH_KEY` (DesktopApp.tsx localStorage).
pub const LEFT_SIDEBAR_WIDTH_KEY: &str = "noop.desktop.left-sidebar-width.v1";
/// `SidebarResizeHandle` arrow-key steps.
pub const KEYBOARD_STEP: f64 = 16.;
pub const KEYBOARD_STEP_LARGE: f64 = 32.;

/// `Math.round` (halves round up).
fn js_round(v: f64) -> f64 {
    (v + 0.5).floor()
}

/// `clampSidebarWidth`.
pub fn clamp_sidebar_width(width: f64, min: f64, max: f64) -> f64 {
    let effective_max = min.max(max);
    if !width.is_finite() {
        return min;
    }
    js_round(effective_max.min(min.max(width)))
}

/// `computeNextSidebarWidth`: `delta_sign` is 1 for the left sidebar, -1 for the right.
pub fn compute_next_sidebar_width(client_x: f64, start_x: f64, start_width: f64, delta_sign: f64, min: f64, max: f64) -> f64 {
    clamp_sidebar_width(start_width + (client_x - start_x) * delta_sign, min, max)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Side {
    Left,
    Right,
}

/// `resolveDynamicSidebarMaxWidth`.
pub fn resolve_dynamic_sidebar_max_width(
    side: Side,
    viewport_width: f64,
    other_width: f64,
    other_open: bool,
    rail_width: f64,
    min_center_width: f64,
) -> f64 {
    let (hard_min, hard_max) = match side {
        Side::Left => (MIN_LEFT_SIDEBAR_WIDTH, MAX_LEFT_SIDEBAR_WIDTH),
        Side::Right => (MIN_RIGHT_SIDEBAR_WIDTH, MAX_RIGHT_SIDEBAR_WIDTH),
    };
    if !viewport_width.is_finite() || viewport_width <= 0. {
        return hard_max;
    }
    let available = viewport_width - rail_width - min_center_width - if other_open { other_width } else { 0. };
    hard_min.max(hard_max.min(available.floor()))
}

/// `resolveRenderedSidebarWidths`: (left, right) shrunk to leave the center its floor.
pub fn resolve_rendered_sidebar_widths(
    left: f64,
    right: f64,
    right_open: bool,
    viewport_width: f64,
    rail_width: f64,
    min_center_width: f64,
) -> (f64, f64) {
    let mut left = clamp_sidebar_width(left, MIN_LEFT_SIDEBAR_WIDTH, MAX_LEFT_SIDEBAR_WIDTH);
    let mut right = clamp_sidebar_width(right, MIN_RIGHT_SIDEBAR_WIDTH, MAX_RIGHT_SIDEBAR_WIDTH);
    if !viewport_width.is_finite() || viewport_width <= 0. {
        return (left, right);
    }
    let budget = viewport_width - rail_width - min_center_width;
    if !right_open {
        left = clamp_sidebar_width(left, MIN_LEFT_SIDEBAR_WIDTH, MIN_LEFT_SIDEBAR_WIDTH.max(budget));
        return (left, right);
    }
    if left + right > budget {
        let overflow = left + right - budget;
        let right_shrink = (right - MIN_RIGHT_SIDEBAR_WIDTH).min(overflow);
        right -= right_shrink;
        let remaining = overflow - right_shrink;
        if remaining > 0. {
            left = MIN_LEFT_SIDEBAR_WIDTH.max(left - remaining);
        }
    }
    (js_round(left), js_round(right))
}

/// `parseStoredSidebarWidth`.
pub fn parse_stored_sidebar_width(raw: Option<&str>, fallback: f64, min: f64, max: f64) -> f64 {
    let Some(raw) = raw.filter(|r| !r.is_empty()) else { return fallback };
    match js_number(raw) {
        Some(parsed) if parsed.is_finite() => clamp_sidebar_width(parsed, min, max),
        _ => fallback,
    }
}

/// `Number(raw)` for the strings a stored width can be (blank is 0).
fn js_number(raw: &str) -> Option<f64> {
    let t = raw.trim();
    if t.is_empty() { Some(0.) } else { t.parse().ok() }
}

/// `loadStoredRightSidebarWidth` (RightSidebar.tsx): a stored width from 260 to 960, else 340.
pub fn load_stored_right_sidebar_width(raw: Option<&str>) -> f64 {
    match raw.map_or(Some(0.), js_number) {
        Some(v) if v.is_finite() && (MIN_RIGHT_SIDEBAR_WIDTH..=960.).contains(&v) => v,
        _ => DEFAULT_RIGHT_SIDEBAR_WIDTH,
    }
}

/// `resolveMinCenterWidth`.
pub fn resolve_min_center_width(viewport_width: f64) -> f64 {
    if viewport_width >= 1181. {
        360.
    } else if viewport_width >= 1021. {
        340.
    } else {
        320.
    }
}

/// `DesktopSidebarLayout`.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct SidebarLayout {
    pub min_center_width: f64,
    pub left_width: f64,
    pub right_width: f64,
    pub left_max_width: f64,
    pub right_max_width: f64,
}

/// `resolveDesktopSidebarLayout`.
pub fn resolve_desktop_sidebar_layout(left: f64, right: f64, right_open: bool, viewport_width: f64) -> SidebarLayout {
    let min_center_width = resolve_min_center_width(viewport_width);
    let (left_width, right_width) = resolve_rendered_sidebar_widths(left, right, right_open, viewport_width, 0., min_center_width);
    SidebarLayout {
        min_center_width,
        left_width,
        right_width,
        left_max_width: resolve_dynamic_sidebar_max_width(Side::Left, viewport_width, right_width, right_open, 0., min_center_width),
        right_max_width: resolve_dynamic_sidebar_max_width(Side::Right, viewport_width, left_width, true, 0., min_center_width),
    }
}

/// `toggleWideWidth`: 340 when wide, else 540, clamped to `max(260, min(920, winW - 580))`.
pub fn toggle_wide_width(width: f64, window_width: f64) -> f64 {
    let target = if width >= WIDE_FROM { DEFAULT_RIGHT_SIDEBAR_WIDTH } else { WIDE_CANVAS_WIDTH };
    let max = MIN_RIGHT_SIDEBAR_WIDTH.max(MAX_RIGHT_SIDEBAR_WIDTH.min(window_width - 580.));
    MIN_RIGHT_SIDEBAR_WIDTH.max(max.min(js_round(target)))
}

#[cfg(test)]
mod tests {
    // Mirrors `packages/desktop/src/shared/sidebar-resize.test.ts` (the left-sidebar cases use
    // the same functions; `desktopSidebarLayoutChanged` is a React re-render guard GPUI does not need).
    use super::*;

    #[test]
    fn next_width_grows_left_sidebar_when_dragging_right_and_clamps() {
        assert_eq!(compute_next_sidebar_width(360., 300., 248., 1., MIN_LEFT_SIDEBAR_WIDTH, MAX_LEFT_SIDEBAR_WIDTH), 308.);
        assert_eq!(compute_next_sidebar_width(50., 300., 248., 1., MIN_LEFT_SIDEBAR_WIDTH, MAX_LEFT_SIDEBAR_WIDTH), MIN_LEFT_SIDEBAR_WIDTH);
    }

    #[test]
    fn next_width_grows_right_sidebar_when_dragging_left_and_clamps() {
        assert_eq!(compute_next_sidebar_width(900., 1000., 332., -1., MIN_RIGHT_SIDEBAR_WIDTH, MAX_RIGHT_SIDEBAR_WIDTH), 432.);
        assert_eq!(compute_next_sidebar_width(1400., 1000., 332., -1., MIN_RIGHT_SIDEBAR_WIDTH, MAX_RIGHT_SIDEBAR_WIDTH), MIN_RIGHT_SIDEBAR_WIDTH);
    }

    #[test]
    fn dynamic_max_reserves_center_and_opposite_sidebar() {
        assert_eq!(resolve_dynamic_sidebar_max_width(Side::Left, 1100., 360., true, 56., 360.), 324.);
        assert_eq!(resolve_dynamic_sidebar_max_width(Side::Left, 1100., 360., false, 56., 360.), MAX_LEFT_SIDEBAR_WIDTH);
    }

    #[test]
    fn rendered_widths_shrink_gracefully_on_narrow_windows() {
        let (left, right) = resolve_rendered_sidebar_widths(420., 500., true, 980., 52., 340.);
        assert_eq!(left + right, 588.);
        assert!(left >= MIN_LEFT_SIDEBAR_WIDTH && right >= MIN_RIGHT_SIDEBAR_WIDTH);
    }

    #[test]
    fn stored_width_falls_back_on_missing_or_invalid_storage() {
        assert_eq!(parse_stored_sidebar_width(None, DEFAULT_LEFT_SIDEBAR_WIDTH, MIN_LEFT_SIDEBAR_WIDTH, MAX_LEFT_SIDEBAR_WIDTH), DEFAULT_LEFT_SIDEBAR_WIDTH);
        assert_eq!(parse_stored_sidebar_width(Some("not-a-number"), DEFAULT_RIGHT_SIDEBAR_WIDTH, MIN_RIGHT_SIDEBAR_WIDTH, MAX_RIGHT_SIDEBAR_WIDTH), DEFAULT_RIGHT_SIDEBAR_WIDTH);
        assert_eq!(parse_stored_sidebar_width(Some("9999"), DEFAULT_RIGHT_SIDEBAR_WIDTH, MIN_RIGHT_SIDEBAR_WIDTH, MAX_RIGHT_SIDEBAR_WIDTH), MAX_RIGHT_SIDEBAR_WIDTH);
        assert_eq!(clamp_sidebar_width(f64::NAN, 196., 480.), 196.);
    }

    #[test]
    fn min_center_width_follows_the_desktop_breakpoints() {
        assert_eq!(resolve_min_center_width(1000.), 320.);
        assert_eq!(resolve_min_center_width(1021.), 340.);
        assert_eq!(resolve_min_center_width(1181.), 360.);
    }

    #[test]
    fn a_narrow_window_clamps_the_right_sidebar() {
        // From the `desktopSidebarLayoutChanged` case: 837 fits at 1700, not at 1300.
        assert_eq!(resolve_desktop_sidebar_layout(256., 837., true, 1700.).right_width, 837.);
        assert!(resolve_desktop_sidebar_layout(256., 837., true, 1300.).right_width < 837.);
    }

    // `RightSidebar.tsx`: `loadStoredRightSidebarWidth` and `toggleWideWidth`.
    #[test]
    fn right_sidebar_stored_and_wide_widths() {
        assert_eq!(load_stored_right_sidebar_width(None), 340.);
        assert_eq!(load_stored_right_sidebar_width(Some("500")), 500.);
        assert_eq!(load_stored_right_sidebar_width(Some("990")), 340.);
        assert_eq!(toggle_wide_width(340., 1400.), 540.);
        assert_eq!(toggle_wide_width(540., 1400.), 340.);
        // A narrow window caps the wide view at winW - 580.
        assert_eq!(toggle_wide_width(340., 1000.), 420.);
    }
}
