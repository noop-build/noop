//! The transcript's presentational parts, as `UnifiedTurnTranscript.tsx` and `AgentItemView.tsx`
//! draw them: the palette, activity row icons, badges, diff counts and rows, the inline diff
//! file card (`InlineDiffFileCard`), image strips, task lists, opened pull requests, item
//! errors and the shimmer. The app composes them into turns with its state and actions.

use std::{collections::HashMap, sync::Arc};

use crate::scrollbar::Scrollbars as _;
use crate::{
    theme::TextSize as _,
    theme::{self, RADIUS_LG, RADIUS_MD, RADIUS_SM, hex, hexa, zpx},
};
use gpui::{
    Animation, AnimationExt as _, AnyElement, App, ClickEvent, HighlightStyle, Hsla, InteractiveElement as _, IntoElement,
    ParentElement as _, SharedString, SharedUri, StatefulInteractiveElement as _, Styled as _, StyledImage as _,
    StyledText, Window, div, img, prelude::FluentBuilder as _,
};
use noop_client::protocol::Item;

use crate::{
    MONO_FONT,
    transcript::{self as model, Category, DiffKind, EditFile, TaskStatus},
    turn_rollup::OpenedPullRequest,
};

/// Max height of a code or output block.
pub const CODE_MAX_HEIGHT: f32 = 320.;
/// Max height of a diff body.
pub const DIFF_MAX_HEIGHT: f32 = 288.;

#[derive(Clone, Copy)]
pub struct Palette {
    pub fg: Hsla,
    pub muted: Hsla,
    /// `--faint`.
    pub faint: Hsla,
    /// `--text-secondary` (`text-ink-secondary`).
    pub ink2: Hsla,
    /// `--line` (`border-border`).
    pub border: Hsla,
    /// `--line-soft` (`border-border-subtle`).
    pub soft: Hsla,
    /// `--bg-panel` (`bg-muted`).
    pub code_bg: Hsla,
    /// `--bg-hover` (`bg-secondary`, `bg-accent`).
    pub hover: Hsla,
    /// `--bg-raised` (`bg-card`).
    pub card: Hsla,
    /// `--bg-inset`.
    pub inset: Hsla,
    pub success: Hsla,
    pub success_soft: Hsla,
    pub danger: Hsla,
    pub danger_soft: Hsla,
    pub danger_border: Hsla,
    pub primary: Hsla,
    pub bg: Hsla,
}

