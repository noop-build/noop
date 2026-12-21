//! The conversation controls around the transcript, ported from the TS chat UI:
//! `useUnifiedAgentChat` (send, steer, interrupt, approval and user-input answers, goal,
//! the watch's end), `ConversationWorkspace` (prompt queue, auto-approval, retry, goal and
//! retry banners, error banner) and `UnifiedChatComposer` (keys, slash commands, pickers,
//! history recall, edit session, attachments), plus `ApprovalCard`, `UserInputCard` and
//! `NoticeToaster`.

use crate::theme::zpx;
use std::collections::{HashMap, HashSet};

use gpui::{
    AnyElement, AppContext as _, Context, Entity, InteractiveElement as _, IntoElement, KeyDownEvent,
    ParentElement as _, SharedString, StatefulInteractiveElement as _, Styled as _, Window, div,
    prelude::FluentBuilder as _, };
use gpui_component::{
    ActiveTheme as _, Disableable as _, Sizable as _,
    button::{Button, ButtonVariants as _},
    menu::{DropdownMenu as _, PopupMenuItem},
    input::{
        Enter, Escape, IndentInline, Input, InputEvent, InputState, MoveDown, MoveUp, OutdentInline, RopeExt as _,
        Textarea, TextareaState,
    },
};
/// A queued message being dragged by its grip; it renders as the drag preview.
#[derive(Clone)]
pub struct DraggedQueued {
    pub id: String,
    pub text: String,
}

impl gpui::Render for DraggedQueued {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let theme = cx.theme();
        div().px_2().py_1().rounded_md().border_1().border_color(theme.border).bg(theme.background).shadow_md().text_xs().child(self.text.clone())
    }
}

use noop_client::{
    host::unique_id,
    protocol::{Approval, Thread, ThreadGoal, UserInputRequest},
};
use serde_json::{Value, json};

use crate::{
    MONO_FONT, NoopApp,
    approval_model::{self, JUSTIFICATION_COLLAPSE_CHARS},
    composer_model::{
        self, Attachment, FollowUp, InteractionMode, ModelChoice, PERMISSION_MODES, PermissionMode, PrimaryAction,
        QueuedMessage, SendState, SendStateInput, SlashCommand,
    },
    notice_model::{self, KeyValueStorage, NoticeChannel, NoticeSegment, ToastNotice},
};

/// `noop:chat-permission-mode:v1`: the web app's permission mode key (cloud-agent-chat.tsx).
const PERMISSION_MODE_STORAGE_KEY: &str = "noop:chat-permission-mode:v1";
/// Desktop's renderer localStorage keys (DesktopApp.tsx), kept in `native-ui.json` here.
pub(crate) const FOLLOW_UP_BEHAVIOR_KEY: &str = "noop.desktop.follow-up-behavior.v1";
const SELECTED_MODELS_BY_AGENT_KEY: &str = "noop.desktop.models-by-agent.v1";
/// `useAgentWorkspace`'s `storageKey` for the local project: the chat open last.
pub(crate) const SELECTED_THREAD_KEY: &str = "noop.desktop.selected-thread.v1";
const WAIT_EXPIRED_APPROVAL: &str = "This approval belonged to an earlier closed session and has expired. Send a new message or retry the turn to run it now.";
const RESPONSE_BLOCKED: &str = "Respond to the pending approval or question above";

/// Preferences under the keys the TS UI uses: the browser's localStorage on the web; on
/// desktop, where the TS renderer's localStorage is out of reach, a flat JSON object in
/// `$NOOP_HOME/config/native-ui.json` (in memory when the host gives no path).
#[derive(Default)]
pub struct Prefs {
    #[cfg(not(target_family = "wasm"))]
    memory: std::cell::RefCell<HashMap<String, String>>,
    #[cfg(not(target_family = "wasm"))]
    file: Option<std::path::PathBuf>,
}

impl Prefs {
    /// Loads `file` (a missing or unreadable file starts empty).
    #[cfg(not(target_family = "wasm"))]
    pub fn from_file(file: Option<std::path::PathBuf>) -> Self {
        let memory = file
            .as_ref()
            .and_then(|f| std::fs::read_to_string(f).ok())
            .and_then(|text| serde_json::from_str::<HashMap<String, String>>(&text).ok())
            .unwrap_or_default();
        Self { memory: std::cell::RefCell::new(memory), file }
    }

    #[cfg(target_family = "wasm")]
    pub fn from_file(_: Option<std::path::PathBuf>) -> Self {
        Self::default()
    }
}

impl KeyValueStorage for Prefs {
    fn get_item(&self, key: &str) -> Option<String> {
        #[cfg(target_family = "wasm")]
        {
            web_sys::window()?.local_storage().ok()??.get_item(key).ok()?
        }
        #[cfg(not(target_family = "wasm"))]
        {
            self.memory.borrow().get(key).cloned()
        }
    }

    fn set_item(&self, key: &str, value: &str) {
        #[cfg(target_family = "wasm")]
        if let Some(storage) = web_sys::window().and_then(|w| w.local_storage().ok().flatten()) {
            let _ = storage.set_item(key, value);
        }
        #[cfg(not(target_family = "wasm"))]
        {
            self.memory.borrow_mut().insert(key.to_string(), value.to_string());
            self.save();
        }
    }

    fn remove_item(&self, key: &str) {
        #[cfg(target_family = "wasm")]
        if let Some(storage) = web_sys::window().and_then(|w| w.local_storage().ok().flatten()) {
            let _ = storage.remove_item(key);
        }
        #[cfg(not(target_family = "wasm"))]
        if self.memory.borrow_mut().remove(key).is_some() {
            self.save();
        }
    }
}

#[cfg(not(target_family = "wasm"))]
impl Prefs {
    /// Keeps the loaded values but stops writing them back (read-only headless runs).
    pub fn detach(&mut self) {
        self.file = None;
    }

    fn save(&self) {
        let Some(file) = &self.file else { return };
        let text = serde_json::to_string_pretty(&*self.memory.borrow()).unwrap_or_default();
        let written = file.parent().map_or(Ok(()), std::fs::create_dir_all).and_then(|_| std::fs::write(file, text));
        if let Err(error) = written {
            log::error!("noop_native: could not save {}: {error}", file.display());
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Operation {
    Sending,
    Interrupting,
    Responding,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Picker {
    Model,
    Permission,
    Context,
    /// The toolbar's "More chat controls" menu.
    More,
}

/// The selected thread's fields the controls read (`thread/read` and `thread.changed`).
#[derive(Clone, Debug, Default)]
pub struct ThreadMeta {
    pub model_ref: Option<String>,
    pub reasoning_effort: Option<String>,
    pub goal: Option<ThreadGoal>,
    pub can_steer: bool,
    pub blockers: Vec<String>,
}

impl ThreadMeta {
    pub fn from_thread(thread: &Thread) -> Self {
        Self {
            model_ref: thread.model_ref.clone(),
            reasoning_effort: thread.reasoning_effort.clone(),
            goal: thread.goal.clone(),
            can_steer: thread.capabilities.can_steer,
            blockers: thread.status.blockers.clone(),
        }
    }
}

#[derive(Default)]
pub struct ChatState {
    pub meta: ThreadMeta,
    pub operation: Option<Operation>,
    pub error: Option<String>,
    pub stream_disconnected: bool,
    pub queue: Vec<QueuedMessage>,
    pub queue_paused_after_stop: bool,
    pub expanded_queued: HashSet<String>,
    pub editing_queued: Option<String>,
    pub mode: InteractionMode,
    pub permission: PermissionMode,
    pub follow_up: FollowUp,
    pub auto_approved: HashSet<String>,
    pub attachments: Vec<Attachment>,
    history: Vec<String>,
    history_ix: Option<usize>,
    saved_live_draft: String,
    pub slash_ix: usize,
    pub(crate) slash_dismissed_for: Option<String>,
    pub picker: Option<Picker>,
    /// The composer toolbar row's width (window points), as last laid out; 0 before.
    pub toolbar_width: std::rc::Rc<std::cell::Cell<f32>>,
    /// The toolbar controls in the "More chat controls" menu this frame.
    pub toolbar_hidden: Vec<Ctl>,
    /// `models/list` rows for `models_harness`.
    pub models: Vec<ModelChoice>,
    models_harness: Option<String>,
    model_picks: HashMap<String, String>,
    effort_picks: HashMap<String, String>,
    pub prefs: Prefs,
    dismissed_notices: HashSet<String>,
    /// Toasts whose auto-dismiss timer fired (not remembered across reloads).
    auto_hidden: HashSet<String>,
    toast_timers: HashSet<String>,
    other_open: HashMap<String, Entity<TextareaState>>,
    expanded_reasons: HashSet<String>,
    answer_picks: HashMap<String, HashMap<String, Vec<String>>>,
    answer_texts: HashMap<(String, String), Entity<InputState>>,
    placeholder: String,
}

impl ChatState {
    /// The web keeps the permission mode (its own key); Desktop keeps the follow-up
    /// behavior and the model picked per agent, and starts every session on "ask" as the TS
    /// Desktop composer does.
    pub fn new(prefs: Prefs) -> Self {
        let permission = if cfg!(target_family = "wasm") {
            prefs.get_item(PERMISSION_MODE_STORAGE_KEY).and_then(|v| PermissionMode::parse(&v)).unwrap_or(PermissionMode::Ask)
        } else {
            PermissionMode::Ask
        };
        let (follow_up, model_picks) = if cfg!(target_family = "wasm") {
            (FollowUp::Queue, HashMap::new())
        } else {
            let follow_up =
                if prefs.get_item(FOLLOW_UP_BEHAVIOR_KEY).as_deref() == Some("steer") { FollowUp::Steer } else { FollowUp::Queue };
            let picks = prefs
                .get_item(SELECTED_MODELS_BY_AGENT_KEY)
                .and_then(|v| serde_json::from_str::<HashMap<String, String>>(&v).ok())
                .unwrap_or_default();
            (follow_up, picks)
        };
        let dismissed = notice_model::read_dismissed_notices(Some(&prefs)).into_iter().collect();
        Self { permission, follow_up, model_picks, dismissed_notices: dismissed, prefs, ..Default::default() }
    }

    /// Resets what belongs to one thread when another opens.
    pub fn reset_for_thread(&mut self) {
        self.meta = ThreadMeta::default();
        self.error = None;
        self.stream_disconnected = false;
        self.auto_approved.clear();
        self.other_open.clear();
        self.answer_picks.clear();
        self.answer_texts.clear();
        self.picker = None;
    }
}

/// `latestInterruptibleTurn`: the last accepted, queued or running turn.
fn latest_interruptible_turn(app: &NoopApp) -> Option<String> {
    app.turns.iter().rev().find(|t| crate::transcript::is_running_status(&t.status)).map(|t| t.turn_id.clone())
}

fn error_text(error: &anyhow::Error) -> String {
    error.to_string()
}

fn mime_for(name: &str) -> &'static str {
    match name.rsplit('.').next().unwrap_or("").to_lowercase().as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "svg" => "image/svg+xml",
        "pdf" => "application/pdf",
        "json" => "application/json",
        "md" | "txt" | "log" | "csv" => "text/plain",
        _ => "application/octet-stream",
    }
}

fn encode_base64(bytes: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let n = chunk.iter().enumerate().fold(0u32, |acc, (i, b)| acc | (u32::from(*b) << (16 - 8 * i)));
        for i in 0..4 {
            if i <= chunk.len() {
                out.push(TABLE[(n >> (18 - 6 * i) & 63) as usize] as char);
            } else {
                out.push('=');
            }
        }
    }
    out
}

impl NoopApp {
    // ---- derived state ----

    /// The selected thread's harness ("cursor", "codex", ...), from its bot.
    pub fn harness(&self) -> Option<String> {
        let bot = self
            .selected
            .as_deref()
            .and_then(|t| self.sidebar.bot_of_thread(t))
            .or_else(|| self.selected_bot.as_deref().and_then(|b| self.sidebar.bot(b)))?;
        bot.harness.clone()
    }

    fn agent_label(&self) -> String {
        self.selected
            .as_deref()
            .and_then(|t| self.sidebar.bot_of_thread(t))
            .map(|b| b.name.clone())
            .or_else(|| self.harness())
            .unwrap_or_else(|| "the agent".into())
    }

    pub fn is_active(&self) -> bool {
        self.turns.iter().any(|t| crate::transcript::is_running_status(&t.status))
    }

    pub(crate) fn busy(&self) -> bool {
        self.chat.operation.is_some()
    }

    /// Pending approvals the user answers (auto-approved ones hidden).
    pub fn visible_approvals(&self) -> Vec<&Approval> {
        self.approvals
            .iter()
            .filter(|a| a.status == "pending" && !self.chat.auto_approved.contains(&a.approval_id))
            .collect()
    }

    pub fn pending_user_inputs(&self) -> Vec<&UserInputRequest> {
        self.user_inputs.iter().filter(|r| r.status == "pending").collect()
    }

