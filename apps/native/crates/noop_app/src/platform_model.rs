//! Settings' "Agent runtime", "Default models" and "Supported coding agents" (`DesktopSettings.tsx`
//! `DriverPreferenceSelect`, `DefaultModelsPanel`, `LocalAgentsPanel`, `LocalAgentRow`,
//! `AgentReadinessNotice`): what Electron main answers through the desktop bridge
//! (`desktop-api.ts`) and the TS display rules.

use std::collections::HashMap;

use serde::Deserialize;
use serde_json::Value;

use crate::accounts_model::{AccountStatuses, ClaudeCliModel, CodexModel, LocalAgent, LocalAgentSnapshot, codex_model_rank};
use crate::composer_model::is_allowed_model;

// --- Agent runtime ---

/// `DesktopAgentInventory['coordinator']`.
#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct Coordinator {
    pub driver_id: String,
    /// "explicit" | "user".
    pub source: String,
    pub version: Option<String>,
}

/// `DesktopAgentInventory` (`AGENT_INVENTORY_DEFAULT` is `{ coordinator: null }`).
#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct AgentInventory {
    pub coordinator: Option<Coordinator>,
}

/// `DesktopDriverPreferenceStatus`.
#[derive(Clone, Debug, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct DriverPreference {
    pub driver_id: String,
    pub locked: bool,
    /// "default" | "preference" | "environment".
    pub source: String,
}

impl Default for DriverPreference {
    /// `DRIVER_PREFERENCE_DEFAULT`.
    fn default() -> Self {
        Self { driver_id: "codex".into(), locked: false, source: "default".into() }
    }
}

/// The `Select` items of `DriverPreferenceSelect`, in order.
pub const DRIVER_OPTIONS: [(&str, &str); 3] = [("codex", "Codex"), ("claude", "Claude Code"), ("opencode", "OpenCode")];

/// `sourceLabel`.
pub fn source_label(source: &str) -> &'static str {
    if source == "user" { "User" } else { "Configured" }
}

/// `sourceDetailLabel`.
pub fn source_detail_label(source: &str) -> &'static str {
    if source == "user" { "User installation" } else { "Configured runtime" }
}

/// `driverLabel`.
pub fn driver_label(driver_id: &str) -> &'static str {
    match driver_id {
        "codex" => "Codex",
        "claude" => "Claude Code",
        _ => "OpenCode (GitHub Copilot)",
    }
}

/// The "Agent runtime" row's title and detail lines.
pub fn coordinator_lines(inventory: &AgentInventory) -> (String, String) {
    match &inventory.coordinator {
        Some(c) => (
            format!("{} {}", source_label(&c.source), driver_label(&c.driver_id)),
            c.version.clone().unwrap_or_else(|| source_detail_label(&c.source).to_string()),
        ),
        None => ("Agent runtime unavailable".into(), "Install the Codex, Claude Code, or OpenCode CLI.".into()),
    }
}

/// `DriverPreferenceSelect`'s state line.
pub fn driver_state_text(busy: bool, preference: &DriverPreference) -> &'static str {
    if busy {
        "Updating active coordinator driver…"
    } else if preference.source == "environment" {
        "Controlled by NOOP_DESKTOP_AGENT_DRIVER."
    } else {
        "All detected agents stay available for chats and bot teams."
    }
}

// --- Default models ---

/// One harness's overlay (`DesktopHarnessOverrides[harness]`).
#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct HarnessOverride {
    pub model: Option<String>,
    pub effort: Option<String>,
}

/// `DesktopHarnessOverrides`.
pub type HarnessOverrides = HashMap<String, HarnessOverride>;

/// The select's value for "Use my … config" (`NATIVE_CONFIG`): sent as `null`.
pub const NATIVE_CONFIG: &str = "__native__";

/// `DefaultModelsPanel`'s rows: harness and label.
pub const DEFAULT_MODEL_HARNESSES: [(&str, &str); 3] = [("codex", "Codex"), ("claude", "Claude Code"), ("opencode", "OpenCode")];

