//! Settings' "Connectors" (`McpServersSection`, `McpServerPage`, `AddMcpServerDialog`, `parts.tsx`,
//! `useMcpSignIn`): every call goes to Electron main through the desktop bridge
//! (`desktop:mcp-servers:<name>`, the preload's `invokeMcp`), the server list reloads on
//! `desktop:mcp-servers-changed`, and the workspaces come from `desktop:get-workspace-status`.
//! Header values and secret env values typed here go only into the call's arguments: never logged.
//! Change notices (`announceMcpChange`) are toasts next to the agents' notices.

use crate::theme::TextSize as _;
use crate::scrollbar::Scrollbars as _;
use crate::theme::zpx;
use crate::controls::{Button, Checkbox, Switch, TsInput as _, switch_label};
use std::collections::HashMap;

use gpui::{
    AnyElement, AppContext as _, Context, Entity, Focusable as _, InteractiveElement as _, IntoElement, ParentElement as _, SharedString,
    StatefulInteractiveElement as _, Styled as _, Subscription, Window, div, prelude::FluentBuilder as _, px,
};
use gpui_component::{
    input::{Input, InputEvent, InputState, Textarea, TextareaState},
    menu::DropdownMenu as _,
};
use noop_client::protocol::Warning;
use serde_json::{Value, json};

use crate::{
    NoopApp,
    assets::icon,
    connectors_model::{self as model, Draft, KvRow, McpAgent, McpError, McpWorkspace, PasteCandidate, Server, ServerStatus, Transport, WorkspaceChange},
    sidebar_view::{Confirm, Confirmed},
    theme::{self, Tokens, hex},
};

/// Which edit block an input belongs to.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Block {
    /// The server page's Launch (stdio) or Connection (URL) block.
    Page,
    /// The add dialog's form.
    Add,
}

/// One `KvRow` with its two inputs.
pub struct KvInputs {
    key: Entity<InputState>,
    value: Entity<InputState>,
    secret: bool,
    configured: bool,
    saved: bool,
}

/// `KvRowsEditor`'s rows.
#[derive(Default)]
pub struct KvEditor {
    rows: Vec<KvInputs>,
    header: bool,
    _subs: Vec<Subscription>,
}

impl KvEditor {
    pub fn rows(&self, cx: &gpui::App) -> Vec<KvRow> {
        self.rows
            .iter()
            .map(|r| KvRow {
                key: r.key.read(cx).value().to_string(),
                value: r.value.read(cx).value().to_string(),
                secret: r.secret,
                configured: r.configured,
                saved: r.saved,
            })
            .collect()
    }
}

/// The open server's page (`McpServerPage`).
pub struct ServerPage {
    pub server_id: String,
    name: Entity<InputState>,
    name_saving: bool,
    name_error: Option<String>,
    removing: bool,
    remove_error: Option<String>,
    signing_out: bool,
    sign_out_error: Option<String>,
    command: Entity<InputState>,
    args: Entity<InputState>,
    url: Entity<InputState>,
    rows: KvEditor,
    dirty: bool,
    busy: bool,
    saving: bool,
    error: Option<String>,
    /// The `updatedAt` the block's values were taken from.
    seen_updated_at: String,
    agents_busy: Option<String>,
    agents_error: Option<String>,
    workspaces_busy: bool,
    workspaces_error: Option<String>,
    advanced_busy: bool,
    advanced_error: Option<String>,
    _subs: Vec<Subscription>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AddStep {
    Pick,
    Form,
    Choose,
    SignIn,
}

/// `AddMcpServerDialog`.
pub struct AddDialog {
    pub step: AddStep,
    paste: Entity<TextareaState>,
    paste_error: Option<String>,
    busy: bool,
    name_error: Option<String>,
    error: Option<String>,
    http: bool,
    name: Entity<InputState>,
    url: Entity<InputState>,
    command: Entity<InputState>,
    args: Entity<InputState>,
    rows: KvEditor,
    candidates: Vec<(PasteCandidate, bool)>,
    sign_in: Option<(String, String)>,
    /// The single paste candidate, shown as the form at the next render (which has the window).
    pending_draft: Option<Draft>,
    _subs: Vec<Subscription>,
}

#[derive(Default)]
pub struct ConnectorsUi {
    pub list: Option<model::ServerList>,
    pub list_error: Option<String>,
    pub problems: HashMap<String, model::Problem>,
    pub checking: bool,
    pub discovered: Option<Vec<model::DiscoveredRow>>,
    pub discovery_error: Option<String>,
    pub workspaces: Vec<McpWorkspace>,
    pub open_id: Option<String>,
    /// `AgentServers` `busy` (row key or `*`) and `rowError`.
    pub row_busy: Option<String>,
    pub row_error: Option<(String, String)>,
    /// `useMcpSignIn`: the pending server, whether main has not opened the browser yet, the outcome
    /// (server, ok, text) and the attempt (server, name, attempt id).
    pub sign_pending: Option<String>,
    pub sign_starting: bool,
    pub sign_outcome: Option<(String, bool, Option<String>)>,
    attempt: Option<(String, String, Option<String>)>,
    pub page: Option<ServerPage>,
    pub add: Option<AddDialog>,
    /// Toasts for connector changes (`announceMcpChange`), the last 20.
    pub notices: Vec<Warning>,
}

async fn mcp(host: std::rc::Rc<dyn noop_client::host::Host>, name: &str, args: Vec<Value>) -> Result<Value, McpError> {
    match host.desktop_invoke(&format!("desktop:mcp-servers:{name}"), args).await {
        Ok(result) => model::unwrap_ipc_result(result),
        Err(error) => Err(model::error_from_message(&error.to_string())),
    }
}

fn input(window: &mut Window, cx: &mut Context<NoopApp>, value: &str, placeholder: &str, masked: bool) -> Entity<InputState> {
    let value = value.to_string();
    let placeholder = placeholder.to_string();
    cx.new(|cx| {
        let mut s = InputState::new(window, cx).placeholder(placeholder).masked(masked);
        s.set_value(value, window, cx);
        s
    })
}

fn set_value(state: &Entity<InputState>, value: &str, window: &mut Window, cx: &mut Context<NoopApp>) {
    let value = value.to_string();
    state.update(cx, |s, cx| s.set_value(value, window, cx));
}

/// `AddMcpServerDialog`'s paste box placeholder.
const PASTE_PLACEHOLDER: &str = "Paste a URL, a command, an mcpServers block, or a claude mcp add / codex mcp add line";

impl NoopApp {
    fn mcp_agents(&self) -> Vec<McpAgent> {
        self.settings
            .accounts
            .statuses
            .local_agents
            .as_ref()
            .map(|s| {
                s.agents
                    .iter()
                    .filter(|a| a.availability == "detected" && a.management == "supported")
                    .map(|a| McpAgent { id: a.id.clone(), name: a.name.clone() })
                    .collect()
            })
            .unwrap_or_default()
    }

    /// `DESKTOP_LOCAL_AGENT_CATALOG` names: every agent main lists.
    fn mcp_catalog(&self) -> Vec<(String, String)> {
        self.settings.accounts.statuses.local_agents.as_ref().map(|s| s.agents.iter().map(|a| (a.id.clone(), a.name.clone())).collect()).unwrap_or_default()
    }

    fn mcp_workspaces(&self) -> Vec<McpWorkspace> {
        // `bots.getSnapshot()` is main's `bot/list` without temporary bots (`rendererBotsSnapshot`);
        // the sidebar already holds that `bot/list`.
        let bots: Vec<(String, String)> = self.sidebar.bots.iter().filter(|b| !b.temporary).map(|b| (b.bot_id.clone(), b.name.clone())).collect();
        model::label_workspaces(&self.settings.connectors.workspaces, &bots)
    }

    /// `announceMcpChange`: "<what>. Applies to new sessions."
    pub(crate) fn announce_mcp_change(&mut self, what: &str) {
        let notices = &mut self.settings.connectors.notices;
        notices.push(Warning { code: "noop_host_mcp_change".into(), severity: "info".into(), recoverable: true, message: format!("{what}. Applies to new sessions.") });
        let skip = notices.len().saturating_sub(20);
        notices.drain(..skip);
    }

    /// On Settings open: the list, the status check, discovery and the workspaces.
    pub(crate) fn load_connectors(&mut self, cx: &mut Context<Self>) {
        if !self.caps().desktop_connectors {
            return;
        }
        self.ensure_desktop_events(cx);
        self.refresh_connectors(cx);
        let host = self.host.clone();
        let task = cx.spawn(async move |this, cx| {
            let result = host.desktop_invoke("desktop:get-workspace-status", Vec::new()).await;
            let _ = this.update(cx, |this, cx| {
                if let Ok(status) = result {
                    this.take_workspaces(&status);
                    cx.notify();
                }
            });
        });
        self._tasks.push(task);
    }

    fn take_workspaces(&mut self, status: &Value) {
        if let Ok(projects) = serde_json::from_value::<Vec<McpWorkspace>>(status["projects"].clone()) {
            self.settings.connectors.workspaces = projects;
        }
    }

    /// `refresh`: `loadList`, `loadProblems` and `loadDiscovery` together.
    pub fn refresh_connectors(&mut self, cx: &mut Context<Self>) {
        self.load_connector_list(cx);
        self.settings.connectors.checking = true;
        cx.notify();
        let host = self.host.clone();
        let problems = cx.spawn(async move |this, cx| {
            let result = mcp(host, "problems", Vec::new()).await;
            let _ = this.update(cx, |this, cx| {
                let ui = &mut this.settings.connectors;
                ui.checking = false;
                if let Ok(list) = result {
                    let list: Vec<model::Problem> = serde_json::from_value(list).unwrap_or_default();
                    ui.problems = list.into_iter().map(|p| (p.server_id.clone(), p)).collect();
                }
                cx.notify();
            });
        });
        self._tasks.push(problems);
        let host = self.host.clone();
        let discovery = cx.spawn(async move |this, cx| {
            let result = mcp(host, "discover", Vec::new()).await;
            let _ = this.update(cx, |this, cx| {
                let ui = &mut this.settings.connectors;
                match result {
                    Ok(rows) => {
                        ui.discovered = Some(serde_json::from_value(rows).unwrap_or_default());
                        ui.discovery_error = None;
                    }
                    Err(error) => ui.discovery_error = Some(model::error_text(&error, "Could not read your agents' own connector settings.")),
                }
                cx.notify();
            });
        });
        self._tasks.push(discovery);
    }

