//! Settings' "Connectors" (`mcp-servers/mcp-servers-model.ts`, `parts.tsx`, `useMcpSignIn.ts`): what
//! Electron main answers through the desktop bridge (`desktop:mcp-servers:<name>`, the preload's
//! `invokeMcp`) and the TS display rules. Header values and secret env values typed in the forms go
//! only into the call's arguments; saved ones come back as `{ key, configured }` and are never shown.

use std::collections::BTreeMap;

use serde::Deserialize;
use serde_json::{Map, Value, json};

/// `HostMcpTransport` as the view reads it.
#[derive(Clone, Debug, Deserialize, PartialEq)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum Transport {
    #[serde(rename = "stdio", rename_all = "camelCase")]
    Stdio {
        command: String,
        #[serde(default)]
        args: Vec<String>,
        #[serde(default)]
        env: BTreeMap<String, String>,
    },
    #[serde(rename = "http", rename_all = "camelCase")]
    Http { url: String },
}

impl Default for Transport {
    fn default() -> Self {
        Transport::Http { url: String::new() }
    }
}

/// `HostMcpWorkspaces`.
#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
#[serde(default)]
pub struct Workspaces {
    pub later: bool,
    pub on: Vec<String>,
    pub off: Vec<String>,
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
#[serde(default)]
pub struct SecretKey {
    pub key: String,
    pub configured: bool,
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
#[serde(default)]
pub struct Secrets {
    pub headers: Vec<SecretKey>,
    pub env: Vec<SecretKey>,
}

/// `HostMcpServerView`.
#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct Server {
    pub id: String,
    pub name: String,
    pub transport: Transport,
    /// "none" | "headers" | "oauth".
    pub auth: String,
    pub agents_off: Vec<String>,
    pub workspaces: Workspaces,
    pub shared_process: bool,
    pub updated_at: String,
    pub secrets: Secrets,
    pub signed_in: bool,
}

/// `{ servers, credentialsUnavailable }` of `list`.
#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct ServerList {
    pub servers: Vec<Server>,
    pub credentials_unavailable: bool,
}

/// `HostMcpServerProblem`.
#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct Problem {
    pub server_id: String,
    /// "ok" | "command_not_found" | "needs_sign_in" | "unreachable".
    pub status: String,
    pub detail: Option<String>,
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct Source {
    pub config_path: String,
}

/// `DiscoveredMcpServerRow`.
#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct DiscoveredRow {
    pub key: String,
    pub name: String,
    pub transport_summary: String,
    pub harnesses: Vec<String>,
    pub sources: Vec<Source>,
    pub movable: bool,
    pub blockers: Vec<String>,
    pub in_noop: bool,
}

/// `McpWorkspace`.
#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct McpWorkspace {
    pub project_id: Option<String>,
    pub root: String,
    pub display_name: String,
}

/// `McpAgent`.
#[derive(Clone, Debug, PartialEq)]
pub struct McpAgent {
    pub id: String,
    pub name: String,
}

/// `McpPasteCandidate`.
#[derive(Clone, Debug, Deserialize, PartialEq)]
pub struct PasteCandidate {
    pub name: String,
    pub transport: CandidateTransport,
}

#[derive(Clone, Debug, Deserialize, PartialEq)]
#[serde(tag = "type")]
pub enum CandidateTransport {
    #[serde(rename = "stdio")]
    Stdio {
        command: String,
        #[serde(default)]
        args: Vec<String>,
        #[serde(default)]
        env: BTreeMap<String, String>,
    },
    #[serde(rename = "http")]
    Http {
        url: String,
        #[serde(default)]
        headers: BTreeMap<String, String>,
    },
}

/// A HostMcpError as the preload rethrows it: `<code>: <message>`, or main's plain message.
#[derive(Clone, Debug, PartialEq)]
pub struct McpError {
    pub code: Option<String>,
    pub message: String,
}

impl std::fmt::Display for McpError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match &self.code {
            Some(code) => write!(f, "{code}: {}", self.message),
            None => f.write_str(&self.message),
        }
    }
}

/// `invokeMcp`: unwraps `{ ok: true, value }`; `{ ok: false, code, message }` becomes the error.
pub fn unwrap_ipc_result(result: Value) -> Result<Value, McpError> {
    if result["ok"] == Value::Bool(true) {
        return Ok(result.get("value").cloned().unwrap_or(Value::Null));
    }
    Err(McpError { code: result["code"].as_str().map(str::to_string), message: result["message"].as_str().unwrap_or_default().to_string() })
}

/// `hostMcpErrorCode` of a transport error message (`mcp_…:` prefix), for errors that did not come back as a value.
pub fn error_from_message(message: &str) -> McpError {
    let code = regex::Regex::new(r"\b(mcp_[a-z_]+):").ok().and_then(|re| re.captures(message).map(|c| c[1].to_string()));
    McpError { code, message: message.to_string() }
}

