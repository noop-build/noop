//! Embedded SVGs, the same bytes on desktop and in the browser (no network):
//! - `icons/<name>.svg`: the Lucide icons the TS UI uses (`lucide-react`), plus the ones
//!   gpui-component draws itself (checkmarks, chevrons, close). ISC, `assets/icons/LICENSE-LUCIDE.txt`.
//! - `agent-icons/<harness>.svg`: harness brand marks. The long-tail marks are the files in
//!   `packages/unified-chat-ui/src/assets/agent-icons/`; Codex, Claude and Cursor are drawn
//!   inline in the TS `LocalAgentIcon.tsx` and were copied out of it into `assets/agent-icons/`.

use std::borrow::Cow;

use gpui::{
    Animation, AnimationExt as _, AnyElement, AssetSource, ElementId, IntoElement, ParentElement as _, SharedString, Styled, Transformation,
    div, img, percentage, px, svg,
};
use gpui_component::Icon;

macro_rules! lucide {
    ($($name:literal),* $(,)?) => {
        &[$(($name, include_bytes!(concat!("../assets/icons/", $name, ".svg")) as &[u8])),*]
    };
}

const ICONS: &[(&str, &[u8])] = lucide![
    "search", "close", "plus", "folder-plus", "chevron-right", "chevron-down", "chevron-up", "ellipsis",
    "message-square", "pin", "pin-off", "folder-input", "folder", "mail", "mail-open", "copy", "archive",
    "archive-restore", "eye-off", "trash", "pencil", "git-fork", "crosshair", "arrow-right-left", "square",
    "chart-no-axes-column", "check", "arrow-right", "arrow-down", "arrow-up", "square-check", "circle",
    "rotate-ccw", "minus", "loader-circle", "users", "circle-dot", "circle-check", "image", "file", "file-text",
    "workflow", "shuffle", "sparkles", "user-plus", "arrow-left", "brain", "eye", "message-square-plus", "user-round",
    "git-pull-request", "thumbs-up", "thumbs-down", "clock-3", "undo-2", "sliders-horizontal", "file-search",
    "external-link", "pause", "play", "inbox", "corner-down-right", "settings", "moon", "sun", "refresh-cw",
    "shield-check", "vault", "key-round", "smartphone", "bot", "plug", "circle-check", "grip-vertical", "list-x",
    "panel-right-open", "panel-right-close", "maximize-2", "columns-2", "globe", "circle-help", "list-filter",
    "keyboard", "school", "book-open", "github", "kanban", "terminal", "server", "info", "rotate-cw",
    "fingerprint", "credit-card", "lock-keyhole", "chevron-left", "link-2", "compass", "chevrons-up",
    "chevrons-down", "log-out",
];

macro_rules! package_marks {
    ($($id:literal => $tint:literal),* $(,)?) => {
        &[$(($id, $tint, include_bytes!(concat!(
            "../../../../packages/unified-chat-ui/src/assets/agent-icons/", $id, ".svg"
        )) as &[u8])),*]
    };
}

/// (harness id, tint, bytes). `tint`: a single-colour glyph the TS UI draws as a mask in the
/// text colour (`ASSET_ICONS` in `LocalAgentIcon.tsx`); the rest are full-colour images.
const AGENT_MARKS: &[(&str, bool, &[u8])] = package_marks![
    "aug" => true, "cline" => true, "continue" => true, "devin" => true, "autohand" => true,
    "mimo-code" => true, "jcode" => true, "prime-agent" => true, "kimi" => false, "qwen-code" => false,
    "mistral-vibe" => false, "kiro" => false, "trae" => false, "codebuddy" => false, "qoder" => false,
    "qoder-cn" => false, "codebuff" => false, "freebuff" => false, "command-code" => false, "rovo" => false,
    "ante" => false, "muse" => false, "zcode" => false, "dsh" => false, "openclaude" => false,
    "antigravity" => false,
];

const INLINE_MARKS: &[(&str, &[u8])] = &[
    ("codex", include_bytes!("../assets/agent-icons/codex.svg")),
    ("claude", include_bytes!("../assets/agent-icons/claude.svg")),
    ("cursor", include_bytes!("../assets/agent-icons/cursor.svg")),
];

pub struct AppAssets;

