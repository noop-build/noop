//! The UI's single dependency: whatever serves it. A [`Host`] answers Agent
//! Protocol requests, streams a thread's event batches, loads the sidebar in one
//! normalized shape, and switches back to the classic UI.
//!
//! - [`DaemonHost`] (native): the `noop app-server` daemon over its unix socket.
//! - `JsHost` (wasm32, in `noop_ui`): a JS object the web page passes to `mount`
//!   (see `crates/noop_ui/web/noop-native-host.d.ts`).

use std::{collections::HashMap, future::Future, pin::Pin};

use anyhow::{Context as _, Result};
use serde::Deserialize;
use serde_json::{Value, json};

use crate::protocol::{Bot, BotProblem, LineageRecord, Party, ProtocolEvent, SidebarSection, Team, TeamMessage, Thread};

pub type LocalFuture<T> = Pin<Box<dyn Future<Output = T>>>;

/// What the host supports beyond the Agent Protocol core both hosts share.
/// Every flag defaults to off; the UI hides what an off flag gates. The web host
/// sets none of them today.
#[derive(Clone, Copy, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Capabilities {
    /// `models/list`.
    pub models_list: bool,
    /// `thread/goal/*`.
    pub thread_goal: bool,
    /// `thread/start` / `turn/start` accept `harnessConfig`.
    pub harness_config: bool,
    /// `turn/start` accepts `outputJson`.
    pub output_json: bool,
    /// [`Host::appearance`] answers the Desktop theme.
    pub appearance: bool,
    /// `sidebar/update {patch}` (daemon): sections, pins, hiding, expansion, archive, read
    /// state and renames.
    pub sidebar_update: bool,
    /// `thread/fork`, then `orchestration/record-lineage` (daemon) as a fork.
    pub thread_fork: bool,
    /// `thread/close`; deleting a chat also calls `bot/forget-threads` (daemon) and needs
    /// `sidebar_update`.
    pub thread_close: bool,
    /// `orchestration/handoff` (daemon).
    pub handoff: bool,
    /// `bot/delete` (daemon).
    pub bot_delete: bool,
    /// [`Host::sidebar_changes`] pings when sidebar data changed.
    pub sidebar_events: bool,
    /// `SidebarData.team_messages` holds every message of each team (not only the latest),
    /// with `messageId`, `to`, `kind`, `mentions` and `pendingFor`: a Groups row opens the
    /// group chat instead of the leader chat.
    pub group_chat: bool,
    /// `orchestration/post-to-team` (daemon): the group chat's composer.
    pub team_post: bool,
    /// `orchestration/stop-party` (daemon): Stop on a member.
    pub team_stop_party: bool,
    /// `orchestration/add-bots` (daemon): "Add bots" in the group header.
    pub team_add_bots: bool,
    /// `orchestration/steer-pending-message` and `orchestration/drop-pending-message`
    /// (daemon): Steer / Delete on an undelivered team message.
    pub team_pending_messages: bool,
    /// `bot/templates`, `bot/create` and `bot/update` (daemon), with [`Host::agent_ids`]:
    /// New bot, Edit bot and the Bots page's switches.
    pub bot_edit: bool,
    /// `memory/read`, `memory/edit`, `memory/undo` and `memory/events` (daemon), with
    /// [`Host::memory_events`]: "About you", a bot's Memory tab and the transcript's memory notes.
    pub memory: bool,
    /// `schedule/list`, `schedule/save` and `schedule/remove` (daemon): the Schedules page.
    pub schedules: bool,
    /// `review/run` (daemon): "Review changes" with a second harness.
    pub review_run: bool,
    /// `review/start { threadId, turnId?, idempotencyKey }` (daemon): the inline review in the
    /// open chat ("Start a review of the current changes?", "Review inline in this Codex chat").
    pub review_start: bool,
    /// [`Host::set_theme`] writes the Desktop theme (desktop only): Settings' theme picker.
    pub appearance_write: bool,
    /// `approval-rules/list` and `approval-rules/remove` (daemon): Settings' "Approval rules".
    pub approval_rules: bool,
    /// The host is Desktop, whose classic UI has settings that need Electron main (accounts,
    /// vault, connectors, updates, ...): Settings shows each of them as "Open in classic UI".
    pub classic_settings: bool,
    /// `SidebarData` carries the Canvas fields (`recaps`, `generatingRecapIds`, `lineage`,
    /// `projects`, and each chat's `projectId`, `createdAt`, `canvasTitle`, ...): the right
    /// sidebar's Canvas tab, the sidebar's "Canvas" row and the header's "Open right sidebar".
    pub canvas: bool,
    /// `thread-recap/sync { requests }` (daemon): a Canvas card's "Refresh recap".
    pub recap_sync: bool,
    /// The UI runs on the computer that holds the folders, so it can show one in the file
    /// manager (desktop): a Canvas root's "Reveal in Finder" (`bot/folder` for a bot's root).
    pub reveal_path: bool,
    // Electron main through the desktop bridge (`--desktop-socket`; desktop only, and only while
    // the bridge is connected): `Host::desktop_invoke` by IPC channel, `Host::desktop_events`.
    /// Settings' "Agent accounts": Codex, Claude Code, Copilot and OpenCode accounts
    /// (`desktop:*-auth-*`, `desktop:*opencode*`) and the agents turned on
    /// (`desktop:discover-local-agents`).
    pub desktop_accounts: bool,
    /// Settings' "Default models": `desktop:get-harness-overrides`,
    /// `desktop:set-harness-default-model` / `-effort` and `desktop:models-list`.
    pub desktop_models: bool,
    /// Settings' "Supported coding agents": scan, the manage switches and the sign-in fixes
    /// (`desktop:discover-local-agents`, `desktop:set-managed-agents`, `desktop:check-agent-readiness`,
    /// `desktop:sign-in-agent`, `desktop:cancel-agent-sign-in`, `desktop:set-agent-api-key`).
    pub desktop_agents: bool,
    /// Settings' "Agent runtime" (`desktop:get-agent-inventory`, `desktop:get-driver-preference`,
    /// `desktop:select-driver-preference`) and the Help menu's "Restart Agent Runtime"
    /// (`desktop:restart-agent-protocol`).
    pub desktop_runtime: bool,
    /// Settings' "Connectors" (`desktop:mcp-servers:*`, `desktop:get-workspace-status`,
    /// `desktop:reveal-chat-file`).
    pub desktop_connectors: bool,
    /// Settings' "Unified Skills" (`desktop:get-harness-unifier-status`, `desktop:sync-harness-unifier`).
    pub desktop_skills: bool,
    /// Settings' "Updates" and the Help menu's "Check for Updates" (`desktop:get-capabilities`,
    /// `desktop:get-update-status`, `desktop:check-for-update`).
    pub desktop_updates: bool,
    /// Settings' "Vault" (`desktop:vault-*`): the renderer's view, with no secret values.
    pub desktop_vault: bool,
    /// Settings' "Mobile" (`desktop:mobile-companion-*`).
    pub desktop_mobile: bool,
    /// Desktop's appearance state (`desktop:get-appearance`, `desktop:appearance-changed`): the
    /// onboarding (`desktop:set-appearance-theme`, `desktop:complete-onboarding`), the product
    /// tour (`desktop:complete-tour`) and Settings' theme picker.
    pub desktop_onboarding: bool,
    /// The sidebar's account button and the Account page (`desktop:get-capabilities`
    /// `loginEnabled`, `desktop:get-auth-status`, `desktop:open-login`, `desktop:sign-out`,
    /// `desktop:auth-status-changed`).
    pub desktop_auth: bool,
    /// Desktop's active project (`desktop:get-workspace-status`, `desktop:select-workspace`,
    /// `desktop:bots-ensure-project`) and its git status (`desktop:workspace-git-status`): the
    /// attention card's "Continue uncommitted work".
    pub desktop_workspace: bool,
    /// SPIKE: the right sidebar's Browser tab is an Electron window main places over it
    /// (`desktop:native-browser-dock`, `browser_dock.rs`).
    pub desktop_browser_dock: bool,
}

