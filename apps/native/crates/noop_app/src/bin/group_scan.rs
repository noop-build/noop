//! Group chat check against a live daemon, headless and read-only.
//!
//! noop_group_scan --out FILE [--socket PATH]
//!
//! For every team in `orchestration/snapshot`, compares what the native group view shows
//! (`DaemonHost::load_sidebar` → `group_model::group_rows` / `party_status_text`) with the
//! `GroupChatView.tsx` rules applied here, separately, to the raw snapshot JSON: parties
//! (leader first, then by `createdAt`) and their status text; messages filtered by team and
//! sorted by sequence; each message's author name (`teamSenderName`), kind label, targets
//! (`to !== 'team' ? [to] : mentions`), the "continued" rule and the pending line.
//! Writes a JSON report and exits non-zero on any difference.
//!
//! Sends only read requests: `initialize`, `sidebar/get`, `bot/list`, `orchestration/snapshot`,
//! `thread-recap/snapshot`, `thread/list` and `thread/read`.

use std::{path::PathBuf, rc::Rc};

use noop_client::host::{DaemonHost, Host, parse_iso_ms};
use noop_app::{group_model, sidebar::team_parties_in_order};
use serde_json::{Value, json};

fn s<'a>(v: &'a Value, k: &str) -> &'a str {
    v[k].as_str().unwrap_or("")
}

/// `teamSenderName`.
fn sender(address: &str, parties: &[&Value]) -> String {
    match address {
        "user" => "You".into(),
        "leader" => parties.iter().find(|p| s(p, "role") == "leader").map_or("Leader".into(), |p| s(p, "name").to_string()),
        other => other.to_string(),
    }
}

/// The TS rules over the raw snapshot: one team's parties and messages.
fn ts_team(snapshot: &Value, team: &Value) -> Value {
    let team_id = s(team, "teamId");
    let mut parties: Vec<&Value> =
        snapshot["parties"].as_array().into_iter().flatten().filter(|p| s(p, "teamId") == team_id).collect();
    parties.sort_by(|a, b| {
        if s(a, "role") == s(b, "role") {
            s(a, "createdAt").cmp(s(b, "createdAt"))
        } else if s(a, "role") == "leader" {
            std::cmp::Ordering::Less
        } else {
            std::cmp::Ordering::Greater
        }
    });
    let mut messages: Vec<&Value> =
        snapshot["messages"].as_array().into_iter().flatten().filter(|m| s(m, "teamId") == team_id).collect();
    messages.sort_by_key(|m| m["sequence"].as_u64().unwrap_or(0));
    let ended = !team["endedAt"].is_null();
    let party_rows: Vec<Value> = parties
        .iter()
        .map(|p| {
            let limited = p["limitedUntil"].as_str().filter(|u| !u.is_empty());
            let status = match limited {
                // The reset time is locale-formatted; compare the prefix only.
                Some(u) if parse_iso_ms(u).is_some() => Some("Hit limit · resets".to_string()),
                Some(_) => Some("Hit limit".to_string()),
                None if s(p, "role") == "member" => Some(
                    match s(p, "status") {
                        "not started" => "Not started",
                        "starting" => "Starting",
                        "working" => "Running",
                        "idle" => "Idle",
                        "failed" => "Failed",
                        "stopped" => "Stopped",
                        _ => "",
                    }
                    .to_string(),
                ),
                None => None,
            };
            json!({ "name": s(p, "name"), "role": s(p, "role"), "status": status,
                    "stoppable": !ended && s(p, "role") == "member" && s(p, "status") != "stopped" && s(p, "status") != "failed" })
        })
        .collect();
    let strs = |v: &Value| -> Vec<String> { v.as_array().into_iter().flatten().filter_map(|x| x.as_str().map(str::to_string)).collect() };
    let rows: Vec<Value> = messages
        .iter()
        .enumerate()
        .map(|(ix, m)| {
            let continued = ix > 0 && {
                let prev = messages[ix - 1];
                s(prev, "from") == s(m, "from")
                    && s(prev, "to") == s(m, "to")
                    && s(m, "kind") == "message"
                    && strs(&m["mentions"]).is_empty()
                    && match (parse_iso_ms(s(m, "createdAt")), parse_iso_ms(s(prev, "createdAt"))) {
                        (Some(a), Some(b)) => a - b < 120_000,
                        _ => false,
                    }
            };
            let targets: Vec<String> =
                if s(m, "to") != "team" { vec![s(m, "to").to_string()] } else { strs(&m["mentions"]) };
            let pending_for = strs(&m["pendingFor"]);
            let label = match s(m, "kind") {
                "assignment" => Some("Task"),
                "question" => Some("Question"),
                "done" => Some("Done"),
                "decline" => Some("Decline"),
                "escalation" => Some("Escalation"),
                _ => None,
            };
            json!({
                "sequence": m["sequence"],
                "author": sender(s(m, "from"), &parties),
                "kindLabel": label,
                "targets": targets.iter().map(|t| sender(t, &parties)).collect::<Vec<_>>(),
                "continued": continued,
                "pending": (!ended && !pending_for.is_empty())
                    .then(|| format!("Not delivered yet: {}", pending_for.iter().map(|p| sender(p, &parties)).collect::<Vec<_>>().join(", "))),
            })
        })
        .collect();
    json!({ "parties": party_rows, "messages": rows })
}

