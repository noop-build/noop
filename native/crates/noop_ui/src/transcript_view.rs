//! Renders one transcript turn the way `UnifiedTurnTranscript.tsx` (`ConversationTurn`,
//! `TurnWorkingStatusBar`, `renderTurnSegment`) and `AgentItemView.tsx` (`AgentItemView`,
//! `ActivityGroup`, `ActivityTool`, `ActivityDetails`, `InlineDiffFileCard`) do: the same
//! content and disclosure defaults, plain GPUI styling.

use crate::scrollbar::Scrollbars as _;
use crate::{
    theme::TextSize as _,
    theme::{self, RADIUS_LG, RADIUS_MD, RADIUS_SM, hex, hexa, zpx},
};
use gpui::{
    Animation, AnimationExt as _, AnyElement, Context, HighlightStyle, Hsla, InteractiveElement as _, IntoElement,
    ParentElement as _, SharedString, SharedUri, StatefulInteractiveElement as _, Styled as _, StyledImage as _,
    StyledText, div, img, prelude::FluentBuilder as _, };
use noop_client::protocol::{Item, ItemBody, ToolCall};

use crate::{
    MONO_FONT, NoopApp,
    controls::Button,
    transcript::{self as model, Category, DiffKind, EditFile, Segment, TaskStatus},
    turn_rollup::{self, OpenedPullRequest, TurnDiffSummary},
};

/// Max height of a code or output block.
const CODE_MAX_HEIGHT: f32 = 320.;
/// Max height of a diff body.
const DIFF_MAX_HEIGHT: f32 = 288.;

#[derive(Clone, Copy)]
struct Palette {
    fg: Hsla,
    muted: Hsla,
    /// `--faint`.
    faint: Hsla,
    /// `--text-secondary` (`text-ink-secondary`).
    ink2: Hsla,
    /// `--line` (`border-border`).
    border: Hsla,
    /// `--line-soft` (`border-border-subtle`).
    soft: Hsla,
    /// `--bg-panel` (`bg-muted`).
    code_bg: Hsla,
    /// `--bg-hover` (`bg-secondary`, `bg-accent`).
    hover: Hsla,
    /// `--bg-raised` (`bg-card`).
    card: Hsla,
    /// `--bg-inset`.
    inset: Hsla,
    success: Hsla,
    success_soft: Hsla,
    danger: Hsla,
    danger_soft: Hsla,
    danger_border: Hsla,
    primary: Hsla,
    bg: Hsla,
}

/// `data:image/<type>;base64,<data>` as a GPUI image; other sources are not displayable here.
pub(crate) fn decode_data_image(src: &str) -> Option<gpui::Image> {
    let rest = src.strip_prefix("data:image/")?;
    let (meta, data) = rest.split_once(',')?;
    let (subtype, encoding) = meta.split_once(';')?;
    if encoding != "base64" {
        return None;
    }
    let format = match subtype {
        "png" => gpui::ImageFormat::Png,
        "jpeg" | "jpg" => gpui::ImageFormat::Jpeg,
        "gif" => gpui::ImageFormat::Gif,
        "webp" => gpui::ImageFormat::Webp,
        "bmp" => gpui::ImageFormat::Bmp,
        "svg+xml" => gpui::ImageFormat::Svg,
        _ => return None,
    };
    Some(gpui::Image::from_bytes(format, decode_base64(data)?))
}

fn decode_base64(data: &str) -> Option<Vec<u8>> {
    let value = |c: u8| -> Option<u32> {
        Some(match c {
            b'A'..=b'Z' => c - b'A',
            b'a'..=b'z' => c - b'a' + 26,
            b'0'..=b'9' => c - b'0' + 52,
            b'+' | b'-' => 62,
            b'/' | b'_' => 63,
            _ => return None,
        } as u32)
    };
    let mut out = Vec::with_capacity(data.len() * 3 / 4);
    let (mut acc, mut bits) = (0u32, 0u32);
    for c in data.bytes().filter(|c| !c.is_ascii_whitespace() && *c != b'=') {
        acc = (acc << 6) | value(c)?;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((acc >> bits) as u8);
        }
    }
    Some(out)
}

/// The disclosure chevron (`ChevronRight`, turned down when open).
fn chevron(open: bool) -> gpui_component::Icon {
    crate::assets::icon(if open { "chevron-down" } else { "chevron-right" })
}

/// `MessageResponse`: Streamdown-styled Markdown (`code_view`).
fn markdown_view(
    state: &gpui::Entity<gpui_component::text::TextViewState>,
    fg: Option<Hsla>,
    text: f32,
    cx: &Context<NoopApp>,
) -> gpui_base::text::TextView {
    crate::code_view::markdown_view(state, fg, text, cx.entity().downgrade(), cx)
}

/// The transcript's centered column (`w-[min(720px,calc(100%-48px))]`); the composer's is 16px wider
/// in a narrow chat (`calc(100%-32px)`).
pub(crate) fn chat_column(child: impl IntoElement) -> gpui::Div {
    div().w_full().flex_none().px(zpx(24.)).child(div().w_full().max_w(zpx(720.)).mx_auto().child(child))
}

fn id(prefix: &str, key: &str) -> SharedString {
    SharedString::from(format!("{prefix}-{key}"))
}

impl NoopApp {
    fn palette(&self, cx: &Context<Self>) -> Palette {
        let t = theme::active(cx);
        Palette {
            fg: hex(t.text),
            muted: hex(t.muted),
            faint: hex(t.faint),
            ink2: hex(t.text_secondary),
            border: hex(t.line),
            soft: hex(t.line_soft),
            code_bg: hex(t.bg_panel),
            hover: hex(t.bg_hover),
            card: hex(t.bg_raised),
            inset: hex(t.bg_inset),
            success: hex(t.mint),
            success_soft: hexa(t.mint_soft),
            danger: hex(t.danger),
            danger_soft: hexa(t.danger_soft),
            danger_border: hexa(t.danger_border),
            primary: hex(t.coral),
            bg: hex(t.bg_canvas),
        }
    }

    /// One transcript list row: turn `ix` (`ConversationTurn`), its footer (Vault cards) and
    /// its rule markers, spaced as `UnifiedTurnTranscript`'s column (`space-y-10 pt-10 pb-8`,
    /// narrow `space-y-5 py-4`). An empty stopped turn is left out before any of that, as TS
    /// filters it. The last row also carries the thread's memory notes.
    pub(crate) fn render_turn(&mut self, ix: usize, cx: &mut Context<Self>) -> AnyElement {
        let visible = |t: &noop_client::protocol::Turn| !model::is_empty_stopped_turn(t);
        let first = self.turns.iter().position(visible);
        let last = self.turns.iter().rposition(visible);
        // `@max-[32rem]/chat`.
        let narrow = self.transcript_ui.narrow;
        let (top, gap, bottom) = if narrow { (16., 20., 16.) } else { (40., 40., 32.) };
        let mut row = div().w_full().flex().flex_col();
        if self.turns.get(ix).is_some_and(visible) {
            let body = self.render_turn_body(ix, last == Some(ix), cx);
            let markers = self.render_rule_markers(ix, gap, cx);
            row = row
                .pt(zpx(if first == Some(ix) { top } else { gap }))
                .child(body)
                .children(self.render_turn_footer(ix, gap, cx))
                .children(markers)
                .when(last == Some(ix), |d| d.pb(zpx(bottom)));
        }
        let row = chat_column(row).into_any_element();
        if ix + 1 != self.turns.len() {
            return row;
        }
        match self.render_thread_memory_notes(cx) {
            Some(notes) => div().flex().flex_col().child(row).child(chat_column(notes).pb_6()).into_any_element(),
            None => row,
        }
    }

    /// `RuleApprovalMarker`s of turn `ix`: `-mt-6 space-y-1` after the turn's footer.
    fn render_rule_markers(&self, ix: usize, gap: f32, cx: &mut Context<Self>) -> Option<AnyElement> {
        let turn_id = &self.turns.get(ix)?.turn_id;
        let p = self.palette(cx);
        let markers: Vec<AnyElement> = self
            .approvals
            .iter()
            .filter(|a| &a.turn_id == turn_id)
            .filter_map(|a| {
                let rule = a.auto_approved_by_rule.clone()?;
                let command = crate::approval_model::approval_detail(a).command.filter(|c| !c.is_empty());
                Some(
                    div()
                        .flex()
                        .flex_row()
                        .min_w_0()
                        .items_center()
                        .gap_1p5()
                        .text_size(zpx(11.))
                        .line_height(zpx(16.))
                        .text_color(p.muted)
                        .child(crate::assets::icon("shield-check").size(zpx(12.)).flex_none())
                        .child(
                            div()
                                .flex_none()
                                .flex()
                                .flex_row()
                                .child("Auto-approved by rule\u{a0}")
                                .child(div().font_family(MONO_FONT).text_color(p.ink2).child(rule)),
                        )
                        .when_some(command, |d, command| {
                            d.child(
                                div()
                                    .min_w_0()
                                    .overflow_hidden()
                                    .whitespace_nowrap()
                                    .text_ellipsis()
                                    .opacity(0.8)
                                    .font_family(MONO_FONT)
                                    .child(format!("· {command}")),
                            )
                        })
                        .into_any_element(),
                )
            })
            .collect();
        (!markers.is_empty())
            .then(|| div().mt(zpx(gap - 24.)).flex().flex_col().gap_1().children(markers).into_any_element())
    }