    fn blocked(&self) -> bool {
        !self.visible_approvals().is_empty() || !self.pending_user_inputs().is_empty()
    }

    /// Steering needs a thread whose agent can steer; otherwise follow-ups queue.
    fn can_steer(&self) -> bool {
        self.chat.meta.can_steer
    }

    fn effective_follow_up(&self) -> FollowUp {
        if self.can_steer() { self.chat.follow_up } else { FollowUp::Queue }
    }

    pub fn supports_goal(&self) -> bool {
        self.host.capabilities().thread_goal && self.harness().as_deref() == Some("codex")
    }

    pub fn send_state(&self, cx: &gpui::App) -> SendState {
        let draft = self.composer_text(cx);
        let active = self.is_active();
        let edit_can_save = self
            .chat
            .editing_queued
            .as_ref()
            .map(|_| !draft.trim().is_empty() || !self.chat.attachments.is_empty());
        composer_model::compute_composer_send_state(&SendStateInput {
            draft: &draft,
            attachments: &self.chat.attachments,
            disabled: self.blocked(),
            send_blocked_reason: self.blocked().then_some(RESPONSE_BLOCKED),
            is_working: active,
            is_stopping: self.chat.operation == Some(Operation::Interrupting),
            can_stop: Some(active && !self.busy()),
            keep_stop_visible_with_draft: false,
            follow_up: self.effective_follow_up(),
            offers_follow_up_choice: Some(self.can_steer()),
            edit_session_can_save: edit_can_save,
        })
    }

    pub fn slash_commands(&self) -> Vec<SlashCommand> {
        let mut commands = composer_model::default_slash_commands();
        if !self.supports_goal() {
            commands.retain(|c| c.id != "goal");
        }
        if let Some(harness) = self.harness() {
            commands.extend(composer_model::native_slash_commands(&harness));
        }
        commands
    }

    pub fn slash_matches(&self, cx: &gpui::App) -> Vec<SlashCommand> {
        let draft = self.composer_text(cx);
        if self.chat.slash_dismissed_for.as_deref() == Some(draft.as_str()) {
            return Vec::new();
        }
        composer_model::match_slash_commands(&draft, &self.slash_commands())
    }

    fn placeholder(&self) -> String {
        let agent = self.harness().unwrap_or_else(|| "agent".into());
        if self.chat.editing_queued.is_some() {
            return "Edit message".into();
        }
        match self.chat.mode {
            InteractionMode::Goal => "Describe your goal, define measurable outcomes for best results".into(),
            InteractionMode::Plan => format!("Plan changes with {agent}…"),
            InteractionMode::Default => match self.selected.as_deref().and_then(|t| self.sidebar.bot_of_thread(t)) {
                Some(bot) => format!("Message {}", bot.name),
                None => format!("Message {agent}…"),
            },
        }
    }

    /// The model rows the picker shows; empty hides the picker.
    pub fn model_choices(&self) -> &[ModelChoice] {
        if self.chat.models_harness == self.harness() { &self.chat.models } else { &[] }
    }

    /// The picked model for the harness, if the user picked one (only a pick is sent).
    pub fn picked_model(&self) -> Option<String> {
        let harness = self.harness()?;
        let pick = self.chat.model_picks.get(&harness)?;
        self.model_choices().iter().any(|m| &m.id == pick).then(|| pick.clone())
    }

    /// The model the picker shows as selected (`selectedCodexModel` / `modelsByAgent`): the pick,
    /// else the thread's model (`codex/openai/<model>` names a row's model), else with the Luna
    /// cap `defaultLunaCodexModel`, else the default row.
    pub fn shown_model(&self) -> Option<&ModelChoice> {
        let rows = self.model_choices();
        let thread_model = self.chat.meta.model_ref.clone();
        let luna = || {
            let cap = cfg!(not(target_family = "wasm")) && std::env::var("NOOP_TEST_MODEL_CAP").is_ok_and(|v| v == "luna");
            cap.then(|| rows.iter().find(|m| m.id.contains("gpt-6-luna")).or_else(|| rows.iter().find(|m| m.id.contains("luna")))).flatten()
        };
        self.picked_model()
            .and_then(|w| rows.iter().find(|m| m.id == w))
            .or_else(|| thread_model.and_then(|r| rows.iter().find(|m| !m.id.is_empty() && (r == m.id || r.ends_with(&format!("/{}", m.id))))))
            .or_else(luna)
            .or_else(|| rows.iter().find(|m| m.is_default))
            .or(rows.first())
    }

    fn picked_effort(&self) -> Option<String> {
        let harness = self.harness()?;
        composer_model::effort_options(&harness)?;
        self.chat.effort_picks.get(&harness).cloned()
    }

    pub fn context_summary(&self) -> Option<composer_model::ContextUsageSummary> {
        let model = self.picked_model().or_else(|| self.chat.meta.model_ref.clone()).or_else(|| self.harness());
        let window = self.shown_model().and_then(|m| m.context_window);
        composer_model::derive_context_usage_summary(self.last_usage.as_ref(), &self.turns, model.as_deref(), window, true)
    }

    /// Toast notices to show now (`selectToastNotices`, minus auto-dismissed ones).
    pub fn visible_toasts(&self) -> Vec<ToastNotice> {
        // Connector change notices sit next to the agents' notices (`mcpChangeNotices`).
        let warnings: Vec<_> = self.warnings.iter().chain(self.settings.connectors.notices.iter()).cloned().collect();
        notice_model::select_toast_notices(&warnings, &self.chat.dismissed_notices)
            .into_iter()
            .filter(|t| !self.chat.auto_hidden.contains(&t.key))
            .collect()
    }

    /// The newest provider-retry notice of the selected thread.
    pub fn retry_notice(&self) -> Option<&str> {
        self.warnings.iter().rev().find(|w| notice_model::classify_notice(w) == NoticeChannel::Retry).map(|w| w.message.as_str())
    }

    // ---- composer text ----

    fn set_draft(&self, text: &str, window: &mut Window, cx: &mut Context<Self>) {
        self.composer.update(cx, |state, cx| {
            state.set_value(text.to_string(), window, cx);
            let end = state.text().offset_to_position(state.text().len());
            state.set_cursor_position(end, window, cx);
        });
    }

    pub fn set_composer_text(&mut self, text: &str, window: &mut Window, cx: &mut Context<Self>) {
        self.set_draft(text, window, cx);
        cx.notify();
    }

    fn sync_placeholder(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let placeholder = self.placeholder();
        if placeholder != self.chat.placeholder {
            self.chat.placeholder = placeholder.clone();
            self.composer.update(cx, |state, cx| state.set_placeholder(placeholder, window, cx));
        }
    }

    // ---- keys (`UnifiedChatComposer` handleKeyDown) ----

    fn on_enter(&mut self, action: &Enter, window: &mut Window, cx: &mut Context<Self>) {
        let matches = self.slash_matches(cx);
        if !matches.is_empty() {
            let picked = matches[self.chat.slash_ix.min(matches.len() - 1)].clone();
            cx.stop_propagation();
            self.execute_slash(picked, window, cx);
            return;
        }
        if action.secondary {
            cx.stop_propagation();
            let state = self.send_state(cx);
            if !state.has_draft && state.chord_steers_head && self.steer_head_available() {
                self.steer_head(cx);
            } else if state.has_draft && state.alternate_send.is_some() {
                self.trigger_send(true, window, cx);
            } else {
                self.trigger_send(false, window, cx);
            }
            return;
        }
        if !action.shift {
            cx.stop_propagation();
            self.trigger_send(false, window, cx);
        }
        // Shift+Enter falls through: a newline.
    }

    fn on_key_down(&mut self, event: &KeyDownEvent, _: &mut Window, cx: &mut Context<Self>) {
        let k = &event.keystroke;
        // Cmd/Ctrl+Shift+Enter steers the queue head now.
        if k.key == "enter" && k.modifiers.shift && (k.modifiers.platform || k.modifiers.control) && self.steer_head_available()
        {
            cx.stop_propagation();
            self.steer_head(cx);
        }
    }

    fn on_escape(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if !self.slash_matches(cx).is_empty() {
            cx.stop_propagation();
            self.chat.slash_dismissed_for = Some(self.composer_text(cx));
            cx.notify();
            return;
        }
        // An open popover closes first.
        if self.chat.picker.take().is_some() {
            cx.stop_propagation();
            cx.notify();
            return;
        }
        if self.chat.editing_queued.is_some() {
            cx.stop_propagation();
            self.cancel_edit(window, cx);
            return;
        }
        let state = self.send_state(cx);
        if self.is_active() && !state.has_draft && !self.busy() && self.chat.operation != Some(Operation::Interrupting) {
            cx.stop_propagation();
            self.stop(cx);
        }
    }

    fn on_arrow(&mut self, up: bool, window: &mut Window, cx: &mut Context<Self>) {
        let matches = self.slash_matches(cx);
        if !matches.is_empty() {
            cx.stop_propagation();
            let n = matches.len();
            self.chat.slash_ix = if up { (self.chat.slash_ix + n - 1) % n } else { (self.chat.slash_ix + 1) % n };
            cx.notify();
            return;
        }
        if self.chat.history.is_empty() {
            return;
        }
        let draft = self.composer_text(cx);
        let cursor = self.composer.read(cx).cursor();
        if up && cursor == 0 && (draft.is_empty() || self.chat.history_ix.is_some()) {
            cx.stop_propagation();
            let ix = match self.chat.history_ix {
                None => {
                    self.chat.saved_live_draft = draft;
                    self.chat.history.len() - 1
                }
                Some(ix) => ix.saturating_sub(1),
            };
            self.chat.history_ix = Some(ix);
            let recalled = self.chat.history[ix].clone();
            self.set_composer_text(&recalled, window, cx);
        } else if !up && self.chat.history_ix.is_some() && cursor == draft.len() {
            cx.stop_propagation();
            let ix = self.chat.history_ix.unwrap_or(0);
            if ix + 1 < self.chat.history.len() {
                self.chat.history_ix = Some(ix + 1);
                let recalled = self.chat.history[ix + 1].clone();
                self.set_composer_text(&recalled, window, cx);
            } else {
                self.chat.history_ix = None;
                let live = std::mem::take(&mut self.chat.saved_live_draft);
                self.set_composer_text(&live, window, cx);
            }
        }
    }

    fn on_tab(&mut self, shift: bool, window: &mut Window, cx: &mut Context<Self>) {
        let matches = self.slash_matches(cx);
        if !matches.is_empty() {
            cx.stop_propagation();
            let picked = matches[self.chat.slash_ix.min(matches.len() - 1)].clone();
            self.execute_slash(picked, window, cx);
            return;
        }
        if shift {
            // Shift+Tab toggles Plan mode.
            cx.stop_propagation();
            self.chat.mode =
                if self.chat.mode == InteractionMode::Plan { InteractionMode::Default } else { InteractionMode::Plan };
            cx.notify();
        }
    }

    pub fn execute_slash(&mut self, command: SlashCommand, window: &mut Window, cx: &mut Context<Self>) {
        self.set_draft("", window, cx);
        self.chat.slash_ix = 0;
        if command.send_as_prompt {
            if !self.blocked() {
                self.submit(command.command.clone(), Vec::new(), false, window, cx);
            }
            cx.notify();
            return;
        }
        match command.id.as_str() {
            "plan" => self.chat.mode = InteractionMode::Plan,
            "default" => self.chat.mode = InteractionMode::Default,
            "goal" if self.supports_goal() => self.chat.mode = InteractionMode::Goal,
            "permissions" => self.set_permission(self.chat.permission.next(), cx),
            "model" => {
                if !self.model_choices().is_empty() {
                    self.chat.picker = Some(Picker::Model);
                }
            }
            _ => {}
        }
        self.focus_composer(window, cx);
        cx.notify();
    }

    // ---- send / steer / queue (`triggerSend`, `handleComposerSubmit`) ----

    pub fn trigger_send(&mut self, alternate: bool, window: &mut Window, cx: &mut Context<Self>) {
        let state = self.send_state(cx);
        if self.chat.editing_queued.is_some() {
            if !state.send_button_disabled {
                self.save_edit(window, cx);
            }
            return;
        }
        if state.send_button_disabled && !alternate {
            return;
        }
        let text = self.composer_text(cx);
        let trimmed = text.trim().to_string();
        let ready: Vec<Attachment> = self.chat.attachments.iter().filter(|a| !a.pending).cloned().collect();
        if trimmed.is_empty() && ready.is_empty() {
            return;
        }
        if !trimmed.is_empty() && self.chat.history.last() != Some(&trimmed) {
            self.chat.history.push(trimmed);
            let skip = self.chat.history.len().saturating_sub(50);
            self.chat.history.drain(..skip);
        }
        self.chat.history_ix = None;
        self.chat.saved_live_draft.clear();
        self.set_draft("", window, cx);
        self.chat.attachments.clear();
        self.submit(text, ready, alternate, window, cx);
        cx.notify();
    }

