//! Per-thread one-liners the sidebar and the attention card read, ported from
//! `packages/unified-chat-ui/src/bot-sidebar-model.ts` (`plainTextPreview`,
//! `latestMessagePreview`), `team-message.ts` (`teamMessageBatchCount`,
//! `quietReplyIndex`) and `attention-summary.ts` (`cleanAttentionSessionTitle`,
//! `lastTurnAskedQuestionInText`, `lastTurnHasPendingQuestionItem`).
//! Their tests live in `noop_ui` next to the models that use them.

use std::sync::LazyLock;

use regex::Regex;

use crate::protocol::{InputPart, Item, ItemBody, Thread};

const PREVIEW_MAX: usize = 200;

fn re(pattern: &str) -> Regex {
    Regex::new(pattern).expect("static regex")
}

static FENCE: LazyLock<Regex> = LazyLock::new(|| re(r"```[^\n]*\n?"));
static IMAGE: LazyLock<Regex> = LazyLock::new(|| re(r"!\[([^\]]*)\]\([^)]*\)"));
static LINK: LazyLock<Regex> = LazyLock::new(|| re(r"\[([^\]]*)\]\([^)]*\)"));
static BLOCK_PREFIX: LazyLock<Regex> = LazyLock::new(|| re(r"(?m)^\s{0,3}(#{1,6}\s+|>\s?|[-*+]\s+|\d+\.\s+)"));
static MARKS: LazyLock<Regex> = LazyLock::new(|| re(r"(\*\*|__|~~|`)"));
static SPACES: LazyLock<Regex> = LazyLock::new(|| re(r"\s+"));
static BANNER_LINE: LazyLock<Regex> = LazyLock::new(|| re(r"^──── Noop team messages · (\d+) for (.+) ────$"));

/// `plainTextPreview`: Markdown to one plain line, at most 200 characters.
pub fn plain_text_preview(markdown: &str) -> String {
    let s = FENCE.replace_all(markdown, " ");
    let s = IMAGE.replace_all(&s, "$1");
    let s = LINK.replace_all(&s, "$1");
    let s = BLOCK_PREFIX.replace_all(&s, "");
    let s = MARKS.replace_all(&s, "");
    let s = strip_emphasis(&s);
    let s = SPACES.replace_all(&s, " ");
    s.trim().chars().take(PREVIEW_MAX).collect()
}

/// The TS `/(^|\s)[*_](\S[^*_]*\S|\S)[*_](?=\s|$|[.,!?;:])/g` → `$1$2`, by hand: the Rust
/// regex crate has no lookahead.
fn strip_emphasis(s: &str) -> String {
    let c: Vec<char> = s.chars().collect();
    let mark = |i: usize| c.get(i).is_some_and(|&ch| ch == '*' || ch == '_');
    let non_space = |i: usize| c.get(i).is_some_and(|ch| !ch.is_whitespace());
    let after_ok = |i: usize| c.get(i).is_none_or(|&ch| ch.is_whitespace() || ".,!?;:".contains(ch));
    let mut out = String::with_capacity(s.len());
    let mut i = 0;
    while i < c.len() {
        let starts = mark(i) && (i == 0 || c[i - 1].is_whitespace());
        let content_end = starts.then(|| {
            let j = i + 1;
            if !non_space(j) {
                return None;
            }
            // `\S[^*_]*\S` (greedy, backtracking), then `\S`.
            let mut run = 0;
            while c.get(j + 1 + run).is_some_and(|&ch| ch != '*' && ch != '_') {
                run += 1;
            }
            for len in (0..=run).rev() {
                let p = j + 1 + len;
                if non_space(p) && mark(p + 1) && after_ok(p + 2) {
                    return Some(p);
                }
            }
            (mark(j + 1) && after_ok(j + 2)).then_some(j)
        });
        match content_end.flatten() {
            Some(end) => {
                out.extend(&c[i + 1..=end]);
                i = end + 2;
            }
            None => {
                out.push(c[i]);
                i += 1;
            }
        }
    }
    out
}

/// `teamMessageBatchCount`: the message count of a team-message batch, or None.
pub fn team_message_batch_count(text: &str) -> Option<u32> {
    let first = text.trim_start().split('\n').next().unwrap_or("");
    BANNER_LINE.captures(first).and_then(|m| m[1].parse().ok())
}

/// `teamMessageBanner`.
pub fn team_message_banner(count: u32, you: &str) -> String {
    format!("──── Noop team messages · {count} for {you} ────")
}

fn user_message_text(item: &Item, separator: &str) -> String {
    let ItemBody::UserMessage(message) = &item.body else { return String::new() };
    message
        .content
        .iter()
        .filter_map(|p| match p {
            InputPart::Text { text } => Some(text.as_str()),
            _ => None,
        })
        .collect::<Vec<_>>()
        .join(separator)
}

/// `quietReplyIndex`: a turn's final `NO_REPLY` after team-message batches only.
pub fn quiet_reply_index(items: &[Item]) -> Option<usize> {
    let last = items.iter().rposition(|i| matches!(i.body, ItemBody::AgentMessage(_)))?;
    if items[last].agent_text()?.trim() != "NO_REPLY" {
        return None;
    }
    let mut inputs = items.iter().filter(|i| matches!(i.body, ItemBody::UserMessage(_))).peekable();
    let any = inputs.peek().is_some();
    (any && inputs.all(|i| team_message_batch_count(&user_message_text(i, "")).is_some())).then_some(last)
}

