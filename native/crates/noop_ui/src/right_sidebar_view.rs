//! The right sidebar (`RightSidebar.tsx`, `SidebarResizeHandle.tsx`) and its Canvas
//! (`right-sidebar/CanvasTreePane.tsx`), with what `DesktopApp.tsx` wires into them:
//! `toggleCanvas`, the stored tab and width, and the node actions (open, new bot chat, fork,
//! hand off, refresh recap, close, reveal). The Browser tab is Electron's `<webview>`: it
//! only offers "Open in classic UI".

use crate::theme::TextSize as _;
use crate::theme::zpx;
use std::{cell::Cell, collections::{HashMap, HashSet}, rc::Rc};

use gpui::{
    Focusable as _,
    AnyElement, AppContext as _, Bounds, Context, DispatchPhase, Entity, Hsla, InteractiveElement as _, IntoElement,
    MouseButton, MouseMoveEvent, MouseUpEvent, ParentElement as _, PathBuilder, Pixels, Point, ScrollEvent,
    SharedString, StatefulInteractiveElement as _, Styled as _, Subscription, Window, canvas, div, fill, point,
    prelude::FluentBuilder as _, px, size,
};
use gpui_component::{
    input::{Input, InputEvent, InputState},
    menu::DropdownMenu as _,
    tooltip::Tooltip,
};
use serde_json::json;

use crate::{
    MONO_FONT, NoopApp,
    assets::{harness_mark, icon},
    controls::{Button, TsInput as _},
    canvas_model::{self, EdgeKind, Kind, Layout, Node, Positioned, Status, Transform},
    chat::Prefs,
    notice_model::KeyValueStorage as _,
    sidebar_resize::{self as resize, LEFT_SIDEBAR_WIDTH_KEY, RIGHT_SIDEBAR_TAB_KEY, RIGHT_SIDEBAR_WIDTH_KEY},
    sidebar_view::Page,
    theme::{self, Tokens, hex, hexa},
};

/// `RightSidebarTab`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Tab {
    Canvas,
    Browser,
}

impl Tab {
    fn as_str(self) -> &'static str {
        match self {
            Tab::Canvas => "canvas",
            Tab::Browser => "browser",
        }
    }
}

pub struct RightUi {
    /// `rightSidebarOpen`: open at start, never stored.
    pub open: bool,
    pub tab: Tab,
    /// The stored width (`updateRightSidebarWidth`).
    pub width: f64,
    /// The width while the divider is dragged; stored on release.
    pub draft: Option<f64>,
    /// Pointer x and width when the drag started.
    resize: Option<(f32, f64)>,
    /// The left sidebar's stored width (`commitLeftSidebarWidth`), its drag width and drag start.
    pub left_width: f64,
    pub left_draft: Option<f64>,
    left_resize: Option<(f32, f64)>,
    pub transform: Transform,
    /// The "Current" scope tab.
    pub scope_current: bool,
    pub filter: Entity<InputState>,
    pub filter_query: String,
    /// Pointer and transform when a background pan started.
    pan: Option<(Point<Pixels>, Transform)>,
    /// The Canvas viewport, as last laid out (`viewportSizeRef`).
    pub viewport: Rc<Cell<Option<Bounds<Pixels>>>>,
    /// The Canvas pane was drawn last frame; a pane drawn again starts fresh, as the TS pane remounts.
    mounted: bool,
    /// The mount fit has not run yet (it waits for the viewport size).
    fit_on_mount: bool,
    /// The scope and current group the last fit ran for (the TS effect's dependencies).
    fitted_for: Option<(bool, Option<String>)>,
    /// `buildCanvasTree`, rebuilt when the sidebar data changes.
    pub tree: Rc<Vec<Node>>,
    pub tree_dirty: bool,
    /// `computeCanvasForestLayout` of the scoped and filtered nodes, and what it was built for.
    pub layout: Rc<Layout>,
    layout_for: Option<(bool, Option<String>, String)>,
    /// The conversation card under the pointer (`group-hover/node` swaps its status for actions).
    hovered_node: Option<String>,
    _subscriptions: Vec<Subscription>,
}

impl RightUi {
    pub fn new(prefs: &Prefs, window: &mut Window, cx: &mut Context<NoopApp>) -> Self {
        let filter = cx.new(|cx| InputState::new(window, cx).placeholder("Filter bots or recaps…"));
        let on_filter = cx.subscribe(&filter, |this: &mut NoopApp, state, event: &InputEvent, cx| {
            if matches!(event, InputEvent::Change) {
                this.right_ui.filter_query = state.read(cx).value().to_string();
                cx.notify();
            }
        });
        let stored = prefs.get_item(RIGHT_SIDEBAR_WIDTH_KEY);
        let width = resize::parse_stored_sidebar_width(
            stored.as_deref(),
            resize::load_stored_right_sidebar_width(stored.as_deref()),
            resize::MIN_RIGHT_SIDEBAR_WIDTH,
            resize::MAX_RIGHT_SIDEBAR_WIDTH,
        );
        // `loadStoredRightSidebarTab`.
        let tab = if prefs.get_item(RIGHT_SIDEBAR_TAB_KEY).as_deref() == Some("browser") { Tab::Browser } else { Tab::Canvas };
        let left_width = resize::parse_stored_sidebar_width(
            prefs.get_item(LEFT_SIDEBAR_WIDTH_KEY).as_deref(),
            resize::DEFAULT_LEFT_SIDEBAR_WIDTH,
            resize::MIN_LEFT_SIDEBAR_WIDTH,
            resize::MAX_LEFT_SIDEBAR_WIDTH,
        );
        Self {
            open: true,
            tab,
            width,
            draft: None,
            resize: None,
            left_width,
            left_draft: None,
            left_resize: None,
            transform: Transform::default(),
            scope_current: false,
            filter,
            filter_query: String::new(),
            pan: None,
            viewport: Rc::default(),
            mounted: false,
            fit_on_mount: true,
            fitted_for: None,
            tree: Rc::default(),
            tree_dirty: true,
            layout: Rc::default(),
            layout_for: None,
            hovered_node: None,
            _subscriptions: vec![on_filter],
        }
    }
}

const NODE_GROUP: &str = "canvas-node";
const RESIZE_GROUP: &str = "right-resize";

/// `--coral-border`.
fn coral_border(t: &Tokens) -> Hsla {
    hex(t.coral).opacity(0.43)
}

fn tooltip(text: &'static str) -> impl Fn(&mut Window, &mut gpui::App) -> gpui::AnyView {
    move |window, cx| Tooltip::new(text).build(window, cx)
}

impl NoopApp {
    // ---- state ----

    /// Whether the Canvas (the right sidebar's Canvas tab) is showing (`canvasActive`).
    pub fn canvas_active(&self) -> bool {
        self.caps().canvas && self.sidebar_ui.page == Page::Chat && self.right_ui.open && self.right_ui.tab == Tab::Canvas
    }

    /// `selectRightSidebarTab`.
    pub fn select_right_tab(&mut self, tab: Tab, cx: &mut Context<Self>) {
        self.right_ui.tab = tab;
        self.chat.prefs.set_item(RIGHT_SIDEBAR_TAB_KEY, tab.as_str());
        cx.notify();
    }

    pub fn set_right_open(&mut self, open: bool, cx: &mut Context<Self>) {
        self.right_ui.open = open;
        cx.notify();
    }

    /// `toggleCanvas` (the sidebar's Canvas row and toggle).
    pub fn toggle_canvas(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.canvas_active() {
            self.set_right_open(false, cx);
            return;
        }
        if self.sidebar_ui.page != Page::Chat {
            self.run_action(crate::sidebar_view::Action::ShowPage(Page::Chat), window, cx);
        }
        self.select_right_tab(Tab::Canvas, cx);
        self.set_right_open(true, cx);
    }

    /// `updateRightSidebarWidth`.
    pub fn commit_right_width(&mut self, width: f64, cx: &mut Context<Self>) {
        self.right_ui.width = width;
        self.chat.prefs.set_item(RIGHT_SIDEBAR_WIDTH_KEY, &width.to_string());
        cx.notify();
    }

    /// `commitLeftSidebarWidth`.
    pub fn commit_left_width(&mut self, width: f64, cx: &mut Context<Self>) {
        self.right_ui.left_width = width;
        self.chat.prefs.set_item(LEFT_SIDEBAR_WIDTH_KEY, &width.to_string());
        cx.notify();
    }

