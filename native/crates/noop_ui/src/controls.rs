//! The TS `ui/*` controls (`packages/desktop/src/renderer/components/ui`, the same in
//! `unified-chat-ui`) at their CSS sizes under Desktop's zoom (`theme::zpx`).
//!
//! `Button`, `Switch`, `Checkbox` and the small helpers draw themselves. Text fields keep
//! gpui-component's `Input` / `Textarea` (they own the editor) and take the TS look from
//! `TsInput::ts`.

use crate::theme::TextSize as _;
use std::rc::Rc;

use gpui::{
    AnyElement, App, BoxShadow, ClickEvent, Div, ElementId, FocusHandle, Hsla, InteractiveElement, Interactivity, IntoElement,
    MouseButton, ParentElement, RenderOnce, SharedString, Stateful, StatefulInteractiveElement, StyleRefinement,
    Styled, Window, div, prelude::FluentBuilder, px, relative,
};
use gpui_component::{Icon, Selectable, StyledExt as _, input::{Input, Textarea}, tooltip::Tooltip};

use crate::{
    assets::{icon, spin},
    theme::{self, RADIUS_LG, RADIUS_MD, RADIUS_SM, hex, hexa, zpx},
};

type OnClick = Rc<dyn Fn(&ClickEvent, &mut Window, &mut App)>;
type OnToggle = Rc<dyn Fn(&bool, &mut Window, &mut App)>;

/// `buttonVariants` `variant`; `Select` is `SelectTrigger`.
#[derive(Clone, Copy, PartialEq, Eq, Default)]
pub enum Variant {
    #[default]
    Default,
    Destructive,
    Outline,
    Secondary,
    Ghost,
    Link,
    Select,
    /// `strong`: `bg-foreground text-background hover:bg-foreground/85`.
    Strong,
    /// `soft`: `bg-accent text-foreground hover:bg-border`.
    Soft,
    /// `soft-destructive`: `bg-danger-soft text-destructive-foreground hover:bg-danger-soft/70`.
    SoftDestructive,
}

/// `buttonVariants` `size`.
#[derive(Clone, Copy, PartialEq, Eq, Default)]
pub enum BtnSize {
    #[default]
    Default,
    Xs,
    Sm,
    Lg,
    /// `icon`: 32px square.
    Icon,
    /// `icon-xs`: 24px square.
    IconXs,
    /// `icon-sm`: 28px square.
    IconSm,
    /// `pill`: `h-9 rounded-full px-4 text-[13px]`, 16px icons.
    Pill,
    /// `pill-sm`: `h-8 rounded-full px-3.5 text-[13px]`.
    PillSm,
    /// `icon-pill`: 36px circle, 18px icons.
    IconPill,
}

/// TS `Button` (`ui/button.tsx`); `select_trigger` builds `SelectTrigger` on it.
#[derive(IntoElement)]
pub struct Button {
    id: ElementId,
    base: Stateful<Div>,
    variant: Variant,
    size: BtnSize,
    label: Option<SharedString>,
    icon: Option<Icon>,
    icon_size: Option<f32>,
    spinning: bool,
    children: Vec<AnyElement>,
    disabled: bool,
    selected: bool,
    tooltip: Option<SharedString>,
    on_click: Option<OnClick>,
    hover: Option<Box<dyn FnOnce(StyleRefinement) -> StyleRefinement>>,
    focus: Option<FocusHandle>,
}

impl Button {
    pub fn new(id: impl Into<ElementId>) -> Self {
        let id = id.into();
        Button {
            base: div().id(id.clone()),
            id,
            variant: Variant::Default,
            size: BtnSize::Default,
            label: None,
            icon: None,
            icon_size: None,
            spinning: false,
            children: Vec::new(),
            disabled: false,
            selected: false,
            tooltip: None,
            on_click: None,
            hover: None,
            focus: None,
        }
    }