    pub fn load_connector_list(&mut self, cx: &mut Context<Self>) {
        let host = self.host.clone();
        let task = cx.spawn(async move |this, cx| {
            let result = mcp(host, "list", Vec::new()).await;
            let _ = this.update(cx, |this, cx| {
                let ui = &mut this.settings.connectors;
                match result {
                    Ok(list) => {
                        ui.list = Some(serde_json::from_value(list).unwrap_or_default());
                        ui.list_error = None;
                    }
                    Err(error) => ui.list_error = Some(model::error_text(&error, "Could not load your connectors.")),
                }
                cx.notify();
            });
        });
        self._tasks.push(task);
    }

    /// Main → renderer events of this section; false when not one of them.
    pub(crate) fn apply_connectors_event(&mut self, channel: &str, payload: &Value, cx: &mut Context<Self>) -> bool {
        match channel {
            "desktop:workspace-status-changed" => {
                self.take_workspaces(payload);
            }
            "desktop:mcp-servers-changed" => {
                self.finish_mcp_sign_in(payload);
                if self.caps().desktop_connectors {
                    self.refresh_connectors(cx);
                }
            }
            _ => return false,
        }
        cx.notify();
        true
    }

    /// `useMcpSignIn`'s `onChanged`: the attempt's result.
    fn finish_mcp_sign_in(&mut self, event: &Value) {
        let ui = &mut self.settings.connectors;
        let Some(sign_in) = event.get("signIn").filter(|s| s.is_object()) else { return };
        let Some((server_id, name, Some(attempt_id))) = ui.attempt.clone() else { return };
        if sign_in["attemptId"].as_str() != Some(attempt_id.as_str()) {
            return;
        }
        ui.attempt = None;
        ui.sign_pending = None;
        match model::sign_in_outcome_text(&sign_in["result"]) {
            None => {
                ui.sign_outcome = Some((server_id.clone(), true, None));
                self.announce_mcp_change(&format!("Signed in to {name}"));
                // The add dialog closes once the sign-in that followed the add succeeds.
                if self.settings.connectors.add.as_ref().is_some_and(|a| a.sign_in.as_ref().is_some_and(|(id, _)| *id == server_id)) {
                    self.settings.connectors.add = None;
                }
            }
            Some(text) => ui.sign_outcome = Some((server_id, false, Some(text))),
        }
    }

    /// `signIn.start`: one sign-in at a time; main opens the browser.
    pub fn start_mcp_sign_in(&mut self, server_id: String, name: String, cx: &mut Context<Self>) {
        let ui = &mut self.settings.connectors;
        if let Some((_, _, Some(previous))) = ui.attempt.take() {
            self.mcp_fire("sign-in-cancel", vec![json!(previous)], cx);
        }
        let ui = &mut self.settings.connectors;
        ui.attempt = Some((server_id.clone(), name, None));
        ui.sign_pending = Some(server_id.clone());
        ui.sign_starting = true;
        ui.sign_outcome = None;
        cx.notify();
        let host = self.host.clone();
        let task = cx.spawn(async move |this, cx| {
            let result = mcp(host, "sign-in-start", vec![json!(server_id)]).await;
            let _ = this.update(cx, |this, cx| {
                let ui = &mut this.settings.connectors;
                ui.sign_starting = false;
                match result {
                    Ok(started) => {
                        if let Some(attempt) = ui.attempt.as_mut().filter(|a| a.0 == server_id) {
                            attempt.2 = started["attemptId"].as_str().map(str::to_string);
                        }
                    }
                    Err(error) => {
                        ui.attempt = None;
                        ui.sign_pending = None;
                        let cause = model::error_text(&error, "");
                        ui.sign_outcome = Some((server_id, false, Some(if cause.is_empty() { "Sign-in failed.".into() } else { format!("Sign-in failed. {cause}") })));
                    }
                }
                cx.notify();
            });
        });
        self._tasks.push(task);
    }

    /// `signIn.cancel`.
    pub fn cancel_mcp_sign_in(&mut self, cx: &mut Context<Self>) {
        let ui = &mut self.settings.connectors;
        let current = ui.attempt.take();
        ui.sign_pending = None;
        ui.sign_outcome = None;
        if let Some((_, _, Some(attempt_id))) = current {
            self.mcp_fire("sign-in-cancel", vec![json!(attempt_id)], cx);
        }
        cx.notify();
    }

    /// A call whose answer and error are dropped (`.catch(() => undefined)`).
    fn mcp_fire(&mut self, name: &'static str, args: Vec<Value>, cx: &mut Context<Self>) {
        let host = self.host.clone();
        let task = cx.spawn(async move |_, _| {
            let _ = mcp(host, name, args).await;
        });
        self._tasks.push(task);
    }

    /// Runs a page action; `done` gets the answer or the error text.
    fn mcp_call(
        &mut self,
        name: &'static str,
        args: Vec<Value>,
        fallback: &'static str,
        cx: &mut Context<Self>,
        done: impl FnOnce(&mut Self, Result<Value, String>, &mut Context<Self>) + 'static,
    ) {
        let host = self.host.clone();
        cx.notify();
        let task = cx.spawn(async move |this, cx| {
            let result = mcp(host, name, args).await.map_err(|e| model::error_text(&e, fallback));
            let _ = this.update(cx, |this, cx| {
                done(this, result, cx);
                cx.notify();
            });
        });
        self._tasks.push(task);
    }

    // ---- In your agents ----

    pub fn ask_move_connector(&mut self, key: String) {
        let ui = &self.settings.connectors;
        let Some(row) = ui.discovered.as_ref().and_then(|rows| rows.iter().find(|r| r.key == key)) else { return };
        let body = model::move_confirm_text(row, &self.mcp_agents(), &self.mcp_catalog());
        self.sidebar_ui.confirm = Some(Confirm { title: "Move to Noop".into(), body, button: "Move", danger: false, action: Confirmed::McpMove(key) });
    }

    pub fn ask_move_all_connectors(&mut self) {
        let Some(rows) = self.settings.connectors.discovered.as_ref() else { return };
        let movable: Vec<&model::DiscoveredRow> = rows.iter().filter(|r| !r.in_noop && r.movable).collect();
        let body = model::move_all_confirm_text(&movable, &self.mcp_agents(), &self.mcp_catalog());
        self.sidebar_ui.confirm = Some(Confirm { title: "Move to Noop".into(), body, button: "Move all", danger: false, action: Confirmed::McpMoveAll });
    }

    /// `run(key, action)` for Move, Copy and Move all.
    pub fn run_connector_row(&mut self, action: &'static str, key: String, cx: &mut Context<Self>) {
        let name = self.settings.connectors.discovered.as_ref().and_then(|rows| rows.iter().find(|r| r.key == key)).map(|r| r.name.clone()).unwrap_or_default();
        let ui = &mut self.settings.connectors;
        ui.row_busy = Some(key.clone());
        ui.row_error = None;
        let args = if action == "move-all" { Vec::new() } else { vec![json!(key)] };
        self.mcp_call(action, args, "Something went wrong.", cx, move |this, result, _| {
            this.settings.connectors.row_busy = None;
            match (action, result) {
                ("move-all", Ok(results)) => {
                    let (notice, error) = model::move_all_outcome(results.as_array().map(Vec::as_slice).unwrap_or_default());
                    if let Some(notice) = notice {
                        this.announce_mcp_change(&notice);
                    }
                    if let Some(error) = error {
                        this.settings.connectors.row_error = Some((key, error));
                    }
                }
                ("move", Ok(_)) => this.announce_mcp_change(&format!("Moved {name} to Noop")),
                (_, Ok(_)) => this.announce_mcp_change(&format!("Copied {name} to Noop")),
                (_, Err(text)) => this.settings.connectors.row_error = Some((key, text)),
            }
        });
    }

    // ---- The server page ----

    pub fn open_connector(&mut self, server_id: String, window: &mut Window, cx: &mut Context<Self>) {
        let Some(server) = self.settings.connectors.list.as_ref().and_then(|l| l.servers.iter().find(|s| s.id == server_id)).cloned() else { return };
        let name = input(window, cx, &server.name, "", false);
        let (command, args, url) = match &server.transport {
            Transport::Stdio { command, args, .. } => (input(window, cx, command, "", false), input(window, cx, &model::join_args(args), "", false), input(window, cx, "", "", false)),
            Transport::Http { url } => (input(window, cx, "", "", false), input(window, cx, "", "", false), input(window, cx, url, "", false)),
        };
        let rows = if matches!(server.transport, Transport::Stdio { .. }) { model::env_rows(&server) } else { model::header_rows(&server) };
        let header = matches!(server.transport, Transport::Http { .. });
        let mut subs = vec![cx.subscribe_in(&name, window, |this, _, event: &InputEvent, window, cx| match event {
            InputEvent::Blur => this.save_connector_name(cx),
            InputEvent::PressEnter { .. } => window.blur(cx),
            _ => {}
        })];
        for field in [&command, &args, &url] {
            subs.push(self.watch_block_input(field, Block::Page, window, cx));
        }
        let editor = self.kv_editor(&rows, header, Block::Page, window, cx);
        self.settings.connectors.page = Some(ServerPage {
            server_id: server_id.clone(),
            name,
            name_saving: false,
            name_error: None,
            removing: false,
            remove_error: None,
            signing_out: false,
            sign_out_error: None,
            command,
            args,
            url,
            rows: editor,
            dirty: false,
            busy: false,
            saving: false,
            error: None,
            seen_updated_at: server.updated_at.clone(),
            agents_busy: None,
            agents_error: None,
            workspaces_busy: false,
            workspaces_error: None,
            advanced_busy: false,
            advanced_error: None,
            _subs: subs,
        });
        self.settings.connectors.open_id = Some(server_id);
        cx.notify();
    }

