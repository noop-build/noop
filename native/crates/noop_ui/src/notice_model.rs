//! Runtime notice routing, ported from `packages/unified-chat-ui/src/notice-model.ts`.
//! `warning.raised` notices are either an inline provider-retry banner, a dismissible
//! toast, or a developer diagnostic that is never shown.

use noop_client::protocol::Warning;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum NoticeChannel {
    Retry,
    Toast,
    Diagnostic,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct NoticeSegment {
    pub text: String,
    pub code: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct NoticeDetail {
    pub scope: Option<String>,
    pub path: Option<String>,
    pub display_path: Option<String>,
    pub segments: Vec<NoticeSegment>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ToastNotice {
    /// Stable content key; identical messages share it regardless of code.
    pub key: String,
    pub code: String,
    pub severity: String,
    pub title: String,
    pub summary: Vec<NoticeSegment>,
    pub details: Vec<NoticeDetail>,
    pub message: String,
}

const DIAGNOSTIC_CODES: [&str; 8] = [
    "item_delta_without_snapshot",
    "missing_item_identity",
    "runtime_event_not_projected",
    "unbound_server_request_resolution",
    "unsupported_optional_notification",
    "unsupported_required_item",
    "unsupported_server_request",
    "driver_event_stream_failed",
];

const CODEX_NOTICE_CODES: [&str; 6] = [
    "config_warning",
    "deprecation_notice",
    "guardian_warning",
    "provider_warning",
    "mcp_server_startup_failed",
    "mcp_server_auth_required",
];

/// `/(^|_)(tool|command)(_execution)?_failed$/`.
fn is_failed_tool_code(code: &str) -> bool {
    let Some(rest) = code.strip_suffix("_failed") else { return false };
    let rest = rest.strip_suffix("_execution").unwrap_or(rest);
    ["tool", "command"].iter().any(|word| {
        rest.strip_suffix(word).is_some_and(|before| before.is_empty() || before.ends_with('_'))
    })
}

pub fn classify_notice(warning: &Warning) -> NoticeChannel {
    let code = warning.code.as_str();
    if DIAGNOSTIC_CODES.contains(&code)
        || code.starts_with("runtime.")
        || code.contains("_unmapped_")
        || code.starts_with("compatibility")
    {
        return NoticeChannel::Diagnostic;
    }
    // Failed tools/commands already render as failed items in the transcript.
    if is_failed_tool_code(code) {
        return NoticeChannel::Diagnostic;
    }
    if code == "model_verification" {
        return if warning.severity == "error" { NoticeChannel::Toast } else { NoticeChannel::Diagnostic };
    }
    if code.contains("retry") {
        return NoticeChannel::Retry;
    }
    if code.starts_with("hook") || code == "session_start_failed" {
        return NoticeChannel::Toast;
    }
    if warning.severity == "error" {
        // A recoverable provider error means the CLI is retrying; a non-recoverable one fails the turn.
        return if warning.recoverable { NoticeChannel::Retry } else { NoticeChannel::Diagnostic };
    }
    NoticeChannel::Toast
}

pub fn normalize_notice_message(message: &str) -> String {
    message.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// FNV-1a (32-bit) over UTF-16 code units, as `charCodeAt` reads them.
fn fnv1a(input: &str) -> String {
    let mut hash: u32 = 0x811c9dc5;
    for unit in input.encode_utf16() {
        hash ^= u32::from(unit);
        hash = hash.wrapping_mul(0x01000193);
    }
    format!("{hash:08x}")
}

pub fn notice_key(message: &str) -> String {
    format!("notice:{}", fnv1a(&normalize_notice_message(message)))
}

pub fn split_inline_code(text: &str) -> Vec<NoticeSegment> {
    let mut segments = Vec::new();
    let mut rest = text;
    let mut plain = String::new();
    while let Some(start) = rest.find('`') {
        let after = &rest[start + 1..];
        match after.find('`') {
            Some(end) if end > 0 => {
                plain.push_str(&rest[..start]);
                if !plain.is_empty() {
                    segments.push(NoticeSegment { text: std::mem::take(&mut plain), code: false });
                }
                segments.push(NoticeSegment { text: after[..end].to_string(), code: true });
                rest = &after[end + 1..];
            }
            _ => {
                // An unmatched or empty pair stays plain text.
                plain.push_str(&rest[..start + 1]);
                rest = after;
            }
        }
    }
    plain.push_str(rest);
    if !plain.is_empty() {
        segments.push(NoticeSegment { text: plain, code: false });
    }
    segments
}

pub fn collapse_home_dir(path: &str) -> String {
    for root in ["/Users/", "/home/"] {
        if let Some(rest) = path.strip_prefix(root) {
            let user_end = rest.find('/').unwrap_or(rest.len());
            if user_end > 0 {
                return format!("~{}", &rest[user_end..]);
            }
        }
    }
    let bytes = path.as_bytes();
    if bytes.len() > 9 && bytes[0].is_ascii_alphabetic() && path[1..].starts_with(":\\Users\\") {
        let rest = &path[9..];
        let user_end = rest.find('\\').unwrap_or(rest.len());
        if user_end > 0 {
            return format!("~{}", &rest[user_end..]);
        }
    }
    path.to_string()
}

const PROVIDER_PREFIXES: [&str; 8] = ["Codex", "Claude Code", "Claude", "OpenCode", "Hermes", "Copilot", "Grok", "Pi"];

fn provider_label(code: &str, message: &str) -> &'static str {
    // Notices Noop itself raises (e.g. a Settings change), even when they name an agent.
    if code.starts_with("noop_") {
        return "Noop";
    }
    let trimmed = message.trim();
    for prefix in PROVIDER_PREFIXES {
        if let Some(after) = trimmed.strip_prefix(prefix) {
            // `\b`: the prefix must not run on into another word character.
            if !after.chars().next().is_some_and(|c| c.is_alphanumeric() || c == '_') {
                return prefix;
            }
        }
    }
    if CODEX_NOTICE_CODES.contains(&code) {
        return "Codex";
    }
    for (prefix, label) in [("claude_", "Claude"), ("opencode_", "OpenCode"), ("hermes_", "Hermes"), ("pi_", "Pi")] {
        if code.starts_with(prefix) {
            return label;
        }
    }
    "Agent"
}

fn notice_kind(warning: &Warning) -> &'static str {
    let code = warning.code.as_str();
    let lower = warning.message.to_lowercase();
    // Before the message checks: an MCP failure's cause can mention config.toml.
    if code.contains("mcp_server") {
        return "connector issue";
    }
    if code == "config_warning" || lower.contains("configuration setting") || lower.contains("config.toml") {
        return "config warning";
    }
    if code == "deprecation_notice" || lower.contains("deprecat") {
        return "deprecation notice";
    }
    if code == "guardian_warning" {
        return "safety warning";
    }
    if code.starts_with("hook") {
        return "hook failed";
    }
    match warning.severity.as_str() {
        "error" => "error",
        "info" => "notice",
        _ => "warning",
    }
}

/// Codex: `user (/Users/me/.codex/config.toml): \`features.x\` is ignored.`
fn parse_layered(line: &str) -> Option<(String, String, String)> {
    let scope_end = line.find(|c: char| !(c.is_alphanumeric() || c == '_' || c == '-'))?;
    if scope_end == 0 {
        return None;
    }
    let rest = line[scope_end..].trim_start();
    if rest.len() == line.len() - scope_end {
        return None; // no whitespace after the scope
    }
    let rest = rest.strip_prefix('(')?;
    let close = rest.find(')')?;
    if close == 0 {
        return None;
    }
    let text = rest[close + 1..].strip_prefix(':')?.trim_start();
    Some((line[..scope_end].to_string(), rest[..close].to_string(), text.to_string()))
}

pub fn build_toast_notice(warning: &Warning) -> ToastNotice {
    let lines: Vec<&str> = warning.message.split('\n').map(str::trim).filter(|l| !l.is_empty()).collect();
    let first = lines.first().copied().unwrap_or(warning.message.trim());
    let details = lines
        .iter()
        .skip(1)
        .map(|line| match parse_layered(line) {
            Some((scope, path, text)) => NoticeDetail {
                display_path: Some(collapse_home_dir(&path)),
                scope: Some(scope),
                path: Some(path),
                segments: split_inline_code(&text),
            },
            None => NoticeDetail { scope: None, path: None, display_path: None, segments: split_inline_code(line) },
        })
        .collect();
    ToastNotice {
        key: notice_key(&warning.message),
        code: warning.code.clone(),
        severity: warning.severity.clone(),
        title: format!("{} {}", provider_label(&warning.code, &warning.message), notice_kind(warning)),
        summary: split_inline_code(first),
        details,
        message: warning.message.clone(),
    }
}

/// Only the `toast` channel, one per content key (the newest wins, at its latest position),
/// minus anything dismissed.
pub fn select_toast_notices(warnings: &[Warning], dismissed: &std::collections::HashSet<String>) -> Vec<ToastNotice> {
    let mut by_key: Vec<ToastNotice> = Vec::new();
    for warning in warnings {
        if classify_notice(warning) != NoticeChannel::Toast {
            continue;
        }
        let toast = build_toast_notice(warning);
        if dismissed.contains(&toast.key) {
            continue;
        }
        by_key.retain(|t| t.key != toast.key);
        by_key.push(toast);
    }
    by_key
}

/// Every toast auto-dismisses; more severe notices stay up a bit longer.
pub fn toast_auto_dismiss_ms(severity: &str) -> u64 {
    match severity {
        "error" => 10_000,
        "warning" => 8_000,
        _ => 5_000,
    }
}

pub const DISMISSED_NOTICES_STORAGE_KEY: &str = "noop.dismissedNotices.v1";
const MAX_DISMISSED: usize = 200;

/// `Pick<Storage, 'getItem' | 'setItem'>`.
pub trait KeyValueStorage {
    fn get_item(&self, key: &str) -> Option<String>;
    fn set_item(&self, key: &str, value: &str);
    fn remove_item(&self, key: &str);
}

pub fn read_dismissed_notices(storage: Option<&dyn KeyValueStorage>) -> Vec<String> {
    let Some(raw) = storage.and_then(|s| s.get_item(DISMISSED_NOTICES_STORAGE_KEY)) else { return Vec::new() };
    match serde_json::from_str::<serde_json::Value>(&raw) {
        Ok(serde_json::Value::Array(entries)) => {
            entries.into_iter().filter_map(|e| e.as_str().map(str::to_string)).collect()
        }
        _ => Vec::new(),
    }
}

pub fn persist_dismissed_notice(storage: Option<&dyn KeyValueStorage>, key: &str) -> Vec<String> {
    let mut next: Vec<String> = read_dismissed_notices(storage).into_iter().filter(|e| e != key).collect();
    next.push(key.to_string());
    let skip = next.len().saturating_sub(MAX_DISMISSED);
    let next: Vec<String> = next.into_iter().skip(skip).collect();
    if let Some(storage) = storage {
        storage.set_item(DISMISSED_NOTICES_STORAGE_KEY, &serde_json::to_string(&next).unwrap_or_default());
    }
    next
}

#[cfg(test)]
mod tests {
    //! Mirrors `packages/unified-chat-ui/src/notice-model.test.ts`.
    use std::{cell::RefCell, collections::HashMap, collections::HashSet};

    use super::*;

    const CONFIG_MESSAGE: &str = "Codex is ignoring 1 unrecognized configuration setting. Check for typos or deprecated settings.\n  user (/Users/example/.codex/config.toml): `features.child_agents_md` is ignored.";

    fn warning(code: &str, message: &str, severity: &str, recoverable: bool) -> Warning {
        Warning { code: code.into(), message: message.into(), severity: severity.into(), recoverable }
    }
    fn w(code: &str) -> Warning {
        warning(code, "Something happened.", "warning", true)
    }

    #[derive(Default)]
    struct Memory(RefCell<HashMap<String, String>>);
    impl KeyValueStorage for Memory {
        fn get_item(&self, key: &str) -> Option<String> {
            self.0.borrow().get(key).cloned()
        }
        fn set_item(&self, key: &str, value: &str) {
            self.0.borrow_mut().insert(key.into(), value.into());
        }
        fn remove_item(&self, key: &str) {
            self.0.borrow_mut().remove(key);
        }
    }

    #[test]
    fn config_and_deprecation_warnings_are_toasts_not_inline_retry_banners() {
        assert_eq!(classify_notice(&warning("config_warning", CONFIG_MESSAGE, "warning", true)), NoticeChannel::Toast);
        assert_eq!(classify_notice(&warning("provider_warning", CONFIG_MESSAGE, "warning", true)), NoticeChannel::Toast);
        assert_eq!(classify_notice(&w("deprecation_notice")), NoticeChannel::Toast);
        assert_eq!(classify_notice(&w("mcp_server_startup_failed")), NoticeChannel::Toast);
        assert_eq!(classify_notice(&warning("hook.completed", "x", "error", true)), NoticeChannel::Toast);
    }

    #[test]
    fn real_retries_stay_inline_diagnostics_stay_hidden() {
        assert_eq!(classify_notice(&w("provider_auto_retry")), NoticeChannel::Retry);
        assert_eq!(classify_notice(&warning("provider_error", "x", "error", true)), NoticeChannel::Retry);
        assert_eq!(classify_notice(&warning("item_delta_without_snapshot", "x", "error", true)), NoticeChannel::Diagnostic);
        assert_eq!(classify_notice(&w("runtime.terminal_conflict")), NoticeChannel::Diagnostic);
        assert_eq!(classify_notice(&w("claude_unmapped_message")), NoticeChannel::Diagnostic);
        assert_eq!(classify_notice(&warning("tool_execution_failed", "x", "error", true)), NoticeChannel::Diagnostic);
        assert_eq!(classify_notice(&warning("provider_error", "x", "error", false)), NoticeChannel::Diagnostic);
        assert_eq!(classify_notice(&warning("model_verification", "x", "info", true)), NoticeChannel::Diagnostic);
        assert_eq!(classify_notice(&warning("model_verification", "x", "error", false)), NoticeChannel::Toast);
    }

    #[test]
    fn codex_mcp_server_failures_are_titled_as_connector_issues() {
        let startup = build_toast_notice(&warning(
            "mcp_server_startup_failed",
            "Connector \"docs\" failed to start: Check ~/.codex/config.toml.",
            "error",
            true,
        ));
        assert_eq!(startup.title, "Codex connector issue");
        let auth = build_toast_notice(&warning(
            "mcp_server_auth_required",
            "Connector \"docs\" needs you to sign in again.",
            "warning",
            true,
        ));
        assert_eq!(auth.title, "Codex connector issue");
    }

    #[test]
    fn config_warning_is_parsed_into_title_summary_and_a_path_setting_detail() {
        let toast = build_toast_notice(&warning("config_warning", CONFIG_MESSAGE, "warning", true));
        assert_eq!(toast.title, "Codex config warning");
        assert_eq!(toast.severity, "warning");
        assert_eq!(
            toast.summary.iter().map(|s| s.text.as_str()).collect::<String>(),
            "Codex is ignoring 1 unrecognized configuration setting. Check for typos or deprecated settings."
        );
        assert_eq!(toast.details.len(), 1);
        let detail = &toast.details[0];
        assert_eq!(detail.scope.as_deref(), Some("user"));
        assert_eq!(detail.path.as_deref(), Some("/Users/example/.codex/config.toml"));
        assert_eq!(detail.display_path.as_deref(), Some("~/.codex/config.toml"));
        assert_eq!(
            detail.segments,
            vec![
                NoticeSegment { text: "features.child_agents_md".into(), code: true },
                NoticeSegment { text: " is ignored.".into(), code: false },
            ]
        );
    }

    #[test]
    fn identical_messages_dedupe_across_codes_and_whitespace_dismissed_keys_are_filtered() {
        let a = warning("config_warning", CONFIG_MESSAGE, "warning", true);
        let b = warning("provider_warning", &CONFIG_MESSAGE.replace("\n  ", "\n"), "warning", true);
        assert_eq!(notice_key(&a.message), notice_key(&b.message));
        let other = warning("deprecation_notice", "`foo` is deprecated.", "warning", true);
        let retry = warning("provider_auto_retry", "Retrying…", "warning", true);
        let visible = select_toast_notices(&[a.clone(), retry, other.clone(), b.clone()], &HashSet::new());
        assert_eq!(visible.iter().map(|t| t.code.as_str()).collect::<Vec<_>>(), ["deprecation_notice", "provider_warning"]);
        let after = select_toast_notices(&[a.clone(), other, b], &HashSet::from([notice_key(&a.message)]));
        assert_eq!(after.iter().map(|t| t.code.as_str()).collect::<Vec<_>>(), ["deprecation_notice"]);
    }

    #[test]
    fn dismissals_persist_by_content_key_survive_reload_and_are_capped() {
        let storage = Memory::default();
        let key = notice_key(CONFIG_MESSAGE);
        persist_dismissed_notice(Some(&storage), &key);
        persist_dismissed_notice(Some(&storage), &key);
        assert_eq!(read_dismissed_notices(Some(&storage)), vec![key.clone()]);
        let reloaded: HashSet<String> = read_dismissed_notices(Some(&storage)).into_iter().collect();
        assert!(select_toast_notices(&[warning("config_warning", CONFIG_MESSAGE, "warning", true)], &reloaded).is_empty());
        for i in 0..250 {
            persist_dismissed_notice(Some(&storage), &format!("notice:{i}"));
        }
        assert_eq!(read_dismissed_notices(Some(&storage)).len(), 200);
        let corrupt = Memory::default();
        corrupt.set_item(DISMISSED_NOTICES_STORAGE_KEY, "{not json");
        assert!(read_dismissed_notices(Some(&corrupt)).is_empty());
        assert!(read_dismissed_notices(None).is_empty());
    }

    #[test]
    fn toasts_auto_dismiss_by_severity() {
        assert_eq!(toast_auto_dismiss_ms("info"), 5000);
        assert_eq!(toast_auto_dismiss_ms("warning"), 8000);
        assert_eq!(toast_auto_dismiss_ms("error"), 10000);
    }
}
