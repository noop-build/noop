//! Expected values come from `packages/unified-chat-ui/src/activity-model.test.ts`;
//! each test names the TS test it mirrors.

use noop_client::protocol::{AgentError, Item, Turn};
use serde_json::{Value, json};

use super::*;

fn item(value: Value) -> Item {
    serde_json::from_value(value).expect("item decodes")
}

/// `makeToolCall` in the TS test.
fn tool(name: &str, extra: Value) -> Item {
    let mut value = json!({
        "itemId": format!("item-{name}"),
        "turnId": "turn-1",
        "type": "toolCall",
        "status": "completed",
        "visibility": "developer",
        "toolCallKind": "dynamic",
        "tool": { "name": name },
    });
    if let Value::Object(extra) = extra {
        for (k, v) in extra {
            value[k] = v;
        }
    }
    item(value)
}

fn refs(items: &[Item]) -> Vec<&Item> {
    items.iter().collect()
}

fn user(id: &str, text: &str) -> Item {
    item(json!({
        "itemId": id, "turnId": "turn-1", "type": "userMessage", "status": "completed",
        "visibility": "user", "content": [{ "type": "text", "text": text }],
    }))
}

fn agent(id: &str, text: &str, phase: &str) -> Item {
    item(json!({
        "itemId": id, "turnId": "turn-1", "type": "agentMessage", "status": "completed",
        "visibility": "user", "phase": phase, "text": text,
    }))
}

fn reasoning(id: &str, summary: &[&str]) -> Item {
    item(json!({
        "itemId": id, "turnId": "turn-1", "type": "reasoning", "status": "completed",
        "visibility": "developer", "summary": summary, "content": [],
    }))
}

fn segment_ids(segments: &[Segment]) -> Vec<String> {
    segments
        .iter()
        .map(|s| match s {
            Segment::Item(i) => i.item_id.clone(),
            Segment::Activity { items, .. } => {
                format!("[{}]", items.iter().map(|i| i.item_id.as_str()).collect::<Vec<_>>().join(","))
            }
        })
        .collect()
}

#[test]
fn shows_each_successful_skill_read_once() {
    let read = tool("readToolCall", json!({"arguments":{"path":"/skills/triage/SKILL.md"}}));
    assert_eq!(activity_row_title(&read), "Loaded skill triage");
    let items = [
        read,
        tool("Read", json!({"arguments":{"file_path":r"C:\skills\triage\SKILL.md"}})),
        tool("Skill", json!({"arguments":{"skill":"review"}})),
        tool("skills_list", json!({"arguments":{"category":"testing"}})),
        tool("globToolCall", json!({"arguments":{"path":"/skills/other/SKILL.md"}})),
        tool("read_file", json!({"arguments":{"path":"/skills/docs/README.md"}})),
        tool("skill_view", json!({"arguments":{"name":"draft"}, "status":"inProgress"})),
        tool("skill_view", json!({"arguments":{"name":"draft"}, "status":"interrupted"})),
        tool("skill_view", json!({"arguments":{"name":"draft"}, "output":{"success":false}})),
    ];
    assert_eq!(loaded_skills(&refs(&items)), ["triage", "review"]);
}

// "unwraps login shell wrappers cleanly"
#[test]
fn unwraps_login_shell_wrappers() {
    assert_eq!(unwrap_login_shell_command("/bin/zsh -lc \"pnpm test --run\""), "pnpm test --run");
    assert_eq!(unwrap_login_shell_command("/bin/bash -c 'git status -sb'"), "git status -sb");
    assert_eq!(unwrap_login_shell_command("npm run build"), "npm run build");
}

// "classifies granular tool categories across Codex, Claude, OpenCode, Pi, and Hermes"
#[test]
fn classifies_tool_categories() {
    let cases = [
        ("Read", "read"),
        ("read_file", "read"),
        ("Grep", "search"),
        ("search_files", "search"),
        ("ls", "listFiles"),
        ("execute_code", "command"),
        ("MultiEdit", "fileChange"),
        ("TodoWrite", "todoList"),
        ("update_plan", "todoList"),
        ("AskUserQuestion", "question"),
        ("delegate_task", "subagent"),
        ("WebFetch", "webSearch"),
        ("browser_navigate", "browser"),
    ];
    for (name, expected) in cases {
        assert_eq!(classify(&tool(name, json!({}))).as_str(), expected, "{name}");
    }
    let mcp = tool("mcp__github__list_issues", json!({ "toolCallKind": "mcp" }));
    assert_eq!(classify(&mcp), Category::Mcp);
}

