//! The bot sidebar's pure view model, ported from
//! `packages/unified-chat-ui/src/bot-sidebar-model.ts` (`groupBotSidebar`,
//! `groupTeamSidebar`, `teamGroupTitle`, `teamSenderName`, `teamPartiesInOrder`,
//! `moveBotInSidebar`, `moveSectionInSidebar`, `dropSectionInSidebar`,
//! `isThreadUnread`), plus `threadState`, `isThreadActiveOrBlocked` and
//! `relativeTime` from `components/BotSidebar.tsx` and the chat accents of
//! `lib/chat-accent.ts`. A thread here is the host's [`ChatSummary`].

use std::collections::{HashMap, HashSet};

use noop_client::{
    host::{ChatSummary, SidebarData, parse_iso_ms},
    protocol::{Bot, Party, SidebarSection, SidebarState, Team, TeamMessage},
    summary::plain_text_preview,
};

#[derive(Clone, Debug)]
pub struct SidebarMember {
    pub thread: ChatSummary,
    pub party: Party,
}

#[derive(Clone, Debug)]
pub struct SidebarChat {
    pub thread: ChatSummary,
    pub title: String,
    pub unread: bool,
    pub archived: bool,
    pub members: Vec<SidebarMember>,
}

#[derive(Clone, Debug)]
pub struct BotEntry {
    pub bot: Bot,
    /// Newest first.
    pub chats: Vec<SidebarChat>,
    /// Newest chat activity, or the bot's createdAt when it has no chats.
    pub latest_at: String,
    pub unread: bool,
    pub hidden: bool,
    /// Search matched one of its chats, so the bot shows expanded.
    pub force_expanded: bool,
}

#[derive(Clone, Debug)]
pub struct ArchivedChat {
    pub thread: ChatSummary,
    pub bot_id: String,
    pub title: String,
    pub archived_at: String,
}

#[derive(Clone, Debug, Default)]
pub struct SidebarGroups {
    pub pinned: Vec<BotEntry>,
    pub sections: Vec<(SidebarSection, Vec<BotEntry>)>,
    pub unassigned: Vec<BotEntry>,
    /// Every archived chat, newest archive first.
    pub archived: Vec<ArchivedChat>,
}

#[derive(Clone, Debug)]
pub struct TeamGroup {
    pub team: Team,
    pub leader_thread: ChatSummary,
    pub title: String,
    /// Leader first, then members in the order they joined.
    pub parties: Vec<Party>,
    /// The open threads of the leader and the members, for the busy state.
    pub party_threads: Vec<ChatSummary>,
    /// "<sender>: <first line>" of the latest team message, or "".
    pub preview: String,
    /// The latest message's createdAt, else the team's createdAt.
    pub latest_at: String,
}

/// `threadActivityAt`.
pub fn thread_activity_at(thread: &ChatSummary) -> &str {
    &thread.activity_at
}

/// `isThreadUnread`: the chat moved after the user last viewed it. A chat never viewed in
/// this sidebar is read; a host without read state supplies `unread` itself.
pub fn is_thread_unread(thread: &ChatSummary, last_viewed_at: &HashMap<String, String>) -> bool {
    match last_viewed_at.get(&thread.thread_id) {
        None => thread.unread,
        Some(viewed) => parse_iso_ms(&thread.activity_at).is_some_and(|at| at > parse_iso_ms(viewed).unwrap_or(0)),
    }
}

/// The text search matches besides the title (`thread.preview`).
fn search_preview(thread: &ChatSummary) -> &str {
    if thread.thread_preview.is_empty() { &thread.preview } else { &thread.thread_preview }
}

pub struct GroupInput<'a> {
    pub bots: &'a [Bot],
    pub threads: &'a [ChatSummary],
    pub parties: &'a [Party],
    pub teams: &'a [Team],
    pub state: &'a SidebarState,
    pub title_of: &'a dyn Fn(&ChatSummary) -> String,
    pub query: &'a str,
}

