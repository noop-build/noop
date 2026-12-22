//! Shell pieces of `DesktopApp.tsx` the other views do not draw: the workspace loading and
//! failure pages (`WorkspaceLoading`, `WorkspaceFailure`), the bottom-right notices
//! (`DesktopUpdateNotice`, `FullDiskAccessTip`), the header's status line
//! (`ConversationWorkspace` `threadStatus` / `accountLabel`) and the empty chat's
//! `BotPickerRow` (`ChatBotParts.tsx`).

use crate::theme::TextSize as _;
use crate::scrollbar::Scrollbars as _;
use std::{cell::Cell, rc::Rc, sync::Arc};

use gpui::{
    AnyElement, Context, InteractiveElement as _, IntoElement, ParentElement as _, SharedString, StatefulInteractiveElement as _,
    Styled as _, StyledImage as _, div, img, prelude::FluentBuilder as _,
};
use serde_json::{Value, json};

use crate::{
    NoopApp,
    assets::{harness_mark, icon, spin},
    controls::Button,
    notice_model::KeyValueStorage as _,
    theme::{self, Tokens, hex, zpx},
};

/// `FullDiskAccessTip`'s `DISMISSED_KEY`.
const FULL_DISK_TIP_DISMISSED_KEY: &str = "noop.fullDiskAccessTipDismissed";

/// `SLIDES`: (image, title, text).
const FULL_DISK_SLIDES: [(&[u8], &str, &str); 3] = [
    (
        include_bytes!("../assets/full-disk-access/prompt.gif"),
        "macOS keeps asking for file access",
        "Each time an agent reaches a protected folder such as Desktop, Documents or Downloads, macOS asks again.",
    ),
    (
        include_bytes!("../assets/full-disk-access/open-settings.gif"),
        "Open Full Disk Access",
        "In System Settings, go to Privacy & Security, then Full Disk Access.",
    ),
    (include_bytes!("../assets/full-disk-access/turn-on.gif"), "Turn on Noop", "Switch Noop on, then restart Noop. macOS stops asking."),
];

/// `workspace.phase`: the first sidebar load stands for the runtime start.
#[derive(Clone, Debug, Default, PartialEq)]
pub enum Phase {
    #[default]
    Loading,
    Ready,
    Failed(String),
}

#[derive(Default)]
pub struct ShellUi {
    pub phase: Phase,
    /// `WorkspaceFailure`'s "Show details" disclosure.
    pub details_open: bool,
    /// A chat is being started (`creating`): New chat buttons are disabled.
    pub creating: bool,
    /// `pickingBotId`: the bot whose chat the picker is starting.
    pub picking_bot: Option<String>,
    /// `BotPickerRow` `creatingAgentId` / `createError`.
    pub quick_creating: Option<String>,
    pub quick_create_error: Option<String>,
    /// The selected thread's `status.state` and `accountRef`.
    pub thread_state: String,
    pub account_ref: Option<String>,
    /// The header's width in CSS px as last painted (its container queries).
    pub header_width: Rc<Cell<f32>>,
    /// `FullDiskAccessTip`: shown, and the slide.
    pub full_disk_tip: bool,
    pub full_disk_slide: usize,
    /// The usage dialog's "Model calls" `<details>`.
    pub usage_calls_open: bool,
    full_disk_images: Vec<Arc<gpui::Image>>,
}

impl NoopApp {
    // ---- workspace phase ----

    /// `workspace.retry()`.
    pub fn retry_workspace(&mut self, cx: &mut Context<Self>) {
        self.shell.phase = Phase::Loading;
        self.shell.details_open = false;
        self.load_sidebar(cx);
        cx.notify();
    }