    /// A focus handle the owner keeps (to focus the button, as TS `autoFocus` does).
    pub fn track_focus(mut self, focus: &FocusHandle) -> Self {
        self.focus = Some(focus.clone());
        self
    }

    pub fn destructive(mut self) -> Self {
        self.variant = Variant::Destructive;
        self
    }
    pub fn outline(mut self) -> Self {
        self.variant = Variant::Outline;
        self
    }
    pub fn secondary(mut self) -> Self {
        self.variant = Variant::Secondary;
        self
    }
    pub fn ghost(mut self) -> Self {
        self.variant = Variant::Ghost;
        self
    }
    pub fn link(mut self) -> Self {
        self.variant = Variant::Link;
        self
    }
    pub fn strong(mut self) -> Self {
        self.variant = Variant::Strong;
        self
    }
    pub fn soft(mut self) -> Self {
        self.variant = Variant::Soft;
        self
    }
    pub fn soft_destructive(mut self) -> Self {
        self.variant = Variant::SoftDestructive;
        self
    }
    pub fn pill(mut self) -> Self {
        self.size = BtnSize::Pill;
        self
    }
    pub fn pill_sm(mut self) -> Self {
        self.size = BtnSize::PillSm;
        self
    }
    pub fn icon_pill(mut self) -> Self {
        self.size = BtnSize::IconPill;
        self
    }

    /// `h-6 px-2 text-[11px]`, 6px radius, 12px icons.
    pub fn xs(mut self) -> Self {
        self.size = BtnSize::Xs;
        self
    }
    /// `h-7 px-2.5`.
    pub fn sm(mut self) -> Self {
        self.size = BtnSize::Sm;
        self
    }
    /// `h-9 px-4 text-sm`.
    pub fn lg(mut self) -> Self {
        self.size = BtnSize::Lg;
        self
    }
    /// `size="icon"`: 32px.
    pub fn icon_md(mut self) -> Self {
        self.size = BtnSize::Icon;
        self
    }
    /// `size="icon-xs"`: 24px, 6px radius.
    pub fn icon_xs(mut self) -> Self {
        self.size = BtnSize::IconXs;
        self
    }
    /// `size="icon-sm"`: 28px.
    pub fn icon_sm(mut self) -> Self {
        self.size = BtnSize::IconSm;
        self
    }

    pub fn label(mut self, label: impl Into<SharedString>) -> Self {
        self.label = Some(label.into());
        self
    }

    /// Drawn before the label at the size's icon size (`size-3.5`, `size-3` for `xs`).
    pub fn icon(mut self, icon: Icon) -> Self {
        self.icon = Some(icon);
        self
    }

    /// An explicit icon size in CSS px (`[&_svg]:size-4` and the like).
    pub fn icon_size(mut self, css: f32) -> Self {
        self.icon_size = Some(css);
        self
    }

    /// TS `animate-spin` on the icon.
    pub fn spinning(mut self, spinning: bool) -> Self {
        self.spinning = spinning;
        self
    }

    pub fn disabled(mut self, disabled: bool) -> Self {
        self.disabled = disabled;
        self
    }

    /// The TS `title`: a tooltip.
    pub fn tooltip(mut self, tooltip: impl Into<SharedString>) -> Self {
        self.tooltip = Some(tooltip.into());
        self
    }

    pub fn on_click(mut self, handler: impl Fn(&ClickEvent, &mut Window, &mut App) + 'static) -> Self {
        self.on_click = Some(Rc::new(handler));
        self
    }

    /// Extra `hover:` classes on top of the variant's.
    pub fn hover(mut self, f: impl FnOnce(StyleRefinement) -> StyleRefinement + 'static) -> Self {
        self.hover = Some(Box::new(f));
        self
    }
}

impl Styled for Button {
    fn style(&mut self) -> &mut StyleRefinement {
        self.base.style()
    }
}

impl InteractiveElement for Button {
    fn interactivity(&mut self) -> &mut Interactivity {
        self.base.interactivity()
    }
}

