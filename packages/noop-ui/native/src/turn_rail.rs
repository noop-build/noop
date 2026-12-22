//! The turn rail beside the transcript (`TurnRail.tsx`, `turn-rail-model.ts`): one tick per
//! turn, a preview card for the pointed one, and the user's bookmarked turns: the model and
//! hover state. The app draws the rail over its transcript list.

use std::collections::BTreeMap;

use noop_client::protocol::{InputPart, ItemBody, Turn};

use crate::{
    notice_model::KeyValueStorage,
    transcript as model,
};

pub const TURN_BOOKMARKS_STORAGE_KEY: &str = "noop.desktop.turn-bookmarks.v1";

/// Tick widths by distance from the pointed tick; farther ticks keep the last one.
pub const TICK_WIDTHS: [f32; 5] = [26., 21., 14., 10., 6.];
pub const TICK_PITCH: f32 = 10.;
/// Half the tallest preview card plus a margin: keeps the card inside the transcript.
pub const CARD_EDGE: f32 = 84.;
/// `@min-[816px]/chat`: below it the gutter has no room for the rail.
pub const MIN_CHAT_WIDTH: f64 = 816.;

pub fn tick_width(ix: usize, pointed: Option<usize>) -> f32 {
    let distance = pointed.map_or(usize::MAX, |p| p.abs_diff(ix));
    TICK_WIDTHS[distance.min(TICK_WIDTHS.len() - 1)]
}

/// Text and whether it is bold.
pub type Segment = (String, bool);

pub struct TurnPreview {
    pub title: String,
    pub paragraphs: Vec<Vec<Segment>>,
}

pub fn clean(text: &str, max: usize) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(max).collect()
}

pub fn turn_preview(turn: &Turn) -> TurnPreview {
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
pub fn preview_paragraphs(markdown: &str) -> Vec<Vec<Segment>> {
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
pub fn two_lines(segments: Vec<Segment>) -> Vec<Segment> {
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

pub fn read_all(storage: &dyn KeyValueStorage) -> BTreeMap<String, Vec<String>> {
    storage.get_item(TURN_BOOKMARKS_STORAGE_KEY).and_then(|raw| serde_json::from_str(&raw).ok()).unwrap_or_default()
}

pub fn toggle_bookmark(storage: &dyn KeyValueStorage, thread_id: &str, turn_id: &str) {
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
    pub pointed: Option<usize>,
    on_tick: Option<usize>,
    on_card: bool,
}

impl TurnRailUi {
    pub fn hover_tick(&mut self, ix: usize, hovered: bool) {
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

    pub fn hover_card(&mut self, ix: usize, hovered: bool) {
        self.on_card = hovered;
        if hovered {
            self.pointed = Some(ix);
        } else if self.on_tick.is_none() {
            self.pointed = None;
        }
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