    pub(crate) fn render_workspace_phase(&self, cx: &mut Context<Self>) -> Option<AnyElement> {
        let t = theme::active(cx);
        let page = div()
            .flex_1()
            .min_w_0()
            .h_full()
            .flex()
            .flex_col()
            .items_center()
            .justify_center()
            .p_10()
            .bg(hex(t.bg_canvas))
            .text_center()
            .text_color(hex(t.muted));
        let title = |text: &'static str| div().mt_3().t_lg().font_weight(gpui::FontWeight::SEMIBOLD).text_color(hex(t.text)).child(text);
        let body = |text: &'static str| div().mt_1p5().max_w(zpx(448.)).t_xs().line_height(gpui::relative(1.625)).child(text);
        match &self.shell.phase {
            Phase::Ready => None,
            Phase::Loading => Some(
                page.child(spin(icon("loader-circle").size(zpx(20.)), "workspace-loading-spinner"))
                    .child(title("Starting local agent runtime…"))
                    .child(body("Connecting to the single-process local runtime on your machine."))
                    .into_any_element(),
            ),
            Phase::Failed(message) => {
                let open = self.shell.details_open;
                let text = hex(t.text);
                Some(
                    page.child(icon("triangle-alert").size(zpx(20.)))
                        .child(title("Couldn't start the local agent runtime"))
                        .child(body("Try again. If it keeps failing, quit and reopen Noop."))
                        .child(
                            Button::new("workspace-retry")
                                .mt_4()
                                .icon(icon("refresh-cw"))
                                .icon_size(15.)
                                .label("Try again")
                                .on_click(cx.listener(|this, _, _, cx| this.retry_workspace(cx))),
                        )
                        .when(!message.is_empty(), |d| {
                            d.child(
                                div()
                                    .mt_5()
                                    .w_full()
                                    .max_w(zpx(448.))
                                    .t_xs()
                                    .flex()
                                    .flex_col()
                                    .child(
                                        div()
                                            .id("workspace-failure-details")
                                            .flex()
                                            .flex_row()
                                            .justify_center()
                                            .gap_1()
                                            .cursor_pointer()
                                            .hover(move |s| s.text_color(text))
                                            .child(icon(if open { "chevron-down" } else { "chevron-right" }).size(zpx(12.)))
                                            .child("Show details")
                                            .on_click(cx.listener(|this, _, _, cx| {
                                                this.shell.details_open = !this.shell.details_open;
                                                cx.notify();
                                            })),
                                    )
                                    .when(open, |d| {
                                        d.child(
                                            div()
                                                .id("workspace-failure-message")
                                                .mt_2()
                                                .max_h(zpx(160.))
                                                .overflow_y_scroll()
                                                .rounded(zpx(theme::RADIUS_MD))
                                                .border_1()
                                                .border_color(hex(t.line))
                                                .bg(hex(t.bg_hover).opacity(0.4))
                                                .p_3()
                                                .text_left()
                                                .font_family(crate::MONO_FONT)
                                                .text_size(zpx(11.))
                                                .line_height(gpui::relative(1.625))
                                                .child(message.clone())
                                                .scrollbars(),
                                        )
                                    }),
                            )
                        })
                        .into_any_element(),
                )
            }
        }
    }

    // ---- bottom-right notices ----

    /// `FullDiskAccessTip`'s mount: shown when main says macOS asked, unless dismissed.
    pub(crate) fn load_full_disk_tip(&mut self, cx: &mut Context<Self>) {
        if self.chat.prefs.get_item(FULL_DISK_TIP_DISMISSED_KEY).as_deref() == Some("1") {
            return;
        }
        let host = self.host.clone();
        let task = cx.spawn(async move |this, cx| {
            if let Ok(Value::Bool(true)) = host.desktop_invoke("desktop:get-file-access-prompted", Vec::new()).await {
                let _ = this.update(cx, |this, cx| this.show_full_disk_tip(cx));
            }
        });
        self._tasks.push(task);
    }

    /// `desktop:file-access-prompted` (`onPrompted`).
    pub fn show_full_disk_tip(&mut self, cx: &mut Context<Self>) {
        if self.chat.prefs.get_item(FULL_DISK_TIP_DISMISSED_KEY).as_deref() == Some("1") {
            return;
        }
        if self.shell.full_disk_images.is_empty() {
            self.shell.full_disk_images = FULL_DISK_SLIDES.iter().map(|(bytes, _, _)| Arc::new(gpui::Image::from_bytes(gpui::ImageFormat::Gif, bytes.to_vec()))).collect();
        }
        self.shell.full_disk_tip = true;
        cx.notify();
    }

