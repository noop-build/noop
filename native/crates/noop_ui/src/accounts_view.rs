//! Settings' "Agent accounts" (`DesktopSettings.tsx` `AgentAccountsPanel`, `CodexAccessPanel`,
//! `ClaudeAccessPanel`, `CopilotAccessPanel`, `OpenCodeAccessPanel`, `DeviceLoginPanel` and the
//! usage rings). Every call goes to Electron main through the desktop bridge
//! (`Host::desktop_invoke`, the same IPC channels the renderer invokes); statuses arrive as the
//! same main → renderer events. Shown when `Capabilities::desktop_accounts` is on.
//! Keys, tokens and codes typed here go only into the call's arguments: never logged.

use crate::theme::TextSize as _;
use crate::theme::zpx;
use std::collections::{HashMap, HashSet};

use gpui::{
    AnyElement, App, AppContext as _, Bounds, Context, Entity, InteractiveElement as _, IntoElement, ParentElement as _, PathBuilder,
    Render, SharedString, StatefulInteractiveElement as _, Styled as _, Subscription, Window, canvas, div,
    point, prelude::FluentBuilder as _, px,
};
use gpui_component::{
    input::{Input, InputEvent, InputState},
    menu::DropdownMenu as _,
};
use serde_json::{Value, json};

use crate::{
    NoopApp,
    accounts_model::{self as model, AccountStatuses, BadgeVariant, StatusView, Tone},
    assets::icon,
    controls::{Button, TsInput as _, select_trigger},
    settings_view::error_text,
    theme::{self, Tokens, hex, hexa},
};

/// The form fields (`useState` strings in TS), made on first render.
struct Inputs {
    codex_key: Entity<InputState>,
    claude_label: Entity<InputState>,
    claude_key: Entity<InputState>,
    claude_code: Entity<InputState>,
    copilot_label: Entity<InputState>,
    copilot_token: Entity<InputState>,
    byok_label: Entity<InputState>,
    byok_base_url: Entity<InputState>,
    byok_model: Entity<InputState>,
    byok_key: Entity<InputState>,
    _subs: Vec<Subscription>,
}

#[derive(Default)]
pub struct AccountsUi {
    pub statuses: AccountStatuses,
    /// `getUsage()` of the local Claude CLI account.
    pub claude_usage: Option<model::ClaudeUsage>,
    /// The TS effect's dependencies (`local?.email`, `local?.authHint`), last fetched for.
    usage_key: Option<(Option<String>, Option<String>)>,
    /// Each panel's `operation` and `error`, by agent id.
    pub operation: HashMap<&'static str, &'static str>,
    pub error: HashMap<&'static str, String>,
    pub add_open: HashSet<&'static str>,
    pub byok_open: bool,
    /// `providerType` (`COPILOT_PROVIDERS` value); empty means "openai".
    pub provider_type: &'static str,
    /// `DeviceLoginPanel` `copied`.
    pub copied: Option<&'static str>,
    inputs: Option<Inputs>,
    /// Fields to empty after a successful call (`setApiKey('')`), applied at the next render.
    clear: Vec<Entity<InputState>>,
}

const STATUS_CHANNELS: [&str; 5] = [
    "desktop:discover-local-agents",
    "desktop:get-codex-auth-status",
    "desktop:get-claude-auth-status",
    "desktop:get-copilot-auth-status",
    "desktop:get-opencode-access-status",
];

/// The event each status call's answer stands for.
fn status_event(channel: &str) -> &'static str {
    match channel {
        "desktop:discover-local-agents" => "desktop:local-agents-changed",
        "desktop:get-codex-auth-status" => "desktop:codex-auth-status-changed",
        "desktop:get-claude-auth-status" => "desktop:claude-auth-status-changed",
        "desktop:get-copilot-auth-status" => "desktop:copilot-auth-status-changed",
        _ => "desktop:opencode-access-status-changed",
    }
}

/// Whether a panel's `run` ends with `workspace.reconnect()`: Codex after a key or account
/// change, Claude after every call, Copilot after every call but "Make default".
fn reconnects(agent: &str, name: &str) -> bool {
    match agent {
        "codex" => matches!(name, "save-key" | "remove-account" | "clear-key"),
        "claude" => true,
        "copilot" => name != "set-default",
        _ => false,
    }
}

fn value_of(input: &Entity<InputState>, cx: &App) -> String {
    input.read(cx).value().to_string()
}

impl NoopApp {
    /// Loads the statuses (as `useDesktopPlatformState` does at start) and follows main's events.
    pub(crate) fn load_agent_accounts(&mut self, cx: &mut Context<Self>) {
        if !self.caps().desktop_accounts {
            return;
        }
        self.ensure_desktop_events(cx);
        for channel in STATUS_CHANNELS {
            let host = self.host.clone();
            let task = cx.spawn(async move |this, cx| {
                let result = host.desktop_invoke(channel, Vec::new()).await;
                let _ = this.update(cx, |this, cx| {
                    if let Ok(status) = result {
                        this.apply_account_status(status_event(channel), status, cx);
                        this.right_ui.tree_dirty = true;
                        this.refresh_claude_usage(false, cx);
                        cx.notify();
                    }
                });
            });
            self._tasks.push(task);
        }
    }

    /// Takes one account status from main, and reconnects as `DesktopApp`'s effects do: when a
    /// Codex sign-in ends (waiting/verifying to idle/error), and when OpenCode access connects or
    /// drops while OpenCode is the driver. True when the status was an account status.
    pub(crate) fn apply_account_status(&mut self, channel: &str, payload: Value, cx: &mut Context<Self>) -> bool {
        let statuses = &self.settings.accounts.statuses;
        let codex_login = |s: &AccountStatuses| s.codex.as_ref().map_or("idle".to_string(), |c| c.login.state.clone());
        let opencode = |s: &AccountStatuses| s.opencode.as_ref().map_or("required".to_string(), |o| o.state.clone());
        let (codex_before, opencode_before) = (codex_login(statuses), opencode(statuses));
        if !self.settings.accounts.statuses.apply_event(channel, payload) {
            return false;
        }
        let statuses = &self.settings.accounts.statuses;
        let (codex_now, opencode_now) = (codex_login(statuses), opencode(statuses));
        let codex_ended = matches!(codex_now.as_str(), "idle" | "error") && matches!(codex_before.as_str(), "waiting" | "verifying");
        let opencode_changed = (opencode_before == "waiting" && opencode_now == "connected") || (opencode_before == "connected" && opencode_now != "connected");
        if codex_ended || (opencode_changed && self.settings.platform.statuses.driver.driver_id == "opencode") {
            self.reconnect_workspace(cx);
        }
        true
    }

    /// `ClaudeAccessPanel`'s usage effect: refetch when the local account's email or auth hint
    /// changes, or on "Refresh usage" (`force`).
    pub(crate) fn refresh_claude_usage(&mut self, force: bool, cx: &mut Context<Self>) {
        let ui = &mut self.settings.accounts;
        let local = ui.statuses.claude.as_ref().and_then(|s| s.local().cloned());
        let key = Some((local.as_ref().and_then(|a| a.email.clone()), local.as_ref().and_then(|a| a.auth_hint.clone())));
        if !force && ui.usage_key == key {
            return;
        }
        ui.usage_key = key;
        ui.claude_usage = None;
        let Some(local) = local.filter(|a| a.email.is_some() && a.auth_hint.is_none()) else { return };
        let _ = local;
        let host = self.host.clone();
        let task = cx.spawn(async move |this, cx| {
            let result = host.desktop_invoke("desktop:get-claude-usage", Vec::new()).await;
            let _ = this.update(cx, |this, cx| {
                match result.ok().and_then(|v| serde_json::from_value::<model::ClaudeUsage>(v).ok()) {
                    Some(usage) => this.settings.accounts.claude_usage = Some(usage),
                    None => {
                        this.settings.accounts.error.insert("claude", "Could not read local Claude usage.".into());
                    }
                }
                cx.notify();
            });
        });
        self._tasks.push(task);
    }

