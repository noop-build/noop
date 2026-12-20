//! The Canvas card text without a model: `packages/desktop/src/shared/thread-recap-model.ts`
//! (`filterThreadForRecap`, `buildDeterministicFilteredRecap`, `computeThreadRecapMilestone`,
//! `stripHarnessDispatchBoilerplate`, `sanitizeDialogueProse`) and `deriveThreadTitle` /
//! `deriveThreadSummary` from `canvas-tree-model.ts`. Lengths count UTF-16 code units, as
//! `String.length` and `slice` do.

use std::sync::LazyLock;

use regex::Regex;
use serde::Serialize;

use crate::protocol::{InputPart, ItemBody, Thread};

fn re(p: &str) -> Regex {
    Regex::new(p).expect("static regex")
}

static CODE: LazyLock<Regex> = LazyLock::new(|| re(r"```[\s\S]*?```"));
static HEADING: LazyLock<Regex> = LazyLock::new(|| re(r"(?m)^\s{0,3}#{1,6}\s+"));
static QUOTE: LazyLock<Regex> = LazyLock::new(|| re(r"(?m)^\s*>\s?"));
static LINK: LazyLock<Regex> = LazyLock::new(|| re(r"\[([^\]]+)\]\([^)]+\)"));
static BOLD: LazyLock<Regex> = LazyLock::new(|| re(r"\*\*([^*]+)\*\*"));
static TICK: LazyLock<Regex> = LazyLock::new(|| re(r"`([^`]+)`"));
static BULLET: LazyLock<Regex> = LazyLock::new(|| re(r"(?m)^\s*[-*•]\s+"));
static SPACES: LazyLock<Regex> = LazyLock::new(|| re(r"\s+"));
static CLAUSE: LazyLock<Regex> = LazyLock::new(|| re(r"[。.!?！？\n;；]"));

const MAX_TURN_USER_CHARS: usize = 420;
const MAX_TURN_ASSISTANT_CHARS: usize = 560;
const MAX_FILTERED_TURNS: usize = 16;

/// `String.length`.
pub fn js_len(s: &str) -> usize {
    s.encode_utf16().count()
}

/// `s.slice(0, n)` (never splitting a character).
pub fn js_prefix(s: &str, n: usize) -> &str {
    let mut units = 0;
    for (ix, ch) in s.char_indices() {
        units += ch.len_utf16();
        if units > n {
            return &s[..ix];
        }
    }
    s
}

/// `sanitizeDialogueProse`.
pub fn sanitize_dialogue_prose(raw: &str) -> String {
    let s = CODE.replace_all(raw, " [code] ");
    let s = HEADING.replace_all(&s, "");
    let s = QUOTE.replace_all(&s, "");
    let s = LINK.replace_all(&s, "$1");
    let s = BOLD.replace_all(&s, "$1");
    let s = TICK.replace_all(&s, "$1");
    let s = BULLET.replace_all(&s, "");
    SPACES.replace_all(&s, " ").trim().to_string()
}

/// `stripHarnessDispatchBoilerplate`.
pub fn strip_harness_dispatch_boilerplate(raw: &str) -> String {
    let mut text = raw.trim().to_string();
    if text.is_empty() {
        return text;
    }
    const SPEC: &str = "Task Specification:";
    if text.starts_with("[Noop Multi-Agent Dispatch]") {
        if let Some(ix) = text.find(SPEC) {
            text = text[ix + SPEC.len()..].trim().to_string();
        }
    }
    if text.starts_with("Context handed off from previous agent session:") {
        for marker in ["\n\nHandoff task:\n", "\n\nTask:\n"] {
            if let Some(ix) = text.rfind(marker) {
                text = text[ix + marker.len()..].trim().to_string();
                break;
            }
        }
    }
    if text.starts_with("[Decision Gate ") {
        text = text
            .split('\n')
            .skip(1)
            .filter(|l| !l.starts_with("Please continue your task"))
            .collect::<Vec<_>>()
            .join(" ")
            .trim()
            .to_string();
    }
    text
}

fn clean(raw: &str) -> String {
    sanitize_dialogue_prose(&strip_harness_dispatch_boilerplate(raw))
}

fn is_boilerplate_harness_text(text: &str) -> bool {
    let t = text.trim();
    t.starts_with("[Noop Multi-Agent Dispatch]")
        || t.starts_with("Context handed off from previous agent session:")
        || t.starts_with("[Decision Gate ")
}

fn text_parts(content: &[InputPart], separator: &str) -> String {
    content
        .iter()
        .filter_map(|p| match p {
            InputPart::Text { text } => Some(text.as_str()),
            _ => None,
        })
        .collect::<Vec<_>>()
        .join(separator)
}