    fn render_turn_body(&mut self, ix: usize, latest: bool, cx: &mut Context<Self>) -> AnyElement {
        let Some(turn) = self.turns.get(ix) else { return div().into_any_element() };
        let p = self.palette(cx);
        let running = model::is_running_status(&turn.status);
        // A stopped turn is a quiet state, never an error.
        let interrupted = model::is_interrupted_turn_status(&turn.status);
        let turn_error = if !running && !interrupted { turn.error.as_ref() } else { None };
        let items = model::turn_render_items(turn);
        let layout = model::build_turn_fold_layout(&items, &turn.status, turn_error.is_some());
        let failed_count = items.iter().filter(|i| model::is_failed(i)).count();
        let has_assistant_text = items.iter().any(|i| i.agent_text().is_some_and(|t| !t.trim().is_empty()));
        let user_prompt = model::extract_turn_user_prompt(&items);
        let opening = layout.user.first().and_then(|s| match s {
            Segment::Item(i) => Some(i.item_id.clone()),
            _ => None,
        });
        let now_ms = web_time::SystemTime::now().duration_since(web_time::UNIX_EPOCH).map_or(0, |d| d.as_millis() as i64);
        let status = model::describe_turn_working_status(turn, &items, now_ms);
        let expanded = self.transcript_ui.expanded_turns.contains(&turn.turn_id);
        let turn_id = turn.turn_id.clone();
        let is_failed_turn = turn.status == "failed";
        let busy = self.chat.operation.is_some();
        let actions = self.response_actions(ix, turn, latest);
        self.response_actions = actions.clone();

        // `space-y-5`.
        let mut column = div().w_full().flex().flex_col().gap(zpx(20.));
        for segment in &layout.user {
            column = column.child(self.render_segment(ix, segment, opening.as_deref(), CommandViews::Inline, p, cx));
        }

        // `TurnWorkingStatusBar`: `flex min-h-8 items-center gap-1.5 border-b border-border-subtle
        // py-1 text-xs text-muted-foreground tabular-nums`.
        let status_color = if is_failed_turn { p.danger } else { p.muted };
        let mut bar = div()
            .flex()
            .flex_row()
            .w_full()
            .min_h(zpx(32.))
            .gap_1p5()
            .items_center()
            .py_1()
            .border_b_1()
            .border_color(p.soft)
            .t_xs()
            .font_features(theme::tabular_nums())
            .text_color(status_color)
            .child(div().flex_none().font_weight(crate::theme::medium()).child(status.label.clone()));
        if running {
            if let Some(live) = &status.live_activity_text {
                bar = bar.child(
                    div()
                        .min_w_0()
                        .overflow_hidden()
                        .whitespace_nowrap()
                        .text_ellipsis()
                        .text_color(p.faint)
                        .child(format!("· {live}")),
                );
            }
        } else if failed_count > 0 {
            bar = bar.child(div().flex_none().text_color(p.danger).child(format!("· {failed_count} failed")));
        }
        if !running && layout.can_fold {
            bar = bar.child(chevron(expanded).size(zpx(14.)).flex_none());
            let toggle = turn_id.clone();
            let hover = if is_failed_turn { p.danger } else { p.fg };
            column = column.child(bar.id(id("turn-toggle", &turn_id)).cursor_pointer().hover(move |s| s.text_color(hover)).on_click(
                cx.listener(move |this, _, _, cx| {
                    let key = toggle.clone();
                    this.set_open(
                        ix,
                        |ui| {
                            if !ui.expanded_turns.remove(&key) {
                                ui.expanded_turns.insert(key);
                            }
                        },
                        cx,
                    )
                }),
            ));
        } else {
            column = column.child(bar);
        }

        let skills = model::loaded_skills(&items);
        if !skills.is_empty() {
            let bot = self.selected.as_deref().and_then(|id| self.sidebar.bot_of_thread(id));
            let accent = self.chat_accent(cx);
            let action = if bot.is_some() { "loaded" } else { "Loaded" };
            let noun = if skills.len() == 1 { "skill" } else { "skills" };
            column = column.child(
                div()
                    .flex()
                    .flex_wrap()
                    .items_center()
                    .gap_1p5()
                    .t_xs()
                    .text_color(p.muted)
                    .child(crate::assets::icon("skill").size(zpx(14.)).text_color(accent))
                    .when_some(bot, |row, bot| {
                        row.child(div().text_color(p.fg).font_weight(gpui::FontWeight::SEMIBOLD).child(bot.name.clone()))
                    })
                    .child(format!("{action} {noun}"))
                    .children(skills.into_iter().map(|name| {
                        div()
                            .max_w_full()
                            .px_1p5()
                            .py(zpx(2.))
                            .rounded(zpx(RADIUS_SM))
                            .bg(accent.opacity(0.1))
                            .text_color(p.fg)
                            .font_family(MONO_FONT)
                            .child(name)
                    })),
            );
        }

        if running {
            let mut work = div().flex().flex_col().gap(zpx(20.));
            for segment in &layout.chronological {
                work = work.children(self.render_segment_opt(ix, segment, opening.as_deref(), CommandViews::Inline, p, cx));
            }
            column = column.child(work);
        } else {
            if layout.can_fold && expanded {
                // `space-y-2.5 border-l-2 border-border-subtle py-1 pl-3.5`.
                let mut folded = div().flex().flex_col().gap_2p5().pl_3p5().py_1().border_l_2().border_color(p.soft);
                for (segment, _) in layout.chronological.iter().zip(&layout.folded).filter(|(_, f)| **f) {
                    folded = folded.children(self.render_segment_opt(ix, segment, opening.as_deref(), CommandViews::Without, p, cx));
                }
                column = column.child(folded);
            }
            // The folded segments' command views stay visible outside the fold.
            let settled: Vec<AnyElement> = layout
                .chronological
                .iter()
                .zip(&layout.folded)
                .flat_map(|(segment, folded)| {
                    let views = if *folded { CommandViews::Only } else { CommandViews::Inline };
                    self.render_segment_opt(ix, segment, opening.as_deref(), views, p, cx)
                })
                .collect();
            if !settled.is_empty() {
                column = column.child(div().flex().flex_col().gap(zpx(20.)).children(settled));
            }
        }

        // Without an answer to carry it, the token usage action stands alone.
        if actions.is_none() {
            column = column.child(div().flex().flex_row().child(self.usage_button(&turn_id, cx)));
        }
        if !running {
            let activity_count = items.iter().filter(|i| model::is_activity(i)).count();
            let rollup = turn_rollup::summarize_turn_diffs(&items).filter(|s| s.files.len() > 1 || activity_count >= 1);
            if let Some(summary) = rollup {
                column = column.child(self.render_turn_diff_rollup(ix, &turn_id, &summary, p, cx));
            }
            let prs = turn_rollup::extract_turn_opened_pull_requests(&items);
            if !prs.is_empty() {
                column = column.child(opened_pull_requests_card(&turn_id, &prs, p));
            }
        }

        if let Some(error) = turn_error {
            let presentation = model::describe_turn_error(error);
            let badge = if error.code == "auth_required" {
                Some("Sign-in required")
            } else if error.retryable {
                Some("Retryable")
            } else {
                None
            };
            // `flex flex-wrap items-center justify-between gap-3 rounded-md border
            // border-danger-border bg-danger-soft p-3 text-xs text-destructive`.
            column = column.child(
                div()
                    .p_3()
                    .rounded(zpx(RADIUS_MD))
                    .border_1()
                    .border_color(p.danger_border)
                    .bg(p.danger_soft)
                    .t_xs()
                    .text_color(p.danger)
                    .flex()
                    .flex_row()
                    .flex_wrap()
                    .gap_3()
                    .items_center()
                    .justify_between()
                    .child(
                        div()
                            .flex()
                            .flex_col()
                            .gap_0p5()
                            .min_w_0()
                            .child(
                                div()
                                    .flex()
                                    .flex_row()
                                    .gap_1p5()
                                    .items_center()
                                    .font_weight(gpui::FontWeight::SEMIBOLD)
                                    .child(crate::assets::icon("triangle-alert").size(zpx(14.)).flex_none())
                                    .child(presentation.title.clone())
                                    .when_some(badge, |d, badge| d.child(badge_chip(badge, None, p))),
                            )
                            .child(gpui_base::SelectableText::new(id("turn-error", &turn_id), presentation.message.clone()))
                            .when(error.code == "auth_required", |d| {
                                d.child(div().text_color(p.muted).child("Open Settings › Agents to sign in or add an API key."))
                            })
                            .when_some(presentation.hint.clone(), |d, hint| d.child(inline_code_text(&hint, p))),
                    )
                    .when(!user_prompt.is_empty(), |d| {
                        let prompt = user_prompt.clone();
                        d.child(
                            Button::new(id("retry-turn", &turn_id))
                                .outline()
                                .sm()
                                .icon(crate::assets::icon("rotate-ccw"))
                                .icon_size(13.)
                                .label("Retry turn")
                                .disabled(busy)
                                .on_click(cx.listener(move |this, _, _, cx| this.retry_turn(prompt.clone(), cx))),
                        )
                    }),
            );
        }

        if !running && !has_assistant_text && turn_error.is_none() && (is_failed_turn || interrupted) {
            let text =
                if interrupted { "Interrupted before a final response." } else { "Turn stopped before a final response." };
            column = column.child(
                div()
                    .flex()
                    .flex_row()
                    .gap_2()
                    .items_center()
                    .justify_between()
                    .t_xs()
                    .text_color(p.muted)
                    .child(text)
                    .when(!user_prompt.is_empty(), |d| {
                        let prompt = user_prompt.clone();
                        d.child(
                            Button::new(id("retry", &turn_id))
                                .outline()
                                .sm()
                                .icon(crate::assets::icon("rotate-ccw"))
                                .icon_size(13.)
                                .label("Retry")
                                .disabled(busy)
                                .on_click(cx.listener(move |this, _, _, cx| this.retry_turn(prompt.clone(), cx))),
                        )
                    }),
            );
        }
        column.into_any_element()
    }

