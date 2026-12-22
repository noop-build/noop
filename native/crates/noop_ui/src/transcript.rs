//! The transcript model of the TypeScript UI, ported from
//! `packages/unified-chat-ui/src/activity-model.ts` (segments, activity run
//! titles, item labels, diffs, turn folding, turn outcome) and the parts of
//! `team-message.ts`, `UnifiedTurnTranscript.tsx` and `AgentItemView.tsx`
//! that decide what a turn shows. Pure functions over protocol items: no GPUI,
//! the same on every target.

use std::collections::HashSet;

use noop_client::{
    host::parse_iso_ms,
    protocol::{
        AgentError, CommandAction, InputPart, Item, ItemBody, ToolCall, ToolContent, Turn,
    },
};
use serde_json::{Map, Value, json};

pub const MAX_DIFF_LINES: usize = 140;

const COMMAND_TOOL_NAMES: &[&str] = &[
    "bash",
    "shell",
    "powershell",
    "terminal",
    "process",
    "execute",
    "execute_code",
    "run_command",
    "run_shell_command",
    "shell_command",
    "exec_command",
    "run_terminal_cmd",
    "run_terminal_command",
    "exec",
    "local_shell",
];
const READ_TOOL_NAMES: &[&str] = &["read", "read_file", "readfile", "readtoolcall", "skill", "skill_view", "skills_list", "feishu_doc_read"];
const SEARCH_TOOL_NAMES: &[&str] = &["grep", "glob", "search", "search_files", "session_search"];
const LIST_TOOL_NAMES: &[&str] = &["list", "ls", "list_dir", "find"];
const EDIT_TOOL_NAMES: &[&str] = &[
    "edit",
    "multiedit",
    "write",
    "str_replace",
    "strreplace",
    "write_file",
    "patch",
    "apply_patch",
    "skill_manage",
    "diff",
];
const SUBAGENT_TOOL_NAMES: &[&str] = &["task", "agent", "subagent", "delegate_task"];
const TODO_TOOL_NAMES: &[&str] = &["todowrite", "update_plan", "todo"];
const QUESTION_TOOL_NAMES: &[&str] = &["askuserquestion", "question", "clarify", "request_user_input"];
const WEB_TOOL_NAMES: &[&str] = &["websearch", "web_search", "web search", "webfetch", "web_fetch", "web_extract"];
const IMAGE_TOOL_NAMES: &[&str] = &["vision_analyze", "image_generate"];
const RASTER_IMAGE_EXT: &[&str] = &[".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp", ".avif"];

// ---- item predicates ----

/// Every item but userMessage, agentMessage, plan and reasoning (`isActivityItem`).
pub fn is_activity(item: &Item) -> bool {
    !matches!(item.kind.as_str(), "userMessage" | "agentMessage" | "plan" | "reasoning")
}

pub fn is_active(item: &Item) -> bool {
    item.status == "inProgress" || item.status == "pending"
}

pub fn is_interrupted(item: &Item) -> bool {
    item.status == "interrupted"
}

pub fn is_failed(item: &Item) -> bool {
    if item.status == "interrupted" {
        return false;
    }
    if item.status == "failed" || item.status == "declined" {
        return true;
    }
    match &item.body {
        ItemBody::CommandExecution(command) => command.exit_code.is_some_and(|c| c != 0),
        ItemBody::ToolCall(tool) => {
            tool.output.as_ref().is_some_and(|o| o.success == Some(false))
                || extract_tool_exit_code(tool).is_some_and(|c| c != 0)
        }
        _ => false,
    }
}

// ---- small string helpers (activity-model.ts internals) ----

fn is_ws(c: char) -> bool {
    c.is_whitespace()
}

/// `unwrapLoginShellCommand`: `/bin/zsh -lc "cmd"` -> `cmd`.
pub fn unwrap_login_shell_command(raw: &str) -> String {
    let trimmed = raw.trim();
    let mut s = trimmed;
    if let Some(rest) = s.strip_prefix('/') {
        let mut t = rest;
        if let Some(r) = t.strip_prefix("usr/") {
            t = r;
        }
        if let Some(r) = t.strip_prefix("local/") {
            t = r;
        }
        match t.strip_prefix("bin/") {
            Some(r) => s = r,
            None => return trimmed.to_string(),
        }
    }
    let Some(rest) = ["zsh", "bash", "sh", "dash"].iter().find_map(|shell| s.strip_prefix(shell)) else {
        return trimmed.to_string();
    };
    let rest_ws = rest.trim_start_matches(is_ws);
    if rest_ws.len() == rest.len() {
        return trimmed.to_string();
    }
    let Some(rest) = rest_ws.strip_prefix('-') else { return trimmed.to_string() };
    let Some(rest) = ["lc", "cl", "c"].iter().find_map(|flag| {
        let after = rest.strip_prefix(flag)?;
        let after_ws = after.trim_start_matches(is_ws);
        (after_ws.len() < after.len()).then_some(after_ws)
    }) else {
        return trimmed.to_string();
    };
    let Some(quote) = rest.chars().next().filter(|c| *c == '\'' || *c == '"') else {
        return trimmed.to_string();
    };
    if rest.len() < 2 || !rest.ends_with(quote) {
        return trimmed.to_string();
    }
    let inner = &rest[1..rest.len() - 1];
    if inner.is_empty() {
        return trimmed.to_string();
    }
    if quote == '\'' {
        inner.replace("'\\''", "'").trim().to_string()
    } else {
        inner.replace("\\\"", "\"").replace("\\\\", "\\").trim().to_string()
    }
}

fn is_word_byte(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'_'
}

/// Does `s` start with `words` (separated by whitespace when `spaced`), ending at a word boundary?
fn starts_with_words(s: &str, words: &[&str]) -> bool {
    let mut rest = s;
    for (i, word) in words.iter().enumerate() {
        if i > 0 {
            let trimmed = rest.trim_start_matches(is_ws);
            if trimmed.len() == rest.len() {
                return false;
            }
            rest = trimmed;
        }
        match rest.strip_prefix(word) {
            Some(r) => rest = r,
            None => return false,
        }
    }
    !rest.as_bytes().first().is_some_and(|b| is_word_byte(*b))
}

fn is_browser_shell_command(command: Option<&str>) -> bool {
    let Some(command) = command.filter(|c| !c.is_empty()) else { return false };
    let unwrapped = unwrap_login_shell_command(command);
    let matches_at = |s: &str| {
        starts_with_words(s, &["orca", "browser"])
            || starts_with_words(s, &["agent-browser"])
            || starts_with_words(s, &["npx", "playwright"])
    };
    if matches_at(&unwrapped) {
        return true;
    }
    unwrapped
        .char_indices()
        .filter(|(_, c)| matches!(c, ';' | '&' | '|'))
        .any(|(i, _)| matches_at(unwrapped[i + 1..].trim_start_matches(is_ws)))
}

pub fn basename_of(path: Option<&str>) -> Option<String> {
    let path = path.filter(|p| !p.is_empty())?;
    Some(path.split(['/', '\\']).filter(|p| !p.is_empty()).last().unwrap_or(path).to_string())
}

fn short_path(value: Option<&str>) -> Option<String> {
    let value = value.filter(|v| !v.is_empty())?;
    let parts: Vec<&str> = value.split(['/', '\\']).filter(|p| !p.is_empty()).collect();
    Some(if parts.len() <= 3 { value.to_string() } else { parts[parts.len() - 3..].join("/") })
}

fn first_line(text: &str) -> String {
    text.trim().split('\n').next().unwrap_or("").to_string()
}

fn unique_strings(values: impl IntoIterator<Item = String>) -> Vec<String> {
    let mut seen = HashSet::new();
    values.into_iter().filter(|v| !v.is_empty() && seen.insert(v.clone())).collect()
}

/// `stringArg`: the first key whose value is a non-blank string, trimmed.
fn string_arg(args: &Map<String, Value>, keys: &[&str]) -> Option<String> {
    keys.iter().find_map(|k| args.get(*k)?.as_str().map(str::trim).filter(|s| !s.is_empty()).map(str::to_string))
}

/// `a ?? b ?? c` over object keys: the first present, non-null value.
fn coalesce<'a>(args: &'a Map<String, Value>, keys: &[&str]) -> Option<&'a Value> {
    keys.iter().find_map(|k| args.get(*k).filter(|v| !v.is_null()))
}

fn string_or_none(value: Option<&Value>) -> Option<String> {
    value?.as_str().map(str::to_string)
}

/// `normalizeRecordArgs`: an object, or a string holding a JSON object.
fn normalize_record_args(raw: Option<&Value>) -> Map<String, Value> {
    match raw {
        Some(Value::Object(map)) => map.clone(),
        Some(Value::String(s)) => {
            let trimmed = s.trim();
            if trimmed.starts_with('{') {
                if let Ok(Value::Object(map)) = serde_json::from_str::<Value>(trimmed) {
                    return map;
                }
            }
            Map::new()
        }
        _ => Map::new(),
    }
}

fn primary_tool_arg(args: &Map<String, Value>) -> Option<String> {
    if let Some(path) = string_arg(args, &["file_path", "filePath", "path"]) {
        return basename_of(Some(&path));
    }
    string_arg(args, &["query", "pattern", "command", "cmd", "url", "description", "name"])
}

fn strip_protocol(url: &str) -> String {
    let bytes = url.as_bytes();
    if bytes.first().is_some_and(u8::is_ascii_alphabetic) {
        let scheme_len = bytes
            .iter()
            .position(|b| !(b.is_ascii_alphanumeric() || matches!(b, b'+' | b'.' | b'-')))
            .unwrap_or(bytes.len());
        if url[scheme_len..].starts_with("://") {
            return url[scheme_len + 3..].to_string();
        }
    }
    url.to_string()
}

fn utf16_len(s: &str) -> usize {
    s.encode_utf16().count()
}

/// The first `n` UTF-16 units of `s` (JS `slice(0, n)`), never splitting a char.
fn utf16_prefix(s: &str, n: usize) -> &str {
    let mut units = 0;
    for (i, c) in s.char_indices() {
        units += c.len_utf16();
        if units > n {
            return &s[..i];
        }
    }
    s
}

fn clip_title(text: &str) -> String {
    if utf16_len(text) > 88 { format!("{}…", utf16_prefix(text, 87)) } else { text.to_string() }
}

fn lower_first(s: &str) -> String {
    let mut chars = s.chars();
    match chars.next() {
        Some(c) => c.to_lowercase().chain(chars).collect(),
        None => String::new(),
    }
}

fn has_raster_ext(s: &str) -> bool {
    let lower = s.to_ascii_lowercase();
    RASTER_IMAGE_EXT.iter().any(|ext| lower.ends_with(ext))
}