    /// A panel's `run(name, action)`: one operation at a time, the error shown under the panel.
    /// `clear` empties those fields when the call succeeds.
    fn run_account(
        &mut self,
        agent: &'static str,
        name: &'static str,
        channel: &'static str,
        args: Vec<Value>,
        fallback: &'static str,
        clear: Vec<Entity<InputState>>,
        cx: &mut Context<Self>,
    ) {
        let ui = &mut self.settings.accounts;
        ui.operation.insert(agent, name);
        ui.error.remove(agent);
        let host = self.host.clone();
        cx.notify();
        let task = cx.spawn(async move |this, cx| {
            let result = host.desktop_invoke(channel, args).await;
            let _ = this.update(cx, |this, cx| {
                let ui = &mut this.settings.accounts;
                ui.operation.remove(agent);
                match result {
                    Ok(_) => {
                        ui.clear.extend(clear);
                        // Codex's `run` empties the key field after every successful call.
                        if agent == "codex"
                            && let Some(inputs) = &ui.inputs
                        {
                            ui.clear.push(inputs.codex_key.clone());
                        }
                        if reconnects(agent, name) {
                            this.reconnect_workspace(cx);
                        }
                    }
                    Err(error) => {
                        ui.error.insert(agent, error_text(&error, fallback));
                    }
                }
                cx.notify();
            });
        });
        self._tasks.push(task);
    }

    /// `workspace.reconnect()`: the chat list and the open chat are read again.
    pub(crate) fn reconnect_workspace(&mut self, cx: &mut Context<Self>) {
        self.load_sidebar(cx);
        self.rehydrate(cx);
    }

    /// The Codex key form's submit (the button, or Enter in the field).
    fn save_codex_key(&mut self, cx: &mut Context<Self>) {
        let ui = &self.settings.accounts;
        let Some(field) = ui.inputs.as_ref().map(|i| i.codex_key.clone()) else { return };
        let api_key = value_of(&field, cx);
        if ui.operation.contains_key("codex") || api_key.is_empty() {
            return;
        }
        self.run_account("codex", "save-key", "desktop:save-codex-api-key", vec![json!({ "provider": "openai", "apiKey": api_key })], "Codex access update failed.", Vec::new(), cx);
    }

    fn ensure_account_inputs(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.settings.accounts.inputs.is_some() {
            return;
        }
        let mut subs = Vec::new();
        let mut field = |placeholder: &str, masked: bool, window: &mut Window, cx: &mut Context<Self>| {
            let placeholder = placeholder.to_string();
            let state = cx.new(|cx| InputState::new(window, cx).placeholder(placeholder).masked(masked));
            // Buttons enable on the field's text (`disabled={!apiKey.trim()}`).
            subs.push(cx.subscribe(&state, |_, _, event: &InputEvent, cx| {
                if matches!(event, InputEvent::Change) {
                    cx.notify();
                }
            }));
            state
        };
        let codex_key = field("sk-…", true, window, cx);
        // The key row is a `<form>`: Enter submits.
        let submit = cx.subscribe(&codex_key, |this: &mut Self, _, event: &InputEvent, cx| {
            if matches!(event, InputEvent::PressEnter { .. }) {
                this.save_codex_key(cx);
            }
        });
        let inputs = Inputs {
            codex_key,
            claude_label: field("Work", false, window, cx),
            claude_key: field("sk-ant-...", true, window, cx),
            claude_code: field("Paste the code here", false, window, cx),
            copilot_label: field("Work", false, window, cx),
            copilot_token: field("github_pat_...", true, window, cx),
            byok_label: field("Local Ollama", false, window, cx),
            byok_base_url: field("https://api.example.com/v1", false, window, cx),
            byok_model: field("gpt-5.4", false, window, cx),
            byok_key: field("", true, window, cx),
            _subs: Vec::new(),
        };
        subs.push(submit);
        self.settings.accounts.inputs = Some(Inputs { _subs: subs, ..inputs });
    }

    fn device_copy(&mut self, kind: &'static str, value: String, cx: &mut Context<Self>) {
        crate::write_clipboard(value, cx);
        self.settings.accounts.copied = Some(kind);
        cx.notify();
        let task = cx.spawn(async move |this, cx| {
            cx.background_executor().timer(std::time::Duration::from_millis(1600)).await;
            let _ = this.update(cx, |this, cx| {
                this.settings.accounts.copied = None;
                cx.notify();
            });
        });
        self._tasks.push(task);
    }

    /// The "Agent accounts" section body (under `SettingsSection`'s header).
    pub(crate) fn render_agent_accounts(&mut self, window: &mut Window, cx: &mut Context<Self>) -> Vec<AnyElement> {
        self.ensure_account_inputs(window, cx);
        for input in std::mem::take(&mut self.settings.accounts.clear) {
            input.update(cx, |s, cx| s.set_value("", window, cx));
        }
        let t = theme::active(cx);
        // TS shows Settings only after every status has loaded (`platform.ready`).
        if self.settings.accounts.statuses.local_agents.is_none() {
            return Vec::new();
        }
        let shown = self.settings.accounts.statuses.shown();
        let mut out = Vec::new();
        if shown.is_empty() {
            out.push(
                div()
                    .pt_3p5()
                    .t_xs()
                    .text_color(hex(t.muted))
                    .child("Turn on Codex, Claude Code, Copilot, or OpenCode above to manage their accounts.")
                    .into_any_element(),
            );
        }
        let n = shown.len();
        for (ix, id) in shown.into_iter().enumerate() {
            let group = match id {
                "codex" => self.render_codex_accounts(&t, window, cx),
                "claude" => self.render_claude_accounts(&t, cx),
                "copilot" => self.render_copilot_accounts(&t, cx),
                _ => self.render_opencode_access(&t, cx),
            };
            out.push(group.when(ix + 1 < n, |d| d.border_b_1().border_color(hex(t.line_soft))).into_any_element());
        }
        out
    }