/// `groupBotSidebar`: members nest under their leader chat; each bot (not hidden) goes to
/// Pinned, its section or Unassigned.
pub fn group_bot_sidebar(input: &GroupInput) -> SidebarGroups {
    let state = input.state;
    let query = input.query.trim().to_lowercase();
    let bot_ids: HashSet<&str> = input.bots.iter().map(|b| b.bot_id.as_str()).collect();
    let open: Vec<&ChatSummary> = input.threads.iter().filter(|t| t.state != "closed").collect();
    let open_ids: HashSet<&str> = open.iter().map(|t| t.thread_id.as_str()).collect();
    let thread_by_id: HashMap<&str, &ChatSummary> = open.iter().map(|t| (t.thread_id.as_str(), *t)).collect();

    let leader_by_team: HashMap<&str, &str> =
        input.teams.iter().map(|t| (t.team_id.as_str(), t.leader_thread_id.as_str())).collect();
    let mut members_by_leader: HashMap<&str, Vec<SidebarMember>> = HashMap::new();
    let mut member_ids: HashSet<&str> = HashSet::new();
    for party in input.parties {
        let Some(thread_id) = party.thread_id.as_deref().filter(|_| party.role == "member") else { continue };
        let Some(leader) = leader_by_team.get(party.team_id.as_str()).copied() else { continue };
        member_ids.insert(thread_id);
        let Some(thread) = thread_by_id.get(thread_id) else { continue };
        // A member follows its leader chat: hidden when the leader is archived or gone.
        if !open_ids.contains(leader) || state.archived_thread_ids.contains_key(leader) {
            continue;
        }
        members_by_leader.entry(leader).or_default().push(SidebarMember { thread: (*thread).clone(), party: party.clone() });
    }

    let mut chats_by_bot: HashMap<&str, Vec<SidebarChat>> = HashMap::new();
    let mut archived = Vec::new();
    for thread in &open {
        if member_ids.contains(thread.thread_id.as_str()) || !bot_ids.contains(thread.bot_id.as_str()) {
            continue;
        }
        let title = (input.title_of)(thread);
        let archived_at = state.archived_thread_ids.get(&thread.thread_id);
        if let Some(at) = archived_at {
            archived.push(ArchivedChat {
                thread: (*thread).clone(),
                bot_id: thread.bot_id.clone(),
                title: title.clone(),
                archived_at: at.clone(),
            });
            if query.is_empty() {
                continue;
            }
        }
        chats_by_bot.entry(thread.bot_id.as_str()).or_default().push(SidebarChat {
            unread: archived_at.is_none() && is_thread_unread(thread, &state.last_viewed_at),
            archived: archived_at.is_some(),
            members: members_by_leader.remove(thread.thread_id.as_str()).unwrap_or_default(),
            thread: (*thread).clone(),
            title,
        });
    }
    archived.sort_by(|a, b| b.archived_at.cmp(&a.archived_at));

    let hidden: HashSet<&str> = state.hidden_bot_ids.iter().map(String::as_str).collect();
    // A section whose name matches the search shows all of its bots.
    let in_matching_section: HashSet<&str> = if query.is_empty() {
        HashSet::new()
    } else {
        state
            .sections
            .iter()
            .filter(|s| s.name.to_lowercase().contains(&query))
            .flat_map(|s| s.bot_ids.iter().map(String::as_str))
            .collect()
    };
    let mut entries: HashMap<&str, BotEntry> = HashMap::new();
    for bot in input.bots {
        let is_hidden = hidden.contains(bot.bot_id.as_str());
        if is_hidden && query.is_empty() {
            continue;
        }
        let section_match = !is_hidden && in_matching_section.contains(bot.bot_id.as_str());
        let mut chats = chats_by_bot.remove(bot.bot_id.as_str()).unwrap_or_default();
        chats.sort_by(|a, b| b.thread.activity_at.cmp(&a.thread.activity_at));
        let mut force_expanded = false;
        if !query.is_empty() && !section_match {
            if !bot.name.to_lowercase().contains(&query) {
                chats.retain(|c| format!("{}\n{}", c.title, search_preview(&c.thread)).to_lowercase().contains(&query));
                if chats.is_empty() {
                    continue;
                }
                force_expanded = true;
            }
        } else {
            chats.retain(|c| !c.archived);
        }
        let live = chats.iter().find(|c| !c.archived);
        entries.insert(
            bot.bot_id.as_str(),
            BotEntry {
                latest_at: live.map_or_else(|| bot.created_at.clone(), |c| c.thread.activity_at.clone()),
                unread: chats.iter().any(|c| !c.archived && c.unread),
                hidden: is_hidden,
                force_expanded,
                bot: bot.clone(),
                chats,
            },
        );
    }

    let mut take = |ids: &[String]| ids.iter().filter_map(|id| entries.remove(id.as_str())).collect::<Vec<_>>();
    let pinned = take(&state.pinned_bot_ids);
    let sections: Vec<(SidebarSection, Vec<BotEntry>)> = state
        .sections
        .iter()
        .map(|s| (s.clone(), take(&s.bot_ids)))
        .filter(|(_, bots)| query.is_empty() || !bots.is_empty())
        .collect();
    let mut unassigned: Vec<BotEntry> = entries.into_values().collect();
    unassigned.sort_by(|a, b| b.latest_at.cmp(&a.latest_at).then_with(|| a.bot.name.cmp(&b.bot.name)));
    SidebarGroups { pinned, sections, unassigned, archived }
}

/// `teamSenderName`.
pub fn team_sender_name(from: &str, parties: &[Party]) -> String {
    match from {
        "user" => "You".into(),
        "leader" => parties.iter().find(|p| p.role == "leader").map_or_else(|| "Leader".into(), |p| p.name.clone()),
        other => other.into(),
    }
}

/// `teamPartiesInOrder`: leader first, then members in the order they joined.
pub fn team_parties_in_order(parties: &[Party], team_id: &str) -> Vec<Party> {
    let mut list: Vec<Party> = parties.iter().filter(|p| p.team_id == team_id).cloned().collect();
    list.sort_by(|a, b| {
        if a.role == b.role {
            a.created_at.cmp(&b.created_at)
        } else if a.role == "leader" {
            std::cmp::Ordering::Less
        } else {
            std::cmp::Ordering::Greater
        }
    });
    list
}

/// `teamGroupTitle`: the rename, else the generated title, else the deduplicated party names.
pub fn team_group_title(
    team_id: &str,
    parties: &[Party],
    group_titles: &HashMap<String, String>,
    auto_titles: &HashMap<String, String>,
) -> String {
    if let Some(t) = group_titles.get(team_id).filter(|t| !t.is_empty()) {
        return t.clone();
    }
    if let Some(t) = auto_titles.get(team_id).filter(|t| !t.is_empty()) {
        return t.clone();
    }
    let mut seen = HashSet::new();
    parties.iter().filter(|p| seen.insert(p.name.as_str())).map(|p| p.name.as_str()).collect::<Vec<_>>().join(", ")
}

