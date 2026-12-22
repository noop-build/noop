//! "Review changes" (Desktop `ReviewChangesDialog.tsx`): a second harness reviews the chat's
//! project on a fresh, read-only session through `review/run`, and the findings render grouped by
//! priority. Gated by `review_run`, for a local chat whose project has a root; any other chat gets
//! the inline `review/start` after "Start a review of the current changes?".

use crate::theme::TextSize as _;
use crate::scrollbar::Scrollbars as _;
use crate::theme::zpx;
use gpui::{
    AnyElement, AppContext as _, Context, Entity, InteractiveElement as _, IntoElement, ParentElement as _, SharedString,
    StatefulInteractiveElement as _, Styled as _, Window, div, prelude::FluentBuilder as _, };
use gpui_component::input::{Input, InputState, Textarea, TextareaState};
use serde::Deserialize;
use serde_json::{Value, json};

use crate::{
    NoopApp,
    assets::{harness_mark, icon},
    controls::{BadgeVariant, Button, TsInput as _, badge},
    dialog::modal,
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
pub fn review_request(reviewer: &str, current: &str, current_model: Option<&str>, target: Value, project_root: &str) -> Value {
    let mut params = json!({ "harness": reviewer, "target": target, "projectRoot": project_root });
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
    pub answered: Vec<AnsweredApproval>,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default)]
