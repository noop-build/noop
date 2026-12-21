//! "Review changes" (Desktop `ReviewChangesDialog.tsx`): a second harness reviews the chat's
//! project on a fresh, read-only session through `review/run`, and the findings render grouped by
//! priority. Gated by `review_run`, for a local chat whose bot has a folder; any other chat gets
//! the inline `review/start` after "Start a review of the current changes?".

use crate::theme::zpx;
use gpui::{
    AnyElement, AppContext as _, Context, Entity, InteractiveElement as _, IntoElement, ParentElement as _, SharedString,
    StatefulInteractiveElement as _, Styled as _, Window, div, prelude::FluentBuilder as _, };
use gpui_component::{
    Disableable as _, Sizable as _,
    button::{Button, ButtonVariants as _},
    input::{Input, InputState, Textarea, TextareaState},
};
use serde::Deserialize;
use serde_json::{Value, json};

use crate::{
    NoopApp,
    assets::{harness_mark, icon},
    bots_model::harness_name,
    sidebar_view::modal,
    theme::{self, hex, hexa},
};

/// `REVIEWER_PREFERENCE`.
const REVIEWER_PREFERENCE: [&str; 4] = ["codex", "claude", "opencode", "cursor"];

/// `defaultReviewerHarness`: a different harness than the one whose work is reviewed.
pub fn default_reviewer_harness(current: &str, ready: &[String]) -> String {
    let others: Vec<&String> = ready.iter().filter(|id| id.as_str() != current).collect();
    REVIEWER_PREFERENCE
        .iter()
        .find(|id| others.iter().any(|o| o.as_str() == **id))
        .map(|id| id.to_string())
        .or_else(|| others.first().map(|s| s.to_string()))
        .unwrap_or_else(|| current.to_string())
}

/// `projectRelativePath`: a finding's file relative to the project (Codex reports absolute paths).
pub fn project_relative_path(file: &str, project_root: &str) -> String {
    let root = project_root.trim_end_matches(['/', '\\']);
    if file == root {
        return String::new();
    }
    for sep in ['/', '\\'] {
        if let Some(rest) = file.strip_prefix(root).and_then(|r| r.strip_prefix(sep)) {
            return rest.to_string();
        }
    }
    file.strip_prefix("./").unwrap_or(file).to_string()
}

const PRIORITY_LABELS: [&str; 4] = ["P0", "P1", "P2", "P3"];
const PRIORITY_DESCRIPTIONS: [&str; 4] = ["Blocking", "Urgent", "Normal", "Low"];

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TargetKind {
    Uncommitted,
    BaseBranch,
    Commit,
    Custom,
}

const TARGET_OPTIONS: [(TargetKind, &str); 4] = [
    (TargetKind::Uncommitted, "Uncommitted changes"),
    (TargetKind::BaseBranch, "Against a branch"),
    (TargetKind::Commit, "A commit"),
    (TargetKind::Custom, "Custom focus"),
];

/// `reviewTarget()`: the `ReviewTarget` sent, or none while its field is empty.
pub fn review_target(kind: TargetKind, branch: &str, sha: &str, instructions: &str) -> Option<Value> {
    match kind {
        TargetKind::Uncommitted => Some(json!({ "type": "uncommittedChanges" })),
        TargetKind::BaseBranch => (!branch.trim().is_empty()).then(|| json!({ "type": "baseBranch", "branch": branch.trim() })),
        TargetKind::Commit => (!sha.trim().is_empty()).then(|| json!({ "type": "commit", "sha": sha.trim(), "title": null })),
        TargetKind::Custom => (!instructions.trim().is_empty()).then(|| json!({ "type": "custom", "instructions": instructions.trim() })),
    }
}

/// `review/run` params: `modelRef` only when the reviewer is the chat's own harness.
pub fn review_request(reviewer: &str, current: &str, current_model: Option<&str>, target: Value, project_id: &str, project_root: &str) -> Value {
    let mut params = json!({ "harness": reviewer, "target": target, "projectId": project_id, "projectRoot": project_root });
    if let Some(model) = current_model.filter(|m| reviewer == current && !m.is_empty()) {
        params["modelRef"] = model.into();
    }
    params
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default)]
pub struct LineRange {
    pub start: i64,
    pub end: i64,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default)]