impl Palette {
    /// The active theme's transcript colors.
    pub fn active(cx: &App) -> Palette {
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
}

/// `data:image/<type>;base64,<data>` as a GPUI image; other sources are not displayable here.
pub fn decode_data_image(src: &str) -> Option<gpui::Image> {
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
pub fn chevron(open: bool) -> gpui_component::Icon {
    crate::assets::icon(if open { "chevron-down" } else { "chevron-right" })
}

/// The transcript's centered column (`w-[min(720px,calc(100%-48px))]`); the composer's is 16px wider
/// in a narrow chat (`calc(100%-32px)`).
pub fn chat_column(child: impl IntoElement) -> gpui::Div {
    div().w_full().flex_none().px(zpx(24.)).child(div().w_full().max_w(zpx(720.)).mx_auto().child(child))
}

pub fn id(prefix: &str, key: &str) -> SharedString {
    SharedString::from(format!("{prefix}-{key}"))
}

/// `ViewedImagesStrip` (`max-h-40 max-w-64 bg-inset`) and user message images (`max-h-36`):
/// `rounded-md border border-border-subtle object-contain`. `data:` and `http(s)` sources,
/// and `file:` on desktop; while one loads, or when it cannot, its alt text stands in.
pub fn image_strip(
    images: &[model::ImageRef],
    max_height: f32,
    max_width: Option<f32>,
    decoded: &HashMap<String, Arc<gpui::Image>>,
    p: Palette,
) -> AnyElement {
    let mut strip = div().flex().flex_row().flex_wrap().gap_2();
    for image in images {
        let alt = image.alt.clone();
        let alt_text = move || div().t_xs().text_color(p.muted).child(alt.clone()).into_any_element();
        let source: Option<gpui::ImageSource> = if let Some(decoded) = decoded.get(&image.src) {
            Some(decoded.clone().into())
        } else if image.src.starts_with("http://") || image.src.starts_with("https://") {
            Some(SharedUri::from(image.src.clone()).into())
        } else if cfg!(not(target_family = "wasm")) && image.src.starts_with("file://") {
            crate::links::file_url_path(&image.src).map(|path| std::path::PathBuf::from(path).into())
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

/// `InlineDiffFileCard`: a file's change kind, path, +/- counts, and its diff lines.
/// `key` is `<item id>:<file index>`; `on_toggle` and `copy_button` are used only when the
/// file has diff lines.
pub fn diff_file_card(
    key: &str,
    file: &EditFile,
    open: bool,
    on_toggle: impl Fn(&ClickEvent, &mut Window, &mut App) + 'static,
    copy_button: Option<AnyElement>,
    p: Palette,
) -> AnyElement {
    let has_lines = !file.lines.is_empty();
    let base = file.path.split(['/', '\\']).filter(|s| !s.is_empty()).last().unwrap_or(&file.path).to_string();
    let dir = file.path[..file.path.len().saturating_sub(base.len())].to_string();
    // The toggle: `flex flex-1 items-center gap-1.5`.
    let mut toggle = div()
        .id(id("file", key))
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
            d.cursor_pointer().child(chevron(open).size(zpx(14.)).ml_auto().flex_none().text_color(p.muted)).on_click(on_toggle)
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
        .when_some(copy_button.filter(|_| has_lines), |d, copy| d.child(div().flex_none().text_color(p.muted).child(copy)));
    // `overflow-hidden rounded-md border border-border-subtle bg-inset`.
    let mut card = div().rounded(zpx(RADIUS_MD)).border_1().border_color(p.soft).bg(p.inset).overflow_hidden().child(header);
    if has_lines && open {
        // `max-h-72 overflow-auto border-t border-border-subtle bg-muted/40 py-1 font-mono
        // text-xs leading-relaxed`.
        let mut body = div()
            .id(id("diff", key))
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

/// The `size-4` slot holding a `size-3.5` icon.
pub fn icon_slot(name: &'static str) -> gpui::Div {
    div().flex_none().size(zpx(16.)).flex().items_center().justify_center().child(crate::assets::icon(name).size(zpx(14.)))
}

/// `categoryIcon`.
pub fn category_icon(category: Category, change_kind: Option<model::EditKind>) -> &'static str {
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
pub fn file_verb_icon(kind: model::EditKind) -> &'static str {
    match kind {
        model::EditKind::Added => "file-plus-2",
        model::EditKind::Deleted => "file-minus-2",
        _ => "file-pen",
    }
}

pub fn capitalize(s: &str) -> String {
    let mut chars = s.chars();
    chars.next().map(|c| c.to_uppercase().chain(chars).collect()).unwrap_or_default()
}

/// `Badge variant="secondary" className="rounded-sm px-1.5 py-0 text-xs font-normal"`.
pub fn badge_chip(text: &str, icon: Option<&'static str>, p: Palette) -> gpui::Div {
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
pub fn inline_code_text(text: &str, p: Palette) -> AnyElement {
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
pub fn diff_counts(added: usize, removed: usize, p: Palette) -> gpui::Div {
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
pub fn diff_row(line: &model::DiffLine, gutter_width: usize, p: Palette) -> gpui::Div {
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

/// `ActivityMeta`.
pub fn activity_meta(parts: &[Option<String>], p: Palette) -> AnyElement {
    let mut row = div().flex().flex_row().flex_wrap().gap_3().t_xs().text_color(p.muted);
    for part in parts.iter().flatten().filter(|s| !s.is_empty()) {
        row = row.child(part.clone());
    }
    row.into_any_element()
}

/// `ItemError`: `rounded-md border border-destructive/30 bg-destructive/10 p-2 text-xs`.
pub fn item_error(item: &Item, p: Palette) -> AnyElement {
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
pub fn task_list_card(list: &model::TaskList, p: Palette) -> AnyElement {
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
pub fn opened_pull_requests_card(turn_id: &str, prs: &[OpenedPullRequest], p: Palette) -> AnyElement {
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
                .on_click(move |_, _, cx| crate::links::open_url(&url, cx)),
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
pub fn shimmer(element_id: SharedString, text: String, duration: f32, p: Palette) -> AnyElement {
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
pub struct CommandView {
    pub node: AnyElement,
    pub replaces_row: bool,
    pub folds_when_settled: bool,
}

/// `Code` in `AgentItemView`: a highlighted `CodeBlock` that scrolls past `max-h-80`.
pub fn code_block(element_id: &SharedString, text: &str, language: &str, cx: &App) -> AnyElement {
    crate::code_view::detail_code_block(element_id, text, language, CODE_MAX_HEIGHT, cx)
}
