//! The Schedules page (Desktop `SchedulesPage.tsx`): messages sent to an existing local chat
//! once or every day. `schedule/list {}` (every 5 s while the page is open), `schedule/save
//! <MessageDraft>` and `schedule/remove { id }`; each answers every row. Gated by `schedules`.

use crate::theme::zpx;
use gpui::{
    AnyElement, AppContext as _, Context, Entity, InteractiveElement as _, IntoElement, ParentElement as _, SharedString,
    StatefulInteractiveElement as _, Styled as _, Window, div, };
use gpui_component::{
    Disableable as _, Sizable as _,
    button::{Button, ButtonVariants as _},
    input::{Input, InputEvent, InputState, Textarea, TextareaState},
    menu::{DropdownMenu as _, PopupMenuItem},
};
use noop_client::host::parse_iso_ms;
use std::rc::Rc;

use serde::Deserialize;
use serde_json::{Value, json};

use crate::{
    NoopApp,
    assets::icon,
    local_time,
    sidebar_view::{Confirm, Confirmed, Page},
    theme::{self, hex},
};

/// `ScheduledMessage` (`MessageDraft` with its id and last delivery).
#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct ScheduledMessage {
    pub id: String,
    pub thread_id: String,
    /// "HH:mm" repeats daily; an ISO time with a zone runs once.
    pub time: String,
    pub text: String,
    pub enabled: bool,
    pub effort: Option<String>,
    pub last: Option<LastDelivery>,
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct LastDelivery {
    pub day: String,
    /// "sent" | "steered" | "waiting" | "failed".
    pub status: String,
    pub error: Option<String>,
}

/// `isDailyTime`: "HH:mm", 00:00–23:59.
pub fn is_daily_time(time: &str) -> bool {
    let b = time.as_bytes();
    b.len() == 5
        && b[2] == b':'
        && matches!((b[0], b[1]), (b'0'..=b'1', b'0'..=b'9') | (b'2', b'0'..=b'3'))
        && (b'0'..=b'5').contains(&b[3])
        && b[4].is_ascii_digit()
}

/// `agentEffortOptions`: harnesses whose CLI takes a per-turn reasoning effort.
fn effort_options(harness: &str) -> Option<[(&'static str, &'static str); 4]> {
    matches!(harness, "codex" | "grok" | "copilot").then_some([("low", "Low"), ("medium", "Medium"), ("high", "High"), ("xhigh", "Extra High (xhigh)")])
}

/// One local chat the form offers (`chats` of `SchedulesPage`).
#[derive(Clone, Debug)]
pub struct ScheduleChat {
    pub id: String,
    pub title: String,
    pub harness: String,
}

/// The open form (`draft` with its `once` flag).
pub struct ScheduleDraft {
    pub id: Option<String>,
    pub thread_id: String,
    pub once: bool,
    pub enabled: bool,
    pub effort: Option<String>,
    /// The row's last delivery, sent back unchanged (`{ ...row, once }`).
    last: Option<LastDelivery>,
    pub time: Entity<InputState>,
    pub text: Entity<TextareaState>,
    /// `thread/read` of the chosen chat: its model and effort, for the info line.
    pub chat_model: Option<String>,
    pub chat_effort: Option<String>,
}

#[derive(Default)]
pub struct SchedulesUi {
    pub rows: Vec<ScheduledMessage>,
    pub draft: Option<ScheduleDraft>,
    pub error: String,
    pub saving: bool,
    polling: bool,
}

/// The `MessageDraft` the form saves: `time` is "HH:mm", or the ISO instant of a local
/// date-time for a one-off.
pub fn draft_payload(id: Option<&str>, thread_id: &str, once: bool, time_field: &str, text: &str, enabled: bool, effort: Option<&str>, last: Option<&LastDelivery>) -> Value {
    let time = if once { local_time::local_text_to_utc_iso(time_field).unwrap_or_default() } else { time_field.trim().to_string() };
    let mut payload = json!({ "threadId": thread_id, "time": time, "text": text, "enabled": enabled });
    if let Some(id) = id {
        payload["id"] = id.into();
    }
    if let Some(effort) = effort {
        payload["effort"] = effort.into();
    }
    if let Some(last) = last {
        let mut value = json!({ "day": last.day, "status": last.status });
        if let Some(error) = &last.error {
            value["error"] = error.clone().into();
        }
        payload["last"] = value;
    }
    payload
}

