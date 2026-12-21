//! gpui-component controls at TS sizes under Desktop's zoom (`theme::ZOOM`).
//!
//! gpui-component's Switch draws its track in absolute px, so it stays unzoomed; `Switch` here
//! is the TS one (`ui/switch.tsx`: `h-5 w-9`, a `size-4` thumb) in zoomed lengths. Buttons and
//! inputs size in rems (already zoomed) but one step smaller than TS's shadcn sizes;
//! `TsButton` / `TsInput` give them the TS heights, padding and text.

use std::rc::Rc;

use gpui::{App, ElementId, InteractiveElement, IntoElement, ParentElement, RenderOnce, SharedString, StatefulInteractiveElement, Styled, Window, div, prelude::FluentBuilder};
use gpui_component::{ActiveTheme, Sizable, Size, button::Button, input::Input};

use crate::theme::zpx;

type OnClick = Rc<dyn Fn(&bool, &mut Window, &mut App)>;

/// TS `Switch`: a 36 x 20 track (`.small()`: 28 x 16; `.scale(0.9)` for `scale-90`), in CSS px.
#[derive(IntoElement)]
pub struct Switch {
    id: ElementId,
    checked: bool,
    disabled: bool,
    scale: f32,
    tooltip: Option<SharedString>,
    on_click: Option<OnClick>,
}

impl Switch {
    pub fn new(id: impl Into<ElementId>) -> Self {
        Switch { id: id.into(), checked: false, disabled: false, scale: 1., tooltip: None, on_click: None }
    }

    pub fn checked(mut self, checked: bool) -> Self {
        self.checked = checked;
        self
    }

    pub fn disabled(mut self, disabled: bool) -> Self {
        self.disabled = disabled;
        self
    }

    /// gpui-component's small switch (28 x 16), kept where the port used it.
    pub fn small(mut self) -> Self {
        self.scale = 28. / 36.;
        self
    }

    /// TS `scale-90`.
    pub fn scale(mut self, scale: f32) -> Self {
        self.scale = scale;
        self
    }

    pub fn tooltip(mut self, tooltip: impl Into<SharedString>) -> Self {
        self.tooltip = Some(tooltip.into());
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
        let s = self.scale;
        let (w, h, thumb, inset) = (36. * s, 20. * s, 16. * s, 2. * s);
        let theme = cx.theme();
        let track: gpui::Background = if self.checked { theme.tokens.primary.into() } else { theme.tokens.switch.into() };
        let thumb_bg: gpui::Background = theme.tokens.switch_thumb.into();
        let (checked, disabled) = (self.checked, self.disabled);
        div()
            .id(self.id)
            .flex_none()
            .w(zpx(w))
            .h(zpx(h))
            .p(zpx(inset))
            .rounded_full()
            .bg(track)
            .when(disabled, |d| d.opacity(0.5))
            .when(!disabled, |d| d.cursor_pointer())
            .child(div().size(zpx(thumb)).rounded_full().bg(thumb_bg).when(checked, |d| d.ml(zpx(w - thumb - 2. * inset))))
            .when_some(self.tooltip, |d, text| d.tooltip(move |window, cx| gpui_component::tooltip::Tooltip::new(text.clone()).build(window, cx)))
            .when_some(self.on_click.filter(|_| !disabled), |d, on_click| {
                d.on_click(move |_, window, cx| {
                    cx.stop_propagation();
                    on_click(&!checked, window, cx)
                })
            })
    }
}

/// shadcn `Button` sizes (`ui/button.tsx`) on gpui-component's Button.
pub trait TsButton: Sized {
    /// `xs`: `h-6 px-2 text-[11px]`.
    fn ts_xs(self) -> Self;
    /// `sm`: `h-7 px-2.5 text-xs`.
    fn ts_sm(self) -> Self;
    /// `default`: `h-8 px-3 text-xs`.
    fn ts_md(self) -> Self;
    /// `icon-sm`: `size-7`.
    fn ts_icon_sm(self) -> Self;
}

impl TsButton for Button {
    fn ts_xs(self) -> Self {
        self.with_size(Size::Small).h_6().px_2().text_size(zpx(11.))
    }

    fn ts_sm(self) -> Self {
        self.with_size(Size::Small).h_7().px_2p5().text_xs()
    }

    fn ts_md(self) -> Self {
        self.with_size(Size::Small).h_8().px_3().text_xs()
    }

    fn ts_icon_sm(self) -> Self {
        // A custom `Size` would also scale the icon; keep the small icon in a 28px box.
        self.with_size(Size::Small).w(zpx(28.)).h(zpx(28.))
    }
}

/// shadcn `Input` (`h-8 text-xs`) on gpui-component's Input.
pub trait TsInput: Sized {
    fn ts(self) -> Self;
}

impl TsInput for Input {
    fn ts(self) -> Self {
        self.with_size(Size::Medium).text_xs()
    }
}