/// `labelMcpWorkspaces`: a bot's folder is "<bot name>'s workspace"; shared names get a short parent path.
pub fn label_workspaces(projects: &[McpWorkspace], bots: &[(String, String)]) -> Vec<McpWorkspace> {
    let re = regex::Regex::new(r"[/\\]bots[/\\]([^/\\]+)[/\\]workspace[/\\]?$").unwrap();
    let named: Vec<McpWorkspace> = projects
        .iter()
        .map(|p| {
            let bot = re.captures(&p.root).and_then(|c| bots.iter().find(|(id, _)| *id == c[1]));
            match bot {
                Some((_, name)) => McpWorkspace { display_name: format!("{name}'s workspace"), ..p.clone() },
                None => p.clone(),
            }
        })
        .collect();
    named
        .iter()
        .map(|p| {
            if named.iter().filter(|q| q.display_name == p.display_name).count() > 1 {
                McpWorkspace { display_name: format!("{} ({})", p.display_name, short_parent_path(&p.root)), ..p.clone() }
            } else {
                p.clone()
            }
        })
        .collect()
}

/// `/Users/me/code/app` -> `~/code`; deeper parents keep only their last folder: `~/…/parent`.
fn short_parent_path(root: &str) -> String {
    let trimmed = root.trim_end_matches(['/', '\\']);
    let mut parts: Vec<&str> = trimmed.split(['/', '\\']).collect();
    parts.pop();
    let parent = home_tilde(&parts.join("/"));
    let segments: Vec<&str> = parent.split('/').collect();
    if segments.len() > 3 { format!("{}/…/{}", segments[0], segments[segments.len() - 1]) } else { parent }
}

/// `.replace(/^\/(?:Users|home)\/[^/]+/, '~')`.
pub fn home_tilde(path: &str) -> String {
    regex::Regex::new(r"^/(?:Users|home)/[^/]+").unwrap().replace(path, "~").into_owned()
}

/// `BLOCKER_TEXT`.
pub fn blocker_text(blocker: &str) -> &'static str {
    match blocker {
        "sse" => "Uses SSE, which Noop doesn't run",
        "agent_fills_values" => "Uses values only that agent fills in",
        "own_oauth_client" => "Has its own OAuth client",
        "tool_filters" => "Has its own tool filters",
        "working_folder" => "Runs in its own folder",
        "name_unsupported" => "Its name has characters agents don't accept",
        _ => "",
    }
}

/// `pasteRefusalText`.
pub fn paste_refusal_text(code: &str) -> Option<&'static str> {
    match code {
        "mcp_paste_empty" => None,
        "mcp_paste_invalid_json" => Some("That JSON isn't valid."),
        "mcp_paste_env_reference" => Some("This uses a value only the agent fills in. Enter the actual value instead."),
        "mcp_paste_own_oauth_client" => Some("This connector has its own OAuth client, which Noop can't use."),
        "mcp_paste_transport_unsupported" => Some("Noop doesn't run SSE servers."),
        _ => Some("Noop couldn't read that."),
    }
}

/// `saveErrorText`.
pub fn save_error_text(code: Option<&str>) -> Option<&'static str> {
    match code? {
        "mcp_server_name_taken" => Some("Another connector already has this name."),
        "mcp_server_name_invalid" => Some("Use letters, numbers, - and _ only (up to 64)."),
        "mcp_secure_storage_unavailable" => Some("Noop can't save secrets on this computer."),
        _ => None,
    }
}

/// `codeText`.
pub fn code_text(code: Option<&str>) -> Option<&'static str> {
    match code? {
        "mcp_server_gone" => Some("This connector no longer exists. It may have been removed."),
        "mcp_server_invalid" => Some("This connector's settings are not valid. Check the command or URL."),
        "mcp_secret_missing" => Some("A saved secret for this connector is missing. Enter it again and save."),
        "mcp_discovery_stale" => Some("The agent's own settings changed since Noop read it. Refresh and try again."),
        "mcp_not_movable" => Some("This connector can't be moved into Noop."),
        "mcp_move_file_changed" => Some("The agent's config file changed while Noop was editing it. Try again."),
        "mcp_move_unsupported_file" | "mcp_move_splice_mismatch" => Some("Noop couldn't safely edit the agent's config file. Move this connector by hand."),
        "mcp_sign_in_not_url" => Some("Only connectors with a URL support sign-in."),
        "mcp_shared_process_http" => Some("Only connectors that run a command can share one process."),
        other => save_error_text(Some(other)),
    }
}

/// `signInCauseText`.
pub fn sign_in_cause_text(cause: Option<&str>) -> String {
    let re = regex::Regex::new(r"\bfetch failed\.?").unwrap();
    re.replace(cause.unwrap_or_default(), "Could not reach the server.").trim().to_string()
}

/// `errorText(error, fallback)`: the known message for its code, else main's message. Never shows a code.
pub fn error_text(error: &McpError, fallback: &str) -> String {
    let code = error.code.as_deref();
    let message = regex::Regex::new(r"^mcp_[a-z_]+: ").unwrap().replace(&error.message, "").into_owned();
    let carried = if code.is_some_and(|c| c == message) { String::new() } else { message };
    if code == Some("mcp_server_invalid") {
        return if carried.is_empty() { code_text(code).unwrap().to_string() } else { carried };
    }
    if code == Some("mcp_sign_in_failed") {
        let cause = sign_in_cause_text(Some(&carried));
        return if cause.is_empty() { fallback.to_string() } else { cause };
    }
    match code_text(code) {
        Some(text) => text.to_string(),
        None if !carried.is_empty() => carried,
        None => fallback.to_string(),
    }
}

