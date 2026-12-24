//! Embedded SVGs, the same bytes on desktop and in the browser (no network):
//! - `icons/<name>.svg`: the Lucide icons the TS UI uses (`lucide-react`), plus the ones
//!   gpui-component draws itself (checkmarks, chevrons, close). ISC, `assets/icons/LICENSE-LUCIDE.txt`.
//! - `agent-icons/<harness>.svg`: harness brand marks. The long-tail marks are the files in
//!   `packages/noop-ui/src/assets/agent-icons/`; Codex, Claude and Cursor are drawn
//!   inline in the TS `LocalAgentIcon.tsx` and were copied out of it into `assets/agent-icons/`.
//! - `avatar-marks/<harness>.svg`: the still bot avatar logos (`BotAvatar`, white on the palette
//!   tile), written from the TS avatar drivers by `apps/native/scripts/gen-avatar-marks.mts`.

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
    "chevrons-down", "log-out", "hand", "file-pen-line", "shield-alert", "list-end", "save", "clipboard", "send",
    // `square-fill`: Lucide `square` with `fill-current`, as TS draws the stop-dictation icon.
    "mic", "square-fill",
    "square-terminal", "file-plus-2", "file-minus-2", "file-pen", "list-checks", "message-square-more", "wrench",
    "triangle-alert", "download",
    // `skill`: the composer's `SkillIcon` (UnifiedChatComposer.tsx), not a Lucide icon.
    "pencil-ruler", "target", "circle-alert", "shield-question", "trash-2", "skill",
    // `bookmark-fill`: Lucide `bookmark` with `fill-current`, a bookmarked turn.
    "bookmark", "bookmark-fill",
    // `link-mark`: the arrow of Link's mark (`LinkMark` in vault/model.tsx), drawn on its green tile.
    "arrow-up-right", "link-mark",
];

