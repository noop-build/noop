//! The group chat's pure view model, ported from the TS team UI:
//! `components/GroupChatView.tsx` (message grouping, kind labels, targets, the pending line,
//! `partyStatusText`, `isStoppableParty`, the addable bots), `team-mention-model.ts`
//! (`@mention` matching and picking), `team-message.ts` (`teamBodyMarkdown`),
//! `ConversationWorkspace.tsx` (the crew pill's live workers) and
//! `TeamComposerNotices.tsx` (the undelivered messages for a party).
//!
//! Text offsets are UTF-8 byte offsets (the TS model counts UTF-16 units; both agree on ASCII).

use std::collections::HashSet;

use noop_client::{
    host::parse_iso_ms,
    protocol::{Bot, Party, Team, TeamMessage},
};
use regex::Regex;

use crate::sidebar::team_sender_name;

/// Consecutive messages from one sender within this span share one avatar and name.
pub const GROUP_SPAN_MS: i64 = 2 * 60_000;

/// `KIND_LABEL`: a plain message has none.
pub fn kind_label(kind: &str) -> Option<&'static str> {
    match kind {
        "assignment" => Some("Task"),
        "question" => Some("Question"),
        "done" => Some("Done"),
        "decline" => Some("Decline"),
        "escalation" => Some("Escalation"),
        _ => None,
    }
}

/// The message kind, "message" when the host left it out.
pub fn kind_of(message: &TeamMessage) -> &str {
    if message.kind.is_empty() { "message" } else { &message.kind }
}

/// `partyStatusLabel`.
pub fn party_status_label(status: &str) -> &'static str {
    match status {
        "not started" => "Not started",
        "starting" => "Starting",
        "working" => "Running",
        "idle" => "Idle",
        "failed" => "Failed",
        "stopped" => "Stopped",
        _ => "",
    }
}

/// `partyStatusText`: the leader shows no status unless it hit its usage limit.
/// `reset` formats a parseable reset time (`formatReset`).
pub fn party_status_text(party: &Party, reset: &dyn Fn(i64) -> String) -> Option<String> {
    if let Some(until) = party.limited_until.as_deref().filter(|u| !u.is_empty()) {
        return Some(match parse_iso_ms(until) {
            Some(ms) => format!("Hit limit · resets {}", reset(ms)),
            None => "Hit limit".into(),
        });
    }
    (party.role == "member").then(|| party_status_label(&party.status).to_string())
}

/// `isStoppableParty`: a live member can be stopped; the leader never.
pub fn is_stoppable_party(party: &Party) -> bool {
    party.role == "member" && party.status != "stopped" && party.status != "failed"
}

/// The party a message address names: "leader" is the leader, anything else a party name.
pub fn party_of<'a>(address: &str, parties: &'a [Party]) -> Option<&'a Party> {
    parties.iter().find(|p| if address == "leader" { p.role == "leader" } else { p.name == address })
}

/// One row of the group message list.
#[derive(Clone, Debug)]
pub struct GroupRow {
    pub message: TeamMessage,
    /// Shares the previous row's avatar and name row.
    pub continued: bool,
    pub from_user: bool,
    pub sender: String,
    pub kind_label: Option<&'static str>,
    /// Who it is for: the one recipient of a direct message, or everyone a post mentions.
    pub targets: Vec<String>,
    /// "Not delivered yet: ..." while the team runs.
    pub pending: Option<String>,
}

/// `GroupChatView`'s list: the team's messages by sequence, every one shown.
pub fn group_rows(team: &Team, parties: &[Party], messages: &[TeamMessage]) -> Vec<GroupRow> {
    let mut list: Vec<&TeamMessage> = messages.iter().filter(|m| m.team_id == team.team_id).collect();
    list.sort_by_key(|m| m.sequence);
    let ended = team.ended_at.is_some();
    let name_of = |address: &str| team_sender_name(address, parties);
    let mut rows = Vec::with_capacity(list.len());
    for (ix, message) in list.iter().enumerate() {
        let continued = ix > 0 && {
            let prev = list[ix - 1];
            prev.from == message.from
                && prev.to == message.to
                && kind_of(message) == "message"
                && message.mentions.is_empty()
                && match (parse_iso_ms(&message.created_at), parse_iso_ms(&prev.created_at)) {
                    (Some(at), Some(prev_at)) => at - prev_at < GROUP_SPAN_MS,
                    _ => false,
                }
        };
        let targets: Vec<String> = if message.to != "team" && !message.to.is_empty() {
            vec![name_of(&message.to)]
        } else {
            message.mentions.iter().map(|m| name_of(m)).collect()
        };
        let pending = (!ended && !message.pending_for.is_empty()).then(|| {
            format!("Not delivered yet: {}", message.pending_for.iter().map(|p| name_of(p)).collect::<Vec<_>>().join(", "))
        });
        rows.push(GroupRow {
            continued,
            from_user: message.from == "user",
            sender: name_of(&message.from),
            kind_label: kind_label(kind_of(message)),
            targets,
            pending,
            message: (*message).clone(),
        });
    }
    rows
}