impl ParentElement for Button {
    fn extend(&mut self, elements: impl IntoIterator<Item = AnyElement>) {
        self.children.extend(elements)
    }
}

impl Selectable for Button {
    fn selected(mut self, selected: bool) -> Self {
        self.selected = selected;
        self
    }

    fn is_selected(&self) -> bool {
        self.selected
    }
}

impl gpui_component::menu::DropdownMenu for Button {}

impl RenderOnce for Button {
    fn render(self, window: &mut Window, cx: &mut App) -> impl IntoElement {
        let t = theme::active(cx);
        let Button { id, mut base, variant, size, label, icon, icon_size, spinning, children, disabled, selected: _, tooltip, on_click, hover, focus } = self;
        let instance = std::mem::take(base.style());
        let focus = focus.unwrap_or_else(|| window.use_keyed_state(id.clone(), cx, |_, cx| cx.focus_handle()).read(cx).clone());

        // (height, padding x, text px, icon px, radius, gap); `None` height: a square.
        let square = |side: f32, radius: f32| (side, 0., 12., 14., radius, 6.);
        let (side, pad_x, text, icon_px, radius, gap) = match size {
            BtnSize::Default => (32., 12., 12., 14., RADIUS_MD, 6.),
            BtnSize::Xs => (24., 8., 11., 12., RADIUS_SM, 4.),
            BtnSize::Sm => (28., 10., 12., 14., RADIUS_MD, 6.),
            BtnSize::Lg => (36., 16., 14., 14., RADIUS_MD, 6.),
            BtnSize::Icon => square(32., RADIUS_MD),
            BtnSize::IconXs => square(24., RADIUS_SM),
            BtnSize::IconSm => square(28., RADIUS_MD),
            BtnSize::Pill => (36., 16., 13., 16., 9999., 6.),
            BtnSize::PillSm => (32., 14., 13., 14., 9999., 6.),
            BtnSize::IconPill => (36., 0., 12., 18., 9999., 6.),
        };
        let is_square = matches!(size, BtnSize::Icon | BtnSize::IconXs | BtnSize::IconSm | BtnSize::IconPill);
        let pad_x = if variant == Variant::Select && !is_square { 10. } else { pad_x };

        let (bg, fg, border, shadow): (Option<Hsla>, Hsla, Option<Hsla>, bool) = match variant {
            Variant::Default => (Some(hex(t.coral)), hex(t.text_on_accent), None, true),
            Variant::Destructive => (Some(hex(t.danger)), gpui::white(), None, true),
            Variant::Outline => (Some(hex(t.bg_raised)), hex(t.text_secondary), Some(hex(t.line)), true),
            Variant::Secondary => (Some(hex(t.bg_hover)), hex(t.text), Some(hex(t.line_soft)), false),
            Variant::Ghost => (None, hex(t.muted), None, false),
            Variant::Link => (None, hex(t.coral), None, false),
            Variant::Select => (Some(hex(t.bg_field)), hex(t.text), Some(hex(t.line)), true),
            Variant::Strong => (Some(hex(t.text)), hex(t.bg_canvas), None, false),
            Variant::Soft => (Some(hex(t.bg_hover)), hex(t.text), None, false),
            Variant::SoftDestructive => (Some(hexa(t.danger_soft)), hex(t.danger_foreground), None, false),
        };

        let icon_el = icon.map(|i| {
            let i = i.size(zpx(icon_size.unwrap_or(icon_px)));
            if spinning { spin(i, ElementId::Name(format!("spin-{id:?}").into())) } else { i.into_any_element() }
        });
        let interactive = !disabled;
        // `focus-visible:ring-[3px]`: after keyboard navigation, not on a dialog's initial focus.
        // A spread shadow would show through a ghost button's clear fill (GPUI draws shadows under
        // the element too), so the ring is a border just outside it.
        let ring = interactive && window.last_input_was_keyboard() && crate::dialog::keyboard_focused(&focus, window);
        let ring_el = ring.then(|| {
            let o = zpx(3.);
            div().absolute().top(-o).left(-o).right(-o).bottom(-o).rounded(zpx(radius) + o).border(o).border_color(hex(t.coral).opacity(0.4))
        });

        base.flex()
            .flex_none()
            .flex_row()
            .items_center()
            .justify_center()
            .when(variant == Variant::Select, |d| d.justify_between())
            .gap(zpx(gap))
            .h(zpx(side))
            .when(is_square, |d| d.w(zpx(side)))
            .when(!is_square, |d| d.px(zpx(pad_x)))
            .rounded(zpx(radius))
            .text_size(zpx(text))
            .line_height(relative(1.25))
            .font_weight(crate::theme::medium())
            .whitespace_nowrap()
            .text_color(fg)
            .when_some(bg, |d, bg| d.bg(bg))
            .when_some(border, |d, c| d.border_1().border_color(c))
            .when(shadow, |d| d.shadow(theme::shadow_2xs()))
            .when(disabled, |d| d.opacity(0.5))
            .refine_style(&instance)
            .when(interactive, |d| {
                let (coral, faint, hover_bg, text) = (hex(t.coral), hex(t.faint), hex(t.bg_hover), hex(t.text));
                let (danger, line, fg, danger_soft) = (hex(t.danger), hex(t.line), hex(t.text), hexa(t.danger_soft));
                d.cursor_pointer()
                    .hover(move |s| {
                        let s = match variant {
                            Variant::Default => s.bg(coral.opacity(0.9)),
                            Variant::Destructive => s.bg(danger.opacity(0.9)),
                            Variant::Outline => s.border_color(faint).bg(hover_bg).text_color(text),
                            Variant::Secondary => s.bg(hover_bg.opacity(0.8)),
                            Variant::Ghost => s.bg(hover_bg).text_color(text),
                            Variant::Link => s.underline(),
                            Variant::Select => s.bg(hover_bg.opacity(0.5)),
                            Variant::Strong => s.bg(fg.opacity(0.85)),
                            Variant::Soft => s.bg(line),
                            Variant::SoftDestructive => s.bg(danger_soft.opacity(danger_soft.a * 0.7)),
                        };
                        match hover {
                            Some(f) => f(s),
                            None => s,
                        }
                    })
                    .track_focus(&focus)
                    .tab_index(0)
                    .when(ring, move |d| d.border_color(coral))
                    .on_mouse_down(MouseButton::Left, |_, window, cx| {
                        // A press must not move focus (Radix and the browser keep it in the field).
                        window.prevent_default();
                        gpui_component::GlobalState::suppress_text_selection(cx);
                    })
                    .when_some(on_click, |d, on_click| d.on_click(move |e, window, cx| on_click(e, window, cx)))
            })
            .when_some(tooltip, |d, text| d.tooltip(move |window, cx| Tooltip::new(text.clone()).build(window, cx)))
            .children(icon_el)
            .when_some(label, |d, label| d.child(div().min_w_0().overflow_hidden().text_ellipsis().child(label)))
            .children(children)
            .when_some(ring_el, |d, ring| d.relative().child(ring))
    }
}