    pub fn close_connector(&mut self, cx: &mut Context<Self>) {
        self.settings.connectors.open_id = None;
        self.settings.connectors.page = None;
        cx.notify();
    }

    fn open_server(&self) -> Option<Server> {
        let ui = &self.settings.connectors;
        let id = ui.open_id.as_ref()?;
        ui.list.as_ref()?.servers.iter().find(|s| &s.id == id).cloned()
    }

    fn watch_block_input(&mut self, field: &Entity<InputState>, block: Block, window: &mut Window, cx: &mut Context<Self>) -> Subscription {
        cx.subscribe_in(field, window, move |this, _, event: &InputEvent, window, cx| match event {
            InputEvent::Change => this.mark_block_dirty(block, cx),
            InputEvent::Blur if block == Block::Page => this.blur_page_block(window, cx),
            _ => {}
        })
    }

    fn mark_block_dirty(&mut self, block: Block, cx: &mut Context<Self>) {
        if block == Block::Page
            && let Some(page) = self.settings.connectors.page.as_mut()
        {
            page.dirty = true;
        }
        cx.notify();
    }

    fn kv_editor(&mut self, rows: &[KvRow], header: bool, block: Block, window: &mut Window, cx: &mut Context<Self>) -> KvEditor {
        let mut editor = KvEditor { header, ..Default::default() };
        for row in rows {
            self.push_kv_row(&mut editor, row, block, window, cx);
        }
        editor
    }

    fn push_kv_row(&mut self, editor: &mut KvEditor, row: &KvRow, block: Block, window: &mut Window, cx: &mut Context<Self>) {
        let secret = editor.header || row.secret;
        let key = input(window, cx, &row.key, if editor.header { "Header" } else { "NAME" }, false);
        let value = input(window, cx, &row.value, "Value", secret);
        editor._subs.push(self.watch_block_input(&key, block, window, cx));
        editor._subs.push(self.watch_block_input(&value, block, window, cx));
        editor.rows.push(KvInputs { key, value, secret: row.secret, configured: row.configured, saved: row.saved });
    }

    fn editor_mut(&mut self, block: Block) -> Option<&mut KvEditor> {
        match block {
            Block::Page => self.settings.connectors.page.as_mut().map(|p| &mut p.rows),
            Block::Add => self.settings.connectors.add.as_mut().map(|a| &mut a.rows),
        }
    }

    /// "Add variable" / "Add header".
    pub fn add_kv_row(&mut self, block: Block, window: &mut Window, cx: &mut Context<Self>) {
        let Some(mut editor) = self.editor_mut(block).map(std::mem::take) else { return };
        let row = KvRow { secret: editor.header, ..Default::default() };
        self.push_kv_row(&mut editor, &row, block, window, cx);
        if let Some(slot) = self.editor_mut(block) {
            *slot = editor;
        }
        self.mark_block_dirty(block, cx);
    }

    pub fn remove_kv_row(&mut self, block: Block, ix: usize, window: &mut Window, cx: &mut Context<Self>) {
        if let Some(editor) = self.editor_mut(block)
            && ix < editor.rows.len()
        {
            editor.rows.remove(ix);
        }
        self.mark_block_dirty(block, cx);
        if block == Block::Page {
            self.blur_page_block(window, cx);
        }
    }

    /// "Replace": the saved value becomes an empty field.
    pub fn replace_kv_row(&mut self, block: Block, ix: usize, window: &mut Window, cx: &mut Context<Self>) {
        let Some(row) = self.editor_mut(block).and_then(|e| e.rows.get_mut(ix)) else { return };
        row.saved = false;
        let value = row.value.clone();
        set_value(&value, "", window, cx);
        self.mark_block_dirty(block, cx);
    }

    /// The env row's "secret" switch.
    pub fn set_kv_secret(&mut self, block: Block, ix: usize, on: bool, window: &mut Window, cx: &mut Context<Self>) {
        let Some(row) = self.editor_mut(block).and_then(|e| e.rows.get_mut(ix)) else { return };
        row.secret = on;
        let value = row.value.clone();
        value.update(cx, |s, cx| s.set_masked(on, window, cx));
        self.mark_block_dirty(block, cx);
    }

    /// `useBlurSave`: saves once focus has left the block, if anything changed.
    fn blur_page_block(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let entity = cx.entity().downgrade();
        window.defer(cx, move |window, cx| {
            let _ = entity.update(cx, |this, cx| {
                let Some(page) = this.settings.connectors.page.as_ref() else { return };
                let fields = [&page.command, &page.args, &page.url].into_iter().chain(page.rows.rows.iter().flat_map(|r| [&r.key, &r.value]));
                let focused = fields.into_iter().any(|f| f.read(cx).focus_handle(cx).is_focused(window));
                if !focused {
                    this.save_connector_block(cx);
                }
            });
        });
    }

    /// The Launch / Connection block's save.
    pub fn save_connector_block(&mut self, cx: &mut Context<Self>) {
        let Some(server) = self.open_server() else { return };
        let Some(page) = self.settings.connectors.page.as_mut() else { return };
        if !page.dirty || page.saving {
            return;
        }
        let rows = page.rows.rows(cx);
        let transport = match &server.transport {
            Transport::Stdio { .. } => {
                let command = page.command.read(cx).value().to_string();
                if command.trim().is_empty() {
                    page.error = Some("Enter a command.".into());
                    cx.notify();
                    return;
                }
                model::stdio_transport(&command, &page.args.read(cx).value(), &rows)
            }
            Transport::Http { .. } => {
                let url = page.url.read(cx).value().to_string();
                if url.trim().is_empty() {
                    page.error = Some("Enter a URL.".into());
                    cx.notify();
                    return;
                }
                model::http_transport(&url, &rows)
            }
        };
        page.saving = true;
        page.busy = true;
        page.error = None;
        let (id, name) = (server.id.clone(), server.name.clone());
        self.mcp_call("update", vec![json!(id), json!({ "transport": transport })], "Could not save.", cx, move |this, result, cx| {
            let Some(page) = this.settings.connectors.page.as_mut() else { return };
            page.saving = false;
            page.busy = false;
            match result {
                Ok(answer) => {
                    page.dirty = false;
                    this.announce_mcp_change(&format!("Saved {name}"));
                    if answer["needsSignIn"] == Value::Bool(true) {
                        let name = answer["server"]["name"].as_str().unwrap_or(&name).to_string();
                        this.start_mcp_sign_in(id, name, cx);
                    }
                }
                Err(text) => page.error = Some(text),
            }
        });
    }

    /// `NameField`: saves a changed, trimmed name.
    pub fn save_connector_name(&mut self, cx: &mut Context<Self>) {
        let Some(server) = self.open_server() else { return };
        let Some(page) = self.settings.connectors.page.as_mut() else { return };
        let next = page.name.read(cx).value().trim().to_string();
        if next == server.name || page.name_saving {
            return;
        }
        page.name_saving = true;
        page.name_error = None;
        let old = server.name.clone();
        self.mcp_call("update", vec![json!(server.id), json!({ "name": next })], "Could not rename the connector.", cx, move |this, result, _| {
            if let Some(page) = this.settings.connectors.page.as_mut() {
                page.name_saving = false;
                match result {
                    Ok(_) => this.announce_mcp_change(&format!("Renamed {old} to {next}")),
                    Err(text) => page.name_error = Some(text),
                }
            }
        });
    }

    pub fn ask_remove_connector(&mut self) {
        let Some(server) = self.open_server() else { return };
        self.sidebar_ui.confirm = Some(Confirm {
            title: "Remove connector".into(),
            body: format!("Remove {}? Agents stop getting it in new sessions. Saved keys and sign-in for it are deleted.", server.name),
            button: "Remove",
            danger: true,
            action: Confirmed::McpRemove(server.id),
        });
    }

    pub fn remove_connector(&mut self, id: String, cx: &mut Context<Self>) {
        let name = self.open_server().map(|s| s.name).unwrap_or_default();
        if let Some(page) = self.settings.connectors.page.as_mut() {
            page.removing = true;
            page.remove_error = None;
        }
        self.mcp_call("remove", vec![json!(id)], "Could not remove the connector.", cx, move |this, result, cx| match result {
            Ok(_) => {
                this.announce_mcp_change(&format!("Removed {name}"));
                this.close_connector(cx);
            }
            Err(text) => {
                if let Some(page) = this.settings.connectors.page.as_mut() {
                    page.removing = false;
                    page.remove_error = Some(text);
                }
            }
        });
    }

    pub fn sign_out_connector(&mut self, cx: &mut Context<Self>) {
        let Some(server) = self.open_server() else { return };
        let Some(page) = self.settings.connectors.page.as_mut() else { return };
        page.signing_out = true;
        page.sign_out_error = None;
        let name = server.name.clone();
        self.mcp_call("sign-out", vec![json!(server.id)], "Could not sign out.", cx, move |this, result, _| {
            if let Some(page) = this.settings.connectors.page.as_mut() {
                page.signing_out = false;
                match result {
                    Ok(_) => this.announce_mcp_change(&format!("Signed out of {name}")),
                    Err(text) => page.sign_out_error = Some(text),
                }
            }
        });
    }

    /// `AgentsBlock`'s switch.
    pub fn set_connector_agent(&mut self, agent: McpAgent, enabled: bool, cx: &mut Context<Self>) {
        let Some(server) = self.open_server() else { return };
        let Some(page) = self.settings.connectors.page.as_mut() else { return };
        page.agents_busy = Some(agent.id.clone());
        page.agents_error = None;
        let name = server.name.clone();
        self.mcp_call("set-agent-enabled", vec![json!(server.id), json!(agent.id), json!(enabled)], "Could not change the agent.", cx, move |this, result, _| {
            if let Some(page) = this.settings.connectors.page.as_mut() {
                page.agents_busy = None;
                match result {
                    Ok(_) => this.announce_mcp_change(&format!("{} turned {} for {name}", agent.name, if enabled { "on" } else { "off" })),
                    Err(text) => page.agents_error = Some(text),
                }
            }
        });
    }

