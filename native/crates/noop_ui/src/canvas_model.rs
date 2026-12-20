//! The Canvas tree: `packages/desktop/src/shared/canvas-tree-model.ts` (`buildCanvasTree`,
//! `computeCanvasForestLayout`), with threads as the host's [`ChatSummary`] rows.

use std::collections::{HashMap, HashSet};

use noop_client::{
    host::{CanvasProject, ChatSummary, RecapRecord},
    protocol::{Bot, LineageRecord, Party, Team},
};

use crate::handoff::{self, ForkGraph, NodeKind};

pub const NODE_WIDTH: f64 = 276.;
pub const GROUP_NODE_HEIGHT: f64 = 86.;
pub const THREAD_NODE_HEIGHT: f64 = 148.;
pub const H_GAP: f64 = 28.;
pub const V_GAP: f64 = 50.;
pub const TREE_GAP: f64 = 56.;
pub const PADDING: f64 = 28.;

/// `AGENT_HARNESS_IDS` (agent-runtime-contracts harness-catalog.ts): `isDesktopLocalAgentId`.
const HARNESS_IDS: &[&str] = &[
    "codex", "claude", "opencode", "pi", "omp", "gemini", "antigravity", "cursor", "grok", "aider", "goose", "amp",
    "droid", "kimi", "qwen-code", "copilot", "mistral-vibe", "kilo", "kiro", "crush", "aug", "cline", "continue",
    "hermes", "devin", "trae", "openclaude", "codebuddy", "autohand", "mimo-code", "prime-agent", "qoder", "qoder-cn",
    "codebuff", "freebuff", "command-code", "rovo", "ante", "muse", "zcode", "dsh", "jcode",
];

pub fn is_harness_id(id: &str) -> bool {
    HARNESS_IDS.contains(&id)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    GroupRoot,
    Thread,
    Handoff,
    Fork,
}

/// `CanvasNodeStatus`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Status {
    Ready,
    Running,
    NeedsInput,
    Done,
    Failed,
}

impl Status {
    /// `STATUS_LABELS`.
    pub fn label(self) -> &'static str {
        match self {
            Status::Ready => "Ready",
            Status::Running => "Running",
            Status::NeedsInput => "Needs input",
            Status::Done => "Done",
            Status::Failed => "Failed",
        }
    }
}

/// `CanvasTreeNode`.
#[derive(Clone, Debug, PartialEq)]
pub struct Node {
    pub id: String,
    pub group_id: String,
    pub group_title: String,
    pub bot_id: Option<String>,
    pub project_id: Option<String>,
    pub thread_id: Option<String>,
    pub parent_node_id: Option<String>,
    pub forked_from_thread_id: Option<String>,
    pub kind: Kind,
    pub title: String,
    pub subtitle: String,
    pub recap_generating: bool,
    pub status: Status,
    pub agent_id: Option<String>,
    pub turn_count: usize,
    pub thread_count: usize,
    pub running_count: usize,
    pub recency_at: String,
}

pub fn group_node_id(group_id: &str) -> String {
    format!("group:{group_id}")
}

pub fn thread_node_id(thread_id: &str) -> String {
    format!("thread:{thread_id}")
}

/// What `buildCanvasTree` reads.
pub struct TreeInput<'a> {
    pub bots: &'a [Bot],
    /// Open threads; each row's `bot_id` is its `threadBots` entry ("" for none).
    pub threads: &'a [ChatSummary],
    pub projects: &'a [CanvasProject],
    pub lineage: &'a HashMap<String, LineageRecord>,
    pub recaps: &'a HashMap<String, RecapRecord>,
    pub generating: &'a HashSet<String>,
    pub parties: &'a [Party],
    pub teams: &'a [Team],
    pub resolve_agent: &'a dyn Fn(&ChatSummary) -> String,
}