/// TS `SelectTrigger` (`ui/select.tsx`, `size="default"`): `h-8 px-2.5 bg-field`, the value
/// (muted while it is a placeholder) and a 14px chevron at 60% opacity. Open its menu with
/// `DropdownMenu::dropdown_menu`.
pub fn select_trigger(id: impl Into<ElementId>, value: impl Into<SharedString>, placeholder: bool, cx: &App) -> Button {
    let t = theme::active(cx);
    let mut b = Button { variant: Variant::Select, ..Button::new(id) };
    b = b.font_weight(gpui::FontWeight::NORMAL);
    b.child(div().min_w_0().overflow_hidden().text_ellipsis().when(placeholder, |d| d.text_color(hex(t.muted))).child(value.into()))
        .child(icon("chevron-down").text_color(hex(t.muted)).opacity(0.6))
}

/// TS `Switch` (`ui/switch.tsx`): a 36 x 20 track with a 16px thumb; `.scale()` for `scale-*`.
#[derive(IntoElement)]
pub struct Switch {
    id: ElementId,
    checked: bool,
    disabled: bool,
    scale: f32,
    on_click: Option<OnToggle>,
}

impl Switch {
    pub fn new(id: impl Into<ElementId>) -> Self {
        Switch { id: id.into(), checked: false, disabled: false, scale: 1., on_click: None }
    }