/// `groupTeamSidebar`: one group per team with an open, unarchived leader chat and at least
/// one member; newest activity first. A query matches the title or a party name.
pub fn group_team_sidebar(
    teams: &[Team],
    parties: &[Party],
    messages: &[TeamMessage],
    threads: &[ChatSummary],
    state: &SidebarState,
    auto_titles: &HashMap<String, String>,
    query: &str,
) -> Vec<TeamGroup> {
    let query = query.trim().to_lowercase();
    let thread_by_id: HashMap<&str, &ChatSummary> =
        threads.iter().filter(|t| t.state != "closed").map(|t| (t.thread_id.as_str(), t)).collect();
    let mut groups = Vec::new();
    for team in teams {
        let Some(leader) = thread_by_id.get(team.leader_thread_id.as_str()) else { continue };
        if state.archived_thread_ids.contains_key(&team.leader_thread_id) {
            continue;
        }
        let team_parties = team_parties_in_order(parties, &team.team_id);
        if !team_parties.iter().any(|p| p.role == "member") {
            continue;
        }
        let title = team_group_title(&team.team_id, &team_parties, &state.group_titles, auto_titles);
        if !query.is_empty()
            && !std::iter::once(&title).chain(team_parties.iter().map(|p| &p.name)).any(|t| t.to_lowercase().contains(&query))
        {
            continue;
        }
        let last = messages.iter().filter(|m| m.team_id == team.team_id).max_by_key(|m| m.sequence);
        let mut party_threads: Vec<ChatSummary> = team_parties
            .iter()
            .filter_map(|p| p.thread_id.as_deref().and_then(|id| thread_by_id.get(id)).map(|t| (*t).clone()))
            .collect();
        if !party_threads.iter().any(|t| t.thread_id == leader.thread_id) {
            party_threads.insert(0, (*leader).clone());
        }
        groups.push(TeamGroup {
            preview: last.map_or_else(String::new, |m| {
                let first = m.body.trim_start().split('\n').next().unwrap_or("");
                format!("{}: {}", team_sender_name(&m.from, &team_parties), plain_text_preview(first))
            }),
            latest_at: last.map_or_else(|| team.created_at.clone(), |m| m.created_at.clone()),
            team: team.clone(),
            leader_thread: (*leader).clone(),
            title,
            parties: team_parties,
            party_threads,
        });
    }
    groups.sort_by(|a, b| b.latest_at.cmp(&a.latest_at));
    groups
}

/// Where a moved item goes relative to a row.
#[derive(Clone, Debug)]
pub struct DropAnchor {
    pub id: String,
    pub after: bool,
}

#[derive(Clone, Debug)]
pub enum BotTarget {
    Pinned(Option<DropAnchor>),
    Section(String, Option<DropAnchor>),
    Unassigned,
}

fn insert_at(list: &[String], id: &str, anchor: Option<&DropAnchor>) -> Vec<String> {
    let mut next = list.to_vec();
    let at = anchor.and_then(|a| next.iter().position(|x| *x == a.id));
    let ix = match (at, anchor) {
        (Some(at), Some(a)) => at + usize::from(a.after),
        _ => next.len(),
    };
    next.insert(ix, id.to_string());
    next
}

/// `moveBotInSidebar`: a bot in exactly one place; dropped on itself it stays.
pub fn move_bot_in_sidebar(state: &SidebarState, bot_id: &str, target: &BotTarget) -> (Vec<String>, Vec<SidebarSection>) {
    let anchor = match target {
        BotTarget::Pinned(a) | BotTarget::Section(_, a) => a.as_ref(),
        BotTarget::Unassigned => None,
    };
    if anchor.is_some_and(|a| a.id == bot_id) {
        return (state.pinned_bot_ids.clone(), state.sections.clone());
    }
    let pinned: Vec<String> = state.pinned_bot_ids.iter().filter(|id| *id != bot_id).cloned().collect();
    let mut sections: Vec<SidebarSection> = state
        .sections
        .iter()
        .map(|s| SidebarSection { bot_ids: s.bot_ids.iter().filter(|id| *id != bot_id).cloned().collect(), ..s.clone() })
        .collect();
    match target {
        BotTarget::Pinned(_) => (insert_at(&pinned, bot_id, anchor), sections),
        BotTarget::Section(section_id, _) => {
            for s in &mut sections {
                if s.id == *section_id {
                    s.bot_ids = insert_at(&s.bot_ids, bot_id, anchor);
                }
            }
            (pinned, sections)
        }
        BotTarget::Unassigned => (pinned, sections),
    }
}

/// `moveSectionInSidebar`: `to_index` is an index in the order without the moved section.
pub fn move_section_in_sidebar(sections: &[SidebarSection], section_id: &str, to_index: isize) -> Vec<SidebarSection> {
    let mut next = sections.to_vec();
    let Some(from) = next.iter().position(|s| s.id == section_id) else { return next };
    let moved = next.remove(from);
    let ix = to_index.clamp(0, next.len() as isize) as usize;
    next.insert(ix, moved);
    next
}

/// `dropSectionInSidebar`.
pub fn drop_section_in_sidebar(sections: &[SidebarSection], section_id: &str, anchor: &DropAnchor) -> Vec<SidebarSection> {
    if anchor.id == section_id || !sections.iter().any(|s| s.id == section_id) {
        return sections.to_vec();
    }
    let rest: Vec<String> = sections.iter().filter(|s| s.id != section_id).map(|s| s.id.clone()).collect();
    insert_at(&rest, section_id, Some(anchor))
        .iter()
        .filter_map(|id| sections.iter().find(|s| s.id == *id).cloned())
        .collect()
}

/// `threadState` (BotSidebar): the chat row's state line, or None.
pub fn thread_state(thread: &ChatSummary, worker: Option<&Party>) -> Option<&'static str> {
    let has = |b: &str| thread.blockers.iter().any(|x| x == b);
    if has("approval") {
        return Some("Approval required");
    }
    if has("userInput") {
        return Some("Input required");
    }
    if thread.state == "active" || worker.is_some_and(|w| w.status == "working") {
        return Some("Running");
    }
    if thread.state == "systemError" {
        return Some("Needs attention");
    }
    match thread.last_turn_status.as_str() {
        "failed" => Some("Failed"),
        "interrupted" => Some("Interrupted"),
        "cancelled" => Some("Cancelled"),
        _ => None,
    }
}