/// JS `encodeURI` for a file path.
fn encode_uri(s: &str) -> String {
    let mut out = String::new();
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || b";,/?:@&=+$-_.!~*'()#".contains(&b) {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

// ---- formatting ----

/// JS `x.toFixed(1)` for a non-negative x.
fn to_fixed_1(x: f64) -> String {
    let exact = format!("{x:.30}");
    let (int, frac) = exact.split_once('.').unwrap_or((&exact, "0"));
    let mut tenths: u64 = int.parse::<u64>().unwrap_or(0) * 10 + frac.as_bytes()[0] as u64 - b'0' as u64;
    let rest = &frac[1..];
    // Round half up, as toFixed picks the larger n on a tie.
    if rest.as_bytes().first().is_some_and(|d| *d >= b'5') {
        tenths += 1;
    }
    format!("{}.{}", tenths / 10, tenths % 10)
}

pub fn format_duration(ms: f64) -> String {
    if ms < 1000.0 {
        return format!("{}ms", ms.round() as i64);
    }
    let seconds = ms / 1000.0;
    if seconds < 10.0 {
        let fixed = to_fixed_1(seconds);
        return format!("{}s", fixed.strip_suffix(".0").unwrap_or(&fixed));
    }
    let whole = seconds.round() as i64;
    if whole >= 60 { format!("{}m {}s", whole / 60, whole % 60) } else { format!("{whole}s") }
}

pub fn format_turn_duration(seconds: f64) -> String {
    let total = if seconds.is_finite() { seconds.floor().max(0.0) as i64 } else { 0 };
    if total < 60 {
        return format!("{total}s");
    }
    let minutes = total / 60;
    let remaining = total % 60;
    if minutes < 60 {
        return format!("{minutes}m {remaining}s");
    }
    format!("{}h {}m {}s", minutes / 60, minutes % 60, remaining)
}

// ---- categories ----

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Category {
    Read,
    Search,
    ListFiles,
    Command,
    FileChange,
    WebSearch,
    Browser,
    Mcp,
    Subagent,
    TodoList,
    Question,
    Image,
    Other,
}

impl Category {
    pub fn as_str(self) -> &'static str {
        match self {
            Category::Read => "read",
            Category::Search => "search",
            Category::ListFiles => "listFiles",
            Category::Command => "command",
            Category::FileChange => "fileChange",
            Category::WebSearch => "webSearch",
            Category::Browser => "browser",
            Category::Mcp => "mcp",
            Category::Subagent => "subagent",
            Category::TodoList => "todoList",
            Category::Question => "question",
            Category::Image => "image",
            Category::Other => "other",
        }
    }

    /// `RUN_LIVE_COPY` / `RUN_SETTLED_COPY`: (one, many with `{n}`).
    fn run_copy(self, live: bool) -> (&'static str, &'static str) {
        use Category::*;
        if live {
            match self {
                Read => ("Reading 1 file", "Reading {n} files"),
                Search => ("Searching 1 time", "Searching {n} times"),
                ListFiles => ("Listing 1 directory", "Listing {n} directories"),
                Command => ("Running 1 command", "Running {n} commands"),
                FileChange => ("Editing 1 file", "Editing {n} files"),
                WebSearch => ("Searching the web 1 time", "Searching the web {n} times"),
                Browser => ("Using the browser", "Using the browser {n} times"),
                Mcp => ("Using 1 integration", "Using {n} integrations"),
                Subagent => ("Running 1 agent", "Running {n} agents"),
                TodoList => ("Updating the plan", "Updating the plan {n} times"),
                Question => ("Asking 1 question", "Asking {n} questions"),
                Image => ("Inspecting 1 image", "Inspecting {n} images"),
                Other => ("Using 1 tool", "Using {n} tools"),
            }
        } else {
            match self {
                Read => ("Read 1 file", "Read {n} files"),
                Search => ("Searched 1 time", "Searched {n} times"),
                ListFiles => ("Listed 1 directory", "Listed {n} directories"),
                Command => ("Ran 1 command", "Ran {n} commands"),
                FileChange => ("Edited 1 file", "Edited {n} files"),
                WebSearch => ("Searched the web 1 time", "Searched the web {n} times"),
                Browser => ("Used the browser", "Used the browser {n} times"),
                Mcp => ("Used 1 integration", "Used {n} integrations"),
                Subagent => ("Ran 1 agent", "Ran {n} agents"),
                TodoList => ("Updated the plan", "Updated the plan {n} times"),
                Question => ("Asked 1 question", "Asked {n} questions"),
                Image => ("Inspected 1 image", "Inspected {n} images"),
                Other => ("Used 1 tool", "Used {n} tools"),
            }
        }
    }

    /// `NAMED_RUN_COPY`: (live, settled, one, many).
    fn named_copy(self) -> Option<(&'static str, &'static str, &'static str, &'static str)> {
        Some(match self {
            Category::Read => ("Reading", "Read", "other file", "other files"),
            Category::FileChange => ("Editing", "Edited", "other file", "other files"),
            Category::ListFiles => ("Listing", "Listed", "other directory", "other directories"),
            Category::Search => ("Searching for", "Searched for", "more", "more"),
            Category::WebSearch => ("Searching the web for", "Searched the web for", "more", "more"),
            _ => return None,
        })
    }
}

fn tool_name_lower(tool: &ToolCall) -> String {
    tool.tool.name.trim().to_lowercase()
}

fn skill_from_path(path: &str) -> Option<String> {
    let mut parts = path.rsplit(['/', '\\']).filter(|part| !part.is_empty());
    if !parts.next()?.eq_ignore_ascii_case("SKILL.md") {
        return None;
    }
    let name = parts.next()?;
    (!matches!(name, "." | "..")).then(|| name.to_string())
}

fn tool_skill_name(lower: &str, args: &Map<String, Value>) -> Option<String> {
    match lower {
        "skill" | "skill_view" => string_arg(args, &["skill", "name", "skillName", "skill_name"])
            .or_else(|| skill_from_path(&string_arg(args, &["path"])?)),
        "read" | "read_file" | "readfile" | "readtoolcall" => {
            skill_from_path(&string_arg(args, &["file_path", "filePath", "path", "file"])?)
        }
        _ => None,
    }
}

/// Keep completed loads visible even when the turn and its tools are folded.
pub fn loaded_skills(items: &[&Item]) -> Vec<String> {
    let mut names = Vec::new();
    for item in items {
        if item.status != "completed" || item.error.is_some() {
            continue;
        }
        match &item.body {
            ItemBody::ToolCall(tool) => {
                let lower = tool_name_lower(tool);
                if READ_TOOL_NAMES.contains(&lower.as_str()) && parse_mcp_tool_identity(tool).is_none()
                    && !is_failed(item) && !tool.output.as_ref().is_some_and(|o| o.error.is_some())
                {
                    names.extend(tool_skill_name(&lower, &normalize_record_args(tool.arguments.as_ref())));
                }
            }
            ItemBody::CommandExecution(command) if !is_failed(item) => {
                for action in &command.actions {
                    if let CommandAction::Read { name, path } = action {
                        names.extend(skill_from_path(&path.relative_path).or_else(|| skill_from_path(path.shown())).or_else(|| skill_from_path(name)));
                    }
                }
            }
            _ => {}
        }
    }
    unique_strings(names)
}

fn command_execution_kind(actions: &[CommandAction]) -> &'static str {
    let types = unique_strings(actions.iter().map(|a| a.type_name().to_string()));
    if types.is_empty() || types.iter().any(|t| t == "unknown") {
        return "command";
    }
    if types.len() > 1 {
        return "explore";
    }
    match types[0].as_str() {
        "read" => "read",
        "search" => "search",
        _ => "list",
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct McpIdentity {
    pub server: String,
    pub tool: String,
}

pub fn parse_mcp_tool_identity(tool: &ToolCall) -> Option<McpIdentity> {
    let raw = tool.tool.name.trim();
    let namespace = tool.tool.namespace.clone();
    if let Some(rest) = raw.strip_prefix("mcp__") {
        if let Some(sep) = rest.find("__").filter(|s| *s > 0) {
            let tool_name = &rest[sep + 2..];
            return Some(McpIdentity {
                server: namespace.unwrap_or_else(|| rest[..sep].to_string()),
                tool: if tool_name.is_empty() { raw.to_string() } else { tool_name.to_string() },
            });
        }
        return Some(McpIdentity {
            server: namespace.unwrap_or_else(|| "mcp".into()),
            tool: if rest.is_empty() { raw.to_string() } else { rest.to_string() },
        });
    }
    // An empty namespace is falsy in TS, so it does not make a call MCP.
    if tool.tool_call_kind == "mcp" || namespace.as_deref().is_some_and(|ns| !ns.is_empty()) {
        return Some(McpIdentity {
            server: namespace.unwrap_or_else(|| "mcp".into()),
            tool: tool.tool.display_name.clone().unwrap_or_else(|| raw.to_string()),
        });
    }
    None
}

pub fn classify(item: &Item) -> Category {
    match &item.body {
        ItemBody::CommandExecution(command) => {
            if is_browser_shell_command(Some(&command.command)) {
                return Category::Browser;
            }
            match command_execution_kind(&command.actions) {
                "read" => Category::Read,
                "search" => Category::Search,
                "list" => Category::ListFiles,
                _ => Category::Command,
            }
        }
        ItemBody::FileChange(_) => Category::FileChange,
        ItemBody::WebSearch(_) => Category::WebSearch,
        ItemBody::Collaboration(_) | ItemBody::SubagentActivity(_) => Category::Subagent,
        ItemBody::ImageView(_) | ItemBody::ImageGeneration(_) => Category::Image,
        ItemBody::ToolCall(tool) => {
            if parse_mcp_tool_identity(tool).is_some() {
                return Category::Mcp;
            }
            let lower = tool_name_lower(tool);
            let lower = lower.as_str();
            if TODO_TOOL_NAMES.contains(&lower) {
                Category::TodoList
            } else if QUESTION_TOOL_NAMES.contains(&lower) {
                Category::Question
            } else if READ_TOOL_NAMES.contains(&lower) {
                Category::Read
            } else if SEARCH_TOOL_NAMES.contains(&lower) {
                Category::Search
            } else if LIST_TOOL_NAMES.contains(&lower) {
                Category::ListFiles
            } else if EDIT_TOOL_NAMES.contains(&lower) || has_structured_diff_data(tool) {
                Category::FileChange
            } else if COMMAND_TOOL_NAMES.contains(&lower) {
                let command = extract_tool_command_info(tool).map(|i| i.command);
                if is_browser_shell_command(command.as_deref()) { Category::Browser } else { Category::Command }
            } else if SUBAGENT_TOOL_NAMES.contains(&lower) {
                Category::Subagent
            } else if lower.starts_with("browser_") {
                Category::Browser
            } else if WEB_TOOL_NAMES.contains(&lower) {
                Category::WebSearch
            } else if IMAGE_TOOL_NAMES.contains(&lower) {
                Category::Image
            } else {
                Category::Other
            }
        }
        _ => Category::Other,
    }
}

// ---- tool call extraction ----

pub struct CommandInfo {
    pub command: String,
    /// "bash" | "python" | "powershell".
    pub language: &'static str,
}

pub fn extract_tool_command_info(tool: &ToolCall) -> Option<CommandInfo> {
    let lower = tool_name_lower(tool);
    let args = normalize_record_args(tool.arguments.as_ref());
    if lower == "execute_code" {
        return string_arg(&args, &["code", "script"]).map(|code| CommandInfo { command: code, language: "python" });
    }
    if !COMMAND_TOOL_NAMES.contains(&lower.as_str()) {
        return None;
    }
    let language = if lower == "powershell" { "powershell" } else { "bash" };
    if let Some(command) = string_arg(&args, &["command", "cmd", "script"]) {
        return Some(CommandInfo { command: unwrap_login_shell_command(&command), language });
    }
    let parts = coalesce(&args, &["cmd", "command"])?.as_array()?;
    let words: Option<Vec<&str>> = parts.iter().map(Value::as_str).collect();
    words.map(|w| CommandInfo { command: unwrap_login_shell_command(&w.join(" ")), language })
}

/// The model-written one-line `description` of a command tool call (Claude Code Bash).
pub fn extract_tool_command_description(item: &Item) -> Option<String> {
    let ItemBody::ToolCall(tool) = &item.body else { return None };
    if !COMMAND_TOOL_NAMES.contains(&tool_name_lower(tool).as_str()) {
        return None;
    }
    string_arg(&normalize_record_args(tool.arguments.as_ref()), &["description"]).map(|d| first_line(&d))
}

pub fn extract_tool_exit_code(tool: &ToolCall) -> Option<i64> {
    for entry in tool.output.iter().flat_map(|o| &o.content) {
        if let ToolContent::Data { value: Value::Object(value) } = entry {
            if let Some(code) = value.get("exitCode").and_then(Value::as_f64) {
                return Some(code as i64);
            }
        }
    }
    None
}

pub fn extract_tool_plain_output(tool: &ToolCall) -> String {
    let mut parts: Vec<String> = Vec::new();
    for content in tool.output.iter().flat_map(|o| &o.content) {
        match content {
            ToolContent::Text { text } => {
                if !text.trim().is_empty() {
                    parts.push(text.clone());
                }
            }
            ToolContent::Data { value } => {
                if let Value::Object(map) = value {
                    if matches!(map.get("type").and_then(Value::as_str), Some("diff" | "commandMeta" | "terminal")) {
                        continue;
                    }
                }
                parts.push(match value {
                    Value::String(s) => s.clone(),
                    other => serde_json::to_string_pretty(other).unwrap_or_default(),
                });
            }
            ToolContent::Resource { artifact_ref } => parts.push(artifact_ref.clone()),
            ToolContent::Image { content } | ToolContent::Audio { content } => {
                parts.push(content.name.clone().unwrap_or_else(|| content.artifact_ref.clone()))
            }
            ToolContent::Unknown => {}
        }
    }
    parts.join("\n\n")
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TaskStatus {
    Pending,
    InProgress,
    Completed,
}

#[derive(Clone, Debug)]
pub struct TaskItem {
    pub content: String,
    pub status: TaskStatus,
    pub active_form: Option<String>,
}

#[derive(Clone, Debug)]
pub struct TaskList {
    pub tasks: Vec<TaskItem>,
    pub explanation: Option<String>,
}

pub fn extract_task_list(tool: &ToolCall) -> Option<TaskList> {
    let lower = tool_name_lower(tool);
    if !TODO_TOOL_NAMES.contains(&lower.as_str()) {
        return None;
    }
    let args = normalize_record_args(tool.arguments.as_ref());
    let raw_entries = args.get("todos").and_then(Value::as_array).or_else(|| args.get("plan").and_then(Value::as_array));
    if let Some(entries) = raw_entries {
        let mut tasks = Vec::new();
        for entry in entries {
            let Value::Object(entry) = entry else { continue };
            let Some(content) = string_arg(entry, &["content", "step", "title", "id"]) else { continue };
            let raw_status = match entry.get("status") {
                None | Some(Value::Null) => "pending".to_string(),
                Some(Value::String(s)) => s.clone(),
                Some(other) => other.to_string(),
            };
            let status = match raw_status.as_str() {
                "completed" => TaskStatus::Completed,
                "in_progress" | "inProgress" => TaskStatus::InProgress,
                _ => TaskStatus::Pending,
            };
            tasks.push(TaskItem { content, status, active_form: string_arg(entry, &["activeForm"]) });
        }
        if entries.is_empty() || !tasks.is_empty() {
            return Some(TaskList { tasks, explanation: string_arg(&args, &["explanation"]) });
        }
    }
    // Hermes formatted markdown output (`- ✅ task`, `- 🔄 task`, `- ⏳ task`).
    let out = extract_tool_plain_output(tool);
    if out.contains("**Todo list**") {
        let mut tasks = Vec::new();
        for raw in out.split('\n') {
            let line = raw.trim();
            let Some(body) = line.strip_prefix("- ") else { continue };
            let body = body.trim();
            // JS `slice(2)` drops the emoji (2 UTF-16 units) or `• ` (2 units).
            let rest = |b: &str| utf16_skip(b, 2).trim().to_string();
            if body.starts_with("✅ ") {
                tasks.push(TaskItem { content: rest(body), status: TaskStatus::Completed, active_form: None });
            } else if body.starts_with("🔄 ") {
                tasks.push(TaskItem { content: rest(body), status: TaskStatus::InProgress, active_form: None });
            } else if body.starts_with("⏳ ") || body.starts_with("• ") {
                tasks.push(TaskItem { content: rest(body), status: TaskStatus::Pending, active_form: None });
            }
        }
        if !tasks.is_empty() {
            return Some(TaskList { tasks, explanation: None });
        }
    }
    None
}

/// JS `slice(n)` in UTF-16 units, never splitting a char.
fn utf16_skip(s: &str, n: usize) -> &str {
    &s[utf16_prefix(s, n).len()..]
}

fn has_structured_diff_data(tool: &ToolCall) -> bool {
    tool.output.iter().flat_map(|o| &o.content).any(|entry| {
        matches!(entry, ToolContent::Data { value: Value::Object(v) } if v.get("type").and_then(Value::as_str) == Some("diff"))
    })
}

pub struct WebSearchHit {
    pub title: String,
    pub url: String,
}

fn trim_url_tail(url: &str) -> String {
    url.trim_end_matches([')', ',', '.', ';']).to_string()
}

/// `^[•\-*]\s*(.+?)\s+—\s+(https?:\/\/\S+)$`
fn bullet_hit(line: &str) -> Option<(String, String)> {
    let mut chars = line.chars();
    if !matches!(chars.next()?, '•' | '-' | '*') {
        return None;
    }
    let rest = chars.as_str().trim_start_matches(is_ws);
    for (i, _) in rest.match_indices('—') {
        let before = &rest[..i];
        let title = before.trim_end_matches(is_ws);
        if title.len() == before.len() || title.is_empty() {
            continue;
        }
        let after = &rest[i + '—'.len_utf8()..];
        let url = after.trim_start_matches(is_ws);
        if url.len() == after.len() {
            continue;
        }
        let scheme_ok = url.starts_with("http://") || url.starts_with("https://");
        let tail = url.split_once("://").map_or("", |(_, t)| t);
        if scheme_ok && !tail.is_empty() && !url.contains(is_ws) {
            return Some((title.to_string(), url.to_string()));
        }
    }
    None
}

/// `\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)`
fn markdown_link(line: &str) -> Option<(String, String)> {
    for (start, _) in line.match_indices('[') {
        let rest = &line[start + 1..];
        let Some(close) = rest.find(']') else { continue };
        if close == 0 {
            continue;
        }
        let title = &rest[..close];
        let Some(after) = rest[close + 1..].strip_prefix('(') else { continue };
        let Some(scheme_len) =
            ["https://", "http://"].iter().find(|s| after.starts_with(**s)).map(|s| s.len())
        else {
            continue;
        };
        let body = &after[scheme_len..];
        let end = body.find(|c: char| c == ')' || c.is_whitespace()).unwrap_or(body.len());
        if end == 0 || !body[end..].starts_with(')') {
            continue;
        }
        return Some((title.to_string(), after[..scheme_len + end].to_string()));
    }
    None
}

pub fn extract_web_search_hits(tool: &ToolCall) -> Vec<WebSearchHit> {
    let text = extract_tool_plain_output(tool);
    let mut hits = Vec::new();
    let mut seen = HashSet::new();
    for raw in text.split('\n') {
        let line = raw.trim();
        if let Some((title, url)) = bullet_hit(line) {
            let url = trim_url_tail(&url);
            if seen.insert(url.clone()) {
                hits.push(WebSearchHit { title: title.trim().to_string(), url });
            }
            continue;
        }
        if let Some((title, url)) = markdown_link(line) {
            if seen.insert(url.clone()) {
                hits.push(WebSearchHit { title: title.trim().to_string(), url });
            }
        }
    }
    hits.truncate(8);
    hits
}

// ---- diffs ----

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DiffKind {
    Add,
    Del,
    Context,
    Gap,
}

#[derive(Clone, Debug)]
pub struct DiffLine {
    pub kind: DiffKind,
    pub text: String,
    pub old: Option<u32>,
    pub new: Option<u32>,
}

impl DiffLine {
    fn gap() -> Self {
        DiffLine { kind: DiffKind::Gap, text: String::new(), old: None, new: None }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum EditKind {
    Added,
    Deleted,
    Renamed,
    Edited,
}

impl EditKind {
    pub fn as_str(self) -> &'static str {
        match self {
            EditKind::Added => "added",
            EditKind::Deleted => "deleted",
            EditKind::Renamed => "renamed",
            EditKind::Edited => "edited",
        }
    }
}

#[derive(Clone, Debug)]
pub struct EditFile {
    pub path: String,
    pub old_path: Option<String>,
    pub change_kind: EditKind,
    pub added: usize,
    pub removed: usize,
    pub lines: Vec<DiffLine>,
    pub gutter_width: usize,
    pub truncated: bool,
}

fn finalize_edit_file(
    path: String,
    old_path: Option<String>,
    change_kind: EditKind,
    lines: Vec<DiffLine>,
    truncated: bool,
) -> EditFile {
    let (mut added, mut removed, mut max_line) = (0, 0, 0u32);
    for line in &lines {
        match line.kind {
            DiffKind::Add => added += 1,
            DiffKind::Del => removed += 1,
            _ => {}
        }
        if line.kind != DiffKind::Gap {
            max_line = max_line.max(line.old.unwrap_or(0)).max(line.new.unwrap_or(0));
        }
    }
    let gutter_width = if max_line > 0 { (max_line.to_string().len() + 1).max(2) } else { 0 };
    EditFile { path, old_path, change_kind, added, removed, lines, gutter_width, truncated }
}

fn whole_file_diff_lines(text: &str, kind: DiffKind) -> (Vec<DiffLine>, bool) {
    if text.is_empty() {
        return (Vec::new(), false);
    }
    let mut raw: Vec<&str> = text.split('\n').collect();
    if raw.last() == Some(&"") {
        raw.pop();
    }
    let truncated = raw.len() > MAX_DIFF_LINES;
    let lines = raw
        .iter()
        .take(MAX_DIFF_LINES)
        .enumerate()
        .map(|(i, line)| DiffLine {
            kind,
            text: line.to_string(),
            old: (kind == DiffKind::Del).then_some(i as u32 + 1),
            new: (kind == DiffKind::Add).then_some(i as u32 + 1),
        })
        .collect();
    (lines, truncated)
}

fn diff_text_pair(old_text: &str, new_text: &str, numbers_known: bool) -> (Vec<DiffLine>, bool) {
    let a: Vec<&str> = if old_text.is_empty() { Vec::new() } else { old_text.split('\n').collect() };
    let b: Vec<&str> = if new_text.is_empty() { Vec::new() } else { new_text.split('\n').collect() };
    if a.is_empty() && b.is_empty() {
        return (Vec::new(), false);
    }
    let num = |known: bool, n: usize| known.then_some(n as u32 + 1);
    if a.len() * b.len() <= 16_000 {
        let (m, n) = (a.len(), b.len());
        let stride = n + 1;
        let mut dp = vec![0u16; (m + 1) * (n + 1)];
        for i in (0..m).rev() {
            for j in (0..n).rev() {
                dp[i * stride + j] = if a[i] == b[j] {
                    dp[(i + 1) * stride + j + 1] + 1
                } else {
                    dp[(i + 1) * stride + j].max(dp[i * stride + j + 1])
                };
            }
        }
        let mut ops: Vec<DiffLine> = Vec::new();
        let (mut i, mut j) = (0, 0);
        while i < m && j < n {
            if a[i] == b[j] {
                ops.push(DiffLine {
                    kind: DiffKind::Context,
                    text: a[i].into(),
                    old: num(numbers_known, i),
                    new: num(numbers_known, j),
                });
                i += 1;
                j += 1;
            } else if dp[(i + 1) * stride + j] >= dp[i * stride + j + 1] {
                ops.push(DiffLine { kind: DiffKind::Del, text: a[i].into(), old: num(numbers_known, i), new: None });
                i += 1;
            } else {
                ops.push(DiffLine { kind: DiffKind::Add, text: b[j].into(), old: None, new: num(numbers_known, j) });
                j += 1;
            }
        }
        while i < m {
            ops.push(DiffLine { kind: DiffKind::Del, text: a[i].into(), old: num(numbers_known, i), new: None });
            i += 1;
        }
        while j < n {
            ops.push(DiffLine { kind: DiffKind::Add, text: b[j].into(), old: None, new: num(numbers_known, j) });
            j += 1;
        }
        // Fold long runs of unchanged context (> 3 lines around changes) into gap markers.
        let mut keep = vec![false; ops.len()];
        for (idx, op) in ops.iter().enumerate() {
            if op.kind != DiffKind::Context {
                let start = idx.saturating_sub(3);
                let end = (idx + 3).min(ops.len() - 1);
                keep[start..=end].iter_mut().for_each(|k| *k = true);
            }
        }
        let mut folded: Vec<DiffLine> = Vec::new();
        let mut skipping = false;
        for (idx, op) in ops.into_iter().enumerate() {
            if !keep[idx] {
                if !skipping && !folded.is_empty() {
                    folded.push(DiffLine::gap());
                }
                skipping = true;
                continue;
            }
            skipping = false;
            folded.push(op);
        }
        if folded.last().is_some_and(|l| l.kind == DiffKind::Gap) {
            folded.pop();
        }
        let truncated = folded.len() > MAX_DIFF_LINES;
        folded.truncate(MAX_DIFF_LINES);
        return (folded, truncated);
    }
    // Huge files: a bounded delete + add preview.
    let half = MAX_DIFF_LINES / 2;
    let mut lines: Vec<DiffLine> = a
        .iter()
        .take(half)
        .enumerate()
        .map(|(i, t)| DiffLine { kind: DiffKind::Del, text: t.to_string(), old: num(numbers_known, i), new: None })
        .collect();
    lines.extend(
        b.iter()
            .take(half)
            .enumerate()
            .map(|(i, t)| DiffLine { kind: DiffKind::Add, text: t.to_string(), old: None, new: num(numbers_known, i) }),
    );
    (lines, a.len() > half || b.len() > half)
}

/// `^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@`
fn parse_hunk_header(line: &str) -> Option<(u32, u32)> {
    fn number(s: &str) -> Option<(u32, &str)> {
        let end = s.find(|c: char| !c.is_ascii_digit()).unwrap_or(s.len());
        if end == 0 {
            return None;
        }
        Some((s[..end].parse().ok()?, &s[end..]))
    }
    fn skip_count(s: &str) -> &str {
        match s.strip_prefix(',') {
            Some(r) if r.starts_with(|c: char| c.is_ascii_digit()) => r.trim_start_matches(|c: char| c.is_ascii_digit()),
            _ => s,
        }
    }
    let rest = line.strip_prefix("@@ -")?;
    let (old, rest) = number(rest)?;
    let rest = skip_count(rest).strip_prefix(" +")?;
    let (new, rest) = number(rest)?;
    skip_count(rest).starts_with(" @@").then_some((old, new))
}

fn parse_unified_patch_lines(patch: &str, fallback: EditKind) -> (Vec<DiffLine>, bool) {
    let mut raw_lines: Vec<&str> = patch.split('\n').collect();
    if raw_lines.last() == Some(&"") {
        raw_lines.pop();
    }
    let has_markers = raw_lines.iter().any(|l| l.starts_with("@@") || l.starts_with('+') || l.starts_with('-'));
    if !has_markers && matches!(fallback, EditKind::Added | EditKind::Deleted) {
        return whole_file_diff_lines(patch, if fallback == EditKind::Added { DiffKind::Add } else { DiffKind::Del });
    }
    let mut lines = Vec::new();
    let (mut old_no, mut new_no): (Option<u32>, Option<u32>) = (None, None);
    let mut saw_hunk = false;
    for raw in raw_lines {
        if ["diff ", "index ", "--- ", "+++ ", "new file mode", "deleted file mode", "similarity index", "rename "]
            .iter()
            .any(|p| raw.starts_with(p))
        {
            continue;
        }
        if let Some((old, new)) = parse_hunk_header(raw) {
            if saw_hunk && !lines.is_empty() {
                lines.push(DiffLine::gap());
            }
            saw_hunk = true;
            old_no = Some(old);
            new_no = Some(new);
            continue;
        }
        if raw == "\\ No newline at end of file" {
            continue;
        }
        if let Some(text) = raw.strip_prefix('+') {
            lines.push(DiffLine { kind: DiffKind::Add, text: text.into(), old: None, new: new_no });
            new_no = new_no.map(|n| n + 1);
        } else if let Some(text) = raw.strip_prefix('-') {
            lines.push(DiffLine { kind: DiffKind::Del, text: text.into(), old: old_no, new: None });
            old_no = old_no.map(|n| n + 1);
        } else {
            let text = raw.strip_prefix(' ').unwrap_or(raw);
            lines.push(DiffLine { kind: DiffKind::Context, text: text.into(), old: old_no, new: new_no });
            old_no = old_no.map(|n| n + 1);
            new_no = new_no.map(|n| n + 1);
        }
        if lines.len() >= MAX_DIFF_LINES {
            return (lines, true);
        }
    }
    (lines, false)
}

/// The capture of `^<marker>\s+(?:<prefix>)?(.+)$` (multiline) in `section`, trimmed.
fn patch_header(section: &str, marker: &str, prefix: &str) -> Option<String> {
    section.split('\n').find_map(|line| {
        let rest = line.strip_prefix(marker)?;
        let value = rest.trim_start_matches(is_ws);
        if value.len() == rest.len() || value.is_empty() {
            return None;
        }
        let value = match value.strip_prefix(prefix) {
            Some(v) if !v.is_empty() => v,
            _ => value,
        };
        Some(value.trim().to_string())
    })
}

fn parse_multi_file_patch(patch: &str, fallback_path: &str) -> Vec<EditFile> {
    // Split before every line that starts with `diff --git `.
    let mut starts = vec![0];
    for (i, _) in patch.match_indices("\ndiff --git ") {
        starts.push(i + 1);
    }
    starts.push(patch.len());
    let mut files = Vec::new();
    for window in starts.windows(2) {
        let section = &patch[window[0]..window[1]];
        if section.trim().is_empty() {
            continue;
        }
        let old_header = patch_header(section, "---", "a/");
        let new_header = patch_header(section, "+++", "b/");
        let git_header = section.split('\n').find_map(|line| {
            let rest = line.strip_prefix("diff --git a/")?;
            let (i, _) = rest.match_indices(" b/").find(|(i, _)| *i > 0 && rest.len() > i + 3)?;
            Some((rest[..i].to_string(), rest[i + 3..].to_string()))
        });
        let old_clean = if old_header.as_deref() == Some("/dev/null") {
            None
        } else {
            old_header.clone().or_else(|| git_header.as_ref().map(|g| g.0.clone()))
        };
        let new_clean = if new_header.as_deref() == Some("/dev/null") {
            None
        } else {
            new_header.clone().or_else(|| git_header.as_ref().map(|g| g.1.clone()))
        };
        let path = new_clean.clone().or_else(|| old_clean.clone()).unwrap_or_else(|| fallback_path.to_string());
        let change_kind = if old_header.as_deref() == Some("/dev/null") {
            EditKind::Added
        } else if new_header.as_deref() == Some("/dev/null") {
            EditKind::Deleted
        } else if matches!((&old_clean, &new_clean), (Some(o), Some(n)) if o != n) {
            EditKind::Renamed
        } else {
            EditKind::Edited
        };
        let (lines, truncated) = parse_unified_patch_lines(section, change_kind);
        if !lines.is_empty() {
            let old_path = if change_kind == EditKind::Renamed { old_clean } else { None };
            files.push(finalize_edit_file(path, old_path, change_kind, lines, truncated));
        }
    }
    files
}

fn parse_begin_patch_envelope(envelope: &str) -> Vec<EditFile> {
    struct Current {
        path: String,
        old_path: Option<String>,
        kind: EditKind,
        lines: Vec<DiffLine>,
        truncated: bool,
    }
    let mut files = Vec::new();
    let mut current: Option<Current> = None;
    let flush = |current: &mut Option<Current>, files: &mut Vec<EditFile>| {
        if let Some(c) = current.take() {
            files.push(finalize_edit_file(c.path, c.old_path, c.kind, c.lines, c.truncated));
        }
    };
    for raw in envelope.split('\n') {
        if raw.starts_with("*** Begin Patch") || raw.starts_with("*** End Patch") {
            continue;
        }
        let header = [("*** Add File: ", EditKind::Added), ("*** Delete File: ", EditKind::Deleted), ("*** Update File: ", EditKind::Edited)]
            .into_iter()
            .find_map(|(prefix, kind)| raw.strip_prefix(prefix).map(|p| (p.trim().to_string(), kind)));
        if let Some((path, kind)) = header {
            flush(&mut current, &mut files);
            current = Some(Current { path, old_path: None, kind, lines: Vec::new(), truncated: false });
            continue;
        }
        if let (Some(to), Some(c)) = (raw.strip_prefix("*** Move to: "), current.as_mut()) {
            c.old_path = Some(std::mem::take(&mut c.path));
            c.path = to.trim().to_string();
            c.kind = EditKind::Renamed;
            continue;
        }
        let Some(c) = current.as_mut() else { continue };
        if raw.starts_with("@@") {
            if c.lines.last().is_some_and(|l| l.kind != DiffKind::Gap) {
                c.lines.push(DiffLine::gap());
            }
            continue;
        }
        if c.lines.len() >= MAX_DIFF_LINES {
            c.truncated = true;
            continue;
        }
        let line = |kind, text: &str| DiffLine { kind, text: text.into(), old: None, new: None };
        if let Some(t) = raw.strip_prefix('+') {
            c.lines.push(line(DiffKind::Add, t));
        } else if let Some(t) = raw.strip_prefix('-') {
            c.lines.push(line(DiffKind::Del, t));
        } else if let Some(t) = raw.strip_prefix(' ') {
            c.lines.push(line(DiffKind::Context, t));
        }
    }
    flush(&mut current, &mut files);
    files
}

/// `extractNormalizedEditFiles`: the per-file diffs of a fileChange or an edit-like tool call.
pub fn extract_edit_files(item: &Item) -> Vec<EditFile> {
    match &item.body {
        ItemBody::FileChange(change_item) => {
            let mut files = Vec::new();
            for change in &change_item.changes {
                let path = change.path.shown().to_string();
                let old_path = change.moved_from.as_ref().map(|p| p.shown().to_string());
                let kind = match change.change_kind.as_str() {
                    "add" => EditKind::Added,
                    "delete" => EditKind::Deleted,
                    "move" => EditKind::Renamed,
                    _ => EditKind::Edited,
                };
                let (lines, truncated) = match change.diff.as_ref().filter(|d| !d.preview.is_empty()) {
                    Some(diff) => parse_unified_patch_lines(&diff.preview, kind),
                    None => (Vec::new(), false),
                };
                let truncated = truncated || change.diff.as_ref().is_some_and(|d| d.truncated);
                files.push(finalize_edit_file(path, old_path, kind, lines, truncated));
            }
            if files.iter().all(|f| f.lines.is_empty()) {
                if let Some(aggregate) = change_item.aggregate_diff.as_ref().filter(|d| !d.preview.is_empty()) {
                    let aggregate = parse_multi_file_patch(&aggregate.preview, "file");
                    if !aggregate.is_empty() {
                        return aggregate;
                    }
                }
            }
            files
        }
        ItemBody::ToolCall(tool) => extract_tool_edit_files(tool),
        _ => Vec::new(),
    }
}

fn extract_tool_edit_files(tool: &ToolCall) -> Vec<EditFile> {
    // 1. Structured ACP diff blocks.
    let mut acp = Vec::new();
    for entry in tool.output.iter().flat_map(|o| &o.content) {
        let ToolContent::Data { value: Value::Object(value) } = entry else { continue };
        if value.get("type").and_then(Value::as_str) != Some("diff") {
            continue;
        }
        let Some(path) = value.get("path").and_then(Value::as_str) else { continue };
        let old_text = value.get("oldText").and_then(Value::as_str);
        let new_text = value.get("newText").and_then(Value::as_str).unwrap_or("");
        let (lines, truncated) = match old_text {
            None => whole_file_diff_lines(new_text, DiffKind::Add),
            Some(old) => diff_text_pair(old, new_text, true),
        };
        let kind = if old_text.is_none() { EditKind::Added } else { EditKind::Edited };
        acp.push(finalize_edit_file(path.to_string(), None, kind, lines, truncated));
    }
    if !acp.is_empty() {
        return acp;
    }
    let lower = tool_name_lower(tool);
    if !EDIT_TOOL_NAMES.contains(&lower.as_str()) {
        return Vec::new();
    }
    let args = normalize_record_args(tool.arguments.as_ref());
    let target_path =
        string_arg(&args, &["file_path", "filePath", "path", "notebook_path"]).unwrap_or_else(|| "file".into());

    // 2. MultiEdit.
    if lower == "multiedit" {
        if let Some(edits) = args.get("edits").and_then(Value::as_array) {
            let mut lines: Vec<DiffLine> = Vec::new();
            let mut truncated = false;
            for edit in edits {
                let Value::Object(edit) = edit else { continue };
                let old = string_or_none(coalesce(edit, &["old_string", "oldString", "oldText"]));
                let new = string_or_none(coalesce(edit, &["new_string", "newString", "newText"]));
                if old.is_none() && new.is_none() {
                    continue;
                }
                if !lines.is_empty() {
                    lines.push(DiffLine::gap());
                }
                let (chunk, chunk_truncated) =
                    diff_text_pair(old.as_deref().unwrap_or(""), new.as_deref().unwrap_or(""), false);
                lines.extend(chunk);
                truncated |= chunk_truncated;
                if lines.len() >= MAX_DIFF_LINES {
                    truncated = true;
                    break;
                }
            }
            if !lines.is_empty() {
                lines.truncate(MAX_DIFF_LINES);
                return vec![finalize_edit_file(target_path, None, EditKind::Edited, lines, truncated)];
            }
        }
    }

    // 3. `apply_patch` envelope or unified `patch` / `diff` string.
    let patch_text = args
        .get("patch")
        .and_then(Value::as_str)
        .or_else(|| args.get("diff").and_then(Value::as_str))
        .or_else(|| match &tool.arguments {
            Some(Value::String(s)) if s.contains("*** Begin Patch") => Some(s.as_str()),
            _ => None,
        });
    if let Some(patch) = patch_text.filter(|p| !p.is_empty()) {
        if patch.contains("*** Begin Patch") {
            let files = parse_begin_patch_envelope(patch);
            if !files.is_empty() {
                return files;
            }
        }
        let files = parse_multi_file_patch(patch, &target_path);
        if !files.is_empty() {
            return files;
        }
    }

    // 4. Snippet pair.
    let old = string_or_none(coalesce(&args, &["old_string", "oldString", "oldText", "old"]));
    let new = string_or_none(coalesce(&args, &["new_string", "newString", "newText", "new"]));
    if old.is_some() || new.is_some() {
        let (lines, truncated) = diff_text_pair(old.as_deref().unwrap_or(""), new.as_deref().unwrap_or(""), false);
        if !lines.is_empty() {
            return vec![finalize_edit_file(target_path, None, EditKind::Edited, lines, truncated)];
        }
    }

    // 5. Whole-file Write.
    if let Some(content) = string_or_none(coalesce(&args, &["content", "file_text"])) {
        let out = extract_tool_plain_output(tool).to_lowercase();
        let created = out.contains("created successfully")
            || out.contains("new file")
            || args.get("command").and_then(Value::as_str) == Some("create");
        let (lines, truncated) = whole_file_diff_lines(&content, DiffKind::Add);
        let kind = if created { EditKind::Added } else { EditKind::Edited };
        return vec![finalize_edit_file(target_path, None, kind, lines, truncated)];
    }
    Vec::new()
}

// ---- item labels ----

#[derive(Clone, Debug, Default)]
pub struct ActivityLabel {
    pub verb: String,
    pub target: Option<String>,
    pub full_title: Option<String>,
    pub badge: Option<String>,
    pub exit_code: Option<i64>,
    pub duration_text: Option<String>,
    pub mcp: Option<McpIdentity>,
}

impl ActivityLabel {
    /// The target when it is not blank (every TS consumer treats "" as missing).
    pub fn target(&self) -> Option<&str> {
        self.target.as_deref().filter(|t| !t.is_empty())
    }
}

fn label(verb: String, target: Option<String>) -> ActivityLabel {
    ActivityLabel { verb, target, ..Default::default() }
}

/// `describeActivityItem`.
pub fn describe_activity(item: &Item) -> ActivityLabel {
    let active = is_active(item);
    let failed = is_failed(item);
    let phase = |running: &str, done: &str, failed_verb: Option<&str>| -> String {
        if active {
            running.into()
        } else if let (true, Some(f)) = (failed, failed_verb) {
            f.into()
        } else {
            done.into()
        }
    };
    let duration_ms = match &item.body {
        ItemBody::CommandExecution(c) => c.duration_ms,
        ItemBody::ToolCall(t) => t.duration_ms,
        ItemBody::Sleep(s) => s.duration_ms,
        _ => None,
    };
    let duration_text = duration_ms.map(format_duration);
    let mut out = match &item.body {
        ItemBody::CommandExecution(command) => {
            let kind = command_execution_kind(&command.actions);
            let unwrapped = unwrap_login_shell_command(&command.command);
            let (verb, target, badge) = if is_browser_shell_command(Some(&unwrapped)) {
                (phase("Using browser", "Used browser", None), Some(first_line(&unwrapped)), "Browser")
            } else if kind == "read" {
                let names = unique_strings(command.actions.iter().map(|a| match a {
                    CommandAction::Read { name, .. } => basename_of(Some(name)).unwrap_or_default(),
                    _ => String::new(),
                }));
                let target = if names.is_empty() { first_line(&unwrapped) } else { names.join(", ") };
                (phase("Reading", "Read", Some("Tried to read")), Some(target), "Read")
            } else if kind == "search" {
                let query = command.actions.iter().find_map(|a| match a {
                    CommandAction::Search { query } => Some(query.clone()),
                    _ => None,
                });
                let target = query.flatten().unwrap_or_else(|| first_line(&unwrapped));
                (phase("Searching", "Searched", Some("Tried to search")), Some(target), "Search")
            } else if kind == "list" {
                let dir = command.actions.iter().find_map(|a| match a {
                    CommandAction::ListFiles { path } => Some(path.as_ref().map(|p| p.shown().to_string())),
                    _ => None,
                });
                let target = short_path(dir.flatten().as_deref()).unwrap_or_else(|| first_line(&unwrapped));
                (phase("Listing", "Listed", Some("Tried to list")), Some(target), "List")
            } else {
                (phase("Running", "Ran", None), Some(first_line(&unwrapped)), "Bash")
            };
            ActivityLabel {
                verb,
                target,
                full_title: Some(unwrapped),
                badge: Some(badge.into()),
                exit_code: command.exit_code,
                ..Default::default()
            }
        }
        ItemBody::FileChange(change_item) => {
            let kinds = unique_strings(change_item.changes.iter().map(|c| c.change_kind.clone()));
            let single = (kinds.len() == 1).then(|| kinds[0].as_str());
            let verb = match single {
                Some("add") => phase("Creating", "Added", Some("Tried to create")),
                Some("delete") => phase("Deleting", "Deleted", Some("Tried to delete")),
                Some("move") => phase("Renaming", "Renamed", Some("Tried to rename")),
                _ => phase("Editing", "Edited", Some("Tried to edit")),
            };
            let first_path = change_item.changes.first().map(|c| c.path.shown().to_string());
            let target = if change_item.changes.len() == 1 {
                basename_of(first_path.as_deref())
            } else {
                Some(format!("{} files", change_item.changes.len()))
            };
            ActivityLabel { verb, target, full_title: first_path, badge: Some("Diff".into()), ..Default::default() }
        }
        ItemBody::ToolCall(tool) => {
            let exit_code = extract_tool_exit_code(tool);
            let mut out = match parse_mcp_tool_identity(tool) {
                Some(mcp) => {
                    let args = normalize_record_args(tool.arguments.as_ref());
                    ActivityLabel {
                        verb: phase("Calling", "Called", Some("Tried")),
                        target: primary_tool_arg(&args),
                        mcp: Some(mcp),
                        badge: Some("MCP".into()),
                        ..Default::default()
                    }
                }
                None => describe_semantic_tool_call(tool, &phase, is_interrupted(item)),
            };
            out.exit_code = exit_code;
            out
        }
        ItemBody::WebSearch(search) => ActivityLabel {
            verb: phase("Searching the web", "Searched the web", Some("Tried to search the web")),
            target: search.query.clone().or_else(|| search.action.clone()),
            badge: Some("Web".into()),
            ..Default::default()
        },
        ItemBody::ImageView(view) => ActivityLabel {
            verb: phase("Viewing image", "Viewed image", Some("Tried to view image")),
            target: Some(view.content.name.clone().unwrap_or_else(|| view.content.media_type.clone())),
            badge: Some("Image".into()),
            ..Default::default()
        },
        ItemBody::ImageGeneration(generation) => ActivityLabel {
            verb: phase("Generating image", "Generated image", Some("Tried to generate image")),
            target: generation.prompt.clone(),
            badge: Some("Image".into()),
            ..Default::default()
        },
        ItemBody::Sleep(sleep) => label(
            phase("Waiting", "Waited", None),
            sleep.reason.clone().or_else(|| sleep.duration_ms.filter(|d| *d != 0.0).map(format_duration)),
        ),
        ItemBody::Collaboration(collab) => {
            let n = collab.receiver_thread_ids.len();
            ActivityLabel {
                verb: format!("Agent {}", collab.action),
                target: Some(format!("{n} worker{}", if n == 1 { "" } else { "s" })),
                badge: Some("Subagent".into()),
                ..Default::default()
            }
        }
        ItemBody::SubagentActivity(activity) => ActivityLabel {
            verb: "Subagent".into(),
            target: Some(activity.graph_path.clone().unwrap_or_else(|| activity.activity_kind.clone())),
            badge: Some("Subagent".into()),
            ..Default::default()
        },
        ItemBody::HookPrompt(_) => label("Hook prompt".into(), None),
        ItemBody::ReviewMode(review) => label(format!("Review {}", review.transition), None),
        ItemBody::ContextCompaction(compaction) => label(
            phase("Compacting context", "Compacted context", None),
            compaction.covered_item_ids.as_ref().map(|ids| format!("{} items", ids.len())),
        ),
        _ => label(item.kind.clone(), None),
    };
    out.duration_text = duration_text;
    out
}

fn describe_semantic_tool_call(tool: &ToolCall, phase: &dyn Fn(&str, &str, Option<&str>) -> String, interrupted: bool) -> ActivityLabel {
    let args = normalize_record_args(tool.arguments.as_ref());
    let raw_name = tool.tool.name.trim().to_string();
    let lower = raw_name.to_lowercase();
    let lower = lower.as_str();
    let display = tool.tool.display_name.clone();
    let make = |verb: String, target: Option<String>, full_title: Option<String>, badge: &str| ActivityLabel {
        verb,
        target,
        full_title,
        badge: Some(badge.into()),
        ..Default::default()
    };

    if TODO_TOOL_NAMES.contains(&lower) {
        let count = extract_task_list(tool).map(|list| {
            let done = list.tasks.iter().filter(|t| t.status == TaskStatus::Completed).count();
            format!("{done}/{} tasks", list.tasks.len())
        });
        return make(phase("Updating the plan", "Updated the plan", Some("Tried to update plan")), count, None, "Plan");
    }
    if QUESTION_TOOL_NAMES.contains(&lower) {
        return make(
            phase("Waiting for answer", "Asked question", Some("Question cancelled")),
            extract_question_summary(&args),
            None,
            "Question",
        );
    }
    if let Some(name) = tool_skill_name(lower, &args) {
        let verb = if interrupted { "Tried to load skill".into() } else { phase("Loading skill", "Loaded skill", Some("Tried to load skill")) };
        return make(verb, Some(name), string_arg(&args, &["file_path", "filePath", "path", "file"]), "Skill");
    }
    if lower == "skills_list" {
        return make(phase("Listing skills", "Listed skills", Some("Tried to list skills")), string_arg(&args, &["category"]), None, "Skill");
    }
    if READ_TOOL_NAMES.contains(&lower) {
        let path = string_arg(&args, &["file_path", "filePath", "path", "file"]);
        return make(
            phase("Reading", "Read", Some("Tried to read")),
            basename_of(path.as_deref()).or(display),
            path,
            "Read",
        );
    }
    if SEARCH_TOOL_NAMES.contains(&lower) {
        let pattern = string_arg(&args, &["pattern", "query", "regex", "glob_pattern"]);
        let badge = match lower {
            "glob" => "Glob",
            "session_search" => "Memory",
            _ => "Search",
        };
        let target = pattern.or_else(|| short_path(string_arg(&args, &["path", "target_directory"]).as_deref()));
        return make(phase("Searching", "Searched", Some("Tried to search")), target, None, badge);
    }
    if LIST_TOOL_NAMES.contains(&lower) {
        let dir = string_arg(&args, &["path", "directory", "target_directory"]);
        return make(
            phase("Listing", "Listed", Some("Tried to list")),
            Some(short_path(dir.as_deref()).unwrap_or_else(|| ".".into())),
            dir,
            "List",
        );
    }
    if EDIT_TOOL_NAMES.contains(&lower) || has_structured_diff_data(tool) {
        let files = extract_tool_edit_files(tool);
        let first = files.first();
        let path = first
            .map(|f| f.path.clone())
            .or_else(|| string_arg(&args, &["file_path", "filePath", "path", "notebook_path"]));
        let added = first.is_some_and(|f| f.change_kind == EditKind::Added);
        let write_like = lower == "write" || lower == "write_file" || added;
        let verb = if write_like {
            phase("Writing", if added { "Added" } else { "Wrote" }, Some("Tried to write"))
        } else {
            phase("Editing", "Edited", Some("Tried to edit"))
        };
        let target =
            if files.len() > 1 { Some(format!("{} files", files.len())) } else { basename_of(path.as_deref()).or(display) };
        let badge = if lower == "skill_manage" {
            "Skill"
        } else if write_like {
            "Write"
        } else {
            "Edit"
        };
        return make(verb, target, path, badge);
    }
    if lower == "execute_code" {
        let code = string_arg(&args, &["code", "script"]);
        let target = code.as_deref().map(first_line).or(display);
        return make(phase("Running Python", "Ran Python", None), target, code, "Python");
    }
    if COMMAND_TOOL_NAMES.contains(&lower) {
        let unwrapped = extract_tool_command_info(tool).map(|i| unwrap_login_shell_command(&i.command));
        if is_browser_shell_command(unwrapped.as_deref()) {
            let target = unwrapped.as_deref().map(first_line).unwrap_or_else(|| raw_name.clone());
            return make(phase("Using browser", "Used browser", None), Some(target), unwrapped, "Browser");
        }
        let target = match &unwrapped {
            Some(u) if !u.is_empty() => first_line(u),
            _ => display.unwrap_or_else(|| raw_name.clone()),
        };
        let badge = if lower == "powershell" { "PowerShell" } else { "Bash" };
        return make(phase("Running", "Ran", None), Some(target), unwrapped, badge);
    }
    if SUBAGENT_TOOL_NAMES.contains(&lower) {
        let desc = string_arg(&args, &["description", "goal", "task", "prompt", "role"]);
        let target = match desc {
            Some(d) => utf16_prefix(&first_line(&d), 72).to_string(),
            None => display.unwrap_or(raw_name),
        };
        return make("Subagent".into(), Some(target), None, "Subagent");
    }
    if lower.starts_with("browser_") {
        let url_or_selector = string_arg(&args, &["url", "selector", "question"]);
        let target = match &url_or_selector {
            Some(u) => strip_protocol(u),
            None => raw_name.strip_prefix("browser_").unwrap_or(&raw_name).to_string(),
        };
        return make(
            phase("Using the browser", "Used the browser", Some("Tried browser action")),
            Some(target),
            url_or_selector,
            "Browser",
        );
    }
    if WEB_TOOL_NAMES.contains(&lower) {
        if matches!(lower, "webfetch" | "web_fetch" | "web_extract") {
            let url = extract_url_from_args(&args);
            let target = url.as_deref().map(strip_protocol).unwrap_or_else(|| display.unwrap_or(raw_name));
            return make(phase("Fetching", "Fetched", Some("Tried to fetch")), Some(target), url, "Fetch");
        }
        let query = string_arg(&args, &["query", "q", "search_query"]).or(display);
        return make(phase("Searching the web", "Searched the web", Some("Tried to search the web")), query, None, "Web");
    }
    if lower == "memory" {
        let action = string_arg(&args, &["action"]).unwrap_or_else(|| "update".into());
        let target = string_arg(&args, &["target"]).unwrap_or_else(|| "memory".into());
        return make(
            phase("Updating memory", &format!("Memory {action}"), Some("Tried memory update")),
            Some(target),
            None,
            "Memory",
        );
    }
    let target = primary_tool_arg(&args).or(display).unwrap_or(raw_name);
    make(phase("Calling", "Called", Some("Tried")), Some(target), None, "Tool")
}

fn extract_question_summary(args: &Map<String, Value>) -> Option<String> {
    if let Some(q) = args.get("question").and_then(Value::as_str).filter(|q| !q.trim().is_empty()) {
        return Some(first_line(q));
    }
    let questions = args.get("questions")?.as_array()?;
    let Value::Object(first) = questions.first()? else { return None };
    let q = string_arg(first, &["question", "prompt", "header"])?;
    Some(if questions.len() > 1 { format!("{} (+{})", first_line(&q), questions.len() - 1) } else { first_line(&q) })
}

fn extract_url_from_args(args: &Map<String, Value>) -> Option<String> {
    if let Some(url) = string_arg(args, &["url", "href", "uri"]) {
        return Some(url);
    }
    match args.get("urls")?.as_array()?.first()? {
        Value::String(s) if !s.trim().is_empty() => Some(s.trim().to_string()),
        Value::Object(first) => string_arg(first, &["url", "href"]),
        _ => None,
    }
}

/// The title an activity row shows (`ActivityTool`'s `titleText`).
pub fn activity_row_title(item: &Item) -> String {
    let category = classify(item);
    let label = describe_activity(item);
    if category == Category::Command {
        if let Some(description) = extract_tool_command_description(item) {
            return description;
        }
    }
    if let Some(mcp) = &label.mcp {
        let target = label.target().map(|t| format!(" ({t})")).unwrap_or_default();
        return format!("{} {} / {}{target}", label.verb, mcp.server, mcp.tool);
    }
    [Some(label.verb.as_str()), label.target()].into_iter().flatten().filter(|s| !s.is_empty()).collect::<Vec<_>>().join(" ")
}

// ---- run titles ----

/// A search pattern as plain words, or None when it still reads as a regex.
fn plain_search_target(target: Option<&str>) -> Option<String> {
    let target = target.filter(|t| !t.is_empty())?;
    let mut plain = String::new();
    let mut chars = target.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\\' && chars.peek().is_some_and(|n| !n.is_ascii_alphanumeric()) {
            continue;
        }
        plain.push(c);
    }
    (!plain.contains(['\\', '|', '^', '$', '*', '+', '?', '[', ']', '{', '}'])).then_some(plain)
}

fn describe_run_item(item: &Item, category: Category, live: bool) -> Option<String> {
    let (copy_live, copy_settled, _, _) = category.named_copy()?;
    let label = describe_activity(item);
    let target =
        if category == Category::Search { plain_search_target(label.target()) } else { label.target().map(str::to_string) };
    let target = target.filter(|t| !t.is_empty())?;
    let verb = if is_active(item) != live {
        if live { copy_live.to_string() } else { copy_settled.to_string() }
    } else if matches!(category, Category::Search | Category::WebSearch) {
        format!("{} for", label.verb)
    } else {
        label.verb
    };
    Some(clip_title(&format!("{verb} {target}")))
}

fn describe_single_category_run(items: &[&Item], category: Category, live: bool) -> Option<String> {
    let (copy_live, copy_settled, one, many) = category.named_copy()?;
    let (first_target, rest): (Option<String>, isize) = if category == Category::FileChange {
        let paths = unique_strings(items.iter().flat_map(|i| extract_edit_files(i)).map(|f| f.path));
        (basename_of(paths.first().map(String::as_str)), paths.len() as isize - 1)
    } else {
        let target = describe_activity(items[0]).target;
        let first =
            if category == Category::Search { plain_search_target(target.as_deref()) } else { target };
        (first, items.len() as isize - 1)
    };
    let first_target = first_target.filter(|t| !t.is_empty())?;
    let head = clip_title(&format!("{} {first_target}", if live { copy_live } else { copy_settled }));
    if rest <= 0 {
        return Some(head);
    }
    Some(format!("{head} and {rest} {}", if rest == 1 { one } else { many }))
}

/// `buildActivityRunSentence`.
pub fn build_run_sentence(items: &[&Item], live: bool) -> String {
    if items.is_empty() {
        return String::new();
    }
    if items.len() == 1 {
        if let Some(description) = extract_tool_command_description(items[0]) {
            return clip_title(&description);
        }
    }
    let mut by_category: Vec<(Category, Vec<&Item>)> = Vec::new();
    for item in items {
        let category = classify(item);
        match by_category.iter_mut().find(|(c, _)| *c == category) {
            Some((_, list)) => list.push(item),
            None => by_category.push((category, vec![item])),
        }
    }
    if by_category.len() == 1 && items.len() > 1 {
        if let Some(named) = describe_single_category_run(items, by_category[0].0, live) {
            return named;
        }
    }
    let clauses: Vec<String> = by_category
        .iter()
        .enumerate()
        .map(|(index, (category, list))| {
            let count = list.len();
            let rendered = (count == 1).then(|| describe_run_item(list[0], *category, live)).flatten().unwrap_or_else(|| {
                let (one, many) = category.run_copy(live);
                if count == 1 { one.to_string() } else { many.replace("{n}", &count.to_string()) }
            });
            if index == 0 { rendered } else { lower_first(&rendered) }
        })
        .collect();
    match clauses.len() {
        1 => clauses[0].clone(),
        2 => format!("{} and {}", clauses[0], clauses[1]),
        n => format!("{}, and {}", clauses[..n - 1].join(", "), clauses[n - 1]),
    }
}

/// `computeRetryLinks`: items that retry an earlier failed item of the same signature.
pub fn compute_retry_links(items: &[&Item]) -> HashSet<String> {
    let mut retried = HashSet::new();
    let mut failed_signatures = HashSet::new();
    for item in items {
        let signature = match &item.body {
            ItemBody::CommandExecution(c) => {
                let command = unwrap_login_shell_command(&c.command);
                let command = command.trim();
                (!command.is_empty()).then(|| format!("cmd:{command}"))
            }
            ItemBody::ToolCall(t) => {
                let label = describe_activity(item);
                let first = label.target.as_deref().map(|t| t.split(is_ws).next().unwrap_or("")).unwrap_or("");
                Some(format!("tool:{}:{first}", t.tool.name))
            }
            _ => None,
        };
        let Some(signature) = signature else { continue };
        if failed_signatures.remove(&signature) {
            retried.insert(item.item_id.clone());
        }
        if is_failed(item) {
            failed_signatures.insert(signature);
        }
    }
    retried
}

// ---- images ----

pub struct ImageRef {
    pub src: String,
    pub alt: String,
}

fn image_src(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    if ["http://", "https://", "data:image/", "file://"].iter().any(|p| trimmed.starts_with(p)) {
        Some(trimmed.to_string())
    } else if trimmed.starts_with('/') {
        Some(format!("file://{}", encode_uri(trimmed)))
    } else {
        None
    }
}

/// `extractViewedImagePaths`.
pub fn extract_viewed_images(items: &[&Item]) -> Vec<ImageRef> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    let mut push = |raw: &str, alt: String| {
        if let Some(src) = image_src(raw) {
            if seen.insert(src.clone()) {
                out.push(ImageRef { src, alt });
            }
        }
    };
    let viewable = |r: &str| has_raster_ext(r) || r.starts_with("http") || r.starts_with("data:image/");
    for item in items {
        if is_active(item) || is_failed(item) {
            continue;
        }
        match &item.body {
            ItemBody::ImageView(view) => {
                let content = &view.content;
                let reference = match &content.name {
                    Some(name) if name.starts_with('/') && content.media_type.starts_with("image/") => name.as_str(),
                    _ => content.artifact_ref.as_str(),
                };
                if viewable(reference) {
                    push(reference, content.name.clone().unwrap_or_else(|| "Viewed image".into()));
                }
            }
            ItemBody::ImageGeneration(generation) => {
                for output in &generation.outputs {
                    if viewable(&output.artifact_ref) {
                        let alt = output.name.clone().or(generation.prompt.clone()).unwrap_or_else(|| "Generated image".into());
                        push(&output.artifact_ref, alt);
                    }
                }
            }
            ItemBody::ToolCall(tool) => {
                if classify(item) != Category::Read {
                    continue;
                }
                let args = normalize_record_args(tool.arguments.as_ref());
                if let Some(p) = string_arg(&args, &["file_path", "filePath", "path"]) {
                    if p.starts_with('/') && has_raster_ext(&p) {
                        let alt = basename_of(Some(&p)).unwrap_or_else(|| "Viewed image".into());
                        push(&p, alt);
                    }
                }
            }
            _ => {}
        }
    }
    out
}

/// A userMessage's images (`userMessageImages`).
pub fn user_message_images(parts: &[InputPart]) -> Vec<ImageRef> {
    parts
        .iter()
        .filter_map(|part| match part {
            InputPart::Image { content } => {
                let reference = content.artifact_ref.as_str();
                let src = if reference.starts_with("http") || reference.starts_with("data:image/") || reference.starts_with("file://") {
                    Some(reference.to_string())
                } else if reference.starts_with('/') {
                    Some(format!("file://{}", encode_uri(reference)))
                } else {
                    None
                };
                src.map(|src| ImageRef { src, alt: content.name.clone().unwrap_or_else(|| "Attached image".into()) })
            }
            _ => None,
        })
        .collect()
}

/// A userMessage's text as the bubble shows it (`inputText`).
pub fn input_text(parts: &[InputPart]) -> String {
    // A skill already typed as `$name` in the text is not repeated.
    let inline_tokens: HashSet<&str> = parts
        .iter()
        .filter_map(|part| match part {
            InputPart::Text { text } => Some(text.split_whitespace()),
            _ => None,
        })
        .flatten()
        .collect();
    parts
        .iter()
        .filter_map(|part| {
            Some(match part {
                InputPart::Text { text } => text.clone(),
                InputPart::Image { content } => content.name.clone().unwrap_or_else(|| "[image]".into()),
                InputPart::Audio { content } => content.name.clone().unwrap_or_else(|| "[audio]".into()),
                InputPart::File { content } => content.name.clone().unwrap_or_else(|| "[file]".into()),
                InputPart::Skill { name } => {
                    let token = format!("${name}");
                    if inline_tokens.contains(token.as_str()) {
                        return None;
                    }
                    token
                }
                InputPart::Mention { label } => format!("@{label}"),
                InputPart::Context { label } => label.clone().unwrap_or_else(|| "[context]".into()),
                InputPart::Unknown => "[unknown]".into(),
            })
        })
        .collect::<Vec<_>>()
        .join("\n")
}

// ---- reasoning, segments, folding ----

/// The latest closed bold header (`**Inspecting repository**`) of a reasoning summary.
pub fn extract_reasoning_header(summary: &[String]) -> Option<String> {
    for part in summary.iter().rev() {
        let head = part.trim().split('\n').next().unwrap_or("").trim();
        if !head.starts_with("**") {
            continue;
        }
        // `^\*\*(.+?)\*\*$`: `.` stops at line terminators.
        let matched = head.chars().count() >= 5
            && head.ends_with("**")
            && !head.contains(['\r', '\u{2028}', '\u{2029}']);
        return if matched {
            let inner = head[2..head.len() - 2].trim();
            (!inner.is_empty()).then(|| inner.to_string())
        } else {
            None
        };
    }
    None
}

pub enum Segment<'a> {
    Activity { items: Vec<&'a Item>, intent: Option<String> },
    Item(&'a Item),
}

/// `groupTurnSegments`.
pub fn group_turn_segments<'a>(items: &[&'a Item]) -> Vec<Segment<'a>> {
    let mut segments: Vec<Segment<'a>> = Vec::new();
    let mut pending_header: Option<String> = None;
    let mut current_has_header = false;
    let mut latest_active_form: Option<String> = None;
    for &item in items {
        if item.kind == "hookPrompt" {
            continue;
        }
        if is_activity(item) {
            if let ItemBody::ToolCall(tool) = &item.body {
                if let Some(list) = extract_task_list(tool) {
                    latest_active_form = list
                        .tasks
                        .iter()
                        .find(|t| t.status == TaskStatus::InProgress)
                        .and_then(|t| t.active_form.clone());
                }
            }
            let continues = matches!(segments.last(), Some(Segment::Activity { .. })) && pending_header.is_none();
            if !continues {
                current_has_header = pending_header.is_some();
                segments.push(Segment::Activity { items: Vec::new(), intent: pending_header.take() });
            }
            let Some(Segment::Activity { items, intent }) = segments.last_mut() else { unreachable!() };
            items.push(item);
            if !current_has_header {
                *intent = latest_active_form.clone();
            }
        } else if let ItemBody::Reasoning(reasoning) = &item.body {
            if let Some(header) = extract_reasoning_header(&reasoning.summary) {
                pending_header = Some(header);
            }
            if is_active(item) {
                segments.push(Segment::Item(item));
            }
        } else if item.kind == "reasoning" {
            if is_active(item) {
                segments.push(Segment::Item(item));
            }
        } else if item.kind != "agentMessage" || !item.agent_text().unwrap_or("").trim().is_empty() {
            segments.push(Segment::Item(item));
        }
    }
    segments
}