    pub fn checked(mut self, checked: bool) -> Self {
        self.checked = checked;
        self
    }

    pub fn disabled(mut self, disabled: bool) -> Self {
        self.disabled = disabled;
        self
    }

    /// TS `scale-90` and the like.
    pub fn scale(mut self, scale: f32) -> Self {
        self.scale = scale;
        self
    }

    /// Called with the requested value; the owner stores it and renders again.
    pub fn on_click(mut self, handler: impl Fn(&bool, &mut Window, &mut App) + 'static) -> Self {
        self.on_click = Some(Rc::new(handler));
        self
    }
}

impl RenderOnce for Switch {
    fn render(self, _: &mut Window, cx: &mut App) -> impl IntoElement {
        let t = theme::active(cx);
        let s = self.scale;
        let (w, h, thumb, inset) = (36. * s, 20. * s, 16. * s, 2. * s);
        let track = if self.checked { hex(t.coral) } else { hex(t.faint).opacity(0.55) };
        let (checked, disabled) = (self.checked, self.disabled);
        div()
            .id(self.id)
            .flex_none()
            .w(zpx(w))
            .h(zpx(h))
            .p(zpx(inset))
            .rounded_full()
            .bg(track)
            .shadow(theme::shadow_2xs())
            .when(disabled, |d| d.opacity(0.5))
            .when(!disabled, |d| d.cursor_pointer())
            .child(
                div()
                    .size(zpx(thumb))
                    .rounded_full()
                    .bg(gpui::white())
                    .shadow(vec![BoxShadow::new(px(0.), px(1.), gpui::hsla(0., 0., 0., 0.05)).blur_radius(zpx(2.))])
                    .when(checked, |d| d.ml(zpx(w - thumb - 2. * inset))),
            )
            .when_some(self.on_click.filter(|_| !disabled), |d, on_click| {
                d.on_click(move |_, window, cx| {
                    cx.stop_propagation();
                    on_click(&!checked, window, cx)
                })
            })
    }
}

/// A `<label>` around a `Switch` (given no `on_click`): a press anywhere in `row` toggles it.
pub fn switch_label(row: Stateful<Div>, checked: bool, disabled: bool, on_toggle: impl Fn(&bool, &mut Window, &mut App) + 'static) -> Stateful<Div> {
    row.when(!disabled, |r| r.cursor_pointer().on_click(move |_, window, cx| on_toggle(&!checked, window, cx)))
}

/// A native `<input type="checkbox" class="size-3.5 accent-primary">` in a `<label>`: the
/// label text toggles it too.
#[derive(IntoElement)]
pub struct Checkbox {
    id: ElementId,
    checked: bool,
    disabled: bool,
    label: Option<AnyElement>,
    on_click: Option<OnToggle>,
}

impl Checkbox {
    pub fn new(id: impl Into<ElementId>) -> Self {
        Checkbox { id: id.into(), checked: false, disabled: false, label: None, on_click: None }
    }

    pub fn checked(mut self, checked: bool) -> Self {
        self.checked = checked;
        self
    }

    pub fn disabled(mut self, disabled: bool) -> Self {
        self.disabled = disabled;
        self
    }

    pub fn label(mut self, label: impl IntoElement) -> Self {
        self.label = Some(label.into_any_element());
        self
    }

    pub fn on_click(mut self, handler: impl Fn(&bool, &mut Window, &mut App) + 'static) -> Self {
        self.on_click = Some(Rc::new(handler));
        self
    }
}

