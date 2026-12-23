//! Noop (native, experimental): a GPUI view of a Noop [`Host`] (the desktop
//! daemon, or a JS object in the browser). Left: the bot sidebar. Main: the
//! selected thread's transcript, streamed from the host's thread watch, with
//! pending approvals. Bottom: a composer that starts a turn.

pub mod account_view;
pub mod accounts_model;
pub mod accounts_view;
pub use noop_ui::approval_model;
pub use noop_ui::assets;
pub use noop_ui::attention;
pub mod chat;
pub use noop_ui::bots_model;
pub mod bots_view;
mod browser_dock;
pub mod canvas_model;
pub use noop_ui::composer_model;
pub mod composer_view;
pub mod connectors_model;
pub use noop_ui::controls;
pub mod dialog;
pub mod connectors_view;
#[cfg(feature = "snapshot")]
pub mod bridge_script;
pub mod desktop_sections_model;
pub mod desktop_sections_view;
pub mod vault_model;
pub use noop_ui::group_model;
pub mod group_view;
pub mod handoff;
#[cfg(target_family = "wasm")]
pub mod js_host;
pub use noop_ui::local_time;
pub use noop_ui::locale_format;
pub use noop_ui::memory_model;
pub mod memory_view;
pub mod net;
pub use noop_ui::notice_model;
pub mod onboarding_view;
pub mod product_tour;
pub mod project_view;
pub mod platform_model;
pub mod platform_view;
pub use noop_ui::sidebar;
pub mod sidebar_resize;
pub mod review_view;
pub mod right_sidebar_view;
pub mod schedules_view;
pub use noop_ui::scrollbar;
pub mod settings_view;
pub mod shell_view;
pub mod sidebar_view;
pub use noop_ui::theme;
pub use noop_ui::transcript;
mod transcript_view;
mod code_view;
mod vault_card_view;
pub use noop_ui::team_command;
mod turn_rail;
pub use noop_ui::turn_rollup;
pub mod workspace_view;

use crate::theme::TextSize as _;
use std::{
    cell::Cell,
    collections::{BTreeMap, HashMap, HashSet},
    rc::Rc,
    sync::Arc,
};

use gpui::{
    App, AppContext as _, Bounds, Context, Entity, FollowMode, InteractiveElement as _, IntoElement,
    ListAlignment, ListState, ParentElement as _, Pixels, Render, SharedString, Styled as _, Subscription, Task,
    Window, div, list, prelude::FluentBuilder as _, px,
};
use gpui_component::{
    input::{InputEvent, TextareaState},
    text::TextViewState,
};
use noop_client::{
    host::{EventBatch, Host, ThreadWatch, WatchUpdate},
    protocol::{
        Approval, EventPayload, Item, ItemBody, ProtocolEvent, Thread, TokenUsage, Turn, UsageSnapshot,
        UserInputRequest, Warning,
    },
};
use sidebar::Sidebar;
use web_time::Instant;

pub const APP_TITLE: &str = "Noop (native, experimental)";
/// Desktop's `productName`, the macOS app menu's title.
pub const APP_NAME: &str = "Noop";
pub use noop_ui::{MONO_FONT, ui_font};

/// App-wide setup on every target: fonts, gpui-component, theme fonts.
pub fn init(cx: &mut App) {
    #[cfg(target_os = "macos")]
    {
        let names = cx.text_system().all_font_names();
        let font = ["Inter", "Geist"].into_iter().find(|f| names.iter().any(|n| n == f)).unwrap_or(".SystemUIFont");
        let _ = noop_ui::UI_FONT.set(font);
    }
    #[cfg(not(target_os = "macos"))]
    {
        let fonts: Vec<std::borrow::Cow<'static, [u8]>> = vec![
            std::borrow::Cow::Borrowed(include_bytes!("../assets/fonts/IBMPlexSans-Regular.ttf")),
            std::borrow::Cow::Borrowed(include_bytes!("../assets/fonts/IBMPlexSans-Italic.ttf")),
            std::borrow::Cow::Borrowed(include_bytes!("../assets/fonts/IBMPlexSans-SemiBold.ttf")),
            std::borrow::Cow::Borrowed(include_bytes!("../assets/fonts/IBMPlexSans-SemiBoldItalic.ttf")),
            std::borrow::Cow::Borrowed(include_bytes!("../assets/fonts/Lilex-Regular.ttf")),
        ];
        cx.text_system().add_fonts(fonts).expect("loading bundled fonts");
    }
    gpui_component::init(cx);
    cx.bind_keys([
        gpui::KeyBinding::new("tab", product_tour::TourTab, Some(product_tour::KEY_CONTEXT)),
        gpui::KeyBinding::new("shift-tab", product_tour::TourTabPrev, Some(product_tour::KEY_CONTEXT)),
    ]);
    #[cfg(not(target_family = "wasm"))]
    net::install_http_client(cx);
    // `light` until the host says otherwise (TS `DEFAULT_DESKTOP_THEME`).
    theme::apply(theme::ThemeId::Light, cx);
    // gpui-component binds TextView copy to cmd-c only on macOS; Mac browsers send cmd-c too.
    #[cfg(target_family = "wasm")]
    cx.bind_keys([gpui::KeyBinding::new("cmd-c", gpui_component::input::Copy, Some("TextView"))]);
}

pub use noop_ui::{ClipboardSink, write_clipboard};

pub fn event_kind(event: &EventPayload) -> &'static str {
    match event {
        EventPayload::ThreadChanged { .. } => "thread.changed",
        EventPayload::ThreadDeleted { .. } => "thread.deleted",
        EventPayload::TurnChanged { .. } => "turn.changed",
        EventPayload::ItemChanged { .. } => "item.changed",
        EventPayload::UsageUpdated { .. } => "usage.updated",
        EventPayload::ApprovalChanged { .. } => "approval.changed",
        EventPayload::UserInputChanged { .. } => "userInput.changed",
        EventPayload::WarningRaised { .. } => "warning.raised",
        EventPayload::Other => "other",
    }
}

/// A Markdown view of some item text (assistant prose, plan text, review text, subagent output).
struct MarkdownView {
    state: Entity<TextViewState>,
    _observe: Subscription,
}

