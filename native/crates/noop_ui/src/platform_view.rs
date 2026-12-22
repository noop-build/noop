//! Settings' "Agent runtime" (`DriverPreferenceSelect`), "Default models" (`DefaultModelsPanel`)
//! and "Supported coding agents" (`LocalAgentsPanel`, `LocalAgentRow`, `AgentReadinessNotice`,
//! `AgentApiKeyDialog`), and the Help menu's "Restart Agent Runtime". Every call goes to Electron
//! main through the desktop bridge (`Host::desktop_invoke`, the renderer's IPC channels); statuses
//! arrive as the same main → renderer events. API keys typed here go only into the call's
//! arguments: never logged.

use crate::theme::TextSize as _;
use crate::scrollbar::Scrollbars as _;
use crate::theme::zpx;
use crate::controls::{Button, Switch, TsInput as _, select_trigger, toggle_group, toggle_item};
use gpui::{
    AnyElement, AppContext as _, Context, Entity, InteractiveElement as _, IntoElement, ParentElement as _, SharedString,
    StatefulInteractiveElement as _, Styled as _, Subscription, Task, Window, div, prelude::FluentBuilder as _, };
use gpui_component::{
    input::{Input, InputEvent, InputState},
    menu::DropdownMenu as _,
};
use serde_json::{Value, json};

use crate::{
    NoopApp,
    accounts_model::LocalAgentSnapshot,
    assets::{harness_mark, icon},
    platform_model::{self as model, Dot, PlatformStatuses, ReadinessNotice},
    settings_view::{error_text, settings_section},
    theme::{self, Tokens, hex},
};

/// `AgentApiKeyDialog`'s state.
pub struct KeyDialog {
    pub agent_id: String,
    pub agent_name: String,
    pub env_name: String,
    pub saving: bool,
    pub error: Option<String>,
}

#[derive(Default)]
pub struct PlatformUi {
    pub statuses: PlatformStatuses,
    /// `DefaultModelsPanel` `busy` (harness) and `error`.
    pub models_busy: Option<&'static str>,
    pub models_error: Option<String>,
    /// `DriverPreferenceSelect` `operation` and `error`.
    pub driver_busy: bool,
    pub driver_error: Option<String>,
    /// `LocalAgentsPanel` `refreshing`, `filter` ('installed' when true) and `query` (the input).
    pub refreshing: bool,
    pub show_all: bool,
    query: Option<Entity<InputState>>,
    pub key_dialog: Option<KeyDialog>,
    key_input: Option<Entity<InputState>>,
    /// Empty the key field at the next render (`close()` after a save).
    clear_key: bool,
    /// `BotSidebar` `restartingRuntime`.
    pub restarting_runtime: bool,
    events: Option<Task<()>>,
    _subs: Vec<Subscription>,
}

/// The status calls and the event each answer stands for.
const STATUS_CHANNELS: [(&str, &str); 3] = [
    ("desktop:get-harness-overrides", "desktop:harness-overrides-changed"),
    ("desktop:get-agent-inventory", "desktop:agent-inventory-changed"),
    ("desktop:get-driver-preference", "desktop:driver-preference-changed"),
];

