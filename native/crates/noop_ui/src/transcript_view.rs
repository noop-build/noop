//! Renders one transcript turn the way `UnifiedTurnTranscript.tsx` (`ConversationTurn`,
//! `TurnWorkingStatusBar`, `renderTurnSegment`) and `AgentItemView.tsx` (`AgentItemView`,
//! `ActivityGroup`, `ActivityTool`, `ActivityDetails`, `InlineDiffFileCard`) do: the same
//! content and disclosure defaults, plain GPUI styling.

use crate::theme::zpx;
use gpui::{
    Animation, AnimationExt as _, AnyElement, Context, HighlightStyle, Hsla, InteractiveElement as _, IntoElement,
    ParentElement as _, SharedString, SharedUri, StatefulInteractiveElement as _, Styled as _, StyledImage as _,
    StyledText, div, img, prelude::FluentBuilder as _, };
use gpui_component::{
    ActiveTheme as _, Disableable as _, Sizable as _,
    button::{Button, ButtonVariants as _},
    text::TextView,
};
use noop_client::protocol::{Item, ItemBody, ToolCall};

use crate::{
    MONO_FONT, NoopApp,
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
    border: Hsla,
    code_bg: Hsla,
    success: Hsla,
    danger: Hsla,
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

/// A Markdown view whose code blocks carry a copy button.
fn markdown_view(state: &gpui::Entity<gpui_component::text::TextViewState>) -> TextView {
    TextView::new(state).selectable(true).code_block_actions(|block, _, _| {
        let code = block.code().to_string();
        let key = {
            use std::hash::{Hash, Hasher};
            let mut h = std::collections::hash_map::DefaultHasher::new();
            code.hash(&mut h);
            h.finish()
        };
        Button::new(SharedString::from(format!("code-copy-{key:x}")))
            .ghost()
            .xsmall()
            .icon(crate::assets::icon("copy"))
            .tooltip("Copy code")
            .on_click(move |_, _, cx| crate::write_clipboard(code.clone(), cx))
    })
}

fn id(prefix: &str, key: &str) -> SharedString {
    SharedString::from(format!("{prefix}-{key}"))
}

impl NoopApp {
    fn palette(&self, cx: &Context<Self>) -> Palette {
        let theme = cx.theme();
        Palette {
            fg: theme.foreground,
            muted: theme.muted_foreground,
            border: theme.border,
            code_bg: theme.secondary,
            success: theme.success,
            danger: theme.danger,
            primary: theme.primary,
            bg: theme.background,
        }
    }

    /// One transcript list row: turn `ix` (`ConversationTurn`).
    /// One turn's row; the last row also carries the thread's memory notes (`ThreadMemoryNotes`
    /// at the end of the transcript).
    pub(crate) fn render_turn(&mut self, ix: usize, cx: &mut Context<Self>) -> AnyElement {
        let row = self.render_turn_body(ix, cx);
        if ix + 1 != self.turns.len() {
            return row;
        }
        match self.render_thread_memory_notes(cx) {
            Some(notes) => div().flex().flex_col().child(row).child(div().px_4().pb_6().child(notes)).into_any_element(),
            None => row,
        }
    }

    fn render_turn_body(&mut self, ix: usize, cx: &mut Context<Self>) -> AnyElement {
        let Some(turn) = self.turns.get(ix) else { return div().into_any_element() };
        if model::is_empty_stopped_turn(turn) {
            return div().into_any_element();
        }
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
        let actions = self.response_actions(ix, turn, ix + 1 == self.turns.len());
        self.response_actions = actions.clone();

        let mut column = div().w_full().px_4().py_3().flex().flex_col().gap_3().when(ix > 0, |d| d.border_t_1().border_color(p.border));
        for segment in &layout.user {
            column = column.child(self.render_segment(ix, segment, opening.as_deref(), p, cx));
        }

        // `TurnWorkingStatusBar`.
        let status_color = if is_failed_turn { p.danger } else { p.muted };
        let mut bar = div()
            .flex()
            .flex_row()
            .gap_1p5()
            .items_center()
            .py_1()
            .border_b_1()
            .border_color(p.border)
            .text_xs()
            .text_color(status_color)
            .child(div().font_weight(gpui::FontWeight::MEDIUM).child(status.label.clone()));
        if running {
            if let Some(live) = &status.live_activity_text {
                bar = bar.child(
                    div().min_w_0().overflow_hidden().whitespace_nowrap().text_ellipsis().child(format!("· {live}")),
                );
            }
        } else if failed_count > 0 {
            bar = bar.child(div().text_color(p.danger).child(format!("· {failed_count} failed")));
        }
        if !running && layout.can_fold {
            bar = bar.child(div().child(chevron(expanded)));
            let toggle = turn_id.clone();
            column = column.child(bar.id(id("turn-toggle", &turn_id)).cursor_pointer().on_click(cx.listener(
                move |this, _, _, cx| {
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
                },
            )));
        } else {
            column = column.child(bar);
        }

        if running {
            for segment in &layout.chronological {
                column = column.child(self.render_segment(ix, segment, opening.as_deref(), p, cx));
            }
        } else {
            if layout.can_fold && expanded {
                let mut folded = div().flex().flex_col().gap_2p5().pl_3p5().py_1().border_l_2().border_color(p.border);
                for (segment, _) in layout.chronological.iter().zip(&layout.folded).filter(|(_, f)| **f) {
                    folded = folded.child(self.render_segment(ix, segment, opening.as_deref(), p, cx));
                }
                column = column.child(folded);
            }
            for (segment, _) in layout.chronological.iter().zip(&layout.folded).filter(|(_, f)| !**f) {
                column = column.child(self.render_segment(ix, segment, opening.as_deref(), p, cx));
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
            column = column.child(
                div()
                    .p_3()
                    .rounded_md()
                    .border_1()
                    .border_color(p.danger)
                    .bg(p.danger.opacity(0.08))
                    .text_xs()
                    .text_color(p.danger)
                    .flex()
                    .flex_row()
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
                                    .child(format!("! {}", presentation.title))
                                    .when_some(badge, |d, badge| d.child(chip(badge, p))),
                            )
                            .child(div().child(presentation.message.clone()))
                            .when(error.code == "auth_required", |d| {
                                d.child(div().text_color(p.muted).child("Open Settings › Agents to sign in or add an API key."))
                            })
                            .when_some(presentation.hint.clone(), |d, hint| d.child(div().text_color(p.muted).child(hint))),
                    )
                    .when(!user_prompt.is_empty(), |d| {
                        let prompt = user_prompt.clone();
                        d.child(
                            Button::new(id("retry-turn", &turn_id))
                                .outline()
                                .small()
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
                    .text_xs()
                    .text_color(p.muted)
                    .child(text)
                    .when(!user_prompt.is_empty(), |d| {
                        let prompt = user_prompt.clone();
                        d.child(
                            Button::new(id("retry", &turn_id))
                                .outline()
                                .small()
                                .label("Retry")
                                .disabled(busy)
                                .on_click(cx.listener(move |this, _, _, cx| this.retry_turn(prompt.clone(), cx))),
                        )
                    }),
            );
        }

        // `RuleApprovalMarker`: approvals of this turn a Noop "always allow" rule answered.
        let rules: Vec<String> = self
            .approvals
            .iter()
            .filter(|a| a.turn_id == turn_id)
            .filter_map(|a| a.auto_approved_by_rule.clone())
            .collect();
        for rule in rules {
            column = column.child(
                div()
                    .flex()
                    .flex_row()
                    .gap_1()
                    .text_xs()
                    .text_color(p.muted)
                    .items_center()
                    .child(crate::assets::icon("check").size(zpx(12.)))
                    .child("Auto-approved by rule")
                    .child(div().font_family(crate::MONO_FONT).text_color(p.fg).child(rule)),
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
            .child(crate::assets::icon("pencil"))
            .child(div().font_weight(gpui::FontWeight::MEDIUM).text_color(p.fg).child(if count == 1 {
                "1 changed file".to_string()
            } else {
                format!("{count} changed files")
            }))
            .child(diff_counts(summary.total_added, summary.total_removed, p))
            .when(summary.truncated, |d| d.child(div().text_size(zpx(11.)).text_color(p.muted).child("Partial diff")));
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
                        .xsmall()
                        .label(format!("Show {} more", count - visible))
                        .on_click(cx.listener(move |this, _, _, cx| {
                            let turn = turn.clone();
                            this.set_open(ix, |ui| { ui.rollup_all.insert(turn); }, cx)
                        })),
                ),
            );
        }
        div()
            .id(id("turn-diff-rollup", turn_id))
            .p_2p5()
            .rounded_lg()
            .border_1()
            .border_color(p.border)
            .text_xs()
            .child(header)
            .child(list)
            .into_any_element()
    }

    /// `renderTurnSegment`.
    fn render_segment(
        &self,
        ix: usize,
        segment: &Segment,
        opening: Option<&str>,
        p: Palette,
        cx: &mut Context<Self>,
    ) -> AnyElement {
        match segment {
            Segment::Activity { items, intent } => self.render_activity_group(ix, items, intent.as_deref(), p, cx),
            Segment::Item(item) => match &item.body {
                // `ThinkingBlock`: only the bold header, never the reasoning text.
                ItemBody::Reasoning(reasoning) => div()
                    .flex()
                    .flex_row()
                    .gap_1p5()
                    .items_center()
                    .min_w_0()
                    .text_sm()
                    .text_color(p.muted)
                    .child(div().flex_none().child(crate::assets::icon("brain")))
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
                            .child(div().flex().flex_row().justify_end().text_xs().text_color(p.muted).child("Steered"))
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
                    div()
                        .id(id("msg", &item.item_id))
                        .group(SharedString::from(format!("msg-{}", item.item_id)))
                        .flex()
                        .flex_col()
                        .gap_1()
                        .child(markdown_view(&view.state))
                        .when_some(actions, |d, actions| {
                            d.child(self.render_response_bar(&item.item_id, &message.text, &actions, usage, cx))
                        })
                        .into_any_element()
                }
                ItemBody::Plan(plan) => {
                    let done = plan.steps.iter().filter(|s| s.status == "completed").count();
                    let mut card = div()
                        .p_4()
                        .rounded_lg()
                        .border_1()
                        .border_color(p.border)
                        .flex()
                        .flex_col()
                        .gap_3()
                        .child(
                            div()
                                .flex()
                                .flex_row()
                                .items_center()
                                .text_xs()
                                .child(div().font_weight(gpui::FontWeight::SEMIBOLD).child("Execution plan"))
                                .when(!plan.steps.is_empty(), |d| {
                                    d.child(div().ml_auto().text_color(p.muted).child(format!("{done}/{}", plan.steps.len())))
                                }),
                        );
                    if let Some(view) = self.markdown.get(&format!("plan:{}", item.item_id)) {
                        card = card.child(div().text_sm().child(markdown_view(&view.state)));
                    }
                    for step in &plan.steps {
                        let (mark, color) = match step.status.as_str() {
                            "completed" => ("circle-check", p.success),
                            "inProgress" => ("circle-dot", p.primary),
                            _ => ("circle", p.muted),
                        };
                        let completed = step.status == "completed";
                        card = card.child(
                            div()
                                .flex()
                                .flex_row()
                                .gap_2()
                                .text_xs()
                                .child(div().flex_none().text_color(color).child(crate::assets::icon(mark)))
                                .child(
                                    div().min_w_0().when(completed, |d| d.text_color(p.muted).line_through()).child(step.text.clone()),
                                ),
                        );
                    }
                    card.into_any_element()
                }
                _ => div().text_xs().text_color(p.muted).child(item.kind.clone()).into_any_element(),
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
                .text_xs()
                .text_color(p.muted)
                .child(div().flex_none().child(crate::assets::icon("users")))
                .child(if count == 1 { "1 team message".to_string() } else { format!("{count} team messages") })
                .when_some(team_id, |d, team_id| {
                    d.child(
                        Button::new(id("team-messages-open-group", &item.item_id))
                            .outline()
                            .xsmall()
                            .label("Open group")
                            .on_click(cx.listener(move |this, _, window, cx| this.open_group(team_id.clone(), window, cx))),
                    )
                })
                .into_any_element();
        }
        let group = SharedString::from(format!("user-{}", item.item_id));
        div()
            .id(id("user-row", &item.item_id))
            .group(group.clone())
            .flex()
            .flex_col()
            .items_end()
            .gap_1()
            .child(
                // `max-w-[95%] px-4 py-3 rounded-[10px]`; `pre-wrap` drops one trailing newline.
                div()
                    .max_w(gpui::relative(0.95))
                    .px_4()
                    .py_3()
                    .rounded(zpx(10.))
                    .bg(crate::theme::hex(bubble))
                    .text_color(gpui::white())
                    .flex()
                    .flex_col()
                    .gap_2()
                    .when(!images.is_empty(), |d| d.child(self.render_images(&images, 144., p)))
                    .child(text.strip_suffix('\n').unwrap_or(&text).to_string())
                    .id(id("user", &item.item_id)),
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

    /// `ViewedImagesStrip` / user message images: `data:` and `http(s)` sources, and `file:` on
    /// desktop. While one loads, or when it cannot, its alt text stands in (as `ViewedImage`).
    fn render_images(&self, images: &[model::ImageRef], max_height: f32, p: Palette) -> AnyElement {
        let mut strip = div().flex().flex_row().flex_wrap().gap_2();
        for image in images {
            let alt = image.alt.clone();
            let alt_text = move || div().text_xs().text_color(p.muted).child(alt.clone()).into_any_element();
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
                    .max_w(zpx(256.))
                    .rounded_md()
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
        let header = div()
            .id(id("group", &key))
            .flex()
            .flex_row()
            .gap_1p5()
            .items_center()
            .min_w_0()
            .text_sm()
            .text_color(p.muted)
            .cursor_pointer()
            .child(div().flex_none().child(chevron(open)))
            .child(if active {
                shimmer(id("group-shimmer", &key), summary, 1.5, p)
            } else {
                div().min_w_0().overflow_hidden().whitespace_nowrap().text_ellipsis().child(summary).into_any_element()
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
                        .text_xs()
                        .child(hint),
                )
            })
            .when(!active && (added > 0 || removed > 0), |d| d.child(diff_counts(added, removed, p)))
            .when(succeeded, |d| d.child(div().text_xs().child("done")))
            .when(!retried_ids.is_empty(), |d| d.child(div().child(format!("{} retried", retried_ids.len()))))
            .when(interrupted > 0, |d| d.child(div().text_xs().child(format!("· {interrupted} interrupted"))))
            .when(failed > 0, |d| d.child(div().text_color(p.danger).child(format!("{failed} failed"))))
            .on_click(cx.listener(move |this, _, _, cx| {
                let key = toggle_key.clone();
                this.set_open(ix, |ui| { ui.groups.insert(key, !open); }, cx)
            }));
        let mut group = div().flex().flex_col().gap_1p5().child(header);
        if open {
            let mut content = div().ml_2().pl_3().flex().flex_col().gap_2().border_l_2().border_color(p.border);
            for item in items {
                content = content.child(self.render_activity_row(ix, item, retried_ids.contains(&item.item_id), p, cx));
            }
            group = group.child(content);
        }
        if !viewed.is_empty() {
            group = group.child(self.render_images(&viewed, 160., p));
        }
        group.into_any_element()
    }

    /// `ActivityTool`: one activity item's row and, when open, its details.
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
        let header = div()
            .id(id("tool", &item.item_id))
            .flex()
            .flex_row()
            .gap_1p5()
            .items_center()
            .min_w_0()
            .text_sm()
            .text_color(p.muted)
            .cursor_pointer()
            .child(div().flex_none().child(chevron(open)))
            .child(div().min_w_0().overflow_hidden().whitespace_nowrap().text_ellipsis().child(title))
            .when(!edit_files.is_empty() && (added > 0 || removed > 0), |d| d.child(diff_counts(added, removed, p)))
            .when_some(label.badge.clone(), |d, badge| d.child(chip(&badge, p)))
            .when(retried, |d| d.child(chip("Retry attempt", p)))
            .when_some(state_label, |d, (text, color)| d.child(div().flex_none().text_color(color).child(text)))
            .when_some(label.exit_code, |d, code| {
                d.child(div().flex_none().text_xs().when(code != 0, |d| d.text_color(p.danger)).child(format!("exit {code}")))
            })
            .when_some(label.duration_text.clone(), |d, duration| d.child(div().flex_none().text_xs().child(duration)))
            .on_click(cx.listener(move |this, _, _, cx| {
                let key = item_id.clone();
                this.set_open(ix, |ui| { ui.tools.insert(key, !open); }, cx)
            }));
        let mut row = div().flex().flex_col().min_w_0().child(header);
        if open {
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
                    .border_color(p.border)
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
        let mut out = div().flex().flex_col().gap_2().min_w_0().text_xs();
        let item_id = item.item_id.as_str();
        match &item.body {
            ItemBody::CommandExecution(command) => {
                out = out.child(code_block(&id("cmd", item_id), &model::unwrap_login_shell_command(&command.command), p));
                if let Some(output) = command.output.as_ref().filter(|o| !o.preview.is_empty()) {
                    out = out.child(code_block(&id("out", item_id), &output.preview, p));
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
                    out = out.child(code_block(&id("agg", item_id), &aggregate.preview, p));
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
                    out = out.child(self.render_images(&images, 160., p));
                }
                let name = view.content.name.clone().unwrap_or_else(|| view.content.artifact_ref.clone());
                out = out.child(div().text_color(p.muted).child(format!("{name} ({})", view.content.media_type)));
            }
            ItemBody::ImageGeneration(generation) => {
                let images = model::extract_viewed_images(&[item]);
                if !images.is_empty() {
                    out = out.child(self.render_images(&images, 160., p));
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
                                .xsmall()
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
                out = out.child(code_block(&id("hook", item_id), &text, p));
            }
            ItemBody::ReviewMode(_) => {
                if let Some(view) = self.markdown.get(&format!("review:{item_id}")) {
                    out = out.child(div().text_sm().child(markdown_view(&view.state)));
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
            let mut list = div().p_2().rounded_md().bg(p.code_bg).flex().flex_col().gap_1().font_family(MONO_FONT);
            for hit in &hits {
                let mut line = div().flex().flex_row().gap_1p5().min_w_0().child(div().text_color(p.fg).underline().child(hit.title.clone()));
                if hit.title != hit.url {
                    line = line.child(div().min_w_0().overflow_hidden().whitespace_nowrap().text_ellipsis().text_color(p.muted).child(hit.url.clone()));
                }
                list = list.child(line);
            }
            out = out.child(list);
        }
        if !edit_files.is_empty() {
            for (index, file) in edit_files.iter().enumerate() {
                out = out.child(self.render_diff_file(ix, item_id, index, file, true, p, cx));
            }
        } else if let Some(command) = &command {
            out = out.child(code_block(&id("cmd", item_id), &command.command, p));
        } else if let Some(arguments) = &tool.arguments {
            let text = serde_json::to_string_pretty(arguments).unwrap_or_default();
            out = out
                .child(div().font_weight(gpui::FontWeight::MEDIUM).text_color(p.muted).child("Parameters"))
                .child(code_block(&id("args", item_id), &text, p));
        }
        let subagent_view = (subagent && !output.is_empty() && error.is_none())
            .then(|| self.markdown.get(&format!("out:{item_id}")))
            .flatten();
        if let Some(view) = subagent_view {
            out = out.child(div().p_3().rounded_md().border_1().border_color(p.border).child(markdown_view(&view.state)));
        } else if !(edit_files.len() > 0 && error.is_none()) && (!output.is_empty() || error.is_some()) {
            // `ToolOutput`.
            let heading = if error.is_some() { "Failure output" } else { "Result" };
            let mut body = div().flex().flex_col().gap_1p5();
            if let Some(error) = &error {
                body = body.child(
                    div()
                        .p_2p5()
                        .rounded_md()
                        .border_1()
                        .border_color(p.danger)
                        .text_color(p.danger)
                        .font_weight(gpui::FontWeight::MEDIUM)
                        .child(error.clone()),
                );
            }
            if !output.is_empty() {
                body = body.child(code_block(&id("result", item_id), &output, p));
            }
            out = out.child(div().font_weight(gpui::FontWeight::MEDIUM).text_color(p.muted).child(heading)).child(body);
        }
        let meta = [
            (tool.tool_call_kind == "mcp").then(|| tool.tool.namespace.clone().map(|ns| format!("MCP server: {ns}"))).flatten(),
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
        let mut header = div()
            .id(id("file", &key))
            .flex()
            .flex_row()
            .gap_1p5()
            .items_center()
            .min_w_0()
            .px_2p5()
            .py_1p5()
            .text_xs()
            .child(div().flex_none().text_color(p.muted).child(capitalize(file.change_kind.as_str())));
        if let Some(old) = &file.old_path {
            let old_base = old.split(['/', '\\']).last().unwrap_or(old).to_string();
            header = header
                .child(div().text_color(p.muted).line_through().child(old_base))
                .child(div().text_color(p.muted).child(crate::assets::icon("arrow-right").size(zpx(12.))));
        }
        header = header
            .child(div().flex_none().font_family(MONO_FONT).font_weight(gpui::FontWeight::MEDIUM).text_color(p.fg).child(base))
            .when(!dir.is_empty(), |d| {
                d.child(div().min_w_0().overflow_hidden().whitespace_nowrap().text_ellipsis().font_family(MONO_FONT).text_color(p.muted).child(dir))
            })
            .child(diff_counts(file.added, file.removed, p))
            .when(file.truncated, |d| d.child(div().text_color(p.muted).child("(truncated)")))
            .when(has_lines, |d| {
                d.cursor_pointer().child(div().ml_auto().text_color(p.muted).child(chevron(open))).on_click(cx.listener(
                    move |this, _, _, cx| {
                        let key = toggle_key.clone();
                        this.set_open(ix, |ui| { ui.files.insert(key, !open); }, cx)
                    },
                ))
            });
        let header = div()
            .flex()
            .flex_row()
            .items_center()
            .min_w_0()
            .child(header.flex_1())
            .when(has_lines, |d| {
                d.child(div().pr_1().text_color(p.muted).child(self.copy_button(
                    format!("diff-{key}"),
                    turn_rollup::format_edit_file_patch_copy(file),
                    "Copy diff",
                    cx,
                )))
            });
        let mut card = div().rounded_md().border_1().border_color(p.border).overflow_hidden().child(header);
        if has_lines && open {
            let mut body = div()
                .id(id("diff", &key))
                .max_h(zpx(DIFF_MAX_HEIGHT))
                .overflow_y_scroll()
                .border_t_1()
                .border_color(p.border)
                .bg(p.code_bg)
                .py_1()
                .font_family(MONO_FONT)
                .text_xs();
            for line in &file.lines {
                body = body.child(diff_row(line, file.gutter_width, p));
            }
            card = card.child(body);
        }
        card.into_any_element()
    }
}

fn capitalize(s: &str) -> String {
    let mut chars = s.chars();
    chars.next().map(|c| c.to_uppercase().chain(chars).collect()).unwrap_or_default()
}

fn chip(text: &str, p: Palette) -> gpui::Div {
    div()
        .flex_none()
        .px_1p5()
        .rounded_sm()
        .bg(p.code_bg)
        .text_xs()
        .text_color(p.muted)
        .whitespace_nowrap()
        .child(text.to_string())
}

/// `DiffLineCounts`.
fn diff_counts(added: usize, removed: usize, p: Palette) -> gpui::Div {
    div()
        .flex_none()
        .flex()
        .flex_row()
        .gap_1()
        .font_family(MONO_FONT)
        .text_xs()
        .when(added > 0, |d| d.child(div().text_color(p.success).child(format!("+{added}"))))
        .when(removed > 0, |d| d.child(div().text_color(p.danger).child(format!("-{removed}"))))
}

/// `DiffRow`: gutter, +/- sign, text; added and removed lines tinted.
fn diff_row(line: &model::DiffLine, gutter_width: usize, p: Palette) -> gpui::Div {
    if line.kind == DiffKind::Gap {
        return div().px_2().border_y_1().border_color(p.border).flex().justify_center().text_color(p.muted).child("⋯");
    }
    let number = match line.kind {
        DiffKind::Del => line.old,
        _ => line.new.or(line.old),
    };
    let (sign, tint) = match line.kind {
        DiffKind::Add => ("+", Some(p.success)),
        DiffKind::Del => ("-", Some(p.danger)),
        _ => (" ", None),
    };
    div()
        .flex()
        .flex_row()
        .px_1()
        .when_some(tint, |d, color| d.bg(color.opacity(0.12)))
        .when(gutter_width > 0, |d| {
            let text = number.map(|n| n.to_string()).unwrap_or_default();
            d.child(div().flex_none().text_color(p.muted).child(format!("{text:>gutter_width$} ")))
        })
        .child(div().flex_none().w(zpx(14.)).when_some(tint, |d, color| d.text_color(color)).child(sign))
        .child(div().min_w_0().text_color(p.fg).child(line.text.clone()))
}

fn code_block(element_id: &SharedString, text: &str, p: Palette) -> AnyElement {
    div()
        .id(element_id.clone())
        .max_h(zpx(CODE_MAX_HEIGHT))
        .overflow_y_scroll()
        .p_2()
        .rounded_md()
        .bg(p.code_bg)
        .font_family(MONO_FONT)
        .text_xs()
        .text_color(p.fg)
        .child(text.trim_end().to_string())
        .into_any_element()
}

/// `ActivityMeta`.
fn activity_meta(parts: &[Option<String>], p: Palette) -> AnyElement {
    let mut row = div().flex().flex_row().flex_wrap().gap_3().text_xs().text_color(p.muted);
    for part in parts.iter().flatten().filter(|s| !s.is_empty()) {
        row = row.child(part.clone());
    }
    row.into_any_element()
}

/// `ItemError`.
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
        .rounded_md()
        .border_1()
        .border_color(p.danger)
        .text_xs()
        .text_color(p.danger)
        .child(format!("{}{suffix}", error.message))
        .into_any_element()
}

/// `TaskListCard`.
fn task_list_card(list: &model::TaskList, p: Palette) -> AnyElement {
    let done = list.tasks.iter().filter(|t| t.status == TaskStatus::Completed).count();
    let mut card = div().flex().flex_col().gap_2().text_xs().child(
        div()
            .flex()
            .flex_row()
            .gap_1p5()
            .text_color(p.muted)
            .child(div().font_weight(gpui::FontWeight::MEDIUM).text_color(p.fg).child("Tasks"))
            .child(format!("{done}/{}", list.tasks.len())),
    );
    if list.tasks.is_empty() {
        card = card.child(div().text_color(p.muted).child("No tasks"));
    }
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
        card = card.child(
            div()
                .flex()
                .flex_row()
                .gap_2()
                .child(div().flex_none().text_color(color).child(crate::assets::icon(mark)))
                .child(
                    div()
                        .min_w_0()
                        .when(task.status == TaskStatus::InProgress, |d| d.font_weight(gpui::FontWeight::MEDIUM).text_color(p.fg))
                        .when(task.status == TaskStatus::Completed, |d| d.text_color(p.muted).line_through())
                        .child(text),
                ),
        );
    }
    if let Some(explanation) = &list.explanation {
        card = card.child(div().text_color(p.muted).child(explanation.clone()));
    }
    card.into_any_element()
}

/// `OpenedPullRequestsCard`: each opened pull request, opened in the browser on click.
fn opened_pull_requests_card(turn_id: &str, prs: &[OpenedPullRequest], p: Palette) -> AnyElement {
    let title = if prs.len() == 1 { format!("Opened {}", prs[0].label) } else { format!("Opened {} pull requests", prs.len()) };
    let mut rows = div().flex().flex_col().gap_0p5();
    for pr in prs {
        let url = pr.url.clone();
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
                .rounded_md()
                .cursor_pointer()
                .hover(|s| s.bg(p.code_bg))
                .child(div().flex_none().text_color(p.success).child(crate::assets::icon("git-pull-request")))
                .child(div().flex_none().font_family(MONO_FONT).text_color(p.muted).child(pr.label.clone()))
                .child(div().min_w_0().overflow_hidden().whitespace_nowrap().text_ellipsis().text_color(p.muted).child(pr.url.clone()))
                .on_click(move |_, _, cx| crate::net::open_url(&url, cx)),
        );
    }
    div()
        .id(id("turn-opened-prs", turn_id))
        .p_2p5()
        .rounded_lg()
        .border_1()
        .border_color(p.border)
        .text_xs()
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