    /// `WorkspacesBlock`'s checkboxes.
    pub fn set_connector_workspaces(&mut self, change: WorkspaceChange, cx: &mut Context<Self>) {
        let Some(server) = self.open_server() else { return };
        let workspaces = self.mcp_workspaces();
        let Some(page) = self.settings.connectors.page.as_mut() else { return };
        if page.workspaces_busy {
            return;
        }
        page.workspaces_busy = true;
        page.workspaces_error = None;
        let next = model::next_workspaces(&server, &workspaces, change);
        let name = server.name.clone();
        self.mcp_call("set-workspaces", vec![json!(server.id), model::workspaces_json(&next)], "Could not change the workspaces.", cx, move |this, result, _| {
            if let Some(page) = this.settings.connectors.page.as_mut() {
                page.workspaces_busy = false;
                match result {
                    Ok(_) => this.announce_mcp_change(&format!("Workspaces changed for {name}")),
                    Err(text) => page.workspaces_error = Some(text),
                }
            }
        });
    }

    /// `AdvancedBlock`'s switch.
    pub fn set_connector_shared(&mut self, on: bool, cx: &mut Context<Self>) {
        let Some(server) = self.open_server() else { return };
        let Some(page) = self.settings.connectors.page.as_mut() else { return };
        page.advanced_busy = true;
        page.advanced_error = None;
        let name = server.name.clone();
        self.mcp_call("set-shared-process", vec![json!(server.id), json!(on)], "Could not change the setting.", cx, move |this, result, _| {
            if let Some(page) = this.settings.connectors.page.as_mut() {
                page.advanced_busy = false;
                match result {
                    Ok(_) => this.announce_mcp_change(&if on { format!("{name} now shares one process across agents") } else { format!("{name} now runs one copy per agent") }),
                    Err(text) => page.advanced_error = Some(text),
                }
            }
        });
    }

    // ---- The add dialog ----

    pub fn open_add_connector(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let paste = cx.new(|cx| TextareaState::new(window, cx).auto_grow(3, 14));
        let name = input(window, cx, "", "", false);
        let url = input(window, cx, "", "", false);
        let command = input(window, cx, "", "", false);
        let args = input(window, cx, "", "", false);
        let mut subs = vec![cx.subscribe_in(&paste, window, |this, _, event: &InputEvent, _, cx| match event {
            InputEvent::Change => {
                if let Some(add) = this.settings.connectors.add.as_mut() {
                    add.paste_error = None;
                }
                cx.notify();
            }
            // Cmd/Ctrl+Enter reads the paste.
            InputEvent::PressEnter { secondary: true, .. } => this.read_connector_paste(cx),
            _ => {}
        })];
        for field in [&name, &url, &command, &args] {
            subs.push(self.watch_block_input(field, Block::Add, window, cx));
        }
        self.settings.connectors.add = Some(AddDialog {
            step: AddStep::Pick,
            paste,
            paste_error: None,
            busy: false,
            name_error: None,
            error: None,
            http: true,
            name,
            url,
            command,
            args,
            rows: KvEditor::default(),
            candidates: Vec::new(),
            sign_in: None,
            pending_draft: None,
            _subs: subs,
        });
        cx.notify();
    }

    /// `close`: cancels the sign-in that followed the add.
    pub fn close_add_connector(&mut self, cx: &mut Context<Self>) {
        let Some(add) = self.settings.connectors.add.as_ref() else { return };
        if add.busy {
            return;
        }
        let pending = add.sign_in.as_ref().is_some_and(|(id, _)| self.settings.connectors.sign_pending.as_ref() == Some(id));
        self.settings.connectors.add = None;
        if pending {
            self.cancel_mcp_sign_in(cx);
        }
        cx.notify();
    }

    /// Shows the form with `draft`.
    pub fn show_add_form(&mut self, draft: Draft, window: &mut Window, cx: &mut Context<Self>) {
        let Some(add) = self.settings.connectors.add.as_ref() else { return };
        let (name, url, command, args) = (add.name.clone(), add.url.clone(), add.command.clone(), add.args.clone());
        set_value(&name, &draft.name, window, cx);
        set_value(&url, &draft.url, window, cx);
        set_value(&command, &draft.command, window, cx);
        set_value(&args, &draft.args, window, cx);
        let editor = self.kv_editor(&draft.rows, draft.http, Block::Add, window, cx);
        if let Some(add) = self.settings.connectors.add.as_mut() {
            add.http = draft.http;
            add.rows = editor;
            add.step = AddStep::Form;
            add.name_error = None;
            add.error = None;
        }
        cx.notify();
    }

    fn add_draft(&self, cx: &gpui::App) -> Option<Draft> {
        let add = self.settings.connectors.add.as_ref()?;
        Some(Draft {
            name: add.name.read(cx).value().to_string(),
            http: add.http,
            url: add.url.read(cx).value().to_string(),
            command: add.command.read(cx).value().to_string(),
            args: add.args.read(cx).value().to_string(),
            rows: add.rows.rows(cx),
        })
    }

    /// `readPaste`: `parse-paste`, then the form (one candidate) or the checklist.
    pub fn read_connector_paste(&mut self, cx: &mut Context<Self>) {
        let Some(add) = self.settings.connectors.add.as_mut() else { return };
        let text = add.paste.read(cx).value().to_string();
        if add.busy || text.trim().is_empty() {
            return;
        }
        add.busy = true;
        add.paste_error = None;
        self.mcp_call("parse-paste", vec![json!(text)], "Noop couldn't read that.", cx, |this, result, _| {
            let Some(add) = this.settings.connectors.add.as_mut() else { return };
            add.busy = false;
            match result {
                Ok(parsed) if parsed["ok"] != Value::Bool(true) => add.paste_error = model::paste_refusal_text(parsed["code"].as_str().unwrap_or_default()).map(str::to_string),
                Ok(parsed) => {
                    let candidates: Vec<PasteCandidate> = serde_json::from_value(parsed["candidates"].clone()).unwrap_or_default();
                    if candidates.len() == 1 {
                        add.pending_draft = Some(model::candidate_draft(&candidates[0]));
                    } else if candidates.len() > 1 {
                        add.candidates = candidates.into_iter().map(|c| (c, true)).collect();
                        add.step = AddStep::Choose;
                    }
                }
                Err(text) => add.paste_error = Some(text),
            }
        });
    }

    /// `addDraft`: `add`, then close, or start the sign-in it needs.
    pub fn submit_add_connector(&mut self, cx: &mut Context<Self>) {
        let Some(draft) = self.add_draft(cx) else { return };
        let Some(add) = self.settings.connectors.add.as_mut() else { return };
        if add.busy || !model::draft_ready(&draft) {
            return;
        }
        add.busy = true;
        add.name_error = None;
        add.error = None;
        let host = self.host.clone();
        cx.notify();
        let task = cx.spawn(async move |this, cx| {
            let result = mcp(host, "add", vec![model::draft_input(&draft)]).await;
            let _ = this.update(cx, |this, cx| {
                let Some(add) = this.settings.connectors.add.as_mut() else { return };
                add.busy = false;
                match result {
                    Ok(answer) => {
                        let (id, name) = (answer["server"]["id"].as_str().unwrap_or_default().to_string(), answer["server"]["name"].as_str().unwrap_or_default().to_string());
                        if answer["needsSignIn"] != Value::Bool(true) {
                            this.settings.connectors.add = None;
                            this.announce_mcp_change(&format!("Added {name}"));
                        } else {
                            add.step = AddStep::SignIn;
                            add.sign_in = Some((id.clone(), name.clone()));
                            this.announce_mcp_change(&format!("Added {name}"));
                            this.start_mcp_sign_in(id, name, cx);
                        }
                    }
                    Err(error) if matches!(error.code.as_deref(), Some("mcp_server_name_taken" | "mcp_server_name_invalid")) => {
                        add.name_error = model::save_error_text(error.code.as_deref()).map(str::to_string);
                    }
                    Err(error) => add.error = Some(model::error_text(&error, "Could not add the connector.")),
                }
                cx.notify();
            });
        });
        self._tasks.push(task);
    }

    /// `addPicked`: adds the checked candidates one by one.
    pub fn add_picked_connectors(&mut self, cx: &mut Context<Self>) {
        let Some(add) = self.settings.connectors.add.as_mut() else { return };
        let picked: Vec<PasteCandidate> = add.candidates.iter().filter(|(_, on)| *on).map(|(c, _)| c.clone()).collect();
        if add.busy || picked.is_empty() {
            return;
        }
        add.busy = true;
        add.error = None;
        let host = self.host.clone();
        cx.notify();
        let task = cx.spawn(async move |this, cx| {
            let (mut added, mut failures) = (0, Vec::new());
            for candidate in &picked {
                match mcp(host.clone(), "add", vec![model::draft_input(&model::candidate_draft(candidate))]).await {
                    Ok(_) => added += 1,
                    Err(error) => failures.push(format!("{}: {}", candidate.name, model::error_text(&error, "Could not add the connector."))),
                }
            }
            let _ = this.update(cx, |this, cx| {
                if added > 0 {
                    this.announce_mcp_change(&if added == 1 { "Added 1 connector".to_string() } else { format!("Added {added} connectors") });
                }
                if failures.is_empty() {
                    this.settings.connectors.add = None;
                } else if let Some(add) = this.settings.connectors.add.as_mut() {
                    add.busy = false;
                    add.error = Some(failures.join("\n"));
                }
                cx.notify();
            });
        });
        self._tasks.push(task);
    }

