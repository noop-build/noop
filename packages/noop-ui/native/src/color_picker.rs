//! A classic color picker: a saturation/brightness rectangle with a round handle, a hue slider
//! under it, and a `#RRGGBB` field with a preview swatch. No alpha. The picker keeps HSV, so
//! the hue survives grays, black and white; `set_value` resyncs it only when the color really
//! changes from outside. A user change emits `ColorPickerEvent::Change` with `#rrggbb`.

use std::{cell::Cell, rc::Rc};

use gpui::{
    AppContext as _, Focusable as _, Bounds, BoxShadow, Context, DispatchPhase, Entity, EventEmitter, FocusHandle, InteractiveElement as _, IntoElement, KeyDownEvent, MouseButton,
    MouseDownEvent, MouseMoveEvent, MouseUpEvent, ParentElement as _, Pixels, Point, Render, Styled as _, Subscription, Window,
    canvas, div, linear_color_stop, linear_gradient, prelude::FluentBuilder as _, px, relative,
};
use gpui_component::input::{Enter, Escape, Input, InputEvent, InputState};

use crate::{
    bots_model::{normalize_hex_color, parse_rgb, rgb_hex},
    controls::TsInput as _,
    theme::{self, hex, zpx},
};

/// Hue in degrees (0..=360), saturation and value in 0..=1.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Hsv {
    pub h: f32,
    pub s: f32,
    pub v: f32,
}

/// HSV as 0xRRGGBB.
pub fn hsv_to_rgb(Hsv { h, s, v }: Hsv) -> u32 {
    let h = (h.rem_euclid(360.)) / 60.;
    let c = v * s;
    let x = c * (1. - (h % 2. - 1.).abs());
    let (r, g, b) = match h as u32 {
        0 => (c, x, 0.),
        1 => (x, c, 0.),
        2 => (0., c, x),
        3 => (0., x, c),
        4 => (x, 0., c),
        _ => (c, 0., x),
    };
    let m = v - c;
    let ch = |n: f32| ((n + m) * 255.).round().clamp(0., 255.) as u32;
    (ch(r) << 16) | (ch(g) << 8) | ch(b)
}

/// 0xRRGGBB as HSV. Where the color leaves a component undefined (hue on a gray, saturation on
/// black), `prev`'s is kept.
pub fn rgb_to_hsv(rgb: u32, prev: Hsv) -> Hsv {
    let [r, g, b] = [(rgb >> 16) & 0xff, (rgb >> 8) & 0xff, rgb & 0xff].map(|c| c as f32 / 255.);
    let max = r.max(g).max(b);
    let min = r.min(g).min(b);
    let d = max - min;
    let v = max;
    if max == 0. {
        return Hsv { h: prev.h, s: prev.s, v: 0. };
    }
    let s = d / max;
    if d == 0. {
        return Hsv { h: prev.h, s: 0., v };
    }
    let h = if max == r {
        60. * ((g - b) / d).rem_euclid(6.)
    } else if max == g {
        60. * ((b - r) / d + 2.)
    } else {
        60. * ((r - g) / d + 4.)
    };
    Hsv { h, s, v }
}

/// The hue strip's stops, every 60°.
const RAINBOW: [u32; 7] = [0xff0000, 0xffff00, 0x00ff00, 0x00ffff, 0x0000ff, 0xff00ff, 0xff0000];

/// The hue strip: a left-to-right rainbow pill (GPUI gradients have two stops: six segments;
/// `overflow_hidden` does not clip to a radius, so the end segments are rounded themselves).
fn hue_strip() -> gpui::Div {
    let mut row = div().flex().flex_row().size_full();
    let last = RAINBOW.len() - 2;
    for (i, pair) in RAINBOW.windows(2).enumerate() {
        let segment = div().flex_1().h_full().bg(linear_gradient(90., linear_color_stop(hex(pair[0]), 0.), linear_color_stop(hex(pair[1]), 1.)));
        row = row.child(segment.when(i == 0, |d| d.rounded_l_full()).when(i == last, |d| d.rounded_r_full()));
    }
    row
}

pub enum ColorPickerEvent {
    /// A user change: `#rrggbb`.
    Change(String),
    /// Escape inside the picker (the hex field keeps Escape from reaching the window).
    Dismiss,
}

#[derive(Clone, Copy, PartialEq)]
enum Target {
    Area,
    Hue,
}