impl NoopApp {
    /// One reader of main's events for every bridged section (the bridge's receiver hands each
    /// event to one reader only).
    pub(crate) fn ensure_desktop_events(&mut self, cx: &mut Context<Self>) {
        if self.settings.platform.events.is_some() {
            return;
        }
        let Some(rx) = self.host.desktop_events() else { return };
        self.settings.platform.events = Some(cx.spawn(async move |this, cx| {
            while let Ok((channel, payload)) = rx.recv().await {
                let _ = this.update(cx, |this, cx| {
                    match channel.as_str() {
                        "desktop:appearance-changed" => {
                            if let Ok(status) = serde_json::from_value(payload.clone()) {
                                this.apply_appearance(status, cx);
                                cx.notify();
                            }
                        }
                        "desktop:local-agents-changed" => this.onboarding_local_agents_changed(&payload),
                        "desktop:file-access-prompted" => this.show_full_disk_tip(cx),
                        "desktop:vault-cards-changed" => this.apply_vault_cards(&payload, cx),
                        "desktop:link-wallet-changed" => {
                            this.settings.vault.link = serde_json::from_value(payload.clone()).unwrap_or_default();
                            cx.notify();
                        }
                        "desktop:workspace-status-changed" if this.caps().desktop_workspace => this.apply_workspace_status(&payload, cx),
                        "desktop:auth-status-changed" => {
                            if let Ok(auth) = serde_json::from_value(payload.clone()) {
                                this.settings.account.auth = auth;
                                cx.notify();
                            }
                        }
                        _ => {}
                    }
                    // `resolveAgentForThread` follows main's account lists and driver.
                    if matches!(channel.as_str(), "desktop:codex-auth-status-changed" | "desktop:claude-auth-status-changed" | "desktop:driver-preference-changed") {
                        this.right_ui.tree_dirty = true;
                    }
                    if this.apply_account_status(&channel, payload.clone(), cx) {
                        this.refresh_claude_usage(false, cx);
                        cx.notify();
                    }
                    if this.apply_bridge_section_event(&channel, &payload, cx) {
                        cx.notify();
                    }
                    if this.settings.platform.statuses.apply_event(&channel, payload) {
                        cx.notify();
                    }
                    // `subscribeModelCatalog`: re-list on `models/changed`.
                    if channel == "desktop:models-changed" {
                        this.list_model_catalog(cx);
                    }
                });
            }
        }));
    }

    /// Loads what `useDesktopPlatformState` and `useHarnessModelCatalog` load at start.
    pub(crate) fn load_platform(&mut self, cx: &mut Context<Self>) {
        let caps = self.caps();
        if !(caps.desktop_models || caps.desktop_runtime) {
            return;
        }
        self.ensure_desktop_events(cx);
        for (channel, event) in STATUS_CHANNELS {
            let host = self.host.clone();
            let task = cx.spawn(async move |this, cx| {
                let result = host.desktop_invoke(channel, Vec::new()).await;
                let _ = this.update(cx, |this, cx| {
                    if let Ok(status) = result {
                        this.settings.platform.statuses.apply_event(event, status);
                        this.right_ui.tree_dirty = true;
                        cx.notify();
                    }
                });
            });
            self._tasks.push(task);
        }
        if caps.desktop_models {
            self.list_model_catalog(cx);
        }
    }

    fn list_model_catalog(&mut self, cx: &mut Context<Self>) {
        let host = self.host.clone();
        let task = cx.spawn(async move |this, cx| {
            let result = host.desktop_invoke("desktop:models-list", vec![json!({})]).await;
            let _ = this.update(cx, |this, cx| {
                if let Ok(catalog) = result {
                    this.settings.platform.statuses.catalog = Some(catalog);
                    cx.notify();
                }
            });
        });
        self._tasks.push(task);
    }

    /// `choose` / `chooseEffort`: one save at a time; the overrides come back as main's event.
    pub fn set_default_model(&mut self, harness: &'static str, effort: bool, value: String, cx: &mut Context<Self>) {
        let ui = &mut self.settings.platform;
        ui.models_busy = Some(harness);
        ui.models_error = None;
        let value = if value == model::NATIVE_CONFIG { Value::Null } else { Value::String(value) };
        let (channel, args, fallback) = if effort {
            ("desktop:set-harness-default-effort", json!({ "harness": harness, "effort": value }), "Could not save the default effort.")
        } else {
            ("desktop:set-harness-default-model", json!({ "harness": harness, "model": value }), "Could not save the default model.")
        };
        let host = self.host.clone();
        cx.notify();
        let task = cx.spawn(async move |this, cx| {
            let result = host.desktop_invoke(channel, vec![args]).await;
            let _ = this.update(cx, |this, cx| {
                this.settings.platform.models_busy = None;
                match result {
                    // `onDefaultModelChanged`: the composer forgets its remembered pick for the harness.
                    Ok(_) if !effort => this.forget_model_pick(harness),
                    Ok(_) => {}
                    Err(error) => this.settings.platform.models_error = Some(error_text(&error, fallback)),
                }
                cx.notify();
            });
        });
        self._tasks.push(task);
    }