    /// Types into one add-dialog field (headless scripts).
    pub fn set_add_field(&mut self, field: &str, value: &str, window: &mut Window, cx: &mut Context<Self>) {
        let Some(add) = self.settings.connectors.add.as_ref() else { return };
        if field == "paste" {
            let paste = add.paste.clone();
            let value = value.to_string();
            paste.update(cx, |s, cx| s.set_value(value, window, cx));
            return;
        }
        let state = match field {
            "name" => add.name.clone(),
            "url" => add.url.clone(),
            "command" => add.command.clone(),
            "args" => add.args.clone(),
            other => {
                // `rowKey:N` / `rowValue:N`.
                let (part, ix) = other.split_once(':').expect("field");
                let row = &add.rows.rows[ix.parse::<usize>().unwrap()];
                if part == "rowKey" { row.key.clone() } else { row.value.clone() }
            }
        };
        set_value(&state, value, window, cx);
    }

    /// Types into one server-page field (headless scripts).
    pub fn set_page_field(&mut self, field: &str, value: &str, window: &mut Window, cx: &mut Context<Self>) {
        let Some(page) = self.settings.connectors.page.as_ref() else { return };
        let state = match field {
            "name" => page.name.clone(),
            "command" => page.command.clone(),
            "args" => page.args.clone(),
            _ => page.url.clone(),
        };
        set_value(&state, value, window, cx);
        self.mark_block_dirty(Block::Page, cx);
    }

    // ---- Rendering ----

    /// The whole "Connectors" section.
    pub(crate) fn render_connectors(&mut self, t: &Tokens, window: &mut Window, cx: &mut Context<Self>) -> AnyElement {
        self.resync_connector_page(window, cx);
        let ui = &self.settings.connectors;
        let checking = ui.checking;
        let action = div()
            .flex()
            .flex_row()
            .items_center()
            .gap_2()
            .child(
                Button::new("mcp-refresh")
                    .outline()
                    .sm()
                    .icon(icon("refresh-cw"))
                    .icon_size(13.)
                    .spinning(checking)
                    .label("Refresh")
                    .disabled(checking)
                    .on_click(cx.listener(|this, _, _, cx| this.refresh_connectors(cx))),
            )
            .child(Button::new("mcp-add").sm().icon(icon("plus")).icon_size(13.).label("Add a connector").on_click(cx.listener(|this, _, window, cx| this.open_add_connector(window, cx))));
        // `Card as="section" className="gap-0 bg-inset p-5"`: `rounded-lg border shadow-2xs`, a
        // `grid-cols-[20px_1fr_auto] gap-2.5` header with the plug, over `border-b pb-3.5`.
        let mut section = div()
            .id("settings-connectors")
            .flex()
            .flex_col()
            .min_w_0()
            .p_5()
            .rounded(zpx(theme::RADIUS_LG))
            .border_1()
            .border_color(hex(t.line))
            .bg(hex(t.bg_inset))
            .shadow(theme::shadow_2xs())
            .text_color(hex(t.text))
            .child(
                div()
                    .flex()
                    .flex_row()
                    .items_start()
                    .gap(zpx(10.))
                    .pb(zpx(14.))
                    .border_b_1()
                    .border_color(hex(t.line_soft))
                    .child(div().w(zpx(20.)).flex_none().mt_0p5().text_color(hex(t.coral)).child(icon("plug").size(zpx(17.))))
                    .child(
                        div()
                            .flex_1()
                            .min_w_0()
                            .child(div().text_size(zpx(13.)).font_weight(gpui::FontWeight::SEMIBOLD).child("Connectors"))
                            .child(
                                div()
                                    .mt_1()
                                    .text_size(zpx(11.))
                                    .line_height(gpui::relative(1.625))
                                    .text_color(hex(t.muted))
                                    .child("Connect an app or tool once. Every new session on this computer gets it, for the agents and workspaces you choose."),
                            ),
                    )
                    .child(action),
            );
        if ui.list.as_ref().is_some_and(|l| l.credentials_unavailable) {
            section = section.child(alert(false, "Noop can't unlock saved secrets on this computer, so connectors that need a key or a sign-in won't work until secure storage is available.".into(), cx));
        }
        let body = if self.open_server().is_some() && ui.page.is_some() {
            self.render_server_page(t, cx)
        } else if let Some(error) = ui.list_error.clone() {
            crate::controls::alert(
                true,
                None,
                div()
                    .flex()
                    .flex_row()
                    .items_center()
                    .justify_between()
                    .gap_3()
                    .child(error)
                    .child(Button::new("mcp-list-retry").outline().xs().label("Retry").on_click(cx.listener(|this, _, _, cx| this.load_connector_list(cx)))),
                cx,
            )
            .mt_3p5()
            .into_any_element()
        } else if ui.list.is_none() {
            div().pt_3p5().t_xs().text_color(hex(t.muted)).child("Loading…").into_any_element()
        } else {
            self.render_server_lists(t, cx)
        };
        section.child(body).into_any_element()
    }

    fn render_server_lists(&mut self, t: &Tokens, cx: &mut Context<Self>) -> AnyElement {
        let ui = &self.settings.connectors;
        let servers = ui.list.as_ref().map(|l| l.servers.clone()).unwrap_or_default();
        let (agent_rows, _, first_run, empty) = model::list_layout(&servers, ui.discovered.as_deref());
        if empty && ui.discovery_error.is_none() {
            return div()
                .flex()
                .flex_col()
                .items_center()
                .gap_2p5()
                .py_8()
                .child(div().t_xs().text_color(hex(t.muted)).child("No connectors yet."))
                .child(Button::new("mcp-add-empty").sm().icon(icon("plus")).icon_size(13.).label("Add a connector").on_click(cx.listener(|this, _, window, cx| this.open_add_connector(window, cx))))
                .into_any_element();
        }
        let agents = self.mcp_agents();
        let workspaces = self.mcp_workspaces();
        let yours = (!servers.is_empty()).then(|| {
            let mut rows = Vec::new();
            for (ix, server) in servers.iter().enumerate() {
                rows.push(self.render_server_row(t, server, &agents, &workspaces, ix > 0, cx));
            }
            group(t, "Yours", None, rows)
        });
        let in_agents = self.render_agent_servers(t, &agent_rows, first_run, &agents, cx);
        let mut groups: Vec<gpui::Div> = if first_run { in_agents.into_iter().chain(yours).collect() } else { yours.into_iter().chain(in_agents).collect() };
        // `border-b … last:border-b-0`.
        let last = groups.pop();
        let groups = groups.into_iter().map(|g| g.border_b_1().border_color(hex(t.line_soft))).chain(last);
        div().flex().flex_col().children(groups).into_any_element()
    }

    fn render_server_row(&self, t: &Tokens, server: &Server, agents: &[McpAgent], workspaces: &[McpWorkspace], separated: bool, cx: &mut Context<Self>) -> AnyElement {
        let ui = &self.settings.connectors;
        let status = model::server_status(server, ui.problems.get(&server.id));
        let pending = ui.sign_pending.as_ref() == Some(&server.id);
        let id = server.id.clone();
        let mut right = div().flex().flex_row().items_center().justify_end().gap_2().w(zpx(176.)).h(zpx(28.));
        if pending {
            right = right.child(div().text_size(zpx(11.)).text_color(hex(t.muted)).whitespace_nowrap().child("Finish in your browser"));
        } else {
            right = right.children(status_text(t, &status));
            if status == ServerStatus::NeedsSignIn {
                let (id, name) = (server.id.clone(), server.name.clone());
                right = right.child(Button::new(SharedString::from(format!("mcp-sign-in-{id}"))).xs().label("Sign in").on_click(cx.listener(move |this, _, _, cx| {
                    this.start_mcp_sign_in(id.clone(), name.clone(), cx)
                })));
            }
        }
        div()
            .id(SharedString::from(format!("mcp-server-{}", server.name)))
            .flex()
            .flex_row()
            .items_center()
            .gap_3()
            .py_2()
            .when(separated, |d| d.border_t_1().border_color(hex(t.line_soft)))
            .child(
                div()
                    .id(SharedString::from(format!("mcp-open-{}", server.id)))
                    .flex_1()
                    .min_w_0()
                    .flex()
                    .flex_col()
                    .gap_0p5()
                    .cursor_pointer()
                    .on_click(cx.listener(move |this, _, window, cx| this.open_connector(id.clone(), window, cx)))
                    .child(truncate(div().t_xs().font_weight(gpui::FontWeight::MEDIUM).child(server.name.clone())))
                    .child(truncate(div().font_family(crate::MONO_FONT).text_size(zpx(11.)).text_color(hex(t.muted)).child(model::server_address(server))))
                    .child(truncate(div().text_size(zpx(11.)).text_color(hex(t.muted)).child(model::audience_summary(server, agents, workspaces)))),
            )
            .child(right)
            .into_any_element()
    }