/// `agentName`: the installed agent, the catalog, "Claude Desktop", else the id.
pub fn agent_name(id: &str, agents: &[McpAgent], catalog: &[(String, String)]) -> String {
    agents
        .iter()
        .find(|a| a.id == id)
        .map(|a| a.name.clone())
        .or_else(|| catalog.iter().find(|(cid, _)| cid == id).map(|(_, n)| n.clone()))
        .or_else(|| (id == "claude-desktop").then(|| "Claude Desktop".to_string()))
        .unwrap_or_else(|| id.to_string())
}

/// "A", "A and B", "A, B and C".
pub fn join_names(names: &[String]) -> String {
    match names.len() {
        0 => String::new(),
        1 => names[0].clone(),
        n => format!("{} and {}", names[..n - 1].join(", "), names[n - 1]),
    }
}

fn quote_arg(arg: &str) -> String {
    if arg.is_empty() {
        return "\"\"".into();
    }
    if !arg.chars().any(|c| c.is_whitespace() || matches!(c, '"' | '\'' | '\\')) {
        return arg.into();
    }
    let mut out = String::from("\"");
    for c in arg.chars() {
        if matches!(c, '"' | '\\') {
            out.push('\\');
        }
        out.push(c);
    }
    out.push('"');
    out
}

pub fn join_args(args: &[String]) -> String {
    args.iter().map(|a| quote_arg(a)).collect::<Vec<_>>().join(" ")
}

/// `splitArgs`: splits on spaces, keeping quoted parts together.
pub fn split_args(line: &str) -> Vec<String> {
    let chars: Vec<char> = line.chars().collect();
    let (mut args, mut current, mut quote, mut started) = (Vec::new(), String::new(), None::<char>, false);
    let mut i = 0;
    while i < chars.len() {
        let c = chars[i];
        if let Some(q) = quote {
            if c == q {
                quote = None;
            } else if c == '\\' && q == '"' && i + 1 < chars.len() {
                i += 1;
                current.push(chars[i]);
            } else {
                current.push(c);
            }
        } else if c == '"' || c == '\'' {
            quote = Some(c);
            started = true;
        } else if c.is_whitespace() {
            if started {
                args.push(std::mem::take(&mut current));
            }
            current.clear();
            started = false;
        } else {
            current.push(c);
            started = true;
        }
        i += 1;
    }
    if started {
        args.push(current);
    }
    args
}

/// `serverAddress`.
pub fn server_address(server: &Server) -> String {
    match &server.transport {
        Transport::Http { url } => url.clone(),
        Transport::Stdio { command, args, .. } => std::iter::once(command.clone()).chain(args.iter().map(|a| quote_arg(a))).collect::<Vec<_>>().join(" "),
    }
}

/// `hostMcpWorkspaceKey`.
pub fn workspace_key(workspace: &McpWorkspace) -> String {
    workspace.project_id.clone().unwrap_or_else(|| format!("folder:{}", workspace.root))
}

/// `isHostMcpServerOnForWorkspace`.
pub fn is_on_for_workspace(server: &Server, key: &str) -> bool {
    if server.workspaces.on.iter().any(|k| k == key) {
        return true;
    }
    if server.workspaces.off.iter().any(|k| k == key) {
        return false;
    }
    server.workspaces.later
}

/// `audienceSummary`: "All agents · All workspaces", "All but Codex · 2 workspaces".
pub fn audience_summary(server: &Server, agents: &[McpAgent], workspaces: &[McpWorkspace]) -> String {
    let on: Vec<&McpAgent> = agents.iter().filter(|a| !server.agents_off.contains(&a.id)).collect();
    let off: Vec<&McpAgent> = agents.iter().filter(|a| server.agents_off.contains(&a.id)).collect();
    let agent_part = if off.is_empty() {
        "All agents".to_string()
    } else if on.is_empty() {
        "No agents".to_string()
    } else if off.len() == 1 {
        format!("All but {}", off[0].name)
    } else if on.len() == 1 {
        format!("{} only", on[0].name)
    } else {
        format!("{} agents", on.len())
    };
    let on_count = workspaces.iter().filter(|w| is_on_for_workspace(server, &workspace_key(w))).count();
    let workspace_part = if server.workspaces.later && on_count == workspaces.len() {
        "All workspaces".to_string()
    } else if !server.workspaces.later && on_count == 0 {
        "No workspaces".to_string()
    } else {
        format!("{on_count} workspace{}", if on_count == 1 { "" } else { "s" })
    };
    format!("{agent_part} · {workspace_part}")
}

/// One checklist change (`nextWorkspaces`).
pub enum WorkspaceChange {
    Key { key: String, on: bool },
    Later(bool),
}

fn push_unique(list: &mut Vec<String>, key: String) {
    if !list.contains(&key) {
        list.push(key);
    }
}