impl RenderOnce for Checkbox {
    fn render(self, _: &mut Window, cx: &mut App) -> impl IntoElement {
        let t = theme::active(cx);
        let (checked, disabled) = (self.checked, self.disabled);
        let bx = div()
            .flex_none()
            .size(zpx(14.))
            .rounded(zpx(3.))
            .flex()
            .items_center()
            .justify_center()
            .map(|d| if checked { d.bg(hex(t.coral)) } else { d.border_1().border_color(hex(t.faint)).bg(hex(t.bg_field)) })
            .when(checked, |d| d.child(icon("check").size(zpx(11.)).text_color(hex(t.text_on_accent))));
        div()
            .id(self.id)
            .flex()
            .flex_row()
            .items_center()
            .gap_2()
            .min_w_0()
            .when(disabled, |d| d.opacity(0.5))
            .when(!disabled, |d| d.cursor_pointer())
            .child(bx)
            .children(self.label)
            .when_some(self.on_click.filter(|_| !disabled), |d, on_click| {
                d.on_click(move |_, window, cx| {
                    cx.stop_propagation();
                    on_click(&!checked, window, cx)
                })
            })
    }
}

/// TS `Input` / `Textarea` looks on gpui-component's fields.
pub trait TsInput: Sized {
    /// `Input`: `h-8 px-2.5 py-1 text-xs bg-field border-input shadow-2xs rounded-md`;
    /// `Textarea`: the same with `px-2.5 py-2`. Override the height after for `h-7` / `h-6`.
    fn ts(self, cx: &App) -> Self;
    /// `aria-invalid`: a destructive border.
    fn invalid(self, invalid: bool, cx: &App) -> Self;
}

fn field_look<S: Styled>(s: S, cx: &App) -> S {
    let t = theme::active(cx);
    s.t_xs().bg(hex(t.bg_field)).border_1().border_color(hex(t.line)).rounded(zpx(RADIUS_MD)).shadow(theme::shadow_2xs())
}

impl TsInput for Input {
    fn ts(self, cx: &App) -> Self {
        field_look(self, cx).h(zpx(32.)).px(zpx(10.)).py(zpx(4.))
    }

    fn invalid(self, invalid: bool, cx: &App) -> Self {
        let t = theme::active(cx);
        self.when(invalid, |s| s.border_color(hex(t.danger)))
    }
}

impl TsInput for Textarea {
    fn ts(self, cx: &App) -> Self {
        field_look(self, cx).px(zpx(10.)).py(zpx(8.)).line_height(zpx(16.))
    }

    fn invalid(self, invalid: bool, cx: &App) -> Self {
        let t = theme::active(cx);
        self.when(invalid, |s| s.border_color(hex(t.danger)))
    }
}

/// `badgeVariants`.
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum BadgeVariant {
    Default,
    Secondary,
    Outline,
    Destructive,
}

/// TS `Badge`: `rounded-full border px-2 py-0.5 text-[11px] font-medium`.
pub fn badge(variant: BadgeVariant, text: impl Into<SharedString>, cx: &App) -> Div {
    let t = theme::active(cx);
    let (bg, fg, border) = match variant {
        BadgeVariant::Default => (hex(t.coral), hex(t.text_on_accent), gpui::transparent_black()),
        BadgeVariant::Secondary => (hex(t.bg_hover), hex(t.text), hex(t.line_soft)),
        BadgeVariant::Outline => (hex(t.bg_raised), hex(t.text_secondary), hex(t.line)),
        BadgeVariant::Destructive => (hexa(t.danger_soft), hex(t.danger), hexa(t.danger_border)),
    };
    div()
        .flex_none()
        .flex()
        .flex_row()
        .items_center()
        .gap_1()
        .px_2()
        .py_0p5()
        .rounded_full()
        .border_1()
        .border_color(border)
        .bg(bg)
        .text_color(fg)
        .text_size(zpx(11.))
        .font_weight(crate::theme::medium())
        .whitespace_nowrap()
        .child(text.into())
}