impl Capabilities {
    /// Every flag served by Electron main's bridge: on only while the bridge is connected.
    pub fn set_desktop_bridge(&mut self, connected: bool) {
        self.desktop_accounts = connected;
        self.desktop_models = connected;
        self.desktop_agents = connected;
        self.desktop_runtime = connected;
        self.desktop_connectors = connected;
        self.desktop_skills = connected;
        self.desktop_updates = connected;
        self.desktop_vault = connected;
        self.desktop_mobile = connected;
        self.desktop_onboarding = connected;
        self.desktop_auth = connected;
        self.desktop_workspace = connected;
        self.desktop_browser_dock = connected;
    }
}

/// `DesktopAppearanceStatus` as Desktop main stores it (`config/desktop-appearance.json`).
#[derive(Clone, Debug, PartialEq)]
/// Only the fields the native UI reads.
pub struct StoredAppearance {
    pub theme: String,
    pub onboarding_completed: bool,
}

impl StoredAppearance {
    /// `readStoredAppearance`: version 1, a theme id, a boolean `onboardingCompleted` and an
    /// agent id array, else "Desktop appearance is invalid."
    pub fn parse(text: &str) -> Result<Self> {
        let v: Value = serde_json::from_str(text)?;
        let ids = v["managedAgentIds"].as_array().filter(|a| a.iter().all(Value::is_string));
        let theme = v["theme"].as_str().filter(|t| matches!(*t, "light" | "warm" | "dark" | "dim"));
        let (Some(1), Some(theme), Some(onboarding_completed), Some(_)) =
            (v["version"].as_u64(), theme, v["onboardingCompleted"].as_bool(), ids)
        else {
            anyhow::bail!("Desktop appearance is invalid.");
        };
        Ok(Self { theme: theme.to_string(), onboarding_completed })
    }

    /// `DesktopAppearanceController.setTheme` on `file`: the same theme writes nothing; else only
    /// `theme` changes. Every other key stays as it is, in its order, compact as `JSON.stringify`
    /// writes it, so setting the old theme back restores the file byte for byte (a file an older
    /// Desktop wrote, without the newer switches, keeps them absent). A missing file means
    /// Desktop has not set up this profile yet: nothing is created.
    #[cfg(not(target_family = "wasm"))]
    pub fn write_theme(file: &std::path::Path, theme: &str) -> Result<()> {
        anyhow::ensure!(matches!(theme, "light" | "warm" | "dark" | "dim"), "Desktop theme is invalid.");
        let text = std::fs::read_to_string(file).map_err(|_| anyhow::anyhow!("Desktop appearance is not ready."))?;
        if Self::parse(&text)?.theme == theme {
            return Ok(());
        }
        let mut value: Value = serde_json::from_str(&text)?;
        value["theme"] = json!(theme);
        std::fs::write(file, format!("{value}\n"))?;
        Ok(())
    }

    /// `onboardingCompleted` of `file`; no file: Desktop has not finished onboarding this profile.
    #[cfg(not(target_family = "wasm"))]
    pub fn read_onboarding_completed(file: &std::path::Path) -> Result<bool> {
        let Ok(text) = std::fs::read_to_string(file) else { return Ok(false) };
        Ok(Self::parse(&text)?.onboarding_completed)
    }
}

/// One delivery of thread events: the standard `events/batch` shape `{ cursor, events }`.
#[derive(Clone, Debug, Deserialize)]
pub struct EventBatch {
    pub cursor: String,
    pub events: Vec<ProtocolEvent>,
}

pub enum WatchUpdate {
    Batch(EventBatch),
    /// The stream ended (the reason or error); no more batches follow.
    Ended(String),
}

/// A running thread watch. Dropping it stops the watch.
pub struct ThreadWatch {
    pub updates: async_channel::Receiver<WatchUpdate>,
    stop: Option<Box<dyn FnOnce()>>,
}

impl ThreadWatch {
    pub fn new(updates: async_channel::Receiver<WatchUpdate>, stop: impl FnOnce() + 'static) -> Self {
        Self { updates, stop: Some(Box::new(stop)) }
    }
}

impl Drop for ThreadWatch {
    fn drop(&mut self) {
        if let Some(stop) = self.stop.take() {
            stop();
        }
    }
}