    fn render_codex_accounts(&mut self, t: &Tokens, window: &Window, cx: &mut Context<Self>) -> gpui::Stateful<gpui::Div> {
        let ui = &self.settings.accounts;
        let status = ui.statuses.codex.clone().unwrap_or_default();
        let inputs = ui.inputs.as_ref().unwrap();
        let busy = ui.operation.contains_key("codex");
        let login_active = status.login_active();
        let add_open = ui.add_open.contains("codex");
        let mut group = group_frame(t, "accounts-codex", "bot", "Codex", Some("Each profile keeps its own login."), Some(("codex", add_open, "Add account")), cx);
        if status.requires_credential {
            group = group.child(
                div().py_2().text_size(zpx(11.)).text_color(hex(t.amber)).child("Add a ChatGPT account or an OpenAI API key before starting a Codex turn."),
            );
        }
        let mut rows = rows_frame(t);
        for (ix, account) in status.accounts.iter().enumerate() {
            let mut actions: Vec<Action> = Vec::new();
            let r = account.account_ref.clone();
            if !account.is_default {
                actions.push(Action::new("Make default", "codex", "set-default", "desktop:set-default-codex-account", vec![json!(r)], "Codex access update failed."));
            }
            if account.kind == "chatgpt" {
                actions.push(Action::new(if account.is_local { "Check again" } else { "Reconnect" }, "codex", "reauth", "desktop:reauth-codex-account", vec![json!(r)], "Codex access update failed."));
                if !account.is_local {
                    actions.push(Action::new("Remove", "codex", "remove-account", "desktop:remove-codex-account", vec![json!(r)], "Codex access update failed.").danger());
                }
            }
            if account.kind == "byok" {
                actions.push(Action::new("Remove key", "codex", "clear-key", "desktop:clear-codex-api-key", Vec::new(), "Codex access update failed.").danger());
            }
            let icon_name = if account.kind == "byok" { "key-round" } else if account.is_local { "terminal" } else { "user-round" };
            let label = account.email.clone().unwrap_or_else(|| if account.is_local { "Your Codex login".into() } else { account.account_ref.clone() });
            let (tier, badge_label) = model::codex_account_badge(account);
            let usage = model::codex_ring(account).map(|(used, reached)| {
                usage_ring(t, SharedString::from(format!("codex-ring-{}", account.account_ref)), used, reached, Card::Codex(account.clone()))
            });
            // `Not signed in. Run <code className="rounded bg-muted px-1 py-0.5">codex login</code> in a terminal, …`.
            let note = (account.is_local && account.status == "reauth_required").then(|| {
                let base = window.text_style().font();
                let mono = gpui::Font { family: crate::MONO_FONT.into(), ..base.clone() };
                let amber = hex(t.amber);
                let run = |text: &str, font: &gpui::Font, bg: Option<gpui::Hsla>| gpui::TextRun { len: text.len(), font: font.clone(), color: amber, background_color: bg, underline: None, strikethrough: None };
                let (a, code, b) = ("Not signed in. Run ", "\u{2009}codex login\u{2009}", " in a terminal, then choose Check again.");
                let runs = vec![run(a, &base, None), run(code, &mono, Some(hex(t.bg_panel))), run(b, &base, None)];
                div().text_size(zpx(11.)).child(gpui::StyledText::new(format!("{a}{code}{b}")).with_runs(runs)).into_any_element()
            });
            let top_model = model::top_codex_model_name(&account.models);
            let expires = (account.kind == "chatgpt").then(|| account.access_token_expires_at.as_deref().and_then(noop_client::host::parse_iso_ms)).flatten();
            let secondary_title = [
                Some(model::codex_profile_kind_label(&account.kind).to_string()),
                top_model.map(|m| format!("Top model {m}")),
                expires.map(|ms| format!("Token expires {}", local_text(ms))),
            ]
            .into_iter()
            .flatten()
            .collect::<Vec<_>>()
            .join(" · ");
            rows = rows.child(account_row(
                t,
                Row {
                    id: format!("codex-{}", account.account_ref),
                    separated: ix > 0,
                    icon: icon_name,
                    label,
                    secondary: Some(model::codex_profile_kind_label(&account.kind).to_string()),
                    secondary_title: Some(secondary_title),
                    is_default: account.is_default,
                    status: model::account_status_view(&account.status, "Not checked"),
                    usage,
                    plan: Some(codex_plan_badge(t, SharedString::from(format!("codex-plan-{}", account.account_ref)), badge_label, model::plan_tier_variant(tier), tier == "unknown", cx)),
                    trailing: None,
                    actions,
                    disabled: busy || login_active,
                    note,
                },
                cx,
            ));
        }
        group = group.child(rows);
        if add_open {
            let mut form = form_frame(t).child(
                div()
                    .flex()
                    .flex_row()
                    .flex_wrap()
                    .items_center()
                    .justify_between()
                    .gap_3()
                    .child(muted_line(t, "Sign in with another ChatGPT account. Your existing Codex login is not changed."))
                    .child(if login_active {
                        self.call_button("codex-cancel-login", "Cancel", true, busy, "codex", "cancel-login", "desktop:cancel-codex-device-login", Vec::new(), "Codex access update failed.", Vec::new(), cx)
                    } else {
                        self.call_button("codex-start-login", "Sign in with ChatGPT", false, busy, "codex", "start-login", "desktop:start-codex-device-login", Vec::new(), "Codex access update failed.", Vec::new(), cx)
                    }),
            );
            if !status.accounts.iter().any(|a| a.kind == "byok") {
                let key = value_of(&inputs.codex_key, cx);
                form = form.child(
                    div()
                        .flex()
                        .flex_row()
                        .flex_wrap()
                        .items_center()
                        .justify_between()
                        .gap_3()
                        .pt_3()
                        .border_t_1()
                        .border_color(hex(t.line_soft))
                        .child(muted_line(t, "Or add an OpenAI API key as a separate profile."))
                        .child(
                            div()
                                .flex()
                                .flex_row()
                                .items_center()
                                .gap_2()
                                .child(div().w(zpx(224.)).child(Input::new(&inputs.codex_key).ts(cx).disabled(busy)))
                                .child(Button::new("codex-save-key").sm().label("Save key").disabled(busy || key.is_empty()).on_click(cx.listener(|this, _, _, cx| this.save_codex_key(cx)))),
                        ),
                );
            }
            group = group.child(form);
        }
        if login_active {
            group = group.child(self.render_device_login(t, &status.login.user_code, &status.login.verification_url, window, cx));
        }
        if status.login.state == "error" {
            group = group.child(alert(status.login.message.clone(), cx));
        }
        if let Some(error) = self.settings.accounts.error.get("codex") {
            group = group.child(alert(error.clone(), cx));
        }
        group
    }

    fn render_device_login(&mut self, t: &Tokens, user_code: &str, url: &str, window: &Window, cx: &mut Context<Self>) -> AnyElement {
        let copied = self.settings.accounts.copied;
        let (code, link) = (user_code.to_string(), url.to_string());
        div()
            .id("codex-device-login")
            .mt_3()
            .flex()
            .flex_col()
            .gap_3()
            .p(zpx(14.))
            .rounded(zpx(theme::RADIUS_LG))
            .border_1()
            .border_color(hex(t.line))
            .bg(hex(t.bg_panel))
            .child(
                div()
                    .flex()
                    .flex_col()
                    .gap_1p5()
                    .child(muted_line(t, "Enter this code for Codex"))
                    .child(
                        div()
                            .flex()
                            .flex_row()
                            .items_center()
                            .gap_2()
                            .child(
                                div()
                                    .px_2p5()
                                    .py_1()
                                    .rounded(zpx(theme::RADIUS_XS))
                                    .border_1()
                                    .border_color(hex(t.line))
                                    .bg(hex(t.bg_raised))
                                    .font_family(crate::MONO_FONT)
                                    .t_sm()
                                    .font_weight(gpui::FontWeight::SEMIBOLD)
                                    .child(user_code.to_string()),
                            )
                            .child(
                                Button::new("codex-copy-code")
                                    .outline()
                                    .sm()
                                    .label(if copied == Some("code") { "Copied" } else { "Copy code" })
                                    .child(icon("copy").size(zpx(13.)))
                                    .on_click(cx.listener(move |this, _, _, cx| this.device_copy("code", code.clone(), cx))),
                            ),
                    ),
            )
            .child(
                div()
                    .flex()
                    .flex_col()
                    .gap_1p5()
                    .min_w_0()
                    .child(muted_line(t, "Open this link in the ChatGPT browser profile you want"))
                    .child({
                        let title = SharedString::from(url.to_string());
                        div()
                            .id("codex-device-login-url")
                            .font_family(crate::MONO_FONT)
                            .t_xs()
                            .text_color(hex(t.text_secondary))
                            .overflow_hidden()
                            .whitespace_nowrap()
                            .text_ellipsis()
                            .child(url.to_string())
                            .tooltip(move |window, cx| gpui_component::tooltip::Tooltip::new(title.clone()).build(window, cx))
                    })
                    .child(
                        div()
                            .flex()
                            .flex_row()
                            .items_start()
                            .gap_1p5()
                            .text_size(zpx(11.))
                            .text_color(hex(t.muted))
                            .child(div().mt(px(1.)).flex_none().child(icon("info").size(zpx(12.))))
                            .child({
                                let (a, b, c) = ("Turn on ", "Enable device code sign-in for Codex", " in ChatGPT Settings → Security first, or sign-in stops with an error.");
                                let strong = gpui::HighlightStyle { color: Some(hex(t.text)), ..Default::default() };
                                let _ = window;
                                div().min_w_0().child(gpui::StyledText::new(format!("{a}{b}{c}")).with_highlights([(a.len()..a.len() + b.len(), strong)]))
                            }),
                    )
                    .child(
                        div()
                            .flex()
                            .flex_row()
                            .justify_end()
                            .gap_2()
                            .child(
                                Button::new("codex-copy-link")
                                    .outline()
                                    .sm()
                                    .label(if copied == Some("link") { "Copied" } else { "Copy link" })
                                    .child(icon("copy").size(zpx(13.)))
                                    .on_click(cx.listener(move |this, _, _, cx| this.device_copy("link", link.clone(), cx))),
                            )
                            .child(
                                // `popupDeviceLoginBrowsers()`: main pops its own browser menu; no error is shown.
                                Button::new("codex-open-in").outline().sm().label("Open in").child(icon("chevron-down").size(zpx(13.))).on_click(cx.listener(|this, _, _, cx| {
                                    let host = this.host.clone();
                                    let task = cx.spawn(async move |_, _| {
                                        let _ = host.desktop_invoke("desktop:popup-codex-device-login-browsers", Vec::new()).await;
                                    });
                                    this._tasks.push(task);
                                })),
                            ),
                    ),
            )
            .into_any_element()
    }