    /// `onDriverChanged`: `selectDriver` keeps main's answer.
    pub fn select_driver(&mut self, driver_id: &'static str, cx: &mut Context<Self>) {
        let ui = &mut self.settings.platform;
        ui.driver_busy = true;
        ui.driver_error = None;
        let host = self.host.clone();
        cx.notify();
        let task = cx.spawn(async move |this, cx| {
            let result = host.desktop_invoke("desktop:select-driver-preference", vec![json!(driver_id)]).await;
            let _ = this.update(cx, |this, cx| {
                let ui = &mut this.settings.platform;
                ui.driver_busy = false;
                match result {
                    Ok(status) => {
                        ui.statuses.apply_event("desktop:driver-preference-changed", status);
                        // `onDriverChanged`: `selectDriver`, then `workspace.reconnect()`.
                        this.reconnect_workspace(cx);
                    }
                    Err(error) => ui.driver_error = Some(error_text(&error, "Driver selection failed.")),
                }
                cx.notify();
            });
        });
        self._tasks.push(task);
    }

    /// The local agents snapshot main answered (`setLocalAgents`).
    fn apply_local_agents(&mut self, snapshot: Value) {
        self.settings.accounts.statuses.apply_event("desktop:local-agents-changed", snapshot);
    }

    /// "Scan": `discoverLocal({ refresh: true })`.
    pub fn scan_local_agents(&mut self, cx: &mut Context<Self>) {
        self.settings.platform.refreshing = true;
        let host = self.host.clone();
        cx.notify();
        let task = cx.spawn(async move |this, cx| {
            let result = host.desktop_invoke("desktop:discover-local-agents", vec![json!({ "refresh": true })]).await;
            let _ = this.update(cx, |this, cx| {
                this.settings.platform.refreshing = false;
                if let Ok(snapshot) = result {
                    this.apply_local_agents(snapshot);
                }
                cx.notify();
            });
        });
        self._tasks.push(task);
    }

    /// The manage switch: `setManaged(next)`.
    pub fn toggle_managed_agent(&mut self, agent_id: String, cx: &mut Context<Self>) {
        let Some(snapshot) = self.settings.accounts.statuses.local_agents.as_ref() else { return };
        let next = model::next_managed(snapshot, &agent_id);
        let host = self.host.clone();
        let task = cx.spawn(async move |this, cx| {
            let result = host.desktop_invoke("desktop:set-managed-agents", vec![json!(next)]).await;
            let _ = this.update(cx, |this, cx| {
                if let Ok(snapshot) = result {
                    this.apply_local_agents(snapshot);
                    cx.notify();
                }
            });
        });
        self._tasks.push(task);
    }

    /// Sign in, Cancel and Check again under a row: main pushes the new snapshot; errors are dropped
    /// (`.catch(() => undefined)` / unawaited in TS).
    pub fn agent_readiness_call(&mut self, channel: &'static str, arg: Value, cx: &mut Context<Self>) {
        let host = self.host.clone();
        let task = cx.spawn(async move |_, _| {
            let _ = host.desktop_invoke(channel, vec![arg]).await;
        });
        self._tasks.push(task);
    }

    pub fn open_key_dialog(&mut self, agent_id: String, agent_name: String, env_name: String, window: &mut Window, cx: &mut Context<Self>) {
        if let Some(input) = &self.settings.platform.key_input {
            input.update(cx, |s, cx| {
                s.set_value("", window, cx);
                s.focus(window, cx);
            });
        }
        self.settings.platform.key_dialog = Some(KeyDialog { agent_id, agent_name, env_name, saving: false, error: None });
        cx.notify();
    }

    /// `close`: empties the field and the error.
    pub fn close_key_dialog(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.settings.platform.key_dialog.as_ref().is_some_and(|d| d.saving) {
            return;
        }
        self.settings.platform.key_dialog = None;
        if let Some(input) = &self.settings.platform.key_input {
            input.update(cx, |s, cx| s.set_value("", window, cx));
        }
        cx.notify();
    }

