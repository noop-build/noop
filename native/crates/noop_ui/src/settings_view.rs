//! The Settings page (Desktop `DesktopSettings.tsx`, `section === 'settings'`): the same
//! sections in the same order. What the native process can do itself is ported: the theme
//! (`appearanceWrite`: Desktop's profile file), "Messages while an agent works" (the composer
//! preference in `native-ui.json`), "Runtime isolation", "About you" (`memory`) and "Approval
//! rules" (`approvalRules`: `approval-rules/list` / `approval-rules/remove`). Sections that need
//! Electron main (`classicSettings`) keep their header and offer "Open in classic UI" instead.
//! Entry: the sidebar's "Settings" and Cmd/Ctrl+, (`BotSidebar` `onOpenSettings`).

use crate::theme::TextSize as _;
use crate::scrollbar::Scrollbars as _;
use crate::theme::zpx;
use crate::controls::{Button, alert, toggle_group, toggle_item};
use gpui::{
    AnyElement, Context, InteractiveElement as _, IntoElement, ParentElement as _, SharedString,
    StatefulInteractiveElement as _, Styled as _, div, prelude::FluentBuilder as _, };
use serde::Deserialize;
use serde_json::{Value, json};

use crate::{
    NoopApp,
    assets::icon,
    composer_model::FollowUp,
    memory_model::MemoryTarget,
    sidebar_view::Page,
    theme::{self, ThemeId, hex},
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
    /// The open category; reset each time Settings or Account opens (`key={section}`).
    pub category: SettingsCategory,
    /// The page's width in CSS px (its `@container`), from last frame.
    pub width: std::rc::Rc<std::cell::Cell<f32>>,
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

/// `SettingsSection`: `rounded-2xl border bg-card p-5`, the title, description and optional
/// header `action` over `border-b pb-4`.
pub(crate) fn settings_section(
    t: &theme::Tokens,
    id: SharedString,
    title: SharedString,
    description: &'static str,
    action: Option<AnyElement>,
) -> gpui::Stateful<gpui::Div> {
    div()
        .id(id)
        .flex()
        .flex_col()
        .min_w_0()
        .p_5()
        .rounded(zpx(16.))
        .border_1()
        .border_color(hex(t.line))
        .bg(hex(t.bg_raised))
        .text_color(hex(t.text))
        .child(
            div()
                .flex()
                .flex_row()
                .items_start()
                .gap_3()
                .pb_4()
                .border_b_1()
                .border_color(hex(t.line_soft))
                .child(
                    div()
                        .flex_1()
                        .min_w_0()
                        .child(div().t_sm().font_weight(gpui::FontWeight::MEDIUM).child(title))
                        .child(div().mt_1().t_xs().line_height(gpui::relative(1.625)).text_color(hex(t.muted)).child(description)),
                )
                .children(action),
        )
}

/// `SettingsCategory`: the Settings page's nav entries.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum SettingsCategory {
    #[default]
    General,
    Account,
    Agents,
    Connectors,
    Memory,
    Permissions,
    Vault,
    Mobile,
}

/// `SETTINGS_CATEGORIES`: (category, title, description, icon).
const CATEGORIES: [(SettingsCategory, &str, Option<&str>, &str); 8] = [
    (SettingsCategory::General, "General", None, "settings"),
    (SettingsCategory::Account, "Account", Some("Sign in to use Noop. Local agent work stays available without an account."), "user-round"),
    (SettingsCategory::Agents, "Agents", None, "bot"),
    (SettingsCategory::Connectors, "Connectors", None, "plug"),
    (SettingsCategory::Memory, "Bots & memory", None, "users"),
    (SettingsCategory::Permissions, "Permissions", None, "shield-check"),
    (SettingsCategory::Vault, "Vault", None, "vault"),
    (SettingsCategory::Mobile, "Mobile", None, "smartphone"),
];

fn parse_rules(value: Value) -> Vec<ApprovalRule> {
    serde_json::from_value(value).unwrap_or_default()
}

impl NoopApp {
    /// Opens Settings on General (Agents while the product tour shows: `initialCategory`).
    pub fn open_settings(&mut self, cx: &mut Context<Self>) {
        self.enter_settings(Page::Settings, SettingsCategory::General, cx);
    }

