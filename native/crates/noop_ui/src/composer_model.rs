//! The pure composer logic, ported from `packages/unified-chat-ui/src/composer-model.ts`
//! (permission modes and auto-approval, send/stop/steer state, slash commands, context
//! usage), the model-list rules of `agent-runtime-contracts/src/harness-catalog.ts`
//! (`isBlockedModel`, `getAgentCliModelChoices`) and `harness-model-catalog.ts`, and the
//! effort options of `components/ConversationWorkspace.tsx`.

use noop_client::protocol::{Approval, InputPart, ItemBody, Turn, UsageSnapshot};
use serde_json::Value;

// ---- permission modes ----

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum PermissionMode {
    #[default]
    Ask,
    AcceptEdits,
    Auto,
    FullAccess,
}

pub const PERMISSION_MODES: [PermissionMode; 4] =
    [PermissionMode::Ask, PermissionMode::AcceptEdits, PermissionMode::Auto, PermissionMode::FullAccess];

impl PermissionMode {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Ask => "ask",
            Self::AcceptEdits => "accept-edits",
            Self::Auto => "auto",
            Self::FullAccess => "full-access",
        }
    }

    pub fn parse(value: &str) -> Option<Self> {
        PERMISSION_MODES.into_iter().find(|m| m.as_str() == value)
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::Ask => "Ask for approval",
            Self::AcceptEdits => "Accept edits",
            Self::Auto => "Approve for me",
            Self::FullAccess => "Full access",
        }
    }

    pub fn description(self, agent_id: Option<&str>) -> &'static str {
        match self {
            Self::Ask if agent_id == Some("claude") => "Asks before edits and commands your settings don't allow",
            Self::Ask => "Asks before edits or commands it isn't already allowed to make",
            Self::AcceptEdits if agent_id == Some("antigravity") => "Approves file edits; asks for the rest",
            Self::AcceptEdits => "Approves file edits and file commands; asks for the rest",
            Self::Auto => "Reviews approval requests for you",
            Self::FullAccess if agent_id == Some("codex") => "Never asks; can edit any file and use the network",
            Self::FullAccess => "Never asks before edits or commands",
        }
    }

    /// `/permissions` cycles to the next mode.
    pub fn next(self) -> Self {
        let ix = PERMISSION_MODES.iter().position(|m| *m == self).unwrap_or(0);
        PERMISSION_MODES[(ix + 1) % PERMISSION_MODES.len()]
    }
}

const FILE_EDIT_OR_READ_TOOLS: [&str; 12] = [
    "edit", "multiedit", "write", "write_file", "patch", "strreplace", "apply_patch", "read", "read_file", "grep", "glob",
    "search_files",
];

/// `/\b(rm\s+-rf|git\s+reset\s+--hard|git\s+push\s+--force|drop\s+table|sudo\s+)\b/i`.
fn is_destructive_command(command: &str) -> bool {
    const PATTERNS: [&[&str]; 4] = [&["rm", "-rf"], &["git", "reset", "--hard"], &["git", "push", "--force"], &["drop", "table"]];
    let chars: Vec<char> = command.to_lowercase().chars().collect();
    let is_word = |c: char| c.is_ascii_alphanumeric() || c == '_';
    let at_boundary = |i: usize| i == chars.len() || !is_word(chars[i]);
    // Matches `tokens` joined by `\s+` at `pos`, returning the end index.
    let match_tokens = |mut pos: usize, tokens: &[&str]| -> Option<usize> {
        for (ix, token) in tokens.iter().enumerate() {
            if ix > 0 {
                let ws_start = pos;
                while pos < chars.len() && chars[pos].is_whitespace() {
                    pos += 1;
                }
                if pos == ws_start {
                    return None;
                }
            }
            for expected in token.chars() {
                if chars.get(pos) != Some(&expected) {
                    return None;
                }
                pos += 1;
            }
        }
        Some(pos)
    };
    (0..chars.len()).any(|start| {
        if start > 0 && is_word(chars[start - 1]) {
            return false;
        }
        if PATTERNS.iter().any(|tokens| match_tokens(start, tokens).is_some_and(at_boundary)) {
            return true;
        }
        // `sudo\s+\b`: the whitespace must run into a word character.
        match_tokens(start, &["sudo"]).is_some_and(|mut pos| {
            let ws_start = pos;
            while pos < chars.len() && chars[pos].is_whitespace() {
                pos += 1;
            }
            pos > ws_start && pos < chars.len() && is_word(chars[pos])
        })
    })
}

/// The choice to answer `approval` with automatically under `mode`, or None when the user must answer.
pub fn resolve_auto_approval_choice_id(approval: &Approval, mode: PermissionMode) -> Option<String> {
    if mode == PermissionMode::Ask {
        return None;
    }
    // Never pick a standing "always allow" rule choice on the user's behalf.
    let allow: Vec<_> = approval.choices.iter().filter(|c| c.decision == "allow" && c.scope != "policy").collect();
    if allow.is_empty() {
        return None;
    }
    // Always answer once: a session-scoped allow is a standing grant that outlives a switch back to "ask".
    let once_or_first = || Some(allow.iter().find(|c| c.scope == "once").unwrap_or(&allow[0]).choice_id.clone());
    let action = &approval.action;
    let kind = action["type"].as_str().unwrap_or("");
    match mode {
        PermissionMode::FullAccess => once_or_first(),
        PermissionMode::AcceptEdits => {
            let tool = action["tool"]["name"].as_str().unwrap_or("").to_lowercase();
            if kind == "fileChange" || (kind == "toolCall" && FILE_EDIT_OR_READ_TOOLS.contains(&tool.as_str())) {
                once_or_first()
            } else {
                None
            }
        }
        PermissionMode::Auto => match kind {
            "fileChange" => once_or_first(),
            "command" => {
                if is_destructive_command(action["command"].as_str().unwrap_or("")) { None } else { once_or_first() }
            }
            "toolCall" => {
                let args = action.get("arguments").and_then(Value::as_object);
                let cmd = args.and_then(|a| a.get("command").and_then(Value::as_str).or(a.get("cmd").and_then(Value::as_str)));
                if cmd.is_some_and(is_destructive_command) { None } else { once_or_first() }
            }
            _ => None,
        },
        PermissionMode::Ask => None,
    }
}