pub struct CodeLocation {
    pub file: String,
    pub line_range: LineRange,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default)]
pub struct Finding {
    pub title: String,
    pub body: String,
    pub priority: u8,
    pub confidence_score: f64,
    pub code_location: Option<CodeLocation>,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ReviewResult {
    pub findings: Vec<Finding>,
    #[serde(rename = "overall_correctness")]
    pub overall_correctness: String,
    #[serde(rename = "overall_explanation")]
    pub overall_explanation: String,
    #[serde(rename = "overall_confidence_score")]
    pub overall_confidence_score: f64,
    pub parse_error: Option<bool>,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default)]
pub struct Approvals {
    pub allowed: u32,
    pub denied: u32,
}

/// `ReviewRunResult`.
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default)]
pub struct ReviewRun {
    pub result: ReviewResult,
    pub harness: String,
    pub target: String,
    pub truncated: bool,
    pub approvals: Option<Approvals>,
}

/// The meta line after the badge.
pub fn run_meta(run: &ReviewRun) -> String {
    let mut meta = format!("{} · {}", run.harness, run.target);
    if run.truncated {
        meta.push_str(" · diff truncated");
    }
    if let Some(a) = &run.approvals {
        let n = a.allowed + a.denied;
        meta.push_str(&format!(" · auto-answered {n} approval{} ({} allowed, {} denied)", if n == 1 { "" } else { "s" }, a.allowed, a.denied));
    }
    if run.result.parse_error != Some(true) {
        meta.push_str(&format!(" · confidence {}%", (run.result.overall_confidence_score * 100.).round()));
    }
    meta
}

/// The finding title without its "[Pn] " prefix.
pub fn finding_title(title: &str) -> String {
    let b = title.as_bytes();
    if b.len() >= 4 && b[0] == b'[' && (b[1] == b'P' || b[1] == b'p') && (b'0'..=b'3').contains(&b[2]) && b[3] == b']' {
        return title[4..].trim_start().to_string();
    }
    title.to_string()
}

pub struct ReviewDialog {
    pub project_id: String,
    pub project_root: String,
    pub project_name: String,
    pub current: String,
    pub current_model: Option<String>,
    pub ready: Vec<String>,
    pub reviewer: String,
    pub kind: TargetKind,
    pub branch: Entity<InputState>,
    pub sha: Entity<InputState>,
    pub instructions: Entity<TextareaState>,
    pub running: bool,
    pub error: Option<String>,
    pub run: Option<ReviewRun>,
}

impl NoopApp {
    /// `onReview` on a local chat: the bot folder is the project root.
    /// `onReview` (DesktopApp): with `review_run` and the chat's bot folder as the project root,
    /// "Review changes"; without a root (or on a host without `review/run`), "Start a review of
    /// the current changes?" and the inline `review/start`.
    pub fn open_review(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(thread_id) = self.selected.clone() else { return };
        let bot = self.sidebar.bot_of_thread(&thread_id).cloned();
        let Some(bot) = bot.filter(|_| self.caps().review_run) else {
            if self.caps().review_start {
                self.confirm_inline_review(cx);
            }
            return;
        };
        let current = bot.harness.clone().unwrap_or_default();
        let branch = cx.new(|cx| {
            let mut s = InputState::new(window, cx).placeholder("main");
            s.set_value("main", window, cx);
            s
        });
        let sha = cx.new(|cx| InputState::new(window, cx).placeholder("Commit SHA"));
        let instructions = cx.new(|cx| TextareaState::new(window, cx).rows(3).placeholder("What should the reviewer focus on? (uncommitted changes are included)"));
        for e in [branch.clone(), sha.clone()] {
            cx.subscribe(&e, |_, _, _: &gpui_component::input::InputEvent, cx| cx.notify()).detach();
        }
        cx.subscribe(&instructions, |_, _, _: &gpui_component::input::InputEvent, cx| cx.notify()).detach();
        let host = self.host.clone();
        let bot_id = bot.bot_id.clone();
        let task = cx.spawn(async move |this, cx| {
            let folder = host.request("bot/folder", json!({ "botId": bot_id })).await;
            let ready = host.agent_ids().await.unwrap_or_default();
            let thread = host.read_thread(&thread_id).await.ok();
            let _ = this.update(cx, |this, cx| {
                // No project root: DesktopApp confirms the inline review instead.
                let root = match folder {
                    Ok(v) => v["root"].as_str().unwrap_or_default().to_string(),
                    Err(error) if !this.caps().review_start => {
                        this.chat.error = Some(error.to_string());
                        cx.notify();
                        return;
                    }
                    Err(_) => String::new(),
                };
                if root.is_empty() && this.caps().review_start {
                    this.confirm_inline_review(cx);
                    return;
                }
                let name = root.split(['/', '\\']).filter(|s| !s.is_empty()).last().unwrap_or(&root).to_string();
                this.review = Some(ReviewDialog {
                    project_id: thread.as_ref().map(|t| t.project_id.clone()).unwrap_or_default(),
                    project_root: root,
                    project_name: name,
                    reviewer: default_reviewer_harness(&current, &ready),
                    current,
                    current_model: thread.and_then(|t| t.model_ref),
                    ready,
                    kind: TargetKind::Uncommitted,
                    branch,
                    sha,
                    instructions,
                    running: false,
                    error: None,
                    run: None,
                });
                cx.notify();
            });
        });
        self._tasks.push(task);
    }

