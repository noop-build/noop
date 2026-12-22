//! The classic UI's scrollbars. `tailwind.css` sets `scrollbar-color: var(--line) transparent` on
//! `body`, which makes Chromium on macOS draw its legacy (non-overlay) scrollbar everywhere:
//! a 15 DIP track (`legacy_regular_values` in Blink's `scrollbar_theme_mac.cc`) that takes layout
//! space from an `overflow: auto` box only while its content overflows, a transparent track, and
//! a thumb painted by `NativeThemeMac::PaintMacScrollbarThumb`: the thumb part inset by 3 DIP
//! (plus the 1 DIP track border on the inner edge), corner radius half its girth, in the page's
//! colour; hovered or pressed, `NativeThemeBase` blends that colour for contrast. The track is in
//! DIPs, so it is not scaled by the window zoom (13.7 CSS px at Desktop's 1.095 zoom).

use std::{cell::RefCell, rc::Rc};

use gpui::{
    AbsoluteLength, AnyElement, App, Axis, Bounds, CursorStyle, DefiniteLength, DispatchPhase, Div, Edges, Element,
    ElementId, GlobalElementId, Hitbox, HitboxBehavior, InspectorElementId, IntoElement, LayoutId, List, ListState,
    MouseButton, MouseDownEvent, MouseMoveEvent, MouseUpEvent, Overflow, Pixels, Point, ScrollHandle, Stateful,
    StatefulInteractiveElement as _, Styled, Window, fill, point, px, size,
};

use crate::theme::{self, hex};

/// `track_box_width` of Blink's legacy regular scrollbar.
pub const TRACK: f32 = 15.;
/// `knob_min_length`.
const MIN_THUMB: f32 = 20.;
/// `knob_end_inset`: a track shorter than the minimum thumb plus both end insets has no thumb.
const END_INSET: f32 = 2.;
/// Non-overlay thumb inset and the track border added on the inner edge.
const INSET: f32 = 3.;
const BORDER: f32 = 1.;
/// `GetThumbMinSize` length: the painted thumb keeps at least this much of its part.
const MIN_PAINTED: f32 = 18.;
/// `ScrollableArea::PageStep`: a click on the track pages by this fraction of the viewport.
const PAGE: f32 = 0.875;

/// When the vertical gutter is reserved.
#[derive(Clone, Copy, PartialEq)]
enum Gutter {
    /// `overflow: auto`: only while the content overflows.
    Auto,
    /// `scrollbar-gutter: stable`: always.
    Stable,
    /// The content keeps the full width and the scrollbar covers it (the transcript's `w-[100cqw]`).
    Overlay,
}

enum Child {
    Div(Stateful<Div>, Option<ScrollHandle>),
    List(List, ListState, Option<Rc<Vec<Pixels>>>),
}

/// A list's scroll position over row heights: measured where the list has measured them (rows
/// from its scroll top on), else the caller's estimate.
struct RowHeights {
    heights: Vec<Pixels>,
    top: usize,
    offset_in_top: Pixels,
}

impl RowHeights {
    fn new(state: &ListState, estimates: &[Pixels]) -> Self {
        let scroll_top = state.logical_scroll_top();
        let heights = estimates
            .iter()
            .enumerate()
            .map(|(ix, est)| if ix >= scroll_top.item_ix { state.bounds_for_item(ix).map_or(*est, |b| b.size.height) } else { *est })
            .collect();
        Self { heights, top: scroll_top.item_ix, offset_in_top: scroll_top.offset_in_item }
    }

    fn total(&self) -> Pixels {
        self.heights.iter().fold(px(0.), |a, h| a + *h)
    }

    fn offset(&self) -> Pixels {
        self.heights[..self.top.min(self.heights.len())].iter().fold(px(0.), |a, h| a + *h) + self.offset_in_top
    }

    fn list_offset(&self, y: Pixels) -> gpui::ListOffset {
        let mut start = px(0.);
        for (ix, h) in self.heights.iter().enumerate() {
            if y < start + *h {
                return gpui::ListOffset { item_ix: ix, offset_in_item: y - start };
            }
            start += *h;
        }
        gpui::ListOffset { item_ix: self.heights.len(), offset_in_item: px(0.) }
    }
}

#[derive(Clone)]
enum Source {
    Div(ScrollHandle),
    List(ListState, Option<Rc<Vec<Pixels>>>),
}

impl Source {
    fn max(&self) -> Point<Pixels> {
        match self {
            Source::Div(h) => h.max_offset(),
            Source::List(s, None) => s.max_offset_for_scrollbar(),
            Source::List(s, Some(est)) => point(px(0.), (RowHeights::new(s, est).total() - s.viewport_bounds().size.height).max(px(0.))),
        }
    }