/// Transcript layout and disclosure state; absent keys use the TS defaults.
#[derive(Default)]
pub struct TranscriptUi {
    narrow: bool,
    /// Each hidden action bar's focus handle, and the bars that held focus last frame
    /// (`group-focus-within:opacity-100`).
    pub bar_focus: std::cell::RefCell<HashMap<String, gpui::FocusHandle>>,
    pub bar_focused: Rc<std::cell::RefCell<HashSet<String>>>,
    /// Settled turns unfolded past "Worked for ...".
    pub expanded_turns: HashSet<String>,
    /// Activity groups, by their first item's id.
    pub groups: HashMap<String, bool>,
    /// Activity rows, by item id.
    pub tools: HashMap<String, bool>,
    /// Diff file cards, by `<item id>:<file index>`.
    pub files: HashMap<String, bool>,
    /// Turns whose changed-files rollup shows every file.
    pub rollup_all: HashSet<String>,
}

/// Counters of the thread watch, for the snapshot binary and the browser stats.
#[derive(Default)]
pub struct WatchStats {
    pub batches: usize,
    pub events: usize,
    pub event_types: BTreeMap<String, usize>,
    /// Time to apply each event to the model (ns).
    pub apply_ns: Vec<u64>,
    /// Why the last watch ended, if it did.
    pub ended: Option<String>,
}

pub struct NoopApp {
    host: Rc<dyn Host>,
    pub sidebar: Sidebar,
    /// How long loading the sidebar took (ms), once it loaded.
    pub sidebar_load_ms: Option<f64>,
    /// Counts local `sidebar/update` edits: a reload that started before the latest edit
    /// keeps the local sidebar state instead of its stale one.
    pub(crate) sidebar_edits: u64,
    pub selected_bot: Option<String>,
    pub selected: Option<String>,
    /// The chat the classic UI had selected (`--thread`), opened first at start while it exists.
    pub launch_thread: Option<String>,
    /// The group the classic UI had open (`--group`), opened once the sidebar has loaded.
    pub launch_group: Option<String>,
    selected_title: String,
    /// The selected thread's event stream; dropping it stops the watch.
    watch: Option<ThreadWatch>,
    _watch_task: Option<Task<()>>,
    pub watch_stats: WatchStats,
    /// How long the last thread open took (ms), from click to transcript and watch.
    pub thread_open_ms: Option<f64>,
    /// The selected thread's turns with their items, in order; one transcript list row each.
    pub turns: Vec<Turn>,
    markdown: HashMap<String, MarkdownView>,
    /// Images decoded from `data:` URLs, by URL.
    images: HashMap<String, Arc<gpui::Image>>,
    pub transcript_ui: TranscriptUi,
    /// The turn rail beside the transcript (`turn_rail.rs`).
    turn_rail: turn_rail::TurnRailUi,
    /// The selected thread's approvals, as last changed.
    pub approvals: Vec<Approval>,
    /// The selected thread's user input requests, and its last 20 warnings.
    pub user_inputs: Vec<UserInputRequest>,
    pub warnings: Vec<Warning>,
    /// Composer, queue, answers and notices (`chat.rs`).
    pub chat: chat::ChatState,
    /// Set when the daemon reported the selected thread deleted.
    pub thread_deleted: bool,
    /// Ticks the "Working for ..." clock while a turn runs.
    ticker: Option<Task<()>>,
    pub last_usage: Option<UsageSnapshot>,
    list: ListState,
    composer: Entity<TextareaState>,
    status: SharedString,
    /// Where "Switch to classic UI" was last painted.
    classic_bounds: Rc<Cell<Option<Bounds<Pixels>>>>,
    /// Search, renames, confirmations and the archived page (`sidebar_view.rs`).
    pub sidebar_ui: sidebar_view::SidebarUi,
    pub handoff: Option<workspace_view::HandoffDialog>,
    /// The group chat on the group page (`group_view.rs`).
    pub group: Option<group_view::GroupUi>,
    /// The Bots page and the bot editor.
    pub bots_ui: bots_view::BotsUi,
    /// The composer's undelivered team messages (`TeamComposerNotices`).
    pub team_notices: group_view::NoticesUi,
    /// A leader chat's member approvals and questions (`MemberRequestsStrip`).
    pub member_requests: group_view::MemberRequests,
    /// Memory events, the open memory panel and member card entries.
    pub memory: memory_view::MemoryUi,
    /// The Schedules page.
    pub schedules: schedules_view::SchedulesUi,
    /// The "Review changes" dialog.
    pub review: Option<review_view::ReviewDialog>,
    /// The Settings page.
    pub settings: settings_view::SettingsUi,
    /// The right sidebar and its Canvas (`right_sidebar_view.rs`).
    pub right_ui: right_sidebar_view::RightUi,
    /// Desktop has not finished onboarding this profile: only "Open in classic UI" shows.
    pub onboarding_pending: bool,
    /// Desktop's appearance state as main last answered it (bridge only).
    pub appearance: Option<onboarding_view::AppearanceStatus>,
    /// The native onboarding, while main says it is not completed (bridge only).
    pub onboarding: Option<onboarding_view::OnboardingUi>,
    /// The product tour (`ProductTour.tsx`).
    pub tour: product_tour::TourUi,
    /// Pointer entries per avatar host (`data-av-host`), for the avatar's hover reaction.
    pub avatar_hovers: HashMap<String, (u32, web_time::Instant)>,
    /// Desktop's active project and its uncommitted file count (bridge only).
    pub desktop_project: project_view::DesktopProject,
    /// The turn whose token usage dialog is open.
    pub usage_turn: Option<String>,
    /// The last "Copy" click (key, when), for its "Copied" state.
    copied: Option<(String, Instant)>,
    /// The external link a transcript Markdown link asks to open (Streamdown link safety).
    link_prompt: Option<String>,
    /// The transcript's Save to Vault cards (`useVaultCards`).
    vault_cards: vault_card_view::VaultCardsUi,
    pub attention_expanded: bool,
    /// The workspace phase, the bottom-right notices and the header status (`shell_view.rs`).
    pub shell: shell_view::ShellUi,
    /// The turn being rendered's action bar target (set by `render_turn`).
    response_actions: Option<workspace_view::ResponseActions>,
    focus: gpui::FocusHandle,
    _subscriptions: Vec<Subscription>,
    _tasks: Vec<Task<()>>,
}