    /// `TurnDiffRollup`: every file the turn changed, five at first.
    fn render_turn_diff_rollup(
        &self,
        ix: usize,
        turn_id: &str,
        summary: &TurnDiffSummary,
        p: Palette,
        cx: &mut Context<Self>,
    ) -> AnyElement {
        let count = summary.files.len();
        let visible = if self.transcript_ui.rollup_all.contains(turn_id) { count } else { count.min(5) };
        let header = div()
            .flex()
            .flex_row()
            .gap_2()
            .items_center()
            .min_w_0()
            .px_1()
            .pb_1p5()
            .text_color(p.muted)
            .child(crate::assets::icon("pencil").flex_none())
            .child(div().font_weight(crate::theme::medium()).text_color(p.fg).child(if count == 1 {
                "1 changed file".to_string()
            } else {
                format!("{count} changed files")
            }))
            .child(diff_counts(summary.total_added, summary.total_removed, p))
            .when(summary.truncated, |d| d.child(div().text_size(zpx(11.)).text_color(p.faint).child("Partial diff")));
        let key = format!("rollup-{turn_id}");
        let mut list = div().flex().flex_col().gap_1();
        for (index, file) in summary.files.iter().take(visible).enumerate() {
            list = list.child(self.render_diff_file(ix, &key, index, file, false, p, cx));
        }
        if visible < count {
            let turn = turn_id.to_string();
            list = list.child(
                div().child(
                    Button::new(id("rollup-more", turn_id))
                        .ghost()
                        .xs()
                        .label(format!("Show {} more", count - visible))
                        .on_click(cx.listener(move |this, _, _, cx| {
                            let turn = turn.clone();
                            this.set_open(ix, |ui| { ui.rollup_all.insert(turn); }, cx)
                        })),
                ),
            );
        }
        // `rounded-lg border border-border-subtle bg-card/50 p-2.5 text-xs`.
        div()
            .id(id("turn-diff-rollup", turn_id))
            .p_2p5()
            .rounded(zpx(RADIUS_LG))
            .border_1()
            .border_color(p.soft)
            .bg(p.card.opacity(0.5))
            .t_xs()
            .child(header)
            .child(list)
            .into_any_element()
    }

    /// `renderTurnSegment` with its command views: an app-rendered command (a team command
    /// card) splits its activity group, and `views` picks which parts show.
    fn render_segment_opt(
        &self,
        ix: usize,
        segment: &Segment,
        opening: Option<&str>,
        views: CommandViews,
        p: Palette,
        cx: &mut Context<Self>,
    ) -> Vec<AnyElement> {
        let Segment::Activity { items, intent } = segment else {
            return if views == CommandViews::Only { Vec::new() } else { vec![self.render_segment(ix, segment, opening, views, p, cx)] };
        };
        let mut parts = Vec::new();
        let mut run: Vec<&Item> = Vec::new();
        for item in items {
            let view = self.team_command_view(item, cx);
            let show = view.as_ref().is_some_and(|v| {
                views == CommandViews::Inline || (views == CommandViews::Only) == !v.folds_when_settled
            });
            let replaces_row = view.as_ref().is_some_and(|v| v.replaces_row);
            if show && let Some(view) = view {
                if !run.is_empty() {
                    parts.push(self.render_activity_group(ix, &std::mem::take(&mut run), intent.as_deref(), p, cx));
                }
                parts.push(view.node);
            }
            if views == CommandViews::Only {
                continue;
            }
            if !replaces_row {
                run.push(item);
            }
        }
        if !run.is_empty() {
            parts.push(self.render_activity_group(ix, &run, intent.as_deref(), p, cx));
        }
        parts
    }

    /// `renderTurnSegment` for one segment.
    fn render_segment(
        &self,
        ix: usize,
        segment: &Segment,
        opening: Option<&str>,
        views: CommandViews,
        p: Palette,
        cx: &mut Context<Self>,
    ) -> AnyElement {
        match segment {
            Segment::Activity { .. } => {
                div().flex().flex_col().gap(zpx(20.)).children(self.render_segment_opt(ix, segment, opening, views, p, cx)).into_any_element()
            }
            Segment::Item(item) => match &item.body {
                // `ThinkingBlock`: `flex min-h-6 items-center gap-1.5 py-0.5 text-sm`, only the
                // bold header, never the reasoning text.
                ItemBody::Reasoning(reasoning) => div()
                    .flex()
                    .flex_row()
                    .min_h(zpx(24.))
                    .py_0p5()
                    .gap_1p5()
                    .items_center()
                    .min_w_0()
                    .t_sm()
                    .text_color(p.muted)
                    .child(icon_slot("brain"))
                    .child(shimmer(
                        id("thinking", &item.item_id),
                        model::extract_reasoning_header(&reasoning.summary).unwrap_or_else(|| "Thinking…".into()),
                        1.0,
                        p,
                    ))
                    .into_any_element(),
                ItemBody::UserMessage(message) => {
                    let bubble = self.render_user_message(item, &message.content, p, cx);
                    if Some(item.item_id.as_str()) != opening {
                        div()
                            .flex()
                            .flex_col()
                            .gap_1()
                            .child(
                                div()
                                    .flex()
                                    .flex_row()
                                    .justify_end()
                                    .items_center()
                                    .gap_1()
                                    .text_size(zpx(11.))
                                    .line_height(zpx(16.))
                                    .text_color(p.muted)
                                    .child(crate::assets::icon("corner-down-right").size(zpx(12.)))
                                    .child("Steered"),
                            )
                            .child(bubble)
                            .into_any_element()
                    } else {
                        bubble
                    }
                }
                ItemBody::AgentMessage(message) => {
                    let Some(view) = self.markdown.get(&item.item_id) else { return div().into_any_element() };
                    // Commentary and final answers render alike; every settled final answer has
                    // the action bar, and the turn's last one also its token usage.
                    let action_item = self.response_actions.clone().filter(|a| a.item_id == item.item_id);
                    let settled_final = message.phase.as_deref() != Some("commentary") && !model::is_active(item);
                    let actions = settled_final.then(|| crate::workspace_view::ResponseActions {
                        item_id: item.item_id.clone(),
                        turn_id: item.turn_id.clone(),
                        latest: action_item.as_ref().is_some_and(|a| a.latest),
                    });
                    let usage = action_item.is_some();
                    // `Message` `gap-2`; `MessageContent` `text-sm leading-relaxed`, in a narrow chat
                    // (`@max-[32rem]/chat`) `text-[15px] leading-[1.45]`.
                    let narrow = self.transcript_ui.narrow;
                    div()
                        .id(id("msg", &item.item_id))
                        .group(SharedString::from(format!("msg-{}", item.item_id)))
                        .flex()
                        .flex_col()
                        .gap_2()
                        .child(
                            div()
                                .text_size(zpx(if narrow { 15. } else { 14. }))
                                .line_height(gpui::relative(if narrow { 1.45 } else { 1.625 }))
                                .text_color(p.fg)
                                .child(markdown_view(&view.state, None, if narrow { 15. } else { 14. }, cx)),
                        )
                        .when_some(actions, |d, actions| {
                            d.child(self.render_response_bar(&item.item_id, &message.text, &actions, usage, cx))
                        })
                        .into_any_element()
                }
                ItemBody::Plan(plan) => {
                    let done = plan.steps.iter().filter(|s| s.status == "completed").count();
                    // `Card` (`rounded-lg border bg-card shadow-2xs`) with `gap-3 p-4`.
                    let mut card = div()
                        .p_4()
                        .rounded(zpx(RADIUS_LG))
                        .border_1()
                        .border_color(p.border)
                        .bg(p.card)
                        .shadow(theme::shadow_2xs())
                        .flex()
                        .flex_col()
                        .gap_3()
                        .child(
                            div()
                                .flex()
                                .flex_row()
                                .items_center()
                                .gap_2()
                                .t_xs()
                                .font_weight(gpui::FontWeight::SEMIBOLD)
                                .text_color(p.fg)
                                .child(crate::assets::icon("list-checks").size(zpx(15.)).text_color(p.muted))
                                .child("Execution plan")
                                .when(!plan.steps.is_empty(), |d| {
                                    d.child(
                                        div()
                                            .ml_auto()
                                            .font_weight(gpui::FontWeight::NORMAL)
                                            .font_features(theme::tabular_nums())
                                            .text_color(p.muted)
                                            .child(format!("{done}/{}", plan.steps.len())),
                                    )
                                }),
                        );
                    if let Some(view) = self.markdown.get(&format!("plan:{}", item.item_id)) {
                        card = card.child(div().t_sm().text_color(p.ink2).child(markdown_view(&view.state, Some(p.ink2), 14., cx)));
                    }
                    if !plan.steps.is_empty() {
                        let mut steps = div().flex().flex_col().gap_2();
                        for step in &plan.steps {
                            let completed = step.status == "completed";
                            let in_progress = step.status == "inProgress";
                            // `size-[18px] rounded-full border border-faint`.
                            let marker = div()
                                .flex_none()
                                .size(zpx(18.))
                                .rounded_full()
                                .border_1()
                                .flex()
                                .items_center()
                                .justify_center()
                                .map(|d| {
                                    if completed {
                                        d.border_color(p.success)
                                            .bg(p.success_soft)
                                            .text_color(p.success)
                                            .child(crate::assets::icon("check").size(zpx(11.)))
                                    } else if in_progress {
                                        // `bg-primary shadow-[inset_0_0_0_3.5px_var(--bg-raised)]`.
                                        d.border_color(p.primary)
                                            .bg(p.card)
                                            .child(div().size(zpx(9.)).rounded_full().bg(p.primary))
                                    } else {
                                        d.border_color(p.faint)
                                    }
                                });
                            steps = steps.child(
                                div()
                                    .flex()
                                    .flex_row()
                                    .items_center()
                                    .gap_2()
                                    .t_xs()
                                    .text_color(p.ink2)
                                    .child(marker)
                                    .child(div().min_w_0().when(completed, |d| d.text_color(p.muted).line_through()).child(step.text.clone())),
                            );
                        }
                        card = card.child(steps);
                    }
                    card.into_any_element()
                }
                _ => div().t_xs().text_color(p.muted).child(item.kind.clone()).into_any_element(),
            },
        }
    }

