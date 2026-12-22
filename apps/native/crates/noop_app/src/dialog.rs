//! The dialog shell is `noop_ui::dialog`; this is the app's Esc routing to its open dialogs.

pub use noop_ui::dialog::*;

use gpui::Window;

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
