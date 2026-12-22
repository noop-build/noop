//! The conversation controls around the transcript, ported from the TS chat UI:
//! `useUnifiedAgentChat` (send, steer, interrupt, approval and user-input answers, goal,
//! the watch's end), `ConversationWorkspace` (prompt queue, auto-approval, retry, goal and
//! retry banners, error banner) and `UnifiedChatComposer` (keys, slash commands, pickers,
//! history recall, edit session, attachments), plus `ApprovalCard`, `UserInputCard` and
//! `NoticeToaster`.

use crate::theme::TextSize as _;
use crate::theme::{hex, hexa, zpx};
use std::collections::{HashMap, HashSet};

use gpui::{
    AnimationExt as _, AnyElement, AppContext as _, Context, Entity, InteractiveElement as _, IntoElement, KeyDownEvent,
    ParentElement as _, SharedString, StatefulInteractiveElement as _, Styled as _, Window, div,
    prelude::FluentBuilder as _, relative,
};
use crate::controls::{Button, TsInput as _};
use gpui_component::{
    ActiveTheme as _,
    input::{Enter, Escape, Input, InputEvent, InputState, RopeExt as _, Textarea, TextareaState},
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
        div().px_2().py_1().rounded_md().border_1().border_color(theme.border).bg(theme.background).shadow_md().t_xs().child(self.text.clone())
    }
}

use noop_client::{
    host::unique_id,
    protocol::{Approval, Thread, ThreadGoal, UserInputRequest},
};
use serde_json::{Value, json};

use crate::{
    MONO_FONT, NoopApp,
    composer_view::Ctl,
    approval_model::{self, JUSTIFICATION_COLLAPSE_CHARS},
    composer_model::{
        self, Attachment, ComposerSkill, FollowUp, InteractionMode, ModelChoice, PermissionMode, QueuedMessage, SendState,
        SendStateInput, SlashCommand,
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

/// The composer's open popover (`Popover` / `DropdownMenu` anchored above its trigger).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Picker {
    Model,
    Permission,
    Context,
}

/// `ComposerSteerChordPreview`: what releasing the held chord would do.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SteerPreview {
    Queue,
    Steer,
    SteerQueued,
}

/// `useSteerChordPreview`'s chord: up, pressed alone (`down`), or held past 150ms.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Chord {
    #[default]
    Up,
    Down,
    Held,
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
    /// The toolbar's "More chat controls" popover.
    pub more_open: bool,
    /// The open picker's trigger, as last laid out: a press on it is not an outside press.
    pub(crate) picker_trigger: std::rc::Rc<std::cell::Cell<gpui::Bounds<gpui::Pixels>>>,
    pub(crate) more_trigger: std::rc::Rc<std::cell::Cell<gpui::Bounds<gpui::Pixels>>>,
    /// The `$` / `/` menu's scroll, so the active row stays in view.
    pub(crate) suggest_scroll: gpui::ScrollHandle,
    /// The model picker's search field (shown with more than four models).
    pub(crate) model_query: Option<Entity<InputState>>,
    /// Bumped by each hover enter/leave of the context ring; a stale timer does nothing.
    pub(crate) context_hover: usize,
    /// The composer toolbar row's width (window points), as last laid out; 0 before.
    pub toolbar_width: std::rc::Rc<std::cell::Cell<f32>>,
    /// The toolbar controls in the "More chat controls" menu this frame.
    pub toolbar_hidden: Vec<Ctl>,
    /// Whether the Handy app's binary exists (checked once at start); dictation is disabled without it.
    pub dictation_available: bool,
    /// Toggled by each dictation click; Handy's real state is not read back.
    pub dictating: bool,
    /// `models/list` rows for `models_harness`.
    pub models: Vec<ModelChoice>,
    pub(crate) models_harness: Option<String>,
    /// `modelsByAgent`: the model picked per harness.
    model_picks: HashMap<String, String>,
    /// `threadModelPicks`: Codex's pick per thread.
    thread_model_picks: HashMap<String, String>,
    pub(crate) effort_picks: HashMap<String, String>,
    /// The Unified Skills the `$` menu lists (`platform.unifier?.skills.items`).
    pub skills: Vec<ComposerSkill>,
    pub(crate) skills_loaded: bool,
    /// Attachment id → its decoded image, for the thumbnails.
    pub(crate) images: HashMap<String, std::sync::Arc<gpui::Image>>,
    pub(crate) chord: Chord,
    /// The composer's auto-grow rows are set once (`minHeight` 48, `maxHeight` 192).
    pub(crate) composer_ready: bool,
    pub prefs: Prefs,
    dismissed_notices: HashSet<String>,
    /// Toasts whose auto-dismiss timer fired (not remembered across reloads).
    pub(crate) auto_hidden: HashSet<String>,
    /// The toasts shown, accumulated (a still-open notice stays when the warnings buffer rolls over).
    pub(crate) toasts: Vec<ToastNotice>,
    /// Each toast's auto-dismiss timer generation; hovering bumps it, which cancels the timer.
    pub(crate) toast_timers: HashMap<String, usize>,
    pub(crate) toast_focus: HashMap<String, gpui::FocusHandle>,
    /// Toasts playing their exit animation (`EXIT_MS`).
    pub(crate) toast_leaving: HashSet<String>,
    /// The toast under the pointer: its timer waits (`onMouseEnter` pauses auto-dismiss).
    pub(crate) toast_hovered: Option<String>,
    pub(crate) other_open: HashMap<String, Entity<TextareaState>>,
    pub(crate) expanded_reasons: HashSet<String>,
    pub(crate) answer_picks: HashMap<String, HashMap<String, Vec<String>>>,
    pub(crate) answer_texts: HashMap<(String, String), Entity<InputState>>,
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
        let dictation_available = cfg!(not(target_family = "wasm")) && std::path::Path::new(HANDY_BIN).exists();
        Self { permission, follow_up, model_picks, dismissed_notices: dismissed, prefs, dictation_available, ..Default::default() }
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
        self.more_open = false;
    }
}