pub fn is_running_status(status: &str) -> bool {
    matches!(status, "accepted" | "queued" | "inProgress")
}

pub fn is_interrupted_turn_status(status: &str) -> bool {
    matches!(status, "interrupted" | "cancelled")
}

pub struct FoldLayout<'a> {
    /// The opening prompt, above the work.
    pub user: Vec<Segment<'a>>,
    /// Every other segment, in order.
    pub chronological: Vec<Segment<'a>>,
    /// Per `chronological` segment: hidden behind "Worked for ..." until expanded.
    pub folded: Vec<bool>,
    pub can_fold: bool,
}

/// `buildTurnFoldLayout`.
pub fn build_turn_fold_layout<'a>(items: &[&'a Item], status: &str, has_turn_error: bool) -> FoldLayout<'a> {
    let mut user = Vec::new();
    let mut chronological = Vec::new();
    for segment in group_turn_segments(items) {
        let is_user = matches!(&segment, Segment::Item(i) if i.kind == "userMessage");
        if user.is_empty() && is_user { user.push(segment) } else { chronological.push(segment) }
    }
    if is_running_status(status) {
        let folded = vec![false; chronological.len()];
        return FoldLayout { user, chronological, folded, can_fold: false };
    }
    let mut answers = HashSet::new();
    let mut answer_index: Option<usize> = None;
    let mut last_prose: Option<usize> = None;
    for (i, segment) in chronological.iter().enumerate() {
        let Segment::Item(item) = segment else { continue };
        if item.kind == "userMessage" {
            if let Some(p) = last_prose.take() {
                answers.insert(p);
            }
        } else if item.kind == "agentMessage" && !item.agent_text().unwrap_or("").trim().is_empty() {
            last_prose = Some(i);
            answer_index = Some(i);
        }
    }
    if let Some(p) = last_prose {
        answers.insert(p);
    }
    let keep_failed_visible = status == "failed" && answer_index.is_none() && !has_turn_error;
    let folded: Vec<bool> = chronological
        .iter()
        .enumerate()
        .map(|(i, segment)| {
            let visible = answers.contains(&i)
                || match segment {
                    Segment::Item(item) => item.kind == "userMessage" || item.kind == "plan",
                    Segment::Activity { items, .. } => {
                        items.iter().any(|a| a.kind == "collaboration")
                            || (keep_failed_visible && items.iter().any(|a| is_failed(a)))
                    }
                };
            !visible
        })
        .collect();
    let can_fold = folded.iter().any(|f| *f);
    FoldLayout { user, chronological, folded, can_fold }
}

