//! Headless run of the native UI against a live daemon (no window on screen):
//! GPUI's HeadlessAppContext + Metal offscreen renderer + CoreText. The view
//! holds a real `DaemonHost`: it loads the sidebar, opens threads, starts chats
//! and turns, and applies its thread watch itself (timing each event). This
//! binary runs its tasks, simulates input, and draws frames to PNG.
//!
//! noop_native_snapshot --out DIR [--socket PATH] [--width PX] [--height PX]
//!     [--no-sidebar] [--expand-bot BOT_ID]
//!     [--thread ID [--expand-first-command]]
//!     [--thread-file PATH] [--reveal-item ID] [--expand-all]
//!     [--new-chat-bot BOT_ID --type-file PATH]
//!     [--inject-event PATH]
//!     [--wait SECS] [--until-turn-complete] [--mid-every SECS]
//!     [--click-classic] [--fixture-host PATH] [--script PATH] [--desktop-socket PATH]
//!
//! Steps, in order: load the sidebar (`sidebar.png`, skipped with `--no-sidebar`);
//! open `--thread` (`thread.png`) and open its first command row that has
//! output (`expanded.png`); or, with `--thread-file`, show a saved `thread/read`
//! result with no daemon at all (`thread.png`). `--reveal-item` unfolds that
//! item's turn, opens its row and scrolls to it; `--expand-all` unfolds every
//! turn and opens every activity group and row (both before `thread.png`); start a new chat on `--new-chat-bot`, type the file's text
//! into the composer and press Enter (`typed.png`); apply the protocol event
//! in `--inject-event` to the open thread, unsent to the daemon (`injected.png`);
//! then stream until `--wait` runs out or a turn that was not finished at open
//! time finishes. Writes `final.png` and `stats.json`, comparing the assistant
//! text the view holds with a fresh `thread/read`. `--click-classic` then clicks
//! "Switch to classic UI", which exits the process with code 75.
//!
//! `--fixture-host` answers requests from a file instead of a daemon (alone, or with
//! `--thread-file`): `{ "capabilities": {...}, "responses": { "<method>": <result> }, "sidebar": {...},
//! "agentIds": [...] }`. Every request is recorded in `stats.json` `hostRequests`.
//! `--script` runs a JSON array of steps on the open thread before streaming:
//! `{"type": text}`, `{"key": "cmd-enter"}`, `{"snap": "name.png"}`, `{"record": label}`,
//! `{"waitUntil": cond, "timeout": secs}`, `{"wait": secs}`, `{"inject": path}`, or
//! `{"call": name, ...}` (see `run_step`), `{"click": [x, y]}`, `{"rightClick": [x, y]}` or
//! `{"move": [x, y]}` (logical pixels). Recorded states go to `stats.json` `script`.
//! `--theme light|warm|dark|dim` applies a Desktop theme before the first frame.
//! `--prefs-read-only` reads the profile's `native-ui.json` but never writes it.
//! `{"timedDrag": [x1, y1, x2, y2], "steps": n, "label": s}` drags in `n` moves and records
//! each move's frame time (dispatch, render, paint) in `script`. `{"timedScroll": [x, y, dy],
//! "steps": n, "label": s}` does the same for `n` wheel scrolls of `dy` pixels at (x, y).
//! `--desktop-socket PATH` connects the desktop bridge (as `noop_native` does), with or
//! without `--fixture-host`; `web-dev/desktop-bridge-fixture.mjs` serves a fake one.
//! "Copy" buttons write to the report, never to the system clipboard.

#![recursion_limit = "256"]

use std::{
    collections::{BTreeMap, HashSet},
    path::{Path, PathBuf},
    rc::Rc,
    sync::Arc,
    time::{Duration, Instant},
};

use futures_lite::future::block_on;
use gpui::{
    AnyWindowHandle, AppContext as _, Entity, HeadlessAppContext, Keystroke, Modifiers, MouseButton, MouseDownEvent,
    MouseMoveEvent, MouseUpEvent, PlatformInput, Point, px, size,
};
use gpui_component::Root;
use noop_client::{
    host::{Capabilities, DaemonHost, Host, LocalFuture, SidebarData, ThreadWatch},
    protocol::{ProtocolEvent, Thread, is_terminal_status},
};
use noop_app::NoopApp;
use serde_json::{Value, json};

fn draw(cx: &mut HeadlessAppContext, window: AnyWindowHandle) {
    cx.update_window(window, |_, window, cx| window.draw(cx).clear(cx)).unwrap();
    cx.run_until_parked();
}

fn stats(ns: &[u64]) -> Value {
    if ns.is_empty() {
        return json!({ "count": 0 });
    }
    let mut v = ns.to_vec();
    v.sort_unstable();
    let ms = |n: u64| (n as f64 / 1e4).round() / 100.0;
    let p95 = v[((v.len() as f64 * 0.95) as usize).min(v.len() - 1)];
    json!({
        "count": v.len(),
        "mean_ms": ms(v.iter().sum::<u64>() / v.len() as u64),
        "p95_ms": ms(p95),
        "max_ms": ms(*v.last().unwrap()),
    })
}

fn agent_texts(thread: &Thread) -> BTreeMap<String, String> {
    let mut out = BTreeMap::new();
    for turn in thread.turns.as_ref().map(|p| p.data.as_slice()).unwrap_or_default() {
        for item in &turn.items {
            if let Some(text) = item.agent_text() {
                out.insert(item.item_id.clone(), text.to_string());
            }
        }
    }
    out
}

/// The host of a `--thread-file` run: no daemon. Calls answer from `--fixture-host`, else fail.
/// Every request is logged for the report.
#[derive(Default)]
struct OfflineHost {
    fixture: Value,
    requests: std::cell::RefCell<Vec<Value>>,
    /// `--desktop-socket`: a desktop bridge (the Node fixture server in `web-dev/desktop-bridge-fixture.mjs`).
    desktop: Option<(noop_client::Client, async_channel::Receiver<(String, Value)>)>,
}

impl Host for OfflineHost {
    fn capabilities(&self) -> Capabilities {
        let mut caps: Capabilities = serde_json::from_value(self.fixture["capabilities"].clone()).unwrap_or_default();
        // As `DaemonHost`: on only while the bridge is connected.
        caps.set_desktop_bridge(self.desktop.is_some());
        caps
    }
    fn desktop_invoke(&self, channel: &str, args: Vec<Value>) -> LocalFuture<anyhow::Result<Value>> {
        noop_client::host::desktop_invoke(self.desktop.as_ref().map(|(c, _)| c.clone()), channel, args)
    }
    fn desktop_events(&self) -> Option<async_channel::Receiver<(String, Value)>> {
        self.desktop.as_ref().map(|(_, rx)| rx.clone())
    }
    fn request(&self, method: &str, params: Value) -> LocalFuture<anyhow::Result<Value>> {
        self.requests.borrow_mut().push(json!({ "method": method, "params": params }));
        let method = method.to_string();
        let answer = self.fixture["responses"].get(&method).cloned();
        Box::pin(async move {
            match answer {
                Some(Value::Object(o)) if o.contains_key("$error") => anyhow::bail!("{}", o["$error"].as_str().unwrap_or("")),
                Some(result) => Ok(result),
                None => anyhow::bail!("offline snapshot: no host for {method}"),
            }
        })
    }
    fn watch_thread(&self, _: &str, _: Option<&str>) -> LocalFuture<anyhow::Result<ThreadWatch>> {
        Box::pin(async { anyhow::bail!("offline snapshot: no thread watch") })
    }
    fn load_sidebar(&self) -> LocalFuture<anyhow::Result<SidebarData>> {
        let sidebar = serde_json::from_value(self.fixture["sidebar"].clone()).unwrap_or_default();
        Box::pin(async move { Ok(sidebar) })
    }
    fn switch_to_classic(&self) {}
    fn agent_ids(&self) -> LocalFuture<anyhow::Result<Vec<String>>> {
        let ids = serde_json::from_value(self.fixture["agentIds"].clone()).unwrap_or_default();
        Box::pin(async move { Ok(ids) })
    }
    // `appearanceFile`: a Desktop appearance file (a temp copy) for the theme, theme writes and onboarding.
    fn appearance(&self) -> LocalFuture<anyhow::Result<Option<String>>> {
        let file = self.appearance_file();
        Box::pin(async move {
            let Some(text) = file.and_then(|f| std::fs::read_to_string(f).ok()) else { return Ok(None) };
            Ok(serde_json::from_str::<Value>(&text)?["theme"].as_str().map(str::to_string))
        })
    }
    fn set_theme(&self, theme: &str) -> LocalFuture<anyhow::Result<()>> {
        let file = self.appearance_file();
        let theme = theme.to_string();
        Box::pin(async move {
            noop_client::host::StoredAppearance::write_theme(&file.ok_or_else(|| anyhow::anyhow!("Desktop appearance is not ready."))?, &theme)
        })
    }
    fn onboarding_completed(&self) -> LocalFuture<anyhow::Result<Option<bool>>> {
        let file = self.appearance_file();
        Box::pin(async move { file.map(|f| noop_client::host::StoredAppearance::read_onboarding_completed(&f)).transpose() })
    }
}

impl OfflineHost {
    fn appearance_file(&self) -> Option<PathBuf> {
        self.fixture["appearanceFile"].as_str().map(PathBuf::from)
    }
}

fn editor_errors(e: &noop_app::bots_view::BotEditor) -> Value {
    let x = e.errors();
    json!({ "name": x.name, "intro": x.intro, "charter": x.charter, "harness": x.harness, "capabilities": x.capabilities })
}