/// `extractCleanUserText`.
fn extract_clean_user_text(content: &[InputPart]) -> String {
    clean(&text_parts(content, "\n"))
}

/// `deriveThreadTitle` (canvas-tree-model.ts).
pub fn derive_thread_title(thread: &Thread) -> String {
    let title = clean(thread.title.as_deref().unwrap_or(""));
    if !title.is_empty() {
        return js_prefix(&title, 56).to_string();
    }
    let first = thread.turns.as_ref().and_then(|p| p.data.first()).and_then(|t| {
        t.items.iter().find_map(|i| match &i.body {
            ItemBody::UserMessage(m) => Some(text_parts(&m.content, "\n")),
            _ => None,
        })
    });
    let first = clean(first.as_deref().unwrap_or(""));
    if !first.is_empty() {
        return js_prefix(&first, 56).to_string();
    }
    let preview = clean(&thread.preview);
    if !preview.is_empty() {
        return js_prefix(&preview, 56).to_string();
    }
    "New conversation".into()
}

/// `deriveThreadSummary` (canvas-tree-model.ts).
pub fn derive_thread_summary(thread: &Thread) -> String {
    let preview = clean(&thread.preview);
    if preview.is_empty() { "Waiting for first prompt…".into() } else { js_prefix(&preview, 260).to_string() }
}

/// `isFibonacciMilestone`.
pub fn is_fibonacci_milestone(turn: usize) -> bool {
    if turn < 1 {
        return false;
    }
    if turn == 1 {
        return true;
    }
    let (mut a, mut b) = (1, 2);
    while b < turn {
        (a, b) = (b, a + b);
    }
    b == turn
}

/// `largestFibonacciMilestone`.
pub fn largest_fibonacci_milestone(count: usize) -> usize {
    if count < 1 {
        return 0;
    }
    let (mut a, mut b) = (1, 2);
    while b <= count {
        (a, b) = (b, a + b);
    }
    a
}

fn settled(status: &str) -> bool {
    matches!(status, "completed" | "failed" | "interrupted")
}

