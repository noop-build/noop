//! Transcript Markdown and code, as the TS renders them: `MessageResponse` (Streamdown's
//! defaults: code block and table chrome, heading sizes, link safety), the tool details'
//! `CodeBlock`, and Shiki's github-light / github-dark token colors (via syntect).

use crate::scrollbar::Scrollbars as _;
use std::{
    cell::RefCell,
    collections::HashMap,
    hash::{Hash, Hasher},
    ops::Range,
    rc::Rc,
    sync::LazyLock,
    time::Duration,
};

use gpui::{
    AnyElement, Anchor, App, Entity, FontWeight, HighlightStyle, InteractiveElement as _, IntoElement, ParentElement as _,
    SharedString, StatefulInteractiveElement as _, StyleRefinement, Styled, Window, anchored, deferred, div,
    prelude::FluentBuilder as _, px, rems,
};
use gpui_base::SelectableText;
use gpui_base::text::{MarkdownExtensions, MarkdownNode, TextView, TextViewState, TextViewStyle, markdown_ast as mdast};
use syntect::parsing::{
    ParseState, Scope, ScopeStack, SyntaxReference, SyntaxSet,
    syntax_definition::{ContextReference, Pattern},
};

use crate::{
    MONO_FONT,
    assets::icon,
    controls::Button,
    theme::{self, RADIUS_LG, RADIUS_MD, RADIUS_XL, TextSize, hex, zpx},
};


const COPIED_FOR: Duration = Duration::from_millis(2000);

thread_local! {
    static COPIED: RefCell<Option<(SharedString, web_time::Instant)>> = const { RefCell::new(None) };
    static HIGHLIGHTS: RefCell<HashMap<u64, Spans>> = RefCell::default();
}

fn is_copied(key: &str) -> bool {
    COPIED.with(|c| c.borrow().as_ref().is_some_and(|(k, at)| k == key && at.elapsed() < COPIED_FOR))
}

/// Copies `text` and shows the check icon on `key`'s button for two seconds.
fn copy_with_feedback(key: SharedString, text: String, window: &mut Window, cx: &mut App) {
    crate::write_clipboard(text, cx);
    COPIED.with(|c| *c.borrow_mut() = Some((key, web_time::Instant::now())));
    window.refresh();
    cx.spawn(async move |cx| {
        cx.background_executor().timer(COPIED_FOR).await;
        cx.update(|cx| cx.refresh_windows());
    })
    .detach();
}

fn is_dark(cx: &App) -> bool {
    cx.try_global::<theme::ActiveTheme>().is_some_and(|t| t.0.is_dark())
}

fn hash_of(value: impl Hash) -> u64 {
    let mut h = std::collections::hash_map::DefaultHasher::new();
    value.hash(&mut h);
    h.finish()
}

// Highlighting -------------------------------------------------------------------------------

type Spans = Rc<Vec<(Range<usize>, HighlightStyle)>>;

static SYNTAXES: LazyLock<SyntaxSet> = LazyLock::new(two_face::syntax::extra_newlines);

/// Shiki `github-light` / `github-dark` token colors: TextMate scope prefix, light, dark.
const GITHUB: &[(&str, u32, u32)] = &[
    ("comment", 0x6a737d, 0x6a737d),
    ("punctuation.definition.comment", 0x6a737d, 0x6a737d),
    ("constant", 0x005cc5, 0x79b8ff),
    ("entity.name.constant", 0x005cc5, 0x79b8ff),
    ("variable.other.constant", 0x005cc5, 0x79b8ff),
    ("variable.other.enummember", 0x005cc5, 0x79b8ff),
    ("variable.language", 0x005cc5, 0x79b8ff),
    ("entity", 0x6f42c1, 0xb392f0),
    ("entity.name", 0x6f42c1, 0xb392f0),
    ("variable.parameter.function", 0x24292e, 0xe1e4e8),
    ("entity.name.tag", 0x22863a, 0x85e89d),
    ("keyword", 0xd73a49, 0xf97583),
    ("storage", 0xd73a49, 0xf97583),
    ("storage.type", 0xd73a49, 0xf97583),
    ("storage.modifier.package", 0x24292e, 0xe1e4e8),
    ("storage.modifier.import", 0x24292e, 0xe1e4e8),
    ("storage.type.java", 0x24292e, 0xe1e4e8),
    ("string", 0x032f62, 0x9ecbff),
    ("punctuation.definition.string", 0x032f62, 0x9ecbff),
    ("support", 0x005cc5, 0x79b8ff),
    ("meta.property-name", 0x005cc5, 0x79b8ff),
    ("variable", 0xe36209, 0xffab70),
    ("variable.other", 0x24292e, 0xe1e4e8),
    ("invalid", 0xb31d28, 0xfdaeb7),
    ("markup.heading", 0x005cc5, 0x79b8ff),
    ("markup.quote", 0x22863a, 0x85e89d),
    ("markup.inserted", 0x22863a, 0x85e89d),
    ("punctuation.definition.inserted", 0x22863a, 0x85e89d),
    ("markup.deleted", 0xb31d28, 0xfdaeb7),
    ("punctuation.definition.deleted", 0xb31d28, 0xfdaeb7),
    ("markup.changed", 0xe36209, 0xffab70),
    ("meta.diff.range", 0x6f42c1, 0xb392f0),
    ("meta.diff.header", 0x005cc5, 0x79b8ff),
    ("meta.output", 0x005cc5, 0x79b8ff),
    ("punctuation.definition.list.begin.markdown", 0xe36209, 0xffab70),
];

/// The github theme's plain text color.
pub fn github_foreground(dark: bool) -> u32 {
    if dark { 0xe1e4e8 } else { 0x24292e }
}