fn main() -> anyhow::Result<()> {
    let mut args = std::env::args().skip(1);
    let (mut out, mut socket): (Option<PathBuf>, Option<PathBuf>) = (None, None);
    while let Some(flag) = args.next() {
        let mut value = || args.next().ok_or_else(|| anyhow::anyhow!("{flag} needs a value"));
        match flag.as_str() {
            "--out" => out = Some(value()?.into()),
            "--socket" => socket = Some(value()?.into()),
            other => anyhow::bail!("unknown flag {other}"),
        }
    }
    let out = out.ok_or_else(|| anyhow::anyhow!("--out is required"))?;
    let socket = match socket {
        Some(path) => path,
        None => {
            let home = std::env::var_os("NOOP_HOME").filter(|v| !v.is_empty()).map(PathBuf::from);
            noop_client::socket_path_for_noop_home(home.as_deref())?
        }
    };
    let host = Rc::new(DaemonHost::connect(&socket)?);
    futures_lite::future::block_on(async {
        let data = host.load_sidebar().await?;
        let snapshot = host.request("orchestration/snapshot", json!({})).await?;
        let mut teams = Vec::new();
        let mut mismatches = 0usize;
        let (mut total_messages, mut total_parties) = (0usize, 0usize);
        for raw_team in snapshot["teams"].as_array().into_iter().flatten() {
            let team_id = s(raw_team, "teamId");
            let expected = ts_team(&snapshot, raw_team);
            let native = match data.teams.iter().find(|t| t.team_id == team_id) {
                Some(team) => {
                    let parties = team_parties_in_order(&data.parties, team_id);
                    let ended = team.ended_at.is_some();
                    let party_rows: Vec<Value> = parties
                        .iter()
                        .map(|p| {
                            let status = group_model::party_status_text(p, &|_| String::new()).map(|t| t.trim_end().to_string());
                            json!({ "name": p.name, "role": p.role, "status": status,
                                    "stoppable": !ended && group_model::is_stoppable_party(p) })
                        })
                        .collect();
                    let rows: Vec<Value> = group_model::group_rows(team, &parties, &data.team_messages)
                        .iter()
                        .map(|r| {
                            json!({ "sequence": r.message.sequence, "author": r.sender, "kindLabel": r.kind_label,
                                    "targets": r.targets, "continued": r.continued, "pending": r.pending })
                        })
                        .collect();
                    json!({ "parties": party_rows, "messages": rows })
                }
                None => json!(null),
            };
            let same = native == expected;
            if !same {
                mismatches += 1;
            }
            let count = expected["messages"].as_array().map_or(0, Vec::len);
            total_messages += count;
            total_parties += expected["parties"].as_array().map_or(0, Vec::len);
            let authors: std::collections::BTreeSet<String> =
                expected["messages"].as_array().into_iter().flatten().filter_map(|m| m["author"].as_str().map(str::to_string)).collect();
            let mut entry = json!({
                "teamId": team_id,
                "ended": !raw_team["endedAt"].is_null(),
                "messages": count,
                "authors": authors,
                "parties": expected["parties"],
                "match": same,
            });
            if !same {
                entry["expected"] = expected;
                entry["native"] = native;
            }
            teams.push(entry);
        }
        let report = json!({
            "socket": socket,
            "teams": teams.len(),
            "totalMessages": total_messages,
            "totalParties": total_parties,
            "mismatches": mismatches,
            "results": teams,
        });
        std::fs::write(&out, serde_json::to_string_pretty(&report)?)?;
        println!("teams {} messages {} parties {} mismatches {}", report["teams"], total_messages, total_parties, mismatches);
        anyhow::ensure!(mismatches == 0, "{mismatches} team(s) differ; see {}", out.display());
        Ok(())
    })
}