/// The view's control state, for `{"record": label}`.
fn record_state(app: &NoopApp, cx: &gpui::App, label: &str, started: Instant, copied: &[String]) -> Value {
    let send = app.send_state(cx);
    let chat = &app.chat;
    json!({
        "label": label,
        "tMs": started.elapsed().as_millis(),
        "composer": app.composer_text(cx),
        "queue": chat.queue.iter().map(|m| m.text.clone()).collect::<Vec<_>>(),
        "operation": chat.operation.map(|o| format!("{o:?}")),
        "mode": format!("{:?}", chat.mode),
        "permission": chat.permission.as_str(),
        "followUp": chat.follow_up.as_str(),
        "editingQueued": chat.editing_queued,
        "attachments": chat.attachments.iter().map(|a| json!({ "name": a.name, "mediaType": a.media_type, "bytes": a.byte_length })).collect::<Vec<_>>(),
        "error": chat.error,
        "streamDisconnected": chat.stream_disconnected,
        "slash": app.slash_matches(cx).iter().map(|c| c.command.clone()).collect::<Vec<_>>(),
        "slashIndex": chat.slash_ix,
        "picker": chat.picker.map(|p| format!("{p:?}")),
        "send": { "primary": format!("{:?}", send.primary_action), "disabled": send.send_button_disabled,
                  "blockedReason": send.send_blocked_reason, "alternate": send.alternate_send.map(|f| f.as_str()) },
        "active": app.is_active(),
        "canSteer": chat.meta.can_steer,
        "turns": app.turns.iter().map(|t| json!({ "turnId": t.turn_id, "status": t.status })).collect::<Vec<_>>(),
        "visibleApprovals": app.visible_approvals().iter().map(|a| a.approval_id.clone()).collect::<Vec<_>>(),
        "autoApproved": chat.auto_approved.iter().cloned().collect::<Vec<_>>(),
        "userInputs": app.pending_user_inputs().iter().map(|r| r.input_request_id.clone()).collect::<Vec<_>>(),
        "toasts": app.visible_toasts().iter().map(|t| t.title.clone()).collect::<Vec<_>>(),
        "retryNotice": app.retry_notice(),
        "page": format!("{:?}", app.sidebar_ui.page),
        "group": app.group.as_ref().map(|g| json!({
            "teamId": g.team_id, "composer": g.composer.read(cx).value().to_string(), "mentions": g.mentions,
            "sending": g.sending, "postError": g.post_error, "statusError": g.status_error, "addOpen": g.add_open,
        })),
        "teamNotices": { "error": app.team_notices.error, "pendingId": app.team_notices.pending_id },
        "botEditor": app.bots_ui.editor.as_ref().map(|e| json!({
            "editing": e.editing.as_ref().map(|b| b.bot_id.clone()),
            "form": { "templateId": e.form.template_id, "name": e.form.name, "palette": e.form.palette, "intro": e.form.intro,
                      "charter": e.form.charter, "harness": e.form.harness, "modelRef": e.form.model_ref,
                      "capabilities": e.form.capabilities, "recruitable": e.form.recruitable },
            "hostMcpServers": e.host_mcp_servers, "agents": e.agents, "templates": e.templates.len(),
            "showErrors": e.show_errors, "saving": e.saving, "error": e.error,
            "errors": editor_errors(e),
        })),
        "botsDetail": app.bots_ui.detail,
        "botsError": app.bots_ui.error,
        "confirm": app.sidebar_ui.confirm.as_ref().map(|c| json!({ "title": c.title, "body": c.body, "button": c.button })),
        "goal": chat.meta.goal.as_ref().map(|g| json!({ "objective": g.objective, "status": g.status })),
        "harness": app.harness(),
        "models": app.model_choices().iter().map(|m| m.id.clone()).collect::<Vec<_>>(),
        "shownModel": app.shown_model().map(|m| m.id.clone()),
        "context": app.context_summary().map(|c| json!({ "percentage": c.percentage, "used": c.used_tokens, "window": c.window_tokens, "estimated": c.estimated })),
        "lastUsage": app.last_usage.as_ref().map(|u| json!({ "last": u.last, "total": u.total, "modelContextWindow": u.model_context_window, "modelRef": u.model_ref })),
        "copied": copied,
        "openedUrls": cx.try_global::<noop_app::net::UrlSink>().map(|s| s.0.borrow().clone()).unwrap_or_default(),
        "feedback": app.turns.iter().flat_map(|t| &t.items).filter_map(|i| app.feedback_rating(&i.item_id).map(|r| json!({ "itemId": i.item_id, "rating": r }))).collect::<Vec<_>>(),
        "memberRequests": json!({
            "threads": app.member_requests.threads,
            "approvals": app.member_requests.pending_approvals().iter().map(|a| &a.approval_id).collect::<Vec<_>>(),
            "userInputs": app.member_requests.pending_user_inputs().iter().map(|r| &r.input_request_id).collect::<Vec<_>>(),
            "error": app.member_requests.error,
        }),
        "liveActivity": app.group.as_ref().map(|g| json!(g.live_activity)),
        "schedules": json!({
            "rows": app.schedules.rows.iter().map(|r| json!({ "id": r.id, "threadId": r.thread_id, "time": r.time, "text": r.text, "enabled": r.enabled, "effort": r.effort })).collect::<Vec<_>>(),
            "draft": app.schedules.draft.as_ref().map(|d| json!({ "threadId": d.thread_id, "once": d.once, "effort": d.effort, "time": d.time.read(cx).value().to_string() })),
            "error": app.schedules.error,
            "saving": app.schedules.saving,
        }),
        "review": app.review.as_ref().map(|d| json!({ "reviewer": d.reviewer, "current": d.current, "ready": d.ready, "projectRoot": d.project_root, "projectName": d.project_name, "running": d.running, "error": d.error, "findings": d.run.as_ref().map(|r| r.result.findings.len()) })),
        "memory": json!({
            "events": app.memory.events.iter().map(|e| &e.id).collect::<Vec<_>>(),
            "panel": app.memory.panel.as_ref().map(|p| json!({
                "target": format!("{:?}", p.target),
                "entries": p.file.as_ref().map(|f| f.entries.iter().map(|e| json!({ "id": e.id, "text": e.text })).collect::<Vec<_>>()),
                "chars": p.file.as_ref().map(|f| f.chars),
                "limit": p.file.as_ref().map(|f| f.limit),
                "busy": p.busy,
                "loadError": p.load_error,
                "actionError": p.action_error,
                "editing": p.editing.as_ref().map(|(id, _)| id.clone()),
            })),
            "botEntries": app.memory.bot_entries.iter().map(|(k, v)| (k.clone(), v.len())).collect::<std::collections::BTreeMap<_, _>>(),
            "notesError": app.memory.notes_error,
        }),
        "sidebar": app.sidebar.report(),
        "sidebarState": {
            "sections": app.sidebar.state.sections.iter().map(|s| json!({ "id": s.id, "name": s.name, "collapsed": s.collapsed, "botIds": s.bot_ids })).collect::<Vec<_>>(),
            "pinnedBotIds": app.sidebar.state.pinned_bot_ids,
            "hiddenBotIds": app.sidebar.state.hidden_bot_ids,
            "expandedBotIds": app.sidebar.state.expanded_bot_ids,
            "archivedThreadIds": app.sidebar.state.archived_thread_ids,
            "threadTitles": app.sidebar.state.thread_titles,
            "groupTitles": app.sidebar.state.group_titles,
        },
        "selectedBot": app.selected_bot,
        "selected": app.selected,
        "page": format!("{:?}", app.sidebar_ui.page),
        "renaming": app.sidebar_ui.rename.as_ref().map(|r| format!("{:?}", r.target)),
        "confirm": app.sidebar_ui.confirm.as_ref().map(|c| json!({ "title": c.title, "body": c.body, "button": c.button })),
        "sidebarError": app.sidebar_ui.error,
        "handoff": app.handoff.as_ref().map(|h| json!({ "from": h.from_thread_id, "title": h.from_thread_title, "fromTurn": h.from_turn_id, "toBot": h.to_bot, "submitting": h.submitting })),
        "usageTurn": app.usage_turn,
        "settings": {
            "theme": cx.try_global::<noop_app::theme::ActiveTheme>().map(|t| t.0.as_str()),
            "themeError": app.settings.theme_error,
            "rules": app.settings.rules.as_ref().map(|r| r.iter().map(|r| json!({ "id": r.id, "prefix": r.prefix, "scope": noop_app::settings_view::rule_scope(r) })).collect::<Vec<_>>()),
            "rulesError": app.settings.rules_error,
            "busyRule": app.settings.busy_rule,
        },
        "onboardingPending": app.onboarding_pending,
        "rightSidebar": {
            "open": app.right_ui.open,
            "tab": format!("{:?}", app.right_ui.tab),
            "width": app.right_ui.width,
            "draft": app.right_ui.draft,
            "canvasActive": app.canvas_active(),
            "scopeCurrent": app.right_ui.scope_current,
            "filter": app.right_ui.filter_query,
            "transform": { "x": app.right_ui.transform.x, "y": app.right_ui.transform.y, "scale": app.right_ui.transform.scale },
            "tree": app.right_ui.tree.iter().map(|n| json!({
                "id": n.id, "kind": format!("{:?}", n.kind), "parent": n.parent_node_id, "group": n.group_id, "title": n.title,
                "subtitle": n.subtitle, "status": n.status.label(), "agent": n.agent_id, "turns": n.turn_count, "threads": n.thread_count,
            })).collect::<Vec<_>>(),
            "layout": { "nodes": app.right_ui.layout.nodes.len(), "edges": app.right_ui.layout.edges.len(),
                        "bounds": [app.right_ui.layout.bounds.width, app.right_ui.layout.bounds.height] },
            "viewport": app.right_ui.viewport.get().map(|b| [f32::from(b.size.width), f32::from(b.size.height)]),
        },
        "shortcutsOpen": app.sidebar_ui.shortcuts_open,
            })
}

