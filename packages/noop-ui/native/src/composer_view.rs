//! The composer's stateless parts (`UnifiedChatComposer.tsx`): its theme colors, Radix popover
//! placement and box, the model popover's segmented control, the permission icons, the context
//! usage ring, the submit chord label and the toolbar's collapse layout.

use std::{cell::Cell, rc::Rc};

use gpui::{
    Anchor, AnyElement, Bounds, Hsla, InteractiveElement as _, IntoElement, ParentElement as _, Pixels, SharedString,
    Styled as _, Window, anchored, canvas, deferred, div, point, prelude::FluentBuilder as _,
    px,
};

use crate::{
    composer_model::PermissionMode,
    theme::{self, RADIUS_LG, RADIUS_SM, hex, zpx},
};

/// `--composer-focus`, the card's border while the field has focus.
pub fn composer_focus(cx: &gpui::App) -> Hsla {
    hex(match cx.try_global::<theme::ActiveTheme>().map(|t| t.0).unwrap_or_default() {
        theme::ThemeId::Light => 0xc9c9ca,
        theme::ThemeId::Dark => 0x686868,
        theme::ThemeId::Dim => 0x6c6d73,
        theme::ThemeId::Warm => 0xb7b1a6,
    })
}

/// `--text-icon` (`text-ink-icon`).
pub fn text_icon(cx: &gpui::App) -> Hsla {
    hex(match cx.try_global::<theme::ActiveTheme>().map(|t| t.0).unwrap_or_default() {
        theme::ThemeId::Light => 0x5f6064,
        theme::ThemeId::Dark => 0xbdbdbd,
        theme::ThemeId::Dim => 0xb1b2b6,
        theme::ThemeId::Warm => 0x555a58,
    })
}

/// Records an element's bounds after layout (a popover trigger, the footer).
pub fn probe(cell: Rc<Cell<Bounds<Pixels>>>) -> impl IntoElement {
    canvas(move |bounds, _, _| cell.set(bounds), |_, _, _, _| {}).absolute().top_0().left_0().size_full()
}

/// A Radix popover's placement: above its trigger (`side="top"`), aligned to the trigger's
/// start or end, `offset` CSS px away. Put it in a wrapper around the trigger.
pub fn above(content: impl IntoElement, end: bool, offset: f32) -> AnyElement {
    div()
        .absolute()
        .top_0()
        .size_0()
        .map(|d| if end { d.right_0() } else { d.left_0() })
        .child(deferred(
            anchored()
                .anchor(if end { Anchor::BottomRight } else { Anchor::BottomLeft })
                .offset(point(px(0.), -zpx(offset)))
                .snap_to_window_with_margin(zpx(8.))
                .child(content),
        ))
        .into_any_element()
}

/// `PopoverContent` / `DropdownMenuContent`: `rounded-lg border bg-popover shadow-lg`.
pub fn popover_box(cx: &gpui::App) -> gpui::Div {
    let t = theme::active(cx);
    div()
        .occlude()
        .flex()
        .flex_col()
        .rounded(zpx(RADIUS_LG))
        .border_1()
        .border_color(hex(t.line))
        .bg(hex(t.bg_raised))
        .text_color(hex(t.text))
        .shadow(theme::shadow_lg())
}

/// The segmented radiogroup of the model popover (`rounded-md bg-muted p-0.5`).
pub fn segment(id: SharedString, label: &str, on: bool, disabled: bool, cx: &gpui::App) -> gpui::Stateful<gpui::Div> {
    let t = theme::active(cx);
    let fg = hex(t.text);
    div()
        .id(id)
        .rounded(zpx(RADIUS_SM))
        .px_2()
        .py_0p5()
        .text_size(zpx(11.))
        .when(on, |d| d.bg(hex(t.bg_canvas)).font_weight(crate::theme::medium()).text_color(fg).shadow(theme::shadow_2xs()))
        .when(!on, |d| d.text_color(hex(t.muted)))
        .when(disabled, |d| d.opacity(0.45))
        .when(!disabled, |d| d.cursor_pointer().when(!on, |d| d.hover(move |s| s.text_color(fg))))
        .child(label.to_string())
}