    fn offset(&self) -> Point<Pixels> {
        match self {
            Source::Div(h) => -h.offset(),
            Source::List(s, None) => -s.scroll_px_offset_for_scrollbar(),
            Source::List(s, Some(est)) => point(px(0.), RowHeights::new(s, est).offset()),
        }
    }

    fn set(&self, axis: Axis, value: Pixels) {
        let mut offset = self.offset();
        match axis {
            Axis::Vertical => offset.y = value,
            Axis::Horizontal => offset.x = value,
        }
        match self {
            Source::Div(h) => h.set_offset(-offset),
            Source::List(s, None) => s.set_offset_from_scrollbar(-offset),
            Source::List(s, Some(est)) => s.scroll_to(RowHeights::new(s, est).list_offset(offset.y)),
        }
    }
}

#[derive(Default)]
struct State {
    handle: ScrollHandle,
    /// The overflow the gutters of the last layout were chosen for.
    reserved: Point<bool>,
    drag: Option<(Axis, Pixels)>,
}

/// A scroll container with the classic UI's scrollbars; lays out as its child.
pub struct ScrollArea {
    id: ElementId,
    child: Option<Child>,
    gutter: Gutter,
}

pub trait Scrollbars {
    /// Draws the scrollbars of this `overflow_*_scroll` div.
    fn scrollbars(self) -> ScrollArea;
    /// As `scrollbars`, for a div that keeps its own scroll handle.
    fn scrollbars_tracked(self, handle: &ScrollHandle) -> ScrollArea;
}

impl Scrollbars for Stateful<Div> {
    fn scrollbars(self) -> ScrollArea {
        ScrollArea::new(Child::Div(self, None))
    }

    fn scrollbars_tracked(self, handle: &ScrollHandle) -> ScrollArea {
        ScrollArea::new(Child::Div(self, Some(handle.clone())))
    }
}

/// The vertical scrollbar of a `list`.
pub fn list_scrollbar(id: impl Into<ElementId>, list: List, state: &ListState) -> ScrollArea {
    ScrollArea { id: id.into(), child: Some(Child::List(list, state.clone(), None)), gutter: Gutter::Auto }
}

/// `list_scrollbar` for a virtual list whose rows differ a lot in height: GPUI counts only the
/// rows it has measured, so the thumb takes `estimates` (one per row) for the others.
pub fn estimated_list_scrollbar(id: impl Into<ElementId>, list: List, state: &ListState, estimates: Rc<Vec<Pixels>>) -> ScrollArea {
    ScrollArea { id: id.into(), child: Some(Child::List(list, state.clone(), Some(estimates))), gutter: Gutter::Auto }
}

impl ScrollArea {
    fn new(child: Child) -> Self {
        let Child::Div(div, _) = &child else { unreachable!() };
        let id = Element::id(div).expect("a scroll div has an id");
        Self { id, child: Some(child), gutter: Gutter::Auto }
    }

    /// `scrollbar-gutter: stable`.
    pub fn stable_gutter(mut self) -> Self {
        self.gutter = Gutter::Stable;
        self
    }

    /// Content as wide as the box, scrollbar included.
    pub fn overlay(mut self) -> Self {
        self.gutter = Gutter::Overlay;
        self
    }
}

fn length(l: Option<DefiniteLength>, rem: Pixels) -> Pixels {
    l.map_or(px(0.), |l| l.to_pixels(AbsoluteLength::Pixels(px(0.)), rem))
}

pub struct Layout {
    child: AnyElement,
    source: Source,
    /// Which axes scroll.
    axes: Point<bool>,
    border: Edges<Pixels>,
}

pub struct Bar {
    axis: Axis,
    hitbox: Hitbox,
    track: Bounds<Pixels>,
    /// The thumb part (hit area) along the track, and the painted thumb.
    part: Option<(Pixels, Pixels, Bounds<Pixels>)>,
    viewport: Pixels,
    max: Pixels,
    offset: Pixels,
}

impl Element for ScrollArea {
    type RequestLayoutState = Layout;
    type PrepaintState = Vec<Bar>;

    fn id(&self) -> Option<ElementId> {
        Some(self.id.clone())
    }

    fn source_location(&self) -> Option<&'static std::panic::Location<'static>> {
        None
    }