    fn dismiss_full_disk_tip(&mut self, cx: &mut Context<Self>) {
        self.chat.prefs.set_item(FULL_DISK_TIP_DISMISSED_KEY, "1");
        self.shell.full_disk_tip = false;
        cx.notify();
    }

    /// `main.tsx`'s `fixed right-4 bottom-11 z-50 flex-col items-end gap-2`: the tip above the
    /// update notice.
    pub(crate) fn render_notices(&self, window: &gpui::Window, cx: &mut Context<Self>) -> Option<AnyElement> {
        let t = theme::active(cx);
        let tip = self.shell.full_disk_tip.then(|| self.render_full_disk_tip(window, &t, cx));
        let update = self.render_update_notice(window, &t, cx);
        if tip.is_none() && update.is_none() {
            return None;
        }
        Some(div().absolute().right_4().bottom(zpx(44.)).flex().flex_col().items_end().gap_2().children(tip).children(update).into_any_element())
    }

    /// The notices' card: `w-88 max-w-[calc(100vw-2rem)] gap-2.5 rounded-lg border bg-card/95 p-3.5 shadow-md`.
    fn notice_card(window: &gpui::Window, t: &Tokens) -> gpui::Div {
        let max = window.viewport_size().width - zpx(32.);
        div()
            .w(zpx(352.).min(max))
            .flex()
            .flex_col()
            .gap_2p5()
            .rounded(zpx(theme::RADIUS_LG))
            .border_1()
            .border_color(hex(t.line))
            .bg(hex(t.bg_raised).opacity(0.95))
            .p(zpx(14.))
            .shadow_md()
            .occlude()
    }

    fn notice_text(title: impl Into<SharedString>, detail: impl Into<SharedString>, t: &Tokens) -> gpui::Div {
        div()
            .flex()
            .flex_col()
            .gap_1()
            .child(div().t_xs().font_weight(gpui::FontWeight::SEMIBOLD).text_color(hex(t.text)).child(title.into()))
            .child(div().text_size(zpx(11.)).line_height(gpui::relative(1.375)).text_color(hex(t.muted)).child(detail.into()))
    }