impl NoopApp {
    pub fn new(host: Rc<dyn Host>, window: &mut Window, cx: &mut Context<Self>) -> Self {
        let composer = cx.new(|cx| {
            TextareaState::new(window, cx)
                .auto_grow(2, 10)
                .submit_on_enter(true)
                .placeholder("Message the selected chat (Enter sends, Shift+Enter new line)")
        });
        // Keys are handled in `chat.rs` (capture phase); a change re-renders the slash popup and send state.
        let changed = cx.subscribe(&composer, |this: &mut Self, _, event: &InputEvent, cx| {
            if matches!(event, InputEvent::Change) {
                // Any edit brings a dismissed slash popup back, as the TS textarea's onChange does.
                if this.chat.slash_dismissed_for.as_deref() != Some(this.composer_text(cx).as_str()) {
                    this.chat.slash_dismissed_for = None;
                }
                if this.chat.skills.is_empty() && this.composer_text(cx).contains('$') {
                    this.load_skills(cx);
                }
                this.sync_skill_tokens(cx);
                cx.notify();
            }
        });
        let sidebar_ui = sidebar_view::SidebarUi::new(window, cx);
        // Window-level keys (Cmd/Ctrl+K) need a focused element under the root.
        let focus = cx.focus_handle();
        window.focus(&focus, cx);
        let list = ListState::new(0, ListAlignment::Top, px(600.));
        list.set_follow_mode(FollowMode::Tail);
        let chat = chat::ChatState::new(chat::Prefs::from_file(host.native_ui_config_path()));
        let right_ui = right_sidebar_view::RightUi::new(&chat.prefs, window, cx);
        Self {
            host,
            sidebar: Sidebar::default(),
            sidebar_load_ms: None,
            sidebar_edits: 0,
            selected_bot: None,
            selected: None,
            launch_thread: None,
            launch_group: None,
            selected_title: String::new(),
            watch: None,
            _watch_task: None,
            watch_stats: WatchStats::default(),
            thread_open_ms: None,
            turns: Vec::new(),
            markdown: HashMap::new(),
            images: HashMap::new(),
            transcript_ui: TranscriptUi::default(),
            turn_rail: Default::default(),
            approvals: Vec::new(),
            user_inputs: Vec::new(),
            warnings: Vec::new(),
            chat,
            thread_deleted: false,
            ticker: None,
            last_usage: None,
            list,
            composer,
            status: "".into(),
            classic_bounds: Rc::default(),
            sidebar_ui,
            handoff: None,
            group: None,
            team_notices: Default::default(),
            member_requests: Default::default(),
            memory: Default::default(),
            schedules: Default::default(),
            review: None,
            settings: Default::default(),
            right_ui,
            onboarding_pending: false,
            appearance: None,
            onboarding: None,
            tour: Default::default(),
            avatar_hovers: HashMap::new(),
            desktop_project: Default::default(),
            bots_ui: Default::default(),
            usage_turn: None,
            copied: None,
            link_prompt: None,
            vault_cards: Default::default(),
            attention_expanded: false,
            shell: Default::default(),
            response_actions: None,
            focus,
            _subscriptions: vec![changed],
            _tasks: Vec::new(),
        }
    }

    // ---- model: used by the window and by the headless snapshot ----

    /// Replaces the transcript with `thread` (a `thread/read` result).
    pub fn load_thread(&mut self, thread: Thread, cx: &mut Context<Self>) {
        self.selected = Some(thread.thread_id.clone());
        self.sync_member_requests(cx);
        if let Some(bot) = self.sidebar.row_bot_of_thread(&thread.thread_id).or_else(|| self.sidebar.bot_of_thread(&thread.thread_id).map(|b| b.bot_id.as_str())) {
            self.selected_bot = Some(bot.to_string());
        }
        self.selected_title = thread.label();
        self.chat.reset_for_thread();
        self.chat.meta = chat::ThreadMeta::from_thread(&thread);
        self.shell.thread_state = thread.status.state.clone();
        self.shell.account_ref = thread.account_ref.clone();
        self.turns.clear();
        self.markdown.clear();
        self.transcript_ui = TranscriptUi::default();
        self.turn_rail = Default::default();
        self.approvals.clear();
        self.user_inputs.clear();
        self.warnings.clear();
        self.thread_deleted = false;
        self.last_usage = None;
        self.list.reset(0);
        // A newly opened thread follows its tail, as the TS UI does on a thread change.
        self.list.set_follow_mode(FollowMode::Tail);
        for turn in thread.turns.map(|p| p.data).unwrap_or_default() {
            self.upsert_turn(turn, cx);
        }
        self.status = "".into();
        cx.notify();
    }

    pub fn apply_event(&mut self, event: ProtocolEvent, cx: &mut Context<Self>) {
        if self.selected.as_deref() != Some(event.thread_id.as_str()) {
            return;
        }
        match event.event {
            EventPayload::ThreadChanged { thread } => {
                self.selected_title = thread.label();
                self.chat.meta = chat::ThreadMeta::from_thread(&thread);
                self.shell.thread_state = thread.status.state.clone();
                self.shell.account_ref = thread.account_ref.clone();
            }
            EventPayload::ThreadDeleted { .. } => {
                self.thread_deleted = true;
                self.status = "This chat was deleted.".into();
            }
            EventPayload::TurnChanged { turn } => self.upsert_turn(turn, cx),
            EventPayload::ItemChanged { item } => self.upsert_item(item, cx),
            EventPayload::UsageUpdated { usage } => {
                // A snapshot without the window or model keeps the previous ones (`mergeUsage`).
                let previous = self.last_usage.take();
                let mut usage = usage;
                if usage.model_context_window.is_none() {
                    usage.model_context_window = previous.as_ref().and_then(|p| p.model_context_window);
                }
                if usage.model_ref.is_none() {
                    usage.model_ref = previous.and_then(|p| p.model_ref);
                }
                self.last_usage = Some(usage);
            }
            EventPayload::ApprovalChanged { approval } => {
                match self.approvals.iter_mut().find(|a| a.approval_id == approval.approval_id) {
                    Some(existing) => *existing = approval,
                    None => self.approvals.push(approval),
                }
            }
            EventPayload::UserInputChanged { request } => {
                match self.user_inputs.iter_mut().find(|r| r.input_request_id == request.input_request_id) {
                    Some(existing) => *existing = request,
                    None => self.user_inputs.push(request),
                }
            }
            EventPayload::WarningRaised { warning } => {
                self.warnings.push(warning);
                let skip = self.warnings.len().saturating_sub(20);
                self.warnings.drain(..skip);
            }
            EventPayload::Other => return,
        }
        cx.notify();
    }