    /// `save`: `setApiKey({ agentId, envName, value })`, then close; the error stays in the dialog.
    pub fn save_agent_api_key(&mut self, cx: &mut Context<Self>) {
        let value = self.settings.platform.key_input.as_ref().map(|i| i.read(cx).value().to_string()).unwrap_or_default();
        let Some(dialog) = self.settings.platform.key_dialog.as_mut() else { return };
        if value.trim().is_empty() || dialog.saving {
            return;
        }
        dialog.saving = true;
        dialog.error = None;
        let args = json!({ "agentId": dialog.agent_id, "envName": dialog.env_name, "value": value });
        let host = self.host.clone();
        cx.notify();
        let task = cx.spawn(async move |this, cx| {
            let result = host.desktop_invoke("desktop:set-agent-api-key", vec![args]).await;
            let _ = this.update(cx, |this, cx| {
                let ui = &mut this.settings.platform;
                match result {
                    Ok(_) => {
                        ui.key_dialog = None;
                        ui.clear_key = true;
                    }
                    Err(error) => {
                        if let Some(dialog) = ui.key_dialog.as_mut() {
                            dialog.saving = false;
                            dialog.error = Some(error.to_string());
                        }
                    }
                }
                cx.notify();
            });
        });
        self._tasks.push(task);
    }

    /// The Help menu's "Restart Agent Runtime": `agentProtocol.restart()`, then reconnect
    /// (the sidebar loads again; the open chat's watch ends with `runtime-restarted` and re-reads).
    pub fn restart_agent_runtime(&mut self, cx: &mut Context<Self>) {
        if self.settings.platform.restarting_runtime {
            return;
        }
        self.settings.platform.restarting_runtime = true;
        let host = self.host.clone();
        cx.notify();
        let task = cx.spawn(async move |this, cx| {
            let _ = host.desktop_invoke("desktop:restart-agent-protocol", Vec::new()).await;
            let _ = this.update(cx, |this, cx| {
                this.settings.platform.restarting_runtime = false;
                this.load_sidebar(cx);
                cx.notify();
            });
        });
        self._tasks.push(task);
    }

    fn ensure_platform_inputs(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.settings.platform.query.is_some() {
            return;
        }
        let query = cx.new(|cx| InputState::new(window, cx).placeholder("Search 44 agents (Codex, Claude, OpenCode, Pi, Gemini, Cursor, Aider, Goose…)"));
        let key = cx.new(|cx| InputState::new(window, cx).placeholder("Paste API key").masked(true));
        let subs = vec![
            cx.subscribe(&query, |_, _, event: &InputEvent, cx| {
                if matches!(event, InputEvent::Change) {
                    cx.notify();
                }
            }),
            cx.subscribe(&key, |this: &mut Self, _, event: &InputEvent, cx| match event {
                InputEvent::Change => cx.notify(),
                // The dialog is a form: Enter submits.
                InputEvent::PressEnter { .. } => this.save_agent_api_key(cx),
                _ => {}
            }),
        ];
        let ui = &mut self.settings.platform;
        ui.query = Some(query);
        ui.key_input = Some(key);
        ui._subs = subs;
    }

    /// The "Agent runtime" section body.
    pub(crate) fn render_agent_runtime(&mut self, cx: &mut Context<Self>) -> Vec<AnyElement> {
        let t = theme::active(cx);
        let ui = &self.settings.platform;
        let (title, detail) = model::coordinator_lines(&ui.statuses.inventory);
        let preference = &ui.statuses.driver;
        // TS `busy` is `workspace.operation === 'creating'`, which nothing ever sets: always false.
        let disabled = ui.driver_busy || preference.source == "environment";
        let current = model::DRIVER_OPTIONS.iter().find(|(v, _)| *v == preference.driver_id).map_or("", |(_, l)| *l);
        let picked = preference.driver_id.clone();
        let app = cx.entity().downgrade();
        let select = select_trigger("desktop-driver-preference", current, false, cx)
            .w(zpx(160.))
            .disabled(disabled)
            .dropdown_menu(move |mut menu, _, _| {
                for (value, label) in model::DRIVER_OPTIONS {
                    let app = app.clone();
                    menu = menu.item(crate::controls::menu_item(label).checked(value == picked).on_click(move |_, _, cx| {
                        let _ = app.update(cx, |this, cx| this.select_driver(value, cx));
                    }));
                }
                menu
            });
        let right = div()
            .flex()
            .flex_col()
            .items_end()
            .gap_1p5()
            .text_right()
            .child(div().flex().flex_row().items_center().gap_2p5().child(label(&t, "Default coordinator driver")).child(select))
            .child(div().max_w(zpx(320.)).text_size(zpx(11.)).text_color(hex(t.muted)).child(model::driver_state_text(false, preference)))
            .when_some(ui.driver_error.clone(), |d, error| d.child(div().text_size(zpx(11.)).text_color(hex(t.danger)).child(error)));
        vec![
            div()
                .flex()
                .flex_row()
                .flex_wrap()
                .items_start()
                .justify_between()
                .gap_5()
                .pt_3p5()
                .child(row_text(&t, title, detail))
                .child(right)
                .into_any_element(),
        ]
    }