/// A stopped turn with no items and no error has nothing to show (`isEmptyStoppedTurn`).
pub fn is_empty_stopped_turn(turn: &Turn) -> bool {
    is_interrupted_turn_status(&turn.status) && turn.items.is_empty() && turn.error.is_none()
}

fn is_codex_review_abort_notice(item: &Item) -> bool {
    item.agent_text().is_some_and(|t| t.trim().starts_with("Review was interrupted. Please re-run /review"))
}

/// The first line of a team-message batch: `──── Noop team messages · N for <you> ────`.
pub fn team_message_batch_count(text: &str) -> Option<u64> {
    let line = text.trim_start().split('\n').next().unwrap_or("");
    let rest = line.strip_prefix("──── Noop team messages · ")?;
    let digits = rest.find(|c: char| !c.is_ascii_digit()).unwrap_or(rest.len());
    if digits == 0 {
        return None;
    }
    let count = rest[..digits].parse().ok()?;
    let you = rest[digits..].strip_prefix(" for ")?.strip_suffix(" ────")?;
    (!you.is_empty()).then_some(count)
}

/// `parseTeamMessages`, the message ids only: None unless `text` is a whole, well-formed batch.
pub fn parse_team_message_ids(text: &str) -> Option<Vec<String>> {
    let batch = text.trim();
    let count = team_message_batch_count(batch)?;
    let second = batch.split('\n').nth(1)?;
    if !second.starts_with("Team: ") {
        return None;
    }
    let footer = batch.rfind("\n\nReply to one: noop-orch reply --id <message_id> --body \"...\"\n")?;
    let headers = regex::Regex::new(
        // As JavaScript reads it: ASCII `\w` and `\d`, and `^` / `.` treat `\r` as a line end.
        r"(?mR)^\[([0-9]+)\] From (.+?) · (?:to )?(.+?)(?: · mentions (.+?))? · ([0-9A-Za-z_]+) (msg-[0-9A-Za-z_-]+)(?: · [^\n]*)?\n",
    )
    .unwrap();
    let found: Vec<_> = headers.captures_iter(&batch[..footer]).collect();
    let sequential = found.iter().enumerate().all(|(ix, c)| c[1].parse::<usize>().ok() == Some(ix + 1));
    if found.is_empty() || found.len() as u64 != count || !sequential {
        return None;
    }
    Some(found.iter().map(|c| c[6].to_string()).collect())
}

