//! The product tour (`ProductTour.tsx`): a spotlight and a card over the real UI. Like the TS
//! tour it never switches pages or scrolls for the user: off its place a step points at the
//! sidebar entry to click, and an anchor out of view asks the user to scroll. It shows after
//! onboarding until main records it completed (`desktop:complete-tour`), and from Help →
//! "Product Tour"; both need the desktop bridge.
//!
//! Anchors (`data-tour` in TS) record their bounds and their visible area (the clip of the
//! scroll containers around them, `scrollParent`) while they prepaint (`tour_probe`); the card is
//! laid out from the bounds of the frame before, and the overlay asks for one more frame whenever
//! they moved.

use crate::theme::TextSize as _;
use crate::theme::zpx;
use std::{cell::RefCell, collections::HashMap, rc::Rc, time::Duration};

use gpui::{
    Animation, AnimationExt as _, AnyElement, Bounds, Context, FocusHandle, InteractiveElement as _, IntoElement,
    ParentElement as _, Pixels, StatefulInteractiveElement as _, Styled as _, Window, canvas, div, prelude::FluentBuilder as _,
    relative,
};
use web_time::Instant;

use crate::{
    NoopApp,
    assets::icon,
    controls::Button,
    sidebar_view::Page,
    theme::{self, hex},
};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Place {
    Agent,
    Canvas,
    Bots,
    Settings,
}

pub struct Step {
    pub place: Place,
    pub target: &'static str,
    pub title: &'static str,
    pub body: &'static str,
}

/// `PRODUCT_TOUR_STEPS`.
pub const STEPS: [Step; 5] = [
    Step {
        place: Place::Agent,
        target: "composer",
        title: "Chat with any agent",
        body: "Type a task here to hand it to a coding agent. Below the box, pick the model and how much the agent may do without asking. Type / for commands.",
    },
    Step {
        place: Place::Canvas,
        target: "canvas",
        title: "See all your agents at once",
        body: "Canvas maps every bot and chat as a tree and shows which agents are running right now. Click a node to open its chat.",
    },
    Step {
        place: Place::Bots,
        target: "new-bot",
        title: "Create a bot",
        body: "A bot is a teammate with its own charter, memory, and default agent. After the tour, start one with New bot.",
    },
    Step {
        place: Place::Bots,
        target: "bot-teams",
        title: "Work as a team",
        body: "In any bot chat, ask the bot to bring in teammates. It recruits other bots into a group, and their replies show up in the same chat.",
    },
    Step {
        place: Place::Settings,
        target: "harnesses",
        title: "Manage your agents",
        body: "Bots run on the coding agents installed on your machine. Turn agents on or off here, and scan for newly installed CLIs.",
    },
];

/// `PLACE_ENTRIES`: (anchor, label, hint). The chat view has no entry: the tour opens it when it
/// starts, and Canvas steps keep it open.
pub fn place_entry(place: Place) -> Option<(&'static str, &'static str, &'static str)> {
    match place {
        Place::Agent => None,
        Place::Canvas => Some(("nav-canvas", "Canvas", "Click Canvas in the sidebar to continue.")),
        Place::Bots => Some(("nav-bots", "Bots", "Click Bots in the sidebar to continue.")),
        Place::Settings => Some(("nav-settings", "Settings", "Click the gear button at the bottom of the sidebar to continue.")),
    }
}

/// An anchor as painted: its bounds and the visible area its scroll containers leave it.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Anchor {
    pub bounds: Bounds<Pixels>,
    pub clip: Bounds<Pixels>,
}

const PAD: f32 = 6.;
const GAP: f32 = 12.;
const CARD_WIDTH: f32 = 300.;
const CARD_HEIGHT_ESTIMATE: f32 = 180.;
const EDGE: f32 = 16.;
/// `rounded-lg`.
const SPOT_RADIUS: f32 = 10.;
/// `transition-all duration-200` (Tailwind's `cubic-bezier(0.4, 0, 0.2, 1)`).
const SPOT_TRANSITION_MS: f32 = 200.;
/// The nudge: `scale(1) → scale(1.06) → scale(1)`, 360 ms, twice, `ease-in-out`.
const NUDGE_MS: f32 = 360.;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Rect {
    pub top: f32,
    pub left: f32,
    pub width: f32,
    pub height: f32,
}