/// `nextWorkspaces`: changing "later" pins every listed workspace first, so none of them flips.
pub fn next_workspaces(server: &Server, workspaces: &[McpWorkspace], change: WorkspaceChange) -> Workspaces {
    match change {
        WorkspaceChange::Later(later) => {
            let keys: Vec<String> = workspaces.iter().map(workspace_key).collect();
            let mut on = server.workspaces.on.clone();
            let mut off = server.workspaces.off.clone();
            for key in &keys {
                if is_on_for_workspace(server, key) {
                    push_unique(&mut on, key.clone());
                }
            }
            for key in &keys {
                if !is_on_for_workspace(server, key) {
                    push_unique(&mut off, key.clone());
                }
            }
            Workspaces { later, on, off }
        }
        WorkspaceChange::Key { key, on: turn_on } => {
            let mut on: Vec<String> = server.workspaces.on.iter().filter(|k| **k != key).cloned().collect();
            let mut off: Vec<String> = server.workspaces.off.iter().filter(|k| **k != key).cloned().collect();
            if turn_on { on.push(key) } else { off.push(key) }
            Workspaces { later: server.workspaces.later, on, off }
        }
    }
}

pub fn workspaces_json(w: &Workspaces) -> Value {
    json!({ "later": w.later, "on": w.on, "off": w.off })
}

/// `ServerStatus`.
#[derive(Clone, Debug, PartialEq)]
pub enum ServerStatus {
    Checking,
    None,
    SignedIn,
    NeedsSignIn,
    CommandNotFound,
    Unreachable(Option<String>),
}

/// `serverStatus`.
pub fn server_status(server: &Server, problem: Option<&Problem>) -> ServerStatus {
    let Some(problem) = problem else { return ServerStatus::Checking };
    match problem.status.as_str() {
        "command_not_found" => ServerStatus::CommandNotFound,
        "needs_sign_in" => ServerStatus::NeedsSignIn,
        "unreachable" => ServerStatus::Unreachable(problem.detail.clone()),
        _ if server.auth == "oauth" && server.signed_in => ServerStatus::SignedIn,
        _ => ServerStatus::None,
    }
}

/// `STATUS_TEXT`.
pub fn status_text(status: &ServerStatus) -> Option<&'static str> {
    match status {
        ServerStatus::Checking => Some("Checking…"),
        ServerStatus::None => None,
        ServerStatus::SignedIn => Some("Signed in"),
        ServerStatus::NeedsSignIn => Some("Needs sign-in"),
        ServerStatus::CommandNotFound => Some("Command not found"),
        ServerStatus::Unreachable(_) => Some("Can't reach"),
    }
}

/// `usesSignIn`: a URL server whose access Noop handles by signing in, rather than with saved headers.
pub fn uses_sign_in(server: &Server, problem: Option<&Problem>) -> bool {
    matches!(server.transport, Transport::Http { .. })
        && server.auth != "headers"
        && (server.auth == "oauth" || server.signed_in || problem.is_some_and(|p| p.status == "needs_sign_in"))
}

/// `normalizeHeaderValue`: a bare `Authorization` token gets `Bearer `.
pub fn normalize_header_value(key: &str, value: &str) -> String {
    let trimmed = value.trim();
    if key.trim().to_lowercase() != "authorization" || trimmed.is_empty() || trimmed.chars().any(char::is_whitespace) {
        return trimmed.to_string();
    }
    format!("Bearer {trimmed}")
}

/// `KvRow`: one env variable or header being edited (the inputs hold `key` and `value`).
#[derive(Clone, Debug, Default, PartialEq)]
pub struct KvRow {
    pub key: String,
    pub value: String,
    pub secret: bool,
    /// A secret value is saved.
    pub configured: bool,
    /// It is still shown as "Saved".
    pub saved: bool,
}

/// `rowValue`: a saved value not replaced (or replaced with nothing) is `null`: keep the saved one.
fn row_value(row: &KvRow) -> Option<String> {
    if row.saved || (row.configured && row.value.is_empty()) { None } else { Some(row.value.clone()) }
}

/// `envFromRows`.
pub fn env_from_rows(rows: &[KvRow]) -> (Map<String, Value>, Vec<String>) {
    let (mut env, mut secret_keys) = (Map::new(), Vec::new());
    for row in rows.iter().filter(|r| !r.key.trim().is_empty()) {
        let key = row.key.trim().to_string();
        env.insert(key.clone(), row_value(row).map_or(Value::Null, Value::String));
        if row.secret {
            secret_keys.push(key);
        }
    }
    (env, secret_keys)
}

/// `headersFromRows`: blank headers are dropped; `Authorization` gets `Bearer `.
pub fn headers_from_rows(rows: &[KvRow]) -> Map<String, Value> {
    let mut headers = Map::new();
    for row in rows.iter().filter(|r| !r.key.trim().is_empty()) {
        let value = row_value(row);
        if value.as_deref().is_some_and(|v| v.trim().is_empty()) {
            continue;
        }
        headers.insert(row.key.trim().to_string(), value.map_or(Value::Null, |v| Value::String(normalize_header_value(&row.key, &v))));
    }
    headers
}