    /// `rightSidebarVisible`.
    pub(crate) fn right_visible(&self) -> bool {
        self.caps().canvas && self.sidebar_ui.page == Page::Chat && self.right_ui.open
    }

    /// `resolveDesktopSidebarLayout` of the drag (or stored) widths and the window width, in CSS
    /// px as TS has them (the window width at Desktop's zoom); draw them with `zpx`.
    pub(crate) fn sidebar_layout_css(&self, window: &Window) -> resize::SidebarLayout {
        let width = self.right_ui.draft.unwrap_or(self.right_ui.width);
        let left = self.right_ui.left_draft.unwrap_or(self.right_ui.left_width);
        let viewport = css_width(window);
        resize::resolve_desktop_sidebar_layout(left, width, self.right_visible(), viewport)
    }

    /// `sidebar_layout_css` in window points.
    pub(crate) fn sidebar_layout(&self, window: &Window) -> resize::SidebarLayout {
        let l = self.sidebar_layout_css(window);
        let z = theme::ZOOM as f64;
        resize::SidebarLayout {
            min_center_width: l.min_center_width * z,
            left_width: l.left_width * z,
            right_width: l.right_width * z,
            left_max_width: l.left_max_width * z,
            right_max_width: l.right_max_width * z,
        }
    }

    /// The left handle's `onResizeStart`; a double-click goes back to the default width.
    pub(crate) fn start_left_resize(&mut self, x: Pixels, double: bool, window: &Window, cx: &mut Context<Self>) {
        let layout = self.sidebar_layout_css(window);
        if double {
            self.commit_left_width(resize::clamp_sidebar_width(resize::DEFAULT_LEFT_SIDEBAR_WIDTH, resize::MIN_LEFT_SIDEBAR_WIDTH, layout.left_max_width), cx);
            return;
        }
        let start = resize::clamp_sidebar_width(layout.left_width, resize::MIN_LEFT_SIDEBAR_WIDTH, layout.left_max_width);
        self.right_ui.left_resize = Some((f32::from(x) / theme::ZOOM, start));
        self.right_ui.left_draft = Some(start);
        cx.notify();
    }

    pub(crate) fn left_resizing(&self) -> bool {
        self.right_ui.left_resize.is_some()
    }

    /// `onResizeStart`.
    fn start_right_resize(&mut self, x: Pixels, window: &Window, cx: &mut Context<Self>) {
        let layout = self.sidebar_layout_css(window);
        let start = resize::clamp_sidebar_width(layout.right_width, resize::MIN_RIGHT_SIDEBAR_WIDTH, layout.right_max_width);
        self.right_ui.resize = Some((f32::from(x) / theme::ZOOM, start));
        self.right_ui.draft = Some(start);
        cx.notify();
    }

    /// `handleMouseMove` (a background pan, or the divider drag).
    fn drag_move(&mut self, position: Point<Pixels>, window: &Window, cx: &mut Context<Self>) {
        if let Some((start_x, start_width)) = self.right_ui.left_resize {
            let max = self.sidebar_layout_css(window).left_max_width;
            let next = resize::compute_next_sidebar_width((f32::from(position.x) / theme::ZOOM) as f64, start_x as f64, start_width, 1., resize::MIN_LEFT_SIDEBAR_WIDTH, max);
            if self.right_ui.left_draft != Some(next) {
                self.right_ui.left_draft = Some(next);
                cx.notify();
            }
        } else if let Some((start_x, start_width)) = self.right_ui.resize {
            let max = self.sidebar_layout_css(window).right_max_width;
            let next = resize::compute_next_sidebar_width(
                (f32::from(position.x) / theme::ZOOM) as f64,
                start_x as f64,
                start_width,
                -1.,
                resize::MIN_RIGHT_SIDEBAR_WIDTH,
                max,
            );
            if self.right_ui.draft != Some(next) {
                self.right_ui.draft = Some(next);
                cx.notify();
            }
        } else if let Some((start, origin)) = self.right_ui.pan {
            // Canvas coordinates are CSS px.
            let d = position - start;
            let z = theme::ZOOM as f64;
            self.right_ui.transform = Transform { x: origin.x + f32::from(d.x) as f64 / z, y: origin.y + f32::from(d.y) as f64 / z, ..origin };
            cx.notify();
        }
    }

    /// `onSelectProject` for a local project: `project.select` unless it is already the active one.
    fn select_canvas_project(&mut self, project_id: String, cx: &mut Context<Self>) {
        if !self.caps().desktop_workspace || self.desktop_project.active.as_deref() == Some(project_id.as_str()) {
            return;
        }
        let host = self.host.clone();
        let task = cx.spawn(async move |this, cx| {
            if let Ok(status) = host.desktop_invoke("desktop:select-workspace", vec![json!(project_id)]).await {
                let _ = this.update(cx, |this, cx| this.apply_workspace_status(&status, cx));
            }
        });
        self._tasks.push(task);
    }

    /// `stopResize`: stores the width when it changed.
    fn drag_end(&mut self, cx: &mut Context<Self>) {
        if self.right_ui.left_resize.take().is_some() {
            let draft = self.right_ui.left_draft.take();
            if let Some(width) = draft.filter(|w| *w != self.right_ui.left_width) {
                self.commit_left_width(width, cx);
            }
        }
        if self.right_ui.resize.take().is_some() {
            let draft = self.right_ui.draft.take();
            if let Some(width) = draft.filter(|w| *w != self.right_ui.width) {
                self.commit_right_width(width, cx);
            }
        }
        self.right_ui.pan = None;
        cx.notify();
    }

    /// `threadHarness`'s driver and account lists: main's (desktop bridge) when connected, else
    /// the driver the host read and no lists.
    fn harness_inputs(&self) -> (String, canvas_model::HarnessAccounts) {
        let caps = self.caps();
        let statuses = &self.settings.accounts.statuses;
        let accounts = canvas_model::HarnessAccounts {
            codex: statuses.codex.iter().flat_map(|s| s.accounts.iter().map(|a| a.account_ref.clone())).collect(),
            claude: statuses.claude.iter().flat_map(|s| s.accounts.iter().map(|a| a.account_ref.clone())).collect(),
        };
        let driver = if caps.desktop_runtime {
            self.settings.platform.statuses.driver.driver_id.clone()
        } else {
            self.sidebar.canvas.driver_id.clone().unwrap_or_else(|| "codex".into())
        };
        (driver, accounts)
    }

    /// Rebuilds the tree when the sidebar data changed, and the layout when the tree, scope,
    /// current group or filter changed.
    fn sync_canvas_tree(&mut self) -> Option<String> {
        if self.right_ui.tree_dirty {
            self.right_ui.tree_dirty = false;
            let (driver, accounts) = self.harness_inputs();
            let s = &self.sidebar;
            let members: HashMap<&str, &str> = s
                .parties
                .iter()
                .filter(|p| p.role == "member")
                .filter_map(|p| p.thread_id.as_deref().map(|t| (t, p.agent_id.as_str())))
                .collect();
            let resolve = |c: &noop_client::host::ChatSummary| {
                canvas_model::thread_harness(c, members.get(c.thread_id.as_str()).copied(), &driver, &accounts)
            };
            self.right_ui.tree = Rc::new(canvas_model::build_canvas_tree(&canvas_model::TreeInput {
                bots: &s.bots,
                threads: &s.chats,
                projects: &s.canvas.projects,
                lineage: &s.canvas.lineage,
                recaps: &s.canvas.recaps,
                generating: &s.canvas.generating,
                parties: &s.parties,
                teams: &s.teams,
                resolve_agent: &resolve,
            }));
            self.right_ui.layout_for = None;
        }
        let tree = &self.right_ui.tree;
        // The current group: the selected chat's, else the active project's.
        let active_group = self
            .selected
            .as_deref()
            .and_then(|id| tree.iter().find(|n| n.thread_id.as_deref() == Some(id)))
            .map(|n| n.group_id.clone())
            .or_else(|| {
                let group = format!("project:{}", self.sidebar.canvas.active_project_id.as_deref()?);
                tree.iter().any(|n| n.group_id == group).then_some(group)
            });
        let key = (self.right_ui.scope_current, active_group.clone(), self.right_ui.filter_query.clone());
        if self.right_ui.layout_for.as_ref() != Some(&key) {
            let scope = if self.right_ui.scope_current { active_group.as_deref() } else { None };
            let nodes = canvas_model::filter_nodes(tree, scope, &self.right_ui.filter_query);
            self.right_ui.layout = Rc::new(canvas_model::compute_canvas_forest_layout(&nodes));
            self.right_ui.layout_for = Some(key);
        }
        active_group
    }

