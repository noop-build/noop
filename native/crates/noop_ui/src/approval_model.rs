//! Approval card logic ported from the TS chat UI: `approval-model.ts` (`approvalCardModel`)
//! and the pure parts of `components/ApprovalCard.tsx` (`approvalDetail`,
//! `toolCallApprovalDetail`) and `UnifiedTurnTranscript.tsx` (`enrichApprovalFromTurns`).

use noop_client::protocol::{Approval, ApprovalChoice, ItemBody, Turn};
use serde_json::{Value, json};

/// Choice ids the App Server adds for Noop "always allow <command prefix>" rules.
const RULE_CHOICE_IDS: [&str; 2] = ["noop-rule-project", "noop-rule-global"];

#[derive(Clone, Debug, PartialEq)]
pub struct RuleOffer {
    pub prefix: String,
    pub project_choice_id: Option<String>,
    pub global_choice_id: Option<String>,
}

#[derive(Clone, Debug)]
pub struct ApprovalCardModel {
    /// Why the agent escalated, when it adds information.
    pub justification: Option<String>,
    /// The harness's own choices, rendered as the main buttons.
    pub driver_choices: Vec<ApprovalChoice>,
    /// "Always allow commands starting with <prefix>", when the App Server made one.
    pub rule: Option<RuleOffer>,
}

impl ApprovalCardModel {
    /// "Other" denies with the user's text: the harness's one-shot deny choice.
    pub fn deny_choice(&self) -> Option<&ApprovalChoice> {
        self.driver_choices
            .iter()
            .find(|c| c.decision == "deny" && c.scope == "once")
            .or_else(|| self.driver_choices.iter().find(|c| c.decision == "deny"))
    }

    /// ApprovalCard's primary button: the session allow, else the first choice when it allows.
    pub fn is_primary(&self, index: usize) -> bool {
        let choice = &self.driver_choices[index];
        let has_session = self.driver_choices.iter().any(|c| c.decision == "allow" && c.scope == "session");
        (choice.decision == "allow" && choice.scope == "session") || (choice.decision == "allow" && index == 0 && !has_session)
    }
}

pub fn approval_card_model(approval: &Approval) -> ApprovalCardModel {
    let is_rule = |c: &&ApprovalChoice| RULE_CHOICE_IDS.contains(&c.choice_id.as_str());
    let driver_choices = approval.choices.iter().filter(|c| !is_rule(c)).cloned().collect();
    let rule_choices: Vec<&ApprovalChoice> = approval.choices.iter().filter(is_rule).collect();
    let prefix = rule_choices.iter().find_map(|c| {
        let tokens = c.amendment.as_ref()?.pointer("/value/prefix")?.as_array()?;
        tokens.iter().map(|t| t.as_str()).collect::<Option<Vec<_>>>().map(|t| t.join(" "))
    });
    let find = |id: &str| rule_choices.iter().find(|c| c.choice_id == id).map(|c| c.choice_id.clone());
    ApprovalCardModel {
        justification: approval_justification(approval),
        driver_choices,
        rule: prefix.map(|prefix| RuleOffer {
            prefix,
            project_choice_id: find("noop-rule-project"),
            global_choice_id: find("noop-rule-global"),
        }),
    }
}

fn approval_justification(approval: &Approval) -> Option<String> {
    let reason = approval.reason.as_deref()?.trim();
    if reason.is_empty() {
        return None;
    }
    // ACP agents put the tool title in the reason ("Update file"); it repeats the card title.
    let action = &approval.action;
    if action["type"] == "toolCall"
        && (action["tool"]["displayName"].as_str() == Some(reason) || action["tool"]["name"].as_str() == Some(reason))
    {
        return None;
    }
    Some(reason.to_string())
}

/// The reason line folds to one line past this many chars (`ApprovalJustification`).
pub const JUSTIFICATION_COLLAPSE_CHARS: usize = 140;