    fn upsert_turn(&mut self, turn: Turn, cx: &mut Context<Self>) {
        let Turn { turn_id, status, items, usage_reports, error, started_at, completed_at, duration_ms } = turn;
        let ix = match self.turns.iter().position(|t| t.turn_id == turn_id) {
            Some(ix) => {
                let existing = &mut self.turns[ix];
                existing.status = status;
                existing.error = error;
                existing.started_at = started_at.or(existing.started_at.take());
                existing.completed_at = completed_at.or(existing.completed_at.take());
                existing.duration_ms = duration_ms.or(existing.duration_ms);
                if !usage_reports.is_empty() {
                    existing.usage_reports = usage_reports;
                }
                ix
            }
            None => {
                let ix = self.turns.len();
                self.turns.push(Turn {
                    turn_id,
                    status,
                    items: Vec::new(),
                    usage_reports,
                    error,
                    started_at,
                    completed_at,
                    duration_ms,
                });
                self.list.splice(ix..ix, 1);
                ix
            }
        };
        // A turn event can carry fewer items than we hold (a summary view): upsert, never drop.
        for item in items {
            self.upsert_item(item, cx);
        }
        self.list.remeasure_items(ix..ix + 1);
        self.ensure_ticker(cx);
    }

    fn upsert_item(&mut self, item: Item, cx: &mut Context<Self>) {
        let ix = match self.turns.iter().position(|t| t.turn_id == item.turn_id) {
            Some(ix) => ix,
            None => {
                let ix = self.turns.len();
                self.turns.push(Turn { turn_id: item.turn_id.clone(), ..Default::default() });
                self.list.splice(ix..ix, 1);
                ix
            }
        };
        self.sync_item_views(&item, cx);
        let items = &mut self.turns[ix].items;
        match items.iter_mut().find(|i| i.item_id == item.item_id) {
            Some(existing) => *existing = item,
            None => items.push(item),
        }
        self.list.remeasure_items(ix..ix + 1);
    }

    /// Creates or updates the Markdown views and decoded images an item shows.
    fn sync_item_views(&mut self, item: &Item, cx: &mut Context<Self>) {
        let id = &item.item_id;
        match &item.body {
            ItemBody::AgentMessage(message) => self.sync_markdown(id.clone(), &message.text, &item.turn_id, cx),
            ItemBody::Plan(plan) if !plan.text.is_empty() => {
                self.sync_markdown(format!("plan:{id}"), &plan.text, &item.turn_id, cx)
            }
            ItemBody::ReviewMode(review) => self.sync_markdown(format!("review:{id}"), &review.review, &item.turn_id, cx),
            ItemBody::ToolCall(tool) if transcript::classify(item) == transcript::Category::Subagent => {
                let output = transcript::extract_tool_plain_output(tool);
                if !output.is_empty() {
                    self.sync_markdown(format!("out:{id}"), &output, &item.turn_id, cx);
                }
            }
            _ => {}
        }
        let mut sources: Vec<String> = match &item.body {
            ItemBody::UserMessage(message) => {
                transcript::user_message_images(&message.content).into_iter().map(|i| i.src).collect()
            }
            _ => Vec::new(),
        };
        if transcript::is_activity(item) {
            sources.extend(transcript::extract_viewed_images(&[item]).into_iter().map(|i| i.src));
        }
        for src in sources {
            if !self.images.contains_key(&src) {
                if let Some(image) = transcript_view::decode_data_image(&src) {
                    self.images.insert(src, Arc::new(image));
                }
            }
        }
    }

    fn sync_markdown(&mut self, key: String, text: &str, turn_id: &str, cx: &mut Context<Self>) {
        if let Some(view) = self.markdown.get(&key) {
            // set_text appends when the new text extends the old (the streaming case).
            view.state.update(cx, |s, cx| s.set_text(text, cx));
            return;
        }
        let state = cx.new(|cx| TextViewState::markdown(text, cx).selectable(true));
        let turn_id = turn_id.to_string();
        // The parse commits on a background task; remeasure the turn when it lands.
        let observe = cx.observe(&state, move |this, _, cx| {
            if let Some(ix) = this.turns.iter().position(|t| t.turn_id == turn_id) {
                this.list.remeasure_items(ix..ix + 1);
                cx.notify();
            }
        });
        self.markdown.insert(key, MarkdownView { state, _observe: observe });
    }

    /// While a turn runs, re-renders it every second so "Working for ..." counts up.
    fn ensure_ticker(&mut self, cx: &mut Context<Self>) {
        if self.ticker.is_some() || !self.turns.iter().any(|t| transcript::is_running_status(&t.status)) {
            return;
        }
        self.ticker = Some(cx.spawn(async move |this, cx| {
            loop {
                cx.background_executor().timer(std::time::Duration::from_secs(1)).await;
                let running = this
                    .update(cx, |this, cx| {
                        let running: Vec<usize> = (0..this.turns.len())
                            .filter(|ix| transcript::is_running_status(&this.turns[*ix].status))
                            .collect();
                        for ix in &running {
                            this.list.remeasure_items(*ix..*ix + 1);
                        }
                        if running.is_empty() {
                            this.ticker = None;
                        } else {
                            cx.notify();
                        }
                        !running.is_empty()
                    })
                    .unwrap_or(false);
                if !running {
                    break;
                }
            }
        }));
    }

    /// Opens or closes a transcript disclosure, then remeasures turn `ix`. Tail following is
    /// left as it is: the TS UI stops following only when the user scrolls up.
    pub fn set_open(&mut self, ix: usize, update: impl FnOnce(&mut TranscriptUi), cx: &mut Context<Self>) {
        update(&mut self.transcript_ui);
        self.list.remeasure_items(ix..ix + 1);
        cx.notify();
    }