    fn request_layout(
        &mut self,
        id: Option<&GlobalElementId>,
        _: Option<&InspectorElementId>,
        window: &mut Window,
        cx: &mut App,
    ) -> (LayoutId, Layout) {
        let state = window.with_element_state(id.unwrap(), |s: Option<Rc<RefCell<State>>>, _| {
            let s = s.unwrap_or_default();
            (s.clone(), s)
        });
        let rem = window.rem_size();
        let track = px(TRACK);
        let (child, source, axes, border) = match self.child.take().unwrap() {
            Child::Div(mut div, handle) => {
                let source = Source::Div(handle.unwrap_or_else(|| state.borrow().handle.clone()));
                let over = source.max().map(|v| v > px(0.));
                state.borrow_mut().reserved = over;
                let style = div.style();
                let axes = point(style.overflow.x == Some(Overflow::Scroll), style.overflow.y == Some(Overflow::Scroll));
                let gutter_y = axes.y && match self.gutter {
                    Gutter::Auto => over.y,
                    Gutter::Stable => true,
                    Gutter::Overlay => false,
                };
                let gutter_x = axes.x && self.gutter != Gutter::Overlay && over.x;
                if axes.x && axes.y {
                    // Taffy's `scrollbar_width` reserves both axes of an `overflow: scroll` box,
                    // and GPUI leaves a horizontal gutter out of the vertical scroll range;
                    // padding is counted by both.
                    if gutter_y {
                        style.padding.right = Some((length(style.padding.right, rem) + track).into());
                    }
                    if gutter_x {
                        style.padding.bottom = Some((length(style.padding.bottom, rem) + track).into());
                    }
                } else if gutter_x || gutter_y {
                    style.scrollbar_width = Some(track.into());
                }
                let b = style.border_widths.clone();
                let border = Edges {
                    top: b.top.map_or(px(0.), |l| l.to_pixels(rem)),
                    right: b.right.map_or(px(0.), |l| l.to_pixels(rem)),
                    bottom: b.bottom.map_or(px(0.), |l| l.to_pixels(rem)),
                    left: b.left.map_or(px(0.), |l| l.to_pixels(rem)),
                };
                let Source::Div(handle) = &source else { unreachable!() };
                (div.track_scroll(handle).into_any_element(), source, axes, border)
            }
            Child::List(mut list, list_state, estimates) => {
                let source = Source::List(list_state, estimates);
                let over = source.max().map(|v| v > px(0.));
                state.borrow_mut().reserved = over;
                if over.y && self.gutter != Gutter::Overlay {
                    let style = list.style();
                    style.padding.right = Some((length(style.padding.right, rem) + track).into());
                }
                (list.into_any_element(), source, point(false, true), Edges::default())
            }
        };
        let mut child = child;
        let layout_id = child.request_layout(window, cx);
        (layout_id, Layout { child, source, axes, border })
    }

    fn prepaint(
        &mut self,
        id: Option<&GlobalElementId>,
        _: Option<&InspectorElementId>,
        bounds: Bounds<Pixels>,
        layout: &mut Layout,
        window: &mut Window,
        cx: &mut App,
    ) -> Vec<Bar> {
        layout.child.prepaint(window, cx);
        let state = window.with_element_state(id.unwrap(), |s: Option<Rc<RefCell<State>>>, _| {
            let s = s.unwrap_or_default();
            (s.clone(), s)
        });
        let max = layout.source.max();
        let over = point(layout.axes.x && max.x > px(0.), layout.axes.y && max.y > px(0.));
        // The gutters were chosen from the last layout's overflow; lay out again with this one.
        let reserved = state.borrow().reserved;
        if self.gutter != Gutter::Overlay && point(layout.axes.x && reserved.x, layout.axes.y && reserved.y) != over {
            window.request_animation_frame();
        }
        let b = &layout.border;
        let inner = Bounds::from_corners(
            point(bounds.left() + b.left, bounds.top() + b.top),
            point(bounds.right() - b.right, bounds.bottom() - b.bottom),
        );
        let track = px(TRACK);
        let offset = layout.source.offset();
        let mut bars = Vec::new();
        for axis in [Axis::Vertical, Axis::Horizontal] {
            let vertical = axis == Axis::Vertical;
            if !(if vertical { over.y } else { over.x }) {
                continue;
            }
            let other = if vertical { over.x } else { over.y };
            let corner = if other { track } else { px(0.) };
            let track_bounds = if vertical {
                Bounds::new(point(inner.right() - track, inner.top()), size(track, inner.size.height - corner))
            } else {
                Bounds::new(point(inner.left(), inner.bottom() - track), size(inner.size.width - corner, track))
            };
            let (len, viewport, max, offset) = if vertical {
                (track_bounds.size.height, inner.size.height - corner, max.y, offset.y)
            } else {
                (track_bounds.size.width, inner.size.width - corner, max.x, offset.x)
            };
            let part = (len >= px(MIN_THUMB + 2. * END_INSET)).then(|| {
                let thumb = (len * (viewport / (viewport + max))).round().max(px(MIN_THUMB)).min(len);
                let start = ((len - thumb) * (offset / max).clamp(0., 1.)).round();
                let (mut lead, mut trail) = (px(INSET), px(INSET));
                // `ConstrainInsets`: a short thumb gives up its end insets, the trailing one first.
                let room = (thumb - px(MIN_PAINTED)).max(px(0.));
                if lead + trail > room {
                    trail = (trail * (room / (lead + trail))).floor();
                    lead = room - trail;
                }
                let girth = (px(INSET + BORDER), px(INSET));
                let painted = if vertical {
                    let top = track_bounds.top() + start;
                    Bounds::from_corners(
                        point(track_bounds.left() + girth.0, top + lead),
                        point(track_bounds.right() - girth.1, top + thumb - trail),
                    )
                } else {
                    let left = track_bounds.left() + start;
                    Bounds::from_corners(
                        point(left + lead, track_bounds.top() + girth.0),
                        point(left + thumb - trail, track_bounds.bottom() - girth.1),
                    )
                };
                (start, thumb, painted)
            });
            let hitbox = window.insert_hitbox(track_bounds, HitboxBehavior::BlockMouseExceptScroll);
            bars.push(Bar { axis, hitbox, track: track_bounds, part, viewport, max, offset });
        }
        bars
    }