fn wait_condition(cond: &str) -> Box<dyn Fn(&NoopApp) -> bool> {
    let cond = cond.to_string();
    Box::new(move |a: &NoopApp| match cond.as_str() {
        "running" => a.is_active(),
        "idle" => !a.is_active() && a.chat.operation.is_none(),
        "queueEmpty" => a.chat.queue.is_empty(),
        c if c.starts_with("queue>=") => a.chat.queue.len() >= c[7..].parse().unwrap_or(1),
        c if c.starts_with("turns>=") => a.turns.len() >= c[7..].parse().unwrap_or(1),
        c if c.starts_with("lastTurn:") => a.turns.last().is_some_and(|t| t.status == c[9..]),
        c if c.starts_with("turnsTerminal>=") => {
            a.turns.iter().filter(|t| is_terminal_status(&t.status)).count() >= c[15..].parse().unwrap_or(1)
        }
        other => panic!("unknown wait condition {other}"),
    })
}

/// Unfolds every turn and opens every activity group and row.
fn expand_all(app: &mut NoopApp) {
    let mut groups = Vec::new();
    for turn in &app.turns {
        app.transcript_ui.expanded_turns.insert(turn.turn_id.clone());
        let items = noop_app::transcript::turn_render_items(turn);
        for segment in noop_app::transcript::group_turn_segments(&items) {
            if let noop_app::transcript::Segment::Activity { items, .. } = segment {
                groups.push(items[0].item_id.clone());
            }
        }
    }
    let tools: Vec<String> =
        app.items().filter(|i| noop_app::transcript::is_activity(i)).map(|i| i.item_id.clone()).collect();
    app.transcript_ui.groups.extend(groups.into_iter().map(|g| (g, true)));
    app.transcript_ui.tools.extend(tools.into_iter().map(|t| (t, true)));
}

/// Runs the view's tasks and draws a frame (timed) whenever its watch applied new events.
struct Pump {
    frame_ns: Vec<u64>,
    seen_events: usize,
    /// Turns already terminal when the thread was opened.
    initial_terminal: HashSet<String>,
    done_at: Option<Instant>,
}

impl Pump {
    /// Returns whether new events were applied.
    fn step(&mut self, cx: &mut HeadlessAppContext, window: AnyWindowHandle, app: &Entity<NoopApp>) -> bool {
        cx.run_until_parked();
        let (events, latest) = cx.update(|cx| {
            let a = app.read(cx);
            (a.watch_stats.events, a.latest_turn_id().map(str::to_string).zip(a.turn_status().map(|t| t.0)))
        });
        if let Some((turn_id, status)) = latest {
            if is_terminal_status(&status) && !self.initial_terminal.contains(&turn_id) {
                self.done_at.get_or_insert_with(Instant::now);
            }
        }
        if events == self.seen_events {
            return false;
        }
        self.seen_events = events;
        let start = Instant::now();
        draw(cx, window);
        self.frame_ns.push(start.elapsed().as_nanos() as u64);
        true
    }

    /// Steps until `done` holds; fails after `timeout`.
    fn until(
        &mut self,
        cx: &mut HeadlessAppContext,
        window: AnyWindowHandle,
        app: &Entity<NoopApp>,
        what: &str,
        timeout: Duration,
        done: impl Fn(&NoopApp) -> bool,
    ) -> anyhow::Result<()> {
        let start = Instant::now();
        loop {
            self.step(cx, window, app);
            if cx.update(|cx| done(app.read(cx))) {
                return Ok(());
            }
            anyhow::ensure!(start.elapsed() < timeout, "timed out waiting for {what}");
            std::thread::sleep(Duration::from_millis(5));
        }
    }
}

fn click(cx: &mut HeadlessAppContext, window: AnyWindowHandle, position: Point<gpui::Pixels>) {
    press(cx, window, position, MouseButton::Left);
}

/// A mouse move then a press and release of `button` at `position` (logical pixels).
fn press(cx: &mut HeadlessAppContext, window: AnyWindowHandle, position: Point<gpui::Pixels>, button: MouseButton) {
    let modifiers = Modifiers::default();
    cx.update_window(window, |_, window, cx| {
        window.dispatch_event(PlatformInput::MouseMove(MouseMoveEvent { position, pressed_button: None, modifiers }), cx);
        window.dispatch_event(
            PlatformInput::MouseDown(MouseDownEvent { button, position, modifiers, click_count: 1, first_mouse: false }),
            cx,
        );
        window.dispatch_event(PlatformInput::MouseUp(MouseUpEvent { button, position, modifiers, click_count: 1 }), cx);
    })
    .unwrap();
    cx.run_until_parked();
}

fn scroll(cx: &mut HeadlessAppContext, window: AnyWindowHandle, position: Point<gpui::Pixels>, dy: f32) {
    cx.update_window(window, |_, window, cx| {
        window.dispatch_event(PlatformInput::MouseMove(MouseMoveEvent { position, pressed_button: None, modifiers: Modifiers::default() }), cx);
        window.dispatch_event(
            PlatformInput::Scroll(gpui::ScrollEvent {
                position,
                delta: gpui::ScrollDelta::Pixels(gpui::point(px(0.), px(dy))),
                modifiers: Modifiers::default(),
                touch_phase: gpui::TouchPhase::Moved,
                source: gpui::ScrollSource::Pointer,
            }),
            cx,
        );
    })
    .unwrap();
    cx.run_until_parked();
}

fn drag(cx: &mut HeadlessAppContext, window: AnyWindowHandle, from: Point<gpui::Pixels>, to: Point<gpui::Pixels>, hold: bool) {
    let (modifiers, button) = (Modifiers::default(), MouseButton::Left);
    cx.update_window(window, |_, window, cx| {
        window.dispatch_event(PlatformInput::MouseMove(MouseMoveEvent { position: from, pressed_button: None, modifiers }), cx);
        window.dispatch_event(PlatformInput::MouseDown(MouseDownEvent { button, position: from, modifiers, click_count: 1, first_mouse: false }), cx);
    })
    .unwrap();
    cx.run_until_parked();
    for step in 1..=10 {
        let f = step as f32 / 10.;
        let position = gpui::point(from.x + (to.x - from.x) * f, from.y + (to.y - from.y) * f);
        cx.update_window(window, |_, window, cx| {
            window.dispatch_event(PlatformInput::MouseMove(MouseMoveEvent { position, pressed_button: Some(button), modifiers }), cx);
            window.refresh();
        })
        .unwrap();
        draw(cx, window);
    }
    if hold {
        return;
    }
    cx.update_window(window, |_, window, cx| {
        window.dispatch_event(PlatformInput::MouseUp(MouseUpEvent { button, position: to, modifiers, click_count: 1 }), cx);
    })
    .unwrap();
    cx.run_until_parked();
}

fn mouse_move(cx: &mut HeadlessAppContext, window: AnyWindowHandle, position: Point<gpui::Pixels>) {
    cx.update_window(window, |_, window, cx| {
        window.dispatch_event(
            PlatformInput::MouseMove(MouseMoveEvent { position, pressed_button: None, modifiers: Modifiers::default() }),
            cx,
        );
    })
    .unwrap();
    cx.run_until_parked();
}

fn point(step: &Value) -> Point<gpui::Pixels> {
    Point::new(px(step[0].as_f64().unwrap_or(0.) as f32), px(step[1].as_f64().unwrap_or(0.) as f32))
}

/// `{"call": "action", "action": kind, ...}`: one sidebar action, as a menu item runs it.
fn sidebar_action(step: &Value) -> noop_app::sidebar_view::Action {
    use noop_app::{sidebar::BotTarget, sidebar_view::{Action, Page, RenameTarget}};
    let arg = |k: &str| step[k].as_str().unwrap_or("").to_string();
    let ids = || step["ids"].as_array().map(|a| a.iter().filter_map(|v| v.as_str().map(str::to_string)).collect()).unwrap_or_default();
    match step["action"].as_str().unwrap_or("") {
        "openThread" => Action::OpenThread(arg("id")),
        "clickBot" => Action::ClickBot(arg("id")),
        "toggleBot" => Action::ToggleBotExpanded(arg("id")),
        "newChat" => Action::NewChat(arg("id")),
        "newSection" => Action::NewSection,
        "moveBotToNewSection" => Action::MoveBotToNewSection(arg("id")),
        "moveBot" => Action::MoveBot(
            arg("id"),
            match arg("target").as_str() {
                "pinned" => BotTarget::Pinned(None),
                "unassigned" => BotTarget::Unassigned,
                section => BotTarget::Section(section.to_string(), None),
            },
        ),
        "renameSection" => Action::Rename(RenameTarget::Section(arg("id"))),
        "renameChat" => Action::Rename(RenameTarget::Chat(arg("id"))),
        "renameGroup" => Action::Rename(RenameTarget::Group(arg("id"))),
        "toggleSection" => Action::ToggleSection(arg("id")),
        "moveSection" => Action::MoveSection(arg("id"), step["to"].as_i64().unwrap_or(0) as isize),
        "collapseOthers" => Action::CollapseOthers(arg("id")),
        "deleteSection" => Action::DeleteSection(arg("id")),
        "markRead" => Action::MarkRead(ids()),
        "markUnread" => Action::MarkUnread(arg("id")),
        "archive" => Action::Archive(ids()),
        "unarchive" => Action::Unarchive(arg("id")),
        "setHidden" => Action::SetHidden(arg("id"), step["hidden"].as_bool().unwrap_or(true)),
        "deleteBot" => Action::DeleteBot(arg("id")),
        "deleteChat" => Action::DeleteChat(arg("id")),
        "fork" => Action::Fork(arg("id")),
        "copy" => Action::Copy(arg("text")),
        "showArchived" => Action::ShowPage(Page::Archived),
        "showChat" => Action::ShowPage(Page::Chat),
        "toggleCanvas" => Action::ToggleCanvas,
        "toggleShortcuts" => Action::ToggleShortcuts,
        "openUrl" => Action::OpenUrl(arg("url")),
        "openClassic" => Action::OpenClassic,
        "assignAgent" => Action::AssignAgent,
        other => panic!("unknown sidebar action {other}"),
    }
}