/// `isThreadActiveOrBlocked`.
pub fn is_thread_active_or_blocked(thread: &ChatSummary, worker: Option<&Party>) -> bool {
    matches!(thread.state.as_str(), "active" | "systemError")
        || !thread.blockers.is_empty()
        || worker.is_some_and(|w| w.status == "starting" || w.status == "working")
        || thread.open_turn
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Busy {
    Running,
    Blocked,
}

/// `threadsBusyState`: waiting on the user wins over running.
pub fn threads_busy_state<'a>(
    threads: impl IntoIterator<Item = &'a ChatSummary>,
    worker_by_thread: &HashMap<String, Party>,
) -> Option<Busy> {
    let mut running = false;
    for thread in threads {
        match thread_state(thread, worker_by_thread.get(&thread.thread_id)) {
            Some("Approval required" | "Input required") => return Some(Busy::Blocked),
            Some("Running") => running = true,
            _ => {}
        }
    }
    running.then_some(Busy::Running)
}

/// `botBusyState`: the bot's live chats and their members.
pub fn bot_busy_state(entry: &BotEntry, worker_by_thread: &HashMap<String, Party>) -> Option<Busy> {
    threads_busy_state(
        entry.chats.iter().filter(|c| !c.archived).flat_map(|c| std::iter::once(&c.thread).chain(c.members.iter().map(|m| &m.thread))),
        worker_by_thread,
    )
}

/// `relativeTime`: now, 5m, 3h, 2d, else the month and day.
pub fn relative_time(iso: &str, now_ms: i64) -> String {
    let Some(at) = parse_iso_ms(iso) else { return String::new() };
    let minutes = (now_ms - at).div_euclid(60_000);
    match minutes {
        m if m < 1 => "now".into(),
        m if m < 60 => format!("{m}m"),
        m if m < 24 * 60 => format!("{}h", m / 60),
        m if m < 7 * 24 * 60 => format!("{}d", m / (24 * 60)),
        _ => {
            const MONTHS: [&str; 12] = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
            let month: usize = iso.get(5..7).and_then(|m| m.parse().ok()).unwrap_or(1);
            let day: u32 = iso.get(8..10).and_then(|d| d.parse().ok()).unwrap_or(0);
            format!("{} {day}", MONTHS[month.clamp(1, 12) - 1])
        }
    }
}

/// `CHAT_ACCENTS`: (id, base, accent, bubble).
pub const CHAT_ACCENTS: [(&str, u32, u32, u32); 9] = [
    ("violet", 0x956ff5, 0x8966e1, 0x7d5bd1),
    ("blue", 0x4a90f7, 0x3f82e8, 0x3473d6),
    ("teal", 0x4fb7a9, 0x3aa596, 0x2f9284),
    ("green", 0x50c07c, 0x3fae6b, 0x33995c),
    ("amber", 0xec9e37, 0xe08f26, 0xcc7f1c),
    ("orange", 0xf27c30, 0xe86e22, 0xd6611a),
    ("coral", 0xef6a5b, 0xe0584a, 0xc83d2e),
    ("pink", 0xe868a2, 0xdc5a95, 0xc94b84),
    ("graphite", 0x7a7e86, 0x63676e, 0x52565c),
];

/// `defaultChatAccentForThread`: a stable accent per thread id (JS string hash on UTF-16 units).
pub fn chat_accent(thread_id: &str) -> (&'static str, u32, u32, u32) {
    let mut hash: i32 = 0;
    for unit in thread_id.encode_utf16() {
        hash = hash.wrapping_mul(31).wrapping_add(unit as i32);
    }
    CHAT_ACCENTS[(hash.unsigned_abs() as usize) % CHAT_ACCENTS.len()]
}

/// What the app holds for the sidebar: the host's data, its layout state (patched
/// locally first, as `useSidebarState` does), the search, and the derived groups.
#[derive(Clone, Debug, Default)]
pub struct Sidebar {
    pub bots: Vec<Bot>,
    pub chats: Vec<ChatSummary>,
    pub teams: Vec<Team>,
    pub parties: Vec<Party>,
    pub team_messages: Vec<TeamMessage>,
    pub group_auto_titles: HashMap<String, String>,
    pub state: SidebarState,
    pub query: String,
    pub groups: SidebarGroups,
    pub team_groups: Vec<TeamGroup>,
    /// Member parties by thread: they drive their thread's state.
    pub worker_by_thread: HashMap<String, Party>,
    /// Wall clock at the last build (ms since the epoch), for relative times.
    pub now_ms: i64,
    /// Bot folders that could not be read, for the Bots page.
    pub bot_problems: Vec<noop_client::protocol::BotProblem>,
    /// What only the Canvas reads.
    pub canvas: CanvasData,
}

/// The Canvas fields of [`SidebarData`].
#[derive(Clone, Debug, Default)]
pub struct CanvasData {
    pub recaps: HashMap<String, noop_client::host::RecapRecord>,
    pub generating: HashSet<String>,
    pub lineage: HashMap<String, noop_client::protocol::LineageRecord>,
    pub projects: Vec<noop_client::host::CanvasProject>,
    pub active_project_id: Option<String>,
    pub driver_id: Option<String>,
}

impl Sidebar {
    pub fn build(data: SidebarData, now_ms: i64) -> Self {
        let state = SidebarState {
            sections: data.sections,
            pinned_bot_ids: data.pinned_bot_ids,
            hidden_bot_ids: data.hidden_bot_ids,
            expanded_bot_ids: data.expanded_bot_ids,
            archived_thread_ids: data.archived_thread_ids,
            last_viewed_at: data.last_viewed_at,
            thread_titles: data.thread_titles,
            group_titles: data.group_titles,
        };
        let mut sidebar = Self {
            bots: data.bots,
            chats: data.chats,
            teams: data.teams,
            parties: data.parties,
            team_messages: data.team_messages,
            group_auto_titles: data.group_auto_titles,
            bot_problems: data.bot_problems,
            canvas: CanvasData {
                recaps: data.recaps,
                generating: data.generating_recap_ids.into_iter().collect(),
                lineage: data.lineage,
                projects: data.projects,
                active_project_id: data.active_project_id,
                driver_id: data.driver_id,
            },
            state,
            now_ms,
            ..Default::default()
        };
        sidebar.regroup();
        sidebar
    }