impl Rect {
    /// In CSS px (the tour's geometry is TS's; it draws back through `zpx`).
    fn of(b: Bounds<Pixels>) -> Self {
        let z = crate::theme::ZOOM;
        Rect { top: f32::from(b.origin.y) / z, left: f32::from(b.origin.x) / z, width: f32::from(b.size.width) / z, height: f32::from(b.size.height) / z }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Direction {
    Up,
    Down,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum View {
    Navigate(Option<Rect>),
    Show(Option<Rect>),
    Scroll(Rect, Direction),
}

impl View {
    fn rect(&self) -> Option<Rect> {
        match *self {
            View::Navigate(r) | View::Show(r) => r,
            View::Scroll(r, _) => Some(r),
        }
    }
}

/// `scrollDirection`: `None` when the anchor's top is visible and at least 80% of it (of the
/// container, for a taller anchor) is on screen.
pub fn scroll_direction(anchor: Rect, frame: Rect) -> Option<Direction> {
    if anchor.top < frame.top - 1. {
        return Some(Direction::Up);
    }
    let visible = (anchor.top + anchor.height).min(frame.top + frame.height) - anchor.top;
    if visible >= anchor.height.min(frame.height) * 0.8 { None } else { Some(Direction::Down) }
}

/// The step's view from the anchors painted last frame (the layout effect's `find`). The frame
/// an anchor scrolls in is the area its containers leave visible.
pub fn compute_view(step: &Step, at_place: bool, anchors: &HashMap<&'static str, Anchor>) -> View {
    if !at_place {
        return View::Navigate(place_entry(step.place).and_then(|(target, _, _)| anchors.get(target)).map(|a| Rect::of(a.bounds)));
    }
    let Some(found) = anchors.get(step.target) else { return View::Show(None) };
    let (anchor, frame) = (Rect::of(found.bounds), Rect::of(found.clip));
    match scroll_direction(anchor, frame) {
        None => View::Show(Some(anchor)),
        Some(direction) => View::Scroll(frame, direction),
    }
}

/// `clampToViewport`.
pub fn clamp_to_viewport(rect: Rect, vw: f32, vh: f32) -> Rect {
    let top = (rect.top - PAD).max(EDGE / 2.);
    let left = (rect.left - PAD).max(EDGE / 2.);
    let bottom = (rect.top + rect.height + PAD).min(vh - EDGE / 2.);
    let right = (rect.left + rect.width + PAD).min(vw - EDGE / 2.);
    Rect { top, left, width: (right - left).max(0.), height: (bottom - top).max(0.) }
}

/// `scrollCardPosition`: (top, left).
pub fn scroll_card_position(spot: Rect, direction: Direction, vw: f32) -> (f32, f32) {
    let top = match direction {
        Direction::Up => spot.top + EDGE,
        Direction::Down => (spot.top + spot.height - CARD_HEIGHT_ESTIMATE - EDGE).max(EDGE),
    };
    let left = (spot.left + (spot.width - CARD_WIDTH) / 2.).max(EDGE).min(vw - CARD_WIDTH - EDGE);
    (top, left)
}

/// `cardPosition`: right of the spotlight, else left, below, above, else the wider bottom corner.
pub fn card_position(spot: Option<Rect>, vw: f32, vh: f32) -> (f32, f32) {
    let Some(spot) = spot else { return ((vh - CARD_HEIGHT_ESTIMATE) / 2., (vw - CARD_WIDTH) / 2.) };
    let clamp_top = |top: f32| top.max(EDGE).min(vh - CARD_HEIGHT_ESTIMATE - EDGE);
    let clamp_left = |left: f32| left.max(EDGE).min(vw - CARD_WIDTH - EDGE);
    let right = spot.left + spot.width + GAP;
    if right + CARD_WIDTH <= vw - EDGE {
        return (clamp_top(spot.top), right);
    }
    if spot.left - GAP - CARD_WIDTH >= EDGE {
        return (clamp_top(spot.top), spot.left - GAP - CARD_WIDTH);
    }
    let below = spot.top + spot.height + GAP;
    if below + CARD_HEIGHT_ESTIMATE <= vh - EDGE {
        return (below, clamp_left(spot.left));
    }
    if spot.top - GAP - CARD_HEIGHT_ESTIMATE >= EDGE {
        return (spot.top - GAP - CARD_HEIGHT_ESTIMATE, clamp_left(spot.left));
    }
    let room_left = spot.left;
    let room_right = vw - spot.left - spot.width;
    (vh - CARD_HEIGHT_ESTIMATE - EDGE, if room_left > room_right { EDGE } else { vw - CARD_WIDTH - EDGE })
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum TourMode {
    /// After onboarding, until main records the tour completed.
    #[default]
    Auto,
    /// Help → "Product Tour".
    Open,
    Closed,
}

pub type TourAnchors = Rc<RefCell<HashMap<&'static str, Anchor>>>;

gpui::actions!(product_tour, [TourTab, TourTabPrev]);

/// The key context the tour's Tab bindings live in (set on the app root while it shows).
pub const KEY_CONTEXT: &str = "ProductTour";

/// The tour's focus stops: the sidebar entry to click, Skip, Back and Next.
pub struct TourFocus {
    entry: FocusHandle,
    skip: FocusHandle,
    back: FocusHandle,
    next: FocusHandle,
}

/// `cubic-bezier(x1, y1, x2, y2)` at `t` (CSS timing functions).
pub(crate) fn cubic_bezier(x1: f32, y1: f32, x2: f32, y2: f32, t: f32) -> f32 {
    let at = |a: f32, b: f32, s: f32| 3. * a * s * (1. - s).powi(2) + 3. * b * s * s * (1. - s) + s.powi(3);
    let (mut lo, mut hi, mut s) = (0f32, 1f32, t);
    for _ in 0..24 {
        if at(x1, x2, s) < t { lo = s } else { hi = s }
        s = (lo + hi) / 2.;
    }
    at(y1, y2, s)
}

fn lerp_rect(a: Rect, b: Rect, p: f32) -> Rect {
    let l = |x: f32, y: f32| x + (y - x) * p;
    Rect { top: l(a.top, b.top), left: l(a.left, b.left), width: l(a.width, b.width), height: l(a.height, b.height) }
}

/// The nudge's scale `ms` after a blocked click (1 when it is over).
fn nudge_scale(ms: f32) -> f32 {
    if !(0. ..2. * NUDGE_MS).contains(&ms) {
        return 1.;
    }
    let p = cubic_bezier(0.42, 0., 0.58, 1., (ms % NUDGE_MS) / NUDGE_MS);
    1. + 0.06 * (1. - (2. * p - 1.).abs())
}

#[derive(Default)]
pub struct TourUi {
    pub mode: TourMode,
    pub index: usize,
    /// The anchors painted this frame.
    pub anchors: TourAnchors,
    /// Counts blocked clicks.
    pub nudges: usize,
    /// When the last blocked click happened, for the nudge animation.
    nudged_at: Option<Instant>,
    /// The spotlight's transition: (from, to, started).
    spot: Option<(Option<Rect>, Rect, Instant)>,
    focus: Option<TourFocus>,
    /// The step and view kind that last received initial focus.
    focused_for: Option<(usize, u8)>,
    /// The view drawn last frame, for Tab and the sidebar entry's focus.
    view: Option<View>,
}

impl NoopApp {
    /// `tourMode === 'open' || (tourMode === 'auto' && !tourCompleted)`, onboarding done.
    pub fn tour_shown(&self) -> bool {
        let Some(appearance) = self.appearance.as_ref().filter(|a| a.onboarding_completed) else { return false };
        match self.tour.mode {
            TourMode::Open => true,
            TourMode::Auto => !appearance.tour_completed,
            TourMode::Closed => false,
        }
    }

    /// Help → "Product Tour": always from the first step.
    pub fn open_tour(&mut self, cx: &mut Context<Self>) {
        // The first step lives in the chat view, which has no sidebar entry.
        self.sidebar_ui.page = Page::Chat;
        self.tour.mode = TourMode::Open;
        self.tour.index = 0;
        cx.notify();
    }

    /// Finished, skipped, or Esc: records the tour completed once (`completeTour`, errors dropped).
    pub fn close_tour(&mut self, cx: &mut Context<Self>) {
        if !self.tour_shown() {
            return;
        }
        self.tour.mode = TourMode::Closed;
        self.tour.index = 0;
        self.tour.spot = None;
        self.tour.focused_for = None;
        self.tour.view = None;
        if self.appearance.as_ref().is_some_and(|a| !a.tour_completed) {
            let host = self.host.clone();
            let task = cx.spawn(async move |this, cx| {
                let result = host.desktop_invoke("desktop:complete-tour", Vec::new()).await;
                if let Ok(status) = result.and_then(|v| Ok(serde_json::from_value(v)?)) {
                    let _ = this.update(cx, |this, cx| {
                        this.apply_appearance(status, cx);
                        cx.notify();
                    });
                }
            });
            self._tasks.push(task);
        }
        cx.notify();
    }

    /// An anchor's probe: a zero-content overlay that records the anchor's bounds while the
    /// tour shows. The anchor must be `relative()`.
    pub(crate) fn tour_probe(&self, key: &'static str) -> Option<AnyElement> {
        if !self.tour_shown() {
            return None;
        }
        let anchors = self.tour.anchors.clone();
        Some(
            canvas(
                move |bounds, window, _| {
                    let clip = window.content_mask().bounds;
                    anchors.borrow_mut().insert(key, Anchor { bounds, clip });
                },
                |_, _, _, _| {},
            )
                .absolute()
                .top_0()
                .left_0()
                .size_full()
                .into_any_element(),
        )
    }

    /// The focus handle a sidebar entry tracks while the tour asks the user to click it
    /// (`entryRef`, part of the Tab cycle).
    pub(crate) fn tour_entry_focus(&self, key: &'static str) -> Option<FocusHandle> {
        if !self.tour_shown() || !matches!(self.tour.view, Some(View::Navigate(_))) {
            return None;
        }
        let step = &STEPS[self.tour.index.min(STEPS.len() - 1)];
        let focus = self.tour.focus.as_ref()?;
        (place_entry(step.place)?.0 == key).then(|| focus.entry.clone())
    }

    /// The tour's Tab: cycles the entry to click (while navigating), then the card's buttons.
    pub(crate) fn tour_tab(&mut self, back: bool, window: &mut Window, cx: &mut Context<Self>) {
        let (Some(focus), Some(view)) = (self.tour.focus.as_ref(), self.tour.view) else { return };
        let index = self.tour.index.min(STEPS.len() - 1);
        let mut stops = Vec::new();
        if matches!(view, View::Navigate(Some(_))) {
            stops.push(&focus.entry);
        }
        if index < STEPS.len() - 1 {
            stops.push(&focus.skip);
        }
        if index > 0 {
            stops.push(&focus.back);
        }
        stops.push(&focus.next);
        let at = stops.iter().position(|f| f.is_focused(window));
        let next = match (back, at) {
            (true, Some(0) | None) => stops.len() - 1,
            (true, Some(at)) => at - 1,
            (false, Some(at)) => (at + 1) % stops.len(),
            (false, None) => 0,
        };
        window.focus(stops[next], cx);
    }

    /// `atPlace`: Canvas steps need the Canvas pane beside the chat view; the rest their page.
    fn tour_at_place(&self, place: Place) -> bool {
        let page = self.sidebar_ui.page;
        match place {
            Place::Agent => page == Page::Chat,
            Place::Canvas => self.canvas_active(),
            Place::Bots => page == Page::Bots,
            Place::Settings => page == Page::Settings,
        }
    }

    fn tour_next(&mut self, view: View, window: &mut Window, cx: &mut Context<Self>) {
        if self.tour.index == STEPS.len() - 1 {
            self.close_tour(cx);
        } else if matches!(view, View::Show(_)) {
            self.tour.index += 1;
        } else {
            self.tour_nudge(view, window, cx);
        }
        cx.notify();
    }

    /// A blocked click: points at Next while explaining (and focuses it), else at the spotlight.
    fn tour_nudge(&mut self, view: View, window: &mut Window, cx: &mut Context<Self>) {
        self.tour.nudges += 1;
        if let Some(focus) = self.tour.focus.as_ref() {
            match view {
                View::Show(_) => window.focus(&focus.next, cx),
                View::Navigate(_) => window.focus(&focus.entry, cx),
                View::Scroll(..) => {}
            }
        }
        self.tour.nudged_at = (!cx.reduce_motion()).then(Instant::now);
        cx.notify();
    }

    pub(crate) fn render_tour(&mut self, window: &mut Window, cx: &mut Context<Self>) -> Option<AnyElement> {
        if !self.tour_shown() {
            return None;
        }
        let t = theme::active(cx);
        // Last frame's anchors lay this frame out; the probes refill the map while painting.
        let painted = std::mem::take(&mut *self.tour.anchors.borrow_mut());
        let index = self.tour.index.min(STEPS.len() - 1);
        let step = &STEPS[index];
        let last = index == STEPS.len() - 1;
        let view = compute_view(step, self.tour_at_place(step.place), &painted);
        let show = matches!(view, View::Show(_));
        let viewport = window.viewport_size();
        let (vw, vh) = (f32::from(viewport.width) / crate::theme::ZOOM, f32::from(viewport.height) / crate::theme::ZOOM);
        let spot = view.rect().map(|r| clamp_to_viewport(r, vw, vh));
        let (card_top, card_left) = match (view, spot) {
            (View::Scroll(_, direction), Some(spot)) => scroll_card_position(spot, direction, vw),
            _ => card_position(spot, vw, vh),
        };

        // Initial focus for each step and view kind: the sidebar entry while navigating, else Next.
        // Tab cycles them (`tour_tab`).
        self.tour.view = Some(view);
        let focus = self.tour.focus.get_or_insert_with(|| TourFocus { entry: cx.focus_handle(), skip: cx.focus_handle(), back: cx.focus_handle(), next: cx.focus_handle() });
        let (skip_focus, back_focus, next_focus) = (focus.skip.clone(), focus.back.clone(), focus.next.clone());
        let kind = match view {
            View::Navigate(_) => 0,
            View::Show(_) => 1,
            View::Scroll(..) => 2,
        };
        // `entryRef.current?.focus()`: nothing to focus until the entry has painted.
        if self.tour.focused_for != Some((index, kind)) && !matches!(view, View::Navigate(None)) {
            self.tour.focused_for = Some((index, kind));
            let target = if kind == 0 { focus.entry.clone() } else { next_focus.clone() };
            window.defer(cx, move |window, cx| window.focus(&target, cx));
        }

        // The spotlight moves to a new place over 200 ms (`transition-all duration-200`).
        let now = Instant::now();
        let mut animating = false;
        let drawn = spot.map(|to| {
            let current = match self.tour.spot {
                Some((from, target, started)) if target == to => {
                    let ms = now.duration_since(started).as_secs_f32() * 1000.;
                    match from {
                        Some(from) if ms < SPOT_TRANSITION_MS => {
                            animating = true;
                            lerp_rect(from, to, cubic_bezier(0.4, 0., 0.2, 1., ms / SPOT_TRANSITION_MS))
                        }
                        _ => to,
                    }
                }
                previous => {
                    // Start from where the spotlight is drawn now.
                    let from = previous.and_then(|(from, target, started)| {
                        let ms = now.duration_since(started).as_secs_f32() * 1000.;
                        Some(match from {
                            Some(from) if ms < SPOT_TRANSITION_MS => lerp_rect(from, target, cubic_bezier(0.4, 0., 0.2, 1., ms / SPOT_TRANSITION_MS)),
                            _ => target,
                        })
                    });
                    let from = from.filter(|_| !cx.reduce_motion());
                    self.tour.spot = Some((from, to, now));
                    animating = from.is_some();
                    from.unwrap_or(to)
                }
            };
            current
        });
        if spot.is_none() {
            self.tour.spot = None;
        }
        // The nudge: the spotlight (or Next, while explaining) scales to 1.06 and back, twice.
        let scale = self.tour.nudged_at.map_or(1., |at| nudge_scale(now.duration_since(at).as_secs_f32() * 1000.));
        if self.tour.nudged_at.is_some_and(|at| now.duration_since(at).as_secs_f32() * 1000. < 2. * NUDGE_MS) {
            animating = true;
        } else {
            self.tour.nudged_at = None;
        }
        if animating {
            window.request_animation_frame();
        }

        let entry = place_entry(step.place);
        let title = match view {
            View::Navigate(_) => format!("Open {}", entry.map_or("agent", |e| e.1)),
            _ => step.title.to_string(),
        };
        let body = match view {
            View::Navigate(_) => entry.map_or("Open this section to continue.", |e| e.2).to_string(),
            View::Scroll(_, Direction::Up) => "Scroll up to continue.".into(),
            View::Scroll(_, Direction::Down) => "Scroll down to continue.".into(),
            View::Show(_) => step.body.to_string(),
        };
        let dim = gpui::black().opacity(0.55);
        let blocker = |id: &'static str| {
            div().id(id).absolute().bg(dim).occlude().on_click(cx.listener(move |this, _, window, cx| this.tour_nudge(view, window, cx)))
        };
        let mut overlay = div().id("product-tour").absolute().top_0().left_0().size_full();
        match drawn {
            Some(s) => {
                // The nudge scales the spotlight about its centre.
                let s = if show { s } else {
                    let (w, h) = (s.width * scale, s.height * scale);
                    Rect { top: s.top - (h - s.height) / 2., left: s.left - (w - s.width) / 2., width: w, height: h }
                };
                let (top, left, width, height) = (s.top, s.left, s.width, s.height);
                let r = SPOT_RADIUS.min(width / 2.).min(height / 2.);
                overlay = overlay
                    .child(blocker("product-tour-block-top").top_0().left_0().right_0().h(zpx(top.max(0.))))
                    .child(blocker("product-tour-block-bottom").top(zpx(top + height)).left_0().right_0().bottom_0())
                    .child(blocker("product-tour-block-left").top(zpx(top)).left_0().w(zpx(left.max(0.))).h(zpx(height)))
                    .child(blocker("product-tour-block-right").top(zpx(top)).left(zpx(left + width)).right_0().h(zpx(height)));
                // The hole's rounded corners (`rounded-lg`): each corner square dims what lies
                // outside its quarter circle, a ring whose inner edge is that circle.
                for (dx, dy) in [(0., 0.), (1., 0.), (0., 1.), (1., 1.)] {
                    let (x, y) = (left + dx * (width - r), top + dy * (height - r));
                    overlay = overlay.child(
                        div().absolute().top(zpx(y)).left(zpx(x)).size(zpx(r)).overflow_hidden().child(
                            // Centred on the arc's centre: (r, r) in the top-left square, (0, r) in the top-right…
                            div()
                                .absolute()
                                .top(zpx((1. - dy) * r - 2. * r))
                                .left(zpx((1. - dx) * r - 2. * r))
                                .size(zpx(4. * r))
                                .rounded(zpx(2. * r))
                                .border(zpx(r))
                                .border_color(dim),
                        ),
                    );
                }
                // The ring sits outside the hole (`0 0 0 2px var(--color-primary)`).
                let ring = div().absolute().top(zpx(top - 2.)).left(zpx(left - 2.)).w(zpx(width + 4.)).h(zpx(height + 4.)).rounded(zpx(r + 2.)).border_2().border_color(hex(t.coral));
                let ring = if show {
                    // `show` explains the anchor; clicks on it would leave the tour behind.
                    ring.id("product-tour-spot").occlude().on_click(cx.listener(move |this, _, window, cx| this.tour_nudge(view, window, cx))).into_any_element()
                } else {
                    ring.into_any_element()
                };
                overlay = overlay.child(ring);
            }
            None => overlay = overlay.child(blocker("product-tour-dim").top_0().left_0().size_full()),
        }
        let scroll_icon = match view {
            View::Scroll(_, direction) => Some(
                div()
                    .flex_none()
                    .text_color(hex(t.coral))
                    .child(icon(if direction == Direction::Up { "chevrons-up" } else { "chevrons-down" }).size(zpx(14.)))
                    .with_animation("product-tour-bounce", Animation::new(Duration::from_secs(1)).repeat(), |el, delta| {
                        // `animate-bounce`: up 25% of the icon and back each second.
                        el.mt(zpx(-3.5 * (delta * std::f32::consts::PI).sin()))
                    }),
            ),
            _ => None,
        };
        // While explaining, the nudge scales Next (height, padding and text, about its centre).
        let next_scale = if show { scale } else { 1. };
        let next = Button::new("product-tour-next")
            .sm()
            .track_focus(&next_focus)
            .label(if last { "Finish" } else { "Next" })
            .when(next_scale != 1., |b| {
                let grow = next_scale - 1.;
                b.h(zpx(28. * next_scale)).px(zpx(10. * next_scale)).text_size(zpx(12. * next_scale)).my(zpx(-14. * grow))
            })
            .on_click(cx.listener(move |this, _, window, cx| this.tour_next(view, window, cx)));
        let card = div()
            .id("product-tour-card")
            .absolute()
            .top(zpx(card_top))
            .left(zpx(card_left))
            .w(zpx(CARD_WIDTH))
            .p_4()
            .flex()
            .flex_col()
            .gap_3()
            .rounded(zpx(theme::RADIUS_XL))
            .border_1()
            .border_color(hex(t.line))
            .bg(hex(t.bg_raised))
            .text_color(hex(t.text))
            .shadow(theme::shadow_lg())
            // The card sits over the scroll area; wheel over it still scrolls it (`onWheel`).
            .map(|d| if matches!(view, View::Scroll(..)) { d.block_mouse_except_scroll() } else { d.occlude() })
            .child(
                div()
                    .flex()
                    .flex_col()
                    .gap_1p5()
                    .child(div().text_size(zpx(11.)).font_weight(gpui::FontWeight::MEDIUM).text_color(hex(t.muted)).child(format!("{} of {}", index + 1, STEPS.len())))
                    .child(div().t_sm().font_weight(gpui::FontWeight::SEMIBOLD).child(title))
                    .child(
                        div()
                            .flex()
                            .flex_row()
                            .items_center()
                            .gap_1p5()
                            .t_xs()
                            .line_height(relative(1.625))
                            .when(show, |d| d.text_color(hex(t.text_secondary)))
                            .when(!show, |d| d.font_weight(gpui::FontWeight::MEDIUM).text_color(hex(t.text)))
                            .children(scroll_icon)
                            .child(div().flex_1().min_w_0().child(body)),
                    ),
            )
            .child(
                div()
                    .flex()
                    .flex_row()
                    .items_center()
                    .justify_between()
                    .gap_2()
                    .child(if last {
                        div().into_any_element()
                    } else {
                        Button::new("product-tour-skip").ghost().sm().track_focus(&skip_focus).label("Skip").on_click(cx.listener(|this, _, _, cx| this.close_tour(cx))).into_any_element()
                    })
                    .child(
                        div()
                            .flex()
                            .flex_row()
                            .items_center()
                            .gap_2()
                            .when(index > 0, |d| {
                                d.child(Button::new("product-tour-back").outline().sm().track_focus(&back_focus).label("Back").on_click(cx.listener(|this, _, _, cx| {
                                    this.tour.index = this.tour.index.saturating_sub(1);
                                    cx.notify();
                                })))
                            })
                            .child(next),
                    ),
            );
        // Painted last: asks for one more frame when an anchor moved, appeared or went away.
        let (anchors, view_id) = (self.tour.anchors.clone(), cx.entity_id());
        let watch = canvas(
            |_, _, _| {},
            move |_, _, _, cx| {
                if *anchors.borrow() != painted {
                    cx.notify(view_id);
                }
            },
        )
        .absolute()
        .size_0();
        Some(overlay.child(card).child(watch).into_any_element())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rect(top: f32, left: f32, width: f32, height: f32) -> Rect {
        Rect { top, left, width, height }
    }

    // ProductTour.tsx `scrollDirection`.
    #[test]
    fn scroll_direction_matches_ts() {
        let frame = rect(0., 0., 800., 600.);
        assert_eq!(scroll_direction(rect(-10., 0., 100., 100.), frame), Some(Direction::Up));
        assert_eq!(scroll_direction(rect(100., 0., 100., 100.), frame), None);
        // 79 of 100 rows visible: below the 80% band.
        assert_eq!(scroll_direction(rect(521., 0., 100., 100.), frame), Some(Direction::Down));
        assert_eq!(scroll_direction(rect(520., 0., 100., 100.), frame), None);
        // Taller than the container: 80% of the container.
        assert_eq!(scroll_direction(rect(100., 0., 100., 2000.), frame), None);
        assert_eq!(scroll_direction(rect(150., 0., 100., 2000.), frame), Some(Direction::Down));
    }

    // ProductTour.tsx `clampToViewport`, `cardPosition` and `scrollCardPosition`.
    #[test]
    fn card_placement_matches_ts() {
        let (vw, vh) = (1200., 800.);
        assert_eq!(clamp_to_viewport(rect(2., 2., 100., 50.), vw, vh), rect(8., 8., 100., 50.));
        assert_eq!(card_position(None, vw, vh), (310., 450.));
        // Right of the spot.
        assert_eq!(card_position(Some(rect(100., 10., 200., 40.)), vw, vh), (100., 222.));
        // No room right: left of it.
        assert_eq!(card_position(Some(rect(100., 800., 380., 40.)), vw, vh), (100., 488.));
        // Neither side: below it.
        assert_eq!(card_position(Some(rect(100., 100., 1000., 40.)), vw, vh), (152., 100.));
        assert_eq!(scroll_card_position(rect(0., 300., 900., 800.), Direction::Down, vw), (604., 600.));
        assert_eq!(scroll_card_position(rect(0., 300., 900., 800.), Direction::Up, vw), (16., 600.));
    }

    // `atPlace` false → navigate to the place's sidebar entry; an anchor its scroll container
    // clips → scroll.
    #[test]
    fn views_follow_the_layout_effect() {
        let b = |top: f32, height: f32| Bounds::new(gpui::point(zpx(10.), zpx(top)), gpui::size(zpx(100.), zpx(height)));
        let frame = b(0., 800.);
        let mut anchors = HashMap::new();
        anchors.insert("nav-settings", Anchor { bounds: b(870., 20.), clip: b(0., 900.) });
        assert_eq!(compute_view(&STEPS[4], false, &anchors), View::Navigate(Some(Rect::of(b(870., 20.)))));
        assert_eq!(compute_view(&STEPS[4], true, &anchors), View::Show(None));
        anchors.insert("harnesses", Anchor { bounds: b(1400., 400.), clip: frame });
        assert_eq!(compute_view(&STEPS[4], true, &anchors), View::Scroll(Rect::of(frame), Direction::Down));
        anchors.insert("harnesses", Anchor { bounds: b(200., 400.), clip: frame });
        assert_eq!(compute_view(&STEPS[4], true, &anchors), View::Show(Some(Rect::of(b(200., 400.)))));
        // Any anchor, not only `harnesses`.
        anchors.insert("bot-teams", Anchor { bounds: b(-300., 100.), clip: frame });
        assert_eq!(compute_view(&STEPS[3], true, &anchors), View::Scroll(Rect::of(frame), Direction::Up));
        assert_eq!(place_entry(Place::Settings).unwrap().2, "Click the gear button at the bottom of the sidebar to continue.");
    }
}
