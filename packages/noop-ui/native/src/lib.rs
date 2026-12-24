//! Noop UI (native): the GPUI counterpart of the TS `noop-ui` library. Reusable chat
//! components (transcript parts, Markdown and code, the composer's parts, dialogs, controls)
//! and the pure UI models they need, over Agent Protocol data types. The app (`noop_app`)
//! owns state, host calls and pages.

pub mod approval_model;
pub mod assets;
pub mod attention;
pub mod bots_model;
pub mod code_view;
pub mod color_picker;
pub mod composer_model;
pub mod composer_view;
pub mod controls;
pub mod dialog;
pub mod group_model;
pub mod links;
pub mod local_time;
pub mod locale_format;
pub mod memory_model;
pub mod notice_model;
pub mod scrollbar;
pub mod sidebar;
pub mod team_command;
pub mod theme;
pub mod transcript;
pub mod transcript_view;
pub mod turn_rail;
pub mod turn_rollup;

use std::rc::Rc;

use gpui::App;

/// TS `--font-mono`: no font is bundled, so on macOS it resolves to `ui-monospace`, SF Mono.
#[cfg(target_os = "macos")]
pub const MONO_FONT: &str = ".AppleSystemUIFontMonospaced";
/// Elsewhere (the browser has no system fonts here) the bundled Lilex stands in.
#[cfg(not(target_os = "macos"))]
pub const MONO_FONT: &str = "Lilex";

/// The UI font the app picked at start (see [`ui_font`]).
pub static UI_FONT: std::sync::OnceLock<&'static str> = std::sync::OnceLock::new();

/// TS `--font-sans` (`Inter, Geist, ui-sans-serif, system-ui, …`): Inter or Geist when
/// installed, else the system UI font. Bundled IBM Plex Sans off macOS.
pub fn ui_font() -> &'static str {
    UI_FONT.get().copied().unwrap_or(if cfg!(target_os = "macos") { ".SystemUIFont" } else { "IBM Plex Sans" })
}

/// Where copies go instead of the system clipboard (the snapshot binary sets it).
pub struct ClipboardSink(pub Rc<std::cell::RefCell<Vec<String>>>);
impl gpui::Global for ClipboardSink {}

/// Every copy in the UI (messages, code blocks, ids, commands).
pub fn write_clipboard(text: String, cx: &mut App) {
    if let Some(sink) = cx.try_global::<ClipboardSink>() {
        sink.0.borrow_mut().push(text);
        return;
    }
    cx.write_to_clipboard(gpui::ClipboardItem::new_string(text));
}
