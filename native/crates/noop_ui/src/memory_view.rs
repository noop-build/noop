//! Memory surfaces (Desktop `MemoryPanel.tsx`, `useMemoryEvents.ts`, `ThreadMemoryNotes`, the
//! group member card's memories). Gated by the `memory` capability. The model is
//! `memory_model.rs`. Every write is `memory/edit` or `memory/undo`, then a fresh
//! `memory/read`; nothing is updated optimistically.

use crate::theme::zpx;
use std::collections::HashMap;

use gpui::{
    AnyElement, AppContext as _, Context, Entity, InteractiveElement as _, IntoElement, ParentElement as _, SharedString,
    Styled as _, Window, div, prelude::FluentBuilder as _, relative,
};
use gpui_component::{
    Disableable as _, Sizable as _,
    button::{Button, ButtonVariants as _},
    input::{Escape, InputEvent, Textarea, TextareaState},
};
use noop_client::host::parse_iso_ms;
use serde_json::{Value, json};

use crate::{
    NoopApp,
    assets::icon,
    local_time,
    memory_model::{self as model, MemoryEntry, MemoryEvent, MemoryFile, MemoryTarget, Tone},
    sidebar_view::{Confirm, Confirmed, Page},
    theme::{self, Tokens, hex, hexa},
};

/// Memory state shared by every surface.
#[derive(Default)]
pub struct MemoryUi {
    /// Recent writes, newest first (`useMemoryEvents`).
    pub events: Vec<MemoryEvent>,
    started: bool,
    /// The open `MemoryPanel` (About you, or a bot's Memory tab).
    pub panel: Option<MemoryPanel>,
    /// The transcript notes' Undo in flight, and its error.
    pub notes_busy: Option<String>,
    pub notes_error: Option<String>,
    /// Bot id → its entries, for the group member card (`useBotMemoryEntries`).
    pub bot_entries: HashMap<String, Vec<MemoryEntry>>,
}

/// One `MemoryPanel`.
pub struct MemoryPanel {
    pub target: MemoryTarget,
    pub file: Option<MemoryFile>,
    pub load_error: Option<String>,
    pub action_error: Option<String>,
    pub busy: bool,
    pub draft: Entity<TextareaState>,
    /// The entry being edited and its field.
    pub editing: Option<(String, Entity<TextareaState>)>,
    /// The newest event of this file when it was last read.
    latest: Option<String>,
    /// An add landed: the next render empties the draft.
    clear_draft: bool,
}

fn error_text(error: &anyhow::Error) -> String {
    error.to_string()
}

fn parse_events(value: &Value) -> Vec<MemoryEvent> {
    value.as_array().map(|a| a.iter().filter_map(|e| serde_json::from_value(e.clone()).ok()).collect()).unwrap_or_default()
}

/// `formatWhen`: today's writes show the time, older ones the date.
fn format_when(ts: &str) -> String {
    let Some(ms) = parse_iso_ms(ts) else { return String::new() };
    if local_time::is_today(ms) { local_time::time_text(ms, "numeric") } else { local_time::short_date_text(ms) }
}

impl NoopApp {
    fn memory_bots(&self) -> Vec<(String, String)> {
        self.sidebar.bots.iter().map(|b| (b.bot_id.clone(), b.name.clone())).collect()
    }

    /// `useMemoryEvents`' start: seed from `memory/events { filter: { limit: 100 } }`, then
    /// merge every `memory/event`.
    pub fn start_memory(&mut self, cx: &mut Context<Self>) {
        if !self.caps().memory || self.memory.started {
            return;
        }
        self.memory.started = true;
        let host = self.host.clone();
        let seed = cx.spawn(async move |this, cx| {
            let Ok(past) = host.request("memory/events", json!({ "filter": { "limit": 100 } })).await else { return };
            let past = parse_events(&past);
            let _ = this.update(cx, |this, cx| {
                this.memory.events = model::merge_memory_events(&this.memory.events, &past, 200);
                this.memory_events_changed(None, cx);
            });
        });
        self._tasks.push(seed);
        if let Some(events) = self.host.memory_events() {
            let task = cx.spawn(async move |this, cx| {
                while let Ok(value) = events.recv().await {
                    let Ok(event) = serde_json::from_value::<MemoryEvent>(value) else { continue };
                    let alive = this.update(cx, |this, cx| {
                        this.memory.events = model::merge_memory_events(&this.memory.events, std::slice::from_ref(&event), 200);
                        this.memory_events_changed(Some(&event), cx);
                    });
                    if alive.is_err() {
                        break;
                    }
                }
            });
            self._tasks.push(task);
        }
    }