fn preview_text(item: &Item) -> String {
    match &item.body {
        ItemBody::AgentMessage(message) => message.text.clone(),
        ItemBody::UserMessage(_) => {
            let text = user_message_text(item, " ");
            if text.trim_start().starts_with("<noop-session-instructions>") || team_message_batch_count(&text).is_some() {
                String::new()
            } else {
                text
            }
        }
        _ => String::new(),
    }
}

/// `latestMessagePreview`: the latest thing a person or the agent said, as one plain line.
pub fn latest_message_preview(thread: &Thread) -> String {
    let turns = thread.turns.as_ref().map(|p| p.data.as_slice()).unwrap_or_default();
    for turn in turns.iter().rev() {
        let quiet = quiet_reply_index(&turn.items);
        for (i, item) in turn.items.iter().enumerate().rev() {
            if Some(i) == quiet {
                continue;
            }
            let text = preview_text(item);
            if !text.trim().is_empty() {
                return plain_text_preview(&text);
            }
        }
    }
    String::new()
}

static LABELED: LazyLock<Regex> = LazyLock::new(|| re(r"(?i)(?:Objective|Task(?:\s+Title)?|Spec|Subject|Goal):\s*(.+)$"));

fn truncate_title(text: &str) -> String {
    const MAX: usize = 48;
    let collapsed = SPACES.replace_all(text, " ").trim().to_string();
    if collapsed.chars().count() <= MAX {
        return collapsed;
    }
    let head: String = collapsed.chars().take(MAX - 1).collect();
    format!("{}…", head.trim_end())
}

fn meaningful_line(raw: &str) -> Option<String> {
    let lines: Vec<&str> = raw.lines().map(str::trim).filter(|l| !l.is_empty()).collect();
    for line in &lines {
        if let Some(m) = LABELED.captures(line) {
            let value = m[1].trim();
            if !value.is_empty() {
                return Some(truncate_title(value));
            }
        }
    }
    const SKIP: [&str; 7] = [
        "[Noop Multi-Agent Dispatch]",
        "[Decision Gate",
        "Run ID:",
        "Task ID:",
        "Dispatch ID:",
        "Worker Role:",
        "Context handed off from previous agent session",
    ];
    lines.iter().find(|l| !SKIP.iter().any(|p| l.starts_with(p))).map(|l| truncate_title(l))
}

/// `cleanAttentionSessionTitle`.
pub fn attention_title(thread: &Thread) -> String {
    if let Some(title) = thread.title.as_deref().map(str::trim).filter(|t| !t.is_empty()) {
        return truncate_title(title);
    }
    if let Some(line) = (!thread.preview.is_empty()).then(|| meaningful_line(&thread.preview)).flatten() {
        return line;
    }
    let first = thread.turns.as_ref().and_then(|p| p.data.first());
    if let Some(item) = first.and_then(|t| t.items.iter().find(|i| matches!(i.body, ItemBody::UserMessage(_)))) {
        let text = user_message_text(item, "\n");
        if let Some(line) = meaningful_line(text.trim()) {
            return line;
        }
    }
    "New thread".into()
}

/// `lastTurnAskedQuestionInText`: the completed last turn's last agent message ends with a question mark.
pub fn asked_question_in_text(thread: &Thread) -> bool {
    let Some(turn) = thread.turns.as_ref().and_then(|p| p.data.last()) else { return false };
    if turn.status != "completed" {
        return false;
    }
    for item in turn.items.iter().rev() {
        if let Some(text) = item.agent_text() {
            let trimmed = text.trim();
            if trimmed.is_empty() {
                continue;
            }
            let stripped = trimmed.trim_end_matches(['*', '_', '`', ')', ']', '"', '\'', '”', '’']).trim_end();
            return stripped.ends_with('?') || stripped.ends_with('？');
        }
    }
    false
}

static QUESTION_TOOL: LazyLock<Regex> = LazyLock::new(|| re(r"(?i)ask.*question|request_user_input|user_input"));

/// `lastTurnHasPendingQuestionItem`.
pub fn pending_question_item(thread: &Thread) -> bool {
    let Some(turn) = thread.turns.as_ref().and_then(|p| p.data.last()) else { return false };
    turn.items.iter().any(|item| {
        item.status == "inProgress" && matches!(&item.body, ItemBody::ToolCall(call) if QUESTION_TOOL.is_match(&call.tool.name))
    })
}

/// A turn still accepted, queued or in progress (`isThreadActiveOrBlocked`).
pub fn has_open_turn(thread: &Thread) -> bool {
    let turns = thread.turns.as_ref().map(|p| p.data.as_slice()).unwrap_or_default();
    turns.iter().any(|t| matches!(t.status.as_str(), "accepted" | "queued" | "inProgress"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn plain_text_preview_strips_markdown_like_ts() {
        assert_eq!(plain_text_preview("**Done**: shipped"), "Done: shipped");
        assert_eq!(plain_text_preview("# Title\n- item with [link](http://x)"), "Title item with link");
        assert_eq!(plain_text_preview("an *emphasis* here, and _this_."), "an emphasis here, and this.");
        assert_eq!(plain_text_preview("snake_case_name stays"), "snake_case_name stays");
    }
}