    fn render_claude_accounts(&mut self, t: &Tokens, cx: &mut Context<Self>) -> gpui::Stateful<gpui::Div> {
        let hint = Some("Uses your local Claude Code login by default.");
        let ui = &self.settings.accounts;
        let status = ui.statuses.claude.clone().unwrap_or_else(|| model::ClaudeStatus { login: model::Login { state: "idle".into(), ..Default::default() }, ..Default::default() });
        let inputs = ui.inputs.as_ref().unwrap();
        let operation = ui.operation.contains_key("claude");
        let login = &status.login;
        let busy = operation || login.state == "verifying";
        let add_open = ui.add_open.contains("claude");
        let usage = ui.claude_usage.clone();
        let mut group = group_frame(t, "accounts-claude", "sparkles", "Claude Code", hint, Some(("claude", add_open, "Add account")), cx);
        if status.accounts.is_empty() && login.state == "idle" {
            group = group.child(div().py_2().text_size(zpx(11.)).text_color(hex(t.muted)).child("Install the Claude Code CLI and run `claude auth login`."));
        }
        let mut rows = rows_frame(t);
        for (ix, account) in status.accounts.iter().enumerate() {
            let r = account.account_ref.clone();
            let local = account.kind == "localCli";
            let mut actions = Vec::new();
            if local && account.email.is_some() && account.auth_hint.is_none() {
                actions.push(Action::refresh_usage());
            }
            if !account.is_default {
                actions.push(Action::new("Make default", "claude", "set-default", "desktop:set-default-claude-account", vec![json!(r)], "Claude access update failed."));
            }
            if !account.is_local {
                actions.push(Action::new("Remove", "claude", "remove", "desktop:remove-claude-account", vec![json!(r)], "Claude access update failed.").danger());
            }
            let plan_tier = usage.as_ref().and_then(|u| u.plan_tier.clone()).filter(|_| local);
            let ring = usage.as_ref().filter(|_| local).map(|u| {
                let used = u.used();
                usage_ring(t, SharedString::from(format!("claude-ring-{r}")), used.unwrap_or(0.), used.is_some_and(|u| u >= 100.), Card::Claude(u.clone()))
            });
            let note = account.models_error.clone().map(|error| {
                let error = SharedString::from(error);
                div()
                    .id(SharedString::from(format!("claude-models-error-{r}")))
                    .tooltip(move |window, cx| gpui_component::tooltip::Tooltip::new(error.clone()).build(window, cx))
                    .text_size(zpx(11.))
                    .text_color(hex(t.muted))
                    .overflow_hidden()
                    .whitespace_nowrap()
                    .text_ellipsis()
                    .child("Couldn't load models from the Claude Code CLI.")
                    .into_any_element()
            });
            rows = rows.child(account_row(
                t,
                Row {
                    id: format!("claude-{r}"),
                    separated: ix > 0,
                    secondary_title: None,
                    icon: if local { "terminal" } else if account.kind == "oauth" { "user-round" } else { "key-round" },
                    label: account.label.clone().or_else(|| account.email.clone()).unwrap_or_else(|| r.clone()),
                    secondary: Some(model::claude_secondary(account, plan_tier.is_some())),
                    is_default: account.is_default,
                    status: model::account_status_view(&account.status, "Not checked"),
                    usage: ring,
                    plan: plan_tier.map(|tier| crate::controls::badge(crate::controls::BadgeVariant::Outline, model::plan_tier_badge(&tier), cx).max_w_full().overflow_hidden().text_ellipsis().into_any_element()),
                    trailing: None,
                    actions,
                    disabled: operation,
                    note,
                },
                cx,
            ));
        }
        group = group.child(rows);
        if add_open {
            let (label_field, key_field) = (inputs.claude_label.clone(), inputs.claude_key.clone());
            let key_empty = value_of(&key_field, cx).trim().is_empty();
            group = group.child(
                form_frame(t)
                    .child(
                        div()
                            .flex()
                            .flex_row()
                            .flex_wrap()
                            .items_center()
                            .justify_between()
                            .gap_3()
                            .child(muted_line(t, "Sign in to another Claude subscription."))
                            .child(self.call_button(
                                "claude-start-oauth",
                                "Sign in with Claude",
                                false,
                                operation || login.state != "idle",
                                "claude",
                                "start-oauth",
                                "desktop:start-claude-oauth-login",
                                Vec::new(),
                                "Claude access update failed.",
                                Vec::new(),
                                cx,
                            )),
                    )
                    .child(
                        div()
                            .flex()
                            .flex_row()
                            .items_end()
                            .gap_3()
                            .pt_3()
                            .border_t_1()
                            .border_color(hex(t.line_soft))
                            .child(labeled(t, "Label (optional)", Input::new(&inputs.claude_label).ts(cx).disabled(operation)).w(zpx(140.)))
                            .child(labeled(t, "Anthropic API key", Input::new(&inputs.claude_key).ts(cx).disabled(operation)).flex_1())
                            .child(
                                Button::new("claude-add-key").label("Add key").disabled(operation || key_empty).on_click(cx.listener(move |this, _, _, cx| {
                                    let (key, label) = (value_of(&key_field, cx).trim().to_string(), value_of(&label_field, cx).trim().to_string());
                                    let mut input = json!({ "apiKey": key });
                                    if !label.is_empty() {
                                        input["label"] = json!(label);
                                    }
                                    let clear = vec![key_field.clone(), label_field.clone()];
                                    this.run_account("claude", "add", "desktop:add-claude-account", vec![input], "Claude access update failed.", clear, cx);
                                })),
                            ),
                    ),
            );
        }
        if login.state != "idle" {
            let code_field = inputs.claude_code.clone();
            let code_empty = value_of(&code_field, cx).trim().is_empty();
            group = group.child(
                div()
                    .mt_2()
                    .flex()
                    .flex_col()
                    .gap_3()
                    .p_3()
                    .rounded(zpx(theme::RADIUS_LG))
                    .border_1()
                    .border_color(hex(t.line))
                    .bg(hex(t.bg_panel))
                    .child(div().text_size(zpx(11.)).text_color(hex(t.text_secondary)).child("Finish signing in in your browser, then paste the code it shows."))
                    .child(labeled(t, "Authorization code", Input::new(&inputs.claude_code).ts(cx).disabled(busy)))
                    .child(
                        div()
                            .flex()
                            .flex_row()
                            .justify_end()
                            .gap_2()
                            .child(self.call_button("claude-reopen-oauth", "Open link again", true, operation, "claude", "reopen-oauth", "desktop:open-claude-oauth-login", Vec::new(), "Claude access update failed.", Vec::new(), cx))
                            .child(self.call_button("claude-cancel-oauth", "Cancel", true, operation, "claude", "cancel-oauth", "desktop:cancel-claude-oauth-login", Vec::new(), "Claude access update failed.", Vec::new(), cx))
                            .child(
                                Button::new("claude-submit-code")
                                    .sm()
                                    .label(if login.state == "verifying" { "Verifying…" } else { "Confirm" })
                                    .disabled(busy || code_empty)
                                    .on_click(cx.listener(move |this, _, _, cx| {
                                        let code = value_of(&code_field, cx).trim().to_string();
                                        this.run_account("claude", "submit-oauth-code", "desktop:submit-claude-oauth-code", vec![json!(code)], "Claude access update failed.", vec![code_field.clone()], cx);
                                    })),
                            ),
                    ),
            );
        }
        if login.state == "error" {
            group = group.child(alert(login.message.clone(), cx));
        }
        if let Some(error) = self.settings.accounts.error.get("claude") {
            group = group.child(alert(error.clone(), cx));
        }
        group
    }

