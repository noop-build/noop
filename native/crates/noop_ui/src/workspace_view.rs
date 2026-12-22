//! The conversation header (`ConversationWorkspace.tsx`), the empty state with the
//! attention card (`WorkspaceAttentionCard.tsx`), the assistant message action bar
//! (`AssistantHoverActionBar`), the token usage dialog (`TurnUsageAction.tsx`), the
//! handoff dialog (`HandoffDialog.tsx`), and fork / close / handoff (`DesktopApp.tsx`).

use crate::theme::TextSize as _;
use crate::scrollbar::Scrollbars as _;
use crate::theme::zpx;
use std::collections::{HashMap, HashSet};

use gpui::{
    AnyElement, AppContext as _, Context, Entity, InteractiveElement as _, IntoElement, ParentElement as _, SharedString,
    StatefulInteractiveElement as _, Styled as _, Window, div, prelude::FluentBuilder as _, };
use gpui_component::input::{Enter, Textarea, TextareaState};
use noop_client::{
    host::unique_id,
    protocol::{LineageRecord, Party, Team, TokenUsage, Turn},
};
use serde_json::{Value, json};
use web_time::{Duration, Instant};

use crate::{
    NoopApp,
    assets::{harness_mark, icon},
    controls::{Button, TsInput as _},
    dialog::modal,
    attention::{self, AttentionSummary},
    composer_model::format_model_token_count,
    handoff::{self, ForkGraph},
    theme::{self, Tokens, hex, hexa},
};

/// How long "Copy" shows "Copied".
const COPIED_FOR: Duration = Duration::from_millis(1500);

pub struct HandoffDialog {
    pub from_thread_id: String,
    pub from_thread_title: String,
    pub from_turn_id: Option<String>,
    pub to_bot: Option<String>,
    pub prompt: Entity<TextareaState>,
    pub submitting: bool,
}

/// The assistant message that carries its turn's action bar.
#[derive(Clone)]
pub(crate) struct ResponseActions {
    pub item_id: String,
    pub turn_id: String,
    pub latest: bool,
}

impl NoopApp {
    /// Back to no chat selected (after closing or deleting it).
    pub fn clear_selection(&mut self, cx: &mut Context<Self>) {
        self.watch = None;
        self._watch_task = None;
        self.selected = None;
        self.selected_title.clear();
        self.turns.clear();
        self.markdown.clear();
        self.approvals.clear();
        self.user_inputs.clear();
        self.warnings.clear();
        self.list.reset(0);
        self.chat.reset_for_thread();
        self.shell.thread_state.clear();
        self.shell.account_ref = None;
        cx.notify();
    }

    fn workspace_failed(&mut self, error: anyhow::Error, cx: &mut Context<Self>) {
        self.chat.error = Some(format!("{error:#}"));
        cx.notify();
    }

    /// `handleForkConversation`: `thread/fork` (after `thread/resume` if the first try
    /// fails), then `orchestration/record-lineage` as a sibling of the source, then opens it.
    pub fn fork_thread(&mut self, source: String, from_turn: Option<String>, cx: &mut Context<Self>) {
        if !self.caps().thread_fork {
            return;
        }
        let host = self.host.clone();
        let open_threads: HashMap<String, Option<String>> =
            self.sidebar.chats.iter().map(|c| (c.thread_id.clone(), c.forked_from_thread_id.clone())).collect();
        let task = cx.spawn(async move |this, cx| {
            let result: anyhow::Result<String> = async {
                let thread = host.read_thread(&source).await?;
                let mut snapshot = host.request("orchestration/snapshot", json!({})).await?;
                let lineage: HashMap<String, LineageRecord> = serde_json::from_value(snapshot["lineage"].take()).unwrap_or_default();
                let parties: Vec<Party> = serde_json::from_value(snapshot["parties"].take()).unwrap_or_default();
                let teams: Vec<Team> = serde_json::from_value(snapshot["teams"].take()).unwrap_or_default();
                let parent = handoff::resolve_fork_parent_thread_id(
                    &source,
                    &ForkGraph { open_threads: &open_threads, lineage: &lineage, parties: &parties, teams: &teams },
                );
                let fork_params = || {
                    let mut params = json!({ "threadId": source, "idempotencyKey": unique_id("fork") });
                    if let Some(turn) = &from_turn {
                        params["fromTurnId"] = json!(turn);
                    }
                    params
                };
                let result = match host.request("thread/fork", fork_params()).await {
                    Ok(result) => result,
                    Err(_) => {
                        host.request("thread/resume", json!({ "threadId": source, "idempotencyKey": unique_id("resume") })).await?;
                        host.request("thread/fork", fork_params()).await?
                    }
                };
                let new_id = result["threadId"].as_str().unwrap_or_default().to_string();
                anyhow::ensure!(!new_id.is_empty(), "thread/fork returned no threadId");
                let summary = handoff::build_thread_handoff_summary(&thread, from_turn.as_deref());
                host.request(
                    "orchestration/record-lineage",
                    json!({
                        "threadId": new_id,
                        "projectId": thread.project_id,
                        "parentThreadId": parent,
                        "relation": "fork",
                        "forkedFromThreadId": source,
                        "forkedFromTurnId": from_turn,
                        "handoffSummary": if summary.is_empty() { Value::Null } else { json!(summary) },
                        "handoffSummaryConsumed": summary.is_empty(),
                    }),
                )
                .await?;
                Ok(new_id)
            }
            .await;
            let _ = this.update(cx, |this, cx| match result {
                Ok(id) => {
                    this.load_sidebar(cx);
                    this.open_thread(id, cx);
                }
                Err(error) => this.workspace_failed(error, cx),
            });
        });
        self._tasks.push(task);
    }

    /// The header's Close: `thread/close`, then no chat is selected.
    pub fn close_thread(&mut self, cx: &mut Context<Self>) {
        let Some(id) = self.selected.clone() else { return };
        self.close_thread_id(id, cx);
    }