    /// The sidebar's account button: the same page on Account.
    pub fn open_account(&mut self, cx: &mut Context<Self>) {
        self.enter_settings(Page::Account, SettingsCategory::Account, cx);
    }

    /// Approval rules load each time, as the TS panel does on mount.
    fn enter_settings(&mut self, page: Page, category: SettingsCategory, cx: &mut Context<Self>) {
        self.sidebar_ui.page = page;
        self.settings.category = if self.tour_shown() { SettingsCategory::Agents } else { category };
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
        let section = |id: SharedString, title: SharedString, description: &'static str| settings_section(&t, id, title, description, None);
        let row = || div().flex().flex_row().items_center().justify_between().gap_5().pt_3p5();
        let row_text = |title: SharedString, body: SharedString| {
            div()
                .flex()
                .flex_col()
                .gap_1()
                .min_w_0()
                .child(div().t_xs().font_weight(gpui::FontWeight::MEDIUM).child(title))
                .child(div().text_size(zpx(11.)).text_color(hex(t.muted)).child(body))
        };
        // A section that needs Electron main and has no native port (or its capability is off).
        let classic = |id: &'static str, title: &'static str, description: &'static str, cx: &mut Context<Self>| {
            section(id.into(), title.into(), description)
                .child(
                    row().child(
                        Button::new(SharedString::from(format!("{id}-classic")))
                            .outline()
                            .sm()
                            .icon(icon("external-link"))
                            .label("Open in classic UI")
                            .on_click(cx.listener(|this, _, _, cx| this.switch_to_classic(cx))),
                    ),
                )
                .into_any_element()
        };
        let shown: Vec<_> = CATEGORIES
            .iter()
            .filter(|(c, ..)| match c {
                SettingsCategory::Memory => caps.memory,
                SettingsCategory::Account => caps.desktop_auth || caps.classic_settings,
                SettingsCategory::Agents | SettingsCategory::Connectors | SettingsCategory::Vault | SettingsCategory::Mobile => caps.classic_settings,
                _ => true,
            })
            .copied()
            .collect();
        let (category, title, description, _) = shown.iter().find(|(c, ..)| *c == self.settings.category).copied().unwrap_or(shown[0]);
        let mut sections: Vec<AnyElement> = Vec::new();