    fn viewport_size(&self) -> (f64, f64) {
        // `viewportSizeRef` starts at 340 x 520.
        // In CSS px, like every Canvas coordinate (the viewport is laid out in window points).
        let z = theme::ZOOM as f64;
        self.right_ui.viewport.get().map_or((340., 520.), |b| (f32::from(b.size.width) as f64 / z, f32::from(b.size.height) as f64 / z))
    }

    /// `fitView`.
    pub fn canvas_fit(&mut self, cx: &mut Context<Self>) {
        let (vw, vh) = self.viewport_size();
        if vw <= 0. || vh <= 0. || self.right_ui.layout.nodes.is_empty() {
            return;
        }
        self.right_ui.transform = canvas_model::fit_view(&self.right_ui.layout.bounds, vw, vh);
        cx.notify();
    }

    fn selected_node_id(&self, active_group: Option<&str>) -> Option<String> {
        match (&self.selected, active_group) {
            (Some(thread), _) => Some(canvas_model::thread_node_id(thread)),
            (None, Some(group)) => Some(canvas_model::group_node_id(group)),
            _ => None,
        }
    }

    /// `focusSelectedNode`.
    pub fn canvas_focus_selected(&mut self, cx: &mut Context<Self>) {
        let active_group = self.sync_canvas_tree();
        let found = self
            .selected_node_id(active_group.as_deref())
            .and_then(|id| self.right_ui.layout.nodes.iter().find(|n| n.node.id == id).cloned());
        let Some(found) = found else { return self.canvas_fit(cx) };
        let (vw, vh) = self.viewport_size();
        self.right_ui.transform = canvas_model::focus_node(&found, self.right_ui.transform, vw, vh);
        cx.notify();
    }

    /// `adjustZoom`.
    pub fn canvas_zoom(&mut self, delta: f64, cx: &mut Context<Self>) {
        let (vw, vh) = self.viewport_size();
        let t = self.right_ui.transform;
        self.right_ui.transform = canvas_model::zoom_around(t, t.scale + delta, vw / 2., vh / 2.);
        cx.notify();
    }

    pub fn set_canvas_scope(&mut self, current: bool, cx: &mut Context<Self>) {
        self.right_ui.scope_current = current;
        // `requestAnimationFrame(fitView)`: after the scoped layout is built.
        self.sync_canvas_tree();
        self.canvas_fit(cx);
        cx.notify();
    }

    fn clear_canvas_filter(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.right_ui.filter.update(cx, |s, cx| s.set_value("", window, cx));
        self.right_ui.filter_query.clear();
        cx.notify();
    }

    /// `onRefreshNodeRecap` → `refreshThreadRecap`: `thread-recap/sync` with `force` for the
    /// thread's filtered turns.
    pub fn refresh_recap(&mut self, thread_id: String, cx: &mut Context<Self>) {
        if !self.caps().recap_sync {
            return;
        }
        let host = self.host.clone();
        let chat = self.sidebar.chat(&thread_id).cloned();
        let members: HashMap<String, String> =
            self.sidebar.parties.iter().filter(|p| p.role == "member").filter_map(|p| Some((p.thread_id.clone()?, p.agent_id.clone()))).collect();
        let (driver, accounts) = self.harness_inputs();
        let roots: HashMap<String, String> = self.sidebar.canvas.projects.iter().map(|p| (p.project_id.clone(), p.root.clone())).collect();
        let task = cx.spawn(async move |this, cx| {
            let result: anyhow::Result<()> = async {
                let thread = host.read_thread(&thread_id).await?;
                let milestone = noop_client::recap::compute_thread_recap_milestone_key(&thread);
                let filtered = noop_client::recap::filter_thread_for_recap(&thread);
                if filtered.turns.is_empty() {
                    return Ok(());
                }
                let agent = chat
                    .as_ref()
                    .map(|c| canvas_model::thread_harness(c, members.get(&thread_id).map(String::as_str), &driver, &accounts))
                    .unwrap_or(driver.clone());
                let key = if milestone.is_empty() { format!("manual:{}", filtered.total_turn_count) } else { milestone };
                host.request(
                    "thread-recap/sync",
                    json!({ "requests": [{
                        "threadId": thread_id,
                        "milestoneKey": key,
                        "totalTurnCount": filtered.total_turn_count,
                        "completedTurnCount": filtered.completed_turn_count,
                        "nativeTitle": filtered.native_title,
                        "goalObjective": filtered.goal_objective,
                        "turns": filtered.turns,
                        "agentId": agent,
                        "workspaceRoot": roots.get(&thread.project_id),
                        "force": true,
                    }] }),
                )
                .await?;
                Ok(())
            }
            .await;
            let _ = this.update(cx, |this, cx| match result {
                Ok(()) => this.load_sidebar(cx),
                Err(error) => {
                    this.chat.error = Some(format!("{error:#}"));
                    cx.notify();
                }
            });
        });
        self._tasks.push(task);
    }

    /// "Reveal in Finder" on a group root: the bot's folder (`bot/folder`), else the project root.
    pub fn reveal_group(&mut self, node: &Node, cx: &mut Context<Self>) {
        if !self.caps().reveal_path {
            return;
        }
        if let Some(bot) = node.bot_id.clone() {
            let host = self.host.clone();
            let task = cx.spawn(async move |this, cx| {
                let result = host.request("bot/folder", json!({ "botId": bot })).await;
                let _ = this.update(cx, |this, cx| match result {
                    Ok(value) => {
                        if let Some(root) = value["root"].as_str() {
                            crate::net::reveal_path(root, cx);
                        }
                    }
                    Err(error) => {
                        this.chat.error = Some(format!("{error:#}"));
                        cx.notify();
                    }
                });
            });
            self._tasks.push(task);
        } else if let Some(root) = node
            .project_id
            .as_deref()
            .and_then(|p| self.sidebar.canvas.projects.iter().find(|x| x.project_id == p))
            .map(|p| p.root.clone())
            .filter(|r| !r.starts_with("cloud://"))
        {
            crate::net::reveal_path(&root, cx);
        }
    }

    // ---- rendering ----

    /// The header's "Open right sidebar" (agent section, sidebar closed).
    pub(crate) fn open_right_sidebar_button(&self, cx: &mut Context<Self>) -> Option<AnyElement> {
        (self.caps().canvas && !self.right_ui.open).then(|| {
            Button::new("open-right-sidebar")
                .ghost()
                .icon_sm()
                .icon(icon("panel-right-open"))
                .icon_size(16.)
                .tooltip("Open right sidebar")
                .on_click(cx.listener(|this, _, _, cx| this.set_right_open(true, cx)))
                .into_any_element()
        })
    }

