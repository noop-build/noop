//! The Settings page (Desktop `DesktopSettings.tsx`, `section === 'settings'`): the same
//! sections in the same order. What the native process can do itself is ported: the theme
//! (`appearanceWrite`: Desktop's profile file), "Messages while an agent works" (the composer
//! preference in `native-ui.json`), "Runtime isolation", "About you" (`memory`) and "Approval
//! rules" (`approvalRules`: `approval-rules/list` / `approval-rules/remove`). Sections that need
//! Electron main (`classicSettings`) keep their header and offer "Open in classic UI" instead.
//! Entry: the sidebar's "Settings" and Cmd/Ctrl+, (`BotSidebar` `onOpenSettings`).

use crate::theme::zpx;
use crate::controls::TsButton as _;
use gpui::{
    AnyElement, Context, InteractiveElement as _, IntoElement, ParentElement as _, SharedString,
    StatefulInteractiveElement as _, Styled as _, div, prelude::FluentBuilder as _, };
use gpui_component::{
    Disableable as _,
    button::{Button, ButtonVariants as _},
};
use serde::Deserialize;
use serde_json::{Value, json};

use crate::{
    NoopApp,
    assets::icon,
    composer_model::FollowUp,
    memory_model::MemoryTarget,
    sidebar_view::Page,
    theme::{self, ThemeId, hex, hexa},
};

/// `DesktopApprovalRule`.
#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct ApprovalRule {
    pub id: String,
    pub prefix: String,
    pub project_root: Option<String>,
}

#[derive(Default)]
pub struct SettingsUi {
    /// `approval-rules/list`, once loaded (`null` until then in TS).
    pub rules: Option<Vec<ApprovalRule>>,
    pub busy_rule: Option<String>,
    pub rules_error: Option<String>,
    pub theme_error: Option<String>,
    pub theme_busy: bool,
    /// "Memory" switch: the direction in flight (`Some(true)` = turning on), and its error.
    pub memory_busy: Option<bool>,
    pub memory_error: Option<String>,
    pub worktrees_error: Option<String>,
    /// "Agent accounts" through the desktop bridge (`desktop_accounts`).
    pub accounts: crate::accounts_view::AccountsUi,
    /// "Agent runtime", "Default models" and "Supported coding agents" through the desktop bridge.
    pub platform: crate::platform_view::PlatformUi,
    /// "Connectors" through the desktop bridge (`desktop_connectors`).
    pub connectors: crate::connectors_view::ConnectorsUi,
    /// "Unified Skills", "Updates", "Mobile" and "Vault" through the desktop bridge.
    pub skills: crate::desktop_sections_view::SkillsUi,
    pub updates: crate::desktop_sections_view::UpdatesUi,
    pub mobile: crate::desktop_sections_view::MobileUi,
    pub vault: crate::desktop_sections_view::VaultUi,
    /// The Noop account (`desktop_auth`) and the Continue-on-account banner.
    pub account: crate::account_view::AccountUi,
}

/// `THEME_LABELS`.
pub fn theme_label(id: ThemeId) -> &'static str {
    match id {
        ThemeId::Dark => "Dark",
        ThemeId::Dim => "Dim",
        ThemeId::Light => "Light",
        ThemeId::Warm => "Warm",
    }
}

/// The rule row's second line: the project folder's name, or "All projects".
pub fn rule_scope(rule: &ApprovalRule) -> String {
    match rule.project_root.as_deref() {
        Some(root) => root.split(['/', '\\']).filter(|s| !s.is_empty()).last().unwrap_or(root).to_string(),
        None => "All projects".into(),
    }
}

/// `ipcErrorMessage(caught, fallback)`: the error's own message, else the fallback.
pub(crate) fn error_text(error: &anyhow::Error, fallback: &str) -> String {
    let text = error.to_string();
    if text.trim().is_empty() { fallback.to_string() } else { text }
}