/// `HARNESS_EFFORT_OPTIONS`.
pub fn harness_effort_options(harness: &str) -> &'static [(&'static str, &'static str)] {
    match harness {
        "codex" => &[("none", "None"), ("minimal", "Minimal"), ("low", "Low"), ("medium", "Medium"), ("high", "High"), ("xhigh", "Extra high")],
        "claude" => &[("low", "Low"), ("medium", "Medium"), ("high", "High"), ("xhigh", "Extra high"), ("max", "Max")],
        _ => &[],
    }
}

/// `effortOptions(harness)`: the levels the overlay model reports in the model catalog
/// (`desktop:models-list`), else every level the harness takes.
pub fn effort_options(harness: &str, overrides: &HarnessOverrides, catalog: Option<&Value>) -> Vec<(&'static str, &'static str)> {
    let all = harness_effort_options(harness);
    let supported: Option<Vec<String>> = overrides.get(harness).and_then(|o| o.model.as_deref()).and_then(|model| {
        let entries = catalog?["entries"].as_array()?;
        entries
            .iter()
            .filter(|e| e["harness"] == harness)
            .flat_map(|e| e["models"].as_array().cloned().unwrap_or_default())
            .find(|row| row["model"] == model)
            .and_then(|row| row["capabilities"]["reasoningEfforts"].as_array().map(|a| a.iter().filter_map(|v| v.as_str().map(str::to_string)).collect()))
    });
    let narrowed: Vec<_> = match supported {
        Some(levels) if !levels.is_empty() => all.iter().copied().filter(|(v, _)| levels.iter().any(|l| l == v)).collect(),
        _ => Vec::new(),
    };
    if narrowed.is_empty() { all.to_vec() } else { narrowed }
}

/// `getClaudeModelChoices(models, null)`: drop rows off the allowlist (by resolved model, else value); the
/// CLI's `default` row is the default, else the first. Answers (id, display name, is default).
pub fn claude_model_choices(models: &[ClaudeCliModel]) -> Vec<(String, String, bool)> {
    let listed: Vec<&ClaudeCliModel> =
        models.iter().filter(|m| is_allowed_model(m.resolved_model.as_deref().filter(|r| !r.is_empty()).unwrap_or(&m.value))).collect();
    let default = listed.iter().position(|m| m.value == "default").unwrap_or(0);
    listed.iter().enumerate().map(|(ix, m)| (m.value.clone(), m.display_name.clone(), ix == default)).collect()
}

/// `getHarnessModelChoices('codex', { codexModels })`: allowed, in `compareCodexModels` order (stable).
pub fn codex_model_choices(models: &[CodexModel]) -> Vec<&CodexModel> {
    let mut rows: Vec<&CodexModel> = models.iter().filter(|m| is_allowed_model(&m.id)).collect();
    rows.sort_by_key(|m| codex_model_rank(m));
    rows
}

/// The options of one harness's model select (value, label), as `DefaultModelsPanel` builds `rows`.
pub fn default_model_options(harness: &str, statuses: &AccountStatuses) -> Vec<(String, String)> {
    match harness {
        "codex" => {
            let accounts = statuses.codex.as_ref().map(|s| s.accounts.as_slice()).unwrap_or_default();
            let account = accounts.iter().find(|a| a.is_default).or(accounts.first());
            let models = account.map(|a| a.models.as_slice()).unwrap_or_default();
            codex_model_choices(models)
                .into_iter()
                .map(|choice| {
                    let value = models.iter().find(|m| m.id == choice.id).map_or(choice.id.clone(), |m| m.model.clone());
                    (value, choice.display_name.clone())
                })
                .collect()
        }
        "claude" => {
            let accounts = statuses.claude.as_ref().map(|s| s.accounts.as_slice()).unwrap_or_default();
            let account = accounts.iter().find(|a| a.is_default).or(accounts.first());
            claude_model_choices(account.map(|a| a.models.as_slice()).unwrap_or_default())
                .into_iter()
                .filter(|(id, _, _)| id != "default")
                .map(|(id, label, _)| (id, label))
                .collect()
        }
        _ => statuses
            .local_agents
            .as_ref()
            .and_then(|s| s.agents.iter().find(|a| a.id == "opencode"))
            .and_then(|a| a.models.clone())
            .unwrap_or_default()
            .into_iter()
            .filter(|m| !m.id.is_empty())
            .map(|m| (m.id, m.display_name))
            .collect(),
    }
}