    fn paint(
        &mut self,
        id: Option<&GlobalElementId>,
        _: Option<&InspectorElementId>,
        _: Bounds<Pixels>,
        layout: &mut Layout,
        bars: &mut Vec<Bar>,
        window: &mut Window,
        cx: &mut App,
    ) {
        layout.child.paint(window, cx);
        let state = window.with_element_state(id.unwrap(), |s: Option<Rc<RefCell<State>>>, _| {
            let s = s.unwrap_or_default();
            (s.clone(), s)
        });
        let line = theme::active(cx).line;
        let view = window.current_view();
        let mouse = window.mouse_position();
        for bar in bars.drain(..) {
            window.set_cursor_style(CursorStyle::Arrow, &bar.hitbox);
            let Bar { axis, hitbox, track, part, viewport, max, offset } = bar;
            let along = move |p: Point<Pixels>| if axis == Axis::Vertical { p.y - track.top() } else { p.x - track.left() };
            let in_thumb = move |p: Point<Pixels>| part.is_some_and(|(start, len, _)| (start..start + len).contains(&along(p)));
            let dragging = state.borrow().drag.is_some_and(|(a, _)| a == axis);
            let hot = dragging || (state.borrow().drag.is_none() && hitbox.is_hovered(window) && in_thumb(mouse));
            if let Some((_, _, painted)) = part {
                let color = if hot { thumb_hot(line) } else { line };
                let radius = painted.size.width.min(painted.size.height) / 2.;
                window.paint_quad(fill(painted, hex(color)).corner_radii(radius));
            }
            let source = layout.source.clone();
            window.on_mouse_event({
                let (state, source, hitbox) = (state.clone(), source.clone(), hitbox.clone());
                move |e: &MouseDownEvent, phase, window, cx| {
                    if phase != DispatchPhase::Bubble || e.button != MouseButton::Left || !hitbox.is_hovered(window) {
                        return;
                    }
                    cx.stop_propagation();
                    let Some((start, _, _)) = part else { return };
                    if in_thumb(e.position) {
                        state.borrow_mut().drag = Some((axis, along(e.position) - start));
                        if let Source::List(s, _) = &source {
                            s.scrollbar_drag_started();
                        }
                    } else {
                        let step = viewport * PAGE;
                        let to = if along(e.position) < start { offset - step } else { offset + step };
                        source.set(axis, to.clamp(px(0.), max));
                    }
                    cx.notify(view);
                }
            });
            window.on_mouse_event({
                let (state, source, hitbox) = (state.clone(), source.clone(), hitbox.clone());
                move |e: &MouseMoveEvent, _, window, cx| {
                    let drag = state.borrow().drag;
                    match (drag, part) {
                        (Some((a, grab)), Some((_, len, _))) if a == axis => {
                            let travel = if axis == Axis::Vertical { track.size.height } else { track.size.width } - len;
                            let ratio = if travel > px(0.) { ((along(e.position) - grab) / travel).clamp(0., 1.) } else { 0. };
                            source.set(axis, max * ratio);
                            cx.notify(view);
                        }
                        (None, _) if (hitbox.is_hovered(window) && in_thumb(e.position)) != hot => cx.notify(view),
                        _ => {}
                    }
                }
            });
            window.on_mouse_event({
                let state = state.clone();
                move |e: &MouseUpEvent, _, _, cx| {
                    if e.button != MouseButton::Left || !state.borrow().drag.is_some_and(|(a, _)| a == axis) {
                        return;
                    }
                    state.borrow_mut().drag = None;
                    if let Source::List(s, _) = &source {
                        s.scrollbar_drag_ended();
                    }
                    cx.notify(view);
                }
            });
        }
    }
}