macro_rules! package_marks {
    ($($id:literal => $tint:literal),* $(,)?) => {
        &[$(($id, $tint, include_bytes!(concat!(
            "../../src/assets/agent-icons/", $id, ".svg"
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

/// `LocalAgentIcon`'s other inline marks, written by `apps/native/scripts/gen-agent-icons.mts`: (harness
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

/// The avatar picker's Custom swatch (a full-colour rainbow, already rounded).
pub const CUSTOM_COLOR_SWATCH: &str = "custom-color-swatch.svg";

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
        if path == CUSTOM_COLOR_SWATCH {
            return Ok(Some(Cow::Borrowed(include_bytes!("../assets/custom-color-swatch.svg"))));
        }
        if let Some(stroke) = path.strip_prefix("avatar-ring/").and_then(|p| p.strip_suffix(".svg")).and_then(|w| w.parse::<f32>().ok()) {
            return Ok(Some(Cow::Owned(avatar_ring_svg(stroke).into_bytes())));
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
    bot_avatar_motion(harness, palette, size, fg, tile, &AvatarMotion::default(), true)
}

/// How an avatar moves (`BotAvatar` `running` / `ring` and its host row's hover reaction).
/// `hover` counts the pointer entries of the avatar's host (`data-av-host`); each new count plays
/// the reaction once.
#[derive(Clone, Default)]
pub struct AvatarMotion {
    pub key: SharedString,
    pub running: bool,
    pub ring: bool,
    pub hover: u32,
}

/// The ring's stand-in: GPUI draws no conic gradient, so a 160° arc in the palette's first stop
/// (fading in over its first half, as `transparent 55% → hi 80%`) turns once every 1.6 s.
fn avatar_ring_svg(stroke: f32) -> String {
    let r = 50. - stroke / 2.;
    let at = |deg: f32| {
        let a = deg.to_radians();
        (50. + r * a.sin(), 50. - r * a.cos())
    };
    let mut out = String::from(r#"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" fill="none" stroke="currentColor">"#);
    for (from, to, opacity) in [(200., 240., 0.2), (240., 280., 0.55), (280., 360., 1.)] {
        let ((x1, y1), (x2, y2)) = (at(from), at(to));
        out.push_str(&format!(r#"<path d="M{x1:.2} {y1:.2}A{r:.2} {r:.2} 0 0 1 {x2:.2} {y2:.2}" stroke-width="{stroke:.2}" stroke-opacity="{opacity}"/>"#));
    }
    out.push_str("</svg>");
    out
}

/// A damped spring's progress at `u` of its settle time (`runtime.ts` `spring`).
fn spring(stiffness: f32, damping: f32, u: f32) -> f32 {
    let w0 = stiffness.sqrt();
    let z = damping / (2. * w0);
    let wd = w0 * (1. - z * z).sqrt();
    let t = u.clamp(0., 1.) * (3f32).min(-(0.002f32).ln() / (z * w0));
    1. - (-z * w0 * t).exp() * ((wd * t).cos() + (z * w0 / wd) * (wd * t).sin())
}

/// The hover reaction's mark scale at `d` of its 1 s: out to 1.09 by 22% (`EOUT`), then back to 1
/// on the `SPR` spring (the Codex driver's `cx-puff`).
fn hover_scale(d: f32) -> f32 {
    if d < 0.22 {
        1. + 0.09 * cubic_bezier(0.2, 0.7, 0.25, 1., d / 0.22)
    } else {
        1.09 - 0.09 * spring(170., 13., (d - 0.22) / 0.78)
    }
}

/// The running loop's mark scale at `d` of its 1.1 s: 1 → 1.07 → 1 (`EIO`), as the Codex
/// driver's lobes breathe.
fn running_scale(d: f32) -> f32 {
    let half = if d < 0.5 { d * 2. } else { 2. - d * 2. };
    1. + 0.07 * cubic_bezier(0.45, 0., 0.25, 1., half)
}

/// `BotAvatar` with motion: the hover reaction while idle, a running loop and the ring while
/// running. Reduced motion keeps the mark still and the ring static, as the TS stylesheet does.
pub fn bot_avatar_motion(harness: &str, palette: &str, size: f32, fg: gpui::Hsla, tile: gpui::Hsla, motion: &AvatarMotion, reduce: bool) -> AnyElement {
    if !AVATAR_MARKS.iter().any(|(n, _)| *n == harness) {
        return harness_mark(harness, size, fg, tile);
    }
    let stops = crate::bots_model::palette_stops(palette);
    let color = |s: &str| crate::theme::hex(u32::from_str_radix(s.trim_start_matches('#'), 16).unwrap_or(0));
    let (hi, ink) = (color(&stops[0]), color(&stops[1]));
    let inset = size * 0.04;
    let mark_color = crate::theme::hex(crate::bots_model::avatar_mark_color(palette));
    let mark = svg().path(format!("avatar-marks/{harness}.svg")).absolute().top_0().left_0().size(zpx(size)).text_color(mark_color);
    let mark = if reduce || motion.key.is_empty() {
        mark.into_any_element()
    } else if motion.running {
        mark.with_animation(ElementId::Name(format!("{}-run", motion.key).into()), Animation::new(std::time::Duration::from_millis(1100)).repeat(), |m, d| {
            let k = running_scale(d);
            m.with_transformation(Transformation::scale(gpui::size(k, k)))
        })
        .into_any_element()
    } else if motion.hover > 0 {
        mark.with_animation(ElementId::Name(format!("{}-hover-{}", motion.key, motion.hover).into()), Animation::new(std::time::Duration::from_millis(1000)), |m, d| {
            let k = hover_scale(d);
            m.with_transformation(Transformation::scale(gpui::size(k, k)))
        })
        .into_any_element()
    } else {
        mark.into_any_element()
    };
    // `.av-ring`: `inset: calc(var(--s) * 0.04 - 4px)`, 2px wide.
    let ring = motion.ring.then(|| {
        let side = size * 0.92 + 8.;
        let ring = svg().path(format!("avatar-ring/{:.2}.svg", 200. / side)).size_full().text_color(hi);
        let ring = if reduce {
            ring.into_any_element()
        } else {
            ring.with_animation(ElementId::Name(format!("{}-ring", motion.key).into()), Animation::new(std::time::Duration::from_millis(1600)).repeat(), |r, d| {
                r.with_transformation(Transformation::rotate(percentage(d)))
            })
            .into_any_element()
        };
        div().absolute().top(zpx(inset - 4.)).left(zpx(inset - 4.)).size(zpx(side)).child(ring)
    });
    div()
        .size(zpx(size))
        .flex_none()
        .relative()
        .child(div().absolute().top(zpx(inset)).left(zpx(inset)).size(zpx(size - 2. * inset)).rounded(zpx(size * 0.3)).bg(ink))
        .child(mark)
        .children(ring)
        .into_any_element()
}

/// `bot_avatar_motion` for a bot record.
pub fn bot_record_avatar_motion(bot: &noop_client::protocol::Bot, size: f32, fg: gpui::Hsla, tile: gpui::Hsla, motion: &AvatarMotion, reduce: bool) -> AnyElement {
    bot_avatar_motion(bot.harness.as_deref().unwrap_or(""), &crate::bots_model::resolve_bot_palette(bot), size, fg, tile, motion, reduce)
}

/// `BotAvatar` for a bot record: its palette and its harness.
pub fn bot_record_avatar(bot: &noop_client::protocol::Bot, size: f32, fg: gpui::Hsla, tile: gpui::Hsla) -> AnyElement {
    bot_avatar(bot.harness.as_deref().unwrap_or(""), &crate::bots_model::resolve_bot_palette(bot), size, fg, tile)
}

/// `PartyAvatar`: the party's bot when it is known, else its bot id's palette and its agent.
pub fn party_avatar(bot: Option<&noop_client::protocol::Bot>, bot_id: &str, agent_id: &str, size: f32, fg: gpui::Hsla, tile: gpui::Hsla) -> AnyElement {
    party_avatar_motion(bot, bot_id, agent_id, size, fg, tile, &AvatarMotion::default(), true)
}

/// `party_avatar` with motion (`PartyAvatar running`).
pub fn party_avatar_motion(bot: Option<&noop_client::protocol::Bot>, bot_id: &str, agent_id: &str, size: f32, fg: gpui::Hsla, tile: gpui::Hsla, motion: &AvatarMotion, reduce: bool) -> AnyElement {
    match bot {
        Some(bot) if bot.harness.is_some() => bot_record_avatar_motion(bot, size, fg, tile, motion, reduce),
        Some(bot) => bot_avatar_motion(agent_id, &crate::bots_model::resolve_bot_palette(bot), size, fg, tile, motion, reduce),
        None => bot_avatar_motion(agent_id, crate::bots_model::palette_for_bot_id(bot_id), size, fg, tile, motion, reduce),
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

/// `cubic-bezier(x1, y1, x2, y2)` at `t` (CSS timing functions).
pub fn cubic_bezier(x1: f32, y1: f32, x2: f32, y2: f32, t: f32) -> f32 {
    let at = |a: f32, b: f32, s: f32| 3. * a * s * (1. - s).powi(2) + 3. * b * s * s * (1. - s) + s.powi(3);
    let (mut lo, mut hi, mut s) = (0f32, 1f32, t);
    for _ in 0..24 {
        if at(x1, x2, s) < t { lo = s } else { hi = s }
        s = (lo + hi) / 2.;
    }
    at(y1, y2, s)
}
