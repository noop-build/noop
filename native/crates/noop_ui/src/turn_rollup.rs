//! What a settled turn adds below its answer, and the usage dialog's estimate, ported from
//! `activity-model.ts` (`summarizeTurnDiffs`, `extractTurnOpenedPullRequests`,
//! `formatEditFilePatchCopy`), `shell-command-group.ts` (`shellCommandGroups`,
//! `toolOperation`) and `TurnUsageAction.tsx` (`EstimatedToolTable`). Pure functions.

use std::collections::BTreeSet;

use noop_client::protocol::{Item, ItemBody};
use regex::Regex;

use crate::transcript::{
    DiffKind, DiffLine, EditFile, EditKind, MAX_DIFF_LINES, extract_edit_files, extract_tool_command_info,
    extract_tool_plain_output, is_active, is_activity, is_failed, is_interrupted, unwrap_login_shell_command,
};

// ---- `summarizeTurnDiffs` ----

pub struct TurnDiffSummary {
    pub files: Vec<EditFile>,
    pub total_added: usize,
    pub total_removed: usize,
    pub truncated: bool,
}

/// Every file the turn's settled activity changed, one entry per path (in first-change order),
/// later diffs of a path appended after a gap line.
pub fn summarize_turn_diffs(items: &[&Item]) -> Option<TurnDiffSummary> {
    let mut files: Vec<EditFile> = Vec::new();
    for item in items {
        if !is_activity(item) || is_active(item) || is_failed(item) || is_interrupted(item) {
            continue;
        }
        for file in extract_edit_files(item) {
            let Some(existing) = files.iter_mut().find(|f| f.path == file.path) else {
                files.push(file);
                continue;
            };
            let mut lines = std::mem::take(&mut existing.lines);
            if !lines.is_empty() && !file.lines.is_empty() {
                lines.push(DiffLine { kind: DiffKind::Gap, text: String::new(), old: None, new: None });
            }
            lines.extend(file.lines);
            lines.truncate(MAX_DIFF_LINES);
            let change_kind = if existing.change_kind == EditKind::Added && file.change_kind == EditKind::Edited {
                EditKind::Added
            } else {
                file.change_kind
            };
            *existing = EditFile {
                path: file.path,
                old_path: file.old_path,
                change_kind,
                added: existing.added + file.added,
                removed: existing.removed + file.removed,
                lines,
                gutter_width: existing.gutter_width.max(file.gutter_width),
                truncated: existing.truncated || file.truncated,
            };
        }
    }
    if files.is_empty() {
        return None;
    }
    let total_added = files.iter().map(|f| f.added).sum();
    let total_removed = files.iter().map(|f| f.removed).sum();
    let truncated = files.iter().any(|f| f.truncated);
    Some(TurnDiffSummary { files, total_added, total_removed, truncated })
}

/// `formatEditFilePatchCopy`: the file's diff lines as `+`/`-`/` ` text, gaps left out.
pub fn format_edit_file_patch_copy(file: &EditFile) -> String {
    file.lines
        .iter()
        .filter(|l| l.kind != DiffKind::Gap)
        .map(|l| {
            let sign = match l.kind {
                DiffKind::Add => '+',
                DiffKind::Del => '-',
                _ => ' ',
            };
            format!("{sign}{}", l.text)
        })
        .collect::<Vec<_>>()
        .join("\n")
}

// ---- `extractTurnOpenedPullRequests` ----

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct OpenedPullRequest {
    /// "github" | "gitlab".
    pub provider: &'static str,
    pub url: String,
    pub label: String,
    pub number: u64,
}