/// Types `text` key by key into the focused element; a newline is Shift+Enter (a new line in the composer).
fn type_text(cx: &mut HeadlessAppContext, window: AnyWindowHandle, text: &str) {
    for ch in text.chars() {
        let keystroke = match ch {
            '\n' => Keystroke::parse("shift-enter").unwrap(),
            ' ' => Keystroke { modifiers: Modifiers::default(), key: "space".into(), key_char: Some(" ".into()) },
            c => Keystroke { modifiers: Modifiers::default(), key: c.to_string(), key_char: Some(c.to_string()) },
        };
        cx.update_window(window, |_, window, cx| {
            window.dispatch_keystroke(keystroke, cx);
        })
        .unwrap();
    }
    cx.run_until_parked();
}

/// Draws until the Markdown views committed their background parses (at most 10 s).
fn settle_markdown(cx: &mut HeadlessAppContext, window: AnyWindowHandle, app: &Entity<NoopApp>) {
    let settle = Instant::now();
    loop {
        draw(cx, window);
        let (model, committed) = cx.update(|cx| app.read(cx).assistant_text_bytes(cx));
        if model == committed || settle.elapsed() > Duration::from_secs(10) {
            break;
        }
        std::thread::sleep(Duration::from_millis(10));
    }
    draw(cx, window);
}

fn save(cx: &mut HeadlessAppContext, window: AnyWindowHandle, out: &Path, name: &str, snapshots: &mut Vec<String>) {
    let path = out.join(name);
    cx.capture_screenshot(window).unwrap().save(&path).unwrap();
    println!("snapshot {}", path.display());
    snapshots.push(name.to_string());
}

struct ScriptCtx<'a> {
    out: &'a Path,
    snapshots: &'a mut Vec<String>,
    states: Vec<Value>,
    started: Instant,
    copied: Rc<std::cell::RefCell<Vec<String>>>,
}

fn dispatch_key(cx: &mut HeadlessAppContext, window: AnyWindowHandle, key: &str) {
    let key: &'static str = Box::leak(key.to_string().into_boxed_str());
    let keystroke = Keystroke::parse(key).unwrap();
    cx.update_window(window, |_, window, cx| {
        window.dispatch_keystroke(keystroke, cx);
    })
    .unwrap();
    cx.run_until_parked();
}

