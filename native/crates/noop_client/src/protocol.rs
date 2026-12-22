//! The Agent Protocol shapes this client reads, hand-written from
//! `packages/agent-runtime-contracts/src/canonical-model.ts` (and
//! `canonical-input.ts`) and the daemon's `app-server-daemon/protocol.ts`.
//! Unknown fields are ignored. An item of an unknown type, or one whose body
//! does not decode, keeps its base fields and type name with
//! [`ItemBody::Unknown`]; nested unions fall back to an `Unknown` variant; and
//! unknown event types decode as `EventPayload::Other`.

use serde::{Deserialize, Deserializer, de::Error as _};
use serde_json::Value;

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Thread {
    pub thread_id: String,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub preview: String,
    #[serde(default)]
    pub recency_at: String,
    #[serde(default)]
    pub status: ThreadStatus,
    #[serde(default)]
    pub turns: Option<Page<Turn>>,
    #[serde(default)]
    pub model_ref: Option<String>,
    /// The reasoning effort the harness reports for the thread.
    #[serde(default)]
    pub reasoning_effort: Option<String>,
    #[serde(default)]
    pub goal: Option<ThreadGoal>,
    #[serde(default)]
    pub capabilities: ThreadCapabilities,
    /// Which account/harness runs the thread (`claude:...`, `agent:<harness>`, `acct-...`).
    #[serde(default)]
    pub account_ref: Option<String>,
    /// Set on a `thread/fork` result: the thread it was forked from.
    #[serde(default)]
    pub forked_from_thread_id: Option<String>,
    #[serde(default)]
    pub project_id: String,
    /// ISO time; orders the Canvas tree's siblings.
    #[serde(default)]
    pub created_at: String,
}

#[derive(Clone, Debug, Default, Deserialize)]
pub struct ThreadStatus {
    #[serde(default)]
    pub state: String,
    /// "approval" | "userInput" | "runtimeRecovery".
    #[serde(default)]
    pub blockers: Vec<String>,
}