    /// A user bubble: image thumbnails, then the text (`AgentItemView` userMessage).
    fn render_user_message(
        &self,
        item: &Item,
        parts: &[noop_client::protocol::InputPart],
        p: Palette,
        cx: &mut Context<Self>,
    ) -> AnyElement {
        let images = model::user_message_images(parts);
        // The chat's accent colors the bubble (`chatAccentStyle`), with white text.
        let (_, _, _, bubble) = crate::sidebar::chat_accent(self.selected.as_deref().unwrap_or(""));
        let text = model::input_text(parts);
        // Desktop's `renderTeamMessages`: a delivered team-message batch is one quiet line.
        if let Some(ids) = model::parse_team_message_ids(&text) {
            let team_id = self
                .sidebar
                .team_messages
                .iter()
                .find(|m| ids.contains(&m.message_id))
                .map(|m| m.team_id.clone())
                .filter(|_| self.caps().group_chat);
            let count = ids.len();
            return div()
                .flex()
                .flex_row()
                .gap_2()
                .items_center()
                .t_xs()
                .text_color(p.muted)
                .child(div().flex_none().child(crate::assets::icon("users")))
                .child(if count == 1 { "1 team message".to_string() } else { format!("{count} team messages") })
                .when_some(team_id, |d, team_id| {
                    d.child(
                        Button::new(id("team-messages-open-group", &item.item_id))
                            .outline()
                            .xs()
                            .label("Open group")
                            .on_click(cx.listener(move |this, _, window, cx| this.open_group(team_id.clone(), window, cx))),
                    )
                })
                .into_any_element();
        }
        let narrow = self.transcript_ui.narrow;
        let group = SharedString::from(format!("user-{}", item.item_id));
        // `Message` user: `ml-auto max-w-[70%] gap-2` (85% narrow).
        div()
            .id(id("user-row", &item.item_id))
            .group(group.clone())
            .ml_auto()
            .max_w(gpui::relative(if narrow { 0.85 } else { 0.7 }))
            .flex()
            .flex_col()
            .items_end()
            .gap_2()
            .child(
                // `MessageContent`: `rounded-2xl px-4 py-3 text-sm leading-relaxed`, `pre-wrap`
                // (which drops one trailing newline).
                div()
                    .max_w_full()
                    .px_4()
                    .py_3()
                    .rounded(zpx(16.))
                    .text_size(zpx(if narrow { 15. } else { 14. }))
                    .line_height(if narrow { gpui::relative(1.45) } else { gpui::relative(1.625) })
                    .bg(crate::theme::hex(bubble))
                    .text_color(gpui::white())
                    .flex()
                    .flex_col()
                    .when(!images.is_empty(), |d| d.child(div().mb_2().child(self.render_images(&images, 144., None, p))))
                    .child(gpui_base::SelectableText::new(
                        id("user-text", &item.item_id),
                        text.strip_suffix('\n').unwrap_or(&text).to_string(),
                    )),
            )
            .child(
                div()
                    .invisible()
                    .group_hover(group, |s| s.visible())
                    .text_color(p.muted)
                    .child(self.copy_button(format!("user-{}", item.item_id), text, "Copy message", cx)),
            )
            .into_any_element()
    }

    /// `ViewedImagesStrip` (`max-h-40 max-w-64 bg-inset`) and user message images (`max-h-36`):
    /// `rounded-md border border-border-subtle object-contain`. `data:` and `http(s)` sources,
    /// and `file:` on desktop; while one loads, or when it cannot, its alt text stands in.
    fn render_images(&self, images: &[model::ImageRef], max_height: f32, max_width: Option<f32>, p: Palette) -> AnyElement {
        let mut strip = div().flex().flex_row().flex_wrap().gap_2();
        for image in images {
            let alt = image.alt.clone();
            let alt_text = move || div().t_xs().text_color(p.muted).child(alt.clone()).into_any_element();
            let source: Option<gpui::ImageSource> = if let Some(decoded) = self.images.get(&image.src) {
                Some(decoded.clone().into())
            } else if image.src.starts_with("http://") || image.src.starts_with("https://") {
                Some(SharedUri::from(image.src.clone()).into())
            } else if cfg!(not(target_family = "wasm")) && image.src.starts_with("file://") {
                crate::net::file_url_path(&image.src).map(|path| std::path::PathBuf::from(path).into())
            } else {
                None
            };
            strip = strip.child(match source {
                Some(source) => img(source)
                    .max_h(zpx(max_height))
                    .when_some(max_width, |d, w| d.max_w(zpx(w)))
                    .rounded(zpx(RADIUS_MD))
                    .border_1()
                    .border_color(p.soft)
                    .when(max_width.is_some(), |d| d.bg(p.inset))
                    .with_loading(alt_text.clone())
                    .with_fallback(alt_text)
                    .into_any_element(),
                None => alt_text(),
            });
        }
        strip.into_any_element()
    }