/// `quietReplyIndex`: the index of a team turn's quiet final reply (`NO_REPLY`).
pub fn quiet_reply_index(items: &[Item]) -> Option<usize> {
    let last = items.iter().rposition(|i| i.kind == "agentMessage")?;
    if items[last].agent_text().map(str::trim) != Some("NO_REPLY") {
        return None;
    }
    let user_text = |item: &Item| match &item.body {
        ItemBody::UserMessage(m) => m
            .content
            .iter()
            .map(|p| match p {
                InputPart::Text { text } => text.as_str(),
                _ => "",
            })
            .collect::<String>(),
        _ => String::new(),
    };
    let inputs: Vec<&Item> = items.iter().filter(|i| i.kind == "userMessage").collect();
    (!inputs.is_empty() && inputs.iter().all(|i| team_message_batch_count(&user_text(i)).is_some())).then_some(last)
}

/// The items a turn renders: without its quiet reply, and, once settled, without
/// notices the turn outcome already explains (`visibleTurnItems`).
pub fn turn_render_items(turn: &Turn) -> Vec<&Item> {
    let quiet = quiet_reply_index(&turn.items);
    let running = is_running_status(&turn.status);
    let drop_notices = !running && (turn.error.is_some() || turn.status == "failed");
    turn.items
        .iter()
        .enumerate()
        .filter(|(i, item)| Some(*i) != quiet && !(drop_notices && is_codex_review_abort_notice(item)))
        .map(|(_, item)| item)
        .collect()
}