/// One `<option>`: its label, whether it is the selected one, and what picking it does.
type SelectOption = (String, bool, Rc<dyn Fn(&mut NoopApp, &mut Window, &mut Context<NoopApp>)>);

/// A `<select>`: a button showing the selected option that opens the options as a menu.
fn select_button(id: &'static str, options: Vec<SelectOption>, cx: &mut Context<NoopApp>) -> impl IntoElement + use<> {
    let selected = options.iter().find(|o| o.1).map(|o| o.0.clone()).unwrap_or_default();
    let (options, app) = (Rc::new(options), cx.entity().downgrade());
    Button::new(id).outline().small().label(selected).dropdown_caret(true).dropdown_menu(move |mut menu, _, _| {
        for (label, checked, pick) in options.iter() {
            let (pick, app) = (pick.clone(), app.clone());
            menu = menu.item(PopupMenuItem::new(label.clone()).checked(*checked).on_click(move |_, window, cx| {
                let _ = app.update(cx, |this, cx| pick(this, window, cx));
            }));
        }
        menu
    })
}

fn parse_rows(value: Value) -> Vec<ScheduledMessage> {
    serde_json::from_value(value).unwrap_or_default()
}

impl NoopApp {
    /// The form's chats: open local chats that are not archived and not team members.
    pub fn schedule_chats(&self) -> Vec<ScheduleChat> {
        self.sidebar
            .chats
            .iter()
            .filter(|c| !self.sidebar.state.archived_thread_ids.contains_key(&c.thread_id))
            .filter(|c| !self.sidebar.parties.iter().any(|p| p.role == "member" && p.thread_id.as_deref() == Some(c.thread_id.as_str())))
            .map(|c| ScheduleChat {
                id: c.thread_id.clone(),
                title: self.sidebar.title_of(c),
                harness: self.sidebar.bot_of_thread(&c.thread_id).and_then(|b| b.harness.clone()).unwrap_or_default(),
            })
            .collect()
    }

    /// Opens the page: lists now, then every 5 s while it stays open.
    pub fn open_schedules(&mut self, cx: &mut Context<Self>) {
        self.sidebar_ui.page = Page::Schedules;
        self.refresh_schedules(cx);
        if !self.schedules.polling {
            self.schedules.polling = true;
            let task = cx.spawn(async move |this, cx| {
                loop {
                    cx.background_executor().timer(std::time::Duration::from_secs(5)).await;
                    let Ok(open) = this.update(cx, |this, cx| {
                        let open = this.sidebar_ui.page == Page::Schedules;
                        if open {
                            this.refresh_schedules(cx);
                        } else {
                            this.schedules.polling = false;
                        }
                        open
                    }) else {
                        return;
                    };
                    if !open {
                        return;
                    }
                }
            });
            self._tasks.push(task);
        }
        cx.notify();
    }

    fn refresh_schedules(&mut self, cx: &mut Context<Self>) {
        let host = self.host.clone();
        let task = cx.spawn(async move |this, cx| {
            let result = host.request("schedule/list", json!({})).await;
            let _ = this.update(cx, |this, cx| {
                match result {
                    Ok(rows) => this.schedules.rows = parse_rows(rows),
                    Err(error) => this.schedules.error = error.to_string(),
                }
                cx.notify();
            });
        });
        self._tasks.push(task);
    }

    /// `change`: one write; its answer replaces the rows and closes the form.
    fn change_schedules(&mut self, method: &'static str, params: Value, cx: &mut Context<Self>) {
        self.schedules.saving = true;
        self.schedules.error.clear();
        let host = self.host.clone();
        cx.notify();
        let task = cx.spawn(async move |this, cx| {
            let result = host.request(method, params).await;
            let _ = this.update(cx, |this, cx| {
                this.schedules.saving = false;
                match result {
                    Ok(rows) => {
                        this.schedules.rows = parse_rows(rows);
                        this.schedules.draft = None;
                    }
                    Err(error) => this.schedules.error = error.to_string(),
                }
                cx.notify();
            });
        });
        self._tasks.push(task);
    }