/// `deriveCanvasThreadStatus`.
fn thread_status(chat: &ChatSummary, worker: Option<&Party>) -> Status {
    let last = chat.last_turn_status.as_str();
    if last == "failed" {
        return Status::Failed;
    }
    if chat.blockers.iter().any(|b| b == "approval" || b == "userInput") {
        return Status::NeedsInput;
    }
    let worker_busy = worker.is_some_and(|w| matches!(w.status.as_str(), "working" | "starting"));
    if chat.state == "active" || worker_busy || matches!(last, "accepted" | "queued" | "inProgress") {
        return Status::Running;
    }
    if chat.state == "systemError" {
        return Status::Failed;
    }
    if last == "completed" { Status::Done } else { Status::Ready }
}

/// Main's Codex and Claude account refs (`codexAuth.accounts`, `claudeAuth.accounts`); empty
/// without the desktop bridge.
#[derive(Clone, Debug, Default)]
pub struct HarnessAccounts {
    pub codex: Vec<String>,
    pub claude: Vec<String>,
}

/// `threadHarness` (BotSidebar.tsx): a member's agent, the account ref's harness, an account in
/// main's Codex or Claude list, else Desktop's driver.
pub fn thread_harness(chat: &ChatSummary, worker_agent: Option<&str>, driver: &str, accounts: &HarnessAccounts) -> String {
    if let Some(agent) = worker_agent.filter(|a| !a.is_empty()) {
        return agent.to_string();
    }
    let r = chat.account_ref.as_deref().unwrap_or("");
    if r.starts_with("claude:") {
        return "claude".into();
    }
    if r == "opencode:copilot" || r == "agent:opencode" {
        return "opencode".into();
    }
    if r.starts_with("copilot:") {
        return "copilot".into();
    }
    if let Some(candidate) = r.strip_prefix("agent:").filter(|c| is_harness_id(c)) {
        return candidate.to_string();
    }
    if let Some(r) = chat.account_ref.as_deref() {
        if accounts.codex.iter().any(|a| a == r) {
            return "codex".into();
        }
        if accounts.claude.iter().any(|a| a == r) {
            return "claude".into();
        }
    }
    driver.to_string()
}

struct Group {
    group_id: String,
    title: String,
    bot_id: Option<String>,
    project_id: Option<String>,
}