fn find_syntax(language: &str) -> Option<&'static SyntaxReference> {
    let language = language.trim().to_ascii_lowercase();
    let token = match language.as_str() {
        "" | "text" | "txt" | "plaintext" | "plain" | "log" => return None,
        "shell" | "zsh" | "console" | "shellscript" => "bash",
        "jsonc" | "json5" => "json",
        "patch" => "diff",
        other => other,
    };
    SYNTAXES.find_syntax_by_token(token).filter(|s| s.name != "Plain Text")
}

/// The innermost scope a rule names decides the color; the longest matching rule wins.
fn scope_color(scope: Scope, dark: bool) -> Option<u32> {
    let name = scope.build_string();
    GITHUB
        .iter()
        .filter(|(prefix, ..)| name == *prefix || name.strip_prefix(prefix).is_some_and(|rest| rest.starts_with('.')))
        .max_by_key(|(prefix, ..)| prefix.len())
        .map(|(_, light, dark_color)| if dark { *dark_color } else { *light })
}

/// The parse of a code block's finished lines (each ends in `\n`), kept so that a block that
/// grows or changes only in its last line (streaming) parses just the lines after them.
struct LineParse {
    syntax: &'static SyntaxReference,
    dark: bool,
    done: String,
    parser: ParseState,
    stack: ScopeStack,
    colors: HashMap<Scope, Option<u32>>,
    /// Colors of `done`, adjacent runs of one color merged.
    spans: Vec<(Range<usize>, u32)>,
}

/// Line parses kept, most recently used last.
const LINE_PARSES: usize = 64;

thread_local! {
    static PARSES: RefCell<Vec<LineParse>> = const { RefCell::new(Vec::new()) };
    /// Grammars by syntax name: `true` once their regexes are compiled, `false` while compiling.
    static GRAMMARS: RefCell<HashMap<&'static str, bool>> = RefCell::default();
}

/// Parses `text` (whole lines but the last), which starts at `offset` in the block.
fn parse_lines(
    parser: &mut ParseState,
    stack: &mut ScopeStack,
    colors: &mut HashMap<Scope, Option<u32>>,
    dark: bool,
    text: &str,
    mut offset: usize,
    spans: &mut Vec<(Range<usize>, u32)>,
) {
    let mut push = |range: Range<usize>, stack: &ScopeStack, spans: &mut Vec<(Range<usize>, u32)>| {
        if range.is_empty() {
            return;
        }
        let color = stack.scopes.iter().rev().find_map(|s| *colors.entry(*s).or_insert_with(|| scope_color(*s, dark)));
        if let Some(color) = color {
            match spans.last_mut() {
                Some((last, c)) if last.end == range.start && *c == color => last.end = range.end,
                _ => spans.push((range, color)),
            }
        }
    };
    for line in syntect::util::LinesWithEndings::from(text) {
        if let Ok(ops) = parser.parse_line(line, &SYNTAXES) {
            let mut cursor = 0;
            for (index, op) in ops {
                push(offset + cursor..offset + index, stack, spans);
                let _ = stack.apply(&op);
                cursor = index;
            }
            push(offset + cursor..offset + line.len(), stack, spans);
        }
        offset += line.len();
    }
}

/// The colors of `code`, the same as parsing it whole. Continues the kept parse whose finished
/// lines `code` starts with (the longest), so only the lines after them are parsed.
fn parse(parses: &mut Vec<LineParse>, syntax: &'static SyntaxReference, code: &str, dark: bool) -> Vec<(Range<usize>, u32)> {
    let kept = parses
        .iter()
        .enumerate()
        .filter(|(_, p)| std::ptr::eq(p.syntax, syntax) && p.dark == dark && code.starts_with(p.done.as_str()))
        .max_by_key(|(_, p)| p.done.len())
        .map(|(ix, _)| ix);
    let mut p = match kept {
        Some(ix) => parses.remove(ix),
        None => LineParse {
            syntax,
            dark,
            done: String::new(),
            parser: ParseState::new(syntax),
            stack: ScopeStack::new(),
            colors: HashMap::new(),
            spans: Vec::new(),
        },
    };
    let finished = code.rfind('\n').map_or(0, |ix| ix + 1);
    let new_lines = &code[p.done.len()..finished];
    let offset = p.done.len();
    parse_lines(&mut p.parser, &mut p.stack, &mut p.colors, dark, new_lines, offset, &mut p.spans);
    p.done.push_str(new_lines);
    let mut spans = p.spans.clone();
    let last_line = &code[finished..];
    if !last_line.is_empty() {
        // The last line may still change: parse it from a copy of the state.
        let (mut parser, mut stack) = (p.parser.clone(), p.stack.clone());
        parse_lines(&mut parser, &mut stack, &mut p.colors, dark, last_line, finished, &mut spans);
    }
    parses.push(p);
    if parses.len() > LINE_PARSES {
        parses.remove(0);
    }
    spans
}