pub fn extract_turn_user_prompt(items: &[&Item]) -> String {
    items.iter().find(|i| i.kind == "userMessage").map(|i| i.user_text()).unwrap_or_default()
}

pub struct WorkingStatus {
    pub active: bool,
    pub label: String,
    pub live_activity_text: Option<String>,
}

/// `describeTurnWorkingStatus`.
pub fn describe_turn_working_status(turn: &Turn, items: &[&Item], now_ms: i64) -> WorkingStatus {
    if is_running_status(&turn.status) {
        let started = turn.started_at.as_deref().and_then(parse_iso_ms);
        let seconds = started.map_or(0, |s| ((now_ms - s) / 1000).max(0));
        let mut live = None;
        for item in items.iter().rev() {
            if is_activity(item) && is_active(item) {
                let desc = describe_activity(item);
                live = Some([Some(desc.verb.as_str()), desc.target()].into_iter().flatten().collect::<Vec<_>>().join(" "));
                break;
            }
            if let (ItemBody::Reasoning(reasoning), true) = (&item.body, is_active(item)) {
                live = Some(extract_reasoning_header(&reasoning.summary).unwrap_or_else(|| "Thinking".into()));
                break;
            }
        }
        return WorkingStatus {
            active: true,
            label: format!("Working for {}", format_turn_duration(seconds as f64)),
            live_activity_text: live,
        };
    }
    let raw_ms = turn.duration_ms.or_else(|| {
        let started = parse_iso_ms(turn.started_at.as_deref()?)?;
        let completed = parse_iso_ms(turn.completed_at.as_deref()?)?;
        Some((completed - started) as f64)
    });
    let seconds = match raw_ms {
        Some(ms) if ms.is_finite() && ms > 0.0 => (ms / 1000.0).round().max(1.0),
        _ => 0.0,
    };
    let duration = format_turn_duration(seconds);
    let label = if is_interrupted_turn_status(&turn.status) {
        format!("Interrupted after {duration}")
    } else if turn.status == "failed" {
        format!("Failed after {duration}")
    } else {
        format!("Worked for {duration}")
    };
    WorkingStatus { active: false, label, live_activity_text: None }
}