// ---- interaction, follow-up, attachments, queue ----

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum InteractionMode {
    #[default]
    Default,
    Plan,
    Goal,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum FollowUp {
    #[default]
    Queue,
    Steer,
}

impl FollowUp {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Queue => "queue",
            Self::Steer => "steer",
        }
    }
    pub fn other(self) -> Self {
        match self {
            Self::Queue => Self::Steer,
            Self::Steer => Self::Queue,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Attachment {
    pub id: String,
    pub name: String,
    pub media_type: String,
    /// A `data:` URL, sent as the part's `artifactRef`.
    pub url: String,
    pub pending: bool,
    pub byte_length: Option<u64>,
}

impl Attachment {
    pub fn is_image(&self) -> bool {
        self.media_type.starts_with("image/")
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct QueuedMessage {
    pub id: String,
    pub text: String,
    pub attachments: Vec<Attachment>,
}

/// The input parts `turn/start` and `turn/steer` send: the trimmed text, then the attachments
/// as `image` (with `detail: auto`) or `file` parts whose `artifactRef` is the attachment URL.
pub fn input_parts(text: &str, attachments: &[Attachment], skills: &[ComposerSkill], with_byte_length: bool) -> Vec<Value> {
    let mut parts = prompt_parts(text, skills);
    for att in attachments {
        let mut content = serde_json::json!({ "artifactRef": att.url, "mediaType": att.media_type, "name": att.name });
        if let (true, Some(len)) = (with_byte_length, att.byte_length.filter(|l| *l > 0)) {
            content["byteLength"] = len.into();
        }
        parts.push(if att.is_image() {
            serde_json::json!({ "type": "image", "content": content, "detail": "auto" })
        } else {
            serde_json::json!({ "type": "file", "content": content })
        });
    }
    parts
}

// ---- `$` skill mentions ----

/// `ComposerSkill`: one Unified Skill (`desktop:get-harness-unifier-status` `skills.items`).
#[derive(Clone, Debug, Default, PartialEq, serde::Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ComposerSkill {
    pub slug: String,
    pub name: String,
    pub description: String,
    pub skill_file_path: String,
}

/// The `$` menu's skills from a `DesktopHarnessUnifierSnapshot` (`desktop:get-harness-unifier-status`
/// and `desktop:harness-unifier-changed`): `skills.items`.
pub fn unifier_skills(status: &Value) -> Vec<ComposerSkill> {
    serde_json::from_value(status["skills"]["items"].clone()).unwrap_or_default()
}

fn is_skill_char(c: char) -> bool {
    c.is_ascii_alphanumeric() || matches!(c, '_' | '.' | '-')
}

/// `skillTokens`: `(?<!\S)\$([\w.-]+)(?=\s|$)` as (start, end, slug) byte ranges.
pub fn skill_tokens(text: &str) -> Vec<(usize, usize, &str)> {
    let mut out = Vec::new();
    for (start, c) in text.char_indices() {
        if c != '$' || text[..start].chars().next_back().is_some_and(|p| !p.is_whitespace()) {
            continue;
        }
        let rest = &text[start + 1..];
        let len = rest.find(|c: char| !is_skill_char(c)).unwrap_or(rest.len());
        let after = rest[len..].chars().next();
        if len > 0 && after.is_none_or(char::is_whitespace) {
            out.push((start, start + 1 + len, &rest[..len]));
        }
    }
    out
}

/// `composerSkillReferences`: the tokens that name a known skill.
pub fn skill_references<'a>(text: &str, skills: &'a [ComposerSkill]) -> Vec<(usize, usize, &'a ComposerSkill)> {
    if skills.is_empty() || !text.contains('$') {
        return Vec::new();
    }
    skill_tokens(text)
        .into_iter()
        .filter_map(|(start, end, slug)| skills.iter().find(|s| s.slug == slug).map(|s| (start, end, s)))
        .collect()
}

/// `composerSkillQuery`: the `$query` the caret is in, as (lower-cased query, start, end).
pub fn skill_query(text: &str, caret: usize) -> Option<(String, usize, usize)> {
    let caret = caret.min(text.len());
    let before = text.get(..caret)?;
    let word = before.len() - before.trim_end_matches(is_skill_char).len();
    let start = (caret - word).checked_sub(1)?;
    if before.get(start..start + 1) != Some("$") || before[..start].chars().next_back().is_some_and(|p| !p.is_whitespace()) {
        return None;
    }
    let after = &text[caret..];
    let suffix = after.find(|c: char| !is_skill_char(c)).unwrap_or(after.len());
    Some((before[start + 1..].to_lowercase(), start, caret + suffix))
}

/// The skill list for a `$query`: slug or name contains it, the exact slug first.
pub fn skill_matches<'a>(skills: &'a [ComposerSkill], query: &str) -> Vec<&'a ComposerSkill> {
    let mut matches: Vec<&ComposerSkill> =
        skills.iter().filter(|s| s.slug.to_lowercase().contains(query) || s.name.to_lowercase().contains(query)).collect();
    matches.sort_by_key(|s| s.slug.to_lowercase() != query);
    matches
}

/// `composerPromptParts`: the trimmed text, then each selected skill once.
pub fn prompt_parts(text: &str, skills: &[ComposerSkill]) -> Vec<Value> {
    let prompt = text.trim();
    if prompt.is_empty() {
        return Vec::new();
    }
    let mut parts = vec![serde_json::json!({ "type": "text", "text": prompt })];
    let mut seen = Vec::new();
    for (_, _, skill) in skill_references(prompt, skills) {
        if !seen.contains(&&skill.slug) {
            seen.push(&skill.slug);
            parts.push(serde_json::json!({ "type": "skill", "name": skill.slug, "skillRef": skill.skill_file_path }));
        }
    }
    parts
}

/// The goal objective (`thread/goal/set`): the prompt parts, a skill as `skillPromptInstruction`.
pub fn goal_objective(text: &str, skills: &[ComposerSkill]) -> String {
    prompt_parts(text, skills)
        .iter()
        .map(|part| match part["type"].as_str() {
            Some("skill") => format!(
                "Use the selected ${} skill for this request. Read and follow {}. Resolve any relative references from the skill file's directory.",
                part["name"].as_str().unwrap_or(""),
                part["skillRef"]
            ),
            _ => part["text"].as_str().unwrap_or("").to_string(),
        })
        .collect::<Vec<_>>()
        .join("\n\n")
}