/// Which lucide icon the TS card shows; drawn as a short glyph here.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ApprovalIcon {
    Terminal,
    FilePen,
    Globe,
    Key,
    Plug,
    Eye,
    Search,
    Bot,
    Wrench,
    Question,
}

#[derive(Clone, Debug, PartialEq)]
pub struct CodePreview {
    pub code: String,
    /// "diff" | "python" | "json".
    pub language: &'static str,
}

#[derive(Clone, Debug, PartialEq)]
pub struct ApprovalDetail {
    pub icon: ApprovalIcon,
    pub title: String,
    pub reason: String,
    pub command: Option<String>,
    pub target_path: Option<String>,
    pub code_preview: Option<CodePreview>,
}

fn detail(icon: ApprovalIcon, title: impl Into<String>, reason: impl Into<String>) -> ApprovalDetail {
    ApprovalDetail { icon, title: title.into(), reason: reason.into(), command: None, target_path: None, code_preview: None }
}

fn take_chars(s: &str, n: usize) -> String {
    s.chars().take(n).collect()
}

fn base_name(path: &str) -> &str {
    path.rsplit(['/', '\\']).next().unwrap_or(path)
}

/// `JSON.stringify(value, null, 2)`.
fn pretty(value: &Value) -> String {
    serde_json::to_string_pretty(value).unwrap_or_default()
}

pub fn approval_detail(approval: &Approval) -> ApprovalDetail {
    let action = &approval.action;
    let str_of = |v: &Value| v.as_str().unwrap_or("").to_string();
    match action["type"].as_str().unwrap_or("") {
        "command" => ApprovalDetail {
            command: Some(str_of(&action["command"])),
            ..detail(ApprovalIcon::Terminal, "Allow command?", "The agent wants to run a command in this workspace.")
        },
        "fileChange" => {
            let changes = action["changes"].as_array().cloned().unwrap_or_default();
            let path_of =
                |c: &Value| c["path"]["displayPath"].as_str().or(c["path"]["relativePath"].as_str()).map(str::to_string);
            let paths: Vec<String> = changes.iter().filter_map(path_of).filter(|p| !p.is_empty()).collect();
            let single = (paths.len() == 1).then(|| base_name(&paths[0]).to_string());
            let blocks: Vec<String> = changes
                .iter()
                .filter_map(|c| {
                    let preview = c["diff"]["preview"].as_str()?.trim();
                    if preview.is_empty() {
                        return None;
                    }
                    Some(match path_of(c) {
                        Some(p) if paths.len() > 1 && !p.is_empty() => format!("# {p}\n{preview}"),
                        _ => preview.to_string(),
                    })
                })
                .collect();
            let combined = take_chars(&blocks.join("\n\n"), 2400);
            let n = changes.len();
            ApprovalDetail {
                icon: ApprovalIcon::FilePen,
                title: single.map_or("Allow file changes?".into(), |b| format!("Allow editing {b}?")),
                reason: if n > 0 {
                    format!("The agent wants to change {n} file{}.", if n == 1 { "" } else { "s" })
                } else {
                    "The agent wants to modify workspace files.".into()
                },
                command: None,
                target_path: match paths.len() {
                    0 => None,
                    1 => Some(paths[0].clone()),
                    _ => Some(paths.iter().take(4).cloned().collect::<Vec<_>>().join(", ")),
                },
                code_preview: (!combined.is_empty()).then(|| CodePreview { code: combined, language: "diff" }),
            }
        }
        "networkAccess" => detail(
            ApprovalIcon::Globe,
            "Allow network access?",
            format!("The agent wants to connect to {}.", str_of(&action["host"])),
        ),
        "toolCall" => tool_call_approval_detail(action),
        "permissions" => {
            let caps: Vec<String> = action["requestedCapabilities"]
                .as_array()
                .map(|a| a.iter().filter_map(|v| v.as_str().map(str::to_string)).collect())
                .unwrap_or_default();
            detail(ApprovalIcon::Key, "Allow permissions?", format!("Requested: {}", caps.join(", ")))
        }
        _ => detail(ApprovalIcon::Question, "Approval required", "The agent needs permission to continue."),
    }
}