/// Everything the bot sidebar shows. A host may filter `chats` itself (the web host
/// leaves out closed, archived and team-member threads); the daemon host sends every
/// open thread and the fields below, and the UI groups them as the TS sidebar does.
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct SidebarData {
    pub sections: Vec<SidebarSection>,
    pub pinned_bot_ids: Vec<String>,
    pub hidden_bot_ids: Vec<String>,
    pub expanded_bot_ids: Vec<String>,
    pub bots: Vec<Bot>,
    pub chats: Vec<ChatSummary>,
    // Optional (the rest of `SidebarState`, teams and generated titles).
    pub archived_thread_ids: HashMap<String, String>,
    pub last_viewed_at: HashMap<String, String>,
    /// The user's chat renames.
    pub thread_titles: HashMap<String, String>,
    /// The user's group renames, by team id.
    pub group_titles: HashMap<String, String>,
    pub teams: Vec<Team>,
    pub parties: Vec<Party>,
    /// The latest message of each team; every message (the daemon keeps the last 500) when
    /// `group_chat` is on.
    pub team_messages: Vec<TeamMessage>,
    /// Team id → generated group title (thread recap `team:<teamId>`).
    pub group_auto_titles: HashMap<String, String>,
    /// Bot folders that could not be read (`bot/list` problems), for the Bots page.
    pub bot_problems: Vec<BotProblem>,
    // The Canvas (`canvas`).
    /// Thread id → its generated recap (`thread-recap/snapshot` `recaps`).
    pub recaps: HashMap<String, RecapRecord>,
    /// Threads whose recap is being generated.
    pub generating_recap_ids: Vec<String>,
    /// Thread id → how it came to be (`orchestration/snapshot` `lineage`).
    pub lineage: HashMap<String, LineageRecord>,
    /// Desktop's projects (`$NOOP_HOME/workspaces/desktop-workspace.v2.json`).
    pub projects: Vec<CanvasProject>,
    pub active_project_id: Option<String>,
    /// Desktop's harness for threads the Canvas cannot attribute
    /// (`config/desktop-driver-preference.json` `driverId`).
    pub driver_id: Option<String>,
}

/// `ThreadRecapRecord`, the fields the Canvas reads.
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct RecapRecord {
    pub title: String,
    pub recap: String,
    /// "native-sdk" | "noop-cloud" | "copilot-free" | "filtered-digest".
    pub source: String,
    pub milestone_key: String,
}