/// `envRows` (`McpServerPage`): plain values, then the saved secrets.
pub fn env_rows(server: &Server) -> Vec<KvRow> {
    let Transport::Stdio { env, .. } = &server.transport else { return Vec::new() };
    env.iter()
        .map(|(key, value)| KvRow { key: key.clone(), value: value.clone(), ..Default::default() })
        .chain(server.secrets.env.iter().map(|s| KvRow { key: s.key.clone(), secret: true, configured: s.configured, saved: s.configured, ..Default::default() }))
        .collect()
}

/// `headerRows`.
pub fn header_rows(server: &Server) -> Vec<KvRow> {
    server.secrets.headers.iter().map(|s| KvRow { key: s.key.clone(), secret: true, configured: s.configured, saved: s.configured, ..Default::default() }).collect()
}

/// The stdio `transport` patch of a save.
pub fn stdio_transport(command: &str, args: &str, rows: &[KvRow]) -> Value {
    let (env, secret_env_keys) = env_from_rows(rows);
    json!({ "type": "stdio", "command": command.trim(), "args": split_args(args), "env": env, "secretEnvKeys": secret_env_keys })
}

pub fn http_transport(url: &str, rows: &[KvRow]) -> Value {
    json!({ "type": "http", "url": url.trim(), "headers": headers_from_rows(rows) })
}

/// `Draft` of the add dialog.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Draft {
    pub name: String,
    pub http: bool,
    pub url: String,
    pub command: String,
    pub args: String,
    pub rows: Vec<KvRow>,
}

fn http_draft(name: &str, url: &str, header_keys: &[&str]) -> Draft {
    Draft {
        name: name.into(),
        http: true,
        url: url.into(),
        rows: header_keys.iter().map(|k| KvRow { key: (*k).into(), secret: true, ..Default::default() }).collect(),
        ..Default::default()
    }
}

/// `CATALOG` of the add dialog, in order.
pub const CATALOG: [&str; 7] = ["Linear", "Notion", "Sentry", "Atlassian", "Context7", "GitHub", "Playwright"];

pub fn catalog_draft(label: &str) -> Draft {
    match label {
        "Linear" => http_draft("linear", "https://mcp.linear.app/mcp", &[]),
        "Notion" => http_draft("notion", "https://mcp.notion.com/mcp", &[]),
        "Sentry" => http_draft("sentry", "https://mcp.sentry.dev/mcp", &[]),
        "Atlassian" => http_draft("atlassian", "https://mcp.atlassian.com/v1/mcp", &[]),
        "Context7" => http_draft("context7", "https://mcp.context7.com/mcp", &[]),
        "GitHub" => http_draft("github", "https://api.githubcopilot.com/mcp/", &["Authorization"]),
        _ => Draft { name: "playwright".into(), command: "npx".into(), args: "@playwright/mcp@latest".into(), ..Default::default() },
    }
}

/// `candidateDraft`.
pub fn candidate_draft(candidate: &PasteCandidate) -> Draft {
    match &candidate.transport {
        CandidateTransport::Http { url, headers } => Draft {
            rows: headers.iter().map(|(k, v)| KvRow { key: k.clone(), value: v.clone(), secret: true, ..Default::default() }).collect(),
            ..http_draft(&candidate.name, url, &[])
        },
        CandidateTransport::Stdio { command, args, env } => Draft {
            name: candidate.name.clone(),
            command: command.clone(),
            args: join_args(args),
            rows: env.iter().map(|(k, v)| KvRow { key: k.clone(), value: v.clone(), ..Default::default() }).collect(),
            ..Default::default()
        },
    }
}

/// `draftInput`.
pub fn draft_input(draft: &Draft) -> Value {
    let transport = if draft.http { http_transport(&draft.url, &draft.rows) } else { stdio_transport(&draft.command, &draft.args, &draft.rows) };
    json!({ "name": draft.name.trim(), "transport": transport })
}

/// `DraftForm`'s `ready`.
pub fn draft_ready(draft: &Draft) -> bool {
    !draft.name.trim().is_empty() && if draft.http { !draft.url.trim().is_empty() } else { !draft.command.trim().is_empty() }
}

/// `candidateAddress`.
pub fn candidate_address(candidate: &PasteCandidate) -> String {
    match &candidate.transport {
        CandidateTransport::Http { url, .. } => url.clone(),
        CandidateTransport::Stdio { command, args, .. } => {
            [command.clone(), join_args(args)].into_iter().filter(|s| !s.is_empty()).collect::<Vec<_>>().join(" ")
        }
    }
}

/// `useMcpSignIn`'s failure text for a finished attempt.
pub fn sign_in_outcome_text(result: &Value) -> Option<String> {
    if result["ok"] == Value::Bool(true) {
        return None;
    }
    Some(match result["code"].as_str() {
        Some("mcp_sign_in_timeout") => "Sign-in timed out. Try again.".into(),
        Some("mcp_sign_in_denied") => "Sign-in was declined.".into(),
        _ => {
            let cause = sign_in_cause_text(result["message"].as_str());
            if cause.is_empty() { "Sign-in failed.".into() } else { format!("Sign-in failed. {cause}") }
        }
    })
}

