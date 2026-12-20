//! What Fork and Hand off send, ported from `packages/desktop/src/shared/canvas-tree-model.ts`
//! (`buildThreadHandoffSummary`, `deriveThreadTitle`, `resolveForkParentThreadId`) and
//! `thread-recap-model.ts` (`stripHarnessDispatchBoilerplate`, `sanitizeDialogueProse`).

use std::collections::{HashMap, HashSet};

pub use noop_client::recap::{derive_thread_title, sanitize_dialogue_prose, strip_harness_dispatch_boilerplate};
use noop_client::protocol::{InputPart, ItemBody, LineageRecord, Party, Team, Thread};

fn chars(s: &str, n: usize) -> String {
    noop_client::recap::js_prefix(s, n).to_string()
}

fn user_text(content: &[InputPart], separator: &str) -> String {
    content
        .iter()
        .filter_map(|p| match p {
            InputPart::Text { text } => Some(text.trim()),
            _ => None,
        })
        .filter(|t| !t.is_empty())
        .collect::<Vec<_>>()
        .join(separator)
}

/// `buildThreadHandoffSummary`: the source title, goal, touched files and the last four
/// exchanges up to `up_to_turn_id`.
pub fn build_thread_handoff_summary(thread: &Thread, up_to_turn_id: Option<&str>) -> String {
    let turns = thread.turns.as_ref().map(|p| p.data.as_slice()).unwrap_or_default();
    if turns.is_empty() {
        let title = thread.title.as_deref().map(str::trim).unwrap_or("");
        return if title.is_empty() { thread.preview.trim().to_string() } else { title.to_string() };
    }
    let end = up_to_turn_id.and_then(|id| turns.iter().position(|t| t.turn_id == id));
    let slice = match end {
        Some(ix) => &turns[..=ix],
        None => turns,
    };
    let mut lines = vec![format!("Source conversation: {}", derive_thread_title(thread))];
    if let Some(goal) = thread.goal.as_ref().filter(|g| !g.objective.is_empty()) {
        lines.push(format!("Active goal: {}", goal.objective));
    }
    let mut changed: Vec<String> = Vec::new();
    let mut seen = HashSet::new();
    let mut exchanges = Vec::new();
    for turn in &slice[slice.len().saturating_sub(4)..] {
        let (mut user, mut assistant) = (String::new(), String::new());
        for item in &turn.items {
            match &item.body {
                ItemBody::UserMessage(m) => {
                    user = chars(&strip_harness_dispatch_boilerplate(&user_text(&m.content, " ")), 280);
                }
                ItemBody::AgentMessage(m) if m.phase.as_deref() != Some("commentary") => {
                    assistant = chars(&sanitize_dialogue_prose(&m.text), 520);
                }
                ItemBody::FileChange(f) => {
                    for change in &f.changes {
                        let path = change.path.shown().to_string();
                        if seen.insert(path.clone()) {
                            changed.push(path);
                        }
                    }
                }
                _ => {}
            }
        }
        if !user.is_empty() {
            exchanges.push(format!("User: {user}"));
        }
        if !assistant.is_empty() {
            exchanges.push(format!("Assistant: {assistant}"));
        }
    }
    if !changed.is_empty() {
        lines.push(format!("Touched files: {}", changed.iter().take(12).cloned().collect::<Vec<_>>().join(", ")));
    }
    if !exchanges.is_empty() {
        lines.push("Recent context:".into());
        lines.extend(exchanges);
    }
    lines.join("\n")
}

/// The fork graph a parent lookup reads: open thread id → the thread it was forked from.
pub struct ForkGraph<'a> {
    pub open_threads: &'a HashMap<String, Option<String>>,
    pub lineage: &'a HashMap<String, LineageRecord>,
    pub parties: &'a [Party],
    pub teams: &'a [Team],
}

/// `resolveForkParentThreadId`: a fork is a sibling of its source, under the source's parent.
pub fn resolve_fork_parent_thread_id(source: &str, graph: &ForkGraph) -> Option<String> {
    if !graph.open_threads.contains_key(source) {
        return None;
    }
    resolve_conversation_parent(source, graph, &mut HashSet::new()).parent
}

fn creates_cycle(candidate: &str, child: &str, graph: &ForkGraph) -> bool {
    let mut cursor = Some(candidate.to_string());
    let mut seen: HashSet<String> = [child.to_string()].into();
    while let Some(c) = cursor {
        if !seen.insert(c.clone()) {
            return true;
        }
        cursor = match graph.lineage.get(&c) {
            Some(record) => record.parent_thread_id.clone(),
            None => graph.open_threads.get(&c).cloned().flatten(),
        };
    }
    false
}