// "narrows shell commands driving browser CLIs to browser category"
#[test]
fn browser_shell_commands_are_browser() {
    let cmd = item(json!({
        "itemId": "cmd-1", "turnId": "turn-1", "type": "commandExecution", "status": "completed",
        "visibility": "developer", "source": "agent", "command": "/bin/zsh -lc \"orca browser snapshot\"",
        "actions": [],
    }));
    assert_eq!(classify(&cmd), Category::Browser);
}

// "renders natural-language run sentences in first-use order and keeps raw commands out of the title"
#[test]
fn run_sentences_in_first_use_order() {
    let lone = tool("bash", json!({ "arguments": { "command": "/bin/zsh -lc \"pnpm test\"" } }));
    assert_eq!(build_run_sentence(&[&lone], false), "Ran 1 command");
    assert_eq!(build_run_sentence(&[&lone], true), "Running 1 command");
    let multi = [
        tool("Read", json!({ "arguments": { "file_path": "/a/b.ts" } })),
        tool("read_file", json!({ "arguments": { "path": "/a/c.ts" } })),
        tool("Grep", json!({ "arguments": { "pattern": "foo" } })),
        tool("Edit", json!({ "arguments": { "file_path": "/a/b.ts", "old_string": "x", "new_string": "y" } })),
    ];
    assert_eq!(build_run_sentence(&refs(&multi), true), "Reading 2 files, searching for foo, and editing b.ts");
    assert_eq!(build_run_sentence(&refs(&multi), false), "Read 2 files, searched for foo, and edited b.ts");
}

// "names targets when a run is a single category"
#[test]
fn names_targets_in_single_category_runs() {
    let reads = [
        tool("Read", json!({ "arguments": { "file_path": "/r/runtime-host.ts" } })),
        tool("Read", json!({ "arguments": { "file_path": "/r/a.ts" } })),
        tool("Read", json!({ "arguments": { "file_path": "/r/b.ts" } })),
    ];
    assert_eq!(build_run_sentence(&refs(&reads), false), "Read runtime-host.ts and 2 other files");
    assert_eq!(build_run_sentence(&refs(&reads[..1]), false), "Read runtime-host.ts");
    let grep = |pattern: &str| build_run_sentence(&[&tool("Grep", json!({ "arguments": { "pattern": pattern } }))], false);
    assert_eq!(grep("resubscribe"), "Searched for resubscribe");
    assert_eq!(grep("setState\\('running'\\)"), "Searched for setState('running')");
    assert_eq!(grep("foo|bar.*baz"), "Searched 1 time");
}

// "prefers a Bash description over the raw command"
#[test]
fn prefers_bash_description() {
    let described =
        tool("Bash", json!({ "arguments": { "command": "pnpm --filter x test", "description": "Run unit tests" } }));
    assert_eq!(build_run_sentence(&[&described], false), "Run unit tests");
    let read = tool("Read", json!({ "arguments": { "file_path": "/r/a.ts" } }));
    assert_eq!(build_run_sentence(&[&read, &described], false), "Read a.ts and ran 1 command");
}

// "uses honest failure verbs and distinguishes interrupted from failed"
#[test]
fn failure_verbs_and_interrupted() {
    let failed_read = tool("Read", json!({ "status": "failed", "arguments": { "file_path": "/src/missing.ts" } }));
    let label = describe_activity(&failed_read);
    assert_eq!(label.verb, "Tried to read");
    assert_eq!(label.target(), Some("missing.ts"));
    assert!(is_failed(&failed_read));
    let interrupted = tool("bash", json!({ "status": "interrupted", "arguments": { "command": "sleep 30" } }));
    assert!(is_interrupted(&interrupted));
    assert!(!is_failed(&interrupted));
}