    pub fn confirm_inline_review(&mut self, cx: &mut Context<Self>) {
        self.sidebar_ui.confirm = Some(crate::sidebar_view::Confirm {
            title: "Start a review of the current changes?".into(),
            body: "This runs a new agent turn and uses model credits.".into(),
            button: "Start review",
            danger: false,
            action: crate::sidebar_view::Confirmed::ReviewInline,
        });
        cx.notify();
    }

    /// `useUnifiedAgentChat.review`: `review/start { threadId, turnId?: the last turn }`, then the
    /// thread is read again; the review's turn streams in through the open watch.
    pub fn review_inline(&mut self, cx: &mut Context<Self>) {
        let Some(thread_id) = self.selected.clone() else { return };
        if self.chat.operation.is_some() {
            return;
        }
        self.chat.error = None;
        let params = review_start_params(&thread_id, self.latest_turn_id(), &noop_client::host::unique_id("review"));
        let host = self.host.clone();
        cx.notify();
        let task = cx.spawn(async move |this, cx| {
            let result = async {
                host.request("review/start", params).await?;
                host.read_thread(&thread_id).await
            }
            .await;
            let _ = this.update(cx, |this, cx| {
                match result {
                    Ok(thread) if this.selected.as_deref() == Some(thread_id.as_str()) => {
                        for turn in thread.turns.map(|p| p.data).unwrap_or_default() {
                            this.upsert_turn(turn, cx);
                        }
                    }
                    Ok(_) => {}
                    Err(error) => this.chat.error = Some(error.to_string()),
                }
                cx.notify();
            });
        });
        self._tasks.push(task);
    }

    fn review_target_value(&self, cx: &Context<Self>) -> Option<Value> {
        let d = self.review.as_ref()?;
        review_target(d.kind, &d.branch.read(cx).value(), &d.sha.read(cx).value(), &d.instructions.read(cx).value())
    }

    pub fn start_review(&mut self, cx: &mut Context<Self>) {
        let Some(target) = self.review_target_value(cx) else { return };
        let Some(d) = self.review.as_mut() else { return };
        if d.running {
            return;
        }
        let params = review_request(&d.reviewer, &d.current, d.current_model.as_deref(), target, &d.project_id, &d.project_root);
        d.running = true;
        d.error = None;
        d.run = None;
        cx.notify();
        let host = self.host.clone();
        let task = cx.spawn(async move |this, cx| {
            let result = host.request("review/run", params).await;
            let _ = this.update(cx, |this, cx| {
                if let Some(d) = this.review.as_mut() {
                    d.running = false;
                    match result.and_then(|v| Ok(serde_json::from_value::<ReviewRun>(v)?)) {
                        Ok(run) => d.run = Some(run),
                        Err(error) => d.error = Some(error.to_string()),
                    }
                }
                cx.notify();
            });
        });
        self._tasks.push(task);
    }