/// TS `Alert` + `AlertDescription` (`ui/alert.tsx`): `rounded-lg border px-3.5 py-2.5 text-xs`,
/// an optional 16px icon column, the description `leading-relaxed text-ink-secondary`.
pub fn alert(destructive: bool, icon_name: Option<&str>, description: impl IntoElement, cx: &App) -> Div {
    let t = theme::active(cx);
    div()
        .flex()
        .flex_row()
        .items_start()
        .gap(zpx(10.))
        .px(zpx(14.))
        .py(zpx(10.))
        .rounded(zpx(RADIUS_LG))
        .border_1()
        .t_xs()
        .map(|d| {
            if destructive {
                d.border_color(hexa(t.danger_border)).bg(hexa(t.danger_soft)).text_color(hex(t.danger_foreground))
            } else {
                d.border_color(hex(t.line)).bg(hex(t.bg_raised)).text_color(hex(t.text))
            }
        })
        .when_some(icon_name, |d, name| {
            d.child(icon(name).size(zpx(16.)).mt(zpx(2.)).text_color(if destructive { hex(t.danger) } else { hex(t.text) }))
        })
        .child(div().flex_1().min_w_0().line_height(relative(1.625)).text_color(hex(t.text_secondary)).child(description))
}

/// TS `TabsList` (default variant): `h-8 rounded-md border bg-field p-0.5`.
pub fn tabs_list(cx: &App) -> Div {
    let t = theme::active(cx);
    div().flex().flex_row().items_center().h(zpx(32.)).p(zpx(2.)).rounded(zpx(RADIUS_MD)).border_1().border_color(hex(t.line)).bg(hex(t.bg_field))
}

/// TS `TabsTrigger` in a default list: `h-full flex-1 rounded-sm px-2.5 py-1 text-xs
/// font-medium`, muted; active `bg-card text-foreground shadow-2xs`.
pub fn tab_trigger(id: impl Into<ElementId>, icon_name: Option<&'static str>, label: impl Into<SharedString>, active: bool, cx: &App) -> Stateful<Div> {
    let t = theme::active(cx);
    let text = hex(t.text);
    div()
        .id(id)
        .flex_1()
        .h_full()
        .flex()
        .items_center()
        .justify_center()
        .gap_1p5()
        .px(zpx(10.))
        .py(zpx(4.))
        .rounded(zpx(RADIUS_SM))
        .t_xs()
        .font_weight(crate::theme::medium())
        .whitespace_nowrap()
        .cursor_pointer()
        .map(|d| if active { d.bg(hex(t.bg_raised)).text_color(text).shadow(theme::shadow_2xs()) } else { d.text_color(hex(t.muted)).hover(move |s| s.text_color(text)) })
        .children(icon_name.map(|n| icon(n).size(zpx(14.))))
        .child(label.into())
}

/// TS `ToggleGroup`: `rounded-lg border bg-muted p-1 gap-0.5`.
pub fn toggle_group(cx: &App) -> Div {
    let t = theme::active(cx);
    div().flex().flex_row().items_center().gap_0p5().p_1().rounded(zpx(RADIUS_LG)).border_1().border_color(hex(t.line)).bg(hex(t.bg_panel))
}