    /// Reloads what a write changed: the open panel when its newest event moved, and a cached
    /// member card's entries.
    fn memory_events_changed(&mut self, event: Option<&MemoryEvent>, cx: &mut Context<Self>) {
        if let Some(panel) = &self.memory.panel {
            let latest = self.memory.events.iter().find(|e| panel.target.matches(e)).map(|e| e.id.clone());
            if latest != panel.latest {
                self.load_memory_panel(cx);
            }
        }
        if let Some(MemoryTarget::Bot(bot_id)) = event.map(|e| model::memory_event_indicator(e, &[]).target) {
            if self.memory.bot_entries.contains_key(&bot_id) {
                self.load_bot_entries(bot_id, cx);
            }
        }
        // The notes sit in the last turn's row.
        if let Some(last) = self.turns.len().checked_sub(1) {
            self.list.remeasure_items(last..last + 1);
        }
        cx.notify();
    }

    /// Shows a memory file: "About you" or the bot's Memory tab (`onOpen` of the notes, the
    /// sidebar's "Memory").
    pub fn open_memory(&mut self, target: MemoryTarget, cx: &mut Context<Self>) {
        match target {
            MemoryTarget::User => {
                self.bots_ui.about_you = true;
                self.bots_ui.detail = None;
            }
            MemoryTarget::Bot(bot_id) => {
                self.bots_ui.about_you = false;
                self.bots_ui.detail = Some(bot_id);
                self.bots_ui.memory_tab = true;
            }
        }
        self.sidebar_ui.page = Page::Bots;
        cx.notify();
    }

    /// Makes the open panel show `target` (a new target starts with an empty draft).
    fn ensure_memory_panel(&mut self, target: MemoryTarget, window: &mut Window, cx: &mut Context<Self>) {
        if self.memory.panel.as_ref().is_some_and(|p| p.target == target) {
            return;
        }
        let placeholder = match target {
            MemoryTarget::User => "Something every bot should know about you, e.g. \"Prefers pnpm and small PRs.\"",
            MemoryTarget::Bot(_) => "A note for this bot, e.g. \"This repo runs tests with pnpm test.\"",
        };
        let draft = cx.new(|cx| TextareaState::new(window, cx).rows(2).placeholder(placeholder));
        cx.subscribe_in(&draft, window, |this, _, event: &InputEvent, _, cx| match event {
            // Cmd/Ctrl+Enter submits (`requestSubmit`).
            InputEvent::PressEnter { secondary: true, .. } => this.memory_add(cx),
            InputEvent::Change => cx.notify(),
            _ => {}
        })
        .detach();
        self.memory.panel = Some(MemoryPanel {
            target,
            file: None,
            load_error: None,
            action_error: None,
            busy: false,
            draft,
            editing: None,
            latest: None,
            clear_draft: false,
        });
        self.load_memory_panel(cx);
    }

    /// `load`: `memory/read { target }`.
    fn load_memory_panel(&mut self, cx: &mut Context<Self>) {
        let Some(panel) = self.memory.panel.as_mut() else { return };
        let target = panel.target.clone();
        panel.latest = self.memory.events.iter().find(|e| target.matches(e)).map(|e| e.id.clone());
        let host = self.host.clone();
        let task = cx.spawn(async move |this, cx| {
            let result = host.request("memory/read", json!({ "target": target.to_json() })).await;
            let _ = this.update(cx, |this, cx| {
                let Some(panel) = this.memory.panel.as_mut().filter(|p| p.target == target) else { return };
                match result.and_then(|v| Ok(serde_json::from_value::<MemoryFile>(v)?)) {
                    Ok(file) => {
                        panel.file = Some(file);
                        panel.load_error = None;
                    }
                    Err(error) => panel.load_error = Some(error_text(&error)),
                }
                cx.notify();
            });
        });
        self._tasks.push(task);
    }