    /// `handleComposerSubmit`; a failed send puts the text back unless a new draft started.
    fn submit(&mut self, text: String, attachments: Vec<Attachment>, alternate: bool, window: &mut Window, cx: &mut Context<Self>) {
        if self.blocked() {
            return;
        }
        self.chat.queue_paused_after_stop = false;
        let follow_up = if alternate { self.effective_follow_up().other() } else { self.effective_follow_up() };
        if self.is_active() {
            if follow_up == FollowUp::Steer && self.can_steer() {
                // A steer can miss (the turn ends first): queue it then.
                let task = self.steer_task(text.clone(), attachments.clone(), cx);
                cx.spawn(async move |this, cx| {
                    if !task.await {
                        let _ = this.update(cx, |this, cx| {
                            this.chat.queue.push(QueuedMessage { id: unique_id("queued"), text, attachments });
                            cx.notify();
                        });
                    }
                })
                .detach();
                return;
            }
            self.chat.queue.push(QueuedMessage { id: unique_id("queued"), text, attachments });
            cx.notify();
            return;
        }
        if self.busy() {
            return;
        }
        let mode = self.chat.mode;
        let task = self.send_task(text.clone(), attachments.clone(), mode, cx);
        let window_handle = window.window_handle();
        cx.spawn(async move |this, cx| {
            if !task.await {
                let _ = cx.update_window(window_handle, |_, window, cx| {
                    let _ = this.update(cx, |this, cx| {
                        if this.composer_text(cx).is_empty() {
                            this.set_draft(&text, window, cx);
                            this.chat.attachments = attachments;
                            cx.notify();
                        }
                    });
                });
            }
        })
        .detach();
    }

    /// `sendMessage`: `turn/start` (or `thread/goal/set` in goal mode) on the selected thread.
    pub(crate) fn send_task(
        &mut self,
        text: String,
        attachments: Vec<Attachment>,
        mode: InteractionMode,
        cx: &mut Context<Self>,
    ) -> gpui::Task<bool> {
        let Some(thread_id) = self.selected.clone() else { return gpui::Task::ready(false) };
        if self.busy() || (text.trim().is_empty() && attachments.is_empty()) {
            return gpui::Task::ready(false);
        }
        self.chat.operation = Some(Operation::Sending);
        self.chat.error = None;
        cx.notify();
        let host = self.host.clone();
        let model_ref = self.picked_model();
        let effort = self.picked_effort();
        let rehydrate = self.chat.stream_disconnected;
        cx.spawn(async move |this, cx| {
            let result: anyhow::Result<()> = async {
                if mode == InteractionMode::Goal {
                    host.request(
                        "thread/goal/set",
                        json!({ "threadId": thread_id, "objective": text.trim(), "idempotencyKey": unique_id("goal") }),
                    )
                    .await?;
                } else {
                    let mut params = json!({
                        "threadId": thread_id,
                        "input": { "schemaVersion": "1", "parts": composer_model::input_parts(&text, &attachments, true) },
                        "idempotencyKey": unique_id("turn"),
                    });
                    let mut options = serde_json::Map::new();
                    if let Some(model_ref) = model_ref {
                        options.insert("modelRef".into(), model_ref.into());
                    }
                    if let Some(effort) = effort {
                        options.insert("reasoningEffort".into(), effort.into());
                    }
                    if mode == InteractionMode::Plan {
                        options.insert("collaborationModeRef".into(), "plan".into());
                    }
                    if !options.is_empty() {
                        params["options"] = Value::Object(options);
                    }
                    host.request("turn/start", params).await?;
                }
                Ok(())
            }
            .await;
            let ok = result.is_ok();
            let _ = this.update(cx, |this, cx| {
                this.chat.operation = None;
                match result {
                    Ok(()) if rehydrate => this.rehydrate(cx),
                    Ok(()) => {}
                    Err(error) => this.chat.error = Some(error_text(&error)),
                }
                this.after_change(cx);
            });
            ok
        })
    }

    /// `steerTurn`: `turn/steer` into the latest running turn, then a re-read.
    fn steer_task(&mut self, text: String, attachments: Vec<Attachment>, cx: &mut Context<Self>) -> gpui::Task<bool> {
        let (Some(thread_id), Some(turn_id)) = (self.selected.clone(), latest_interruptible_turn(self)) else {
            return gpui::Task::ready(false);
        };
        if text.trim().is_empty() && attachments.is_empty() {
            return gpui::Task::ready(false);
        }
        let host = self.host.clone();
        cx.spawn(async move |this, cx| {
            let result = host
                .request(
                    "turn/steer",
                    json!({
                        "threadId": thread_id,
                        "turnId": turn_id,
                        "input": { "schemaVersion": "1", "parts": composer_model::input_parts(&text, &attachments, false) },
                        "idempotencyKey": unique_id("steer"),
                    }),
                )
                .await;
            let ok = result.is_ok();
            let _ = this.update(cx, |this, cx| {
                match result {
                    Ok(_) => this.rehydrate(cx),
                    Err(error) => this.chat.error = Some(error_text(&error)),
                }
                cx.notify();
            });
            ok
        })
    }

    /// `handleStop`: pause the queue when it holds messages, then `turn/interrupt`.
    pub fn stop(&mut self, cx: &mut Context<Self>) {
        if !self.chat.queue.is_empty() {
            self.chat.queue_paused_after_stop = true;
        }
        let Some(thread_id) = self.selected.clone() else { return };
        let turn = latest_interruptible_turn(self).or_else(|| {
            self.chat.meta.blockers.iter().any(|b| b == "runtimeRecovery").then(|| self.turns.last().map(|t| t.turn_id.clone())).flatten()
        });
        let Some(turn_id) = turn else { return };
        if self.busy() {
            return;
        }
        self.chat.operation = Some(Operation::Interrupting);
        self.chat.error = None;
        cx.notify();
        let host = self.host.clone();
        cx.spawn(async move |this, cx| {
            let result = host
                .request(
                    "turn/interrupt",
                    json!({ "threadId": thread_id, "turnId": turn_id, "idempotencyKey": unique_id("interrupt") }),
                )
                .await;
            let _ = this.update(cx, |this, cx| {
                this.chat.operation = None;
                match result {
                    Ok(_) => this.rehydrate(cx),
                    Err(error) => this.chat.error = Some(error_text(&error)),
                }
                this.after_change(cx);
            });
        })
        .detach();
    }

    fn steer_head_available(&self) -> bool {
        !self.chat.queue.is_empty() && !(self.is_active() && !self.can_steer())
    }

    pub fn steer_head(&mut self, cx: &mut Context<Self>) {
        if let Some(head) = self.chat.queue.first().map(|m| m.id.clone()) {
            self.send_queued_now(head, cx);
        }
    }

    /// `handleSendQueuedNow`: steer while a turn runs (re-queued at the head if it misses), else send.
    pub fn send_queued_now(&mut self, id: String, cx: &mut Context<Self>) {
        let Some(ix) = self.chat.queue.iter().position(|m| m.id == id) else { return };
        let target = self.chat.queue.remove(ix);
        self.chat.queue_paused_after_stop = false;
        if self.is_active() && self.can_steer() {
            let task = self.steer_task(target.text.clone(), target.attachments.clone(), cx);
            cx.spawn(async move |this, cx| {
                if !task.await {
                    let _ = this.update(cx, |this, cx| {
                        this.chat.queue.insert(0, target);
                        cx.notify();
                    });
                }
            })
            .detach();
        } else {
            let mode = self.chat.mode;
            self.send_task(target.text, target.attachments, mode, cx).detach();
        }
        cx.notify();
    }

    pub fn remove_queued(&mut self, id: &str, cx: &mut Context<Self>) {
        self.chat.queue.retain(|m| m.id != id);
        cx.notify();
    }

    /// The queue menu's "Move up" / "Move down".
    pub fn move_queued(&mut self, id: &str, delta: isize, cx: &mut Context<Self>) {
        let Some(ix) = self.chat.queue.iter().position(|m| m.id == id) else { return };
        let to = ix as isize + delta;
        if to < 0 || to as usize >= self.chat.queue.len() {
            return;
        }
        self.chat.queue.swap(ix, to as usize);
        cx.notify();
    }

    /// The queue's drag reorder (`moveTo`): `id` takes `target`'s place.
    pub fn reorder_queued(&mut self, id: &str, target: &str, cx: &mut Context<Self>) {
        let (Some(from), Some(to)) = (self.chat.queue.iter().position(|m| m.id == id), self.chat.queue.iter().position(|m| m.id == target)) else { return };
        let item = self.chat.queue.remove(from);
        self.chat.queue.insert(to, item);
        cx.notify();
    }

    /// "Edit message": the draft takes the item's text and attachments; Save puts it back at the head.
    pub fn edit_queued(&mut self, id: &str, window: &mut Window, cx: &mut Context<Self>) {
        let Some(ix) = self.chat.queue.iter().position(|m| m.id == id) else { return };
        let item = self.chat.queue.remove(ix);
        self.set_draft(&item.text, window, cx);
        self.chat.attachments = item.attachments;
        self.chat.editing_queued = Some(item.id);
        self.focus_composer(window, cx);
        cx.notify();
    }

    fn save_edit(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(id) = self.chat.editing_queued.take() else { return };
        let text = self.composer_text(cx);
        if !text.trim().is_empty() || !self.chat.attachments.is_empty() {
            let attachments = std::mem::take(&mut self.chat.attachments);
            self.chat.queue.insert(0, QueuedMessage { id, text, attachments });
        }
        self.set_draft("", window, cx);
        self.chat.attachments.clear();
        cx.notify();
    }

    fn cancel_edit(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.chat.editing_queued = None;
        self.set_draft("", window, cx);
        self.chat.attachments.clear();
        cx.notify();
    }

    /// `retryTurn`: send the turn's prompt again in the current mode.
    pub fn retry_turn(&mut self, prompt: String, cx: &mut Context<Self>) {
        if prompt.trim().is_empty() || self.busy() || self.blocked() {
            return;
        }
        let mode = self.chat.mode;
        self.send_task(prompt, Vec::new(), mode, cx).detach();
    }

    /// The effects `ConversationWorkspace` runs on every change: auto-approval and queue dispatch.
    pub fn after_change(&mut self, cx: &mut Context<Self>) {
        self.auto_approve(cx);
        let ready = !self.is_active() && !self.busy() && !self.blocked() && !self.chat.queue_paused_after_stop;
        if ready && !self.chat.queue.is_empty() {
            let head = self.chat.queue.remove(0);
            let mode = self.chat.mode;
            self.send_task(head.text, head.attachments, mode, cx).detach();
        }
        cx.notify();
    }

    fn auto_approve(&mut self, cx: &mut Context<Self>) {
        let mode = self.chat.permission;
        if mode == PermissionMode::Ask {
            return;
        }
        let picks: Vec<(String, String)> = self
            .approvals
            .iter()
            .filter(|a| a.status == "pending" && !self.chat.auto_approved.contains(&a.approval_id))
            .filter_map(|a| composer_model::resolve_auto_approval_choice_id(a, mode).map(|c| (a.approval_id.clone(), c)))
            .collect();
        for (approval_id, choice_id) in picks {
            self.chat.auto_approved.insert(approval_id.clone());
            self.respond_approval(approval_id, choice_id, None, cx);
        }
    }

    pub fn set_permission(&mut self, mode: PermissionMode, cx: &mut Context<Self>) {
        self.chat.permission = mode;
        // Only the web app remembers it; the Desktop composer starts on "ask" every time.
        if cfg!(target_family = "wasm") {
            self.chat.prefs.set_item(PERMISSION_MODE_STORAGE_KEY, mode.as_str());
        }
        self.after_change(cx);
    }

    // ---- thread state ----

    /// `hydrateThread`: side events and a fresh `thread/read`, merged into the transcript.
    pub fn rehydrate(&mut self, cx: &mut Context<Self>) {
        let Some(thread_id) = self.selected.clone() else { return };
        let host = self.host.clone();
        cx.spawn(async move |this, cx| {
            let Ok((_, side_events)) = host.read_side_events(&thread_id).await else { return };
            let Ok(thread) = host.read_thread(&thread_id).await else { return };
            let _ = this.update(cx, |this, cx| {
                if this.selected.as_deref() != Some(thread_id.as_str()) {
                    return;
                }
                this.merge_thread(thread, cx);
                for event in side_events {
                    this.apply_event(event, cx);
                }
                this.after_change(cx);
            });
        })
        .detach();
    }

    /// Takes a re-read thread's fields and turns without dropping what the watch delivered.
    pub fn merge_thread(&mut self, thread: Thread, cx: &mut Context<Self>) {
        self.chat.meta = ThreadMeta::from_thread(&thread);
        self.selected_title = thread.label();
        for turn in thread.turns.map(|p| p.data).unwrap_or_default() {
            self.upsert_turn(turn, cx);
        }
    }