    /// `ActivityGroup`: a collapsible run of activity items.
    fn render_activity_group(
        &self,
        ix: usize,
        items: &[&Item],
        intent: Option<&str>,
        p: Palette,
        cx: &mut Context<Self>,
    ) -> AnyElement {
        let key = items[0].item_id.clone();
        let retried_ids = model::compute_retry_links(items);
        let viewed = model::extract_viewed_images(items);
        let active = items.iter().any(|i| model::is_active(i));
        let failed = items.iter().filter(|i| model::is_failed(i)).count();
        let interrupted = items.iter().filter(|i| model::is_interrupted(i)).count();
        let current = if active {
            items.iter().filter(|i| model::is_active(i)).last().copied()
        } else if items.len() == 1 {
            items.last().copied()
        } else {
            None
        };
        let summary = intent.map(str::to_string).unwrap_or_else(|| model::build_run_sentence(items, active));
        let single_task_list = match (items.len(), &items[0].body) {
            (1, ItemBody::ToolCall(tool)) => model::extract_task_list(tool).is_some(),
            _ => false,
        };
        let mut categories: Vec<Category> = Vec::new();
        for item in items {
            let category = model::classify(item);
            if !categories.contains(&category) {
                categories.push(category);
            }
        }
        let shared = if categories.len() == 1 { categories[0] } else { Category::Other };
        let (added, removed) = items
            .iter()
            .flat_map(|i| model::extract_edit_files(i))
            .fold((0, 0), |(a, r), f| (a + f.added, r + f.removed));
        let target_hint = current.and_then(|c| {
            let target = model::describe_activity(c).target()?.to_string();
            (target != summary && !summary.contains(&target)).then_some(target)
        });
        let open = self.transcript_ui.groups.get(&key).copied().unwrap_or(failed > 0 || single_task_list);
        let succeeded = !active && failed == 0 && interrupted == 0;

        let toggle_key = key.clone();
        let fg = p.fg;
        let summary_group = SharedString::from(format!("activity-{key}"));
        // `flex min-h-6 items-center gap-1.5 rounded-md py-0.5 text-sm text-muted-foreground
        // hover:text-foreground`.
        let header = div()
            .id(id("group", &key))
            .group(summary_group.clone())
            .flex()
            .flex_row()
            .w_full()
            .min_h(zpx(24.))
            .py_0p5()
            .gap_1p5()
            .items_center()
            .min_w_0()
            .rounded(zpx(RADIUS_MD))
            .t_sm()
            .text_color(p.muted)
            .cursor_pointer()
            .hover(move |s| s.text_color(fg))
            .child(icon_slot(category_icon(shared, None)))
            .child(if active {
                shimmer(id("group-shimmer", &key), summary, 1.5, p)
            } else {
                div()
                    .min_w_0()
                    .overflow_hidden()
                    .whitespace_nowrap()
                    .text_ellipsis()
                    .text_color(p.muted)
                    .group_hover(summary_group, move |s| s.text_color(fg))
                    .child(summary)
                    .into_any_element()
            })
            .when_some(target_hint, |d, hint| {
                d.child(
                    div()
                        .min_w_0()
                        .max_w(zpx(208.))
                        .overflow_hidden()
                        .whitespace_nowrap()
                        .text_ellipsis()
                        .font_family(MONO_FONT)
                        .t_xs()
                        .text_color(p.faint)
                        .child(hint),
                )
            })
            .when(!active && (added > 0 || removed > 0), |d| d.child(diff_counts(added, removed, p)))
            .when(succeeded, |d| d.child(crate::assets::icon("check").size(zpx(12.)).flex_none().text_color(p.muted)))
            .child(
                div()
                    .flex_none()
                    .flex()
                    .flex_row()
                    .items_center()
                    .gap_1p5()
                    .when(!retried_ids.is_empty(), |d| d.child(format!("{} retried", retried_ids.len())))
                    .when(interrupted > 0, |d| {
                        d.child(
                            div()
                                .t_xs()
                                .font_features(theme::tabular_nums())
                                .text_color(p.muted)
                                .child(format!("· {interrupted} interrupted")),
                        )
                    })
                    .when(failed > 0, |d| d.child(div().text_color(p.danger).child(format!("{failed} failed"))))
                    .child(chevron(open).size(zpx(14.)).text_color(p.muted)),
            )
            .on_click(cx.listener(move |this, _, _, cx| {
                let key = toggle_key.clone();
                this.set_open(ix, |ui| { ui.groups.insert(key, !open); }, cx)
            }));
        let mut group = div().flex().flex_col().gap_1p5().child(header);
        if open {
            // `mt-1.5 ml-2 space-y-2 border-l-2 border-border-subtle pl-3`.
            let mut content = div().ml_2().pl_3().flex().flex_col().gap_2().border_l_2().border_color(p.soft);
            for item in items {
                content = content.child(self.render_activity_row(ix, item, retried_ids.contains(&item.item_id), p, cx));
            }
            group = group.child(content);
        }
        if !viewed.is_empty() {
            group = group.child(div().pt_0p5().child(self.render_images(&viewed, 160., Some(256.), p)));
        }
        group.into_any_element()
    }

    /// `ActivityTool`: one activity item's `ToolHeader` and, when open, its details.
    fn render_activity_row(&self, ix: usize, item: &Item, retried: bool, p: Palette, cx: &mut Context<Self>) -> AnyElement {
        let category = model::classify(item);
        let label = model::describe_activity(item);
        let failed = model::is_failed(item);
        let active = model::is_active(item);
        let edit_files = if category == Category::FileChange { model::extract_edit_files(item) } else { Vec::new() };
        let (added, removed) = edit_files.iter().fold((0, 0), |(a, r), f| (a + f.added, r + f.removed));
        let task_list = match &item.body {
            ItemBody::ToolCall(tool) => model::extract_task_list(tool),
            _ => None,
        };
        let title = model::activity_row_title(item);
        let open = self
            .transcript_ui
            .tools
            .get(&item.item_id)
            .copied()
            .unwrap_or(failed || task_list.is_some() || (active && category == Category::Command));
        // `toolState` / `getStatusLabel`: only states worth reading are labelled.
        let state_label = match item.status.as_str() {
            "inProgress" => Some(("Running", p.muted)),
            "declined" => Some(("Denied", p.danger)),
            "interrupted" => Some(("Interrupted", p.muted)),
            "pending" => None,
            _ if failed => Some(("Failed", p.danger)),
            _ => None,
        };
        let item_id = item.item_id.clone();
        let fg = p.fg;
        let icon_name = category_icon(category, edit_files.first().map(|f| f.change_kind));
        // The subagent status dot: failed, live (pulsing) or settled.
        let dot = (category == Category::Subagent).then(|| {
            let dot = div().size(zpx(6.)).rounded_full().bg(if failed {
                p.danger
            } else if active {
                p.primary
            } else {
                p.muted.opacity(0.6)
            });
            if active && !failed { crate::assets::pulse(dot, id("subagent-dot", &item.item_id)) } else { dot.into_any_element() }
        });
        // `ToolHeader`: `flex min-h-6 items-center gap-1.5 py-0.5 text-sm text-muted-foreground
        // hover:text-foreground`, the chevron last.
        let header = div()
            .id(id("tool", &item.item_id))
            .flex()
            .flex_row()
            .w_full()
            .min_h(zpx(24.))
            .py_0p5()
            .gap_1p5()
            .items_center()
            .min_w_0()
            .t_sm()
            .text_color(p.muted)
            .cursor_pointer()
            .hover(move |s| s.text_color(fg))
            .child(
                div()
                    .flex_none()
                    .flex()
                    .flex_row()
                    .items_center()
                    .gap_1p5()
                    .child(icon_slot(icon_name))
                    .children(dot),
            )
            .child(div().min_w_0().overflow_hidden().whitespace_nowrap().text_ellipsis().child(title))
            .child(
                div()
                    .flex_none()
                    .flex()
                    .flex_row()
                    .items_center()
                    .gap_1p5()
                    .when(!edit_files.is_empty() && (added > 0 || removed > 0), |d| d.child(diff_counts(added, removed, p)))
                    .when_some(label.badge.clone(), |d, badge| d.child(badge_chip(&badge, None, p)))
                    .when(retried, |d| d.child(badge_chip("Retry attempt", Some("rotate-ccw"), p))),
            )
            .when_some(state_label, |d, (text, color)| {
                let label = div().flex_none().t_sm().text_color(color).child(text);
                d.child(if text == "Running" { crate::assets::pulse(label, id("running", &item.item_id)) } else { label.into_any_element() })
            })
            .when(label.exit_code.is_some() || label.duration_text.is_some(), |d| {
                d.child(
                    div()
                        .flex_none()
                        .flex()
                        .flex_row()
                        .items_center()
                        .gap_1p5()
                        .whitespace_nowrap()
                        .t_xs()
                        .font_features(theme::tabular_nums())
                        .text_color(p.muted)
                        .when_some(label.exit_code, |d, code| {
                            d.child(div().when(code != 0, |d| d.text_color(p.danger)).child(format!("exit {code}")))
                        })
                        .when_some(label.duration_text.clone(), |d, duration| d.child(duration)),
                )
            })
            .child(chevron(open).size(zpx(14.)).flex_none())
            .on_click(cx.listener(move |this, _, _, cx| {
                let key = item_id.clone();
                this.set_open(ix, |ui| { ui.tools.insert(key, !open); }, cx)
            }));
        let mut row = div().flex().flex_col().min_w_0().child(header);
        if open {
            // `ToolContent`: `mt-1.5 mb-1 ml-2 space-y-2 border-l-2 border-border-subtle pl-3`.
            row = row.child(
                div()
                    .mt_1p5()
                    .mb_1()
                    .ml_2()
                    .pl_3()
                    .flex()
                    .flex_col()
                    .gap_2()
                    .border_l_2()
                    .border_color(p.soft)
                    .child(self.render_activity_details(ix, item, &edit_files, task_list.as_ref(), p, cx)),
            );
        }
        row.into_any_element()
    }