    /// `run`: one write, then a re-read; `done` runs after a successful write.
    fn run_memory_write(&mut self, method: &'static str, params: Value, done: fn(&mut MemoryPanel), cx: &mut Context<Self>) {
        let Some(panel) = self.memory.panel.as_mut() else { return };
        if panel.busy {
            return;
        }
        panel.busy = true;
        panel.action_error = None;
        let target = panel.target.clone();
        let host = self.host.clone();
        cx.notify();
        let task = cx.spawn(async move |this, cx| {
            let result = host.request(method, params).await;
            let _ = this.update(cx, |this, cx| {
                let Some(panel) = this.memory.panel.as_mut().filter(|p| p.target == target) else { return };
                panel.busy = false;
                match result {
                    Ok(_) => {
                        done(panel);
                        this.load_memory_panel(cx);
                    }
                    Err(error) => panel.action_error = Some(error_text(&error)),
                }
                cx.notify();
            });
        });
        self._tasks.push(task);
    }

    /// The form's submit: `memory/edit { target, operations: [{ action: 'add', content }] }`.
    pub fn memory_add(&mut self, cx: &mut Context<Self>) {
        let Some(panel) = self.memory.panel.as_ref() else { return };
        let draft = panel.draft.read(cx).value().to_string();
        let entries = panel.file.as_ref().map(|f| f.entries.clone()).unwrap_or_default();
        let limit = panel.file.as_ref().map_or(0, |f| f.limit);
        if draft.trim().is_empty() || (limit > 0 && model::projected_memory_chars(&entries, &draft, None) > limit) {
            return;
        }
        let params = json!({ "target": panel.target.to_json(), "operations": [{ "action": "add", "content": draft }] });
        // `setDraft('')` once the add lands; the render clears the field (it needs the window).
        self.run_memory_write("memory/edit", params, |panel| panel.clear_draft = true, cx);
    }

    pub fn memory_start_edit(&mut self, entry_id: String, window: &mut Window, cx: &mut Context<Self>) {
        let Some(text) = self.memory.panel.as_ref().and_then(|p| p.file.as_ref()?.entries.iter().find(|e| e.id == entry_id).map(|e| e.text.clone())) else {
            return;
        };
        let field = cx.new(|cx| {
            let mut s = TextareaState::new(window, cx).rows(3);
            s.set_value(text, window, cx);
            s
        });
        cx.subscribe(&field, |_, _, event: &InputEvent, cx| {
            if matches!(event, InputEvent::Change) {
                cx.notify();
            }
        })
        .detach();
        field.update(cx, |f, cx| f.focus(window, cx));
        if let Some(panel) = self.memory.panel.as_mut() {
            panel.editing = Some((entry_id, field));
        }
        cx.notify();
    }

    /// Save: `memory/edit` with `[{ action: 'patch', entryId, content }]`.
    pub fn memory_save_edit(&mut self, cx: &mut Context<Self>) {
        let Some(panel) = self.memory.panel.as_ref() else { return };
        let Some((entry_id, field)) = panel.editing.clone() else { return };
        let text = field.read(cx).value().to_string();
        let entries = panel.file.as_ref().map(|f| f.entries.clone()).unwrap_or_default();
        let limit = panel.file.as_ref().map_or(0, |f| f.limit);
        if text.trim().is_empty() || (limit > 0 && model::projected_memory_chars(&entries, &text, Some(&entry_id)) > limit) {
            return;
        }
        let params = json!({ "target": panel.target.to_json(), "operations": [{ "action": "patch", "entryId": entry_id, "content": text }] });
        self.run_memory_write("memory/edit", params, |panel| panel.editing = None, cx);
    }

    /// Remove (after "Remove this memory?"): `memory/edit` with `[{ action: 'remove', entryId }]`.
    pub fn memory_remove(&mut self, entry_id: String, cx: &mut Context<Self>) {
        let Some(panel) = self.memory.panel.as_ref() else { return };
        let params = json!({ "target": panel.target.to_json(), "operations": [{ "action": "remove", "entryId": entry_id }] });
        self.run_memory_write("memory/edit", params, |_| {}, cx);
    }

    /// The panel's Undo: `memory/undo { eventId }`.
    pub fn memory_undo(&mut self, event_id: String, cx: &mut Context<Self>) {
        self.run_memory_write("memory/undo", json!({ "eventId": event_id }), |_| {}, cx);
    }