    /// The watch ended. `runtime-restarted`: re-read for a fresh cursor and watch again.
    /// Any other end is a failed stream: show the lost-connection line and re-read once.
    pub fn on_watch_ended(&mut self, reason: &str, cx: &mut Context<Self>) {
        let Some(thread_id) = self.selected.clone() else { return };
        if reason != "runtime-restarted" {
            self.chat.stream_disconnected = true;
            self.rehydrate(cx);
            return;
        }
        let host = self.host.clone();
        cx.spawn(async move |this, cx| {
            let result: anyhow::Result<()> = async {
                let (cursor, side_events) = host.read_side_events(&thread_id).await?;
                let thread = host.read_thread(&thread_id).await?;
                let selected = this.update(cx, |this, cx| {
                    if this.selected.as_deref() != Some(thread_id.as_str()) {
                        return false;
                    }
                    this.merge_thread(thread, cx);
                    for event in side_events {
                        this.apply_event(event, cx);
                    }
                    true
                })?;
                if selected {
                    let watch = host.watch_thread(&thread_id, Some(&cursor)).await?;
                    this.update(cx, |this, cx| {
                        if this.selected.as_deref() == Some(thread_id.as_str()) {
                            this.attach_watch(watch, cx);
                        }
                    })?;
                }
                Ok(())
            }
            .await;
            if result.is_err() {
                let _ = this.update(cx, |this, cx| {
                    this.chat.stream_disconnected = true;
                    cx.notify();
                });
            }
        })
        .detach();
    }

    /// Loads the model rows of the selected thread's harness: with the desktop bridge from
    /// main's catalog (`desktop:models-list`, what Desktop's composer lists: `useHarnessModelCatalog`
    /// and the account model lists main builds it from), else the daemon's `models/list`.
    pub fn load_models(&mut self, cx: &mut Context<Self>) {
        let harness = self.harness();
        let caps = self.host.capabilities();
        let from_bridge = caps.desktop_models;
        if !(caps.models_list || from_bridge) || harness.is_none() || self.chat.models_harness == harness {
            return;
        }
        self.chat.models_harness = harness.clone();
        self.chat.models.clear();
        let harness = harness.unwrap_or_default();
        let host = self.host.clone();
        #[cfg(not(target_family = "wasm"))]
        let luna_cap = std::env::var("NOOP_TEST_MODEL_CAP").is_ok_and(|v| v == "luna");
        #[cfg(target_family = "wasm")]
        let luna_cap = false;
        cx.spawn(async move |this, cx| {
            let result = if from_bridge {
                host.desktop_invoke("desktop:models-list", vec![json!({})]).await
            } else {
                host.request("models/list", json!({ "harness": harness })).await
            };
            let Ok(result) = result else { return };
            let _ = this.update(cx, |this, cx| {
                if this.chat.models_harness.as_deref() == Some(harness.as_str()) {
                    this.chat.models = composer_model::models_list_choices(&result, &harness, luna_cap);
                    cx.notify();
                }
            });
        })
        .detach();
    }

    /// `forgetModelPick`: after a default model is saved, drop the remembered pick for that harness.
    pub fn forget_model_pick(&mut self, harness: &str) {
        if self.chat.model_picks.remove(harness).is_some() {
            #[cfg(not(target_family = "wasm"))]
            {
                let picks = serde_json::to_string(&self.chat.model_picks).unwrap_or_default();
                self.chat.prefs.set_item(SELECTED_MODELS_BY_AGENT_KEY, &picks);
            }
        }
    }

    pub fn pick_model(&mut self, id: String, cx: &mut Context<Self>) {
        if let Some(harness) = self.harness() {
            self.chat.model_picks.insert(harness, id);
            #[cfg(not(target_family = "wasm"))]
            {
                let picks = serde_json::to_string(&self.chat.model_picks).unwrap_or_default();
                self.chat.prefs.set_item(SELECTED_MODELS_BY_AGENT_KEY, &picks);
            }
        }
        self.chat.picker = None;
        cx.notify();
    }

    fn pick_effort(&mut self, effort: &str, cx: &mut Context<Self>) {
        if let Some(harness) = self.harness() {
            self.chat.effort_picks.insert(harness, effort.to_string());
        }
        cx.notify();
    }

    // ---- answers ----

    /// An approval of the selected chat, or of a team member (`MemberRequestsStrip`).
    fn find_approval(&self, approval_id: &str) -> Option<Approval> {
        self.approvals.iter().chain(&self.member_requests.approvals).find(|a| a.approval_id == approval_id).cloned()
    }

    fn find_user_input(&self, request_id: &str) -> Option<UserInputRequest> {
        self.user_inputs.iter().chain(&self.member_requests.user_inputs).find(|r| r.input_request_id == request_id).cloned()
    }

    /// Where an answer's error shows: the member strip for a member's request, else the banner.
    fn answer_failed(&mut self, thread_id: &str, message: String) {
        if self.member_requests.threads.iter().any(|t| t == thread_id) {
            self.member_requests.error = Some(message);
        } else {
            self.chat.error = Some(message);
        }
    }

    /// `respondApproval`: `approval/respond` (with the "Other" text as `message`), then a re-read.
    pub fn respond_approval(&mut self, approval_id: String, choice_id: String, message: Option<String>, cx: &mut Context<Self>) {
        let Some(approval) = self.find_approval(&approval_id) else { return };
        if self.busy() {
            return;
        }
        self.chat.operation = Some(Operation::Responding);
        self.chat.error = None;
        self.member_requests.error = None;
        cx.notify();
        let host = self.host.clone();
        cx.spawn(async move |this, cx| {
            let mut params = json!({
                "threadId": approval.thread_id,
                "approvalId": approval.approval_id,
                "choiceId": choice_id,
                "idempotencyKey": unique_id("approval"),
            });
            if let Some(message) = message {
                params["message"] = message.into();
            }
            let result = host.request("approval/respond", params).await;
            let _ = this.update(cx, |this, cx| {
                this.chat.operation = None;
                match result {
                    Ok(_) => {
                        this.chat.other_open.remove(&approval.approval_id);
                        this.rehydrate(cx);
                    }
                    Err(error) => {
                        let message = error_text(&error);
                        let lower = message.to_lowercase();
                        let stale = ["not pending", "unknown server request", "stale", "generation fence"]
                            .iter()
                            .any(|p| lower.contains(p));
                        if stale {
                            if let Some(existing) = this.approvals.iter_mut().find(|a| a.approval_id == approval.approval_id) {
                                existing.status = "expired".into();
                            }
                            if approval.choices.iter().any(|c| c.choice_id == choice_id && c.decision == "allow") {
                                this.answer_failed(&approval.thread_id, WAIT_EXPIRED_APPROVAL.into());
                            }
                        } else {
                            this.answer_failed(&approval.thread_id, message);
                        }
                    }
                }
                this.after_change(cx);
            });
        })
        .detach();
    }

    fn send_other(&mut self, approval_id: String, cx: &mut Context<Self>) {
        let Some(field) = self.chat.other_open.get(&approval_id) else { return };
        let message = field.read(cx).value().trim().to_string();
        let Some(approval) = self.find_approval(&approval_id) else { return };
        let model = approval_model::approval_card_model(&approval);
        let Some(deny) = model.deny_choice() else { return };
        if message.is_empty() || self.busy() {
            return;
        }
        let choice = deny.choice_id.clone();
        self.respond_approval(approval_id, choice, Some(message), cx);
    }

    pub fn open_other(&mut self, approval_id: String, window: &mut Window, cx: &mut Context<Self>) {
        // A member's approval card names the member (`agentName={memberName(...)}`).
        let agent = match self.member_requests.approvals.iter().find(|a| a.approval_id == approval_id) {
            Some(approval) => self.member_requests.member_name(&approval.thread_id),
            None => self.agent_label(),
        };
        let field = cx.new(|cx| {
            TextareaState::new(window, cx).rows(2).submit_on_enter(true).placeholder(format!("Tell {agent} what to do instead"))
        });
        let id = approval_id.clone();
        cx.subscribe_in(&field, window, move |this, _, event: &InputEvent, _, cx| match event {
            InputEvent::PressEnter { shift: false, .. } => this.send_other(id.clone(), cx),
            InputEvent::Change => cx.notify(),
            _ => {}
        })
        .detach();
        field.update(cx, |f, cx| f.focus(window, cx));
        self.chat.other_open.insert(approval_id, field);
        cx.notify();
    }

    pub fn copy_text(&mut self, text: String, cx: &mut Context<Self>) {
        crate::write_clipboard(text, cx);
    }

    fn user_input_answers(&self, request: &UserInputRequest, cx: &gpui::App) -> HashMap<String, Vec<String>> {
        let mut answers = self.chat.answer_picks.get(&request.input_request_id).cloned().unwrap_or_default();
        for question in &request.questions {
            let key = (request.input_request_id.clone(), question.question_id.clone());
            if let Some(field) = self.chat.answer_texts.get(&key) {
                let value = field.read(cx).value().to_string();
                if !value.trim().is_empty() {
                    answers.insert(question.question_id.clone(), vec![value]);
                } else if question.options.is_none() {
                    answers.remove(&question.question_id);
                }
            }
        }
        answers
    }

    pub fn toggle_answer(&mut self, request_id: &str, question_id: &str, option_id: &str, cx: &mut Context<Self>) {
        let Some(request) = self.find_user_input(request_id) else { return };
        let Some(question) = request.questions.iter().find(|q| q.question_id == question_id) else { return };
        let max = question.max_selections;
        let picks = self.chat.answer_picks.entry(request_id.to_string()).or_default();
        let current = picks.entry(question_id.to_string()).or_default();
        if max > 1 {
            if let Some(ix) = current.iter().position(|v| v == option_id) {
                current.remove(ix);
            } else if (current.len() as u32) < max {
                current.push(option_id.to_string());
            }
        } else {
            *current = vec![option_id.to_string()];
        }
        cx.notify();
    }

    /// `respondUserInput`: `user-input/respond` with every question's answers, then a re-read.
    pub fn respond_user_input(&mut self, request_id: String, cx: &mut Context<Self>) {
        let Some(request) = self.find_user_input(&request_id) else { return };
        if self.busy() {
            return;
        }
        let answers = self.user_input_answers(&request, cx);
        self.chat.operation = Some(Operation::Responding);
        self.chat.error = None;
        self.member_requests.error = None;
        cx.notify();
        let host = self.host.clone();
        cx.spawn(async move |this, cx| {
            let result = host
                .request(
                    "user-input/respond",
                    json!({
                        "threadId": request.thread_id,
                        "inputRequestId": request.input_request_id,
                        "answers": answers,
                        "idempotencyKey": unique_id("user-input"),
                    }),
                )
                .await;
            let _ = this.update(cx, |this, cx| {
                this.chat.operation = None;
                match result {
                    Ok(_) => this.rehydrate(cx),
                    Err(error) => this.answer_failed(&request.thread_id, error_text(&error)),
                }
                this.after_change(cx);
            });
        })
        .detach();
    }

    /// `clearGoal`: `thread/goal/clear`, then a re-read.
    pub fn clear_goal(&mut self, cx: &mut Context<Self>) {
        let Some(thread_id) = self.selected.clone() else { return };
        if self.chat.meta.goal.is_none() || self.busy() {
            return;
        }
        self.chat.operation = Some(Operation::Responding);
        self.chat.error = None;
        let host = self.host.clone();
        cx.spawn(async move |this, cx| {
            let result =
                host.request("thread/goal/clear", json!({ "threadId": thread_id, "idempotencyKey": unique_id("goal") })).await;
            let _ = this.update(cx, |this, cx| {
                this.chat.operation = None;
                match result {
                    Ok(_) => this.rehydrate(cx),
                    Err(error) => this.chat.error = Some(error_text(&error)),
                }
                this.after_change(cx);
            });
        })
        .detach();
    }

    // ---- attachments ----

    /// Adds a file as a `data:` URL attachment, as the TS composer reads files.
    pub fn add_attachment(&mut self, name: String, bytes: Vec<u8>, cx: &mut Context<Self>) {
        let media_type = mime_for(&name).to_string();
        let url = format!("data:{media_type};base64,{}", encode_base64(&bytes));
        self.chat.attachments.push(Attachment {
            id: unique_id("attachment"),
            name,
            media_type,
            url,
            pending: false,
            byte_length: Some(bytes.len() as u64),
        });
        cx.notify();
    }

    #[cfg(not(target_family = "wasm"))]
    fn add_paths(&mut self, paths: Vec<std::path::PathBuf>, cx: &mut Context<Self>) {
        for path in paths {
            let name = path.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
            match std::fs::read(&path) {
                Ok(bytes) => self.add_attachment(name, bytes, cx),
                Err(error) => self.chat.error = Some(format!("Could not read {name}: {error}")),
            }
        }
    }