/// `CanvasProjectSummary`.
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct CanvasProject {
    pub project_id: String,
    pub root: String,
    pub display_name: String,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ChatSummary {
    pub thread_id: String,
    pub bot_id: String,
    /// One line.
    pub title: String,
    /// The latest message as one plain line, or "".
    pub preview: String,
    /// ISO time of the latest activity.
    pub activity_at: String,
    pub unread: bool,
    // Optional: without them the sidebar shows no live state and the attention card is empty.
    /// `status.state` ("idle", "active", "systemError", ...).
    pub state: String,
    /// `status.blockers` ("approval", "userInput", ...).
    pub blockers: Vec<String>,
    /// The last turn's status.
    pub last_turn_status: String,
    /// A turn is accepted, queued or in progress.
    pub open_turn: bool,
    /// The thread's own preview (search matches it too).
    pub thread_preview: String,
    pub account_ref: Option<String>,
    pub turn_count: usize,
    /// `cleanAttentionSessionTitle`.
    pub attention_title: String,
    /// The completed last turn ends with a question.
    pub asked_question: bool,
    /// The last turn has an in-progress ask-the-user tool call.
    pub pending_question: bool,
    pub forked_from_thread_id: Option<String>,
    // The Canvas (`canvas`).
    pub project_id: String,
    /// ISO time the thread was created.
    pub created_at: String,
    /// The failed last turn's error message.
    pub last_turn_error: Option<String>,
    /// The card title without a generated recap: the filtered digest's title, else
    /// `deriveThreadTitle`.
    pub canvas_title: String,
    /// The card text without a generated recap: the filtered digest, else `deriveThreadSummary`.
    pub canvas_summary: String,
    /// The thread's own model and effort (the Schedules form's chat line).
    pub model_ref: Option<String>,
    pub reasoning_effort: Option<String>,
}

impl ChatSummary {
    /// The live fields, from the thread.
    pub fn fill_from_thread(&mut self, thread: &Thread) {
        use crate::summary;
        let turns = thread.turns.as_ref().map(|p| p.data.as_slice()).unwrap_or_default();
        self.state = thread.status.state.clone();
        self.blockers = thread.status.blockers.clone();
        self.last_turn_status = turns.last().map(|t| t.status.clone()).unwrap_or_default();
        self.open_turn = summary::has_open_turn(thread);
        self.thread_preview = thread.preview.clone();
        self.account_ref = thread.account_ref.clone();
        self.model_ref = thread.model_ref.clone();
        self.reasoning_effort = thread.reasoning_effort.clone();
        self.turn_count = turns.len();
        self.attention_title = summary::attention_title(thread);
        self.asked_question = summary::asked_question_in_text(thread);
        self.pending_question = summary::pending_question_item(thread);
        self.forked_from_thread_id = thread.forked_from_thread_id.clone();
        self.fill_canvas(thread);
    }

    /// The Canvas fields (`buildCanvasTree`'s per-thread text, before a generated recap).
    pub fn fill_canvas(&mut self, thread: &Thread) {
        use crate::recap;
        let turns = thread.turns.as_ref().map(|p| p.data.as_slice()).unwrap_or_default();
        self.project_id = thread.project_id.clone();
        self.created_at = thread.created_at.clone();
        self.last_turn_error = turns.last().filter(|t| t.status == "failed").and_then(|t| t.error.as_ref()).map(|e| e.message.clone());
        let digest = (!turns.is_empty()).then(|| recap::build_deterministic_filtered_recap(&recap::filter_thread_for_recap(thread)));
        let (title, summary) = digest.unwrap_or_default();
        self.canvas_title = if title.is_empty() { recap::derive_thread_title(thread) } else { title };
        self.canvas_summary = if summary.is_empty() { recap::derive_thread_summary(thread) } else { summary };
    }
}

pub trait Host {
    fn capabilities(&self) -> Capabilities;
    /// One Agent Protocol JSON-RPC call; the `result` value.
    fn request(&self, method: &str, params: Value) -> LocalFuture<Result<Value>>;
    /// Streams `thread_id`'s events after `cursor` (from the start when None).
    fn watch_thread(&self, thread_id: &str, cursor: Option<&str>) -> LocalFuture<Result<ThreadWatch>>;
    fn load_sidebar(&self) -> LocalFuture<Result<SidebarData>>;
    /// Hands the user back to the classic (TypeScript) UI.
    fn switch_to_classic(&self);
    /// The Desktop theme name ("light" | "warm" | "dark" | "dim"), when `appearance` is on.
    fn appearance(&self) -> LocalFuture<Result<Option<String>>> {
        Box::pin(async { Ok(None) })
    }
    /// One message per change of sidebar data (its notification name), when `sidebar_events` is on.
    fn sidebar_changes(&self) -> Option<async_channel::Receiver<String>> {
        None
    }
    /// Every memory write (the daemon's `memory/event` payload), when `memory` is on. One
    /// receiver: the UI takes it once.
    fn memory_events(&self) -> Option<async_channel::Receiver<Value>> {
        None
    }
    /// Where the UI keeps its own preferences (`native-ui.json`); None keeps them in memory.
    fn native_ui_config_path(&self) -> Option<std::path::PathBuf> {
        None
    }
    /// The agents a bot can run on, by harness id, when `bot_edit` is on.
    fn agent_ids(&self) -> LocalFuture<Result<Vec<String>>> {
        Box::pin(async { Ok(Vec::new()) })
    }
    /// Saves the Desktop theme, when `appearance_write` is on.
    fn set_theme(&self, _theme: &str) -> LocalFuture<Result<()>> {
        Box::pin(async { anyhow::bail!("This host cannot change the theme.") })
    }
    /// Desktop's `onboardingCompleted`, when the host knows it (None: no onboarding to respect).
    fn onboarding_completed(&self) -> LocalFuture<Result<Option<bool>>> {
        Box::pin(async { Ok(None) })
    }
    /// One Electron main call, as the renderer's `ipcRenderer.invoke(channel, ...args)` makes it
    /// (`window.noopDesktop`), when a `desktop_*` capability is on. The error is main's message.
    fn desktop_invoke(&self, _channel: &str, _args: Vec<Value>) -> LocalFuture<Result<Value>> {
        Box::pin(async { anyhow::bail!("This host has no Desktop bridge.") })
    }
    /// Main → renderer events (`channel`, payload) while the desktop bridge is connected. One
    /// receiver: the UI takes it once.
    fn desktop_events(&self) -> Option<async_channel::Receiver<(String, Value)>> {
        None
    }
}

/// Agent Protocol calls the UI makes, on any host.
impl dyn Host {
    /// `thread/read`: the thread with its turns and items.
    pub async fn read_thread(&self, thread_id: &str) -> Result<Thread> {
        let mut result = self.request("thread/read", json!({ "threadId": thread_id })).await?;
        Ok(serde_json::from_value(result["thread"].take())?)
    }

    /// `events/read` with `metadataOnly` (no thread/turn/item events), as the TS UI hydrates
    /// a thread: the side events (approvals, usage, warnings) and the latest cursor.
    pub async fn read_side_events(&self, thread_id: &str) -> Result<(String, Vec<ProtocolEvent>)> {
        let mut result =
            self.request("events/read", json!({ "threadId": thread_id, "metadataOnly": true })).await?;
        let cursor = result["cursor"].as_str().unwrap_or("0").to_string();
        // Events of a type this client does not decode are skipped, not an error.
        let events = result["events"]
            .as_array_mut()
            .map(|events| events.drain(..).filter_map(|e| serde_json::from_value(e).ok()).collect())
            .unwrap_or_default();
        Ok((cursor, events))
    }

    /// `thread/start` as that bot (field `botId`), as `noop exec --bot` starts it. Returns the thread id.
    pub async fn start_bot_thread(&self, bot_id: &str, model_ref: Option<&str>) -> Result<String> {
        let mut params = json!({ "botId": bot_id, "idempotencyKey": unique_id("thread") });
        if let Some(model_ref) = model_ref {
            params["modelRef"] = json!(model_ref);
        }
        let result = self.request("thread/start", params).await?;
        result["threadId"].as_str().map(str::to_string).context("thread/start returned no threadId")
    }

    /// `approval/respond` with one choice, as the TS ApprovalCard answers.
    pub async fn respond_approval(&self, thread_id: &str, approval_id: &str, choice_id: &str) -> Result<()> {
        self.request(
            "approval/respond",
            json!({
                "threadId": thread_id,
                "approvalId": approval_id,
                "choiceId": choice_id,
                "idempotencyKey": unique_id("approval"),
            }),
        )
        .await?;
        Ok(())
    }

    /// `turn/start` with one text part. Returns the turn id.
    pub async fn start_turn(&self, thread_id: &str, text: &str) -> Result<String> {
        let result = self
            .request(
                "turn/start",
                json!({
                    "threadId": thread_id,
                    "input": { "schemaVersion": "1", "parts": [{ "type": "text", "text": text }] },
                    "idempotencyKey": unique_id("turn"),
                }),
            )
            .await?;
        result["turnId"].as_str().map(str::to_string).context("turn/start returned no turnId")
    }
}

/// Unique within this process and across runs (wall clock nanos + counter).
pub fn unique_id(prefix: &str) -> String {
    use std::sync::atomic::{AtomicU64, Ordering};
    static COUNTER: AtomicU64 = AtomicU64::new(0);
    let nanos = web_time::SystemTime::now()
        .duration_since(web_time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    format!("native-{prefix}-{nanos:x}-{}", COUNTER.fetch_add(1, Ordering::Relaxed))
}

/// `YYYY-MM-DDTHH:MM:SS[.fff](Z|±HH:MM)` to ms since the epoch.
pub fn parse_iso_ms(s: &str) -> Option<i64> {
    let num = |range: std::ops::Range<usize>| s.get(range)?.parse::<i64>().ok();
    let (y, mo, d, h, mi, sec) = (num(0..4)?, num(5..7)?, num(8..10)?, num(11..13)?, num(14..16)?, num(17..19)?);
    let rest = &s[19..];
    let (frac, zone) = match rest.strip_prefix('.') {
        Some(r) => {
            let digits = r.find(|c: char| !c.is_ascii_digit()).unwrap_or(r.len());
            let ms = format!("{:0<3}", &r[..digits.min(3)]).parse::<i64>().ok()?;
            (ms, &r[digits..])
        }
        None => (0, rest),
    };
    let offset_min = match zone {
        "" | "Z" => 0,
        z => {
            let sign = if z.starts_with('-') { -1 } else { 1 };
            sign * (z.get(1..3)?.parse::<i64>().ok()? * 60 + z.get(4..6)?.parse::<i64>().ok()?)
        }
    };
    // Days from civil (Howard Hinnant).
    let y = if mo <= 2 { y - 1 } else { y };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let doy = (153 * (if mo > 2 { mo - 3 } else { mo + 9 }) + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146_097 + doe - 719_468;
    Some(((days * 24 + h) * 60 + mi - offset_min) * 60_000 + sec * 1000 + frac)
}

/// Ms since the epoch to `YYYY-MM-DDTHH:MM:SS.mmmZ` (JS `toISOString`).
pub fn iso_from_ms(ms: i64) -> String {
    let (days, rem) = (ms.div_euclid(86_400_000), ms.rem_euclid(86_400_000));
    // Civil from days (Howard Hinnant).
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + i64::from(m <= 2);
    let (h, mi, s, milli) = (rem / 3_600_000, rem / 60_000 % 60, rem / 1000 % 60, rem % 1000);
    format!("{y:04}-{m:02}-{d:02}T{h:02}:{mi:02}:{s:02}.{milli:03}Z")
}

/// Wall clock, ms since the epoch.
pub fn now_ms() -> i64 {
    web_time::SystemTime::now().duration_since(web_time::UNIX_EPOCH).map_or(0, |d| d.as_millis() as i64)
}

#[cfg(unix)]
pub use daemon::{DaemonHost, SWITCH_TO_CLASSIC_EXIT_CODE, connect_desktop, desktop_invoke};

#[cfg(unix)]
mod daemon {
    use std::{
        cell::RefCell,
        collections::{HashMap, HashSet},
        path::{Path, PathBuf},
        rc::Rc,
        sync::{Arc, Mutex},
    };

    use anyhow::Result;
    use serde_json::{Value, json};

    use super::{
        Capabilities, ChatSummary, EventBatch, Host, LocalFuture, SidebarData, ThreadWatch, WatchUpdate,
        parse_iso_ms, unique_id,
    };
    use crate::{
        Client, Notification,
        protocol::{BotsSnapshot, Party, SidebarState, Team, TeamMessage, Thread},
    };

    type Watches = Arc<Mutex<HashMap<String, async_channel::Sender<WatchUpdate>>>>;

    /// Daemon notifications after which the sidebar reloads.
    const SIDEBAR_NOTIFICATIONS: [&str; 5] =
        ["sidebar/changed", "orchestration/changed", "thread-recap/changed", "bot/changed", "thread/started"];

    /// The `noop app-server` daemon (Desktop). `switch_to_classic` exits with
    /// code 75, which the Electron side takes as "show the classic window again".
    pub struct DaemonHost {
        client: Client,
        watches: Watches,
        changes: async_channel::Receiver<String>,
        memory_events: async_channel::Receiver<Value>,
        /// `$NOOP_HOME/config/desktop-appearance.json`, where Desktop keeps its theme.
        appearance_file: Option<PathBuf>,
        /// `$NOOP_HOME`: Desktop's projects and driver preference, read for the Canvas.
        noop_home: Option<PathBuf>,
        /// Threads already read, so a reload reads only new and live ones.
        threads: Rc<RefCell<HashMap<String, Thread>>>,
        /// Electron main's bridge (`--desktop-socket`) and its forwarded events.
        desktop: Option<(Client, async_channel::Receiver<(String, Value)>)>,
    }

    pub const SWITCH_TO_CLASSIC_EXIT_CODE: i32 = 75;

    impl DaemonHost {
        /// Connects, does the Agent Protocol handshake, and routes watch notifications.
        pub fn connect(socket: &Path) -> Result<Self> {
            let (client, notifications) = Client::connect_unix(socket)?;
            futures_lite::future::block_on(client.initialize())?;
            let watches: Watches = Arc::default();
            let routes = watches.clone();
            // Pings only: a full channel drops them, a reload reads everything anyway.
            let (changes_tx, changes) = async_channel::bounded(64);
            let (memory_tx, memory_events) = async_channel::unbounded();
            std::thread::Builder::new().name("noop-watch-router".into()).spawn(move || {
                while let Ok(notification) = notifications.recv_blocking() {
                    if SIDEBAR_NOTIFICATIONS.contains(&notification.method.as_str()) {
                        let _ = changes_tx.try_send(notification.method);
                        continue;
                    }
                    if notification.method == "memory/event" {
                        let _ = memory_tx.try_send(notification.params);
                        continue;
                    }
                    route(&routes, notification);
                }
                for (_, tx) in routes.lock().unwrap().drain() {
                    let _ = tx.try_send(WatchUpdate::Ended("App Server connection closed.".into()));
                }
            })?;
            Ok(Self { client, watches, changes, memory_events, appearance_file: None, noop_home: None, threads: Rc::default(), desktop: None })
        }

        /// Reads the theme from this Noop home's Desktop appearance file, and Desktop's
        /// projects and driver preference for the Canvas.
        pub fn with_noop_home(mut self, noop_home: &Path) -> Self {
            self.appearance_file = Some(noop_home.join("config").join("desktop-appearance.json"));
            self.noop_home = Some(noop_home.to_path_buf());
            self
        }

        pub fn client(&self) -> &Client {
            &self.client
        }

        /// Connects to Electron main's bridge ([`connect_desktop`]).
        pub fn with_desktop_socket(mut self, socket: &Path) -> Result<Self> {
            self.desktop = Some(connect_desktop(socket)?);
            Ok(self)
        }
    }

    /// Electron main's bridge (`packages/desktop/src/core/native-ui-bridge.ts`): `desktop/invoke`
    /// requests and `desktop/event` notifications, JSONL on a unix socket, no handshake. Returns
    /// the client and the forwarded events (`channel`, payload).
    pub fn connect_desktop(socket: &Path) -> Result<(Client, async_channel::Receiver<(String, Value)>)> {
        let (client, notifications) = Client::connect_unix(socket)?;
        let (tx, rx) = async_channel::unbounded();
        std::thread::Builder::new().name("noop-desktop-events".into()).spawn(move || {
            while let Ok(notification) = notifications.recv_blocking() {
                if notification.method != "desktop/event" {
                    continue;
                }
                let mut params = notification.params;
                let Some(channel) = params["channel"].as_str().map(str::to_string) else { continue };
                let _ = tx.try_send((channel, params["payload"].take()));
            }
        })?;
        Ok((client, rx))
    }

    /// `desktop/invoke { channel, args }` on the bridge; the error is main's own message, as
    /// `ipcErrorMessage` shows it.
    pub fn desktop_invoke(client: Option<Client>, channel: &str, args: Vec<Value>) -> LocalFuture<Result<Value>> {
        let params = json!({ "channel": channel, "args": args });
        Box::pin(async move {
            let client = client.ok_or_else(|| anyhow::anyhow!("This host has no Desktop bridge."))?;
            client.request("desktop/invoke", params).await.map_err(|e| anyhow::anyhow!("{}", e.root_cause()))
        })
    }

    /// `events/watch-batch` and `events/watch-ended` go to their watch; other notifications are dropped.
    fn route(watches: &Watches, notification: Notification) {
        let params = notification.params;
        let Some(watch_id) = params["watchId"].as_str() else { return };
        match notification.method.as_str() {
            "events/watch-batch" => {
                let Some(tx) = watches.lock().unwrap().get(watch_id).cloned() else { return };
                match serde_json::from_value::<EventBatch>(params) {
                    Ok(batch) => {
                        let _ = tx.try_send(WatchUpdate::Batch(batch));
                    }
                    Err(error) => eprintln!("noop_client: dropping an events/watch-batch it cannot decode: {error}"),
                }
            }
            "events/watch-ended" => {
                let Some(tx) = watches.lock().unwrap().remove(watch_id) else { return };
                let reason = params["error"].as_str().or(params["reason"].as_str()).unwrap_or("ended");
                let _ = tx.try_send(WatchUpdate::Ended(reason.to_string()));
            }
            _ => {}
        }
    }

    /// A thread that can change without a sidebar notification: re-read on every reload.
    fn is_live(thread: &Thread) -> bool {
        matches!(thread.status.state.as_str(), "active" | "systemError")
            || !thread.status.blockers.is_empty()
            || crate::summary::has_open_turn(thread)
    }

    impl Host for DaemonHost {
        fn capabilities(&self) -> Capabilities {
            let mut caps = Capabilities {
                models_list: true,
                thread_goal: true,
                harness_config: true,
                output_json: true,
                appearance: self.appearance_file.is_some(),
                sidebar_update: true,
                thread_fork: true,
                thread_close: true,
                handoff: true,
                bot_delete: true,
                sidebar_events: true,
                group_chat: true,
                team_post: true,
                team_stop_party: true,
                team_add_bots: true,
                team_pending_messages: true,
                bot_edit: true,
                memory: true,
                schedules: true,
                review_run: true,
                review_start: true,
                appearance_write: self.appearance_file.is_some(),
                approval_rules: true,
                classic_settings: true,
                canvas: true,
                recap_sync: true,
                reveal_path: true,
                ..Default::default()
            };
            caps.set_desktop_bridge(self.desktop.is_some());
            caps
        }

        fn request(&self, method: &str, params: Value) -> LocalFuture<Result<Value>> {
            let client = self.client.clone();
            let method = method.to_string();
            Box::pin(async move { client.request(&method, params).await })
        }

        /// Daemon `events/watch`: it pushes `events/watch-batch` until `events/unwatch`.
        fn watch_thread(&self, thread_id: &str, cursor: Option<&str>) -> LocalFuture<Result<ThreadWatch>> {
            let watch_id = unique_id("watch");
            let (tx, rx) = async_channel::unbounded();
            // Registered before the request: batches can arrive before its response.
            self.watches.lock().unwrap().insert(watch_id.clone(), tx);
            let mut params = json!({ "watchId": watch_id, "threadId": thread_id });
            if let Some(cursor) = cursor {
                params["cursor"] = json!(cursor);
            }
            let (client, watches) = (self.client.clone(), self.watches.clone());
            Box::pin(async move {
                if let Err(error) = client.request("events/watch", params).await {
                    watches.lock().unwrap().remove(&watch_id);
                    return Err(error);
                }
                Ok(ThreadWatch::new(rx, move || {
                    watches.lock().unwrap().remove(&watch_id);
                    let _ = client.send_request("events/unwatch", json!({ "watchId": watch_id }));
                }))
            })
        }

        /// `sidebar/get`, `bot/list`, `orchestration/snapshot`, `thread-recap/snapshot`,
        /// `thread/list`, then `thread/read` (8 in flight) for threads not read before and
        /// for live ones: no daemon method returns thread summaries in bulk.
        fn load_sidebar(&self) -> LocalFuture<Result<SidebarData>> {
            let client = self.client.clone();
            let cache = self.threads.clone();
            let noop_home = self.noop_home.clone();
            Box::pin(async move {
                let state: SidebarState = serde_json::from_value(client.request("sidebar/get", json!({})).await?)?;
                let bots: BotsSnapshot = serde_json::from_value(client.request("bot/list", json!({})).await?)?;
                let mut snapshot = client.request("orchestration/snapshot", json!({})).await?;
                let teams: Vec<Team> = serde_json::from_value(snapshot["teams"].take()).unwrap_or_default();
                let parties: Vec<Party> = serde_json::from_value(snapshot["parties"].take()).unwrap_or_default();
                let messages: Vec<TeamMessage> = serde_json::from_value(snapshot["messages"].take()).unwrap_or_default();
                let lineage = serde_json::from_value(snapshot["lineage"].take()).unwrap_or_default();
                let mut recap_snapshot = client.request("thread-recap/snapshot", json!({})).await?;
                let recaps = recap_snapshot["recaps"].take();
                let generating: Vec<String> = serde_json::from_value(recap_snapshot["generatingThreadIds"].take()).unwrap_or_default();
                let ids = client.list_thread_ids().await?;
                let busy_parties: HashSet<&str> = parties
                    .iter()
                    .filter(|p| matches!(p.status.as_str(), "starting" | "working"))
                    .filter_map(|p| p.thread_id.as_deref())
                    .collect();
                let stale: Vec<String> = {
                    let cache = cache.borrow();
                    ids.iter()
                        .filter(|id| cache.get(*id).is_none_or(|t| is_live(t) || busy_parties.contains(id.as_str())))
                        .cloned()
                        .collect()
                };
                let fresh = client.read_threads(&stale, 8).await?;
                let mut cache = cache.borrow_mut();
                let listed: HashSet<&String> = ids.iter().collect();
                cache.retain(|id, _| listed.contains(id));
                for thread in fresh {
                    cache.insert(thread.thread_id.clone(), thread);
                }
                let threads: Vec<&Thread> = ids.iter().filter_map(|id| cache.get(id)).collect();
                let mut data = sidebar_data(state, bots, teams, parties, messages, &recaps, &threads);
                data.recaps = serde_json::from_value(recaps).unwrap_or_default();
                data.generating_recap_ids = generating;
                data.lineage = lineage;
                if let Some(home) = &noop_home {
                    (data.projects, data.active_project_id) = desktop_projects(home);
                    data.driver_id = desktop_driver_id(home);
                }
                Ok(data)
            })
        }

        fn switch_to_classic(&self) {
            std::process::exit(SWITCH_TO_CLASSIC_EXIT_CODE);
        }

        fn appearance(&self) -> LocalFuture<Result<Option<String>>> {
            let file = self.appearance_file.clone();
            Box::pin(async move {
                let Some(file) = file else { return Ok(None) };
                let Ok(text) = std::fs::read_to_string(&file) else { return Ok(None) };
                let value: Value = serde_json::from_str(&text)?;
                Ok(value["theme"].as_str().map(str::to_string))
            })
        }

        fn sidebar_changes(&self) -> Option<async_channel::Receiver<String>> {
            Some(self.changes.clone())
        }

        fn memory_events(&self) -> Option<async_channel::Receiver<Value>> {
            Some(self.memory_events.clone())
        }

        fn native_ui_config_path(&self) -> Option<PathBuf> {
            Some(self.appearance_file.as_ref()?.with_file_name("native-ui.json"))
        }

        /// No daemon method lists the agents Desktop detected on this computer; Desktop's
        /// `managedAgentIds` (the agents the user manages, in the same appearance file) stand in.
        fn agent_ids(&self) -> LocalFuture<Result<Vec<String>>> {
            let file = self.appearance_file.clone();
            Box::pin(async move {
                let Some(text) = file.and_then(|f| std::fs::read_to_string(f).ok()) else { return Ok(Vec::new()) };
                let value: Value = serde_json::from_str(&text)?;
                Ok(serde_json::from_value(value["managedAgentIds"].clone()).unwrap_or_default())
            })
        }

        /// Desktop main keeps its own copy of the appearance in memory and does not see this
        /// write until it reads the file again.
        fn set_theme(&self, theme: &str) -> LocalFuture<Result<()>> {
            let file = self.appearance_file.clone();
            let theme = theme.to_string();
            Box::pin(async move {
                let file = file.ok_or_else(|| anyhow::anyhow!("Desktop appearance is not ready."))?;
                super::StoredAppearance::write_theme(&file, &theme)
            })
        }

        fn onboarding_completed(&self) -> LocalFuture<Result<Option<bool>>> {
            let file = self.appearance_file.clone();
            Box::pin(async move {
                let Some(file) = file else { return Ok(None) };
                Ok(Some(super::StoredAppearance::read_onboarding_completed(&file)?))
            })
        }

        fn desktop_invoke(&self, channel: &str, args: Vec<Value>) -> LocalFuture<Result<Value>> {
            desktop_invoke(self.desktop.as_ref().map(|(client, _)| client.clone()), channel, args)
        }

        fn desktop_events(&self) -> Option<async_channel::Receiver<(String, Value)>> {
            self.desktop.as_ref().map(|(_, rx)| rx.clone())
        }
    }

    /// Desktop's projects as main's `DesktopWorkspaceController` stores them
    /// (`workspaces/desktop-workspace.v2.json`: `{ version: 2, activeProjectId, projects:
    /// [{ projectId, root }] }`), named by their folder; none when the file is missing or another version.
    pub(super) fn desktop_projects(noop_home: &Path) -> (Vec<super::CanvasProject>, Option<String>) {
        let file = noop_home.join("workspaces").join("desktop-workspace.v2.json");
        let Some(value) = std::fs::read_to_string(file).ok().and_then(|t| serde_json::from_str::<Value>(&t).ok()) else {
            return (Vec::new(), None);
        };
        if value["version"].as_u64() != Some(2) {
            return (Vec::new(), None);
        }
        let projects = value["projects"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|p| {
                let (project_id, root) = (p["projectId"].as_str()?, p["root"].as_str()?);
                let display_name = Path::new(root).file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_else(|| root.to_string());
                Some(super::CanvasProject { project_id: project_id.to_string(), root: root.to_string(), display_name })
            })
            .collect();
        (projects, value["activeProjectId"].as_str().map(str::to_string))
    }

    /// `config/desktop-driver-preference.json` `driverId`.
    pub(super) fn desktop_driver_id(noop_home: &Path) -> Option<String> {
        let text = std::fs::read_to_string(noop_home.join("config").join("desktop-driver-preference.json")).ok()?;
        serde_json::from_str::<Value>(&text).ok()?["driverId"].as_str().map(str::to_string)
    }

    /// `threadTitle` (unified-chat-ui BotSidebar): the thread's title, else its generated
    /// recap title, else its preview. The user's rename (`threadTitles`) is applied by the UI.
    fn thread_title(thread: &Thread, recaps: &Value) -> String {
        let recap = recaps[&thread.thread_id]["title"].as_str().map(str::trim).filter(|t| !t.is_empty());
        thread
            .title
            .as_deref()
            .filter(|t| !t.trim().is_empty())
            .or(recap)
            .or((!thread.preview.trim().is_empty()).then_some(thread.preview.as_str()))
            .unwrap_or("Chat")
            .to_string()
    }

    fn sidebar_data(
        state: SidebarState,
        bots: BotsSnapshot,
        teams: Vec<Team>,
        parties: Vec<Party>,
        messages: Vec<TeamMessage>,
        recaps: &Value,
        threads: &[&Thread],
    ) -> SidebarData {
        let mut chats = Vec::new();
        for thread in threads {
            let id = thread.thread_id.as_str();
            if thread.status.state == "closed" {
                continue;
            }
            // Unread when the chat moved after the user last viewed it; never viewed counts as read.
            let unread = state.last_viewed_at.get(id).is_some_and(|viewed| {
                parse_iso_ms(&thread.recency_at).is_some_and(|at| at > parse_iso_ms(viewed).unwrap_or(0))
            });
            let mut chat = ChatSummary {
                thread_id: id.to_string(),
                bot_id: bots.thread_bots.get(id).cloned().unwrap_or_default(),
                title: thread_title(thread, recaps).lines().next().unwrap_or("").to_string(),
                preview: thread.latest_message_preview(),
                activity_at: thread.recency_at.clone(),
                unread,
                ..Default::default()
            };
            chat.fill_from_thread(thread);
            chats.push(chat);
        }
        let group_auto_titles = teams
            .iter()
            .filter_map(|team| {
                let recap = &recaps[format!("team:{}", team.team_id)];
                let title = recap["title"].as_str().map(str::trim).filter(|t| !t.is_empty())?;
                (recap["source"].as_str() != Some("filtered-digest")).then(|| (team.team_id.clone(), title.to_string()))
            })
            .collect();
        SidebarData {
            sections: state.sections,
            pinned_bot_ids: state.pinned_bot_ids,
            hidden_bot_ids: state.hidden_bot_ids,
            expanded_bot_ids: state.expanded_bot_ids,
            // As Desktop's `rendererBotsSnapshot`: temporary bots never reach the UI.
            bots: bots.bots.into_iter().filter(|b| !b.temporary).collect(),
            bot_problems: bots.problems,
            chats,
            archived_thread_ids: state.archived_thread_ids,
            last_viewed_at: state.last_viewed_at,
            thread_titles: state.thread_titles,
            group_titles: state.group_titles,
            teams,
            parties,
            team_messages: messages,
            group_auto_titles,
            ..Default::default()
        }
    }
}

#[cfg(test)]
mod tests {
    // No TS test covers `DesktopAppearanceController`; these follow `readStoredAppearance` and
    // `#persist` in `packages/desktop/src/core/desktop-appearance.ts`.
    #[test]
    fn stored_appearance_reads_main_format() {
        let main_wrote = "{\"version\":1,\"theme\":\"dim\",\"onboardingCompleted\":true,\"tourCompleted\":true,\"managedAgentIds\":[\"codex\",\"claude\"],\"memoryEnabled\":false,\"workerWorktrees\":true,\"nativeUi\":true}\n";
        let stored = super::StoredAppearance::parse(main_wrote).unwrap();
        assert_eq!((stored.theme.as_str(), stored.onboarding_completed), ("dim", true));
    }

    // `setTheme`: the same theme writes nothing; a change keeps every other key; restoring the
    // theme gives the original bytes back. No file: nothing is created, and onboarding counts as not done.
    #[test]
    fn write_theme_changes_only_the_theme_and_never_creates_the_file() {
        let dir = std::env::temp_dir().join(super::unique_id("appearance-test"));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("desktop-appearance.json");
        assert_eq!(super::StoredAppearance::write_theme(&file, "dark").unwrap_err().to_string(), "Desktop appearance is not ready.");
        assert!(!file.exists());
        assert!(!super::StoredAppearance::read_onboarding_completed(&file).unwrap());
        // As an older Desktop wrote it: no `nativeUi`.
        let original = "{\"version\":1,\"theme\":\"light\",\"onboardingCompleted\":true,\"tourCompleted\":false,\"managedAgentIds\":[\"codex\"],\"memoryEnabled\":true,\"workerWorktrees\":false}\n";
        std::fs::write(&file, original).unwrap();
        super::StoredAppearance::write_theme(&file, "dim").unwrap();
        assert_eq!(std::fs::read_to_string(&file).unwrap(), original.replace("\"light\"", "\"dim\""));
        assert!(super::StoredAppearance::write_theme(&file, "system").is_err());
        super::StoredAppearance::write_theme(&file, "light").unwrap();
        assert_eq!(std::fs::read_to_string(&file).unwrap(), original);
        assert!(super::StoredAppearance::read_onboarding_completed(&file).unwrap());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn stored_appearance_defaults_and_rejects_like_read_stored_appearance() {
        // A file from before the switches existed still reads.
        let old = super::StoredAppearance::parse(r#"{"version":1,"theme":"light","onboardingCompleted":false,"managedAgentIds":[]}"#).unwrap();
        assert!(!old.onboarding_completed);
        for bad in [
            r#"{"version":2,"theme":"light","onboardingCompleted":true,"managedAgentIds":[]}"#,
            r#"{"version":1,"theme":"system","onboardingCompleted":true,"managedAgentIds":[]}"#,
            r#"{"version":1,"theme":"light","managedAgentIds":[]}"#,
            r#"{"version":1,"theme":"light","onboardingCompleted":true}"#,
        ] {
            assert_eq!(super::StoredAppearance::parse(bad).unwrap_err().to_string(), "Desktop appearance is invalid.", "{bad}");
        }
    }

    #[test]
    fn iso_round_trips_like_to_iso_string() {
        for iso in ["1970-01-01T00:00:00.000Z", "2026-12-20T09:05:07.123Z", "2024-02-29T23:59:59.999Z"] {
            assert_eq!(super::iso_from_ms(super::parse_iso_ms(iso).unwrap()), iso);
        }
    }
}