// "parses MCP server/tool identity"
#[test]
fn parses_mcp_identity() {
    let mcp = tool("mcp__linear__create_issue", json!({ "toolCallKind": "mcp", "arguments": { "title": "Fix stream" } }));
    let ItemBody::ToolCall(call) = &mcp.body else { panic!("toolCall") };
    assert_eq!(
        parse_mcp_tool_identity(call),
        Some(McpIdentity { server: "linear".into(), tool: "create_issue".into() })
    );
}

// "normalizes TodoWrite, update_plan, and Hermes todo checklists"
#[test]
fn normalizes_task_lists() {
    let todo = tool(
        "TodoWrite",
        json!({ "arguments": { "todos": [
            { "content": "Audit Orca native-chat", "status": "completed" },
            { "content": "Align tool icons", "status": "in_progress", "activeForm": "Aligning tool icons" },
            { "content": "Run tests", "status": "pending" },
        ] } }),
    );
    let ItemBody::ToolCall(call) = &todo.body else { panic!() };
    let list = extract_task_list(call).unwrap();
    assert_eq!(list.tasks.len(), 3);
    assert_eq!(list.tasks[1].active_form.as_deref(), Some("Aligning tool icons"));

    let plan = tool(
        "update_plan",
        json!({ "arguments": { "explanation": "Refining diff cards", "plan": [
            { "step": "Parse MultiEdit", "status": "completed" },
            { "step": "Render TurnDiffRollup", "status": "inProgress" },
        ] } }),
    );
    let ItemBody::ToolCall(call) = &plan.body else { panic!() };
    let list = extract_task_list(call).unwrap();
    assert_eq!(list.explanation.as_deref(), Some("Refining diff cards"));
    assert_eq!(list.tasks[1].status, TaskStatus::InProgress);
}

// "normalizes Edit, MultiEdit, Write, apply_patch, and ACP structured diff blocks"
#[test]
fn normalizes_edit_files() {
    let camel = tool(
        "edit",
        json!({ "arguments": { "path": "src/calc.ts", "oldText": "const a = 1\nreturn a", "newText": "const a = 2\nreturn a" } }),
    );
    let files = extract_edit_files(&camel);
    assert_eq!(files.len(), 1);
    assert_eq!((files[0].added, files[0].removed), (1, 1));

    let multi = tool(
        "MultiEdit",
        json!({ "arguments": { "file_path": "src/app.tsx", "edits": [
            { "old_string": "foo()", "new_string": "bar()" },
            { "old_string": "baz()", "new_string": "qux()" },
        ] } }),
    );
    assert!(extract_edit_files(&multi)[0].lines.iter().any(|l| l.kind == DiffKind::Gap));

    let acp = tool(
        "patch",
        json!({ "output": { "success": true, "content": [
            { "type": "data", "value": { "type": "diff", "path": "src/hermes.ts", "oldText": "oldLine", "newText": "newLine1\nnewLine2" } },
            { "type": "text", "text": "patch completed for src/hermes.ts" },
        ] } }),
    );
    let files = extract_edit_files(&acp);
    assert_eq!(files[0].path, "src/hermes.ts");
    assert_eq!((files[0].added, files[0].removed), (2, 1));

    let begin = tool(
        "apply_patch",
        json!({ "arguments": { "patch": "*** Begin Patch\n*** Add File: src/new.ts\n+export const ok = true\n*** End Patch" } }),
    );
    let files = extract_edit_files(&begin);
    assert_eq!(files[0].change_kind, EditKind::Added);
    assert_eq!(files[0].added, 1);
}

// Not in the TS test: a fileChange item's unified diff (the native fileChange card).
#[test]
fn parses_file_change_unified_diff() {
    let change = item(json!({
        "itemId": "f-1", "turnId": "turn-1", "type": "fileChange", "status": "completed", "visibility": "user",
        "changes": [{
            "path": { "workspaceRef": "w", "relativePath": "src/a.ts" }, "changeKind": "update",
            "diff": { "preview": "@@ -1,2 +1,2 @@\n-const a = 1\n+const a = 2\n return a\n", "truncated": false },
        }],
    }));
    let files = extract_edit_files(&change);
    assert_eq!(files[0].path, "src/a.ts");
    assert_eq!((files[0].added, files[0].removed), (1, 1));
    assert_eq!(files[0].lines[0].old, Some(1));
    assert_eq!(files[0].lines[2].kind, DiffKind::Context);
    assert_eq!(describe_activity(&change).verb, "Edited");
}