    #[cfg(not(target_family = "wasm"))]
    fn pick_files(&mut self, cx: &mut Context<Self>) {
        let paths = cx.prompt_for_paths(gpui::PathPromptOptions {
            files: true,
            directories: false,
            multiple: true,
            prompt: None,
        });
        cx.spawn(async move |this, cx| {
            if let Ok(Ok(Some(paths))) = paths.await {
                let _ = this.update(cx, |this, cx| this.add_paths(paths, cx));
            }
        })
        .detach();
    }

    pub fn dismiss_toast(&mut self, key: String, cx: &mut Context<Self>) {
        let next = notice_model::persist_dismissed_notice(Some(&self.chat.prefs), &key);
        self.chat.dismissed_notices = next.into_iter().collect();
        cx.notify();
    }

    // ---- rendering ----

    /// The goal and provider-retry banners under the header.
    pub(crate) fn render_banners(&self, cx: &mut Context<Self>) -> AnyElement {
        let theme = cx.theme();
        let (border, muted, primary, secondary) = (theme.border, theme.muted_foreground, theme.primary, theme.secondary);
        let goal = self.chat.meta.goal.clone();
        let can_clear = self.host.capabilities().thread_goal;
        div()
            .flex()
            .flex_col()
            .when_some(goal, |d, goal| {
                d.child(
                    div()
                        .px_4()
                        .py_2()
                        .flex()
                        .flex_row()
                        .gap_3()
                        .items_center()
                        .justify_between()
                        .bg(secondary)
                        .border_b_1()
                        .border_color(border)
                        .child(
                            div()
                                .flex()
                                .flex_col()
                                .min_w_0()
                                .child(div().text_xs().text_color(primary).child(format!("Goal ({})", goal.status)))
                                .child(
                                    div().text_xs().overflow_hidden().whitespace_nowrap().text_ellipsis().child(goal.objective),
                                ),
                        )
                        .when(can_clear, |d| {
                            d.child(
                                Button::new("clear-goal")
                                    .outline()
                                    .small()
                                    .label("Clear goal")
                                    .disabled(self.busy())
                                    .on_click(cx.listener(|this, _, _, cx| this.clear_goal(cx))),
                            )
                        }),
                )
            })
            .when_some(self.retry_notice().map(str::to_string), |d, message| {
                d.child(
                    div().px_4().py_2().text_xs().border_b_1().border_color(border).text_color(muted).flex().flex_row().gap_1p5().items_center().child(crate::assets::icon("rotate-ccw").size(zpx(12.))).child(message),
                )
            })
            .into_any_element()
    }

    /// Approval cards, user-input cards and the lost-connection line, after the transcript.
    pub(crate) fn render_requests(&mut self, window: &mut Window, cx: &mut Context<Self>) -> AnyElement {
        // Scrolls on its own so the transcript and the composer keep their room.
        let mut column = div().id("requests").flex_none().max_h(zpx(380.)).overflow_y_scroll().flex().flex_col();
        let approvals: Vec<Approval> = self
            .visible_approvals()
            .into_iter()
            .map(|a| approval_model::enrich_approval_from_turns(a, &self.turns))
            .collect();
        for approval in &approvals {
            column = column.child(self.render_approval(approval, cx));
        }
        let requests: Vec<UserInputRequest> = self.pending_user_inputs().into_iter().cloned().collect();
        for request in &requests {
            column = column.child(self.render_user_input(request, window, cx));
        }
        if self.chat.stream_disconnected {
            let muted = cx.theme().muted_foreground;
            column = column.child(div().mx_4().my_1().text_xs().text_color(muted).child("Lost connection to the local runtime."));
        }
        column.into_any_element()
    }

    pub(crate) fn render_approval(&self, approval: &Approval, cx: &mut Context<Self>) -> AnyElement {
        let theme = cx.theme();
        let (warning, muted, secondary, border, danger, success) =
            (theme.warning, theme.muted_foreground, theme.secondary, theme.border, theme.danger, theme.success);
        let detail = approval_model::approval_detail(approval);
        let model = approval_model::approval_card_model(approval);
        let disabled = self.busy();
        let approval_id = approval.approval_id.clone();
        let mut buttons = div().flex().flex_row().flex_wrap().gap_2().justify_end();
        for (ix, choice) in model.driver_choices.iter().enumerate() {
            let (aid, cid) = (approval_id.clone(), choice.choice_id.clone());
            let button = Button::new(SharedString::from(format!("approval-{approval_id}-{}", choice.choice_id)))
                .small()
                .when(choice.decision == "allow", |b| b.icon(crate::assets::icon("check")))
                .label(choice.label.clone())
                .disabled(disabled)
                .on_click(cx.listener(move |this, _, _, cx| this.respond_approval(aid.clone(), cid.clone(), None, cx)));
            buttons = buttons.child(if model.is_primary(ix) { button.primary() } else { button.outline() });
        }
        let other_field = self.chat.other_open.get(&approval_id).cloned();
        if model.deny_choice().is_some() && other_field.is_none() {
            let aid = approval_id.clone();
            buttons = buttons.child(
                Button::new(SharedString::from(format!("approval-other-{approval_id}")))
                    .small()
                    .outline()
                    .label("Other")
                    .disabled(disabled)
                    .on_click(cx.listener(move |this, _, window, cx| this.open_other(aid.clone(), window, cx))),
            );
        }
        let reason_expanded = self.chat.expanded_reasons.contains(&approval_id);
        let justification = model.justification.clone().map(|text| {
            let long = text.chars().count() > JUSTIFICATION_COLLAPSE_CHARS || text.contains('\n');
            let aid = approval_id.clone();
            let shown = if long && !reason_expanded { text.lines().next().unwrap_or("").to_string() + " …" } else { text };
            div()
                .id(SharedString::from(format!("approval-why-{approval_id}")))
                .text_xs()
                .text_color(muted)
                .child(format!("Why: {shown}"))
                .when(long, |d| {
                    d.cursor_pointer().on_click(cx.listener(move |this, _, _, cx| {
                        if !this.chat.expanded_reasons.remove(&aid) {
                            this.chat.expanded_reasons.insert(aid.clone());
                        }
                        cx.notify();
                    }))
                })
        });
        let command = detail.command.clone();
        div()
            .mx_4()
            .my_2()
            .p_3()
            .rounded_md()
            .border_1()
            .border_color(warning)
            .flex()
            .flex_col()
            .gap_2()
            .child(
                div()
                    .flex()
                    .flex_col()
                    .gap_0p5()
                    .child(div().text_sm().text_color(warning).child(detail.title.clone()))
                    .child(div().text_xs().text_color(muted).child(detail.reason.clone()))
                    .children(justification),
            )
            .when_some(command, |d, command| {
                let copy = command.clone();
                d.child(
                    div()
                        .flex()
                        .flex_row()
                        .gap_2()
                        .items_center()
                        .pl_3()
                        .pr_1()
                        .py_1()
                        .rounded_md()
                        .border_1()
                        .border_color(border)
                        .bg(secondary)
                        .child(
                            div()
                                .flex_1()
                                .min_w_0()
                                .font_family(MONO_FONT)
                                .text_xs()
                                .overflow_hidden()
                                .whitespace_nowrap()
                                .text_ellipsis()
                                .child(command),
                        )
                        .child(
                            Button::new(SharedString::from(format!("approval-copy-{approval_id}")))
                                .ghost()
                                .small()
                                .label("Copy")
                                .tooltip("Copy command")
                                .on_click(cx.listener(move |this, _, _, cx| this.copy_text(copy.clone(), cx))),
                        ),
                )
            })
            .when_some(detail.code_preview.clone(), |d, preview| {
                d.child(
                    div()
                        .id(SharedString::from(format!("approval-preview-{approval_id}")))
                        .max_h(zpx(224.))
                        .overflow_y_scroll()
                        .p_2()
                        .rounded_md()
                        .bg(secondary)
                        .font_family(MONO_FONT)
                        .text_xs()
                        .children(preview.code.lines().map(|line| {
                            let color = if preview.language != "diff" {
                                None
                            } else if line.starts_with('+') {
                                Some(success)
                            } else if line.starts_with('-') {
                                Some(danger)
                            } else {
                                None
                            };
                            div().whitespace_nowrap().when_some(color, |d, c| d.text_color(c)).child(line.to_string())
                        })),
                )
            })
            .when_some(detail.target_path.clone(), |d, path| {
                d.child(div().text_xs().text_color(muted).child(format!("Target: {path}")))
            })
            .child(buttons)
            .when_some(other_field, |d, field| {
                let send_id = approval_id.clone();
                let close_id = approval_id.clone();
                let empty = field.read(cx).value().trim().is_empty();
                d.child(
                    div()
                        .flex()
                        .flex_row()
                        .gap_2()
                        .items_end()
                        .capture_action(cx.listener(move |this, _: &Escape, _, cx| {
                            cx.stop_propagation();
                            this.chat.other_open.remove(&close_id);
                            cx.notify();
                        }))
                        .child(div().flex_1().child(Textarea::new(&field).h(zpx(56.))))
                        .child(
                            Button::new(SharedString::from(format!("approval-other-send-{approval_id}")))
                                .small()
                                .primary()
                                .label("Send")
                                .disabled(disabled || empty)
                                .on_click(cx.listener(move |this, _, _, cx| this.send_other(send_id.clone(), cx))),
                        ),
                )
            })
            .when_some(model.rule.clone(), |d, rule| {
                let mut row = div()
                    .flex()
                    .flex_row()
                    .flex_wrap()
                    .gap_2()
                    .items_center()
                    .pt_2()
                    .border_t_1()
                    .border_color(border)
                    .text_xs()
                    .text_color(muted)
                    .child(div().flex_1().child(format!("Always allow commands starting with {}", rule.prefix)));
                for (label, choice) in [("In this project", rule.project_choice_id), ("In all projects", rule.global_choice_id)] {
                    let Some(choice) = choice else { continue };
                    let aid = approval_id.clone();
                    row = row.child(
                        Button::new(SharedString::from(format!("approval-{approval_id}-{choice}")))
                            .ghost()
                            .small()
                            .label(label)
                            .disabled(disabled)
                            .on_click(cx.listener(move |this, _, _, cx| this.respond_approval(aid.clone(), choice.clone(), None, cx))),
                    );
                }
                d.child(row)
            })
            .into_any_element()
    }

    pub(crate) fn render_user_input(&mut self, request: &UserInputRequest, window: &mut Window, cx: &mut Context<Self>) -> AnyElement {
        let theme = cx.theme();
        let (primary, muted, border, accent) = (theme.primary, theme.muted_foreground, theme.border, theme.accent);
        let request_id = request.input_request_id.clone();
        let header = request.questions.first().map(|q| q.header.clone()).filter(|h| !h.is_empty());
        let prompt = request.questions.first().map(|q| q.prompt.clone()).filter(|p| !p.is_empty());
        let picks = self.chat.answer_picks.get(&request_id).cloned().unwrap_or_default();
        let mut card = div()
            .mx_4()
            .my_2()
            .p_3()
            .rounded_md()
            .border_1()
            .border_color(primary)
            .flex()
            .flex_col()
            .gap_2()
            .child(div().text_sm().child(header.unwrap_or_else(|| "Input required".into())))
            .child(div().text_xs().text_color(muted).child(prompt.unwrap_or_else(|| "The agent needs more information to continue.".into())));
        for question in &request.questions {
            let mut fieldset = div().flex().flex_col().gap_1();
            if request.questions.len() > 1 {
                fieldset = fieldset.child(div().text_xs().child(question.prompt.clone()));
            }
            let selected = picks.get(&question.question_id).cloned().unwrap_or_default();
            for option in question.options.iter().flatten() {
                let on = selected.contains(&option.option_id);
                let mark = crate::assets::icon(match (question.max_selections > 1, on) {
                    (true, true) => "square-check",
                    (true, false) => "square",
                    (false, true) => "circle-dot",
                    (false, false) => "circle",
                });
                let (rid, qid, oid) = (request_id.clone(), question.question_id.clone(), option.option_id.clone());
                fieldset = fieldset.child(
                    div()
                        .id(SharedString::from(format!("answer-{request_id}-{}-{}", question.question_id, option.option_id)))
                        .p_2()
                        .rounded_md()
                        .border_1()
                        .border_color(if on { primary } else { border })
                        .when(on, |d| d.bg(accent))
                        .cursor_pointer()
                        .flex()
                        .flex_row()
                        .gap_2()
                        .child(div().text_xs().child(mark))
                        .child(
                            div()
                                .flex()
                                .flex_col()
                                .child(div().text_xs().child(option.label.clone()))
                                .when(!option.description.is_empty(), |d| {
                                    d.child(div().text_xs().text_color(muted).child(option.description.clone()))
                                }),
                        )
                        .on_click(cx.listener(move |this, _, _, cx| this.toggle_answer(&rid, &qid, &oid, cx))),
                );
            }
            if question.allow_other || question.options.is_none() {
                let key = (request_id.clone(), question.question_id.clone());
                let secret = question.secret;
                let field = self
                    .chat
                    .answer_texts
                    .entry(key)
                    .or_insert_with(|| {
                        let field = cx.new(|cx| InputState::new(window, cx).masked(secret).placeholder("Type your answer"));
                        cx.subscribe(&field, |_, _, event: &InputEvent, cx| {
                            if matches!(event, InputEvent::Change) {
                                cx.notify();
                            }
                        })
                        .detach();
                        field
                    })
                    .clone();
                fieldset = fieldset.child(Input::new(&field));
            }
            card = card.child(fieldset);
        }
        let answers = self.user_input_answers(request, cx);
        let complete = request
            .questions
            .iter()
            .all(|q| answers.get(&q.question_id).map_or(0, Vec::len) as u32 >= q.min_selections);
        let rid = request_id.clone();
        card.child(
            div().flex().flex_row().justify_end().child(
                Button::new(SharedString::from(format!("user-input-submit-{request_id}")))
                    .small()
                    .primary()
                    .label("Continue")
                    .disabled(self.busy() || !complete)
                    .on_click(cx.listener(move |this, _, _, cx| this.respond_user_input(rid.clone(), cx))),
            ),
        )
        .into_any_element()
    }