    /// The right sidebar, on the chat page while open (`rightSidebarVisible`).
    pub(crate) fn render_right_sidebar(&mut self, window: &mut Window, cx: &mut Context<Self>) -> Option<AnyElement> {
        self.sync_browser_dock(window, cx);
        // `window.addEventListener('blur', stopResize)`.
        if (self.right_ui.resize.is_some() || self.right_ui.left_resize.is_some()) && !window.is_window_active() {
            self.drag_end(cx);
        }
        let visible =self.caps().canvas && self.sidebar_ui.page == Page::Chat && self.right_ui.open;
        if !visible || self.right_ui.tab != Tab::Canvas {
            self.right_ui.mounted = false;
        }
        if !visible {
            return None;
        }
        // The Browser tab can only offer "Open in classic UI"; without `classicSettings` (the web) it is left out.
        let browser_offered = self.caps().classic_settings;
        if !browser_offered && self.right_ui.tab == Tab::Browser {
            self.right_ui.tab = Tab::Canvas;
        }
        let t = theme::active(cx);
        let layout = self.sidebar_layout_css(window);
        let width = layout.right_width;
        let is_wide = width >= resize::WIDE_FROM;
        let running = self.sidebar.chats.iter().filter(|c| c.state == "active" || c.open_turn).count();
        let (muted, fg) = (hex(t.muted), hex(t.text));
        let tab_button = |id: &'static str, tab: Tab, label: &'static str, icon_name: &'static str, icon_only: bool, badge: Option<String>, cx: &mut Context<Self>| {
            let active = self.right_ui.tab == tab;
            div()
                .id(id)
                .relative()
                .h(zpx(44.))
                .flex_none()
                .flex()
                .items_center()
                .gap_1p5()
                .px_2p5()
                .t_xs()
                .font_weight(gpui::FontWeight::MEDIUM)
                .cursor_pointer()
                .text_color(if active { hex(t.text) } else { hex(t.muted).opacity(0.75) })
                .hover(|s| s.text_color(hex(t.text)))
                .tooltip(tooltip(label))
                .child(icon(icon_name).size(zpx(16.)))
                .when(!(icon_only && !active), |d| d.child(label))
                .children(badge.map(|b| {
                    div().rounded_full().px_1p5().font_family(MONO_FONT).text_size(zpx(10.)).bg(hexa(t.coral_soft)).text_color(hex(t.coral_strong)).child(b)
                }))
                .when(active, |d| d.child(div().absolute().left_2().right_2().bottom_0().h(zpx(2.)).rounded_t(zpx(2.)).bg(hex(t.text))))
                .on_mouse_down(gpui::MouseButton::Left, crate::sidebar_view::take_press)
                .on_click(cx.listener(move |this, _, _, cx| this.select_right_tab(tab, cx)))
        };
        let canvas_tab = tab_button("right-sidebar-tab-canvas", Tab::Canvas, "Canvas", "workflow", false, (running > 0).then(|| running.to_string()), cx);
        let browser_tab = browser_offered.then(|| tab_button("right-sidebar-tab-browser", Tab::Browser, "Browser", "globe", true, None, cx));
        let top = div()
            .h(zpx(44.))
            .flex_none()
            .on_mouse_down(gpui::MouseButton::Left, crate::sidebar_view::titlebar_mouse_down)
            .flex()
            .items_center()
            .justify_between()
            .border_b_1()
            .border_color(hex(t.line_soft))
            .px_1p5()
            .child(div().flex().items_center().min_w_0().child(canvas_tab).children(browser_tab))
            .child(
                div()
                    .flex()
                    .items_center()
                    .gap_0p5()
                    .child(
                        Button::new("right-sidebar-wide")
                            .ghost()
                            .icon_xs()
                            .text_color(muted)
                            .hover(move |s| s.text_color(fg))
                            .icon(icon(if is_wide { "columns-2" } else { "maximize-2" }))
                            .tooltip(if is_wide { "Compact width" } else { "Wide Canvas view" })
                            .on_click(cx.listener(move |this, _, window, cx| {
                                let next = resize::toggle_wide_width(width, css_width(window));
                                this.commit_right_width(next, cx);
                            })),
                    )
                    .child(
                        Button::new("right-sidebar-close")
                            .ghost()
                            .icon_xs()
                            .text_color(muted)
                            .hover(move |s| s.text_color(fg))
                            .icon(icon("panel-right-close"))
                            .icon_size(16.)
                            .tooltip("Close sidebar")
                            .on_click(cx.listener(|this, _, _, cx| this.set_right_open(false, cx))),
                    ),
            );
        let body = match self.right_ui.tab {
            Tab::Canvas => self.render_canvas_pane(window, cx),
            Tab::Browser => self.render_browser_tab(&t, cx),
        };
        let resizing = self.right_ui.resize.is_some();
        let handle_focus = window.use_keyed_state("right-sidebar-resize-focus", cx, |_, cx| cx.focus_handle()).read(cx).clone();
        let focus_visible = handle_focus.is_focused(window) && window.last_input_was_keyboard();
        let (min_width, max_width) = (resize::MIN_RIGHT_SIDEBAR_WIDTH, layout.right_max_width);
        let handle = div()
            .id("right-sidebar-resize-handle")
            .group(RESIZE_GROUP)
            .track_focus(&handle_focus)
            .tab_index(0)
            // `handleKeyDown`: ←/→ 16px (Shift 32px), Home/End to the limits; the right sidebar grows leftward.
            .on_key_down(cx.listener(move |this, e: &gpui::KeyDownEvent, _, cx| {
                let step = if e.keystroke.modifiers.shift { resize::KEYBOARD_STEP_LARGE } else { resize::KEYBOARD_STEP };
                let next = match e.keystroke.key.as_str() {
                    "right" => resize::clamp_sidebar_width(width - step, min_width, max_width),
                    "left" => resize::clamp_sidebar_width(width + step, min_width, max_width),
                    "home" => min_width,
                    "end" => max_width,
                    _ => return,
                };
                cx.stop_propagation();
                this.commit_right_width(next, cx);
            }))
            .absolute()
            .top_0()
            .left(zpx(-3.5))
            .w(zpx(7.))
            .h_full()
            .cursor_col_resize()
            .child(
                div()
                    .absolute()
                    .top_0()
                    .left(zpx(2.5))
                    .w(zpx(2.))
                    .h_full()
                    .when(resizing, |d| d.bg(hex(t.coral)))
                    .when(!resizing && focus_visible, |d| d.bg(hex(t.coral).opacity(0.8)))
                    .when(!resizing && !focus_visible, |d| d.group_hover(RESIZE_GROUP, |s| s.bg(hex(t.coral).opacity(0.6)))),
            )
            .on_mouse_down(MouseButton::Left, cx.listener(|this, e: &gpui::MouseDownEvent, window, cx| {
                cx.stop_propagation();
                if e.click_count >= 2 {
                    // Double-click: back to the default width.
                    let max = this.sidebar_layout_css(window).right_max_width;
                    this.commit_right_width(resize::clamp_sidebar_width(resize::DEFAULT_RIGHT_SIDEBAR_WIDTH, resize::MIN_RIGHT_SIDEBAR_WIDTH, max), cx);
                    return;
                }
                this.start_right_resize(e.position.x, window, cx);
            }));
        Some(
            div()
                .id("right-sidebar")
                .relative()
                .w(zpx(width as f32))
                .h_full()
                .flex_none()
                .flex()
                .flex_col()
                .border_l_1()
                .border_color(hex(t.line))
                .bg(hex(t.bg_sidebar))
                .child(top)
                .child(div().flex_1().min_h_0().flex().flex_col().overflow_hidden().child(body))
                .child(handle)
                .into_any_element(),
        )
    }

    /// While a divider or the Canvas background is dragged: window-wide move and release.
    pub(crate) fn drag_capture(&self, cx: &mut Context<Self>) -> Option<AnyElement> {
        if self.right_ui.resize.is_none() && self.right_ui.pan.is_none() && self.right_ui.left_resize.is_none() {
            return None;
        }
        let app = cx.entity().downgrade();
        let resizing = self.right_ui.resize.is_some() || self.right_ui.left_resize.is_some();
        Some(
            canvas(
                |_, _, _| {},
                move |_, _, window, _| {
                    // `document.body.style.cursor = 'col-resize'` and the full-window overlay.
                    if resizing {
                        window.set_window_cursor_style(gpui::CursorStyle::ResizeLeftRight);
                    }
                    let moved = app.clone();
                    window.on_mouse_event(move |e: &MouseMoveEvent, phase, window, cx| {
                        if phase == DispatchPhase::Bubble {
                            let _ = moved.update(cx, |this, cx| this.drag_move(e.position, window, cx));
                        }
                    });
                    let released = app.clone();
                    window.on_mouse_event(move |_: &MouseUpEvent, phase, _, cx| {
                        if phase == DispatchPhase::Bubble {
                            let _ = released.update(cx, |this, cx| this.drag_end(cx));
                        }
                    });
                },
            )
            .absolute()
            .size_0()
            .into_any_element(),
        )
    }

    /// The Browser tab needs Electron's `<webview>`: classic UI only.
    fn render_browser_tab(&self, t: &Tokens, cx: &mut Context<Self>) -> AnyElement {
        // SPIKE: Electron's dock window covers this panel (`browser_dock.rs`).
        if self.caps().desktop_browser_dock {
            return div().flex_1().bg(hex(t.bg_sidebar)).into_any_element();
        }
        div()
            .flex_1()
            .flex()
            .flex_col()
            .items_center()
            .justify_center()
            .gap_2()
            .p_4()
            .t_xs()
            .text_color(hex(t.muted))
            .child(
                Button::new("browser-open-classic")
                    .outline()
                    .sm()
                    .icon(icon("external-link"))
                    .label("Open in classic UI")
                    .on_click(cx.listener(|this, _, _, cx| this.switch_to_classic(cx))),
            )
            .into_any_element()
    }

    fn render_canvas_pane(&mut self, window: &mut Window, cx: &mut Context<Self>) -> AnyElement {
        let t = theme::active(cx);
        if !self.right_ui.mounted {
            // A fresh `CanvasTreePane`.
            self.right_ui.mounted = true;
            self.right_ui.transform = Transform::default();
            self.right_ui.scope_current = false;
            self.right_ui.pan = None;
            self.right_ui.fit_on_mount = true;
            self.right_ui.fitted_for = None;
            if !self.right_ui.filter_query.is_empty() {
                self.clear_canvas_filter(window, cx);
            }
        }
        let active_group = self.sync_canvas_tree();
        // Fit on mount and when the scope or current group changes, once the viewport is known.
        let fit_key = (self.right_ui.scope_current, active_group.clone());
        if self.right_ui.viewport.get().is_some() && self.right_ui.fitted_for.as_ref() != Some(&fit_key) {
            let first = std::mem::take(&mut self.right_ui.fit_on_mount);
            let changed = self.right_ui.fitted_for.is_some();
            self.right_ui.fitted_for = Some(fit_key);
            let (vw, _) = self.viewport_size();
            if (first || changed) && vw > 100. && !self.right_ui.layout.nodes.is_empty() {
                self.canvas_fit(cx);
            }
        }
        let tree = self.right_ui.tree.clone();
        let layout = self.right_ui.layout.clone();
        let transform = self.right_ui.transform;
        let total_running = tree.iter().filter(|n| n.kind != Kind::GroupRoot && n.status == Status::Running).count();
        let bot_count = tree.iter().filter(|n| n.kind == Kind::GroupRoot && n.bot_id.is_some()).count();
        let scope_current = self.right_ui.scope_current;

        let scope_tab = |id: &'static str, label: String, current: bool, cx: &mut Context<Self>| {
            let active = scope_current == current;
            div()
                .id(id)
                .px_2()
                .h_full()
                .flex()
                .items_center()
                .justify_center()
                .rounded(zpx(2.))
                .font_weight(gpui::FontWeight::MEDIUM)
                .cursor_pointer()
                .when(active, |d| d.bg(hex(t.bg_raised)).text_color(hex(t.text)).shadow(theme::shadow_2xs()))
                .when(!active, |d| d.text_color(hex(t.muted)).hover(|s| s.text_color(hex(t.text))))
                .child(label)
                .on_click(cx.listener(move |this, _, _, cx| this.set_canvas_scope(current, cx)))
        };
        let scope = div()
            .h(zpx(24.))
            .p_0p5()
            .grid()
            .grid_cols(2)
            .gap_0p5()
            .rounded(zpx(theme::RADIUS_MD))
            .bg(hex(t.bg_panel))
            .text_size(zpx(11.))
            .child(scope_tab("canvas-scope-all", format!("All ({bot_count})"), false, cx))
            .child(scope_tab("canvas-scope-current", "Current".into(), true, cx));
        let has_filter = !self.right_ui.filter_query.is_empty();
        let filter_focused = self.right_ui.filter.read(cx).focus_handle(cx).is_focused(window);
        let header = div()
            .flex_none()
            .px_2p5()
            .py_2()
            .flex()
            .flex_col()
            .gap_2()
            .border_b_1()
            .border_color(hex(t.line))
            .child(
                div()
                    .flex()
                    .items_center()
                    .justify_between()
                    .gap_1p5()
                    .child(scope)
                    .child(
                        div()
                            .flex()
                            .items_center()
                            .gap_1()
                            .when(total_running > 0, |d| {
                                d.child(
                                    div()
                                        .rounded_full()
                                        .border_1()
                                        .border_color(coral_border(&t))
                                        .bg(hexa(t.coral_soft))
                                        .px_2()
                                        .py_0p5()
                                        .text_size(zpx(10.))
                                        .font_weight(gpui::FontWeight::MEDIUM)
                                        .font_features(theme::tabular_nums())
                                        .text_color(hex(t.coral_strong))
                                        .child(format!("{total_running} running")),
                                )
                            })
                            .when(self.caps().bot_edit, |d| {
                                d.child(
                                    Button::new("canvas-new-bot-button")
                                        .ghost()
                                        .icon_xs()
                                        .icon(icon("plus"))
                                        .icon_size(14.)
                                        .tooltip("New bot")
                                        .on_click(cx.listener(|this, _, window, cx| {
                                            this.run_action(crate::sidebar_view::Action::NewBot(None), window, cx)
                                        })),
                                )
                            }),
                    ),
            )
            .child(
                Input::new(&self.right_ui.filter)
                    .ts(cx)
                    // gpui-component's input frame keeps a min height of its `Size`; cap it at `h-7`.
                    .h(zpx(28.))
                    .max_h(zpx(28.))
                    .px_2()
                    .gap_1p5()
                    .shadow_none()
                    .when(filter_focused, |i| i.border_color(hex(t.coral)))
                    .prefix(div().text_color(hex(t.muted)).child(icon("list-filter").size(zpx(14.))))
                    .when(has_filter, |i| {
                        i.suffix(
                            div()
                                .id("canvas-filter-clear")
                                .rounded(zpx(2.))
                                .p(zpx(2.))
                                .cursor_pointer()
                                .text_color(hex(t.muted))
                                .hover(|s| s.text_color(hex(t.text)))
                                .child(icon("close").size(zpx(12.)))
                                .on_click(cx.listener(|this, _, window, cx| this.clear_canvas_filter(window, cx))),
                        )
                    }),
            );

        // The surface: dots and edges painted, cards laid out on top.
        let selected_node = self.selected_node_id(active_group.as_deref());
        let mut highlighted: HashSet<String> = HashSet::new();
        if let Some(id) = &selected_node {
            let by_id: HashMap<&str, &Positioned> = layout.nodes.iter().map(|n| (n.node.id.as_str(), n)).collect();
            let mut cursor = by_id.get(id.as_str()).copied();
            while let Some(n) = cursor {
                let Some(parent) = n.node.parent_node_id.as_deref() else { break };
                highlighted.insert(format!("{parent}->{}", n.node.id));
                cursor = by_id.get(parent).copied();
            }
        }
        let viewport = self.right_ui.viewport.clone();
        let entity = cx.entity_id();
        let paint_layout = layout.clone();
        let dot = hex(t.line).opacity(0.85);
        let (coral, coral_soft_line, line_strong) = (hex(t.coral), coral_border(&t), hex(t.line_strong));
        let surface = canvas(
            move |bounds, _, cx| {
                // `viewportSizeRef`: a size change renders again (fit and culling read it).
                if viewport.replace(Some(bounds)) != Some(bounds) {
                    cx.notify(entity);
                }
            },
            move |bounds, _, window, _| {
                let s = transform.scale;
                // `radial-gradient(... 1px ...)`, tile `max(12, 20 * scale)` at (x, y).
                let tile = 12f64.max(20. * s);
                let (ox, oy) = (transform.x.rem_euclid(tile), transform.y.rem_euclid(tile));
                let z = theme::ZOOM as f64;
                let (w, h) = (f32::from(bounds.size.width) as f64 / z, f32::from(bounds.size.height) as f64 / z);
                let mut y = oy - tile;
                while y < h {
                    let mut x = ox - tile;
                    while x < w {
                        let c = point(bounds.origin.x + zpx((x + tile / 2. - 1.) as f32), bounds.origin.y + zpx((y + tile / 2. - 1.) as f32));
                        window.paint_quad(fill(Bounds::new(c, size(zpx(2.), zpx(2.))), dot).corner_radii(px(1.)));
                        x += tile;
                    }
                    y += tile;
                }
                let at = |x: f64, y: f64| {
                    point(bounds.origin.x + zpx((transform.x + x * s) as f32), bounds.origin.y + zpx((transform.y + y * s) as f32))
                };
                for edge in &paint_layout.edges {
                    // Off-screen edges are not drawn (the curve stays inside its end points' box).
                    let (x0, x1) = (edge.source_x.min(edge.target_x), edge.source_x.max(edge.target_x));
                    let (sx0, sx1) = (transform.x + x0 * s - 4., transform.x + x1 * s + 4.);
                    let (sy0, sy1) = (transform.y + edge.source_y * s - 4., transform.y + edge.target_y * s + 4.);
                    if sx1 < 0. || sx0 > w || sy1 < 0. || sy0 > h {
                        continue;
                    }
                    let lit = highlighted.contains(&edge.id);
                    let color = if lit { coral } else if edge.kind == EdgeKind::HandoffChild { coral_soft_line } else { line_strong };
                    let mid = (edge.source_y + edge.target_y) / 2.;
                    let mut path = PathBuilder::stroke(zpx(((if lit { 2.2 } else { 1.6 }) * s) as f32));
                    if edge.kind == EdgeKind::ForkChild {
                        path = path.dash_array(&[zpx((5. * s) as f32), zpx((3. * s) as f32)]);
                    }
                    path.move_to(at(edge.source_x, edge.source_y));
                    path.cubic_bezier_to(at(edge.target_x, edge.target_y), at(edge.source_x, mid), at(edge.target_x, mid));
                    if let Ok(path) = path.build() {
                        window.paint_path(path, color);
                    }
                    let r = (2.8 * s) as f32;
                    let end = at(edge.target_x, edge.target_y);
                    window.paint_quad(fill(Bounds::new(point(end.x - zpx(r), end.y - zpx(r)), size(zpx(2. * r), zpx(2. * r))), color).corner_radii(zpx(r)));
                }
            },
        )
        .absolute()
        .size_full();

        let view = self.right_ui.viewport.get();
        let s = transform.scale;
        let busy = self.busy();
        let caps = self.caps();
        let mut cards: Vec<AnyElement> = Vec::new();
        for p in &layout.nodes {
            let (x, y) = (transform.x + p.x * s, transform.y + p.y * s);
            let (w, h) = (p.width * s, p.height * s);
            // Off-screen cards are not built.
            if let Some(v) = view {
                let (vw, vh) = (f32::from(v.size.width) as f64 / theme::ZOOM as f64, f32::from(v.size.height) as f64 / theme::ZOOM as f64);
                if x > vw || y > vh || x + w < 0. || y + h < 0. {
                    continue;
                }
            }
            // The cards draw at the zoom (`transform: scale(...)` in TS): their contents scale
            // with `width / NODE_WIDTH`.
            let scaled = Positioned { width: w, height: h, ..p.clone() };
            let p = &scaled;
            let card = if p.node.kind == Kind::GroupRoot {
                let active = active_group.as_deref() == Some(p.node.group_id.as_str());
                self.group_card(p, active, busy, &t, window, cx)
            } else {
                let selected = p.node.thread_id.is_some() && p.node.thread_id == self.selected;
                self.conversation_card(p, selected, busy, caps, &t, window, cx)
            };
            cards.push(
                div()
                    .absolute()
                    .left(zpx(x as f32))
                    .top(zpx(y as f32))
                    .w(zpx(w as f32))
                    .h(zpx(h as f32))
                    .child(card)
                    .into_any_element(),
            );
        }
        let pct = (transform.scale * 100.).round() as i64;
        let controls = div()
            .flex_none()
            .flex()
            .items_center()
            .gap_0p5()
            .p_0p5()
            .rounded(zpx(theme::RADIUS_LG))
            .border_1()
            .border_color(hex(t.line))
            .bg(hex(t.bg_raised).opacity(0.95))
            .shadow_md()
            .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
            .child(Button::new("canvas-zoom-out").ghost().icon_xs().icon_size(12.).icon(icon("minus").size(zpx(12.))).tooltip("Zoom out").on_click(cx.listener(|this, _, _, cx| this.canvas_zoom(-0.14, cx))))
            .child(div().min_w(zpx(36.)).text_center().font_family(MONO_FONT).text_size(zpx(10.)).text_color(hex(t.muted)).child(format!("{pct}%")))
            .child(Button::new("canvas-zoom-in").ghost().icon_xs().icon_size(12.).icon(icon("plus").size(zpx(12.))).tooltip("Zoom in").on_click(cx.listener(|this, _, _, cx| this.canvas_zoom(0.14, cx))))
            .child(div().mx_0p5().h(zpx(14.)).w(px(1.)).bg(hex(t.line)))
            .child(Button::new("canvas-fit").ghost().icon_xs().icon_size(12.).icon(icon("maximize-2").size(zpx(12.))).tooltip("Fit all trees").on_click(cx.listener(|this, _, _, cx| this.canvas_fit(cx))))
            .child(Button::new("canvas-center").ghost().icon_xs().icon_size(12.).icon(icon("crosshair").size(zpx(12.))).tooltip("Center active node").on_click(cx.listener(|this, _, _, cx| this.canvas_focus_selected(cx))));
        // `@min-[17rem]`: the legend shows when the row is at least 272px wide.
        let row_width = view.map_or(0., |v| f32::from(v.size.width) / theme::ZOOM - 20.);
        let legend = (row_width >= 272.).then(|| {
            div()
                .min_w_0()
                .flex()
                .flex_col()
                .gap_0p5()
                .overflow_hidden()
                .whitespace_nowrap()
                .rounded(zpx(theme::RADIUS_LG))
                .border_1()
                .border_color(hex(t.line))
                .bg(hex(t.bg_raised).opacity(0.95))
                .px_2()
                .py_1()
                .text_size(zpx(10.))
                .line_height(zpx(14.))
                .text_color(hex(t.muted))
                .shadow_md()
                .child(div().flex().items_center().gap_1().child(icon("arrow-right-left").size(zpx(10.)).text_color(hex(t.coral))).child("Handoff = Child"))
                .child(div().flex().items_center().gap_1().child(icon("git-fork").size(zpx(10.)).text_color(hex(t.muted))).child("Fork = Sibling"))
        });
        let bottom = div()
            .absolute()
            .left(zpx(10.))
            .right(zpx(10.))
            .bottom(zpx(10.))
            .flex()
            .items_end()
            .justify_between()
            .gap_2()
            .child(controls)
            .children(legend);
        let panning = self.right_ui.pan.is_some();
        let viewport_el = div()
            .id("canvas-viewport")
            .relative()
            .flex_1()
            .min_h_0()
            .overflow_hidden()
            .bg(hex(t.bg_canvas).opacity(0.7))
            .when(panning, |d| d.cursor_grabbing())
            .when(!panning, |d| d.cursor_grab())
            .on_mouse_down(MouseButton::Left, cx.listener(|this, e: &gpui::MouseDownEvent, _, cx| {
                this.right_ui.pan = Some((e.position, this.right_ui.transform));
                cx.notify();
            }))
            .on_scroll(cx.listener(|this, e: &ScrollEvent, _, cx| {
                let Some(view) = this.right_ui.viewport.get() else { return };
                // GPUI's wheel delta is the DOM's `deltaX/deltaY` negated.
                // Canvas coordinates are CSS px.
                let z = theme::ZOOM as f64;
                let d = e.delta.pixel_delta(zpx(16.));
                let (dx, dy) = (f32::from(d.x) as f64 / z, f32::from(d.y) as f64 / z);
                let t = this.right_ui.transform;
                this.right_ui.transform = if e.modifiers.control || e.modifiers.platform {
                    let (cx_, cy_) = (f32::from(e.position.x - view.origin.x) as f64 / z, f32::from(e.position.y - view.origin.y) as f64 / z);
                    canvas_model::zoom_around(t, t.scale * (dy * 0.0025).exp(), cx_, cy_)
                } else {
                    Transform { x: t.x + dx, y: t.y + dy, ..t }
                };
                cx.stop_propagation();
                cx.notify();
            }))
            .child(surface)
            .children(cards)
            .child(bottom);
        div()
            .id("conversation-canvas-pane")
            .relative()
            .flex_1()
            .min_h_0()
            .flex()
            .flex_col()
            .overflow_hidden()
            .bg(hex(t.bg_sidebar))
            .child(header)
            .child(viewport_el)
            .children(self.tour_probe("canvas"))
            .into_any_element()
    }

    /// `GroupRootCard`, drawn at the current zoom.
    fn group_card(&self, p: &Positioned, active: bool, busy: bool, t: &Tokens, window: &mut Window, cx: &mut Context<Self>) -> AnyElement {
        let s = p.width / canvas_model::NODE_WIDTH;
        let z = |v: f64| zpx((v * s) as f32);
        let node = p.node.clone();
        let bot = node.bot_id.as_deref().and_then(|b| self.sidebar.bot(b)).cloned();
        let mark: AnyElement = match &bot {
            Some(bot) => crate::assets::bot_record_avatar(bot, (14. * s) as f32, hex(t.text), hex(t.bg_panel)),
            None => icon("folder").size(z(14.)).text_color(hex(t.mint)).into_any_element(),
        };
        let reveal = self.caps().reveal_path.then(|| {
            let (app, node) = (cx.entity().downgrade(), node.clone());
            let (line, fg) = (hex(t.line), hex(t.text));
            Button::new(SharedString::from(format!("canvas-group-menu-{}", node.id)))
                .ghost()
                .icon_xs()
                .size(z(20.))
                .rounded(z(theme::RADIUS_MD as f64))
                .border_1()
                .border_color(hex(t.line_soft))
                .bg(hex(t.bg_inset))
                .text_color(hex(t.muted))
                .hover(move |s| s.border_color(line).text_color(fg))
                .icon(icon("ellipsis"))
                .icon_size((12. * s) as f32)
                .dropdown_menu(move |menu, _, _| {
                    let (app, node) = (app.clone(), node.clone());
                    menu.item(crate::controls::menu_item("Reveal in Finder").icon(icon("external-link")).on_click(move |_, _, cx| {
                        let _ = app.update(cx, |this, cx| this.reveal_group(&node, cx));
                    }))
                })
        });
        let bottom: AnyElement = match &bot {
            Some(bot) => {
                let bot_id = bot.bot_id.clone();
                div()
                    .id(SharedString::from(format!("canvas-group-new-chat-{}", bot.bot_id)))
                    .h(z(20.))
                    .min_w_0()
                    .flex()
                    .items_center()
                    .gap(z(2.))
                    .px(z(6.))
                    .rounded(z(theme::RADIUS_MD as f64))
                    .border_1()
                    .border_color(hex(t.line))
                    .bg(hex(t.bg_inset))
                    .text_size(z(10.5))
                    .font_weight(gpui::FontWeight::MEDIUM)
                    .when(busy, |d| d.opacity(0.5).cursor_not_allowed())
                    .when(!busy, |d| {
                        d.cursor_pointer()
                            .hover(|h| h.border_color(coral_border(t)).bg(hexa(t.coral_soft)).text_color(hex(t.coral_strong)))
                            .on_click(cx.listener(move |this, _, window, cx| {
                                this.run_action(crate::sidebar_view::Action::NewChat(bot_id.clone()), window, cx)
                            }))
                    })
                    .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
                    .child(icon("plus").size(z(10.)))
                    .child(div().min_w_0().overflow_hidden().whitespace_nowrap().text_ellipsis().child(format!("New {} chat", bot.name)))
                    .into_any_element()
            }
            _ => {
                let subtitle = SharedString::from(node.subtitle.clone());
                div()
                    .id(SharedString::from(format!("canvas-group-subtitle-{}", node.id)))
                    .flex_1()
                    .min_w_0()
                    .overflow_hidden()
                    .whitespace_nowrap()
                    .text_ellipsis()
                    .font_family(MONO_FONT)
                    .text_size(z(10.))
                    .text_color(hex(t.muted))
                    .tooltip(move |window, cx| Tooltip::new(subtitle.clone()).build(window, cx))
                    .child(node.subtitle.clone())
                    .into_any_element()
            }
        };
        // `role="treeitem" tabIndex={0}`: a press or Enter / Space selects the project.
        let focus = window.use_keyed_state(SharedString::from(format!("canvas-group-focus-{}", node.id)), cx, |_, cx| cx.focus_handle()).read(cx).clone();
        let project = node.project_id.clone().filter(|p| !p.is_empty());
        let (click_project, key_project) = (project.clone(), project.clone());
        let (ring, ring_active) = (hex(t.coral), coral_border(t));
        div()
            .id(SharedString::from(format!("canvas-group-node-{}", node.id)))
            .size_full()
            .flex()
            .flex_col()
            .justify_between()
            .rounded(z(12.))
            .border_1()
            .border_color(if active { hex(t.coral).opacity(0.7) } else { hex(t.line) })
            .when(!active, |d| d.hover(|h| h.border_color(hex(t.line_strong))))
            .bg(hex(t.bg_raised))
            .map(|d| {
                let mut shadows = vec![gpui::BoxShadow::new(px(0.), px(1.), gpui::black().opacity(0.05)).blur_radius(zpx(2.))];
                if active {
                    shadows.push(gpui::BoxShadow::new(px(0.), px(0.), ring_active).spread_radius(zpx(1.)));
                }
                d.shadow(shadows)
            })
            .px(z(12.))
            .py(z(8.))
            .when(project.is_some(), |d| d.cursor_pointer())
            .track_focus(&focus)
            .tab_index(0)
            .focus_visible(move |s| s.shadow(vec![gpui::BoxShadow::new(px(0.), px(0.), ring).spread_radius(zpx(2.))]))
            .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
            .on_click(cx.listener(move |this, _, _, cx| {
                if let Some(project) = click_project.clone() {
                    this.select_canvas_project(project, cx);
                }
            }))
            .on_key_down(cx.listener(move |this, e: &gpui::KeyDownEvent, _, cx| {
                if matches!(e.keystroke.key.as_str(), "enter" | "space") {
                    cx.stop_propagation();
                    if let Some(project) = key_project.clone() {
                        this.select_canvas_project(project, cx);
                    }
                }
            }))
            .child(
                div()
                    .flex()
                    .items_center()
                    .justify_between()
                    .gap(z(8.))
                    .child(
                        div()
                            .flex()
                            .min_w_0()
                            .items_center()
                            .gap(z(6.))
                            .child(mark)
                            .child(div().min_w_0().overflow_hidden().whitespace_nowrap().text_ellipsis().text_size(z(12.5)).font_weight(gpui::FontWeight::SEMIBOLD).child(node.title.clone()))
                            .child(div().flex_none().font_family(MONO_FONT).text_size(z(10.)).text_color(hex(t.faint)).child(format!("· {}", node.thread_count))),
                    )
                    .children(reveal),
            )
            .child(
                div()
                    .flex()
                    .items_center()
                    .justify_between()
                    .gap(z(8.))
                    .child(bottom)
                    .when(active, |d| {
                        d.child(
                            div()
                                .flex_none()
                                .rounded_full()
                                .border_1()
                                .border_color(coral_border(t))
                                .bg(hexa(t.coral_soft))
                                .px(z(6.))
                                .text_size(z(9.5))
                                .font_weight(gpui::FontWeight::MEDIUM)
                                .text_color(hex(t.coral_strong))
                                .child("Active"),
                        )
                    }),
            )
            .into_any_element()
    }

    /// `ConversationNodeCard`, drawn at the current zoom.
    fn conversation_card(
        &self,
        p: &Positioned,
        selected: bool,
        busy: bool,
        caps: noop_client::host::Capabilities,
        t: &Tokens,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> AnyElement {
        let s = p.width / canvas_model::NODE_WIDTH;
        let z = |v: f64| zpx((v * s) as f32);
        let node = p.node.clone();
        let thread_id = node.thread_id.clone().unwrap_or_default();
        let empty = node.turn_count == 0;
        let origin = match node.kind {
            Kind::Handoff => Some(("arrow-right-left", hex(t.coral_strong), "Handoff child conversation")),
            Kind::Fork => Some(("git-fork", hex(t.muted), "Forked sibling conversation")),
            _ => None,
        }
        .map(|(name, color, tip)| {
            div()
                .id(SharedString::from(format!("canvas-origin-{thread_id}")))
                .flex_none()
                .flex()
                .items_center()
                .text_color(color)
                .tooltip(tooltip(tip))
                .child(icon(name).size(z(12.)))
        });
        let status_label = match node.status {
            Status::Ready => "Ready",
            Status::Running => "Running",
            Status::NeedsInput => "Needs input",
            Status::Done => "Done",
            Status::Failed => "Failed",
        };
        // `group-hover/node:` and `group-focus-within/node:` swap the status for the actions.
        let focus = window.use_keyed_state(SharedString::from(format!("canvas-node-focus-{thread_id}")), cx, |_, cx| cx.focus_handle()).read(cx).clone();
        let show_actions = self.right_ui.hovered_node.as_deref() == Some(node.id.as_str()) || focus.contains_focused(window, cx);
        let dot = match node.status {
            Status::Ready => hex(t.faint),
            Status::Running => hex(t.coral),
            Status::NeedsInput => hex(t.amber),
            Status::Done => hex(t.mint),
            Status::Failed => hex(t.danger),
        };
        let passive = div()
            .flex_none()
            .flex()
            .items_center()
            .gap(z(4.))
            .when(node.recap_generating, |d| {
                d.child(crate::assets::pulse(div().child(icon("sparkles").size(z(12.)).text_color(hex(t.coral))), SharedString::from(format!("canvas-recap-pulse-{thread_id}"))))
            })
            .when(node.turn_count > 0, |d| {
                d.child(div().font_family(MONO_FONT).font_features(theme::tabular_nums()).text_size(z(9.5)).text_color(hex(t.faint)).child(format!("{}t", node.turn_count)))
            })
            .child({
                let dot_el = div().id(SharedString::from(format!("canvas-dot-tip-{thread_id}"))).size(z(8.)).flex_none().rounded_full().bg(dot).tooltip(tooltip(status_label));
                // `running: 'bg-primary animate-pulse'`.
                if node.status == Status::Running { crate::assets::pulse(dot_el, SharedString::from(format!("canvas-dot-{thread_id}"))) } else { dot_el.into_any_element() }
            });
        let (muted, fg) = (hex(t.muted), hex(t.text));
        let (coral_soft, coral_strong, danger_soft, danger) = (hexa(t.coral_soft), hex(t.coral_strong), hexa(t.danger_soft), hex(t.danger));
        let action = |id: String, icon_name: &'static str, tip: &'static str, disabled: bool| {
            Button::new(SharedString::from(id))
                .ghost()
                .icon_xs()
                .size(z(20.))
                .rounded(z(4.))
                .text_color(muted)
                .hover(move |s| s.text_color(fg))
                .icon(icon(icon_name))
                .icon_size((12. * s) as f32)
                .tooltip(tip)
                .disabled(disabled)
        };
        let mut cluster = div()
            .flex_none()
            .flex()
            .items_center()
            .gap(z(2.))
            .rounded(z(theme::RADIUS_MD as f64))
            .border_1()
            .border_color(hex(t.line_soft))
            .bg(hex(t.bg_inset).opacity(0.95))
            .shadow(theme::shadow_2xs())
            .p(z(2.))
            .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation());
        if caps.recap_sync && node.turn_count > 0 {
            let id = thread_id.clone();
            // The refresh icon spins while the recap generates (`animate-spin`).
            let refresh = action(format!("canvas-refresh-{thread_id}"), "refresh-cw", "Refresh recap", busy || node.recap_generating)
                .icon_size((10. * s) as f32)
                .spinning(node.recap_generating);
            cluster = cluster.child(refresh.on_click(cx.listener(move |this, _, _, cx| this.refresh_recap(id.clone(), cx))));
        }
        if caps.thread_fork {
            let id = thread_id.clone();
            cluster = cluster.child(
                action(format!("canvas-fork-{thread_id}"), "git-fork", "Fork conversation (add sibling)", busy)
                    .on_click(cx.listener(move |this, _, _, cx| this.fork_thread(id.clone(), None, cx))),
            );
        }
        if caps.handoff {
            let id = thread_id.clone();
            cluster = cluster.child(
                action(format!("canvas-handoff-{thread_id}"), "plus", "Hand off from latest (add child)", busy)
                    .text_color(fg)
                    .hover(move |s| s.bg(coral_soft).text_color(coral_strong))
                    .on_click(cx.listener(move |this, _, window, cx| this.open_handoff_for(id.clone(), None, window, cx))),
            );
        }
        if caps.thread_close && node.status != Status::Running {
            let id = thread_id.clone();
            cluster = cluster.child(
                action(format!("canvas-close-{thread_id}"), "close", "Close conversation", busy)
                    .hover(move |s| s.bg(danger_soft).text_color(danger))
                    .on_click(cx.listener(move |this, _, _, cx| this.close_thread_id(id.clone(), cx))),
            );
        }
        let (open_id, key_id, hover_id) = (thread_id.clone(), thread_id.clone(), node.id.clone());
        let (ring, ring_selected) = (hex(t.coral), coral_border(t));
        div()
            .id(SharedString::from(format!("canvas-work-node-{thread_id}")))
            .group(NODE_GROUP)
            .size_full()
            .flex()
            .flex_col()
            .cursor_pointer()
            .rounded(z(12.))
            .border_1()
            .border_color(if selected { hex(t.coral) } else { hex(t.line) })
            .when(!selected, |d| d.hover(|h| h.border_color(hex(t.line_strong))))
            .bg(hex(t.bg_raised))
            .map(|d| {
                let mut shadows = vec![gpui::BoxShadow::new(px(0.), px(1.), gpui::black().opacity(0.05)).blur_radius(zpx(2.))];
                if selected {
                    shadows.push(gpui::BoxShadow::new(px(0.), px(0.), ring_selected).spread_radius(zpx(2.)));
                }
                d.shadow(shadows)
            })
            .px(z(12.))
            .py(z(10.))
            .track_focus(&focus)
            .tab_index(0)
            .focus_visible(move |s| s.shadow(vec![gpui::BoxShadow::new(px(0.), px(0.), ring).spread_radius(zpx(2.))]))
            .on_hover(cx.listener(move |this, hovered: &bool, _, cx| {
                let next = hovered.then(|| hover_id.clone());
                if *hovered || this.right_ui.hovered_node.as_deref() == Some(hover_id.as_str()) {
                    if this.right_ui.hovered_node != next {
                        this.right_ui.hovered_node = next;
                        cx.notify();
                    }
                }
            }))
            .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
            .on_click(cx.listener(move |this, _, window, cx| {
                this.run_action(crate::sidebar_view::Action::OpenThread(open_id.clone()), window, cx)
            }))
            .on_key_down(cx.listener(move |this, e: &gpui::KeyDownEvent, window, cx| {
                if matches!(e.keystroke.key.as_str(), "enter" | "space") {
                    cx.stop_propagation();
                    this.run_action(crate::sidebar_view::Action::OpenThread(key_id.clone()), window, cx);
                }
            }))
            .child(
                div()
                    .relative()
                    .h(z(20.))
                    .flex_none()
                    .flex()
                    .items_center()
                    .justify_between()
                    .gap(z(6.))
                    .child(
                        div()
                            .flex_1()
                            .min_w_0()
                            .flex()
                            .items_center()
                            .gap(z(6.))
                            .children(node.agent_id.as_deref().map(|a| harness_mark(a, (13. * s) as f32, hex(t.text), hex(t.bg_panel))))
                            .children(origin)
                            .child({
                                let title = SharedString::from(node.title.clone());
                                div()
                                    .id(SharedString::from(format!("canvas-title-{thread_id}")))
                                    .flex_1()
                                    .min_w_0()
                                    .overflow_hidden()
                                    .whitespace_nowrap()
                                    .text_ellipsis()
                                    .text_size(z(12.))
                                    .font_weight(gpui::FontWeight::SEMIBOLD)
                                    .tooltip(move |window, cx| Tooltip::new(title.clone()).build(window, cx))
                                    .child(node.title.clone())
                            }),
                    )
                    .map(|d| if show_actions { d.child(cluster) } else { d.child(passive) }),
            )
            .child(
                div().mt(z(6.)).flex_1().min_h_0().overflow_hidden().child(
                    div()
                        .id(SharedString::from(format!("canvas-recap-{thread_id}")))
                        .when(!empty, |d| {
                            let recap = SharedString::from(node.subtitle.clone());
                            d.tooltip(move |window, cx| Tooltip::new(recap.clone()).build(window, cx))
                        })
                        .text_size(z(11.5))
                        .line_height(z(16.8))
                        .line_clamp(6).text_ellipsis()
                        .text_color(if empty { hex(t.faint) } else { hex(t.text_secondary) })
                        .when(empty, |d| d.italic())
                        .child(node.subtitle.clone()),
                ),
            )
            .into_any_element()
    }
}

/// The window width in CSS px at Desktop's zoom (`window.innerWidth` in TS).
pub(crate) fn css_width(window: &Window) -> f64 {
    (f32::from(window.viewport_size().width) / theme::ZOOM) as f64
}
