//! Memory (`bots-ui-model.ts`' memory section): the budget meter, projected sizes, what a
//! memory write reads as ("Saved a memory"), which writes can be undone, and the event list.

use serde::Deserialize;
use serde_json::{Value, json};

/// The store's entry delimiter (`\n§\n`).
const DELIMITER: &str = "\n§\n";

/// `MemoryTarget`: USER.md, or one bot's MEMORY.md.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum MemoryTarget {
    User,
    Bot(String),
}

impl MemoryTarget {
    pub fn to_json(&self) -> Value {
        match self {
            MemoryTarget::User => json!({ "layer": "user" }),
            MemoryTarget::Bot(bot_id) => json!({ "layer": "bot", "botId": bot_id }),
        }
    }

    /// Whether `event` writes this file.
    pub fn matches(&self, event: &MemoryEvent) -> bool {
        match self {
            MemoryTarget::User => event.layer == "user",
            MemoryTarget::Bot(bot_id) => event.layer == "bot" && event.bot_id.as_deref() == Some(bot_id.as_str()),
        }
    }
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct MemoryEntry {
    pub id: String,
    pub text: String,
}

/// `MemoryFile` (`memory/read`, and `file` of a write).
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct MemoryFile {
    pub entries: Vec<MemoryEntry>,
    pub chars: u64,
    pub limit: u64,
}

/// `MemoryEvent`.
#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct MemoryEvent {
    pub id: String,
    pub ts: String,
    pub layer: String,
    pub bot_id: Option<String>,
    /// "user" or "bot:<botId>".
    pub by: String,
    /// "add" | "patch" | "remove" | "batch" | "undo".
    pub op: String,
    pub before: String,
    pub after: String,
    pub thread_id: Option<String>,
    pub undo_of: Option<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Tone {
    Ok,
    Warn,
    Full,
}

/// `MemoryBudget`.
#[derive(Clone, Debug, PartialEq)]
pub struct MemoryBudget {
    pub percent: u32,
    pub tone: Tone,
    pub label: String,
}

/// `toLocaleString('en-US')` of an integer: thousands separated by commas.
pub fn group_thousands(n: u64) -> String {
    let digits = n.to_string();
    let mut out = String::new();
    for (i, c) in digits.chars().enumerate() {
        if i > 0 && (digits.len() - i) % 3 == 0 {
            out.push(',');
        }
        out.push(c);
    }
    out
}

/// `memoryBudget`.
pub fn memory_budget(chars: u64, limit: u64) -> MemoryBudget {
    let ratio = if limit > 0 { chars as f64 / limit as f64 } else { 1.0 };
    MemoryBudget {
        percent: (ratio * 100.0).round().clamp(0.0, 100.0) as u32,
        tone: if ratio >= 0.95 {
            Tone::Full
        } else if ratio >= 0.8 {
            Tone::Warn
        } else {
            Tone::Ok
        },
        label: format!("{} / {} chars", group_thousands(chars), group_thousands(limit)),
    }
}

/// `projectedMemoryChars`: the file's size (UTF-16 units, as JS counts it) after replacing or
/// adding one entry.
pub fn projected_memory_chars(entries: &[MemoryEntry], draft: &str, replace_entry_id: Option<&str>) -> u64 {
    let mut texts: Vec<&str> =
        entries.iter().filter(|e| Some(e.id.as_str()) != replace_entry_id).map(|e| e.text.as_str()).collect();
    let content = draft.trim();
    if !content.is_empty() {
        texts.push(content);
    }
    texts.join(DELIMITER).encode_utf16().count() as u64
}

/// `parseMemoryEntries`: entries split on lines holding only `§`, trimmed, without repeats.
fn parse_memory_entries(raw: &str) -> Vec<String> {
    let normalized = raw.replace("\r\n", "\n").replace('\r', "\n");
    let mut entries: Vec<String> = Vec::new();
    let mut part = String::new();
    let flush = |part: &mut String, entries: &mut Vec<String>| {
        let text = part.trim().to_string();
        if !text.is_empty() && !entries.contains(&text) {
            entries.push(text);
        }
        part.clear();
    };
    let lines: Vec<&str> = normalized.split('\n').collect();
    for (ix, line) in lines.iter().enumerate() {
        if line.strip_prefix('§').is_some_and(|rest| rest.chars().all(|c| c == ' ' || c == '\t')) {
            flush(&mut part, &mut entries);
            // The delimiter consumes the line, not its newline: what follows starts a new part.
            part.push('\n');
            continue;
        }
        part.push_str(line);
        if ix + 1 < lines.len() {
            part.push('\n');
        }
    }
    flush(&mut part, &mut entries);
    entries
}

/// `MemoryEventIndicator`.
#[derive(Clone, Debug, PartialEq)]
pub struct MemoryEventIndicator {
    pub verb: &'static str,
    /// "About you" or "<bot>'s memory".
    pub layer_label: String,
    /// The entry text that changed (the removed text for a removal).
    pub text: String,
    /// "You" or the bot's name.
    pub actor: String,
    pub target: MemoryTarget,
}

/// `memoryEventIndicator`. `bots` are `(botId, name)` pairs.
pub fn memory_event_indicator(event: &MemoryEvent, bots: &[(String, String)]) -> MemoryEventIndicator {
    let before = parse_memory_entries(&event.before);
    let after = parse_memory_entries(&event.after);
    let added: Vec<&String> = after.iter().filter(|e| !before.contains(e)).collect();
    let removed: Vec<&String> = before.iter().filter(|e| !after.contains(e)).collect();
    let verb = match event.op.as_str() {
        "undo" => "Undid a memory change",
        "add" => "Saved a memory",
        "patch" => "Updated a memory",
        "remove" => "Removed a memory",
        _ if added.len() == 1 && removed.is_empty() => "Saved a memory",
        _ => "Updated memories",
    };
    let text = if added.is_empty() { &removed } else { &added }.iter().map(|s| s.as_str()).collect::<Vec<_>>().join("\n");
    let name_of = |bot_id: &str| bots.iter().find(|(id, _)| id == bot_id).map(|(_, n)| n.clone()).unwrap_or_else(|| bot_id.to_string());
    let actor = if event.by == "user" { "You".to_string() } else { name_of(event.by.strip_prefix("bot:").unwrap_or(&event.by)) };
    let target = match event.bot_id.as_deref().filter(|id| event.layer == "bot" && !id.is_empty()) {
        Some(bot_id) => MemoryTarget::Bot(bot_id.to_string()),
        None => MemoryTarget::User,
    };
    let layer_label = match &target {
        MemoryTarget::User => "About you".to_string(),
        MemoryTarget::Bot(bot_id) => format!("{}'s memory", name_of(bot_id)),
    };
    MemoryEventIndicator { verb, layer_label, text, actor, target }
}

/// `undoableMemoryEventIds`: not undo events themselves, and not already undone.
pub fn undoable_memory_event_ids(events: &[MemoryEvent]) -> Vec<String> {
    let undone: Vec<&str> = events.iter().filter(|e| e.op == "undo").filter_map(|e| e.undo_of.as_deref()).collect();
    events.iter().filter(|e| e.op != "undo" && !undone.contains(&e.id.as_str())).map(|e| e.id.clone()).collect()
}

/// `memoryEventsForThread`: one thread's events, oldest first.
pub fn memory_events_for_thread<'a>(events: &'a [MemoryEvent], thread_id: Option<&str>) -> Vec<&'a MemoryEvent> {
    let Some(thread_id) = thread_id else { return Vec::new() };
    let mut list: Vec<&MemoryEvent> = events.iter().filter(|e| e.thread_id.as_deref() == Some(thread_id)).collect();
    list.sort_by(|a, b| a.ts.cmp(&b.ts));
    list
}

