//! The turn rail beside the transcript (`TurnRail.tsx`, `turn-rail-model.ts`): one tick per
//! turn, a preview card for the pointed one, and the user's bookmarked turns.

use std::collections::BTreeMap;

use gpui::{
    AnyElement, Bounds, Context, FontWeight, HighlightStyle, InteractiveElement as _, IntoElement as _, ListOffset,
    ParentElement as _, StatefulInteractiveElement as _, Styled as _, StyledText, Window, canvas, div, fill, point,
    prelude::FluentBuilder as _, px, size,
};
use noop_client::protocol::{InputPart, ItemBody, Turn};

use crate::{
    NoopApp,
    notice_model::KeyValueStorage,
    theme::{self, hex, zpx},
    transcript as model,
};

pub const TURN_BOOKMARKS_STORAGE_KEY: &str = "noop.desktop.turn-bookmarks.v1";

/// Tick widths by distance from the pointed tick; farther ticks keep the last one.
const TICK_WIDTHS: [f32; 5] = [26., 21., 14., 10., 6.];
const TICK_PITCH: f32 = 10.;
/// Half the tallest preview card plus a margin: keeps the card inside the transcript.
const CARD_EDGE: f32 = 84.;
/// `@min-[816px]/chat`: below it the gutter has no room for the rail.
const MIN_CHAT_WIDTH: f64 = 816.;

fn tick_width(ix: usize, pointed: Option<usize>) -> f32 {
    let distance = pointed.map_or(usize::MAX, |p| p.abs_diff(ix));
    TICK_WIDTHS[distance.min(TICK_WIDTHS.len() - 1)]
}

/// Text and whether it is bold.
type Segment = (String, bool);

struct TurnPreview {
    title: String,
    paragraphs: Vec<Vec<Segment>>,
}

fn clean(text: &str, max: usize) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(max).collect()
}

fn turn_preview(turn: &Turn) -> TurnPreview {
    let (mut title, mut answer, mut commentary) = (String::new(), "", "");
    for item in &turn.items {
        match &item.body {
            ItemBody::UserMessage(message) if title.is_empty() => {
                let text: Vec<&str> =
                    message.content.iter().filter_map(|p| if let InputPart::Text { text } = p { Some(text.as_str()) } else { None }).collect();
                let text = text.join("\n");
                title = match model::team_message_batch_count(&text) {
                    Some(1) => "1 team message".into(),
                    Some(n) => format!("{n} team messages"),
                    None => clean(&text, 200),
                };
            }
            ItemBody::AgentMessage(m) if !m.text.trim().is_empty() && m.text.trim() != "NO_REPLY" => {
                if m.phase.as_deref() == Some("commentary") {
                    commentary = &m.text;
                } else {
                    answer = &m.text;
                }
            }
            _ => {}
        }
    }
    if title.is_empty() {
        title = "Attachment".into();
    }
    TurnPreview { title, paragraphs: preview_paragraphs(if answer.is_empty() { commentary } else { answer }) }
}

/// The first two paragraphs of a markdown answer as plain text that keeps bold.
fn preview_paragraphs(markdown: &str) -> Vec<Vec<Segment>> {
    let re = |s: &str| regex::Regex::new(s).unwrap();
    let marker = re(r"^\s*(?:#{1,6}\s+|>\s?|[-*+]\s+|[0-9]+[.)]\s+)");
    let dropped = re(r"^\s*(?:\||[-*_]{3,}\s*$)");
    let (image, link) = (re(r"!\[[^\]]*\]\([^)]*\)"), re(r"\[([^\]]+)\]\([^)]*\)"));
    let mut paragraphs = Vec::new();
    let mut block: Vec<&str> = Vec::new();
    let mut fenced = false;
    for line in markdown.lines().chain([""]) {
        if line.trim_start().starts_with("```") || line.trim_start().starts_with("~~~") {
            fenced = !fenced;
            continue;
        }
        if fenced {
            continue;
        }
        if !line.trim().is_empty() {
            block.push(line);
            continue;
        }
        let heading = block.first().is_some_and(|l| l.trim_start().starts_with('#'));
        let text: Vec<_> = block.drain(..).filter(|l| !dropped.is_match(l)).map(|l| marker.replace(l, "")).collect();
        let text = text.join(" ");
        let text = link.replace_all(&image.replace_all(&text, ""), "$1").replace('`', "");
        let segments: Vec<Segment> = clean(&text, 300)
            .split("**")
            .enumerate()
            .filter(|(_, part)| !part.is_empty())
            .map(|(ix, part)| (part.to_string(), heading || ix % 2 == 1))
            .collect();
        if !segments.is_empty() {
            paragraphs.push(segments);
        }
        if paragraphs.len() == 2 {
            break;
        }
    }
    paragraphs
}