pub struct TurnErrorPresentation {
    pub title: String,
    pub message: String,
    pub hint: Option<String>,
    pub code: String,
}

/// `describeTurnError`: a raw provider error (often a JSON blob) as one readable card.
pub fn describe_turn_error(error: &AgentError) -> TurnErrorPresentation {
    let payload = error.message.find('{').and_then(|start| match serde_json::from_str::<Value>(&error.message[start..]) {
        Ok(Value::Object(record)) => {
            let inner = match record.get("error") {
                Some(Value::Object(inner)) => inner.clone(),
                _ => record,
            };
            Some((
                inner.get("message").and_then(Value::as_str).map(str::to_string),
                inner.get("code").and_then(Value::as_str).map(str::to_string),
            ))
        }
        _ => None,
    });
    let (payload_message, provider_code) = payload.unwrap_or((None, None));
    let message = payload_message
        .map(|m| m.trim().to_string())
        .filter(|m| !m.is_empty())
        .unwrap_or_else(|| error.message.clone());
    if provider_code.as_deref() == Some("model_not_found") {
        return TurnErrorPresentation {
            title: "Model not available for this account".into(),
            message,
            hint: Some(
                "Choose a different model in the composer, or change `model` in your Codex config.toml, then retry.".into(),
            ),
            code: "model_not_found".into(),
        };
    }
    TurnErrorPresentation {
        title: "Turn failed".into(),
        message,
        hint: None,
        code: provider_code.unwrap_or_else(|| error.code.clone()),
    }
}