/// The attach dialog's `accept`: `image/*,.pdf,.md,.txt,.json,.csv,.ts,.tsx,.js,.py`.
pub fn accepts_attachment(name: &str) -> bool {
    let ext = name.rsplit_once('.').map(|(_, e)| e.to_ascii_lowercase()).unwrap_or_default();
    matches!(
        ext.as_str(),
        "png" | "jpg" | "jpeg" | "gif" | "webp" | "bmp" | "svg" | "avif" | "heic" | "tif" | "tiff" | "ico"
            | "pdf" | "md" | "txt" | "json" | "csv" | "ts" | "tsx" | "js" | "py"
    )
}

// ---- send / stop / steer ----

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PrimaryAction {
    Send,
    Stop,
    Steer,
    Queue,
    Save,
}

#[derive(Default)]
pub struct SendStateInput<'a> {
    pub draft: &'a str,
    pub attachments: &'a [Attachment],
    pub disabled: bool,
    pub send_blocked_reason: Option<&'a str>,
    pub is_working: bool,
    pub is_stopping: bool,
    /// None: unknown (TS `undefined`), which does not disable Stop.
    pub can_stop: Option<bool>,
    pub keep_stop_visible_with_draft: bool,
    pub follow_up: FollowUp,
    /// None: TS `undefined`, which offers the choice.
    pub offers_follow_up_choice: Option<bool>,
    /// `editSession.canSave` when an edit session is open.
    pub edit_session_can_save: Option<bool>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SendState {
    pub has_draft: bool,
    pub has_pending_attachment: bool,
    pub stops: bool,
    pub primary_action: PrimaryAction,
    pub send_button_disabled: bool,
    pub send_blocked_reason: Option<String>,
    pub alternate_send: Option<FollowUp>,
    pub chord_steers_head: bool,
}

const WAIT_FOR_UPLOAD: &str = "Wait for attachment upload to finish";

pub fn compute_composer_send_state(input: &SendStateInput) -> SendState {
    let has_pending_attachment = input.attachments.iter().any(|a| a.pending);
    let has_draft = !input.draft.trim().is_empty() || input.attachments.iter().any(|a| !a.pending);
    let blocked_reason =
        if has_pending_attachment { Some(WAIT_FOR_UPLOAD.to_string()) } else { input.send_blocked_reason.map(str::to_string) };
    if let Some(can_save) = input.edit_session_can_save {
        return SendState {
            has_draft,
            has_pending_attachment,
            stops: false,
            primary_action: PrimaryAction::Save,
            send_button_disabled: input.disabled || has_pending_attachment || !can_save,
            send_blocked_reason: blocked_reason,
            alternate_send: None,
            chord_steers_head: false,
        };
    }
    let stops = input.is_working && (input.keep_stop_visible_with_draft || !has_draft);
    let send_held = input.disabled || has_pending_attachment || input.send_blocked_reason.is_some();
    let send_button_disabled =
        if stops { input.is_stopping || input.can_stop == Some(false) } else { send_held || !has_draft };
    let offers_choice = input.offers_follow_up_choice != Some(false) && input.is_working;
    let alternate_send = offers_choice.then(|| input.follow_up.other());
    let primary_action = if stops {
        PrimaryAction::Stop
    } else if input.is_working && has_draft {
        match input.follow_up {
            FollowUp::Queue => PrimaryAction::Queue,
            FollowUp::Steer => PrimaryAction::Steer,
        }
    } else {
        PrimaryAction::Send
    };
    SendState {
        has_draft,
        has_pending_attachment,
        stops,
        primary_action,
        send_button_disabled,
        send_blocked_reason: if stops { None } else { blocked_reason },
        alternate_send,
        chord_steers_head: alternate_send == Some(FollowUp::Steer) || !input.is_working,
    }
}

// ---- slash commands ----

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SlashCommand {
    pub id: String,
    pub command: String,
    pub description: String,
    /// Native agent command: choosing it sends `command` to the agent as a prompt.
    pub send_as_prompt: bool,
}

fn slash(id: &str, description: &str) -> SlashCommand {
    SlashCommand { id: id.into(), command: format!("/{id}"), description: description.into(), send_as_prompt: false }
}

fn native(name: &str, description: &str) -> SlashCommand {
    SlashCommand {
        id: format!("native:{name}"),
        command: format!("/{name}"),
        description: description.into(),
        send_as_prompt: true,
    }
}

pub fn default_slash_commands() -> Vec<SlashCommand> {
    vec![
        slash("plan", "Switch to Plan mode to design before making edits"),
        slash("default", "Return to standard Build / Chat mode"),
        slash("goal", "Run an autonomous multi-turn objective"),
        slash("permissions", "Cycle approval and permission policy"),
        slash("model", "Open model and reasoning effort selector"),
    ]
}

/// Harness-native commands (`NATIVE_SLASH_COMMANDS_BY_AGENT`): grok and copilot.
pub fn native_slash_commands(harness: &str) -> Vec<SlashCommand> {
    match harness {
        "grok" => vec![
            native("compact", "Compress conversation history to save context window"),
            native("context", "Show context window usage and session stats"),
            native("session-info", "Show session details (model, turns, context usage)"),
        ],
        "copilot" => vec![
            native("compact", "Summarize conversation history to reduce context window usage"),
            native("context", "Show context window token usage for the current model"),
            native("usage", "Display session usage metrics and statistics"),
            native(
                "env",
                "Show loaded environment details (instructions, MCP servers, skills, agents, hooks, plugins, LSPs, extensions)",
            ),
            native("review", "Run code review agent to analyze changes"),
            native(
                "security-review",
                "Scan uncommitted changes (staged and unstaged) for security vulnerabilities, or the branch diff when the working tree is clean.",
            ),
            native("rubber-duck", "Get an independent critique of your current work from the rubber duck agent"),
        ],
        _ => Vec::new(),
    }
}

