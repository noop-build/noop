//! The TS dialogs' shell (Radix `DialogPrimitive.Overlay` + `Content`): a dimmed backdrop
//! and a `rounded-xl border bg-card shadow-2xl` card `w-[min(N,calc(100vw-32px))]`, centred.
//! A backdrop press closes it through `on_close` (left out while TS refuses to close, e.g.
//! while saving); Esc is routed to the same close by `NoopApp::close_dialog`. Tailwind's
//! `backdrop-blur-[1px]` has no GPUI counterpart.

use std::{rc::Rc, time::Duration};

use gpui::{
    Animation, AnimationExt as _, AnyElement, App, Div, InteractiveElement, IntoElement, MouseButton, MouseDownEvent, ParentElement, RenderOnce,
    Stateful, Styled, Window, div, prelude::FluentBuilder,
};

use crate::theme::{self, RADIUS_XL, hex, zpx};

type OnClose = Rc<dyn Fn(&MouseDownEvent, &mut Window, &mut App)>;

/// A focus handle focused on the dialog's first frame (Radix's initial focus, or `autoFocus`).
/// The keyed state lives only while the dialog renders, so each opening focuses again.
pub fn initial_focus(key: &'static str, window: &mut Window, cx: &mut App) -> gpui::FocusHandle {
    let handle = window.use_keyed_state(gpui::ElementId::Name(format!("{key}-focus").into()), cx, |_, cx| cx.focus_handle()).read(cx).clone();
    let done = window.use_keyed_state(gpui::ElementId::Name(format!("{key}-focused").into()), cx, |_, _| false);
    if !*done.read(cx) {
        handle.focus(window, cx);
        INITIAL_FOCUS.set(Some(handle.clone()));
        done.update(cx, |d, _| *d = true);
    }
    handle
}

thread_local! {
    /// The handle `initial_focus` focused last, until focus leaves it.
    static INITIAL_FOCUS: std::cell::RefCell<Option<gpui::FocusHandle>> = const { std::cell::RefCell::new(None) };
}

/// Whether `handle` has focus that the keyboard moved there: a dialog's initial focus shows no
/// `focus-visible` ring (Radix focuses it programmatically), until focus leaves and comes back.
pub fn keyboard_focused(handle: &gpui::FocusHandle, window: &Window) -> bool {
    let focused = handle.is_focused(window);
    INITIAL_FOCUS.with_borrow_mut(|initial| {
        if initial.as_ref() == Some(handle) {
            if focused {
                return false;
            }
            *initial = None;
        }
        focused
    })
}

#[derive(IntoElement)]
pub struct Modal {
    width: f32,
    fit: bool,
    max_h: Option<(f32, f32)>,
    padded: bool,
    backdrop: f32,
    on_close: Option<OnClose>,
    card: Option<Box<dyn FnOnce(Stateful<Div>) -> Stateful<Div>>>,
    enter: bool,
    body: AnyElement,
}

/// A `p-5` card `N` CSS px wide over `bg-black/55`.
pub fn modal(width: f32, body: impl IntoElement) -> Modal {
    Modal { width, fit: false, max_h: None, padded: true, backdrop: 0.55, on_close: None, card: None, enter: false, body: body.into_any_element() }
}

impl Modal {
    /// No `p-5`: the body lays out its own header and footer.
    pub fn flush(mut self) -> Self {
        self.padded = false;
        self
    }

    /// `max-h-[min(N,calc(100vh-M))]` (`f32::INFINITY` for `max-h-[calc(100vh-M)]`), as a flex
    /// column so a `flex_1 min_h_0` body part scrolls.
    pub fn max_h(mut self, css: f32, margin: f32) -> Self {
        self.max_h = Some((css, margin));
        self
    }

    /// `max-inline-size` instead of a width: the card is as wide as its content.
    pub fn fit(mut self) -> Self {
        self.fit = true;
        self
    }

    /// `bg-black/<alpha>`.
    pub fn backdrop(mut self, alpha: f32) -> Self {
        self.backdrop = alpha;
        self
    }