    fn render_agent_servers(&self, t: &Tokens, rows: &[model::DiscoveredRow], first_run: bool, agents: &[McpAgent], cx: &mut Context<Self>) -> Option<gpui::Div> {
        let ui = &self.settings.connectors;
        if rows.is_empty() && ui.discovery_error.is_none() {
            return None;
        }
        let busy = ui.row_busy.is_some();
        let catalog = self.mcp_catalog();
        let action = first_run.then(|| {
            Button::new("mcp-move-all")
                .sm()
                .label("Move all to Noop")
                .disabled(busy)
                .on_click(cx.listener(|this, _, _, cx| {
                    this.ask_move_all_connectors();
                    cx.notify();
                }))
                .into_any_element()
        });
        let mut children = Vec::new();
        if let Some(error) = &ui.discovery_error {
            children.push(div().py_2().text_size(zpx(11.)).text_color(hex(t.danger)).child(error.clone()).into_any_element());
        }
        if let Some((key, text)) = &ui.row_error
            && key == "*"
        {
            children.push(div().py_2().text_size(zpx(11.)).text_color(hex(t.danger)).child(text.clone()).into_any_element());
        }
        for (ix, row) in rows.iter().enumerate() {
            let harnesses: Vec<String> = row.harnesses.iter().map(|h| model::agent_name(h, agents, &catalog)).collect();
            let key = row.key.clone();
            let action: AnyElement = if row.movable {
                let key = key.clone();
                Button::new(SharedString::from(format!("mcp-move-{}", row.key)))
                    .outline()
                    .xs()
                    .label(if ui.row_busy.as_ref() == Some(&row.key) { "Moving…" } else { "Move to Noop" })
                    .disabled(busy)
                    .on_click(cx.listener(move |this, _, _, cx| {
                        this.ask_move_connector(key.clone());
                        cx.notify();
                    }))
                    .into_any_element()
            } else {
                div()
                    .max_w(zpx(208.))
                    .text_right()
                    .text_size(zpx(11.))
                    .text_color(hex(t.muted))
                    .child(row.blockers.iter().map(|b| model::blocker_text(b)).collect::<Vec<_>>().join(" · "))
                    .into_any_element()
            };
            let app = cx.entity().downgrade();
            let (movable, reveal) = (row.movable, model::reveal_items(row));
            let menu_key = key.clone();
            let more = Button::new(SharedString::from(format!("mcp-more-{}", row.key)))
                .ghost()
                .icon_xs()
                .icon(icon("ellipsis"))
                .disabled(busy)
                .dropdown_menu(move |mut menu, _, _| {
                    if movable {
                        let (app, key) = (app.clone(), menu_key.clone());
                        menu = menu.item(crate::controls::menu_item("Copy to Noop").on_click(move |_, _, cx| {
                            let _ = app.update(cx, |this, cx| this.run_connector_row("copy", key.clone(), cx));
                        }));
                    }
                    for (label, path) in &reveal {
                        let (app, path) = (app.clone(), path.clone());
                        menu = menu.item(crate::controls::menu_item(label.clone()).on_click(move |_, _, cx| {
                            let path = path.clone();
                            let _ = app.update(cx, |this, cx| this.reveal_chat_file(path, cx));
                        }));
                    }
                    menu
                });
            let mut item = div()
                .id(SharedString::from(format!("mcp-agent-server-{}", row.name)))
                .py_2()
                .when(ix > 0, |d| d.border_t_1().border_color(hex(t.line_soft)))
                .child(
                    div()
                        .flex()
                        .flex_row()
                        .items_center()
                        .gap_3()
                        .child(
                            div()
                                .flex_1()
                                .min_w_0()
                                .flex()
                                .flex_col()
                                .gap_0p5()
                                .child(truncate(div().t_xs().font_weight(gpui::FontWeight::MEDIUM).child(row.name.clone())))
                                .child(truncate(div().font_family(crate::MONO_FONT).text_size(zpx(11.)).text_color(hex(t.muted)).child(row.transport_summary.clone())))
                                .child(truncate(div().text_size(zpx(11.)).text_color(hex(t.muted)).child(model::join_names(&harnesses)))),
                        )
                        .child(div().flex().flex_row().items_center().gap_1p5().child(action).child(more)),
                );
            if let Some((k, text)) = &ui.row_error
                && *k == row.key
            {
                item = item.child(div().mt_1().text_size(zpx(11.)).text_color(hex(t.danger)).child(text.clone()));
            }
            children.push(item.into_any_element());
        }
        Some(group(t, "In your agents", action, children))
    }

    /// "Reveal in Finder": `workspace.revealChatFile(configPath)`.
    pub fn reveal_chat_file(&mut self, path: String, cx: &mut Context<Self>) {
        let host = self.host.clone();
        let task = cx.spawn(async move |_, _| {
            let _ = host.desktop_invoke("desktop:reveal-chat-file", vec![json!(path)]).await;
        });
        self._tasks.push(task);
    }

    /// Takes the saved values again after a save or an outside change, unless mid-edit.
    fn resync_connector_page(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(server) = self.open_server() else { return };
        let Some(page) = self.settings.connectors.page.as_ref() else { return };
        if page.seen_updated_at == server.updated_at {
            return;
        }
        let name_focused = page.name.read(cx).focus_handle(cx).is_focused(window);
        if !name_focused {
            let name = page.name.clone();
            set_value(&name, &server.name, window, cx);
        }
        if page.dirty {
            return;
        }
        let (command, args, url) = (page.command.clone(), page.args.clone(), page.url.clone());
        let rows = match &server.transport {
            Transport::Stdio { command: c, args: a, .. } => {
                set_value(&command, c, window, cx);
                set_value(&args, &model::join_args(a), window, cx);
                model::env_rows(&server)
            }
            Transport::Http { url: u } => {
                set_value(&url, u, window, cx);
                model::header_rows(&server)
            }
        };
        let header = matches!(server.transport, Transport::Http { .. });
        let editor = self.kv_editor(&rows, header, Block::Page, window, cx);
        if let Some(page) = self.settings.connectors.page.as_mut() {
            page.rows = editor;
            page.dirty = false;
            page.seen_updated_at = server.updated_at.clone();
        }
    }

    fn render_server_page(&mut self, t: &Tokens, cx: &mut Context<Self>) -> AnyElement {
        let server = self.open_server().unwrap();
        let agents = self.mcp_agents();
        let workspaces = self.mcp_workspaces();
        let ui = &self.settings.connectors;
        let problem = ui.problems.get(&server.id);
        let signs_in = model::uses_sign_in(&server, problem);
        let page = ui.page.as_ref().unwrap();
        let mut out = div().flex().flex_col().gap_3().pt_3p5();
        out = out.child(div().flex().child(Button::new("mcp-page-back").ghost().xs().ml(-zpx(8.)).icon(icon("chevron-left")).label("Connectors").on_click(cx.listener(|this, _, _, cx| this.close_connector(cx)))));
        out = out.child(
            div()
                .flex()
                .flex_col()
                .gap_1()
                .child(div().max_w(zpx(384.)).child(Input::new(&page.name).ts(cx).h(zpx(36.)).t_sm().font_weight(gpui::FontWeight::SEMIBOLD).invalid(page.name_error.is_some(), cx).disabled(page.name_saving)))
                .children(field_error(t, page.name_error.clone())),
        );
        let address = model::server_address(&server);
        let address_title = address.clone();
        out = out.child(
            truncate(div().mt(-zpx(6.)).font_family(crate::MONO_FONT).text_size(zpx(11.)).text_color(hex(t.muted)).child(address))
                .id("mcp-page-address")
                .tooltip(move |window, cx| gpui_component::tooltip::Tooltip::new(address_title.clone()).build(window, cx)),
        );
        if signs_in {
            out = out.child(self.render_sign_in_block(t, &server, problem, cx));
        }
        let stdio = matches!(server.transport, Transport::Stdio { .. });
        if stdio {
            out = out.child(self.render_edit_block(t, "Launch", true, cx));
        } else if !signs_in {
            out = out.child(self.render_edit_block(t, "Connection", false, cx));
        }
        // Agents.
        let page = self.settings.connectors.page.as_ref().unwrap();
        let mut agents_block = block(t, "Agents");
        if agents.is_empty() {
            agents_block = agents_block.child(div().text_size(zpx(11.)).text_color(hex(t.muted)).child("No agents are installed on this computer yet."));
        } else {
            let mut list = div().flex().flex_col().gap_2();
            for agent in &agents {
                let on = !server.agents_off.contains(&agent.id);
                let a = agent.clone();
                let agents_busy = page.agents_busy.is_some();
                list = list.child(switch_label(
                    div()
                        .id(SharedString::from(format!("mcp-agent-row-{}", agent.id)))
                        .flex()
                        .flex_row()
                        .items_center()
                        .justify_between()
                        .gap_3()
                        .t_xs()
                        .child(agent.name.clone())
                        .child(Switch::new(SharedString::from(format!("mcp-agent-{}", agent.id))).checked(on).disabled(agents_busy)),
                    on,
                    agents_busy,
                    cx.listener(move |this, checked: &bool, _, cx| this.set_connector_agent(a.clone(), *checked, cx)),
                ));
            }
            agents_block = agents_block.child(list);
        }
        out = out.child(agents_block.children(field_error(t, page.agents_error.clone())));
        // Workspaces.
        // `fieldset grid gap-2` (its legend is `sr-only`).
        let mut ws_list = div().flex().flex_col().gap_2();
        let busy = page.workspaces_busy;
        for workspace in &workspaces {
            let key = model::workspace_key(workspace);
            let checked = model::is_on_for_workspace(&server, &key);
            let root = workspace.root.clone();
            ws_list = ws_list.child(
                div()
                    .id(SharedString::from(format!("mcp-ws-row-{key}")))
                    .min_w_0()
                    .t_xs()
                    .tooltip(move |window, cx| gpui_component::tooltip::Tooltip::new(root.clone()).build(window, cx))
                    .child(
                        Checkbox::new(SharedString::from(format!("mcp-ws-{key}")))
                            .checked(checked)
                            .disabled(busy)
                            .label(truncate(div()).child(workspace.display_name.clone()))
                            .on_click(cx.listener(move |this, on: &bool, _, cx| this.set_connector_workspaces(WorkspaceChange::Key { key: key.clone(), on: *on }, cx))),
                    ),
            );
        }
        ws_list = ws_list.child(
            div().t_xs().child(
                Checkbox::new("mcp-ws-later")
                    .checked(server.workspaces.later)
                    .disabled(busy)
                    .label("Workspaces added later")
                    .on_click(cx.listener(|this, on: &bool, _, cx| this.set_connector_workspaces(WorkspaceChange::Later(*on), cx))),
            ),
        );
        let ws_block = block(t, "Workspaces").child(ws_list);
        out = out.child(ws_block.children(field_error(t, page.workspaces_error.clone())));
        if stdio {
            out = out.child(
                block(t, "Advanced")
                    .child(
                        div()
                            .flex()
                            .flex_row()
                            .items_start()
                            .justify_between()
                            .gap_4()
                            .child(
                                div()
                                    .flex()
                                    .flex_1()
                                    .min_w_0()
                                    .flex_col()
                                    .gap_1()
                                    .child(div().t_xs().font_weight(gpui::FontWeight::MEDIUM).child("Share one process across agents"))
                                    .child(div().text_size(zpx(11.)).text_color(hex(t.muted)).child("Noop runs the command once and every agent connects to it, instead of each agent starting its own copy. The shared copy runs outside your workspaces and keeps one state for all agents, so leave this off for connectors that work on the current folder.")),
                            )
                            .child(
                                Switch::new("mcp-shared-process")
                                    .checked(server.shared_process)
                                    .disabled(page.advanced_busy)
                                    .on_click(cx.listener(|this, on: &bool, _, cx| this.set_connector_shared(*on, cx))),
                            ),
                    )
                    .children(field_error(t, page.advanced_error.clone())),
            );
        }
        out = out.child(
            div()
                .flex()
                .flex_row()
                .items_center()
                .gap_3()
                .child(
                    Button::new("mcp-remove")
                        .outline()
                        .sm()
                        .icon(icon("trash"))
                        .label(if page.removing { "Removing…" } else { "Remove" })
                        .disabled(page.removing)
                        .on_click(cx.listener(|this, _, _, cx| {
                            this.ask_remove_connector();
                            cx.notify();
                        })),
                )
                .children(field_error(t, page.remove_error.clone())),
        );
        out.into_any_element()
    }