// "detects pull requests opened by gh pr create and viewed raster images" (the image half;
// the PR card is not ported)
#[test]
fn viewed_raster_images() {
    let read = tool("read_file", json!({ "arguments": { "path": "/tmp/screenshot.png" } }));
    let images = extract_viewed_images(&[&read]);
    assert_eq!(images.len(), 1);
    assert_eq!(images[0].src, "file:///tmp/screenshot.png");
    assert_eq!(images[0].alt, "screenshot.png");
}

// "computes Working/Worked for Xm Ys status"
#[test]
fn working_status_labels() {
    assert_eq!(format_turn_duration(7.0), "7s");
    assert_eq!(format_turn_duration(75.0), "1m 15s");
    assert_eq!(format_turn_duration(3665.0), "1h 1m 5s");

    let read = tool("Read", json!({ "status": "inProgress", "arguments": { "file_path": "/repo/package.json" } }));
    let live = Turn {
        turn_id: "t".into(),
        status: "inProgress".into(),
        started_at: Some("2026-11-12T02:00:00.000Z".into()),
        ..Default::default()
    };
    let now = parse_iso_ms("2026-11-12T02:00:12.000Z").unwrap();
    let status = describe_turn_working_status(&live, &[&read], now);
    assert_eq!(status.label, "Working for 12s");
    assert_eq!(status.live_activity_text.as_deref(), Some("Reading package.json"));

    let settled = Turn { status: "completed".into(), duration_ms: Some(83_000.0), ..Default::default() };
    assert_eq!(describe_turn_working_status(&settled, &[], 0).label, "Worked for 1m 23s");
    let interrupted = Turn { status: "interrupted".into(), duration_ms: Some(9_000.0), ..Default::default() };
    assert_eq!(describe_turn_working_status(&interrupted, &[], 0).label, "Interrupted after 9s");
}

// "folds commentary and tool calls behind Worked for, drops settled reasoning text, and keeps the final summary visible"
#[test]
fn folds_settled_turn() {
    let thought = item(json!({
        "itemId": "r-1", "turnId": "turn-1", "type": "reasoning", "status": "completed", "visibility": "developer",
        "summary": [], "content": ["Checking scripts field..."],
    }));
    let items = [
        user("u-1", "Inspect and fix the bug"),
        agent("m-1", "I will inspect package.json first.", "commentary"),
        thought,
        tool("Read", json!({ "arguments": { "file_path": "/repo/package.json" } })),
        agent("m-2", "Found the issue, applying edit now.", "commentary"),
        tool(
            "Edit",
            json!({ "itemId": "edit", "arguments": { "file_path": "/repo/package.json", "old_string": "\"a\": 1", "new_string": "\"a\": 2" } }),
        ),
        agent("m-3", "Fixed the configuration in package.json and verified.", "final"),
    ];
    let live = build_turn_fold_layout(&refs(&items), "inProgress", false);
    assert!(!live.can_fold);
    assert!(live.folded.iter().all(|f| !f));

    let settled = build_turn_fold_layout(&refs(&items), "completed", false);
    assert!(settled.can_fold);
    assert_eq!(settled.folded.iter().filter(|f| **f).count(), 4);
    assert!(settled.chronological.iter().all(|s| !matches!(s, Segment::Item(i) if i.kind == "reasoning")));
    let visible: Vec<&Segment> =
        settled.chronological.iter().zip(&settled.folded).filter(|(_, f)| !**f).map(|(s, _)| s).collect();
    assert_eq!(visible.len(), 1);
    assert!(matches!(visible[0], Segment::Item(i) if i.item_id == "m-3"));
}