pub fn permission_icon(mode: PermissionMode) -> &'static str {
    match mode {
        PermissionMode::AcceptEdits => "file-pen-line",
        PermissionMode::Auto => "shield-check",
        PermissionMode::FullAccess => "shield-alert",
        PermissionMode::Ask => "hand",
    }
}

/// `UnifiedContextUsageRing`'s ring: 16px, 2px stroke with round caps, a 25% track and the used
/// arc clockwise from the top, in the current text colour.
pub fn context_ring(percentage: f32) -> AnyElement {
    div()
        .size(zpx(16.))
        .child(
            canvas(
                |_, _, _| {},
                move |bounds, _, window, cx| {
                    let color = window.text_style().color;
                    let _ = cx;
                    let center = bounds.center();
                    let stroke = zpx(2.);
                    let radius = zpx(7.);
                    let arc = |from: f32, to: f32| {
                        let mut path = gpui::PathBuilder::stroke(stroke);
                        let steps = ((to - from) * 96.).ceil().max(1.) as usize;
                        for i in 0..=steps {
                            let angle = (from + (to - from) * i as f32 / steps as f32) * std::f32::consts::TAU - std::f32::consts::FRAC_PI_2;
                            let p = point(center.x + radius * angle.cos(), center.y + radius * angle.sin());
                            if i == 0 { path.move_to(p) } else { path.line_to(p) }
                        }
                        path.build().ok()
                    };
                    if let Some(track) = arc(0., 1.) {
                        window.paint_path(track, color.opacity(0.25));
                    }
                    let used = (percentage / 100.).clamp(0., 1.);
                    if used > 0. {
                        if let Some(path) = arc(0., used) {
                            window.paint_path(path, color);
                        }
                        // `strokeLinecap="round"`: a dot on each end of the arc.
                        for end in [0., used] {
                            let angle = end * std::f32::consts::TAU - std::f32::consts::FRAC_PI_2;
                            let c = point(center.x + radius * angle.cos(), center.y + radius * angle.sin());
                            let r = stroke / 2.;
                            window.paint_quad(gpui::fill(Bounds::new(point(c.x - r, c.y - r), gpui::size(stroke, stroke)), color).corner_radii(r));
                        }
                    }
                },
            )
            .size_full(),
        )
        .into_any_element()
}

/// `getSubmitChordShortcutLabel`.
pub fn chord_label() -> &'static str {
    if cfg!(target_os = "macos") { "⌘⏎" } else { "Ctrl+Enter" }
}

/// A composer toolbar control (`UnifiedComposerControl.id`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Ctl {
    Attach,
    Mode,
    Permission,
    Model,
    Context,
    Dictation,
    Cancel,
}

/// A toolbar control's side, `priority` (lower collapses first; `None` stays) and widths.
#[derive(Clone, Copy, Debug)]
pub struct ToolbarCtl {
    pub ctl: Ctl,
    pub left: bool,
    pub priority: Option<u8>,
    pub full: f32,
    pub compact: f32,
}