/// The thumb colour hovered or pressed: `GetContrastingColorForScrollbarPart` in Chromium's
/// `native_theme_base.cc`, against the thumb itself at 2.15 and then against the transparent
/// track's RGB (black) at `kMinimumVisibleContrastRatio`.
pub fn thumb_hot(color: u32) -> u32 {
    let first = blend_for_min_contrast(color, color, 2.15);
    blend_for_min_contrast(first, 0x000000, 3.0)
}

fn luminance(c: u32) -> f32 {
    let channel = |shift: u32| {
        let v = ((c >> shift) & 0xff) as f32 / 255.;
        if v <= 0.04045 { v / 12.92 } else { ((v + 0.055) / 1.055).powf(2.4) }
    };
    0.2126 * channel(16) + 0.7152 * channel(8) + 0.0722 * channel(0)
}

fn contrast(a: f32, b: f32) -> f32 {
    let (hi, lo) = if a > b { (a, b) } else { (b, a) };
    (hi + 0.05) / (lo + 0.05)
}

/// `color_utils::BlendForMinContrast` for opaque colours: the least alpha of the colour with the
/// most contrast (white, or `kGoogleGrey900`) over `fg` that reaches `ratio` against `bg`.
fn blend_for_min_contrast(fg: u32, bg: u32, ratio: f32) -> u32 {
    let bg_lum = luminance(bg);
    if contrast(luminance(fg), bg_lum) >= ratio {
        return fg;
    }
    let target = if bg_lum < 0.211_692_03 { 0xffffff } else { 0x202124 };
    let blend = |alpha: u32| {
        let a = alpha as f32 / 255.;
        [16, 8, 0].iter().fold(0u32, |out, &shift| {
            let (t, f) = (((target >> shift) & 0xff) as f32, ((fg >> shift) & 0xff) as f32);
            out | (((t * a + f * (1. - a)).round() as u32) << shift)
        })
    };
    let (mut low, mut high, mut best) = (0u32, 256u32, target);
    while low < high {
        let alpha = (low + high) / 2;
        let color = blend(alpha);
        if contrast(luminance(color), bg_lum) >= ratio {
            best = color;
            high = alpha;
        } else {
            low = alpha + 1;
        }
    }
    best
}

/// Chromium's scrollbar for the gpui-base scrollbars inside gpui-component widgets (textareas);
/// those overlay their content, so only the drawing matches.
pub fn base_theme(line: u32) -> gpui_base::ScrollbarTheme {
    let (thumb, hot, clear) = (hex(line), hex(thumb_hot(line)), gpui::transparent_black());
    gpui_base::ScrollbarTheme::new().with_mode(gpui_base::ScrollbarMode::Always).with_styles(
        gpui_base::ScrollbarStyles::default()
            .track(|s| s.bg(clear).border_color(clear).width(px(TRACK)))
            .track_hover(|s| s.bg(clear).border_color(clear))
            .track_active(|s| s.bg(clear).border_color(clear))
            .thumb(|s| s.bg(thumb).width(px(TRACK - 2. * INSET - BORDER)).inset(px(INSET)).radius(px(4.)).min_length(px(MIN_THUMB)))
            .thumb_hover(|s| s.bg(hot).width(px(TRACK - 2. * INSET - BORDER)).inset(px(INSET)).radius(px(4.)))
            .thumb_active(|s| s.bg(hot).width(px(TRACK - 2. * INSET - BORDER)).inset(px(INSET)).radius(px(4.))),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hot_thumb_reaches_chromium_contrast() {
        for line in [0xe9e9e9, 0x3f3f3f, 0x47484d, 0xddd8ce] {
            let hot = thumb_hot(line);
            assert!(contrast(luminance(hot), luminance(line)) >= 2.15, "{line:06x} -> {hot:06x}");
        }
        // Light `--line` darkens toward grey 900, dark lightens toward white.
        assert!(luminance(thumb_hot(0xe9e9e9)) < luminance(0xe9e9e9));
        assert!(luminance(thumb_hot(0x3f3f3f)) > luminance(0x3f3f3f));
    }
}