/// Cuts a paragraph to about two card lines and ends it with "…". GPUI's own ellipsis ignores
/// the space a wrapped line leaves at its end, so its "…" can fall outside the second line.
fn two_lines(segments: Vec<Segment>) -> Vec<Segment> {
    const MAX_EMS: f32 = 42.;
    let mut ems = 0.;
    let mut out: Vec<Segment> = Vec::new();
    for (text, bold) in segments {
        let mut kept = String::new();
        for c in text.chars() {
            ems += if c.is_ascii() { 0.54 } else { 1. };
            if ems > MAX_EMS {
                kept.push('…');
                out.push((kept, bold));
                return out;
            }
            kept.push(c);
        }
        out.push((kept, bold));
    }
    out
}

fn read_all(storage: &dyn KeyValueStorage) -> BTreeMap<String, Vec<String>> {
    storage.get_item(TURN_BOOKMARKS_STORAGE_KEY).and_then(|raw| serde_json::from_str(&raw).ok()).unwrap_or_default()
}

fn toggle_bookmark(storage: &dyn KeyValueStorage, thread_id: &str, turn_id: &str) {
    let mut all = read_all(storage);
    let ids = all.entry(thread_id.to_string()).or_default();
    if ids.iter().any(|id| id == turn_id) {
        ids.retain(|id| id != turn_id);
    } else {
        ids.push(turn_id.to_string());
    }
    if ids.is_empty() {
        all.remove(thread_id);
    }
    if let Ok(raw) = serde_json::to_string(&all) {
        storage.set_item(TURN_BOOKMARKS_STORAGE_KEY, &raw);
    }
}

/// Which tick the pointer is on. The card keeps its tick pointed while the pointer is on it.
#[derive(Default)]
pub struct TurnRailUi {
    pointed: Option<usize>,
    on_tick: Option<usize>,
    on_card: bool,
}

impl TurnRailUi {
    fn hover_tick(&mut self, ix: usize, hovered: bool) {
        if hovered {
            self.on_tick = Some(ix);
            self.pointed = Some(ix);
        } else if self.on_tick == Some(ix) {
            self.on_tick = None;
            if !self.on_card {
                self.pointed = None;
            }
        }
    }

    fn hover_card(&mut self, ix: usize, hovered: bool) {
        self.on_card = hovered;
        if hovered {
            self.pointed = Some(ix);
        } else if self.on_tick.is_none() {
            self.pointed = None;
        }
    }
}

impl NoopApp {
    /// Scrolls the transcript so turn `ix` starts 24px below the top, and stops following the tail.
    fn go_to_turn(&mut self, ix: usize, first: bool, cx: &mut Context<Self>) {
        self.list.pause_following_tail();
        // Each row starts with its 40px gap.
        self.list.scroll_to(ListOffset { item_ix: ix, offset_in_item: if first { px(0.) } else { zpx(16.) } });
        cx.notify();
    }