        match category {
            SettingsCategory::General => {
                let mut theme_group = None;
                if caps.appearance_write {
                    let mut group = toggle_group(cx);
                    for id in [ThemeId::Dark, ThemeId::Dim, ThemeId::Light, ThemeId::Warm] {
                        group = group.child(
                            toggle_item(SharedString::from(format!("settings-theme-{}", id.as_str())), theme_label(id), current == id, cx)
                                .on_click(cx.listener(move |this, _, _, cx| this.set_settings_theme(id, cx))),
                        );
                    }
                    theme_group = Some(group.into_any_element());
                }
                // `NativeUiSettingRow`: here the switch is on by definition; turning it off is "Switch to classic UI".
                sections.push(
                    settings_section(&t, "settings-appearance".into(), "Appearance".into(), "Light, warm, dark, and dim themes apply across the desktop shell.", theme_group)
                        .child(
                            row()
                                .child(row_text(
                                    "Native UI (experimental)".into(),
                                    "Opens the Rust/GPUI client on the same data in place of this window. It is incomplete and some features are missing.".into(),
                                ))
                                .child(
                                    crate::controls::Switch::new("settings-switch-classic")
                                        .checked(true)
                                        .on_click(cx.listener(|this, _: &bool, _, cx| this.switch_to_classic(cx))),
                                ),
                        )
                        .into_any_element(),
                );
                // Messages while an agent works (Desktop keeps it; the web composer always queues).
                if !cfg!(target_family = "wasm") {
                    let steer = self.chat.follow_up == FollowUp::Steer;
                    let group = toggle_group(cx)
                        .child(toggle_item("settings-follow-up-queue", "Queue", !steer, cx).on_click(cx.listener(|this, _, _, cx| this.set_follow_up_behavior(FollowUp::Queue, cx))))
                        .child(toggle_item("settings-follow-up-steer", "Steer", steer, cx).on_click(cx.listener(|this, _, _, cx| this.set_follow_up_behavior(FollowUp::Steer, cx))));
                    let body = if steer {
                        "The agent reads your message at its next step and changes course. Codex, Claude, and Pi only; other agents queue."
                    } else {
                        "Your message waits and runs as the next turn once the agent finishes."
                    };
                    sections.push(
                        section(
                            "settings-follow-up".into(),
                            "Messages while an agent works".into(),
                            "Choose what Enter does when you send a message during a running turn. Cmd/Ctrl+Enter does the other.",
                        )
                        .child(row().child(row_text(if steer { "Steer" } else { "Queue" }.into(), body.into())).child(group))
                        .into_any_element(),
                    );
                }
                const UPDATES: &str = "Noop installs updates only after the local runtime drains.";
                if caps.desktop_updates {
                    sections.push(section("settings-updates".into(), "Updates".into(), UPDATES).children(self.render_updates(&t, cx)).into_any_element());
                } else if caps.classic_settings {
                    sections.push(classic("settings-updates", "Updates", UPDATES, cx));
                }
            }
            SettingsCategory::Account => {
                if caps.desktop_auth {
                    sections.push(self.render_account_panel(cx));
                } else {
                    sections.push(
                        row()
                            .child(
                                Button::new("settings-account-classic")
                                    .outline()
                                    .sm()
                                    .icon(icon("external-link"))
                                    .label("Open in classic UI")
                                    .on_click(cx.listener(|this, _, _, cx| this.switch_to_classic(cx))),
                            )
                            .into_any_element(),
                    );
                }
            }
            SettingsCategory::Agents => {
                const RUNTIME: &str = "Select one default coordinator driver; all detected agents remain co-hosted.";
                const MODELS: &str = "Used when you don't pick a model or effort in a chat. Noop keeps these on its own side and never changes your Codex, Claude Code, or OpenCode config.";
                const AGENTS: &str = "All Orca-compatible structured and CLI coding agents managed from one unified UI.";
                const ACCOUNTS: &str = "Accounts for the agents you have turned on.";
                sections.push(if caps.desktop_runtime {
                    section("settings-agent-runtime".into(), "Agent runtime".into(), RUNTIME).children(self.render_agent_runtime(cx)).into_any_element()
                } else {
                    classic("settings-agent-runtime", "Agent runtime", RUNTIME, cx)
                });
                sections.push(if caps.desktop_models {
                    section("settings-default-models".into(), "Default models".into(), MODELS).children(self.render_default_models(cx)).into_any_element()
                } else {
                    classic("settings-default-models", "Default models", MODELS, cx)
                });
                sections.push(if caps.desktop_agents { self.render_local_agents(&t, AGENTS, window, cx) } else { classic("settings-local-agents", "Supported coding agents", AGENTS, cx) });
                sections.push(if caps.desktop_accounts {
                    section("settings-agent-accounts".into(), "Agent accounts".into(), ACCOUNTS).children(self.render_agent_accounts(window, cx)).into_any_element()
                } else {
                    classic("settings-agent-accounts", "Agent accounts", ACCOUNTS, cx)
                });
            }
            SettingsCategory::Connectors => {
                sections.push(if caps.desktop_connectors {
                    self.render_connectors(&t, window, cx)
                } else {
                    classic("settings-connectors", "Connectors", "Connect an app or tool once. Every new session on this computer gets it, for the agents and workspaces you choose.", cx)
                });
                sections.push(if caps.desktop_skills {
                    self.render_skills(&t, window, cx)
                } else {
                    classic("settings-unified-skills", "Unified Skills", "Symlinks all global Agent Skills from your connected agent harnesses into ~/.noop/skills.", cx)
                });
            }
            SettingsCategory::Memory => sections.push(self.render_bots_memory_section(&t, cx)),
            SettingsCategory::Permissions => {
                if caps.approval_rules {
                    sections.push(self.render_approval_rules(&t, cx));
                }
                sections.push(
                    section("settings-runtime-isolation".into(), "Runtime isolation".into(), "Private loopback transport and renderer sandbox are active.")
                        .child(
                            row()
                                .child(row_text("Local-only by default".into(), "Agent Protocol v1 · Runtime Protocol v1".into()))
                                .child(div().flex_none().text_color(hex(t.mint)).child(icon("circle-check").size(zpx(18.)))),
                        )
                        .into_any_element(),
                );
            }
            SettingsCategory::Vault => sections.push(if caps.desktop_vault {
                self.render_vault_section(&t, window, cx)
            } else {
                classic("settings-vault", "Vault", "Manage logins, passkeys, cards, contact info and env secrets for your local agents.", cx)
            }),
            SettingsCategory::Mobile => sections.push(if caps.desktop_mobile {
                self.render_mobile(&t, cx)
            } else {
                classic("settings-mobile", "Mobile", "Pair a phone on the same network to follow your local projects.", cx)
            }),
        }