/// A `Select`'s items: "Use my {label} config", the current value when no option has it, then
/// the options. Answers (value, label).
pub fn select_items(label: &str, current: Option<&str>, options: &[(String, String)]) -> Vec<(String, String)> {
    let mut items = vec![(NATIVE_CONFIG.to_string(), format!("Use my {label} config"))];
    if let Some(current) = current
        && !options.iter().any(|(v, _)| v == current)
    {
        items.push((current.to_string(), current.to_string()));
    }
    items.extend(options.iter().cloned());
    items
}

// --- Supported coding agents ---

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Dot {
    Success,
    Warning,
    Destructive,
    Faint,
}

/// `AUTH_STATUS`.
fn auth_status(auth: &str) -> (Dot, &'static str) {
    match auth {
        "signed-in" => (Dot::Success, "Signed in"),
        "api-key" => (Dot::Success, "Using API key"),
        "key-rejected" => (Dot::Warning, "API key rejected or expired"),
        "unconfirmed" => (Dot::Warning, "Couldn't check sign-in"),
        "signed-out" => (Dot::Destructive, "Not signed in"),
        _ => (Dot::Faint, "Sign-in not checked"),
    }
}

/// `localAgentStatus`: the row's status dot, text and whether a check runs.
pub fn local_agent_status(agent: &LocalAgent) -> (Dot, String, bool) {
    if agent.management == "coming-soon" {
        return (Dot::Warning, "Coming soon".into(), false);
    }
    if !agent.detected {
        return (Dot::Faint, "Not found".into(), false);
    }
    if let Some(failure) = &agent.sign_in_failure {
        return (Dot::Warning, failure.reason.clone().unwrap_or_else(|| "Sign-in did not complete".into()), false);
    }
    if let Some(auth) = agent.readiness.as_ref().and_then(|r| r.auth.as_deref()) {
        let (dot, text) = auth_status(auth);
        return (dot, text.into(), false);
    }
    if agent.readiness.as_ref().is_some_and(|r| r.state == "checking") {
        return (Dot::Faint, "Checking…".into(), true);
    }
    let (dot, text) = auth_status("unknown");
    (dot, text.into(), false)
}

/// `LocalAgentsPanel`'s `installedCount`.
pub fn installed_count(snapshot: &LocalAgentSnapshot) -> usize {
    snapshot.agents.iter().filter(|a| a.availability == "detected").count()
}

/// The section title, with its counts.
pub fn local_agents_title(snapshot: &LocalAgentSnapshot) -> String {
    format!("Supported coding agents ({} ready / {} cataloged)", installed_count(snapshot), snapshot.agents.len())
}

/// `visibleAgents`: the "Installed" filter and the search over name, id, vendor and summary.
pub fn visible_agents<'a>(snapshot: &'a LocalAgentSnapshot, installed_only: bool, query: &str) -> Vec<&'a LocalAgent> {
    let q = query.trim().to_lowercase();
    snapshot
        .agents
        .iter()
        .filter(|a| !installed_only || a.availability == "detected")
        .filter(|a| {
            q.is_empty()
                || a.name.to_lowercase().contains(&q)
                || a.id.to_lowercase().contains(&q)
                || a.vendor.as_deref().is_some_and(|v| v.to_lowercase().contains(&q))
                || a.summary.to_lowercase().contains(&q)
        })
        .collect()
}

/// The manage switch's next `setManaged` list: without the agent, or with it appended.
pub fn next_managed(snapshot: &LocalAgentSnapshot, agent_id: &str) -> Vec<String> {
    let managed = snapshot.agents.iter().filter(|a| a.managed);
    if snapshot.agents.iter().any(|a| a.id == agent_id && a.managed) {
        managed.filter(|a| a.id != agent_id).map(|a| a.id.clone()).collect()
    } else {
        managed.map(|a| a.id.clone()).chain([agent_id.to_string()]).collect()
    }
}