/// The "Reveal" items of an agent row's menu: one per config file (`Reveal in Finder` when only one).
pub fn reveal_items(row: &DiscoveredRow) -> Vec<(String, String)> {
    let mut paths: Vec<String> = Vec::new();
    for source in &row.sources {
        if !paths.contains(&source.config_path) {
            paths.push(source.config_path.clone());
        }
    }
    let single = paths.len() == 1;
    paths.into_iter().map(|p| (if single { "Reveal in Finder".into() } else { format!("Reveal {}", home_tilde(&p)) }, p)).collect()
}

/// `ServerLists`: (agent rows, movable rows, first run, empty).
pub fn list_layout(servers: &[Server], discovered: Option<&[DiscoveredRow]>) -> (Vec<DiscoveredRow>, usize, bool, bool) {
    let agent_rows: Vec<DiscoveredRow> = discovered.unwrap_or_default().iter().filter(|r| !r.in_noop).cloned().collect();
    let movable = agent_rows.iter().filter(|r| r.movable).count();
    let first_run = servers.is_empty() && movable > 0;
    let empty = servers.is_empty() && discovered.is_some() && agent_rows.is_empty();
    (agent_rows, movable, first_run, empty)
}

/// "Move to Noop" confirmations.
pub fn move_confirm_text(row: &DiscoveredRow, agents: &[McpAgent], catalog: &[(String, String)]) -> String {
    let names: Vec<String> = row.harnesses.iter().filter(|h| *h != "claude-desktop").map(|h| agent_name(h, agents, catalog)).collect();
    format!("Move {} to Noop? It will be removed from {}'s own settings, and every agent you allow will get it from Noop.", row.name, join_names(&names))
}

pub fn move_all_confirm_text(movable: &[&DiscoveredRow], agents: &[McpAgent], catalog: &[(String, String)]) -> String {
    let mut ids: Vec<&String> = Vec::new();
    for row in movable {
        for h in row.harnesses.iter().filter(|h| *h != "claude-desktop") {
            if !ids.contains(&h) {
                ids.push(h);
            }
        }
    }
    let names: Vec<String> = ids.into_iter().map(|h| agent_name(h, agents, catalog)).collect();
    let n = movable.len();
    format!(
        "Move {n} connector{} to Noop? They will be removed from {}'s own settings, and every agent you allow will get them from Noop.",
        if n == 1 { "" } else { "s" },
        join_names(&names)
    )
}