    fn render_copilot_accounts(&mut self, t: &Tokens, cx: &mut Context<Self>) -> gpui::Stateful<gpui::Div> {
        let hint = Some("Billed to your own Copilot plan or provider.");
        let ui = &self.settings.accounts;
        let status = ui.statuses.copilot.clone().unwrap_or_default();
        let inputs = ui.inputs.as_ref().unwrap();
        let busy = ui.operation.contains_key("copilot");
        let add_open = ui.add_open.contains("copilot");
        let mut group = group_frame(t, "accounts-copilot", "github", "GitHub Copilot CLI", hint, Some(("copilot", add_open, "Add account")), cx);
        let mut rows = rows_frame(t);
        for (ix, account) in status.accounts.iter().enumerate() {
            let r = account.account_ref.clone();
            let mut actions = Vec::new();
            if !account.is_default {
                actions.push(Action::new("Make default", "copilot", "set-default", "desktop:set-default-copilot-account", vec![json!(r)], "Copilot access update failed."));
            }
            if !account.is_local {
                actions.push(Action::new("Remove", "copilot", "remove", "desktop:remove-copilot-account", vec![json!(r)], "Copilot access update failed.").danger());
            }
            let mut view = model::account_status_view(&account.status, account.status_detail.as_deref().unwrap_or("Not checked"));
            view.title = if account.kind == "localCli" { account.detail.clone() } else { None };
            let ring = (account.kind == "token" && account.status == "connected")
                .then(|| account.quota.as_ref().and_then(model::copilot_ring).map(|(used, ..)| (used, account.quota.clone().unwrap_or_default())))
                .flatten()
                .map(|(used, quota)| usage_ring(t, SharedString::from(format!("copilot-ring-{r}")), used, false, Card::Copilot(quota)));
            rows = rows.child(account_row(
                t,
                Row {
                    id: format!("copilot-{r}"),
                    separated: ix > 0,
                    secondary_title: None,
                    icon: match account.kind.as_str() {
                        "localCli" => "terminal",
                        "token" => "github",
                        _ => "server",
                    },
                    label: account.label.clone(),
                    secondary: Some(model::copilot_secondary(account)),
                    is_default: account.is_default,
                    status: view,
                    usage: ring,
                    plan: None,
                    trailing: None,
                    actions,
                    disabled: busy,
                    note: None,
                },
                cx,
            ));
        }
        group = group.child(rows);
        if add_open {
            let (label_field, token_field) = (inputs.copilot_label.clone(), inputs.copilot_token.clone());
            let token_empty = value_of(&token_field, cx).trim().is_empty();
            let byok_open = self.settings.accounts.byok_open;
            let mut form = form_frame(t)
                .child(
                    div()
                        .flex()
                        .flex_row()
                        .items_end()
                        .gap_3()
                        .child(labeled(t, "Label (optional)", Input::new(&inputs.copilot_label).ts(cx).disabled(busy)).w(zpx(140.)))
                        .child(labeled(t, "GitHub token", Input::new(&inputs.copilot_token).ts(cx).disabled(busy)).flex_1())
                        .child(
                            Button::new("copilot-add-token").label("Add token").disabled(busy || token_empty).on_click(cx.listener(move |this, _, _, cx| {
                                let (token, label) = (value_of(&token_field, cx).trim().to_string(), value_of(&label_field, cx).trim().to_string());
                                let mut input = json!({ "token": token });
                                if !label.is_empty() {
                                    input["label"] = json!(label);
                                }
                                let clear = vec![token_field.clone(), label_field.clone()];
                                this.run_account("copilot", "add-token", "desktop:add-copilot-token-account", vec![input], "Copilot access update failed.", clear, cx);
                            })),
                        ),
                )
                .child(muted_line(t, "Fine-grained token with \"Copilot Requests\". Classic ghp_ tokens are not supported."))
                .child(
                    div().pt_3().border_t_1().border_color(hex(t.line_soft)).child(
                        div()
                            .id("copilot-byok-toggle")
                            .flex()
                            .flex_row()
                            .items_center()
                            .gap_1p5()
                            .t_xs()
                            .font_weight(gpui::FontWeight::MEDIUM)
                            .text_color(hex(t.muted))
                            .cursor_pointer()
                            .hover(|s| s.text_color(hex(t.text)))
                            .child(icon(if byok_open { "chevron-up" } else { "chevron-down" }).size(zpx(14.)))
                            .child("Custom provider instead")
                            .on_click(cx.listener(|this, _, _, cx| {
                                this.settings.accounts.byok_open = !this.settings.accounts.byok_open;
                                cx.notify();
                            })),
                    ),
                );
            if byok_open {
                let provider = if self.settings.accounts.provider_type.is_empty() { "openai" } else { self.settings.accounts.provider_type };
                let provider_label = model::COPILOT_PROVIDERS.iter().find(|(v, _)| *v == provider).map_or("", |(_, l)| *l);
                let fields = [inputs.byok_label.clone(), inputs.byok_base_url.clone(), inputs.byok_model.clone(), inputs.byok_key.clone()];
                let can_add = !value_of(&fields[1], cx).trim().is_empty() && !value_of(&fields[2], cx).trim().is_empty();
                let app = cx.entity().downgrade();
                let select = select_trigger("copilot-provider-type", provider_label, false, cx)
                    .disabled(busy)
                    .dropdown_menu(move |mut menu, _, _| {
                        for (value, label) in model::COPILOT_PROVIDERS {
                            let app = app.clone();
                            menu = menu.item(crate::controls::menu_item(label).checked(value == provider).on_click(move |_, _, cx| {
                                let _ = app.update(cx, |this, cx| {
                                    this.settings.accounts.provider_type = value;
                                    cx.notify();
                                });
                            }));
                        }
                        menu
                    });
                let half = || div().flex_1().min_w_0();
                form = form.child(
                    div()
                        .flex()
                        .flex_col()
                        .gap_3()
                        .child(
                            div()
                                .flex()
                                .flex_row()
                                .gap_3()
                                .child(half().child(labeled(t, "Label (optional)", Input::new(&inputs.byok_label).ts(cx).disabled(busy))))
                                .child(half().child(labeled(t, "Provider type", select))),
                        )
                        .child(
                            div()
                                .flex()
                                .flex_row()
                                .gap_3()
                                .child(half().child(labeled(t, "Base URL", Input::new(&inputs.byok_base_url).ts(cx).disabled(busy))))
                                .child(half().child(labeled(t, "Model", Input::new(&inputs.byok_model).ts(cx).disabled(busy)))),
                        )
                        .child(labeled(t, "API key (optional for local providers)", Input::new(&inputs.byok_key).ts(cx).disabled(busy)))
                        .child(
                            div().flex().flex_row().justify_end().child(
                                Button::new("copilot-add-byok").label("Add provider").disabled(busy || !can_add).on_click(cx.listener(move |this, _, _, cx| {
                                    let [label, base_url, model, key] = fields.clone().map(|f| value_of(&f, cx).trim().to_string());
                                    let provider = if this.settings.accounts.provider_type.is_empty() { "openai" } else { this.settings.accounts.provider_type };
                                    let mut input = json!({ "providerType": provider, "baseUrl": base_url, "model": model });
                                    if !key.is_empty() {
                                        input["apiKey"] = json!(key);
                                    }
                                    if !label.is_empty() {
                                        input["label"] = json!(label);
                                    }
                                    this.run_account("copilot", "add-byok", "desktop:add-copilot-byok-account", vec![input], "Copilot access update failed.", fields.to_vec(), cx);
                                })),
                            ),
                        ),
                );
            }
            group = group.child(form);
        }
        if let Some(error) = self.settings.accounts.error.get("copilot") {
            group = group.child(alert(error.clone(), cx));
        }
        group
    }