impl AssetSource for AppAssets {
    fn load(&self, path: &str) -> gpui::Result<Option<Cow<'static, [u8]>>> {
        if let Some(name) = path.strip_prefix("icons/").and_then(|p| p.strip_suffix(".svg")) {
            return Ok(ICONS.iter().find(|(n, _)| *n == name).map(|(_, b)| Cow::Borrowed(*b)));
        }
        if let Some(id) = path.strip_prefix("agent-icons/").and_then(|p| p.strip_suffix(".svg")) {
            let inline = INLINE_MARKS.iter().find(|(n, _)| *n == id).map(|(_, b)| *b);
            let package = AGENT_MARKS.iter().find(|(n, _, _)| *n == id).map(|(_, _, b)| *b);
            return Ok(inline.or(package).map(Cow::Borrowed));
        }
        Ok(None)
    }

    fn list(&self, path: &str) -> gpui::Result<Vec<SharedString>> {
        let icons = ICONS.iter().map(|(n, _)| format!("icons/{n}.svg"));
        let marks = INLINE_MARKS.iter().map(|(n, _)| *n).chain(AGENT_MARKS.iter().map(|(n, _, _)| *n));
        Ok(icons
            .chain(marks.map(|n| format!("agent-icons/{n}.svg")))
            .filter(|p| p.starts_with(path))
            .map(Into::into)
            .collect())
    }
}

/// A Lucide icon by its file name (`icons/<name>.svg`), sized 14px like the TS `size-3.5`.
pub fn icon(name: &str) -> Icon {
    Icon::default().path(format!("icons/{name}.svg")).size(px(14.))
}

/// Tailwind `animate-spin`: one turn a second.
pub fn spin(icon: Icon, id: impl Into<ElementId>) -> AnyElement {
    icon.with_animation(id, Animation::new(std::time::Duration::from_secs(1)).repeat(), |i, delta| i.transform(Transformation::rotate(percentage(delta))))
        .into_any_element()
}

/// Tailwind `animate-pulse`: opacity 1 → 0.5 → 1 every 2 s.
pub fn pulse<E: Styled + IntoElement + 'static>(el: E, id: impl Into<ElementId>) -> AnyElement {
    el.with_animation(id, Animation::new(std::time::Duration::from_secs(2)).repeat(), |el, delta| el.opacity(1. - 0.5 * (delta * std::f32::consts::PI).sin()))
        .into_any_element()
}

/// `LocalAgentIcon`: the harness's brand mark, else its monogram (`MonogramMark`).
pub fn harness_mark(harness: &str, size: f32, fg: gpui::Hsla, tile: gpui::Hsla) -> AnyElement {
    let radius = if size <= 20. { px(4.) } else { px(8.) };
    let frame = div().size(px(size)).flex_none().rounded(radius).overflow_hidden();
    if INLINE_MARKS.iter().any(|(n, _)| *n == harness) {
        return frame.child(img(format!("agent-icons/{harness}.svg")).size_full()).into_any_element();
    }
    if let Some((_, tint, _)) = AGENT_MARKS.iter().find(|(n, _, _)| *n == harness) {
        let path = format!("agent-icons/{harness}.svg");
        let mark = if *tint {
            svg().path(path).size_full().text_color(fg).into_any_element()
        } else {
            img(path).size_full().into_any_element()
        };
        return frame.child(mark).into_any_element();
    }
    frame
        .bg(tile)
        .flex()
        .items_center()
        .justify_center()
        .text_size(px(size * 0.4))
        .font_weight(gpui::FontWeight::BOLD)
        .text_color(fg)
        .child(monogram(harness))
        .into_any_element()
}

/// `MonogramMark`'s letters: the first letter of each dash-separated part, at most two.
pub fn monogram(id: &str) -> String {
    let letters: String = id.split('-').filter_map(|p| p.chars().next()).flat_map(char::to_uppercase).take(2).collect();
    if letters.is_empty() { id.chars().take(2).flat_map(char::to_uppercase).collect() } else { letters }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_embedded_svg_resolves() {
        let assets = AppAssets;
        for path in assets.list("").unwrap() {
            assert!(assets.load(&path).unwrap().is_some_and(|b| b.windows(4).any(|w| w == b"<svg")), "{path}");
        }
        assert!(assets.load("icons/nope.svg").unwrap().is_none());
    }

    #[test]
    fn monogram_matches_local_agent_icon() {
        assert_eq!(monogram("pi"), "P");
        assert_eq!(monogram("mistral-vibe"), "MV");
        assert_eq!(monogram("a-b-c"), "AB");
    }
}