    /// Replaces the host data, keeping the search.
    pub fn reload(&mut self, data: SidebarData, now_ms: i64) {
        let query = std::mem::take(&mut self.query);
        *self = Self::build(data, now_ms);
        self.query = query;
        self.regroup();
    }

    /// `titleOf`: the user's rename, else the host's title.
    pub fn title_of(&self, thread: &ChatSummary) -> String {
        self.state.thread_titles.get(&thread.thread_id).cloned().unwrap_or_else(|| thread.title.clone())
    }

    /// Recomputes the groups from the data, the state and the search (in memory, no host calls).
    pub fn regroup(&mut self) {
        let titles = self.state.thread_titles.clone();
        let title_of = move |t: &ChatSummary| titles.get(&t.thread_id).cloned().unwrap_or_else(|| t.title.clone());
        self.groups = group_bot_sidebar(&GroupInput {
            bots: &self.bots,
            threads: &self.chats,
            parties: &self.parties,
            teams: &self.teams,
            state: &self.state,
            title_of: &title_of,
            query: &self.query,
        });
        self.team_groups = group_team_sidebar(
            &self.teams,
            &self.parties,
            &self.team_messages,
            &self.chats,
            &self.state,
            &self.group_auto_titles,
            &self.query,
        );
        self.worker_by_thread = self
            .parties
            .iter()
            .filter(|p| p.role == "member")
            .filter_map(|p| p.thread_id.clone().map(|id| (id, p.clone())))
            .collect();
    }

    pub fn entries(&self) -> impl Iterator<Item = &BotEntry> {
        self.groups.pinned.iter().chain(self.groups.sections.iter().flat_map(|(_, b)| b)).chain(&self.groups.unassigned)
    }

    pub fn bot(&self, bot_id: &str) -> Option<&Bot> {
        self.bots.iter().find(|b| b.bot_id == bot_id)
    }

    pub fn chat(&self, thread_id: &str) -> Option<&ChatSummary> {
        self.chats.iter().find(|c| c.thread_id == thread_id)
    }

    /// The bot a thread runs as.
    pub fn bot_of_thread(&self, thread_id: &str) -> Option<&Bot> {
        self.chat(thread_id).and_then(|c| self.bot(&c.bot_id))
    }

    /// `selectedBotId`: the bot row that lists the thread as a chat or a member.
    pub fn row_bot_of_thread(&self, thread_id: &str) -> Option<&str> {
        self.entries()
            .find(|e| e.chats.iter().any(|c| c.thread.thread_id == thread_id || c.members.iter().any(|m| m.thread.thread_id == thread_id)))
            .map(|e| e.bot.bot_id.as_str())
    }

    pub fn is_expanded(&self, bot_id: &str) -> bool {
        self.state.expanded_bot_ids.iter().any(|id| id == bot_id)
    }

    /// (bot rows, chat rows) shown now.
    pub fn visible_counts(&self) -> (usize, usize) {
        let open = self
            .groups
            .pinned
            .iter()
            .chain(self.groups.sections.iter().filter(|(s, _)| !s.collapsed || !self.query.is_empty()).flat_map(|(_, b)| b))
            .chain(&self.groups.unassigned);
        let (mut bots, mut chats) = (0, 0);
        for entry in open {
            bots += 1;
            let expandable = entry.chats.len() > 1 || entry.force_expanded;
            if entry.force_expanded || (expandable && self.is_expanded(&entry.bot.bot_id)) {
                chats += entry.chats.len();
            }
        }
        (bots, chats)
    }

    pub fn relative_time(&self, iso: &str) -> String {
        relative_time(iso, self.now_ms)
    }

    /// Counts for the snapshot report and the browser stats.
    pub fn report(&self) -> serde_json::Value {
        let group = |name: &str, bots: &[BotEntry]| {
            serde_json::json!({
                "name": name,
                "bots": bots.len(),
                "chats": bots.iter().map(|b| b.chats.len()).sum::<usize>(),
                "unreadBots": bots.iter().filter(|b| b.unread).count(),
            })
        };
        let mut groups = vec![group("Pinned", &self.groups.pinned)];
        groups.extend(self.groups.sections.iter().map(|(s, bots)| group(&s.name, bots)));
        groups.push(group("Unassigned", &self.groups.unassigned));
        let (bot_rows, chat_rows) = self.visible_counts();
        serde_json::json!({
            "groups": groups,
            "teamGroups": self.team_groups.iter().map(|g| g.title.clone()).collect::<Vec<_>>(),
            "archived": self.groups.archived.len(),
            "botRowsShown": bot_rows,
            "chatRowsShown": chat_rows,
            "chatsInModel": self.entries().map(|b| b.chats.len()).sum::<usize>(),
            "expandedBots": self.state.expanded_bot_ids.len(),
            "query": self.query,
        })
    }
}

#[cfg(test)]
mod tests {
    //! Mirrors `packages/unified-chat-ui/src/bot-sidebar-model.test.ts`, test by test.
    use super::*;
    use noop_client::{protocol::Thread, summary::team_message_banner};
    use serde_json::json;

    fn bots() -> Vec<Bot> {
        [("noop", "Noop", "2026-11-01"), ("chem", "chemistry", "2026-11-02"), ("reviewer", "reviewer", "2026-11-03"), ("stem", "stemina", "2026-11-04")]
            .iter()
            .map(|(id, name, day)| Bot { bot_id: id.to_string(), name: name.to_string(), created_at: format!("{day}T00:00:00Z"), ..Default::default() })
            .collect()
    }