/// The bots "Add bots" offers: not temporary, not the leader's bot, not already a live member.
pub fn addable_bots(bots: &[Bot], parties: &[Party], leader_bot_id: Option<&str>) -> Vec<Bot> {
    let live: HashSet<&str> = parties.iter().filter(|p| is_stoppable_party(p)).map(|p| p.bot_id.as_str()).collect();
    bots.iter()
        .filter(|b| !b.temporary && Some(b.bot_id.as_str()) != leader_bot_id && !live.contains(b.bot_id.as_str()))
        .cloned()
        .collect()
}

/// `selectedOpenTeamId`: the running team the thread leads or is a party of.
pub fn open_team_of_thread<'a>(teams: &'a [Team], parties: &[Party], thread_id: &str) -> Option<&'a Team> {
    teams.iter().filter(|t| t.ended_at.is_none()).find(|t| {
        t.leader_thread_id == thread_id
            || parties.iter().any(|p| p.team_id == t.team_id && p.thread_id.as_deref() == Some(thread_id))
    })
}

/// The crew pill's count: the team's members that are neither stopped nor failed.
pub fn live_worker_count(parties: &[Party], team_id: &str) -> usize {
    parties.iter().filter(|p| p.team_id == team_id && p.role == "member").filter(|p| is_stoppable_party(p)).count()
}

/// `selectedParty` (DesktopApp): the thread's party when it is live in a running team.
pub fn live_party_of_thread<'a>(teams: &[Team], parties: &'a [Party], thread_id: &str) -> Option<&'a Party> {
    parties.iter().find(|p| {
        p.thread_id.as_deref() == Some(thread_id)
            && p.status != "stopped"
            && p.status != "failed"
            && teams.iter().any(|t| t.team_id == p.team_id && t.ended_at.is_none())
    })
}

/// The address a party has in `pendingFor`: "leader" for the leader, else its name.
pub fn party_address(party: &Party) -> &str {
    if party.role == "leader" { "leader" } else { &party.name }
}

/// `PendingTeamMessages`: the team's messages still waiting for `party`, oldest first.
pub fn pending_messages_for(messages: &[TeamMessage], party: &Party) -> Vec<TeamMessage> {
    let address = party_address(party);
    let mut list: Vec<TeamMessage> =
        messages.iter().filter(|m| m.team_id == party.team_id && m.pending_for.iter().any(|p| p == address)).cloned().collect();
    list.sort_by_key(|m| m.sequence);
    list
}

/// `PendingTeamMessages`' error text: a message already delivered or dropped reads plainly.
pub fn pending_error_text(error: &str) -> String {
    if error.contains("is not pending for") { "That message is no longer waiting for this chat.".into() } else { error.to_string() }
}

// ---- teamBodyMarkdown ----

/// `teamBodyMarkdown`: a team message keeps its line breaks when rendered as Markdown.
/// Outside code fences, a line after a list starts a new block and any other single line
/// break becomes a hard break.
pub fn team_body_markdown(body: &str) -> String {
    let list_item = Regex::new(r"^\s*(?:[-*+]|\d+[.)])\s").expect("static regex");
    let fence_re = Regex::new(r"^\s*(```|~~~)").expect("static regex");
    let starts_ws = |s: &str| s.chars().next().is_some_and(char::is_whitespace);
    let mut out: Vec<String> = Vec::new();
    let mut fenced = false;
    for line in body.split('\n') {
        let fence = fence_re.is_match(line);
        let prev = out.last().cloned();
        if let Some(prev) = prev {
            if !fenced && !fence && !prev.trim().is_empty() && !line.trim().is_empty() && !fence_re.is_match(&prev) {
                let indented = starts_ws(line);
                if list_item.is_match(&prev) || starts_ws(&prev) {
                    if !indented && !list_item.is_match(line) {
                        out.push(String::new());
                    }
                } else if !list_item.is_match(line) {
                    *out.last_mut().expect("prev exists") = format!("{prev}  ");
                }
            }
        }
        if fence {
            fenced = !fenced;
        }
        out.push(line.to_string());
    }
    out.join("\n")
}