    /// The transcript notes' Undo: `memory/undo { eventId }` (the live event reloads the rest).
    pub fn memory_note_undo(&mut self, event_id: String, cx: &mut Context<Self>) {
        if self.memory.notes_busy.is_some() {
            return;
        }
        self.memory.notes_busy = Some(event_id.clone());
        self.memory.notes_error = None;
        let host = self.host.clone();
        cx.notify();
        let task = cx.spawn(async move |this, cx| {
            let result = host.request("memory/undo", json!({ "eventId": event_id })).await;
            let _ = this.update(cx, |this, cx| {
                this.memory.notes_busy = None;
                if let Err(error) = result {
                    this.memory.notes_error = Some(error_text(&error));
                }
                if let Some(last) = this.turns.len().checked_sub(1) {
                    this.list.remeasure_items(last..last + 1);
                }
                cx.notify();
            });
        });
        self._tasks.push(task);
    }

    /// `useBotMemoryEntries`: a member card's bot entries, read once and on its writes.
    pub fn load_bot_entries(&mut self, bot_id: String, cx: &mut Context<Self>) {
        if !self.caps().memory || bot_id.is_empty() {
            return;
        }
        self.memory.bot_entries.entry(bot_id.clone()).or_default();
        let host = self.host.clone();
        let task = cx.spawn(async move |this, cx| {
            let Ok(value) = host.request("memory/read", json!({ "target": { "layer": "bot", "botId": bot_id } })).await else { return };
            let Ok(file) = serde_json::from_value::<MemoryFile>(value) else { return };
            let _ = this.update(cx, |this, cx| {
                this.memory.bot_entries.insert(bot_id, file.entries);
                cx.notify();
            });
        });
        self._tasks.push(task);
    }

    // ---- rendering ----