    /// `workspace.close(threadId)` (the header, and a Canvas card's Close): the selected chat is
    /// deselected.
    pub fn close_thread_id(&mut self, id: String, cx: &mut Context<Self>) {
        let host = self.host.clone();
        let task = cx.spawn(async move |this, cx| {
            let result = host.request("thread/close", json!({ "threadId": id, "idempotencyKey": unique_id("close") })).await;
            let _ = this.update(cx, |this, cx| match result {
                Ok(_) => {
                    if this.selected.as_deref() == Some(id.as_str()) {
                        this.clear_selection(cx);
                    }
                    this.load_sidebar(cx);
                }
                Err(error) => this.workspace_failed(error, cx),
            });
        });
        self._tasks.push(task);
    }

    /// `onRequestHandoff`: opens the dialog for the selected chat.
    pub fn open_handoff(&mut self, from_turn: Option<String>, window: &mut Window, cx: &mut Context<Self>) {
        let Some(from) = self.selected.clone() else { return };
        self.open_handoff_for(from, from_turn, window, cx);
    }

    /// `openHandoffDialogForThread` (the header, the sidebar's "Assign to agent", a Canvas card).
    pub fn open_handoff_for(&mut self, from: String, from_turn: Option<String>, window: &mut Window, cx: &mut Context<Self>) {
        let chat = self.sidebar.chat(&from);
        let title = chat
            .map(|c| self.sidebar.title_of(c))
            .filter(|t| !t.trim().is_empty())
            .or_else(|| (self.selected.as_deref() == Some(from.as_str()) && !self.selected_title.trim().is_empty()).then(|| self.selected_title.clone()))
            .unwrap_or_else(|| "Current conversation".into());
        // `defaultBotId`: the selected chat's bot, else the first bot.
        let to_bot = self
            .selected
            .as_deref()
            .and_then(|s| self.sidebar.bot_of_thread(s))
            .map(|b| b.bot_id.clone())
            .or_else(|| self.sidebar.bots.first().map(|b| b.bot_id.clone()));
        let prompt = cx.new(|cx| {
            TextareaState::new(window, cx).auto_grow(5, 30)
        });
        self.handoff = Some(HandoffDialog {
            from_thread_id: from,
            from_thread_title: title,
            from_turn_id: from_turn,
            to_bot,
            prompt,
            submitting: false,
        });
        cx.notify();
    }

    /// `handleHandoffSubmit`: `orchestration/handoff`, then opens the child chat.
    pub fn submit_handoff(&mut self, cx: &mut Context<Self>) {
        let Some(dialog) = self.handoff.as_mut() else { return };
        let Some(bot_id) = dialog.to_bot.clone() else { return };
        if dialog.submitting {
            return;
        }
        dialog.submitting = true;
        let prompt = dialog.prompt.read(cx).value().trim().to_string();
        let (from, from_turn) = (dialog.from_thread_id.clone(), dialog.from_turn_id.clone());
        let host = self.host.clone();
        cx.notify();
        let task = cx.spawn(async move |this, cx| {
            let result: anyhow::Result<String> = async {
                let thread = host.read_thread(&from).await?;
                let summary = handoff::build_thread_handoff_summary(&thread, from_turn.as_deref());
                let params = json!({
                    "fromThreadId": from,
                    "fromTurnId": from_turn,
                    "fromSummary": summary,
                    "botId": bot_id,
                    "prompt": prompt,
                });
                let result = host.request("orchestration/handoff", params).await?;
                result["threadId"].as_str().map(str::to_string).ok_or_else(|| anyhow::anyhow!("orchestration/handoff returned no threadId"))
            }
            .await;
            let _ = this.update(cx, |this, cx| match result {
                Ok(id) => {
                    this.handoff = None;
                    this.load_sidebar(cx);
                    this.open_thread(id, cx);
                    // The new child shows in the Canvas.
                    if this.caps().canvas {
                        this.select_right_tab(crate::right_sidebar_view::Tab::Canvas, cx);
                        this.set_right_open(true, cx);
                    }
                }
                Err(error) => {
                    if let Some(dialog) = this.handoff.as_mut() {
                        dialog.submitting = false;
                    }
                    this.workspace_failed(error, cx);
                }
            });
        });
        self._tasks.push(task);
    }

    // ---- derived state ----

    pub fn attention_summary(&self) -> AttentionSummary {
        let approvals: HashSet<String> =
            self.approvals.iter().filter(|a| a.status == "pending").map(|a| a.thread_id.clone()).collect();
        let inputs: HashSet<String> =
            self.pending_user_inputs().iter().map(|r| r.thread_id.clone()).collect();
        let sidebar = &self.sidebar;
        let resolve = |c: &noop_client::host::ChatSummary| sidebar.bot(&c.bot_id).and_then(|b| b.harness.clone());
        attention::derive_attention_summary(&attention::AttentionInput {
            threads: &self.sidebar.chats,
            current_thread_id: self.selected.as_deref(),
            workers: &self.sidebar.worker_by_thread,
            pending_approval_threads: &approvals,
            pending_input_threads: &inputs,
            default_agent_id: self.harness().as_deref().unwrap_or("codex"),
            resolve_agent: &resolve,
            uncommitted_file_count: self.desktop_project.dirty_count,
        })
    }

    // ---- rendering ----