/// `SettingsSection`: the card with its icon, title, description and optional header `action`.
pub(crate) fn settings_section(
    t: &theme::Tokens,
    id: SharedString,
    icon_name: &'static str,
    title: SharedString,
    description: &'static str,
    action: Option<AnyElement>,
) -> gpui::Stateful<gpui::Div> {
    div()
        .id(id)
        .flex()
        .flex_col()
        .p_5()
        .rounded(zpx(theme::RADIUS_LG))
        .border_1()
        .border_color(hex(t.line))
        .bg(hex(t.bg_inset))
        .child(
            div()
                .flex()
                .flex_row()
                .items_start()
                .gap_2p5()
                .pb_3p5()
                .border_b_1()
                .border_color(hex(t.line_soft))
                .child(div().mt_0p5().text_color(hex(t.coral)).child(icon(icon_name).size(zpx(17.))))
                .child(
                    div()
                        .flex_1()
                        .min_w_0()
                        .child(div().text_size(zpx(13.)).font_weight(gpui::FontWeight::SEMIBOLD).child(title))
                        .child(div().mt_1().text_size(zpx(11.)).text_color(hex(t.muted)).child(description)),
                )
                .children(action),
        )
}

fn parse_rules(value: Value) -> Vec<ApprovalRule> {
    serde_json::from_value(value).unwrap_or_default()
}

/// One section that needs Electron main: TS title, icon and description.
struct ClassicSection {
    icon: &'static str,
    title: &'static str,
    description: &'static str,
}

/// `section === 'settings'` sections between "Messages while an agent works" and "Runtime
/// isolation" that need Electron main, in TS order. Sections ported through the desktop bridge
/// replace their row when their capability is on (Supported coding agents then shows its counts).
const MAIN_SECTIONS_TOP: [ClassicSection; 1] =
    [ClassicSection { icon: "vault", title: "Vault", description: "Manage logins, passkeys, cards, contact info and env secrets for your local agents." }];
const MAIN_SECTIONS_MIDDLE: [ClassicSection; 8] = [
    ClassicSection { icon: "refresh-cw", title: "Agent runtime", description: "Select one default coordinator driver; all detected agents remain co-hosted." },
    ClassicSection {
        icon: "sparkles",
        title: "Default models",
        description: "Used when you don't pick a model or effort in a chat. Noop keeps these on its own side and never changes your Codex, Claude Code, or OpenCode config.",
    },
    ClassicSection { icon: "bot", title: "Supported coding agents", description: "All Orca-compatible structured and CLI coding agents managed from one unified UI." },
    ClassicSection {
        icon: "plug",
        title: "Connectors",
        description: "Connect an app or tool once. Every new session on this computer gets it, for the agents and workspaces you choose.",
    },
    ClassicSection { icon: "sparkles", title: "Unified Skills", description: "Symlinks all global Agent Skills from your connected agent harnesses into ~/.noop/skills." },
    ClassicSection { icon: "key-round", title: "Agent accounts", description: "Accounts for the agents you have turned on." },
    ClassicSection { icon: "smartphone", title: "Mobile", description: "Pair a phone on the same network to follow your local projects." },
    ClassicSection { icon: "refresh-cw", title: "Updates", description: "Noop installs updates only after the local runtime drains." },
];

impl NoopApp {
    /// Opens Settings; Approval rules load each time, as the TS panel does on mount.
    pub fn open_settings(&mut self, cx: &mut Context<Self>) {
        self.sidebar_ui.page = Page::Settings;
        self.settings.theme_error = None;
        self.load_agent_accounts(cx);
        self.load_platform(cx);
        self.load_connectors(cx);
        self.load_bridge_sections(cx);
        if self.caps().approval_rules {
            self.settings.rules_error = None;
            let host = self.host.clone();
            let task = cx.spawn(async move |this, cx| {
                let result = host.request("approval-rules/list", json!({})).await;
                let _ = this.update(cx, |this, cx| {
                    match result {
                        Ok(rules) => this.settings.rules = Some(parse_rules(rules)),
                        Err(error) => this.settings.rules_error = Some(error_text(&error, "Could not load approval rules.")),
                    }
                    cx.notify();
                });
            });
            self._tasks.push(task);
        }
        cx.notify();
    }