    /// "New schedule" (no row) or Edit.
    pub fn open_schedule_form(&mut self, row: Option<ScheduledMessage>, window: &mut Window, cx: &mut Context<Self>) {
        let chats = self.schedule_chats();
        let (id, thread_id, once, time, text, enabled, effort, last) = match row {
            Some(row) => {
                let once = !is_daily_time(&row.time);
                let time = if once { parse_iso_ms(&row.time).map(local_time::naive_local_text).unwrap_or_default() } else { row.time.clone() };
                (Some(row.id), row.thread_id, once, time, row.text, row.enabled, row.effort, row.last)
            }
            None => {
                let selected = self.selected.clone().filter(|s| chats.iter().any(|c| &c.id == s)).unwrap_or_default();
                (None, selected, false, "10:00".to_string(), String::new(), true, None, None)
            }
        };
        let time_field = cx.new(|cx| {
            let mut s = InputState::new(window, cx);
            s.set_value(time, window, cx);
            s
        });
        let text_field = cx.new(|cx| {
            let mut s = TextareaState::new(window, cx).rows(4).placeholder("What should the agent do?");
            s.set_value(text, window, cx);
            s
        });
        for field in [time_field.clone()] {
            cx.subscribe(&field, |_, _, e: &InputEvent, cx| {
                if matches!(e, InputEvent::Change) {
                    cx.notify();
                }
            })
            .detach();
        }
        cx.subscribe(&text_field, |_, _, e: &InputEvent, cx| {
            if matches!(e, InputEvent::Change) {
                cx.notify();
            }
        })
        .detach();
        self.schedules.draft = Some(ScheduleDraft {
            id,
            thread_id: String::new(),
            once,
            enabled,
            effort,
            last,
            time: time_field,
            text: text_field,
            chat_model: None,
            chat_effort: None,
        });
        self.pick_schedule_chat(thread_id, false, cx);
    }

    /// Picks the form's chat (`effort` resets when the user changes it) and reads its settings.
    pub fn pick_schedule_chat(&mut self, thread_id: String, reset_effort: bool, cx: &mut Context<Self>) {
        let Some(draft) = self.schedules.draft.as_mut() else { return };
        draft.thread_id = thread_id.clone();
        draft.chat_model = None;
        draft.chat_effort = None;
        if reset_effort {
            draft.effort = None;
        }
        cx.notify();
        if thread_id.is_empty() {
            return;
        }
        let host = self.host.clone();
        let task = cx.spawn(async move |this, cx| {
            let Ok(thread) = host.read_thread(&thread_id).await else { return };
            let _ = this.update(cx, |this, cx| {
                if let Some(draft) = this.schedules.draft.as_mut().filter(|d| d.thread_id == thread_id) {
                    draft.chat_model = thread.model_ref;
                    draft.chat_effort = thread.reasoning_effort;
                    cx.notify();
                }
            });
        });
        self._tasks.push(task);
    }

    /// Frequency: switching clears the time (`time: ''`).
    pub fn set_schedule_once(&mut self, once: bool, window: &mut Window, cx: &mut Context<Self>) {
        let Some(draft) = self.schedules.draft.as_mut() else { return };
        if draft.once != once {
            draft.once = once;
            draft.time.update(cx, |s, cx| s.set_value("", window, cx));
        }
        cx.notify();
    }

    /// Submit: `schedule/save` with the draft (without `once`).
    pub fn save_schedule(&mut self, cx: &mut Context<Self>) {
        let Some(draft) = self.schedules.draft.as_ref() else { return };
        let text = draft.text.read(cx).value().to_string();
        let time = draft.time.read(cx).value().to_string();
        if self.schedules.saving || draft.thread_id.is_empty() || text.trim().is_empty() || time.trim().is_empty() {
            return;
        }
        let payload = draft_payload(draft.id.as_deref(), &draft.thread_id, draft.once, &time, &text, draft.enabled, draft.effort.as_deref(), draft.last.as_ref());
        self.change_schedules("schedule/save", payload, cx);
    }

    /// Pause / Resume: `schedule/save { ...row, enabled: !enabled }`.
    pub fn toggle_schedule(&mut self, row: &ScheduledMessage, cx: &mut Context<Self>) {
        let payload = draft_payload(Some(&row.id), &row.thread_id, false, &row.time, &row.text, !row.enabled, row.effort.as_deref(), row.last.as_ref());
        self.change_schedules("schedule/save", payload, cx);
    }

    /// Delete (after "Delete schedule at …?"): `schedule/remove { id }`.
    pub fn remove_schedule(&mut self, id: String, cx: &mut Context<Self>) {
        self.change_schedules("schedule/remove", json!({ "id": id }), cx);
    }