    pub(crate) fn render_header(&mut self, cx: &mut Context<Self>) -> AnyElement {
        let t = theme::active(cx);
        let caps = self.caps();
        let has_thread = self.selected.is_some();
        let busy = self.busy();
        let active = self.is_active();
        // `headerIdentity`: only for a selected chat that belongs to a bot.
        let bot = self.selected.as_deref().and_then(|id| self.sidebar.bot_of_thread(id)).cloned();
        let title = match self.selected.as_deref().and_then(|id| self.sidebar.chat(id)) {
            Some(chat) => self.sidebar.title_of(chat),
            None => self.selected_title.clone(),
        };
        // The header's container queries: the status line hides below 48rem, its account text below 56rem.
        let header_width = self.shell.header_width.get();
        let mut left = div().flex_1().min_w_0().flex().flex_row().gap_2().items_center().overflow_hidden();
        if has_thread {
            left = left
                .child(harness_mark(self.harness().as_deref().unwrap_or(""), 18., hex(t.text), hex(t.bg_panel)))
                .child(
                    div()
                        .min_w(zpx(64.))
                        .flex_shrink(10.)
                        .overflow_hidden()
                        .whitespace_nowrap()
                        .text_ellipsis()
                        .text_size(zpx(13.5))
                        .font_weight(gpui::FontWeight::SEMIBOLD)
                        .child(if title.trim().is_empty() { "New thread".to_string() } else { title }),
                );
        }
        // `BotChatChip`: opens the bot's profile on the Bots page.
        if let Some(bot) = &bot {
            let bot_id = bot.bot_id.clone();
            let tooltip: SharedString = format!("Talking to {} — open bot", bot.name).into();
            let (line, hover_bg) = (hex(t.line), hex(t.bg_hover).opacity(0.6));
            left = left.child(
                div()
                    .id("conversation-bot-chip")
                    .on_mouse_down(gpui::MouseButton::Left, crate::sidebar_view::take_press)
                    .flex_shrink(1.)
                    .min_w_0()
                    .flex()
                    .flex_row()
                    .gap_1p5()
                    .items_center()
                    .py_0p5()
                    .pl_0p5()
                    .pr_2()
                    .rounded_full()
                    .border_1()
                    .border_color(hex(t.line_soft))
                    .bg(hex(t.bg_inset))
                    .text_size(zpx(11.5))
                    .font_weight(gpui::FontWeight::MEDIUM)
                    .text_color(hex(t.text))
                    .cursor_pointer()
                    .hover(move |s| s.border_color(line).bg(hover_bg))
                    .tooltip(move |window, cx| gpui_component::tooltip::Tooltip::new(tooltip.clone()).build(window, cx))
                    .child({
                        // `running={selectedThread.status.state === 'active'}`, `ring={running}`.
                        let running = self.shell.thread_state == "active";
                        let motion = self.avatar_motion(format!("av-chip-{bot_id}"), running, running);
                        crate::assets::bot_record_avatar_motion(bot, 18., hex(t.text), hex(t.bg_panel), &motion, cx.reduce_motion())
                    })
                    .child(div().max_w(zpx(12. * 7.)).min_w_0().overflow_hidden().whitespace_nowrap().text_ellipsis().child(bot.name.clone()))
                    .on_click(cx.listener(move |this, _, _, cx| {
                        this.sidebar_ui.page = crate::sidebar_view::Page::Bots;
                        this.bots_ui.detail = Some(bot_id.clone());
                        this.bots_ui.memory_tab = false;
                        cx.notify();
                    })),
            );
        }
        if header_width >= 768. {
            let account = self.shell.account_ref.clone().filter(|_| has_thread && header_width >= 896.).map(|a| self.account_label(&a));
            left = left.child(
                div()
                    .min_w_0()
                    .flex_shrink(3.)
                    .flex()
                    .flex_row()
                    .items_center()
                    .gap_1()
                    .overflow_hidden()
                    .whitespace_nowrap()
                    .text_size(zpx(11.))
                    .text_color(hex(t.muted))
                    .when(has_thread, |d| d.child("·"))
                    .child(div().min_w_0().overflow_hidden().text_ellipsis().child(if has_thread { self.thread_status_text() } else { "Multi-agent workspace" }))
                    .children(account.map(|a| div().min_w_0().overflow_hidden().text_ellipsis().child(format!("({a})")))),
            );
        }
        let mut right = div().flex_none().flex().flex_row().gap_1().items_center();
        right = right.children(self.crew_pill(cx));
        if active {
            let (danger_soft, danger) = (hexa(t.danger_soft), hex(t.danger));
            right = right.child(
                Button::new("desktop-interrupt")
                    .ghost()
                    .sm()
                    .hover(move |s| s.bg(danger_soft).text_color(danger))
                    .icon(icon("square-fill"))
                    .icon_size(13.)
                    .label("Stop")
                    .disabled(busy)
                    .on_click(cx.listener(|this, _, _, cx| this.stop(cx))),
            );
        }
        if caps.handoff {
            right = right.child(
                Button::new("header-handoff")
                    .ghost()
                    .icon_sm()
                    .icon_size(15.)
                    .icon(icon("arrow-right-left"))
                    .tooltip("Hand off to child agent")
                    .disabled(!has_thread || busy)
                    .on_click(cx.listener(|this, _, window, cx| this.open_handoff(None, window, cx))),
            );
        }
        if caps.thread_fork {
            right = right.child(
                Button::new("header-fork")
                    .ghost()
                    .icon_sm()
                    .icon_size(16.)
                    .icon(icon("git-fork"))
                    .tooltip("Fork thread (new sibling)")
                    .disabled(!has_thread || busy)
                    .on_click(cx.listener(|this, _, _, cx| {
                        if let Some(id) = this.selected.clone() {
                            this.fork_thread(id, None, cx);
                        }
                    })),
            );
        }
        // `onReview`: a local chat with a project root opens "Review changes"; any other chat
        // confirms the inline `review/start` (`open_review`).
        let local_bot = self.selected.as_deref().and_then(|t| self.sidebar.bot_of_thread(t)).is_some();
        if self.selected.is_some() && (caps.review_start || (caps.review_run && local_bot)) {
            right = right.child(
                Button::new("header-review")
                    .ghost()
                    .icon_sm()
                    .icon_size(16.)
                    .icon(icon("sliders-horizontal"))
                    .tooltip("Review changes")
                    .disabled(!has_thread || busy)
                    .on_click(cx.listener(|this, _, window, cx| this.open_review(window, cx))),
            );
        }
        if caps.thread_close {
            right = right.child(
                Button::new("header-close")
                    .ghost()
                    .icon_sm()
                    .icon_size(17.)
                    .icon(icon("close"))
                    .tooltip("Close thread")
                    .disabled(!has_thread || active || busy)
                    .on_click(cx.listener(|this, _, _, cx| this.close_thread(cx))),
            );
        }
        right = right.child({
            let bounds = self.classic_bounds.clone();
            div().on_children_prepainted(move |b, _, _| bounds.set(b.first().copied())).child(
                // Icon only, so the TS header keeps its room (title and bot chip).
                Button::new("switch-to-classic")
                    .ghost()
                    .icon_sm()
                    .icon(icon("external-link"))
                    .tooltip("Switch to classic UI")
                    .on_click(cx.listener(|this, _, _, cx| this.switch_to_classic(cx))),
            )
        });
        // `headerActions`: "Open right sidebar" while it is closed, last in the row.
        right = right.children(self.open_right_sidebar_button(cx));
        let measure = {
            let (cell, entity) = (self.shell.header_width.clone(), cx.entity_id());
            gpui::canvas(
                move |bounds, _, cx| {
                    let width = f32::from(bounds.size.width) / theme::ZOOM;
                    let band = |w: f32| (w >= 768.) as u8 + (w >= 896.) as u8;
                    if band(cell.replace(width)) != band(width) {
                        cx.notify(entity);
                    }
                },
                |_, _, _, _| {},
            )
            .absolute()
            .size_full()
        };
        div()
            .id("conversation-header")
            .relative()
            .child(measure)
            .h(zpx(44.))
            .flex_none()
            .on_mouse_down(gpui::MouseButton::Left, crate::sidebar_view::titlebar_mouse_down)
            .px_5()
            .flex()
            .flex_row()
            .gap_3()
            .items_center()
            .border_b_1()
            .border_color(hex(t.line_soft))
            .child(left)
            .child(right)
            .into_any_element()
    }

