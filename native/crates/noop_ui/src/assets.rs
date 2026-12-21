//! Embedded SVGs, the same bytes on desktop and in the browser (no network):
//! - `icons/<name>.svg`: the Lucide icons the TS UI uses (`lucide-react`), plus the ones
//!   gpui-component draws itself (checkmarks, chevrons, close). ISC, `assets/icons/LICENSE-LUCIDE.txt`.
//! - `agent-icons/<harness>.svg`: harness brand marks. The long-tail marks are the files in
//!   `packages/unified-chat-ui/src/assets/agent-icons/`; Codex, Claude and Cursor are drawn
//!   inline in the TS `LocalAgentIcon.tsx` and were copied out of it into `assets/agent-icons/`.
//! - `avatar-marks/<harness>.svg`: the still bot avatar logos (`BotAvatar`, white on the palette
//!   tile), written from the TS avatar drivers by `native/scripts/gen-avatar-marks.mts`.

use crate::theme::zpx;
use std::borrow::Cow;

use gpui::{
    Animation, AnimationExt as _, AnyElement, AssetSource, ElementId, IntoElement, ParentElement as _, SharedString, Styled, Transformation,
    div, img, percentage, svg,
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
    "chevrons-down", "log-out", "hand", "file-pen-line", "shield-alert", "list-end", "save",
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

macro_rules! avatar_marks {
    ($($id:literal),* $(,)?) => {
        &[$(($id, include_bytes!(concat!("../assets/avatar-marks/", $id, ".svg")) as &[u8])),*]
    };
}

/// Harnesses with a `BotAvatar` logo driver (`hasAvatarDriver`).
const AVATAR_MARKS: &[(&str, &[u8])] = avatar_marks!["aider", "amp", "ante", "antigravity", "aug", "autohand", "claude", "cline", "codebuddy", "codebuff", "codex", "command-code", "continue", "copilot", "crush", "cursor", "devin", "droid", "dsh", "freebuff", "gemini", "goose", "grok", "hermes", "jcode", "kilo", "kimi", "kiro", "mimo-code", "mistral-vibe", "muse", "omp", "openclaude", "opencode", "pi", "prime-agent", "qoder", "qoder-cn", "qwen-code", "rovo", "trae", "zcode"];

/// `LocalAgentIcon`'s other inline marks, written by `native/scripts/gen-agent-icons.mts`: (harness
/// id, tint, bytes), as `AGENT_MARKS`.
const GENERATED_MARKS: &[(&str, bool, &[u8])] = &[
    ("opencode", false, include_bytes!("../assets/agent-icons/opencode.svg")),
    ("pi", true, include_bytes!("../assets/agent-icons/pi.svg")),
    ("omp", false, include_bytes!("../assets/agent-icons/omp.svg")),
    ("hermes", true, include_bytes!("../assets/agent-icons/hermes.svg")),
    ("gemini", false, include_bytes!("../assets/agent-icons/gemini.svg")),
    ("droid", false, include_bytes!("../assets/agent-icons/droid.svg")),
    ("kilo", false, include_bytes!("../assets/agent-icons/kilo.svg")),
    ("aider", true, include_bytes!("../assets/agent-icons/aider.svg")),
    ("copilot", true, include_bytes!("../assets/agent-icons/copilot.svg")),
    ("grok", true, include_bytes!("../assets/agent-icons/grok.svg")),
    ("goose", true, include_bytes!("../assets/agent-icons/goose.svg")),
    ("amp", false, include_bytes!("../assets/agent-icons/amp.svg")),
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
            let package = AGENT_MARKS.iter().chain(GENERATED_MARKS).find(|(n, _, _)| *n == id).map(|(_, _, b)| *b);
            return Ok(inline.or(package).map(Cow::Borrowed));
        }
        if let Some(id) = path.strip_prefix("avatar-marks/").and_then(|p| p.strip_suffix(".svg")) {
            return Ok(AVATAR_MARKS.iter().find(|(n, _)| *n == id).map(|(_, b)| Cow::Borrowed(*b)));
        }
        Ok(None)
    }

    fn list(&self, path: &str) -> gpui::Result<Vec<SharedString>> {
        let icons = ICONS.iter().map(|(n, _)| format!("icons/{n}.svg"));
        let marks = INLINE_MARKS.iter().map(|(n, _)| *n).chain(AGENT_MARKS.iter().chain(GENERATED_MARKS).map(|(n, _, _)| *n));
        let avatars = AVATAR_MARKS.iter().map(|(n, _)| format!("avatar-marks/{n}.svg"));
        Ok(icons
            .chain(marks.map(|n| format!("agent-icons/{n}.svg")))
            .chain(avatars)
            .filter(|p| p.starts_with(path))
            .map(Into::into)
            .collect())
    }
}