/// `mergeMemoryEvents`: newest first, de-duplicated by id (incoming wins), at most `limit`.
pub fn merge_memory_events(current: &[MemoryEvent], incoming: &[MemoryEvent], limit: usize) -> Vec<MemoryEvent> {
    let mut merged: Vec<MemoryEvent> = Vec::new();
    for event in incoming.iter().chain(current) {
        if !merged.iter().any(|e| e.id == event.id) {
            merged.push(event.clone());
        }
    }
    // Stable, as JS `sort` is: equal times keep their merged order.
    merged.sort_by(|a, b| b.ts.cmp(&a.ts));
    merged.truncate(limit);
    merged
}

#[cfg(test)]
mod tests {
    use super::*;

    fn memory_event(overrides: Value) -> MemoryEvent {
        let mut base = json!({
            "id": "e1", "ts": "2026-11-19T10:00:00.000Z", "layer": "bot", "botId": "coder",
            "by": "bot:coder", "op": "add", "before": "", "after": "Uses pnpm.\n",
        });
        for (k, v) in overrides.as_object().unwrap() {
            base[k] = v.clone();
        }
        serde_json::from_value(base).unwrap()
    }

    fn bots() -> Vec<(String, String)> {
        vec![("coder".into(), "Coder".into())]
    }