    /// Unfolds the turn of `item_id`, opens its activity group and row, and scrolls the turn into view.
    pub fn reveal_item(&mut self, item_id: &str, cx: &mut Context<Self>) -> Option<usize> {
        let ix = self.turns.iter().position(|t| t.items.iter().any(|i| i.item_id == item_id))?;
        let turn = &self.turns[ix];
        let items = transcript::turn_render_items(turn);
        let group_key = transcript::group_turn_segments(&items).iter().find_map(|segment| match segment {
            transcript::Segment::Activity { items, .. } if items.iter().any(|i| i.item_id == item_id) => {
                Some(items[0].item_id.clone())
            }
            _ => None,
        });
        let turn_id = turn.turn_id.clone();
        let ui = &mut self.transcript_ui;
        ui.expanded_turns.insert(turn_id);
        if let Some(key) = group_key {
            ui.groups.insert(key, true);
        }
        ui.tools.insert(item_id.to_string(), true);
        self.list.remeasure_items(ix..ix + 1);
        self.reveal_row(ix);
        cx.notify();
        Some(ix)
    }

    /// Scrolls turn `ix` into view; its bounds are known after the next frame.
    pub fn reveal_row(&self, ix: usize) {
        // Following the tail would scroll straight back to the end.
        self.list.pause_following_tail();
        self.list.scroll_to_reveal_item(ix);
    }

    pub fn row_bounds(&self, ix: usize) -> Option<Bounds<Pixels>> {
        self.list.bounds_for_item(ix)
    }

    /// Every item of the transcript, in order.
    pub fn items(&self) -> impl Iterator<Item = &Item> {
        self.turns.iter().flat_map(|t| &t.items)
    }

    /// The latest turn's status and its token usage (the turn report, else the last usage snapshot).
    pub fn turn_status(&self) -> Option<(String, Option<TokenUsage>)> {
        let turn = self.turns.last()?;
        let usage = turn.turn_usage().copied().or_else(|| self.last_usage.as_ref().map(|u| u.last));
        Some((turn.status.clone(), usage))
    }

    pub fn watching(&self) -> bool {
        self.watch.is_some()
    }

    /// Where "Switch to classic UI" was last painted.
    pub fn classic_button_bounds(&self) -> Option<Bounds<Pixels>> {
        self.classic_bounds.get()
    }

    pub fn latest_turn_id(&self) -> Option<&str> {
        self.turns.last().map(|t| t.turn_id.as_str())
    }

    pub fn composer_text(&self, cx: &App) -> String {
        self.composer.read(cx).value().to_string()
    }

    pub fn focus_composer(&self, window: &mut Window, cx: &mut Context<Self>) {
        self.composer.update(cx, |state, cx| state.focus(window, cx));
    }

    /// Bytes of assistant text the model holds, and bytes the Markdown views have committed.
    pub fn assistant_text_bytes(&self, cx: &App) -> (usize, usize) {
        let mut model = 0;
        let mut committed = 0;
        for item in self.items() {
            if let (Some(text), Some(view)) = (item.agent_text(), self.markdown.get(&item.item_id)) {
                model += text.len();
                committed += view.state.read(cx).rendered_text().source().len();
            }
        }
        (model, committed)
    }

    // ---- host behavior ----

    pub fn start(&mut self, cx: &mut Context<Self>) {
        self.start_memory(cx);
        self.load_sidebar(cx);
        let caps = self.host.capabilities();
        if caps.desktop_auth {
            self.load_auth(cx);
        }
        if caps.desktop_workspace {
            self.load_desktop_project(cx);
        }
        // `useDesktopPlatformState` loads main's account lists and driver at start: the harness
        // icons and the Continue-on-account banner read them.
        self.load_agent_accounts(cx);
        self.load_platform(cx);
        if caps.desktop_onboarding {
            self.load_appearance(cx);
        } else {
            self.check_onboarding(cx);
        }
        // The Help menu's "Check for Updates" and the update notice read the update status from the start.
        self.load_updates(cx);
        self.load_full_disk_tip(cx);
        if caps.appearance {
            let host = self.host.clone();
            let task = cx.spawn(async move |_, cx| {
                if let Ok(Some(name)) = host.appearance().await {
                    if let Some(id) = theme::ThemeId::parse(&name) {
                        let _ = cx.update(|cx| theme::apply(id, cx));
                    }
                }
            });
            self._tasks.push(task);
        }
        if let (true, Some(changes)) = (caps.sidebar_events, self.host.sidebar_changes()) {
            // One reload per burst of change notifications.
            let task = cx.spawn(async move |this, cx| {
                while changes.recv().await.is_ok() {
                    while changes.try_recv().is_ok() {}
                    let Ok(load) = this.update(cx, |this, _| this.sidebar_load_future()) else { break };
                    let result = load.await;
                    if this.update(cx, |this, cx| this.apply_sidebar(result, None, cx)).is_err() {
                        break;
                    }
                }
            });
            self._tasks.push(task);
        }
        // A chat running outside the open one changes without a sidebar notification:
        // re-read while one is live (only live threads are re-read).
        let task = cx.spawn(async move |this, cx| {
            loop {
                cx.background_executor().timer(std::time::Duration::from_millis(2500)).await;
                let Ok(load) = this.update(cx, |this, _| {
                    let selected = this.selected.clone();
                    let live = this.sidebar.chats.iter().any(|c| {
                        Some(&c.thread_id) != selected.as_ref() && sidebar::is_thread_active_or_blocked(c, this.sidebar.worker_by_thread.get(&c.thread_id))
                    });
                    live.then(|| this.sidebar_load_future())
                }) else {
                    break;
                };
                if let Some(load) = load {
                    let result = load.await;
                    if this.update(cx, |this, cx| this.apply_sidebar(result, None, cx)).is_err() {
                        break;
                    }
                }
            }
        });
        self._tasks.push(task);
    }