pub fn match_slash_commands(draft: &str, commands: &[SlashCommand]) -> Vec<SlashCommand> {
    let trimmed = draft.trim_start();
    if !trimmed.starts_with('/') || trimmed.chars().any(char::is_whitespace) {
        return Vec::new();
    }
    let query = trimmed[1..].to_lowercase();
    commands
        .iter()
        .filter(|c| c.command[1..].to_lowercase().contains(&query) || c.description.to_lowercase().contains(&query))
        .cloned()
        .collect()
}

// ---- context usage ----

#[derive(Clone, Debug, PartialEq)]
pub struct ContextUsageRow {
    pub name: &'static str,
    pub percentage: f64,
    pub tokens: u64,
}

#[derive(Clone, Debug, PartialEq)]
pub struct ContextUsageSummary {
    pub percentage: i64,
    pub used_tokens: u64,
    pub window_tokens: u64,
    pub estimated: bool,
    pub rows: Vec<ContextUsageRow>,
}

fn trim_point_zero(value: String) -> String {
    value.strip_suffix(".0").map(str::to_string).unwrap_or(value)
}

/// `18.6k`, `981.4k`, `1M`.
pub fn format_context_token_count(tokens: u64) -> String {
    let safe = tokens as f64;
    if (safe / 100.0).round() >= 10_000.0 {
        return format!("{}M", trim_point_zero(format!("{:.1}", safe / 1_000_000.0)));
    }
    if safe >= 1_000.0 {
        return format!("{}k", trim_point_zero(format!("{:.1}", safe / 1_000.0)));
    }
    format!("{}", safe.round() as u64)
}

/// FALLBACK ONLY: a context window guessed from the model name.
pub fn resolve_model_context_window(model: Option<&str>) -> u64 {
    let normalized = model.unwrap_or("").trim().to_lowercase();
    if normalized.is_empty() {
        return 200_000;
    }
    if normalized.contains("[1m]") || normalized.contains("1m") || normalized.contains("gemini") {
        return 1_000_000;
    }
    if normalized.contains("gpt-5") || normalized.contains("gpt-6") || normalized.starts_with("codex") {
        return 272_000;
    }
    200_000
}

fn row_share(tokens: u64, window: u64) -> f64 {
    if window > 0 { (tokens as f64 / window as f64 * 1000.0).round() / 10.0 } else { 0.0 }
}

fn estimate_tokens(text: &str) -> u64 {
    let trimmed = text.trim();
    if trimmed.is_empty() { 0 } else { (trimmed.encode_utf16().count() as u64).div_ceil(4).max(1) }
}

