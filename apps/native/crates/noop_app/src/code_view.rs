//! Markdown and code render in `noop_ui::code_view`; this wires their links to the app: an
//! absolute path reveals the file (`message.tsx`), any other link asks first (Streamdown
//! link safety, `render_link_prompt`).

pub use noop_ui::code_view::*;

use std::rc::Rc;

use gpui::{AnyElement, App, Context, Window};

use crate::NoopApp;

/// What a clicked Markdown link does.
pub(crate) fn link_handler(cx: &Context<NoopApp>) -> impl Fn(String, &mut Window, &mut App) + Send + Sync + 'static {
    let app = cx.entity().downgrade();
    move |url: String, _: &mut Window, cx: &mut App| {
        let _ = app.update(cx, |this, cx| {
            if is_absolute_path(&url) && this.caps().desktop_workspace {
                this.reveal_chat_file(url, cx);
            } else if is_absolute_path(&url) && cfg!(not(target_family = "wasm")) {
                crate::net::reveal_path(&url, cx);
            } else {
                this.link_prompt = Some(url);
                cx.notify();
            }
        });
    }
}

impl NoopApp {
    /// Streamdown's link-safety modal over the pending link.
    pub(crate) fn render_link_prompt(&self, window: &mut Window, cx: &mut Context<Self>) -> Option<AnyElement> {
        let url = self.link_prompt.clone()?;
        let app = cx.entity().downgrade();
        let on_close = Rc::new(move |_: &mut Window, cx: &mut App| {
            let _ = app.update(cx, |this, cx| {
                this.link_prompt = None;
                cx.notify();
            });
        });
        Some(link_prompt(url, on_close, window, cx))
    }
}