    /// `MemoryPanel` for `target`, in its inset section.
    pub(crate) fn render_memory_panel(&mut self, target: MemoryTarget, empty_hint: String, window: &mut Window, cx: &mut Context<Self>) -> AnyElement {
        self.ensure_memory_panel(target, window, cx);
        if let Some(panel) = self.memory.panel.as_mut().filter(|p| p.clear_draft) {
            panel.clear_draft = false;
            let field = panel.draft.clone();
            field.update(cx, |s, cx| s.set_value("", window, cx));
        }
        let t = theme::active(cx);
        let bots = self.memory_bots();
        let all_events = self.memory.events.clone();
        let undoable = model::undoable_memory_event_ids(&all_events);
        let Some(panel) = self.memory.panel.as_ref() else { return div().into_any_element() };
        let entries = panel.file.as_ref().map(|f| f.entries.clone()).unwrap_or_default();
        let limit = panel.file.as_ref().map_or(0, |f| f.limit);
        let budget = model::memory_budget(panel.file.as_ref().map_or(0, |f| f.chars), limit);
        let busy = panel.busy;
        let draft = panel.draft.read(cx).value().to_string();
        let projected_add = (!draft.trim().is_empty()).then(|| model::projected_memory_chars(&entries, &draft, None));
        let add_over = projected_add.is_some_and(|p| limit > 0 && p > limit);
        let events: Vec<&MemoryEvent> = all_events.iter().filter(|e| panel.target.matches(e)).take(8).collect();

        let tone_color = |tone: Tone| match tone {
            Tone::Full => hex(t.danger),
            Tone::Warn => hex(t.amber),
            Tone::Ok => hex(t.muted),
        };
        let bar_color = match budget.tone {
            Tone::Full => hex(t.danger),
            Tone::Warn => hex(t.amber),
            Tone::Ok => hex(t.coral),
        };
        let n = entries.len();
        let mut column = div().id("memory-panel").flex().flex_col().gap_4().child(
            // `BudgetMeter`.
            div()
                .flex()
                .flex_col()
                .gap_1p5()
                .child(
                    div()
                        .flex()
                        .flex_row()
                        .justify_between()
                        .text_size(zpx(11.))
                        .child(div().text_color(hex(t.muted)).child(format!("{n} {}", if n == 1 { "entry" } else { "entries" })))
                        .child(div().text_color(tone_color(budget.tone)).child(format!("{}% · {}", budget.percent, budget.label))),
                )
                .child(
                    div()
                        .h(zpx(6.))
                        .w_full()
                        .rounded_full()
                        .overflow_hidden()
                        .bg(hex(t.text).opacity(0.08))
                        .child(div().h_full().rounded_full().bg(bar_color).w(relative(budget.percent as f32 / 100.0))),
                ),
        );
        if let Some(error) = &panel.load_error {
            column = column.child(error_line(error, &t));
        }
        if panel.file.is_some() && entries.is_empty() {
            column = column.child(
                div()
                    .px_4()
                    .py_5()
                    .rounded(zpx(theme::RADIUS_LG))
                    .border_1()
                    .border_dashed()
                    .border_color(hex(t.line))
                    .text_xs()
                    .text_color(hex(t.muted))
                    .text_center()
                    .child(empty_hint),
            );
        }
        if !entries.is_empty() {
            let mut list = div().flex().flex_col().gap_1p5();
            for entry in &entries {
                let editing = panel.editing.as_ref().filter(|(id, _)| id == &entry.id).map(|(_, f)| f.clone());
                list = list.child(match editing {
                    Some(field) => {
                        let text = field.read(cx).value().to_string();
                        let projected = model::projected_memory_chars(&entries, &text, Some(&entry.id));
                        let over = limit > 0 && projected > limit;
                        div()
                            .flex()
                            .flex_col()
                            .gap_2()
                            .p_2p5()
                            .rounded(zpx(theme::RADIUS_LG))
                            .border_1()
                            .border_color(hex(t.coral).opacity(0.5))
                            .bg(hex(t.bg_raised))
                            .capture_action(cx.listener(|this, _: &Escape, _, cx| {
                                cx.stop_propagation();
                                if let Some(panel) = this.memory.panel.as_mut() {
                                    panel.editing = None;
                                }
                                cx.notify();
                            }))
                            .child(Textarea::new(&field).h(zpx(72.)))
                            .child(
                                div()
                                    .flex()
                                    .flex_row()
                                    .items_center()
                                    .justify_between()
                                    .gap_2()
                                    .child(div().text_size(zpx(10.5)).text_color(if over { hex(t.danger) } else { hex(t.muted) }).child(if over {
                                        "Over the memory limit — shorten it or remove another entry.".to_string()
                                    } else {
                                        format!("{} / {} chars after saving", model::group_thousands(projected), model::group_thousands(limit))
                                    }))
                                    .child(
                                        div()
                                            .flex()
                                            .flex_row()
                                            .gap_1p5()
                                            .child(Button::new("memory-edit-cancel").ghost().xsmall().icon(icon("close")).label("Cancel").on_click(cx.listener(|this, _, _, cx| {
                                                if let Some(panel) = this.memory.panel.as_mut() {
                                                    panel.editing = None;
                                                }
                                                cx.notify();
                                            })))
                                            .child(
                                                Button::new("memory-edit-save")
                                                    .primary()
                                                    .xsmall()
                                                    .icon(icon("check"))
                                                    .label("Save")
                                                    .disabled(busy || text.trim().is_empty() || over)
                                                    .on_click(cx.listener(|this, _, _, cx| this.memory_save_edit(cx))),
                                            ),
                                    ),
                            )
                            .into_any_element()
                    }
                    None => {
                        let (edit_id, remove_id, remove_text) = (entry.id.clone(), entry.id.clone(), entry.text.clone());
                        div()
                            .flex()
                            .flex_row()
                            .items_start()
                            .gap_2()
                            .px_3()
                            .py_2p5()
                            .rounded(zpx(theme::RADIUS_LG))
                            .border_1()
                            .border_color(hex(t.line_soft))
                            .bg(hex(t.bg_raised))
                            .child(div().flex_1().min_w_0().text_size(zpx(13.)).child(entry.text.clone()))
                            .child(
                                div()
                                    .flex()
                                    .flex_row()
                                    .gap_0p5()
                                    .child(
                                        Button::new(SharedString::from(format!("memory-edit-{}", entry.id)))
                                            .ghost()
                                            .xsmall()
                                            .icon(icon("pencil"))
                                            .tooltip("Edit entry")
                                            .disabled(busy)
                                            .on_click(cx.listener(move |this, _, window, cx| this.memory_start_edit(edit_id.clone(), window, cx))),
                                    )
                                    .child(
                                        Button::new(SharedString::from(format!("memory-remove-{}", entry.id)))
                                            .ghost()
                                            .xsmall()
                                            .icon(icon("trash"))
                                            .tooltip("Remove entry")
                                            .disabled(busy)
                                            .on_click(cx.listener(move |this, _, _, cx| {
                                                this.sidebar_ui.confirm = Some(Confirm {
                                                    title: "Remove this memory?".into(),
                                                    body: remove_text.clone(),
                                                    button: "Remove",
                                                    danger: true,
                                                    action: Confirmed::RemoveMemory(remove_id.clone()),
                                                });
                                                cx.notify();
                                            })),
                                    ),
                            )
                            .into_any_element()
                    }
                });
            }
            column = column.child(list);
        }
        // The add form.
        column = column.child(
            div()
                .flex()
                .flex_col()
                .gap_2()
                .child(Textarea::new(&panel.draft).h(zpx(56.)))
                .child(
                    div()
                        .flex()
                        .flex_row()
                        .items_center()
                        .justify_between()
                        .gap_2()
                        .child(div().text_size(zpx(10.5)).text_color(if add_over { hex(t.danger) } else { hex(t.muted) }).child(if add_over {
                            "Over the memory limit — shorten it or remove another entry.".to_string()
                        } else if let Some(projected) = projected_add {
                            format!("{} / {} chars after adding", model::group_thousands(projected), model::group_thousands(limit))
                        } else {
                            "Bots never store secrets; entries with keys or tokens are refused.".to_string()
                        }))
                        .child(
                            Button::new("memory-add")
                                .primary()
                                .small()
                                .icon(icon(if busy { "loader" } else { "plus" }))
                                .label("Add memory")
                                .disabled(busy || draft.trim().is_empty() || add_over)
                                .on_click(cx.listener(|this, _, _, cx| this.memory_add(cx))),
                        ),
                ),
        );
        if let Some(error) = &panel.action_error {
            column = column.child(error_line(error, &t));
        }
        if !events.is_empty() {
            let mut list = div().flex().flex_col().gap_1();
            for event in events {
                let view = model::memory_event_indicator(event, &bots);
                let mut line = div()
                    .flex_1()
                    .min_w_0()
                    .overflow_hidden()
                    .whitespace_nowrap()
                    .text_ellipsis()
                    .text_color(hex(t.muted))
                    .child(div().flex().flex_row().gap_1().child(div().font_weight(gpui::FontWeight::MEDIUM).text_color(hex(t.text)).child(view.actor)).child(view.verb.to_lowercase()));
                if !view.text.is_empty() {
                    line = line.child(div().flex().flex_row().child(" · ").child(div().text_color(hex(t.text_secondary)).child(view.text.replace('\n', " "))));
                }
                line = line.child(div().ml_1p5().text_size(zpx(10.5)).child(format_when(&event.ts)));
                let id = event.id.clone();
                list = list.child(
                    div()
                        .flex()
                        .flex_row()
                        .items_center()
                        .gap_2()
                        .px_2()
                        .py_1p5()
                        .rounded(zpx(theme::RADIUS))
                        .text_xs()
                        .child(line.flex().flex_row().items_center())
                        .when(undoable.contains(&event.id), |d| {
                            d.child(
                                Button::new(SharedString::from(format!("memory-undo-{}", event.id)))
                                    .ghost()
                                    .xsmall()
                                    .icon(icon("undo-2"))
                                    .label("Undo")
                                    .disabled(busy)
                                    .on_click(cx.listener(move |this, _, _, cx| this.memory_undo(id.clone(), cx))),
                            )
                        }),
                );
            }
            column = column.child(
                div()
                    .flex()
                    .flex_col()
                    .gap_1p5()
                    .child(div().text_size(zpx(11.)).font_weight(gpui::FontWeight::SEMIBOLD).text_color(hex(t.muted)).child("RECENT CHANGES"))
                    .child(list),
            );
        }
        div()
            .p_5()
            .rounded(zpx(theme::RADIUS_LG))
            .border_1()
            .border_color(hex(t.line))
            .bg(hex(t.bg_panel))
            .child(column)
            .into_any_element()
    }