/// `buildCanvasTree`: the group roots (every bot, every cloud project, and the project of any
/// tree whose root chat has no bot), then the conversations in creation order.
pub fn build_canvas_tree(input: &TreeInput) -> Vec<Node> {
    let by_id: HashMap<&str, &ChatSummary> = input.threads.iter().map(|t| (t.thread_id.as_str(), t)).collect();
    let open: HashMap<String, Option<String>> =
        input.threads.iter().map(|t| (t.thread_id.clone(), t.forked_from_thread_id.clone())).collect();
    let worker_by_thread: HashMap<&str, &Party> =
        input.parties.iter().filter_map(|p| p.thread_id.as_deref().map(|t| (t, p))).collect();
    let project_name: HashMap<&str, &CanvasProject> = input.projects.iter().map(|p| (p.project_id.as_str(), p)).collect();
    let graph = ForkGraph { open_threads: &open, lineage: input.lineage, parties: input.parties, teams: input.teams };

    let mut groups: Vec<Group> = input
        .bots
        .iter()
        .map(|b| Group { group_id: format!("bot:{}", b.bot_id), title: b.name.clone(), bot_id: Some(b.bot_id.clone()), project_id: None })
        .collect();
    let project_group = |groups: &mut Vec<Group>, project_id: &str| -> usize {
        let group_id = format!("project:{project_id}");
        if let Some(ix) = groups.iter().position(|g| g.group_id == group_id) {
            return ix;
        }
        let title = project_name.get(project_id).map(|p| p.display_name.clone()).unwrap_or_else(|| project_id.to_string());
        groups.push(Group { group_id, title, bot_id: None, project_id: Some(project_id.to_string()) });
        groups.len() - 1
    };
    for project in input.projects {
        if project.root.starts_with("cloud://") {
            project_group(&mut groups, &project.project_id);
        }
    }

    let parents: HashMap<&str, handoff::ParentInfo> = input
        .threads
        .iter()
        .map(|t| (t.thread_id.as_str(), handoff::resolve_conversation_parent(&t.thread_id, &graph, &mut HashSet::new())))
        .collect();
    let bot_ids: HashSet<&str> = input.bots.iter().map(|b| b.bot_id.as_str()).collect();

    let mut ordered: Vec<&ChatSummary> = input.threads.iter().collect();
    ordered.sort_by(|a, b| a.created_at.cmp(&b.created_at));

    // (threads, running, latest recency) per group.
    let mut counts: HashMap<String, (usize, usize, String)> = HashMap::new();
    let mut conversations = Vec::new();
    for chat in ordered {
        // The tree's root chat decides the group.
        let mut root = chat;
        let mut seen = HashSet::new();
        while seen.insert(root.thread_id.as_str()) {
            let Some(parent) = parents.get(root.thread_id.as_str()).and_then(|p| p.parent.as_deref()).and_then(|p| by_id.get(p)) else {
                break;
            };
            root = parent;
        }
        let group_ix = if bot_ids.contains(root.bot_id.as_str()) {
            groups.iter().position(|g| g.bot_id.as_deref() == Some(root.bot_id.as_str())).unwrap_or(0)
        } else {
            project_group(&mut groups, &root.project_id)
        };
        let group = &groups[group_ix];
        let worker = worker_by_thread.get(chat.thread_id.as_str()).copied();
        let info = &parents[chat.thread_id.as_str()];
        let parent = info.parent.as_deref().filter(|p| by_id.contains_key(p));
        let status = thread_status(chat, worker);
        let stats = counts.entry(group.group_id.clone()).or_default();
        stats.0 += 1;
        if status == Status::Running {
            stats.1 += 1;
        }
        if chat.activity_at > stats.2 {
            stats.2 = chat.activity_at.clone();
        }
        let recap = input.recaps.get(&chat.thread_id);
        let recap_title = recap.map(|r| r.title.trim()).filter(|t| !t.is_empty());
        let recap_text = recap.map(|r| r.recap.trim()).filter(|t| !t.is_empty());
        let terminal = match chat.last_turn_status.as_str() {
            "failed" => {
                let message = chat.last_turn_error.as_deref().unwrap_or("");
                let first = message.split(" stderr:").next().unwrap_or("").split('\n').next().unwrap_or("");
                Some(format!("Turn failed: {}", if first.is_empty() { "Execution failed." } else { first }))
            }
            "interrupted" => Some("Turn interrupted.".to_string()),
            _ => None,
        };
        let kind = match (parent.is_some(), info.kind) {
            (true, NodeKind::Handoff) => Kind::Handoff,
            (_, NodeKind::Fork) => Kind::Fork,
            _ => Kind::Thread,
        };
        conversations.push(Node {
            id: thread_node_id(&chat.thread_id),
            group_id: group.group_id.clone(),
            group_title: group.title.clone(),
            bot_id: group.bot_id.clone(),
            project_id: Some(chat.project_id.clone()),
            thread_id: Some(chat.thread_id.clone()),
            parent_node_id: Some(parent.map(thread_node_id).unwrap_or_else(|| group_node_id(&group.group_id))),
            forked_from_thread_id: info.forked_from.clone(),
            kind,
            // A host without the digest fields (a web host) gives its title and preview.
            title: recap_title
                .map(str::to_string)
                .unwrap_or_else(|| if chat.canvas_title.is_empty() { chat.title.clone() } else { chat.canvas_title.clone() }),
            subtitle: terminal.or(recap_text.map(str::to_string)).unwrap_or_else(|| {
                if chat.canvas_summary.is_empty() { chat.preview.clone() } else { chat.canvas_summary.clone() }
            }),
            recap_generating: input.generating.contains(&chat.thread_id),
            status,
            agent_id: Some((input.resolve_agent)(chat)),
            turn_count: chat.turn_count,
            thread_count: 0,
            running_count: 0,
            recency_at: chat.activity_at.clone(),
        });
    }

    let mut nodes: Vec<Node> = groups
        .iter()
        .map(|g| {
            let (threads, running, latest) = counts.get(&g.group_id).cloned().unwrap_or_default();
            Node {
                id: group_node_id(&g.group_id),
                group_id: g.group_id.clone(),
                group_title: g.title.clone(),
                bot_id: g.bot_id.clone(),
                project_id: g.project_id.clone(),
                thread_id: None,
                parent_node_id: None,
                forked_from_thread_id: None,
                kind: Kind::GroupRoot,
                title: g.title.clone(),
                subtitle: g
                    .project_id
                    .as_deref()
                    .map(|p| project_name.get(p).map(|x| x.root.clone()).unwrap_or_else(|| p.to_string()))
                    .unwrap_or_default(),
                recap_generating: false,
                status: if running > 0 { Status::Running } else { Status::Ready },
                agent_id: None,
                turn_count: 0,
                thread_count: threads,
                running_count: running,
                recency_at: latest,
            }
        })
        .collect();
    nodes.extend(conversations);
    nodes
}