fn rows(mut categories: Vec<(&'static str, u64)>, window: u64) -> Vec<ContextUsageRow> {
    categories.sort_by(|a, b| b.1.cmp(&a.1));
    categories.into_iter().map(|(name, tokens)| ContextUsageRow { name, tokens, percentage: row_share(tokens, window) }).collect()
}

/// `deriveContextUsageSummary` without its `contextWindowFraction` input, which no host provides.
pub fn derive_context_usage_summary(
    usage: Option<&UsageSnapshot>,
    turns: &[Turn],
    model_ref: Option<&str>,
    context_window: Option<u64>,
    show_zero_when_empty: bool,
) -> Option<ContextUsageSummary> {
    let catalog_window = context_window.filter(|w| *w > 0);
    let default_window = catalog_window
        .unwrap_or_else(|| resolve_model_context_window(usage.and_then(|u| u.model_ref.as_deref()).or(model_ref)));

    if let Some(usage) = usage {
        let reported = usage.model_context_window.filter(|w| *w > 0);
        let window = reported.unwrap_or(default_window);
        let sum = |s: &noop_client::protocol::TokenUsage| {
            s.input_tokens + s.cached_input_tokens + s.cache_write_input_tokens + s.output_tokens
        };
        let active = if usage.last.total_tokens.max(sum(&usage.last)) > 0 { &usage.last } else { &usage.total };
        let used = active.total_tokens.max(sum(active));
        if used > 0 || reported.is_some() {
            let cached = active.cached_input_tokens + active.cache_write_input_tokens;
            let free = window.saturating_sub(used);
            let mut categories = Vec::new();
            if cached > 0 {
                categories.push(("Cached context", cached));
            }
            if active.input_tokens > 0 {
                categories.push(("Input context", active.input_tokens));
            }
            if active.output_tokens > 0 {
                categories.push(("Assistant output", active.output_tokens));
            }
            if free > 0 && used > 0 {
                categories.push(("Free space", free));
            }
            return Some(ContextUsageSummary {
                used_tokens: used,
                window_tokens: window,
                percentage: (used as f64 / window as f64 * 100.0).round() as i64,
                estimated: reported.is_none() && catalog_window.is_none(),
                rows: rows(categories, window),
            });
        }
    }

    if !turns.is_empty() {
        let (mut messages, mut tools) = (0u64, 0u64);
        for item in turns.iter().flat_map(|t| &t.items) {
            match &item.body {
                ItemBody::UserMessage(m) => {
                    for part in &m.content {
                        if let InputPart::Text { text } = part {
                            messages += estimate_tokens(text);
                        }
                    }
                }
                ItemBody::AgentMessage(m) => messages += estimate_tokens(&m.text),
                ItemBody::Reasoning(r) => messages += estimate_tokens(&r.summary.join("\n")),
                ItemBody::CommandExecution(c) => {
                    tools += estimate_tokens(&c.command) + estimate_tokens(c.output.as_ref().map_or("", |o| &o.preview))
                }
                ItemBody::FileChange(f) => tools += estimate_tokens(f.aggregate_diff.as_ref().map_or("", |d| &d.preview)),
                ItemBody::ToolCall(_) => tools += 48,
                _ => {}
            }
        }
        let baseline = 2_400;
        let used = baseline + messages + tools;
        let free = default_window.saturating_sub(used);
        let mut categories = vec![("System & tools", baseline)];
        if messages > 0 {
            categories.push(("Messages", messages));
        }
        if tools > 0 {
            categories.push(("Tool outputs", tools));
        }
        if free > 0 {
            categories.push(("Free space", free));
        }
        return Some(ContextUsageSummary {
            used_tokens: used,
            window_tokens: default_window,
            percentage: ((used as f64 / default_window as f64 * 100.0).round() as i64).max(1),
            estimated: true,
            rows: rows(categories, default_window),
        });
    }

    show_zero_when_empty.then(|| ContextUsageSummary {
        used_tokens: 0,
        window_tokens: default_window,
        percentage: 0,
        estimated: false,
        rows: vec![ContextUsageRow { name: "Free space", tokens: default_window, percentage: 100.0 }],
    })
}

// ---- models ----

/// `BLOCKED_MODEL_FAMILIES` (harness-catalog.ts).
const BLOCKED_MODEL_FAMILIES: [&str; 41] = [
    "claude-opus-5", "claude-opus-4", "claude-opus-4-8", "claude-opus-4-7", "claude-opus-4-6", "claude-sonnet-5",
    "claude-sonnet-4", "claude-sonnet-4-6", "claude-haiku-4-5", "claude-fable-5", "claude-fable-5-1", "claude-4",
    "claude-4-5", "claude-4-6", "gpt-6-2-astra", "gpt-6-astra", "gpt-6-1-sol", "gpt-6-sol", "gpt-5-6-sol",
    "gpt-5-6-terra", "gpt-5-6-luna", "gpt-5-5", "gpt-5-4-mini", "gpt-5-4-nano", "gpt-5-3-codex", "gpt-5-4-low",
    "gpt-5-4-medium", "gpt-5-4-high", "gpt-5-4-xhigh", "gpt-5-2", "gpt-5-1", "gpt-5-mini", "grok-4-6", "grok-4-5",
    "cursor-grok-4-6", "cursor-grok-4-5", "gemini-3-flash", "gemini-3-5-flash", "gemini-3-1-pro", "kimi-k2-7-code",
    "glm-5-2",
];

/// Lowercase, drop `[...]` overrides, zero-width chars and provider prefixes, `.` to `-`.
fn normalize_model_id(id: &str) -> String {
    let mut bare = String::new();
    let mut depth = 0;
    for c in id.to_lowercase().chars() {
        match c {
            '[' => depth += 1,
            ']' if depth > 0 => depth -= 1,
            '\u{200B}'..='\u{200D}' | '\u{2060}' | '\u{FEFF}' => {}
            c if depth == 0 => bare.push(c),
            _ => {}
        }
    }
    let bare = bare.trim();
    let start = bare.rfind(['/', ':']).map_or(0, |i| i + 1);
    bare[start..].replace('.', "-")
}

pub fn is_blocked_model(id: &str) -> bool {
    let normalized = normalize_model_id(id);
    if normalized.is_empty() {
        return false;
    }
    BLOCKED_MODEL_FAMILIES.iter().any(|entry| {
        normalized == *entry
            || normalized.strip_prefix(&format!("{entry}-")).is_some_and(|rest| {
                // A newer point version (`claude-opus-5` vs `claude-opus-5-5`) is not blocked.
                let digits = rest.chars().take_while(char::is_ascii_digit).count();
                !((1..=2).contains(&digits) && rest[digits..].chars().next().is_none_or(|c| c == '-'))
            })
    })
}

const ABOVE_LUNA_AGENT_MODEL_TOKENS: [&str; 9] = ["opus", "fable", "heavy", "astra", "sol", "terra", "sonnet", "pro", "max"];

pub fn is_luna_or_below_agent_model(id: &str) -> bool {
    !id.to_lowercase()
        .split(|c: char| !(c.is_ascii_alphanumeric() || c == '.'))
        .any(|token| ABOVE_LUNA_AGENT_MODEL_TOKENS.contains(&token))
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct ModelChoice {
    /// The ref the driver expects (empty: the CLI's own default row).
    pub id: String,
    pub label: String,
    pub is_default: bool,
    /// Provider, shown as a group when a harness lists several.
    pub group: Option<String>,
    pub context_window: Option<u64>,
    pub reasoning: bool,
    pub images: bool,
    pub tools: bool,
    pub reasoning_efforts: Vec<String>,
    pub max_output: Option<u64>,
}

/// `getAgentCliModelChoices`: drop blocked models, and under the luna test cap the expensive
/// classes; the CLI's default stays the default, else the first remaining row.
pub fn agent_cli_model_choices(models: Vec<ModelChoice>, luna_cap: bool) -> Vec<ModelChoice> {
    let mut allowed: Vec<ModelChoice> = models
        .into_iter()
        .filter(|m| !is_blocked_model(&m.id))
        .filter(|m| !luna_cap || is_luna_or_below_agent_model(&m.id))
        .collect();
    let default = allowed.iter().position(|m| m.is_default).unwrap_or(0);
    for (ix, m) in allowed.iter_mut().enumerate() {
        m.is_default = ix == default;
    }
    allowed
}

/// The picker rows for `harness` from a `models/list` result: its account-less ready entry
/// (else the first ready one), one row per composer ref (`composerRefForCatalogModel`).
pub fn models_list_choices(result: &Value, harness: &str, luna_cap: bool) -> Vec<ModelChoice> {
    let entries = result["entries"].as_array().cloned().unwrap_or_default();
    let ready: Vec<&Value> = entries
        .iter()
        .filter(|e| e["harness"] == harness && e["status"] == "ready" && e["models"].as_array().is_some_and(|m| !m.is_empty()))
        .collect();
    let Some(entry) = ready.iter().find(|e| e["accountRef"].as_str().is_none()).or(ready.first()) else {
        return Vec::new();
    };
    let mut seen = std::collections::HashSet::new();
    let mut rows = Vec::new();
    for model in entry["models"].as_array().into_iter().flatten() {
        let (provider, name) = (model["provider"].as_str().unwrap_or(""), model["model"].as_str().unwrap_or(""));
        let id = if name == "default" && provider == model["harness"].as_str().unwrap_or("") { "" } else { name };
        if !seen.insert(id.to_string()) {
            continue;
        }
        let caps = &model["capabilities"];
        rows.push(ModelChoice {
            id: id.to_string(),
            label: model["displayName"].as_str().unwrap_or(name).to_string(),
            is_default: model["isDefault"] == true,
            group: Some(provider.to_string()).filter(|p| !p.is_empty()),
            context_window: caps["contextWindow"].as_u64().filter(|w| *w > 0),
            reasoning: caps["reasoning"] == true,
            images: caps["images"] == true,
            tools: caps["tools"] == true,
            reasoning_efforts: caps["reasoningEfforts"].as_array().into_iter().flatten().filter_map(|v| v.as_str().map(str::to_string)).collect(),
            max_output: caps["maxOutput"].as_u64().filter(|w| *w > 0),
        });
    }
    agent_cli_model_choices(rows, luna_cap)
}

/// Compact token count for badges: `400K`, `1M`, `1.5M`, `8K`.
pub fn format_model_token_count(tokens: u64) -> String {
    if tokens >= 1_000_000 {
        let millions = (tokens as f64 / 100_000.0).round() / 10.0;
        return if millions.fract() == 0.0 { format!("{}M", millions as u64) } else { format!("{millions:.1}M") };
    }
    if tokens >= 1_000 {
        return format!("{}K", (tokens as f64 / 1_000.0).round() as u64);
    }
    tokens.to_string()
}

/// `agentEffortOptions`: the agents whose CLI accepts a per-turn reasoning effort.
pub fn effort_options(harness: &str) -> Option<[(&'static str, &'static str); 4]> {
    matches!(harness, "codex" | "grok" | "copilot")
        .then_some([("low", "Low"), ("medium", "Medium"), ("high", "High"), ("xhigh", "Max")])
}

/// The effort shown when none was picked: the thread's, else the overlay default
/// (`defaultReasoningEffortByAgent`), else the agent's built-in default, else medium.
pub fn default_effort(harness: &str, thread_effort: Option<&str>, overlay: Option<&str>) -> String {
    thread_effort.or(overlay).map(str::to_string).unwrap_or_else(|| if harness == "grok" { "high" } else { "medium" }.to_string())
}

/// `modelCapabilityBadges`: (key, label, title) for reasoning, images, tools and the context window.
pub fn model_capability_badges(model: &ModelChoice) -> Vec<(&'static str, String, String)> {
    let mut out = Vec::new();
    if model.reasoning {
        let efforts = if model.reasoning_efforts.is_empty() { String::new() } else { format!(": {}", model.reasoning_efforts.join(", ")) };
        out.push(("reasoning", "Reasoning".into(), format!("Reasoning{efforts}")));
    }
    if model.images {
        out.push(("images", "Vision".into(), "Accepts images".into()));
    }
    if model.tools {
        out.push(("tools", "Tools".into(), "Tool calling".into()));
    }
    if let Some(window) = model.context_window {
        let max = model.max_output.map(|m| format!(" · max output {} tokens", format_model_token_count(m))).unwrap_or_default();
        let label = format_model_token_count(window);
        out.push(("context", label.clone(), format!("Context window {label} tokens{max}")));
    }
    out
}

/// `groupModelChoicesByProvider`: groups in first-seen order (unlabelled rows as "Other"),
/// only when more than one provider is listed; otherwise one unlabelled group.
pub fn group_model_choices<'a>(choices: &[&'a ModelChoice]) -> Vec<(Option<String>, Vec<&'a ModelChoice>)> {
    let mut groups: Vec<(String, Vec<&ModelChoice>)> = Vec::new();
    for choice in choices {
        let key = choice.group.clone().unwrap_or_default();
        match groups.iter_mut().find(|(k, _)| *k == key) {
            Some((_, list)) => list.push(choice),
            None => groups.push((key, vec![choice])),
        }
    }
    if groups.iter().filter(|(k, _)| !k.is_empty()).count() <= 1 {
        return vec![(None, choices.to_vec())];
    }
    groups.into_iter().map(|(k, list)| (Some(if k.is_empty() { "Other".into() } else { k }), list)).collect()
}

