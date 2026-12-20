//! The workspace attention card's model, ported from
//! `packages/unified-chat-ui/src/attention-summary.ts` (`deriveWorkspaceAttentionSummary`,
//! `inferThreadAgentId`, `getAgentShortDisplayName`). The per-thread parts
//! (`cleanAttentionSessionTitle`, the question checks) are precomputed by the host into
//! [`ChatSummary`] (`noop_client::summary`). The uncommitted file count is Desktop main's git
//! status of its active project (desktop bridge, `project_view.rs`).

use std::collections::{HashMap, HashSet};

use noop_client::{host::ChatSummary, protocol::Party};

#[derive(Clone, Debug, PartialEq)]
pub struct AttentionSession {
    pub thread_id: String,
    pub title: String,
    pub agent_id: String,
    pub agent_short_name: String,
    /// true: waiting; false: working.
    pub waiting: bool,
    pub reason: &'static str,
    pub priority: u32,
    pub recency_at: String,
}

#[derive(Clone, Debug, Default)]
pub struct AttentionSummary {
    pub waiting: Vec<AttentionSession>,
    pub working: Vec<AttentionSession>,
    pub more_waiting_label: Option<String>,
    pub more_working_label: Option<String>,
    pub uncommitted_file_count: usize,
}

impl AttentionSummary {
    pub fn has_content(&self) -> bool {
        !self.waiting.is_empty() || !self.working.is_empty() || self.uncommitted_file_count > 0
    }
}

/// `AGENT_SHORT_NAMES`, else the id (the TS catalog name is not ported).
pub fn agent_short_name(agent_id: &str) -> String {
    match agent_id {
        "claude" | "openclaude" => "Claude",
        "codex" => "Codex",
        "opencode" => "OpenCode",
        "pi" => "Pi",
        "hermes" => "Hermes",
        "gemini" => "Gemini",
        "cursor" => "Cursor",
        "aider" => "Aider",
        "goose" => "Goose",
        "amp" => "Amp",
        "droid" => "Droid",
        "copilot" => "Copilot",
        "grok" => "Grok",
        other => other,
    }
    .to_string()
}

/// `inferThreadAgentId`. Any `agent:<id>` is taken as a harness id (the TS catalog check is
/// not ported).
pub fn infer_thread_agent_id(account_ref: Option<&str>, fallback: &str, worker_agent: Option<&str>) -> String {
    if let Some(agent) = worker_agent.filter(|a| !a.is_empty()) {
        return agent.into();
    }
    let Some(r) = account_ref else { return fallback.into() };
    if r.starts_with("claude:") {
        return "claude".into();
    }
    if r.starts_with("copilot:") {
        return "copilot".into();
    }
    if r == "opencode:copilot" || r == "agent:opencode" {
        return "opencode".into();
    }
    if let Some(candidate) = r.strip_prefix("agent:").filter(|c| !c.is_empty()) {
        return candidate.into();
    }
    if r.starts_with("acct-") || r.starts_with("codex") {
        return "codex".into();
    }
    fallback.into()
}

fn more_label(sessions: &[AttentionSession], verb: &str) -> Option<String> {
    if sessions.is_empty() {
        return None;
    }
    let count = sessions.len();
    let noun = if count == 1 { "session" } else { "sessions" };
    let names: HashSet<&str> = sessions.iter().map(|s| s.agent_short_name.as_str()).collect();
    Some(if names.len() == 1 {
        format!("{} is {verb} in {count} more {noun}", sessions[0].agent_short_name)
    } else {
        format!("Agents are {verb} in {count} more {noun}")
    })
}

pub struct AttentionInput<'a> {
    pub threads: &'a [ChatSummary],
    pub current_thread_id: Option<&'a str>,
    /// Orchestration parties by thread (`workers`).
    pub workers: &'a HashMap<String, Party>,
    /// Threads with a pending approval / user input the UI holds.
    pub pending_approval_threads: &'a HashSet<String>,
    pub pending_input_threads: &'a HashSet<String>,
    pub default_agent_id: &'a str,
    /// `resolveThreadAgent`: the harness of the thread's bot, when known.
    pub resolve_agent: &'a dyn Fn(&ChatSummary) -> Option<String>,
    /// `uncommittedFileCount`.
    pub uncommitted_file_count: usize,
}