    fn render_full_disk_tip(&self, window: &gpui::Window, t: &Tokens, cx: &mut Context<Self>) -> AnyElement {
        let index = self.shell.full_disk_slide.min(FULL_DISK_SLIDES.len() - 1);
        let last = index == FULL_DISK_SLIDES.len() - 1;
        let width = zpx(352.).min(window.viewport_size().width - zpx(32.)) - zpx(28.);
        // All slides share one cell so the card keeps the tallest text height.
        let mut texts = div().relative();
        for (i, (_, title, text)) in FULL_DISK_SLIDES.iter().enumerate() {
            let slide = Self::notice_text(*title, *text, t);
            texts = texts.child(if i == 0 { slide.when(i != index, |d| d.invisible()) } else { slide.absolute().top_0().left_0().right_0().when(i != index, |d| d.invisible()) });
        }
        let mut dots = div().flex().flex_row().gap_1p5();
        for i in 0..FULL_DISK_SLIDES.len() {
            dots = dots.child(
                div()
                    .id(SharedString::from(format!("full-disk-dot-{i}")))
                    .size(zpx(6.))
                    .rounded_full()
                    .cursor_pointer()
                    .bg(if i == index { hex(t.text) } else { hex(t.muted).opacity(0.4) })
                    .on_click(cx.listener(move |this, _, _, cx| {
                        this.shell.full_disk_slide = i;
                        cx.notify();
                    })),
            );
        }
        let actions = if last {
            div()
                .flex()
                .flex_row()
                .gap_2()
                .child(Button::new("full-disk-back").sm().ghost().label("Back").on_click(cx.listener(move |this, _, _, cx| {
                    this.shell.full_disk_slide = index - 1;
                    cx.notify();
                })))
                .child(Button::new("full-disk-open").sm().label("Open System Settings").on_click(cx.listener(|this, _, _, cx| {
                    let host = this.host.clone();
                    let task = cx.spawn(async move |_, _| {
                        let _ = host.desktop_invoke("desktop:open-full-disk-access-settings", Vec::new()).await;
                    });
                    this._tasks.push(task);
                })))
        } else {
            div()
                .flex()
                .flex_row()
                .gap_2()
                .child(Button::new("full-disk-dismiss-text").sm().ghost().label("Dismiss").on_click(cx.listener(|this, _, _, cx| this.dismiss_full_disk_tip(cx))))
                .child(Button::new("full-disk-next").sm().label("Next").on_click(cx.listener(move |this, _, _, cx| {
                    this.shell.full_disk_slide = index + 1;
                    cx.notify();
                })))
        };
        Self::notice_card(window, t)
            .relative()
            .child(
                Button::new("full-disk-dismiss")
                    .ghost()
                    .icon_xs()
                    .icon(icon("close"))
                    .absolute()
                    .top_1p5()
                    .right_1p5()
                    .on_click(cx.listener(|this, _, _, cx| this.dismiss_full_disk_tip(cx))),
            )
            .children(self.shell.full_disk_images.get(index).map(|image| {
                // `mt-5 aspect-[7/6] w-full rounded-md bg-muted object-contain`.
                div()
                    .mt_5()
                    .w(width)
                    .h(width * (6. / 7.))
                    .rounded(zpx(theme::RADIUS_MD))
                    .overflow_hidden()
                    .bg(hex(t.bg_hover))
                    .child(img(image.clone()).size_full().object_fit(gpui::ObjectFit::Contain))
            }))
            .child(texts)
            .child(div().flex().flex_row().items_center().justify_between().gap_2().child(dots).child(actions))
            .into_any_element()
    }

    /// `DesktopUpdateNotice`.
    fn render_update_notice(&self, window: &gpui::Window, t: &Tokens, cx: &mut Context<Self>) -> Option<AnyElement> {
        if !self.caps().desktop_updates {
            return None;
        }
        let status = &self.settings.updates.status;
        let version = status.version.clone().unwrap_or_else(|| "null".into());
        let (title, detail) = match status.phase.as_str() {
            "available" => (format!("Noop {version} is available"), "Download it now and install when you are ready.".to_string()),
            "downloading" => (format!("Downloading Noop {version}"), format!("{}% complete", status.percent.unwrap_or(0.).round())),
            "ready" => (format!("Noop {version} is ready"), "Installing restarts Noop after the local runtime stops safely.".to_string()),
            "installing" => (format!("Installing Noop {version}"), "Stopping the local runtime before restart…".to_string()),
            "error" if status.version.is_some() => {
                (format!("Noop {version} update paused"), status.message.clone().unwrap_or_else(|| "The update could not continue.".into()))
            }
            _ => return None,
        };
        let action: Option<(&'static str, &'static str)> = match status.phase.as_str() {
            "available" => Some(("Download update", "desktop:download-update")),
            "ready" => Some(("Install and restart", "desktop:install-update")),
            "error" => Some(("Check again", "desktop:check-for-update")),
            _ => None,
        };
        let percent = status.percent.unwrap_or(0.).clamp(0., 100.) as f32;
        Some(
            Self::notice_card(window, t)
                .child(Self::notice_text(title, detail, t))
                .when(status.phase == "downloading", |d| {
                    // `Progress`: `h-2 rounded-full bg-line-soft`, the indicator in the primary color.
                    d.child(
                        div()
                            .h_2()
                            .w_full()
                            .rounded_full()
                            .overflow_hidden()
                            .bg(hex(t.line_soft))
                            .child(div().h_full().w(gpui::relative(percent / 100.)).bg(hex(t.coral))),
                    )
                })
                .children(action.map(|(label, channel)| {
                    div().flex().flex_row().justify_end().child(Button::new("update-notice-action").sm().label(label).on_click(cx.listener(move |this, _, _, cx| {
                        let host = this.host.clone();
                        let task = cx.spawn(async move |_, _| {
                            let _ = host.desktop_invoke(channel, Vec::new()).await;
                        });
                        this._tasks.push(task);
                    })))
                }))
                .into_any_element(),
        )
    }