    /// The "Default models" section body.
    pub(crate) fn render_default_models(&mut self, cx: &mut Context<Self>) -> Vec<AnyElement> {
        let t = theme::active(cx);
        let ui = &self.settings.platform;
        let busy = ui.models_busy.is_some();
        let mut out = Vec::new();
        for (harness, label) in model::DEFAULT_MODEL_HARNESSES {
            let current = ui.statuses.overrides.get(harness).cloned().unwrap_or_default();
            let options = model::default_model_options(harness, &self.settings.accounts.statuses);
            let items = model::select_items(label, current.model.as_deref(), &options);
            out.push(setting_row(&t, label.to_string(), select(format!("desktop-default-model-{harness}"), items, current.model.as_deref(), busy, harness, false, cx)));
            if harness != "opencode" {
                let efforts: Vec<(String, String)> =
                    model::effort_options(harness, &ui.statuses.overrides, ui.statuses.catalog.as_ref()).into_iter().map(|(v, l)| (v.to_string(), l.to_string())).collect();
                let items = model::select_items(label, current.effort.as_deref(), &efforts);
                out.push(setting_row(&t, format!("{label} effort"), select(format!("desktop-default-effort-{harness}"), items, current.effort.as_deref(), busy, harness, true, cx)));
            }
        }
        if let Some(error) = &ui.models_error {
            out.push(div().pt_2().text_size(zpx(11.)).text_color(hex(t.danger)).child(error.clone()).into_any_element());
        }
        out
    }

    /// The whole "Supported coding agents" section (its title carries the counts and its header the Scan button).
    pub(crate) fn render_local_agents(&mut self, t: &Tokens, description: &'static str, window: &mut Window, cx: &mut Context<Self>) -> AnyElement {
        self.ensure_platform_inputs(window, cx);
        let snapshot = self.settings.accounts.statuses.local_agents.clone().unwrap_or_else(LocalAgentSnapshot::default);
        let ui = &self.settings.platform;
        let refreshing = ui.refreshing;
        let show_all = ui.show_all;
        let query_input = ui.query.clone().unwrap();
        let query = query_input.read(cx).value().to_string();
        let scan = Button::new("desktop-local-agents-scan")
            .outline()
            .sm()
            .icon(icon("refresh-cw"))
            .icon_size(13.)
            .spinning(refreshing)
            .label(if refreshing { "Scanning…" } else { "Scan" })
            .disabled(refreshing)
            .on_click(cx.listener(|this, _, _, cx| this.scan_local_agents(cx)));
        let installed = model::installed_count(&snapshot);
        let filter = toggle_group(cx)
            .child(toggle_item("desktop-agents-installed", format!("Installed ({installed})"), !show_all, cx).on_click(cx.listener(|this, _, _, cx| {
                this.settings.platform.show_all = false;
                cx.notify();
            })))
            .child(toggle_item("desktop-agents-all", format!("All ({})", snapshot.agents.len()), show_all, cx).on_click(cx.listener(|this, _, _, cx| {
                this.settings.platform.show_all = true;
                cx.notify();
            })));
        let visible = model::visible_agents(&snapshot, !show_all, &query);
        let mut list = div().id("desktop-local-agents-list").mt_3().max_h(zpx(400.)).overflow_y_scroll().rounded(zpx(theme::RADIUS_LG)).border_1().border_color(hex(t.line)).bg(hex(t.bg_raised));
        if visible.is_empty() {
            list = list.child(div().px_4().py_6().text_center().t_xs().text_color(hex(t.muted)).child("No coding agents match your filter."));
        }
        for (ix, agent) in visible.into_iter().enumerate() {
            list = list.child(self.render_local_agent_row(t, agent, ix > 0, None, cx));
        }
        let probe = self.tour_probe("harnesses");
        settings_section(
            t,
            "settings-local-agents".into(),
            model::local_agents_title(&snapshot).into(),
            description,
            Some(scan.into_any_element()),
        )
        .child(div().mt_3p5().flex().flex_row().flex_wrap().items_center().gap_2().child(div().flex_1().min_w(zpx(224.)).child(Input::new(&query_input).ts(cx))).child(filter))
        .child(list.scrollbars())
        .relative()
        .children(probe)
        .into_any_element()
    }