    fn render_opencode_access(&mut self, t: &Tokens, cx: &mut Context<Self>) -> gpui::Stateful<gpui::Div> {
        let hint = Some("Signs in to GitHub Copilot inside Noop's OpenCode data home.");
        let ui = &self.settings.accounts;
        let status = ui.statuses.opencode.clone().unwrap_or_default();
        let busy = ui.operation.contains_key("opencode");
        let fallback = "OpenCode access update failed.";
        let trailing = match status.state.as_str() {
            "connected" => self.call_button("opencode-disconnect", "Disconnect", true, busy, "opencode", "disconnect", "desktop:disconnect-opencode", Vec::new(), fallback, Vec::new(), cx),
            "waiting" => self.call_button("opencode-cancel", "Cancel", true, busy, "opencode", "cancel", "desktop:cancel-opencode-login", Vec::new(), fallback, Vec::new(), cx),
            _ => self.call_button("opencode-connect", "Connect", false, busy, "opencode", "connect", "desktop:start-opencode-login", Vec::new(), fallback, Vec::new(), cx),
        };
        let mut group = group_frame(t, "accounts-opencode", "bot", "OpenCode", hint, None, cx).child(rows_frame(t).child(account_row(
            t,
            Row {
                id: "opencode-github".into(),
                separated: false,
                icon: "github",
                label: "GitHub Copilot".into(),
                secondary: Some(model::opencode_description(&status)),
                secondary_title: None,
                is_default: false,
                status: model::opencode_status_view(&status),
                usage: None,
                plan: None,
                trailing: Some(trailing),
                actions: Vec::new(),
                disabled: false,
                note: None,
            },
            cx,
        )));
        if status.state == "waiting" {
            group = group.child(
                div()
                    .mt_2()
                    .flex()
                    .flex_row()
                    .flex_wrap()
                    .items_center()
                    .justify_between()
                    .gap_3()
                    .p_3()
                    .rounded(zpx(theme::RADIUS_LG))
                    .border_1()
                    .border_color(hex(t.line))
                    .bg(hex(t.bg_panel))
                    .child(
                        div()
                            .flex()
                            .flex_col()
                            .gap_1()
                            .child(muted_line(t, "Enter this code for GitHub Copilot"))
                            .child(div().font_family(crate::MONO_FONT).t_sm().font_weight(gpui::FontWeight::SEMIBOLD).child(status.user_code.clone())),
                    )
                    .child(
                        Button::new("opencode-open-login")
                            .outline()
                            .sm()
                            .label("Open GitHub")
                            .child(icon("external-link").size(zpx(14.)))
                            .on_click(cx.listener(move |this, _, _, cx| this.run_account("opencode", "open-login", "desktop:open-opencode-login", Vec::new(), fallback, Vec::new(), cx))),
                    ),
            );
        }
        if let Some(error) = self.settings.accounts.error.get("opencode") {
            group = group.child(alert(error.clone(), cx));
        }
        group
    }

    /// A button that runs one call (`onClick={() => void run(name, ...)}`).
    #[allow(clippy::too_many_arguments)]
    fn call_button(
        &self,
        id: &'static str,
        label: &'static str,
        outline: bool,
        disabled: bool,
        agent: &'static str,
        name: &'static str,
        channel: &'static str,
        args: Vec<Value>,
        fallback: &'static str,
        clear: Vec<Entity<InputState>>,
        cx: &mut Context<Self>,
    ) -> AnyElement {
        let button = Button::new(id).sm().label(label).disabled(disabled);
        let button = if outline { button.outline() } else { button };
        button
            .on_click(cx.listener(move |this, _, _, cx| this.run_account(agent, name, channel, args.clone(), fallback, clear.clone(), cx)))
            .into_any_element()
    }
}

/// One row action (`AccountAction`).
#[derive(Clone)]
struct Action {
    label: &'static str,
    danger: bool,
    /// None: "Refresh usage" (no call; refetches the Claude usage).
    call: Option<(&'static str, &'static str, &'static str, Vec<Value>, &'static str)>,
}

impl Action {
    fn new(label: &'static str, agent: &'static str, name: &'static str, channel: &'static str, args: Vec<Value>, fallback: &'static str) -> Self {
        Action { label, danger: false, call: Some((agent, name, channel, args, fallback)) }
    }
    fn refresh_usage() -> Self {
        Action { label: "Refresh usage", danger: false, call: None }
    }
    fn danger(mut self) -> Self {
        self.danger = true;
        self
    }
}

/// `AccountRow`'s props.
struct Row {
    id: String,
    /// `divide-y`: a line above every row but the first.
    separated: bool,
    icon: &'static str,
    label: String,
    secondary: Option<String>,
    /// `secondaryTitle`: the tooltip, else the secondary text itself.
    secondary_title: Option<String>,
    is_default: bool,
    status: StatusView,
    usage: Option<AnyElement>,
    plan: Option<AnyElement>,
    trailing: Option<AnyElement>,
    actions: Vec<Action>,
    disabled: bool,
    note: Option<AnyElement>,
}

/// `AccountRow`: icon · name · usage ring · plan badge · status · menu, on the fixed columns
/// (`grid-cols-[28px_minmax(0,1fr)_28px_80px_128px_28px]`, gap 12px) so groups line up.
fn account_row(t: &Tokens, row: Row, cx: &mut Context<NoopApp>) -> AnyElement {
    let cell = |w: f32| div().w(zpx(w)).flex_none().flex().items_center();
    let label_title = SharedString::from(row.label.clone());
    let mut name = div().flex().flex_row().items_center().gap_2().min_w_0().child(
        div()
            .id(SharedString::from(format!("account-label-{}", row.id)))
            .min_w_0()
            .overflow_hidden()
            .whitespace_nowrap()
            .text_ellipsis()
            .t_xs()
            .font_weight(gpui::FontWeight::MEDIUM)
            .child(row.label.clone())
            .tooltip(move |window, cx| gpui_component::tooltip::Tooltip::new(label_title.clone()).build(window, cx)),
    );
    if row.is_default {
        name = name.child(crate::controls::badge(crate::controls::BadgeVariant::Outline, "Default", cx).px_1p5().py_0().text_size(zpx(10.)));
    }
    let mut text = div().flex_1().min_w_0().flex().flex_col().gap_0p5().child(name);
    if let Some(secondary) = row.secondary.filter(|s| !s.is_empty()) {
        let title = SharedString::from(row.secondary_title.unwrap_or_else(|| secondary.clone()));
        text = text.child(
            div()
                .id(SharedString::from(format!("account-secondary-{}", row.id)))
                .min_w_0()
                .overflow_hidden()
                .whitespace_nowrap()
                .text_ellipsis()
                .text_size(zpx(11.))
                .text_color(hex(t.muted))
                .child(secondary)
                .tooltip(move |window, cx| gpui_component::tooltip::Tooltip::new(title.clone()).build(window, cx)),
        );
    }
    let mut line = div()
        .flex()
        .flex_row()
        .items_center()
        .gap_3()
        .child(
            div()
                .size(zpx(28.))
                .flex_none()
                .flex()
                .items_center()
                .justify_center()
                .rounded(zpx(theme::RADIUS_MD))
                .border_1()
                .border_color(hex(t.line))
                .bg(hex(t.bg_raised))
                .text_color(hex(t.muted))
                .child(icon(row.icon).size(zpx(14.))),
        )
        .child(text);
    line = match row.trailing {
        Some(trailing) => line.child(cell(28. + 12. + 80.).justify_end().child(trailing)),
        None => line.child(cell(28.).justify_center().children(row.usage)).child(cell(80.).children(row.plan)),
    };
    line = line.child(cell(128.).child(status_cell(t, SharedString::from(format!("account-status-{}", row.id)), &row.status)));
    if row.actions.is_empty() {
        line = line.child(cell(28.));
    } else {
        let app = cx.entity().downgrade();
        let actions = row.actions;
        line = line.child(
            cell(28.).justify_end().child(
                Button::new(SharedString::from(format!("account-actions-{}", row.id)))
                    .ghost()
                    .icon_xs()
                    .icon(icon("ellipsis"))
                    .disabled(row.disabled)
                    .dropdown_menu_with_anchor(gpui::Anchor::TopRight, move |mut menu, _, _| {
                        for action in &actions {
                            let (app, action) = (app.clone(), action.clone());
                            let item = crate::controls::menu_row(action.label, action.danger, false);
                            menu = menu.item(item.on_click(move |_, _, cx| {
                                let action = action.clone();
                                let _ = app.update(cx, |this, cx| match action.call {
                                    Some((agent, name, channel, args, fallback)) => this.run_account(agent, name, channel, args, fallback, Vec::new(), cx),
                                    None => {
                                        this.settings.accounts.error.remove("claude");
                                        this.refresh_claude_usage(true, cx);
                                    }
                                });
                            }));
                        }
                        menu
                    }),
            ),
        );
    }
    let mut out = div().id(SharedString::from(format!("account-row-{}", row.id))).py_2().when(row.separated, |d| d.border_t_1().border_color(hex(t.line_soft))).child(line);
    if let Some(note) = row.note {
        out = out.child(div().mt_1().pl(zpx(40.)).child(note));
    }
    out.into_any_element()
}