/// `UnifiedComposerToolbar`'s `measure`: (compact, hidden) for a row `width` wide (0: not laid
/// out yet, everything shows). Compact first; then the lowest priorities hide, the open
/// picker's control last.
pub fn toolbar_layout(controls: &[ToolbarCtl], primary: f32, open: bool, active: Option<Ctl>, width: f32) -> (bool, Vec<Ctl>) {
    if width <= 0. {
        return (false, Vec::new());
    }
    let z = |v: f32| f32::from(zpx(v));
    let (left_gap, right_gap, group_gap, more_w) = (z(2.), z(6.), z(8.), z(24.));
    let required = |compact: bool, hidden: &[Ctl]| {
        let shown = || controls.iter().filter(|c| !hidden.contains(&c.ctl));
        let leading = shown().filter(|c| c.left).count();
        let trailing = shown().filter(|c| !c.left).count();
        let more = !hidden.is_empty() || open;
        shown().map(|c| if compact { c.compact } else { c.full }).sum::<f32>()
            + primary
            + if more { more_w } else { 0. }
            + (leading + more as usize).saturating_sub(1) as f32 * left_gap
            + trailing as f32 * right_gap
            + if leading > 0 || more { group_gap } else { 0. }
    };
    if required(false, &[]) <= width {
        return (false, Vec::new());
    }
    let mut hidden = Vec::new();
    let mut candidates: Vec<&ToolbarCtl> = controls.iter().filter(|c| c.priority.is_some() && Some(c.ctl) != active).collect();
    candidates.sort_by_key(|c| c.priority);
    for c in candidates {
        if required(true, &hidden) <= width {
            break;
        }
        hidden.push(c.ctl);
    }
    (true, hidden)
}

/// The width of `text` in the UI font at `rem` rems, in window points.
pub fn text_width(window: &mut Window, text: &str, weight: gpui::FontWeight, rem: f32) -> f32 {
    let font = gpui::Font { weight, ..gpui::font(crate::ui_font()) };
    let size = window.rem_size() * rem;
    let run = gpui::TextRun { len: text.len(), font, color: gpui::black(), background_color: None, underline: None, strikethrough: None };
    f32::from(window.text_system().layout_line(text, size, &[run], None).width)
}

#[cfg(test)]
mod toolbar_tests {
    use super::*;

    fn ctl(ctl: Ctl, left: bool, priority: Option<u8>, full: f32, compact: f32) -> ToolbarCtl {
        ToolbarCtl { ctl, left, priority, full, compact }
    }

    #[test]
    fn toolbar_collapses_labels_then_hides_lowest_priority() {
        let controls = [
            ctl(Ctl::Attach, true, Some(6), 30., 30.),
            ctl(Ctl::Permission, true, Some(5), 160., 33.),
            ctl(Ctl::Model, false, None, 160., 33.),
            ctl(Ctl::Context, false, Some(0), 30., 30.),
        ];
        assert_eq!(toolbar_layout(&controls, 35., false, None, 0.), (false, vec![]));
        assert_eq!(toolbar_layout(&controls, 35., false, None, 600.), (false, vec![]));
        assert_eq!(toolbar_layout(&controls, 35., false, None, 300.), (true, vec![]));
        assert_eq!(toolbar_layout(&controls, 35., false, None, 180.), (true, vec![Ctl::Context]));
        // The open picker's control stays in the row.
        assert_eq!(toolbar_layout(&controls, 35., false, Some(Ctl::Context), 180.), (true, vec![Ctl::Permission]));
    }

    #[test]
    fn toolbar_hides_dictation_after_context_and_before_permission() {
        // `rightControls` order: model, context, dictation (priority 2).
        let controls = [
            ctl(Ctl::Attach, true, Some(6), 30., 30.),
            ctl(Ctl::Permission, true, Some(5), 160., 33.),
            ctl(Ctl::Model, false, None, 160., 33.),
            ctl(Ctl::Context, false, Some(0), 30., 30.),
            ctl(Ctl::Dictation, false, Some(2), 28., 28.),
        ];
        assert_eq!(toolbar_layout(&controls, 35., false, None, 300.), (true, vec![]));
        assert_eq!(toolbar_layout(&controls, 35., false, None, 215.), (true, vec![Ctl::Context]));
        assert_eq!(toolbar_layout(&controls, 35., false, None, 200.), (true, vec![Ctl::Context, Ctl::Dictation]));
        assert_eq!(toolbar_layout(&controls, 35., false, None, 160.), (true, vec![Ctl::Context, Ctl::Dictation, Ctl::Permission]));
    }
}