    /// `LocalAgentRow` with its manage switch, models note and readiness notice. `onboarding`: the
    /// onboarding's own selection (the switch edits it; a selected manageable row is tinted).
    pub(crate) fn render_local_agent_row(&self, t: &Tokens, agent: &crate::accounts_model::LocalAgent, separated: bool, onboarding: Option<bool>, cx: &mut Context<Self>) -> AnyElement {
        let (dot, text, checking) = model::local_agent_status(agent);
        let dot_color = match dot {
            Dot::Success => hex(t.mint),
            Dot::Warning => hex(t.amber),
            Dot::Destructive => hex(t.danger),
            Dot::Faint => hex(t.faint),
        };
        let mut status = div().mt_1().flex().flex_row().items_center().gap_2().min_w_0().text_size(zpx(11.)).line_height(gpui::relative(1.25)).text_color(hex(t.muted)).child(div().size(zpx(6.)).flex_none().rounded_full().bg(dot_color));
        if checking {
            status = status.child(crate::assets::spin(icon("loader-circle").size(zpx(12.)), SharedString::from(format!("agent-checking-{}", agent.id))));
        }
        // `title={agent.readiness?.reason}`: the full reason on hover.
        let reason = agent.readiness.as_ref().and_then(|r| r.reason.clone());
        status = status.child(
            div()
                .id(SharedString::from(format!("agent-status-{}", agent.id)))
                .min_w_0()
                .overflow_hidden()
                .whitespace_nowrap()
                .text_ellipsis()
                .child(text)
                .when_some(reason, |d, reason| d.tooltip(move |window, cx| gpui_component::tooltip::Tooltip::new(reason.clone()).build(window, cx))),
        );
        // `title={agent.executablePath}`.
        let path = agent.executable_path.clone().map(SharedString::from);
        let name = div()
            .id(SharedString::from(format!("agent-name-{}", agent.id)))
            .text_size(zpx(13.))
            .line_height(gpui::relative(1.25))
            .font_weight(gpui::FontWeight::SEMIBOLD)
            .overflow_hidden()
            .whitespace_nowrap()
            .text_ellipsis()
            .child(agent.name.clone())
            .when_some(path, |d, path| d.tooltip(move |window, cx| gpui_component::tooltip::Tooltip::new(path.clone()).build(window, cx)));
        let mut body = div().flex_1().min_w_0().child(name).child(status);
        if let Some(note) = model::models_error_note(agent) {
            let error: SharedString = agent.models_error.clone().unwrap_or_default().into();
            body = body.child(
                div()
                    .id(SharedString::from(format!("agent-models-error-{}", agent.id)))
                    .mt_1()
                    .overflow_hidden()
                    .whitespace_nowrap()
                    .text_ellipsis()
                    .text_size(zpx(11.))
                    .line_height(gpui::relative(1.25))
                    .text_color(hex(t.muted))
                    .child(note)
                    .tooltip(move |window, cx| gpui_component::tooltip::Tooltip::new(error.clone()).build(window, cx)),
            );
        }
        if let Some(notice) = model::readiness_notice(agent) {
            body = body.child(self.render_readiness_notice(t, agent, notice, cx));
        }
        let id = agent.id.clone();
        let manageable = agent.management == "supported";
        let action = manageable.then(|| {
            let switch = Switch::new(SharedString::from(format!("desktop-manage-{}", agent.id)));
            match onboarding {
                Some(checked) => switch.checked(checked).on_click(cx.listener(move |this, _: &bool, _, cx| this.onboarding_toggle_agent(id.clone(), cx))),
                None => switch.checked(agent.managed).on_click(cx.listener(move |this, _: &bool, _, cx| this.toggle_managed_agent(id.clone(), cx))),
            }
        });
        let selected = manageable && onboarding == Some(true);
        let (coral, accent) = (hex(t.coral), hex(t.bg_hover));
        div()
            .id(SharedString::from(format!("{}-{}", if onboarding.is_some() { "desktop-onboarding-agent" } else { "desktop-local-agent" }, agent.id)))
            .when(selected, |d| d.bg(coral.opacity(0.08)))
            .min_h(zpx(52.))
            .flex()
            .flex_row()
            .items_center()
            .gap_3()
            .px_3()
            .py_2()
            .when(separated, |d| d.border_t_1().border_color(hex(t.line_soft)))
            .hover(move |s| if selected { s.bg(coral.opacity(0.12)) } else { s.bg(accent.opacity(0.6)) })
            .child(harness_mark(&agent.id, 32., hex(t.text), hex(t.bg_panel)))
            .child(body)
            .children(action.map(|a| div().flex().items_center().justify_end().child(a)))
            .into_any_element()
    }