    pub(crate) fn render_review(&self, window: &Window, cx: &mut Context<Self>) -> Option<AnyElement> {
        let d = self.review.as_ref()?;
        let t = theme::active(cx);
        let running = d.running;
        let chip = |id: SharedString, on: bool| {
            div()
                .id(id)
                .flex()
                .flex_row()
                .gap_1p5()
                .items_center()
                .px_2p5()
                .py_1p5()
                .rounded(zpx(theme::RADIUS))
                .border_1()
                .text_xs()
                .font_weight(gpui::FontWeight::MEDIUM)
                .when(!running, |d| d.cursor_pointer())
                .when(on, |d| d.border_color(hex(t.coral)).bg(hexa(t.coral_soft)).text_color(hex(t.text)))
                .when(!on, |d| d.border_color(hex(t.line_soft)).bg(hex(t.bg_panel)).text_color(hex(t.muted)))
        };
        let label = |s: &str| div().text_size(zpx(11.)).font_weight(gpui::FontWeight::MEDIUM).text_color(hex(t.muted)).child(s.to_string());
        let reviewers: Vec<String> = if d.ready.is_empty() { vec![d.reviewer.clone()] } else { d.ready.clone() };
        let mut reviewer_row = div().flex().flex_row().flex_wrap().gap_1p5();
        for id in reviewers {
            let pick = id.clone();
            reviewer_row = reviewer_row.child(
                chip(SharedString::from(format!("review-reviewer-{id}")), d.reviewer == id)
                    .child(harness_mark(&id, 14., hex(t.text), hex(t.bg_panel)))
                    .child(harness_name(&id))
                    .when(id == d.current, |c| c.child(div().text_size(zpx(10.)).text_color(hex(t.muted)).child("(this chat)")))
                    .on_click(cx.listener(move |this, _, _, cx| {
                        if let Some(d) = this.review.as_mut().filter(|d| !d.running) {
                            d.reviewer = pick.clone();
                        }
                        cx.notify();
                    })),
            );
        }
        let mut kinds = div().flex().flex_row().gap_1p5();
        for (kind, text) in TARGET_OPTIONS {
            kinds = kinds.child(chip(SharedString::from(format!("review-kind-{text}")), d.kind == kind).flex_1().child(text).on_click(cx.listener(move |this, _, _, cx| {
                if let Some(d) = this.review.as_mut().filter(|d| !d.running) {
                    d.kind = kind;
                }
                cx.notify();
            })));
        }
        let field = match d.kind {
            TargetKind::BaseBranch => Some(Input::new(&d.branch).small().disabled(running).into_any_element()),
            TargetKind::Commit => Some(Input::new(&d.sha).small().disabled(running).into_any_element()),
            TargetKind::Custom => Some(Textarea::new(&d.instructions).h(zpx(64.)).disabled(running).into_any_element()),
            TargetKind::Uncommitted => None,
        };
        let reviewer_name = harness_name(&d.reviewer);
        let can_start = self.review_target_value(cx).is_some();
        let start_label = if running {
            format!("Reviewing with {reviewer_name}…")
        } else if d.run.is_some() {
            "Review again".into()
        } else {
            format!("Review with {reviewer_name}")
        };
        let body_max = (window.viewport_size().height - zpx(48. + 200.)).max(zpx(160.));
        let mut body = div()
            .id("review-body")
            .max_h(body_max)
            .overflow_y_scroll()
            .flex()
            .flex_col()
            .gap_3p5()
            .child(div().flex().flex_col().gap_1p5().child(label("Reviewer")).child(reviewer_row))
            .child(div().flex().flex_col().gap_1p5().child(label("What to review")).child(kinds).children(field));
        if let Some(error) = &d.error {
            body = body.child(
                div().px_3().py_2().rounded(zpx(theme::RADIUS)).border_1().border_color(hex(t.danger)).bg(hexa(t.danger_soft)).text_xs().text_color(hex(t.danger)).child(error.clone()),
            );
        }
        if let Some(run) = &d.run {
            body = body.child(render_findings(run, &d.project_root, &t));
        }
        Some(modal(
            &t,
            zpx(640.),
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
                                        .text_sm()
                                        .font_weight(gpui::FontWeight::SEMIBOLD)
                                        .child(div().text_color(hex(t.coral)).child(icon("file-search")))
                                        .child("Review changes"),
                                )
                                .child(div().mt_1().text_xs().text_color(hex(t.muted)).child(format!(
                                    "A second harness reviews {} on a fresh, read-only session. This runs a real agent turn and uses model credits.",
                                    if d.project_name.is_empty() { "the project" } else { d.project_name.as_str() }
                                ))),
                        )
                        .child(Button::new("review-close").ghost().xsmall().icon(icon("close")).tooltip("Close review dialog").disabled(running).on_click(cx.listener(|this, _, _, cx| {
                            this.review = None;
                            cx.notify();
                        }))),
                )
                .child(body)
                .child(
                    div().flex().flex_row().justify_between().pt_3p5().border_t_1().border_color(hex(t.line_soft)).child(
                        if d.current == "codex" && self.caps().review_start {
                            Button::new("review-inline")
                                .ghost()
                                .small()
                                .label("Review inline in this Codex chat")
                                .disabled(running)
                                .on_click(cx.listener(|this, _, _, cx| {
                                    this.review = None;
                                    this.review_inline(cx);
                                }))
                                .into_any_element()
                        } else {
                            div().into_any_element()
                        },
                    ).child(
                        Button::new("review-start")
                            .primary()
                            .small()
                            .when(running, |b| b.icon(icon("loader-circle")))
                            .label(start_label)
                            .disabled(running || !can_start)
                            .on_click(cx.listener(|this, _, _, cx| this.start_review(cx))),
                    ),
                ),
        ))
    }
}