    // ---- header status line ----

    /// `threadStatus` (local).
    pub(crate) fn thread_status_text(&self) -> &'static str {
        let blockers = &self.chat.meta.blockers;
        if blockers.iter().any(|b| b == "approval") {
            return "Approval required";
        }
        if blockers.iter().any(|b| b == "userInput") {
            return "Input required";
        }
        match self.shell.thread_state.as_str() {
            "active" => return "Running locally",
            "systemError" => return "Needs attention",
            _ => {}
        }
        match self.turns.iter().filter(|t| !crate::transcript::is_empty_stopped_turn(t)).last().map(|t| t.status.as_str()) {
            Some("failed") => "Failed",
            Some("interrupted") => "Interrupted",
            Some("cancelled") => "Cancelled",
            Some("completed") => "Completed",
            _ => "Ready",
        }
    }

    /// `accountLabel`.
    pub(crate) fn account_label(&self, account_ref: &str) -> String {
        let statuses = &self.settings.accounts.statuses;
        if let Some(id) = account_ref.strip_prefix("claude:") {
            let found = statuses.claude.as_ref().and_then(|s| s.accounts.iter().find(|a| a.account_ref == id));
            return found.and_then(|a| a.label.clone().or_else(|| a.email.clone())).unwrap_or_else(|| "Claude CLI".into());
        }
        if account_ref == "opencode:copilot" || account_ref.starts_with("copilot:") {
            return "GitHub Copilot".into();
        }
        if let Some(agent) = account_ref.strip_prefix("agent:") {
            return agent.into();
        }
        let Some(account) = statuses.codex.as_ref().and_then(|s| s.accounts.iter().find(|a| a.account_ref == account_ref)) else {
            return account_ref.into();
        };
        // `codexProfileLabel`.
        match account.kind.as_str() {
            "noop" => account.email.as_ref().map_or_else(|| "Noop".into(), |e| format!("Noop · {e}")),
            "byok" => "Codex · OpenAI API key".into(),
            _ => {
                let (tier, label) = crate::accounts_model::codex_account_badge(account);
                let sign_in = if tier == "unknown" { "ChatGPT".to_string() } else { format!("ChatGPT {label}") };
                format!("Codex · {sign_in} · {}", account.email.as_deref().unwrap_or(&account.account_ref))
            }
        }
    }

    // ---- BotPickerRow ----

    /// `pickBotForNewChat`: starts a chat with the bot; an empty chat it replaces is closed after.
    pub fn pick_bot_for_new_chat(&mut self, bot_id: String, cx: &mut Context<Self>) {
        let current_bot = self.selected.as_deref().and_then(|s| self.sidebar.bot_of_thread(s)).map(|b| b.bot_id.clone());
        if self.selected.is_some() && current_bot.as_deref() == Some(bot_id.as_str()) {
            return;
        }
        let replaced = self.selected.clone().filter(|_| self.turns.is_empty());
        self.shell.picking_bot = Some(bot_id.clone());
        self.chat.error = None;
        cx.notify();
        let host = self.host.clone();
        let model_ref = self.sidebar.bot(&bot_id).and_then(|b| b.model_ref.clone());
        let task = cx.spawn(async move |this, cx| {
            let result = host.start_bot_thread(&bot_id, model_ref.as_deref()).await;
            let _ = this.update(cx, |this, cx| {
                this.shell.picking_bot = None;
                match result {
                    Ok(thread_id) => {
                        this.selected_bot = Some(bot_id);
                        this.load_sidebar(cx);
                        this.open_thread(thread_id, cx);
                        if let Some(old) = replaced {
                            this.close_thread_id(old, cx);
                        }
                    }
                    Err(error) => this.chat.error = Some(format!("Could not start a chat with the bot: {error:#}")),
                }
                cx.notify();
            });
        });
        self._tasks.push(task);
    }

    /// `quickCreateBot`: a bot named after the agent, then its chat.
    fn quick_create_bot(&mut self, agent_id: String, name: String, cx: &mut Context<Self>) {
        self.shell.quick_creating = Some(agent_id.clone());
        self.shell.quick_create_error = None;
        cx.notify();
        let host = self.host.clone();
        let task = cx.spawn(async move |this, cx| {
            let result = host.request("bot/create", json!({ "input": { "name": name, "harness": agent_id, "createdBy": "user" } })).await;
            let _ = this.update(cx, |this, cx| {
                this.shell.quick_creating = None;
                match result.and_then(|v| Ok(serde_json::from_value::<noop_client::protocol::Bot>(v)?)) {
                    Ok(bot) => this.pick_bot_for_new_chat(bot.bot_id, cx),
                    Err(error) => this.shell.quick_create_error = Some(format!("{error:#}")),
                }
                cx.notify();
            });
        });
        self._tasks.push(task);
    }

    fn open_bot_profile(&mut self, bot_id: Option<String>, cx: &mut Context<Self>) {
        self.sidebar_ui.page = crate::sidebar_view::Page::Bots;
        self.bots_ui.detail = bot_id;
        self.bots_ui.memory_tab = false;
        cx.notify();
    }

    pub(crate) fn render_bot_picker(&self, t: &Tokens, cx: &mut Context<Self>) -> AnyElement {
        let bots = &self.sidebar.bots;
        let disabled = self.shell.picking_bot.is_some() || self.busy();
        let new_bot = Button::new("picker-new-bot").sm().label("New bot").on_click(cx.listener(|this, _, window, cx| {
            this.open_bot_editor(None, crate::bots_view::CreatedFrom::Sidebar(None), window, cx);
        }));
        if bots.is_empty() {
            let agents: Vec<(String, String)> = self
                .settings
                .accounts
                .statuses
                .local_agents
                .as_ref()
                .map(|s| s.agents.iter().filter(|a| a.availability == "detected" && a.managed).map(|a| (a.id.clone(), a.name.clone())).collect())
                .unwrap_or_default();
            let creating = self.shell.quick_creating.is_some();
            let mut quick = div().flex().flex_row().flex_wrap().justify_center().gap_1p5();
            for (id, name) in agents.iter().cloned() {
                let off = disabled || creating;
                let text = hex(t.text);
                quick = quick.child(
                    div()
                        .id(SharedString::from(format!("picker-quick-{id}")))
                        .h_8()
                        .flex()
                        .flex_row()
                        .items_center()
                        .gap_1p5()
                        .px_2()
                        .rounded(zpx(theme::RADIUS_LG))
                        .border_1()
                        .border_color(hex(t.line))
                        .bg(hex(t.bg_raised))
                        .t_xs()
                        .font_weight(gpui::FontWeight::MEDIUM)
                        .text_color(hex(t.text_secondary))
                        .child(harness_mark(&id, 20., hex(t.text), hex(t.bg_panel)))
                        .child(name.clone())
                        .map(|d| {
                            if off {
                                d.opacity(0.6)
                            } else {
                                d.cursor_pointer().hover(move |s| s.text_color(text)).on_click(cx.listener(move |this, _, _, cx| this.quick_create_bot(id.clone(), name.clone(), cx)))
                            }
                        }),
                );
            }
            return div()
                .flex()
                .flex_col()
                .items_center()
                .gap_3()
                .child(
                    div()
                        .flex()
                        .flex_col()
                        .gap_1()
                        .child(div().t_base().font_weight(gpui::FontWeight::MEDIUM).text_color(hex(t.text)).child("Create your first bot"))
                        .child(div().max_w(zpx(360.)).t_sm().text_color(hex(t.muted)).child("Every chat is with a bot. Pick the agent it runs on, then start chatting.")),
                )
                .when(!agents.is_empty(), |d| d.child(quick))
                .children(self.shell.quick_create_error.clone().map(|e| div().text_size(zpx(11.)).text_color(hex(t.danger)).child(e)))
                .child(new_bot)
                .into_any_element();
        }
        let chosen_id = self.shell.picking_bot.clone().or_else(|| self.selected.as_deref().and_then(|s| self.sidebar.bot_of_thread(s)).map(|b| b.bot_id.clone()));
        let mut rows = div().flex().flex_col().gap_0p5();
        for bot in bots {
            let chosen = chosen_id.as_deref() == Some(bot.bot_id.as_str());
            let starting = self.shell.picking_bot.as_deref() == Some(bot.bot_id.as_str());
            let intro = bot.intro.as_deref().map(str::trim).filter(|s| !s.is_empty()).map(str::to_string);
            let (hover_bg, text) = (hex(t.bg_hover).opacity(0.6), hex(t.text));
            let id = bot.bot_id.clone();
            let button = div()
                .id(SharedString::from(format!("picker-bot-{}", bot.bot_id)))
                .flex_1()
                .min_w_0()
                .min_h(zpx(48.))
                .flex()
                .flex_row()
                .items_center()
                .gap_4()
                .px_3()
                .py_2()
                .rounded(zpx(theme::RADIUS_XL))
                .text_color(if chosen { hex(t.text) } else { hex(t.text_secondary) })
                .map(|d| {
                    if disabled {
                        d.when(!starting, |d| d.opacity(0.6))
                    } else {
                        d.cursor_pointer().hover(move |s| s.text_color(text)).on_click(cx.listener(move |this, _, _, cx| this.pick_bot_for_new_chat(id.clone(), cx)))
                    }
                })
                .child(
                    // A fixed share for the name so the intros line up down the list.
                    div()
                        .flex_none()
                        .w(gpui::relative(0.36))
                        .min_w_0()
                        .flex()
                        .flex_row()
                        .items_center()
                        .gap_2p5()
                        .child(crate::assets::bot_record_avatar(bot, 24., hex(t.text), hex(t.bg_panel)))
                        .child(div().min_w_0().overflow_hidden().whitespace_nowrap().text_ellipsis().t_sm().font_weight(gpui::FontWeight::MEDIUM).child(bot.name.clone())),
                )
                .children(intro.clone().map(|intro| {
                    div()
                        .flex_1()
                        .min_w_0()
                        .t_xs()
                        .line_height(gpui::relative(1.375))
                        .text_color(hex(t.muted))
                        .line_clamp(2).text_ellipsis()
                        .child(intro)
                }))
                .when(starting, |d| d.child(div().ml_auto().flex_none().text_color(hex(t.muted)).child(spin(icon("loader-circle").size(zpx(14.)), "picker-starting"))));
            let add_intro = intro.is_none().then(|| {
                let id = bot.bot_id.clone();
                Button::new(SharedString::from(format!("picker-intro-{}", bot.bot_id)))
                    .ghost()
                    .xs()
                    .mr_2()
                    .icon(icon("plus"))
                    .label("Add intro")
                    .on_click(cx.listener(move |this, _, _, cx| this.open_bot_profile(Some(id.clone()), cx)))
            });
            rows = rows.child(
                div()
                    .flex()
                    .flex_row()
                    .items_center()
                    .rounded(zpx(theme::RADIUS_XL))
                    .map(|d| if chosen { d.bg(theme::hexa(t.coral_soft).opacity(0.4)) } else { d.hover(move |s| s.bg(hover_bg)) })
                    .child(button)
                    .children(add_intro),
            );
        }
        div()
            .w_full()
            .max_w(zpx(560.))
            .flex()
            .flex_col()
            .gap_2()
            .text_left()
            .child(div().px_3().t_sm().font_weight(gpui::FontWeight::MEDIUM).text_color(hex(t.muted)).child("Talk to"))
            .child(rows)
            .child(
                div().child(
                    Button::new("picker-manage")
                        .ghost()
                        .sm()
                        .h_8()
                        .px_3()
                        .t_xs()
                        .label("Manage bots")
                        .on_click(cx.listener(|this, _, _, cx| this.open_bot_profile(None, cx))),
                ),
            )
            .into_any_element()
    }
}