// "keeps a steer in place with the answer before it visible once settled"
#[test]
fn keeps_steer_and_prior_answer_visible() {
    let items = [
        user("u-1", "Review the session bridge"),
        agent("m-1", "Looking at the bridge first.", "final"),
        tool("Read", json!({ "arguments": { "file_path": "/repo/a.ts" } })),
        agent("m-2", "Full review with a call-site table.", "final"),
        user("u-2", "Also cover the retry path"),
        agent("m-3", "Retry path covered.", "final"),
    ];
    let layout = build_turn_fold_layout(&refs(&items), "completed", false);
    assert_eq!(segment_ids(&layout.user), ["u-1"]);
    let visible: Vec<String> = layout
        .chronological
        .iter()
        .zip(&layout.folded)
        .filter(|(_, f)| !**f)
        .map(|(s, _)| segment_ids(std::slice::from_ref(s)).remove(0))
        .collect();
    assert_eq!(visible, ["m-2", "u-2", "m-3"]);
    assert_eq!(layout.folded.iter().filter(|f| **f).count(), 2);
}

fn error(message: &str, code: &str) -> AgentError {
    AgentError { code: code.into(), message: message.into(), retryable: false }
}

const MODEL_NOT_FOUND: &str = r#"{"type":"error","status":400,"error":{"type":"invalid_request_error","message":"The 'gpt-6.1-sol' model is not supported when using Codex with a ChatGPT account.","code":"model_not_found"}}"#;

// "renders model_not_found as one readable, actionable error"
#[test]
fn model_not_found_error() {
    let p = describe_turn_error(&error(MODEL_NOT_FOUND, "provider_error"));
    assert_eq!(p.title, "Model not available for this account");
    assert_eq!(p.message, "The 'gpt-6.1-sol' model is not supported when using Codex with a ChatGPT account.");
    assert_eq!(p.code, "model_not_found");
    assert!(p.hint.is_some());
}

// "keeps plain provider errors as-is"
#[test]
fn plain_provider_error() {
    let p = describe_turn_error(&error("stream disconnected", "provider_error"));
    assert_eq!(p.title, "Turn failed");
    assert_eq!(p.message, "stream disconnected");
    assert!(p.hint.is_none());
}

// "hides empty stopped turns but keeps stopped turns with content or errors"
#[test]
fn empty_stopped_turns() {
    let turn = |status: &str, items: Vec<Item>| Turn { status: status.into(), items, ..Default::default() };
    assert!(is_empty_stopped_turn(&turn("interrupted", vec![])));
    assert!(!is_empty_stopped_turn(&turn("failed", vec![])));
    assert!(!is_empty_stopped_turn(&turn("interrupted", vec![tool("x", json!({}))])));
}

// "extracts the latest closed bold header from a reasoning summary"
#[test]
fn reasoning_headers() {
    let header = |parts: &[&str]| extract_reasoning_header(&parts.iter().map(|s| s.to_string()).collect::<Vec<_>>());
    assert_eq!(header(&["**Inspecting repository**\n\nLooking at files.", "More prose."]).as_deref(), Some("Inspecting repository"));
    assert_eq!(header(&["**Old**\n\nx", "**Planning tests**"]).as_deref(), Some("Planning tests"));
    assert_eq!(header(&["**Old**", "**Plann"]), None);
    assert_eq!(header(&["no header here"]), None);
}

// "splits activity runs on a reasoning header and titles the next run with it"
#[test]
fn reasoning_header_titles_next_run() {
    let items = [
        reasoning("r1", &["**Inspecting repository**\n\nprose"]),
        tool("Read", json!({ "itemId": "a", "arguments": { "file_path": "/a.ts" } })),
        reasoning("r2", &["no header"]),
        tool("Read", json!({ "itemId": "b", "arguments": { "file_path": "/b.ts" } })),
        reasoning("r3", &["**Running tests**"]),
        tool("Bash", json!({ "itemId": "c", "arguments": { "command": "pnpm test" } })),
    ];
    let segments = group_turn_segments(&refs(&items));
    let shape: Vec<(Option<String>, Vec<String>)> = segments
        .iter()
        .map(|s| match s {
            Segment::Activity { items, intent } => (intent.clone(), items.iter().map(|i| i.item_id.clone()).collect()),
            Segment::Item(_) => panic!("only activity segments"),
        })
        .collect();
    assert_eq!(
        shape,
        [
            (Some("Inspecting repository".to_string()), vec!["a".to_string(), "b".to_string()]),
            (Some("Running tests".to_string()), vec!["c".to_string()]),
        ]
    );
}