    /// Reads Desktop's onboarding state; never re-runs onboarding and never marks it incomplete.
    pub fn check_onboarding(&mut self, cx: &mut Context<Self>) {
        let host = self.host.clone();
        let task = cx.spawn(async move |this, cx| {
            if let Ok(Some(false)) = host.onboarding_completed().await {
                let _ = this.update(cx, |this, cx| {
                    this.onboarding_pending = true;
                    cx.notify();
                });
            }
        });
        self._tasks.push(task);
    }

    /// A sidebar load, with the edit count when it started.
    fn sidebar_load_future(&self) -> noop_client::host::LocalFuture<(anyhow::Result<noop_client::host::SidebarData>, u64)> {
        let edits = self.sidebar_edits;
        let load = self.host.load_sidebar();
        Box::pin(async move { (load.await, edits) })
    }

    fn apply_sidebar(
        &mut self,
        (result, edits): (anyhow::Result<noop_client::host::SidebarData>, u64),
        started: Option<Instant>,
        cx: &mut Context<Self>,
    ) {
        match result {
            Ok(mut data) => {
                if edits != self.sidebar_edits {
                    let state = self.sidebar.state.clone();
                    data.sections = state.sections;
                    data.pinned_bot_ids = state.pinned_bot_ids;
                    data.hidden_bot_ids = state.hidden_bot_ids;
                    data.expanded_bot_ids = state.expanded_bot_ids;
                    data.archived_thread_ids = state.archived_thread_ids;
                    data.last_viewed_at = state.last_viewed_at;
                    data.thread_titles = state.thread_titles;
                    data.group_titles = state.group_titles;
                }
                let chats = data.chats.len();
                self.bots_ui.load_error = None;
                self.shell.phase = shell_view::Phase::Ready;
                self.sidebar.reload(data, noop_client::host::now_ms());
                self.right_ui.tree_dirty = true;
                self.sync_member_requests(cx);
                self.sync_live_activity(cx);
                if let Some(started) = started {
                    let ms = started.elapsed().as_secs_f64() * 1000.0;
                    self.sidebar_load_ms = Some(ms);
                    log::info!("noop_native: {chats} chats in {ms:.0} ms");
                    // The first load opens a chat as `useUnifiedAgentChat` does at start.
                    if self.selected.is_none() {
                        if let Some(thread_id) = self.initial_thread() {
                            self.select_thread(thread_id, cx);
                        }
                    }
                }
                cx.notify();
            }
            // Until the first load lands, a failure is the workspace's (`WorkspaceFailure`).
            Err(error) if self.shell.phase != shell_view::Phase::Ready => {
                self.shell.phase = shell_view::Phase::Failed(format!("{error:#}"));
                cx.notify();
            }
            Err(error) => {
                self.bots_ui.load_error = Some(format!("{error:#}"));
                self.fail(format!("Error: {error:#}"), cx)
            }
        }
    }

    fn fail(&mut self, message: String, cx: &mut Context<Self>) {
        self.status = message.into();
        cx.notify();
    }

    /// The host (headless scripts call it directly).
    pub fn host(&self) -> Rc<dyn Host> {
        self.host.clone()
    }

    pub fn load_sidebar(&mut self, cx: &mut Context<Self>) {
        let load = self.sidebar_load_future();
        let task = cx.spawn(async move |this, cx| {
            let started = Instant::now();
            let result = load.await;
            let _ = this.update(cx, |this, cx| this.apply_sidebar(result, Some(started), cx));
        });
        self._tasks.push(task);
    }

    /// Applies one update of the selected thread's watch. Returns whether the watch goes on.
    fn apply_update(&mut self, update: WatchUpdate, cx: &mut Context<Self>) -> bool {
        match update {
            WatchUpdate::Batch(EventBatch { events, .. }) => {
                self.watch_stats.batches += 1;
                for event in events {
                    self.watch_stats.events += 1;
                    *self.watch_stats.event_types.entry(event_kind(&event.event).into()).or_default() += 1;
                    let start = Instant::now();
                    self.apply_event(event, cx);
                    self.watch_stats.apply_ns.push(start.elapsed().as_nanos() as u64);
                }
                self.after_change(cx);
                true
            }
            WatchUpdate::Ended(reason) => {
                self.watch = None;
                self.on_watch_ended(&reason, cx);
                self.watch_stats.ended = Some(reason);
                cx.notify();
                false
            }
        }
    }


    /// The chat opened at start (`useUnifiedAgentChat`): the classic UI's selection
    /// (`launch_thread`), else the one stored under `noop.desktop.selected-thread.v1`, while it
    /// still exists; else the most recent one.
    fn initial_thread(&self) -> Option<String> {
        use notice_model::KeyValueStorage as _;
        let open = |id: &str| !self.sidebar.state.archived_thread_ids.contains_key(id);
        let exists = |id: &String| self.sidebar.chats.iter().any(|c| &c.thread_id == id);
        let stored = self.chat.prefs.get_item(chat::SELECTED_THREAD_KEY);
        self.launch_thread
            .clone()
            .filter(exists)
            .or_else(|| stored.filter(exists))
            .or_else(|| {
                self.sidebar.chats.iter().filter(|c| open(&c.thread_id)).max_by(|a, b| a.activity_at.cmp(&b.activity_at)).map(|c| c.thread_id.clone())
            })
    }