// ---- structure dump (parity check against the TS functions) ----

fn segment_json(segment: &Segment, opening_user: Option<&str>) -> Value {
    match segment {
        Segment::Item(item) => {
            let mut value = json!({ "kind": "item", "type": item.kind, "itemId": item.item_id });
            if item.kind == "userMessage" {
                value["steer"] = json!(Some(item.item_id.as_str()) != opening_user);
            }
            if let ItemBody::Reasoning(reasoning) = &item.body {
                value["thinking"] = json!(extract_reasoning_header(&reasoning.summary));
            }
            value
        }
        Segment::Activity { items, intent } => {
            let live = items.iter().any(|i| is_active(i));
            json!({
                "kind": "activity",
                "title": intent.clone().unwrap_or_else(|| build_run_sentence(items, live)),
                "intent": intent,
                "items": items.iter().map(|i| json!({
                    "itemId": i.item_id,
                    "category": classify(i).as_str(),
                    "title": activity_row_title(i),
                    "badge": describe_activity(i).badge,
                })).collect::<Vec<_>>(),
            })
        }
    }
}

/// What a turn shows, as JSON: segments, titles, and which segments fold.
pub fn turn_structure(turn: &Turn, now_ms: i64) -> Value {
    let hidden = is_empty_stopped_turn(turn);
    let running = is_running_status(&turn.status);
    let turn_error = if !running && !is_interrupted_turn_status(&turn.status) { turn.error.as_ref() } else { None };
    let items = turn_render_items(turn);
    let layout = build_turn_fold_layout(&items, &turn.status, turn_error.is_some());
    let opening = layout.user.first().and_then(|s| match s {
        Segment::Item(i) => Some(i.item_id.as_str()),
        _ => None,
    });
    json!({
        "turnId": turn.turn_id,
        "status": turn.status,
        "hidden": hidden,
        "label": describe_turn_working_status(turn, &items, now_ms).label,
        "canFold": layout.can_fold,
        "user": layout.user.iter().map(|s| segment_json(s, opening)).collect::<Vec<_>>(),
        "segments": layout.chronological.iter().zip(&layout.folded).map(|(s, folded)| {
            let mut value = segment_json(s, opening);
            value["folded"] = json!(folded);
            value
        }).collect::<Vec<_>>(),
        "error": turn_error.map(|e| {
            let p = describe_turn_error(e);
            json!({ "title": p.title, "message": p.message, "code": p.code, "hint": p.hint })
        }),
    })
}

#[cfg(test)]
mod tests;