/// `CanvasPositionedNode`.
#[derive(Clone, Debug, PartialEq)]
pub struct Positioned {
    pub node: Node,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub depth: usize,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum EdgeKind {
    GroupChild,
    HandoffChild,
    ForkChild,
}

/// `CanvasLayoutEdge`.
#[derive(Clone, Debug, PartialEq)]
pub struct Edge {
    /// `<source id>-><target id>`.
    pub id: String,
    pub kind: EdgeKind,
    pub source_x: f64,
    pub source_y: f64,
    pub target_x: f64,
    pub target_y: f64,
}

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Bounds {
    pub min_x: f64,
    pub min_y: f64,
    pub max_x: f64,
    pub max_y: f64,
    pub width: f64,
    pub height: f64,
}

/// `CanvasForestLayout`.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Layout {
    pub nodes: Vec<Positioned>,
    pub edges: Vec<Edge>,
    pub bounds: Bounds,
}

/// `computeCanvasForestLayout`: each root on top of its subtree, parents centered over
/// their children, trees packed left to right.
pub fn compute_canvas_forest_layout(nodes: &[Node]) -> Layout {
    if nodes.is_empty() {
        return Layout { bounds: Bounds { min_x: 0., min_y: 0., max_x: 320., max_y: 200., width: 320., height: 200. }, ..Default::default() };
    }
    let ids: HashSet<&str> = nodes.iter().map(|n| n.id.as_str()).collect();
    let mut children: HashMap<&str, Vec<&Node>> = HashMap::new();
    let mut roots = Vec::new();
    for node in nodes {
        match node.parent_node_id.as_deref().filter(|p| ids.contains(p)) {
            Some(parent) => children.entry(parent).or_default().push(node),
            None => roots.push(node),
        }
    }
    fn measure<'a>(id: &'a str, children: &HashMap<&str, Vec<&'a Node>>, widths: &mut HashMap<&'a str, f64>, seen: &mut HashSet<&'a str>) -> f64 {
        if !seen.insert(id) {
            return NODE_WIDTH;
        }
        let kids = children.get(id).map(Vec::as_slice).unwrap_or_default();
        let mut sum = 0.;
        for (i, kid) in kids.iter().enumerate() {
            if i > 0 {
                sum += H_GAP;
            }
            sum += measure(&kid.id, children, widths, seen);
        }
        let w = if kids.is_empty() { NODE_WIDTH } else { NODE_WIDTH.max(sum) };
        widths.insert(id, w);
        w
    }
    let mut widths: HashMap<&str, f64> = HashMap::new();
    for root in &roots {
        measure(&root.id, &children, &mut widths, &mut HashSet::new());
    }
    let mut placed: Vec<Positioned> = Vec::new();
    #[allow(clippy::too_many_arguments)]
    fn place<'a>(
        node: &'a Node,
        left: f64,
        top: f64,
        depth: usize,
        children: &HashMap<&str, Vec<&'a Node>>,
        widths: &HashMap<&str, f64>,
        seen: &mut HashSet<&'a str>,
        out: &mut Vec<Positioned>,
    ) {
        if !seen.insert(&node.id) {
            return;
        }
        let span = widths.get(node.id.as_str()).copied().unwrap_or(NODE_WIDTH);
        let height = if node.kind == Kind::GroupRoot { GROUP_NODE_HEIGHT } else { THREAD_NODE_HEIGHT };
        let x = left + (span - NODE_WIDTH) / 2.;
        out.push(Positioned { node: node.clone(), x, y: top, width: NODE_WIDTH, height, depth });
        let kids = children.get(node.id.as_str()).map(Vec::as_slice).unwrap_or_default();
        if kids.is_empty() {
            return;
        }
        let kid_w = |k: &Node| widths.get(k.id.as_str()).copied().unwrap_or(NODE_WIDTH);
        let total: f64 = kids.iter().enumerate().map(|(i, k)| if i > 0 { H_GAP } else { 0. } + kid_w(k)).sum();
        let mut child_left = left + (span - total) / 2.;
        for kid in kids {
            place(kid, child_left, top + height + V_GAP, depth + 1, children, widths, seen, out);
            child_left += kid_w(kid) + H_GAP;
        }
    }
    let mut cursor = PADDING;
    for root in &roots {
        let w = widths.get(root.id.as_str()).copied().unwrap_or(NODE_WIDTH);
        place(root, cursor, PADDING, 0, &children, &widths, &mut HashSet::new(), &mut placed);
        cursor += w + TREE_GAP;
    }
    let pos: HashMap<&str, usize> = placed.iter().enumerate().map(|(i, p)| (p.node.id.as_str(), i)).collect();
    let mut edges = Vec::new();
    for p in &placed {
        let Some(parent) = p.node.parent_node_id.as_deref().and_then(|id| pos.get(id)).map(|&i| &placed[i]) else { continue };
        edges.push(Edge {
            id: format!("{}->{}", parent.node.id, p.node.id),
            kind: match p.node.kind {
                Kind::Handoff => EdgeKind::HandoffChild,
                Kind::Fork => EdgeKind::ForkChild,
                _ => EdgeKind::GroupChild,
            },
            source_x: parent.x + parent.width / 2.,
            source_y: parent.y + parent.height,
            target_x: p.x + p.width / 2.,
            target_y: p.y,
        });
    }
    let (mut min_x, mut min_y, mut max_x, mut max_y) = (f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY);
    for p in &placed {
        min_x = min_x.min(p.x);
        min_y = min_y.min(p.y);
        max_x = max_x.max(p.x + p.width);
        max_y = max_y.max(p.y + p.height);
    }
    let (min_x, min_y) = ((min_x - PADDING).max(0.), (min_y - PADDING).max(0.));
    let (max_x, max_y) = (max_x + PADDING, max_y + PADDING);
    Layout {
        nodes: placed,
        edges,
        bounds: Bounds { min_x, min_y, max_x, max_y, width: (max_x - min_x).max(320.), height: (max_y - min_y).max(220.) },
    }
}