/// The model picker's search: every term in the id, label or group.
pub fn filter_models<'a>(models: &'a [ModelChoice], query: &str) -> Vec<&'a ModelChoice> {
    let lower = query.trim().to_lowercase();
    let terms: Vec<&str> = lower.split_whitespace().collect();
    models
        .iter()
        .filter(|m| {
            let hay = format!("{} {}  {}", m.id, m.label, m.group.as_deref().unwrap_or("")).to_lowercase();
            terms.iter().all(|t| hay.contains(t))
        })
        .collect()
}

#[cfg(test)]
mod tests {
    //! Mirrors `packages/unified-chat-ui/src/composer-model.test.ts` (and the blocklist cases of
    //! `model-blocklist.test.ts`).
    use serde_json::json;

    use super::*;

    fn state(input: SendStateInput) -> SendState {
        compute_composer_send_state(&input)
    }

    #[test]
    fn send_state_matches_the_polymorphic_send_stop_steer_button() {
        let idle_empty = state(SendStateInput { draft: "   ", ..Default::default() });
        assert!(!idle_empty.stops);
        assert_eq!(idle_empty.primary_action, PrimaryAction::Send);
        assert!(idle_empty.send_button_disabled);

        let idle_draft = state(SendStateInput { draft: "Fix the race condition", ..Default::default() });
        assert!(!idle_draft.stops);
        assert_eq!(idle_draft.primary_action, PrimaryAction::Send);
        assert!(!idle_draft.send_button_disabled);

        let working_empty = state(SendStateInput { is_working: true, can_stop: Some(true), ..Default::default() });
        assert!(working_empty.stops);
        assert_eq!(working_empty.primary_action, PrimaryAction::Stop);
        assert!(!working_empty.send_button_disabled);

        let stopping =
            state(SendStateInput { is_working: true, is_stopping: true, can_stop: Some(true), ..Default::default() });
        assert!(stopping.stops);
        assert!(stopping.send_button_disabled);

        let queue = state(SendStateInput {
            draft: "Also update tests",
            is_working: true,
            follow_up: FollowUp::Queue,
            offers_follow_up_choice: Some(true),
            ..Default::default()
        });
        assert!(!queue.stops);
        assert_eq!(queue.primary_action, PrimaryAction::Queue);
        assert_eq!(queue.alternate_send, Some(FollowUp::Steer));
        assert!(queue.chord_steers_head);

        let steer = state(SendStateInput {
            draft: "Switch to Vitest",
            is_working: true,
            follow_up: FollowUp::Steer,
            offers_follow_up_choice: Some(true),
            ..Default::default()
        });
        assert!(!steer.stops);
        assert_eq!(steer.primary_action, PrimaryAction::Steer);
        assert_eq!(steer.alternate_send, Some(FollowUp::Queue));
        assert!(!steer.chord_steers_head);
    }