fn tool_call_approval_detail(action: &Value) -> ApprovalDetail {
    let raw_name = action["tool"]["name"].as_str().unwrap_or("");
    let display = action["tool"]["displayName"].as_str().unwrap_or(raw_name).to_string();
    let lower = raw_name.to_lowercase();
    let args = action.get("arguments").and_then(Value::as_object);
    let arg = |key: &str| args.and_then(|a| a.get(key)).and_then(Value::as_str).map(str::to_string);

    if raw_name.starts_with("mcp__") || action["tool"]["namespace"].as_str().is_some_and(|n| !n.is_empty()) {
        return ApprovalDetail {
            code_preview: args.map(|a| CodePreview { code: take_chars(&pretty(&Value::Object(a.clone())), 1200), language: "json" }),
            ..detail(ApprovalIcon::Plug, format!("Allow {display}?"), "The agent wants to invoke an MCP integration tool.")
        };
    }
    let command = arg("command").or_else(|| arg("cmd"));
    if command.is_some() || matches!(lower.as_str(), "bash" | "shell" | "terminal" | "exec_command") {
        return ApprovalDetail {
            command: Some(command.unwrap_or_else(|| display.clone())),
            ..detail(ApprovalIcon::Terminal, "Allow command?", "The agent wants to run a shell command in this workspace.")
        };
    }
    if lower == "execute_code" {
        if let Some(code) = arg("code") {
            return ApprovalDetail {
                code_preview: Some(CodePreview { code: take_chars(&code, 1500), language: "python" }),
                ..detail(
                    ApprovalIcon::Terminal,
                    "Allow Python script execution?",
                    "The agent wants to execute a Python helper script.",
                )
            };
        }
    }
    let target_path = arg("file_path").or_else(|| arg("path"));
    if matches!(lower.as_str(), "edit" | "multiedit" | "write" | "write_file" | "patch" | "strreplace" | "apply_patch") {
        let old_text = arg("old_string").or_else(|| arg("oldText")).filter(|t| !t.is_empty());
        let new_text = arg("new_string").or_else(|| arg("newText")).or_else(|| arg("content")).filter(|t| !t.is_empty());
        let mut lines: Vec<String> = Vec::new();
        if let Some(old) = &old_text {
            lines.extend(old.split('\n').take(30).map(|l| format!("-{l}")));
        }
        if let Some(new) = &new_text {
            lines.extend(new.split('\n').take(30).map(|l| format!("+{l}")));
        }
        let diff = lines.join("\n");
        return ApprovalDetail {
            icon: ApprovalIcon::FilePen,
            title: match &target_path {
                Some(p) => format!("Allow editing {}?", base_name(p)),
                None => format!("Allow {display}?"),
            },
            reason: "The agent wants to modify a workspace file.".into(),
            command: None,
            target_path,
            code_preview: (!diff.is_empty()).then(|| CodePreview { code: diff, language: "diff" }),
        };
    }
    if lower == "read" || lower == "read_file" {
        let name = target_path.as_deref().map(base_name).unwrap_or(&display).to_string();
        return ApprovalDetail {
            target_path,
            ..detail(ApprovalIcon::Eye, format!("Allow reading {name}?"), "The agent wants to read a file.")
        };
    }
    if matches!(lower.as_str(), "grep" | "glob" | "search_files") {
        return ApprovalDetail {
            target_path,
            ..detail(ApprovalIcon::Search, format!("Allow {display}?"), "The agent wants to search files.")
        };
    }
    if matches!(lower.as_str(), "webfetch" | "websearch" | "web_search") || lower.starts_with("browser_") {
        return ApprovalDetail {
            target_path: arg("url"),
            ..detail(ApprovalIcon::Globe, format!("Allow {display}?"), "The agent wants to access a web resource.")
        };
    }
    if matches!(lower.as_str(), "task" | "agent" | "delegate_task") {
        return detail(
            ApprovalIcon::Bot,
            format!("Allow subagent ({display})?"),
            "The agent wants to delegate work to a child agent.",
        );
    }
    ApprovalDetail {
        target_path,
        code_preview: args
            .filter(|a| !a.is_empty())
            .map(|a| CodePreview { code: take_chars(&pretty(&Value::Object(a.clone())), 1000), language: "json" }),
        ..detail(ApprovalIcon::Wrench, format!("Allow {display}?"), "The agent wants to call a tool.")
    }
}