    /// `conversation-empty-state`: the bot picker (`emptyStateExtra`), then the attention card.
    pub(crate) fn render_empty_state(&mut self, cx: &mut Context<Self>) -> AnyElement {
        let t = theme::active(cx);
        let summary = self.attention_summary();
        let mut section = div().w_full().max_w(zpx(640.)).mx_auto().min_h_full().flex().flex_col().items_center().justify_center().px_6().py_10().text_center();
        section = section.child(self.render_bot_picker(&t, cx));
        if summary.has_content() {
            section = section.child(self.render_attention_card(&summary, &t, cx));
        }
        div().id("conversation-empty-scroll").flex_1().min_h_0().overflow_y_scroll().flex().flex_col().child(section).scrollbars().into_any_element()
    }

    fn render_attention_card(&self, summary: &AttentionSummary, t: &Tokens, cx: &mut Context<Self>) -> AnyElement {
        let waiting = !summary.waiting.is_empty();
        let sessions = if waiting { &summary.waiting } else { &summary.working };
        let more_label = if waiting { &summary.more_waiting_label } else { &summary.more_working_label };
        let mut card = div()
            .w_full()
            .max_w(zpx(400.))
            .mt_6()
            .px_4()
            .py_3()
            .flex()
            .flex_col()
            .gap_1p5()
            .rounded(zpx(theme::RADIUS_XL))
            .border_1()
            .border_color(hex(t.line).opacity(0.8))
            .bg(hex(t.bg_raised).opacity(0.75))
            .shadow(theme::shadow_2xs())
            .text_left();
        let row_hover = hex(t.text).opacity(0.06);
        if let Some(primary) = sessions.first() {
            card = card.child(
                div()
                    .id("attention-primary")
                    .mx(zpx(-8.))
                    .flex()
                    .flex_row()
                    .gap_2()
                    .items_center()
                    .px_2()
                    .py_1()
                    .rounded(zpx(theme::RADIUS_LG))
                    .cursor_pointer()
                    .hover(move |s| s.bg(row_hover))
                    .text_size(zpx(13.5))
                    .line_height(gpui::relative(1.375))
                    .child(
                        div()
                            .flex_none()
                            .font_weight(gpui::FontWeight::MEDIUM)
                            .text_color(hex(if primary.waiting { t.amber } else { t.mint }))
                            .child(if primary.waiting { "Waiting" } else { "Working" }),
                    )
                    .child(harness_mark(&primary.agent_id, 14., hex(t.text), hex(t.bg_panel)))
                    .child(div().min_w_0().overflow_hidden().whitespace_nowrap().text_ellipsis().font_weight(gpui::FontWeight::MEDIUM).text_color(hex(t.text)).child(primary.title.clone()))
                    .child(
                        div()
                            .flex_none()
                            .text_color(hex(t.muted))
                            .child(if primary.waiting { primary.reason.to_string() } else { primary.agent_short_name.clone() }),
                    )
                    .on_click({
                        let id = primary.thread_id.clone();
                        cx.listener(move |this, _, _, cx| this.open_thread(id.clone(), cx))
                    }),
            );
        }
        if let (Some(label), true) = (more_label, sessions.len() > 1) {
            let expanded = self.attention_expanded;
            let text = hex(t.text);
            card = card.child(
                div().flex().flex_row().child(
                    div()
                        .id("attention-more")
                        .mx(zpx(-8.))
                        .max_w_full()
                        .flex()
                        .flex_row()
                        .gap_1p5()
                        .items_center()
                        .px_2()
                        .py_1()
                        .rounded(zpx(theme::RADIUS_LG))
                        .cursor_pointer()
                        .text_color(hex(t.text).opacity(0.95))
                        .hover(move |s| s.bg(row_hover).text_color(text))
                        .text_size(zpx(13.5))
                        .line_height(gpui::relative(1.375))
                        .child(div().min_w_0().overflow_hidden().whitespace_nowrap().text_ellipsis().child(label.clone()))
                        .child(icon(if expanded { "chevron-up" } else { "chevron-down" }).size(zpx(14.)).flex_none().text_color(hex(t.muted)))
                        .on_click(cx.listener(|this, _, _, cx| {
                            this.attention_expanded = !this.attention_expanded;
                            cx.notify();
                        })),
                ),
            );
            if expanded {
                let mut list = div().mt_1().ml_1().pl_3().border_l_1().border_color(hex(t.line_soft)).flex().flex_col().gap_0p5();
                for session in sessions.iter().skip(1) {
                    list = list.child(
                        div()
                            .id(SharedString::from(format!("attention-{}", session.thread_id)))
                            .mx(zpx(-6.))
                            .flex()
                            .flex_row()
                            .gap_2()
                            .items_center()
                            .px_1p5()
                            .py_1()
                            .rounded(zpx(theme::RADIUS_MD))
                            .cursor_pointer()
                            .hover(move |s| s.bg(row_hover))
                            .text_size(zpx(12.5))
                            .line_height(gpui::relative(1.375))
                            .child(harness_mark(&session.agent_id, 14., hex(t.text), hex(t.bg_panel)))
                            .child(div().flex_1().min_w_0().overflow_hidden().whitespace_nowrap().text_ellipsis().font_weight(gpui::FontWeight::MEDIUM).text_color(hex(t.text)).child(session.title.clone()))
                            .child(div().flex_none().t_xs().text_color(hex(t.muted)).child(session.reason))
                            .on_click({
                                let id = session.thread_id.clone();
                                cx.listener(move |this, _, _, cx| this.open_thread(id.clone(), cx))
                            }),
                    );
                }
                card = card.child(list);
            }
        }
        // "Continue uncommitted work": Desktop's handler only focuses the composer.
        if summary.uncommitted_file_count > 0 {
            let n = summary.uncommitted_file_count;
            card = card.child(
                div()
                    .id("attention-uncommitted")
                    .mx(zpx(-8.))
                    .flex()
                    .flex_row()
                    .items_baseline()
                    .gap_2()
                    .px_2()
                    .py_1()
                    .rounded(zpx(theme::RADIUS_LG))
                    .cursor_pointer()
                    .hover(move |s| s.bg(row_hover))
                    .text_size(zpx(13.5))
                    .line_height(gpui::relative(1.375))
                    .child(div().text_color(hex(t.text)).child("Continue uncommitted work"))
                    .child(div().flex_none().text_color(hex(t.muted)).child(format!("{n} {}", if n == 1 { "file" } else { "files" })))
                    .on_click(cx.listener(|this, _, window, cx| this.focus_composer(window, cx))),
            );
        }
        card.into_any_element()
    }

