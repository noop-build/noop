//! SPIKE: the right sidebar's Browser tab is an Electron window (`native-browser-dock.ts`) that
//! main places over the tab's body. This sends main the body's screen rectangle, whether it is
//! showing, and whether this window is key (`desktop:native-browser-dock`), whenever that changes.
//!
//! Coordinates: the window has a transparent title bar (`appears_transparent`, so AppKit's
//! full-size content view), so the content starts at the frame's top-left and `window.bounds()`
//! (the frame, top-left origin) is the content's origin: no title bar offset. `bounds()` is only
//! global for a window on the primary display.

use std::cell::RefCell;

use gpui::{Context, Subscription, Window};
use serde_json::{Value, json};

use crate::{NoopApp, right_sidebar_view::Tab, sidebar_view::Page};

/// The sidebar's tab bar (`h(zpx(44))`, its bottom border included).
const TAB_BAR_HEIGHT: f32 = 44. * crate::theme::ZOOM;
/// The resize handle reaches this far into the sidebar.
const HANDLE_INSET: f32 = 3.5 * crate::theme::ZOOM;
/// Left free at the window's right and bottom edges, so its resize edges and corner stay reachable.
const EDGE_INSET: f32 = 5.;

#[derive(Default)]
struct DockState {
    last: Option<Value>,
    _subscriptions: Vec<Subscription>,
}

thread_local! {
    static STATE: RefCell<Option<DockState>> = const { RefCell::new(None) };
}

impl NoopApp {
    /// Sends the Browser tab's placement when it changed. Runs on every render of the right
    /// sidebar (tab, open, width drag, page) and from the window's move/resize, activation and
    /// visibility observers (a hidden or moved window may not render).
    pub(crate) fn sync_browser_dock(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let caps = self.caps();
        if !caps.desktop_browser_dock {
            return;
        }
        let first = STATE.with(|s| s.borrow().is_none());
        if first {
            let subscriptions = vec![
                cx.observe_window_bounds(window, |this, window, cx| this.sync_browser_dock(window, cx)),
                cx.observe_window_activation(window, |this, window, cx| this.sync_browser_dock(window, cx)),
                cx.observe_window_visibility(window, |this, _, window, cx| this.sync_browser_dock(window, cx)),
            ];
            STATE.with(|s| *s.borrow_mut() = Some(DockState { last: None, _subscriptions: subscriptions }));
        }
        let visible = caps.canvas
            && caps.classic_settings
            && self.onboarding.is_none()
            && !self.onboarding_pending
            && self.sidebar_ui.page == Page::Chat
            && self.right_ui.open
            && self.right_ui.tab == Tab::Browser
            && window.is_visible();
        let layout = self.sidebar_layout(window);
        let bounds = window.bounds();
        let viewport = window.viewport_size();
        let left = f32::from(viewport.width) - layout.right_width as f32 + HANDLE_INSET;
        let payload = json!({
            "visible": visible,
            "x": f32::from(bounds.origin.x) + left,
            "y": f32::from(bounds.origin.y) + TAB_BAR_HEIGHT,
            "width": layout.right_width as f32 - HANDLE_INSET - EDGE_INSET,
            "height": f32::from(viewport.height) - TAB_BAR_HEIGHT - EDGE_INSET,
            "active": window.is_window_active(),
        });
        let changed = STATE.with(|s| {
            let mut s = s.borrow_mut();
            let state = s.get_or_insert_with(DockState::default);
            // Hidden placements differ only in where they are hidden: one message is enough.
            let same = state.last.as_ref().is_some_and(|last| *last == payload || (!visible && last["visible"] == false));
            if !same {
                state.last = Some(payload.clone());
            }
            !same
        });
        if !changed {
            return;
        }
        let host = self.host.clone();
        cx.spawn(async move |_, _| {
            if let Err(error) = host.desktop_invoke("desktop:native-browser-dock", vec![payload]).await {
                eprintln!("noop_native: browser dock: {error:#}");
            }
        })
        .detach();
    }
}