    pub(crate) fn render_schedules_page(&mut self, cx: &mut Context<Self>) -> AnyElement {
        let t = theme::active(cx);
        let chats = self.schedule_chats();
        let ui = &self.schedules;
        let saving = ui.saving;
        let has_draft = ui.draft.is_some();
        let mut page = div().w_full().max_w(zpx(760.)).mx_auto().px_6().py_6().flex().flex_col().gap_5().child(
            div()
                .flex()
                .flex_row()
                .items_center()
                .gap_3()
                .child(div().size(zpx(38.)).rounded(zpx(theme::RADIUS)).border_1().border_color(hex(t.line)).bg(hex(t.bg_raised)).flex().items_center().justify_center().text_color(hex(t.coral)).child(icon("clock-3")))
                .child(div().flex_1().text_size(zpx(21.)).font_weight(gpui::FontWeight::SEMIBOLD).child("Schedules"))
                .child(
                    Button::new("schedules-new")
                        .primary()
                        .small()
                        .icon(icon("plus"))
                        .label("New schedule")
                        .disabled(has_draft || chats.is_empty())
                        .on_click(cx.listener(|this, _, window, cx| this.open_schedule_form(None, window, cx))),
                ),
        );
        page = page.child(div().text_xs().text_color(hex(t.muted)).child(format!(
            "Times shown in {}. Keep Noop running and your computer awake. Busy chats receive a steer when supported. Otherwise the message waits for the chat to become idle.",
            local_time::time_zone_name()
        )));
        if !ui.error.is_empty() {
            page = page.child(div().text_xs().text_color(hex(t.danger)).child(ui.error.clone()));
        }
        if let Some(draft) = &ui.draft {
            page = page.child(self.render_schedule_form(draft, &chats, cx));
        }
        let ui = &self.schedules;
        if ui.rows.is_empty() && ui.draft.is_none() {
            page = page.child(
                div()
                    .px_6()
                    .py_12()
                    .rounded(zpx(theme::RADIUS_LG))
                    .border_1()
                    .border_dashed()
                    .border_color(hex(t.line))
                    .text_center()
                    .text_sm()
                    .text_color(hex(t.muted))
                    .child(if chats.is_empty() {
                        "Start a local chat first to schedule a message."
                    } else {
                        "Schedule a message to continue an existing chat once or every day."
                    }),
            );
        }
        let mut list = div().flex().flex_col();
        for row in ui.rows.clone() {
            let chat = chats.iter().find(|c| c.id == row.thread_id);
            let once = !is_daily_time(&row.time);
            let at = once.then(|| parse_iso_ms(&row.time)).flatten();
            let time = at.map(local_time::time_text_seconds).unwrap_or_else(|| row.time.clone());
            let label = match at {
                Some(ms) => format!("Once · {}", local_time::date_text(ms)),
                None => "Daily".into(),
            };
            let finished = once && row.last.as_ref().is_some_and(|l| l.status != "waiting");
            let id6: String = row.thread_id.chars().rev().take(6).collect::<Vec<_>>().into_iter().rev().collect();
            let mut title = match chat {
                Some(chat) => format!("{} · {}", chat.harness, chat.title),
                None => "Unavailable chat".into(),
            };
            title.push_str(&format!(" · {id6}"));
            if let Some(effort) = &row.effort {
                title.push_str(&format!(" · {effort}"));
            }
            let status = row.last.as_ref().map(|l| {
                let text = l.error.clone().unwrap_or_else(|| {
                    match l.status.as_str() {
                        "sent" => "Sent",
                        "steered" => "Steered",
                        "waiting" => "Waiting for idle",
                        "failed" => "Failed",
                        other => other,
                    }
                    .to_string()
                });
                (format!("{} · {text}", l.day), l.error.is_some())
            });
            let (toggle_row, edit_row, delete_row, delete_time) = (row.clone(), row.clone(), row.clone(), time.clone());
            let mut actions = div().flex().flex_row().items_center().gap_1();
            if !finished {
                actions = actions.child(
                    Button::new(SharedString::from(format!("schedule-toggle-{}", row.id)))
                        .outline()
                        .small()
                        .icon(icon(if row.enabled { "pause" } else { "play" }))
                        .label(if row.enabled { "Pause" } else { "Resume" })
                        .tooltip(format!("{} schedule at {time}", if row.enabled { "Pause" } else { "Resume" }))
                        .disabled(saving || has_draft)
                        .on_click(cx.listener(move |this, _, _, cx| this.toggle_schedule(&toggle_row, cx))),
                );
            }
            actions = actions
                .child(
                    Button::new(SharedString::from(format!("schedule-edit-{}", row.id)))
                        .ghost()
                        .small()
                        .icon(icon("pencil"))
                        .tooltip("Edit schedule")
                        .disabled(saving || has_draft || finished)
                        .on_click(cx.listener(move |this, _, window, cx| this.open_schedule_form(Some(edit_row.clone()), window, cx))),
                )
                .child(
                    Button::new(SharedString::from(format!("schedule-delete-{}", row.id)))
                        .ghost()
                        .small()
                        .icon(icon("trash"))
                        .tooltip("Delete schedule")
                        .disabled(saving || has_draft)
                        .on_click(cx.listener(move |this, _, _, cx| {
                            this.sidebar_ui.confirm = Some(Confirm {
                                title: format!("Delete schedule at {delete_time}?"),
                                body: delete_row.text.clone(),
                                button: "Delete",
                                danger: true,
                                action: Confirmed::DeleteSchedule(delete_row.id.clone()),
                            });
                            cx.notify();
                        })),
                );
            list = list.child(
                div()
                    .flex()
                    .flex_row()
                    .items_start()
                    .gap_4()
                    .py_4()
                    .border_b_1()
                    .border_color(hex(t.line_soft))
                    .child(
                        div()
                            .flex()
                            .flex_col()
                            .gap_1()
                            .child(div().text_size(zpx(18.)).font_weight(gpui::FontWeight::BOLD).child(time.clone()))
                            .child(div().text_xs().text_color(hex(t.muted)).child(format!("{label}{}", if !row.enabled && !finished { " · Paused" } else { "" }))),
                    )
                    .child(
                        div()
                            .flex_1()
                            .min_w_0()
                            .flex()
                            .flex_col()
                            .gap_1p5()
                            .child(div().text_sm().font_weight(gpui::FontWeight::MEDIUM).overflow_hidden().whitespace_nowrap().text_ellipsis().child(title))
                            .child(div().text_xs().text_color(hex(t.muted)).line_clamp(3).child(row.text.clone()))
                            .children(status.map(|(text, error)| div().text_xs().text_color(if error { hex(t.danger) } else { hex(t.muted) }).child(text))),
                    )
                    .child(actions),
            );
        }
        div().id("schedules-page").flex_1().min_w_0().h_full().overflow_y_scroll().bg(hex(t.bg_canvas)).child(page.child(list)).into_any_element()
    }