    /// Opens a thread: side events and cursor (`events/read` metadataOnly), `thread/read`,
    /// then a watch from that cursor. Events between the cursor and the read are
    /// replayed; item and turn upserts make that harmless.
    pub fn select_thread(&mut self, thread_id: String, cx: &mut Context<Self>) {
        if self.selected.as_deref() == Some(thread_id.as_str()) {
            return;
        }
        self.watch = None;
        self._watch_task = None;
        self.chat.queue.clear();
        self.chat.editing_queued = None;
        if let Some(bot) = self.sidebar.row_bot_of_thread(&thread_id).or_else(|| self.sidebar.bot_of_thread(&thread_id).map(|b| b.bot_id.as_str())) {
            self.selected_bot = Some(bot.to_string());
        }
        self.selected = Some(thread_id.clone());
        {
            use notice_model::KeyValueStorage as _;
            self.chat.prefs.set_item(chat::SELECTED_THREAD_KEY, &thread_id);
        }
        self.sync_member_requests(cx);
        self.status = "".into();
        cx.notify();
        let host = self.host.clone();
        let started = Instant::now();
        let task = cx.spawn(async move |this, cx| {
            let result: anyhow::Result<()> = async {
                let (cursor, side_events) = host.read_side_events(&thread_id).await?;
                let thread = host.read_thread(&thread_id).await?;
                let still_selected = this.update(cx, |this, cx| {
                    if this.selected.as_deref() != Some(thread_id.as_str()) {
                        return false;
                    }
                    this.load_thread(thread, cx);
                    for event in side_events {
                        this.apply_event(event, cx);
                    }
                    true
                })?;
                if !still_selected {
                    return Ok(());
                }
                let watch = host.watch_thread(&thread_id, Some(&cursor)).await?;
                this.update(cx, |this, cx| {
                    if this.selected.as_deref() != Some(thread_id.as_str()) {
                        return; // dropping `watch` stops it
                    }
                    this.thread_open_ms = Some(started.elapsed().as_secs_f64() * 1000.0);
                    this.attach_watch(watch, cx);
                    this.after_change(cx);
                })?;
                Ok(())
            }
            .await;
            if let Err(error) = result {
                let _ = this.update(cx, |this, cx| this.fail(format!("Error: {error:#}"), cx));
            }
        });
        self._tasks.push(task);
    }

    /// Starts a chat on the selected bot (`thread/start` with `botId` and the bot's model) and opens it.
    pub fn new_chat(&mut self, cx: &mut Context<Self>) {
        let Some(bot_id) = self.selected_bot.clone() else { return };
        let host = self.host.clone();
        let model_ref = self.sidebar.bot(&bot_id).and_then(|b| b.model_ref.clone());
        self.status = "".into();
        self.shell.creating = true;
        cx.notify();
        let task = cx.spawn(async move |this, cx| {
            let result = host.start_bot_thread(&bot_id, model_ref.as_deref()).await;
            let _ = this.update(cx, |this, cx| {
                this.shell.creating = false;
                cx.notify();
            });
            match result {
                Ok(thread_id) => {
                    let _ = this.update(cx, |this, cx| {
                        this.selected_bot = Some(bot_id);
                        this.load_sidebar(cx);
                        this.open_thread(thread_id, cx);
                    });
                }
                Err(error) => {
                    let _ = this.update(cx, |this, cx| this.fail(format!("New chat failed: {error:#}"), cx));
                }
            }
        });
        self._tasks.push(task);
    }

    /// Makes `watch` the selected thread's stream and applies its updates.
    fn attach_watch(&mut self, watch: ThreadWatch, cx: &mut Context<Self>) {
        let updates = watch.updates.clone();
        self.watch = Some(watch);
        self.watch_stats.ended = None;
        self.chat.stream_disconnected = false;
        self._watch_task = Some(cx.spawn(async move |this, cx| {
            while let Ok(update) = updates.recv().await {
                if !this.update(cx, |this, cx| this.apply_update(update, cx)).unwrap_or(false) {
                    break;
                }
            }
        }));
        cx.notify();
    }

    pub fn switch_to_classic(&mut self, _: &mut Context<Self>) {
        self.host.switch_to_classic();
    }

    // ---- rendering ----

    /// Transcript row heights for the scrollbar where the list has not measured a row (GPUI
    /// counts those as 0): the turn's user and assistant text wrapped at the column width, plus
    /// its padding and footer. Byte counts only, so it stays cheap on every frame.
    fn transcript_row_estimates(&self) -> Rc<Vec<Pixels>> {
        let column = (self.list.viewport_bounds().size.width - theme::zpx(48.)).min(theme::zpx(720.)).max(theme::zpx(200.));
        let chars_per_line = (f32::from(column) / f32::from(theme::zpx(7.5))).max(20.);
        let lines = |bytes: usize| (bytes as f32 / chars_per_line).ceil().max(1.);
        let estimates = self.turns.iter().map(|turn| {
            if transcript::is_empty_stopped_turn(turn) {
                return px(0.);
            }
            let text: f32 = turn
                .items
                .iter()
                .map(|item| match &item.body {
                    ItemBody::UserMessage(message) => {
                        let bytes = message.content.iter().map(|part| match part {
                            noop_client::protocol::InputPart::Text { text } => text.len(),
                            _ => 0,
                        });
                        40. + lines(bytes.sum()) * 21.
                    }
                    ItemBody::AgentMessage(message) => 16. + lines(message.text.len()) * 24.,
                    _ => 0.,
                })
                .sum();
            theme::zpx(80. + text)
        });
        Rc::new(estimates.collect())
    }

    /// The web stats' `statusLine` (`js_host.rs`).
    #[cfg_attr(not(target_family = "wasm"), allow(dead_code))]
    pub(crate) fn status_line(&self) -> String {
        let mut parts = Vec::new();
        if let Some((status, usage)) = self.turn_status() {
            parts.push(format!("turn {}", if status.is_empty() { "?" } else { &status }));
            if let Some(u) = usage {
                parts.push(format!(
                    "tokens input {} / cached {} / output {}",
                    u.input_tokens, u.cached_input_tokens, u.output_tokens
                ));
            }
        }
        if !self.status.is_empty() {
            parts.push(self.status.to_string());
        }
        parts.join("  ·  ")
    }
}