pub struct ColorPicker {
    hsv: Hsv,
    rgb: u32,
    hex: Entity<InputState>,
    area_focus: FocusHandle,
    hue_focus: FocusHandle,
    drag: Option<Target>,
    area_bounds: Rc<Cell<Bounds<Pixels>>>,
    hue_bounds: Rc<Cell<Bounds<Pixels>>>,
    hex_bounds: Rc<Cell<Bounds<Pixels>>>,
    /// Takes focus on a press in the picker outside its controls (so the hex field blurs).
    root_focus: FocusHandle,
    _subscriptions: Vec<Subscription>,
}

impl EventEmitter<ColorPickerEvent> for ColorPicker {}

const AREA_HEIGHT: f32 = 140.;
const HANDLE: f32 = 14.;

impl ColorPicker {
    /// A picker at `value` (`#rrggbb`, any case; black when invalid).
    pub fn new(value: &str, window: &mut Window, cx: &mut Context<Self>) -> Self {
        let rgb = parse_rgb(value).unwrap_or(0);
        let hex = cx.new(|cx| {
            let mut s = InputState::new(window, cx);
            s.set_value(rgb_hex(rgb).to_uppercase(), window, cx);
            s
        });
        let subscription = cx.subscribe_in(&hex, window, |this, state, event: &InputEvent, window, cx| match event {
            InputEvent::Change => {
                if let Some(rgb) = normalize_hex_color(&state.read(cx).value()).and_then(|c| parse_rgb(&c)) {
                    this.hsv = rgb_to_hsv(rgb, this.hsv);
                    this.rgb = rgb;
                    cx.emit(ColorPickerEvent::Change(rgb_hex(rgb)));
                    cx.notify();
                }
            }
            // An incomplete value reverts; a complete one is shown as `#RRGGBB`.
            InputEvent::Blur | InputEvent::PressEnter { .. } => this.sync_hex(window, cx),
            _ => {}
        });
        Self {
            hsv: rgb_to_hsv(rgb, Hsv { h: 0., s: 0., v: 0. }),
            rgb,
            hex,
            area_focus: cx.focus_handle(),
            hue_focus: cx.focus_handle(),
            drag: None,
            area_bounds: Rc::default(),
            hue_bounds: Rc::default(),
            hex_bounds: Rc::default(),
            root_focus: cx.focus_handle(),
            _subscriptions: vec![subscription],
        }
    }

    /// The current color, `#rrggbb`.
    pub fn value(&self) -> String {
        rgb_hex(self.rgb)
    }

    /// Focuses the rectangle (on open, so arrows and Escape reach the picker).
    pub fn focus(&self, window: &mut Window, cx: &mut gpui::App) {
        window.focus(&self.area_focus, cx);
    }

    /// The hex field's text as typed.
    pub fn hex_text(&self, cx: &gpui::App) -> String {
        self.hex.read(cx).value().to_string()
    }

    /// Moves to `value` when it differs from the current color (no event).
    pub fn set_value(&mut self, value: &str, window: &mut Window, cx: &mut Context<Self>) {
        let Some(rgb) = parse_rgb(value) else { return };
        if rgb != self.rgb {
            self.hsv = rgb_to_hsv(rgb, self.hsv);
            self.rgb = rgb;
            self.sync_hex(window, cx);
            cx.notify();
        }
    }

    fn sync_hex(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let text = rgb_hex(self.rgb).to_uppercase();
        self.hex.update(cx, |s, cx| {
            if s.value() != text.as_str() {
                s.set_value(text, window, cx);
            }
        });
    }

    /// A user change from the rectangle or the slider.
    fn pick(&mut self, hsv: Hsv, window: &mut Window, cx: &mut Context<Self>) {
        self.hsv = Hsv { h: hsv.h.clamp(0., 360.), s: hsv.s.clamp(0., 1.), v: hsv.v.clamp(0., 1.) };
        self.rgb = hsv_to_rgb(self.hsv);
        self.sync_hex(window, cx);
        cx.emit(ColorPickerEvent::Change(rgb_hex(self.rgb)));
        cx.notify();
    }

    /// The pointer at `position` while dragging `target`, clamped to its bounds.
    fn drag_to(&mut self, target: Target, position: Point<Pixels>, window: &mut Window, cx: &mut Context<Self>) {
        let bounds = match target {
            Target::Area => self.area_bounds.get(),
            Target::Hue => self.hue_bounds.get(),
        };
        let fraction = |offset: Pixels, length: Pixels| if length > px(0.) { (offset / length).clamp(0., 1.) } else { 0. };
        let x = fraction(position.x - bounds.origin.x, bounds.size.width);
        let y = fraction(position.y - bounds.origin.y, bounds.size.height);
        let hsv = match target {
            Target::Area => Hsv { s: x, v: 1. - y, ..self.hsv },
            Target::Hue => Hsv { h: x * 360., ..self.hsv },
        };
        self.pick(hsv, window, cx);
    }