/// `deriveWorkspaceAttentionSummary`.
pub fn derive_attention_summary(input: &AttentionInput) -> AttentionSummary {
    let mut waiting = Vec::new();
    let mut working = Vec::new();
    for thread in input.threads {
        if thread.state == "closed" {
            continue;
        }
        if input.current_thread_id == Some(thread.thread_id.as_str()) && thread.turn_count == 0 {
            continue;
        }
        let worker = input.workers.get(&thread.thread_id);
        if worker.is_some_and(|w| w.status == "stopped" || w.status == "failed") {
            continue;
        }
        let agent_id = (input.resolve_agent)(thread).unwrap_or_else(|| {
            infer_thread_agent_id(thread.account_ref.as_deref(), input.default_agent_id, worker.map(|w| w.agent_id.as_str()))
        });
        let has = |b: &str| thread.blockers.iter().any(|x| x == b);
        let session = |waiting: bool, reason: &'static str, priority: u32| AttentionSession {
            thread_id: thread.thread_id.clone(),
            title: thread.attention_title.clone(),
            agent_short_name: agent_short_name(&agent_id),
            agent_id: agent_id.clone(),
            waiting,
            reason,
            priority,
            recency_at: thread.activity_at.clone(),
        };
        let user_input =
            has("userInput") || input.pending_input_threads.contains(&thread.thread_id) || thread.pending_question;
        // Parties have no `waiting` status (TeamPartyStatus); kept for the TS gate worker.
        let gate = worker.is_some_and(|w| w.status == "waiting");
        let approval = has("approval") || input.pending_approval_threads.contains(&thread.thread_id);
        if user_input {
            waiting.push(session(true, "Asked a question", 100));
        } else if gate {
            waiting.push(session(true, "Asked a question", 95));
        } else if approval {
            waiting.push(session(true, "Waiting for approval", 90));
        } else if thread.state == "active" || worker.is_some_and(|w| w.status == "working" || w.status == "starting") {
            working.push(session(false, "Working…", 50));
        } else if thread.asked_question {
            waiting.push(session(true, "Asked a question", 75));
        }
    }
    let order = |a: &AttentionSession, b: &AttentionSession| b.priority.cmp(&a.priority).then_with(|| b.recency_at.cmp(&a.recency_at));
    waiting.sort_by(order);
    working.sort_by(order);
    AttentionSummary {
        more_waiting_label: more_label(waiting.get(1..).unwrap_or_default(), "waiting"),
        more_working_label: more_label(working.get(1..).unwrap_or_default(), "working"),
        waiting,
        working,
        uncommitted_file_count: input.uncommitted_file_count,
    }
}

#[cfg(test)]
mod tests {
    //! Mirrors `packages/unified-chat-ui/src/attention-summary.test.ts`.
    use super::*;
    use noop_client::protocol::Thread;
    use serde_json::json;

    fn summary(value: serde_json::Value) -> ChatSummary {
        let mut v = json!({
            "preview": "",
            "accountRef": "claude:default",
            "recencyAt": "2026-11-12T10:00:00.000Z",
            "status": { "state": "idle", "blockers": [] },
        });
        v.as_object_mut().unwrap().extend(value.as_object().unwrap().clone());
        let thread: Thread = serde_json::from_value(v).unwrap();
        let mut chat =
            ChatSummary { thread_id: thread.thread_id.clone(), activity_at: thread.recency_at.clone(), ..Default::default() };
        chat.fill_from_thread(&thread);
        chat
    }

    fn agent_message_turn(id: &str, text: &str) -> serde_json::Value {
        json!({ "data": [{ "turnId": id, "status": "completed", "items": [{
            "itemId": format!("m-{id}"), "turnId": id, "type": "agentMessage", "phase": "final",
            "status": "completed", "visibility": "user", "text": text,
        }] }] })
    }

    fn worker(thread: &str, status: &str) -> (String, Party) {
        (thread.into(), Party { thread_id: Some(thread.into()), agent_id: "claude".into(), status: status.into(), ..Default::default() })
    }