/// The scope tabs and the filter field (`filteredTreeNodes`): the active group only, then
/// the nodes whose title, text or group matches, with their ancestors.
pub fn filter_nodes(nodes: &[Node], active_group: Option<&str>, query: &str) -> Vec<Node> {
    let scoped: Vec<&Node> = match active_group {
        Some(group) => nodes.iter().filter(|n| n.group_id == group).collect(),
        None => nodes.iter().collect(),
    };
    let q = query.trim().to_lowercase();
    if q.is_empty() {
        return scoped.into_iter().cloned().collect();
    }
    let by_id: HashMap<&str, &Node> = scoped.iter().map(|n| (n.id.as_str(), *n)).collect();
    let mut keep: HashSet<&str> = HashSet::new();
    for node in &scoped {
        if node.title.to_lowercase().contains(&q) || node.subtitle.to_lowercase().contains(&q) || node.group_title.to_lowercase().contains(&q) {
            let mut cursor = Some(*node);
            while let Some(n) = cursor {
                keep.insert(&n.id);
                cursor = n.parent_node_id.as_deref().and_then(|p| by_id.get(p)).copied();
            }
        }
    }
    scoped.into_iter().filter(|n| keep.contains(n.id.as_str())).cloned().collect()
}

/// `{ x, y, scale }` of the canvas surface.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Transform {
    pub x: f64,
    pub y: f64,
    pub scale: f64,
}