// "titles a run with the activeForm of the in-progress task"
#[test]
fn active_form_titles_run() {
    let items = [
        tool(
            "TodoWrite",
            json!({ "itemId": "todo", "arguments": { "todos": [
                { "content": "Run tests", "status": "in_progress", "activeForm": "Running tests" },
            ] } }),
        ),
        tool("Bash", json!({ "itemId": "c", "arguments": { "command": "pnpm test" } })),
    ];
    let segments = group_turn_segments(&refs(&items));
    assert!(matches!(&segments[0], Segment::Activity { intent: Some(i), .. } if i == "Running tests"));
}

// "drops the canned Codex review-abort notice only when the turn failed"
#[test]
fn drops_review_abort_notice_on_failure() {
    let notice = agent("msg-1", "Review was interrupted. Please re-run /review and wait for it to complete.", "final");
    let failed = Turn {
        status: "failed".into(),
        items: vec![notice.clone()],
        error: Some(error(MODEL_NOT_FOUND, "provider_error")),
        ..Default::default()
    };
    assert!(turn_render_items(&failed).is_empty());
    let completed = Turn { status: "completed".into(), items: vec![notice], ..Default::default() };
    assert_eq!(turn_render_items(&completed).len(), 1);
}

// Native-only checks of the item decoder: unknown types and malformed bodies keep their base.
#[test]
fn unknown_items_keep_their_base() {
    let unknown = item(json!({ "itemId": "x", "turnId": "t", "type": "futureThing", "status": "completed" }));
    assert_eq!(unknown.kind, "futureThing");
    assert!(matches!(unknown.body, ItemBody::Unknown));
    let malformed = item(json!({ "itemId": "y", "turnId": "t", "type": "agentMessage", "text": 42 }));
    assert_eq!(malformed.kind, "agentMessage");
    assert!(matches!(malformed.body, ItemBody::Unknown));
}

// `quietReplyIndex` (team-message.ts): a team turn's NO_REPLY is hidden; a user turn's is not.
#[test]
fn quiet_reply_hidden_only_in_team_turns() {
    let batch = user("u", "──── Noop team messages · 1 for Designer ────\nTeam: leader = Lead (x)");
    let quiet = agent("m", "NO_REPLY", "final");
    assert_eq!(quiet_reply_index(&[batch, quiet.clone()]), Some(1));
    assert_eq!(quiet_reply_index(&[user("u", "hi there"), quiet]), None);
}

#[test]
fn format_duration_matches_js() {
    assert_eq!(format_duration(450.0), "450ms");
    assert_eq!(format_duration(1250.0), "1.3s");
    assert_eq!(format_duration(1150.0), "1.1s");
    assert_eq!(format_duration(2000.0), "2s");
    assert_eq!(format_duration(75_000.0), "1m 15s");
}

// No TS test parses a batch; the fixture is what `formatTeamBatch` (orchestration-prompts.ts)
// writes, and the rules are `parseTeamMessages`'s.
#[test]
fn parses_team_batch_message_ids() {
    let batch = "──── Noop team messages · 2 for leader ────\nTeam: leader = Ada (codex, working) · Bob (claude, idle)\n\n[1] From Bob · to you · done msg-1a\nAll green.\n\n[2] From the user · the team channel · mentions nobody · message msg-2b\nThanks\n\nReply to one: noop-orch reply --id <message_id> --body \"...\"\nAnswer only a message that asks you something.\n────";
    assert_eq!(parse_team_message_ids(batch), Some(vec!["msg-1a".to_string(), "msg-2b".to_string()]));
    // A count that does not match the headers is not a batch.
    assert_eq!(parse_team_message_ids(&batch.replace("· 2 for", "· 3 for")), None);
    assert_eq!(parse_team_message_ids("hello"), None);
}