    /// `ActivityDetails`.
    fn render_activity_details(
        &self,
        ix: usize,
        item: &Item,
        edit_files: &[EditFile],
        task_list: Option<&model::TaskList>,
        p: Palette,
        cx: &mut Context<Self>,
    ) -> AnyElement {
        let mut out = div().flex().flex_col().gap_2().min_w_0().t_xs();
        let item_id = item.item_id.as_str();
        match &item.body {
            ItemBody::CommandExecution(command) => {
                out = out.child(code_block(&id("cmd", item_id), &model::unwrap_login_shell_command(&command.command), "bash", cx));
                if let Some(output) = command.output.as_ref().filter(|o| !o.preview.is_empty()) {
                    out = out.child(code_block(&id("out", item_id), &output.preview, "log", cx));
                }
                let meta = [
                    command.cwd.as_ref().map(|c| c.shown().to_string()),
                    command.output.as_ref().filter(|o| o.truncated).map(|_| "Output truncated".to_string()),
                ];
                out = out.child(activity_meta(&meta, p));
            }
            ItemBody::FileChange(change) => {
                if !edit_files.is_empty() {
                    for (index, file) in edit_files.iter().enumerate() {
                        out = out.child(self.render_diff_file(ix, item_id, index, file, true, p, cx));
                    }
                } else if let Some(aggregate) = &change.aggregate_diff {
                    out = out.child(code_block(&id("agg", item_id), &aggregate.preview, "diff", cx));
                }
            }
            ItemBody::ToolCall(tool) => {
                if let Some(list) = task_list {
                    return out.child(task_list_card(list, p)).into_any_element();
                }
                out = self.render_tool_call_details(ix, item, tool, edit_files, out, p, cx);
                return out.into_any_element();
            }
            ItemBody::WebSearch(search) => {
                if let Some(query) = &search.query {
                    out = out.child(
                        div()
                            .flex()
                            .flex_row()
                            .gap_1()
                            .text_color(p.muted)
                            .child("Query:")
                            .child(div().font_family(MONO_FONT).text_color(p.fg).child(query.clone())),
                    );
                }
                if let Some(action) = &search.action {
                    out = out.child(div().text_color(p.muted).child(format!("Action: {action}")));
                }
            }
            ItemBody::ImageView(view) => {
                let images = model::extract_viewed_images(&[item]);
                if !images.is_empty() {
                    out = out.child(div().pt_0p5().child(self.render_images(&images, 160., Some(256.), p)));
                }
                let name = view.content.name.clone().unwrap_or_else(|| view.content.artifact_ref.clone());
                out = out.child(div().text_color(p.muted).child(format!("{name} ({})", view.content.media_type)));
            }
            ItemBody::ImageGeneration(generation) => {
                let images = model::extract_viewed_images(&[item]);
                if !images.is_empty() {
                    out = out.child(div().pt_0p5().child(self.render_images(&images, 160., Some(256.), p)));
                }
                out = out.child(
                    div().text_color(p.muted).child(format!("Prompt: {}", generation.prompt.clone().unwrap_or_default())),
                );
            }
            ItemBody::Collaboration(collab) => {
                out = out.child(
                    div()
                        .flex()
                        .flex_row()
                        .gap_1()
                        .text_color(p.muted)
                        .child("Action:")
                        .child(div().font_weight(gpui::FontWeight::SEMIBOLD).text_color(p.fg).child(collab.action.clone())),
                );
                if !collab.receiver_thread_ids.is_empty() {
                    let mut buttons = div().flex().flex_row().flex_wrap().gap_1p5();
                    for thread_id in &collab.receiver_thread_ids {
                        let short: String = thread_id.chars().take(12).collect();
                        let target = thread_id.clone();
                        buttons = buttons.child(
                            Button::new(id("worker", &format!("{item_id}-{thread_id}")))
                                .outline()
                                .xs()
                                .label(format!("Open worker {short}"))
                                .on_click(cx.listener(move |this, _, _, cx| this.select_thread(target.clone(), cx))),
                        );
                    }
                    out = out.child(buttons);
                }
            }
            ItemBody::SubagentActivity(activity) => {
                let graph = activity.graph_path.as_ref().map(|g| format!(" ({g})")).unwrap_or_default();
                out = out.child(
                    div()
                        .flex()
                        .flex_row()
                        .gap_1()
                        .text_color(p.muted)
                        .child("Activity:")
                        .child(div().font_weight(gpui::FontWeight::SEMIBOLD).text_color(p.fg).child(activity.activity_kind.clone()))
                        .child(graph),
                );
            }
            ItemBody::HookPrompt(hook) => {
                let text = hook.fragments.iter().map(|f| f.text.as_str()).collect::<Vec<_>>().join("\n");
                // `hookPrompt` shows no `ItemError`.
                return out.child(code_block(&id("hook", item_id), &text, "markdown", cx)).into_any_element();
            }
            ItemBody::ReviewMode(_) => {
                if let Some(view) = self.markdown.get(&format!("review:{item_id}")) {
                    out = out.child(div().t_sm().child(markdown_view(&view.state, None, 14., cx)));
                }
                return out.into_any_element();
            }
            _ => {
                let label = model::describe_activity(item);
                let text = [Some(label.verb.as_str()), label.target()].into_iter().flatten().collect::<Vec<_>>().join(" ");
                out = out.child(div().text_color(p.muted).child(text));
            }
        }
        out.child(item_error(item, p)).into_any_element()
    }

    #[allow(clippy::too_many_arguments)]
    fn render_tool_call_details(
        &self,
        ix: usize,
        item: &Item,
        tool: &ToolCall,
        edit_files: &[EditFile],
        mut out: gpui::Div,
        p: Palette,
        cx: &mut Context<Self>,
    ) -> gpui::Div {
        let item_id = item.item_id.as_str();
        let command = model::extract_tool_command_info(tool);
        let output = model::extract_tool_plain_output(tool);
        let error = tool.output.as_ref().and_then(|o| o.error.as_ref()).or(item.error.as_ref()).map(|e| e.message.clone());
        let hits = model::extract_web_search_hits(tool);
        let subagent = model::classify(item) == Category::Subagent;
        if !hits.is_empty() {
            // `WebSearchResultsList`: `space-y-1 rounded-md border border-border-subtle
            // bg-muted/40 p-2 font-mono text-xs`; each hit opens in the browser.
            let mut list = div()
                .p_2()
                .rounded(zpx(RADIUS_MD))
                .border_1()
                .border_color(p.soft)
                .bg(p.code_bg.opacity(0.4))
                .flex()
                .flex_col()
                .gap_1()
                .font_family(MONO_FONT);
            for (index, hit) in hits.iter().enumerate() {
                let text = if hit.title != hit.url { format!("{} {}", hit.title, hit.url) } else { hit.title.clone() };
                let url_range = (hit.title != hit.url).then(|| hit.title.len() + 1..text.len());
                let (url, tip) = (hit.url.clone(), SharedString::from(hit.url.clone()));
                let primary = p.primary;
                list = list.child(
                    div()
                        .id(id("hit", &format!("{item_id}-{index}")))
                        .min_w_0()
                        .overflow_hidden()
                        .whitespace_nowrap()
                        .text_ellipsis()
                        .underline()
                        .text_color(p.fg)
                        .cursor_pointer()
                        .hover(move |s| s.text_color(primary))
                        .child(StyledText::new(text).with_highlights(
                            url_range.map(|r| (r, HighlightStyle { color: Some(p.faint), ..Default::default() })),
                        ))
                        .tooltip(move |window, cx| gpui_component::tooltip::Tooltip::new(tip.clone()).build(window, cx))
                        .on_click(move |_, _, cx| crate::net::open_url(&url, cx)),
                );
            }
            out = out.child(list);
        }
        if !edit_files.is_empty() {
            for (index, file) in edit_files.iter().enumerate() {
                out = out.child(self.render_diff_file(ix, item_id, index, file, true, p, cx));
            }
        } else if let Some(command) = &command {
            out = out.child(code_block(&id("cmd", item_id), &command.command, &command.language, cx));
        } else if let Some(arguments) = &tool.arguments {
            // `ToolInput`.
            let text = serde_json::to_string_pretty(arguments).unwrap_or_default();
            out = out.child(
                div()
                    .flex()
                    .flex_col()
                    .gap_1p5()
                    .overflow_hidden()
                    .child(div().font_weight(crate::theme::medium()).text_color(p.muted).child("Parameters"))
                    .child(
                        div().rounded(zpx(RADIUS_MD)).bg(p.code_bg.opacity(0.5)).child(crate::code_view::detail_code_block(
                            &format!("args-{item_id}"),
                            &text,
                            "json",
                            f32::MAX,
                            cx,
                        )),
                    ),
            );
        }
        let subagent_view = (subagent && !output.is_empty() && error.is_none())
            .then(|| self.markdown.get(&format!("out:{item_id}")))
            .flatten();
        if let Some(view) = subagent_view {
            // `rounded-md border border-border-subtle bg-muted/40 p-3 text-xs`.
            out = out.child(
                div()
                    .p_3()
                    .rounded(zpx(RADIUS_MD))
                    .border_1()
                    .border_color(p.soft)
                    .bg(p.code_bg.opacity(0.4))
                    .t_xs()
                    .child(markdown_view(&view.state, None, 12., cx)),
            );
        } else if !(!edit_files.is_empty() && error.is_none()) && (!output.is_empty() || error.is_some()) {
            // `ToolOutput`: the error and the output share one box.
            let heading = if error.is_some() { "Failure output" } else { "Result" };
            let trimmed = output.trim();
            let json = (trimmed.starts_with('{') && trimmed.ends_with('}')) || (trimmed.starts_with('[') && trimmed.ends_with(']'));
            let result = (!output.is_empty()).then(|| {
                crate::code_view::detail_code_block(&format!("result-{item_id}"), &output, if json { "json" } else { "log" }, 288., cx)
            });
            let body = div()
                .rounded(zpx(RADIUS_MD))
                .t_xs()
                .map(|d| {
                    if error.is_some() {
                        d.border_1().border_color(p.danger.opacity(0.3)).bg(p.danger.opacity(0.1)).p_2p5().text_color(p.danger)
                    } else {
                        d.bg(p.code_bg.opacity(0.5)).text_color(p.fg)
                    }
                })
                .when_some(error.clone(), |d, error| {
                    d.child(
                        div()
                            .mb_1p5()
                            .font_weight(crate::theme::medium())
                            .child(gpui_base::SelectableText::new(id("tool-error", item_id), error)),
                    )
                })
                .children(result);
            out = out.child(
                div()
                    .flex()
                    .flex_col()
                    .gap_1p5()
                    .child(div().font_weight(crate::theme::medium()).text_color(p.muted).child(heading))
                    .child(body),
            );
        }
        let meta = [
            (tool.tool_call_kind == "mcp")
                .then(|| tool.tool.namespace.clone().filter(|ns| !ns.is_empty()).map(|ns| format!("MCP server: {ns}")))
                .flatten(),
            tool.duration_ms.map(model::format_duration),
        ];
        out.child(activity_meta(&meta, p))
    }