/// Every regex of `syntax`'s own contexts. syntect hands out contexts only through context
/// references, so they are made from their serialized form: the syntax's index in the set and
/// the context's index in the syntax. Regexes with backreferences compile per match, not here.
fn grammar_regexes(syntax: &'static SyntaxReference) -> Vec<&'static syntect::parsing::Regex> {
    let syntaxes: &'static SyntaxSet = &SYNTAXES;
    let Some(syntax_index) = syntaxes.syntaxes().iter().position(|s| std::ptr::eq(s, syntax)) else { return Vec::new() };
    let mut regexes = Vec::new();
    for context_index in 0.. {
        let reference = serde_json::from_value::<ContextReference>(
            serde_json::json!({ "Direct": { "syntax_index": syntax_index, "context_index": context_index } }),
        );
        let Some(context) = reference.ok().and_then(|r| r.resolve(syntaxes).ok()) else { break };
        regexes.extend(context.patterns.iter().filter_map(|pattern| match pattern {
            Pattern::Match(m) if !m.has_captures => Some(&m.regex),
            _ => None,
        }));
    }
    regexes
}

fn compile(regex: &syntect::parsing::Regex) {
    regex.search("", 0, 0, None);
}

/// Whether `syntax`'s regexes are compiled. Compiling one takes 10-200 ms the first time
/// (TypeScript is the slowest), so the first call starts it off the UI thread (on the web, in
/// idle slices of the main thread) and code shows unhighlighted until it is done.
fn grammar_ready(syntax: &'static SyntaxReference, cx: &App) -> bool {
    if let Some(ready) = GRAMMARS.with(|g| g.borrow().get(syntax.name.as_str()).copied()) {
        return ready;
    }
    GRAMMARS.with(|g| g.borrow_mut().insert(syntax.name.as_str(), false));
    #[cfg(not(target_family = "wasm"))]
    let compiled = cx.background_executor().spawn(async move { grammar_regexes(syntax).into_iter().for_each(compile) });
    #[cfg(target_family = "wasm")]
    let compiled = {
        // Each poll runs in a browser idle period (or as a plain task after 200 ms without one)
        // and compiles regexes until the period is used up, at least 4 ms' worth. A single
        // regex cannot be split, so the longest one bounds a slice.
        let executor = cx.foreground_executor().clone();
        cx.foreground_executor().spawn_when_idle(Some(Duration::from_millis(200)), async move {
            let mut slice = (web_time::Instant::now(), Duration::from_millis(4));
            for regex in grammar_regexes(syntax) {
                if slice.0.elapsed() >= slice.1 {
                    let mut yielded = false;
                    std::future::poll_fn(|task| {
                        if yielded {
                            return std::task::Poll::Ready(());
                        }
                        yielded = true;
                        task.waker().wake_by_ref();
                        std::task::Poll::Pending
                    })
                    .await;
                    let idle = executor.idle_time_remaining().unwrap_or_default();
                    slice = (web_time::Instant::now(), idle.max(Duration::from_millis(4)));
                }
                compile(regex);
            }
        })
    };
    cx.spawn(async move |cx| {
        compiled.await;
        GRAMMARS.with(|g| g.borrow_mut().insert(syntax.name.as_str(), true));
        cx.update(|cx| cx.refresh_windows());
    })
    .detach();
    false
}

/// The highlight of `code`, or none while its grammar compiles (or it has no grammar).
fn highlight(language: &str, code: &str, dark: bool, cx: &App) -> Option<Spans> {
    let syntax = find_syntax(language)?;
    if !grammar_ready(syntax, cx) {
        return None;
    }
    let key = hash_of((syntax.name.as_str(), code, dark));
    if let Some(spans) = HIGHLIGHTS.with(|h| h.borrow().get(&key).cloned()) {
        return Some(spans);
    }
    let spans = PARSES.with(|p| parse(&mut p.borrow_mut(), syntax, code, dark));
    let spans: Spans =
        Rc::new(spans.into_iter().map(|(r, c)| (r, HighlightStyle { color: Some(hex(c)), ..Default::default() })).collect());
    HIGHLIGHTS.with(|h| {
        let mut h = h.borrow_mut();
        if h.len() >= 512 {
            h.clear();
        }
        h.insert(key, spans.clone());
    });
    Some(spans)
}

/// Highlighted, selectable code: one unwrapped line per source line.
fn code_text(id: SharedString, code: &str, language: &str, dark: bool, cx: &App) -> SelectableText {
    let text = SelectableText::new(id, code.to_string());
    match highlight(language, code, dark, cx) {
        Some(spans) => text.highlights(spans.iter().cloned()),
        None => text,
    }
}

// Buttons ------------------------------------------------------------------------------------

/// Streamdown's bare action button: `cursor-pointer p-1 text-muted-foreground
/// hover:text-foreground` with a 14px icon and a `title`.
fn bare_button(
    id: impl Into<gpui::ElementId>,
    icon_name: &'static str,
    title: &'static str,
    cx: &App,
) -> gpui::Stateful<gpui::Div> {
    let t = theme::active(cx);
    let fg = hex(t.text);
    div()
        .id(id)
        .flex_none()
        .p(zpx(4.))
        .cursor_pointer()
        .text_color(hex(t.muted))
        .hover(move |s| s.text_color(fg))
        .child(icon(icon_name).size(zpx(14.)))
        .tooltip(move |window, cx| gpui_component::tooltip::Tooltip::new(title).build(window, cx))
}

/// Saves `text` where the user picks, starting in Downloads with `name` (a browser download).
#[cfg(not(target_family = "wasm"))]
fn save_file(name: String, text: String, cx: &mut App) {
    let dir = std::env::var_os("HOME").map(|h| std::path::PathBuf::from(h).join("Downloads")).unwrap_or_default();
    let picked = cx.prompt_for_new_path(&dir, Some(&name));
    cx.background_executor()
        .spawn(async move {
            if let Ok(Ok(Some(path))) = picked.await {
                let _ = std::fs::write(path, text);
            }
        })
        .detach();
}

// Tool details `CodeBlock` -------------------------------------------------------------------

/// `Code` in `AgentItemView` (`CodeBlock` with a hover copy button): `rounded-md border
/// bg-background`, a `p-4` 14px mono `pre` that scrolls both ways past `max_h`.
pub fn detail_code_block(key: &str, code: &str, language: &str, max_h: f32, cx: &App) -> AnyElement {
    code_block(key, code, language, max_h, true, cx)
}

/// `ApprovalCard`'s code preview: a plain `CodeBlock` (no copy button) at `max-h-56`.
pub fn approval_code_block(key: &str, code: &str, language: &str, cx: &App) -> AnyElement {
    code_block(key, code, language, 224., false, cx)
}

fn code_block(key: &str, code: &str, language: &str, max_h: f32, with_copy: bool, cx: &App) -> AnyElement {
    let t = theme::active(cx);
    let dark = is_dark(cx);
    let code = code.to_string();
    let group = SharedString::from(format!("code-{key}"));
    let copy_key = SharedString::from(format!("code-copy-{key}"));
    let copied = is_copied(&copy_key);
    div()
        .id(group.clone())
        .group(group.clone())
        .relative()
        .w_full()
        .min_w_0()
        .overflow_hidden()
        .rounded(zpx(RADIUS_MD))
        .border_1()
        .border_color(hex(t.line))
        .bg(hex(t.bg_canvas))
        .child(
            // A scroll box measures its direct children: the `pre` is a flex item that keeps its
            // max-content width, so wide lines overflow (and scroll) sideways.
            div().id(SharedString::from(format!("code-scroll-{key}"))).max_h(zpx(max_h)).overflow_scroll().flex().flex_row().child(
                div()
                    .flex_none()
                    .min_w_full()
                    .p(zpx(16.))
                    .when(!dark, |d| d.bg(hex(0xffffff)))
                    .font_family(MONO_FONT)
                    // The `pre` is `text-sm` itself, so a `text-xs` on the `CodeBlock` does not reach it.
                    .t_sm()
                    .whitespace_nowrap()
                    .text_color(hex(github_foreground(dark)))
                    .child(code_text(SharedString::from(format!("code-text-{key}")), &code, language, dark, cx)),
            ).scrollbars(),
        )
        .when(with_copy, |d| d.child(
            div().absolute().top(zpx(4.)).right(zpx(4.)).invisible().group_hover(group, |s| s.visible()).child(
                Button::new(copy_key.clone())
                    .ghost()
                    .icon_md()
                    .icon(icon(if copied { "check" } else { "copy" }))
                    .icon_size(14.)
                    .on_click(move |_, window, cx| copy_with_feedback(copy_key.clone(), code.clone(), window, cx)),
            ),
        ))
        .into_any_element()
}

// Markdown -----------------------------------------------------------------------------------

struct CodeData {
    language: String,
    code: String,
}

struct TableData {
    source: String,
    rows: Vec<Vec<String>>,
}

/// Fenced code and tables render with Streamdown's chrome; raw HTML stays text (`harden`).
static EXTENSIONS: LazyLock<MarkdownExtensions> = LazyLock::new(|| {
    MarkdownExtensions::default()
        .raw_html(false)
        .block_parser(|node, cx| match node {
            mdast::Node::Code(code) => Some(
                MarkdownNode::new(
                    "noop-code",
                    CodeData { language: code.lang.clone().unwrap_or_default(), code: code.value.clone() },
                )
                .text(code.value.clone())
                .markdown(cx.node_source(node).unwrap_or_default().to_string()),
            ),
            mdast::Node::Table(table) => {
                let rows: Vec<Vec<String>> = table
                    .children
                    .iter()
                    .map(|row| row.children().map(|cells| cells.iter().map(|c| c.to_string()).collect()).unwrap_or_default())
                    .collect();
                let source = cx.node_source(node).unwrap_or_default().to_string();
                Some(
                    MarkdownNode::new("noop-table", TableData { source: source.clone(), rows: rows.clone() })
                        .text(rows.iter().map(|r| r.join("\t")).collect::<Vec<_>>().join("\n"))
                        .markdown(source),
                )
            }
            _ => None,
        })
        .block_renderer("noop-code", |node, _, cx| match node.data::<CodeData>() {
            Some(data) => code_surface(node, data, cx),
            None => div().into_any_element(),
        })
        .block_renderer("noop-table", |node, window, cx| match node.data::<TableData>() {
            Some(data) => table_surface(node, data, window, cx),
            None => div().into_any_element(),
        })
        .parser_revision(1)
});

/// Streamdown's typography on the theme's colors: `space-y-4`, headings 30/24/20/18/16/14px
/// semibold, inline code `rounded bg-muted px-1.5 py-0.5 font-mono text-sm`, blockquote
/// `border-l-4 border-muted-foreground/30 pl-4 italic text-muted-foreground`.
/// `text` is the surrounding font size in CSS px (the list marker box scales with it); `list_pl`
/// is the lists' left padding (Streamdown's `[li_&]:pl-6` when the Markdown sits in an `li`).
pub fn text_view_style(text: f32, list_pl: f32, cx: &App) -> TextViewStyle {
    let t = theme::active(cx);
    let muted = hex(t.muted);
    TextViewStyle::default()
        .with_dark(is_dark(cx))
        .with_foreground(hex(t.text))
        .with_muted_foreground(muted)
        .with_link(hex(t.coral))
        .with_border(hex(t.line))
        .with_code_background(hex(t.bg_panel))
        .with_paragraph_gap(rems(1.))
        .with_heading(|level| {
            let size = match level {
                1 => 30.,
                2 => 24.,
                3 => 20.,
                4 => 18.,
                5 => 16.,
                _ => 14.,
            };
            StyleRefinement::default().text_size(zpx(size)).font_weight(FontWeight::SEMIBOLD)
        })
        .with_inline_code_style(
            StyleRefinement::default()
                .font_family(MONO_FONT)
                .text_size(zpx(14.))
                .bg(hex(t.bg_panel))
                .rounded(zpx(theme::RADIUS_XS))
                .px(zpx(6.))
                .py(zpx(2.)),
        )
        // Streamdown lists are `list-inside list-disc` (`[li_&]:pl-6` indents lists inside an `li`):
        // the marker sits at the list's padding edge, in the text color, and the text follows
        // Chromium's inside "• " marker box (20.5px at 15px). TextView hangs wrapped lines at the text.
        .with_list_style(
            StyleRefinement::default().min_w(zpx(list_pl + text * 20.5 / 15.)).pl(zpx(list_pl)).pr(px(0.)).text_left().text_color(hex(t.text)),
        )
        .with_blockquote_style(
            StyleRefinement::default().border_l_4().border_color(muted.opacity(0.3)).pl(zpx(16.)).italic().text_color(muted),
        )
        .with_table(StyleRefinement::default().border_0().rounded(zpx(0.)))
        .with_table_head(StyleRefinement::default().bg(hex(t.bg_panel).opacity(0.8)).font_weight(FontWeight::SEMIBOLD))
        .with_table_cell(StyleRefinement::default().px(zpx(16.)).py(zpx(8.)).text_size(zpx(14.)).border_color(hex(t.line)))
}

/// `MessageResponse`: selectable Markdown with Streamdown's styling. `on_link` gets every
/// clicked link (the app reveals absolute paths and asks before opening others).
pub fn markdown_view(
    state: &Entity<TextViewState>,
    fg: Option<gpui::Hsla>,
    text: f32,
    on_link: impl Fn(String, &mut Window, &mut App) + Send + Sync + 'static,
    cx: &App,
) -> TextView {
    let style = text_view_style(text, 0., cx);
    TextView::new(state)
        .style(match fg {
            Some(fg) => style.with_foreground(fg),
            None => style,
        })
        .selectable(true)
        .markdown_extensions(EXTENSIONS.clone())
        .on_link_click(move |url, _, window, cx| {
            on_link(url.to_string(), window, cx);
            window.refresh();
        })
}

/// `isAbsoluteFilePath` (`message.tsx`): `/x` (not `//x`) or `C:\x`.
pub fn is_absolute_path(href: &str) -> bool {
    let b = href.as_bytes();
    (b.first() == Some(&b'/') && b.get(1) != Some(&b'/'))
        || (b.len() > 2 && b[0].is_ascii_alphabetic() && b[1] == b':' && (b[2] == b'\\' || b[2] == b'/'))
}

/// Streamdown's download names (`file.<ext>`), by fence language.
fn file_extension(language: &str) -> &'static str {
    match language.to_ascii_lowercase().as_str() {
        "javascript" | "js" => "js",
        "typescript" | "ts" => "ts",
        "jsx" => "jsx",
        "tsx" => "tsx",
        "python" | "py" => "py",
        "rust" | "rs" => "rs",
        "go" => "go",
        "java" => "java",
        "c" => "c",
        "cpp" | "c++" => "cpp",
        "csharp" | "cs" => "cs",
        "ruby" | "rb" => "rb",
        "php" => "php",
        "swift" => "swift",
        "kotlin" | "kt" => "kt",
        "bash" | "sh" | "shell" | "zsh" => "sh",
        "json" => "json",
        "yaml" | "yml" => "yaml",
        "toml" => "toml",
        "html" => "html",
        "css" => "css",
        "scss" => "scss",
        "sql" => "sql",
        "markdown" | "md" => "md",
        "xml" => "xml",
        "diff" => "diff",
        _ => "txt",
    }
}

