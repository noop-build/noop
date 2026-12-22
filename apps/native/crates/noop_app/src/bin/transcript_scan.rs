//! Transcript coverage check and structure dump, headless and read-only.
//!
//! noop_transcript_scan scan --out DIR [--socket PATH] [--save-all]
//!     `thread/list` + `thread/read` for every thread, one at a time; counts every item type and nested union variant and whether
//!     it decoded to a known body or fell back to `Unknown`. Writes
//!     `coverage.json`, and the raw `thread/read` result of a few picked
//!     threads (the longest, ones holding file changes / tool calls, one per
//!     item type) under `DIR/threads/` (every thread with `--save-all`).
//! noop_transcript_scan structure --thread-file PATH [--now-ms MS]
//!     Prints `transcript::turn_structure` of every turn as JSON.
//!
//! Sends only `initialize`, `thread/list` and `thread/read`.

use std::{collections::BTreeMap, path::PathBuf};

use noop_client::{
    Client,
    protocol::{InputPart, Item, ItemBody, ToolContent, Turn},
};
use serde_json::{Value, json};

fn main() -> anyhow::Result<()> {
    let mut args = std::env::args().skip(1);
    let command = args.next().unwrap_or_default();
    let mut out: Option<PathBuf> = None;
    let mut socket: Option<PathBuf> = None;
    let mut thread_file: Option<PathBuf> = None;
    let mut now_ms: i64 = 0;
    let mut save_all = false;
    while let Some(flag) = args.next() {
        let mut value = || args.next().ok_or_else(|| anyhow::anyhow!("{flag} needs a value"));
        match flag.as_str() {
            "--out" => out = Some(value()?.into()),
            "--socket" => socket = Some(value()?.into()),
            "--thread-file" => thread_file = Some(value()?.into()),
            "--now-ms" => now_ms = value()?.parse()?,
            "--save-all" => save_all = true,
            other => anyhow::bail!("unknown flag {other}"),
        }
    }
    match command.as_str() {
        "scan" => scan(out.ok_or_else(|| anyhow::anyhow!("--out is required"))?, socket, save_all),
        "structure" => structure(thread_file.ok_or_else(|| anyhow::anyhow!("--thread-file is required"))?, now_ms),
        _ => anyhow::bail!("usage: noop_transcript_scan scan --out DIR | structure --thread-file PATH"),
    }
}

fn structure(file: PathBuf, now_ms: i64) -> anyhow::Result<()> {
    let mut value: Value = serde_json::from_str(&std::fs::read_to_string(file)?)?;
    if value.get("thread").is_some() {
        value = value["thread"].take();
    }
    let turns: Vec<Turn> = serde_json::from_value(value["turns"]["data"].take())?;
    let out: Vec<Value> = turns.iter().map(|t| noop_app::transcript::turn_structure(t, now_ms)).collect();
    println!("{}", serde_json::to_string_pretty(&out)?);
    Ok(())
}

#[derive(Default)]
struct Tally {
    total: usize,
    unknown: usize,
    threads: BTreeMap<String, usize>,
}

impl Tally {
    fn add(&mut self, known: bool, thread_id: &str) {
        self.total += 1;
        if !known {
            self.unknown += 1;
        }
        *self.threads.entry(thread_id.to_string()).or_default() += 1;
    }
}