    /// `ThreadMemoryNotes`: the open thread's memory writes, oldest first.
    pub(crate) fn render_thread_memory_notes(&self, cx: &mut Context<Self>) -> Option<AnyElement> {
        if !self.caps().memory {
            return None;
        }
        let thread_events = model::memory_events_for_thread(&self.memory.events, self.selected.as_deref());
        if thread_events.is_empty() {
            return None;
        }
        let t = theme::active(cx);
        let bots = self.memory_bots();
        let undoable = model::undoable_memory_event_ids(&self.memory.events);
        let busy = self.memory.notes_busy.is_some();
        let mut column = div().flex().flex_col().gap_1p5().pt_2();
        for event in thread_events {
            let view = model::memory_event_indicator(event, &bots);
            let (undo_id, target) = (event.id.clone(), view.target.clone());
            column = column.child(
                div()
                    .flex()
                    .flex_row()
                    .items_center()
                    .gap_2p5()
                    .px_3()
                    .py_2()
                    .rounded(zpx(theme::RADIUS_LG))
                    .border_1()
                    .border_color(hex(t.line_soft))
                    .bg(hex(t.bg_panel))
                    .text_xs()
                    .child(div().flex_none().text_color(hex(t.coral)).child(icon("brain").size(zpx(14.))))
                    .child(
                        div()
                            .flex_1()
                            .min_w_0()
                            .child(
                                div()
                                    .flex()
                                    .flex_row()
                                    .child(div().font_weight(gpui::FontWeight::MEDIUM).child(view.verb))
                                    .child(div().text_color(hex(t.muted)).child(format!(" · {}", view.layer_label))),
                            )
                            .when(!view.text.is_empty(), |d| {
                                d.child(div().mt_0p5().overflow_hidden().whitespace_nowrap().text_ellipsis().text_color(hex(t.text_secondary)).child(view.text.replace('\n', " ")))
                            }),
                    )
                    .when(undoable.contains(&event.id), |d| {
                        d.child(
                            Button::new(SharedString::from(format!("memory-note-undo-{}", event.id)))
                                .ghost()
                                .xsmall()
                                .icon(icon("undo-2"))
                                .label("Undo")
                                .disabled(busy)
                                .on_click(cx.listener(move |this, _, _, cx| this.memory_note_undo(undo_id.clone(), cx))),
                        )
                    })
                    .child(
                        Button::new(SharedString::from(format!("memory-note-open-{}", event.id)))
                            .ghost()
                            .xsmall()
                            .icon(icon("external-link"))
                            .label("Open")
                            .on_click(cx.listener(move |this, _, _, cx| this.open_memory(target.clone(), cx))),
                    ),
            );
        }
        if let Some(error) = &self.memory.notes_error {
            column = column.child(div().px_1().text_size(zpx(11.)).text_color(hex(t.danger)).child(error.clone()));
        }
        Some(column.into_any_element())
    }
}