fn render_findings(run: &ReviewRun, project_root: &str, t: &theme::Tokens) -> AnyElement {
    let r = &run.result;
    let unreadable = r.parse_error == Some(true);
    let correct = r.overall_correctness == "patch is correct" && !unreadable;
    let badge = if unreadable { "Unreadable review" } else if correct { "Looks correct" } else { "Issues found" };
    let mut summary = div().p_3().rounded(zpx(theme::RADIUS_LG)).border_1().border_color(hex(t.line_soft)).bg(hex(t.bg_panel)).child(
        div()
            .flex()
            .flex_row()
            .flex_wrap()
            .items_center()
            .gap_2()
            .child(
                div()
                    .px_2()
                    .py_0p5()
                    .rounded(zpx(theme::RADIUS))
                    .text_xs()
                    .font_weight(gpui::FontWeight::MEDIUM)
                    .when(correct, |d| d.bg(hex(t.bg_hover)).text_color(hex(t.text)))
                    .when(!correct, |d| d.bg(hex(t.danger)).text_color(gpui::white()))
                    .child(badge),
            )
            .child(div().text_size(zpx(11.)).text_color(hex(t.muted)).child(run_meta(run))),
    );
    if !r.overall_explanation.is_empty() {
        summary = summary.child(div().mt_2().text_xs().text_color(hex(t.text_secondary)).child(r.overall_explanation.clone()));
    }
    let mut section = div().flex().flex_col().gap_3().child(summary);
    if r.findings.is_empty() {
        return section.child(div().text_xs().text_color(hex(t.muted)).child("No findings.")).into_any_element();
    }
    for priority in 0..4u8 {
        let findings: Vec<&Finding> = r.findings.iter().filter(|f| f.priority == priority).collect();
        if findings.is_empty() {
            continue;
        }
        let p = priority as usize;
        let mut group = div().flex().flex_col().gap_1p5().child(
            div()
                .text_size(zpx(11.))
                .font_weight(gpui::FontWeight::SEMIBOLD)
                .text_color(hex(t.muted))
                .child(format!("{} · {} ({})", PRIORITY_LABELS[p], PRIORITY_DESCRIPTIONS[p], findings.len())),
        );
        for f in findings {
            let location = f.code_location.as_ref().map(|l| {
                let range = if l.line_range.start == l.line_range.end { l.line_range.start.to_string() } else { format!("{}-{}", l.line_range.start, l.line_range.end) };
                format!("{}:{range}", project_relative_path(&l.file, project_root))
            });
            group = group.child(
                div()
                    .px_3()
                    .py_2p5()
                    .rounded(zpx(theme::RADIUS_LG))
                    .border_1()
                    .border_color(hex(t.line_soft))
                    .bg(hex(t.bg_raised))
                    .child(
                        div()
                            .flex()
                            .flex_row()
                            .justify_between()
                            .gap_3()
                            .child(div().min_w_0().text_xs().font_weight(gpui::FontWeight::MEDIUM).child(finding_title(&f.title)))
                            .child(div().flex_none().text_size(zpx(10.)).text_color(hex(t.muted)).child(format!("{}%", (f.confidence_score * 100.).round()))),
                    )
                    .children(location.map(|l| div().mt_0p5().text_size(zpx(11.)).font_family(crate::MONO_FONT).text_color(hex(t.coral)).overflow_hidden().whitespace_nowrap().text_ellipsis().child(l)))
                    .when(!f.body.is_empty(), |d| d.child(div().mt_1p5().text_xs().text_color(hex(t.text_secondary)).child(f.body.clone()))),
            );
        }
        section = section.child(group);
    }
    section.into_any_element()
}