/// One `--script` step.
fn run_step(
    cx: &mut HeadlessAppContext,
    window: AnyWindowHandle,
    app: &Entity<NoopApp>,
    pump: &mut Pump,
    sc: &mut ScriptCtx,
    step: &Value,
) -> anyhow::Result<()> {
    if step.get("click").is_some() {
        draw(cx, window);
        click(cx, window, point(&step["click"]));
        draw(cx, window);
    } else if step.get("rightClick").is_some() {
        draw(cx, window);
        press(cx, window, point(&step["rightClick"]), MouseButton::Right);
        draw(cx, window);
    } else if let Some(v) = step["scroll"].as_array() {
        // `[x, y, dy]`: a wheel scroll of `dy` logical pixels (negative scrolls down).
        draw(cx, window);
        let (position, dy) = (point(&json!([v[0], v[1]])), v[2].as_f64().unwrap_or(0.) as f32);
        scroll(cx, window, position, dy);
        draw(cx, window);
    } else if let Some(v) = step["drag"].as_array() {
        // `[x1, y1, x2, y2]`: press at the first point, move to the second in steps, release
        // (`"hold": true` keeps the button down until a `{"release": [x, y]}` step).
        draw(cx, window);
        drag(cx, window, point(&json!([v[0], v[1]])), point(&json!([v[2], v[3]])), step["hold"].as_bool().unwrap_or(false));
        draw(cx, window);
    } else if let Some(v) = step["timedDrag"].as_array() {
        // `[x1, y1, x2, y2]` in `"steps"` moves (default 60): times each move and its frame.
        draw(cx, window);
        let (from, to) = (point(&json!([v[0], v[1]])), point(&json!([v[2], v[3]])));
        let steps = step["steps"].as_u64().unwrap_or(60) as usize;
        let (modifiers, button) = (Modifiers::default(), MouseButton::Left);
        cx.update_window(window, |_, window, cx| {
            window.dispatch_event(PlatformInput::MouseMove(MouseMoveEvent { position: from, pressed_button: None, modifiers }), cx);
            window.dispatch_event(PlatformInput::MouseDown(MouseDownEvent { button, position: from, modifiers, click_count: 1, first_mouse: false }), cx);
        })?;
        cx.run_until_parked();
        draw(cx, window);
        let mut frames = Vec::with_capacity(steps);
        for i in 1..=steps {
            let f = i as f32 / steps as f32;
            let position = gpui::point(from.x + (to.x - from.x) * f, from.y + (to.y - from.y) * f);
            let start = Instant::now();
            cx.update_window(window, |_, window, cx| {
                window.dispatch_event(PlatformInput::MouseMove(MouseMoveEvent { position, pressed_button: Some(button), modifiers }), cx);
            })?;
            draw(cx, window);
            frames.push(start.elapsed().as_nanos() as u64);
        }
        cx.update_window(window, |_, window, cx| {
            window.dispatch_event(PlatformInput::MouseUp(MouseUpEvent { button, position: to, modifiers, click_count: 1 }), cx);
        })?;
        cx.run_until_parked();
        draw(cx, window);
        let label = step["label"].as_str().unwrap_or("timedDrag");
        let state = json!({ "label": label, "from": v, "steps": steps, "frames": stats(&frames) });
        println!("timedDrag {label}: {state}");
        sc.states.push(state);
    } else if let Some(v) = step["timedScroll"].as_array() {
        // `[x, y, dy]` repeated `"steps"` times (default 60): times each wheel scroll and its frame.
        draw(cx, window);
        let (position, dy) = (point(&json!([v[0], v[1]])), v[2].as_f64().unwrap_or(0.) as f32);
        let steps = step["steps"].as_u64().unwrap_or(60) as usize;
        let mut frames = Vec::with_capacity(steps);
        for _ in 0..steps {
            let start = Instant::now();
            scroll(cx, window, position, dy);
            draw(cx, window);
            frames.push(start.elapsed().as_nanos() as u64);
        }
        let label = step["label"].as_str().unwrap_or("timedScroll");
        let state = json!({ "label": label, "from": v, "steps": steps, "frames": stats(&frames) });
        println!("timedScroll {label}: {state}");
        sc.states.push(state);
    } else if step.get("release").is_some() {
        let position = point(&step["release"]);
        cx.update_window(window, |_, window, cx| {
            window.dispatch_event(PlatformInput::MouseUp(MouseUpEvent { button: MouseButton::Left, position, modifiers: Modifiers::default(), click_count: 1 }), cx);
        })
        .unwrap();
        cx.run_until_parked();
        draw(cx, window);
    } else if step.get("move").is_some() {
        draw(cx, window);
        mouse_move(cx, window, point(&step["move"]));
        draw(cx, window);
    } else if let Some(text) = step["type"].as_str() {
        type_text(cx, window, text);
    } else if let Some(key) = step["key"].as_str() {
        dispatch_key(cx, window, key);
    } else if let Some(name) = step["snap"].as_str() {
        settle_markdown(cx, window, app);
        save(cx, window, sc.out, name, sc.snapshots);
    } else if let Some(label) = step["record"].as_str() {
        draw(cx, window);
        let copied = sc.copied.borrow().clone();
        let state = cx.update(|cx| record_state(app.read(cx), cx, label, sc.started, &copied));
        println!("record {label}: {}", state);
        sc.states.push(state);
    } else if let Some(cond) = step["waitUntil"].as_str() {
        let timeout = Duration::from_secs_f64(step["timeout"].as_f64().unwrap_or(60.0));
        pump.until(cx, window, app, cond, timeout, wait_condition(cond))?;
    } else if let Some(secs) = step["wait"].as_f64() {
        // The headless dispatcher's clock only moves when advanced: a wait advances it by the
        // real time that passed, so UI timers (the onboarding scan's 700 ms floor) fire.
        let start = Instant::now();
        let mut advanced = Duration::ZERO;
        while start.elapsed().as_secs_f64() < secs {
            let elapsed = start.elapsed();
            cx.advance_clock(elapsed - advanced);
            advanced = elapsed;
            if !pump.step(cx, window, app) {
                std::thread::sleep(Duration::from_millis(5));
            }
        }
    } else if let Some(file) = step["inject"].as_str() {
        let mut event: Value = serde_json::from_str(&std::fs::read_to_string(file)?)?;
        let selected = cx.update(|cx| app.read(cx).selected.clone()).unwrap_or_default();
        event["threadId"] = json!(selected);
        for pointer in ["/event/approval", "/event/request"] {
            if let Some(inner) = event.pointer_mut(pointer) {
                inner["threadId"] = json!(selected);
            }
        }
        let event: ProtocolEvent = serde_json::from_value(event)?;
        cx.update(|cx| app.update(cx, |a, cx| { a.apply_event(event, cx); a.after_change(cx); }));
    } else if let Some(call) = step["call"].as_str() {
        let arg = |k: &str| step[k].as_str().unwrap_or("").to_string();
        let index = step["index"].as_u64().unwrap_or(0) as usize;
        cx.update_window(window, |_, window, cx| {
            app.update(cx, |a, cx| match call {
                "retryLast" => {
                    let prompt = a
                        .turns
                        .iter()
                        .rev()
                        .find_map(|t| {
                            let items = noop_app::transcript::turn_render_items(t);
                            let p = noop_app::transcript::extract_turn_user_prompt(&items);
                            (!p.is_empty()).then_some(p)
                        })
                        .unwrap_or_default();
                    a.retry_turn(prompt, cx);
                }
                "openOther" => {
                    if let Some(id) = a.visible_approvals().first().map(|x| x.approval_id.clone()) {
                        a.open_other(id, window, cx);
                    }
                }
                "picker" => {
                    a.chat.picker = match arg("value").as_str() {
                        "model" => Some(noop_app::chat::Picker::Model),
                        "permission" => Some(noop_app::chat::Picker::Permission),
                        "context" => Some(noop_app::chat::Picker::Context),
                        _ => None,
                    };
                    cx.notify();
                }
                "permission" => {
                    let mode = noop_app::composer_model::PermissionMode::parse(&arg("value")).expect("permission mode");
                    a.set_permission(mode, cx);
                }
                "followUp" => {
                    a.chat.follow_up = if arg("value") == "steer" {
                        noop_app::composer_model::FollowUp::Steer
                    } else {
                        noop_app::composer_model::FollowUp::Queue
                    };
                    cx.notify();
                }
                "sendQueuedNow" => {
                    if let Some(id) = a.chat.queue.get(index).map(|m| m.id.clone()) {
                        a.send_queued_now(id, cx);
                    }
                }
                "moveQueued" => {
                    if let Some(id) = a.chat.queue.get(index).map(|m| m.id.clone()) {
                        a.move_queued(&id, step["delta"].as_i64().unwrap_or(1) as isize, cx);
                    }
                }
                "editQueued" => {
                    if let Some(id) = a.chat.queue.get(index).map(|m| m.id.clone()) {
                        a.edit_queued(&id, window, cx);
                    }
                }
                "setText" => a.set_composer_text(&arg("text"), window, cx),
                "clearDraft" => {
                    a.chat.attachments.clear();
                    a.set_composer_text("", window, cx);
                }
                "focus" => a.focus_composer(window, cx),
                "toggleAnswer" => a.toggle_answer(&arg("request"), &arg("question"), &arg("option"), cx),
                "attachFile" => {
                    let path = PathBuf::from(arg("path"));
                    let name = path.file_name().unwrap().to_string_lossy().to_string();
                    a.add_attachment(name, std::fs::read(&path).expect("attachment file"), cx);
                }
                "copyCommand" => {
                    let command = a
                        .visible_approvals()
                        .first()
                        .and_then(|x| noop_app::approval_model::approval_detail(x).command);
                    if let Some(command) = command {
                        a.copy_text(command, cx);
                    }
                }
                "clickFirst" => {
                    // Answers the first visible approval with the choice of this id.
                    if let Some(id) = a.visible_approvals().first().map(|x| x.approval_id.clone()) {
                        a.respond_approval(id, arg("choice"), None, cx);
                    }
                }
                "action" => {
                    // `$selected` / `$lastSection` stand for objects the script itself created.
                    let selected = a.selected.clone().unwrap_or_default();
                    let last_section = a.sidebar.state.sections.last().map(|s| s.id.clone()).unwrap_or_default();
                    // `$myBot`: the bot named `botName` (one the script itself created).
                    let my_bot = step["botName"].as_str().map(|n| a.sidebar.bots.iter().find(|b| b.name == n).expect("botName not found").bot_id.clone()).unwrap_or_default();
                    let text = step.to_string().replace("$selected", &selected).replace("$lastSection", &last_section).replace("$myBot", &my_bot);
                    let step: Value = serde_json::from_str(&text).unwrap();
                    a.run_action(sidebar_action(&step), window, cx)
                }
                "acceptConfirm" => a.accept_confirm(cx),
                "cancelConfirm" => a.cancel_confirm(cx),
                "clearSelection" => a.clear_selection(cx),
                "openHandoff" => a.open_handoff(step["turn"].as_str().map(str::to_string), window, cx),
                "submitHandoff" => a.submit_handoff(cx),
                "respondApproval" => a.respond_approval(arg("approval"), arg("choice"), None, cx),
                "feedback" => {
                    let rating = arg("rating");
                    a.toggle_feedback(&arg("item"), &rating, cx);
                }
                "openUsage" => {
                    a.usage_turn = Some(arg("turn"));
                    cx.notify();
                }
                "openGroup" => {
                    // `team` names a team id; without it, the `index`th team of the sidebar's Groups.
                    let team = step["team"].as_str().map(str::to_string).or_else(|| a.sidebar.team_groups.get(index).map(|g| g.team.team_id.clone()));
                    a.open_group(team.expect("a team to open"), window, cx);
                }
                "postToTeam" => a.post_to_team(window, cx),
                "openBots" => {
                    a.bots_ui.detail = step["bot"].as_str().map(str::to_string);
                    a.run_action(noop_app::sidebar_view::Action::ShowPage(noop_app::sidebar_view::Page::Bots), window, cx);
                }
                "newBot" => {
                    // `section` puts it in that section afterwards (the sidebar's "New bot in section").
                    let section = step["section"].as_str().map(str::to_string);
                    if step["fromPage"].as_bool().unwrap_or(false) {
                        a.open_bot_editor(None, noop_app::bots_view::CreatedFrom::Page, window, cx);
                    } else {
                        a.run_action(noop_app::sidebar_view::Action::NewBot(section), window, cx);
                    }
                }
                "editBot" => {
                    // `name` picks the bot by name (the script's own throwaway bot).
                    let id = step["bot"].as_str().map(str::to_string).or_else(|| a.sidebar.bots.iter().find(|b| b.name == arg("name")).map(|b| b.bot_id.clone()));
                    a.run_action(noop_app::sidebar_view::Action::EditBot(id.expect("bot to edit")), window, cx);
                }
                "focusBotField" => {
                    if let Some(e) = &a.bots_ui.editor {
                        match arg("field").as_str() {
                            "name" => e.name.update(cx, |s, cx| s.focus(window, cx)),
                            "charter" => e.charter.update(cx, |s, cx| s.focus(window, cx)),
                            "intro" => e.intro.update(cx, |s, cx| s.focus(window, cx)),
                            "model" => e.model.update(cx, |s, cx| s.focus(window, cx)),
                            "capability" => e.capability.update(cx, |s, cx| s.focus(window, cx)),
                            other => panic!("unknown field {other}"),
                        }
                    }
                }
                "setBotForm" => {
                    // Non-text fields: `harness`, `palette`, `recruitable`, `hostMcpServers`, `template`.
                    if let Some(e) = a.bots_ui.editor.as_mut() {
                        if let Some(h) = step["harness"].as_str() { e.form.harness = h.to_string(); e.form.model_ref.clear(); e.form.account_ref.clear(); }
                        if let Some(p) = step["palette"].as_str() { e.form.palette = p.to_string(); }
                        if let Some(r) = step["recruitable"].as_bool() { e.form.recruitable = r; }
                        if let Some(h) = step["hostMcpServers"].as_bool() { e.host_mcp_servers = h; }
                        if let Some(c) = step["removeCapability"].as_str() { e.form.capabilities.retain(|x| x != c); }
                    }
                    cx.notify();
                }
                "saveBot" => a.save_bot_editor(window, cx),
                "startBotThread" => {
                    // A chat on the bot named `botName` (the script's own), with no turn; not opened.
                    let bot = a.sidebar.bots.iter().find(|b| Some(b.name.as_str()) == step["botName"].as_str()).map(|b| b.bot_id.clone()).expect("bot");
                    let host = a.host();
                    cx.spawn(async move |this, cx| {
                        let result = host.start_bot_thread(&bot, None).await;
                        let _ = this.update(cx, |this, cx| {
                            if let Err(error) = result {
                                this.chat.error = Some(error.to_string());
                            }
                            this.load_sidebar(cx);
                        });
                    })
                    .detach();
                }
                "openSchedules" => a.open_schedules(cx),
                "newSchedule" => a.open_schedule_form(None, window, cx),
                "editSchedule" => {
                    // The row whose text is `text`.
                    let row = a.schedules.rows.iter().find(|r| r.text == arg("text")).cloned();
                    a.open_schedule_form(Some(row.expect("schedule to edit")), window, cx);
                }
                "setScheduleForm" => {
                    // `thread` (id) or `threadOfBot` (the script's own bot, by name); `once`, `time`, `text`, `effort`.
                    let thread = step["thread"].as_str().map(str::to_string).or_else(|| {
                        let name = step["threadOfBot"].as_str()?;
                        let bot = a.sidebar.bots.iter().find(|b| b.name == name).expect("threadOfBot not found").bot_id.clone();
                        Some(a.sidebar.chats.iter().find(|c| c.bot_id == bot).expect("threadOfBot has no chat").thread_id.clone())
                    });
                    if let Some(thread) = thread {
                        a.pick_schedule_chat(thread, true, cx);
                    }
                    if let Some(once) = step["once"].as_bool() {
                        a.set_schedule_once(once, window, cx);
                    }
                    if let Some(draft) = &mut a.schedules.draft {
                        if let Some(time) = step["time"].as_str() {
                            draft.time.update(cx, |s, cx| s.set_value(time.to_string(), window, cx));
                        }
                        if let Some(text) = step["text"].as_str() {
                            draft.text.update(cx, |s, cx| s.set_value(text.to_string(), window, cx));
                        }
                        if let Some(effort) = step.get("effort") {
                            draft.effort = effort.as_str().map(str::to_string);
                        }
                    }
                    cx.notify();
                }
                "saveSchedule" => a.save_schedule(cx),
                "toggleSchedule" => {
                    let row = a.schedules.rows.iter().find(|r| r.text == arg("text")).cloned();
                    a.toggle_schedule(&row.expect("schedule"), cx);
                }
                "deleteSchedule" => {
                    // Opens "Delete schedule at …?" for the row whose text is `text`.
                    let row = a.schedules.rows.iter().find(|r| r.text == arg("text")).cloned().expect("schedule");
                    a.sidebar_ui.confirm = Some(noop_app::sidebar_view::Confirm {
                        title: format!("Delete schedule at {}?", row.time),
                        body: row.text.clone(),
                        button: "Delete",
                        danger: true,
                        action: noop_app::sidebar_view::Confirmed::DeleteSchedule(row.id),
                    });
                    cx.notify();
                }
                "openReview" => a.open_review(window, cx),
                "setReview" => {
                    // `reviewer`, `kind` (uncommittedChanges|baseBranch|commit|custom), `branch`, `sha`, `instructions`.
                    if let Some(d) = &mut a.review {
                        if let Some(r) = step["reviewer"].as_str() {
                            d.reviewer = r.to_string();
                        }
                        if let Some(k) = step["kind"].as_str() {
                            use noop_app::review_view::TargetKind::*;
                            d.kind = match k { "baseBranch" => BaseBranch, "commit" => Commit, "custom" => Custom, _ => Uncommitted };
                        }
                        for (key, field) in [("branch", d.branch.clone()), ("sha", d.sha.clone())] {
                            if let Some(v) = step[key].as_str() {
                                field.update(cx, |s, cx| s.set_value(v.to_string(), window, cx));
                            }
                        }
                        if let Some(v) = step["instructions"].as_str() {
                            d.instructions.update(cx, |s, cx| s.set_value(v.to_string(), window, cx));
                        }
                    }
                    cx.notify();
                }
                "startReview" => a.start_review(cx),
                // "Review inline in this Codex chat" in the dialog.
                "reviewInline" => {
                    a.review = None;
                    a.review_inline(cx);
                }
                "startMemory" => a.start_memory(cx),
                "openMemory" => {
                    // `bot` by id, or `botName` (the script's own throwaway bot); neither: About you.
                    let bot = step["bot"].as_str().map(str::to_string).or_else(|| step["botName"].as_str().map(|n| a.sidebar.bots.iter().find(|b| b.name == n).expect("botName not found").bot_id.clone()));
                    a.open_memory(bot.map_or(noop_app::memory_model::MemoryTarget::User, noop_app::memory_model::MemoryTarget::Bot), cx);
                }
                "memoryDraft" => {
                    if let Some(panel) = &a.memory.panel {
                        let text = arg("text");
                        panel.draft.update(cx, |s, cx| s.set_value(text.clone(), window, cx));
                    }
                }
                "memoryAdd" => a.memory_add(cx),
                "memoryEdit" => {
                    // Edits the entry whose text is `entry` to `text`.
                    let id = a.memory.panel.as_ref().and_then(|p| p.file.as_ref()?.entries.iter().find(|e| e.text == arg("entry")).map(|e| e.id.clone()));
                    a.memory_start_edit(id.expect("entry to edit"), window, cx);
                    if let Some((_, field)) = a.memory.panel.as_ref().and_then(|p| p.editing.clone()) {
                        let text = arg("text");
                        field.update(cx, |s, cx| s.set_value(text.clone(), window, cx));
                    }
                }
                "memorySaveEdit" => a.memory_save_edit(cx),
                "memoryRemove" => {
                    // Opens "Remove this memory?" for the entry whose text is `entry`.
                    let entry = a.memory.panel.as_ref().and_then(|p| p.file.as_ref()?.entries.iter().find(|e| e.text == arg("entry")).cloned());
                    let entry = entry.expect("entry to remove");
                    a.sidebar_ui.confirm = Some(noop_app::sidebar_view::Confirm {
                        title: "Remove this memory?".into(),
                        body: entry.text,
                        button: "Remove",
                        danger: true,
                        action: noop_app::sidebar_view::Confirmed::RemoveMemory(entry.id),
                    });
                    cx.notify();
                }
                "memoryUndo" => a.memory_undo(arg("event"), cx),
                "noteUndo" => a.memory_note_undo(arg("event"), cx),
                "closeBotEditor" => a.close_bot_editor(cx),
                "deleteBotFromPage" => {
                    let bot = a.sidebar.bots.iter().find(|b| b.name == arg("name")).cloned();
                    a.confirm_delete_bot_from_page(&bot.expect("bot to delete"), cx);
                }
                "setGroupText" => {
                    if let Some(group) = &a.group {
                        let text = arg("text");
                        group.composer.update(cx, |state, cx| {
                            state.set_value(text.clone(), window, cx);
                            let end = state.text().len();
                            let position = gpui_component::input::RopeExt::offset_to_position(state.text(), end);
                            state.set_cursor_position(position, window, cx);
                        });
                    }
                }
                "focusGroup" => {
                    if let Some(group) = &a.group {
                        group.composer.update(cx, |state, cx| state.focus(window, cx));
                    }
                }
                "pickMention" => a.pick_mention(arg("name"), window, cx),
                "stopParty" => {
                    let party = a.sidebar.parties.iter().find(|p| p.name == arg("name") && a.group.as_ref().is_some_and(|g| g.team_id == p.team_id)).cloned();
                    a.confirm_stop_party(&party.expect("party"), cx);
                }
                "openAddBots" => {
                    if let Some(group) = a.group.as_mut() {
                        group.add_open = true;
                    }
                    cx.notify();
                }
                "pickAddBot" => {
                    if let Some(group) = a.group.as_mut() {
                        group.add_picked.push(arg("bot"));
                    }
                    cx.notify();
                }
                "addBots" => a.add_bots(cx),
                "openThread" => a.open_thread(arg("thread"), cx),
                "steerPending" => a.run_pending_message("orchestration/steer-pending-message", arg("message"), arg("party"), cx),
                "theme" => {
                    let id = noop_app::theme::ThemeId::parse(&arg("value")).expect("theme name");
                    noop_app::theme::apply(id, cx);
                }
                "openSettings" => a.open_settings(cx),
                // The app's own start-up loads (appearance, account, platform state), as the real window runs them.
                "start" => a.start(cx),
                // The theme picker (writes through the host, then applies).
                "settingsTheme" => a.set_settings_theme(noop_app::theme::ThemeId::parse(&arg("value")).expect("theme name"), cx),
                "settingsFollowUp" => a.set_follow_up_behavior(
                    if arg("value") == "steer" { noop_app::composer_model::FollowUp::Steer } else { noop_app::composer_model::FollowUp::Queue },
                    cx,
                ),
                "removeApprovalRule" => a.remove_approval_rule(arg("rule"), cx),
                "checkOnboarding" => a.check_onboarding(cx),
                // Desktop bridge sections (Default models, Supported coding agents, Agent runtime).
                "setDefaultModel" => {
                    let harness = match arg("harness").as_str() {
                        "codex" => "codex",
                        "claude" => "claude",
                        _ => "opencode",
                    };
                    a.set_default_model(harness, step["effort"].as_bool().unwrap_or(false), arg("value"), cx)
                }
                "selectDriver" => a.select_driver(
                    match arg("value").as_str() {
                        "claude" => "claude",
                        "opencode" => "opencode",
                        _ => "codex",
                    },
                    cx,
                ),
                "scanAgents" => a.scan_local_agents(cx),
                "toggleManaged" => a.toggle_managed_agent(arg("agent"), cx),
                "agentsShowAll" => {
                    a.settings.platform.show_all = step["value"].as_bool().unwrap_or(true);
                    cx.notify();
                }
                "agentSignIn" => a.agent_readiness_call("desktop:sign-in-agent", json!(arg("agent")), cx),
                "agentCheckAgain" => a.agent_readiness_call("desktop:check-agent-readiness", json!([arg("agent")]), cx),
                "openAgentKey" => a.open_key_dialog(arg("agent"), arg("name"), arg("env"), window, cx),
                "saveAgentKey" => a.save_agent_api_key(cx),
                "closeAgentKey" => a.close_key_dialog(window, cx),
                "restartRuntime" => a.restart_agent_runtime(cx),
                // Opens a chat without marking it read (no `sidebar/update`).
                "selectThread" => a.select_thread(arg("thread"), cx),
                "rightOpen" => a.set_right_open(step["value"].as_bool().unwrap_or(true), cx),
                "rightTab" => a.select_right_tab(
                    if arg("value") == "browser" { noop_app::right_sidebar_view::Tab::Browser } else { noop_app::right_sidebar_view::Tab::Canvas },
                    cx,
                ),
                "canvasScope" => a.set_canvas_scope(arg("value") == "current", cx),
                "canvasFit" => a.canvas_fit(cx),
                "canvasFocus" => a.canvas_focus_selected(cx),
                "canvasZoom" => a.canvas_zoom(step["delta"].as_f64().unwrap_or(0.14), cx),
                "canvasFilter" => {
                    let text = arg("text");
                    a.right_ui.filter.update(cx, |state, cx| state.set_value(text.clone(), window, cx));
                    a.right_ui.filter_query = text;
                    cx.notify();
                }
                "refreshRecap" => a.refresh_recap(arg("thread"), cx),
                "revealGroup" => {
                    let node = a.right_ui.tree.iter().find(|n| n.id == arg("node")).cloned();
                    a.reveal_group(&node.expect("canvas node"), cx);
                }
                "handoffFor" => a.open_handoff_for(arg("thread"), None, window, cx),
                "closeThreadId" => a.close_thread_id(arg("thread"), cx),
                // Desktop bridge sections ported in slice 13 (`bridge_script.rs`).
                other if other.starts_with("bridge.") => a.bridge_script_call(&other[7..], step, window, cx),
                other => panic!("unknown call {other}"),
            })
        })?;
        cx.run_until_parked();
    } else {
        anyhow::bail!("unknown script step {step}");
    }
    Ok(())
}