    /// `TurnRail`. Drawn after the list, so the ticks read this frame's scroll position.
    pub(crate) fn render_turn_rail(&mut self, window: &Window, cx: &mut Context<Self>) -> Option<AnyElement> {
        let layout = self.sidebar_layout_css(window);
        let chat_width = crate::right_sidebar_view::css_width(window) - layout.left_width - if self.right_visible() { layout.right_width } else { 0. };
        let rows: Vec<usize> = (0..self.turns.len()).filter(|ix| !model::is_empty_stopped_turn(&self.turns[*ix])).collect();
        if chat_width < MIN_CHAT_WIDTH || rows.len() < 2 {
            self.turn_rail = TurnRailUi::default();
            return None;
        }
        let thread_id = self.selected.clone()?;
        let t = theme::active(cx);
        let (fg, accent) = (hex(t.text), self.chat_accent(cx));
        let bookmarks = read_all(&self.chat.prefs).remove(&thread_id).unwrap_or_default();
        let marked: Vec<bool> = rows.iter().map(|ix| bookmarks.contains(&self.turns[*ix].turn_id)).collect();
        let pointed = self.turn_rail.pointed.filter(|n| *n < rows.len());

        let height = f32::from(self.list.viewport_bounds().size.height) / theme::ZOOM;
        let pitch = ((height - 48.) / rows.len() as f32).clamp(0., TICK_PITCH);
        let top = (height - pitch * rows.len() as f32) / 2.;

        let ticks = {
            let (list, rows, marked) = (self.list.clone(), rows.clone(), marked.clone());
            canvas(
                |_, _, _| {},
                move |bounds, _, window, _| {
                    let view = list.viewport_bounds();
                    for (n, ix) in rows.iter().enumerate() {
                        let on_screen = list.bounds_for_item(*ix).is_some_and(|b| b.bottom() > view.top() && b.top() < view.bottom());
                        let color = if pointed == Some(n) {
                            fg
                        } else if marked[n] {
                            accent
                        } else {
                            fg.opacity(if pointed.is_none() && on_screen { 0.6 } else { 0.2 })
                        };
                        let y = bounds.top() + zpx((n as f32 + 0.5) * pitch - 1.);
                        window.paint_quad(fill(Bounds::new(point(bounds.left() + zpx(8.), y), size(zpx(tick_width(n, pointed)), zpx(2.))), color));
                    }
                },
            )
            .absolute()
            .size_full()
        };
        let targets = rows.iter().enumerate().map(|(n, ix)| {
            let ix = *ix;
            div()
                .id(("turn-tick", n))
                .w_full()
                .h(zpx(pitch))
                .flex_none()
                .cursor_pointer()
                .on_hover(cx.listener(move |this, hovered: &bool, _, cx| {
                    this.turn_rail.hover_tick(n, *hovered);
                    cx.notify();
                }))
                .on_click(cx.listener(move |this, _, _, cx| this.go_to_turn(ix, n == 0, cx)))
        });
        let rail = div().absolute().left(zpx(8.)).top(zpx(top)).w(zpx(40.)).h(zpx(pitch * rows.len() as f32)).flex().flex_col().child(ticks).children(targets);

        let card = pointed.map(|n| {
            let y = (top + (n as f32 + 0.5) * pitch).min(height - CARD_EDGE).max(CARD_EDGE);
            self.render_turn_rail_card(n, rows[n], marked[n], y, thread_id, cx)
        });
        Some(div().absolute().top_0().left_0().size_full().child(rail).children(card).into_any_element())
    }