    /// `InlineDiffFileCard`: a file's change kind, path, +/- counts, and its diff lines.
    #[allow(clippy::too_many_arguments)]
    fn render_diff_file(
        &self,
        ix: usize,
        item_id: &str,
        index: usize,
        file: &EditFile,
        initial_open: bool,
        p: Palette,
        cx: &mut Context<Self>,
    ) -> AnyElement {
        let key = format!("{item_id}:{index}");
        let has_lines = !file.lines.is_empty();
        let open = self.transcript_ui.files.get(&key).copied().unwrap_or(initial_open);
        let base = file.path.split(['/', '\\']).filter(|s| !s.is_empty()).last().unwrap_or(&file.path).to_string();
        let dir = file.path[..file.path.len().saturating_sub(base.len())].to_string();
        let toggle_key = key.clone();
        // The toggle: `flex flex-1 items-center gap-1.5`.
        let mut toggle = div()
            .id(id("file", &key))
            .flex()
            .flex_1()
            .flex_row()
            .gap_1p5()
            .items_center()
            .min_w_0()
            .child(crate::assets::icon(file_verb_icon(file.change_kind)).size(zpx(14.)).flex_none().text_color(p.muted))
            .child(div().flex_none().text_color(p.muted).child(capitalize(file.change_kind.as_str())));
        if let Some(old) = &file.old_path {
            toggle = toggle
                .child(div().min_w_0().overflow_hidden().whitespace_nowrap().text_ellipsis().text_color(p.muted).line_through().child(old.clone()))
                .child(div().flex_none().text_color(p.muted).child("→"));
        }
        toggle = toggle
            .child(div().flex_none().font_family(MONO_FONT).font_weight(crate::theme::medium()).text_color(p.fg).child(base))
            .when(!dir.is_empty(), |d| {
                d.child(
                    div()
                        .min_w_0()
                        .overflow_hidden()
                        .whitespace_nowrap()
                        .text_ellipsis()
                        .font_family(MONO_FONT)
                        .text_size(zpx(11.))
                        .text_color(p.faint)
                        .child(dir),
                )
            })
            .child(diff_counts(file.added, file.removed, p))
            .when(file.truncated, |d| d.child(div().flex_none().text_size(zpx(11.)).text_color(p.muted).child("(truncated)")))
            .when(has_lines, |d| {
                d.cursor_pointer().child(chevron(open).size(zpx(14.)).ml_auto().flex_none().text_color(p.muted)).on_click(
                    cx.listener(move |this, _, _, cx| {
                        let key = toggle_key.clone();
                        this.set_open(ix, |ui| { ui.files.insert(key, !open); }, cx)
                    }),
                )
            });
        // `flex items-center gap-2 px-2.5 py-1.5 text-xs`.
        let header = div()
            .flex()
            .flex_row()
            .items_center()
            .gap_2()
            .min_w_0()
            .px_2p5()
            .py_1p5()
            .t_xs()
            .child(toggle)
            .when(has_lines, |d| {
                d.child(div().flex_none().text_color(p.muted).child(self.diff_copy_button(
                    format!("diff-{key}"),
                    turn_rollup::format_edit_file_patch_copy(file),
                    cx,
                )))
            });
        // `overflow-hidden rounded-md border border-border-subtle bg-inset`.
        let mut card = div().rounded(zpx(RADIUS_MD)).border_1().border_color(p.soft).bg(p.inset).overflow_hidden().child(header);
        if has_lines && open {
            // `max-h-72 overflow-auto border-t border-border-subtle bg-muted/40 py-1 font-mono
            // text-xs leading-relaxed`.
            let mut body = div()
                .id(id("diff", &key))
                .max_h(zpx(DIFF_MAX_HEIGHT))
                .overflow_y_scroll()
                .border_t_1()
                .border_color(p.soft)
                .bg(p.code_bg.opacity(0.4))
                .py_1()
                .font_family(MONO_FONT)
                .text_size(zpx(12.))
                .line_height(gpui::relative(1.625));
            for line in &file.lines {
                body = body.child(diff_row(line, file.gutter_width, p));
            }
            card = card.child(body.scrollbars());
        }
        card.into_any_element()
    }

    /// The diff card's copy button: ghost `size-6` with a 12px Copy / Check (1400ms).
    fn diff_copy_button(&self, key: String, text: String, cx: &mut Context<Self>) -> AnyElement {
        const COPIED_FOR: std::time::Duration = std::time::Duration::from_millis(1400);
        let copied = self.copied.as_ref().is_some_and(|(k, at)| *k == key && at.elapsed() < COPIED_FOR);
        Button::new(SharedString::from(format!("copy-{key}")))
            .ghost()
            .icon_xs()
            .icon(crate::assets::icon(if copied { "check" } else { "copy" }))
            .icon_size(12.)
            .on_click(cx.listener(move |this, _, _, cx| {
                crate::write_clipboard(text.clone(), cx);
                this.copied = Some((key.clone(), web_time::Instant::now()));
                cx.notify();
                let task = cx.spawn(async move |this, cx| {
                    cx.background_executor().timer(COPIED_FOR).await;
                    let _ = this.update(cx, |_, cx| cx.notify());
                });
                this._tasks.push(task);
            }))
            .into_any_element()
    }
}

/// Which of a segment's parts render (`CommandViews`): all, only the app-rendered command
/// views (a folded segment, outside the fold), or everything but the views that stay visible.
#[derive(Clone, Copy, PartialEq, Eq)]
enum CommandViews {
    Inline,
    Only,
    Without,
}

/// The `size-4` slot holding a `size-3.5` icon.
fn icon_slot(name: &'static str) -> gpui::Div {
    div().flex_none().size(zpx(16.)).flex().items_center().justify_center().child(crate::assets::icon(name).size(zpx(14.)))
}

/// `categoryIcon`.
fn category_icon(category: Category, change_kind: Option<model::EditKind>) -> &'static str {
    match category {
        Category::Read => "eye",
        Category::Search => "search",
        Category::ListFiles => "folder",
        Category::Command => "square-terminal",
        Category::FileChange => change_kind.map_or("pencil", file_verb_icon),
        Category::WebSearch | Category::Browser => "globe",
        Category::Mcp => "plug",
        Category::Subagent => "bot",
        Category::TodoList => "list-checks",
        Category::Question => "message-square-more",
        Category::Image => "image",
        Category::Other => "wrench",
    }
}

/// `fileVerbIcon`.
fn file_verb_icon(kind: model::EditKind) -> &'static str {
    match kind {
        model::EditKind::Added => "file-plus-2",
        model::EditKind::Deleted => "file-minus-2",
        _ => "file-pen",
    }
}

fn capitalize(s: &str) -> String {
    let mut chars = s.chars();
    chars.next().map(|c| c.to_uppercase().chain(chars).collect()).unwrap_or_default()
}

/// `Badge variant="secondary" className="rounded-sm px-1.5 py-0 text-xs font-normal"`.
fn badge_chip(text: &str, icon: Option<&'static str>, p: Palette) -> gpui::Div {
    div()
        .flex_none()
        .flex()
        .flex_row()
        .items_center()
        .gap_1()
        .px_1p5()
        .rounded(zpx(RADIUS_SM))
        .border_1()
        .border_color(p.soft)
        .bg(p.hover)
        .t_xs()
        .text_color(p.fg)
        .whitespace_nowrap()
        .when_some(icon, |d, name| d.child(crate::assets::icon(name).size(zpx(12.))))
        .child(text.to_string())
}

/// A hint with its `` `code` `` spans as chips (`splitInlineCode`: `rounded-[5px] bg-accent/70
/// px-1 py-px font-mono text-[0.92em]`, drawn here as a mono run on the chip color).
fn inline_code_text(text: &str, p: Palette) -> AnyElement {
    let mut joined = String::new();
    let mut runs = Vec::new();
    let sans = gpui::font(crate::ui_font());
    let mono = gpui::font(MONO_FONT);
    for segment in crate::notice_model::split_inline_code(text) {
        joined.push_str(&segment.text);
        runs.push(gpui::TextRun {
            len: segment.text.len(),
            font: if segment.code { mono.clone() } else { sans.clone() },
            color: p.muted,
            background_color: segment.code.then(|| p.hover.opacity(0.7)),
            underline: None,
            strikethrough: None,
        });
    }
    div().text_color(p.muted).child(StyledText::new(joined).with_runs(runs)).into_any_element()
}

/// `DiffLineCounts`.
fn diff_counts(added: usize, removed: usize, p: Palette) -> gpui::Div {
    div()
        .flex_none()
        .flex()
        .flex_row()
        .gap_1()
        .font_family(MONO_FONT)
        .t_xs()
        .font_features(theme::tabular_nums())
        .when(added > 0, |d| d.child(div().text_color(p.success).child(format!("+{added}"))))
        .when(removed > 0, |d| d.child(div().text_color(p.danger).child(format!("-{removed}"))))
}