    /// The error banner above the composer.
    pub(crate) fn render_error(&self, cx: &mut Context<Self>) -> Option<AnyElement> {
        let error = self.chat.error.clone()?;
        let danger = cx.theme().danger;
        Some(
            div()
                .mx_4()
                .mb_2()
                .p_2()
                .rounded_md()
                .border_1()
                .border_color(danger)
                .text_xs()
                .text_color(danger)
                .child(error)
                .into_any_element(),
        )
    }

    /// Toasts, bottom right (`NoticeToaster`): at most three, "+N more", X dismisses for good.
    pub(crate) fn render_toasts(&mut self, cx: &mut Context<Self>) -> Option<AnyElement> {
        let toasts = self.visible_toasts();
        if toasts.is_empty() {
            return None;
        }
        for toast in &toasts {
            if self.chat.toast_timers.insert(toast.key.clone()) {
                let key = toast.key.clone();
                let ms = notice_model::toast_auto_dismiss_ms(&toast.severity);
                cx.spawn(async move |this, cx| {
                    cx.background_executor().timer(std::time::Duration::from_millis(ms)).await;
                    let _ = this.update(cx, |this, cx| {
                        this.chat.auto_hidden.insert(key);
                        cx.notify();
                    });
                })
                .detach();
            }
        }
        let theme = cx.theme();
        let (bg, border, muted, warning, danger, secondary) =
            (theme.background, theme.border, theme.muted_foreground, theme.warning, theme.danger, theme.secondary);
        let hidden = toasts.len().saturating_sub(3);
        let segments = |segs: &[NoticeSegment]| {
            div().flex().flex_row().flex_wrap().children(segs.iter().map(|s| {
                div().min_w_0().when(s.code, |d| d.font_family(MONO_FONT).px_0p5().rounded_sm().bg(secondary)).child(s.text.clone())
            }))
        };
        let mut stack = div().absolute().bottom(zpx(16.)).right(zpx(16.)).w(zpx(320.)).flex().flex_col().gap_1p5();
        for toast in toasts.iter().rev().take(3) {
            let color = match toast.severity.as_str() {
                "error" => danger,
                "warning" => warning,
                _ => muted,
            };
            let key = toast.key.clone();
            stack = stack.child(
                div()
                    .p_3()
                    .rounded_md()
                    .border_1()
                    .border_color(border)
                    .bg(bg)
                    .shadow_md()
                    .flex()
                    .flex_col()
                    .gap_1()
                    .text_xs()
                    .child(
                        div()
                            .flex()
                            .flex_row()
                            .justify_between()
                            .items_center()
                            .child(div().text_color(color).child(toast.title.clone()))
                            .child(
                                Button::new(SharedString::from(format!("toast-dismiss-{}", toast.key)))
                                    .ghost()
                                    .small()
                                    .icon(crate::assets::icon("close"))
                                    .on_click(cx.listener(move |this, _, _, cx| this.dismiss_toast(key.clone(), cx))),
                            ),
                    )
                    .child(segments(&toast.summary))
                    .children(toast.details.iter().map(|detail| {
                        div()
                            .flex()
                            .flex_col()
                            .text_color(muted)
                            .when_some(detail.scope.clone(), |d, scope| {
                                d.child(format!("{scope} · {}", detail.display_path.clone().unwrap_or_default()))
                            })
                            .child(segments(&detail.segments))
                    })),
            );
        }
        if hidden > 0 {
            stack = stack.child(div().text_xs().text_color(muted).child(format!("+{hidden} more")));
        }
        Some(stack.into_any_element())
    }

    /// The composer: prompt queue, attachments, slash popup, pickers, the textarea and its toolbar.
    pub(crate) fn render_composer(&mut self, window: &mut Window, cx: &mut Context<Self>) -> AnyElement {
        self.sync_placeholder(window, cx);
        self.load_models(cx);
        let theme = cx.theme();
        let (border, muted, accent, secondary, primary) =
            (theme.border, theme.muted_foreground, theme.accent, theme.secondary, theme.primary);
        let state = self.send_state(cx);
        let active = self.is_active();
        let mut column = div().px_4().pb_3().flex().flex_col().gap_1();

        // `UnifiedPromptQueue`.
        if !self.chat.queue.is_empty() {
            let mut queue = div().flex().flex_col().gap_1();
            let n = self.chat.queue.len();
            for (ix, item) in self.chat.queue.iter().enumerate() {
                let long = item.text.chars().count() > 140 || item.text.contains('\n');
                let expanded = self.chat.expanded_queued.contains(&item.id);
                let first_line = item.text.lines().next().unwrap_or("").to_string();
                let shown = if long && !expanded { format!("{first_line} …") } else { item.text.clone() };
                let id = item.id.clone();
                let mut row = div()
                    .px_2()
                    .py_1()
                    .rounded_md()
                    .border_1()
                    .border_color(border)
                    .flex()
                    .flex_row()
                    .gap_1()
                    .items_center()
                    .text_xs()
                    .child(div().text_color(muted).child(format!("{}.", ix + 1)))
                    .child(div().flex_1().min_w_0().child(shown))
                    .when(!item.attachments.is_empty(), |d| {
                        d.child(div().text_color(muted).child(format!("+{} file(s)", item.attachments.len())))
                    });
                if long {
                    let id = id.clone();
                    row = row.child(
                        Button::new(SharedString::from(format!("queued-expand-{id}")))
                            .ghost()
                            .small()
                            .label(if expanded { "Show less" } else { "Show more" })
                            .on_click(cx.listener(move |this, _, _, cx| {
                                if !this.chat.expanded_queued.remove(&id) {
                                    this.chat.expanded_queued.insert(id.clone());
                                }
                                cx.notify();
                            })),
                    );
                }
                if !(active && !self.can_steer()) {
                    let id = id.clone();
                    row = row.child(
                        Button::new(SharedString::from(format!("queued-send-{id}")))
                            .outline()
                            .small()
                            .label(if active { "Steer" } else { "Send now" })
                            .on_click(cx.listener(move |this, _, _, cx| this.send_queued_now(id.clone(), cx))),
                    );
                }
                let del_id = id.clone();
                let app = cx.entity().downgrade();
                let menu_id = id.clone();
                row = row
                    .child(
                        Button::new(SharedString::from(format!("queued-delete-{id}")))
                            .ghost()
                            .small()
                            .icon(crate::assets::icon("trash"))
                            .tooltip("Delete")
                            .on_click(cx.listener(move |this, _, _, cx| this.remove_queued(&del_id, cx))),
                    )
                    .child(
                        Button::new(SharedString::from(format!("queued-more-{id}")))
                            .ghost()
                            .small()
                            .icon(crate::assets::icon("ellipsis"))
                            .tooltip(format!("More actions for queued message {}", ix + 1))
                            .dropdown_menu_with_anchor(gpui::Anchor::TopRight, move |menu, _, _| {
                                let item = |label: &str, name: &'static str, disabled: bool, run: fn(&mut NoopApp, &str, &mut Window, &mut Context<NoopApp>)| {
                                    let (app, id) = (app.clone(), menu_id.clone());
                                    PopupMenuItem::new(label.to_string()).icon(crate::assets::icon(name)).disabled(disabled).on_click(move |_, window, cx| {
                                        let _ = app.update(cx, |this, cx| run(this, &id, window, cx));
                                    })
                                };
                                menu.item(item("Edit message", "pencil", false, |this, id, window, cx| this.edit_queued(id, window, cx)))
                                    .item(item("Move up", "arrow-up", ix == 0, |this, id, _, cx| this.move_queued(id, -1, cx)))
                                    .item(item("Move down", "arrow-down", ix + 1 == n, |this, id, _, cx| this.move_queued(id, 1, cx)))
                                    .item(item("Cancel queuing", "list-x", false, |this, id, _, cx| this.remove_queued(id, cx)))
                            }),
                    );
                // "Drag to reorder": the grip leads the row; dropping on a row puts the message there.
                let row = if n > 1 {
                    let grip = div()
                        .id(SharedString::from(format!("queued-grip-{id}")))
                        .flex_none()
                        .text_color(muted)
                        .cursor_grab()
                        .child(crate::assets::icon("grip-vertical").size(zpx(14.)))
                        .on_drag(DraggedQueued { id: id.clone(), text: first_line.clone() }, |d, _, _, cx| cx.new(|_| d.clone()));
                    let target = id.clone();
                    div()
                        .id(SharedString::from(format!("queued-row-{id}")))
                        .flex()
                        .flex_row()
                        .items_center()
                        .gap_1()
                        .child(grip)
                        .child(row.flex_1().min_w_0())
                        .drag_over::<DraggedQueued>(move |s, _, _, _| s.border_t_2().border_color(accent))
                        .on_drop(cx.listener(move |this, d: &DraggedQueued, _, cx| this.reorder_queued(&d.id, &target, cx)))
                        .into_any_element()
                } else {
                    row.into_any_element()
                };
                queue = queue.child(row);
            }
            column = column.child(queue);
        }

        // Slash command popup.
        let matches = self.slash_matches(cx);
        if !matches.is_empty() {
            let active_ix = self.chat.slash_ix.min(matches.len() - 1);
            let mut popup = div().p_1().rounded_md().border_1().border_color(border).flex().flex_col();
            for (ix, command) in matches.into_iter().enumerate() {
                let picked = command.clone();
                popup = popup.child(
                    div()
                        .id(SharedString::from(format!("slash-{}", command.id)))
                        .px_2()
                        .py_1()
                        .rounded_sm()
                        .cursor_pointer()
                        .when(ix == active_ix, |d| d.bg(accent))
                        .flex()
                        .flex_row()
                        .gap_3()
                        .text_xs()
                        .child(div().font_family(MONO_FONT).child(command.command.clone()))
                        .child(div().text_color(muted).child(command.description.clone()))
                        .on_click(cx.listener(move |this, _, window, cx| this.execute_slash(picked.clone(), window, cx))),
                );
            }
            column = column.child(popup);
        }

        if let Some(picker) = self.chat.picker {
            column = column.child(self.render_picker(picker, cx));
        }

        // Pending attachments.
        if !self.chat.attachments.is_empty() {
            let mut row = div().flex().flex_row().flex_wrap().gap_1();
            for att in &self.chat.attachments {
                let id = att.id.clone();
                row = row.child(
                    div()
                        .px_2()
                        .rounded_md()
                        .bg(secondary)
                        .flex()
                        .flex_row()
                        .gap_1()
                        .items_center()
                        .text_xs()
                        .child(crate::assets::icon(if att.is_image() { "image" } else { "file-text" }))
                        .child(att.name.clone())
                        .child(
                            Button::new(SharedString::from(format!("attachment-remove-{id}")))
                                .ghost()
                                .small()
                                .icon(crate::assets::icon("close"))
                                .on_click(cx.listener(move |this, _, _, cx| {
                                    this.chat.attachments.retain(|a| a.id != id);
                                    cx.notify();
                                })),
                        ),
                );
            }
            column = column.child(row);
        }

        let textarea = div()
            .capture_action(cx.listener(|this, action: &Enter, window, cx| this.on_enter(action, window, cx)))
            .capture_action(cx.listener(|this, _: &Escape, window, cx| this.on_escape(window, cx)))
            .capture_action(cx.listener(|this, _: &MoveUp, window, cx| this.on_arrow(true, window, cx)))
            .capture_action(cx.listener(|this, _: &MoveDown, window, cx| this.on_arrow(false, window, cx)))
            .capture_action(cx.listener(|this, _: &IndentInline, window, cx| this.on_tab(false, window, cx)))
            .capture_action(cx.listener(|this, _: &OutdentInline, window, cx| this.on_tab(true, window, cx)))
            .on_key_down(cx.listener(|this, event: &KeyDownEvent, window, cx| this.on_key_down(event, window, cx)))
            .child(self.composer_textarea(cx));