    fn render_turn_rail_card(&self, n: usize, ix: usize, marked: bool, y: f32, thread_id: String, cx: &mut Context<Self>) -> AnyElement {
        let t = theme::active(cx);
        let turn = &self.turns[ix];
        let turn_id = turn.turn_id.clone();
        let preview = turn_preview(turn);
        let paragraphs = preview.paragraphs.into_iter().map(two_lines).enumerate().map(|(ix, segments)| {
            let (mut text, mut bold) = (String::new(), Vec::new());
            for (part, is_bold) in segments {
                let start = text.len();
                text.push_str(&part);
                if is_bold {
                    bold.push((start..text.len(), HighlightStyle { font_weight: Some(FontWeight::SEMIBOLD), ..Default::default() }));
                }
            }
            div().w_full().line_clamp(2).text_ellipsis().when(ix > 0, |d| d.mt(zpx(8.))).child(StyledText::new(text).with_highlights(bold))
        });
        let body = div()
            .id("turn-rail-card-body")
            .flex_1()
            .min_w_0()
            .cursor_pointer()
            .on_click(cx.listener(move |this, _, _, cx| this.go_to_turn(ix, n == 0, cx)))
            .child(div().w_full().truncate().font_weight(FontWeight::SEMIBOLD).child(preview.title))
            .children(paragraphs);
        let (muted, fg) = (hex(t.muted), hex(t.text));
        let bookmark = div()
            .id("turn-rail-bookmark")
            .flex_none()
            .mt(zpx(2.))
            .p(zpx(2.))
            .cursor_pointer()
            .text_color(if marked { self.chat_accent(cx) } else { muted })
            .when(!marked, |d| d.hover(move |s| s.text_color(fg)))
            .child(crate::assets::icon(if marked { "bookmark-fill" } else { "bookmark" }))
            .on_click(cx.listener(move |this, _, _, cx| {
                toggle_bookmark(&this.chat.prefs, &thread_id, &turn_id);
                cx.notify();
            }));
        // Centered on the tick; the 6px of left padding bridges the rail and the card.
        div()
            .absolute()
            .left(zpx(48.))
            .top(zpx(y - CARD_EDGE))
            .h(zpx(CARD_EDGE * 2.))
            .flex()
            .items_center()
            .child(
                div()
                    .id("turn-rail-card")
                    .pl(zpx(6.))
                    .occlude()
                    .on_hover(cx.listener(move |this, hovered: &bool, _, cx| {
                        this.turn_rail.hover_card(n, *hovered);
                        cx.notify();
                    }))
                    .child(
                        div()
                            .w(zpx(336.))
                            .flex()
                            .flex_row()
                            .items_start()
                            .gap(zpx(8.))
                            .p(zpx(10.))
                            .rounded(zpx(14.))
                            .border_1()
                            .border_color(hex(t.line))
                            .bg(hex(t.bg_raised))
                            .shadow_lg()
                            .text_size(zpx(13.))
                            .line_height(zpx(22.))
                            .text_color(fg)
                            .child(body)
                            .child(bookmark),
                    ),
            )
            .into_any_element()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ticks_shrink_with_distance_from_the_pointed_one() {
        assert_eq!([0, 1, 2, 3, 4, 5].map(|ix| tick_width(ix, Some(0))), [26., 21., 14., 10., 6., 6.]);
        assert_eq!(tick_width(3, None), 6.);
    }

    #[test]
    fn a_preview_keeps_bold_and_drops_the_rest_of_the_markdown() {
        let seg = |text: &str, bold| (text.to_string(), bold);
        assert_eq!(
            preview_paragraphs("```sh\nls\n```\n\n**Play** [the video](https://x.test)\n\n- uses `Remotion`\n\nthird"),
            vec![vec![seg("Play", true), seg(" the video", false)], vec![seg("uses Remotion", false)]]
        );
    }

    #[test]
    fn a_long_paragraph_is_cut_to_two_lines_with_an_ellipsis() {
        let cut = two_lines(vec![("字".repeat(60), false)]);
        assert_eq!(cut, vec![(format!("{}…", "字".repeat(42)), false)]);
        let short = vec![("short".to_string(), true)];
        assert_eq!(two_lines(short.clone()), short);
    }

    #[test]
    fn moving_from_a_tick_to_its_card_keeps_the_card_in_either_event_order() {
        let mut ui = TurnRailUi::default();
        ui.hover_tick(3, true);
        ui.hover_card(3, true);
        ui.hover_tick(3, false);
        assert_eq!(ui.pointed, Some(3));
        ui.hover_card(3, false);
        assert_eq!(ui.pointed, None);
        ui.hover_tick(3, true);
        ui.hover_tick(3, false);
        ui.hover_card(3, true);
        assert_eq!(ui.pointed, Some(3));
    }
}