/// TS `ToggleGroupItem` at `size="sm"` (`h-7 min-w-7 text-[11px]`, `rounded-md px-3`): muted,
/// hover `bg-accent text-foreground`; on `bg-coral-soft text-primary ring-1 ring-coral-border
/// shadow-2xs`.
pub fn toggle_item(id: impl Into<ElementId>, label: impl Into<SharedString>, on: bool, cx: &App) -> Stateful<Div> {
    let t = theme::active(cx);
    let (hover_bg, text) = (hex(t.bg_hover), hex(t.text));
    div()
        .id(id)
        .flex()
        .flex_row()
        .items_center()
        .justify_center()
        .gap(zpx(6.))
        .h(zpx(28.))
        .min_w(zpx(28.))
        .px(zpx(12.))
        .rounded(zpx(RADIUS_MD))
        .text_size(zpx(11.))
        .font_weight(crate::theme::medium())
        .whitespace_nowrap()
        .cursor_pointer()
        .map(|d| {
            if on {
                let mut shadow = theme::shadow_2xs();
                shadow.push(BoxShadow::new(px(0.), px(0.), hexa(t.coral_border)).spread_radius(px(1.)));
                // GPUI draws shadows under the element too (CSS only outside it): an opaque fill,
                // `bg-coral-soft` over the group's `bg-muted`, keeps the ring from tinting it.
                d.bg(hex(t.bg_panel).blend(hexa(t.coral_soft))).text_color(hex(t.coral)).shadow(shadow)
            } else {
                d.text_color(hex(t.muted)).hover(move |s| s.bg(hover_bg).text_color(text))
            }
        })
        .child(label.into())
}

/// TS `DropdownMenuItem` (`ui/dropdown-menu.tsx`): `text-xs` (16px line) in a `py-1.5` row, 28px
/// tall. gpui-component's own rows are `text-sm` at a fixed 26px, so every menu row is this
/// element row instead.
pub fn menu_item(label: impl Into<SharedString>) -> gpui_component::menu::PopupMenuItem {
    menu_row(label, false, false)
}

/// `menu_item` in the danger colour (`variant="destructive"`), or with the trailing
/// external-link icon of a link row.
pub fn menu_row(label: impl Into<SharedString>, danger: bool, link: bool) -> gpui_component::menu::PopupMenuItem {
    menu_row_edges(label, danger, link, false, false)
}

/// `menu_row` with 1px more above (`top`) or below (`bottom`). PopupMenu rows are 26px with a 2px
/// gap (a 28px pitch); next to the menu's padding or a separator TS has a full 28px row, so a row
/// there takes the missing 1px back (a 3-item `p-1` menu is 94px tall, as in TS).
pub fn menu_row_edges(
    label: impl Into<SharedString>,
    danger: bool,
    link: bool,
    top: bool,
    bottom: bool,
) -> gpui_component::menu::PopupMenuItem {
    let label = label.into();
    gpui_component::menu::PopupMenuItem::element(move |_, cx| {
        let t = theme::active(cx);
        div()
            .flex_1()
            .min_w_0()
            .flex()
            .flex_row()
            .items_center()
            .gap(zpx(6.))
            // `py-1.5 text-xs`: a 28px pitch. PopupMenu puts `gap_y_0p5` (2pt) between rows.
            .py(zpx(6.) - px(1.))
            .when(top, |d| d.mt(zpx(1.)))
            .when(bottom, |d| d.mb(zpx(1.)))
            .text_size(zpx(12.))
            .line_height(zpx(16.))
            .when(danger, |d| d.text_color(hex(t.danger)))
            .child(div().flex_1().min_w_0().overflow_hidden().whitespace_nowrap().text_ellipsis().child(label.clone()))
            .when(link, |d| d.child(icon("external-link").size(zpx(12.)).flex_none().text_color(hex(t.muted))))
    })
}

/// A `.ts()` textarea's placeholder, wrapped as TS textareas wrap it (the editor draws its own on
/// one line and cuts it off): put it over the textarea in a `relative` box; it is drawn only
/// while the field is empty and takes no pointer events. `size` / `line` in CSS px.
pub fn textarea_placeholder(
    state: &gpui::Entity<gpui_component::input::TextareaState>,
    text: impl Into<SharedString>,
    size: f32,
    line: f32,
    cx: &App,
) -> Option<Div> {
    let t = theme::active(cx);
    state.read(cx).value().is_empty().then(|| {
        div()
            .absolute()
            .top_0()
            .left_0()
            .right_0()
            .px(zpx(10.))
            .py(zpx(8.))
            .text_size(zpx(size))
            .line_height(zpx(line))
            .text_color(hex(t.muted))
            .child(text.into())
    })
}