        // `UnifiedComposerToolbar`: `+`, the mode chip and the permission picker on the left; the
        // model picker, the context ring and the round send button on the right. When the row
        // does not fit, labels collapse to icons (`data-compact`), then the controls with the
        // lowest priority move into the "More chat controls" menu.
        let t = crate::theme::active(cx);
        let hint = state.send_blocked_reason.clone().or_else(|| match (state.stops, state.alternate_send) {
            (false, Some(FollowUp::Steer)) => Some(format!("{} to steer", chord_label())),
            (false, Some(FollowUp::Queue)) => Some(format!("{} to queue", chord_label())),
            _ => None,
        });
        let stops = state.stops;
        let disabled = state.send_button_disabled;
        let on_submit = cx.listener(move |this, _: &gpui::ClickEvent, window, cx| {
            if stops { this.stop(cx) } else { this.trigger_send(false, window, cx) }
        });
        // Send: a 32px round button in the chat's accent with an up arrow; Steer and Queue are
        // accent pills with their icon and label; Stop is a secondary round button with a square;
        // Save the default button.
        let accent = self.selected.as_deref().map(|id| crate::theme::hex(crate::sidebar::chat_accent(id).2)).unwrap_or(primary);
        let round = |id: &'static str| div().id(id).size(zpx(32.)).flex_none().flex().items_center().justify_center().rounded_full();
        let submit = match state.primary_action {
            PrimaryAction::Send => round("composer-submit")
                .bg(accent)
                .text_color(gpui::white())
                .child(crate::assets::icon("arrow-up").size(zpx(16.)))
                .when(disabled, |d| d.opacity(0.5))
                .when(!disabled, |d| d.cursor_pointer().hover(|s| s.opacity(0.9)).on_click(on_submit))
                .into_any_element(),
            PrimaryAction::Stop => round("composer-submit")
                .bg(secondary)
                .text_color(crate::theme::hex(t.text))
                .child(crate::assets::icon("square").size(zpx(14.)))
                .when(disabled, |d| d.opacity(0.5))
                .when(!disabled, |d| d.cursor_pointer().hover(|s| s.opacity(0.9)).on_click(on_submit))
                .into_any_element(),
            PrimaryAction::Steer | PrimaryAction::Queue => {
                let steer = state.primary_action == PrimaryAction::Steer;
                div()
                    .id("composer-submit")
                    .h(zpx(32.))
                    .px_3()
                    .flex()
                    .flex_row()
                    .items_center()
                    .gap_1p5()
                    .rounded_full()
                    .text_xs()
                    .font_weight(gpui::FontWeight::MEDIUM)
                    .bg(accent)
                    .text_color(gpui::white())
                    .child(crate::assets::icon(if steer { "corner-down-right" } else { "list-end" }))
                    .child(if steer { "Steer" } else { "Queue" })
                    .when(disabled, |d| d.opacity(0.5))
                    .when(!disabled, |d| d.cursor_pointer().hover(|s| s.opacity(0.9)).on_click(on_submit))
                    .into_any_element()
            }
            PrimaryAction::Save => {
                Button::new("composer-submit").small().primary().icon(crate::assets::icon("save")).label("Save").disabled(disabled).on_click(on_submit).into_any_element()
            }
        };
        let submit = match hint {
            // `sendHint` is the primary button's tooltip.
            Some(hint) => div().id("composer-submit-hint").child(submit).tooltip(move |window, cx| gpui_component::tooltip::Tooltip::new(hint.clone()).build(window, cx)).into_any_element(),
            None => submit,
        };
        let primary_w = match state.primary_action {
            PrimaryAction::Send | PrimaryAction::Stop => f32::from(zpx(32.)),
            PrimaryAction::Steer => f32::from(zpx(12. + 14. + 6. + 12.)) + text_width(window, "Steer", gpui::FontWeight::MEDIUM, 0.75),
            PrimaryAction::Queue => f32::from(zpx(12. + 14. + 6. + 12.)) + text_width(window, "Queue", gpui::FontWeight::MEDIUM, 0.75),
            PrimaryAction::Save => f32::from(zpx(16. + 14. + 4.)) + text_width(window, "Save", gpui::FontWeight::NORMAL, 0.875),
        };
        let controls = self.toolbar_controls(window);
        let open_more = self.chat.picker == Some(Picker::More);
        let active_ctl = self.chat.picker.and_then(|p| match p {
            Picker::Permission => Some(Ctl::Permission),
            Picker::Model => Some(Ctl::Model),
            Picker::Context => Some(Ctl::Context),
            Picker::More => None,
        });
        let (compact, hidden) = toolbar_layout(&controls, primary_w, open_more, active_ctl, self.chat.toolbar_width.get());
        self.chat.toolbar_hidden = hidden.clone();
        let show_more = !hidden.is_empty() || open_more;
        let mut left = div().flex().flex_row().gap_0p5().items_center().flex_shrink_0();
        let mut right = div().flex().flex_row().gap_1p5().items_center().flex_shrink_0();
        for c in controls.iter().filter(|c| !hidden.contains(&c.ctl)) {
            let el = self.toolbar_control(c.ctl, compact, &t, cx);
            if c.left { left = left.child(el) } else { right = right.child(el) }
        }
        if show_more {
            left = left.child(
                Button::new("composer-more")
                    .ghost()
                    .with_size(zpx(24.))
                    .icon(crate::assets::icon("ellipsis").size(zpx(16.)))
                    .text_color(muted)
                    .tooltip("More chat controls")
                    .on_click(cx.listener(|this, _, _, cx| {
                        this.chat.picker = if this.chat.picker == Some(Picker::More) { None } else { Some(Picker::More) };
                        cx.notify();
                    })),
            );
        }
        right = right.child(submit);
        // The row's width, measured after layout for the next frame's fit.
        let measure = {
            let (width, entity) = (self.chat.toolbar_width.clone(), cx.entity_id());
            gpui::canvas(
                move |bounds, _, cx| {
                    let w = f32::from(bounds.size.width);
                    if width.replace(w) != w {
                        cx.notify(entity);
                    }
                },
                |_, _, _, _| {},
            )
            .absolute()
            .top_0()
            .left_0()
            .size_full()
        };
        let toolbar = div().px_0p5().pt_0p5().child(div().relative().flex().flex_row().justify_between().items_center().gap_2().child(measure).child(left).child(right));
        // The composer card (`rounded-xl border bg-composer p-1.5 shadow-xs`), at most 760px wide.
        let card = div()
            .w_full()
            .max_w(zpx(760.))
            .mx_auto()
            .rounded(zpx(12.))
            .border_1()
            .border_color(crate::theme::hex(t.line_composer))
            .bg(crate::theme::hex(t.bg_composer))
            .p_1p5()
            .shadow_xs()
            .child(textarea)
            .child(toolbar);
        column = column.child(card);
        let _ = border;
        column.relative().children(self.tour_probe("composer")).into_any_element()
    }

    fn composer_textarea(&self, _cx: &mut Context<Self>) -> AnyElement {
        let textarea = Textarea::new(&self.composer).appearance(false);
        #[cfg(not(target_family = "wasm"))]
        let textarea = {
            let this = _cx.entity().downgrade();
            textarea.on_paste(move |item, _, cx| {
                let images: Vec<(String, Vec<u8>)> = item
                    .entries()
                    .iter()
                    .filter_map(|entry| match entry {
                        gpui::ClipboardEntry::Image(image) => {
                            let ext = match image.format {
                                gpui::ImageFormat::Png => "png",
                                gpui::ImageFormat::Jpeg => "jpg",
                                gpui::ImageFormat::Gif => "gif",
                                gpui::ImageFormat::Webp => "webp",
                                _ => return None,
                            };
                            Some((format!("pasted-image.{ext}"), image.bytes.clone()))
                        }
                        _ => None,
                    })
                    .collect();
                if images.is_empty() {
                    return false;
                }
                let _ = this.update(cx, |this, cx| {
                    for (name, bytes) in images {
                        this.add_attachment(name, bytes, cx);
                    }
                });
                true
            })
        };
        textarea.into_any_element()
    }

    /// The toolbar's controls (`leftControls`, `rightControls`) with their widths, full and
    /// compact, in window points.
    fn toolbar_controls(&self, window: &mut Window) -> Vec<ToolbarCtl> {
        let z = |v: f32| f32::from(zpx(v));
        let mut out = Vec::new();
        #[cfg(not(target_family = "wasm"))]
        out.push(ToolbarCtl { ctl: Ctl::Attach, left: true, priority: Some(6), full: z(28.), compact: z(28.) });
        if self.chat.mode != InteractionMode::Default {
            let label = if self.chat.mode == InteractionMode::Plan { "Plan" } else { "Goal" };
            let full = z(8. + 8. + 4. + 14.) + text_width(window, label, gpui::FontWeight::NORMAL, 0.875);
            out.push(ToolbarCtl { ctl: Ctl::Mode, left: true, priority: Some(4), full, compact: z(24.) });
        }
        let permission = z(8. + 14. + 6. + 6. + 12. + 8.) + text_width(window, self.chat.permission.label(), gpui::FontWeight::NORMAL, 0.75);
        out.push(ToolbarCtl { ctl: Ctl::Permission, left: true, priority: Some(5), full: permission, compact: z(30.) });
        if let Some(model) = self.shown_model() {
            let mut full = z(8. + 13. + 6. + 6. + 12. + 8.) + text_width(window, &model.label, gpui::FontWeight::MEDIUM, 0.75);
            if let Some(effort) = self.shown_effort() {
                full += z(6.) + text_width(window, effort, gpui::FontWeight::NORMAL, 0.75);
            }
            out.push(ToolbarCtl { ctl: Ctl::Model, left: false, priority: None, full, compact: z(30.) });
        }
        if self.context_summary().is_some() {
            out.push(ToolbarCtl { ctl: Ctl::Context, left: false, priority: Some(0), full: z(28.), compact: z(28.) });
        }
        if self.chat.editing_queued.is_some() {
            let full = z(16.) + text_width(window, "Cancel", gpui::FontWeight::NORMAL, 0.875);
            out.push(ToolbarCtl { ctl: Ctl::Cancel, left: false, priority: Some(3), full, compact: full });
        }
        out
    }