    fn render_schedule_form(&self, draft: &ScheduleDraft, chats: &[ScheduleChat], cx: &mut Context<Self>) -> AnyElement {
        let t = theme::active(cx);
        let target = chats.iter().find(|c| c.id == draft.thread_id);
        let efforts = target.and_then(|c| effort_options(&c.harness));
        let text = draft.text.read(cx).value().to_string();
        let saving = self.schedules.saving;
        let label = |text: &str| div().text_xs().font_weight(gpui::FontWeight::MEDIUM).child(text.to_string());
        // Chat: a `<select required>` with "Choose a local chat", then "harness · title · id6".
        let mut chat_options: Vec<SelectOption> = vec![("Choose a local chat".into(), draft.thread_id.is_empty(), Rc::new(|this: &mut NoopApp, _: &mut Window, cx: &mut Context<NoopApp>| this.pick_schedule_chat(String::new(), true, cx)))];
        for chat in chats {
            let id6: String = chat.id.chars().rev().take(6).collect::<Vec<_>>().into_iter().rev().collect();
            let id = chat.id.clone();
            chat_options.push((format!("{} · {} · {id6}", chat.harness, chat.title), chat.id == draft.thread_id, Rc::new(move |this: &mut NoopApp, _: &mut Window, cx: &mut Context<NoopApp>| this.pick_schedule_chat(id.clone(), true, cx))));
        }
        let chat_select = select_button("schedule-chat", chat_options, cx);
        let once = draft.once;
        let frequency = select_button(
            "schedule-frequency",
            vec![
                ("Daily".into(), !once, Rc::new(|this: &mut NoopApp, window: &mut Window, cx: &mut Context<NoopApp>| this.set_schedule_once(false, window, cx))),
                ("Once".into(), once, Rc::new(|this: &mut NoopApp, window: &mut Window, cx: &mut Context<NoopApp>| this.set_schedule_once(true, window, cx))),
            ],
            cx,
        );
        let mut form = div()
            .flex()
            .flex_col()
            .gap_4()
            .p_5()
            .rounded(zpx(theme::RADIUS_LG))
            .border_1()
            .border_color(hex(t.line))
            .bg(hex(t.bg_raised))
            .text_xs()
            .child(
                div()
                    .flex()
                    .flex_row()
                    .flex_wrap()
                    .gap_3()
                    .child(div().flex_1().min_w(zpx(200.)).flex().flex_col().gap_2().child(label("Chat")).child(chat_select))
                    .child(div().flex().flex_col().gap_2().child(label("Frequency")).child(frequency))
                    .child(
                        div()
                            .flex()
                            .flex_col()
                            .gap_2()
                            .w(zpx(220.))
                            .child(label(if once { "Date and time" } else { "Time" }))
                            .child(Input::new(&draft.time).small()),
                    ),
            );
        if let Some(target) = target {
            let info: Vec<String> = [Some(target.harness.clone()), Some(draft.chat_model.clone().unwrap_or_else(|| "Chat default".into())), draft.chat_effort.clone()]
                .into_iter()
                .flatten()
                .filter(|s| !s.is_empty())
                .collect();
            form = form.child(div().text_color(hex(t.muted)).child(info.join(" · ")));
        }
        if let Some(efforts) = efforts {
            let mut options: Vec<SelectOption> = vec![("Use chat setting".into(), draft.effort.is_none(), Rc::new(|this: &mut NoopApp, _: &mut Window, cx: &mut Context<NoopApp>| {
                if let Some(d) = this.schedules.draft.as_mut() {
                    d.effort = None;
                }
                cx.notify();
            }))];
            for (value, name) in efforts {
                options.push((name.into(), draft.effort.as_deref() == Some(value), Rc::new(move |this: &mut NoopApp, _: &mut Window, cx: &mut Context<NoopApp>| {
                    if let Some(d) = this.schedules.draft.as_mut() {
                        d.effort = Some(value.to_string());
                    }
                    cx.notify();
                })));
            }
            form = form.child(div().flex().flex_col().gap_2().child(label("Reasoning effort for new turns")).child(select_button("schedule-effort", options, cx)));
        }
        form.child(div().flex().flex_col().gap_2().child(label("Message")).child(Textarea::new(&draft.text).h(zpx(96.))))
            .child(
                div()
                    .flex()
                    .flex_row()
                    .justify_end()
                    .gap_2()
                    .child(Button::new("schedule-cancel").ghost().small().label("Cancel").disabled(saving).on_click(cx.listener(|this, _, _, cx| {
                        this.schedules.draft = None;
                        cx.notify();
                    })))
                    .child(
                        Button::new("schedule-save")
                            .primary()
                            .small()
                            .label(if draft.id.is_some() { "Save changes" } else { "Create schedule" })
                            .disabled(saving || target.is_none() || text.trim().is_empty())
                            .on_click(cx.listener(|this, _, _, cx| this.save_schedule(cx))),
                    ),
            )
            .into_any_element()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // shared/schedules.ts `isDailyTime` (/^([01]\d|2[0-3]):[0-5]\d$/).
    #[test]
    fn daily_times_are_hh_mm() {
        for ok in ["00:00", "09:30", "19:59", "23:59"] {
            assert!(is_daily_time(ok), "{ok}");
        }
        for bad in ["24:00", "9:30", "12:60", "2026-12-20T10:00:00.000Z", ""] {
            assert!(!is_daily_time(bad), "{bad}");
        }
    }

    // SchedulesPage.tsx: `api.save(message)` sends the draft without `once`; Pause/Resume
    // sends `{ ...row, enabled: !row.enabled }`.
    #[test]
    fn payload_is_the_message_draft() {
        assert_eq!(
            draft_payload(None, "t1", false, "10:00", "Check CI", true, None, None),
            json!({ "threadId": "t1", "time": "10:00", "text": "Check CI", "enabled": true })
        );
        let last = LastDelivery { day: "2026-12-19".into(), status: "sent".into(), error: None };
        assert_eq!(
            draft_payload(Some("s1"), "t1", false, "10:00", "Check CI", false, Some("high"), Some(&last)),
            json!({ "id": "s1", "threadId": "t1", "time": "10:00", "text": "Check CI", "enabled": false, "effort": "high", "last": { "day": "2026-12-19", "status": "sent" } })
        );
        // A one-off's local date-time becomes an ISO instant.
        let once = draft_payload(None, "t1", true, "2027-02-01T09:00", "x", true, None, None);
        assert!(once["time"].as_str().unwrap().ends_with('Z'));
    }
}