/// The Handy app's binary; dictation sends it `--toggle-transcription`, and Handy pastes the
/// transcript into the focused field with a simulated Cmd+V.
const HANDY_BIN: &str = "/Applications/Handy.app/Contents/MacOS/handy";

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

    /// `responseBlocked`: an approval or question waits for an answer.
    fn response_blocked(&self) -> bool {
        !self.visible_approvals().is_empty() || !self.pending_user_inputs().is_empty()
    }

    /// `credentialRequired` (`harnessNeedsSignIn`): Codex needs a credential, Claude has no account.
    pub(crate) fn credential_required(&self) -> bool {
        let statuses = &self.settings.accounts.statuses;
        match self.harness().as_deref() {
            Some("codex") => statuses.codex.as_ref().is_some_and(|s| s.requires_credential),
            Some("claude") => statuses.claude.as_ref().is_some_and(|s| s.accounts.is_empty()),
            _ => false,
        }
    }

    /// `blocked`: the composer is disabled and the queue waits.
    pub(crate) fn blocked(&self) -> bool {
        self.response_blocked() || self.credential_required()
    }

    /// `sendBlockedReason`.
    fn send_blocked_reason(&self) -> Option<String> {
        if self.credential_required() {
            Some(format!("Configure {} credentials in Settings first", self.harness().unwrap_or_default()))
        } else {
            self.response_blocked().then(|| RESPONSE_BLOCKED.to_string())
        }
    }

    /// Steering needs a thread whose agent can steer; otherwise follow-ups queue.
    pub(crate) fn can_steer(&self) -> bool {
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
        let reason = self.send_blocked_reason();
        let edit_can_save = self
            .chat
            .editing_queued
            .as_ref()
            .map(|_| !draft.trim().is_empty() || !self.chat.attachments.is_empty());
        composer_model::compute_composer_send_state(&SendStateInput {
            draft: &draft,
            attachments: &self.chat.attachments,
            disabled: self.blocked(),
            send_blocked_reason: reason.as_deref(),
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

    /// `matchedSlashCommands` (empty while the `$` skill menu is open: `pickerItems`).
    pub fn slash_matches(&self, cx: &gpui::App) -> Vec<SlashCommand> {
        let draft = self.composer_text(cx);
        if self.chat.slash_dismissed_for.as_deref() == Some(draft.as_str()) || self.skill_trigger(cx).is_some() {
            return Vec::new();
        }
        composer_model::match_slash_commands(&draft, &self.slash_commands())
    }

    /// `skillTrigger`: the `$query` under a collapsed caret, unless disabled or dismissed.
    pub(crate) fn skill_trigger(&self, cx: &gpui::App) -> Option<(String, usize, usize)> {
        if self.chat.skills.is_empty() || self.blocked() {
            return None;
        }
        let state = self.composer.read(cx);
        let range = state.selected_range();
        let draft = state.value().to_string();
        if range.start != range.end || self.chat.slash_dismissed_for.as_deref() == Some(draft.as_str()) {
            return None;
        }
        composer_model::skill_query(&draft, range.end)
    }

    /// The `$` menu's skills (`pickerItems` with a skill trigger).
    pub(crate) fn skill_items(&self, cx: &gpui::App) -> Vec<ComposerSkill> {
        self.skill_trigger(cx)
            .map(|(query, _, _)| composer_model::skill_matches(&self.chat.skills, &query).into_iter().cloned().collect())
            .unwrap_or_default()
    }

    /// The suggestion menu's rows: skills, else slash commands.
    fn picker_len(&self, cx: &gpui::App) -> usize {
        let skills = self.skill_items(cx).len();
        if skills > 0 { skills } else { self.slash_matches(cx).len() }
    }

    /// `pickSuggestion` for the active row.
    fn pick_active_suggestion(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let skills = self.skill_items(cx);
        if !skills.is_empty() {
            let skill = skills[self.chat.slash_ix.min(skills.len() - 1)].clone();
            self.pick_skill(skill, window, cx);
            return;
        }
        let matches = self.slash_matches(cx);
        if !matches.is_empty() {
            let picked = matches[self.chat.slash_ix.min(matches.len() - 1)].clone();
            self.execute_slash(picked, window, cx);
        }
    }

    /// Picks a skill: `$slug ` replaces the `$query` (and one space after it).
    pub(crate) fn pick_skill(&mut self, skill: ComposerSkill, window: &mut Window, cx: &mut Context<Self>) {
        let Some((_, start, end)) = self.skill_trigger(cx) else { return };
        let draft = self.composer_text(cx);
        let end = end + usize::from(draft[end..].starts_with(' '));
        let next = format!("{}${} {}", &draft[..start], skill.slug, &draft[end..]);
        let caret = start + skill.slug.len() + 2;
        self.composer.update(cx, |state, cx| {
            state.set_value(next, window, cx);
            let position = state.text().offset_to_position(caret);
            state.set_cursor_position(position, window, cx);
            state.focus(window, cx);
        });
        self.chat.slash_ix = 0;
        self.sync_skill_tokens(cx);
        cx.notify();
    }

    /// The composer's skill tokens: every `$slug` of a known skill, drawn with the skill icon in
    /// the chat accent (TS draws them in a mirror over the textarea). A reference the caret
    /// touches stays plain text so it can still be edited one character at a time.
    pub(crate) fn sync_skill_tokens(&mut self, cx: &mut Context<Self>) {
        let skills = self.chat.skills.clone();
        self.composer.update(cx, |state, cx| {
            let text = state.value().to_string();
            let caret = state.selected_range();
            let mut content = gpui_component::input::InputContent::new(text.clone());
            for (start, end, skill) in composer_model::skill_references(&text, &skills) {
                if caret.start <= end && caret.end >= start {
                    continue;
                }
                let token = gpui_component::input::InlineToken::new(skill.slug.clone(), text[start..end].to_string()).with_label(skill.slug.clone());
                if let Ok(next) = content.clone().with_token(start..end, token) {
                    content = next;
                }
            }
            let _ = state.set_tokens(content, cx);
        });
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

    /// The picked model for the harness, if the user picked one (only a pick is sent): Codex's
    /// pick for this thread first (`threadModelPicks`), then the pick per harness (`modelsByAgent`).
    pub fn picked_model(&self) -> Option<String> {
        let harness = self.harness()?;
        let thread_pick = (harness == "codex").then(|| self.selected.as_ref().and_then(|t| self.chat.thread_model_picks.get(t))).flatten();
        let pick = thread_pick.or_else(|| self.chat.model_picks.get(&harness))?;
        self.model_choices().iter().any(|m| &m.id == pick).then(|| pick.clone())
    }

    /// The overlay default model of the harness (Settings' default model, `overlayModels`).
    fn overlay_model(&self, harness: &str) -> Option<String> {
        self.settings.platform.statuses.overrides.get(harness).and_then(|o| o.model.clone())
    }

    /// The model the picker shows as selected (`selectedModelId`). Codex (`selectedCodexModel`):
    /// the thread's pick, the thread's saved model (`codex/openai/<model>` names a row's model),
    /// the pick per harness, then with the Luna cap `defaultLunaCodexModel`, else the overlay
    /// model, else the default row. Other harnesses: the pick, the overlay model, the default row.
    pub fn shown_model(&self) -> Option<&ModelChoice> {
        let rows = self.model_choices();
        let harness = self.harness().unwrap_or_default();
        let names = |r: &str, m: &ModelChoice| !m.id.is_empty() && (r == m.id || r.ends_with(&format!("/{}", m.id)));
        let thread_saved = (harness == "codex").then(|| self.chat.meta.model_ref.clone()).flatten();
        let luna = || {
            let cap = cfg!(not(target_family = "wasm")) && std::env::var("NOOP_TEST_MODEL_CAP").is_ok_and(|v| v == "luna");
            (cap && harness == "codex")
                .then(|| rows.iter().find(|m| m.id.contains("gpt-6-luna")).or_else(|| rows.iter().find(|m| m.id.contains("luna"))))
                .flatten()
        };
        let overlay = self.overlay_model(&harness);
        self.picked_model()
            .and_then(|w| rows.iter().find(|m| m.id == w))
            .or_else(|| thread_saved.and_then(|r| rows.iter().find(|m| names(&r, m))))
            .or_else(luna)
            .or_else(|| overlay.and_then(|o| rows.iter().find(|m| names(&o, m))))
            .or_else(|| rows.iter().find(|m| m.is_default))
            .or(rows.first())
    }

    fn picked_effort(&self) -> Option<String> {
        let harness = self.harness()?;
        composer_model::effort_options(&harness)?;
        self.chat.effort_picks.get(&harness).cloned()
    }

    /// `contextUsage`: the window of the catalog row for `selectedModelId ?? thread.modelRef`.
    pub fn context_summary(&self) -> Option<composer_model::ContextUsageSummary> {
        let model = self.shown_model().map(|m| m.id.clone()).filter(|id| !id.is_empty()).or_else(|| self.chat.meta.model_ref.clone()).or_else(|| self.harness());
        let window = model.as_deref().and_then(|r| self.model_choices().iter().find(|m| !m.id.is_empty() && (r == m.id || r.ends_with(&format!("/{}", m.id))))).and_then(|m| m.context_window);
        composer_model::derive_context_usage_summary(self.last_usage.as_ref(), &self.turns, model.as_deref(), window, true)
    }

    /// Toast notices to show now (`selectToastNotices`, minus auto-dismissed ones).
    pub fn visible_toasts(&self) -> Vec<ToastNotice> {
        // Connector change notices sit next to the agents' notices (`mcpChangeNotices`).
        let warnings: Vec<_> = self.warnings.iter().chain(self.settings.connectors.notices.iter()).cloned().collect();
        let mut toasts = self.chat.toasts.clone();
        for toast in notice_model::select_toast_notices(&warnings, &self.chat.dismissed_notices) {
            if !toasts.iter().any(|t| t.key == toast.key) {
                toasts.push(toast);
            }
        }
        toasts.retain(|t| !self.chat.auto_hidden.contains(&t.key) && !self.chat.dismissed_notices.contains(&t.key));
        toasts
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

    pub(crate) fn sync_placeholder(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let placeholder = self.placeholder();
        if placeholder != self.chat.placeholder {
            self.chat.placeholder = placeholder.clone();
            self.composer.update(cx, |state, cx| state.set_placeholder(placeholder, window, cx));
        }
    }

    // ---- keys (`UnifiedChatComposer` handleKeyDown) ----

    pub(crate) fn on_enter(&mut self, action: &Enter, window: &mut Window, cx: &mut Context<Self>) {
        if self.picker_len(cx) > 0 {
            cx.stop_propagation();
            self.pick_active_suggestion(window, cx);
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

    pub(crate) fn on_key_down(&mut self, event: &KeyDownEvent, _: &mut Window, cx: &mut Context<Self>) {
        let k = &event.keystroke;
        // Any key releases the steer chord (`useSteerChordPreview` keydown of another key).
        self.release_chord(cx);
        // Cmd/Ctrl+Shift+Enter steers the queue head now.
        if k.key == "enter" && k.modifiers.shift && (k.modifiers.platform || k.modifiers.control) && self.steer_head_available()
        {
            cx.stop_propagation();
            self.steer_head(cx);
        }
    }

    pub(crate) fn on_escape(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.picker_len(cx) > 0 {
            cx.stop_propagation();
            self.chat.slash_dismissed_for = Some(self.composer_text(cx));
            cx.notify();
            return;
        }
        // An open popover closes first.
        if self.chat.picker.take().is_some() || std::mem::take(&mut self.chat.more_open) {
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

    pub(crate) fn on_arrow(&mut self, up: bool, window: &mut Window, cx: &mut Context<Self>) {
        let n = self.picker_len(cx);
        if n > 0 {
            cx.stop_propagation();
            self.chat.slash_ix = if up { (self.chat.slash_ix + n - 1) % n } else { (self.chat.slash_ix + 1) % n };
            self.chat.suggest_scroll.scroll_to_item(self.chat.slash_ix);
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

    pub(crate) fn on_tab(&mut self, shift: bool, window: &mut Window, cx: &mut Context<Self>) {
        if self.picker_len(cx) > 0 {
            cx.stop_propagation();
            self.pick_active_suggestion(window, cx);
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
                cx.notify();
                return;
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
        let skills = self.chat.skills.clone();
        cx.spawn(async move |this, cx| {
            let result: anyhow::Result<()> = async {
                if mode == InteractionMode::Goal {
                    host.request(
                        "thread/goal/set",
                        json!({ "threadId": thread_id, "objective": composer_model::goal_objective(&text, &skills), "idempotencyKey": unique_id("goal") }),
                    )
                    .await?;
                } else {
                    let mut params = json!({
                        "threadId": thread_id,
                        "input": { "schemaVersion": "1", "parts": composer_model::input_parts(&text, &attachments, &skills, true) },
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
        let skills = self.chat.skills.clone();
        cx.spawn(async move |this, cx| {
            let result = host
                .request(
                    "turn/steer",
                    json!({
                        "threadId": thread_id,
                        "turnId": turn_id,
                        "input": { "schemaVersion": "1", "parts": composer_model::input_parts(&text, &attachments, &skills, false) },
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

    pub(crate) fn steer_head_available(&self) -> bool {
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

    pub(crate) fn cancel_edit(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.chat.editing_queued = None;
        self.set_draft("", window, cx);
        self.chat.attachments.clear();
        cx.notify();
    }

    /// The dictation button: focus the composer so Handy's Cmd+V lands there, then ask the running
    /// Handy to start or stop transcribing. Each click flips the local `dictating` flag.
    pub(crate) fn toggle_dictation(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.composer.update(cx, |state, cx| state.focus(window, cx));
        #[cfg(not(target_family = "wasm"))]
        std::thread::spawn(|| {
            let child = std::process::Command::new(HANDY_BIN)
                .arg("--toggle-transcription")
                .stdin(std::process::Stdio::null())
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .spawn();
            match child {
                Ok(mut child) => drop(child.wait()),
                Err(error) => eprintln!("dictation: could not start Handy: {error}"),
            }
        });
        self.chat.dictating = !self.chat.dictating;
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
        self.load_skills(cx);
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

    /// The `$` menu's skills: `platform.unifier.skills.items` of `desktop:get-harness-unifier-status`,
    /// then kept by `desktop:harness-unifier-changed` (Desktop passes `skills` in local mode only).
    /// Main throws "Harness unifier is not ready." until its controller exists; a failed read is
    /// tried again on the next model load or `$` typed.
    pub(crate) fn load_skills(&mut self, cx: &mut Context<Self>) {
        if self.chat.skills_loaded || !self.host.capabilities().desktop_skills {
            return;
        }
        self.chat.skills_loaded = true;
        let host = self.host.clone();
        cx.spawn(async move |this, cx| {
            let Ok(status) = host.desktop_invoke("desktop:get-harness-unifier-status", vec![]).await else {
                let _ = this.update(cx, |this, _| this.chat.skills_loaded = false);
                return;
            };
            let skills = composer_model::unifier_skills(&status);
            let _ = this.update(cx, |this, cx| {
                this.chat.skills = skills;
                this.sync_skill_tokens(cx);
                cx.notify();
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

    /// `onSelectModel`: Codex also remembers the pick for this thread. The picker closes only
    /// when there is no effort row (`reasoningOptions.length === 0`).
    pub fn pick_model(&mut self, id: String, cx: &mut Context<Self>) {
        if let Some(harness) = self.harness() {
            if harness == "codex" {
                if let Some(thread) = self.selected.clone() {
                    self.chat.thread_model_picks.insert(thread, id.clone());
                }
            }
            if composer_model::effort_options(&harness).is_none() {
                self.chat.picker = None;
            }
            self.chat.model_picks.insert(harness, id);
            #[cfg(not(target_family = "wasm"))]
            {
                let picks = serde_json::to_string(&self.chat.model_picks).unwrap_or_default();
                self.chat.prefs.set_item(SELECTED_MODELS_BY_AGENT_KEY, &picks);
            }
        }
        cx.notify();
    }

    pub(crate) fn pick_effort(&mut self, effort: &str, window: &mut Window, cx: &mut Context<Self>) {
        if let Some(harness) = self.harness() {
            self.chat.effort_picks.insert(harness, effort.to_string());
        }
        self.close_picker(window, cx);
    }

    /// Closes the open popover; the model and More popovers give focus back to the composer
    /// (`onCloseAutoFocus` → `focusComposer`).
    pub(crate) fn close_picker(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if let Some(Picker::Model) = self.chat.picker.take() {
            self.focus_composer(window, cx);
        }
        if let Some(query) = &self.chat.model_query {
            query.update(cx, |q, cx| q.set_value("", window, cx));
        }
        cx.notify();
    }

    /// The effort the picker shows: the pick, else the thread's, else the overlay default
    /// (`defaultReasoningEffortByAgent`), else the agent's default.
    pub(crate) fn current_effort(&self) -> Option<String> {
        let harness = self.harness()?;
        composer_model::effort_options(&harness)?;
        let overlay = self.overlay_model_effort(&harness);
        Some(self.picked_effort().unwrap_or_else(|| composer_model::default_effort(&harness, self.chat.meta.reasoning_effort.as_deref(), overlay.as_deref())))
    }

    /// `overlayEfforts`: Noop's default-effort overlay for Codex and Claude.
    /// `overlayEfforts`: Noop's overlay; for Codex, else the user's `config.toml` effort.
    fn overlay_model_effort(&self, harness: &str) -> Option<String> {
        let overlay = matches!(harness, "codex" | "claude").then(|| self.settings.platform.statuses.overrides.get(harness).and_then(|o| o.effort.clone())).flatten();
        overlay.or_else(|| (harness == "codex").then(|| self.settings.accounts.statuses.codex.as_ref().and_then(|s| s.config_reasoning_effort.clone())).flatten())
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

    pub(crate) fn send_other(&mut self, approval_id: String, cx: &mut Context<Self>) {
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
            // The transcript passes no `agentName`.
            None => "the agent".to_string(),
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
        let id = unique_id("attachment");
        let format = match media_type.as_str() {
            "image/png" => Some(gpui::ImageFormat::Png),
            "image/jpeg" => Some(gpui::ImageFormat::Jpeg),
            "image/gif" => Some(gpui::ImageFormat::Gif),
            "image/webp" => Some(gpui::ImageFormat::Webp),
            _ => None,
        };
        if let Some(format) = format {
            self.chat.images.insert(id.clone(), std::sync::Arc::new(gpui::Image::from_bytes(format, bytes.clone())));
        }
        self.chat.attachments.push(Attachment {
            id,
            name,
            media_type,
            url,
            pending: false,
            byte_length: Some(bytes.len() as u64),
        });
        cx.notify();
    }

    #[cfg(not(target_family = "wasm"))]
    pub(crate) fn add_paths(&mut self, paths: Vec<std::path::PathBuf>, cx: &mut Context<Self>) {
        for path in paths.into_iter().filter(|p| p.is_file()) {
            let name = path.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
            match std::fs::read(&path) {
                Ok(bytes) => self.add_attachment(name, bytes, cx),
                Err(error) => self.chat.error = Some(format!("Could not read {name}: {error}")),
            }
        }
    }

    #[cfg(not(target_family = "wasm"))]
    pub(crate) fn pick_files(&mut self, cx: &mut Context<Self>) {
        let paths = cx.prompt_for_paths(gpui::PathPromptOptions {
            files: true,
            directories: false,
            multiple: true,
            prompt: None,
        });
        cx.spawn(async move |this, cx| {
            if let Ok(Ok(Some(paths))) = paths.await {
                // The file input's `accept`; the native dialog has no type filter.
                let accepted = paths.into_iter().filter(|p| composer_model::accepts_attachment(&p.to_string_lossy())).collect();
                let _ = this.update(cx, |this, cx| this.add_paths(accepted, cx));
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
        let t = crate::theme::active(cx);
        let (line, fg) = (hex(t.line), hex(t.text));
        let goal = self.chat.meta.goal.clone();
        let can_clear = self.host.capabilities().thread_goal;
        div()
            .flex()
            .flex_col()
            .when_some(goal, |d, goal| {
                // `border-b bg-muted px-6 py-2.5`.
                d.child(
                    div()
                        .flex_none()
                        .px_6()
                        .py(zpx(10.))
                        .flex()
                        .flex_row()
                        .gap(zpx(14.))
                        .items_center()
                        .justify_between()
                        .bg(hex(t.bg_panel))
                        .border_b_1()
                        .border_color(line)
                        .child(
                            div()
                                .flex()
                                .flex_col()
                                .gap_0p5()
                                .min_w_0()
                                .child(
                                    div()
                                        .text_size(zpx(11.))
                                        .font_weight(gpui::FontWeight::SEMIBOLD)
                                        .text_color(hex(t.coral_strong))
                                        .child(format!("Goal ({})", goal.status)),
                                )
                                .child(
                                    div()
                                        .t_xs()
                                        .text_color(hex(t.text_secondary))
                                        .overflow_hidden()
                                        .whitespace_nowrap()
                                        .text_ellipsis()
                                        .child(goal.objective),
                                ),
                        )
                        .when(can_clear, |d| {
                            d.child(
                                Button::new("clear-goal")
                                    .outline()
                                    .sm()
                                    .label("Clear goal")
                                    .disabled(self.busy())
                                    .on_click(cx.listener(|this, _, _, cx| this.clear_goal(cx))),
                            )
                        }),
                )
            })
            .when_some(self.retry_notice().map(str::to_string), |d, message| {
                // `border-b bg-card px-6 py-2.5 text-xs`.
                d.child(
                    div()
                        .flex_none()
                        .px_6()
                        .py(zpx(10.))
                        .t_xs()
                        .bg(hex(t.bg_raised))
                        .border_b_1()
                        .border_color(line)
                        .text_color(fg)
                        .flex()
                        .flex_row()
                        .gap_1p5()
                        .items_center()
                        .child(crate::assets::icon("rotate-ccw").size(zpx(13.)))
                        .child(message),
                )
            })
            .into_any_element()
    }

    /// The transcript's row `ix`; the last row also carries the approval cards, user-input cards
    /// and the lost-connection line, which follow the turns in the scroll column
    /// (`UnifiedTurnTranscript`).
    pub(crate) fn render_transcript_row(&mut self, ix: usize, window: &mut Window, cx: &mut Context<Self>) -> AnyElement {
        let row = self.render_turn(ix, cx);
        if ix + 1 != self.turns.len() {
            return row;
        }
        let approvals: Vec<Approval> = self
            .visible_approvals()
            .into_iter()
            .map(|a| approval_model::enrich_approval_from_turns(a, &self.turns))
            .collect();
        let requests: Vec<UserInputRequest> = self.pending_user_inputs().into_iter().cloned().collect();
        if approvals.is_empty() && requests.is_empty() && !self.chat.stream_disconnected {
            return row;
        }
        let mut column = div().flex().flex_col().pb(zpx(32.));
        for approval in &approvals {
            column = column.child(div().mt(zpx(40.)).child(self.render_approval(approval, cx)));
        }
        for request in &requests {
            column = column.child(div().mt(zpx(40.)).child(self.render_user_input(request, window, cx)));
        }
        if self.chat.stream_disconnected {
            let muted = hex(crate::theme::active(cx).muted);
            column = column.child(div().mt(zpx(40.)).t_xs().text_color(muted).child("Lost connection to the local runtime."));
        }
        div().flex().flex_col().child(row).child(crate::transcript_view::chat_column(column)).into_any_element()
    }

    /// `ApprovalCard`.
    pub(crate) fn render_approval(&self, approval: &Approval, cx: &mut Context<Self>) -> AnyElement {
        let t = crate::theme::active(cx);
        let (warning, muted, fg, secondary, line, danger) =
            (hex(t.amber), hex(t.muted), hex(t.text), hex(t.text_secondary), hex(t.line), hex(t.danger));
        let detail = approval_model::approval_detail(approval);
        let model = approval_model::approval_card_model(approval);
        let disabled = self.busy();
        let approval_id = approval.approval_id.clone();
        let indent = zpx(44.);
        let mut buttons = div().flex().flex_row().flex_wrap().gap_2().justify_end();
        for (ix, choice) in model.driver_choices.iter().enumerate() {
            let (aid, cid) = (approval_id.clone(), choice.choice_id.clone());
            let button = Button::new(SharedString::from(format!("approval-{approval_id}-{}", choice.choice_id)))
                .sm()
                .when(choice.decision == "allow", |b| b.icon(crate::assets::icon("circle-check")).icon_size(14.))
                .when(choice.decision == "deny", |b| b.hover(move |s| s.border_color(danger).text_color(danger)))
                .label(choice.label.clone())
                .disabled(disabled)
                .on_click(cx.listener(move |this, _, _, cx| this.respond_approval(aid.clone(), cid.clone(), None, cx)));
            buttons = buttons.child(if model.is_primary(ix) { button } else { button.outline() });
        }
        let other_field = self.chat.other_open.get(&approval_id).cloned();
        if model.deny_choice().is_some() && other_field.is_none() {
            let aid = approval_id.clone();
            buttons = buttons.child(
                Button::new(SharedString::from(format!("approval-other-{approval_id}")))
                    .outline()
                    .sm()
                    .label("Other")
                    .disabled(disabled)
                    .on_click(cx.listener(move |this, _, window, cx| this.open_other(aid.clone(), window, cx))),
            );
        }
        let reason_expanded = self.chat.expanded_reasons.contains(&approval_id);
        // "Why:" leads the justification; a long one is one line until "Why:" expands it.
        let justification = model.justification.clone().map(|text| {
            let long = text.chars().count() > JUSTIFICATION_COLLAPSE_CHARS || text.contains('\n');
            let aid = approval_id.clone();
            let collapsed = long && !reason_expanded;
            let why = div()
                .id(SharedString::from(format!("approval-why-{approval_id}")))
                .flex_none()
                .mr_1()
                .font_weight(gpui::FontWeight::MEDIUM)
                .text_color(secondary)
                .child("Why:")
                .when(long, |d| {
                    let title = if reason_expanded { "Collapse reason" } else { "Show full reason" };
                    d.cursor_pointer()
                        .underline()
                        .hover(move |s| s.text_color(fg))
                        .tooltip(move |window, cx| gpui_component::tooltip::Tooltip::new(title).build(window, cx))
                        .on_click(cx.listener(move |this, _, _, cx| {
                            if !this.chat.expanded_reasons.remove(&aid) {
                                this.chat.expanded_reasons.insert(aid.clone());
                            }
                            cx.notify();
                        }))
                });
            div()
                .mt_1()
                .flex()
                .flex_row()
                .items_start()
                .t_xs()
                .line_height(relative(1.625))
                .text_color(muted)
                .child(why)
                .child(
                    div()
                        .min_w_0()
                        .flex_1()
                        .when(collapsed, |d| d.overflow_hidden().whitespace_nowrap().text_ellipsis())
                        .child(if collapsed { text.lines().next().unwrap_or("").to_string() } else { text }),
                )
        });
        let icon = match detail.icon {
            approval_model::ApprovalIcon::Terminal => "square-terminal",
            approval_model::ApprovalIcon::FilePen => "file-pen",
            approval_model::ApprovalIcon::Globe => "globe",
            approval_model::ApprovalIcon::Key => "key-round",
            approval_model::ApprovalIcon::Plug => "plug",
            approval_model::ApprovalIcon::Eye => "eye",
            approval_model::ApprovalIcon::Search => "search",
            approval_model::ApprovalIcon::Bot => "bot",
            approval_model::ApprovalIcon::Wrench => "wrench",
            approval_model::ApprovalIcon::Question => "shield-question",
        };
        let command = detail.command.clone();
        div()
            .p_4()
            .rounded(zpx(crate::theme::RADIUS_LG))
            .border_1()
            .border_color(warning)
            .bg(hex(t.bg_raised).opacity(0.9))
            .shadow(crate::theme::shadow_2xs())
            .flex()
            .flex_col()
            .gap_3()
            .child(
                div()
                    .flex()
                    .flex_row()
                    .items_start()
                    .gap_3()
                    .child(
                        div()
                            .size(zpx(32.))
                            .flex_none()
                            .flex()
                            .items_center()
                            .justify_center()
                            .rounded(zpx(crate::theme::RADIUS_MD))
                            .bg(hexa(t.amber_soft))
                            .text_color(warning)
                            .child(crate::assets::icon(icon).size(zpx(17.))),
                    )
                    .child(
                        div()
                            .flex_1()
                            .min_w_0()
                            .child(div().t_sm().font_weight(gpui::FontWeight::SEMIBOLD).text_color(warning).child(detail.title.clone()))
                            .child(div().mt_1().t_xs().line_height(relative(1.625)).text_color(secondary).child(detail.reason.clone()))
                            .children(justification),
                    ),
            )
            .when_some(command, |d, command| {
                let copy = command.clone();
                d.child(
                    div()
                        .ml(indent)
                        .min_h(zpx(36.))
                        .flex()
                        .flex_row()
                        .gap_2()
                        .items_center()
                        .pl_3()
                        .pr_1()
                        .py_1()
                        .rounded(zpx(crate::theme::RADIUS_MD))
                        .border_1()
                        .border_color(line)
                        .bg(hex(t.bg_panel))
                        .child(
                            div()
                                .flex_1()
                                .min_w_0()
                                .font_family(MONO_FONT)
                                .t_xs()
                                .text_color(fg)
                                .overflow_hidden()
                                .whitespace_nowrap()
                                .text_ellipsis()
                                .child(command),
                        )
                        .child(
                            Button::new(SharedString::from(format!("approval-copy-{approval_id}")))
                                .ghost()
                                .icon_sm()
                                .icon(crate::assets::icon("clipboard"))
                                .icon_size(14.)
                                .on_click(cx.listener(move |this, _, _, cx| this.copy_text(copy.clone(), cx))),
                        ),
                )
            })
            .when_some(detail.code_preview.clone(), |d, preview| {
                d.child(
                    div()
                        .ml(indent)
                        .overflow_hidden()
                        .rounded(zpx(crate::theme::RADIUS_MD))
                        .child(crate::code_view::approval_code_block(&format!("approval-{approval_id}"), &preview.code, &preview.language, cx)),
                )
            })
            .when_some(detail.target_path.clone(), |d, path| {
                d.child(
                    div()
                        .ml(indent)
                        .flex()
                        .flex_row()
                        .flex_wrap()
                        .text_size(zpx(11.))
                        .text_color(muted)
                        .child("Target: ")
                        .child(div().font_family(MONO_FONT).text_color(fg).child(path)),
                )
            })
            .child(buttons)
            .when_some(other_field, |d, field| {
                let send_id = approval_id.clone();
                let close_id = approval_id.clone();
                let empty = field.read(cx).value().trim().is_empty();
                d.child(
                    div()
                        .ml(indent)
                        .flex()
                        .flex_row()
                        .gap_2()
                        .items_end()
                        .capture_action(cx.listener(move |this, _: &Escape, _, cx| {
                            cx.stop_propagation();
                            this.chat.other_open.remove(&close_id);
                            cx.notify();
                        }))
                        .child(div().flex_1().min_w_0().child(Textarea::new(&field).ts(cx).min_h(zpx(36.)).t_xs()))
                        .child(
                            Button::new(SharedString::from(format!("approval-other-send-{approval_id}")))
                                .icon_sm()
                                .icon(crate::assets::icon("send"))
                                .icon_size(13.)
                                .disabled(disabled || empty)
                                .on_click(cx.listener(move |this, _, _, cx| this.send_other(send_id.clone(), cx))),
                        ),
                )
            })
            .when_some(model.rule.clone(), |d, rule| {
                let mut row = div()
                    .ml(indent)
                    .flex()
                    .flex_row()
                    .flex_wrap()
                    .gap_x_2()
                    .gap_y_1()
                    .items_center()
                    .justify_end()
                    .pt(zpx(10.))
                    .border_t_1()
                    .border_color(line.opacity(0.6))
                    .t_xs()
                    .text_color(muted)
                    .child(
                        div()
                            .mr_auto()
                            .min_w_0()
                            .flex()
                            .flex_row()
                            .flex_wrap()
                            .items_center()
                            .gap_1()
                            .child("Always allow commands starting with")
                            .child(
                                div()
                                    .rounded(zpx(crate::theme::RADIUS_XS))
                                    .bg(hex(t.bg_panel))
                                    .px_1()
                                    .py_0p5()
                                    .font_family(MONO_FONT)
                                    .text_color(fg)
                                    .child(rule.prefix.clone()),
                            ),
                    );
                for (label, choice) in [("In this project", rule.project_choice_id), ("In all projects", rule.global_choice_id)] {
                    let Some(choice) = choice else { continue };
                    let aid = approval_id.clone();
                    row = row.child(
                        Button::new(SharedString::from(format!("approval-{approval_id}-{choice}")))
                            .ghost()
                            .sm()
                            .label(label)
                            .disabled(disabled)
                            .on_click(cx.listener(move |this, _, _, cx| this.respond_approval(aid.clone(), choice.clone(), None, cx))),
                    );
                }
                d.child(row)
            })
            .into_any_element()
    }

    /// `UserInputCard`.
    pub(crate) fn render_user_input(&mut self, request: &UserInputRequest, window: &mut Window, cx: &mut Context<Self>) -> AnyElement {
        let t = crate::theme::active(cx);
        let (primary, muted, fg, secondary, line_soft, hover) =
            (hex(t.coral), hex(t.muted), hex(t.text), hex(t.text_secondary), hex(t.line_soft), hex(t.bg_hover));
        let request_id = request.input_request_id.clone();
        let header = request.questions.first().map(|q| q.header.clone()).unwrap_or_else(|| "Input required".into());
        let prompt = request.questions.first().map(|q| q.prompt.clone()).unwrap_or_else(|| "The agent needs more information to continue.".into());
        let picks = self.chat.answer_picks.get(&request_id).cloned().unwrap_or_default();
        let mut card = div()
            .p_4()
            .rounded(zpx(crate::theme::RADIUS_LG))
            .border_1()
            .border_color(hex(t.line))
            .bg(hex(t.bg_raised))
            .shadow(crate::theme::shadow_2xs())
            .flex()
            .flex_col()
            .gap(zpx(14.))
            .child(
                div()
                    .flex()
                    .flex_row()
                    .items_start()
                    .justify_between()
                    .gap_3()
                    .child(
                        div()
                            .min_w_0()
                            .child(div().t_sm().font_weight(gpui::FontWeight::SEMIBOLD).text_color(fg).child(header))
                            .child(div().mt_1().t_xs().line_height(relative(1.625)).text_color(secondary).child(prompt)),
                    )
                    .child(crate::assets::icon("chevron-down").size(zpx(16.)).mt_0p5().flex_none().text_color(muted)),
            );
        let mut questions = div().flex().flex_col().gap_3();
        for question in &request.questions {
            let mut fieldset = div().flex().flex_col().gap_2();
            if request.questions.len() > 1 {
                fieldset = fieldset.child(div().mb_1().t_xs().font_weight(gpui::FontWeight::MEDIUM).text_color(secondary).child(question.prompt.clone()));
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
                        .p(zpx(10.))
                        .rounded(zpx(crate::theme::RADIUS_MD))
                        .border_1()
                        .border_color(if on { primary.opacity(0.6) } else { line_soft })
                        .when(on, |d| d.bg(hexa(t.coral_soft).opacity(0.5)))
                        .when(!on, |d| d.hover(move |s| s.bg(hover.opacity(0.6))))
                        .cursor_pointer()
                        .flex()
                        .flex_row()
                        .items_start()
                        .gap(zpx(10.))
                        .child(div().w(zpx(16.)).flex_none().mt_0p5().text_color(if on { primary } else { muted }).child(mark.size(zpx(14.))))
                        .child(
                            div()
                                .min_w_0()
                                .flex()
                                .flex_col()
                                .gap_0p5()
                                .child(div().t_xs().font_weight(gpui::FontWeight::MEDIUM).text_color(fg).child(option.label.clone()))
                                .when(!option.description.is_empty(), |d| {
                                    d.child(div().text_size(zpx(11.)).text_color(muted).child(option.description.clone()))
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
                fieldset = fieldset.child(Input::new(&field).ts(cx).h(zpx(36.)).bg(hex(t.bg_panel)));
            }
            questions = questions.child(fieldset);
        }
        card = card.child(questions);
        let answers = self.user_input_answers(request, cx);
        let complete = request
            .questions
            .iter()
            .all(|q| answers.get(&q.question_id).map_or(0, Vec::len) as u32 >= q.min_selections);
        let rid = request_id.clone();
        card.child(
            div().flex().flex_row().justify_end().child(
                Button::new(SharedString::from(format!("user-input-submit-{request_id}")))
                    .sm()
                    .icon(crate::assets::icon("send"))
                    .icon_size(13.)
                    .label("Continue")
                    .disabled(self.busy() || !complete)
                    .on_click(cx.listener(move |this, _, _, cx| this.respond_user_input(rid.clone(), cx))),
            ),
        )
        .into_any_element()
    }

    /// The error alert above the composer (`Alert variant="destructive"`).
    pub(crate) fn render_error(&self, cx: &mut Context<Self>) -> Option<AnyElement> {
        let error = self.chat.error.clone()?;
        Some(crate::controls::alert(true, None, error, cx).into_any_element())
    }

    /// Starts (or restarts) a toast's auto-dismiss timer; a newer generation cancels it.
    fn start_toast_timer(&mut self, key: String, ms: u64, cx: &mut Context<Self>) {
        let generation = self.chat.toast_timers.get(&key).map_or(0, |g| g + 1);
        self.chat.toast_timers.insert(key.clone(), generation);
        cx.spawn(async move |this, cx| {
            cx.background_executor().timer(std::time::Duration::from_millis(ms)).await;
            let _ = this.update(cx, |this, cx| {
                if this.chat.toast_timers.get(&key) == Some(&generation) && this.chat.toast_hovered.as_deref() != Some(key.as_str()) {
                    this.close_toast(key, false, cx);
                }
            });
        })
        .detach();
    }

    /// Plays the toast's exit (160ms), then hides it; `remember` keeps it dismissed across sessions.
    fn close_toast(&mut self, key: String, remember: bool, cx: &mut Context<Self>) {
        if !self.chat.toast_leaving.insert(key.clone()) {
            return;
        }
        cx.notify();
        cx.spawn(async move |this, cx| {
            cx.background_executor().timer(std::time::Duration::from_millis(160)).await;
            let _ = this.update(cx, |this, cx| {
                this.chat.toast_leaving.remove(&key);
                this.chat.toasts.retain(|t| t.key != key);
                if remember {
                    this.dismiss_toast(key, cx);
                } else {
                    this.chat.auto_hidden.insert(key);
                    cx.notify();
                }
            });
        })
        .detach();
    }

    /// `NoticeToaster`: bottom right, the newest at the bottom, at most three under a "+N more" pill.
    pub(crate) fn render_toasts(&mut self, cx: &mut Context<Self>) -> Option<AnyElement> {
        let toasts = self.visible_toasts();
        self.chat.toasts = toasts.clone();
        if toasts.is_empty() {
            return None;
        }
        for toast in &toasts {
            if !self.chat.toast_timers.contains_key(&toast.key) {
                self.start_toast_timer(toast.key.clone(), notice_model::toast_auto_dismiss_ms(&toast.severity), cx);
            }
        }
        let t = crate::theme::active(cx);
        let (muted, fg, secondary, line, line_soft, hover, popover) =
            (hex(t.muted), hex(t.text), hex(t.text_secondary), hex(t.line), hex(t.line_soft), hex(t.bg_hover), hex(t.bg_raised));
        let icon_color = crate::composer_view::text_icon(cx);
        let hidden = toasts.len().saturating_sub(3);
        let segments = |segs: &[NoticeSegment], code_color: gpui::Hsla, size: f32| {
            div().flex().flex_row().flex_wrap().items_baseline().children(segs.iter().map(move |s| {
                div()
                    .min_w_0()
                    .when(s.code, |d| {
                        d.font_family(MONO_FONT)
                            .text_size(zpx(size * 0.92))
                            .px_1()
                            .py(gpui::px(1.))
                            .rounded(zpx(5.))
                            .border_1()
                            .border_color(line_soft)
                            .bg(hover.opacity(0.7))
                            .text_color(code_color)
                    })
                    .child(s.text.clone())
            }))
        };
        let mut stack = div().absolute().bottom(zpx(16.)).right(zpx(16.)).w(zpx(320.)).flex().flex_col().items_stretch().gap_1p5();
        if hidden > 0 {
            stack = stack.child(
                div()
                    .self_end()
                    .rounded_full()
                    .border_1()
                    .border_color(line_soft)
                    .bg(popover.opacity(0.9))
                    .px_2()
                    .py(gpui::px(1.))
                    .text_size(zpx(10.))
                    .text_color(muted)
                    .shadow_sm()
                    .child(format!("+{hidden} more")),
            );
        }
        for toast in toasts.iter().skip(hidden) {
            let (accent, chip_bg, chip_fg, chip_ring, code, icon) = match toast.severity.as_str() {
                "error" => (hex(t.danger), hexa(t.danger_soft), hex(t.danger), hexa(t.danger_border), hex(t.danger_foreground), "circle-alert"),
                "warning" => (hex(t.amber), hexa(t.amber_soft), hex(t.amber), hexa(t.amber_border), hex(t.amber), "triangle-alert"),
                _ => (icon_color, hover, icon_color, line, fg, "info"),
            };
            let key = toast.key.clone();
            let focus = self.chat.toast_focus.entry(key.clone()).or_insert_with(|| cx.focus_handle()).clone();
            let leaving = self.chat.toast_leaving.contains(&key);
            let (hover_key, esc_key, close_key) = (key.clone(), key.clone(), key.clone());
            let el = div()
                .id(SharedString::from(format!("toast-{key}")))
                .track_focus(&focus)
                .relative()
                .overflow_hidden()
                .flex()
                .flex_row()
                .gap_x_2()
                .rounded(zpx(crate::theme::RADIUS_LG))
                .border_1()
                .border_color(line)
                .bg(popover.opacity(0.95))
                .text_color(fg)
                .py_2()
                .pl_3()
                .pr(zpx(28.))
                .shadow(vec![
                    gpui::BoxShadow::new(gpui::px(0.), zpx(16.), gpui::hsla(0., 0., 0., 0.6)).blur_radius(zpx(40.)).spread_radius(-zpx(16.)),
                    gpui::BoxShadow::new(gpui::px(0.), zpx(2.), gpui::hsla(0., 0., 0., 0.3)).blur_radius(zpx(6.)).spread_radius(-zpx(2.)),
                ])
                .on_hover(cx.listener(move |this, hovered: &bool, _, cx| {
                    if *hovered {
                        this.chat.toast_hovered = Some(hover_key.clone());
                        // Pause: a newer generation makes the running timer a no-op.
                        *this.chat.toast_timers.entry(hover_key.clone()).or_default() += 1;
                    } else if this.chat.toast_hovered.as_deref() == Some(hover_key.as_str()) {
                        this.chat.toast_hovered = None;
                        let ms = this.chat.toasts.iter().find(|t| t.key == hover_key).map_or(5000, |t| notice_model::toast_auto_dismiss_ms(&t.severity));
                        this.start_toast_timer(hover_key.clone(), ms, cx);
                    }
                }))
                .on_key_down(cx.listener(move |this, event: &KeyDownEvent, _, cx| {
                    if event.keystroke.key == "escape" {
                        cx.stop_propagation();
                        this.close_toast(esc_key.clone(), true, cx);
                    }
                }))
                .child(div().absolute().top_0().bottom_0().left_0().w(zpx(3.)).bg(accent))
                .child(
                    div()
                        .mt(gpui::px(1.))
                        .size(zpx(20.))
                        .flex_none()
                        .flex()
                        .items_center()
                        .justify_center()
                        .rounded(zpx(crate::theme::RADIUS_MD))
                        .border_1()
                        .border_color(chip_ring)
                        .bg(chip_bg)
                        .text_color(chip_fg)
                        .child(crate::assets::icon(icon).size(zpx(12.))),
                )
                .child(
                    div()
                        .flex_1()
                        .min_w_0()
                        .flex()
                        .flex_col()
                        .gap_0p5()
                        .child(div().text_size(zpx(11.5)).font_weight(gpui::FontWeight::SEMIBOLD).line_height(zpx(20.)).text_color(fg).child(toast.title.clone()))
                        .child(div().text_size(zpx(11.)).line_height(relative(1.375)).text_color(secondary).child(segments(&toast.summary, code, 11.)))
                        .when(!toast.details.is_empty(), |d| {
                            d.child(div().mt_1().flex().flex_col().gap_1().children(toast.details.iter().map(|detail| {
                                div()
                                    .min_w_0()
                                    .flex()
                                    .flex_col()
                                    .gap_0p5()
                                    .rounded(zpx(crate::theme::RADIUS_MD))
                                    .border_1()
                                    .border_color(line_soft)
                                    .bg(hex(t.bg_inset))
                                    .px_2()
                                    .py_1p5()
                                    .when(detail.path.is_some(), |d| {
                                        d.child(
                                            div()
                                                .flex()
                                                .flex_row()
                                                .min_w_0()
                                                .items_center()
                                                .gap_1p5()
                                                .text_size(zpx(10.))
                                                .text_color(muted)
                                                .when_some(detail.scope.clone(), |d, scope| {
                                                    d.child(
                                                        div()
                                                            .flex_none()
                                                            .rounded(zpx(crate::theme::RADIUS_SM))
                                                            .bg(hover)
                                                            .px_1()
                                                            .py(gpui::px(1.))
                                                            .font_weight(gpui::FontWeight::MEDIUM)
                                                            .text_size(zpx(9.))
                                                            .text_color(icon_color)
                                                            .child(scope.to_uppercase()),
                                                    )
                                                })
                                                .child(
                                                    div()
                                                        .min_w_0()
                                                        .overflow_hidden()
                                                        .whitespace_nowrap()
                                                        .text_ellipsis()
                                                        .font_family(MONO_FONT)
                                                        .child(detail.display_path.clone().unwrap_or_default()),
                                                ),
                                        )
                                    })
                                    .child(div().text_size(zpx(10.5)).line_height(relative(1.375)).text_color(secondary).child(segments(&detail.segments, code, 10.5)))
                            })))
                        }),
                )
                .child(
                    div()
                        .id(SharedString::from(format!("toast-dismiss-{key}")))
                        .absolute()
                        .right(zpx(6.))
                        .top(zpx(6.))
                        .size(zpx(20.))
                        .flex()
                        .items_center()
                        .justify_center()
                        .rounded(zpx(crate::theme::RADIUS_XS))
                        .text_color(muted)
                        .cursor_pointer()
                        .hover(move |s| s.bg(hover).text_color(fg))
                        .child(crate::assets::icon("close").size(zpx(12.)))
                        .tooltip(|window, cx| gpui_component::tooltip::Tooltip::new("Dismiss").build(window, cx))
                        .on_click(cx.listener(move |this, _, _, cx| this.close_toast(close_key.clone(), true, cx))),
                );
            // Enter: fade in and rise 12px (200ms); exit: fade out and slide right 24px (160ms).
            let el = if leaving {
                el.with_animation(SharedString::from(format!("toast-out-{key}")), gpui::Animation::new(std::time::Duration::from_millis(160)), |el, delta| {
                    el.opacity(1. - delta).left(zpx(24. * delta))
                })
                .into_any_element()
            } else {
                el.with_animation(SharedString::from(format!("toast-in-{key}")), gpui::Animation::new(std::time::Duration::from_millis(200)), |el, delta| {
                    el.opacity(delta).top(zpx(12. * (1. - delta)))
                })
                .into_any_element()
            };
            stack = stack.child(el);
        }
        Some(stack.into_any_element())
    }
}