/// `AccountStatus`: the tone dot and the text.
fn status_cell(t: &Tokens, id: SharedString, view: &StatusView) -> AnyElement {
    let dot = match view.tone {
        Tone::Success => hex(t.mint),
        Tone::Warning => hex(t.amber),
        Tone::Danger => hex(t.danger),
        Tone::Muted => hex(t.muted).opacity(0.5),
    };
    let title: SharedString = view.title.clone().unwrap_or_else(|| view.text.clone()).into();
    div()
        .id(id)
        .tooltip(move |window, cx| gpui_component::tooltip::Tooltip::new(title.clone()).build(window, cx))
        .flex()
        .flex_row()
        .items_center()
        .gap_1p5()
        .min_w_0()
        .text_size(zpx(11.))
        .text_color(hex(t.muted))
        .child(div().size(zpx(6.)).flex_none().rounded_full().bg(dot))
        .child(div().min_w_0().overflow_hidden().whitespace_nowrap().text_ellipsis().child(view.text.clone()))
        .into_any_element()
}

/// `CodexPlanBadge`: `Badge` (`success`, `warning`, `coral` or `outline`) with `max-w-full truncate
/// px-2.5 py-0.5 font-semibold`, `border-dashed opacity-80` for an unknown plan, `title={label}`.
fn codex_plan_badge(t: &Tokens, id: SharedString, label: &'static str, variant: BadgeVariant, dashed: bool, cx: &App) -> AnyElement {
    let dark = cx.try_global::<theme::ActiveTheme>().is_some_and(|a| a.0.is_dark());
    // `--mint-soft` / `--mint-border` and the amber pair: the colour at 10% / 40% (12% / 45% dark).
    let (soft, edge) = if dark { (0.12, 0.45) } else { (0.1, 0.4) };
    let (fg, bg, border) = match variant {
        BadgeVariant::Success => (hex(t.mint), hex(t.mint).opacity(soft), hex(t.mint).opacity(edge)),
        BadgeVariant::Warning => (hex(t.amber), hex(t.amber).opacity(soft), hex(t.amber).opacity(edge)),
        BadgeVariant::Coral => (hex(t.coral_strong), hexa(t.coral_soft), hexa(t.coral_border)),
        BadgeVariant::Outline => (hex(t.text_secondary), hex(t.bg_raised), hex(t.line)),
    };
    div()
        .id(id)
        .max_w_full()
        .px_2p5()
        .py_0p5()
        .rounded_full()
        .border_1()
        .when(dashed, |d| d.border_dashed().opacity(0.8))
        .border_color(border)
        .bg(bg)
        .text_color(fg)
        .text_size(zpx(11.))
        .font_weight(gpui::FontWeight::SEMIBOLD)
        .overflow_hidden()
        .whitespace_nowrap()
        .text_ellipsis()
        .child(label)
        .tooltip(move |window, cx| gpui_component::tooltip::Tooltip::new(label).build(window, cx))
        .into_any_element()
}

/// Tailwind `tabular-nums`.
pub(crate) fn tabular_nums() -> gpui::FontFeatures {
    gpui::FontFeatures(std::sync::Arc::new(vec![("tnum".into(), 1)]))
}

/// `AgentAccountsGroup`: the agent's header with its "Add account" toggle.
fn group_frame(
    t: &Tokens,
    id: &'static str,
    icon_name: &'static str,
    name: &'static str,
    hint: Option<&'static str>,
    add: Option<(&'static str, bool, &'static str)>,
    cx: &mut Context<NoopApp>,
) -> gpui::Stateful<gpui::Div> {
    let mut header = div()
        .flex()
        .flex_row()
        .items_center()
        .gap_2()
        .child(div().text_color(hex(t.coral)).child(icon(icon_name).size(zpx(14.))))
        .child(div().t_xs().font_weight(gpui::FontWeight::SEMIBOLD).child(name));
    if let Some(hint) = hint {
        header = header.child(div().min_w_0().overflow_hidden().whitespace_nowrap().text_ellipsis().text_size(zpx(11.)).text_color(hex(t.muted)).child(hint));
    }
    if let Some((agent, open, label)) = add {
        header = header.child(div().ml_auto().child(
            Button::new(SharedString::from(format!("{id}-add"))).ghost().sm().icon(icon("plus")).icon_size(13.).label(label).on_click(cx.listener(move |this, _, _, cx| {
                let set = &mut this.settings.accounts.add_open;
                if open {
                    set.remove(agent);
                } else {
                    set.insert(agent);
                }
                cx.notify();
            })),
        ));
    }
    div().id(id).py_3().child(header)
}

fn rows_frame(_t: &Tokens) -> gpui::Div {
    div().mt_1().flex().flex_col()
}

fn form_frame(t: &Tokens) -> gpui::Div {
    div().mt_2().flex().flex_col().gap_3().p_3().rounded(zpx(theme::RADIUS_LG)).border_1().border_color(hex(t.line)).bg(hex(t.bg_raised))
}

fn muted_line(t: &Tokens, text: &'static str) -> gpui::Div {
    div().text_size(zpx(11.)).text_color(hex(t.muted)).child(text)
}

/// `Label` (`text-xs leading-none font-medium text-ink-secondary`) over its field.
fn labeled(t: &Tokens, label: &'static str, field: impl IntoElement) -> gpui::Div {
    div()
        .flex()
        .flex_col()
        .gap_1p5()
        .child(div().t_xs().line_height(gpui::relative(1.)).font_weight(gpui::FontWeight::MEDIUM).text_color(hex(t.text_secondary)).child(label))
        .child(field)
}

/// `Alert variant="destructive"`.
fn alert(text: String, cx: &gpui::App) -> AnyElement {
    crate::controls::alert(true, None, text, cx).mt_2().into_any_element()
}

/// What a usage ring's hover card shows.
#[derive(Clone)]
enum Card {
    Codex(model::CodexAccount),
    Claude(model::ClaudeUsage),
    Copilot(model::CopilotQuota),
}

/// `UsageRing`: a 16px ring in `usageColor`; hovering opens the details card.
fn usage_ring(t: &Tokens, id: SharedString, used: f64, reached: bool, card: Card) -> AnyElement {
    let filled = used.clamp(0., 100.);
    let color = hex(model::usage_color(filled, reached));
    let track = hex(t.muted).opacity(0.3);
    div()
        .id(id)
        .size(zpx(28.))
        .flex()
        .items_center()
        .justify_center()
        .rounded(zpx(theme::RADIUS_MD))
        .hover(|s| s.bg(hex(t.bg_hover)))
        .child(
            canvas(
                |_, _, _| {},
                move |bounds: Bounds<gpui::Pixels>, _, window, _| {
                    let r = 7.0f32;
                    let c = bounds.center();
                    let at = |deg: f32| point(c.x + zpx(r * deg.to_radians().sin()), c.y - zpx(r * deg.to_radians().cos()));
                    let ring = |from: f32, to: f32| {
                        let mut path = PathBuilder::stroke(zpx(2.));
                        path.move_to(at(from));
                        path.arc_to(point(zpx(r), zpx(r)), px(0.), to - from > 180., true, at(to));
                        path.build().ok()
                    };
                    for half in [ring(0., 180.), ring(180., 359.99)].into_iter().flatten() {
                        window.paint_path(half, track);
                    }
                    if filled > 0. {
                        let end = (filled as f32 / 100.) * 359.99;
                        let paths = if end > 180. { vec![ring(0., 180.), ring(180., end)] } else { vec![ring(0., end)] };
                        for path in paths.into_iter().flatten() {
                            window.paint_path(path, color);
                        }
                    }
                },
            )
            .size(zpx(16.)),
        )
        // `HoverCard openDelay={120}`; GPUI closes a hoverable tooltip after its own 500ms.
        .tooltip_show_delay(std::time::Duration::from_millis(120))
        .hoverable_tooltip(move |_, cx| {
            let card = card.clone();
            cx.new(|_| QuotaCard(card)).into()
        })
        .into_any_element()
}