    fn approval(action: Value, choices: Value) -> Approval {
        serde_json::from_value(json!({ "approvalId": "a", "threadId": "t", "action": action, "choices": choices })).unwrap()
    }

    #[test]
    fn auto_approval_enforces_the_four_permission_modes() {
        let choices = json!([
            { "choiceId": "allow_once", "label": "Allow once", "decision": "allow", "scope": "once" },
            { "choiceId": "allow_session", "label": "Allow for session", "decision": "allow", "scope": "session" },
            { "choiceId": "deny", "label": "Deny", "decision": "deny" },
        ]);
        let file_edit = approval(
            json!({ "type": "fileChange", "changes": [{ "path": { "relativePath": "src/index.ts" }, "changeKind": "update" }] }),
            choices.clone(),
        );
        let safe = approval(json!({ "type": "command", "command": "pnpm test" }), choices.clone());
        let destructive = approval(json!({ "type": "command", "command": "rm -rf /tmp/build" }), choices.clone());

        assert_eq!(PermissionMode::Ask.label(), "Ask for approval");
        assert_eq!(PermissionMode::AcceptEdits.label(), "Accept edits");
        assert_eq!(PermissionMode::Auto.label(), "Approve for me");
        assert_eq!(PermissionMode::FullAccess.label(), "Full access");

        let r = resolve_auto_approval_choice_id;
        assert_eq!(r(&file_edit, PermissionMode::Ask), None);
        assert_eq!(r(&file_edit, PermissionMode::AcceptEdits).as_deref(), Some("allow_once"));
        assert_eq!(r(&safe, PermissionMode::AcceptEdits), None);
        assert_eq!(r(&safe, PermissionMode::Auto).as_deref(), Some("allow_once"));
        assert_eq!(r(&destructive, PermissionMode::Auto), None);
        assert_eq!(r(&destructive, PermissionMode::FullAccess).as_deref(), Some("allow_once"));
        let session_only = approval(
            json!({ "type": "command", "command": "pnpm test" }),
            json!([choices[1].clone(), choices[2].clone()]),
        );
        assert_eq!(r(&session_only, PermissionMode::FullAccess).as_deref(), Some("allow_session"));
    }

    #[test]
    fn destructive_pattern_matches_the_ts_regex_cases() {
        for c in ["rm -rf /tmp/build", "git reset --hard HEAD", "git push --force origin", "DROP TABLE users;", "sudo  ls"] {
            assert!(is_destructive_command(c), "{c}");
        }
        for c in ["pnpm test", "git push origin", "rm file", "pseudo ls"] {
            assert!(!is_destructive_command(c), "{c}");
        }
    }

    #[test]
    fn slash_commands_filter_suggestions() {
        let all = match_slash_commands("/", &default_slash_commands());
        assert!(all.iter().any(|c| c.id == "plan"));
        assert!(all.iter().any(|c| c.id == "permissions"));
        assert_eq!(match_slash_commands("/pl", &default_slash_commands())[0].id, "plan");
        assert!(match_slash_commands("hello /plan", &default_slash_commands()).is_empty());
        assert!(match_slash_commands("/plan now", &default_slash_commands()).is_empty());
    }

    #[test]
    fn context_usage_summary_readout_rows_and_fallbacks() {
        assert_eq!(format_context_token_count(42_000), "42k");
        assert_eq!(format_context_token_count(48_200), "48.2k");
        assert_eq!(format_context_token_count(1_000_000), "1M");
        assert_eq!(format_context_token_count(999_960), "1M");

        let empty = derive_context_usage_summary(None, &[], Some("codex/openai/gpt-5.6-luna"), None, true).unwrap();
        assert_eq!((empty.used_tokens, empty.window_tokens, empty.percentage, empty.estimated), (0, 272_000, 0, false));

        let usage: UsageSnapshot = serde_json::from_value(json!({
            "total": { "totalTokens": 600000, "inputTokens": 500000, "cachedInputTokens": 80000,
                       "cacheWriteInputTokens": 0, "outputTokens": 20000, "reasoningOutputTokens": 0 },
            "last": { "totalTokens": 50000, "inputTokens": 15000, "cachedInputTokens": 30000,
                      "cacheWriteInputTokens": 0, "outputTokens": 5000, "reasoningOutputTokens": 0 },
            "modelContextWindow": 200000,
        }))
        .unwrap();
        let reported = derive_context_usage_summary(Some(&usage), &[], None, None, true).unwrap();
        assert_eq!((reported.used_tokens, reported.window_tokens, reported.percentage), (50_000, 200_000, 25));
        assert!(!reported.estimated);
        assert!(reported.rows.iter().any(|r| r.name == "Cached context"));
    }

    #[test]
    fn blocked_models_and_newest_generation() {
        for id in ["claude-opus-5", "claude-opus-5-thinking-high", "gpt-6-sol", "cursor-grok-4.6-low-fast", "claude-opus-5[1m]", "gpt-5.5-medium", "grok-4.6\u{200B}"] {
            assert!(is_blocked_model(id), "{id}");
        }
        for id in ["claude-opus-5-5", "claude-opus-5-5-max-fast", "gpt-6-luna", "auto-smart[optimize_for=cost]", "composer-2"] {
            assert!(!is_blocked_model(id), "{id}");
        }
    }

    #[test]
    fn models_list_rows_for_a_harness() {
        let result = json!({ "revision": 1, "entries": [
            { "harness": "cursor", "status": "ready", "models": [
                { "id": "cursor/cursor/auto", "harness": "cursor", "provider": "cursor", "model": "auto", "displayName": "Auto",
                  "capabilities": {}, "source": "cli", "isDefault": true },
                { "id": "cursor/anthropic/claude-opus-5", "harness": "cursor", "provider": "anthropic", "model": "claude-opus-5",
                  "displayName": "Opus 5", "capabilities": { "contextWindow": 200000 }, "source": "cli" },
                { "id": "cursor/anthropic/claude-opus-5-5", "harness": "cursor", "provider": "anthropic", "model": "claude-opus-5-5",
                  "displayName": "Opus 5.5", "capabilities": { "contextWindow": 1000000, "reasoning": true }, "source": "cli" },
            ] },
            { "harness": "codex", "status": "ready", "models": [] },
        ] });
        let rows = models_list_choices(&result, "cursor", false);
        assert_eq!(rows.iter().map(|r| r.id.as_str()).collect::<Vec<_>>(), ["auto", "claude-opus-5-5"]);
        assert!(rows[0].is_default);
        assert_eq!(rows[1].context_window, Some(1_000_000));
        let capped = models_list_choices(&result, "cursor", true);
        assert_eq!(capped.iter().map(|r| r.id.as_str()).collect::<Vec<_>>(), ["auto"]);
        assert_eq!(format_model_token_count(1_000_000), "1M");
        assert_eq!(format_model_token_count(400_000), "400K");
    }