impl Render for NoopApp {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        #[cfg(target_family = "wasm")]
        js_host::publish_stats(self, cx);
        if self.onboarding.is_some() {
            let onboarding = self.render_onboarding(window, cx);
            // `DesktopOnboarding`'s 32px window drag strip (macOS has no title bar).
            let drag = cfg!(target_os = "macos").then(|| {
                div().id("onboarding-drag").absolute().top_0().left_0().right_0().h(theme::zpx(32.)).on_mouse_down(gpui::MouseButton::Left, sidebar_view::titlebar_mouse_down)
            });
            return div()
                .size_full()
                .relative()
                .text_size(theme::zpx(theme::BASE_TEXT))
                .line_height(gpui::relative(theme::BASE_LEADING))
                .child(onboarding)
                .children(drag)
                .into_any_element();
        }
        if self.onboarding_pending {
            return self.render_onboarding_handoff(cx);
        }
        if self.shell.phase == shell_view::Phase::Ready {
            if let Some(team_id) = self.launch_group.take() {
                if self.caps().group_chat && self.sidebar.teams.iter().any(|t| t.team_id == team_id) {
                    self.open_group(team_id, window, cx);
                }
            }
        }
        let t = theme::active(cx);
        let (bg, fg, muted) = (theme::hex(t.bg_canvas), theme::hex(t.text), theme::hex(t.muted));
        let sidebar = self.render_sidebar(window, cx);
        let main = if self.sidebar_ui.page == sidebar_view::Page::Archived {
            self.render_archived_page(window, cx)
        } else if self.sidebar_ui.page == sidebar_view::Page::Group {
            self.render_group_page(window, cx)
        } else if self.sidebar_ui.page == sidebar_view::Page::Bots {
            self.render_bots_page(window, cx)
        } else if self.sidebar_ui.page == sidebar_view::Page::Schedules {
            self.render_schedules_page(window, cx)
        } else if matches!(self.sidebar_ui.page, sidebar_view::Page::Settings | sidebar_view::Page::Account) {
            self.render_settings_page(window, cx)
        } else if let Some(phase) = self.render_workspace_phase(cx) {
            phase
        } else {
            let header = self.render_header(cx);
            let body = if self.selected.is_none() || self.turns.is_empty() {
                self.render_empty_state(cx)
            } else {
                // GPUI holds a mutable borrow of ListState while it renders rows.
                let width = self.list.viewport_bounds().size.width;
                self.transcript_ui.narrow = width > gpui::px(0.) && width < theme::zpx(512.);
                let rail = self.render_turn_rail(window, cx);
                div()
                    .relative()
                    .flex_1()
                    .min_h_0()
                    .flex()
                    .flex_col()
                    .child(
                        // `w-[100cqw]`: the rows keep the pane's width under the scrollbar.
                        scrollbar::estimated_list_scrollbar(
                            "transcript-rows",
                            list(self.list.clone(), cx.processor(|this, ix, window, cx| this.render_transcript_row(ix, window, cx)))
                                .flex_1()
                                .min_h_0(),
                            &self.list,
                            self.transcript_row_estimates(),
                        )
                        .overlay(),
                    )
                    .children(rail)
                    .into_any_element()
            };
            let banners = self.render_banners(cx);
            let continue_on_account = self.render_continue_on_account(window, cx);
            // `hideComposer={!workspace.selectedThread}`.
            let composer = self.selected.is_some().then(|| self.render_composer(window, cx));
            div()
                .flex_1()
                .min_w_0()
                .h_full()
                .flex()
                .flex_col()
                .child(header)
                .child(banners)
                .child(body)
                .children(continue_on_account)
                .children((!self.status.is_empty()).then(|| div().px_4().py_1().t_xs().text_color(muted).child(self.status.clone())))
                .children(composer)
                .into_any_element()
        };
        let toasts = self.render_toasts(cx);
        let confirm = self.render_confirm(window, cx);
        let handoff = self.render_handoff(window, cx);
        let review = self.render_review(cx);
        let bot_editor = self.render_bot_editor(window, cx);
        let usage = self.render_usage_dialog(cx);
        let agent_key = self.render_agent_key_dialog(window, cx);
        let add_connector = self.render_add_connector(window, cx);
        self.ensure_vault_card_forms(window, cx);
        let vault = self.render_vault_dialog(window, cx);
        let right = self.render_right_sidebar(window, cx);
        let tour = self.render_tour(window, cx);
        let link_prompt = self.render_link_prompt(window, cx);
        let drag_capture = self.drag_capture(cx);
        let left_handle = self.render_left_resize_handle(window, cx);
        let bottom_notices = self.render_notices(window, cx);
        div()
            .size_full()
            .relative()
            .flex()
            .flex_row()
            .bg(bg)
            .text_color(fg)
            // `body`: 13px, preflight line-height 1.5.
            .text_size(theme::zpx(theme::BASE_TEXT))
            .line_height(gpui::relative(theme::BASE_LEADING))
            .track_focus(&self.focus)
            .when(self.tour_shown(), |d| {
                d.key_context(product_tour::KEY_CONTEXT)
                    .on_action(cx.listener(|this, _: &product_tour::TourTab, window, cx| this.tour_tab(false, window, cx)))
                    .on_action(cx.listener(|this, _: &product_tour::TourTabPrev, window, cx| this.tour_tab(true, window, cx)))
            })
            // `BotSidebar`: Cmd/Ctrl+K focuses the sidebar search, Cmd/Ctrl+, opens Settings.
            // `ProductTour`: Esc closes the tour, in the capture phase (before a focused field).
            .capture_key_down(cx.listener(|this, event: &gpui::KeyDownEvent, _, cx| {
                if event.keystroke.key == "escape" && this.tour_shown() {
                    cx.stop_propagation();
                    this.close_tour(cx);
                }
            }))
            .on_key_down(cx.listener(|this, event: &gpui::KeyDownEvent, window, cx| {
                let k = &event.keystroke;
                let m = &k.modifiers;
                if k.key == "escape" && this.close_dialog(window, cx) {
                    cx.stop_propagation();
                    return;
                }
                // Meta on macOS, Ctrl elsewhere (the browser build cannot tell: either).
                let modifier = if cfg!(target_os = "macos") {
                    m.platform
                } else if cfg!(target_family = "wasm") {
                    m.platform || m.control
                } else {
                    m.control
                };
                if !modifier || m.shift || m.alt {
                    return;
                }
                if k.key == "k" {
                    cx.stop_propagation();
                    this.focus_search(window, cx);
                } else if k.key == "," {
                    cx.stop_propagation();
                    this.run_action(sidebar_view::Action::ShowPage(sidebar_view::Page::Settings), window, cx);
                }
            }))
            .child(sidebar)
            .child(main)
            .child(left_handle)
            .children(right)
            .children(drag_capture)
            .children(bottom_notices)
            .children(toasts)
            .children(usage)
            .children(handoff)
            .children(review)
            .children(bot_editor)
            .children(agent_key)
            .children(add_connector)
            .children(vault)
            .children(confirm)
            .children(link_prompt)
            .children(tour)
            .into_any_element()
    }
}