    fn thread(id: &str, bot: &str, at: &str, preview: &str, state: &str) -> ChatSummary {
        ChatSummary {
            thread_id: id.into(),
            bot_id: bot.into(),
            activity_at: at.into(),
            thread_preview: preview.into(),
            state: state.into(),
            title: if preview.is_empty() { "New thread".into() } else { preview.into() },
            ..Default::default()
        }
    }

    fn party(team: &str, name: &str, role: &str, thread: Option<&str>, at: &str) -> Party {
        Party {
            team_id: team.into(),
            name: name.into(),
            role: role.into(),
            thread_id: thread.map(str::to_string),
            created_at: at.into(),
            ..Default::default()
        }
    }

    fn section(id: &str, name: &str, collapsed: bool, bots: &[&str]) -> SidebarSection {
        SidebarSection { id: id.into(), name: name.into(), collapsed, bot_ids: bots.iter().map(|s| s.to_string()).collect() }
    }

    fn map(pairs: &[(&str, &str)]) -> HashMap<String, String> {
        pairs.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect()
    }

    fn group(state: SidebarState, query: &str) -> SidebarGroups {
        let threads = vec![
            thread("leader", "chem", "2026-11-20T02:00:00Z", "Bot sidebar design", "idle"),
            thread("member", "reviewer", "2026-11-20T02:05:00Z", "", "idle"),
            thread("mine", "reviewer", "2026-11-20T01:00:00Z", "", "idle"),
            thread("unmapped", "", "2026-11-19T00:00:00Z", "", "idle"),
            thread("gone", "deleted-bot", "2026-11-18T00:00:00Z", "", "idle"),
            thread("old", "chem", "2026-11-17T00:00:00Z", "archived tutoring ledger", "idle"),
            thread("closed", "", "2026-11-20T03:00:00Z", "", "closed"),
        ];
        let parties = vec![party("t1", "", "leader", Some("leader"), ""), party("t1", "", "member", Some("member"), "")];
        let teams = vec![Team { team_id: "t1".into(), leader_thread_id: "leader".into(), ..Default::default() }];
        let title_of = |t: &ChatSummary| if t.thread_preview.is_empty() { "New thread".into() } else { t.thread_preview.clone() };
        group_bot_sidebar(&GroupInput {
            bots: &bots(),
            threads: &threads,
            parties: &parties,
            teams: &teams,
            state: &state,
            title_of: &title_of,
            query,
        })
    }

    fn ids(entries: &[BotEntry]) -> Vec<&str> {
        entries.iter().map(|e| e.bot.bot_id.as_str()).collect()
    }

    #[test]
    fn group_bot_sidebar_nests_members_under_the_leader_chat_and_places_bots() {
        let groups = group(
            SidebarState {
                pinned_bot_ids: vec!["stem".into()],
                sections: vec![section("s1", "Medical", false, &["chem", "stem"])],
                archived_thread_ids: map(&[("old", "2026-11-20T00:00:00Z")]),
                last_viewed_at: map(&[("leader", "2026-11-20T01:00:00Z"), ("mine", "2026-11-20T01:00:00Z")]),
                ..Default::default()
            },
            "",
        );
        assert_eq!(ids(&groups.pinned), ["stem"]);
        assert_eq!(groups.sections.iter().map(|(_, b)| ids(b)).collect::<Vec<_>>(), [vec!["chem"]]);
        // Unassigned by latest activity: reviewer (01:00) before noop (no chats, created 11-01).
        assert_eq!(ids(&groups.unassigned), ["reviewer", "noop"]);
        let chem = &groups.sections[0].1[0];
        assert_eq!(chem.chats.iter().map(|c| c.thread.thread_id.as_str()).collect::<Vec<_>>(), ["leader"]);
        assert_eq!(chem.chats[0].members.iter().map(|m| m.thread.thread_id.as_str()).collect::<Vec<_>>(), ["member"]);
        assert!(chem.unread);
        // The recruited bot does not list the member thread among its own chats.
        let reviewer = &groups.unassigned[0];
        assert_eq!(reviewer.chats.iter().map(|c| c.thread.thread_id.as_str()).collect::<Vec<_>>(), ["mine"]);
        assert!(!reviewer.unread);
        // Unmapped threads and threads of deleted bots are not attributed to any bot.
        assert!(groups.unassigned[1].chats.is_empty());
        assert_eq!(groups.archived.iter().map(|a| (a.thread.thread_id.as_str(), a.bot_id.as_str())).collect::<Vec<_>>(), [("old", "chem")]);
    }

    #[test]
    fn group_bot_sidebar_hides_hidden_bots_and_archived_leaders_members_search_finds_them() {
        let plain = group(
            SidebarState {
                hidden_bot_ids: vec!["reviewer".into()],
                archived_thread_ids: map(&[("leader", "2026-11-20T00:00:00Z")]),
                ..Default::default()
            },
            "",
        );
        assert!(!plain.unassigned.iter().chain(&plain.pinned).any(|e| e.bot.bot_id == "reviewer"));
        let chem = plain.unassigned.iter().find(|e| e.bot.bot_id == "chem").unwrap();
        assert_eq!(chem.chats.iter().map(|c| c.thread.thread_id.as_str()).collect::<Vec<_>>(), ["old"]);

        let searched = group(
            SidebarState {
                hidden_bot_ids: vec!["reviewer".into()],
                archived_thread_ids: map(&[("old", "2026-11-20T00:00:00Z")]),
                ..Default::default()
            },
            "tutoring",
        );
        assert_eq!(ids(&searched.unassigned), ["chem"]);
        let found = &searched.unassigned[0];
        assert!(found.force_expanded);
        assert_eq!(found.chats.iter().map(|c| (c.thread.thread_id.as_str(), c.archived)).collect::<Vec<_>>(), [("old", true)]);

        let by_name = group(SidebarState { hidden_bot_ids: vec!["reviewer".into()], ..Default::default() }, "review");
        assert_eq!(by_name.unassigned.iter().map(|e| (e.bot.bot_id.as_str(), e.hidden)).collect::<Vec<_>>(), [("reviewer", true)]);
    }