/// Pull / merge requests a settled `gh pr create` or `glab mr create` printed.
pub fn extract_turn_opened_pull_requests(items: &[&Item]) -> Vec<OpenedPullRequest> {
    // JavaScript's ASCII `\b` and `\d`.
    let gh_create = Regex::new(r"(?-u:\b)gh\s+pr\s+create(?-u:\b)").unwrap();
    let glab_create = Regex::new(r"(?-u:\b)glab\s+mr\s+create(?-u:\b)").unwrap();
    let url_re = Regex::new(r#"https?://[^\s"'<>]+"#).unwrap();
    let gh_url = Regex::new(r"(?i)^https?://([^/]+)/([^/]+)/([^/]+)/pull/([0-9]+)").unwrap();
    let gl_url = Regex::new(r"(?i)^https?://([^/]+)/(.+?)/-/merge_requests/([0-9]+)").unwrap();
    let mut seen = BTreeSet::new();
    let mut opened = Vec::new();
    for item in items {
        if !is_activity(item) || is_active(item) {
            continue;
        }
        let (command, output) = match &item.body {
            ItemBody::CommandExecution(c) => {
                (unwrap_login_shell_command(&c.command), c.output.as_ref().map(|o| o.preview.clone()).unwrap_or_default())
            }
            ItemBody::ToolCall(tool) => {
                let Some(info) = extract_tool_command_info(tool) else { continue };
                (info.command, extract_tool_plain_output(tool))
            }
            _ => continue,
        };
        let (runs_gh, runs_glab) = (gh_create.is_match(&command), glab_create.is_match(&command));
        if !runs_gh && !runs_glab {
            continue;
        }
        for m in url_re.find_iter(&output) {
            let url = m.as_str().trim_end_matches([')', ',', '.', ';']).to_string();
            if runs_gh {
                if let Some(c) = gh_url.captures(&url) {
                    let number: u64 = c[4].parse().unwrap_or(0);
                    let key = format!("github:{}/{}#{number}", c[2].to_lowercase(), c[3].to_lowercase());
                    if seen.insert(key) {
                        let label = format!("{}/{}#{number}", &c[2], &c[3]);
                        opened.push(OpenedPullRequest { provider: "github", url: url.clone(), label, number });
                    }
                }
            }
            if runs_glab {
                if let Some(c) = gl_url.captures(&url) {
                    let number: u64 = c[3].parse().unwrap_or(0);
                    let slug = c[2].to_string();
                    if seen.insert(format!("gitlab:{}!{number}", slug.to_lowercase())) {
                        let label = format!("{}!{number}", slug.rsplit('/').next().unwrap_or(&slug));
                        opened.push(OpenedPullRequest { provider: "gitlab", url: url.clone(), label, number });
                    }
                }
            }
        }
    }
    opened
}

// ---- `shellCommandGroups` ----
//
// The TS version parses with `unbash` and labels every simple command of the script,
// without looking into words (command substitutions, inline scripts) or function bodies.
// This is a small shell tokenizer with the same rules for what agents run: lists,
// pipelines, subshells and groups, `if`/`while`/`for` bodies, assignments, redirections and
// heredocs. `case` arms are skipped whole.

const NODE_RUNNERS: &[&str] = &["node", "nodejs", "tsx", "ts-node", "ts-node-esm"];

fn is_literal(value: Option<&str>) -> bool {
    let Some(v) = value else { return false };
    let mut chars = v.chars();
    chars.next().is_some_and(|c| c.is_ascii_alphanumeric() || c == '_' || c == '@')
        && chars.all(|c| c.is_ascii_alphanumeric() || c == '_' || matches!(c, ':' | '@' | '.' | '/' | '-'))
}

/// `commandLabel`.
fn command_label(name: &str, args: &[String]) -> String {
    let executable = match name.rsplit('/').next() {
        Some(e) if !e.is_empty() => e,
        _ => name,
    };
    let word_chars = |c: char| c.is_ascii_alphanumeric() || c == '_' || matches!(c, '.' | '@' | '+' | '-');
    if executable.is_empty() || !executable.chars().all(word_chars) {
        return "Dynamic command".into();
    }
    if NODE_RUNNERS.contains(&executable) {
        return "node".into();
    }
    let python = Regex::new(r"^(?:pythonw?|pypy)(?:[0-9]+(?:\.[0-9]+)*)?$").unwrap();
    if python.is_match(executable) {
        return "python".into();
    }
    let verb = args.first().map(String::as_str);
    let script = args.get(1).map(String::as_str);
    if matches!(executable, "npm" | "pnpm" | "yarn") {
        if matches!(verb, Some("run" | "run-script")) && is_literal(script) {
            if executable == "npm" && script == Some("test") {
                return "npm test".into();
            }
            return format!("{executable} run {}", script.unwrap_or_default());
        }
        if executable == "npm" && matches!(verb, Some("t" | "tst")) {
            return "npm test".into();
        }
        if verb == Some("exec") && script.is_some_and(|s| NODE_RUNNERS.contains(&s)) {
            return "node".into();
        }
        return if is_literal(verb) { format!("{executable} {}", verb.unwrap_or_default()) } else { executable.into() };
    }
    if executable == "npx" {
        let runner = args.iter().map(String::as_str).find(|a| !matches!(*a, "--yes" | "-y" | "--no-install" | "--"));
        if runner.is_some_and(|r| NODE_RUNNERS.contains(&r.split('@').next().unwrap_or(r))) {
            return "node".into();
        }
        return if is_literal(runner) { format!("npx {}", runner.unwrap_or_default()) } else { "npx".into() };
    }
    if executable == "git" && is_literal(verb) {
        return format!("git {}", verb.unwrap_or_default());
    }
    executable.into()
}

#[derive(Debug, PartialEq)]
enum Token {
    /// A word's value with quotes removed (substitutions kept as written).
    Word(String),
    /// `;`, `&`, `|`, `&&`, `||`, `|&`, `;;`, a newline, `(` or `)`.
    Op(&'static str),
    /// A redirection operator; the next word is its target.
    Redirect,
}

/// Splits `source` into shell tokens. Err on an unterminated quote or substitution.
fn tokenize(source: &str) -> Result<Vec<Token>, ()> {
    let chars: Vec<char> = source.chars().collect();
    let mut tokens = Vec::new();
    let mut heredocs: Vec<(String, bool)> = Vec::new();
    let mut i = 0;
    let mut word = String::new();
    let mut in_word = false;
    macro_rules! flush {
        () => {
            if in_word {
                tokens.push(Token::Word(std::mem::take(&mut word)));
                in_word = false;
            }
        };
    }
    // `$(...)`, `<(...)`: the closing paren's index, skipping quotes and nesting.
    fn skip_parens(chars: &[char], mut i: usize) -> Result<usize, ()> {
        let mut depth = 0;
        while i < chars.len() {
            match chars[i] {
                '(' => depth += 1,
                ')' => {
                    depth -= 1;
                    if depth == 0 {
                        return Ok(i);
                    }
                }
                '\\' => i += 1,
                '\'' => {
                    i += 1;
                    while i < chars.len() && chars[i] != '\'' {
                        i += 1;
                    }
                    if i >= chars.len() {
                        return Err(());
                    }
                }
                '"' => {
                    i += 1;
                    while i < chars.len() && chars[i] != '"' {
                        if chars[i] == '\\' {
                            i += 1;
                        }
                        i += 1;
                    }
                    if i >= chars.len() {
                        return Err(());
                    }
                }
                _ => {}
            }
            i += 1;
        }
        Err(())
    }
    while i < chars.len() {
        let c = chars[i];
        match c {
            '\n' => {
                flush!();
                tokens.push(Token::Op("\n"));
                i += 1;
                // Heredoc bodies start on the next line.
                for (delimiter, strip_tabs) in std::mem::take(&mut heredocs) {
                    loop {
                        if i >= chars.len() {
                            break;
                        }
                        let end = chars[i..].iter().position(|c| *c == '\n').map_or(chars.len(), |p| i + p);
                        let line: String = chars[i..end].iter().collect();
                        i = (end + 1).min(chars.len());
                        let line = if strip_tabs { line.trim_start_matches('\t').to_string() } else { line };
                        if line == delimiter {
                            break;
                        }
                    }
                }
            }
            ' ' | '\t' | '\r' => {
                flush!();
                i += 1;
            }
            '#' if !in_word => {
                while i < chars.len() && chars[i] != '\n' {
                    i += 1;
                }
            }
            ';' | '&' | '|' | '(' | ')' => {
                flush!();
                let next = chars.get(i + 1).copied();
                let op: &'static str = match (c, next) {
                    ('&', Some('&')) => "&&",
                    ('|', Some('|')) => "||",
                    ('|', Some('&')) => "|&",
                    (';', Some(';')) => ";;",
                    ('&', Some('>')) => {
                        // `&>file` redirects both streams.
                        tokens.push(Token::Redirect);
                        i += if chars.get(i + 2) == Some(&'>') { 3 } else { 2 };
                        continue;
                    }
                    (';', _) => ";",
                    ('&', _) => "&",
                    ('|', _) => "|",
                    ('(', _) => "(",
                    _ => ")",
                };
                tokens.push(Token::Op(op));
                i += op.len();
            }
            '<' | '>' => {
                if chars.get(i + 1) == Some(&'(') {
                    // Process substitution: part of a word.
                    let end = skip_parens(&chars, i + 1)?;
                    word.extend(&chars[i..=end]);
                    in_word = true;
                    i = end + 1;
                    continue;
                }
                // A word of digits right before is the redirected fd.
                if in_word && word.chars().all(|c| c.is_ascii_digit()) {
                    word.clear();
                    in_word = false;
                }
                flush!();
                if c == '<' && chars.get(i + 1) == Some(&'<') && chars.get(i + 2) != Some(&'<') {
                    // Heredoc: `<<[-]WORD`; its body follows the end of this line.
                    let mut j = i + 2;
                    let strip_tabs = chars.get(j) == Some(&'-');
                    if strip_tabs {
                        j += 1;
                    }
                    while chars.get(j).is_some_and(|c| *c == ' ' || *c == '\t') {
                        j += 1;
                    }
                    let mut delimiter = String::new();
                    while let Some(&d) = chars.get(j) {
                        if d.is_whitespace() || matches!(d, ';' | '&' | '|' | '(' | ')' | '<' | '>') {
                            break;
                        }
                        if d != '\'' && d != '"' && d != '\\' {
                            delimiter.push(d);
                        }
                        j += 1;
                    }
                    heredocs.push((delimiter, strip_tabs));
                    i = j;
                    continue;
                }
                tokens.push(Token::Redirect);
                i += 1;
                while chars.get(i).is_some_and(|c| matches!(c, '<' | '>' | '&' | '|')) {
                    i += 1;
                }
                // `>&2`: the fd is the target, no separate word.
                if chars[i - 1] == '&' {
                    let start = i;
                    while chars.get(i).is_some_and(|c| c.is_ascii_digit() || *c == '-') {
                        i += 1;
                    }
                    if i > start {
                        tokens.push(Token::Word(chars[start..i].iter().collect()));
                    }
                }
            }
            '\\' => {
                if chars.get(i + 1) == Some(&'\n') {
                    i += 2;
                    continue;
                }
                if let Some(&next) = chars.get(i + 1) {
                    word.push(next);
                }
                in_word = true;
                i += 2;
            }
            '\'' => {
                let end = chars[i + 1..].iter().position(|c| *c == '\'').ok_or(())? + i + 1;
                word.extend(&chars[i + 1..end]);
                in_word = true;
                i = end + 1;
            }
            '"' => {
                i += 1;
                loop {
                    let Some(&d) = chars.get(i) else { return Err(()) };
                    match d {
                        '"' => break,
                        '\\' => {
                            if let Some(&next) = chars.get(i + 1) {
                                if !matches!(next, '"' | '\\' | '$' | '`' | '\n') {
                                    word.push('\\');
                                }
                                if next != '\n' {
                                    word.push(next);
                                }
                            }
                            i += 2;
                        }
                        '$' if chars.get(i + 1) == Some(&'(') => {
                            let end = skip_parens(&chars, i + 1)?;
                            word.extend(&chars[i..=end]);
                            i = end + 1;
                        }
                        _ => {
                            word.push(d);
                            i += 1;
                        }
                    }
                }
                in_word = true;
                i += 1;
            }
            '`' => {
                let end = chars[i + 1..].iter().position(|c| *c == '`').ok_or(())? + i + 1;
                word.extend(&chars[i..=end]);
                in_word = true;
                i = end + 1;
            }
            '$' if chars.get(i + 1) == Some(&'(') => {
                let end = skip_parens(&chars, i + 1)?;
                word.extend(&chars[i..=end]);
                in_word = true;
                i = end + 1;
            }
            _ => {
                word.push(c);
                in_word = true;
                i += 1;
            }
        }
    }
    if in_word {
        tokens.push(Token::Word(word));
    }
    Ok(tokens)
}

fn is_assignment(word: &str) -> bool {
    let Some((name, _)) = word.split_once('=') else { return false };
    let mut chars = name.chars();
    chars.next().is_some_and(|c| c.is_ascii_alphabetic() || c == '_') && chars.all(|c| c.is_ascii_alphanumeric() || c == '_')
}

const RESERVED: &[&str] = &["if", "then", "else", "elif", "fi", "do", "done", "while", "until", "!", "{", "}", "time"];

/// The labels of every command `source` runs (`shellCommandGroups`).
pub fn shell_command_groups(source: &str) -> Vec<String> {
    let Ok(tokens) = tokenize(source) else { return vec!["Unparsed shell command".into()] };
    let mut labels = BTreeSet::new();
    let mut depth = 0i32;
    let mut i = 0;
    // The words of the simple command being read; None at a command's start.
    let mut name: Option<String> = None;
    let mut args: Vec<String> = Vec::new();
    let mut expect_operand = false;
    let finish = |name: &mut Option<String>, args: &mut Vec<String>, labels: &mut BTreeSet<String>| {
        if let Some(n) = name.take() {
            labels.insert(command_label(&n, args));
        }
        args.clear();
    };
    while i < tokens.len() {
        match &tokens[i] {
            Token::Op(op) => {
                finish(&mut name, &mut args, &mut labels);
                match *op {
                    "(" => depth += 1,
                    ")" => {
                        depth -= 1;
                        if depth < 0 {
                            return vec!["Unparsed shell command".into()];
                        }
                    }
                    "\n" => {}
                    // A list or pipeline operator needs a command after it.
                    "&&" | "||" | "|" | "|&" => expect_operand = true,
                    _ => {}
                }
                i += 1;
            }
            Token::Redirect => {
                // The target word is not an argument.
                i += 2;
            }
            Token::Word(w) => {
                if name.is_some() {
                    args.push(w.clone());
                    i += 1;
                    continue;
                }
                expect_operand = false;
                if RESERVED.contains(&w.as_str()) || is_assignment(w) {
                    i += 1;
                    continue;
                }
                match w.as_str() {
                    // `for NAME in WORDS; do`: the header runs nothing.
                    "for" | "select" => {
                        while i < tokens.len() && tokens[i] != Token::Word("do".into()) {
                            i += 1;
                        }
                        continue;
                    }
                    "case" => {
                        while i < tokens.len() && tokens[i] != Token::Word("esac".into()) {
                            i += 1;
                        }
                        i += 1;
                        continue;
                    }
                    "[[" | "((" => {
                        let close = if w == "[[" { "]]" } else { "))" };
                        while i < tokens.len() && tokens[i] != Token::Word(close.into()) {
                            i += 1;
                        }
                        i += 1;
                        continue;
                    }
                    _ => {}
                }
                // A function definition (`name() { ...; }`, `function name { ...; }`): its body is not inspected.
                let is_function = w == "function"
                    || (tokens.get(i + 1) == Some(&Token::Op("(")) && tokens.get(i + 2) == Some(&Token::Op(")")));
                if is_function {
                    let mut j = i + 1;
                    while j < tokens.len() && tokens[j] != Token::Word("{".into()) {
                        j += 1;
                    }
                    let mut braces = 0;
                    while j < tokens.len() {
                        match &tokens[j] {
                            Token::Word(b) if b == "{" => braces += 1,
                            Token::Word(b) if b == "}" => {
                                braces -= 1;
                                if braces == 0 {
                                    break;
                                }
                            }
                            _ => {}
                        }
                        j += 1;
                    }
                    i = j + 1;
                    continue;
                }
                name = Some(w.clone());
                i += 1;
            }
        }
    }
    finish(&mut name, &mut args, &mut labels);
    if depth != 0 || expect_operand {
        return vec!["Unparsed shell command".into()];
    }
    if labels.len() > 1 {
        labels.remove("cd");
    }
    if labels.is_empty() { vec!["Shell expression".into()] } else { labels.into_iter().collect() }
}

/// `toolOperation`: Cursor's tool names as operations; other names as they are.
pub fn tool_operation(name: &str) -> String {
    match name {
        "globToolCall" => "Find files (glob)",
        "grepToolCall" => "Search file contents",
        "editToolCall" => "Edit files",
        "readToolCall" => "Read files",
        "updateTodosToolCall" => "Update tasks",
        "getMcpToolsToolCall" => "List MCP tools",
        other => other,
    }
    .to_string()
}

// ---- `EstimatedToolTable` ----

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct EstimatedToolRow {
    pub label: String,
    pub count: usize,
    pub args: u64,
    pub result: u64,
    pub carried: u64,
}

impl EstimatedToolRow {
    pub fn total(&self) -> u64 {
        self.args + self.result + self.carried
    }
}

/// No tokenizer: ~4 UTF-8 bytes per token (`Math.round`).
fn bytes_to_tokens(bytes: u64) -> u64 {
    (bytes as f64 / 4.0).round() as u64
}

/// Per-tool estimate for a turn whose harness reports only a turn total: each call's
/// arguments (output) and result (new input), both re-read by every later call. Sorted by
/// total, then label.
pub fn estimated_tool_rows(items: &[Item]) -> Vec<EstimatedToolRow> {
    let tools: Vec<&Item> =
        items.iter().filter(|i| matches!(i.body, ItemBody::CommandExecution(_) | ItemBody::ToolCall(_))).collect();
    let mut rows: Vec<EstimatedToolRow> = Vec::new();
    for (index, item) in tools.iter().enumerate() {
        let (label, args_text, result_bytes) = match &item.body {
            ItemBody::CommandExecution(c) => (shell_command_groups(&c.command).join(" + "), c.command.clone(), c.result_text_bytes),
            ItemBody::ToolCall(t) => (
                tool_operation(&t.tool.name),
                serde_json::to_string(t.arguments.as_ref().unwrap_or(&serde_json::Value::Null)).unwrap_or_default(),
                t.result_text_bytes,
            ),
            _ => continue,
        };
        let args = bytes_to_tokens(args_text.len() as u64);
        let result = bytes_to_tokens(result_bytes.unwrap_or(0));
        let carried = (args + result) * (tools.len() - 1 - index) as u64;
        match rows.iter_mut().find(|r| r.label == label) {
            Some(row) => {
                row.count += 1;
                row.args += args;
                row.result += result;
                row.carried += carried;
            }
            None => rows.push(EstimatedToolRow { label, count: 1, args, result, carried }),
        }
    }
    rows.sort_by(|a, b| b.total().cmp(&a.total()).then_with(|| locale_compare(&a.label, &b.label)));
    rows
}

/// `String.prototype.localeCompare` in Chromium's default (ICU root) order, closely enough
/// for labels: case-insensitive first, whitespace < punctuation < symbols < digits < letters,
/// then lowercase before uppercase.
pub fn locale_compare(a: &str, b: &str) -> std::cmp::Ordering {
    const PUNCTUATION: &str = "_-,;:!?.'\"()[]{}@*/\\&#%`^+<=>|~$";
    let primary = |c: char| -> (u8, u32) {
        if c.is_whitespace() {
            (0, c as u32)
        } else if let Some(ix) = PUNCTUATION.find(c) {
            (1, ix as u32)
        } else if c.is_ascii_digit() {
            (3, c as u32)
        } else if c.is_alphabetic() {
            (4, c.to_lowercase().next().unwrap_or(c) as u32)
        } else {
            (2, c as u32)
        }
    };
    a.chars()
        .map(primary)
        .cmp(b.chars().map(primary))
        .then_with(|| a.chars().map(|c| c.is_uppercase()).cmp(b.chars().map(|c| c.is_uppercase())))
        .then_with(|| a.cmp(b))
}

/// `Math.round(100 * tokens / total)%`.
pub fn share_text(tokens: u64, total: u64) -> String {
    format!("{}%", (100.0 * tokens as f64 / total as f64).round() as i64)
}

#[cfg(test)]
mod tests {
    use serde_json::{Value, json};

    use super::*;

    fn item(value: Value) -> Item {
        serde_json::from_value(value).expect("item decodes")
    }

    /// `makeToolCall` in `activity-model.test.ts`.
    fn tool(name: &str, extra: Value) -> Item {
        let mut value = json!({
            "itemId": format!("item-{name}"), "turnId": "turn-1", "type": "toolCall", "status": "completed",
            "visibility": "developer", "toolCallKind": "dynamic", "tool": { "name": name },
        });
        if let Value::Object(extra) = extra {
            for (k, v) in extra {
                value[k] = v;
            }
        }
        item(value)
    }

    // activity-model.test.ts "normalizes Edit, MultiEdit, Write, apply_patch, and ACP structured
    // diff blocks" (its `summarizeTurnDiffs` assertions).
    #[test]
    fn rollup_counts_every_changed_file() {
        let camel = tool(
            "edit",
            json!({ "arguments": { "path": "src/calc.ts", "oldText": "const a = 1\nreturn a", "newText": "const a = 2\nreturn a" } }),
        );
        let acp = tool(
            "patch",
            json!({ "output": { "success": true, "content": [
                { "type": "data", "value": { "type": "diff", "path": "src/hermes.ts", "oldText": "oldLine", "newText": "newLine1\nnewLine2" } },
                { "type": "text", "text": "patch completed for src/hermes.ts" },
            ] } }),
        );
        let begin = tool(
            "apply_patch",
            json!({ "arguments": { "patch": "*** Begin Patch\n*** Add File: src/new.ts\n+export const ok = true\n*** End Patch" } }),
        );
        let rollup = summarize_turn_diffs(&[&camel, &acp, &begin]).unwrap();
        assert_eq!(rollup.files.len(), 3);
        assert_eq!((rollup.total_added, rollup.total_removed), (4, 2));
        assert!(summarize_turn_diffs(&[]).is_none());
    }

    // Not in a TS test: a path changed twice is one entry with a gap between its diffs.
    #[test]
    fn rollup_merges_a_path_changed_twice() {
        let first = tool("edit", json!({ "itemId": "a", "arguments": { "path": "src/a.ts", "oldText": "x", "newText": "y" } }));
        let second = tool("edit", json!({ "itemId": "b", "arguments": { "path": "src/a.ts", "oldText": "y", "newText": "z" } }));
        let rollup = summarize_turn_diffs(&[&first, &second]).unwrap();
        assert_eq!(rollup.files.len(), 1);
        assert_eq!((rollup.files[0].added, rollup.files[0].removed), (2, 2));
        assert!(rollup.files[0].lines.iter().any(|l| l.kind == DiffKind::Gap));
        assert_eq!(format_edit_file_patch_copy(&rollup.files[0]).lines().count(), 4);
    }

    // activity-model.test.ts "detects pull requests opened by gh pr create and viewed raster images"
    #[test]
    fn detects_gh_pr_create() {
        let pr = tool(
            "bash",
            json!({
                "arguments": { "command": "gh pr create --fill" },
                "output": { "success": true, "content": [
                    { "type": "text", "text": "Creating pull request...\nhttps://github.com/noop-build/Noop/pull/42\n" },
                ] },
            }),
        );
        assert_eq!(
            extract_turn_opened_pull_requests(&[&pr]),
            vec![OpenedPullRequest {
                provider: "github",
                url: "https://github.com/noop-build/Noop/pull/42".into(),
                label: "noop-build/Noop#42".into(),
                number: 42,
            }]
        );
    }

    // No TS test for shell-command-group.ts; these follow `commandLabel` and `shellCommandGroups`.
    #[test]
    fn shell_command_groups_label_each_command() {
        assert_eq!(shell_command_groups("cd app && pnpm run build"), vec!["pnpm run build"]);
        assert_eq!(shell_command_groups("git status && git diff | head -20"), vec!["git diff", "git status", "head"]);
        assert_eq!(shell_command_groups("FOO=1 npm test 2>&1"), vec!["npm test"]);
        assert_eq!(shell_command_groups("npx --yes tsx script.ts"), vec!["node"]);
        assert_eq!(shell_command_groups("python3 -c 'import os; print(1)'"), vec!["python"]);
        assert_eq!(shell_command_groups("echo $(git rev-parse HEAD)"), vec!["echo"]);
        assert_eq!(shell_command_groups("cat <<'EOF' > f.txt\nrm -rf /\nEOF\nls"), vec!["cat", "ls"]);
        assert_eq!(shell_command_groups("for f in *.ts; do wc -l $f; done"), vec!["wc"]);
        assert_eq!(shell_command_groups("$CMD --x"), vec!["Dynamic command"]);
        assert_eq!(shell_command_groups("echo 'unterminated"), vec!["Unparsed shell command"]);
        assert_eq!(shell_command_groups("cd"), vec!["cd"]);
        assert_eq!(shell_command_groups("X=1"), vec!["Shell expression"]);
        assert_eq!(shell_command_groups("/bin/zsh -lc 'ls'"), vec!["zsh"]);
    }

    // No TS test for `EstimatedToolTable`; the numbers follow its formula.
    #[test]
    fn estimated_rows_carry_later_calls() {
        let cmd = item(json!({
            "itemId": "c", "turnId": "t", "type": "commandExecution", "status": "completed", "visibility": "user",
            "command": "ls -la", "resultTextBytes": 400,
        }));
        let read = tool("readToolCall", json!({ "arguments": { "path": "a" }, "resultTextBytes": 40 }));
        let rows = estimated_tool_rows(&[cmd, read]);
        // ls: args round(6/4)=2, result 100, carried (2+100)*1; Read files: args round(12/4)=3, result 10.
        assert_eq!(rows[0], EstimatedToolRow { label: "ls".into(), count: 1, args: 2, result: 100, carried: 102 });
        assert_eq!(rows[1], EstimatedToolRow { label: "Read files".into(), count: 1, args: 3, result: 10, carried: 0 });
        assert_eq!(share_text(1, 3), "33%");
    }
}