    /// Which assistant message of turn `ix` carries the action bar: the last settled final
    /// answer that is visible without unfolding.
    pub(crate) fn response_actions(&self, ix: usize, turn: &Turn, latest_turn: bool) -> Option<ResponseActions> {
        let items = crate::transcript::turn_render_items(turn);
        let layout = crate::transcript::build_turn_fold_layout(&items, &turn.status, false);
        let running = crate::transcript::is_running_status(&turn.status);
        let visible = layout.chronological.iter().zip(&layout.folded).filter(|(_, folded)| running || !**folded).map(|(s, _)| s);
        let item_id = visible.rev().find_map(|segment| match segment {
            crate::transcript::Segment::Item(item) => match &item.body {
                noop_client::protocol::ItemBody::AgentMessage(m)
                    if m.phase.as_deref() != Some("commentary") && !crate::transcript::is_active(item) =>
                {
                    Some(item.item_id.clone())
                }
                _ => None,
            },
            _ => None,
        })?;
        let _ = ix;
        Some(ResponseActions { item_id, turn_id: turn.turn_id.clone(), latest: latest_turn })
    }

    /// Copy (with its "Copied" state), shared by the message bars.
    pub(crate) fn copy_button(&self, key: String, text: String, label: &'static str, cx: &mut Context<Self>) -> AnyElement {
        let copied = self.copied.as_ref().is_some_and(|(k, at)| *k == key && at.elapsed() < COPIED_FOR);
        Button::new(SharedString::from(format!("copy-{key}")))
            .ghost()
            .icon_sm()
            .size(zpx(24.))
            .icon(icon(if copied { "check" } else { "copy" }))
            .tooltip(if copied { "Copied" } else { label })
            .on_click(cx.listener(move |this, _, _, cx| {
                this.copy_text(text.clone(), cx);
                this.copied = Some((key.clone(), Instant::now()));
                cx.notify();
                let task = cx.spawn(async move |this, cx| {
                    cx.background_executor().timer(COPIED_FOR).await;
                    let _ = this.update(cx, |_, cx| cx.notify());
                });
                this._tasks.push(task);
            }))
            .into_any_element()
    }

    /// `AssistantHoverActionBar`: helpful / not helpful, copy, fork from here, hand off from
    /// here, and the turn's token usage (`usage`, on its last answer).
    pub(crate) fn render_response_bar(
        &self,
        item_id: &str,
        text: &str,
        actions: &ResponseActions,
        usage: bool,
        cx: &mut Context<Self>,
    ) -> AnyElement {
        let caps = self.caps();
        let busy = self.busy();
        let t = theme::active(cx);
        let group = SharedString::from(format!("msg-{item_id}"));
        let rating = self.feedback_rating(item_id);
        let mut bar = div().flex().flex_row().gap_0p5().items_center().text_color(cx_muted(cx));
        if !actions.latest && rating.is_none() {
            // `opacity-0 group-hover:opacity-100 group-focus-within:opacity-100`: the buttons stay
            // tab stops while transparent; a paint-time check notices focus inside the bar.
            let focus = self.transcript_ui.bar_focus.borrow_mut().entry(item_id.to_string()).or_insert_with(|| cx.focus_handle()).clone();
            let focused = self.transcript_ui.bar_focused.borrow().contains(item_id);
            let (set, key, view) = (self.transcript_ui.bar_focused.clone(), item_id.to_string(), cx.entity_id());
            let probe = focus.clone();
            bar = bar
                .track_focus(&focus)
                .when(!focused, |d| d.opacity(0.).group_hover(group, |s| s.opacity(1.)))
                .child(
                    gpui::canvas(
                        move |_, window, cx| {
                            let now = probe.contains_focused(window, cx);
                            let was = set.borrow().contains(&key);
                            if now != was {
                                if now { set.borrow_mut().insert(key.clone()) } else { set.borrow_mut().remove(&key) };
                                cx.notify(view);
                            }
                        },
                        |_, _, _, _| {},
                    )
                    .absolute()
                    .size_0(),
                );
        }
        for (target, icon_name, label) in [("up", "thumbs-up", "Helpful"), ("down", "thumbs-down", "Not helpful")] {
            let id = item_id.to_string();
            bar = bar.child(
                Button::new(SharedString::from(format!("feedback-{target}-{item_id}")))
                    .ghost()
                    .icon_sm()
                    .size(zpx(24.))
                    .icon(icon(icon_name))
                    .tooltip(label)
                    .when(rating.as_deref() == Some(target), |b| b.bg(hex(t.bg_hover)).text_color(hex(t.text)))
                    .on_click(cx.listener(move |this, _, _, cx| this.toggle_feedback(&id, target, cx))),
            );
        }
        bar = bar.child(self.copy_button(item_id.to_string(), text.to_string(), "Copy response", cx));
        if caps.thread_fork {
            let turn = actions.turn_id.clone();
            bar = bar.child(
                Button::new(SharedString::from(format!("fork-from-{item_id}")))
                    .ghost()
                    .icon_sm()
                    .size(zpx(24.))
                    .icon(icon("git-fork"))
                    .tooltip("Fork from here (new sibling)")
                    .disabled(busy)
                    .on_click(cx.listener(move |this, _, _, cx| {
                        if let Some(id) = this.selected.clone() {
                            this.fork_thread(id, Some(turn.clone()), cx);
                        }
                    })),
            );
        }
        if caps.handoff {
            let turn = actions.turn_id.clone();
            bar = bar.child(
                Button::new(SharedString::from(format!("handoff-from-{item_id}")))
                    .ghost()
                    .icon_sm()
                    .size(zpx(24.))
                    .icon(icon("arrow-right-left"))
                    .tooltip("Hand off from here (new child)")
                    .disabled(busy)
                    .on_click(cx.listener(move |this, _, window, cx| this.open_handoff(Some(turn.clone()), window, cx))),
            );
        }
        if usage {
            bar = bar.child(self.usage_button(&actions.turn_id, cx));
        }
        bar.into_any_element()
    }