/// Streamdown's code block: `rounded-xl border bg-sidebar p-2 gap-2`, an `h-8` header with
/// the language, copy and download over its right end, and a `rounded-md border bg-background
/// p-4 text-sm` body with line numbers that scrolls past 400px.
fn code_surface(node: &MarkdownNode, data: &CodeData, cx: &App) -> AnyElement {
    let t = theme::active(cx);
    let dark = is_dark(cx);
    let code = data.code.trim_end_matches('\n').to_string();
    let key = format!("{:x}-{}", hash_of(&data.code), node.source_range().map_or(0, |r| r.start));
    let copy_key = SharedString::from(format!("md-code-copy-{key}"));
    let copied = is_copied(&copy_key);
    let line_count = code.split('\n').count();
    let muted = hex(t.muted);
    let numbers = div()
        .flex_none()
        .w(zpx(24.))
        .mr(zpx(16.))
        .flex()
        .flex_col()
        .items_end()
        .font_family(MONO_FONT)
        .text_size(zpx(13.))
        .line_height(zpx(20.))
        .text_color(muted.opacity(0.5))
        .children((1..=line_count).map(|n| div().h(zpx(20.)).child(n.to_string())));
    let copy_text = code.clone();
    #[cfg_attr(target_family = "wasm", allow(unused_mut))]
    let mut actions = div()
        .absolute()
        .top(zpx(8.))
        .right(zpx(8.))
        .flex()
        .items_center()
        .gap(zpx(8.))
        .rounded(zpx(RADIUS_MD))
        .border_1()
        .border_color(hex(t.bg_sidebar))
        .bg(hex(t.bg_sidebar).opacity(0.8))
        .px(zpx(6.))
        .py(zpx(4.))
        .child(
            bare_button(copy_key.clone(), if copied { "check" } else { "copy" }, "Copy Code", cx)
                .on_click(move |_, window, cx| copy_with_feedback(copy_key.clone(), copy_text.clone(), window, cx)),
        );
    #[cfg(not(target_family = "wasm"))]
    {
        let name = format!("file.{}", file_extension(&data.language));
        let text = code.clone();
        actions = actions.child(
            bare_button(SharedString::from(format!("md-code-download-{key}")), "download", "Download file", cx)
                .on_click(move |_, _, cx| save_file(name.clone(), text.clone(), cx)),
        );
    }
    #[cfg(target_family = "wasm")]
    let _ = file_extension;
    div()
        .id(SharedString::from(format!("md-code-{key}")))
        .relative()
        .w_full()
        .flex()
        .flex_col()
        .gap(zpx(8.))
        .rounded(zpx(RADIUS_XL))
        .border_1()
        .border_color(hex(t.line))
        .bg(hex(t.bg_sidebar))
        .p(zpx(8.))
        .child(
            div()
                .h(zpx(32.))
                .flex()
                .items_center()
                .t_xs()
                .text_color(muted)
                .child(div().ml(zpx(4.)).font_family(MONO_FONT).child(data.language.to_lowercase())),
        )
        .child(
            div()
                .id(SharedString::from(format!("md-code-body-{key}")))
                .max_h(zpx(400.))
                .overflow_scroll()
                .rounded(zpx(RADIUS_MD))
                .border_1()
                .border_color(hex(t.line))
                .bg(hex(t.bg_canvas))
                .p(zpx(16.))
                .flex()
                .flex_row()
                .child(
                    div()
                        .flex_none()
                        .min_w_full()
                        .flex()
                        .flex_row()
                        .bg(hex(if dark { 0x24292e } else { 0xffffff }))
                        .child(numbers)
                        .child(
                            div()
                                .flex_none()
                                .font_family(MONO_FONT)
                                .t_sm()
                                .whitespace_nowrap()
                                .text_color(hex(github_foreground(dark)))
                                .child(code_text(SharedString::from(format!("md-code-text-{key}")), &code, &data.language, dark, cx)),
                        ),
                )
                .scrollbars(),
        )
        .child(actions)
        .into_any_element()
}