/// A fileChange approval that arrived without its changes takes them from its item.
pub fn enrich_approval_from_turns(approval: &Approval, turns: &[Turn]) -> Approval {
    let action = &approval.action;
    if action["type"] != "fileChange" || action["changes"].as_array().is_some_and(|c| !c.is_empty()) {
        return approval.clone();
    }
    for turn in turns.iter().rev() {
        for item in &turn.items {
            let ItemBody::FileChange(change) = &item.body else { continue };
            if item.item_id != approval.item_id || change.changes.is_empty() {
                continue;
            }
            let changes: Vec<Value> = change
                .changes
                .iter()
                .map(|c| {
                    json!({
                        "path": { "relativePath": c.path.relative_path, "displayPath": c.path.display_path },
                        "changeKind": c.change_kind,
                        "diff": c.diff.as_ref().map(|d| json!({ "preview": d.preview })),
                    })
                })
                .collect();
            let mut enriched = approval.clone();
            enriched.action["changes"] = Value::Array(changes);
            return enriched;
        }
    }
    approval.clone()
}

#[cfg(test)]
mod tests {
    //! Mirrors `packages/unified-chat-ui/src/approval-model.test.ts`.
    use super::*;
    use crate::composer_model::{PermissionMode, resolve_auto_approval_choice_id};

    fn approval(value: Value) -> Approval {
        let mut base = json!({
            "approvalId": "a1", "threadId": "t1", "turnId": "turn-1", "itemId": "i1",
            "status": "pending", "requestedAt": "2026-11-19T00:00:00.000Z",
        });
        base.as_object_mut().unwrap().extend(value.as_object().unwrap().clone());
        serde_json::from_value(base).unwrap()
    }

    fn rule_choices() -> Value {
        json!([
            { "choiceId": "noop-rule-project", "label": "Always allow `pnpm test` in this project", "decision": "allow",
              "scope": "policy", "interruptsTurn": false,
              "amendment": { "kind": "commandPolicy", "value": { "prefix": ["pnpm", "test"], "scope": { "kind": "project", "root": "/repo" } } } },
            { "choiceId": "noop-rule-global", "label": "Always allow `pnpm test` in all projects", "decision": "allow",
              "scope": "policy", "interruptsTurn": false,
              "amendment": { "kind": "commandPolicy", "value": { "prefix": ["pnpm", "test"], "scope": { "kind": "global" } } } },
        ])
    }