/// `CanvasNodeKind` of a conversation.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum NodeKind {
    Thread,
    Handoff,
    Fork,
}

/// What `resolveConversationParent` answers.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ParentInfo {
    pub parent: Option<String>,
    pub kind: NodeKind,
    pub forked_from: Option<String>,
}

/// `resolveConversationParent`: the explicit lineage record, else the thread it was forked
/// from (a sibling of it), else the team leader's chat for a team member.
pub fn resolve_conversation_parent(thread_id: &str, graph: &ForkGraph, visited: &mut HashSet<String>) -> ParentInfo {
    let none = ParentInfo { parent: None, kind: NodeKind::Thread, forked_from: None };
    if !visited.insert(thread_id.to_string()) {
        return none;
    }
    let own_fork = graph.open_threads.get(thread_id).cloned().flatten();
    if let Some(record) = graph.lineage.get(thread_id) {
        let valid = record
            .parent_thread_id
            .as_deref()
            .filter(|p| *p != thread_id && graph.open_threads.contains_key(*p) && !creates_cycle(p, thread_id, graph))
            .map(str::to_string);
        return match record.relation.as_str() {
            "fork" => ParentInfo { parent: valid, kind: NodeKind::Fork, forked_from: record.forked_from_thread_id.clone().or(own_fork) },
            "handoff" => ParentInfo { kind: if valid.is_some() { NodeKind::Handoff } else { NodeKind::Thread }, parent: valid, forked_from: None },
            _ => none,
        };
    }
    if let Some(origin) = own_fork.filter(|o| o != thread_id) {
        let parent = if graph.open_threads.contains_key(&origin) { resolve_conversation_parent(&origin, graph, visited).parent } else { None };
        return ParentInfo { parent, kind: NodeKind::Fork, forked_from: Some(origin) };
    }
    let leader = graph.parties.iter().find(|p| p.thread_id.as_deref() == Some(thread_id)).and_then(|party| {
        let team = graph.teams.iter().find(|t| t.team_id == party.team_id)?;
        (!team.leader_thread_id.is_empty() && team.leader_thread_id != thread_id && graph.open_threads.contains_key(&team.leader_thread_id))
            .then(|| team.leader_thread_id.clone())
    });
    match leader {
        Some(leader) => ParentInfo { parent: Some(leader), kind: NodeKind::Handoff, forked_from: None },
        None => none,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn handoff_summary_lists_title_files_and_recent_exchanges() {
        let thread: Thread = serde_json::from_value(json!({
            "threadId": "s",
            "title": "**Fix** the login",
            "turns": { "data": [{ "turnId": "t1", "status": "completed", "items": [
                { "itemId": "u", "turnId": "t1", "type": "userMessage", "status": "completed", "visibility": "user",
                  "content": [{ "type": "text", "text": " Fix it " }] },
                { "itemId": "f", "turnId": "t1", "type": "fileChange", "status": "completed", "visibility": "user",
                  "changes": [{ "path": { "relativePath": "src/a.ts" }, "changeKind": "update" }] },
                { "itemId": "c", "turnId": "t1", "type": "agentMessage", "status": "completed", "visibility": "user",
                  "phase": "commentary", "text": "thinking" },
                { "itemId": "a", "turnId": "t1", "type": "agentMessage", "status": "completed", "visibility": "user",
                  "phase": "final", "text": "Done, see `a.ts`." },
            ] }] },
        }))
        .unwrap();
        assert_eq!(
            build_thread_handoff_summary(&thread, None),
            "Source conversation: Fix the login\nTouched files: src/a.ts\nRecent context:\nUser: Fix it\nAssistant: Done, see a.ts."
        );
    }

    #[test]
    fn a_fork_inherits_its_sources_parent() {
        let open: HashMap<String, Option<String>> =
            [("root", None), ("child", None), ("fork", Some("child"))].iter().map(|(k, v)| (k.to_string(), v.map(str::to_string))).collect();
        let lineage: HashMap<String, LineageRecord> = [(
            "child".to_string(),
            LineageRecord { parent_thread_id: Some("root".into()), relation: "handoff".into(), ..Default::default() },
        )]
        .into();
        let graph = ForkGraph { open_threads: &open, lineage: &lineage, parties: &[], teams: &[] };
        assert_eq!(resolve_fork_parent_thread_id("child", &graph).as_deref(), Some("root"));
        assert_eq!(resolve_fork_parent_thread_id("fork", &graph).as_deref(), Some("root"));
        assert_eq!(resolve_fork_parent_thread_id("root", &graph), None);
    }
}