    /// Remove: `approval-rules/remove { ruleId }` answers the remaining rules.
    pub fn remove_approval_rule(&mut self, rule_id: String, cx: &mut Context<Self>) {
        if self.settings.busy_rule.is_some() {
            return;
        }
        self.settings.busy_rule = Some(rule_id.clone());
        self.settings.rules_error = None;
        let host = self.host.clone();
        cx.notify();
        let task = cx.spawn(async move |this, cx| {
            let result = host.request("approval-rules/remove", json!({ "ruleId": rule_id })).await;
            let _ = this.update(cx, |this, cx| {
                this.settings.busy_rule = None;
                match result {
                    Ok(rules) => this.settings.rules = Some(parse_rules(rules)),
                    Err(error) => this.settings.rules_error = Some(error_text(&error, "Could not remove the approval rule.")),
                }
                cx.notify();
            });
        });
        self._tasks.push(task);
    }

    /// The theme picker: saves through the host, then applies it here (main applies it after its write).
    /// With the desktop bridge it is main's own `appearance.setTheme`, which main applies and publishes.
    pub fn set_settings_theme(&mut self, id: ThemeId, cx: &mut Context<Self>) {
        if self.settings.theme_busy {
            return;
        }
        self.settings.theme_busy = true;
        self.settings.theme_error = None;
        // `selectTheme` applies the theme before main answers.
        theme::apply(id, cx);
        let host = self.host.clone();
        let bridge = self.caps().desktop_onboarding;
        cx.notify();
        let task = cx.spawn(async move |this, cx| {
            let result = if bridge {
                host.desktop_invoke("desktop:set-appearance-theme", vec![json!(id.as_str())]).await.map(|_| ())
            } else {
                host.set_theme(id.as_str()).await
            };
            let _ = this.update(cx, |this, cx| {
                this.settings.theme_busy = false;
                match result {
                    Ok(()) => theme::apply(id, cx),
                    Err(error) => this.settings.theme_error = Some(error_text(&error, "Could not change the theme.")),
                }
                cx.notify();
            });
        });
        self._tasks.push(task);
    }

    /// "Messages while an agent works": the composer's follow-up behaviour, kept as the composer keeps it.
    pub fn set_follow_up_behavior(&mut self, follow_up: FollowUp, cx: &mut Context<Self>) {
        self.chat.follow_up = follow_up;
        crate::notice_model::KeyValueStorage::set_item(&self.chat.prefs, crate::chat::FOLLOW_UP_BEHAVIOR_KEY, follow_up.as_str());
        cx.notify();
    }

    /// "Memory" (`AiMemorySettingRow`): main starts or stops ai-memory and answers the new appearance.
    pub fn toggle_settings_memory(&mut self, cx: &mut Context<Self>) {
        let Some(enabled) = self.appearance.as_ref().map(|a| a.memory_enabled) else { return };
        if self.settings.memory_busy.is_some() {
            return;
        }
        self.settings.memory_busy = Some(!enabled);
        self.settings.memory_error = None;
        let host = self.host.clone();
        cx.notify();
        let task = cx.spawn(async move |this, cx| {
            let result = host.desktop_invoke("desktop:set-memory-enabled", vec![json!(!enabled)]).await;
            let _ = this.update(cx, |this, cx| {
                this.settings.memory_busy = None;
                match result {
                    Ok(v) => {
                        if let Ok(status) = serde_json::from_value(v) {
                            this.apply_appearance(status, cx);
                        }
                    }
                    Err(error) => this.settings.memory_error = Some(error_text(&error, "Could not change memory.")),
                }
                cx.notify();
            });
        });
        self._tasks.push(task);
    }

    /// "Worktrees for repository work" (`WorkerWorktreesSettingRow`).
    pub fn toggle_settings_worktrees(&mut self, cx: &mut Context<Self>) {
        let Some(enabled) = self.appearance.as_ref().map(|a| a.worker_worktrees) else { return };
        self.settings.worktrees_error = None;
        let host = self.host.clone();
        let task = cx.spawn(async move |this, cx| {
            let result = host.desktop_invoke("desktop:set-worker-worktrees", vec![json!(!enabled)]).await;
            let _ = this.update(cx, |this, cx| {
                match result {
                    Ok(v) => {
                        if let Ok(status) = serde_json::from_value(v) {
                            this.apply_appearance(status, cx);
                        }
                    }
                    Err(error) => this.settings.worktrees_error = Some(error_text(&error, "Could not change the worktree setting.")),
                }
                cx.notify();
            });
        });
        self._tasks.push(task);
    }