    fn render_readiness_notice(&self, _t: &Tokens, agent: &crate::accounts_model::LocalAgent, notice: ReadinessNotice, cx: &mut Context<Self>) -> AnyElement {
        let t = theme::active(cx);
        let id = agent.id.clone();
        let row = div().mt_1().flex().flex_row().flex_wrap().items_center().gap_1p5();
        match notice {
            ReadinessNotice::SigningIn => row
                .child(
                    div()
                        .flex()
                        .flex_row()
                        .items_center()
                        .gap_1p5()
                        .text_size(zpx(11.))
                        .text_color(hex(t.muted))
                        .child(crate::assets::spin(icon("loader-circle").size(zpx(12.)), SharedString::from(format!("agent-signing-in-{id}"))))
                        .child("Complete sign-in in your browser…"),
                )
                .child(Button::new(SharedString::from(format!("agent-cancel-sign-in-{id}"))).ghost().xs().label("Cancel").on_click(cx.listener(move |this, _, _, cx| {
                    this.agent_readiness_call("desktop:cancel-agent-sign-in", json!(id), cx)
                })))
                .into_any_element(),
            ReadinessNotice::Fixes { can_login, key_env_names, checking } => {
                let mut row = row;
                if can_login {
                    let id = id.clone();
                    row = row.child(Button::new(SharedString::from(format!("agent-sign-in-{id}"))).outline().xs().label("Sign in").disabled(checking).on_click(
                        cx.listener(move |this, _, _, cx| this.agent_readiness_call("desktop:sign-in-agent", json!(id), cx)),
                    ));
                }
                let several = key_env_names.len() > 1;
                for env in key_env_names {
                    let (id, name, env_for_click) = (id.clone(), agent.name.clone(), env.clone());
                    let mut button = Button::new(SharedString::from(format!("agent-add-key-{id}-{env}"))).outline().xs().label("Add API key").disabled(checking);
                    if several {
                        button = button.tooltip(env.clone());
                    }
                    row = row.child(button.on_click(cx.listener(move |this, _, window, cx| this.open_key_dialog(id.clone(), name.clone(), env_for_click.clone(), window, cx))));
                }
                // The label stays the same while checking so the button keeps its width.
                row.child(Button::new(SharedString::from(format!("agent-check-again-{id}"))).ghost().xs().label("Check again").disabled(checking).on_click(cx.listener(
                    move |this, _, _, cx| this.agent_readiness_call("desktop:check-agent-readiness", json!([id]), cx),
                )))
                .into_any_element()
            }
        }
    }