// ---- team-mention-model ----

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct MentionQuery {
    /// Offset of the `@` in the text.
    pub start: usize,
    /// Text typed after the `@`, up to the caret.
    pub query: String,
}

/// `findMentionQuery`: the `@query` the caret is in. An `@` starts a mention only at the start
/// of the text or after whitespace; the query runs to the caret and may hold spaces.
pub fn find_mention_query(text: &str, caret: usize) -> Option<MentionQuery> {
    let before = text.get(..caret.min(text.len()))?;
    let re = Regex::new(r"(^|\s)@([^@\n]*)$").expect("static regex");
    let caps = re.captures(before)?;
    let query = caps.get(2).map_or("", |m| m.as_str());
    Some(MentionQuery { start: before.len() - query.len() - 1, query: query.to_string() })
}

/// `mentionUnavailableReason`: the leader always can be mentioned; stopped and failed members cannot.
pub fn mention_unavailable_reason(party: &Party) -> Option<String> {
    if party.role == "leader" {
        return None;
    }
    match party.status.as_str() {
        "stopped" => Some("stopped".into()),
        "failed" => {
            let error = party.last_error.as_deref().map(|e| e.trim().split('\n').next().unwrap_or("").to_string());
            Some(match error.filter(|e| !e.is_empty()) {
                Some(error) => format!("failed: {error}"),
                None => "failed".into(),
            })
        }
        _ => None,
    }
}

/// `mentionCandidates`: parties whose name contains the query, minus ones already mentioned:
/// the leader first, then live members, then unavailable members (shown, not pickable).
pub fn mention_candidates(parties: &[Party], query: &str, picked: &[String]) -> Vec<Party> {
    let needle = query.to_lowercase();
    let rank = |p: &Party| if p.role == "leader" { 0 } else if mention_unavailable_reason(p).is_none() { 1 } else { 2 };
    let mut list: Vec<Party> = parties
        .iter()
        .filter(|p| !picked.contains(&p.name))
        .filter(|p| p.name.to_lowercase().contains(&needle))
        .cloned()
        .collect();
    list.sort_by_key(|p| rank(p));
    list
}

/// `applyMentionPick`: removes the `@query` token and adds the picked name as a mention.
pub fn apply_mention_pick(text: &str, mention: &MentionQuery, name: &str, mentions: &[String]) -> (String, usize, Vec<String>) {
    let end = (mention.start + 1 + mention.query.len()).min(text.len());
    let head = &text[..mention.start.min(text.len())];
    let tail = text[end..].strip_prefix(' ').unwrap_or(&text[end..]);
    let mut next = mentions.to_vec();
    if !next.iter().any(|m| m == name) {
        next.push(name.to_string());
    }
    (format!("{head}{tail}"), head.len(), next)
}

/// What `TeamComposer` posts as mentions: the leader's bot name becomes "leader".
pub fn post_mentions(mentions: &[String], parties: &[Party]) -> Vec<String> {
    let leader = parties.iter().find(|p| p.role == "leader").map(|p| p.name.as_str());
    mentions.iter().map(|m| if Some(m.as_str()) == leader { "leader".to_string() } else { m.clone() }).collect()
}