    fn render_sign_in_block(&self, t: &Tokens, server: &Server, problem: Option<&model::Problem>, cx: &mut Context<Self>) -> AnyElement {
        let ui = &self.settings.connectors;
        let page = ui.page.as_ref().unwrap();
        let pending = ui.sign_pending.as_ref() == Some(&server.id);
        let signed_in = server.signed_in && problem.is_none_or(|p| p.status != "needs_sign_in");
        let outcome = ui.sign_outcome.as_ref().filter(|o| o.0 == server.id).and_then(|o| o.2.clone());
        let (id, name) = (server.id.clone(), server.name.clone());
        let mut buttons = div().flex().flex_row().items_center().gap_2();
        if pending {
            buttons = buttons.child(Button::new("mcp-sign-in-cancel").outline().sm().label("Cancel").on_click(cx.listener(|this, _, _, cx| this.cancel_mcp_sign_in(cx))));
        } else if signed_in {
            let (id2, name2) = (id.clone(), name.clone());
            buttons = buttons
                .child(Button::new("mcp-sign-in-again").outline().sm().label("Sign in again").disabled(page.signing_out).on_click(cx.listener(move |this, _, _, cx| {
                    this.start_mcp_sign_in(id2.clone(), name2.clone(), cx)
                })))
                .child(Button::new("mcp-sign-out").ghost().sm().label(if page.signing_out { "Signing out…" } else { "Sign out" }).disabled(page.signing_out).on_click(cx.listener(|this, _, _, cx| this.sign_out_connector(cx))));
        } else {
            buttons = buttons.child(Button::new("mcp-page-sign-in").sm().label("Sign in").on_click(cx.listener(move |this, _, _, cx| this.start_mcp_sign_in(id.clone(), name.clone(), cx))));
        }
        block(t, "Sign-in")
            .child(
                div()
                    .min_h(zpx(28.))
                    .flex()
                    .flex_row()
                    .flex_wrap()
                    .items_center()
                    .justify_between()
                    .gap_3()
                    .child(div().t_xs().child(if pending { "Finish in your browser" } else if signed_in { "Signed in" } else { "Needs sign-in" }))
                    .child(buttons),
            )
            .children(field_error(t, page.sign_out_error.clone().or(outcome)))
            .into_any_element()
    }

    /// Launch (stdio) or Connection (URL).
    fn render_edit_block(&self, t: &Tokens, title: &'static str, stdio: bool, cx: &mut Context<Self>) -> AnyElement {
        let page = self.settings.connectors.page.as_ref().unwrap();
        let mut b = block(t, title);
        if stdio {
            b = b.child(labeled(t, "Command", Input::new(&page.command).ts(cx).font_family(crate::MONO_FONT))).child(labeled(t, "Arguments", Input::new(&page.args).ts(cx).font_family(crate::MONO_FONT)));
            b = b.child(self.render_kv_editor(t, "Environment", &page.rows, Block::Page, false, cx));
        } else {
            b = b.child(labeled(t, "URL", Input::new(&page.url).ts(cx).font_family(crate::MONO_FONT)));
            b = b.child(self.render_kv_editor(t, "Headers", &page.rows, Block::Page, false, cx));
        }
        // `SaveLine`: one reserved line for "Saving…" or the error.
        let line = match (&page.error, page.busy) {
            (Some(error), _) => div().min_h(zpx(16.)).text_size(zpx(11.)).text_color(hex(t.danger)).child(error.clone()),
            (None, true) => div().min_h(zpx(16.)).text_size(zpx(11.)).text_color(hex(t.muted)).child("Saving…"),
            (None, false) => div().min_h(zpx(16.)),
        };
        b.child(line).into_any_element()
    }

    /// `KvRowsEditor`.
    fn render_kv_editor(&self, t: &Tokens, label: &'static str, editor: &KvEditor, block: Block, disabled: bool, cx: &mut Context<Self>) -> AnyElement {
        let env = !editor.header;
        let tag = if block == Block::Page { "page" } else { "add" };
        let mut out = div().flex().flex_col().gap_1p5().child(div().text_size(zpx(11.)).font_weight(gpui::FontWeight::MEDIUM).text_color(hex(t.muted)).child(label));
        for (ix, row) in editor.rows.iter().enumerate() {
            let value: AnyElement = if row.saved {
                div()
                    .flex_grow(3.)
                    .flex_basis(px(0.))
                    .min_w_0()
                    .h(zpx(32.))
                    .flex()
                    .flex_row()
                    .items_center()
                    .justify_between()
                    .gap_2()
                    .px_2p5()
                    .rounded(zpx(theme::RADIUS_MD))
                    .border_1()
                    .border_dashed()
                    .border_color(hex(t.line))
                    .t_xs()
                    .text_color(hex(t.muted))
                    .child("Saved")
                    .child(Button::new(SharedString::from(format!("kv-replace-{tag}-{ix}"))).ghost().xs().label("Replace").on_click(cx.listener(move |this, _, window, cx| {
                        this.replace_kv_row(block, ix, window, cx)
                    })))
                    .into_any_element()
            } else {
                div().flex_grow(3.).flex_basis(px(0.)).min_w_0().child(Input::new(&row.value).ts(cx).font_family(crate::MONO_FONT).disabled(disabled)).into_any_element()
            };
            let mut line = div().flex().flex_row().items_center().gap_1p5().child(div().flex_grow(2.).flex_basis(px(0.)).min_w_0().child(Input::new(&row.key).ts(cx).font_family(crate::MONO_FONT).disabled(disabled))).child(value);
            if env {
                // A saved secret's value is unknown here, so it cannot become a plain value.
                let locked = row.saved || disabled;
                line = line.child(switch_label(
                    div()
                        .id(SharedString::from(format!("kv-secret-label-{tag}-{ix}")))
                        .flex()
                        .flex_row()
                        .items_center()
                        .gap_1p5()
                        .text_size(zpx(11.))
                        .text_color(hex(t.muted))
                        .child(Switch::new(SharedString::from(format!("kv-secret-{tag}-{ix}"))).checked(row.secret).disabled(locked))
                        .child("secret"),
                    row.secret,
                    locked,
                    cx.listener(move |this, on: &bool, window, cx| this.set_kv_secret(block, ix, *on, window, cx)),
                ));
            }
            line = line.child(Button::new(SharedString::from(format!("kv-remove-{tag}-{ix}"))).ghost().icon_xs().icon(icon("close")).disabled(disabled).on_click(cx.listener(move |this, _, window, cx| {
                this.remove_kv_row(block, ix, window, cx)
            })));
            out = out.child(line);
        }
        out.child(div().flex().child(Button::new(SharedString::from(format!("kv-add-{tag}"))).ghost().xs().icon(icon("plus")).label(if env { "Add variable" } else { "Add header" }).disabled(disabled).on_click(
            cx.listener(move |this, _, window, cx| this.add_kv_row(block, window, cx)),
        )))
        .into_any_element()
    }