impl Default for Transform {
    /// The initial transform.
    fn default() -> Self {
        Self { x: 18., y: 18., scale: 0.85 }
    }
}

/// `fitView`: everything in view (scale 0.38 to 0.95), centered, near the top.
pub fn fit_view(bounds: &Bounds, vw: f64, vh: f64) -> Transform {
    let pad = 28.;
    let scale = 0.38f64.max(0.95f64.min(((vw - pad * 2.) / bounds.width).min((vh - pad * 2.) / bounds.height)));
    let (cw, ch) = (bounds.width * scale, bounds.height * scale);
    Transform {
        x: 12f64.max((vw - cw) / 2. - bounds.min_x * scale),
        y: 14f64.max(36f64.min((vh - ch) / 2.) - bounds.min_y * scale),
        scale,
    }
}

/// `focusSelectedNode`: the node centered at a scale of 0.76 to 1.
pub fn focus_node(node: &Positioned, current: Transform, vw: f64, vh: f64) -> Transform {
    let scale = 0.76f64.max(1f64.min(current.scale));
    let (cx, cy) = (node.x + node.width / 2., node.y + node.height / 2.);
    Transform { scale, x: vw / 2. - cx * scale, y: vh / 2. - cy * scale }
}

/// `adjustZoom` / the ctrl+wheel zoom: the scale clamped to 0.3..1.65 around `(cx, cy)`.
pub fn zoom_around(t: Transform, next_scale: f64, cx: f64, cy: f64) -> Transform {
    let scale = 0.3f64.max(1.65f64.min(next_scale));
    let ratio = scale / t.scale;
    Transform { scale, x: cx - (cx - t.x) * ratio, y: cy - (cy - t.y) * ratio }
}

#[cfg(test)]
mod tests {
    // Mirrors `packages/desktop/src/shared/canvas-tree-model.test.ts`.
    use super::*;

    fn bot(id: &str, name: &str) -> Bot {
        serde_json::from_value(serde_json::json!({ "botId": id, "name": name, "createdAt": "2026-11-12T10:00:00.000Z" })).unwrap()
    }

    fn chat(id: &str, project: &str, bot: &str, created: &str, forked_from: Option<&str>) -> ChatSummary {
        ChatSummary {
            thread_id: id.into(),
            bot_id: bot.into(),
            project_id: project.into(),
            created_at: created.into(),
            activity_at: created.into(),
            state: "idle".into(),
            forked_from_thread_id: forked_from.map(str::to_string),
            canvas_title: id.into(),
            canvas_summary: "Preview text".into(),
            ..Default::default()
        }
    }