    /// `AgentApiKeyDialog`, over everything.
    pub(crate) fn render_agent_key_dialog(&mut self, window: &mut Window, cx: &mut Context<Self>) -> Option<AnyElement> {
        if std::mem::take(&mut self.settings.platform.clear_key)
            && let Some(input) = &self.settings.platform.key_input
        {
            input.update(cx, |s, cx| s.set_value("", window, cx));
        }
        let dialog = self.settings.platform.key_dialog.as_ref()?;
        let input = self.settings.platform.key_input.clone()?;
        let t = theme::active(cx);
        let saving = dialog.saving;
        let empty = input.read(cx).value().trim().is_empty();
        let save = Button::new("agent-api-key-save")
            .sm()
            .when(saving, |b| b.icon(icon("loader-circle")).spinning(true))
            .label("Save")
            .disabled(saving || empty)
            .on_click(cx.listener(|this, _, _, cx| this.save_agent_api_key(cx)));
        let body = div()
            .id("agent-api-key-dialog")
            .flex()
            .flex_col()
            .child(
                div()
                    .flex()
                    .flex_row()
                    .items_start()
                    .justify_between()
                    .gap_3()
                    .child(
                        div()
                            .min_w_0()
                            .child(div().t_sm().font_weight(gpui::FontWeight::SEMIBOLD).child(format!("Add {} for {}", dialog.env_name, dialog.agent_name)))
                            .child(div().mt_1().t_xs().text_color(hex(t.muted)).child(format!(
                                "Stored encrypted on this Mac and passed to {} whenever Noop starts it.",
                                dialog.agent_name
                            ))),
                    )
                    .child(Button::new("agent-api-key-close").ghost().icon_xs().icon(icon("close")).icon_size(16.).disabled(saving).on_click(cx.listener(|this, _, window, cx| this.close_key_dialog(window, cx)))),
            )
            .child(div().mt_4().child(Input::new(&input).ts(cx).disabled(saving)))
            .when_some(dialog.error.clone(), |d, error| d.child(div().mt_2().t_xs().text_color(hex(t.danger)).child(error)))
            .child(
                div()
                    .mt_4()
                    .flex()
                    .flex_row()
                    .justify_end()
                    .gap_2()
                    .child(Button::new("agent-api-key-cancel").ghost().sm().label("Cancel").disabled(saving).on_click(cx.listener(|this, _, window, cx| this.close_key_dialog(window, cx))))
                    .child(save),
            );
        Some(
            crate::dialog::modal(440., body)
                .on_close(cx.listener(|this, _, window, cx| this.close_key_dialog(window, cx)))
                .into_any_element(),
        )
    }
}

fn row_text(t: &Tokens, title: String, body: String) -> gpui::Div {
    div()
        .flex()
        .flex_col()
        .gap_1()
        .min_w_0()
        .child(div().t_xs().font_weight(gpui::FontWeight::MEDIUM).child(title))
        .child(div().text_size(zpx(11.)).text_color(hex(t.muted)).child(body))
}

/// TS `Label` (`ui/label.tsx`): `text-xs leading-none font-medium text-ink-secondary`.
fn label(t: &Tokens, text: impl Into<SharedString>) -> gpui::Div {
    div().t_xs().line_height(gpui::relative(1.)).font_weight(gpui::FontWeight::MEDIUM).text_color(hex(t.text_secondary)).child(text.into())
}

/// `SettingRow` with a `Label` and its control.
fn setting_row(t: &Tokens, text: String, control: impl IntoElement) -> AnyElement {
    div().flex().flex_row().items_center().justify_between().gap_5().pt_3p5().child(label(t, text)).child(control).into_any_element()
}

/// A Default models `Select` (`w-56`): the selected item's label, the items as a checked menu.
#[allow(clippy::too_many_arguments)]
fn select(id: String, items: Vec<(String, String)>, current: Option<&str>, disabled: bool, harness: &'static str, effort: bool, cx: &mut Context<NoopApp>) -> AnyElement {
    let selected = current.unwrap_or(model::NATIVE_CONFIG).to_string();
    let label = items.iter().find(|(v, _)| *v == selected).map(|(_, l)| l.clone()).unwrap_or_default();
    let app = cx.entity().downgrade();
    select_trigger(SharedString::from(id), label, false, cx)
        .w(zpx(224.))
        .disabled(disabled)
        .dropdown_menu(move |mut menu, _, _| {
            for (value, label) in &items {
                let (app, value) = (app.clone(), value.clone());
                menu = menu.item(crate::controls::menu_item(label.clone()).checked(value == selected).on_click(move |_, _, cx| {
                    let value = value.clone();
                    let _ = app.update(cx, |this, cx| this.set_default_model(harness, effort, value, cx));
                }));
            }
            menu
        })
        .into_any_element()
}