    pub(crate) fn render_settings_page(&mut self, window: &mut gpui::Window, cx: &mut Context<Self>) -> AnyElement {
        let t = theme::active(cx);
        let caps = self.caps();
        let current = cx.try_global::<theme::ActiveTheme>().map(|a| a.0).unwrap_or_default();
        let section = |id: SharedString, icon_name: &'static str, title: SharedString, description: &'static str| {
            settings_section(&t, id, icon_name, title, description, None)
        };
        let row = || div().flex().flex_row().items_center().justify_between().gap_5().pt_3p5();
        let row_text = |title: SharedString, body: SharedString| {
            div()
                .flex()
                .flex_col()
                .gap_1()
                .min_w_0()
                .child(div().text_xs().font_weight(gpui::FontWeight::MEDIUM).child(title))
                .child(div().text_size(zpx(11.)).text_color(hex(t.muted)).child(body))
        };
        let classic_row = |id: SharedString, cx: &mut Context<Self>| {
            row().child(
                Button::new(id)
                    .outline()
                    .ts_sm()
                    .icon(icon("external-link"))
                    .label("Open in classic UI")
                    .on_click(cx.listener(|this, _, _, cx| this.switch_to_classic(cx))),
            )
        };
        let toggle = |id: SharedString, on: bool| {
            div()
                .id(id)
                .px_3()
                .py_1()
                .rounded(zpx(theme::RADIUS))
                .border_1()
                .text_xs()
                .cursor_pointer()
                .when(on, |d| d.bg(hexa(t.coral_soft)).border_color(hex(t.coral).opacity(0.42)).text_color(hex(t.coral)).font_weight(gpui::FontWeight::MEDIUM))
                .when(!on, |d| d.border_color(gpui::transparent_black()).text_color(hex(t.muted)).hover(|s| s.bg(hex(t.bg_hover))))
        };

        let mut sections: Vec<AnyElement> = Vec::new();

        // Appearance.
        let mut theme_group = None;
        if caps.appearance_write {
            let mut group = div().flex().flex_row().gap_0p5().p_1().rounded(zpx(theme::RADIUS_LG)).border_1().border_color(hex(t.line)).bg(hex(t.bg_panel));
            for id in [ThemeId::Dark, ThemeId::Dim, ThemeId::Light, ThemeId::Warm] {
                group = group.child(
                    toggle(SharedString::from(format!("settings-theme-{}", id.as_str())), current == id)
                        .child(theme_label(id))
                        .on_click(cx.listener(move |this, _, _, cx| this.set_settings_theme(id, cx))),
                );
            }
            theme_group = Some(group.into_any_element());
        }
        let mut appearance = settings_section(
            &t,
            "settings-appearance".into(),
            if current.is_dark() { "moon" } else { "sun" },
            "Appearance".into(),
            "Light, warm, dark, and dim themes apply across the desktop shell.",
            theme_group,
        );
        if let Some(error) = &self.settings.theme_error {
            appearance = appearance.child(div().pt_3().text_size(zpx(11.)).text_color(hex(t.danger)).child(error.clone()));
        }
        // `NativeUiSettingRow`: here the switch is on by definition; turning it off is "Switch to classic UI".
        appearance = appearance.child(
            row()
                .child(row_text(
                    "Native UI (experimental)".into(),
                    "Opens the Rust/GPUI client on the same data in place of this window. It is incomplete and some features are missing.".into(),
                ))
                .child(
                    crate::controls::Switch::new("settings-switch-classic")
                        .checked(true)
                        .small()
                        .tooltip("Switch to classic UI")
                        .on_click(cx.listener(|this, _: &bool, _, cx| this.switch_to_classic(cx))),
                ),
        );
        sections.push(appearance.into_any_element());

        // Messages while an agent works (Desktop keeps it; the web composer always queues).
        if !cfg!(target_family = "wasm") {
            let follow_up = self.chat.follow_up;
            let steer = follow_up == FollowUp::Steer;
            let group = div()
                .flex()
                .flex_row()
                .gap_0p5()
                .p_1()
                .rounded(zpx(theme::RADIUS_LG))
                .border_1()
                .border_color(hex(t.line))
                .bg(hex(t.bg_panel))
                .child(toggle("settings-follow-up-queue".into(), !steer).child("Queue").on_click(cx.listener(|this, _, _, cx| this.set_follow_up_behavior(FollowUp::Queue, cx))))
                .child(toggle("settings-follow-up-steer".into(), steer).child("Steer").on_click(cx.listener(|this, _, _, cx| this.set_follow_up_behavior(FollowUp::Steer, cx))));
            let body = if steer {
                "The agent reads your message at its next step and changes course. Codex, Claude, and Pi only; other agents queue."
            } else {
                "Your message waits and runs as the next turn once the agent finishes."
            };
            sections.push(
                section(
                    "settings-follow-up".into(),
                    "corner-down-right",
                    "Messages while an agent works".into(),
                    "Choose what Enter does when you send a message during a running turn. Cmd/Ctrl+Enter does the other.",
                )
                .child(row().child(row_text(if steer { "Steer" } else { "Queue" }.into(), body.into())).child(group))
                .into_any_element(),
            );
        }

        if caps.classic_settings {
            for (ix, s) in MAIN_SECTIONS_TOP.iter().chain(MAIN_SECTIONS_MIDDLE.iter()).enumerate() {
                let (id, button) = (format!("settings-classic-{ix}").into(), format!("settings-classic-open-{ix}").into());
                // Ported sections that call Electron main through the desktop bridge.
                if s.title == "Agent accounts" && caps.desktop_accounts {
                    sections.push(section("settings-agent-accounts".into(), s.icon, s.title.into(), s.description).children(self.render_agent_accounts(window, cx)).into_any_element());
                    continue;
                }
                if s.title == "Agent runtime" && caps.desktop_runtime {
                    sections.push(section("settings-agent-runtime".into(), s.icon, s.title.into(), s.description).children(self.render_agent_runtime(cx)).into_any_element());
                    continue;
                }
                if s.title == "Default models" && caps.desktop_models {
                    sections.push(section("settings-default-models".into(), s.icon, s.title.into(), s.description).children(self.render_default_models(cx)).into_any_element());
                    continue;
                }
                if s.title == "Vault" && caps.desktop_vault {
                    sections.push(self.render_vault_section(&t, cx));
                    continue;
                }
                if s.title == "Unified Skills" && caps.desktop_skills {
                    sections.push(self.render_skills(&t, window, cx));
                    continue;
                }
                if s.title == "Mobile" && caps.desktop_mobile {
                    sections.push(self.render_mobile(&t, cx));
                    continue;
                }
                if s.title == "Updates" && caps.desktop_updates {
                    sections.push(section("settings-updates".into(), s.icon, s.title.into(), s.description).children(self.render_updates(&t, cx)).into_any_element());
                    continue;
                }
                if s.title == "Connectors" && caps.desktop_connectors {
                    sections.push(self.render_connectors(&t, window, cx));
                    continue;
                }
                if s.title == "Supported coding agents" && caps.desktop_agents {
                    sections.push(self.render_local_agents(&t, s.icon, s.description, window, cx));
                    continue;
                }
                sections.push(section(id, s.icon, s.title.into(), s.description).child(classic_row(button, cx)).into_any_element());
            }
            // Runtime isolation: static.
            sections.push(
                section("settings-runtime-isolation".into(), "shield-check", "Runtime isolation".into(), "Private loopback transport and renderer sandbox are active.")
                    .child(
                        row()
                            .child(row_text("Local-only by default".into(), "Agent Protocol v1 · Runtime Protocol v1".into()))
                            .child(div().text_color(hex(t.mint)).child(icon("circle-check").size(zpx(18.)))),
                    )
                    .into_any_element(),
            );
        }

        // Bots & memory: the two switches are main's (`appearance`, over the desktop bridge); "About you" is the memory panel.
        if caps.memory {
            let mut bots = section("settings-bots-memory".into(), "users", "Bots & memory".into(), "What every bot knows about you, and each bot's own notes.");
            match self.appearance.as_ref().filter(|_| caps.desktop_onboarding) {
                Some(appearance) => {
                    let note = |text: String, color: u32| div().text_size(zpx(11.)).text_color(hex(color)).child(text);
                    let memory_text = row_text("Memory".into(), crate::onboarding_view::AI_MEMORY_NOTICE.into())
                        .children(appearance.memory_warning.clone().filter(|_| appearance.memory_enabled).map(|w| note(w, t.amber)))
                        .children(self.settings.memory_error.clone().map(|e| note(e, t.danger)));
                    let busy = self.settings.memory_busy;
                    bots = bots.child(
                        row().child(memory_text).child(
                            div()
                                .flex()
                                .flex_row()
                                .items_center()
                                .gap_2()
                                .children(busy.map(|on| {
                                    div().flex_shrink_0().whitespace_nowrap().text_size(zpx(11.)).text_color(hex(t.muted)).child(if on { "Turning memory on…" } else { "Turning memory off…" })
                                }))
                                .child(
                                    crate::controls::Switch::new("settings-ai-memory")
                                        .checked(appearance.memory_enabled)
                                        .disabled(busy.is_some())
                                        .small()
                                        .on_click(cx.listener(|this, _: &bool, _, cx| this.toggle_settings_memory(cx))),
                                ),
                        ),
                    );
                    let worktrees_text = row_text(
                        "Worktrees for repository work".into(),
                        "When a bot works in a git repository, give it its own worktree on a new branch so your checkout stays untouched. Off: it works in the repository folder itself.".into(),
                    )
                    .children(self.settings.worktrees_error.clone().map(|e| note(e, t.danger)));
                    bots = bots.child(
                        row().child(worktrees_text).child(
                            crate::controls::Switch::new("settings-worker-worktrees")
                                .checked(appearance.worker_worktrees)
                                .small()
                                .on_click(cx.listener(|this, _: &bool, _, cx| this.toggle_settings_worktrees(cx))),
                        ),
                    );
                }
                None if caps.classic_settings => bots = bots.child(classic_row("settings-bots-memory-classic".into(), cx)),
                None => {}
            }
            bots = bots.child(
                row().child(row_text("About you".into(), "Shared memory (USER.md) that every bot reads. Edit or undo anything.".into())).child(
                    Button::new("settings-about-you")
                        .outline()
                        .ts_sm()
                        .icon(icon("user-round"))
                        .label("Open")
                        .on_click(cx.listener(|this, _, _, cx| this.open_memory(MemoryTarget::User, cx))),
                ),
            );
            sections.push(bots.into_any_element());
        }

        // Approval rules.
        if caps.approval_rules {
            let mut rules = section(
                "settings-approval-rules".into(),
                "shield-check",
                "Approval rules".into(),
                "Commands you chose to always allow. Matching commands run without asking; Noop never edits harness settings.",
            );
            if let Some(error) = &self.settings.rules_error {
                rules = rules.child(
                    div().mt_3().px_3().py_2().rounded(zpx(theme::RADIUS)).bg(hexa(t.danger_soft)).text_xs().text_color(hex(t.danger)).child(error.clone()),
                );
            }
            match &self.settings.rules {
                None => {}
                Some(list) if list.is_empty() => {
                    rules = rules.child(div().pt_3p5().text_xs().text_color(hex(t.muted)).child("No rules yet. Choose “Always allow” on a command approval to add one."));
                }
                Some(list) => {
                    let busy = self.settings.busy_rule.is_some();
                    let mut rows = div().mt_3().flex().flex_col().rounded(zpx(theme::RADIUS_LG)).border_1().border_color(hex(t.line)).bg(hex(t.bg_raised));
                    for (ix, rule) in list.iter().enumerate() {
                        let id = rule.id.clone();
                        rows = rows.child(
                            div()
                                .flex()
                                .flex_row()
                                .items_center()
                                .justify_between()
                                .gap_3()
                                .px_3p5()
                                .py_2p5()
                                .text_xs()
                                .when(ix > 0, |d| d.border_t_1().border_color(hex(t.line_soft)))
                                .child(
                                    div()
                                        .flex()
                                        .flex_col()
                                        .gap_0p5()
                                        .min_w_0()
                                        .child(div().font_family(crate::MONO_FONT).font_weight(gpui::FontWeight::MEDIUM).overflow_hidden().whitespace_nowrap().text_ellipsis().child(rule.prefix.clone()))
                                        .child(div().text_size(zpx(11.)).text_color(hex(t.muted)).overflow_hidden().whitespace_nowrap().text_ellipsis().child(rule_scope(rule))),
                                )
                                .child(
                                    Button::new(SharedString::from(format!("settings-rule-remove-{}", rule.id)))
                                        .ghost()
                                        .ts_sm()
                                        .icon(icon("trash"))
                                        .label("Remove")
                                        .disabled(busy)
                                        .on_click(cx.listener(move |this, _, _, cx| this.remove_approval_rule(id.clone(), cx))),
                                ),
                        );
                    }
                    rules = rules.child(rows);
                }
            }
            sections.push(rules.into_any_element());
        }

        // `SettingsLayout`.
        let header = div()
            .flex()
            .flex_row()
            .items_start()
            .gap_3p5()
            .mb_7()
            .child(
                div()
                    .size(zpx(38.))
                    .flex_none()
                    .rounded(zpx(8.))
                    .border_1()
                    .border_color(hex(t.line))
                    .bg(hex(t.bg_raised))
                    .flex()
                    .items_center()
                    .justify_center()
                    .text_color(hex(t.coral))
                    .child(icon("settings").size(zpx(20.))),
            )
            .child(
                div()
                    .flex_1()
                    .min_w_0()
                    .child(div().text_size(zpx(21.)).font_weight(gpui::FontWeight::SEMIBOLD).child("Settings"))
                    .child(div().mt_1p5().text_xs().text_color(hex(t.muted)).child("Manage the local agent runtime and updates.")),
            )
            .child(
                Button::new("settings-back")
                    .outline()
                    .ts_sm()
                    .label("Back to agent")
                    .on_click(cx.listener(|this, _, _, cx| {
                        this.sidebar_ui.page = Page::Chat;
                        cx.notify();
                    })),
            );
        div()
            .id("settings-page")
            .relative()
            .children(self.tour_probe("scroll:settings"))
            .flex_1()
            .min_w_0()
            .h_full()
            .overflow_y_scroll()
            .bg(hex(t.bg_canvas))
            .child(div().w_full().max_w(zpx(860.)).mx_auto().px_10().pt_9().pb_16().child(header).child(div().flex().flex_col().gap_3p5().children(sections)))
            .into_any_element()
    }