    fn section_bots(sections: &[SidebarSection]) -> Vec<Vec<&str>> {
        sections.iter().map(|s| s.bot_ids.iter().map(String::as_str).collect()).collect()
    }

    #[test]
    fn move_bot_in_sidebar_keeps_a_bot_in_exactly_one_place() {
        let state = SidebarState {
            pinned_bot_ids: vec!["a".into()],
            sections: vec![section("s1", "One", false, &["b", "c"]), section("s2", "Two", true, &[])],
            ..Default::default()
        };
        let anchor = |id: &str, after| Some(DropAnchor { id: id.into(), after });
        let (pinned, sections) = move_bot_in_sidebar(&state, "a", &BotTarget::Section("s1".into(), anchor("c", false)));
        assert!(pinned.is_empty());
        assert_eq!(section_bots(&sections), [vec!["b", "a", "c"], vec![]]);
        let state2 = SidebarState { pinned_bot_ids: pinned, sections, ..Default::default() };
        let (pinned, sections) = move_bot_in_sidebar(&state2, "c", &BotTarget::Pinned(None));
        assert_eq!(pinned, ["c"]);
        assert_eq!(section_bots(&sections), [vec!["b", "a"], vec![]]);
        let state3 = SidebarState { pinned_bot_ids: pinned, sections, ..Default::default() };
        let (_, sections) = move_bot_in_sidebar(&state3, "b", &BotTarget::Unassigned);
        assert_eq!(section_bots(&sections), [vec!["a"], vec![]]);
        assert_eq!(move_section_in_sidebar(&state.sections, "s2", 0).iter().map(|s| s.id.as_str()).collect::<Vec<_>>(), ["s2", "s1"]);
    }

    #[test]
    fn move_bot_in_sidebar_drops_before_or_after_the_row_in_both_directions() {
        let state = SidebarState {
            pinned_bot_ids: vec!["p1".into(), "p2".into()],
            sections: vec![section("s1", "One", false, &["a", "b", "c", "d"])],
            ..Default::default()
        };
        let order = |anchor: &str, after: bool, bot: &str| {
            let target = BotTarget::Section("s1".into(), Some(DropAnchor { id: anchor.into(), after }));
            move_bot_in_sidebar(&state, bot, &target).1[0].bot_ids.clone()
        };
        assert_eq!(order("b", true, "a"), ["b", "a", "c", "d"]);
        assert_eq!(order("b", false, "a"), ["a", "b", "c", "d"]);
        assert_eq!(order("d", true, "a"), ["b", "c", "d", "a"]);
        assert_eq!(order("b", false, "d"), ["a", "d", "b", "c"]);
        assert_eq!(order("c", true, "c"), ["a", "b", "c", "d"]);
        let target = BotTarget::Pinned(Some(DropAnchor { id: "p2".into(), after: true }));
        assert_eq!(move_bot_in_sidebar(&state, "p1", &target).0, ["p2", "p1"]);
    }

    #[test]
    fn drop_section_in_sidebar_moves_a_section_before_or_after_another() {
        let sections: Vec<SidebarSection> = ["s1", "s2", "s3"].iter().map(|id| section(id, id, false, &[])).collect();
        let ids = |anchor: &str, after: bool, moving: &str| {
            drop_section_in_sidebar(&sections, moving, &DropAnchor { id: anchor.into(), after })
                .iter()
                .map(|s| s.id.clone())
                .collect::<Vec<_>>()
        };
        assert_eq!(ids("s2", true, "s1"), ["s2", "s1", "s3"]);
        assert_eq!(ids("s3", true, "s1"), ["s2", "s3", "s1"]);
        assert_eq!(ids("s1", false, "s3"), ["s3", "s1", "s2"]);
        assert_eq!(ids("s2", false, "s2"), ["s1", "s2", "s3"]);
        assert_eq!(move_section_in_sidebar(&sections, "s1", 1).iter().map(|s| s.id.as_str()).collect::<Vec<_>>(), ["s2", "s1", "s3"]);
    }

    #[test]
    fn a_team_message_batch_and_a_quiet_no_reply_are_never_the_chat_preview() {
        let text = |t: &str| json!([{ "type": "text", "text": t }]);
        let item = |id: &str, kind: &str, body: serde_json::Value| {
            let mut v = json!({ "itemId": id, "turnId": "t", "type": kind, "status": "completed", "visibility": "user" });
            v.as_object_mut().unwrap().extend(body.as_object().unwrap().clone());
            v
        };
        let thread: Thread = serde_json::from_value(json!({
            "threadId": "x",
            "turns": { "data": [
                { "turnId": "t1", "status": "completed", "items": [
                    item("u1", "userMessage", json!({ "content": text("Fix the login test") })),
                    item("a1", "agentMessage", json!({ "text": "Recruited an implementer.", "phase": "final" })),
                ] },
                { "turnId": "t2", "status": "completed", "items": [
                    item("u2", "userMessage", json!({ "content": text(&format!("{}\nTeam: leader = Noop", team_message_banner(2, "leader"))) })),
                    item("a2", "agentMessage", json!({ "text": "NO_REPLY", "phase": "final" })),
                ] },
            ] },
        }))
        .unwrap();
        assert_eq!(thread.latest_message_preview(), "Recruited an implementer.");
    }

    #[test]
    fn group_bot_sidebar_search_matches_a_section_by_name_and_shows_all_of_its_bots() {
        let groups = group(
            SidebarState {
                sections: vec![section("s1", "Medical", true, &["chem", "stem"]), section("s2", "Agentic", false, &["noop"])],
                ..Default::default()
            },
            "medic",
        );
        assert_eq!(
            groups.sections.iter().map(|(s, b)| (s.name.as_str(), ids(b))).collect::<Vec<_>>(),
            [("Medical", vec!["chem", "stem"])]
        );
        assert!(!groups.sections[0].1[0].force_expanded);
        assert!(groups.unassigned.is_empty());
    }