/// `AgentReadinessNotice`: what shows under a row, when anything does.
#[derive(Clone, Debug, PartialEq)]
pub enum ReadinessNotice {
    SigningIn,
    Fixes { can_login: bool, key_env_names: Vec<String>, checking: bool },
}

pub fn readiness_notice(agent: &LocalAgent) -> Option<ReadinessNotice> {
    if agent.signing_in == Some(true) {
        return Some(ReadinessNotice::SigningIn);
    }
    let readiness = agent.readiness.as_ref()?;
    readiness.reason.as_ref().filter(|r| !r.is_empty())?;
    Some(ReadinessNotice::Fixes {
        can_login: readiness.fixes.iter().any(|f| f.kind == "login"),
        key_env_names: readiness.fixes.iter().filter(|f| f.kind == "api-key").map(|f| f.env_name.clone()).collect(),
        checking: readiness.state == "checking",
    })
}

/// The row's "Couldn't load models" note: only when the status line does not already say why.
pub fn models_error_note(agent: &LocalAgent) -> Option<String> {
    let has_reason = agent.readiness.as_ref().and_then(|r| r.reason.as_deref()).is_some_and(|r| !r.is_empty());
    (agent.models_error.as_deref().is_some_and(|e| !e.is_empty()) && !has_reason).then(|| format!("Couldn't load models from the {} CLI.", agent.name))
}

/// What main pushes for these sections, as the renderer keeps it (`useDesktopPlatformState`).
#[derive(Clone, Debug, Default)]
pub struct PlatformStatuses {
    pub overrides: HarnessOverrides,
    /// The last `desktop:models-list` result (`useHarnessModelCatalog`), once listed.
    pub catalog: Option<Value>,
    pub inventory: AgentInventory,
    pub driver: DriverPreference,
}