fn main() -> anyhow::Result<()> {
    let mut out = PathBuf::from("snapshots");
    let mut socket: Option<PathBuf> = None;
    let mut thread_arg: Option<String> = None;
    let mut thread_file: Option<PathBuf> = None;
    let mut reveal_item: Option<String> = None;
    let mut expand_everything = false;
    let mut no_sidebar = false;
    let mut expand_first_command = false;
    let mut expand_bot: Option<String> = None;
    let mut new_chat_bot: Option<String> = None;
    let mut type_file: Option<PathBuf> = None;
    let mut inject_event: Option<PathBuf> = None;
    let mut wait: Option<f64> = None;
    let mut until_turn_complete = false;
    let mut click_classic = false;
    let mut mid_every = 5.0;
    let mut fixture_host: Option<PathBuf> = None;
    let mut desktop_socket: Option<PathBuf> = None;
    let mut script: Option<PathBuf> = None;
    let mut theme_arg: Option<String> = None;
    let mut prefs_read_only = false;
    let (mut width, mut height) = (1200.0, 900.0);
    let mut args = std::env::args().skip(1);
    while let Some(arg) = args.next() {
        let mut value = || args.next().unwrap_or_else(|| panic!("{arg} needs a value"));
        match arg.as_str() {
            "--out" => out = value().into(),
            "--socket" => socket = Some(value().into()),
            "--thread" => thread_arg = Some(value()),
            "--thread-file" => thread_file = Some(value().into()),
            "--reveal-item" => reveal_item = Some(value()),
            "--expand-all" => expand_everything = true,
            "--no-sidebar" => no_sidebar = true,
            "--expand-first-command" => expand_first_command = true,
            "--expand-bot" => expand_bot = Some(value()),
            "--new-chat-bot" => new_chat_bot = Some(value()),
            "--type-file" => type_file = Some(value().into()),
            "--inject-event" => inject_event = Some(value().into()),
            "--wait" => wait = Some(value().parse()?),
            "--until-turn-complete" => until_turn_complete = true,
            "--click-classic" => click_classic = true,
            "--mid-every" => mid_every = value().parse()?,
            "--fixture-host" => fixture_host = Some(value().into()),
            "--desktop-socket" => desktop_socket = Some(PathBuf::from(value())),
            "--script" => script = Some(value().into()),
            "--theme" => theme_arg = Some(value()),
            "--prefs-read-only" => prefs_read_only = true,
            "--width" => width = value().parse()?,
            "--height" => height = value().parse()?,
            _ => anyhow::bail!("unknown argument {arg}"),
        }
    }
    anyhow::ensure!(new_chat_bot.is_some() == type_file.is_some(), "--new-chat-bot and --type-file go together");
    std::fs::create_dir_all(&out)?;
    let started = Instant::now();
    let mut report = serde_json::Map::new();
    let mut offline: Option<Rc<OfflineHost>> = None;
    let host: Rc<dyn Host> = if thread_file.is_some() || fixture_host.is_some() {
        let fixture: Value = match &fixture_host {
            Some(path) => serde_json::from_str(&std::fs::read_to_string(path)?)?,
            None => Value::Null,
        };
        // A fixture with a sidebar loads it, so the thread has a bot and harness.
        no_sidebar = fixture.get("sidebar").is_none();
        let desktop = desktop_socket.as_deref().map(noop_client::host::connect_desktop).transpose()?;
        let host = Rc::new(OfflineHost { fixture, desktop, ..Default::default() });
        offline = Some(host.clone());
        host
    } else {
        let socket = match socket {
            Some(path) => path,
            None => {
                let home = std::env::var_os("NOOP_HOME").filter(|v| !v.is_empty()).map(PathBuf::from);
                noop_client::socket_path_for_noop_home(home.as_deref())?
            }
        };
        report.insert("socket".into(), json!(socket));
        let mut host = DaemonHost::connect(&socket)?;
        if let Some(path) = &desktop_socket {
            host = host.with_desktop_socket(path)?;
        }
        // `$NOOP_HOME/config` holds the detected agents and `native-ui.json`, as for `noop_native`.
        if let Some(home) = std::env::var_os("NOOP_HOME").filter(|v| !v.is_empty()) {
            host = host.with_noop_home(Path::new(&home));
        }
        Rc::new(host)
    };

    let text_system = gpui_platform::current_platform(true).text_system();
    let mut cx = HeadlessAppContext::with_platform(text_system, Arc::new(noop_app::assets::AppAssets), gpui_platform::current_headless_renderer);
    cx.update(noop_app::init);
    if let Some(name) = &theme_arg {
        let id = noop_app::theme::ThemeId::parse(name).ok_or_else(|| anyhow::anyhow!("unknown theme {name}"))?;
        cx.update(|cx| noop_app::theme::apply(id, cx));
    }
    let mut app: Option<Entity<NoopApp>> = None;
    let view_host = host.clone();
    let window = cx.open_window(size(px(width), px(height)), |window, cx| {
        let view = cx.new(|cx| NoopApp::new(view_host, window, cx));
        app = Some(view.clone());
        cx.new(|cx| Root::new(view, window, cx))
    })?;
    let app = app.unwrap();
    if prefs_read_only {
        // A real profile's `native-ui.json` is read, never written.
        cx.update(|cx| app.update(cx, |a, _| a.chat.prefs.detach()));
    }
    let window: AnyWindowHandle = window.into();
    // "Copy command" never reaches the system clipboard here.
    let copied: Rc<std::cell::RefCell<Vec<String>>> = Rc::default();
    cx.update(|cx| cx.set_global(noop_app::ClipboardSink(copied.clone())));
    // Links opened from the UI are recorded, never handed to the system browser.
    cx.update(|cx| cx.set_global(noop_app::net::UrlSink(Rc::default())));
    cx.simulate_window_scale_factor_change(window, 2.0);
    let mut pump = Pump { frame_ns: Vec::new(), seen_events: 0, initial_terminal: HashSet::new(), done_at: None };
    let mut snapshots = Vec::new();

    // 1. Sidebar.
    if !no_sidebar {
    let sidebar_start = Instant::now();
    cx.update(|cx| app.update(cx, |a, cx| a.load_sidebar(cx)));
    pump.until(&mut cx, window, &app, "the sidebar", Duration::from_secs(120), |a| a.sidebar_load_ms.is_some())?;
    let sidebar_wall_ms = sidebar_start.elapsed().as_secs_f64() * 1000.0;
    if let Some(bot) = &expand_bot {
        cx.update_window(window, |_, window, cx| {
            app.update(cx, |a, cx| a.run_action(noop_app::sidebar_view::Action::ToggleBotExpanded(bot.clone()), window, cx))
        })?;
    }
    draw(&mut cx, window);
    save(&mut cx, window, &out, "sidebar.png", &mut snapshots);
    report.insert(
        "sidebar".into(),
        cx.update(|cx| {
            let a = app.read(cx);
            let mut report = a.sidebar.report();
            report["loadMs"] = json!(a.sidebar_load_ms.map(f64::round));
            report["wallMs"] = json!(sidebar_wall_ms.round());
            report
        }),
    );
    }

    // A saved `thread/read` result, shown with no daemon.
    if let Some(file) = &thread_file {
        let mut value: Value = serde_json::from_str(&std::fs::read_to_string(file)?)?;
        if value.get("thread").is_some() {
            value = value["thread"].take();
        }
        let thread: Thread = serde_json::from_value(value)?;
        cx.update(|cx| app.update(cx, |a, cx| a.load_thread(thread, cx)));
        cx.update(|cx| {
            app.update(cx, |a, cx| {
                if expand_everything {
                    expand_all(a);
                }
                if let Some(id) = &reveal_item {
                    a.reveal_item(id, cx);
                }
                cx.notify();
            })
        });
        settle_markdown(&mut cx, window, &app);
        save(&mut cx, window, &out, "thread.png", &mut snapshots);
        report.insert("threadFile".into(), json!(file));
    }

    // 2. An existing thread, and a click on its first command row that has output.
    let mut thread_id: Option<String> = None;
    if let Some(id) = thread_arg {
        let attach = Instant::now();
        cx.update(|cx| app.update(cx, |a, cx| a.select_thread(id.clone(), cx)));
        pump.until(&mut cx, window, &app, "the thread", Duration::from_secs(60), |a| a.watching())?;
        report.insert("attachMs".into(), json!((attach.elapsed().as_secs_f64() * 1000.0).round()));
        cx.update(|cx| {
            app.update(cx, |a, cx| {
                if expand_everything {
                    expand_all(a);
                }
                if let Some(id) = &reveal_item {
                    a.reveal_item(id, cx);
                }
                cx.notify();
            })
        });
        settle_markdown(&mut cx, window, &app);
        save(&mut cx, window, &out, "thread.png", &mut snapshots);
        if expand_first_command {
            let target = cx.update(|cx| {
                app.read(cx)
                    .items()
                    .find(|i| i.command_output().is_some_and(|(t, _)| !t.trim().is_empty()))
                    .map(|i| i.item_id.clone())
            });
            let item_id = target.ok_or_else(|| anyhow::anyhow!("no command with output in {id}"))?;
            let ix = cx
                .update(|cx| app.update(cx, |a, cx| a.reveal_item(&item_id, cx)))
                .ok_or_else(|| anyhow::anyhow!("{item_id} is in no turn"))?;
            settle_markdown(&mut cx, window, &app);
            // The first scroll used the turn's old height; scroll again now that it is measured.
            cx.update(|cx| app.read(cx).reveal_row(ix));
            settle_markdown(&mut cx, window, &app);
            save(&mut cx, window, &out, "expanded.png", &mut snapshots);
            report.insert(
                "commandExpand".into(),
                cx.update(|cx| {
                    let a = app.read(cx);
                    let item = a.items().find(|i| i.item_id == item_id).unwrap();
                    let noop_client::protocol::ItemBody::CommandExecution(command) = &item.body else { unreachable!() };
                    json!({
                        "turnIndex": ix,
                        "itemId": item.item_id,
                        "command": command.command,
                        "exitCode": command.exit_code,
                        "durationMs": command.duration_ms,
                        "outputBytes": item.command_output().map(|(t, _)| t.len()),
                        "outputTruncated": item.command_output().map(|(_, t)| t),
                        "turnBounds": a.row_bounds(ix).map(|b| [f32::from(b.origin.y), f32::from(b.size.height)]),
                        "openAfterReveal": a.transcript_ui.tools.get(&item.item_id).copied().unwrap_or(false),
                    })
                }),
            );
        }
        thread_id = Some(id);
    }

    // 3. A new chat on a bot, started from the composer with Enter.
    if let (Some(bot), Some(file)) = (&new_chat_bot, &type_file) {
        let prompt = std::fs::read_to_string(file)?;
        cx.update(|cx| {
            app.update(cx, |a, cx| {
                a.selected_bot = Some(bot.clone());
                a.new_chat(cx);
            })
        });
        let before = cx.update(|cx| app.read(cx).selected.clone());
        pump.until(&mut cx, window, &app, "the new chat", Duration::from_secs(60), move |a| {
            a.watching() && a.selected != before
        })?;
        let id = cx.update(|cx| app.read(cx).selected.clone()).unwrap();
        std::fs::write(out.join("thread-id"), format!("{id}\n"))?;
        cx.update_window(window, |_, window, cx| app.update(cx, |a, cx| a.focus_composer(window, cx)))?;
        draw(&mut cx, window);
        type_text(&mut cx, window, &prompt);
        let typed = cx.update(|cx| app.read(cx).composer_text(cx));
        draw(&mut cx, window);
        save(&mut cx, window, &out, "typed.png", &mut snapshots);
        let sent_at = Instant::now();
        cx.update_window(window, |_, window, cx| {
            window.dispatch_keystroke(Keystroke::parse("enter").unwrap(), cx);
        })?;
        let cleared = cx.update(|cx| app.read(cx).composer_text(cx)).is_empty();
        report.insert(
            "composer".into(),
            json!({
                "threadId": id,
                "bot": bot,
                "promptBytes": prompt.len(),
                "typedEqualsPrompt": typed == prompt,
                "typedEqualsPromptTrimmed": typed.trim() == prompt.trim(),
                "clearedOnEnter": cleared,
            }),
        );
        report.insert("sentAtMsSinceStart".into(), json!((sent_at - started).as_millis()));
        thread_id = Some(id);
    }

    // 4. A protocol event applied to the open thread only (not sent to the daemon).
    if let Some(file) = &inject_event {
        let mut event: Value = serde_json::from_str(&std::fs::read_to_string(file)?)?;
        let selected = cx.update(|cx| app.read(cx).selected.clone()).unwrap_or_default();
        event["threadId"] = json!(selected);
        if let Some(approval) = event.pointer_mut("/event/approval") {
            approval["threadId"] = json!(selected);
        }
        let event: ProtocolEvent = serde_json::from_value(event)?;
        cx.update(|cx| app.update(cx, |a, cx| a.apply_event(event, cx)));
        draw(&mut cx, window);
        save(&mut cx, window, &out, "injected.png", &mut snapshots);
        report.insert(
            "injected".into(),
            json!({ "file": file, "pendingApprovals": cx.update(|cx| app.read(cx).approvals.iter().filter(|a| a.status == "pending").count()) }),
        );
    }

    // 4b. A scripted sequence of keys, clicks and waits.
    if let Some(file) = &script {
        let steps: Vec<Value> = serde_json::from_str(&std::fs::read_to_string(file)?)?;
        let mut sc = ScriptCtx { out: &out, snapshots: &mut snapshots, states: Vec::new(), started, copied: copied.clone() };
        for step in &steps {
            run_step(&mut cx, window, &app, &mut pump, &mut sc, step)?;
        }
        report.insert("script".into(), json!(sc.states));
    }

    // 5. Stream.
    pump.initial_terminal = cx.update(|cx| {
        let a = app.read(cx);
        // A new chat has no finished turns; an opened thread's are all known now.
        if new_chat_bot.is_some() { HashSet::new() } else { a.turns.iter().map(|t| t.turn_id.clone()).collect() }
    });
    let (mut mids, mut last_mid, mut applied_since_mid) = (0usize, Instant::now(), false);
    let loop_start = Instant::now();
    if wait.is_some() || until_turn_complete {
        loop {
            let applied = pump.step(&mut cx, window, &app);
            applied_since_mid |= applied;
            if applied_since_mid && last_mid.elapsed().as_secs_f64() >= mid_every {
                mids += 1;
                save(&mut cx, window, &out, &format!("mid-{mids}.png"), &mut snapshots);
                last_mid = Instant::now();
                applied_since_mid = false;
            }
            let timed_out = wait.is_some_and(|w| loop_start.elapsed().as_secs_f64() >= w);
            // Drain half a second after the turn finished, for item events that trail it.
            let turn_done =
                until_turn_complete && pump.done_at.is_some_and(|t| t.elapsed() >= Duration::from_millis(500));
            let ended = cx.update(|cx| app.read(cx).watch_stats.ended.is_some());
            if timed_out || turn_done || ended {
                break;
            }
            if !applied {
                std::thread::sleep(Duration::from_millis(5));
            }
        }
    }
    let stream_seconds = loop_start.elapsed().as_secs_f64();

    // Let the Markdown views commit their background parses before the final frame.
    let settle = Instant::now();
    loop {
        draw(&mut cx, window);
        let (model, committed) = cx.update(|cx| app.read(cx).assistant_text_bytes(cx));
        if model == committed || settle.elapsed() > Duration::from_secs(10) {
            break;
        }
        std::thread::sleep(Duration::from_millis(10));
    }
    save(&mut cx, window, &out, "final.png", &mut snapshots);

    if let Some(thread_id) = &thread_id {
        // Compare with what the daemon holds now.
        let daemon_thread = block_on(host.read_thread(thread_id))?;
        let daemon_texts = agent_texts(&daemon_thread);
        let (native_texts, rows_by_kind, duplicate_rows, model_bytes, committed_bytes, turn_status, last_usage) =
            cx.update(|cx| {
                let a = app.read(cx);
                let mut texts = BTreeMap::new();
                let mut kinds: BTreeMap<String, usize> = BTreeMap::new();
                let mut seen = HashSet::new();
                let mut duplicates = 0;
                for item in a.items() {
                    *kinds.entry(item.kind.clone()).or_default() += 1;
                    if !seen.insert(item.item_id.clone()) {
                        duplicates += 1;
                    }
                    if let Some(text) = item.agent_text() {
                        texts.insert(item.item_id.clone(), text.to_string());
                    }
                }
                let (model, committed) = a.assistant_text_bytes(cx);
                (texts, kinds, duplicates, model, committed, a.turn_status(), a.last_usage.clone())
            });
        let daemon_bytes: usize = daemon_texts.values().map(String::len).sum();
        let mismatches: Vec<Value> = daemon_texts
            .keys()
            .chain(native_texts.keys())
            .collect::<std::collections::BTreeSet<_>>()
            .into_iter()
            .filter(|id| daemon_texts.get(*id) != native_texts.get(*id))
            .map(|id| {
                json!({
                    "itemId": id,
                    "daemonBytes": daemon_texts.get(id).map(String::len),
                    "nativeBytes": native_texts.get(id).map(String::len),
                })
            })
            .collect();
        let daemon_turn_usage =
            daemon_thread.turns.as_ref().and_then(|p| p.data.last()).and_then(|t| t.turn_usage().copied());
        report.insert("threadId".into(), json!(thread_id));
        report.insert("rows".into(), json!(rows_by_kind));
        report.insert("duplicateRows".into(), json!(duplicate_rows));
        report.insert(
            "assistantText".into(),
            json!({
                "nativeModelBytes": model_bytes,
                "nativeRenderedBytes": committed_bytes,
                "daemonBytes": daemon_bytes,
                "equal": mismatches.is_empty() && model_bytes == daemon_bytes && committed_bytes == daemon_bytes,
                "mismatches": mismatches,
            }),
        );
        report.insert(
            "latestTurn".into(),
            json!(turn_status.map(|(status, usage)| json!({ "status": status, "usageShown": usage }))),
        );
        report.insert("daemonLatestTurnUsage".into(), json!(daemon_turn_usage));
        report.insert(
            "lastUsageSnapshot".into(),
            json!(last_usage.map(|u| json!({ "total": u.total, "last": u.last, "modelRef": u.model_ref }))),
        );
    }
    report.insert("streamSeconds".into(), json!((stream_seconds * 100.0).round() / 100.0));
    cx.update(|cx| {
        let w = &app.read(cx).watch_stats;
        report.insert("eventsReceived".into(), json!(w.events));
        report.insert("batches".into(), json!(w.batches));
        report.insert("eventTypes".into(), json!(w.event_types));
        report.insert("applyPerEvent".into(), stats(&w.apply_ns));
        report.insert("watchEnded".into(), json!(w.ended));
    });
    report.insert("framePerBatch".into(), stats(&pump.frame_ns));
    if let Some(offline) = &offline {
        report.insert("hostRequests".into(), json!(*offline.requests.borrow()));
    }
    report.insert("snapshots".into(), json!(snapshots));
    report.insert("wallSeconds".into(), json!((started.elapsed().as_secs_f64() * 100.0).round() / 100.0));
    let report = Value::Object(report);
    std::fs::write(out.join("stats.json"), serde_json::to_string_pretty(&report)?)?;
    println!("{}", serde_json::to_string_pretty(&report)?);

    // 6. "Switch to classic UI": the daemon host exits with code 75 inside the click.
    if click_classic {
        draw(&mut cx, window);
        let bounds = cx
            .update(|cx| app.read(cx).classic_button_bounds())
            .ok_or_else(|| anyhow::anyhow!("the Switch to classic UI button was not painted"))?;
        println!("clicking Switch to classic UI at {:?}", bounds.center());
        click(&mut cx, window, bounds.center());
        cx.run_until_parked();
        anyhow::bail!("clicking Switch to classic UI did not exit");
    }
    Ok(())
}