    /// The model picker's effort label (`effortLabel`).
    fn shown_effort(&self) -> Option<&'static str> {
        let harness = self.harness().unwrap_or_default();
        composer_model::effort_options(&harness).and_then(|options| {
            let value = self.picked_effort().unwrap_or_else(|| composer_model::default_effort(&harness, self.chat.meta.reasoning_effort.as_deref()));
            options.iter().find(|(v, _)| *v == value).map(|(_, label)| *label)
        })
    }

    /// One toolbar control; `compact` shows its icon without the label.
    fn toolbar_control(&self, ctl: Ctl, compact: bool, t: &crate::theme::Tokens, cx: &mut Context<Self>) -> AnyElement {
        let muted = cx.theme().muted_foreground;
        let picker_trigger = |id: &'static str| {
            div()
                .id(id)
                .h(zpx(24.))
                .px_2()
                .flex()
                .flex_row()
                .flex_none()
                .items_center()
                .gap_1p5()
                .rounded(zpx(6.))
                .text_xs()
                .text_color(muted)
                .cursor_pointer()
                .hover(|s| s.bg(crate::theme::hex(t.bg_hover)))
        };
        let chevron = || crate::assets::icon("chevron-down").size(zpx(12.)).text_color(muted.opacity(0.7));
        let toggle = |picker: Picker| {
            move |this: &mut Self, _: &gpui::ClickEvent, _: &mut Window, cx: &mut Context<Self>| {
                this.chat.picker = if this.chat.picker == Some(picker) { None } else { Some(picker) };
                cx.notify();
            }
        };
        match ctl {
            Ctl::Attach => Button::new("composer-attach")
                .ghost()
                .with_size(zpx(28.))
                .icon(crate::assets::icon("plus").size(zpx(16.)))
                .text_color(muted)
                .tooltip("Attach files")
                .on_click(cx.listener(|this, _, _, cx| {
                    #[cfg(not(target_family = "wasm"))]
                    this.pick_files(cx);
                    #[cfg(target_family = "wasm")]
                    let _ = (this, cx);
                }))
                .into_any_element(),
            Ctl::Mode => {
                let label = if self.chat.mode == InteractionMode::Plan { "Plan" } else { "Goal" };
                Button::new("composer-mode-chip")
                    .outline()
                    .small()
                    .when(!compact, |b| b.label(label))
                    .icon(crate::assets::icon("close"))
                    .on_click(cx.listener(|this, _, _, cx| {
                        this.chat.mode = InteractionMode::Default;
                        cx.notify();
                    }))
                    .into_any_element()
            }
            // `UnifiedPermissionModeName`: the mode's icon and label (full access in the warning colour).
            Ctl::Permission => {
                let permission = self.chat.permission;
                let permission_icon = match permission.as_str() {
                    "accept-edits" => "file-pen-line",
                    "auto" => "shield-check",
                    "full-access" => "shield-alert",
                    _ => "hand",
                };
                let color = if permission.as_str() == "full-access" { crate::theme::hex(t.amber) } else { muted };
                picker_trigger("composer-permission")
                    .child(
                        div()
                            .flex()
                            .flex_row()
                            .items_center()
                            .gap_1p5()
                            .text_color(color)
                            .child(crate::assets::icon(permission_icon).size(zpx(14.)))
                            .when(!compact, |d| d.child(permission.label())),
                    )
                    .when(!compact, |d| d.child(chevron()))
                    .on_click(cx.listener(toggle(Picker::Permission)))
                    .into_any_element()
            }
            // `UnifiedModelOptionPicker`: harness mark, model (foreground), effort (muted), chevron;
            // compact, the sliders icon.
            Ctl::Model => {
                let harness = self.harness().unwrap_or_default();
                let label = self.shown_model().map(|m| m.label.clone()).unwrap_or_default();
                let trigger = picker_trigger("composer-model");
                let trigger = if compact {
                    trigger.child(crate::assets::icon("sliders-horizontal").size(zpx(14.)))
                } else {
                    trigger
                        .child(crate::assets::harness_mark(&harness, 13., crate::theme::hex(t.text), crate::theme::hex(t.bg_panel)))
                        .child(div().font_weight(gpui::FontWeight::MEDIUM).text_color(crate::theme::hex(t.text)).whitespace_nowrap().child(label))
                        .children(self.shown_effort().map(|e| div().text_color(muted).whitespace_nowrap().child(e)))
                        .child(chevron())
                };
                trigger.on_click(cx.listener(toggle(Picker::Model))).into_any_element()
            }
            // `UnifiedContextUsageRing`: a 16px ring in a 28px button; the numbers are in its popup.
            Ctl::Context => {
                let percentage = self.context_summary().map_or(0., |s| s.percentage as f32);
                div()
                    .id("composer-context")
                    .size(zpx(28.))
                    .flex()
                    .flex_none()
                    .items_center()
                    .justify_center()
                    .rounded(zpx(8.))
                    .cursor_pointer()
                    .hover(|s| s.bg(crate::theme::hex(t.bg_hover)))
                    .child(context_ring(percentage, muted))
                    .on_click(cx.listener(toggle(Picker::Context)))
                    .into_any_element()
            }
            Ctl::Cancel => Button::new("composer-edit-cancel")
                .ghost()
                .small()
                .label("Cancel")
                .on_click(cx.listener(|this, _, window, cx| this.cancel_edit(window, cx)))
                .into_any_element(),
        }
    }

    fn render_picker(&self, picker: Picker, cx: &mut Context<Self>) -> AnyElement {
        let theme = cx.theme();
        let (border, muted, accent, bg) = (theme.border, theme.muted_foreground, theme.accent, theme.background);
        let mut popup = div().p_1().rounded_md().border_1().border_color(border).bg(bg).flex().flex_col().text_xs();
        match picker {
            Picker::Permission => {
                let agent = self.harness();
                for mode in PERMISSION_MODES {
                    let on = mode == self.chat.permission;
                    popup = popup.child(
                        div()
                            .id(SharedString::from(format!("permission-{}", mode.as_str())))
                            .px_2()
                            .py_1()
                            .rounded_sm()
                            .cursor_pointer()
                            .when(on, |d| d.bg(accent))
                            .child(
                                div()
                                    .flex()
                                    .flex_row()
                                    .gap_1()
                                    .items_center()
                                    .when(on, |d| d.child(crate::assets::icon("check")))
                                    .child(mode.label()),
                            )
                            .child(div().text_color(muted).child(mode.description(agent.as_deref())))
                            .on_click(cx.listener(move |this, _, _, cx| {
                                this.chat.picker = None;
                                this.set_permission(mode, cx);
                            })),
                    );
                }
            }
            Picker::Model => {
                let shown = self.shown_model().map(|m| m.id.clone());
                let mut group: Option<String> = None;
                let multi_group = {
                    let mut groups: Vec<&Option<String>> = self.model_choices().iter().map(|m| &m.group).collect();
                    groups.dedup();
                    groups.len() > 1
                };
                for model in self.model_choices() {
                    if multi_group && model.group != group {
                        group = model.group.clone();
                        popup = popup.child(div().px_2().pt_1().text_color(muted).child(group.clone().unwrap_or_default()));
                    }
                    let on = shown.as_deref() == Some(model.id.as_str());
                    let mut badges = Vec::new();
                    if let Some(window) = model.context_window {
                        badges.push(composer_model::format_model_token_count(window));
                    }
                    for (flag, name) in [(model.reasoning, "reasoning"), (model.images, "images"), (model.tools, "tools")] {
                        if flag {
                            badges.push(name.to_string());
                        }
                    }
                    let id = model.id.clone();
                    popup = popup.child(
                        div()
                            .id(SharedString::from(format!("model-{}", model.id)))
                            .px_2()
                            .py_1()
                            .rounded_sm()
                            .cursor_pointer()
                            .when(on, |d| d.bg(accent))
                            .flex()
                            .flex_row()
                            .gap_2()
                            .child(
                                div()
                                    .flex_1()
                                    .flex()
                                    .flex_row()
                                    .gap_1()
                                    .items_center()
                                    .when(on, |d| d.child(crate::assets::icon("check")))
                                    .child(format!("{}{}", model.label, if model.is_default { " (default)" } else { "" })),
                            )
                            .child(div().text_color(muted).child(badges.join(" · ")))
                            .on_click(cx.listener(move |this, _, _, cx| this.pick_model(id.clone(), cx))),
                    );
                }
                if let Some(harness) = self.harness() {
                    if let Some(options) = composer_model::effort_options(&harness) {
                        let current = self
                            .picked_effort()
                            .unwrap_or_else(|| composer_model::default_effort(&harness, self.chat.meta.reasoning_effort.as_deref()));
                        let mut row = div().flex().flex_row().gap_1().px_2().pt_1().border_t_1().border_color(border);
                        for (value, label) in options {
                            let button = Button::new(SharedString::from(format!("effort-{value}")))
                                .small()
                                .label(label)
                                .on_click(cx.listener(move |this, _, _, cx| this.pick_effort(value, cx)));
                            row = row.child(if current == value { button.primary() } else { button.ghost() });
                        }
                        popup = popup.child(row);
                    }
                }
            }
            Picker::More => {
                // The hidden controls, in full; each opens its own picker or acts as in the row.
                popup = popup.w(zpx(256.)).gap_1p5().p_2();
                let t = crate::theme::active(cx);
                for ctl in self.chat.toolbar_hidden.clone() {
                    popup = popup.child(div().flex().items_center().child(self.toolbar_control(ctl, false, &t, cx)));
                }
            }
            Picker::Context => {
                if let Some(summary) = self.context_summary() {
                    popup = popup.child(div().px_2().py_1().child(format!(
                        "Context window: {} / {} tokens ({}%){}",
                        composer_model::format_context_token_count(summary.used_tokens),
                        composer_model::format_context_token_count(summary.window_tokens),
                        summary.percentage,
                        if summary.estimated { " · estimated" } else { "" }
                    )));
                    for row in summary.rows {
                        popup = popup.child(
                            div()
                                .px_2()
                                .flex()
                                .flex_row()
                                .justify_between()
                                .text_color(muted)
                                .child(row.name)
                                .child(format!("{} · {}%", composer_model::format_context_token_count(row.tokens), row.percentage)),
                        );
                    }
                }
            }
        }
        popup.into_any_element()
    }
}

/// `UnifiedContextUsageRing`'s ring: a 16px circle, 2px stroke, a 25% track and the used arc
/// clockwise from the top.
fn context_ring(percentage: f32, color: gpui::Hsla) -> AnyElement {
    gpui::canvas(
        |_, _, _| {},
        move |bounds, _, window, _| {
            let center = bounds.center();
            let radius = zpx(7.);
            let ring = |from: f32, to: f32| {
                let mut path = gpui::PathBuilder::stroke(zpx(2.));
                let steps = ((to - from) * 64.).ceil().max(1.) as usize;
                for i in 0..=steps {
                    let angle = (from + (to - from) * i as f32 / steps as f32) * std::f32::consts::TAU - std::f32::consts::FRAC_PI_2;
                    let p = gpui::point(center.x + radius * angle.cos(), center.y + radius * angle.sin());
                    if i == 0 { path.move_to(p) } else { path.line_to(p) }
                }
                path.build().ok()
            };
            if let Some(track) = ring(0., 1.) {
                window.paint_path(track, color.opacity(0.25));
            }
            let used = (percentage / 100.).clamp(0., 1.);
            if used > 0. {
                if let Some(arc) = ring(0., used) {
                    window.paint_path(arc, color);
                }
            }
        },
    )
    .size(zpx(16.))
    .into_any_element()
}

/// `getSubmitChordShortcutLabel`.
fn chord_label() -> &'static str {
    if cfg!(target_os = "macos") { "⌘↵" } else { "Ctrl+↵" }
}

/// A composer toolbar control (`UnifiedComposerControl.id`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Ctl {
    Attach,
    Mode,
    Permission,
    Model,
    Context,
    Cancel,
}

/// A toolbar control's side, `priority` (lower collapses first; `None` stays) and widths.
#[derive(Clone, Copy, Debug)]
pub struct ToolbarCtl {
    pub ctl: Ctl,
    pub left: bool,
    pub priority: Option<u8>,
    pub full: f32,
    pub compact: f32,
}

/// `UnifiedComposerToolbar`'s `measure`: (compact, hidden) for a row `width` wide (0: not laid
/// out yet, everything shows). Compact first; then the lowest priorities hide, the open
/// picker's control last.
pub fn toolbar_layout(controls: &[ToolbarCtl], primary: f32, open: bool, active: Option<Ctl>, width: f32) -> (bool, Vec<Ctl>) {
    if width <= 0. {
        return (false, Vec::new());
    }
    let z = |v: f32| f32::from(zpx(v));
    let (left_gap, right_gap, group_gap, more_w) = (z(2.), z(6.), z(8.), z(24.));
    let required = |compact: bool, hidden: &[Ctl]| {
        let shown = || controls.iter().filter(|c| !hidden.contains(&c.ctl));
        let leading = shown().filter(|c| c.left).count();
        let trailing = shown().filter(|c| !c.left).count();
        let more = !hidden.is_empty() || open;
        shown().map(|c| if compact { c.compact } else { c.full }).sum::<f32>()
            + primary
            + if more { more_w } else { 0. }
            + (leading + more as usize).saturating_sub(1) as f32 * left_gap
            + trailing as f32 * right_gap
            + if leading > 0 || more { group_gap } else { 0. }
    };
    if required(false, &[]) <= width {
        return (false, Vec::new());
    }
    let mut hidden = Vec::new();
    let mut candidates: Vec<&ToolbarCtl> = controls.iter().filter(|c| c.priority.is_some() && Some(c.ctl) != active).collect();
    candidates.sort_by_key(|c| c.priority);
    for c in candidates {
        if required(true, &hidden) <= width {
            break;
        }
        hidden.push(c.ctl);
    }
    (true, hidden)
}

/// The width of `text` in the UI font at `rem` rems, in window points.
fn text_width(window: &mut Window, text: &str, weight: gpui::FontWeight, rem: f32) -> f32 {
    let font = gpui::Font { weight, ..gpui::font(crate::UI_FONT) };
    let size = window.rem_size() * rem;
    let run = gpui::TextRun { len: text.len(), font, color: gpui::black(), background_color: None, underline: None, strikethrough: None };
    f32::from(window.text_system().layout_line(text, size, &[run], None).width)
}

#[cfg(test)]
mod toolbar_tests {
    use super::*;

    fn ctl(ctl: Ctl, left: bool, priority: Option<u8>, full: f32, compact: f32) -> ToolbarCtl {
        ToolbarCtl { ctl, left, priority, full, compact }
    }

    #[test]
    fn toolbar_collapses_labels_then_hides_lowest_priority() {
        let controls = [
            ctl(Ctl::Attach, true, Some(6), 30., 30.),
            ctl(Ctl::Permission, true, Some(5), 160., 33.),
            ctl(Ctl::Model, false, None, 160., 33.),
            ctl(Ctl::Context, false, Some(0), 30., 30.),
        ];
        assert_eq!(toolbar_layout(&controls, 35., false, None, 0.), (false, vec![]));
        assert_eq!(toolbar_layout(&controls, 35., false, None, 600.), (false, vec![]));
        assert_eq!(toolbar_layout(&controls, 35., false, None, 300.), (true, vec![]));
        assert_eq!(toolbar_layout(&controls, 35., false, None, 180.), (true, vec![Ctl::Context]));
        // The open picker's control stays in the row.
        assert_eq!(toolbar_layout(&controls, 35., false, Some(Ctl::Context), 180.), (true, vec![Ctl::Permission]));
    }
}