    /// The message's rating (`noop.msg-feedback.<itemId>`, as the TS bar keeps it): "up", "down" or None.
    pub fn feedback_rating(&self, item_id: &str) -> Option<String> {
        use crate::notice_model::KeyValueStorage as _;
        self.chat.prefs.get_item(&format!("noop.msg-feedback.{item_id}")).filter(|v| v == "up" || v == "down")
    }

    /// `toggleRating`: the same rating again clears it. Kept locally only, as in TS (no request).
    pub fn toggle_feedback(&mut self, item_id: &str, target: &str, cx: &mut Context<Self>) {
        use crate::notice_model::KeyValueStorage as _;
        let key = format!("noop.msg-feedback.{item_id}");
        if self.feedback_rating(item_id).as_deref() == Some(target) {
            self.chat.prefs.remove_item(&key);
        } else {
            self.chat.prefs.set_item(&key, target);
        }
        cx.notify();
    }

    pub(crate) fn usage_button(&self, turn_id: &str, cx: &mut Context<Self>) -> AnyElement {
        let id = turn_id.to_string();
        Button::new(SharedString::from(format!("usage-{turn_id}")))
            .ghost()
            .icon_sm()
            .size(zpx(24.))
            .icon(icon("chart-no-axes-column"))
            .tooltip("Token usage for this turn")
            .on_click(cx.listener(move |this, _, _, cx| {
                this.usage_turn = Some(id.clone());
                this.shell.usage_calls_open = false;
                cx.notify();
            }))
            .into_any_element()
    }