/// `AgentThreadGoal`.
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ThreadGoal {
    pub objective: String,
    pub status: String,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ThreadCapabilities {
    /// Absent on threads persisted before steering existed: false.
    pub can_steer: bool,
    pub can_interrupt: bool,
}

impl Thread {
    /// The sidebar label: the title, else the first line of the preview.
    pub fn label(&self) -> String {
        match self.title.as_deref().filter(|t| !t.trim().is_empty()) {
            Some(title) => title.to_string(),
            None => self.preview.lines().next().unwrap_or("").to_string(),
        }
    }

    /// The latest user or assistant message as one plain line (`latestMessagePreview`).
    pub fn latest_message_preview(&self) -> String {
        crate::summary::latest_message_preview(self)
    }
}

#[derive(Clone, Debug, Default, Deserialize)]
pub struct Page<T> {
    #[serde(default)]
    pub data: Vec<T>,
}

/// `AgentError`.
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AgentError {
    pub code: String,
    pub message: String,
    pub retryable: bool,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Turn {
    pub turn_id: String,
    #[serde(default)]
    pub status: String,
    #[serde(default)]
    pub items: Vec<Item>,
    #[serde(default)]
    pub usage_reports: Vec<UsageReport>,
    #[serde(default)]
    pub error: Option<AgentError>,
    #[serde(default)]
    pub started_at: Option<String>,
    #[serde(default)]
    pub completed_at: Option<String>,
    #[serde(default)]
    pub duration_ms: Option<f64>,
}

impl Turn {
    pub fn is_terminal(&self) -> bool {
        is_terminal_status(&self.status)
    }

    /// The turn-scoped usage report, if the runtime sent one.
    pub fn turn_usage(&self) -> Option<&TokenUsage> {
        self.usage_reports.iter().rev().find(|r| r.scope == "turn").map(|r| &r.tokens)
    }
}

pub fn is_terminal_status(status: &str) -> bool {
    matches!(status, "completed" | "interrupted" | "failed" | "cancelled")
}

#[derive(Clone, Debug, Default, Deserialize)]
pub struct UsageReport {
    #[serde(default)]
    pub scope: String,
    #[serde(default)]
    pub tokens: TokenUsage,
    /// The tools a model call requested.
    #[serde(default)]
    pub tools: Vec<String>,
}

#[derive(Clone, Copy, Debug, Default, Deserialize, serde::Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct TokenUsage {
    pub total_tokens: u64,
    pub input_tokens: u64,
    pub cached_input_tokens: u64,
    pub cache_write_input_tokens: u64,
    pub output_tokens: u64,
    pub reasoning_output_tokens: u64,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UsageSnapshot {
    #[serde(default)]
    pub total: TokenUsage,
    #[serde(default)]
    pub last: TokenUsage,
    #[serde(default)]
    pub model_ref: Option<String>,
    #[serde(default)]
    pub model_context_window: Option<u64>,
}

/// One transcript item (`AgentItem`): the base fields every type carries, its
/// type name, and the type's own fields in [`ItemBody`].
#[derive(Clone, Debug, Default)]
pub struct Item {
    pub item_id: String,
    pub turn_id: String,
    pub status: String,
    pub visibility: String,
    pub error: Option<AgentError>,
    /// The `type` field as sent, also for an item that decoded as [`ItemBody::Unknown`].
    pub kind: String,
    pub body: ItemBody,
}

impl<'de> Deserialize<'de> for Item {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct Base {
            item_id: String,
            turn_id: String,
            #[serde(default)]
            status: String,
            #[serde(default)]
            visibility: String,
            #[serde(default)]
            error: Option<AgentError>,
        }
        let value = Value::deserialize(deserializer)?;
        let base = Base::deserialize(&value).map_err(D::Error::custom)?;
        let kind = value.get("type").and_then(Value::as_str).unwrap_or("").to_string();
        let body = ItemBody::deserialize(&value).unwrap_or(ItemBody::Unknown);
        Ok(Item {
            item_id: base.item_id,
            turn_id: base.turn_id,
            status: base.status,
            visibility: base.visibility,
            error: base.error,
            kind,
            body,
        })
    }
}

/// The 16 `AgentItem` types.
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum ItemBody {
    UserMessage(UserMessage),
    HookPrompt(HookPrompt),
    AgentMessage(AgentMessage),
    Plan(Plan),
    Reasoning(Reasoning),
    CommandExecution(CommandExecution),
    FileChange(FileChangeItem),
    ToolCall(ToolCall),
    Collaboration(Collaboration),
    SubagentActivity(SubagentActivity),
    WebSearch(WebSearch),
    ImageView(ImageView),
    Sleep(Sleep),
    ImageGeneration(ImageGeneration),
    ReviewMode(ReviewMode),
    ContextCompaction(ContextCompaction),
    /// A type this client does not know, or a known type whose fields did not decode.
    #[default]
    #[serde(other)]
    Unknown,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct UserMessage {
    pub content: Vec<InputPart>,
}

/// `AgentInputPart` (canonical-input.ts).
#[derive(Clone, Debug, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum InputPart {
    Text {
        #[serde(default)]
        text: String,
    },
    Image {
        #[serde(default)]
        content: Artifact,
    },
    Audio {
        #[serde(default)]
        content: Artifact,
    },
    File {
        #[serde(default)]
        content: Artifact,
    },
    Skill {
        #[serde(default)]
        name: String,
    },
    Mention {
        #[serde(default)]
        label: String,
    },
    Context {
        #[serde(default)]
        label: Option<String>,
    },
    #[serde(other)]
    Unknown,
}

/// `ArtifactContent`.
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Artifact {
    pub artifact_ref: String,
    pub media_type: String,
    pub name: Option<String>,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct HookPrompt {
    pub fragments: Vec<HookFragment>,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct HookFragment {
    pub text: String,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AgentMessage {
    pub text: String,
    /// "commentary" | "final" | "unknown".
    pub phase: Option<String>,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Plan {
    pub text: String,
    pub explanation: Option<String>,
    pub steps: Vec<PlanStep>,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct PlanStep {
    pub step_id: String,
    pub text: String,
    /// "pending" | "inProgress" | "completed" | "failed" | "skipped".
    pub status: String,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Reasoning {
    pub summary: Vec<String>,
    pub content: Vec<String>,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct CommandExecution {
    pub command: String,
    pub cwd: Option<WorkspacePath>,
    pub actions: Vec<CommandAction>,
    pub output: Option<TextPreview>,
    pub exit_code: Option<i64>,
    pub duration_ms: Option<f64>,
    /// UTF-8 bytes of the full result text (the usage dialog's estimate).
    pub result_text_bytes: Option<u64>,
}

/// `AgentCommandAction`; `unknown` and any unrecognized type are [`CommandAction::Unknown`].
#[derive(Clone, Debug, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum CommandAction {
    Read {
        #[serde(default)]
        name: String,
        #[serde(default)]
        path: WorkspacePath,
    },
    ListFiles {
        #[serde(default)]
        path: Option<WorkspacePath>,
    },
    Search {
        #[serde(default)]
        query: Option<String>,
    },
    #[serde(other)]
    Unknown,
}

impl CommandAction {
    pub fn type_name(&self) -> &'static str {
        match self {
            CommandAction::Read { .. } => "read",
            CommandAction::ListFiles { .. } => "listFiles",
            CommandAction::Search { .. } => "search",
            CommandAction::Unknown => "unknown",
        }
    }
}

/// `{ preview, artifactRef?, truncated }` (command output, diffs).
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct TextPreview {
    pub preview: String,
    pub truncated: bool,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct FileChangeItem {
    pub changes: Vec<FileChange>,
    pub aggregate_diff: Option<TextPreview>,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct FileChange {
    pub path: WorkspacePath,
    /// "add" | "update" | "delete" | "move" | "unknown".
    pub change_kind: String,
    pub moved_from: Option<WorkspacePath>,
    pub diff: Option<TextPreview>,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspacePath {
    #[serde(default)]
    pub relative_path: String,
    #[serde(default)]
    pub display_path: Option<String>,
}

impl WorkspacePath {
    pub fn shown(&self) -> &str {
        self.display_path.as_deref().unwrap_or(&self.relative_path)
    }
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ToolCall {
    /// "mcp" | "dynamic" | "integration" | "unknown".
    pub tool_call_kind: String,
    pub tool: Tool,
    pub arguments: Option<Value>,
    pub output: Option<ToolOutput>,
    pub duration_ms: Option<f64>,
    /// UTF-8 bytes of the full result text (the usage dialog's estimate).
    pub result_text_bytes: Option<u64>,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Tool {
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub display_name: Option<String>,
    #[serde(default)]
    pub namespace: Option<String>,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ToolOutput {
    pub success: Option<bool>,
    pub content: Vec<ToolContent>,
    pub error: Option<AgentError>,
}

/// One entry of `AgentToolOutput.content`.
#[derive(Clone, Debug, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum ToolContent {
    Text {
        #[serde(default)]
        text: String,
    },
    Image {
        #[serde(default)]
        content: Artifact,
    },
    Audio {
        #[serde(default)]
        content: Artifact,
    },
    #[serde(rename_all = "camelCase")]
    Resource {
        #[serde(default)]
        artifact_ref: String,
    },
    Data {
        #[serde(default)]
        value: Value,
    },
    #[serde(other)]
    Unknown,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Collaboration {
    /// "spawn" | "send" | "resume" | "wait" | "close".
    pub action: String,
    pub receiver_thread_ids: Vec<String>,
    pub prompt: Option<String>,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct SubagentActivity {
    pub activity_kind: String,
    pub agent_thread_id: String,
    pub graph_path: Option<String>,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct WebSearch {
    pub query: Option<String>,
    pub action: Option<String>,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ImageView {
    pub content: Artifact,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Sleep {
    pub duration_ms: Option<f64>,
    pub reason: Option<String>,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ImageGeneration {
    pub prompt: Option<String>,
    pub outputs: Vec<Artifact>,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ReviewMode {
    /// "entered" | "exited".
    pub transition: String,
    pub review: String,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ContextCompaction {
    pub covered_item_ids: Option<Vec<String>>,
}

impl Item {
    /// An agentMessage's text.
    pub fn agent_text(&self) -> Option<&str> {
        match &self.body {
            ItemBody::AgentMessage(message) => Some(&message.text),
            _ => None,
        }
    }

    /// commandExecution: the output preview and whether the runtime truncated it.
    pub fn command_output(&self) -> Option<(&str, bool)> {
        match &self.body {
            ItemBody::CommandExecution(command) => command.output.as_ref().map(|o| (o.preview.as_str(), o.truncated)),
            _ => None,
        }
    }

    /// The text parts of a userMessage, joined.
    pub fn user_text(&self) -> String {
        let ItemBody::UserMessage(message) = &self.body else { return String::new() };
        message
            .content
            .iter()
            .filter_map(|p| match p {
                InputPart::Text { text } => Some(text.as_str()),
                _ => None,
            })
            .collect::<Vec<_>>()
            .join("\n")
    }
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProtocolEvent {
    #[serde(default)]
    pub cursor: String,
    #[serde(default)]
    pub thread_id: String,
    pub event: EventPayload,
}

/// `AgentProtocolEventPayload`.
#[derive(Clone, Debug, Deserialize)]
#[serde(tag = "type")]
pub enum EventPayload {
    #[serde(rename = "thread.changed")]
    ThreadChanged { thread: Thread },
    #[serde(rename = "thread.deleted", rename_all = "camelCase")]
    ThreadDeleted {
        #[serde(default)]
        thread_id: String,
    },
    #[serde(rename = "turn.changed")]
    TurnChanged { turn: Turn },
    #[serde(rename = "item.changed")]
    ItemChanged { item: Item },
    #[serde(rename = "usage.updated")]
    UsageUpdated { usage: UsageSnapshot },
    #[serde(rename = "approval.changed")]
    ApprovalChanged { approval: Approval },
    #[serde(rename = "userInput.changed")]
    UserInputChanged { request: UserInputRequest },
    #[serde(rename = "warning.raised")]
    WarningRaised { warning: Warning },
    #[serde(other)]
    Other,
}

/// `AgentUserInputRequest`.
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UserInputRequest {
    pub input_request_id: String,
    #[serde(default)]
    pub thread_id: String,
    #[serde(default)]
    pub status: String,
    #[serde(default)]
    pub questions: Vec<UserInputQuestion>,
}

/// `AgentUserInputQuestion`.
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct UserInputQuestion {
    pub question_id: String,
    pub header: String,
    pub prompt: String,
    pub secret: bool,
    pub allow_other: bool,
    pub min_selections: u32,
    pub max_selections: u32,
    pub options: Option<Vec<UserInputOption>>,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct UserInputOption {
    pub option_id: String,
    pub label: String,
    pub description: String,
}

/// `AgentWarning`.
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Warning {
    pub code: String,
    pub message: String,
    /// "info" | "warning" | "error".
    pub severity: String,
    pub recoverable: bool,
}

/// `AgentApproval` (canonical-model.ts): a harness asks before it acts.
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Approval {
    pub approval_id: String,
    pub thread_id: String,
    #[serde(default)]
    pub turn_id: String,
    #[serde(default)]
    pub item_id: String,
    #[serde(default)]
    pub status: String,
    #[serde(default)]
    pub reason: Option<String>,
    pub action: Value,
    #[serde(default)]
    pub choices: Vec<ApprovalChoice>,
    /// Set when a Noop "always allow" command rule answered this approval.
    #[serde(default)]
    pub auto_approved_by_rule: Option<String>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ApprovalChoice {
    pub choice_id: String,
    #[serde(default)]
    pub label: String,
    #[serde(default)]
    pub decision: String,
    #[serde(default)]
    pub scope: String,
    /// `{ kind, value }`: the standing rule a "policy" choice creates.
    #[serde(default)]
    pub amendment: Option<Value>,
}

impl Approval {
    /// The one-shot choice for `decision` ("allow" | "deny"): scope once, else the first of that decision.
    pub fn one_shot(&self, decision: &str) -> Option<&ApprovalChoice> {
        self.choices
            .iter()
            .find(|c| c.decision == decision && c.scope == "once")
            .or_else(|| self.choices.iter().find(|c| c.decision == decision))
    }

    /// What is asked, as ApprovalCard's `approvalDetail` titles it, and the command or paths.
    pub fn summary(&self) -> (String, Option<String>) {
        let action = &self.action;
        let str_of = |v: &Value| v.as_str().unwrap_or("").to_string();
        match action["type"].as_str().unwrap_or("") {
            "command" => ("Allow command?".into(), Some(str_of(&action["command"]))),
            "fileChange" => {
                let paths: Vec<String> = action["changes"]
                    .as_array()
                    .map(|changes| {
                        changes
                            .iter()
                            .filter_map(|c| {
                                c["path"]["displayPath"].as_str().or(c["path"]["relativePath"].as_str()).map(str::to_string)
                            })
                            .collect()
                    })
                    .unwrap_or_default();
                ("Allow file changes?".into(), (!paths.is_empty()).then(|| paths.join(", ")))
            }
            "networkAccess" => (format!("Allow network access to {}?", str_of(&action["host"])), None),
            "toolCall" => {
                let tool = &action["tool"];
                let name = tool["displayName"].as_str().or(tool["name"].as_str()).unwrap_or("a tool");
                (format!("Allow {name}?"), action.get("arguments").map(|a| a.to_string()))
            }
            "permissions" => ("Allow permissions?".into(), Some(action["requestedCapabilities"].to_string())),
            _ => ("Approval required".into(), None),
        }
    }
}

/// `sidebar/get` (daemon): the stored sidebar layout (agent-runtime-contracts SidebarState).
#[derive(Clone, Debug, Default, Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase", default)]
pub struct SidebarState {
    pub sections: Vec<SidebarSection>,
    pub pinned_bot_ids: Vec<String>,
    pub hidden_bot_ids: Vec<String>,
    pub expanded_bot_ids: Vec<String>,
    pub archived_thread_ids: std::collections::HashMap<String, String>,
    pub last_viewed_at: std::collections::HashMap<String, String>,
    pub thread_titles: std::collections::HashMap<String, String>,
    pub group_titles: std::collections::HashMap<String, String>,
}

#[derive(Clone, Debug, Default, Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase", default)]
pub struct SidebarSection {
    pub id: String,
    pub name: String,
    pub collapsed: bool,
    pub bot_ids: Vec<String>,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Bot {
    pub bot_id: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub created_at: String,
    #[serde(default)]
    pub model_ref: Option<String>,
    /// The harness the bot runs on ("cursor", "codex", ...).
    #[serde(default)]
    pub harness: Option<String>,
    // The rest of `BotRecord` (agent-runtime-contracts bots.ts), for the Bots page and editor.
    #[serde(default)]
    pub charter: String,
    #[serde(default)]
    pub intro: Option<String>,
    #[serde(default)]
    pub capabilities: Vec<String>,
    #[serde(default)]
    pub recruitable: bool,
    #[serde(default)]
    pub host_mcp_servers: Option<bool>,
    #[serde(default)]
    pub account_ref: Option<String>,
    /// "user" | "system" | "bot:<botId>".
    #[serde(default)]
    pub created_by: String,
    #[serde(default)]
    pub avatar: Option<String>,
    #[serde(default)]
    pub color: Option<String>,
    /// An optional single emoji shown before the name (the Add bots menu).
    #[serde(default)]
    pub emoji: Option<String>,
    #[serde(default)]
    pub temporary: bool,
}

/// `BotListResult.problems`: a bot folder that could not be read.
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct BotProblem {
    pub bot_id: String,
    pub path: String,
    pub error: String,
}

/// `BotTemplate` (`bot/templates`).
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct BotTemplate {
    pub template_id: String,
    pub name: String,
    pub charter: String,
    pub intro: String,
    pub capabilities: Vec<String>,
    /// The harness the template's chip shows.
    pub suggested_harness: String,
}

/// `bot/list` (daemon): the bots and which bot each thread runs as.
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct BotsSnapshot {
    pub bots: Vec<Bot>,
    pub problems: Vec<BotProblem>,
    pub thread_bots: std::collections::HashMap<String, String>,
}

/// A team party from `orchestration/snapshot`; member threads are not chats of their own.
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Party {
    pub team_id: String,
    pub role: String,
    pub thread_id: Option<String>,
    pub name: String,
    /// `TeamPartyStatus`: "not started" | "starting" | "working" | "idle" | "stopped" | "failed".
    pub status: String,
    pub agent_id: String,
    pub bot_id: String,
    pub created_at: String,
    pub temporary: bool,
    pub model_ref: Option<String>,
    pub assignment: Option<String>,
    pub last_error: Option<String>,
    /// ISO time, or "unknown".
    pub limited_until: Option<String>,
}

/// `Team` (agent-runtime-contracts teams.ts).
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Team {
    pub team_id: String,
    pub leader_thread_id: String,
    pub created_at: String,
    pub ended_at: Option<String>,
    pub loop_held: bool,
}

/// `CanvasLineageRecord`, the fields a fork and the Canvas read.
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct LineageRecord {
    pub parent_thread_id: Option<String>,
    /// "root" | "handoff" | "fork".
    pub relation: String,
    pub forked_from_thread_id: Option<String>,
}

/// `TeamMessage` (agent-runtime-contracts teams.ts).
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct TeamMessage {
    pub team_id: String,
    pub from: String,
    pub body: String,
    pub sequence: u64,
    pub created_at: String,
    pub message_id: String,
    /// "leader" | a member name | "team".
    pub to: String,
    /// "message" | "assignment" | "question" | "done" | "decline" | "escalation".
    pub kind: String,
    /// User posts only; empty means the leader.
    pub mentions: Vec<String>,
    /// Empty when fully delivered.
    pub pending_for: Vec<String>,
    /// The message this one answers (`noop-orch reply`).
    pub reply_to: Option<String>,
}

/// `events/watch-batch`: the daemon pushes these for an `events/watch`.
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WatchBatch {
    pub watch_id: String,
    pub cursor: String,
    pub events: Vec<ProtocolEvent>,
}

/// `events/watch-ended`.
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WatchEnded {
    pub watch_id: String,
    pub reason: String,
    #[serde(default)]
    pub error: Option<String>,
}