pub struct AnsweredApproval {
    /// "allow" | "deny".
    pub decision: String,
    pub subject: String,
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

thread_local! {
    /// The branch, SHA and focus fields outlive the dialog (`useState` in the mounted dialog).
    static LAST_FIELDS: std::cell::RefCell<[String; 3]> = std::cell::RefCell::new(["main".into(), String::new(), String::new()]);
}

pub struct ReviewDialog {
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
    /// `onReview` (DesktopApp): with `review_run` and the chat's project root, "Review changes";
    /// without a root (or on a host without `review/run`), "Start a review of the current
    /// changes?" and the inline `review/start`.
    pub fn open_review(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(thread_id) = self.selected.clone() else { return };
        let project = self
            .sidebar
            .chat(&thread_id)
            .and_then(|c| self.sidebar.canvas.projects.iter().find(|p| p.project_id == c.project_id))
            .filter(|p| !p.root.is_empty() && !p.root.starts_with("cloud://"))
            .cloned();
        let Some(project) = project.filter(|_| self.caps().review_run) else {
            if self.caps().review_start {
                self.confirm_inline_review(cx);
            }
            return;
        };
        let current = self.sidebar.bot_of_thread(&thread_id).and_then(|b| b.harness.clone()).unwrap_or_default();
        let [last_branch, last_sha, last_instructions] = LAST_FIELDS.with(|f| f.borrow().clone());
        let branch = cx.new(|cx| {
            let mut s = InputState::new(window, cx).placeholder("main");
            s.set_value(last_branch, window, cx);
            s
        });
        let sha = cx.new(|cx| {
            let mut s = InputState::new(window, cx).placeholder("Commit SHA");
            s.set_value(last_sha, window, cx);
            s
        });
        let instructions = cx.new(|cx| {
            let mut s = TextareaState::new(window, cx).auto_grow(3, 20);
            s.set_value(last_instructions, window, cx);
            s
        });
        for (i, e) in [branch.clone(), sha.clone()].into_iter().enumerate() {
            cx.subscribe(&e, move |_, state, _: &gpui_component::input::InputEvent, cx| {
                let value = state.read(cx).value().to_string();
                LAST_FIELDS.with(|f| f.borrow_mut()[i] = value);
                cx.notify();
            })
            .detach();
        }
        cx.subscribe(&instructions, |_, state, _: &gpui_component::input::InputEvent, cx| {
            let value = state.read(cx).value().to_string();
            LAST_FIELDS.with(|f| f.borrow_mut()[2] = value);
            cx.notify();
        })
        .detach();
        // `availability === 'detected'` agents when the snapshot is loaded, else the host's list.
        let detected: Option<Vec<String>> = self
            .settings
            .accounts
            .statuses
            .local_agents
            .as_ref()
            .map(|s| s.agents.iter().filter(|a| a.availability == "detected").map(|a| a.id.clone()).collect());
        let name = if project.display_name.is_empty() {
            project.root.split(['/', '\\']).filter(|s| !s.is_empty()).last().unwrap_or(&project.root).to_string()
        } else {
            project.display_name.clone()
        };
        let host = self.host.clone();
        let task = cx.spawn(async move |this, cx| {
            let ready = match detected {
                Some(ids) => ids,
                None => host.agent_ids().await.unwrap_or_default(),
            };
            let thread = host.read_thread(&thread_id).await.ok();
            let _ = this.update(cx, |this, cx| {
                this.review = Some(ReviewDialog {
                    project_root: project.root,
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
        self.refresh_active_git_status(cx);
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

    /// `orchestration.refreshGitStatus()` before an inline review: the active project's dirty count.
    fn refresh_active_git_status(&mut self, cx: &mut Context<Self>) {
        let Some(project) = self.desktop_project.active.clone().filter(|_| self.caps().desktop_workspace) else { return };
        let host = self.host.clone();
        let task = cx.spawn(async move |this, cx| {
            let result = host.desktop_invoke("desktop:workspace-git-status", vec![json!(project)]).await;
            let _ = this.update(cx, |this, cx| {
                if this.desktop_project.active.as_deref() == Some(project.as_str()) {
                    if let Some(n) = result.ok().and_then(|v| v["dirtyCount"].as_f64()) {
                        this.desktop_project.dirty_count = n.max(0.).floor() as usize;
                        cx.notify();
                    }
                }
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
        let params = review_request(&d.reviewer, &d.current, d.current_model.as_deref(), target, &d.project_root);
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

    pub(crate) fn render_review(&self, cx: &mut Context<Self>) -> Option<AnyElement> {
        let d = self.review.as_ref()?;
        let t = theme::active(cx);
        let running = d.running;
        let (line, fg) = (hex(t.line), hex(t.text));
        let chip = |id: SharedString, on: bool, hover_border: bool| {
            div()
                .id(id)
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
                .when(!running, |d| d.cursor_pointer())
                .when(on, |d| d.border_color(hex(t.coral)).bg(hexa(t.coral_soft)).text_color(hex(t.text)))
                .when(!on, |d| {
                    d.border_color(hex(t.line_soft)).bg(hex(t.bg_inset)).text_color(hex(t.muted)).when(!running, |d| {
                        d.hover(move |s| if hover_border { s.border_color(line).text_color(fg) } else { s.text_color(fg) })
                    })
                })
        };
        let label = |s: &str| div().text_size(zpx(11.)).font_weight(gpui::FontWeight::MEDIUM).text_color(hex(t.muted)).child(s.to_string());
        let reviewers: Vec<String> = if d.ready.is_empty() { vec![d.reviewer.clone()] } else { d.ready.clone() };
        let mut reviewer_row = div().flex().flex_row().flex_wrap().gap_1p5();
        for id in reviewers {
            let pick = id.clone();
            reviewer_row = reviewer_row.child(
                chip(SharedString::from(format!("review-reviewer-{id}")), d.reviewer == id, true)
                    .child(harness_mark(&id, 14., hex(t.text), hex(t.bg_panel)))
                    .child(if d.ready.is_empty() { id.clone() } else { self.agent_display_name(&id) })
                    .when(id == d.current, |c| c.child(div().text_size(zpx(10.)).text_color(hex(t.muted)).child("(this chat)")))
                    .on_click(cx.listener(move |this, _, _, cx| {
                        if let Some(d) = this.review.as_mut().filter(|d| !d.running) {
                            d.reviewer = pick.clone();
                        }
                        cx.notify();
                    })),
            );
        }
        let mut kinds = div().grid().grid_cols(4).gap_1p5();
        for (kind, text) in TARGET_OPTIONS {
            kinds = kinds.child(chip(SharedString::from(format!("review-kind-{text}")), d.kind == kind, false).px_2().child(text).on_click(cx.listener(move |this, _, _, cx| {
                if let Some(d) = this.review.as_mut().filter(|d| !d.running) {
                    d.kind = kind;
                }
                cx.notify();
            })));
        }
        let field = match d.kind {
            TargetKind::BaseBranch => Some(Input::new(&d.branch).ts(cx).disabled(running).into_any_element()),
            TargetKind::Commit => Some(Input::new(&d.sha).ts(cx).font_family(crate::MONO_FONT).disabled(running).into_any_element()),
            TargetKind::Custom => Some(
                div()
                    .relative()
                    .child(Textarea::new(&d.instructions).ts(cx).min_h(zpx(64.)).disabled(running))
                    .children(crate::controls::textarea_placeholder(&d.instructions, "What should the reviewer focus on? (uncommitted changes are included)", 12., 16., cx))
                    .into_any_element(),
            ),
            TargetKind::Uncommitted => None,
        };
        let reviewer_name = if d.ready.iter().any(|r| *r == d.reviewer) { self.agent_display_name(&d.reviewer) } else { d.reviewer.clone() };
        let can_start = self.review_target_value(cx).is_some();
        let start_label = if running {
            format!("Reviewing with {reviewer_name}…")
        } else if d.run.is_some() {
            "Review again".into()
        } else {
            format!("Review with {reviewer_name}")
        };
        let mut body = div()
            .id("review-body")
            .min_h_0()
            .overflow_y_scroll()
            .flex()
            .flex_col()
            .gap_3p5()
            .child(div().flex().flex_col().gap_1p5().child(label("Reviewer")).child(reviewer_row))
            .child(div().flex().flex_col().gap_1p5().child(label("What to review")).child(kinds).children(field));
        if let Some(error) = &d.error {
            body = body.child(
                div().px_3().py_2().rounded(zpx(theme::RADIUS_MD)).border_1().border_color(hex(t.danger).opacity(0.4)).bg(hex(t.danger).opacity(0.05)).t_xs().text_color(hex(t.danger)).child(error.clone()),
            );
        }
        if let Some(run) = &d.run {
            body = body.child(render_findings(run, &d.project_root, self.caps().reveal_path, &t, cx));
        }
        Some(modal(
            640.,
            div()
                .flex()
                .flex_col()
                .min_h_0()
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
                                        .t_sm()
                                        .font_weight(gpui::FontWeight::SEMIBOLD)
                                        .child(div().text_color(hex(t.coral)).child(icon("file-search")))
                                        .child("Review changes"),
                                )
                                .child(div().mt_1().t_xs().text_color(hex(t.muted)).child(format!(
                                    "A second harness reviews {} on a fresh, read-only session. This runs a real agent turn and uses model credits.",
                                    if d.project_name.is_empty() { "the project" } else { d.project_name.as_str() }
                                ))),
                        )
                        .child(Button::new("review-close").ghost().icon_xs().icon(icon("close")).icon_size(16.).disabled(running).on_click(cx.listener(|this, _, _, cx| {
                            this.review = None;
                            cx.notify();
                        }))),
                )
                .child(body.scrollbars())
                .child(
                    div().flex().flex_row().justify_between().pt_3p5().border_t_1().border_color(hex(t.line_soft)).child(
                        if d.current == "codex" && self.caps().review_start {
                            Button::new("review-inline")
                                .ghost()
                                .sm()
                                .text_color(hex(t.muted))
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
                            .sm()
                            .when(running, |b| b.icon(icon("loader-circle")).spinning(true))
                            .label(start_label)
                            .disabled(running || !can_start)
                            .on_click(cx.listener(|this, _, _, cx| this.start_review(cx))),
                    ),
                ),
        )
        .max_h(720., 48.)
        .on_close(cx.listener(move |this, _, _, cx| {
            if !running {
                this.review = None;
                cx.notify();
            }
        }))
        .into_any_element())
    }
}

fn render_findings(run: &ReviewRun, project_root: &str, can_reveal: bool, t: &theme::Tokens, cx: &mut Context<NoopApp>) -> AnyElement {
    let r = &run.result;
    let unreadable = r.parse_error == Some(true);
    let correct = r.overall_correctness == "patch is correct" && !unreadable;
    let verdict = if unreadable { "Unreadable review" } else if correct { "Looks correct" } else { "Issues found" };
    // The approvals' `title`: one "Allowed: …" / "Denied: …" line each.
    let approvals_tip: Option<SharedString> = run.approvals.as_ref().filter(|a| !a.answered.is_empty()).map(|a| {
        a.answered.iter().map(|e| format!("{}: {}", if e.decision == "allow" { "Allowed" } else { "Denied" }, e.subject)).collect::<Vec<_>>().join("\n").into()
    });
    let mut summary = div().p_3().rounded(zpx(theme::RADIUS_LG)).border_1().border_color(hex(t.line_soft)).bg(hex(t.bg_inset)).child(
        div()
            .flex()
            .flex_row()
            .flex_wrap()
            .items_center()
            .gap_2()
            .child(badge(if correct { BadgeVariant::Secondary } else { BadgeVariant::Destructive }, verdict, cx))
            .child(
                div()
                    .id("review-run-meta")
                    .text_size(zpx(11.))
                    .text_color(hex(t.muted))
                    .when_some(approvals_tip, |d, tip| d.tooltip(move |window, cx| gpui_component::tooltip::Tooltip::new(tip.clone()).build(window, cx)))
                    .child(run_meta(run)),
            ),
    );
    if !r.overall_explanation.is_empty() {
        summary = summary.child(div().mt_2().t_xs().line_height(gpui::relative(1.625)).text_color(hex(t.text_secondary)).child(r.overall_explanation.clone()));
    }
    let mut section = div().flex().flex_col().gap_3().child(summary);
    if r.findings.is_empty() {
        return section.child(div().t_xs().text_color(hex(t.muted)).child("No findings.")).into_any_element();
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
        for (index, f) in findings.into_iter().enumerate() {
            // Shown only with a path: a button that reveals the file ("Reveal in Finder").
            let location = f.code_location.as_ref().and_then(|l| {
                let relative = project_relative_path(&l.file, project_root);
                if relative.is_empty() {
                    return None;
                }
                let range = if l.line_range.start == l.line_range.end { l.line_range.start.to_string() } else { format!("{}-{}", l.line_range.start, l.line_range.end) };
                let label = format!("{relative}:{range}");
                let path = if relative.starts_with('/') { relative } else { format!("{}/{relative}", project_root.trim_end_matches(['/', '\\'])) };
                Some(
                    div()
                        .id(SharedString::from(format!("review-finding-location-{priority}-{index}")))
                        .mt_0p5()
                        .max_w_full()
                        .cursor_pointer()
                        .text_size(zpx(11.))
                        .font_family(crate::MONO_FONT)
                        .text_color(hex(t.coral))
                        .overflow_hidden()
                        .whitespace_nowrap()
                        .text_ellipsis()
                        .hover(|s| s.underline())
                        .tooltip(|window, cx| gpui_component::tooltip::Tooltip::new("Reveal in Finder").build(window, cx))
                        .when(can_reveal, |d| d.on_click(move |_, _, cx| crate::net::reveal_path(&path, cx)))
                        .child(label),
                )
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
                            .items_start()
                            .justify_between()
                            .gap_3()
                            .child(div().min_w_0().t_xs().font_weight(gpui::FontWeight::MEDIUM).child(finding_title(&f.title)))
                            .child(div().flex_none().text_size(zpx(10.)).text_color(hex(t.muted)).child(format!("{}%", (f.confidence_score * 100.).round()))),
                    )
                    .children(location)
                    .when(!f.body.is_empty(), |d| d.child(div().mt_1p5().t_xs().line_height(gpui::relative(1.625)).text_color(hex(t.text_secondary)).child(f.body.clone()))),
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
            review_request("codex", "claude", Some("sonnet"), target.clone(), "/repo"),
            json!({ "harness": "codex", "target": { "type": "uncommittedChanges" }, "projectRoot": "/repo" })
        );
        assert_eq!(review_request("claude", "claude", Some("sonnet"), target, "/repo")["modelRef"], "sonnet");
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