/// The member card's "Remembers N things" and the newest two entries.
pub(crate) fn party_memory(entries: &[MemoryEntry], t: &Tokens) -> Option<AnyElement> {
    if entries.is_empty() {
        return None;
    }
    let n = entries.len();
    let mut list = div().mt_0p5().flex().flex_col().gap_0p5();
    for entry in &entries[n.saturating_sub(2)..] {
        list = list.child(div().pl_1p5().border_l_1().border_color(hex(t.line)).overflow_hidden().whitespace_nowrap().text_ellipsis().child(entry.text.replace('\n', " ")));
    }
    Some(
        div()
            .mt_1()
            .text_size(zpx(11.))
            .text_color(hex(t.muted))
            .child(div().font_weight(gpui::FontWeight::MEDIUM).child(format!("Remembers {n} {}", if n == 1 { "thing" } else { "things" })))
            .child(list)
            .into_any_element(),
    )
}

fn error_line(message: &str, t: &Tokens) -> AnyElement {
    div()
        .px_3()
        .py_2()
        .rounded(zpx(theme::RADIUS))
        .border_1()
        .border_color(hex(t.danger).opacity(0.4))
        .bg(hexa(t.danger_soft))
        .text_xs()
        .text_color(hex(t.danger))
        .child(message.to_string())
        .into_any_element()
}