    fn skill(slug: &str) -> ComposerSkill {
        ComposerSkill { slug: slug.into(), name: slug.into(), description: String::new(), skill_file_path: format!("/skills/{slug}/SKILL.md") }
    }

    #[test]
    fn unifier_skills_reads_main_s_snapshot() {
        // `DesktopHarnessUnifierController.status()` (core/harness-unifier.ts) as main answers it.
        let status = serde_json::json!({
            "syncing": false, "lastSyncedAt": "2026-12-20T10:00:00.000Z", "lastReason": "startup", "error": null,
            "skills": {
                "skillsDir": "/Users/me/.noop/skills", "totalLoaded": 2, "symlinkedCount": 1, "createdLinks": 0,
                "updatedLinks": 0, "cleanedStaleLinks": 0,
                "items": [
                    { "slug": "review", "name": "Review", "description": "Reviews a diff.", "skillFilePath": "/Users/me/.agents/skills/review/SKILL.md",
                      "noopSkillPath": "/Users/me/.noop/skills/review", "targetPath": "/Users/me/.agents/skills/review", "isSymlink": true, "owners": ["claude", "codex"] },
                    { "slug": "ship-it", "name": "ship-it", "description": "", "skillFilePath": "/Users/me/.noop/skills/ship-it/SKILL.md",
                      "noopSkillPath": "/Users/me/.noop/skills/ship-it", "targetPath": "/Users/me/.noop/skills/ship-it", "isSymlink": false, "owners": [] }
                ]
            },
            "mcp": { "registryPath": "/Users/me/.noop/mcp/registry.json", "updatedAt": null, "servers": [] }
        });
        let skills = unifier_skills(&status);
        assert_eq!(skills.len(), 2);
        assert_eq!(skills[0], ComposerSkill { slug: "review".into(), name: "Review".into(), description: "Reviews a diff.".into(), skill_file_path: "/Users/me/.agents/skills/review/SKILL.md".into() });
        assert_eq!(skill_matches(&skills, "").len(), 2);
    }

    #[test]
    fn skill_mentions_match_composer_model_ts() {
        let skills = [skill("review"), skill("ship-it")];
        // `composerSkillQuery`: the `$word` under the caret, with the word's rest after it.
        assert_eq!(skill_query("use $re", 7), Some(("re".into(), 4, 7)));
        assert_eq!(skill_query("use $reXY", 7), Some(("re".into(), 4, 9)));
        assert_eq!(skill_query("a$re", 4), None);
        assert_eq!(skill_query("$", 1), Some((String::new(), 0, 1)));
        assert_eq!(skill_query("no", 2), None);
        assert_eq!(skill_matches(&skills, "ship").iter().map(|s| s.slug.as_str()).collect::<Vec<_>>(), ["ship-it"]);
        assert_eq!(skill_matches(&[skill("reviewer"), skill("review")], "review")[0].slug, "review");
        // `composerSkillReferences` + `composerPromptParts`: each known skill once, after the text.
        assert_eq!(skill_references("$review x $nope $review", &skills).len(), 2);
        let parts = prompt_parts("  do $review and $ship-it $review ", &skills);
        assert_eq!(parts.len(), 3);
        assert_eq!(parts[0], serde_json::json!({ "type": "text", "text": "do $review and $ship-it $review" }));
        assert_eq!(parts[1], serde_json::json!({ "type": "skill", "name": "review", "skillRef": "/skills/review/SKILL.md" }));
        assert!(prompt_parts("   ", &skills).is_empty());
        assert_eq!(
            goal_objective("fix $review", &skills),
            "fix $review\n\nUse the selected $review skill for this request. Read and follow \"/skills/review/SKILL.md\". Resolve any relative references from the skill file's directory."
        );
    }

    #[test]
    fn model_picker_rules_match_harness_model_catalog() {
        let m = |id: &str, group: Option<&str>| ModelChoice { id: id.into(), label: id.into(), group: group.map(str::to_string), ..Default::default() };
        let rows = [m("a1", Some("A")), m("b1", Some("B")), m("a2", Some("A")), m("x", None)];
        let refs: Vec<&ModelChoice> = rows.iter().collect();
        let groups = group_model_choices(&refs);
        assert_eq!(groups.iter().map(|(g, l)| (g.clone().unwrap(), l.len())).collect::<Vec<_>>(), [("A".into(), 2), ("B".into(), 1), ("Other".into(), 1)]);
        let single = [m("a1", Some("A")), m("x", None)];
        assert_eq!(group_model_choices(&single.iter().collect::<Vec<_>>())[0].0, None);
        assert_eq!(filter_models(&rows, "b 1").len(), 1);
        let mut rich = m("r", None);
        rich.reasoning = true;
        rich.reasoning_efforts = vec!["low".into(), "high".into()];
        rich.images = true;
        rich.context_window = Some(400_000);
        rich.max_output = Some(128_000);
        let badges = model_capability_badges(&rich);
        assert_eq!(badges.iter().map(|b| b.0).collect::<Vec<_>>(), ["reasoning", "images", "context"]);
        assert_eq!(badges[0].2, "Reasoning: low, high");
        assert_eq!(badges[2].2, "Context window 400K tokens · max output 128K tokens");
        assert_eq!(default_effort("codex", None, Some("high")), "high");
        assert_eq!(default_effort("codex", Some("low"), Some("high")), "low");
        assert_eq!(default_effort("grok", None, None), "high");
        assert!(accepts_attachment("a.PNG") && accepts_attachment("x.tsx") && !accepts_attachment("x.zip"));
    }
}