    // bots-ui-model.test.ts: "the budget meter warns near and at the limit"
    #[test]
    fn budget_meter_warns_near_and_at_the_limit() {
        assert_eq!(memory_budget(1100, 2200), MemoryBudget { percent: 50, tone: Tone::Ok, label: "1,100 / 2,200 chars".into() });
        assert_eq!(memory_budget(1800, 2200).tone, Tone::Warn);
        assert_eq!(memory_budget(2200, 2200).tone, Tone::Full);
        assert_eq!(memory_budget(3000, 2200).percent, 100);
    }

    // bots-ui-model.test.ts: "projected size counts the delimiter and replaces an edited entry"
    #[test]
    fn projected_size_counts_the_delimiter_and_replaces_an_edited_entry() {
        let entries = vec![MemoryEntry { id: "a".into(), text: "abc".into() }, MemoryEntry { id: "b".into(), text: "de".into() }];
        let len = |s: &str| s.encode_utf16().count() as u64;
        assert_eq!(projected_memory_chars(&entries, "", None), len("abc\n§\nde"));
        assert_eq!(projected_memory_chars(&entries, "xyz", None), len("abc\n§\nde\n§\nxyz"));
        assert_eq!(projected_memory_chars(&entries, "xyz", Some("a")), len("de\n§\nxyz"));
    }

    // bots-ui-model.test.ts: "memory events map to transcript indicators"
    #[test]
    fn memory_events_map_to_transcript_indicators() {
        let saved = memory_event_indicator(&memory_event(json!({})), &bots());
        assert_eq!(saved.verb, "Saved a memory");
        assert_eq!(saved.layer_label, "Coder's memory");
        assert_eq!(saved.text, "Uses pnpm.");
        assert_eq!(saved.actor, "Coder");
        assert_eq!(saved.target, MemoryTarget::Bot("coder".into()));

        let user_layer = memory_event_indicator(
            &memory_event(json!({ "layer": "user", "botId": "coder", "op": "remove", "before": "Name is Ada.\n§\nLikes tea.\n", "after": "Likes tea.\n" })),
            &bots(),
        );
        assert_eq!(user_layer.verb, "Removed a memory");
        assert_eq!(user_layer.layer_label, "About you");
        assert_eq!(user_layer.text, "Name is Ada.");
        assert_eq!(user_layer.target, MemoryTarget::User);

        let by_user = memory_event_indicator(&memory_event(json!({ "by": "user", "op": "undo" })), &bots());
        assert_eq!(by_user.actor, "You");
        assert_eq!(by_user.verb, "Undid a memory change");
    }

    // bots-ui-model.test.ts: "undone events and undo events are not undoable"
    #[test]
    fn undone_events_and_undo_events_are_not_undoable() {
        let events = vec![
            memory_event(json!({ "id": "u1", "op": "undo", "undoOf": "e1" })),
            memory_event(json!({ "id": "e1" })),
            memory_event(json!({ "id": "e2" })),
        ];
        assert_eq!(undoable_memory_event_ids(&events), vec!["e2".to_string()]);
    }

    // bots-ui-model.test.ts: "thread events are oldest first and merged events are newest first without duplicates"
    #[test]
    fn thread_events_oldest_first_and_merged_newest_first() {
        let a = memory_event(json!({ "id": "a", "ts": "2026-11-19T10:00:00.000Z", "threadId": "t1" }));
        let b = memory_event(json!({ "id": "b", "ts": "2026-11-19T11:00:00.000Z", "threadId": "t1" }));
        let c = memory_event(json!({ "id": "c", "ts": "2026-11-19T12:00:00.000Z", "threadId": "t2" }));
        let all = vec![b.clone(), c.clone(), a.clone()];
        let ids = |list: Vec<&MemoryEvent>| list.iter().map(|e| e.id.clone()).collect::<Vec<_>>();
        assert_eq!(ids(memory_events_for_thread(&all, Some("t1"))), vec!["a", "b"]);
        assert!(memory_events_for_thread(&[a.clone()], None).is_empty());
        let merged = |m: Vec<MemoryEvent>| m.iter().map(|e| e.id.clone()).collect::<Vec<_>>();
        assert_eq!(merged(merge_memory_events(&[a.clone(), b.clone()], &[c.clone(), b.clone()], 200)), vec!["c", "b", "a"]);
        assert_eq!(merged(merge_memory_events(&[a, b], &[c], 2)), vec!["c", "b"]);
    }

    #[test]
    fn entries_split_only_on_delimiter_lines() {
        assert_eq!(parse_memory_entries("a\n§\nb\n§ \nc §\n"), vec!["a", "b", "c §"]);
        assert_eq!(parse_memory_entries("x\r\n§\r\nx\n"), vec!["x"]);
    }
}