    fn tree(bots: &[Bot], threads: &[ChatSummary], projects: &[CanvasProject], lineage: &HashMap<String, LineageRecord>) -> Vec<Node> {
        let (recaps, generating) = (HashMap::new(), HashSet::new());
        build_canvas_tree(&TreeInput {
            bots,
            threads,
            projects,
            lineage,
            recaps: &recaps,
            generating: &generating,
            parties: &[],
            teams: &[],
            resolve_agent: &|c| thread_harness(c, None, "codex", &HarnessAccounts::default()),
        })
    }

    // BotSidebar.tsx `threadHarness`: a ref in main's Codex or Claude list names that harness;
    // anything else falls back to the driver.
    #[test]
    fn thread_harness_reads_main_account_lists() {
        let chat = |r: &str| ChatSummary { account_ref: Some(r.into()), ..Default::default() };
        let accounts = HarnessAccounts { codex: vec!["acct-1".into()], claude: vec!["work-key".into()] };
        assert_eq!(thread_harness(&chat("acct-1"), None, "cursor", &accounts), "codex");
        assert_eq!(thread_harness(&chat("work-key"), None, "cursor", &accounts), "claude");
        assert_eq!(thread_harness(&chat("acct-1"), None, "cursor", &HarnessAccounts::default()), "cursor");
        assert_eq!(thread_harness(&chat("claude:x"), None, "cursor", &accounts), "claude");
        assert_eq!(thread_harness(&chat("acct-1"), Some("pi"), "cursor", &accounts), "pi");
    }

    #[test]
    fn every_bot_and_cloud_project_has_a_root_node_before_any_conversations() {
        let projects = [
            CanvasProject { project_id: "local-ada".into(), root: "/noop/bots/ada/workspace".into(), display_name: "workspace".into() },
            CanvasProject { project_id: "cloud-1".into(), root: "cloud://cloud-1".into(), display_name: "Sandbox (Cloud)".into() },
        ];
        let nodes = tree(&[bot("ada", "Ada"), bot("bob", "Bob")], &[], &projects, &HashMap::new());
        let got: Vec<_> = nodes.iter().map(|n| (n.id.as_str(), n.kind, n.title.as_str(), n.bot_id.as_deref(), n.parent_node_id.as_deref())).collect();
        assert_eq!(
            got,
            [
                ("group:bot:ada", Kind::GroupRoot, "Ada", Some("ada"), None),
                ("group:bot:bob", Kind::GroupRoot, "Bob", Some("bob"), None),
                ("group:project:cloud-1", Kind::GroupRoot, "Sandbox (Cloud)", None, None),
            ]
        );
    }