/// A Lucide icon by its file name (`icons/<name>.svg`), sized 14px like the TS `size-3.5`.
pub fn icon(name: &str) -> Icon {
    Icon::default().path(format!("icons/{name}.svg")).size(zpx(14.))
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
    let radius = if size <= 20. { zpx(4.) } else { zpx(8.) };
    let frame = div().size(zpx(size)).flex_none().rounded(radius).overflow_hidden();
    if INLINE_MARKS.iter().any(|(n, _)| *n == harness) {
        return frame.child(img(format!("agent-icons/{harness}.svg")).size_full()).into_any_element();
    }
    if let Some((_, tint, _)) = AGENT_MARKS.iter().chain(GENERATED_MARKS).find(|(n, _, _)| *n == harness) {
        let path = format!("agent-icons/{harness}.svg");
        // `--icon-opencode-bg` tile with padding (light theme value, as the generated mark).
        let frame = if harness == "opencode" { frame.bg(gpui::rgb(0xf3efec)).p(zpx(if size <= 20. { 2. } else { 4. })) } else { frame };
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
        .text_size(zpx(size * 0.4))
        .font_weight(gpui::FontWeight::BOLD)
        .text_color(fg)
        .child(monogram(harness))
        .into_any_element()
}

/// `BotAvatar` (still): the harness logo in white on a rounded tile in the bot's palette ink
/// (`avatarMarkup`: a 92/100 tile with radius 30/100). A harness without a logo driver shows
/// `LocalAgentIcon`. `palette` is the resolved palette id (`resolveBotAvatar`).
pub fn bot_avatar(harness: &str, palette: &str, size: f32, fg: gpui::Hsla, tile: gpui::Hsla) -> AnyElement {
    if !AVATAR_MARKS.iter().any(|(n, _)| *n == harness) {
        return harness_mark(harness, size, fg, tile);
    }
    let ink = crate::theme::hex(u32::from_str_radix(crate::bots_model::palette_stops(palette)[1].trim_start_matches('#'), 16).unwrap_or(0));
    let inset = size * 0.04;
    div()
        .size(zpx(size))
        .flex_none()
        .relative()
        .child(div().absolute().top(zpx(inset)).left(zpx(inset)).size(zpx(size - 2. * inset)).rounded(zpx(size * 0.3)).bg(ink))
        .child(svg().path(format!("avatar-marks/{harness}.svg")).absolute().top_0().left_0().size(zpx(size)).text_color(gpui::white()))
        .into_any_element()
}

/// `BotAvatar` for a bot record: its palette and its harness.
pub fn bot_record_avatar(bot: &noop_client::protocol::Bot, size: f32, fg: gpui::Hsla, tile: gpui::Hsla) -> AnyElement {
    bot_avatar(bot.harness.as_deref().unwrap_or(""), &crate::bots_model::resolve_bot_palette(bot), size, fg, tile)
}

/// `PartyAvatar`: the party's bot when it is known, else its bot id's palette and its agent.
pub fn party_avatar(bot: Option<&noop_client::protocol::Bot>, bot_id: &str, agent_id: &str, size: f32, fg: gpui::Hsla, tile: gpui::Hsla) -> AnyElement {
    match bot {
        Some(bot) if bot.harness.is_some() => bot_record_avatar(bot, size, fg, tile),
        Some(bot) => bot_avatar(agent_id, &crate::bots_model::resolve_bot_palette(bot), size, fg, tile),
        None => bot_avatar(agent_id, crate::bots_model::palette_for_bot_id(bot_id), size, fg, tile),
    }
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