    /// Desktop shows its onboarding until it is completed (`DesktopApp`); onboarding needs Electron
    /// main (agent detection, `completeOnboarding`), so this only hands over to the classic UI.
    pub(crate) fn render_onboarding_handoff(&mut self, cx: &mut Context<Self>) -> AnyElement {
        let t = theme::active(cx);
        div()
            .id("onboarding-handoff")
            .size_full()
            .flex()
            .items_center()
            .justify_center()
            .bg(hex(t.bg_canvas))
            .text_color(hex(t.text))
            .child(
                Button::new("onboarding-open-classic")
                    .primary()
                    .icon(icon("external-link"))
                    .label("Open in classic UI")
                    .on_click(cx.listener(|this, _, _, cx| this.switch_to_classic(cx))),
            )
            .into_any_element()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // DesktopSettings.tsx `ApprovalRulesPanel`: `projectRoot.split(/[\\/]/).filter(Boolean).at(-1) ?? projectRoot`, else "All projects".
    #[test]
    fn rule_scope_is_the_project_folder_name() {
        let rule = |root: Option<&str>| ApprovalRule { id: "r".into(), prefix: "git status".into(), project_root: root.map(str::to_string) };
        assert_eq!(rule_scope(&rule(Some("/Users/me/work/noop/"))), "noop");
        assert_eq!(rule_scope(&rule(Some("C:\\src\\app"))), "app");
        assert_eq!(rule_scope(&rule(Some("/"))), "/");
        assert_eq!(rule_scope(&rule(None)), "All projects");
    }

    // DesktopSettings.tsx `THEME_LABELS`, and the toggle order Dark, Dim, Light, Warm.
    #[test]
    fn theme_labels_match_ts() {
        let labels: Vec<_> = [ThemeId::Dark, ThemeId::Dim, ThemeId::Light, ThemeId::Warm].into_iter().map(theme_label).collect();
        assert_eq!(labels, ["Dark", "Dim", "Light", "Warm"]);
    }
}