    /// `TurnUsageAction`'s dialog.
    pub(crate) fn render_usage_dialog(&self, cx: &mut Context<Self>) -> Option<AnyElement> {
        let turn = self.turns.iter().find(|t| Some(&t.turn_id) == self.usage_turn.as_ref())?;
        let t = theme::active(cx);
        let whole = turn.usage_reports.iter().find(|r| r.scope == "turn");
        let calls: Vec<_> = turn.usage_reports.iter().filter(|r| r.scope == "modelCall").collect();
        let summary: Vec<&TokenUsage> = match whole {
            Some(r) => vec![&r.tokens],
            None => calls.iter().map(|r| &r.tokens).collect(),
        };
        let sum = |f: fn(&TokenUsage) -> u64| summary.iter().map(|u| f(u)).sum::<u64>();
        let columns: [(&str, fn(&TokenUsage) -> u64); 4] = [
            ("Uncached input", |u| u.input_tokens),
            ("Cache read", |u| u.cached_input_tokens),
            ("Cache write", |u| u.cache_write_input_tokens),
            ("Output", |u| u.output_tokens),
        ];
        let mut body = div().flex().flex_col().gap_4().t_xs();
        if summary.is_empty() {
            body = body.child(div().text_color(hex(t.muted)).child("Token usage has not been reported for this turn."));
        } else {
            let mut grid = div().flex().flex_row().gap_4().py_3().border_t_1().border_b_1().border_color(hex(t.line_soft));
            for (label, f) in columns {
                grid = grid.child(
                    div()
                        .flex_1()
                        .child(div().text_color(hex(t.muted)).child(label))
                        .child(div().mt_0p5().font_weight(gpui::FontWeight::MEDIUM).child(token_count(format!("usage-sum-{label}"), sum(f)))),
                );
            }
            body = body
                .child(
                    div()
                        .flex()
                        .flex_row()
                        .gap_1p5()
                        .items_end()
                        .child(div().text_size(zpx(24.)).font_weight(gpui::FontWeight::SEMIBOLD).child(token_count("usage-total".into(), sum(|u| u.total_tokens))))
                        .child(div().text_color(hex(t.muted)).child("tokens")),
                )
                .child(grid);
        }
        if !calls.is_empty() {
            // Cells: plain text, or a token count with its exact value as the tooltip (`TokenCount`).
            let row = |cells: Vec<AnyElement>, header: Option<bool>| {
                let mut r = div().flex().flex_row().gap_2().map(|d| match header {
                    Some(true) => d.font_weight(gpui::FontWeight::SEMIBOLD),
                    Some(false) => d.text_color(hex(t.muted)),
                    None => d,
                });
                for (ix, cell) in cells.into_iter().enumerate() {
                    r = r.child(div().when(ix == 0, |d| d.flex_1()).when(ix > 0, |d| d.w(zpx(64.)).flex().justify_end()).child(cell));
                }
                r
            };
            let text = |s: String| s.into_any_element();
            // `<details>`: "Model calls (N)", closed until clicked.
            let open = self.shell.usage_calls_open;
            let mut table = div().flex().flex_col().gap_1().child(
                div()
                    .id("usage-model-calls")
                    .flex()
                    .flex_row()
                    .items_center()
                    .gap_1()
                    .cursor_pointer()
                    .font_weight(gpui::FontWeight::MEDIUM)
                    .child(icon(if open { "chevron-down" } else { "chevron-right" }).size(zpx(12.)))
                    .child(format!("Model calls ({})", calls.len()))
                    .on_click(cx.listener(|this, _, _, cx| {
                        this.shell.usage_calls_open = !this.shell.usage_calls_open;
                        cx.notify();
                    })),
            );
            if open {
                let mut head = vec![text("Call".to_string())];
                head.extend(columns.iter().map(|(l, _)| text(l.to_string())));
                head.push(text("Total".into()));
                table = table.child(div().mt_2().flex().flex_col().gap_1().child(row(head, Some(true))).children(calls.iter().enumerate().map(|(i, call)| {
                    let mut cells = vec![text(if call.tools.is_empty() { format!("{}", i + 1) } else { format!("{} · {}", i + 1, call.tools.join(", ")) })];
                    cells.extend(columns.iter().map(|(l, f)| token_count(format!("usage-call-{i}-{l}"), f(&call.tokens))));
                    cells.push(token_count(format!("usage-call-{i}-total"), call.tokens.total_tokens));
                    row(cells, None)
                })));
            }
            body = body.child(table);
            // `ModelCallToolTable`.
            let mut groups: Vec<(String, usize, u64)> = Vec::new();
            for call in &calls {
                let mut tools: Vec<&String> = call.tools.iter().collect::<std::collections::BTreeSet<_>>().into_iter().collect();
                tools.sort();
                let label = if tools.is_empty() { "No tool requested".to_string() } else { tools.iter().map(|s| s.as_str()).collect::<Vec<_>>().join(" + ") };
                match groups.iter_mut().find(|g| g.0 == label) {
                    Some(g) => {
                        g.1 += 1;
                        g.2 += call.tokens.total_tokens;
                    }
                    None => groups.push((label, 1, call.tokens.total_tokens)),
                }
            }
            groups.sort_by(|a, b| b.2.cmp(&a.2).then_with(|| crate::sidebar::locale_compare(&a.0, &b.0)));
            let total: u64 = groups.iter().map(|g| g.2).sum();
            let mut by_tool = div()
                .flex()
                .flex_col()
                .gap_1()
                .child(div().font_weight(gpui::FontWeight::MEDIUM).child("Model calls by tool"))
                .child(row(["Tool", "Calls", "Tokens", "Share"].map(|s| text(s.to_string())).into(), Some(false)));
            for (name, count, tokens) in groups {
                let share = if total > 0 { format!("{}%", (100.0 * tokens as f64 / total as f64).round()) } else { "—".into() };
                let key = format!("usage-tool-{name}");
                by_tool = by_tool.child(row(vec![text(name), text(count.to_string()), token_count(key, tokens), text(share)], None));
            }
            body = body.child(by_tool);
        } else {
            // `EstimatedToolTable`: per-tool tokens estimated from text size.
            let rows = crate::turn_rollup::estimated_tool_rows(&turn.items);
            if !rows.is_empty() {
                let turn_tokens = sum(|u| u.total_tokens);
                let tool_tokens: u64 = rows.iter().map(|r| r.total()).sum();
                let total = turn_tokens.max(tool_tokens);
                let row = |cells: Vec<AnyElement>, muted: bool| {
                    let mut r = div().flex().flex_row().gap_2().when(muted, |d| d.text_color(hex(t.muted)));
                    for (ix, cell) in cells.into_iter().enumerate() {
                        r = r.child(div().when(ix == 0, |d| d.flex_1().min_w_0()).when(ix > 0, |d| d.w(zpx(56.)).flex().justify_end()).child(cell));
                    }
                    r
                };
                let text = |s: String| s.into_any_element();
                let mut table = div()
                    .flex()
                    .flex_col()
                    .gap_1()
                    .child(
                        div()
                            .flex()
                            .flex_row()
                            .gap_1()
                            .child(div().font_weight(gpui::FontWeight::MEDIUM).child("Tool calls"))
                            .child(div().text_color(hex(t.muted)).child("· tokens estimated from text size")),
                    )
                    .child(row(["Tool", "Calls", "Args", "Result", "Carried", "Share"].map(|s| text(s.to_string())).into(), true));
                for (i, r) in rows.iter().enumerate() {
                    table = table.child(row(
                        vec![
                            text(r.label.clone()),
                            text(r.count.to_string()),
                            token_count(format!("usage-est-{i}-args"), r.args),
                            token_count(format!("usage-est-{i}-result"), r.result),
                            token_count(format!("usage-est-{i}-carried"), r.carried),
                            text(crate::turn_rollup::share_text(r.total(), total)),
                        ],
                        false,
                    ));
                }
                if turn_tokens > tool_tokens {
                    let rest = turn_tokens - tool_tokens;
                    table = table.child(row(
                        vec![text("Everything else".into()), text(String::new()), text(String::new()), text(String::new()), token_count("usage-est-rest".into(), rest), text(crate::turn_rollup::share_text(rest, total))],
                        true,
                    ));
                }
                body = body.child(table);
            }
        }
        let close = cx.listener(|this: &mut Self, _: &gpui::MouseDownEvent, _, cx| {
            this.usage_turn = None;
            cx.notify();
        });
        Some(
            modal(
                560.,
                div()
                    .flex()
                    .flex_col()
                    .min_h_0()
                    .child(
                        div()
                            .flex()
                            .flex_row()
                            .items_center()
                            .justify_between()
                            .gap_3()
                            .px_5()
                            .pt_4()
                            .child(div().t_sm().font_weight(gpui::FontWeight::SEMIBOLD).child("Token usage for this turn"))
                            .child(Button::new("usage-close").ghost().icon_xs().icon(icon("close")).icon_size(16.).on_click(cx.listener(|this, _, _, cx| {
                                this.usage_turn = None;
                                cx.notify();
                            }))),
                    )
                    .child(div().id("usage-body").min_h_0().overflow_y_scroll().px_5().pt_3().pb_5().t_xs().child(body).scrollbars()),
            )
            .flush()
            .max_h(f32::INFINITY, 32.)
            .backdrop(0.45)
            .on_close(close)
            .into_any_element(),
        )
    }