fn scan(out: PathBuf, socket: Option<PathBuf>, save_all: bool) -> anyhow::Result<()> {
    let socket = match socket {
        Some(path) => path,
        None => {
            let home = std::env::var_os("NOOP_HOME").filter(|v| !v.is_empty()).map(PathBuf::from);
            noop_client::socket_path_for_noop_home(home.as_deref())?
        }
    };
    std::fs::create_dir_all(out.join("threads"))?;
    let (client, _notifications) = Client::connect_unix(&socket)?;
    futures_lite::future::block_on(async {
        client.initialize().await?;
        let ids = client.list_thread_ids().await?;
        // Raw results, so unknown fields survive into the saved files.
        let mut raw = Vec::with_capacity(ids.len());
        for id in &ids {
            raw.push((id.clone(), client.request("thread/read", json!({ "threadId": id })).await?));
        }

        let mut items: BTreeMap<String, Tally> = BTreeMap::new();
        let mut nested: BTreeMap<String, Tally> = BTreeMap::new();
        let mut turn_statuses: BTreeMap<String, usize> = BTreeMap::new();
        let mut turn_counts: Vec<(usize, String)> = Vec::new();
        let mut undecodable_turns = 0usize;
        let mut failed_turn_thread: Option<String> = None;
        for (id, value) in &raw {
            let turns = value["thread"]["turns"]["data"].as_array().cloned().unwrap_or_default();
            turn_counts.push((turns.len(), id.clone()));
            for turn in turns {
                let Ok(turn) = serde_json::from_value::<Turn>(turn) else {
                    undecodable_turns += 1;
                    continue;
                };
                *turn_statuses.entry(turn.status.clone()).or_default() += 1;
                if turn.error.is_some() && failed_turn_thread.is_none() {
                    failed_turn_thread = Some(id.clone());
                }
                for item in &turn.items {
                    items.entry(item.kind.clone()).or_default().add(!matches!(item.body, ItemBody::Unknown), id);
                    tally_nested(item, id, &mut nested);
                }
            }
        }

        // Picked threads: the longest by turns, the ones with file changes or tool calls,
        // and the first thread of every other item type.
        turn_counts.sort_by(|a, b| b.0.cmp(&a.0));
        let mut picked: BTreeMap<String, String> = BTreeMap::new();
        if let Some((_, id)) = turn_counts.first() {
            picked.insert("longest".into(), id.clone());
        }
        if let Some(id) = failed_turn_thread {
            picked.insert("failedTurn".into(), id);
        }
        for (kind, tally) in &items {
            // Prefer the thread with the most items of that kind.
            if let Some((id, _)) = tally.threads.iter().max_by_key(|(_, n)| **n) {
                picked.insert(kind.clone(), id.clone());
            }
        }
        for (id, value) in &raw {
            if save_all || picked.values().any(|p| p == id) {
                std::fs::write(out.join("threads").join(format!("{id}.json")), serde_json::to_string(value)?)?;
            }
        }

        let table = |m: &BTreeMap<String, Tally>| -> Value {
            m.iter()
                .map(|(k, t)| (k.clone(), json!({ "count": t.total, "unknown": t.unknown, "threads": t.threads.len() })))
                .collect::<serde_json::Map<_, _>>()
                .into()
        };
        let report = json!({
            "threads": raw.len(),
            "undecodableTurns": undecodable_turns,
            "turnStatuses": turn_statuses,
            "items": table(&items),
            "nested": table(&nested),
            "picked": picked,
            "longestTurnCounts": turn_counts.iter().take(5).map(|(n, id)| json!({ "threadId": id, "turns": n })).collect::<Vec<_>>(),
        });
        std::fs::write(out.join("coverage.json"), serde_json::to_string_pretty(&report)?)?;
        println!("{}", serde_json::to_string_pretty(&report)?);
        anyhow::Ok(())
    })
}

fn tally_nested(item: &Item, thread_id: &str, nested: &mut BTreeMap<String, Tally>) {
    let mut add = |key: String, known: bool| nested.entry(key).or_default().add(known, thread_id);
    match &item.body {
        ItemBody::UserMessage(message) => {
            for part in &message.content {
                let (name, known) = match part {
                    InputPart::Text { .. } => ("text", true),
                    InputPart::Image { .. } => ("image", true),
                    InputPart::Audio { .. } => ("audio", true),
                    InputPart::File { .. } => ("file", true),
                    InputPart::Skill { .. } => ("skill", true),
                    InputPart::Mention { .. } => ("mention", true),
                    InputPart::Context { .. } => ("context", true),
                    InputPart::Unknown => ("unknown", false),
                };
                add(format!("userInput:{name}"), known);
            }
        }
        ItemBody::CommandExecution(command) => {
            for action in &command.actions {
                // `unknown` is itself a protocol action type, not a decode fallback.
                add(format!("commandAction:{}", action.type_name()), true);
            }
        }
        ItemBody::ToolCall(tool) => {
            add(format!("toolCallKind:{}", tool.tool_call_kind), true);
            for content in tool.output.iter().flat_map(|o| &o.content) {
                let (name, known) = match content {
                    ToolContent::Text { .. } => ("text", true),
                    ToolContent::Image { .. } => ("image", true),
                    ToolContent::Audio { .. } => ("audio", true),
                    ToolContent::Resource { .. } => ("resource", true),
                    ToolContent::Data { .. } => ("data", true),
                    ToolContent::Unknown => ("unknown", false),
                };
                add(format!("toolOutput:{name}"), known);
            }
        }
        ItemBody::Plan(plan) => {
            for step in &plan.steps {
                add(format!("planStep:{}", step.status), true);
            }
        }
        ItemBody::AgentMessage(message) => add(format!("agentPhase:{}", message.phase.as_deref().unwrap_or("none")), true),
        _ => {}
    }
}