impl PlatformStatuses {
    /// Applies a main → renderer event; false when it is not one of these.
    pub fn apply_event(&mut self, channel: &str, payload: Value) -> bool {
        match channel {
            "desktop:harness-overrides-changed" => self.overrides = serde_json::from_value(payload).unwrap_or_default(),
            "desktop:agent-inventory-changed" => self.inventory = serde_json::from_value(payload).unwrap_or_default(),
            "desktop:driver-preference-changed" => self.driver = serde_json::from_value(payload).unwrap_or_default(),
            _ => return false,
        }
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn snapshot(agents: Value) -> LocalAgentSnapshot {
        serde_json::from_value(json!({ "scanning": false, "agents": agents })).unwrap()
    }

    // DesktopSettings.tsx `sourceLabel`, `sourceDetailLabel`, `driverLabel` and the "Agent runtime" row.
    #[test]
    fn runtime_labels_match_ts() {
        let inv: AgentInventory = serde_json::from_value(json!({ "coordinator": { "driverId": "opencode", "source": "user", "version": null } })).unwrap();
        assert_eq!(coordinator_lines(&inv), ("User OpenCode (GitHub Copilot)".into(), "User installation".into()));
        let inv: AgentInventory = serde_json::from_value(json!({ "coordinator": { "driverId": "claude", "source": "explicit", "version": "2.1.0" } })).unwrap();
        assert_eq!(coordinator_lines(&inv), ("Configured Claude Code".into(), "2.1.0".into()));
        assert_eq!(coordinator_lines(&AgentInventory::default()).0, "Agent runtime unavailable");
        let pref = |source: &str| DriverPreference { source: source.into(), ..Default::default() };
        assert_eq!(driver_state_text(true, &pref("environment")), "Updating active coordinator driver…");
        assert_eq!(driver_state_text(false, &pref("environment")), "Controlled by NOOP_DESKTOP_AGENT_DRIVER.");
        assert_eq!(driver_state_text(false, &pref("default")), "All detected agents stay available for chats and bot teams.");
        assert_eq!(DriverPreference::default().driver_id, "codex");
    }

    // `effortOptions`: narrowed to the catalog's `reasoningEfforts` for the overlay model, else all.
    #[test]
    fn effort_options_follow_the_catalog() {
        let catalog = json!({ "entries": [{ "harness": "codex", "models": [{ "model": "gpt-6-luna", "capabilities": { "reasoningEfforts": ["low", "high", "bogus"] } }] }] });
        let mut overrides = HarnessOverrides::new();
        assert_eq!(effort_options("codex", &overrides, Some(&catalog)).len(), 6);
        overrides.insert("codex".into(), HarnessOverride { model: Some("gpt-6-luna".into()), effort: None });
        assert_eq!(effort_options("codex", &overrides, Some(&catalog)), [("low", "Low"), ("high", "High")]);
        assert_eq!(effort_options("codex", &overrides, None).len(), 6);
        overrides.insert("claude".into(), HarnessOverride { model: Some("unknown".into()), effort: None });
        assert_eq!(effort_options("claude", &overrides, Some(&catalog)).iter().map(|o| o.1).collect::<Vec<_>>(), ["Low", "Medium", "High", "Extra high", "Max"]);
    }

    // `DefaultModelsPanel` rows: Codex by `compareCodexModels` with the account's `model` as value,
    // Claude without rows off the allowlist and the CLI's `default`, OpenCode from the CLI list.
    #[test]
    fn default_model_options_match_ts() {
        let mut s = AccountStatuses::default();
        s.apply_event("desktop:codex-auth-status-changed", json!({ "accounts": [
            { "accountRef": "a", "isDefault": false, "models": [] },
            { "accountRef": "b", "isDefault": true, "models": [
                { "id": "gpt-6-luna", "model": "gpt-6-luna", "displayName": "Luna" },
                { "id": "gpt-6.2-sol", "model": "gpt-6.2-sol", "displayName": "Sol" },
                { "id": "gpt-5.5", "model": "gpt-5.5", "displayName": "Old" } ] } ] }));
        s.apply_event("desktop:claude-auth-status-changed", json!({ "accounts": [{ "accountRef": "c", "isDefault": true, "models": [
            { "value": "default", "resolvedModel": null, "displayName": "Default (recommended)" },
            { "value": "opus", "resolvedModel": "claude-opus-4-8", "displayName": "Opus 4.8" },
            { "value": "sonnet", "resolvedModel": "claude-sonnet-5-6", "displayName": "Sonnet 5.6" } ] }] }));
        s.apply_event("desktop:local-agents-changed", json!({ "agents": [{ "id": "opencode", "models": [
            { "id": "", "displayName": "Default" }, { "id": "openai/gpt-6-luna", "displayName": "GPT-6 Luna" } ] }] }));
        assert_eq!(default_model_options("codex", &s), [("gpt-6.2-sol".to_string(), "Sol".to_string()), ("gpt-6-luna".into(), "Luna".into())]);
        assert_eq!(default_model_options("claude", &s), [("sonnet".to_string(), "Sonnet 5.6".to_string())]);
        assert_eq!(default_model_options("opencode", &s), [("openai/gpt-6-luna".to_string(), "GPT-6 Luna".to_string())]);
        let items = select_items("Codex", Some("custom-model"), &default_model_options("codex", &s));
        assert_eq!(items[0], (NATIVE_CONFIG.into(), "Use my Codex config".into()));
        assert_eq!(items[1], ("custom-model".into(), "custom-model".into()));
        assert_eq!(select_items("Codex", Some("gpt-6-luna"), &default_model_options("codex", &s)).len(), 3);
    }

    // `getClaudeModelChoices` (harness-catalog.ts): the `default` row is the default, else the first.
    #[test]
    fn claude_choices_default_row() {
        let m = |v: &str| ClaudeCliModel { value: v.into(), resolved_model: None, display_name: v.into() };
        assert_eq!(claude_model_choices(&[m("haiku"), m("default")]).iter().map(|c| c.2).collect::<Vec<_>>(), [false, true]);
        assert_eq!(claude_model_choices(&[m("haiku"), m("sonnet")])[0].2, true);
    }

    // `local-agent-copy.ts` `localAgentStatus`.
    #[test]
    fn local_agent_status_matches_local_agent_copy() {
        let a = |v: Value| -> LocalAgent { serde_json::from_value(v).unwrap() };
        assert_eq!(local_agent_status(&a(json!({ "management": "coming-soon", "detected": true }))).1, "Coming soon");
        assert_eq!(local_agent_status(&a(json!({ "management": "supported", "detected": false }))), (Dot::Faint, "Not found".into(), false));
        assert_eq!(local_agent_status(&a(json!({ "detected": true, "signInFailure": { "reason": null } }))).1, "Sign-in did not complete");
        assert_eq!(local_agent_status(&a(json!({ "detected": true, "readiness": { "state": "checking", "auth": "key-rejected" } }))), (Dot::Warning, "API key rejected or expired".into(), false));
        assert_eq!(local_agent_status(&a(json!({ "detected": true, "readiness": { "state": "checking" } }))), (Dot::Faint, "Checking…".into(), true));
        assert_eq!(local_agent_status(&a(json!({ "detected": true }))).1, "Sign-in not checked");
    }

    // `LocalAgentsPanel`: counts, filters, search and the manage switch's next list.
    #[test]
    fn local_agents_filters_and_switch() {
        let s = snapshot(json!([
            { "id": "codex", "name": "Codex", "vendor": "OpenAI", "summary": "x", "availability": "detected", "managed": true },
            { "id": "gemini", "name": "Gemini CLI", "vendor": "Google", "summary": "y", "availability": "not-found", "managed": false },
            { "id": "claude", "name": "Claude Code", "summary": "terminal agent", "availability": "detected", "managed": true } ]));
        assert_eq!(local_agents_title(&s), "Supported coding agents (2 ready / 3 cataloged)");
        assert_eq!(visible_agents(&s, true, "").len(), 2);
        assert_eq!(visible_agents(&s, false, " google ").iter().map(|a| a.id.as_str()).collect::<Vec<_>>(), ["gemini"]);
        assert_eq!(visible_agents(&s, true, "TERMINAL").len(), 1);
        assert_eq!(next_managed(&s, "codex"), ["claude"]);
        assert_eq!(next_managed(&s, "gemini"), ["codex", "claude", "gemini"]);
    }

    // `AgentReadinessNotice` and the row's models note.
    #[test]
    fn readiness_notice_matches_ts() {
        let a = |v: Value| -> LocalAgent { serde_json::from_value(v).unwrap() };
        assert_eq!(readiness_notice(&a(json!({ "signingIn": true }))), Some(ReadinessNotice::SigningIn));
        assert_eq!(readiness_notice(&a(json!({ "readiness": { "state": "ready" } }))), None);
        assert_eq!(
            readiness_notice(&a(json!({ "readiness": { "state": "checking", "reason": "No key", "fixes": [{ "kind": "login" }, { "kind": "api-key", "envName": "GEMINI_API_KEY" }] } }))),
            Some(ReadinessNotice::Fixes { can_login: true, key_env_names: vec!["GEMINI_API_KEY".into()], checking: true })
        );
        assert_eq!(models_error_note(&a(json!({ "name": "Pi", "modelsError": "boom" }))).as_deref(), Some("Couldn't load models from the Pi CLI."));
        assert_eq!(models_error_note(&a(json!({ "name": "Pi", "modelsError": "boom", "readiness": { "state": "not-ready", "reason": "x" } }))), None);
    }

    #[test]
    fn platform_events() {
        let mut p = PlatformStatuses::default();
        assert!(p.apply_event("desktop:harness-overrides-changed", json!({ "codex": { "model": "gpt-6-luna" } })));
        assert_eq!(p.overrides["codex"].model.as_deref(), Some("gpt-6-luna"));
        assert!(p.apply_event("desktop:driver-preference-changed", json!({ "driverId": "claude", "locked": false, "source": "preference" })));
        assert_eq!(p.driver.driver_id, "claude");
        assert!(!p.apply_event("desktop:codex-auth-status-changed", json!({})));
    }
}