/// `toLocaleString()`.
pub(crate) fn local_text(ms: i64) -> String {
    crate::locale_format::date_time(ms)
}

/// The usage card (`ClaudeQuotaRing`, `CodexAccountQuota`, `CopilotQuotaRing` contents).
struct QuotaCard(Card);

impl Render for QuotaCard {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let t = theme::active(cx);
        let muted = |s: String| div().text_size(zpx(11.)).text_color(hex(t.muted)).child(s);
        let bar = |value: f64| {
            div()
                .h(zpx(4.))
                .w_full()
                .rounded_full()
                .bg(hex(t.line_soft))
                .overflow_hidden()
                .child(div().h_full().rounded_full().w(gpui::relative((value.clamp(0., 100.) / 100.) as f32)).bg(hex(model::usage_color(value, false))))
        };
        let boxed = || div().flex().flex_col().gap_2().p_3().rounded(zpx(theme::RADIUS_LG)).border_1().border_color(hex(t.line)).bg(hex(t.bg_raised));
        let split = |left: gpui::Div, right: String| {
            div().flex().flex_row().justify_between().gap_4().child(left).child(div().font_weight(gpui::FontWeight::BOLD).font_features(tabular_nums()).child(right))
        };
        // `HoverCardContent className="w-80 bg-muted p-3.5"`: `rounded-lg border shadow-xl`.
        let mut body = div()
            .w(zpx(320.))
            .flex()
            .flex_col()
            .gap_3()
            .p(zpx(14.))
            .rounded(zpx(theme::RADIUS_LG))
            .border_1()
            .border_color(hex(t.line))
            .bg(hex(t.bg_panel))
            .shadow(theme::shadow_xl())
            .t_xs()
            .text_color(hex(t.text));
        match &self.0 {
            Card::Claude(usage) => {
                let mut b = boxed().gap_3().child(div().font_weight(gpui::FontWeight::BOLD).child("Claude subscription · all sessions"));
                for (label, window) in [("5-hour limit", &usage.five_hour), ("Weekly limit", &usage.weekly)] {
                    let mut w = div().flex().flex_col().gap_1().child(split(div().child(label), window.as_ref().map_or("Unavailable".into(), |w| format!("{}% used", js_num(w.used_percent)))));
                    if let Some(window) = window {
                        w = w.child(bar(window.used_percent));
                        if let Some(ms) = noop_client::host::parse_iso_ms(&window.resets_at) {
                            w = w.child(muted(format!("Resets {}", local_text(ms))));
                        }
                    }
                    b = b.child(w);
                }
                let updated = usage.fetched_at.as_deref().and_then(noop_client::host::parse_iso_ms).map(|ms| format!("Updated {}. ", local_text(ms))).unwrap_or_default();
                let failed = if usage.refresh_failed { "Claude could not refresh usage." } else { "" };
                b = b.child(muted(format!("{updated}{failed}")));
                let mut rows = div().flex().flex_col().gap_1().text_color(hex(t.muted));
                for row in &usage.recent.bots {
                    rows = rows.child(
                        div()
                            .flex()
                            .flex_row()
                            .justify_between()
                            .gap_2()
                            .child(div().overflow_hidden().whitespace_nowrap().text_ellipsis().child(row.bot_id.clone().unwrap_or_else(|| "Direct sessions".into())))
                            .child(div().font_features(tabular_nums()).child(group_digits(row.total_tokens))),
                    );
                }
                body = body.child(b).child(
                    div()
                        .flex()
                        .flex_col()
                        .gap_1()
                        .px_1()
                        .child(div().font_weight(gpui::FontWeight::BOLD).child("Noop · last 24 hours"))
                        .child(format!("{} tokens including cache reads", group_digits(usage.recent.total_tokens)))
                        .child(rows),
                );
            }
            Card::Copilot(quota) => {
                if let Some((used, balance, show_bar, reset)) = model::copilot_ring(quota) {
                    let mut b = boxed().child(split(div().font_weight(gpui::FontWeight::SEMIBOLD).child("Premium requests"), balance));
                    if show_bar {
                        b = b.child(bar(used.min(100.)));
                    }
                    if let Some(reset) = reset {
                        b = b.child(muted(format!("Resets {reset}")));
                    }
                    body = body.child(b);
                }
                if let Some(plan) = &quota.plan {
                    body = body.child(muted(format!("Copilot plan: {plan}")));
                }
            }
            Card::Codex(account) => {
                let quota = account.quota.as_ref();
                if quota.is_none_or(|q| q.error.is_some()) || account.status != "connected" {
                    body = body.child(div().text_color(hex(t.muted)).child(
                        quota.and_then(|q| q.error.clone()).unwrap_or_else(|| "Usage limits unavailable until this account is connected.".into()),
                    ));
                }
                let fetched = quota.and_then(|q| noop_client::host::parse_iso_ms(&q.fetched_at));
                if fetched.is_some_and(|ms| noop_client::host::now_ms() - ms > 120_000) {
                    body = body.child(div().text_color(hex(t.muted)).child("Last known usage · waiting for an update"));
                }
                for bucket in quota.map(|q| q.buckets.as_slice()).unwrap_or_default() {
                    let mut title = div()
                        .flex()
                        .flex_row()
                        .items_center()
                        .justify_between()
                        .gap_2()
                        .child(div().font_weight(gpui::FontWeight::SEMIBOLD).child(bucket.limit_name.clone().unwrap_or_else(|| bucket.limit_id.clone())));
                    if bucket.reached.is_some() {
                        title = title.child(crate::controls::badge(crate::controls::BadgeVariant::Destructive, "Limit reached", cx));
                    }
                    let mut b = boxed().child(title);
                    for (primary, window) in [(true, &bucket.primary), (false, &bucket.secondary)] {
                        let Some(window) = window else { continue };
                        let used = window.used_percent.clamp(0., 100.);
                        b = b.child(
                            div()
                                .flex()
                                .flex_col()
                                .gap_1()
                                .child(split(div().text_color(hex(t.muted)).child(model::quota_window_label(primary, window.window_duration_mins)), format!("{}% used", used.round())))
                                .child(bar(used))
                                .child(muted(window.resets_at.map_or("Reset time unavailable".into(), |s| format!("Resets {}", local_text(s * 1000))))),
                        );
                    }
                    if bucket.primary.is_none() && bucket.secondary.is_none() {
                        b = b.child(div().text_color(hex(t.muted)).child("Window usage unavailable"));
                    }
                    if let Some(credits) = &bucket.credits {
                        b = b.child(muted(model::credits_text(credits)));
                    }
                    body = body.child(b);
                }
                if let Some(ms) = fetched {
                    body = body.child(muted(format!("Updated {} · refreshes every minute", crate::locale_format::time(ms))));
                }
            }
        }
        body
    }
}

/// `n.toLocaleString()` for a count (en-US grouping).
fn group_digits(n: u64) -> String {
    let s = n.to_string();
    let mut out = String::new();
    for (i, ch) in s.chars().enumerate() {
        if i > 0 && (s.len() - i) % 3 == 0 {
            out.push(',');
        }
        out.push(ch);
    }
    out
}

/// A percent as JS prints it.
fn js_num(n: f64) -> String {
    if n.fract() == 0. { format!("{}", n as i64) } else { format!("{n}") }
}

#[cfg(test)]
mod tests {
    use super::*;

    // `usage.recent.totalTokens.toLocaleString()` in en-US.
    #[test]
    fn digits_are_grouped() {
        assert_eq!([group_digits(0), group_digits(999), group_digits(1000), group_digits(1234567)], ["0", "999", "1,000", "1,234,567"]);
    }
}