    /// `HandoffDialog`.
    pub(crate) fn render_handoff(&self, window: &mut Window, cx: &mut Context<Self>) -> Option<AnyElement> {
        let dialog = self.handoff.as_ref()?;
        let close_focus = crate::dialog::initial_focus("handoff-close", window, cx);
        let t = theme::active(cx);
        let empty = dialog.prompt.read(cx).value().trim().is_empty();
        let mut chips = div().flex().flex_row().flex_wrap().gap_1p5();
        if self.sidebar.bots.is_empty() {
            chips = chips.child(
                Button::new("handoff-new-bot").sm().icon(icon("plus")).label("New bot").on_click(cx.listener(|this, _, window, cx| {
                    this.handoff = None;
                    this.open_bot_editor(None, crate::bots_view::CreatedFrom::Sidebar(None), window, cx);
                })),
            );
        }
        for bot in &self.sidebar.bots {
            let chosen = dialog.to_bot.as_deref() == Some(bot.bot_id.as_str());
            let id = bot.bot_id.clone();
            let (line, text) = (hex(t.line), hex(t.text));
            chips = chips.child(
                div()
                    .id(SharedString::from(format!("handoff-bot-{}", bot.bot_id)))
                    .flex()
                    .flex_row()
                    .gap_1p5()
                    .items_center()
                    .px_2p5()
                    .py_1p5()
                    .rounded(zpx(theme::RADIUS_MD))
                    .border_1()
                    .t_xs()
                    .font_weight(gpui::FontWeight::MEDIUM)
                    .cursor_pointer()
                    .when(chosen, |d| d.border_color(hex(t.coral)).bg(hexa(t.coral_soft)).text_color(hex(t.text)))
                    .when(!chosen, |d| {
                        d.border_color(hex(t.line_soft)).bg(hex(t.bg_inset)).text_color(hex(t.muted)).hover(move |s| s.border_color(line).text_color(text))
                    })
                    .child(crate::assets::bot_record_avatar(bot, 14., hex(t.text), hex(t.bg_panel)))
                    .child(bot.name.clone())
                    .on_click(cx.listener(move |this, _, _, cx| {
                        if let Some(d) = this.handoff.as_mut() {
                            d.to_bot = Some(id.clone());
                        }
                        cx.notify();
                    })),
            );
        }
        let (lead, title) = ("Creates a child node under ", dialog.from_thread_title.as_str());
        let tail = if dialog.from_turn_id.is_some() { " inheriting context up to this response." } else { " inheriting the latest conversation context." };
        let strong = gpui::HighlightStyle { color: Some(hex(t.text)), font_weight: Some(gpui::FontWeight::MEDIUM), ..Default::default() };
        let description = gpui::StyledText::new(format!("{lead}{title}{tail}")).with_highlights([(lead.len()..lead.len() + title.len(), strong)]);
        let disabled = dialog.submitting || dialog.to_bot.is_none();
        let submit = Button::new("handoff-submit")
            .sm()
            .icon(icon(if dialog.submitting { "loader-circle" } else { "arrow-right-left" }))
            .spinning(dialog.submitting)
            .label(if empty { "Open child chat" } else { "Start handoff" })
            .disabled(disabled)
            .on_click(cx.listener(|this, _, _, cx| this.submit_handoff(cx)));
        let submitting = dialog.submitting;
        let label = |text: &'static str| div().text_size(zpx(11.)).font_weight(gpui::FontWeight::MEDIUM).text_color(hex(t.muted)).child(text);
        Some(modal(
            480.,
            div()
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
                                .child(
                                    div()
                                        .flex()
                                        .flex_row()
                                        .gap_2()
                                        .items_center()
                                        .t_sm()
                                        .font_weight(gpui::FontWeight::SEMIBOLD)
                                        .child(icon("arrow-right-left").size(zpx(16.)).text_color(hex(t.coral)))
                                        .child("Hand off to child conversation"),
                                )
                                .child(div().mt_1().t_xs().text_color(hex(t.muted)).child(description)),
                        )
                        .child(Button::new("handoff-close").ghost().icon_xs().icon(icon("close")).icon_size(16.).track_focus(&close_focus).disabled(dialog.submitting).on_click(cx.listener(|this, _, _, cx| {
                            this.handoff = None;
                            cx.notify();
                        }))),
                )
                .child(
                    div()
                        .mt_4()
                        .flex()
                        .flex_col()
                        .gap(zpx(14.))
                        .child(div().flex().flex_col().gap_1p5().child(label("Target bot")).child(chips))
                        .child(
                            div()
                                .flex()
                                .flex_col()
                                .gap_1p5()
                                .child(label("Instructions for child agent (optional)"))
                                .child(
                                    div()
                                        // Cmd/Ctrl+Enter submits; Enter is a new line.
                                        .capture_action(cx.listener(|this, action: &Enter, _, cx| {
                                            if action.secondary {
                                                cx.stop_propagation();
                                                this.submit_handoff(cx);
                                            }
                                        }))
                                        .child(
                                            div()
                                                .relative()
                                                .child(Textarea::new(&dialog.prompt).ts(cx).min_h(zpx(96.)).bg(hex(t.bg_inset)).text_size(zpx(12.)).disabled(dialog.submitting))
                                                .children(crate::controls::textarea_placeholder(
                                                    &dialog.prompt,
                                                    "What should the child agent do next? Leave blank to open the child chat and compose interactively…",
                                                    12.,
                                                    16.,
                                                    cx,
                                                )),
                                        ),
                                ),
                        ),
                )
                .child(
                    div()
                        .mt_4()
                        .flex()
                        .flex_row()
                        .flex_wrap()
                        .items_center()
                        .gap_2()
                        .justify_end()
                        .child(Button::new("handoff-cancel").ghost().sm().label("Cancel").disabled(dialog.submitting).on_click(cx.listener(|this, _, _, cx| {
                            this.handoff = None;
                            cx.notify();
                        })))
                        .child(submit),
                ),
        )
        .on_close(cx.listener(move |this, _, _, cx| {
            if !submitting {
                this.handoff = None;
                cx.notify();
            }
        }))
        .into_any_element())
    }
}

/// `TokenCount`: the compact count, its exact value (`toLocaleString()`) as the tooltip.
fn token_count(id: String, value: u64) -> AnyElement {
    let digits = value.to_string();
    let mut exact = String::new();
    for (i, c) in digits.chars().enumerate() {
        if i > 0 && (digits.len() - i) % 3 == 0 {
            exact.push(',');
        }
        exact.push(c);
    }
    let exact = SharedString::from(exact);
    div()
        .id(SharedString::from(id))
        .child(format_model_token_count(value))
        .tooltip(move |window, cx| gpui_component::tooltip::Tooltip::new(exact.clone()).build(window, cx))
        .into_any_element()
}

fn cx_muted(cx: &Context<NoopApp>) -> gpui::Hsla {
    hex(theme::active(cx).muted)
}