    #[test]
    fn group_team_sidebar_lists_teams_with_members_under_open_unarchived_leader_chats() {
        let teams: Vec<Team> = [("t1", "lead1", "01:00"), ("t2", "lead2", "03:00"), ("solo", "lead3", "04:00"), ("closed", "shut", "05:00")]
            .iter()
            .map(|(id, leader, at)| Team { team_id: id.to_string(), leader_thread_id: leader.to_string(), created_at: format!("2026-11-20T{at}:00Z"), ..Default::default() })
            .collect();
        let parties = vec![
            party("t1", "chemistry", "leader", Some("lead1"), "2026-11-20T01:00:00Z"),
            party("t1", "tester", "member", Some("m2"), "2026-11-20T01:02:00Z"),
            party("t1", "reviewer", "member", Some("m1"), "2026-11-20T01:01:00Z"),
            party("t2", "Noop", "leader", Some("lead2"), "2026-11-20T03:00:00Z"),
            party("t2", "stemina", "member", None, "2026-11-20T03:01:00Z"),
            party("solo", "alone", "leader", Some("lead3"), "2026-11-20T04:00:00Z"),
            party("closed", "gone", "leader", Some("shut"), "2026-11-20T05:00:00Z"),
            party("closed", "gone2", "member", None, "2026-11-20T05:00:00Z"),
        ];
        let messages = vec![
            TeamMessage { team_id: "t1".into(), from: "reviewer".into(), body: "first".into(), sequence: 1, created_at: "2026-11-20T06:00:00Z".into(), ..Default::default() },
            TeamMessage {
                team_id: "t1".into(),
                from: "leader".into(),
                body: "**Done**: shipped\nsecond line".into(),
                sequence: 2,
                created_at: "2026-11-20T06:01:00Z".into(),
                ..Default::default()
            },
        ];
        let threads = vec![
            thread("lead1", "", "2026-11-20T01:00:00Z", "Fix login", "idle"),
            thread("m1", "", "2026-11-20T01:00:00Z", "", "idle"),
            thread("m2", "", "2026-11-20T01:00:00Z", "", "closed"),
            thread("lead2", "", "2026-11-20T03:00:00Z", "Docs pass", "idle"),
            thread("lead3", "", "2026-11-20T04:00:00Z", "Solo", "idle"),
            thread("shut", "", "2026-11-20T05:00:00Z", "", "closed"),
        ];
        let none = HashMap::new();
        let groups = |state: SidebarState, query: &str| group_team_sidebar(&teams, &parties, &messages, &threads, &state, &none, query);
        let team_ids = |g: &[TeamGroup]| g.iter().map(|g| g.team.team_id.clone()).collect::<Vec<_>>();

        let all = groups(SidebarState::default(), "");
        assert_eq!(team_ids(&all), ["t1", "t2"]);
        let (t1, t2) = (&all[0], &all[1]);
        assert_eq!(t1.title, "chemistry, reviewer, tester");
        assert_eq!(t1.parties.iter().map(|p| p.name.as_str()).collect::<Vec<_>>(), ["chemistry", "reviewer", "tester"]);
        assert_eq!(t1.party_threads.iter().map(|t| t.thread_id.as_str()).collect::<Vec<_>>(), ["lead1", "m1"]);
        assert_eq!(t1.preview, "chemistry: Done: shipped");
        assert_eq!(t1.latest_at, "2026-11-20T06:01:00Z");
        assert_eq!(t2.preview, "");
        assert_eq!(t2.latest_at, "2026-11-20T03:00:00Z");

        let archived = SidebarState { archived_thread_ids: map(&[("lead1", "2026-11-21T00:00:00Z")]), ..Default::default() };
        assert_eq!(team_ids(&groups(archived, "")), ["t2"]);
        assert_eq!(team_ids(&groups(SidebarState::default(), "noop, stem")), ["t2"]);
        assert_eq!(team_ids(&groups(SidebarState::default(), "TESTER")), ["t1"]);
    }

    #[test]
    fn team_group_title_prefers_the_rename_then_the_generated_title_then_party_names() {
        let parties: Vec<Party> =
            ["UI Polish", "UI Polish-worker", "UI Polish"].iter().map(|n| Party { name: n.to_string(), ..Default::default() }).collect();
        let title = |renames: &[(&str, &str)], auto: &[(&str, &str)]| team_group_title("t1", &parties, &map(renames), &map(auto));
        assert_eq!(title(&[], &[]), "UI Polish, UI Polish-worker");
        assert_eq!(title(&[], &[("t1", "Sidebar polish")]), "Sidebar polish");
        assert_eq!(title(&[("t1", "My group")], &[("t1", "Sidebar polish")]), "My group");
    }

    #[test]
    fn chat_accent_matches_default_chat_accent_for_thread() {
        // JS: hash = (hash * 31 + charCode) | 0; CHAT_ACCENTS[Math.abs(hash) % 9].
        assert_eq!(chat_accent("").0, "violet");
        assert_eq!(chat_accent("a").0, CHAT_ACCENTS[97 % 9].0);
        // "ab" = 97 * 31 + 98 = 3105 → 3105 % 9 = 0.
        assert_eq!(chat_accent("ab").0, "violet");
        // A long id overflows i32 and wraps like JS `| 0`.
        let id = "thread_f456c2a0-61f0-4080-a949-c4186df00680";
        let mut h: i64 = 0;
        for c in id.encode_utf16() {
            h = ((h * 31 + c as i64) as i32) as i64;
        }
        assert_eq!(chat_accent(id).0, CHAT_ACCENTS[(h.unsigned_abs() as usize) % 9].0);
    }
}