    fn press(&mut self, target: Target, event: &MouseDownEvent, window: &mut Window, cx: &mut Context<Self>) {
        let focus = if target == Target::Area { &self.area_focus } else { &self.hue_focus };
        window.focus(&focus.clone(), cx);
        self.drag = Some(target);
        self.drag_to(target, event.position, window, cx);
    }

    /// Arrow keys: 1 (percent or degree), 10 with Shift.
    fn key(&mut self, target: Target, event: &KeyDownEvent, window: &mut Window, cx: &mut Context<Self>) {
        let step = if event.keystroke.modifiers.shift { 10. } else { 1. };
        let (dx, dy) = match event.keystroke.key.as_str() {
            "left" => (-step, 0.),
            "right" => (step, 0.),
            "up" => (0., step),
            "down" => (0., -step),
            _ => return,
        };
        cx.stop_propagation();
        let Hsv { h, s, v } = self.hsv;
        let hsv = match target {
            Target::Area => Hsv { h, s: s + dx / 100., v: v + dy / 100. },
            Target::Hue => Hsv { h: h + dx + dy, s, v },
        };
        self.pick(hsv, window, cx);
    }
}

impl Render for ColorPicker {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let t = theme::active(cx);
        let Hsv { h, s, v } = self.hsv;
        let focus_ring = hex(t.coral).opacity(0.5);
        let ring = move |style: gpui::StyleRefinement| style.shadow(vec![BoxShadow::new(px(0.), px(0.), focus_ring).spread_radius(zpx(2.))]);
        let handle = |color: gpui::Hsla| {
            div()
                .absolute()
                .size(zpx(HANDLE))
                .ml(zpx(-HANDLE / 2.))
                .mt(zpx(-HANDLE / 2.))
                .rounded_full()
                .border_2()
                .border_color(gpui::white())
                .bg(color)
                .shadow(vec![BoxShadow::new(px(0.), px(0.), gpui::black().opacity(0.35)).blur_radius(zpx(2.)).spread_radius(zpx(0.5))])
        };

        // While dragging, the window's mouse moves and releases drive the picker, so the drag
        // goes on outside the rectangle (clamped) and ends on a release anywhere.
        let weak = cx.entity().downgrade();
        let dragging = self.drag;
        let (area_bounds, hue_bounds) = (self.area_bounds.clone(), self.hue_bounds.clone());
        let area_probe = canvas(move |bounds, _, _| area_bounds.set(bounds), move |_, _, window, _| {
            let Some(target) = dragging else { return };
            let on_move = weak.clone();
            window.on_mouse_event(move |e: &MouseMoveEvent, phase, window, cx| {
                if phase == DispatchPhase::Bubble {
                    let _ = on_move.update(cx, |this, cx| this.drag_to(target, e.position, window, cx));
                }
            });
            let on_up = weak.clone();
            window.on_mouse_event(move |_: &MouseUpEvent, phase, _, cx| {
                if phase == DispatchPhase::Bubble {
                    let _ = on_up.update(cx, |this, cx| {
                        this.drag = None;
                        cx.notify();
                    });
                }
            });
        })
        .absolute()
        .size_full();
        let hex_bounds = self.hex_bounds.clone();
        let hex_probe = canvas(move |bounds, _, _| hex_bounds.set(bounds), |_, _, _, _| {}).absolute().size_full();
        let hue_probe = canvas(move |bounds, _, _| hue_bounds.set(bounds), |_, _, _, _| {}).absolute().size_full();

        let area = div()
            .id("color-picker-area")
            .track_focus(&self.area_focus)
            .tab_index(0)
            .focus_visible(ring)
            .relative()
            .w_full()
            .h(zpx(AREA_HEIGHT))
            .rounded(zpx(theme::RADIUS_SM))
            .cursor_crosshair()
            .bg(hex(hsv_to_rgb(Hsv { h, s: 1., v: 1. })))
            .child(div().absolute().size_full().rounded(zpx(theme::RADIUS_SM)).bg(linear_gradient(
                90.,
                linear_color_stop(gpui::white(), 0.),
                linear_color_stop(gpui::white().opacity(0.), 1.),
            )))
            .child(div().absolute().size_full().rounded(zpx(theme::RADIUS_SM)).bg(linear_gradient(
                180.,
                linear_color_stop(gpui::black().opacity(0.), 0.),
                linear_color_stop(gpui::black(), 1.),
            )))
            .child(area_probe)
            .child(handle(hex(self.rgb)).left(relative(s)).top(relative(1. - v)))
            .on_mouse_down(MouseButton::Left, cx.listener(|this, e: &MouseDownEvent, window, cx| this.press(Target::Area, e, window, cx)))
            .on_key_down(cx.listener(|this, e: &KeyDownEvent, window, cx| this.key(Target::Area, e, window, cx)));