/// A table cell for Markdown output (`escapeMarkdownTableCell`).
fn md_cell(cell: &str) -> String {
    cell.replace('|', "\\|").replace('\n', " ")
}

fn table_markdown(rows: &[Vec<String>]) -> String {
    let Some(head) = rows.first() else { return String::new() };
    let width = head.len();
    let line = |cells: &[String]| {
        let cells: Vec<String> = (0..width).map(|i| cells.get(i).map(|c| md_cell(c)).unwrap_or_default()).collect();
        format!("| {} |", cells.join(" | "))
    };
    let mut out = vec![line(head), format!("| {} |", vec!["---"; width].join(" | "))];
    out.extend(rows[1..].iter().map(|r| line(r)));
    out.join("\n")
}

fn table_csv(rows: &[Vec<String>]) -> String {
    let cell = |c: &String| {
        if c.contains([',', '"', '\n', '\r']) { format!("\"{}\"", c.replace('"', "\"\"")) } else { c.clone() }
    };
    rows.iter().map(|r| r.iter().map(cell).collect::<Vec<_>>().join(",")).collect::<Vec<_>>().join("\n")
}

fn table_tsv(rows: &[Vec<String>]) -> String {
    let cell = |c: &String| c.replace(['\t', '\n'], " ");
    rows.iter().map(|r| r.iter().map(cell).collect::<Vec<_>>().join("\t")).collect::<Vec<_>>().join("\n")
}