/// `review/start` params: the last turn when there is one.
pub fn review_start_params(thread_id: &str, last_turn: Option<&str>, idempotency_key: &str) -> Value {
    let mut params = json!({ "threadId": thread_id, "idempotencyKey": idempotency_key });
    if let Some(turn) = last_turn {
        params["turnId"] = json!(turn);
    }
    params
}

#[cfg(test)]
mod tests {
    use super::*;

    // review-ui-model.test.ts: "the default reviewer is a different harness than the current chat".
    #[test]
    fn default_reviewer_is_another_harness() {
        let ready = |ids: &[&str]| ids.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        assert_eq!(default_reviewer_harness("claude", &ready(&["claude", "codex", "cursor"])), "codex");
        assert_eq!(default_reviewer_harness("codex", &ready(&["codex", "cursor", "claude"])), "claude");
        assert_eq!(default_reviewer_harness("codex", &ready(&["codex", "grok"])), "grok");
        assert_eq!(default_reviewer_harness("codex", &ready(&["codex"])), "codex");
    }

    // review-ui-model.test.ts: "finding paths are shown relative to the project root".
    #[test]
    fn finding_paths_are_project_relative() {
        assert_eq!(project_relative_path("/repo/src/a.ts", "/repo"), "src/a.ts");
        assert_eq!(project_relative_path("/repo/src/a.ts", "/repo/"), "src/a.ts");
        assert_eq!(project_relative_path("./src/a.ts", "/repo"), "src/a.ts");
        assert_eq!(project_relative_path("/repo", "/repo"), "");
        assert_eq!(project_relative_path("/other/a.ts", "/repo"), "/other/a.ts");
    }

    // ReviewChangesDialog.tsx `reviewTarget()` and `start()`.
    #[test]
    fn request_carries_target_and_own_model_only() {
        assert_eq!(review_target(TargetKind::BaseBranch, "  ", "", ""), None);
        assert_eq!(review_target(TargetKind::Commit, "", " abc ", ""), Some(json!({ "type": "commit", "sha": "abc", "title": null })));
        let target = review_target(TargetKind::Uncommitted, "", "", "").unwrap();
        assert_eq!(
            review_request("codex", "claude", Some("sonnet"), target.clone(), "local-1", "/repo"),
            json!({ "harness": "codex", "target": { "type": "uncommittedChanges" }, "projectId": "local-1", "projectRoot": "/repo" })
        );
        assert_eq!(review_request("claude", "claude", Some("sonnet"), target, "local-1", "/repo")["modelRef"], "sonnet");
    }

    #[test]
    fn meta_and_titles() {
        let run: ReviewRun = serde_json::from_value(json!({
            "harness": "codex", "target": "uncommitted changes", "truncated": true, "path": "native",
            "approvals": { "allowed": 1, "denied": 0, "answered": [] },
            "result": { "findings": [], "overall_correctness": "patch is correct", "overall_explanation": "", "overall_confidence_score": 0.87 }
        }))
        .unwrap();
        assert_eq!(run_meta(&run), "codex · uncommitted changes · diff truncated · auto-answered 1 approval (1 allowed, 0 denied) · confidence 87%");
        assert_eq!(finding_title("[P1] Null check missing"), "Null check missing");
        assert_eq!(finding_title("Plain"), "Plain");
    }

    // useUnifiedAgentChat.ts `review`: `{ threadId, ...(lastTurnId ? { turnId } : {}), idempotencyKey }`.
    #[test]
    fn review_start_sends_the_last_turn() {
        assert_eq!(review_start_params("t1", Some("u3"), "k"), json!({ "threadId": "t1", "turnId": "u3", "idempotencyKey": "k" }));
        assert_eq!(review_start_params("t1", None, "k"), json!({ "threadId": "t1", "idempotencyKey": "k" }));
    }
}