    /// `AddMcpServerDialog`, over everything.
    pub(crate) fn render_add_connector(&mut self, window: &mut Window, cx: &mut Context<Self>) -> Option<AnyElement> {
        if let Some(draft) = self.settings.connectors.add.as_mut().and_then(|a| a.pending_draft.take()) {
            self.show_add_form(draft, window, cx);
        }
        let add = self.settings.connectors.add.as_ref()?;
        let t = theme::active(cx);
        let busy = add.busy;
        let ui = &self.settings.connectors;
        let content: AnyElement = match add.step {
            AddStep::Pick => {
                let mut catalog = div().flex().flex_row().flex_wrap().gap_1p5();
                for label in model::CATALOG {
                    catalog = catalog.child(Button::new(SharedString::from(format!("mcp-catalog-{label}"))).outline().sm().label(label).on_click(cx.listener(move |this, _, window, cx| {
                        this.show_add_form(model::catalog_draft(label), window, cx)
                    })));
                }
                let empty = add.paste.read(cx).value().trim().is_empty();
                let cont = Button::new("mcp-add-continue")
                    .sm()
                    .when(busy, |b| b.icon(icon("loader-circle")).spinning(true))
                    .label("Continue")
                    .disabled(busy || empty)
                    .on_click(cx.listener(|this, _, _, cx| this.read_connector_paste(cx)));
                div()
                    .flex()
                    .flex_col()
                    .gap_4()
                    .child(catalog)
                    .child(
                        div()
                            .flex()
                            .flex_col()
                            .gap_1p5()
                            .child(field_label(&t, "Custom connector"))
                            .child(
                                div()
                                    .relative()
                                    .child(Textarea::new(&add.paste).ts(cx).font_family(crate::MONO_FONT))
                                    .children(
                                        crate::controls::textarea_placeholder(&add.paste, PASTE_PLACEHOLDER, 12., 16., cx)
                                            .map(|p| p.font_family(crate::MONO_FONT)),
                                    ),
                            )
                            .child(div().min_h(zpx(16.)).text_size(zpx(11.)).text_color(hex(t.danger)).children(add.paste_error.clone()))
                            .child(div().flex().flex_row().justify_end().child(cont)),
                    )
                    .into_any_element()
            }
            AddStep::Form => {
                let mut fields = div().flex().flex_col().gap_3().child(labeled(&t, "Name", Input::new(&add.name).ts(cx).invalid(add.name_error.is_some(), cx).disabled(busy)).children(field_error(&t, add.name_error.clone())));
                if add.http {
                    fields = fields.child(labeled(&t, "URL", Input::new(&add.url).ts(cx).font_family(crate::MONO_FONT).disabled(busy))).child(self.render_kv_editor(&t, "Headers", &add.rows, Block::Add, busy, cx));
                } else {
                    fields = fields
                        .child(labeled(&t, "Command", Input::new(&add.command).ts(cx).font_family(crate::MONO_FONT).disabled(busy)))
                        .child(labeled(&t, "Arguments", Input::new(&add.args).ts(cx).font_family(crate::MONO_FONT).disabled(busy)))
                        .child(self.render_kv_editor(&t, "Environment", &add.rows, Block::Add, busy, cx));
                }
                let ready = self.add_draft(cx).is_some_and(|d| model::draft_ready(&d));
                let submit = Button::new("mcp-add-submit")
                    .sm()
                    .when(busy, |b| b.icon(icon("loader-circle")).spinning(true))
                    .label("Add connector")
                    .disabled(busy || !ready)
                    .on_click(cx.listener(|this, _, _, cx| this.submit_add_connector(cx)));
                div()
                    .flex()
                    .flex_col()
                    .gap_3()
                    .child(fields)
                    .children(field_error(&t, add.error.clone()))
                    .child(div().flex().flex_row().justify_between().gap_2().child(back_button("mcp-add-back", busy, cx)).child(submit))
                    .into_any_element()
            }
            AddStep::Choose => {
                let mut list = div().flex().flex_col().gap_2();
                for (ix, (candidate, picked)) in add.candidates.iter().enumerate() {
                    list = list.child(
                        div().t_xs().child(
                            Checkbox::new(SharedString::from(format!("mcp-candidate-{ix}")))
                                .checked(*picked)
                                .disabled(busy)
                                .label(
                                    div()
                                        .flex()
                                        .flex_col()
                                        .min_w_0()
                                        .child(div().font_weight(gpui::FontWeight::MEDIUM).child(candidate.name.clone()))
                                        .child(truncate(div().font_family(crate::MONO_FONT).text_size(zpx(11.)).text_color(hex(t.muted)).child(model::candidate_address(candidate)))),
                                )
                                .on_click(cx.listener(move |this, on: &bool, _, cx| {
                                    if let Some(add) = this.settings.connectors.add.as_mut()
                                        && let Some(c) = add.candidates.get_mut(ix)
                                    {
                                        c.1 = *on;
                                    }
                                    cx.notify();
                                })),
                        ),
                    );
                }
                let n = add.candidates.iter().filter(|(_, p)| *p).count();
                let submit = Button::new("mcp-add-picked")
                    .sm()
                    .when(busy, |b| b.icon(icon("loader-circle")).spinning(true))
                    .label(format!("Add {n} connector{}", if n == 1 { "" } else { "s" }))
                    .disabled(busy || n == 0)
                    .on_click(cx.listener(|this, _, _, cx| this.add_picked_connectors(cx)));
                div()
                    .flex()
                    .flex_col()
                    .gap_3()
                    .child(list)
                    .children(add.error.clone().map(|e| div().text_size(zpx(11.)).text_color(hex(t.danger)).child(e)))
                    .child(div().flex().flex_row().justify_between().gap_2().child(back_button("mcp-choose-back", busy, cx)).child(submit))
                    .into_any_element()
            }
            AddStep::SignIn => {
                let (server_id, name) = add.sign_in.clone().unwrap_or_default();
                if ui.sign_pending.as_ref() == Some(&server_id) {
                    div()
                        .flex()
                        .flex_row()
                        .items_center()
                        .justify_between()
                        .gap_3()
                        .child(div().flex().flex_row().items_center().gap_2().t_xs().child(crate::assets::spin(icon("loader-circle").size(zpx(14.)), "mcp-add-sign-in-spin")).child("Finish in your browser"))
                        .child(Button::new("mcp-add-sign-in-cancel").outline().sm().label("Cancel").on_click(cx.listener(|this, _, _, cx| this.cancel_mcp_sign_in(cx))))
                        .into_any_element()
                } else {
                    let outcome = ui.sign_outcome.as_ref().filter(|o| o.0 == server_id).and_then(|o| o.2.clone());
                    div()
                        .flex()
                        .flex_col()
                        .gap_3()
                        .children(field_error(&t, outcome))
                        .child(
                            div()
                                .flex()
                                .flex_row()
                                .justify_end()
                                .gap_2()
                                .child(Button::new("mcp-add-sign-in-close").ghost().sm().label("Close").on_click(cx.listener(|this, _, _, cx| {
                                    this.settings.connectors.add = None;
                                    cx.notify();
                                })))
                                .child(Button::new("mcp-add-sign-in").sm().label("Sign in").on_click(cx.listener(move |this, _, _, cx| {
                                    this.start_mcp_sign_in(server_id.clone(), name.clone(), cx)
                                }))),
                        )
                        .into_any_element()
                }
            }
        };
        let body = div()
            .id("mcp-add-dialog")
            .flex()
            .flex_col()
            .min_h_0()
            .child(
                div()
                    .flex()
                    .flex_row()
                    .items_start()
                    .justify_between()
                    .gap_3()
                    .px_5()
                    .pt_5()
                    .pb_4()
                    .border_b_1()
                    .border_color(hex(t.line_soft))
                    .child(div().t_sm().font_weight(gpui::FontWeight::SEMIBOLD).child("Add a connector"))
                    .child(Button::new("mcp-add-close").ghost().icon_xs().icon(icon("close")).icon_size(16.).disabled(busy).on_click(cx.listener(|this, _, _, cx| this.close_add_connector(cx)))),
            )
            .child(div().id("mcp-add-scroll").flex_1().min_h_0().px_5().py_4().overflow_y_scroll().child(content).scrollbars());
        Some(
            crate::dialog::modal(560., body)
                .flush()
                .max_h(720., 48.)
                .on_close(cx.listener(|this, _, _, cx| this.close_add_connector(cx)))
                .into_any_element(),
        )
    }
}

fn back_button(id: &'static str, busy: bool, cx: &mut Context<NoopApp>) -> Button {
    Button::new(id).ghost().sm().icon(icon("chevron-left")).label("Back").disabled(busy).on_click(cx.listener(|this, _, _, cx| {
        if let Some(add) = this.settings.connectors.add.as_mut() {
            add.step = AddStep::Pick;
        }
        cx.notify();
    }))
}

fn truncate(d: gpui::Div) -> gpui::Div {
    d.min_w_0().overflow_hidden().whitespace_nowrap().text_ellipsis()
}

/// `Group`: a titled list with an optional action; the caller draws the divider under all but the last.
fn group(_t: &Tokens, title: &'static str, action: Option<AnyElement>, children: Vec<AnyElement>) -> gpui::Div {
    div()
        .py_3()
        .child(div().min_h(zpx(28.)).flex().flex_row().items_center().justify_between().gap_2().child(div().t_xs().font_weight(gpui::FontWeight::SEMIBOLD).child(title)).children(action))
        .child(div().mt_1().flex().flex_col().children(children))
}

/// `Block`: a bordered card with a title.
fn block(t: &Tokens, title: &'static str) -> gpui::Div {
    div()
        .flex()
        .flex_col()
        .gap_2p5()
        .p_3p5()
        .rounded(zpx(theme::RADIUS_LG))
        .border_1()
        .border_color(hex(t.line))
        .bg(hex(t.bg_raised))
        .child(div().t_xs().font_weight(gpui::FontWeight::SEMIBOLD).child(title))
}

fn field_label(t: &Tokens, text: &'static str) -> gpui::Div {
    div().text_size(zpx(11.)).font_weight(gpui::FontWeight::MEDIUM).text_color(hex(t.muted)).child(text)
}

fn labeled(t: &Tokens, label: &'static str, field: impl IntoElement) -> gpui::Div {
    div().flex().flex_col().gap_1().child(field_label(t, label)).child(field)
}

/// `FieldError`: nothing when empty.
fn field_error(t: &Tokens, text: Option<String>) -> Option<gpui::Div> {
    text.filter(|s| !s.is_empty()).map(|text| div().text_size(zpx(11.)).text_color(hex(t.danger)).child(text))
}

/// `<Alert className="mt-3.5">` (`destructive` when `danger`).
pub(crate) fn alert(danger: bool, text: String, cx: &gpui::App) -> gpui::Div {
    crate::controls::alert(danger, None, text, cx).mt_3p5()
}

/// `StatusText`: a dot and the text; nothing for `none`.
fn status_text(t: &Tokens, status: &ServerStatus) -> Option<AnyElement> {
    let text = model::status_text(status)?;
    let dot = match status {
        ServerStatus::SignedIn => hex(t.mint),
        ServerStatus::NeedsSignIn => hex(t.amber),
        ServerStatus::CommandNotFound | ServerStatus::Unreachable(_) => hex(t.danger),
        _ => hex(t.muted).opacity(0.5),
    };
    let mut el = div().id("mcp-status").flex().flex_row().items_center().gap_1p5().whitespace_nowrap().text_size(zpx(11.)).text_color(hex(t.muted)).child(div().size(zpx(6.)).flex_none().rounded_full().bg(dot)).child(text);
    if let ServerStatus::Unreachable(Some(detail)) = status {
        let detail = detail.clone();
        el = el.tooltip(move |window, cx| gpui_component::tooltip::Tooltip::new(detail.clone()).build(window, cx));
    }
    Some(el.into_any_element())
}