    #[test]
    fn shows_the_codex_justification_and_the_rule_offer_apart_from_driver_choices() {
        let mut choices = vec![
            json!({ "choiceId": "allow-once", "label": "Allow once", "decision": "allow", "scope": "once", "interruptsTurn": false }),
            json!({ "choiceId": "deny", "label": "Deny", "decision": "deny", "scope": "once", "interruptsTurn": false }),
        ];
        choices.extend(rule_choices().as_array().unwrap().clone());
        let a = approval(json!({
            "reason": "Run tests outside the sandbox to reach the registry.",
            "action": { "type": "command", "command": "pnpm test --filter desktop", "actions": [] },
            "choices": choices,
        }));
        let model = approval_card_model(&a);
        assert_eq!(model.justification.as_deref(), Some("Run tests outside the sandbox to reach the registry."));
        assert_eq!(model.driver_choices.iter().map(|c| c.choice_id.as_str()).collect::<Vec<_>>(), ["allow-once", "deny"]);
        assert_eq!(
            model.rule,
            Some(RuleOffer {
                prefix: "pnpm test".into(),
                project_choice_id: Some("noop-rule-project".into()),
                global_choice_id: Some("noop-rule-global".into()),
            })
        );
        // Permission-mode auto-approval answers once; it never creates a standing rule.
        assert_eq!(resolve_auto_approval_choice_id(&a, PermissionMode::FullAccess).as_deref(), Some("allow-once"));
        let only_rules = approval(json!({
            "action": { "type": "command", "command": "pnpm test --filter desktop", "actions": [] },
            "choices": rule_choices(),
        }));
        assert_eq!(resolve_auto_approval_choice_id(&only_rules, PermissionMode::FullAccess), None);
    }

    #[test]
    fn keeps_the_claude_reason_and_drops_an_acp_title_that_repeats_the_tool_name() {
        let claude = approval_card_model(&approval(json!({
            "reason": "Command writes outside the project directory.",
            "action": { "type": "toolCall", "tool": { "name": "Bash" }, "arguments": { "command": "rm -rf build" } },
            "choices": [],
        })));
        assert_eq!(claude.justification.as_deref(), Some("Command writes outside the project directory."));
        assert_eq!(claude.rule, None);
        let acp = approval_card_model(&approval(json!({
            "reason": "Update file",
            "action": { "type": "toolCall", "tool": { "name": "edit", "displayName": "Update file" } },
            "choices": [],
        })));
        assert_eq!(acp.justification, None);
    }

    // The card details below exercise ApprovalCard.tsx's approvalDetail branches (no TS test).
    #[test]
    fn details_follow_the_action_type() {
        let cmd = approval_detail(&approval(json!({ "action": { "type": "command", "command": "pnpm test" }, "choices": [] })));
        assert_eq!((cmd.title.as_str(), cmd.command.as_deref()), ("Allow command?", Some("pnpm test")));
        let edit = approval_detail(&approval(json!({
            "action": { "type": "toolCall", "tool": { "name": "Edit" },
                        "arguments": { "file_path": "/repo/src/a.ts", "old_string": "a", "new_string": "b" } },
            "choices": [],
        })));
        assert_eq!(edit.title, "Allow editing a.ts?");
        assert_eq!(edit.code_preview, Some(CodePreview { code: "-a\n+b".into(), language: "diff" }));
        let bash = approval_detail(&approval(json!({ "action": { "type": "toolCall", "tool": { "name": "Bash" } }, "choices": [] })));
        assert_eq!(bash.command.as_deref(), Some("Bash"));
    }

    #[test]
    fn a_file_change_without_changes_takes_them_from_its_item() {
        let a = approval(json!({ "action": { "type": "fileChange", "changes": [] }, "choices": [] }));
        let turn: Turn = serde_json::from_value(json!({
            "turnId": "turn-1", "status": "inProgress",
            "items": [{ "itemId": "i1", "turnId": "turn-1", "type": "fileChange", "status": "inProgress",
                        "changes": [{ "path": { "relativePath": "src/index.ts" }, "changeKind": "update",
                                      "diff": { "preview": "@@ -1 +1 @@\n-a\n+b", "truncated": false } }] }],
        }))
        .unwrap();
        let d = approval_detail(&enrich_approval_from_turns(&a, &[turn]));
        assert_eq!(d.title, "Allow editing index.ts?");
        assert_eq!(d.target_path.as_deref(), Some("src/index.ts"));
        assert!(d.code_preview.unwrap().code.contains("+b"));
    }
}