    pub fn on_close(mut self, handler: impl Fn(&MouseDownEvent, &mut Window, &mut App) + 'static) -> Self {
        self.on_close = Some(Rc::new(handler));
        self
    }

    /// Restyles the card after the defaults (the confirm dialog's own look).
    pub fn card(mut self, f: impl FnOnce(Stateful<Div>) -> Stateful<Div> + 'static) -> Self {
        self.card = Some(Box::new(f));
        self
    }

    /// `confirm-dialog-in`: 140ms ease-out from `opacity: 0; translate: 0 6px` (skipped under
    /// reduced motion). The keyed state lives only while the dialog renders, so it plays per opening.
    pub fn enter(mut self) -> Self {
        self.enter = true;
        self
    }
}

impl RenderOnce for Modal {
    fn render(self, window: &mut Window, cx: &mut App) -> impl IntoElement {
        let t = theme::active(cx);
        let viewport = window.viewport_size();
        let width = zpx(self.width).min(viewport.width - zpx(32.));
        let card = div()
            .id("modal-card")
            .when(self.fit, |d| d.max_w(width))
            .when(!self.fit, |d| d.w(width))
            .when_some(self.max_h, |d, (css, margin)| {
                let cap = viewport.height - zpx(margin);
                d.max_h(if css.is_finite() { zpx(css).min(cap) } else { cap }).flex().flex_col()
            })
            .when(self.padded, |d| d.p_5())
            .rounded(zpx(RADIUS_XL))
            .border_1()
            .border_color(hex(t.line))
            .bg(hex(t.bg_raised))
            .text_color(hex(t.text))
            .shadow(theme::shadow_2xl())
            .when(!self.padded, |d| d.overflow_hidden())
            // A press inside the card is not a backdrop press.
            .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation());
        let card = match self.card {
            Some(f) => f(card),
            None => card,
        };
        div()
            .id("modal-backdrop")
            .absolute()
            .inset_0()
            .bg(gpui::hsla(0., 0., 0., self.backdrop))
            .flex()
            .items_center()
            .justify_center()
            .occlude()
            .when_some(self.on_close, |d, on_close| d.on_mouse_down(MouseButton::Left, move |e, window, cx| on_close(e, window, cx)))
            .map(|d| {
                let card = card.child(self.body);
                if self.enter && !cx.reduce_motion() {
                    d.child(card.relative().with_animation("modal-enter", Animation::new(Duration::from_millis(140)), move |c, u| {
                        let u = crate::product_tour::cubic_bezier(0., 0., 0.58, 1., u);
                        c.opacity(u).top(zpx(6. * (1. - u)))
                    }))
                } else {
                    d.child(card)
                }
            })
    }
}

impl crate::NoopApp {
    /// Esc on an open dialog (topmost first): closes it as its backdrop press would, unless it
    /// is busy. True when a dialog was open.
    pub(crate) fn close_dialog(&mut self, window: &mut Window, cx: &mut gpui::Context<Self>) -> bool {
        if self.link_prompt.is_some() {
            self.link_prompt = None;
            cx.notify();
        } else if self.sidebar_ui.confirm.is_some() {
            self.cancel_confirm(cx);
        } else if self.settings.vault.view.is_some() {
            if !self.settings.vault.busy {
                self.close_vault(cx);
            }
        } else if self.settings.connectors.add.is_some() {
            self.close_add_connector(cx);
        } else if self.settings.platform.key_dialog.is_some() {
            self.close_key_dialog(window, cx);
        } else if self.bots_ui.editor.is_some() {
            self.close_bot_editor(cx);
        } else if let Some(review) = &self.review {
            if !review.running {
                self.review = None;
                cx.notify();
            }
        } else if let Some(handoff) = &self.handoff {
            if !handoff.submitting {
                self.handoff = None;
                cx.notify();
            }
        } else if self.usage_turn.is_some() {
            self.usage_turn = None;
            cx.notify();
        } else {
            return false;
        }
        true
    }
}