/// `moveAll`'s result: the notice, and the error when some failed.
pub fn move_all_outcome(results: &[Value]) -> (Option<String>, Option<String>) {
    let moved = results.iter().filter(|r| r["ok"] == Value::Bool(true)).count();
    let notice = (moved > 0).then(|| if moved == 1 { "Moved 1 connector to Noop".to_string() } else { format!("Moved {moved} connectors to Noop") });
    let failed: Vec<&Value> = results.iter().filter(|r| r["ok"] != Value::Bool(true)).collect();
    let error = (!failed.is_empty()).then(|| {
        let mut reasons: Vec<&str> = Vec::new();
        for r in &failed {
            if let Some(text) = code_text(r["code"].as_str())
                && !reasons.contains(&text)
            {
                reasons.push(text);
            }
        }
        let names: Vec<String> = failed.iter().map(|r| r["name"].as_str().unwrap_or_default().to_string()).collect();
        std::iter::once(format!("Could not move {}.", join_names(&names))).chain(reasons.into_iter().map(str::to_string)).collect::<Vec<_>>().join(" ")
    });
    (notice, error)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn server(v: Value) -> Server {
        serde_json::from_value(v).unwrap()
    }
    fn agents(list: &[(&str, &str)]) -> Vec<McpAgent> {
        list.iter().map(|(id, name)| McpAgent { id: (*id).into(), name: (*name).into() }).collect()
    }
    fn ws(id: Option<&str>, root: &str, name: &str) -> McpWorkspace {
        McpWorkspace { project_id: id.map(str::to_string), root: root.into(), display_name: name.into() }
    }

    // mcp-servers-model.test.ts `labelMcpWorkspaces`: bot folders and duplicate names.
    #[test]
    fn label_workspaces_matches_ts() {
        let out = label_workspaces(
            &[ws(Some("a"), "/Users/me/.noop/bots/rev/workspace", "workspace"), ws(Some("b"), "/Users/me/code/app", "app"), ws(Some("c"), "/Users/me/x/y/z/app", "app")],
            &[("rev".into(), "Reviewer".into())],
        );
        assert_eq!(out[0].display_name, "Reviewer's workspace");
        assert_eq!(out[1].display_name, "app (~/code)");
        assert_eq!(out[2].display_name, "app (~/…/z)");
    }

    // `audienceSummary` cases.
    #[test]
    fn audience_summary_matches_ts() {
        let a = agents(&[("codex", "Codex"), ("claude", "Claude Code"), ("pi", "Pi")]);
        let w = [ws(Some("p1"), "/r1", "r1"), ws(Some("p2"), "/r2", "r2")];
        let s = |off: Value, wsv: Value| server(json!({ "id": "s", "name": "n", "transport": { "type": "http", "url": "u" }, "agentsOff": off, "workspaces": wsv }));
        let all = json!({ "later": true, "on": [], "off": [] });
        assert_eq!(audience_summary(&s(json!([]), all.clone()), &a, &w), "All agents · All workspaces");
        assert_eq!(audience_summary(&s(json!(["codex"]), all.clone()), &a, &w), "All but Codex · All workspaces");
        assert_eq!(audience_summary(&s(json!(["codex", "pi"]), all.clone()), &a, &w), "Claude Code only · All workspaces");
        assert_eq!(audience_summary(&s(json!(["codex", "pi", "claude"]), json!({ "later": false, "on": [], "off": [] })), &a, &w), "No agents · No workspaces");
        assert_eq!(audience_summary(&s(json!([]), json!({ "later": true, "on": [], "off": ["p1"] })), &a, &w), "All agents · 1 workspace");
        let four = agents(&[("a", "A"), ("b", "B"), ("c", "C"), ("d", "D")]);
        assert_eq!(audience_summary(&s(json!(["a", "b"]), all), &four, &w), "2 agents · All workspaces");
    }

    // `nextWorkspaces`: a key toggles; "later" pins the listed workspaces first.
    #[test]
    fn next_workspaces_matches_ts() {
        let w = [ws(Some("p1"), "/r1", "r1"), ws(None, "/r2", "r2")];
        let s = server(json!({ "transport": { "type": "http", "url": "u" }, "workspaces": { "later": true, "on": [], "off": ["p1"] } }));
        assert_eq!(next_workspaces(&s, &w, WorkspaceChange::Later(false)), Workspaces { later: false, on: vec!["folder:/r2".into()], off: vec!["p1".into()] });
        assert_eq!(next_workspaces(&s, &w, WorkspaceChange::Key { key: "p1".into(), on: true }), Workspaces { later: true, on: vec!["p1".into()], off: vec![] });
    }

    // `serverStatus`, `STATUS_TEXT` and `usesSignIn`.
    #[test]
    fn status_and_sign_in() {
        let http = server(json!({ "transport": { "type": "http", "url": "u" }, "auth": "oauth", "signedIn": true }));
        let p = |status: &str| Problem { server_id: "s".into(), status: status.into(), detail: Some("HTTP 502".into()) };
        assert_eq!(server_status(&http, None), ServerStatus::Checking);
        assert_eq!(server_status(&http, Some(&p("ok"))), ServerStatus::SignedIn);
        assert_eq!(server_status(&http, Some(&p("unreachable"))), ServerStatus::Unreachable(Some("HTTP 502".into())));
        assert_eq!(status_text(&ServerStatus::None), None);
        assert_eq!(status_text(&ServerStatus::Unreachable(None)), Some("Can't reach"));
        assert!(uses_sign_in(&http, None));
        let headers = server(json!({ "transport": { "type": "http", "url": "u" }, "auth": "headers" }));
        assert!(!uses_sign_in(&headers, Some(&p("needs_sign_in"))));
        let none = server(json!({ "transport": { "type": "http", "url": "u" }, "auth": "none" }));
        assert!(uses_sign_in(&none, Some(&p("needs_sign_in"))));
        let stdio = server(json!({ "transport": { "type": "stdio", "command": "npx", "args": [] }, "auth": "oauth" }));
        assert!(!uses_sign_in(&stdio, None));
    }

    // `splitArgs` / `joinArgs` / `serverAddress` round trip.
    #[test]
    fn args_round_trip() {
        let args = vec!["-y".to_string(), "a b".into(), String::new(), "say \"hi\"".into()];
        let line = join_args(&args);
        assert_eq!(line, r#"-y "a b" "" "say \"hi\"""#);
        assert_eq!(split_args(&line), args);
        assert_eq!(split_args("  npx   'x y'  z "), ["npx", "x y", "z"]);
        let s = server(json!({ "transport": { "type": "stdio", "command": "npx", "args": ["@playwright/mcp@latest", "--a b"] } }));
        assert_eq!(server_address(&s), r#"npx @playwright/mcp@latest "--a b""#);
    }

    // `errorText`, `codeText`, `signInCauseText`, `pasteRefusalText`.
    #[test]
    fn error_texts_match_ts() {
        let e = |code: Option<&str>, message: &str| McpError { code: code.map(str::to_string), message: message.into() };
        assert_eq!(error_text(&e(Some("mcp_server_gone"), "mcp_server_gone"), "x"), "This connector no longer exists. It may have been removed.");
        assert_eq!(error_text(&e(Some("mcp_server_invalid"), "mcp_server_invalid"), "x"), "This connector's settings are not valid. Check the command or URL.");
        assert_eq!(error_text(&e(Some("mcp_server_invalid"), "URL must be https"), "x"), "URL must be https");
        assert_eq!(error_text(&e(Some("mcp_sign_in_failed"), "fetch failed"), "x"), "Could not reach the server.");
        assert_eq!(error_text(&e(Some("mcp_sign_in_failed"), "mcp_sign_in_failed"), "fallback"), "fallback");
        assert_eq!(error_text(&e(None, "boom"), "x"), "boom");
        assert_eq!(error_text(&e(None, ""), "fallback"), "fallback");
        assert_eq!(unwrap_ipc_result(json!({ "ok": false, "code": "mcp_server_name_taken", "message": "mcp_server_name_taken" })).unwrap_err().code.as_deref(), Some("mcp_server_name_taken"));
        assert_eq!(unwrap_ipc_result(json!({ "ok": true, "value": [1] })).unwrap(), json!([1]));
        assert_eq!(error_from_message("Error: mcp_secret_missing: x").code.as_deref(), Some("mcp_secret_missing"));
        assert_eq!(paste_refusal_text("mcp_paste_empty"), None);
        assert_eq!(paste_refusal_text("mcp_paste_missing_name"), Some("Noop couldn't read that."));
        assert_eq!(sign_in_outcome_text(&json!({ "ok": false, "code": "mcp_sign_in_failed", "message": "fetch failed." })).as_deref(), Some("Sign-in failed. Could not reach the server."));
        assert_eq!(sign_in_outcome_text(&json!({ "ok": false, "code": "mcp_sign_in_timeout" })).as_deref(), Some("Sign-in timed out. Try again."));
    }

    // parts.tsx `envFromRows` / `headersFromRows` and `normalizeHeaderValue`.
    #[test]
    fn rows_to_patches() {
        let rows = vec![
            KvRow { key: " API ".into(), value: "x".into(), ..Default::default() },
            KvRow { key: "TOKEN".into(), secret: true, configured: true, saved: true, ..Default::default() },
            KvRow { key: "".into(), value: "ignored".into(), ..Default::default() },
        ];
        let (env, keys) = env_from_rows(&rows);
        assert_eq!(Value::Object(env), json!({ "API": "x", "TOKEN": null }));
        assert_eq!(keys, ["TOKEN"]);
        let headers = vec![
            KvRow { key: "Authorization".into(), value: " abc ".into(), secret: true, ..Default::default() },
            KvRow { key: "X-Empty".into(), value: "  ".into(), secret: true, ..Default::default() },
            KvRow { key: "X-Saved".into(), secret: true, configured: true, ..Default::default() },
        ];
        assert_eq!(Value::Object(headers_from_rows(&headers)), json!({ "Authorization": "Bearer abc", "X-Saved": null }));
        assert_eq!(normalize_header_value("authorization", "Token abc"), "Token abc");
    }

    // AddMcpServerDialog `CATALOG`, `candidateDraft`, `draftInput` and `DraftForm` `ready`.
    #[test]
    fn add_dialog_drafts() {
        let gh = catalog_draft("GitHub");
        assert_eq!((gh.http, gh.rows.len(), gh.rows[0].secret), (true, 1, true));
        assert!(!draft_ready(&Draft { name: "x".into(), http: true, ..Default::default() }));
        let pw = catalog_draft("Playwright");
        assert!(draft_ready(&pw));
        assert_eq!(draft_input(&pw), json!({ "name": "playwright", "transport": { "type": "stdio", "command": "npx", "args": ["@playwright/mcp@latest"], "env": {}, "secretEnvKeys": [] } }));
        let c: PasteCandidate = serde_json::from_value(json!({ "name": "fx", "transport": { "type": "stdio", "command": "node", "args": ["a b"], "env": { "K": "v" } } })).unwrap();
        assert_eq!(candidate_address(&c), r#"node "a b""#);
        assert_eq!(candidate_draft(&c).rows[0].value, "v");
    }

    // McpServersSection `ServerLists` and `AgentServers` texts.
    #[test]
    fn lists_and_moves() {
        let rows: Vec<DiscoveredRow> = serde_json::from_value(json!([
            { "key": "k1", "name": "fs", "harnesses": ["codex", "claude-desktop"], "movable": true, "sources": [{ "configPath": "/Users/me/.codex/config.toml" }] },
            { "key": "k2", "name": "old", "harnesses": ["claude"], "movable": false, "blockers": ["sse"], "sources": [{ "configPath": "/a" }, { "configPath": "/home/me/b" }] },
            { "key": "k3", "name": "dup", "inNoop": true }
        ]))
        .unwrap();
        let (agent_rows, movable, first_run, empty) = list_layout(&[], Some(&rows));
        assert_eq!((agent_rows.len(), movable, first_run, empty), (2, 1, true, false));
        assert_eq!(list_layout(&[], Some(&[])).3, true);
        assert_eq!(list_layout(&[], None).3, false);
        let a = agents(&[("codex", "Codex")]);
        let catalog = vec![("claude".to_string(), "Claude Code".to_string())];
        assert_eq!(move_confirm_text(&rows[0], &a, &catalog), "Move fs to Noop? It will be removed from Codex's own settings, and every agent you allow will get it from Noop.");
        assert_eq!(agent_name("claude-desktop", &a, &catalog), "Claude Desktop");
        assert_eq!(reveal_items(&rows[0]), [("Reveal in Finder".to_string(), "/Users/me/.codex/config.toml".to_string())]);
        assert_eq!(reveal_items(&rows[1])[1].0, "Reveal ~/b");
        let (notice, error) = move_all_outcome(&[json!({ "ok": true, "name": "a" }), json!({ "ok": false, "name": "b", "code": "mcp_not_movable" })]);
        assert_eq!(notice.as_deref(), Some("Moved 1 connector to Noop"));
        assert_eq!(error.as_deref(), Some("Could not move b. This connector can't be moved into Noop."));
        assert_eq!(join_names(&["A".into(), "B".into(), "C".into()]), "A, B and C");
    }
}
