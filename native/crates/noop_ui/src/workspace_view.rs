//! The conversation header (`ConversationWorkspace.tsx`), the empty state with the
//! attention card (`WorkspaceAttentionCard.tsx`), the assistant message action bar
//! (`AssistantHoverActionBar`), the token usage dialog (`TurnUsageAction.tsx`), the
//! handoff dialog (`HandoffDialog.tsx`), and fork / close / handoff (`DesktopApp.tsx`).

use std::collections::{HashMap, HashSet};

use gpui::{
    AnyElement, AppContext as _, Context, Entity, InteractiveElement as _, IntoElement, ParentElement as _, SharedString,
    StatefulInteractiveElement as _, Styled as _, Window, div, prelude::FluentBuilder as _, px,
};
use gpui_component::{
    Selectable as _,
    Disableable as _, Sizable as _,
    button::{Button, ButtonVariants as _},
    input::{Enter, Textarea, TextareaState},
};
use noop_client::{
    host::unique_id,
    protocol::{LineageRecord, Party, Team, TokenUsage, Turn},
};
use serde_json::{Value, json};
use web_time::{Duration, Instant};

use crate::{
    NoopApp,
    assets::{harness_mark, icon},
    attention::{self, AttentionSummary},
    composer_model::format_model_token_count,
    handoff::{self, ForkGraph},
    sidebar_view::modal,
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
        let to_bot = self.sidebar.bot_of_thread(&from).map(|b| b.bot_id.clone()).or_else(|| self.sidebar.bots.first().map(|b| b.bot_id.clone()));
        let prompt = cx.new(|cx| {
            TextareaState::new(window, cx)
                .rows(4)
                .placeholder("What should the child agent do next? Leave blank to open the child chat and compose interactively…")
        });
        prompt.update(cx, |state, cx| state.focus(window, cx));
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

    /// `threadStatus` (ConversationWorkspace), for the local host.
    fn thread_status(&self) -> &'static str {
        let chat = self.selected.as_deref().and_then(|id| self.sidebar.chat(id));
        let blockers = &self.chat.meta.blockers;
        if blockers.iter().any(|b| b == "approval") {
            return "Approval required";
        }
        if blockers.iter().any(|b| b == "userInput") {
            return "Input required";
        }
        if self.is_active() || chat.is_some_and(|c| c.state == "active") {
            return "Running locally";
        }
        if chat.is_some_and(|c| c.state == "systemError") {
            return "Needs attention";
        }
        match self.turns.iter().filter(|t| !crate::transcript::is_empty_stopped_turn(t)).last().map(|t| t.status.as_str()) {
            Some("failed") => "Failed",
            Some("interrupted") => "Interrupted",
            Some("cancelled") => "Cancelled",
            Some("completed") => "Completed",
            _ => "Ready",
        }
    }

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
        let bot = self.selected_bot.as_deref().and_then(|id| self.sidebar.bot(id)).cloned();
        let title = match self.selected.as_deref().and_then(|id| self.sidebar.chat(id)) {
            Some(chat) => self.sidebar.title_of(chat),
            None => self.selected_title.clone(),
        };
        let mut left = div().flex_1().min_w_0().flex().flex_row().gap_2().items_center().overflow_hidden();
        if has_thread {
            left = left
                .child(harness_mark(self.harness().as_deref().unwrap_or(""), 18., hex(t.text), hex(t.bg_panel)))
                .child(
                    div()
                        .min_w(px(64.))
                        .overflow_hidden()
                        .whitespace_nowrap()
                        .text_ellipsis()
                        .text_size(px(13.5))
                        .font_weight(gpui::FontWeight::SEMIBOLD)
                        .child(if title.trim().is_empty() { "New thread".to_string() } else { title }),
                );
        }
        if let Some(bot) = &bot {
            left = left.child(
                div()
                    .flex_none()
                    .flex()
                    .flex_row()
                    .gap_1p5()
                    .items_center()
                    .px_1p5()
                    .py_0p5()
                    .rounded(px(theme::RADIUS))
                    .border_1()
                    .border_color(hex(t.line))
                    .text_xs()
                    .child(harness_mark(bot.harness.as_deref().unwrap_or(""), 14., hex(t.text), hex(t.bg_panel)))
                    .child(bot.name.clone()),
            );
        }
        if has_thread {
            left = left
                .child(div().text_size(px(11.)).text_color(hex(t.muted)).child("·"))
                .child(div().text_size(px(11.)).text_color(hex(t.muted)).whitespace_nowrap().child(self.thread_status()));
        }
        let mut right = div().flex_none().flex().flex_row().gap_1().items_center();
        right = right.children(self.crew_pill(cx));
        if let Some(bot) = &bot {
            right = right.child(
                Button::new("new-chat")
                    .outline()
                    .small()
                    .icon(icon("plus"))
                    .label(format!("New chat with {}", bot.name))
                    .on_click(cx.listener(|this, _, _, cx| this.new_chat(cx))),
            );
        }
        if caps.handoff {
            right = right.child(
                Button::new("header-handoff")
                    .ghost()
                    .small()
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
                    .small()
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
                    .small()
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
                    .small()
                    .icon(icon("close"))
                    .tooltip("Close thread")
                    .disabled(!has_thread || active || busy)
                    .on_click(cx.listener(|this, _, _, cx| this.close_thread(cx))),
            );
        }
        right = right.child({
            let bounds = self.classic_bounds.clone();
            div().on_children_prepainted(move |b, _, _| bounds.set(b.first().copied())).child(
                Button::new("switch-to-classic")
                    .ghost()
                    .small()
                    .label("Switch to classic UI")
                    .on_click(cx.listener(|this, _, _, cx| this.switch_to_classic(cx))),
            )
        });
        // `headerActions`: "Open right sidebar" while it is closed, last in the row.
        right = right.children(self.open_right_sidebar_button(cx));
        div()
            .h(px(44.))
            .flex_none()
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

    /// `conversation-empty-state`: the attention card, centered.
    pub(crate) fn render_empty_state(&mut self, cx: &mut Context<Self>) -> AnyElement {
        let t = theme::active(cx);
        let summary = self.attention_summary();
        let mut section = div().flex_1().min_h_0().flex().flex_col().items_center().justify_center().px_6().py_10();
        if summary.has_content() {
            section = section.child(self.render_attention_card(&summary, &t, cx));
        }
        section.into_any_element()
    }

    fn render_attention_card(&self, summary: &AttentionSummary, t: &Tokens, cx: &mut Context<Self>) -> AnyElement {
        let waiting = !summary.waiting.is_empty();
        let sessions = if waiting { &summary.waiting } else { &summary.working };
        let more_label = if waiting { &summary.more_waiting_label } else { &summary.more_working_label };
        let mut card = div()
            .w_full()
            .max_w(px(400.))
            .mt_6()
            .px_4()
            .py_3()
            .flex()
            .flex_col()
            .gap_1p5()
            .rounded(px(theme::RADIUS_LG))
            .border_1()
            .border_color(hex(t.line))
            .bg(hex(t.bg_raised));
        if let Some(primary) = sessions.first() {
            card = card.child(
                div()
                    .id("attention-primary")
                    .flex()
                    .flex_row()
                    .gap_2()
                    .items_center()
                    .px_2()
                    .py_1()
                    .rounded(px(8.))
                    .cursor_pointer()
                    .hover(|s| s.bg(hex(t.bg_hover)))
                    .text_size(px(13.5))
                    .child(
                        div()
                            .flex_none()
                            .font_weight(gpui::FontWeight::MEDIUM)
                            .text_color(hex(if primary.waiting { t.amber } else { t.mint }))
                            .child(if primary.waiting { "Waiting" } else { "Working" }),
                    )
                    .child(harness_mark(&primary.agent_id, 14., hex(t.text), hex(t.bg_panel)))
                    .child(div().min_w_0().overflow_hidden().whitespace_nowrap().text_ellipsis().font_weight(gpui::FontWeight::MEDIUM).child(primary.title.clone()))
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
            card = card.child(
                div()
                    .id("attention-more")
                    .flex()
                    .flex_row()
                    .gap_1p5()
                    .items_center()
                    .px_2()
                    .py_1()
                    .rounded(px(8.))
                    .cursor_pointer()
                    .hover(|s| s.bg(hex(t.bg_hover)))
                    .text_size(px(13.5))
                    .child(label.clone())
                    .child(div().text_color(hex(t.muted)).child(icon(if expanded { "chevron-up" } else { "chevron-down" })))
                    .on_click(cx.listener(|this, _, _, cx| {
                        this.attention_expanded = !this.attention_expanded;
                        cx.notify();
                    })),
            );
            if expanded {
                let mut list = div().mt_1().ml_1().pl_3().border_l_1().border_color(hex(t.line_soft)).flex().flex_col().gap_0p5();
                for session in sessions.iter().skip(1) {
                    list = list.child(
                        div()
                            .id(SharedString::from(format!("attention-{}", session.thread_id)))
                            .flex()
                            .flex_row()
                            .gap_2()
                            .items_center()
                            .px_1p5()
                            .py_1()
                            .rounded(px(theme::RADIUS))
                            .cursor_pointer()
                            .hover(|s| s.bg(hex(t.bg_hover)))
                            .text_size(px(12.5))
                            .child(harness_mark(&session.agent_id, 14., hex(t.text), hex(t.bg_panel)))
                            .child(div().flex_1().min_w_0().overflow_hidden().whitespace_nowrap().text_ellipsis().font_weight(gpui::FontWeight::MEDIUM).child(session.title.clone()))
                            .child(div().flex_none().text_xs().text_color(hex(t.muted)).child(session.reason))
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
                    .flex()
                    .flex_row()
                    .items_baseline()
                    .gap_2()
                    .px_2()
                    .py_1()
                    .rounded(px(8.))
                    .cursor_pointer()
                    .hover(|s| s.bg(hex(t.bg_hover)))
                    .text_size(px(13.5))
                    .child("Continue uncommitted work")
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
            .xsmall()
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
        let group = SharedString::from(format!("msg-{item_id}"));
        let rating = self.feedback_rating(item_id);
        let mut bar = div().flex().flex_row().gap_0p5().items_center().text_color(cx_muted(cx));
        if !actions.latest && rating.is_none() {
            bar = bar.invisible().group_hover(group, |s| s.visible());
        }
        for (target, icon_name, label) in [("up", "thumbs-up", "Helpful"), ("down", "thumbs-down", "Not helpful")] {
            let id = item_id.to_string();
            bar = bar.child(
                Button::new(SharedString::from(format!("feedback-{target}-{item_id}")))
                    .ghost()
                    .xsmall()
                    .icon(icon(icon_name))
                    .tooltip(label)
                    .selected(rating.as_deref() == Some(target))
                    .on_click(cx.listener(move |this, _, _, cx| this.toggle_feedback(&id, target, cx))),
            );
        }
        bar = bar.child(self.copy_button(item_id.to_string(), text.to_string(), "Copy response", cx));
        if caps.thread_fork {
            let turn = actions.turn_id.clone();
            bar = bar.child(
                Button::new(SharedString::from(format!("fork-from-{item_id}")))
                    .ghost()
                    .xsmall()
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
                    .xsmall()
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
            .xsmall()
            .icon(icon("chart-no-axes-column"))
            .tooltip("Token usage for this turn")
            .on_click(cx.listener(move |this, _, _, cx| {
                this.usage_turn = Some(id.clone());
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
        let mut body = div().flex().flex_col().gap_4().text_xs();
        if summary.is_empty() {
            body = body.child(div().text_color(hex(t.muted)).child("Token usage has not been reported for this turn."));
        } else {
            let mut grid = div().flex().flex_row().gap_4().py_3().border_t_1().border_b_1().border_color(hex(t.line_soft));
            for (label, f) in columns {
                grid = grid.child(
                    div()
                        .flex_1()
                        .child(div().text_color(hex(t.muted)).child(label))
                        .child(div().mt_0p5().font_weight(gpui::FontWeight::MEDIUM).child(format_model_token_count(sum(f)))),
                );
            }
            body = body
                .child(
                    div()
                        .flex()
                        .flex_row()
                        .gap_1p5()
                        .items_end()
                        .child(div().text_size(px(24.)).font_weight(gpui::FontWeight::SEMIBOLD).child(format_model_token_count(sum(|u| u.total_tokens))))
                        .child(div().text_color(hex(t.muted)).child("tokens")),
                )
                .child(grid);
        }
        if !calls.is_empty() {
            let row = |cells: Vec<String>, header: bool| {
                let mut r = div().flex().flex_row().gap_2().when(header, |d| d.text_color(hex(t.muted)));
                for (ix, cell) in cells.into_iter().enumerate() {
                    r = r.child(div().when(ix == 0, |d| d.flex_1()).when(ix > 0, |d| d.w(px(64.)).text_right()).child(cell));
                }
                r
            };
            let mut table = div().flex().flex_col().gap_1().child(div().font_weight(gpui::FontWeight::MEDIUM).child(format!("Model calls ({})", calls.len())));
            let mut head = vec!["Call".to_string()];
            head.extend(columns.iter().map(|(l, _)| l.to_string()));
            head.push("Total".into());
            table = table.child(row(head, true));
            for (i, call) in calls.iter().enumerate() {
                let mut cells = vec![if call.tools.is_empty() { format!("{}", i + 1) } else { format!("{} · {}", i + 1, call.tools.join(", ")) }];
                cells.extend(columns.iter().map(|(_, f)| format_model_token_count(f(&call.tokens))));
                cells.push(format_model_token_count(call.tokens.total_tokens));
                table = table.child(row(cells, false));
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
            groups.sort_by(|a, b| b.2.cmp(&a.2).then(a.0.cmp(&b.0)));
            let total: u64 = groups.iter().map(|g| g.2).sum();
            let mut by_tool = div()
                .flex()
                .flex_col()
                .gap_1()
                .child(div().font_weight(gpui::FontWeight::MEDIUM).child("Model calls by tool"))
                .child(row(vec!["Tool".into(), "Calls".into(), "Tokens".into(), "Share".into()], true));
            for (name, count, tokens) in groups {
                let share = if total > 0 { format!("{}%", (100.0 * tokens as f64 / total as f64).round()) } else { "—".into() };
                by_tool = by_tool.child(row(vec![name, count.to_string(), format_model_token_count(tokens), share], false));
            }
            body = body.child(by_tool);
        } else {
            // `EstimatedToolTable`: per-tool tokens estimated from text size.
            let rows = crate::turn_rollup::estimated_tool_rows(&turn.items);
            if !rows.is_empty() {
                let turn_tokens = sum(|u| u.total_tokens);
                let tool_tokens: u64 = rows.iter().map(|r| r.total()).sum();
                let total = turn_tokens.max(tool_tokens);
                let row = |cells: Vec<String>, muted: bool| {
                    let mut r = div().flex().flex_row().gap_2().when(muted, |d| d.text_color(hex(t.muted)));
                    for (ix, cell) in cells.into_iter().enumerate() {
                        r = r.child(div().when(ix == 0, |d| d.flex_1().min_w_0()).when(ix > 0, |d| d.w(px(56.)).text_right()).child(cell));
                    }
                    r
                };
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
                    .child(row(["Tool", "Calls", "Args", "Result", "Carried", "Share"].map(String::from).to_vec(), true));
                for r in &rows {
                    table = table.child(row(
                        vec![
                            r.label.clone(),
                            r.count.to_string(),
                            format_model_token_count(r.args),
                            format_model_token_count(r.result),
                            format_model_token_count(r.carried),
                            crate::turn_rollup::share_text(r.total(), total),
                        ],
                        false,
                    ));
                }
                if turn_tokens > tool_tokens {
                    let rest = turn_tokens - tool_tokens;
                    table = table.child(row(
                        vec!["Everything else".into(), String::new(), String::new(), String::new(), format_model_token_count(rest), crate::turn_rollup::share_text(rest, total)],
                        true,
                    ));
                }
                body = body.child(table);
            }
        }
        Some(modal(
            &t,
            px(560.),
            div()
                .flex()
                .flex_col()
                .gap_3()
                .child(
                    div()
                        .flex()
                        .flex_row()
                        .items_center()
                        .child(div().flex_1().text_size(px(14.)).font_weight(gpui::FontWeight::SEMIBOLD).child("Token usage for this turn"))
                        .child(Button::new("usage-close").ghost().xsmall().icon(icon("close")).on_click(cx.listener(|this, _, _, cx| {
                            this.usage_turn = None;
                            cx.notify();
                        }))),
                )
                .child(body),
        ))
    }

    /// `HandoffDialog`.
    pub(crate) fn render_handoff(&self, window: &Window, cx: &mut Context<Self>) -> Option<AnyElement> {
        let dialog = self.handoff.as_ref()?;
        let t = theme::active(cx);
        let empty = dialog.prompt.read(cx).value().trim().is_empty();
        // The TS chips wrap with no height limit; here they scroll once the dialog would
        // outgrow the window (16px margins, ~330px for the rest of the dialog).
        let chips_max = (window.viewport_size().height - px(32. + 330.)).max(px(64.));
        let mut chips = div().id("handoff-bots").max_h(chips_max).overflow_y_scroll().flex().flex_row().flex_wrap().gap_1p5();
        for bot in &self.sidebar.bots {
            let chosen = dialog.to_bot.as_deref() == Some(bot.bot_id.as_str());
            let id = bot.bot_id.clone();
            chips = chips.child(
                div()
                    .id(SharedString::from(format!("handoff-bot-{}", bot.bot_id)))
                    .flex()
                    .flex_row()
                    .gap_1p5()
                    .items_center()
                    .px_2p5()
                    .py_1p5()
                    .rounded(px(theme::RADIUS))
                    .border_1()
                    .text_xs()
                    .font_weight(gpui::FontWeight::MEDIUM)
                    .cursor_pointer()
                    .when(chosen, |d| d.border_color(hex(t.coral)).bg(hexa(t.coral_soft)).text_color(hex(t.text)))
                    .when(!chosen, |d| d.border_color(hex(t.line_soft)).bg(hex(t.bg_panel)).text_color(hex(t.muted)))
                    .child(harness_mark(bot.harness.as_deref().unwrap_or(""), 14., hex(t.text), hex(t.bg_panel)))
                    .child(bot.name.clone())
                    .on_click(cx.listener(move |this, _, _, cx| {
                        if let Some(d) = this.handoff.as_mut() {
                            d.to_bot = Some(id.clone());
                        }
                        cx.notify();
                    })),
            );
        }
        let description = format!(
            "Creates a child node under {}{}",
            dialog.from_thread_title,
            if dialog.from_turn_id.is_some() { " inheriting context up to this response." } else { " inheriting the latest conversation context." }
        );
        let disabled = dialog.submitting || dialog.to_bot.is_none();
        let submit = Button::new("handoff-submit")
            .primary()
            .small()
            .icon(icon(if dialog.submitting { "loader-circle" } else { "arrow-right-left" }))
            .label(if empty { "Open child chat" } else { "Start handoff" })
            .disabled(disabled)
            .on_click(cx.listener(|this, _, _, cx| this.submit_handoff(cx)));
        Some(modal(
            &t,
            px(480.),
            div()
                .flex()
                .flex_col()
                .gap_4()
                .child(
                    div()
                        .flex()
                        .flex_row()
                        .gap_3()
                        .child(
                            div()
                                .flex_1()
                                .min_w_0()
                                .child(
                                    div()
                                        .flex()
                                        .flex_row()
                                        .gap_2()
                                        .items_center()
                                        .text_size(px(14.))
                                        .font_weight(gpui::FontWeight::SEMIBOLD)
                                        .child(div().text_color(hex(t.coral)).child(icon("arrow-right-left")))
                                        .child("Hand off to child conversation"),
                                )
                                .child(div().mt_1().text_xs().text_color(hex(t.muted)).child(description)),
                        )
                        .child(Button::new("handoff-close").ghost().xsmall().icon(icon("close")).disabled(dialog.submitting).on_click(cx.listener(|this, _, _, cx| {
                            this.handoff = None;
                            cx.notify();
                        }))),
                )
                .child(
                    div()
                        .flex()
                        .flex_col()
                        .gap_1p5()
                        .child(div().text_size(px(11.)).font_weight(gpui::FontWeight::MEDIUM).text_color(hex(t.muted)).child("Target bot"))
                        .child(chips),
                )
                .child(
                    div()
                        .flex()
                        .flex_col()
                        .gap_1p5()
                        .child(div().text_size(px(11.)).font_weight(gpui::FontWeight::MEDIUM).text_color(hex(t.muted)).child("Instructions for child agent (optional)"))
                        .child(
                            div()
                                // Cmd/Ctrl+Enter submits; Enter is a new line.
                                .capture_action(cx.listener(|this, action: &Enter, _, cx| {
                                    if action.secondary {
                                        cx.stop_propagation();
                                        this.submit_handoff(cx);
                                    }
                                }))
                                .child(Textarea::new(&dialog.prompt).h(px(96.)).disabled(dialog.submitting)),
                        ),
                )
                .child(
                    div()
                        .flex()
                        .flex_row()
                        .gap_2()
                        .justify_end()
                        .child(Button::new("handoff-cancel").ghost().small().label("Cancel").disabled(dialog.submitting).on_click(cx.listener(|this, _, _, cx| {
                            this.handoff = None;
                            cx.notify();
                        })))
                        .child(submit),
                ),
        ))
    }
}

fn cx_muted(cx: &Context<NoopApp>) -> gpui::Hsla {
    hex(theme::active(cx).muted)
}