/// `computeThreadRecapMilestone`, the key only ("" when it would not trigger).
pub fn compute_thread_recap_milestone_key(thread: &Thread) -> String {
    let turns = thread.turns.as_ref().map(|p| p.data.as_slice()).unwrap_or_default();
    if turns.is_empty() {
        return String::new();
    }
    let completed = turns.iter().filter(|t| settled(&t.status)).count();
    let any = turns.iter().any(|t| {
        t.items.iter().any(|i| match &i.body {
            ItemBody::UserMessage(m) => !extract_clean_user_text(&m.content).is_empty(),
            ItemBody::AgentMessage(m) => !m.text.trim().is_empty(),
            _ => false,
        })
    });
    if !any {
        return String::new();
    }
    if completed == 0 {
        return "prompt:1".into();
    }
    format!("turn:{}", largest_fibonacci_milestone(completed))
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FilteredRecapTurn {
    pub turn_number: usize,
    pub status: String,
    pub user: String,
    pub assistant: String,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FilteredThreadForRecap {
    pub thread_id: String,
    pub native_title: Option<String>,
    pub goal_objective: Option<String>,
    pub total_turn_count: usize,
    pub completed_turn_count: usize,
    pub turns: Vec<FilteredRecapTurn>,
}

/// `clampText` / `clampMiddleOrTail` (the same function).
fn clamp_text(text: &str, max: usize) -> String {
    let clean = SPACES.replace_all(text, " ").trim().to_string();
    if js_len(&clean) <= max {
        return clean;
    }
    format!("{}…", js_prefix(&clean, max - 1).trim())
}

/// `filterThreadForRecap`: only clean prompts and assistant prose, at most 16 turns.
pub fn filter_thread_for_recap(thread: &Thread) -> FilteredThreadForRecap {
    let turns = thread.turns.as_ref().map(|p| p.data.as_slice()).unwrap_or_default();
    let n = turns.len();
    let mut extracted = Vec::new();
    let mut completed = 0;
    for (idx, turn) in turns.iter().enumerate() {
        if settled(&turn.status) {
            completed += 1;
        }
        let (mut user, mut finals, mut fallback) = (Vec::new(), Vec::new(), Vec::new());
        for item in &turn.items {
            match &item.body {
                ItemBody::UserMessage(m) => {
                    let text = extract_clean_user_text(&m.content);
                    if !text.is_empty() {
                        user.push(text);
                    }
                }
                ItemBody::AgentMessage(m) => {
                    let cleaned = sanitize_dialogue_prose(&m.text);
                    if cleaned.is_empty() {
                        continue;
                    }
                    if m.phase.as_deref() == Some("commentary") { fallback.push(cleaned) } else { finals.push(cleaned) }
                }
                _ => {}
            }
        }
        let tail = idx + 3 >= n;
        let user_text = clamp_text(
            &user.join(" "),
            if idx == 0 || tail { MAX_TURN_USER_CHARS } else { (MAX_TURN_USER_CHARS as f64 * 0.65) as usize },
        );
        let chosen = if !finals.is_empty() {
            finals.join(" ")
        } else if turn.status != "completed" {
            fallback.last().cloned().unwrap_or_default()
        } else {
            String::new()
        };
        let assistant_text =
            clamp_text(&chosen, if tail { MAX_TURN_ASSISTANT_CHARS } else { (MAX_TURN_ASSISTANT_CHARS as f64 * 0.6) as usize });
        if !user_text.is_empty() || !assistant_text.is_empty() {
            extracted.push(FilteredRecapTurn { turn_number: idx + 1, status: turn.status.clone(), user: user_text, assistant: assistant_text });
        }
    }
    let mut selected = extracted;
    if selected.len() > MAX_FILTERED_TURNS {
        let tail_start = selected.len() - 6;
        selected = selected
            .into_iter()
            .enumerate()
            .filter(|(i, t)| *i == 0 || *i >= tail_start || is_fibonacci_milestone(t.turn_number))
            .map(|(_, t)| t)
            .collect();
        if selected.len() > MAX_FILTERED_TURNS {
            let first = selected[0].clone();
            let rest = selected.split_off(selected.len() - (MAX_FILTERED_TURNS - 1));
            selected = std::iter::once(first).chain(rest).collect();
        }
    }
    let raw_title = thread.title.as_deref().map(str::trim).filter(|t| !t.is_empty());
    FilteredThreadForRecap {
        thread_id: thread.thread_id.clone(),
        native_title: raw_title.filter(|t| !is_boilerplate_harness_text(t)).map(str::to_string),
        goal_objective: thread.goal.as_ref().map(|g| g.objective.trim().to_string()).filter(|g| !g.is_empty()),
        total_turn_count: n,
        completed_turn_count: completed,
        turns: selected,
    }
}

/// `deriveConciseTitleFromText`.
fn derive_concise_title_from_text(text: &str) -> String {
    let clean = clean(text);
    if clean.is_empty() {
        return clean;
    }
    let first = CLAUSE.split(&clean).next().map(str::trim).filter(|c| !c.is_empty()).unwrap_or(&clean);
    if js_len(first) <= 44 {
        return first.to_string();
    }
    format!("{}…", js_prefix(first, 42).trim())
}

/// `buildDeterministicFilteredRecap`: (title, recap).
pub fn build_deterministic_filtered_recap(filtered: &FilteredThreadForRecap) -> (String, String) {
    let first_user = filtered.turns.first().map(|t| t.user.as_str()).unwrap_or("");
    let goal_or_first = filtered.goal_objective.as_deref().unwrap_or(first_user);
    let title = filtered
        .native_title
        .clone()
        .or_else(|| Some(derive_concise_title_from_text(goal_or_first)).filter(|t| !t.is_empty()))
        .unwrap_or_else(|| "New conversation".into());
    if filtered.turns.is_empty() {
        return (title, filtered.goal_objective.clone().unwrap_or_else(|| "Waiting for instructions…".into()));
    }
    let mut segments = Vec::new();
    let goal = clamp_text(goal_or_first, 110);
    if !goal.is_empty() {
        segments.push(goal.clone());
    }
    let latest_assistant = filtered.turns.iter().rev().find(|t| !t.assistant.trim().is_empty()).map(|t| t.assistant.as_str());
    let latest = filtered.turns.last();
    if let Some(assistant) = latest_assistant {
        let outcome = clamp_text(assistant, 165);
        if !outcome.is_empty() && outcome != goal {
            segments.push(outcome);
        }
    } else if let Some(latest) = latest.filter(|l| !l.user.is_empty() && l.user != first_user) {
        segments.push(clamp_text(&latest.user, 130));
    }
    let joined = segments.join(" — ");
    let recap = js_prefix(&joined, 300).to_string();
    (title.clone(), if recap.is_empty() { title } else { recap })
}

#[cfg(test)]
mod tests {
    // Mirrors `packages/desktop/src/shared/thread-recap-model.test.ts`.
    use super::*;
    use serde_json::{Value, json};

    fn turn(index: usize, status: &str, user: &str, assistant: Option<&str>, tools: bool) -> Value {
        let id = format!("turn-{index}");
        let mut items = vec![json!({ "itemId": format!("u-{index}"), "turnId": id, "type": "userMessage", "status": "completed",
            "content": [{ "type": "text", "text": user }] })];
        if tools {
            items.push(json!({ "itemId": format!("r-{index}"), "turnId": id, "type": "reasoning", "status": "completed",
                "visibility": "developer", "summary": ["Internal chain of thought that should be stripped"], "content": ["More internal thoughts"] }));
            items.push(json!({ "itemId": format!("c-{index}"), "turnId": id, "type": "agentMessage", "phase": "commentary",
                "status": "completed", "text": "Let me run rg and inspect 12 files first." }));
            items.push(json!({ "itemId": format!("cmd-{index}"), "turnId": id, "type": "commandExecution", "status": "completed",
                "source": "agent", "command": "rg -n \"SECRET_TOOL_OUTPUT\" packages/",
                "output": { "preview": "SECRET_TOOL_OUTPUT_LINE_1\nSECRET_TOOL_OUTPUT_LINE_2", "truncated": false }, "exitCode": 0 }));
        }
        if let Some(text) = assistant {
            items.push(json!({ "itemId": format!("a-{index}"), "turnId": id, "type": "agentMessage", "phase": "final",
                "status": if status == "inProgress" { "inProgress" } else { "completed" }, "text": text }));
        }
        json!({ "turnId": id, "threadId": "thread-1", "status": status, "items": items })
    }

    fn thread(turns: Vec<Value>) -> Thread {
        serde_json::from_value(json!({ "threadId": "thread-1", "projectId": "proj-1", "preview": "",
            "status": { "state": "idle", "blockers": [] }, "turns": { "data": turns } }))
        .unwrap()
    }

    #[test]
    fn fibonacci_milestone_sequence_follows_1_2_3_5_8_13_21_34() {
        for (n, want) in [(1, true), (2, true), (3, true), (4, false), (5, true), (6, false), (7, false), (8, true), (13, true)] {
            assert_eq!(is_fibonacci_milestone(n), want, "{n}");
        }
        for (n, want) in [(0, 0), (1, 1), (4, 3), (7, 5), (12, 8), (13, 13)] {
            assert_eq!(largest_fibonacci_milestone(n), want, "{n}");
        }
    }

    #[test]
    fn milestone_triggers_on_turn_1_prompt_and_only_advances_on_fibonacci_completions() {
        assert_eq!(compute_thread_recap_milestone_key(&thread(vec![])), "");
        assert_eq!(compute_thread_recap_milestone_key(&thread(vec![turn(1, "inProgress", "Build multi-project Canvas recap", None, false)])), "prompt:1");
        let keys: Vec<String> = (1..=9)
            .map(|n| {
                let turns = (1..=n).map(|i| turn(i, "completed", &format!("Prompt {i}"), Some(&format!("Done {i}")), false)).collect();
                compute_thread_recap_milestone_key(&thread(turns))
            })
            .collect();
        assert_eq!(keys, ["turn:1", "turn:2", "turn:3", "turn:3", "turn:5", "turn:5", "turn:5", "turn:8", "turn:8"]);
    }

    #[test]
    fn filter_strips_tool_calls_reasoning_commentary_and_dispatch_boilerplate() {
        let t = thread(vec![turn(
            1,
            "completed",
            "[Noop Multi-Agent Dispatch]\nRun ID: run-1\nTask Specification:\nImplement Fibonacci thread recap service",
            Some("Implemented `DesktopThreadRecapService` with Fibonacci milestones.\n```ts\nconst hugeCode = 123;\n```"),
            true,
        )]);
        let filtered = filter_thread_for_recap(&t);
        assert_eq!(filtered.turns.len(), 1);
        assert_eq!(filtered.turns[0].user, "Implement Fibonacci thread recap service");
        let assistant = &filtered.turns[0].assistant;
        assert!(!assistant.contains("SECRET_TOOL_OUTPUT") && !assistant.contains("Let me run rg") && !assistant.contains("const hugeCode"));
        assert!(assistant.contains("Implemented DesktopThreadRecapService"));
        let (title, recap) = build_deterministic_filtered_recap(&filtered);
        assert_eq!(title, "Implement Fibonacci thread recap service");
        assert!(recap.contains("DesktopThreadRecapService"));
    }

    #[test]
    fn lengths_count_utf16_units_like_js() {
        assert_eq!(js_len("a😀"), 3);
        assert_eq!(js_prefix("a😀b", 2), "a");
        assert_eq!(js_prefix("a😀b", 3), "a😀");
    }
}