/// A Streamdown table dropdown: `absolute top-full right-0 mt-1 min-w-[120px] rounded-md
/// border bg-background shadow-lg`, items `px-3 py-2 text-sm hover:bg-muted/40`.
fn table_menu(
    key: &str,
    open: Entity<bool>,
    items: Vec<(&'static str, Box<dyn Fn(&mut Window, &mut App)>)>,
    cx: &App,
) -> AnyElement {
    let t = theme::active(cx);
    let hover = hex(t.bg_panel).opacity(0.4);
    let close = open.clone();
    let mut menu = div()
        .id(SharedString::from(format!("table-menu-{key}")))
        .mt(zpx(4.))
        .min_w(zpx(120.))
        .overflow_hidden()
        .rounded(zpx(RADIUS_MD))
        .border_1()
        .border_color(hex(t.line))
        .bg(hex(t.bg_canvas))
        .text_color(hex(t.text))
        .shadow(theme::shadow_lg())
        .on_mouse_down_out(move |_, window, cx| {
            close.update(cx, |o, _| *o = false);
            window.refresh();
        });
    for (ix, (label, action)) in items.into_iter().enumerate() {
        let open = open.clone();
        menu = menu.child(
            div()
                .id(ix)
                .w_full()
                .px(zpx(12.))
                .py(zpx(8.))
                .t_sm()
                .cursor_pointer()
                .hover(move |s| s.bg(hover))
                .child(label)
                .on_click(move |_, window, cx| {
                    action(window, cx);
                    open.update(cx, |o, _| *o = false);
                    window.refresh();
                }),
        );
    }
    div()
        .absolute()
        .top_full()
        .right_0()
        .child(deferred(anchored().anchor(Anchor::TopRight).child(menu)).with_priority(1))
        .into_any_element()
}

/// Streamdown's table: `rounded-lg border bg-sidebar p-2 gap-2`, copy / download / fullscreen
/// controls, then the table in a `rounded-md border bg-background` box that scrolls past 300px.
fn table_surface(node: &MarkdownNode, data: &TableData, window: &mut Window, cx: &mut App) -> AnyElement {
    let t = theme::active(cx);
    let key = format!("{}", node.source_range().map_or(0, |r| r.start));
    let copy_open = window.use_keyed_state(SharedString::from(format!("table-copy-open-{key}")), cx, |_, _| false);
    let download_open = window.use_keyed_state(SharedString::from(format!("table-download-open-{key}")), cx, |_, _| false);
    let fullscreen = window.use_keyed_state(SharedString::from(format!("table-full-{key}")), cx, |_, _| false);
    let copy_key = SharedString::from(format!("table-copy-{key}"));
    let copied = is_copied(&copy_key);
    let rows = Rc::new(data.rows.clone());

    let copy_items: Vec<(&'static str, Box<dyn Fn(&mut Window, &mut App)>)> =
        [("Markdown", table_markdown as fn(&[Vec<String>]) -> String), ("CSV", table_csv), ("TSV", table_tsv)]
            .into_iter()
            .map(|(label, format)| {
                let (rows, copy_key) = (rows.clone(), copy_key.clone());
                (label, Box::new(move |window: &mut Window, cx: &mut App| copy_with_feedback(copy_key.clone(), format(&rows), window, cx)) as _)
            })
            .collect();
    let toggle = |state: &Entity<bool>| {
        let state = state.clone();
        move |_: &gpui::ClickEvent, window: &mut Window, cx: &mut App| {
            state.update(cx, |o, _| *o = !*o);
            window.refresh();
        }
    };
    let mut controls = div().flex().items_center().justify_end().gap(zpx(4.)).child(
        div()
            .relative()
            .child(bare_button(copy_key.clone(), if copied { "check" } else { "copy" }, "Copy table", cx).on_click(toggle(&copy_open)))
            .when(*copy_open.read(cx), |d| d.child(table_menu(&format!("copy-{key}"), copy_open.clone(), copy_items, cx))),
    );
    #[cfg(not(target_family = "wasm"))]
    {
        let download_items: Vec<(&'static str, Box<dyn Fn(&mut Window, &mut App)>)> =
            [("CSV", "table.csv", table_csv as fn(&[Vec<String>]) -> String), ("Markdown", "table.md", table_markdown)]
                .into_iter()
                .map(|(label, name, format)| {
                    let rows = rows.clone();
                    (label, Box::new(move |_: &mut Window, cx: &mut App| save_file(name.to_string(), format(&rows), cx)) as _)
                })
                .collect();
        controls = controls.child(
            div()
                .relative()
                .child(
                    bare_button(SharedString::from(format!("table-download-{key}")), "download", "Download table", cx)
                        .on_click(toggle(&download_open)),
                )
                .when(*download_open.read(cx), |d| {
                    d.child(table_menu(&format!("download-{key}"), download_open.clone(), download_items, cx))
                }),
        );
    }
    #[cfg(target_family = "wasm")]
    let _ = &download_open;
    controls = controls.child(
        bare_button(SharedString::from(format!("table-full-btn-{key}")), "maximize-2", "View fullscreen", cx)
            .on_click(toggle(&fullscreen)),
    );
    let table = |id: String| {
        TextView::markdown(SharedString::from(id), data.source.clone()).style(text_view_style(14., 0., cx)).selectable(true)
    };
    let full = *fullscreen.read(cx);
    let viewport = window.viewport_size();
    div()
        .w_full()
        .flex()
        .flex_col()
        .gap(zpx(8.))
        .rounded(zpx(RADIUS_LG))
        .border_1()
        .border_color(hex(t.line))
        .bg(hex(t.bg_sidebar))
        .p(zpx(8.))
        .child(controls)
        .child(
            div()
                .id(SharedString::from(format!("table-scroll-{key}")))
                .max_h(zpx(300.))
                .overflow_scroll()
                .rounded(zpx(RADIUS_MD))
                .border_1()
                .border_color(hex(t.line))
                .bg(hex(t.bg_canvas))
                .child(table(format!("table-{key}")))
                .scrollbars(),
        )
        .when(full, |d| {
            let close = fullscreen.clone();
            d.child(deferred(
                anchored().position(gpui::Point::default()).child(
                    div()
                        .id(SharedString::from(format!("table-fullscreen-{key}")))
                        .w(viewport.width)
                        .h(viewport.height)
                        .occlude()
                        .flex()
                        .flex_col()
                        .bg(hex(t.bg_canvas))
                        .child(
                            div().flex().justify_end().p(zpx(16.)).child(
                                bare_button(SharedString::from(format!("table-exit-{key}")), "close", "Exit fullscreen", cx)
                                    .on_click(move |_, window, cx| {
                                        close.update(cx, |o, _| *o = false);
                                        window.refresh();
                                    }),
                            ),
                        )
                        .child(
                            div()
                                .id(SharedString::from(format!("table-full-scroll-{key}")))
                                .flex_1()
                                .min_h_0()
                                .overflow_scroll()
                                .px(zpx(16.))
                                .pb(zpx(16.))
                                .child(table(format!("table-full-view-{key}")))
                                .scrollbars(),
                        ),
                ),
            ).with_priority(2))
        })
        .into_any_element()
}

// Link safety --------------------------------------------------------------------------------

/// Streamdown's link-safety modal: "Open external link?" with Copy link / Open link.
/// `on_close` runs on Close, a backdrop press and after Open link.
pub fn link_prompt(url: String, on_close: Rc<dyn Fn(&mut Window, &mut App)>, window: &mut Window, cx: &mut App) -> AnyElement {
    let t = theme::active(cx);
    let copy_key = SharedString::from("link-prompt-copy");
    let copied = is_copied(&copy_key);
    let fg = hex(t.text);
    let panel = hex(t.bg_panel);
    let long = url.chars().count() > 100;
    let (copy_url, open_url) = (url.clone(), url.clone());
    let body = div()
        .relative()
        .flex()
        .flex_col()
        .gap(zpx(16.))
        .child(
            div()
                .id("link-prompt-close")
                .absolute()
                .top(zpx(-8.))
                .right(zpx(-8.))
                .p(zpx(4.))
                .rounded(zpx(RADIUS_MD))
                .cursor_pointer()
                .text_color(hex(t.muted))
                .hover(move |s| s.bg(panel).text_color(fg))
                .child(icon("close").size(zpx(16.)))
                .tooltip(|window, cx| gpui_component::tooltip::Tooltip::new("Close").build(window, cx))
                .on_click({
                    let on_close = on_close.clone();
                    move |_, window, cx| on_close(window, cx)
                }),
        )
        .child(
            div()
                .flex()
                .flex_col()
                .gap(zpx(8.))
                .child(
                    div()
                        .flex()
                        .items_center()
                        .gap(zpx(8.))
                        .t_lg()
                        .font_weight(FontWeight::SEMIBOLD)
                        .child(icon("external-link").size(zpx(20.)))
                        .child("Open external link?"),
                )
                .child(div().t_sm().text_color(hex(t.muted)).child("You're about to visit an external website.")),
        )
        .child(
            div()
                .id("link-prompt-url")
                .rounded(zpx(RADIUS_MD))
                .bg(panel)
                .p(zpx(12.))
                .font_family(MONO_FONT)
                .t_sm()
                .when(long, |d| d.max_h(zpx(128.)).overflow_y_scroll())
                .child(SelectableText::new("link-prompt-url-text", url.clone()))
                .scrollbars(),
        )
        .child(
            div()
                .flex()
                .gap(zpx(8.))
                .child(
                    div()
                        .id("link-prompt-copy")
                        .flex()
                        .flex_1()
                        .items_center()
                        .justify_center()
                        .gap(zpx(8.))
                        .rounded(zpx(RADIUS_MD))
                        .border_1()
                        .border_color(hex(t.line))
                        .bg(hex(t.bg_canvas))
                        .px(zpx(16.))
                        .py(zpx(8.))
                        .t_sm()
                        .font_weight(crate::theme::medium())
                        .cursor_pointer()
                        .hover(move |s| s.bg(panel))
                        .child(icon(if copied { "check" } else { "copy" }).size(zpx(14.)))
                        .child(if copied { "Copied" } else { "Copy link" })
                        .on_click(move |_, window, cx| copy_with_feedback(copy_key.clone(), copy_url.clone(), window, cx)),
                )
                .child(
                    div()
                        .id("link-prompt-open")
                        .flex()
                        .flex_1()
                        .items_center()
                        .justify_center()
                        .gap(zpx(8.))
                        .rounded(zpx(RADIUS_MD))
                        .bg(hex(t.coral))
                        .text_color(hex(t.text_on_accent))
                        .px(zpx(16.))
                        .py(zpx(8.))
                        .t_sm()
                        .font_weight(crate::theme::medium())
                        .cursor_pointer()
                        .hover(|s| s.opacity(0.9))
                        .child(icon("external-link").size(zpx(14.)))
                        .child("Open link")
                        .on_click({
                            let on_close = on_close.clone();
                            move |_, window, cx| {
                                crate::links::open_url(&open_url, cx);
                                on_close(window, cx);
                            }
                        }),
                ),
        );
    let width = zpx(448.).min(window.viewport_size().width - zpx(32.));
    div()
        .id("link-prompt-backdrop")
        .absolute()
        .inset_0()
        .bg(hex(t.bg_canvas).opacity(0.5))
        .flex()
        .items_center()
        .justify_center()
        .occlude()
        .on_mouse_down(gpui::MouseButton::Left, move |_, window, cx| on_close(window, cx))
        .child(
            div()
                .id("link-prompt-card")
                .w(width)
                .rounded(zpx(RADIUS_XL))
                .border_1()
                .border_color(hex(t.line))
                .bg(hex(t.bg_canvas))
                .text_color(fg)
                .p(zpx(24.))
                .shadow(theme::shadow_lg())
                .on_mouse_down(gpui::MouseButton::Left, |_, _, cx| cx.stop_propagation())
                .child(body),
        )
        .into_any_element()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn whole(language: &str, code: &str) -> Vec<(Range<usize>, u32)> {
        parse(&mut Vec::new(), find_syntax(language).unwrap(), code, false)
    }

    /// Parses every prefix in order with one set of kept parses, as a streamed block does.
    fn streamed(language: &str, prefixes: &[&str]) -> Vec<(Range<usize>, u32)> {
        let mut parses = Vec::new();
        let syntax = find_syntax(language).unwrap();
        prefixes.iter().map(|code| parse(&mut parses, syntax, code, false)).last().unwrap()
    }

    #[test]
    fn streamed_parse_matches_the_whole_parse() {
        let code = "const a = `multi\nline ${x} string`;\n/* block\n   comment */ let b: number = 1;\n// line\nfunction f() {\n  return \"s\";\n}\n";
        assert!(whole("ts", code).len() > 10);
        for end in 1..=code.len() {
            let prefixes: Vec<&str> = (1..=end).map(|n| &code[..n]).collect();
            assert_eq!(streamed("ts", &prefixes), whole("ts", &code[..end]), "prefix of {end} bytes");
        }
        let py = "def f():\n    \"\"\"doc\n    string\"\"\"\n    return 1\n";
        let prefixes: Vec<&str> = py.char_indices().map(|(ix, c)| &py[..ix + c.len_utf8()]).collect();
        assert_eq!(streamed("python", &prefixes), whole("python", py));
    }

    #[test]
    fn edited_last_line_and_earlier_line_match_the_whole_parse() {
        let a = "let x = 1;\nlet y = \"open";
        let b = "let x = 1;\nlet y = 2; // done";
        assert_eq!(streamed("ts", &[a, b]), whole("ts", b));
        // An earlier line changed: the kept parse no longer applies.
        let c = "/* x = 1;\nlet y = 2; // done";
        assert_eq!(streamed("ts", &[a, b, c]), whole("ts", c));
        assert_eq!(streamed("ts", &[a, b, c, b]), whole("ts", b));
    }
}