        let hue = div()
            .id("color-picker-hue")
            .track_focus(&self.hue_focus)
            .tab_index(0)
            .focus_visible(ring)
            .relative()
            .w_full()
            .h(zpx(12.))
            .rounded_full()
            .cursor_pointer()
            .child(hue_strip())
            .child(hue_probe)
            .child(handle(hex(hsv_to_rgb(Hsv { h, s: 1., v: 1. }))).left(relative(h / 360.)).top(relative(0.5)))
            .on_mouse_down(MouseButton::Left, cx.listener(|this, e: &MouseDownEvent, window, cx| this.press(Target::Hue, e, window, cx)))
            .on_key_down(cx.listener(|this, e: &KeyDownEvent, window, cx| this.key(Target::Hue, e, window, cx)));

        let field = div()
            .flex()
            .flex_row()
            .items_center()
            .gap_2()
            .child(div().size(zpx(24.)).flex_none().rounded(zpx(theme::RADIUS_SM)).border_1().border_color(hex(t.line)).bg(hex(self.rgb)))
            // Enter applies the value here; it must not reach a surrounding form.
            .child(
                div()
                    .relative()
                    .flex_1()
                    .min_w_0()
                    .child(hex_probe)
                    .on_action(|_: &Enter, _, cx| cx.stop_propagation())
                    .child(Input::new(&self.hex).ts(cx).h(zpx(28.)).font_family(crate::MONO_FONT)),
            );

        div()
            .w(zpx(232.))
            .p_3()
            .flex()
            .flex_col()
            .gap_3()
            .track_focus(&self.root_focus)
            // Before the controls take focus themselves: a press outside the hex field blurs it.
            .capture_any_mouse_down(cx.listener(|this, e: &MouseDownEvent, window, cx| {
                if !this.hex_bounds.get().contains(&e.position) {
                    // Leaving the hex field reverts an incomplete value (as its blur does).
                    if this.hex.read(cx).focus_handle(cx).is_focused(window) {
                        this.sync_hex(window, cx);
                    }
                    window.focus(&this.root_focus.clone(), cx);
                }
            }))
            .capture_action(cx.listener(|_, _: &Escape, _, cx| {
                cx.stop_propagation();
                cx.emit(ColorPickerEvent::Dismiss);
            }))
            .on_key_down(cx.listener(|_, e: &KeyDownEvent, _, cx| {
                if e.keystroke.key == "escape" {
                    cx.stop_propagation();
                    cx.emit(ColorPickerEvent::Dismiss);
                }
            }))
            .child(area)
            .child(hue)
            .child(field)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const ZERO: Hsv = Hsv { h: 0., s: 0., v: 0. };

    #[test]
    fn hsv_round_trips_through_hex() {
        for rgb in [0x0e8c95, 0xf04e37, 0x1786d9, 0x7a3fe6, 0x6baa18, 0x123456, 0xfedcba] {
            assert_eq!(hsv_to_rgb(rgb_to_hsv(rgb, ZERO)), rgb, "{rgb:06x}");
        }
        assert_eq!(hsv_to_rgb(Hsv { h: 0., s: 1., v: 1. }), 0xff0000);
        assert_eq!(hsv_to_rgb(Hsv { h: 360., s: 1., v: 1. }), 0xff0000);
        assert_eq!(hsv_to_rgb(Hsv { h: 120., s: 1., v: 1. }), 0x00ff00);
        assert_eq!(hsv_to_rgb(Hsv { h: 240., s: 1., v: 0.5 }), 0x000080);
        let teal = rgb_to_hsv(0x0e8c95, ZERO);
        assert!((teal.h - 184.).abs() < 0.01 && (teal.s - 0.906).abs() < 0.001 && (teal.v - 0.584).abs() < 0.001, "{teal:?}");
    }

    #[test]
    fn grays_keep_the_previous_hue() {
        let prev = Hsv { h: 200., s: 0.7, v: 0.6 };
        assert_eq!(rgb_to_hsv(0x808080, prev), Hsv { h: 200., s: 0., v: 128. / 255. });
        assert_eq!(rgb_to_hsv(0xffffff, prev), Hsv { h: 200., s: 0., v: 1. });
        assert_eq!(rgb_to_hsv(0x000000, prev), Hsv { h: 200., s: 0.7, v: 0. });
    }
}