/// The hint under the composer.
pub fn handlers_hint(mentions: &[String]) -> String {
    if mentions.is_empty() { "Leader will handle this".into() } else { format!("{} will handle this", mentions.join(", ")) }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn party(name: &str, role: &str, status: &str, last_error: Option<&str>) -> Party {
        Party {
            name: name.into(),
            role: role.into(),
            status: status.into(),
            last_error: last_error.map(str::to_string),
            team_id: "t1".into(),
            ..Default::default()
        }
    }

    // team-mention-model.test.ts: "an @ opens a mention only at the start or after whitespace".
    #[test]
    fn an_at_opens_a_mention_only_at_the_start_or_after_whitespace() {
        let q = |start: usize, query: &str| Some(MentionQuery { start, query: query.into() });
        assert_eq!(find_mention_query("@", 1), q(0, ""));
        assert_eq!(find_mention_query("ask @rev", 8), q(4, "rev"));
        assert_eq!(find_mention_query("mail me@example.com", 19), None);
        assert_eq!(find_mention_query("@UI Pol", 7), q(0, "UI Pol"));
        assert_eq!(find_mention_query("@rev\ndone", 9), None);
        assert_eq!(find_mention_query("@review", 3), q(0, "re"));
    }

    // team-mention-model.test.ts: "candidates: leader first, then live members, then unavailable ones; name filter, no repeats".
    #[test]
    fn candidates_leader_first_then_live_members_then_unavailable_ones() {
        let parties = vec![
            party("impl", "member", "working", None),
            party("gone", "member", "stopped", None),
            party("lead", "leader", "idle", None),
            party("broke", "member", "failed", Some("Codex is not signed in\nRun codex login.")),
            party("reviewer", "member", "idle", None),
        ];
        let names = |list: Vec<Party>| list.into_iter().map(|p| p.name).collect::<Vec<_>>();
        assert_eq!(names(mention_candidates(&parties, "", &[])), ["lead", "impl", "reviewer", "gone", "broke"]);
        assert_eq!(names(mention_candidates(&parties, "RE", &[])), ["reviewer"]);
        assert_eq!(names(mention_candidates(&parties, "", &["impl".into(), "gone".into()])), ["lead", "reviewer", "broke"]);
        assert_eq!(
            parties.iter().map(mention_unavailable_reason).collect::<Vec<_>>(),
            [None, Some("stopped".into()), None, Some("failed: Codex is not signed in".into()), None]
        );
        assert_eq!(mention_unavailable_reason(&party("x", "member", "failed", None)), Some("failed".into()));
    }

    // team-mention-model.test.ts: "a pick removes the @token from the text and appends the mention".
    #[test]
    fn a_pick_removes_the_at_token_and_appends_the_mention() {
        let text = "please @rev check this";
        let mention = find_mention_query(text, 11).unwrap();
        assert_eq!(
            apply_mention_pick(text, &mention, "reviewer", &["impl".into()]),
            ("please check this".to_string(), 7, vec!["impl".to_string(), "reviewer".to_string()])
        );
    }

    // team-message.test.ts: "a report keeps its line breaks as markdown, and code fences stay untouched".
    #[test]
    fn a_report_keeps_its_line_breaks_and_code_fences_stay_untouched() {
        assert_eq!(
            team_body_markdown("Outcome: succeeded\nStatus: done\nFiles changed:\n- a.ts\n- b.ts\nRisks:\nnone\n\n```\nx\ny\n```"),
            "Outcome: succeeded  \nStatus: done  \nFiles changed:\n- a.ts\n- b.ts\n\nRisks:  \nnone\n\n```\nx\ny\n```"
        );
    }

    fn message(seq: u64, from: &str, to: &str, kind: &str, at: &str) -> TeamMessage {
        TeamMessage {
            team_id: "t1".into(),
            message_id: format!("m{seq}"),
            sequence: seq,
            from: from.into(),
            to: to.into(),
            kind: kind.into(),
            body: format!("body {seq}"),
            created_at: at.into(),
            ..Default::default()
        }
    }

    // GroupChatView.tsx (no TS test): rows by sequence; a row continues the previous one only for
    // the same sender and recipient, a plain unmentioned message, within two minutes.
    #[test]
    fn group_rows_order_by_sequence_and_group_consecutive_plain_messages() {
        let team = Team { team_id: "t1".into(), ..Default::default() };
        let parties = vec![party("chem", "leader", "idle", None), party("tester", "member", "working", None)];
        let mut mention = message(5, "user", "team", "message", "2026-12-20T10:03:30.000Z");
        mention.mentions = vec!["tester".into()];
        mention.pending_for = vec!["tester".into(), "leader".into()];
        let messages = vec![
            message(3, "leader", "tester", "message", "2026-12-20T10:01:00.000Z"),
            message(1, "leader", "tester", "assignment", "2026-12-20T10:00:00.000Z"),
            message(2, "leader", "tester", "message", "2026-12-20T10:00:30.000Z"),
            message(4, "leader", "tester", "message", "2026-12-20T10:03:30.000Z"),
            mention,
            message(6, "tester", "leader", "done", "2026-12-20T10:03:40.000Z"),
        ];
        let rows = group_rows(&team, &parties, &messages);
        assert_eq!(rows.iter().map(|r| r.message.sequence).collect::<Vec<_>>(), [1, 2, 3, 4, 5, 6]);
        assert_eq!(rows.iter().map(|r| r.continued).collect::<Vec<_>>(), [false, true, true, false, false, false]);
        assert_eq!(rows[0].sender, "chem");
        assert_eq!(rows[0].kind_label, Some("Task"));
        assert_eq!(rows[0].targets, ["tester"]);
        assert_eq!(rows[4].sender, "You");
        assert!(rows[4].from_user);
        assert_eq!(rows[4].targets, ["tester"]);
        assert_eq!(rows[4].pending.as_deref(), Some("Not delivered yet: tester, chem"));
        assert_eq!(rows[5].targets, ["chem"]);
        // An ended team shows no pending line.
        let ended = Team { ended_at: Some("2026-12-20T11:00:00.000Z".into()), ..team };
        assert!(group_rows(&ended, &parties, &messages)[4].pending.is_none());
    }

    // GroupChatView.tsx: partyStatusText / isStoppableParty / the Add bots list.
    #[test]
    fn party_status_stop_rules_and_addable_bots() {
        let reset = |_: i64| "3:00 PM".to_string();
        let lead = party("lead", "leader", "working", None);
        assert_eq!(party_status_text(&lead, &reset), None);
        assert_eq!(party_status_text(&party("m", "member", "working", None), &reset).as_deref(), Some("Running"));
        assert_eq!(party_status_text(&party("m", "member", "not started", None), &reset).as_deref(), Some("Not started"));
        let mut limited = lead.clone();
        limited.limited_until = Some("unknown".into());
        assert_eq!(party_status_text(&limited, &reset).as_deref(), Some("Hit limit"));
        limited.limited_until = Some("2026-12-20T15:00:00.000Z".into());
        assert_eq!(party_status_text(&limited, &reset).as_deref(), Some("Hit limit · resets 3:00 PM"));
        assert!(!is_stoppable_party(&lead));
        assert!(is_stoppable_party(&party("m", "member", "idle", None)));
        assert!(!is_stoppable_party(&party("m", "member", "failed", None)));

        let bot = |id: &str, temporary: bool| Bot { bot_id: id.into(), temporary, ..Default::default() };
        let mut member = party("m", "member", "idle", None);
        member.bot_id = "busy".into();
        let mut gone = party("g", "member", "stopped", None);
        gone.bot_id = "back".into();
        let addable = addable_bots(
            &[bot("lead", false), bot("busy", false), bot("back", false), bot("tmp", true), bot("free", false)],
            &[lead, member, gone],
            Some("lead"),
        );
        assert_eq!(addable.iter().map(|b| b.bot_id.as_str()).collect::<Vec<_>>(), ["back", "free"]);
    }

    // ConversationWorkspace.tsx (crew pill) and TeamComposerNotices.tsx (pending messages).
    #[test]
    fn crew_pill_and_pending_messages_follow_the_open_team() {
        let team = Team { team_id: "t1".into(), leader_thread_id: "lead-thread".into(), ..Default::default() };
        let mut member = party("tester", "member", "working", None);
        member.thread_id = Some("m-thread".into());
        let mut stopped = party("old", "member", "stopped", None);
        stopped.thread_id = Some("old-thread".into());
        let parties = vec![party("chem", "leader", "idle", None), member.clone(), stopped];
        let teams = vec![team.clone()];
        assert_eq!(open_team_of_thread(&teams, &parties, "lead-thread").map(|t| t.team_id.as_str()), Some("t1"));
        assert_eq!(open_team_of_thread(&teams, &parties, "m-thread").map(|t| t.team_id.as_str()), Some("t1"));
        assert!(open_team_of_thread(&teams, &parties, "other").is_none());
        assert_eq!(live_worker_count(&parties, "t1"), 1);
        assert!(live_party_of_thread(&teams, &parties, "old-thread").is_none());
        let ended = vec![Team { ended_at: Some("x".into()), ..team }];
        assert!(open_team_of_thread(&ended, &parties, "lead-thread").is_none());

        let mut waiting = message(2, "user", "team", "message", "2026-12-20T10:00:00.000Z");
        waiting.pending_for = vec!["tester".into()];
        let mut for_leader = message(1, "tester", "leader", "done", "2026-12-20T10:00:00.000Z");
        for_leader.pending_for = vec!["leader".into()];
        let messages = vec![waiting, for_leader];
        assert_eq!(pending_messages_for(&messages, &member).iter().map(|m| m.sequence).collect::<Vec<_>>(), [2]);
        assert_eq!(pending_messages_for(&messages, &parties[0]).iter().map(|m| m.sequence).collect::<Vec<_>>(), [1]);
        assert_eq!(pending_error_text("msg-1 is not pending for tester"), "That message is no longer waiting for this chat.");
        assert_eq!(post_mentions(&["chem".into(), "tester".into()], &parties), ["leader", "tester"]);
        assert_eq!(handlers_hint(&[]), "Leader will handle this");
    }
}