    fn derive(threads: &[ChatSummary], workers: HashMap<String, Party>) -> AttentionSummary {
        derive_attention_summary(&AttentionInput {
            threads,
            current_thread_id: None,
            workers: &workers,
            pending_approval_threads: &HashSet::new(),
            pending_input_threads: &HashSet::new(),
            default_agent_id: "codex",
            resolve_agent: &|_| None,
            uncommitted_file_count: 0,
        })
    }

    // attention-summary.test.ts: `uncommittedFileCount` passes through and alone counts as content.
    #[test]
    fn uncommitted_files_alone_are_content() {
        let workers = HashMap::new();
        let s = derive_attention_summary(&AttentionInput {
            threads: &[],
            current_thread_id: None,
            workers: &workers,
            pending_approval_threads: &HashSet::new(),
            pending_input_threads: &HashSet::new(),
            default_agent_id: "codex",
            resolve_agent: &|_| None,
            uncommitted_file_count: 78,
        });
        assert_eq!(s.uncommitted_file_count, 78);
        assert!(s.has_content() && s.waiting.is_empty());
    }

    #[test]
    fn prioritizes_user_input_questions_and_formats_claude_waiting_count() {
        let threads = vec![
            summary(json!({ "threadId": "t-ui", "title": "手机端 UI 设计", "accountRef": "claude:acct-1",
                "recencyAt": "2026-11-12T12:05:00.000Z", "status": { "state": "idle", "blockers": ["userInput"] } })),
            summary(json!({ "threadId": "t-approval", "title": "Auth middleware refactor", "accountRef": "claude:acct-1",
                "recencyAt": "2026-11-12T12:04:00.000Z", "status": { "state": "idle", "blockers": ["approval"] } })),
            summary(json!({ "threadId": "t-q1", "title": "API schema review", "accountRef": "claude:acct-1",
                "recencyAt": "2026-11-12T12:03:00.000Z",
                "turns": agent_message_turn("turn-1", "Should we keep v1 routes backwards-compatible?") })),
            summary(json!({ "threadId": "t-q2", "title": "中文问题确认", "accountRef": "claude:acct-1",
                "recencyAt": "2026-11-12T12:02:00.000Z", "turns": agent_message_turn("turn-2", "是否需要同时更新移动端布局？") })),
            summary(json!({ "threadId": "t-gate", "title": "Database migration", "accountRef": "claude:acct-1",
                "recencyAt": "2026-11-12T12:01:00.000Z" })),
        ];
        let s = derive(&threads, [worker("t-gate", "waiting")].into_iter().collect());
        assert_eq!(s.waiting.len(), 5);
        assert_eq!(s.waiting[0].thread_id, "t-ui");
        assert_eq!(s.waiting[0].title, "手机端 UI 设计");
        assert_eq!(s.waiting[0].reason, "Asked a question");
        assert_eq!(s.more_waiting_label.as_deref(), Some("Claude is waiting in 4 more sessions"));
        assert!(s.has_content());
    }

    #[test]
    fn uses_multi_agent_wording_and_ignores_stopped_workers() {
        let threads = vec![
            summary(json!({ "threadId": "t-1", "title": "Primary question", "accountRef": "claude:1",
                "status": { "state": "idle", "blockers": ["userInput"] } })),
            summary(json!({ "threadId": "t-2", "title": "Codex approval", "accountRef": "acct-codex",
                "status": { "state": "idle", "blockers": ["approval"] } })),
            summary(json!({ "threadId": "t-3", "title": "Hermes question", "accountRef": "agent:hermes",
                "status": { "state": "idle", "blockers": ["userInput"] } })),
            summary(json!({ "threadId": "t-stopped", "title": "Stopped old worker", "accountRef": "claude:1",
                "status": { "state": "systemError", "blockers": [] } })),
        ];
        let s = derive(&threads, [worker("t-stopped", "stopped")].into_iter().collect());
        assert_eq!(s.waiting.len(), 3);
        assert_eq!(s.more_waiting_label.as_deref(), Some("Agents are waiting in 2 more sessions"));
    }
}