/// `DiffRow`: `flex items-start px-1`, gutter, centred +/- sign, text; added and removed
/// lines on `success-soft` / `danger-soft`.
fn diff_row(line: &model::DiffLine, gutter_width: usize, p: Palette) -> gpui::Div {
    if line.kind == DiffKind::Gap {
        // `border-y border-border-subtle bg-muted px-2 py-0.5 text-center text-[11px] text-faint`.
        return div()
            .px_2()
            .py_0p5()
            .border_y_1()
            .border_color(p.soft)
            .bg(p.code_bg)
            .flex()
            .justify_center()
            .text_size(zpx(11.))
            .text_color(p.faint)
            .child("⋯");
    }
    let number = match line.kind {
        DiffKind::Del => line.old,
        _ => line.new.or(line.old),
    };
    let (sign, tint, bg) = match line.kind {
        DiffKind::Add => ("+", Some(p.success), Some(p.success_soft)),
        DiffKind::Del => ("-", Some(p.danger), Some(p.danger_soft)),
        _ => (" ", None, None),
    };
    div()
        .flex()
        .flex_row()
        .items_start()
        .px_1()
        .when_some(bg, |d, bg| d.bg(bg))
        .when(gutter_width > 0, |d| {
            let text = number.map(|n| n.to_string()).unwrap_or_default();
            d.child(
                div()
                    .flex_none()
                    .pr_1p5()
                    .font_features(theme::tabular_nums())
                    .text_color(p.faint)
                    .child(format!("{text:>gutter_width$}")),
            )
        })
        .child(div().flex_none().w(zpx(14.)).flex().justify_center().when_some(tint, |d, color| d.text_color(color)).child(sign))
        .child(div().min_w_0().pr_2().text_color(p.fg).child(line.text.clone()))
}

/// `Code` in `AgentItemView`: a highlighted `CodeBlock` that scrolls past `max-h-80`.
fn code_block(element_id: &SharedString, text: &str, language: &str, cx: &Context<NoopApp>) -> AnyElement {
    crate::code_view::detail_code_block(element_id, text, language, CODE_MAX_HEIGHT, cx)
}

/// `ActivityMeta`.
fn activity_meta(parts: &[Option<String>], p: Palette) -> AnyElement {
    let mut row = div().flex().flex_row().flex_wrap().gap_3().t_xs().text_color(p.muted);
    for part in parts.iter().flatten().filter(|s| !s.is_empty()) {
        row = row.child(part.clone());
    }
    row.into_any_element()
}

/// `ItemError`: `rounded-md border border-destructive/30 bg-destructive/10 p-2 text-xs`.
fn item_error(item: &Item, p: Palette) -> AnyElement {
    let Some(error) = &item.error else { return div().into_any_element() };
    let suffix = if error.code == "auth_required" {
        " (Sign-in required) Open Settings › Agents to sign in or add an API key."
    } else if error.retryable {
        " (Retryable)"
    } else {
        ""
    };
    div()
        .p_2()
        .rounded(zpx(RADIUS_MD))
        .border_1()
        .border_color(p.danger.opacity(0.3))
        .bg(p.danger.opacity(0.1))
        .t_xs()
        .text_color(p.danger)
        .child(gpui_base::SelectableText::new(id("item-error", &item.item_id), format!("{}{suffix}", error.message)))
        .into_any_element()
}

/// `TaskListCard`.
fn task_list_card(list: &model::TaskList, p: Palette) -> AnyElement {
    let done = list.tasks.iter().filter(|t| t.status == TaskStatus::Completed).count();
    let mut card = div().flex().flex_col().gap_2().t_xs().child(
        div()
            .flex()
            .flex_row()
            .items_center()
            .gap_1p5()
            .text_color(p.muted)
            .child(crate::assets::icon("list-checks").size(zpx(14.)).flex_none())
            .child(div().font_weight(crate::theme::medium()).text_color(p.fg).child("Tasks"))
            .child(div().font_features(theme::tabular_nums()).child(format!("{done}/{}", list.tasks.len()))),
    );
    if list.tasks.is_empty() {
        card = card.child(div().text_color(p.muted).child("No tasks"));
    } else {
        let mut rows = div().flex().flex_col().gap_1p5();
        for task in &list.tasks {
            let (mark, color) = match task.status {
                TaskStatus::Completed => ("circle-check", p.success),
                TaskStatus::InProgress => ("circle-dot", p.primary),
                TaskStatus::Pending => ("circle", p.muted),
            };
            let text = match (&task.status, &task.active_form) {
                (TaskStatus::InProgress, Some(active)) => active.clone(),
                _ => task.content.clone(),
            };
            let in_progress = task.status == TaskStatus::InProgress;
            rows = rows.child(
                div()
                    .flex()
                    .flex_row()
                    .items_start()
                    .gap_2()
                    .map(|d| if in_progress { d.font_weight(crate::theme::medium()).text_color(p.fg) } else { d.text_color(p.ink2) })
                    .child(crate::assets::icon(mark).size(zpx(14.)).mt_0p5().flex_none().text_color(color))
                    .child(
                        div()
                            .min_w_0()
                            .when(task.status == TaskStatus::Completed, |d| d.text_color(p.muted).line_through())
                            .child(text),
                    ),
            );
        }
        card = card.child(rows);
    }
    if let Some(explanation) = &list.explanation {
        card = card.child(div().text_color(p.muted).child(explanation.clone()));
    }
    card.into_any_element()
}

/// `OpenedPullRequestsCard`: `rounded-lg border border-border-subtle bg-card/50 p-2.5 text-xs`;
/// each pull request opens in the browser.
fn opened_pull_requests_card(turn_id: &str, prs: &[OpenedPullRequest], p: Palette) -> AnyElement {
    let title = if prs.len() == 1 { format!("Opened {}", prs[0].label) } else { format!("Opened {} pull requests", prs.len()) };
    let mut rows = div().flex().flex_col().gap_0p5();
    for pr in prs {
        let url = pr.url.clone();
        let hover = p.code_bg;
        rows = rows.child(
            div()
                .id(id("pr", &pr.url))
                .flex()
                .flex_row()
                .gap_2()
                .items_center()
                .min_w_0()
                .px_1p5()
                .py_1()
                .rounded(zpx(RADIUS_MD))
                .text_color(p.fg)
                .cursor_pointer()
                .hover(move |s| s.bg(hover))
                .child(crate::assets::icon("git-pull-request").size(zpx(14.)).flex_none().text_color(p.success))
                .child(div().flex_none().font_family(MONO_FONT).text_color(p.muted).child(pr.label.clone()))
                .child(div().min_w_0().overflow_hidden().whitespace_nowrap().text_ellipsis().text_color(p.faint).child(pr.url.clone()))
                .on_click(move |_, _, cx| crate::net::open_url(&url, cx)),
        );
    }
    div()
        .id(id("turn-opened-prs", turn_id))
        .p_2p5()
        .rounded(zpx(RADIUS_LG))
        .border_1()
        .border_color(p.soft)
        .bg(p.card.opacity(0.5))
        .t_xs()
        .child(div().px_1().pb_1().text_color(p.muted).child(title))
        .child(rows)
        .into_any_element()
}

/// `Shimmer`: a band of the background color sweeps right to left across muted text, once
/// per `duration` seconds, as the TS `bg-clip-text` gradient does.
fn shimmer(element_id: SharedString, text: String, duration: f32, p: Palette) -> AnyElement {
    let len = text.chars().count().max(1) as f32;
    // The TS band spreads 2px per character each side over a 250%-wide background.
    let half_band = (len * 0.3).max(2.0);
    div()
        .min_w_0()
        .overflow_hidden()
        .whitespace_nowrap()
        .text_color(p.muted)
        .with_animation(element_id, Animation::new(std::time::Duration::from_secs_f32(duration)).repeat(), move |el, delta| {
            let center = (len + half_band) - delta * (len + 2.0 * half_band);
            let mut highlights = Vec::new();
            for (ix, (offset, ch)) in text.char_indices().enumerate() {
                let weight = 1.0 - ((ix as f32 + 0.5) - center).abs() / half_band;
                if weight > 0.0 {
                    let color = p.muted.blend(p.bg.opacity(weight.min(1.0) * 0.9));
                    highlights.push((offset..offset + ch.len_utf8(), HighlightStyle { color: Some(color), ..Default::default() }));
                }
            }
            el.child(StyledText::new(text.clone()).with_highlights(highlights))
        })
        .into_any_element()
}

/// An app-rendered command in place of (or beside) its activity row (`renderCommand`).
pub(crate) struct CommandView {
    pub node: AnyElement,
    pub replaces_row: bool,
    pub folds_when_settled: bool,
}

impl NoopApp {
    /// `renderCommand` (`renderTeamCommand` over the orchestration snapshot).
    fn team_command_view(&self, item: &Item, cx: &mut Context<Self>) -> Option<CommandView> {
        let s = &self.sidebar;
        crate::team_command::render_team_command(item, &s.team_messages, &s.parties, &s.teams, cx)
    }

    /// `renderTurnFooter`: the turn's Save to Vault cards.
    fn render_turn_footer(&mut self, ix: usize, gap: f32, cx: &mut Context<Self>) -> Option<AnyElement> {
        self.render_vault_cards(ix, gap, cx)
    }
}
