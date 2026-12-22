//! A `noop-orch` team command an agent ran in its shell, read from its output
//! (`team-command.ts`), and the transcript's `renderTeamCommand` (`TeamCommandCard.tsx`).

use gpui::{AnyElement, App, FontWeight, IntoElement, ParentElement, SharedString, Styled, div, prelude::*};
use noop_client::protocol::{Item, ItemBody, Party, Team, TeamMessage};
use regex::Regex;
use serde_json::{Map, Value};

use crate::{
    theme::TextSize as _,
    sidebar::team_sender_name,
    theme::{self, RADIUS_MD, hex, zpx},
    transcript as model,
    transcript_view::CommandView,
};

#[derive(Clone, Debug, PartialEq)]
pub enum Receipt {
    Message { message_id: String },
    Recruit { name: String, failed: bool, last_error: Option<String> },
}

#[derive(Clone, Debug, PartialEq)]
pub struct TeamCommandRead {
    pub receipts: Vec<Receipt>,
    /// A failed send/reply/done/decline/recruit that printed no receipt: (subcommand, reason).
    pub failure: Option<(String, String)>,
    /// The command is one `noop-orch` call and nothing else.
    pub single: bool,
}

/// The `key=value` pairs of one receipt line, or `None` when it is not one.
fn parse_pairs(line: &str) -> Option<Map<String, Value>> {
    let pairs = Regex::new(r#"([0-9A-Za-z_]+)=("(?:[^"\\]|\\.)*"|\S+)"#).unwrap();
    let mut out = Map::new();
    for c in pairs.captures_iter(line) {
        let raw = &c[2];
        let value = if raw.starts_with('"') { serde_json::from_str::<String>(raw).ok()? } else { raw.to_string() };
        out.insert(c[1].to_string(), Value::String(value));
    }
    Some(out)
}

fn to_receipt(result: &Map<String, Value>) -> Option<Receipt> {
    // `inbox` rows also carry a messageId, but always with `from`.
    if let Some(id) = result.get("messageId").and_then(Value::as_str)
        && !result.contains_key("from")
    {
        return Some(Receipt::Message { message_id: id.to_string() });
    }
    let state = result.get("state").and_then(Value::as_str);
    match (result.get("name").and_then(Value::as_str), result.get("team").and_then(Value::as_str), state) {
        (Some(name), Some(_), Some("ready" | "failed")) => Some(Receipt::Recruit {
            name: name.to_string(),
            failed: state == Some("failed"),
            last_error: result.get("lastError").and_then(Value::as_str).map(str::to_string),
        }),
        _ => None,
    }
}

/// Every send/reply/done/decline/recruit receipt in a command's output, in order.
pub fn extract_receipts(output: &str) -> Vec<Receipt> {
    let pair_line = Regex::new(r"^(messageId|name)=").unwrap();
    output
        .split('\n')
        .filter_map(|raw| {
            let line = raw.trim();
            let result = if line.starts_with('{') {
                let body: Value = serde_json::from_str(line).ok()?;
                (body.get("ok") == Some(&Value::Bool(true))).then(|| body.get("result")?.as_object().cloned()).flatten()?
            } else if pair_line.is_match(line) {
                parse_pairs(line)?
            } else {
                return None;
            };
            to_receipt(&result)
        })
        .collect()
}

/// Drops heredoc bodies (`<<[-] ['"]TAG['"] ... \n TAG`), as the TS backreference regex does.
fn strip_heredocs(text: &str) -> String {
    let open = Regex::new(r#"<<-?\s*(['"]?)([0-9A-Za-z_]+)(['"]?)[^\n]*\n"#).unwrap();
    let mut text = text.to_string();
    let mut from = 0;
    while let Some(c) = open.captures_at(&text, from) {
        let whole = c.get(0).unwrap();
        let (start, body) = (whole.start(), whole.end());
        if c[1] != c[3] {
            from = start + 2;
            continue;
        }
        let tag = c[2].to_string();
        let bytes = text.as_bytes();
        let mut end = None;
        for i in body..text.len() {
            if bytes[i] != b'\n' {
                continue;
            }
            let mut j = i + 1;
            while j < text.len() && bytes[j].is_ascii_whitespace() {
                j += 1;
            }
            if !text[j..].starts_with(&tag) {
                continue;
            }
            let mut k = j + tag.len();
            while k < text.len() && matches!(bytes[k], b' ' | b'\t') {
                k += 1;
            }
            if k == text.len() || bytes[k] == b'\n' {
                end = Some(k);
                break;
            }
        }
        match end {
            Some(end) => {
                text.replace_range(start..end, "");
                from = start;
            }
            None => from = start + 2,
        }
    }
    text
}

/// Whether the command is one `noop-orch` call and nothing else: heredoc bodies and quoted
/// text are dropped, then any chain, pipe, separator or other substitution left means it
/// does more.
pub fn is_single_noop_orch_call(command: &str) -> bool {
    let text = command.trim();
    if !Regex::new(r"^(\S*/)?noop-orch\s").unwrap().is_match(text) {
        return false;
    }
    let bare = strip_heredocs(text).replace("\\\n", " ");
    let bare = Regex::new(r#"(?s)"(?:[^"\\]|\\.)*"|'[^']*'"#).unwrap().replace_all(&bare, "");
    !Regex::new(r"[;&|\n`]|\$\(").unwrap().is_match(&bare)
}

/// What a shell command did on the team, or `None` when it shows nothing.
pub fn read_team_command(command: &str, output: &str, status: &str) -> Option<TeamCommandRead> {
    if !command.contains("noop-orch") {
        return None;
    }
    let receipts = extract_receipts(output);
    if !receipts.is_empty() {
        return Some(TeamCommandRead { receipts, failure: None, single: is_single_noop_orch_call(command) });
    }
    if status != "failed" {
        return None;
    }
    let subcommand = Regex::new(r"noop-orch\s+(send|reply|done|decline|recruit)(?-u:\b)").unwrap().captures(command)?[1].to_string();
    let reason = output.split('\n').map(str::trim).filter(|l| !l.is_empty()).last().unwrap_or("The command failed").to_string();
    Some(TeamCommandRead { receipts: Vec::new(), failure: Some((subcommand, reason)), single: false })
}

/// `transcriptCommand`: (command, output, status) of a command execution or a bash tool call.
fn transcript_command(item: &Item) -> Option<(String, String, &'static str)> {
    let (command, output) = match &item.body {
        ItemBody::CommandExecution(c) => {
            (model::unwrap_login_shell_command(&c.command), c.output.as_ref().map(|o| o.preview.clone()).unwrap_or_default())
        }
        ItemBody::ToolCall(tool) => {
            let info = model::extract_tool_command_info(tool).filter(|i| i.language == "bash")?;
            (info.command, model::extract_tool_plain_output(tool))
        }
        _ => return None,
    };
    let status = if model::is_active(item) {
        "running"
    } else if model::is_interrupted(item) {
        "interrupted"
    } else if model::is_failed(item) {
        "failed"
    } else {
        "succeeded"
    };
    Some((command, output, status))
}

fn subcommand_label(subcommand: &str) -> String {
    match subcommand {
        "send" => "Send",
        "reply" => "Reply",
        "done" => "Done",
        "decline" => "Decline",
        "recruit" => "Recruit",
        other => other,
    }
    .to_string()
}

fn kind_label(kind: &str) -> &'static str {
    match kind {
        "assignment" => "Task",
        "question" => "Question",
        "done" => "Done",
        "decline" => "Decline",
        "escalation" => "Escalation",
        _ => "Message",
    }
}

/// `renderTeamCommand`: one quiet row per team message and a card per recruit a `noop-orch`
/// call produced; `None` (the generic row) when there is nothing to show or a message is no
/// longer known. Message rows fold with the turn's work once it settles.
pub fn render_team_command(item: &Item, messages: &[TeamMessage], parties: &[Party], teams: &[Team], cx: &App) -> Option<CommandView> {
    let (command, output, status) = transcript_command(item)?;
    let read = read_team_command(&command, &output, status)?;
    if let Some((subcommand, reason)) = &read.failure {
        return Some(CommandView {
            node: command_card(&item.item_id, format!("{} failed", subcommand_label(subcommand)), Some(reason.clone()), cx),
            replaces_row: false,
            folds_when_settled: false,
        });
    }
    let mut cards = Vec::new();
    let mut missing = false;
    for (index, receipt) in read.receipts.iter().enumerate() {
        match receipt {
            Receipt::Message { message_id } => {
                let Some(message) = messages.iter().find(|m| &m.message_id == message_id) else {
                    missing = true;
                    continue;
                };
                let team_parties: Vec<Party> = parties.iter().filter(|p| p.team_id == message.team_id).cloned().collect();
                // An ended team clears pendingFor, so its delivery state is unknown.
                let ended = teams.iter().any(|t| t.team_id == message.team_id && t.ended_at.is_some());
                let to = if message.to == "team" { "team".to_string() } else { team_sender_name(&message.to, &team_parties) };
                let title = format!("{} to {to}", if message.reply_to.is_some() { "Reply" } else { kind_label(&message.kind) });
                let pending = (!ended && !message.pending_for.is_empty()).then(|| {
                    let names: Vec<String> = message.pending_for.iter().map(|n| team_sender_name(n, &team_parties)).collect();
                    format!("Not delivered yet: {}", names.join(", "))
                });
                cards.push(message_row(message, title, pending, cx));
            }
            Receipt::Recruit { name, failed, last_error } => {
                let title = if *failed { format!("Recruit {name} failed") } else { format!("Recruited {name}") };
                let failure = failed.then(|| last_error.clone().unwrap_or_else(|| "The member could not start.".into()));
                cards.push(command_card(&format!("{}-recruit-{index}", item.item_id), title, failure, cx));
            }
        }
    }
    if cards.is_empty() {
        return None;
    }
    Some(CommandView {
        node: div().flex().flex_col().gap_1p5().children(cards).into_any_element(),
        replaces_row: read.single && !missing,
        folds_when_settled: read.receipts.iter().all(|r| matches!(r, Receipt::Message { .. })),
    })
}

/// `TeamMessageRow`: "Reply to X · first line" in one muted line; the full text is its tooltip.
fn message_row(message: &TeamMessage, title: String, pending: Option<String>, cx: &App) -> AnyElement {
    let t = theme::active(cx);
    let first_line = message.body.trim_start().split('\n').next().unwrap_or("").to_string();
    let body = SharedString::from(message.body.clone());
    div()
        .id(SharedString::from(format!("team-command-row-{}", message.message_id)))
        .flex()
        .flex_row()
        .min_w_0()
        .items_center()
        .gap_2()
        .t_sm()
        .text_color(hex(t.muted))
        .child(crate::assets::icon("send").size(zpx(14.)).flex_none())
        .child(div().flex_none().font_weight(FontWeight::MEDIUM).text_color(hex(t.text).opacity(0.8)).child(title))
        .when(!first_line.is_empty(), |d| {
            d.child(div().min_w_0().flex_1().overflow_hidden().whitespace_nowrap().text_ellipsis().child(format!("· {first_line}")))
        })
        .when_some(pending, |d, pending| d.child(div().flex_none().t_xs().child(pending)))
        .tooltip(move |window, cx| gpui_component::tooltip::Tooltip::new(body.clone()).build(window, cx))
        .into_any_element()
}

/// `TeamCommandCard`: a recruit, or a failed `noop-orch` call, as a bordered card.
fn command_card(key: &str, title: String, failure: Option<String>, cx: &App) -> AnyElement {
    let t = theme::active(cx);
    let danger = hex(t.danger);
    div()
        .id(SharedString::from(format!("team-command-card-{key}")))
        .min_w_0()
        .rounded(zpx(RADIUS_MD))
        .border_1()
        .border_color(hex(t.line_soft))
        .px_2p5()
        .py_1p5()
        .t_sm()
        .child(
            div()
                .flex()
                .flex_row()
                .min_w_0()
                .items_start()
                .gap_2()
                .child(crate::assets::icon("send").size(zpx(14.)).mt(zpx(5.)).flex_none().text_color(hex(t.muted)))
                .child(
                    div()
                        .min_w_0()
                        .overflow_hidden()
                        .whitespace_nowrap()
                        .text_ellipsis()
                        .line_height(zpx(24.))
                        .font_weight(FontWeight::MEDIUM)
                        .when(failure.is_some(), |d| d.text_color(danger))
                        .child(title),
                ),
        )
        .when_some(failure, |d, failure| d.child(div().mt_1().t_xs().text_color(danger).child(failure)))
        .into_any_element()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_receipts_and_single_calls() {
        let receipts = extract_receipts(
            "messageId=msg-1 to=leader\nNext: wait\n{\"ok\":true,\"result\":{\"name\":\"ada\",\"team\":\"t1\",\"state\":\"failed\",\"lastError\":\"no auth\"}}\nmessageId=msg-2 from=leader",
        );
        assert_eq!(
            receipts,
            vec![
                Receipt::Message { message_id: "msg-1".into() },
                Receipt::Recruit { name: "ada".into(), failed: true, last_error: Some("no auth".into()) },
            ]
        );
        assert!(is_single_noop_orch_call("noop-orch send --to leader --body \"a; b && c\""));
        assert!(is_single_noop_orch_call("noop-orch send --body-file - <<'EOF'\nhello; | world\nEOF"));
        assert!(!is_single_noop_orch_call("cd x && noop-orch send --body hi"));
        assert!(!is_single_noop_orch_call("noop-orch send --body hi | tee log"));
        let failed = read_team_command("noop-orch reply --id m --body x", "\nError: no such message\n", "failed").unwrap();
        assert_eq!(failed.failure, Some(("reply".into(), "Error: no such message".into())));
        assert_eq!(read_team_command("noop-orch reply --id m", "", "succeeded"), None);
    }
}