    #[test]
    fn handoff_creates_a_child_while_fork_creates_a_sibling() {
        let mut handoff_child = chat("t-handoff-1", "local-beta", "bob", "2026-11-12T10:02:00.000Z", None);
        handoff_child.account_ref = Some("claude:local".into());
        let threads = [
            chat("t-initial", "local-alpha", "ada", "2026-11-12T10:00:00.000Z", None),
            chat("t-fork-root", "local-alpha", "ada", "2026-11-12T10:01:00.000Z", Some("t-initial")),
            handoff_child,
            chat("t-handoff-fork", "local-alpha", "bob", "2026-11-12T10:03:00.000Z", Some("t-handoff-1")),
        ];
        let lineage: HashMap<String, LineageRecord> = [(
            "t-handoff-1".to_string(),
            LineageRecord { parent_thread_id: Some("t-initial".into()), relation: "handoff".into(), forked_from_thread_id: None },
        )]
        .into();
        let open: HashMap<String, Option<String>> = threads.iter().map(|t| (t.thread_id.clone(), t.forked_from_thread_id.clone())).collect();
        let graph = ForkGraph { open_threads: &open, lineage: &lineage, parties: &[], teams: &[] };
        assert_eq!(handoff::resolve_fork_parent_thread_id("t-initial", &graph), None);
        assert_eq!(handoff::resolve_fork_parent_thread_id("t-handoff-1", &graph).as_deref(), Some("t-initial"));

        let nodes = tree(&[bot("ada", "Ada"), bot("bob", "Bob")], &threads, &[], &lineage);
        let by_id: HashMap<&str, &Node> = nodes.iter().map(|n| (n.id.as_str(), n)).collect();
        let node = |id: &str| by_id[thread_node_id(id).as_str()];
        assert_eq!(node("t-initial").parent_node_id.as_deref(), Some("group:bot:ada"));
        assert_eq!(node("t-fork-root").parent_node_id.as_deref(), Some("group:bot:ada"));
        // The tree is grouped by its root chat's bot, so Bob's handoff child stays under Ada.
        assert_eq!(node("t-handoff-1").group_id, "bot:ada");
        assert_eq!(node("t-fork-root").kind, Kind::Fork);
        assert_eq!(node("t-handoff-1").parent_node_id.as_deref(), Some("thread:t-initial"));
        assert_eq!(node("t-handoff-1").kind, Kind::Handoff);
        assert_eq!(node("t-handoff-1").agent_id.as_deref(), Some("claude"));
        assert_eq!(node("t-handoff-fork").parent_node_id.as_deref(), Some("thread:t-initial"));
        assert_eq!(node("t-handoff-fork").kind, Kind::Fork);

        let layout = compute_canvas_forest_layout(&nodes);
        assert_eq!(layout.nodes.len(), 6);
        assert_eq!(layout.edges.len(), 4);
        // No horizontal overlap between siblings at the same depth.
        let depth1: Vec<_> = layout.nodes.iter().filter(|n| n.depth == 1).collect();
        assert_eq!(depth1.len(), 2);
        assert!(depth1[0].x + depth1[0].width < depth1[1].x);
    }

    // `CanvasTreePane.tsx`: the card text, the filter and the view math.
    #[test]
    fn card_text_prefers_the_terminal_message_then_the_recap() {
        let mut failed = chat("f", "p", "ada", "1", None);
        failed.last_turn_status = "failed".into();
        failed.last_turn_error = Some("boom stderr: noise\nmore".into());
        let mut recapped = chat("r", "p", "ada", "2", None);
        recapped.turn_count = 2;
        let (lineage, mut recaps, generating) = (HashMap::new(), HashMap::new(), HashSet::new());
        recaps.insert("r".into(), RecapRecord { title: " Generated ".into(), recap: "Did it".into(), ..Default::default() });
        let threads = [failed, recapped];
        let bots = [bot("ada", "Ada")];
        let nodes = build_canvas_tree(&TreeInput {
            bots: &bots, threads: &threads, projects: &[], lineage: &lineage, recaps: &recaps, generating: &generating,
            parties: &[], teams: &[], resolve_agent: &|_| "codex".into(),
        });
        let f = nodes.iter().find(|n| n.thread_id.as_deref() == Some("f")).unwrap();
        assert_eq!((f.subtitle.as_str(), f.status), ("Turn failed: boom", Status::Failed));
        let r = nodes.iter().find(|n| n.thread_id.as_deref() == Some("r")).unwrap();
        assert_eq!((r.title.as_str(), r.subtitle.as_str()), ("Generated", "Did it"));
        assert_eq!(nodes[0].thread_count, 2);

        let filtered = filter_nodes(&nodes, None, "did");
        assert_eq!(filtered.iter().map(|n| n.id.as_str()).collect::<Vec<_>>(), ["group:bot:ada", "thread:r"]);
    }

    #[test]
    fn fit_and_zoom_follow_the_pane() {
        let bounds = Bounds { min_x: 0., min_y: 0., max_x: 332., max_y: 142., width: 332., height: 220. };
        let t = fit_view(&bounds, 340., 520.);
        assert!((t.scale - 0.855_421).abs() < 1e-4, "{t:?}");
        assert_eq!(zoom_around(Transform { x: 0., y: 0., scale: 1.6 }, 1.74, 100., 100.).scale, 1.65);
    }
}