        // `SettingsLayout`: an `@container`; the nav is a column from 640px, else a scrolling row.
        let width = self.settings.width.get();
        let wide = width >= 640.;
        let pad = (width * 0.05).clamp(20., 40.);
        let mut nav = div().id("settings-nav").flex_none().flex().gap_1().px_3();
        nav = if wide { nav.w(zpx(200.)).flex_col().py_6().border_r_1() } else { nav.flex_row().overflow_x_scroll().py_2().border_b_1() }.border_color(hex(t.line));
        for (id, title, _, icon_name) in shown.iter().copied() {
            let on = id == category;
            let (text, hover_bg) = (hex(t.text), hex(t.bg_hover));
            nav = nav.child(
                div()
                    .id(SharedString::from(format!("settings-nav-{title}")))
                    .flex_none()
                    .h(zpx(36.))
                    .flex()
                    .flex_row()
                    .items_center()
                    .gap_2p5()
                    .px_3()
                    .rounded(zpx(theme::RADIUS_XL))
                    .text_size(zpx(13.))
                    .whitespace_nowrap()
                    .cursor_pointer()
                    .map(|d| if on { d.bg(hover_bg).text_color(text) } else { d.text_color(hex(t.text_secondary)).hover(move |s| s.bg(hover_bg.opacity(0.6)).text_color(text)) })
                    .child(icon(icon_name).size(zpx(16.)))
                    .child(title)
                    .on_click(cx.listener(move |this, _, _, cx| {
                        this.settings.category = id;
                        if id == SettingsCategory::Vault && this.caps().desktop_vault {
                            this.open_vault(cx);
                        }
                        cx.notify();
                    })),
            );
        }
        let header = div()
            .mb_7()
            .pr_10()
            .child(div().text_size(zpx(22.)).font_weight(gpui::FontWeight::MEDIUM).child(title))
            .children(description.map(|d| div().mt_1p5().text_size(zpx(13.)).line_height(gpui::relative(1.625)).text_color(hex(t.muted)).child(d)));
        let back = Button::new("settings-back").ghost().icon_pill().icon(icon("close")).text_color(hex(t.muted)).absolute().top_4().right_4().on_click(cx.listener(|this, _, _, cx| {
            this.sidebar_ui.page = Page::Chat;
            cx.notify();
        }));
        let probe = {
            let (cell, view) = (self.settings.width.clone(), cx.entity_id());
            gpui::canvas(
                move |bounds, _, cx| {
                    let w = f32::from(bounds.size.width) / theme::ZOOM;
                    let old = cell.replace(w);
                    if (old >= 640.) != (w >= 640.) || (old * 0.05).clamp(20., 40.) != (w * 0.05).clamp(20., 40.) {
                        cx.notify(view);
                    }
                },
                |_, _, _, _| {},
            )
            .absolute()
            .size_full()
        };
        div()
            .id("settings-page")
            .relative()
            .flex_1()
            .min_w_0()
            .h_full()
            .overflow_hidden()
            .bg(hex(t.bg_canvas))
            .child(probe)
            .child(
                div().size_full().flex().map(|d| if wide { d.flex_row() } else { d.flex_col() }).child(nav).child(
                    div()
                        .relative()
                        .flex_1()
                        .min_w_0()
                        .min_h_0()
                        .child(
                            // The close button sits in the scrolled content (`absolute` in the
                            // `overflow-y-auto` box), so it scrolls away with it.
                            div()
                                .id("settings-scroll")
                                .relative()
                                .size_full()
                                .overflow_y_scroll()
                                .child(
                                    div()
                                        .w_full()
                                        .max_w(zpx(780.))
                                        .mx_auto()
                                        .px(zpx(pad))
                                        .pt_12()
                                        .pb_16()
                                        .child(header)
                                        .child(div().flex().flex_col().gap_4().children(sections)),
                                )
                                .child(back)
                                // `[scrollbar-gutter:stable]`.
                                .scrollbars()
                                .stable_gutter(),
                        ),
                ),
            )
            .into_any_element()
    }

    /// "Bots & memory": the two switches are main's (`appearance`, over the desktop bridge); "About you" is the memory panel.
    fn render_bots_memory_section(&mut self, t: &theme::Tokens, cx: &mut Context<Self>) -> AnyElement {
        let caps = self.caps();
        let row = || div().flex().flex_row().items_center().justify_between().gap_5().pt_3p5();
        let row_text = |title: SharedString, body: SharedString| {
            div()
                .flex()
                .flex_col()
                .gap_1()
                .min_w_0()
                .child(div().t_xs().font_weight(gpui::FontWeight::MEDIUM).child(title))
                .child(div().text_size(zpx(11.)).text_color(hex(t.muted)).child(body))
        };
        let mut bots = settings_section(t, "settings-bots-memory".into(), "Bots & memory".into(), "What every bot knows about you, and each bot's own notes.", None);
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
                            .on_click(cx.listener(|this, _: &bool, _, cx| this.toggle_settings_worktrees(cx))),
                    ),
                );
            }
            None if caps.classic_settings => {
                bots = bots.child(
                    row().child(
                        Button::new("settings-bots-memory-classic")
                            .outline()
                            .sm()
                            .icon(icon("external-link"))
                            .label("Open in classic UI")
                            .on_click(cx.listener(|this, _, _, cx| this.switch_to_classic(cx))),
                    ),
                )
            }
            None => {}
        }
        bots.child(
            row().child(row_text("About you".into(), "Shared memory (USER.md) that every bot reads. Edit or undo anything.".into())).child(
                Button::new("settings-about-you")
                    .outline()
                    .sm()
                    .icon(icon("user-round"))
                    .label("Open")
                    .on_click(cx.listener(|this, _, _, cx| this.open_memory(MemoryTarget::User, cx))),
            ),
        )
        .into_any_element()
    }

    /// `ApprovalRulesPanel`.
    fn render_approval_rules(&mut self, t: &theme::Tokens, cx: &mut Context<Self>) -> AnyElement {
        let mut rules = settings_section(
            t,
            "settings-approval-rules".into(),
            "Approval rules".into(),
            "Commands you chose to always allow. Matching commands run without asking; Noop never edits harness settings.",
            None,
        );
        if let Some(error) = &self.settings.rules_error {
            rules = rules.child(alert(true, None, error.clone(), cx).mt_3());
        }
        match &self.settings.rules {
            None => {}
            Some(list) if list.is_empty() => {
                rules = rules.child(div().pt_3p5().t_xs().text_color(hex(t.muted)).child("No rules yet. Choose “Always allow” on a command approval to add one."));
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
                            .t_xs()
                            .when(ix > 0, |d| d.border_t_1().border_color(hex(t.line_soft)))
                            .child(
                                div()
                                    .flex()
                                    .flex_col()
                                    .gap_0p5()
                                    .min_w_0()
                                    .child(div().font_family(crate::MONO_FONT).font_weight(gpui::FontWeight::MEDIUM).overflow_hidden().whitespace_nowrap().text_ellipsis().child(rule.prefix.clone()))
                                    .child({
                                        let root = rule.project_root.clone().map(SharedString::from);
                                        div()
                                            .id(SharedString::from(format!("settings-rule-scope-{}", rule.id)))
                                            .text_size(zpx(11.))
                                            .text_color(hex(t.muted))
                                            .overflow_hidden()
                                            .whitespace_nowrap()
                                            .text_ellipsis()
                                            .child(rule_scope(rule))
                                            .when_some(root, |d, root| d.tooltip(move |window, cx| gpui_component::tooltip::Tooltip::new(root.clone()).build(window, cx)))
                                    }),
                            )
                            .child(
                                Button::new(SharedString::from(format!("settings-rule-remove-{}", rule.id)))
                                    .ghost()
                                    .sm()
                                    .icon(icon("trash"))
                                    .icon_size(13.)
                                    .label("Remove")
                                    .disabled(busy)
                                    .on_click(cx.listener(move |this, _, _, cx| this.remove_approval_rule(id.clone(), cx))),
                            ),
                    );
                }
                rules = rules.child(rows);
            }
        }
        rules.into_any_element()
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
