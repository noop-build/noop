//! The bot sidebar (`BotSidebar.tsx`), the archived chats page (`ArchivedChatsPage.tsx`),
//! and the sidebar actions (`DesktopApp.tsx` archive / delete). Every layout change goes
//! through [`NoopApp::update_sidebar`]: applied locally first, then sent as
//! `sidebar/update {patch}` when the host has `sidebar_update`.

use crate::theme::zpx;
use std::rc::Rc;

use gpui::{
    AnyElement, AppContext as _, Context, Entity, Hsla, InteractiveElement as _, IntoElement, ParentElement as _,
    SharedString, StatefulInteractiveElement as _, Styled as _, Subscription, WeakEntity, Window, div,
    prelude::FluentBuilder as _, };
use gpui_component::{
    Disableable as _, Sizable as _,
    button::{Button, ButtonVariants as _},
    input::{Escape, Input, InputEvent, InputState},
    menu::{ContextMenuExt as _, DropdownMenu as _, PopupMenu, PopupMenuItem},
};
use noop_client::{
    host::{iso_from_ms, now_ms, parse_iso_ms, unique_id},
    protocol::{SidebarSection, SidebarState},
};
use serde_json::{Value, json};

use crate::{
    NoopApp,
    assets::{harness_mark, icon},
    sidebar::{self, BotEntry, BotTarget, Busy, SidebarChat, TeamGroup},
    theme::{self, Tokens, hex, hexa},
};

/// `new Date(0).toISOString()`: "Mark as Unread" sets a chat's last view to it.
pub const EPOCH: &str = "1970-01-01T00:00:00.000Z";
/// `InlineName` `maxLength`.
const NAME_MAX: usize = 120;
/// `NOOP_DOCS_URL` / `NOOP_GITHUB_URL` (BotSidebar.tsx).
pub const NOOP_DOCS_URL: &str = "https://github.com/noop-build/Noop#readme";
pub const NOOP_GITHUB_URL: &str = "https://github.com/noop-build/Noop";

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum RenameTarget {
    Section(String),
    Chat(String),
    Group(String),
}

pub struct Rename {
    pub target: RenameTarget,
    pub input: Entity<InputState>,
    _subscription: Subscription,
}

/// What a confirmed dialog does.
#[derive(Clone, Debug)]
pub enum Confirmed {
    DeleteChats(Vec<String>),
    DeleteBot(String),
    /// Archives `thread_id` (interrupting its open turn), then goes on with `rest`;
    /// `done` were archived without asking.
    Archive { thread_id: String, rest: Vec<String>, done: Vec<String> },
    /// `orchestration/stop-party` on a group member.
    StopParty { team_id: String, name: String },
    /// `orchestration/drop-pending-message` for the chat's party.
    DropPending { message_id: String, party: String },
    /// The Bots page's delete: `bot/delete` only; chats keep their history.
    DeleteBotOnly(String),
    /// The memory panel's "Remove this memory?": `memory/edit` remove of this entry.
    RemoveMemory(String),
    /// "Delete schedule at …?": `schedule/remove { id }`.
    DeleteSchedule(String),
    /// "Start a review of the current changes?": `review/start` in the open chat.
    ReviewInline,
    /// Connectors: "Move to Noop" of an agent's row (its key), "Move all", and Remove (server id).
    McpMove(String),
    McpMoveAll,
    McpRemove(String),
}

/// `confirmDialog`.
#[derive(Clone, Debug)]
pub struct Confirm {
    pub title: String,
    pub body: String,
    pub button: &'static str,
    pub danger: bool,
    pub action: Confirmed,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Page {
    #[default]
    Chat,
    Archived,
    /// The group chat of `NoopApp::group`.
    Group,
    /// The Bots page (`bots_view.rs`).
    Bots,
    /// The Schedules page (`schedules_view.rs`).
    Schedules,
    /// Settings (`settings_view.rs`).
    Settings,
    /// The Noop account (`account_view.rs`).
    Account,
}

pub struct SidebarUi {
    pub search: Entity<InputState>,
    pub archived_search: Entity<InputState>,
    pub rename: Option<Rename>,
    pub confirm: Option<Confirm>,
    /// `actionError`.
    pub error: Option<String>,
    pub page: Page,
    /// The virtualized bot list (only rows in view are laid out): its scroll position for
    /// "More unreads" and "Reveal active chat".
    pub list_state: gpui::ListState,
    /// The list's rows as of the last render, and the query they were built for.
    pub rows: Rc<Vec<SidebarRow>>,
    rows_query: String,
    /// "Reveal active chat" scrolls to the active row on the next render.
    pub reveal_pending: bool,
    /// "More unreads": the unread row to jump to and whether it is below the view.
    pub unread_hint: Rc<std::cell::Cell<Option<(usize, bool)>>>,
    /// What the sidebar drag carries (`dragKind`), and the drop line (`dropHint`): a bot id,
    /// `section:<id>` or `pinned`, and whether it is after that row.
    pub dragging: Option<DragKind>,
    pub drop_hint: Option<(String, bool)>,
    /// The Help menu's "Keyboard Shortcuts" panel (`shortcutsNoticeOpen`).
    pub shortcuts_open: bool,
    _subscriptions: Vec<Subscription>,
}

impl SidebarUi {
    pub fn new(window: &mut Window, cx: &mut Context<NoopApp>) -> Self {
        let search = cx.new(|cx| InputState::new(window, cx).placeholder("Search"));
        let archived_search = cx.new(|cx| InputState::new(window, cx).placeholder("Search archived chats"));
        // Grouping runs in memory: no host call per keystroke.
        let on_search = cx.subscribe(&search, |this: &mut NoopApp, state, event: &InputEvent, cx| {
            if matches!(event, InputEvent::Change) {
                this.sidebar.query = state.read(cx).value().to_string();
                this.sidebar.regroup();
                cx.notify();
            }
        });
        let on_archived = cx.subscribe(&archived_search, |_: &mut NoopApp, _, event: &InputEvent, cx| {
            if matches!(event, InputEvent::Change) {
                cx.notify();
            }
        });
        Self {
            search,
            archived_search,
            rename: None,
            confirm: None,
            error: None,
            page: Page::Chat,
            list_state: gpui::ListState::new(0, gpui::ListAlignment::Top, zpx(200.)),
            rows: Rc::default(),
            rows_query: String::new(),
            reveal_pending: false,
            unread_hint: Rc::default(),
            dragging: None,
            drop_hint: None,
            shortcuts_open: false,
            _subscriptions: vec![on_search, on_archived],
        }
    }
}

/// One row of the virtualized bot list: a top-level child of the old scrolling column (a
/// section stays one row with its bots, so its drop zone and drop line are unchanged).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SidebarRow {
    Empty,
    PinnedHeader,
    Pinned(usize),
    GroupsHeader,
    Group(usize),
    Section(usize),
    UnassignedHeader,
    Unassigned(usize),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DragKind {
    Bot,
    Section,
}

/// A dragged bot row (`BOT_DRAG_TYPE`) or section header (`SECTION_DRAG_TYPE`); it renders as
/// the drag preview.
#[derive(Clone)]
pub struct Dragged {
    pub kind: DragKind,
    pub id: String,
    pub name: String,
}

impl gpui::Render for Dragged {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let t = theme::active(cx);
        div()
            .px_2()
            .py_1()
            .rounded(zpx(theme::RADIUS))
            .border_1()
            .border_color(hex(t.line))
            .bg(hex(t.bg_raised))
            .shadow_md()
            .text_xs()
            .text_color(hex(t.text))
            .child(self.name.clone())
    }
}

/// `DropLine`.
fn drop_line(after: bool, t: &Tokens) -> gpui::Div {
    let line = div().absolute().left_1().right_1().h(zpx(2.)).rounded_full().bg(hex(t.coral));
    if after { line.bottom(zpx(-1.)) } else { line.top(zpx(-1.)) }
}

/// One sidebar command, from a row click, a hover button or a menu item.
#[derive(Clone, Debug)]
pub enum Action {
    OpenThread(String),
    NewChat(String),
    ClickBot(String),
    ToggleBotExpanded(String),
    MoveBot(String, BotTarget),
    MoveBotToNewSection(String),
    MarkRead(Vec<String>),
    MarkUnread(String),
    Copy(String),
    Archive(Vec<String>),
    Unarchive(String),
    SetHidden(String, bool),
    DeleteBot(String),
    NewSection,
    Rename(RenameTarget),
    MoveSection(String, isize),
    CollapseOthers(String),
    DeleteSection(String),
    ToggleSection(String),
    Fork(String),
    DeleteChat(String),
    ShowPage(Page),
    /// A Groups row: the group chat with `group_chat`, else the leader chat.
    OpenGroup(String),
    /// "New bot" (top bar, empty list) or "New bot in section".
    NewBot(Option<String>),
    EditBot(String),
    /// The bot menu's "Memory": the bot's Memory tab.
    OpenBotMemory(String),
    /// `toggleCanvas` (the Canvas row and the toolbar's "Workspace Canvas").
    ToggleCanvas,
    /// The Help menu's "Keyboard Shortcuts".
    ToggleShortcuts,
    /// The Help menu's Docs and GitHub links.
    OpenUrl(String),
    /// What only the classic UI can do (Product Tour, Check for Updates).
    OpenClassic,
    /// "Assign to agent": the handoff dialog for the selected chat.
    AssignAgent,
    /// The Help menu's "Restart Agent Runtime" (desktop bridge).
    RestartRuntime,
    /// The Help menu's "Check for Updates" (desktop bridge).
    CheckUpdates,
    /// The Help menu's "Product Tour" (desktop bridge).
    StartTour,
}

/// A menu row, built in render and turned into a `PopupMenu` when the menu opens.
#[derive(Clone)]
pub enum Entry {
    Item { label: String, icon: &'static str, disabled: bool, danger: bool, action: Action },
    Separator,
    Sub { label: String, icon: &'static str, entries: Vec<Entry> },
}

fn item(label: impl Into<String>, icon: &'static str, action: Action) -> Entry {
    Entry::Item { label: label.into(), icon, disabled: false, danger: false, action }
}

fn build_menu(
    mut menu: PopupMenu,
    entries: &Rc<Vec<Entry>>,
    app: &WeakEntity<NoopApp>,
    window: &mut Window,
    cx: &mut Context<PopupMenu>,
) -> PopupMenu {
    for entry in entries.iter() {
        menu = match entry.clone() {
            Entry::Separator => menu.separator(),
            Entry::Item { label, icon: name, disabled, danger, action } => {
                let app = app.clone();
                // Docs and GitHub carry the trailing ExternalLink icon (a link item; the click still
                // goes through `run_action`).
                let base = if matches!(action, Action::OpenUrl(_)) { PopupMenuItem::link(label, "") } else { PopupMenuItem::new(label) };
                let mut row = base.icon(icon(name)).disabled(disabled).on_click(move |_, window, cx| {
                    let action = action.clone();
                    let _ = app.update(cx, |this, cx| this.run_action(action, window, cx));
                });
                if danger {
                    row = row.danger();
                }
                menu.item(row)
            }
            Entry::Sub { label, icon: name, entries } => {
                let (entries, app) = (Rc::new(entries), app.clone());
                menu.submenu_with_icon(Some(icon(name)), label, window, cx, move |m, window, cx| {
                    build_menu(m, &entries, &app, window, cx)
                })
            }
        };
    }
    menu
}

fn trunc(d: gpui::Div) -> gpui::Div {
    d.min_w_0().overflow_hidden().whitespace_nowrap().text_ellipsis()
}

fn plural(n: usize, word: &str) -> String {
    format!("{n} {word}{}", if n == 1 { "" } else { "s" })
}

impl NoopApp {
    pub(crate) fn caps(&self) -> noop_client::host::Capabilities {
        self.host.capabilities()
    }

    // ---- state writes ----

    /// `updateSidebar`: patches top-level keys of the layout locally, then stores the patch.
    pub fn update_sidebar(&mut self, patch: Value, cx: &mut Context<Self>) {
        self.sidebar_edits += 1;
        let mut state = serde_json::to_value(&self.sidebar.state).unwrap_or_default();
        if let (Some(target), Some(patch)) = (state.as_object_mut(), patch.as_object()) {
            for (key, value) in patch {
                target.insert(key.clone(), value.clone());
            }
        }
        self.sidebar.state = serde_json::from_value(state).unwrap_or_default();
        self.sidebar.regroup();
        cx.notify();
        if !self.caps().sidebar_update {
            return;
        }
        let host = self.host.clone();
        let task = cx.spawn(async move |this, cx| {
            let result = host.request("sidebar/update", json!({ "patch": patch })).await;
            let _ = this.update(cx, |this, cx| match result {
                Ok(mut value) => {
                    let value = if value.get("sections").is_some() { value } else { value["state"].take() };
                    if let Ok(state) = serde_json::from_value::<SidebarState>(value) {
                        this.sidebar.state = state;
                        this.sidebar.regroup();
                        cx.notify();
                    }
                }
                Err(error) => {
                    this.sidebar_ui.error = Some(format!("{error:#}"));
                    cx.notify();
                }
            });
        });
        self._tasks.push(task);
    }

    fn sections_patch(sections: &[SidebarSection]) -> Value {
        json!({ "sections": sections })
    }

    /// `startDrag`: the row starts a drag of `kind` and the sidebar remembers what is dragged.
    fn drag_source<E: gpui::StatefulInteractiveElement>(&self, el: E, kind: DragKind, id: &str, name: &str, cx: &mut Context<Self>) -> E {
        let app = cx.entity().downgrade();
        el.on_drag(Dragged { kind, id: id.to_string(), name: name.to_string() }, move |d, _, _, cx| {
            let _ = app.update(cx, |this, _| {
                this.sidebar_ui.dragging = Some(d.kind);
                this.sidebar_ui.drop_hint = None;
            });
            cx.new(|_| d.clone())
        })
    }

    fn show_drop_hint(&mut self, hint: Option<(String, bool)>, cx: &mut Context<Self>) {
        if self.sidebar_ui.drop_hint != hint {
            self.sidebar_ui.drop_hint = hint;
            cx.notify();
        }
    }

    /// `dropBotOn` / `dropSectionOn`: a bot goes to `target` (before or after the hinted row when
    /// `anchored`), a section before or after the hinted section.
    fn drop_on(&mut self, d: &Dragged, target: BotTarget, anchored: bool, cx: &mut Context<Self>) {
        let hint = self.sidebar_ui.drop_hint.take();
        self.sidebar_ui.dragging = None;
        match d.kind {
            DragKind::Bot => {
                let anchor = hint.filter(|_| anchored).map(|(id, after)| sidebar::DropAnchor { id, after });
                let target = match target {
                    BotTarget::Pinned(_) => BotTarget::Pinned(anchor),
                    BotTarget::Section(id, _) => BotTarget::Section(id, anchor),
                    BotTarget::Unassigned => BotTarget::Unassigned,
                };
                self.move_bot(&d.id, &target, cx);
            }
            DragKind::Section => {
                let Some((id, after)) = hint.and_then(|(id, after)| id.strip_prefix("section:").map(|s| (s.to_string(), after))) else { return };
                let sections = sidebar::drop_section_in_sidebar(&self.sidebar.state.sections, &d.id, &sidebar::DropAnchor { id, after });
                self.update_sidebar(json!({ "sections": sections }), cx);
            }
        }
        cx.notify();
    }

    fn move_bot(&mut self, bot_id: &str, target: &BotTarget, cx: &mut Context<Self>) {
        let (pinned, sections) = sidebar::move_bot_in_sidebar(&self.sidebar.state, bot_id, target);
        self.update_sidebar(json!({ "pinnedBotIds": pinned, "sections": sections }), cx);
    }

    /// `setViewed`.
    fn set_viewed(&mut self, ids: &[String], value: &str, cx: &mut Context<Self>) {
        if ids.is_empty() {
            return;
        }
        let mut last_viewed = self.sidebar.state.last_viewed_at.clone();
        for id in ids {
            last_viewed.insert(id.clone(), value.to_string());
        }
        self.update_sidebar(json!({ "lastViewedAt": last_viewed }), cx);
    }

    /// Opening a chat marks it read up to now (or its activity, if later); a view within
    /// the last second is left alone.
    pub fn mark_viewed(&mut self, thread_id: &str, cx: &mut Context<Self>) {
        let activity = self.sidebar.chat(thread_id).and_then(|c| parse_iso_ms(sidebar::thread_activity_at(c))).unwrap_or(0);
        let target = now_ms().max(activity);
        let viewed = self.sidebar.state.last_viewed_at.get(thread_id).and_then(|v| parse_iso_ms(v));
        if viewed.is_some_and(|v| v >= target - 1000) {
            return;
        }
        self.set_viewed(&[thread_id.to_string()], &iso_from_ms(target), cx);
    }

    fn set_expanded(&mut self, bot_id: &str, expand: bool, cx: &mut Context<Self>) {
        let current = &self.sidebar.state.expanded_bot_ids;
        if current.iter().any(|id| id == bot_id) == expand {
            return;
        }
        let next: Vec<String> = if expand {
            current.iter().cloned().chain([bot_id.to_string()]).collect()
        } else {
            current.iter().filter(|id| *id != bot_id).cloned().collect()
        };
        self.update_sidebar(json!({ "expandedBotIds": next }), cx);
    }

    /// `createSection`: "New section" at the end (with the bot, if given), renamed inline.
    fn create_section(&mut self, bot_id: Option<&str>, window: &mut Window, cx: &mut Context<Self>) {
        let id = format!("sec-{}", &unique_id("s").chars().rev().take(8).collect::<String>());
        let mut state = self.sidebar.state.clone();
        state.sections.push(SidebarSection { id: id.clone(), name: "New section".into(), collapsed: false, bot_ids: vec![] });
        let patch = match bot_id {
            Some(bot) => {
                let (pinned, sections) = sidebar::move_bot_in_sidebar(&state, bot, &BotTarget::Section(id.clone(), None));
                json!({ "pinnedBotIds": pinned, "sections": sections })
            }
            None => Self::sections_patch(&state.sections),
        };
        self.update_sidebar(patch, cx);
        self.start_rename(RenameTarget::Section(id), window, cx);
    }

    fn patch_section(&mut self, id: &str, f: impl Fn(&mut SidebarSection), cx: &mut Context<Self>) {
        let mut sections = self.sidebar.state.sections.clone();
        sections.iter_mut().filter(|s| s.id == id).for_each(f);
        self.update_sidebar(Self::sections_patch(&sections), cx);
    }

    // ---- inline rename (`InlineName`) ----

    fn rename_value(&self, target: &RenameTarget) -> String {
        match target {
            RenameTarget::Section(id) => {
                self.sidebar.state.sections.iter().find(|s| &s.id == id).map(|s| s.name.clone()).unwrap_or_default()
            }
            RenameTarget::Chat(id) => self.sidebar.chat(id).map(|c| self.sidebar.title_of(c)).unwrap_or_default(),
            RenameTarget::Group(id) => {
                self.sidebar.team_groups.iter().find(|g| &g.team.team_id == id).map(|g| g.title.clone()).unwrap_or_default()
            }
        }
    }

    pub fn start_rename(&mut self, target: RenameTarget, window: &mut Window, cx: &mut Context<Self>) {
        // A chat's inline name lives in its row, which shows only under an open bot: open it,
        // as the TS sidebar only offers Rename from a row of an expanded bot.
        if let RenameTarget::Chat(id) = &target {
            let bot = self
                .sidebar
                .entries()
                .find(|e| e.chats.len() > 1 && e.chats.iter().any(|c| &c.thread.thread_id == id))
                .map(|e| e.bot.bot_id.clone());
            if let Some(bot) = bot {
                self.set_expanded(&bot, true, cx);
            }
        }
        let value = self.rename_value(&target);
        let input = cx.new(|cx| {
            let mut state = InputState::new(window, cx);
            state.set_value(value, window, cx);
            state
        });
        // Enter or blur commits; Escape cancels (`on_rename_escape`).
        let subscription = cx.subscribe(&input, |this: &mut Self, _, event: &InputEvent, cx| {
            if matches!(event, InputEvent::PressEnter { .. } | InputEvent::Blur) {
                this.commit_rename(cx);
            }
        });
        input.update(cx, |state, cx| state.focus(window, cx));
        self.sidebar_ui.rename = Some(Rename { target, input, _subscription: subscription });
        cx.notify();
    }

    fn commit_rename(&mut self, cx: &mut Context<Self>) {
        let Some(rename) = self.sidebar_ui.rename.take() else { return };
        let name: String = rename.input.read(cx).value().trim().chars().take(NAME_MAX).collect();
        match rename.target {
            RenameTarget::Section(id) => {
                if !name.is_empty() {
                    self.patch_section(&id, |s| s.name = name.clone(), cx);
                }
            }
            RenameTarget::Chat(id) => {
                let mut titles = self.sidebar.state.thread_titles.clone();
                if name.is_empty() {
                    titles.remove(&id);
                } else {
                    titles.insert(id, name);
                }
                self.update_sidebar(json!({ "threadTitles": titles }), cx);
            }
            RenameTarget::Group(id) => {
                let current = self.rename_value(&RenameTarget::Group(id.clone()));
                if name == current {
                    cx.notify();
                    return;
                }
                let mut titles = self.sidebar.state.group_titles.clone();
                if name.is_empty() {
                    titles.remove(&id);
                } else {
                    titles.insert(id, name);
                }
                self.update_sidebar(json!({ "groupTitles": titles }), cx);
            }
        }
        cx.notify();
    }

    // ---- actions ----

    pub fn run_action(&mut self, action: Action, window: &mut Window, cx: &mut Context<Self>) {
        self.sidebar_ui.error = None;
        match action {
            Action::OpenThread(id) => self.open_thread(id, cx),
            Action::NewChat(bot) => {
                self.selected_bot = Some(bot);
                self.new_chat(cx);
            }
            Action::ClickBot(bot) => self.click_bot(bot, cx),
            Action::ToggleBotExpanded(bot) => {
                let open = self.sidebar.is_expanded(&bot);
                self.set_expanded(&bot, !open, cx);
            }
            Action::MoveBot(bot, target) => self.move_bot(&bot, &target, cx),
            Action::MoveBotToNewSection(bot) => self.create_section(Some(&bot), window, cx),
            Action::MarkRead(ids) => self.set_viewed(&ids, &iso_from_ms(now_ms()), cx),
            Action::MarkUnread(id) => self.set_viewed(&[id], EPOCH, cx),
            Action::Copy(text) => self.copy_text(text, cx),
            Action::Archive(ids) => self.archive_chats(ids, Vec::new(), cx),
            Action::Unarchive(id) => {
                let mut archived = self.sidebar.state.archived_thread_ids.clone();
                archived.remove(&id);
                self.update_sidebar(json!({ "archivedThreadIds": archived }), cx);
            }
            Action::SetHidden(bot, hidden) => {
                let current = &self.sidebar.state.hidden_bot_ids;
                let next: Vec<String> = if hidden {
                    current.iter().cloned().chain([bot]).collect()
                } else {
                    current.iter().filter(|id| **id != bot).cloned().collect()
                };
                self.update_sidebar(json!({ "hiddenBotIds": next }), cx);
            }
            Action::DeleteBot(bot) => self.confirm_delete_bot(bot, cx),
            Action::NewSection => self.create_section(None, window, cx),
            Action::Rename(target) => self.start_rename(target, window, cx),
            Action::MoveSection(id, to) => {
                let sections = sidebar::move_section_in_sidebar(&self.sidebar.state.sections, &id, to);
                self.update_sidebar(Self::sections_patch(&sections), cx);
            }
            Action::CollapseOthers(id) => {
                let mut sections = self.sidebar.state.sections.clone();
                sections.iter_mut().for_each(|s| s.collapsed = s.id != id);
                self.update_sidebar(Self::sections_patch(&sections), cx);
            }
            Action::DeleteSection(id) => {
                let sections: Vec<SidebarSection> =
                    self.sidebar.state.sections.iter().filter(|s| s.id != id).cloned().collect();
                self.update_sidebar(Self::sections_patch(&sections), cx);
            }
            Action::ToggleSection(id) => self.patch_section(&id, |s| s.collapsed = !s.collapsed, cx),
            Action::Fork(id) => self.fork_thread(id, None, cx),
            Action::DeleteChat(id) => {
                let title = self.sidebar.chat(&id).map(|c| self.sidebar.title_of(c)).unwrap_or_default();
                self.sidebar_ui.confirm = Some(Confirm {
                    title: format!("Delete \"{title}\"?"),
                    body: "The chat is closed and deleted. This cannot be undone.".into(),
                    button: "Delete chat",
                    danger: true,
                    action: Confirmed::DeleteChats(vec![id]),
                });
                cx.notify();
            }
            Action::ShowPage(Page::Schedules) => self.open_schedules(cx),
            Action::ShowPage(Page::Settings) => self.open_settings(cx),
            Action::ShowPage(page) => {
                self.sidebar_ui.page = page;
                self.sync_live_activity(cx);
                cx.notify();
            }
            Action::NewBot(section) => self.open_bot_editor(None, crate::bots_view::CreatedFrom::Sidebar(section), window, cx),
            Action::OpenBotMemory(bot) => self.open_memory(crate::memory_model::MemoryTarget::Bot(bot), cx),
            Action::EditBot(bot) => {
                if let Some(bot) = self.sidebar.bot(&bot).cloned() {
                    self.open_bot_editor(Some(bot), crate::bots_view::CreatedFrom::Sidebar(None), window, cx);
                }
            }
            Action::ToggleCanvas => self.toggle_canvas(window, cx),
            Action::ToggleShortcuts => {
                self.sidebar_ui.shortcuts_open = !self.sidebar_ui.shortcuts_open;
                cx.notify();
            }
            Action::OpenUrl(url) => crate::net::open_url(&url, cx),
            Action::OpenClassic => self.switch_to_classic(cx),
            Action::AssignAgent => self.open_handoff(None, window, cx),
            Action::RestartRuntime => self.restart_agent_runtime(cx),
            Action::CheckUpdates => self.check_for_updates(cx),
            Action::StartTour => self.open_tour(cx),
            Action::OpenGroup(team_id) => {
                if self.caps().group_chat {
                    self.open_group(team_id, window, cx);
                } else if let Some(team) = self.sidebar.teams.iter().find(|t| t.team_id == team_id) {
                    let leader = team.leader_thread_id.clone();
                    self.open_thread(leader, cx);
                }
            }
        }
    }

    /// Selects a chat from the sidebar: marks it read and opens it.
    pub fn open_thread(&mut self, thread_id: String, cx: &mut Context<Self>) {
        self.sidebar_ui.page = Page::Chat;
        self.sync_live_activity(cx);
        if let Some(bot) = self.sidebar.row_bot_of_thread(&thread_id) {
            self.selected_bot = Some(bot.to_string());
        }
        self.mark_viewed(&thread_id, cx);
        self.open_chat_in_project(&thread_id, cx);
        self.select_thread(thread_id, cx);
    }

    /// A bot row click: a selected bot with several chats toggles; otherwise its latest
    /// live chat opens, or a new chat starts.
    fn click_bot(&mut self, bot_id: String, cx: &mut Context<Self>) {
        let Some(entry) = self.sidebar.entries().find(|e| e.bot.bot_id == bot_id) else { return };
        let expandable = entry.chats.len() > 1 || entry.force_expanded;
        let latest = entry.chats.iter().find(|c| !c.archived).map(|c| c.thread.thread_id.clone());
        if self.selected_bot.as_deref() == Some(bot_id.as_str()) && expandable {
            let open = self.sidebar.is_expanded(&bot_id);
            self.set_expanded(&bot_id, !open, cx);
            return;
        }
        self.selected_bot = Some(bot_id);
        match latest {
            Some(id) => self.open_thread(id, cx),
            None => self.new_chat(cx),
        }
    }

    /// `archiveChats` + `archiveThread`: a running chat, or one with live members, asks first.
    fn archive_chats(&mut self, mut ids: Vec<String>, mut done: Vec<String>, cx: &mut Context<Self>) {
        while !ids.is_empty() {
            let id = ids.remove(0);
            let Some(chat) = self.sidebar.chat(&id).cloned() else { continue };
            if self.sidebar.state.archived_thread_ids.contains_key(&id) {
                continue;
            }
            let worker = self.sidebar.worker_by_thread.get(&id);
            let running = sidebar::is_thread_active_or_blocked(&chat, worker);
            let live_members = self
                .sidebar
                .parties
                .iter()
                .filter(|p| p.role == "member")
                .filter(|p| self.sidebar.teams.iter().any(|t| t.team_id == p.team_id && t.leader_thread_id == id))
                .filter(|p| p.status != "stopped" && p.status != "failed")
                .count();
            if !running && live_members == 0 {
                done.push(id);
                continue;
            }
            let stops: Vec<String> = [
                running.then(|| "its running turn is interrupted".to_string()),
                (live_members > 0).then(|| {
                    format!(
                        "its team ends and {} stopped",
                        if live_members == 1 { "its member is".to_string() } else { format!("its {live_members} members are") }
                    )
                }),
            ]
            .into_iter()
            .flatten()
            .collect();
            let body = format!("{}.", stops.join(", and "));
            let mut chars = body.chars();
            let body = chars.next().map(|c| c.to_uppercase().collect::<String>() + chars.as_str()).unwrap_or_default();
            self.sidebar_ui.confirm = Some(Confirm {
                title: if live_members > 0 { "Archive a chat with a team?" } else { "Archive a running chat?" }.into(),
                body: format!("{body} You can unarchive the chat later."),
                button: "Archive",
                danger: false,
                action: Confirmed::Archive { thread_id: id, rest: ids, done },
            });
            cx.notify();
            return;
        }
        if done.is_empty() {
            return;
        }
        let now = iso_from_ms(now_ms());
        let mut archived = self.sidebar.state.archived_thread_ids.clone();
        for id in done {
            archived.insert(id, now.clone());
        }
        self.update_sidebar(json!({ "archivedThreadIds": archived }), cx);
    }

    fn confirm_delete_bot(&mut self, bot_id: String, cx: &mut Context<Self>) {
        let Some(bot) = self.sidebar.bot(&bot_id) else { return };
        let count = self.bot_thread_ids(&bot_id).len();
        self.sidebar_ui.confirm = Some(Confirm {
            title: format!("Delete bot {} and its {}?", bot.name, plural(count, "chat")),
            body: "This cannot be undone.".into(),
            button: "Delete bot",
            danger: true,
            action: Confirmed::DeleteBot(bot_id),
        });
        cx.notify();
    }

    /// A bot's open chats, archived ones too; member threads belong to their leader chat.
    fn bot_thread_ids(&self, bot_id: &str) -> Vec<String> {
        self.sidebar
            .chats
            .iter()
            .filter(|c| c.bot_id == bot_id && !self.sidebar.worker_by_thread.contains_key(&c.thread_id))
            .map(|c| c.thread_id.clone())
            .collect()
    }

    pub fn cancel_confirm(&mut self, cx: &mut Context<Self>) {
        let Some(confirm) = self.sidebar_ui.confirm.take() else { return };
        // Cancelling one running chat of "Archive all chats" goes on with the others.
        if let Confirmed::Archive { rest, done, .. } = confirm.action {
            self.archive_chats(rest, done, cx);
        }
        cx.notify();
    }

    pub fn accept_confirm(&mut self, cx: &mut Context<Self>) {
        let Some(confirm) = self.sidebar_ui.confirm.take() else { return };
        cx.notify();
        match confirm.action {
            Confirmed::DeleteChats(ids) => self.delete_threads(ids, None, cx),
            Confirmed::DeleteBot(bot) => {
                let ids = self.bot_thread_ids(&bot);
                self.delete_threads(ids, Some(bot), cx);
            }
            Confirmed::Archive { thread_id, rest, mut done } => {
                self.interrupt_open_turn(thread_id.clone(), cx);
                done.push(thread_id);
                self.archive_chats(rest, done, cx);
            }
            Confirmed::StopParty { team_id, name } => self.stop_party(team_id, name, cx),
            Confirmed::DeleteBotOnly(bot) => self.delete_bot_only(bot, cx),
            Confirmed::RemoveMemory(entry_id) => self.memory_remove(entry_id, cx),
            Confirmed::DeleteSchedule(id) => self.remove_schedule(id, cx),
            Confirmed::ReviewInline => self.review_inline(cx),
            Confirmed::McpMove(key) => self.run_connector_row("move", key, cx),
            Confirmed::McpMoveAll => self.run_connector_row("move-all", "*".into(), cx),
            Confirmed::McpRemove(id) => self.remove_connector(id, cx),
            Confirmed::DropPending { message_id, party } => {
                self.run_pending_message("orchestration/drop-pending-message", message_id, party, cx)
            }
        }
    }

    /// `turn/interrupt` on the thread's latest accepted, queued or in-progress turn.
    fn interrupt_open_turn(&mut self, thread_id: String, cx: &mut Context<Self>) {
        let host = self.host.clone();
        let task = cx.spawn(async move |this, cx| {
            let result: anyhow::Result<()> = async {
                let thread = host.read_thread(&thread_id).await?;
                let turns = thread.turns.map(|p| p.data).unwrap_or_default();
                let Some(turn) = turns.iter().rev().find(|t| matches!(t.status.as_str(), "accepted" | "queued" | "inProgress")) else {
                    return Ok(());
                };
                let params = json!({ "threadId": thread_id, "turnId": turn.turn_id, "idempotencyKey": unique_id("interrupt") });
                host.request("turn/interrupt", params).await?;
                Ok(())
            }
            .await;
            if let Err(error) = result {
                let _ = this.update(cx, |this, cx| {
                    this.sidebar_ui.error = Some(format!("{error:#}"));
                    cx.notify();
                });
            }
        });
        self._tasks.push(task);
    }

    /// `deleteThreads`: closes each chat (stopping at the first failure), forgets the
    /// closed ones and drops them from the layout; then deletes the bot, if given.
    fn delete_threads(&mut self, ids: Vec<String>, bot: Option<String>, cx: &mut Context<Self>) {
        let host = self.host.clone();
        let task = cx.spawn(async move |this, cx| {
            let mut closed = Vec::new();
            let mut failure = None;
            for id in &ids {
                match host.request("thread/close", json!({ "threadId": id, "idempotencyKey": unique_id("close") })).await {
                    Ok(_) => closed.push(id.clone()),
                    Err(error) => {
                        failure = Some(format!("Could not delete the chat: {error:#}"));
                        break;
                    }
                }
            }
            if !closed.is_empty() {
                if let Err(error) = host.request("bot/forget-threads", json!({ "threadIds": closed })).await {
                    failure.get_or_insert(format!("{error:#}"));
                }
            }
            if failure.is_none() {
                if let Some(bot) = &bot {
                    if let Err(error) = host.request("bot/delete", json!({ "botId": bot })).await {
                        failure = Some(format!("{error:#}"));
                    }
                }
            }
            let _ = this.update(cx, |this, cx| {
                if !closed.is_empty() {
                    let state = &this.sidebar.state;
                    let drop = |m: &std::collections::HashMap<String, String>| {
                        m.iter().filter(|(k, _)| !closed.contains(k)).map(|(k, v)| (k.clone(), v.clone())).collect::<std::collections::HashMap<_, _>>()
                    };
                    let patch = json!({
                        "archivedThreadIds": drop(&state.archived_thread_ids),
                        "lastViewedAt": drop(&state.last_viewed_at),
                        "threadTitles": drop(&state.thread_titles),
                    });
                    this.update_sidebar(patch, cx);
                    if this.selected.as_ref().is_some_and(|s| closed.contains(s)) {
                        this.clear_selection(cx);
                    }
                }
                if let (Some(bot), None) = (&bot, &failure) {
                    let state = this.sidebar.state.clone();
                    let (pinned, sections) = sidebar::move_bot_in_sidebar(&state, bot, &BotTarget::Unassigned);
                    let hidden: Vec<&String> = state.hidden_bot_ids.iter().filter(|id| *id != bot).collect();
                    let expanded: Vec<&String> = state.expanded_bot_ids.iter().filter(|id| *id != bot).collect();
                    this.update_sidebar(
                        json!({ "pinnedBotIds": pinned, "sections": sections, "hiddenBotIds": hidden, "expandedBotIds": expanded }),
                        cx,
                    );
                }
                this.sidebar_ui.error = failure;
                this.load_sidebar(cx);
            });
        });
        self._tasks.push(task);
    }

    // ---- menus ----

    fn bot_menu(&self, entry: &BotEntry, target: &BotTarget) -> Vec<Entry> {
        let caps = self.caps();
        let bot_id = entry.bot.bot_id.clone();
        let live: Vec<String> = entry.chats.iter().filter(|c| !c.archived).map(|c| c.thread.thread_id.clone()).collect();
        let mut entries = vec![item("New chat", "message-square", Action::NewChat(bot_id.clone()))];
        if caps.sidebar_update {
            entries.push(Entry::Separator);
            let pinned = matches!(target, BotTarget::Pinned(_));
            entries.push(if pinned {
                item("Unpin", "pin-off", Action::MoveBot(bot_id.clone(), BotTarget::Unassigned))
            } else {
                item("Pin", "pin", Action::MoveBot(bot_id.clone(), BotTarget::Pinned(None)))
            });
            let mut moves: Vec<Entry> = self
                .sidebar
                .state
                .sections
                .iter()
                .map(|s| Entry::Item {
                    label: s.name.clone(),
                    icon: "folder",
                    disabled: matches!(target, BotTarget::Section(id, _) if *id == s.id),
                    danger: false,
                    action: Action::MoveBot(bot_id.clone(), BotTarget::Section(s.id.clone(), None)),
                })
                .collect();
            moves.push(Entry::Item {
                label: "Unassigned".into(),
                icon: "folder",
                disabled: matches!(target, BotTarget::Unassigned),
                danger: false,
                action: Action::MoveBot(bot_id.clone(), BotTarget::Unassigned),
            });
            moves.push(Entry::Separator);
            moves.push(item("New section…", "folder-plus", Action::MoveBotToNewSection(bot_id.clone())));
            entries.push(Entry::Sub { label: "Move to".into(), icon: "folder-input", entries: moves });
            entries.push(if entry.unread {
                item("Mark as Read", "mail-open", Action::MarkRead(live.clone()))
            } else {
                match live.first() {
                    Some(id) => item("Mark as Unread", "mail", Action::MarkUnread(id.clone())),
                    None => Entry::Item { label: "Mark as Unread".into(), icon: "mail", disabled: true, danger: false, action: Action::MarkRead(vec![]) },
                }
            });
        }
        entries.push(Entry::Separator);
        if caps.bot_edit {
            entries.push(item("Edit bot", "pencil", Action::EditBot(bot_id.clone())));
        }
        if caps.memory {
            entries.push(item("Memory", "brain", Action::OpenBotMemory(bot_id.clone())));
        }
        entries.push(item("Copy bot ID", "copy", Action::Copy(bot_id.clone())));
        if caps.sidebar_update {
            entries.push(Entry::Item {
                label: "Archive all chats".into(),
                icon: "archive",
                disabled: live.is_empty(),
                danger: false,
                action: Action::Archive(live),
            });
            entries.push(Entry::Separator);
            entries.push(item(
                if entry.hidden { "Show in sidebar" } else { "Hide from sidebar" },
                "eye-off",
                Action::SetHidden(bot_id.clone(), !entry.hidden),
            ));
        }
        if caps.bot_delete && caps.thread_close && caps.sidebar_update {
            entries.push(Entry::Item { label: "Delete bot".into(), icon: "trash", disabled: false, danger: true, action: Action::DeleteBot(bot_id) });
        }
        entries
    }

    fn chat_menu(&self, chat: &SidebarChat) -> Vec<Entry> {
        let caps = self.caps();
        let id = chat.thread.thread_id.clone();
        let mut entries = Vec::new();
        if caps.sidebar_update {
            if chat.archived {
                entries.push(item("Unarchive", "archive-restore", Action::Unarchive(id.clone())));
            } else {
                entries.push(item("Rename", "pencil", Action::Rename(RenameTarget::Chat(id.clone()))));
                entries.push(if chat.unread {
                    item("Mark as Read", "mail-open", Action::MarkRead(vec![id.clone()]))
                } else {
                    item("Mark as Unread", "mail", Action::MarkUnread(id.clone()))
                });
                entries.push(item("Archive", "archive", Action::Archive(vec![id.clone()])));
            }
        }
        if caps.thread_fork && !chat.archived {
            entries.push(item("Fork", "git-fork", Action::Fork(id.clone())));
        }
        entries.push(item("Copy conversation ID", "copy", Action::Copy(id.clone())));
        if caps.thread_close && caps.sidebar_update {
            entries.push(Entry::Separator);
            entries.push(Entry::Item { label: "Delete".into(), icon: "trash", disabled: false, danger: true, action: Action::DeleteChat(id) });
        }
        entries
    }

    fn section_menu(&self, section: &SidebarSection, index: usize) -> Vec<Entry> {
        let count = self.sidebar.state.sections.len() as isize;
        let ix = index as isize;
        let mut entries = vec![item("Rename section", "pencil", Action::Rename(RenameTarget::Section(section.id.clone())))];
        if self.caps().bot_edit {
            entries.push(item("New bot in section", "plus", Action::NewBot(Some(section.id.clone()))));
        }
        entries.extend([
            Entry::Item { label: "Move up".into(), icon: "chevron-up", disabled: ix <= 0, danger: false, action: Action::MoveSection(section.id.clone(), ix - 1) },
            Entry::Item {
                label: "Move down".into(),
                icon: "chevron-down",
                disabled: ix >= count - 1,
                danger: false,
                action: Action::MoveSection(section.id.clone(), ix + 1),
            },
            item("Collapse all others", "chevron-down", Action::CollapseOthers(section.id.clone())),
            Entry::Separator,
            Entry::Item { label: "Delete section".into(), icon: "trash", disabled: false, danger: true, action: Action::DeleteSection(section.id.clone()) },
        ]);
        entries
    }

    fn group_menu(&self, group: &TeamGroup) -> Vec<Entry> {
        let mut entries = Vec::new();
        if self.caps().sidebar_update {
            entries.push(item("Rename", "pencil", Action::Rename(RenameTarget::Group(group.team.team_id.clone()))));
        }
        entries.push(item("Open leader chat", "message-square", Action::OpenThread(group.leader_thread.thread_id.clone())));
        entries.push(item("Copy team ID", "copy", Action::Copy(group.team.team_id.clone())));
        entries
    }

    fn menu_button(&self, id: String, entries: Vec<Entry>, cx: &mut Context<Self>) -> impl IntoElement {
        let (entries, app) = (Rc::new(entries), cx.entity().downgrade());
        Button::new(SharedString::from(id))
            .ghost()
            .xsmall()
            .icon(icon("ellipsis"))
            .dropdown_menu(move |menu, window, cx| build_menu(menu, &entries, &app, window, cx))
    }

    // ---- rendering ----

    fn rename_field(&self, target: &RenameTarget, cx: &mut Context<Self>) -> Option<AnyElement> {
        let rename = self.sidebar_ui.rename.as_ref().filter(|r| &r.target == target)?;
        Some(
            div()
                .flex_1()
                .min_w_0()
                .capture_action(cx.listener(|this, _: &Escape, _, cx| {
                    cx.stop_propagation();
                    this.sidebar_ui.rename = None;
                    cx.notify();
                }))
                .child(Input::new(&rename.input).xsmall())
                .into_any_element(),
        )
    }

    /// A group header a dragged bot can be dropped on: it goes to the end of the group.
    fn bot_drop_zone(&self, id: &'static str, el: impl IntoElement, target: BotTarget, cx: &mut Context<Self>) -> AnyElement {
        if !self.caps().sidebar_update {
            return el.into_any_element();
        }
        div()
            .id(id)
            .child(el)
            .on_drop(cx.listener(move |this, d: &Dragged, _, cx| {
                if d.kind == DragKind::Bot {
                    cx.stop_propagation();
                    this.drop_on(d, target.clone(), false, cx);
                }
            }))
            .into_any_element()
    }

    fn group_header(&self, label: &str, t: &Tokens) -> gpui::Div {
        div().h_6().mt_1().flex().items_center().px_1p5().text_size(zpx(11.5)).font_weight(gpui::FontWeight::SEMIBOLD).text_color(hex(t.muted)).child(label.to_string())
    }

    fn render_bot(&self, entry: &BotEntry, target: &BotTarget, t: &Tokens, cx: &mut Context<Self>) -> AnyElement {
        let bot_id = entry.bot.bot_id.clone();
        let selected = self.selected_bot.as_deref() == Some(bot_id.as_str());
        let expandable = entry.chats.len() > 1 || entry.force_expanded;
        // A bot with one chat never expands; it still opens while that chat is renamed.
        let renaming = matches!(&self.sidebar_ui.rename, Some(Rename { target: RenameTarget::Chat(id), .. }) if entry.chats.iter().any(|c| &c.thread.thread_id == id));
        let open = entry.force_expanded || renaming || (expandable && self.sidebar.is_expanded(&bot_id));
        let latest = entry.chats.first();
        let preview = latest
            .map(|c| if c.thread.preview.is_empty() { c.title.clone() } else { c.thread.preview.clone() })
            .unwrap_or_else(|| "No chats yet".into());
        let time = self.sidebar.relative_time(&entry.latest_at);
        let busy = sidebar::bot_busy_state(entry, &self.sidebar.worker_by_thread);
        let group = SharedString::from(format!("bot-{bot_id}"));
        let menu = Rc::new(self.bot_menu(entry, target));
        let app = cx.entity().downgrade();
        let chevron = div().w(zpx(14.)).flex_none().when(expandable, |d| {
            let id = bot_id.clone();
            d.child(
                div()
                    .id(SharedString::from(format!("bot-chevron-{bot_id}")))
                    .text_color(hex(t.muted))
                    .child(icon(if open { "chevron-down" } else { "chevron-right" }).size(zpx(12.)))
                    .on_click(cx.listener(move |this, _, window, cx| {
                        cx.stop_propagation();
                        this.run_action(Action::ToggleBotExpanded(id.clone()), window, cx);
                    })),
            )
        });
        let avatar = div()
            .relative()
            .flex_none()
            .child(crate::assets::bot_record_avatar(&entry.bot, 34., hex(t.text), hex(t.bg_panel)))
            .when_some(busy, |d, busy| {
                let dot = div()
                    .absolute()
                    .right(zpx(-2.))
                    .bottom(zpx(-2.))
                    .size(zpx(10.))
                    .rounded_full()
                    .border_2()
                    .border_color(hex(t.bg_sidebar))
                    .bg(hex(if busy == Busy::Running { t.mint } else { t.amber }));
                // `animate-pulse` while running.
                if busy == Busy::Running {
                    d.child(crate::assets::pulse(dot, SharedString::from(format!("bot-busy-{}", entry.bot.bot_id))))
                } else {
                    d.child(dot)
                }
            });
        // Over the time and unread dot while hovered, as the TS row swaps them.
        let actions = div()
            .absolute()
            .right_1()
            .top(zpx(6.))
            .rounded(zpx(theme::RADIUS))
            .bg(hex(t.bg_hover))
            .flex()
            .flex_row()
            .items_center()
            .invisible()
            .group_hover(group.clone(), |s| s.visible())
            .child({
                let id = bot_id.clone();
                Button::new(SharedString::from(format!("bot-new-{bot_id}")))
                    .ghost()
                    .xsmall()
                    .icon(icon("plus"))
                    .tooltip("New chat")
                    .on_click(cx.listener(move |this, _, window, cx| {
                        cx.stop_propagation();
                        this.run_action(Action::NewChat(id.clone()), window, cx);
                    }))
            })
            .child(self.menu_button(format!("bot-menu-{bot_id}"), menu.to_vec(), cx));
        let unread_dot = div().size(zpx(7.)).flex_none().rounded_full().when(entry.unread, |d| d.bg(hex(theme::UNREAD_BLUE)));
        // `text-[12.5px] leading-5`, medium (semibold while unread).
        let mut name = trunc(div().text_size(zpx(12.5)).line_height(zpx(20.)).font_weight(gpui::FontWeight::MEDIUM)).child(entry.bot.name.clone());
        if entry.unread {
            name = name.font_weight(gpui::FontWeight::SEMIBOLD);
        }
        let row = div()
            .id(SharedString::from(format!("bot-{bot_id}")))
            .group(group)
            .relative()
            .flex()
            .flex_row()
            .gap_2()
            .items_center()
            .px_1()
            .py_1()
            .min_h(zpx(48.))
            .rounded(zpx(theme::RADIUS))
            .cursor_pointer()
            .hover(|s| s.bg(hex(t.bg_hover)))
            .when(selected && !open, |d| d.bg(hex(t.text).opacity(0.08)))
            .child(chevron)
            .child(avatar)
            .child(
                div()
                    .flex_1()
                    .min_w_0()
                    .flex()
                    .flex_col()
                    .child(
                        div()
                            .flex()
                            .flex_row()
                            .gap_1()
                            .items_center()
                            .child(name)
                            .when(entry.hidden, |d| d.child(div().text_color(hex(t.muted)).child(icon("eye-off").size(zpx(12.)))))
                            .child(div().flex_1())
                            .child(div().text_size(zpx(10.)).text_color(hex(t.muted).opacity(0.75)).child(time)),
                    )
                    .child(
                        div()
                            .flex()
                            .flex_row()
                            .gap_1()
                            .items_center()
                            .child(trunc(div().flex_1().text_size(zpx(11.5)).line_height(zpx(16.)).text_color(if entry.unread { hex(t.text).opacity(0.8) } else { hex(t.muted) })).child(preview))
                            .child(unread_dot),
                    ),
            )
            .child(actions)
            .on_click({
                let id = bot_id.clone();
                cx.listener(move |this, _, window, cx| this.run_action(Action::ClickBot(id.clone()), window, cx))
            });
        let row = if self.caps().sidebar_update {
            let row = self.drag_source(row, DragKind::Bot, &bot_id, &entry.bot.name, cx);
            let (id, unassigned) = (bot_id.clone(), matches!(target, BotTarget::Unassigned));
            let drop_target = target.clone();
            let hint = self.sidebar_ui.drop_hint.clone().filter(|h| h.0 == bot_id && self.sidebar_ui.dragging == Some(DragKind::Bot) && cx.has_active_drag());
            row.on_drag_move::<Dragged>(cx.listener(move |this, e: &gpui::DragMoveEvent<Dragged>, _, cx| {
                if e.drag(cx).kind != DragKind::Bot || !e.bounds.contains(&e.event.position) {
                    return;
                }
                // A bot row: its bottom half means after it.
                let hint = (!unassigned).then(|| (id.clone(), e.event.position.y > e.bounds.center().y));
                this.show_drop_hint(hint, cx);
            }))
            .on_drop(cx.listener(move |this, d: &Dragged, _, cx| {
                if d.kind == DragKind::Bot {
                    cx.stop_propagation();
                    this.drop_on(d, drop_target.clone(), true, cx);
                }
            }))
            .when_some(hint, |r, (_, after)| r.child(drop_line(after, t)))
        } else {
            row
        };
        let row = row.context_menu(move |m, window, cx| build_menu(m, &menu, &app, window, cx));
        let mut column = div().flex().flex_col().child(row);
        if open {
            let mut children = div().ml_4().pl_1p5().border_l_1().border_color(hex(t.line_soft)).flex().flex_col().gap_0p5();
            for chat in &entry.chats {
                children = children.child(self.render_chat(chat, t, cx));
            }
            let id = bot_id.clone();
            children = children.child(
                div()
                    .id(SharedString::from(format!("bot-newchat-{bot_id}")))
                    .flex()
                    .flex_row()
                    .gap_2()
                    .items_center()
                    .px_2()
                    .py_1()
                    .rounded(zpx(theme::RADIUS))
                    .text_xs()
                    .text_color(hex(t.muted))
                    .cursor_pointer()
                    .hover(|s| s.bg(hex(t.bg_hover)))
                    .child(icon("plus").size(zpx(12.)))
                    .child("New chat")
                    .on_click(cx.listener(move |this, _, window, cx| this.run_action(Action::NewChat(id.clone()), window, cx))),
            );
            column = column.child(children);
        }
        column.into_any_element()
    }

    fn render_chat(&self, chat: &SidebarChat, t: &Tokens, cx: &mut Context<Self>) -> AnyElement {
        let id = chat.thread.thread_id.clone();
        let active = self.selected.as_deref() == Some(id.as_str());
        let (_, base, _, _) = sidebar::chat_accent(&id);
        let state = sidebar::thread_state(&chat.thread, self.sidebar.worker_by_thread.get(&id));
        let group = SharedString::from(format!("chat-{id}"));
        let menu = Rc::new(self.chat_menu(chat));
        let app = cx.entity().downgrade();
        let mark = div()
            .relative()
            .flex_none()
            .text_color(hex(t.muted))
            .child(icon("message-square"))
            .child(
                div()
                    .absolute()
                    .right(zpx(-2.))
                    .bottom(zpx(-2.))
                    .size(zpx(7.))
                    .rounded_full()
                    .border_1()
                    .border_color(hex(t.bg_sidebar))
                    .bg(hex(base)),
            );
        let title = match self.rename_field(&RenameTarget::Chat(id.clone()), cx) {
            Some(field) => field,
            None => {
                let mut title = trunc(div().flex_1().text_xs()).child(chat.title.clone());
                if chat.unread {
                    title = title.font_weight(gpui::FontWeight::SEMIBOLD);
                } else if active {
                    title = title.font_weight(gpui::FontWeight::MEDIUM);
                }
                title.into_any_element()
            }
        };
        let state_line = state.map(|label| {
            let color = match label {
                "Running" => t.mint,
                "Approval required" | "Input required" => t.amber,
                _ => t.muted,
            };
            div()
                .flex()
                .flex_row()
                .gap_1()
                .items_center()
                .text_size(zpx(11.))
                .text_color(hex(color))
                .when(label == "Running", |d| d.child(div().size(zpx(6.)).rounded_full().bg(hex(t.mint))))
                .child(label)
        });
        div()
            .id(SharedString::from(format!("chat-{id}")))
            .group(group.clone())
            .relative()
            .flex()
            .flex_row()
            .gap_2()
            .items_center()
            .px_2()
            .py_1()
            .rounded(zpx(theme::RADIUS))
            .cursor_pointer()
            .hover(|s| s.bg(hex(t.bg_hover)))
            .when(active, |d| d.bg(hexa(t.coral_soft)))
            .child(mark)
            .child(
                div()
                    .flex_1()
                    .min_w_0()
                    .flex()
                    .flex_col()
                    .child(
                        div()
                            .flex()
                            .flex_row()
                            .gap_1()
                            .items_center()
                            .child(title)
                            .when(chat.archived, |d| {
                                d.child(
                                    div().px_1().rounded_sm().bg(hex(t.bg_panel)).text_size(zpx(10.)).text_color(hex(t.muted)).child("Archived"),
                                )
                            })
                            .when(chat.unread, |d| d.child(div().size(zpx(7.)).rounded_full().bg(hex(theme::UNREAD_BLUE))))
                            .child(div().text_size(zpx(11.)).text_color(hex(t.muted)).child(self.sidebar.relative_time(sidebar::thread_activity_at(&chat.thread)))),
                    )
                    .children(state_line),
            )
            .child(
                div()
                    .absolute()
                    .right_1()
                    .top(zpx(3.))
                    .rounded(zpx(theme::RADIUS))
                    .bg(hex(t.bg_hover))
                    .invisible()
                    .group_hover(group, |s| s.visible())
                    .child(self.menu_button(format!("chat-menu-{id}"), menu.to_vec(), cx)),
            )
            .on_click({
                let id = id.clone();
                cx.listener(move |this, _, window, cx| this.run_action(Action::OpenThread(id.clone()), window, cx))
            })
            .context_menu(move |m, window, cx| build_menu(m, &menu, &app, window, cx))
            .into_any_element()
    }

    fn render_group(&self, group: &TeamGroup, t: &Tokens, cx: &mut Context<Self>) -> AnyElement {
        let team_id = group.team.team_id.clone();
        let leader = group.leader_thread.thread_id.clone();
        let active = if self.caps().group_chat {
            self.sidebar_ui.page == Page::Group && self.group.as_ref().is_some_and(|g| g.team_id == team_id)
        } else {
            self.selected.as_ref().is_some_and(|s| *s == leader || group.party_threads.iter().any(|p| &p.thread_id == s))
        };
        let menu = Rc::new(self.group_menu(group));
        let app = cx.entity().downgrade();
        let mut cluster = div().flex().flex_row().flex_none();
        for (ix, party) in group.parties.iter().take(3).enumerate() {
            let harness = party.agent_id.clone();
            cluster = cluster.child(
                div()
                    .when(ix > 0, |d| d.ml(zpx(-8.)))
                    .rounded(zpx(22. * 0.3 + 2.))
                    .border_2()
                    .border_color(hex(t.bg_sidebar))
                    .child(crate::assets::party_avatar(self.sidebar.bot(&party.bot_id), &party.bot_id, &harness, 22., hex(t.text), hex(t.bg_panel))),
            );
        }
        let names: Vec<String> = group.parties.iter().map(|p| p.name.clone()).filter(|n| !n.is_empty()).collect();
        let preview = if group.preview.is_empty() { names.join(", ") } else { group.preview.clone() };
        let title = match self.rename_field(&RenameTarget::Group(team_id.clone()), cx) {
            Some(field) => field,
            None => trunc(div().flex_1().text_size(zpx(12.5)).line_height(zpx(20.)).font_weight(gpui::FontWeight::MEDIUM)).child(group.title.clone()).into_any_element(),
        };
        div()
            .id(SharedString::from(format!("team-{team_id}")))
            .flex()
            .flex_row()
            .gap_2()
            .items_center()
            .px_2()
            .py_1()
            .min_h(zpx(48.))
            .rounded(zpx(theme::RADIUS))
            .cursor_pointer()
            .hover(|s| s.bg(hex(t.bg_hover)))
            .when(active, |d| d.bg(hex(t.text).opacity(0.08)))
            .child(cluster)
            .child(
                div()
                    .flex_1()
                    .min_w_0()
                    .flex()
                    .flex_col()
                    .child(
                        div()
                            .flex()
                            .flex_row()
                            .gap_1()
                            .items_center()
                            .child(title)
                            .child(div().text_size(zpx(10.)).text_color(hex(t.muted).opacity(0.75)).child(self.sidebar.relative_time(&group.latest_at))),
                    )
                    .child(trunc(div().text_size(zpx(11.5)).line_height(zpx(16.)).text_color(hex(t.muted))).child(preview)),
            )
            .on_click({
                let team_id = team_id.clone();
                cx.listener(move |this, _, window, cx| this.run_action(Action::OpenGroup(team_id.clone()), window, cx))
            })
            .context_menu(move |m, window, cx| build_menu(m, &menu, &app, window, cx))
            .into_any_element()
    }

    fn render_section(&self, index: usize, section: &SidebarSection, bots: &[BotEntry], t: &Tokens, cx: &mut Context<Self>) -> AnyElement {
        let caps = self.caps();
        let collapsed = section.collapsed && self.sidebar.query.is_empty();
        let id = section.id.clone();
        let group = SharedString::from(format!("section-{id}"));
        let menu = Rc::new(self.section_menu(section, index));
        let app = cx.entity().downgrade();
        let unread = bots.iter().filter(|b| b.unread).count();
        let name = match self.rename_field(&RenameTarget::Section(id.clone()), cx) {
            Some(field) => field,
            None => trunc(div().flex_1()).child(section.name.clone()).into_any_element(),
        };
        let mut header = div()
            .id(SharedString::from(format!("section-{id}")))
            .group(group.clone())
            .flex()
            .flex_row()
            .gap_1()
            .items_center()
            .px_2()
            .pt_3()
            .pb_1()
            .text_xs()
            .font_weight(gpui::FontWeight::SEMIBOLD)
            .text_color(hex(t.muted))
            .cursor_pointer()
            .child(icon(if collapsed { "chevron-right" } else { "chevron-down" }).size(zpx(12.)))
            .child(name)
            .when(collapsed, |d| {
                d.child(if unread > 0 {
                    div().text_color(hex(theme::UNREAD_BLUE)).child(unread.to_string())
                } else {
                    div().child(bots.len().to_string())
                })
            })
            .on_click({
                let id = id.clone();
                cx.listener(move |this, _, window, cx| this.run_action(Action::ToggleSection(id.clone()), window, cx))
            });
        if caps.sidebar_update {
            header = header
                .child(div().invisible().group_hover(group, |s| s.visible()).child(self.menu_button(format!("section-menu-{id}"), menu.to_vec(), cx)));
        }
        let header = if caps.sidebar_update {
            header.context_menu(move |m, window, cx| build_menu(m, &menu, &app, window, cx)).into_any_element()
        } else {
            header.into_any_element()
        };
        let header = if caps.sidebar_update && !matches!(&self.sidebar_ui.rename, Some(Rename { target: RenameTarget::Section(r), .. }) if *r == id) {
            self.drag_source(div().id(SharedString::from(format!("section-drag-{id}"))).child(header), DragKind::Section, &id, &section.name, cx).into_any_element()
        } else {
            header
        };
        let mut column = div().id(SharedString::from(format!("section-box-{id}"))).relative().flex().flex_col().gap_0p5().child(header);
        if caps.sidebar_update {
            let header_h = zpx(32.);
            let section_id = id.clone();
            let hint = self.sidebar_ui.drop_hint.clone().filter(|h| {
                h.0 == format!("section:{id}") && self.sidebar_ui.dragging == Some(DragKind::Section) && cx.has_active_drag()
            });
            column = column
                .on_drag_move::<Dragged>(cx.listener(move |this, e: &gpui::DragMoveEvent<Dragged>, _, cx| {
                    if !e.bounds.contains(&e.event.position) {
                        return;
                    }
                    // The header's top half means before it; its lower half or the body after it.
                    if e.drag(cx).kind == DragKind::Section {
                        let after = e.event.position.y > e.bounds.top() + header_h / 2.;
                        this.show_drop_hint(Some((format!("section:{section_id}"), after)), cx);
                    }
                }))
                .on_drop({
                    let id = id.clone();
                    cx.listener(move |this, d: &Dragged, _, cx| {
                        cx.stop_propagation();
                        this.drop_on(d, BotTarget::Section(id.clone(), None), false, cx);
                    })
                })
                .when_some(hint, |c, (_, after)| c.child(drop_line(after, t)));
        }
        if !collapsed {
            if bots.is_empty() {
                let hidden = section
                    .bot_ids
                    .iter()
                    .filter(|b| self.sidebar.bot(b).is_some() && self.sidebar.state.hidden_bot_ids.contains(b))
                    .count();
                let text = if hidden > 0 { format!("{} hidden bot{}", hidden, if hidden == 1 { "" } else { "s" }) } else { "Drag bots here".into() };
                column = column.child(div().px_2().py_1().text_size(zpx(11.)).text_color(hex(t.faint)).child(text));
            }
            for entry in bots {
                column = column.child(self.render_bot(entry, &BotTarget::Section(id.clone(), None), t, cx));
            }
        }
        column.into_any_element()
    }

    pub(crate) fn render_sidebar(&mut self, window: &mut Window, cx: &mut Context<Self>) -> AnyElement {
        let t = theme::active(cx);
        let caps = self.caps();
        let groups = self.sidebar.groups.clone();
        let team_groups = self.sidebar.team_groups.clone();
        let query = self.sidebar.query.clone();
        // Rows in the old column's order; child index of every row with an unread bot
        // (`data-unread-bot`), and of the active row.
        let selected = self.selected.clone().unwrap_or_default();
        let active_bot = self.sidebar.row_bot_of_thread(&selected).map(str::to_string);
        let (mut rows, mut unread_ixs, mut active_ix) = (Vec::new(), Vec::new(), None);
        let empty = groups.pinned.is_empty() && team_groups.is_empty() && groups.sections.is_empty() && groups.unassigned.is_empty();
        if empty {
            rows.push(SidebarRow::Empty);
        }
        let is_active = |e: &BotEntry| active_bot.as_deref() == Some(e.bot.bot_id.as_str());
        if !groups.pinned.is_empty() {
            rows.push(SidebarRow::PinnedHeader);
            for (i, entry) in groups.pinned.iter().enumerate() {
                if entry.unread {
                    unread_ixs.push(rows.len());
                }
                if is_active(entry) {
                    active_ix = Some(rows.len());
                }
                rows.push(SidebarRow::Pinned(i));
            }
        }
        if !team_groups.is_empty() {
            rows.push(SidebarRow::GroupsHeader);
            for (i, group) in team_groups.iter().enumerate() {
                if group.leader_thread.thread_id == selected {
                    active_ix = Some(rows.len());
                }
                rows.push(SidebarRow::Group(i));
            }
        }
        for (i, (section, bots)) in groups.sections.iter().enumerate() {
            if !(section.collapsed && query.is_empty()) && bots.iter().any(|b| b.unread) {
                unread_ixs.push(rows.len());
            }
            if bots.iter().any(|b| is_active(b)) {
                active_ix = Some(rows.len());
            }
            rows.push(SidebarRow::Section(i));
        }
        if !groups.unassigned.is_empty() {
            rows.push(SidebarRow::UnassignedHeader);
            for (i, entry) in groups.unassigned.iter().enumerate() {
                if entry.unread {
                    unread_ixs.push(rows.len());
                }
                if is_active(entry) {
                    active_ix = Some(rows.len());
                }
                rows.push(SidebarRow::Unassigned(i));
            }
        }
        // A new query starts from the top; other changes keep the scroll position (rows added or
        // removed at the end; rows in view are measured again on every layout).
        let state = self.sidebar_ui.list_state.clone();
        let old = state.item_count();
        if self.sidebar_ui.rows_query != query {
            self.sidebar_ui.rows_query = query.clone();
            state.reset(rows.len());
        } else if old != rows.len() {
            let keep = old.min(rows.len());
            state.splice(keep..old, rows.len() - keep);
        }
        self.sidebar_ui.rows = Rc::new(rows);
        if std::mem::take(&mut self.sidebar_ui.reveal_pending)
            && let Some(ix) = active_ix
        {
            state.scroll_to_reveal_item(ix);
        }
        let app = cx.entity().downgrade();
        let list = gpui::list(state.clone(), move |ix, _, cx| {
            app.upgrade()
                .map(|app| app.update(cx, |this, cx| this.render_sidebar_row(ix, cx)))
                .unwrap_or_else(|| div().into_any_element())
        })
        .size_full();
        // "More unreads": unread rows scrolled out of view, measured after each layout (the TS
        // frame-throttled `measureUnreads`); a change renders the sidebar again. A row past the
        // rendered ones has no bounds yet and is below the view.
        let hint = self.sidebar_ui.unread_hint.clone();
        let measure = {
            let (state, hint, entity) = (state.clone(), hint.clone(), cx.entity_id());
            gpui::canvas(
                move |_, _, cx| {
                    let (view, top) = (state.viewport_bounds(), state.logical_scroll_top().item_ix);
                    let out = |i: usize, below: bool| match state.bounds_for_item(i) {
                        Some(b) if below => b.top() > view.bottom() - zpx(4.),
                        Some(b) => b.bottom() < view.top() + zpx(4.),
                        None => if below { i > top } else { i < top },
                    };
                    let next = unread_ixs.iter().copied().find(|&i| out(i, true)).map(|i| (i, true))
                        .or_else(|| unread_ixs.iter().copied().rev().find(|&i| out(i, false)).map(|i| (i, false)));
                    if hint.replace(next) != next {
                        cx.notify(entity);
                    }
                },
                |_, _, _, _| {},
            )
            .absolute()
            .size_0()
        };
        let next_below = hint.get().filter(|h| h.1).map(|h| h.0);
        let next_above = hint.get().filter(|h| !h.1).map(|h| h.0);
        let more_unreads = next_below.or(next_above).map(|target| {
            let state = state.clone();
            div().absolute().bottom_2().left_0().right_0().flex().justify_center().child(
                div()
                    .id("sidebar-more-unreads")
                    .px_2p5()
                    .py_1()
                    .rounded_full()
                    .border_1()
                    .border_color(hex(t.line))
                    .bg(hex(t.bg_raised))
                    .shadow_md()
                    .text_size(zpx(11.))
                    .font_weight(gpui::FontWeight::MEDIUM)
                    .cursor_pointer()
                    .hover(|s| s.bg(hex(t.bg_hover)))
                    .child(format!("{} More unreads", if next_below.is_some() { "↓" } else { "↑" }))
                    .on_click(cx.listener(move |_, _, _, cx| {
                        state.scroll_to_reveal_item(target);
                        cx.notify();
                    })),
            )
        });
        let list = div().id("sidebar-list").flex_1().min_h_0().relative().child(list).child(measure).children(more_unreads);
        // TS shows `⌘K` only on hover or focus; the clear button while there is a query.
        let search_suffix = (!query.is_empty()).then(|| {
            Button::new("sidebar-search-clear")
                .ghost()
                .xsmall()
                .icon(icon("close").size(zpx(12.)))
                .on_click(cx.listener(|this, _, window, cx| this.clear_search(window, cx)))
        });
        let new_bot_probe = self.tour_probe("new-bot");
        // The "Bots" header row (`mt-1.5 h-7 px-2`), under the search and the navigation rows.
        let on_bots = self.sidebar_ui.page == Page::Bots;
        let top = div()
            .mt_1p5()
            .h_7()
            .flex_none()
            .flex()
            .flex_row()
            .items_center()
            .gap_1()
            .px_2()
            .child(
                div().flex_1().min_w_0().child(
                    div()
                        .id("sidebar-bots-page")
                        .relative()
                        .children(self.tour_probe("nav-bots"))
                        .cursor_pointer()
                        .px_2()
                        .py_0p5()
                        .text_xs()
                        .font_weight(gpui::FontWeight::SEMIBOLD)
                        .text_color(if on_bots { hex(t.text) } else { hex(t.muted).opacity(0.8) })
                        .hover(|s| s.text_color(hex(t.text)))
                        .child("Bots")
                        .on_click(cx.listener(|this, _, window, cx| this.run_action(Action::ShowPage(Page::Bots), window, cx))),
                ),
            )
            .when(caps.sidebar_update, |d| {
                d.child(
                    Button::new("sidebar-new-section")
                        .ghost()
                        .xsmall()
                        .text_color(hex(t.muted))
                        .icon(icon("folder-plus"))
                        .tooltip("New section")
                        .on_click(cx.listener(|this, _, window, cx| this.run_action(Action::NewSection, window, cx))),
                )
            })
            .when(caps.bot_edit, |d| {
                d.child(
                    div().relative().child(
                        Button::new("sidebar-new-bot")
                            .ghost()
                            .xsmall()
                            .icon(icon("plus"))
                            .label("New bot")
                            .tooltip("New bot")
                            .on_click(cx.listener(|this, _, window, cx| this.run_action(Action::NewBot(None), window, cx))),
                    )
                    .children(new_bot_probe),
                )
            });
        // With Pinned empty, its drop target covers the header row while a bot is dragged.
        let pin_here = (caps.sidebar_update && groups.pinned.is_empty() && cx.has_active_drag() && self.sidebar_ui.dragging == Some(DragKind::Bot)).then(|| {
            let over = self.sidebar_ui.drop_hint.as_ref().is_some_and(|h| h.0 == "pinned");
            div()
                .id("sidebar-pinned-drop")
                .absolute()
                .top_1()
                .bottom_0()
                .left_2()
                .right_2()
                .flex()
                .items_center()
                .justify_center()
                .gap_1p5()
                .rounded(zpx(theme::RADIUS))
                .border_1()
                .border_dashed()
                .border_color(hex(if over { t.coral } else { t.line }))
                .bg(hex(t.bg_sidebar))
                .text_size(zpx(11.))
                .text_color(hex(if over { t.text } else { t.muted }))
                .child(icon("pin").size(zpx(12.)))
                .child("Pin here")
                .on_drag_move::<Dragged>(cx.listener(|this, e: &gpui::DragMoveEvent<Dragged>, _, cx| {
                    let inside = e.bounds.contains(&e.event.position);
                    if inside {
                        this.show_drop_hint(Some(("pinned".into(), false)), cx);
                    } else if this.sidebar_ui.drop_hint.as_ref().is_some_and(|h| h.0 == "pinned") {
                        this.show_drop_hint(None, cx);
                    }
                }))
                .on_drop(cx.listener(|this, d: &Dragged, _, cx| {
                    if d.kind == DragKind::Bot {
                        cx.stop_propagation();
                        this.drop_on(d, BotTarget::Pinned(None), false, cx);
                    }
                }))
        });
        let top = top.relative().children(pin_here);
        // `sidebar-upper-nav`: the search field (`h-8`, a 5% foreground fill, no border) and the
        // navigation rows.
        let search = div()
            .h_8()
            .w_full()
            .flex()
            .flex_row()
            .items_center()
            .gap_2()
            .px_2p5()
            .rounded(zpx(theme::RADIUS))
            .bg(hex(t.text).opacity(0.05))
            .hover(|s| s.bg(hex(t.text).opacity(0.07)))
            .capture_action(cx.listener(|this, _: &Escape, window, cx| {
                if !this.sidebar.query.is_empty() {
                    cx.stop_propagation();
                    this.clear_search(window, cx);
                }
            }))
            .child(icon("search").size(zpx(14.)).text_color(hex(t.muted).opacity(0.7)))
            .child(div().flex_1().min_w_0().child(Input::new(&self.sidebar_ui.search).appearance(false).text_size(zpx(13.)).font_weight(gpui::FontWeight::MEDIUM).p_0()))
            .children(search_suffix);
        let upper_nav = div().flex_none().flex().flex_col().gap_0p5().px_2().pt_2p5().pb_1().child(search).child(self.render_navigation(&t, cx));
        // `sidebar-titlebar-drag` (macOS): clears the traffic lights over the transparent title bar
        // and drags the window.
        let titlebar = cfg!(target_os = "macos").then(|| {
            div()
                .id("sidebar-titlebar-drag")
                .h_6()
                .flex_none()
                .on_mouse_down(gpui::MouseButton::Left, titlebar_mouse_down)
        });
        let archived_count = groups.archived.len();
        let on_archived = self.sidebar_ui.page == Page::Archived;
        let footer = div()
            .id("sidebar-archived")
            .mx_2()
            .mb_2()
            .px_2()
            .py_1p5()
            .flex()
            .flex_row()
            .gap_2()
            .items_center()
            .rounded(zpx(theme::RADIUS))
            .text_xs()
            .font_weight(gpui::FontWeight::MEDIUM)
            .cursor_pointer()
            .text_color(hex(if on_archived { t.text } else { t.muted }))
            .when(on_archived, |d| d.bg(hex(t.bg_hover)))
            .hover(|s| s.bg(hex(t.bg_hover)))
            .child(icon("archive"))
            .child(format!("Archived ({archived_count})"))
            .on_click(cx.listener(move |this, _, window, cx| {
                let page = if on_archived { Page::Chat } else { Page::Archived };
                this.run_action(Action::ShowPage(page), window, cx)
            }));
        let shortcuts = self.sidebar_ui.shortcuts_open.then(|| self.render_shortcuts(&t, cx));
        let toolbar = self.render_toolbar(&t, cx);
        let width = self.sidebar_layout_css(window).left_width as f32;
        div()
            .id("sidebar")
            .relative()
            .w(zpx(width))
            .h_full()
            .flex_none()
            .flex()
            .flex_col()
            .bg(hex(t.bg_sidebar))
            .border_r_1()
            .border_color(hex(t.line))
            .children(titlebar)
            .child(upper_nav)
            .child(top)
            .children(self.sidebar_ui.error.clone().map(|e| {
                div().mx_2().mb_1().px_2().py_1().rounded(zpx(theme::RADIUS)).bg(hexa(t.danger_soft)).text_xs().text_color(hex(t.danger)).child(e)
            }))
            .child(list)
            .child(footer)
            .children(shortcuts)
            .child(toolbar)
            .into_any_element()
    }

    /// `SidebarResizeHandle side="left"` (`z-20`: drawn after the main column, over its edge):
    /// drag to resize, double-click for the default width.
    pub(crate) fn render_left_resize_handle(&self, window: &Window, cx: &mut Context<Self>) -> AnyElement {
        let t = theme::active(cx);
        let width = self.sidebar_layout_css(window).left_width as f32;
        let resizing = self.left_resizing();
        div()
            .id("left-sidebar-resize-handle")
            .group("left-resize")
            .absolute()
            .top_0()
            .left(zpx(width - 3.5))
            .w(zpx(7.))
            .h_full()
            .cursor_col_resize()
            .child(
                div()
                    .absolute()
                    .top_0()
                    .left(zpx(2.5))
                    .w(zpx(2.))
                    .h_full()
                    .when(resizing, |d| d.bg(hex(t.coral)))
                    .when(!resizing, |d| d.group_hover("left-resize", |s| s.bg(hex(t.coral).opacity(0.6)))),
            )
            .on_mouse_down(gpui::MouseButton::Left, cx.listener(|this, e: &gpui::MouseDownEvent, window, cx| {
                cx.stop_propagation();
                this.start_left_resize(e.position.x, e.click_count >= 2, window, cx);
            }))
            .into_any_element()
    }

    /// One row of the virtualized bot list (`SidebarRow`), drawn as the old column drew it.
    fn render_sidebar_row(&self, ix: usize, cx: &mut Context<Self>) -> AnyElement {
        let t = theme::active(cx);
        let rows = &self.sidebar_ui.rows;
        let Some(row) = rows.get(ix).copied() else { return div().into_any_element() };
        let groups = &self.sidebar.groups;
        let el = match row {
            SidebarRow::Empty => {
                let no_bots = self.sidebar.query.trim().is_empty();
                let text = if no_bots { "No bots yet. Create one to start chatting." } else { "No matching bots or chats." };
                div()
                    .px_2()
                    .py_6()
                    .flex()
                    .flex_col()
                    .items_center()
                    .gap_2()
                    .child(div().text_xs().text_color(hex(t.muted)).text_center().child(text))
                    .when(no_bots && self.caps().bot_edit, |d| {
                        d.child(
                            Button::new("sidebar-empty-new-bot")
                                .outline()
                                .xsmall()
                                .icon(icon("plus"))
                                .label("New bot")
                                .on_click(cx.listener(|this, _, window, cx| this.run_action(Action::NewBot(None), window, cx))),
                        )
                    })
                    .into_any_element()
            }
            SidebarRow::PinnedHeader => self.bot_drop_zone("sidebar-pinned", self.group_header("Pinned", &t), BotTarget::Pinned(None), cx),
            SidebarRow::Pinned(i) => match groups.pinned.get(i) {
                Some(entry) => self.render_bot(entry, &BotTarget::Pinned(None), &t, cx),
                None => div().into_any_element(),
            },
            SidebarRow::GroupsHeader => self.group_header("Groups", &t).into_any_element(),
            SidebarRow::Group(i) => match self.sidebar.team_groups.get(i) {
                Some(group) => self.render_group(group, &t, cx),
                None => div().into_any_element(),
            },
            SidebarRow::Section(i) => match groups.sections.get(i) {
                Some((section, bots)) => {
                    let index = self.sidebar.state.sections.iter().position(|s| s.id == section.id).unwrap_or(0);
                    self.render_section(index, section, bots, &t, cx)
                }
                None => div().into_any_element(),
            },
            SidebarRow::UnassignedHeader => self.bot_drop_zone("sidebar-unassigned", self.group_header("Unassigned", &t), BotTarget::Unassigned, cx),
            SidebarRow::Unassigned(i) => match groups.unassigned.get(i) {
                Some(entry) => self.render_bot(entry, &BotTarget::Unassigned, &t, cx),
                None => div().into_any_element(),
            },
        };
        // The old column's `px_2` / `gap_0p5` / `pb_2`.
        div().px_2().pb_0p5().when(ix + 1 == rows.len(), |d| d.pb_2()).child(el).into_any_element()
    }

    /// `navigation`: "Canvas" and "Schedules" (`SidebarNavRow`); the chat view has no entry.
    fn render_navigation(&self, t: &Tokens, cx: &mut Context<Self>) -> AnyElement {
        let caps = self.caps();
        let canvas_active = self.canvas_active();
        let page = self.sidebar_ui.page;
        let probe_canvas = self.tour_probe("nav-canvas");
        let row = |id: &'static str, icon_name: &'static str, label: &'static str, active: bool, badge: Option<String>, action: Action, cx: &mut Context<Self>| {
            div()
                .id(id)
                .w_full()
                .px_2()
                .py_1p5()
                .rounded(zpx(theme::RADIUS))
                .flex()
                .flex_row()
                .gap_2p5()
                .items_center()
                .text_size(zpx(13.))
                .font_weight(gpui::FontWeight::MEDIUM)
                .cursor_pointer()
                .when(active, |d| d.bg(hex(t.bg_hover)).text_color(hex(t.text)))
                .when(!active, |d| d.text_color(hex(t.text).opacity(0.75)).hover(|s| s.bg(hex(t.text).opacity(0.06)).text_color(hex(t.text))))
                .child(icon(icon_name).size(zpx(16.)).text_color(if active { hex(t.text) } else { hex(t.muted).opacity(0.7) }))
                .child(div().flex_1().min_w_0().child(label))
                .children(badge.map(|b| {
                    div().rounded_full().px_1p5().font_family(crate::MONO_FONT).text_size(zpx(10.)).bg(hexa(t.coral_soft)).text_color(hex(t.coral_strong)).child(b)
                }))
                .on_click(cx.listener(move |this, _, window, cx| this.run_action(action.clone(), window, cx)))
        };
        // `attentionOrActiveCount`: open, unarchived chats that run or wait on the user.
        let busy = self
            .sidebar
            .chats
            .iter()
            .filter(|c| !self.sidebar.state.archived_thread_ids.contains_key(&c.thread_id))
            .filter(|c| sidebar::is_thread_active_or_blocked(c, self.sidebar.worker_by_thread.get(&c.thread_id)))
            .count();
        div()
            .flex()
            .flex_col()
            .gap_0p5()
            .when(caps.canvas, |d| {
                d.child(row("sidebar-nav-canvas", "workflow", "Canvas", canvas_active, (busy > 0).then(|| busy.to_string()), Action::ToggleCanvas, cx).relative().children(probe_canvas))
            })
            .when(caps.schedules, |d| {
                // Local projects only: the daemon host.
                d.child(row("sidebar-schedules", "clock-3", "Schedules", page == Page::Schedules, None, Action::ShowPage(Page::Schedules), cx))
            })
            .into_any_element()
    }

    /// `footerNotice`: the "Keyboard Shortcuts" panel.
    fn render_shortcuts(&self, t: &Tokens, cx: &mut Context<Self>) -> AnyElement {
        let m = if cfg!(target_os = "macos") { "⌘" } else { "Ctrl+" };
        let line = |label: &'static str, keys: String| {
            div()
                .flex()
                .items_center()
                .justify_between()
                .child(label)
                .child(div().rounded(zpx(4.)).border_1().border_color(hex(t.line)).bg(hex(t.bg_field)).px_1().text_size(zpx(10.)).child(keys))
        };
        div()
            .id("sidebar-shortcuts")
            .mx_2()
            .mb_1p5()
            .p_2p5()
            .rounded(zpx(8.))
            .border_1()
            .border_color(hex(t.line))
            .bg(hex(t.bg_raised))
            .shadow_sm()
            .text_size(zpx(11.))
            .text_color(hex(t.muted))
            .child(
                div()
                    .mb_1p5()
                    .flex()
                    .items_center()
                    .justify_between()
                    .font_weight(gpui::FontWeight::SEMIBOLD)
                    .text_color(hex(t.text))
                    .child("Keyboard Shortcuts")
                    .child(
                        Button::new("sidebar-shortcuts-close")
                            .ghost()
                            .xsmall()
                            .icon(icon("close").size(zpx(12.)))
                            .tooltip("Close shortcuts")
                            .on_click(cx.listener(|this, _, _, cx| {
                                this.sidebar_ui.shortcuts_open = false;
                                cx.notify();
                            })),
                    ),
            )
            .child(
                div()
                    .flex()
                    .flex_col()
                    .gap_1()
                    .child(line("Search bots & chats", format!("{m}K")))
                    .child(line("Settings", format!("{m},")))
                    .child(line("Steer or queue (opposite of Enter)", format!("{m}Enter"))),
            )
            .into_any_element()
    }

    /// The bottom toolbar: Settings and Help, then Reveal active chat, Assign to agent and
    /// the Canvas toggle.
    fn render_toolbar(&self, t: &Tokens, cx: &mut Context<Self>) -> AnyElement {
        let caps = self.caps();
        let m = if cfg!(target_os = "macos") { "⌘" } else { "Ctrl+" };
        let on_settings = self.sidebar_ui.page == Page::Settings;
        let mut settings = Button::new("sidebar-settings-button").xsmall().icon(icon("settings")).tooltip(format!("Settings ({m},)"));
        settings = if on_settings { settings.with_variant(gpui_component::button::ButtonVariant::Secondary) } else { settings.ghost() };
        let settings = settings.on_click(cx.listener(|this, _, window, cx| this.run_action(Action::ShowPage(Page::Settings), window, cx)));
        let mut help = vec![
            item("Keyboard Shortcuts", "keyboard", Action::ToggleShortcuts),
            item("Agent Setup & Appearance", "school", Action::ShowPage(Page::Settings)),
        ];
        if caps.desktop_onboarding {
            help.push(item("Product Tour", "compass", Action::StartTour));
        } else if caps.classic_settings {
            // Without the desktop bridge the tour (and Check for Updates) live in the classic UI.
            help.push(item("Open in classic UI", "external-link", Action::OpenClassic));
        }
        help.push(Entry::Separator);
        help.push(item("Docs", "book-open", Action::OpenUrl(NOOP_DOCS_URL.into())));
        help.push(item("GitHub", "github", Action::OpenUrl(NOOP_GITHUB_URL.into())));
        if caps.desktop_updates {
            help.push(Entry::Separator);
            let status = &self.settings.updates.status;
            help.push(Entry::Item {
                label: "Check for Updates".into(),
                icon: if status.phase == "checking" { "loader-circle" } else { "refresh-cw" },
                disabled: crate::desktop_sections_model::check_disabled(status),
                danger: false,
                action: Action::CheckUpdates,
            });
        }
        if caps.desktop_runtime {
            help.push(Entry::Separator);
            help.push(Entry::Item {
                label: "Restart Agent Runtime".into(),
                icon: "rotate-cw",
                disabled: self.settings.platform.restarting_runtime,
                danger: false,
                action: Action::RestartRuntime,
            });
        }
        let account = self.render_account_button(t, cx);
        let (help, app) = (Rc::new(help), cx.entity().downgrade());
        let help = Button::new("sidebar-help")
            .ghost()
            .xsmall()
            .icon(icon("circle-help"))
            .tooltip("Help")
            .dropdown_menu_with_anchor(gpui::Anchor::BottomLeft, move |menu, window, cx| {
                build_menu(menu.min_w(zpx(208.)), &help, &app, window, cx)
            });
        let canvas_active = self.canvas_active();
        let canvas_label = if canvas_active { "Close workspace Canvas" } else { "Workspace Canvas" };
        let mut canvas = Button::new("sidebar-toggle-canvas").xsmall().icon(icon("kanban")).tooltip(canvas_label);
        canvas = if canvas_active { canvas.with_variant(gpui_component::button::ButtonVariant::Secondary) } else { canvas.ghost() };
        let canvas = canvas.on_click(cx.listener(|this, _, window, cx| this.run_action(Action::ToggleCanvas, window, cx)));
        div()
            .flex_none()
            .flex()
            .flex_row()
            .items_center()
            .justify_between()
            .px_2()
            .py_2p5()
            .border_t_1()
            .border_color(hex(t.line))
            .child(div().flex().items_center().gap_1().child(div().relative().child(settings).children(self.tour_probe("nav-settings"))).child(help).children(account))
            .child(
                div()
                    .flex()
                    .items_center()
                    .gap_1()
                    .child(
                        Button::new("sidebar-reveal-active")
                            .ghost()
                            .xsmall()
                            .icon(icon("crosshair"))
                            .tooltip("Reveal active chat")
                            .on_click(cx.listener(|this, _, window, cx| this.reveal_active(window, cx))),
                    )
                    .when(caps.handoff, |d| {
                        d.child(
                            Button::new("sidebar-assign-agent")
                                .ghost()
                                .xsmall()
                                .icon(icon("arrow-right-left"))
                                .tooltip("Assign / hand off to agent")
                                .disabled(self.selected.is_none() || self.busy())
                                .on_click(cx.listener(|this, _, window, cx| this.run_action(Action::AssignAgent, window, cx))),
                        )
                    })
                    .when(caps.canvas, |d| d.child(canvas)),
            )
            .into_any_element()
    }

    pub fn clear_search(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.sidebar_ui.search.update(cx, |s, cx| s.set_value("", window, cx));
        self.sidebar.query.clear();
        self.sidebar.regroup();
        cx.notify();
    }

    /// "Reveal active chat": back to the chat page, search cleared, the active bot expanded, and
    /// its row scrolled into view.
    pub fn reveal_active(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.sidebar_ui.page != Page::Chat {
            self.run_action(Action::ShowPage(Page::Chat), window, cx);
        }
        if !self.sidebar.query.is_empty() {
            self.clear_search(window, cx);
        }
        let selected = self.selected.clone().unwrap_or_default();
        if let Some(bot) = self.sidebar.row_bot_of_thread(&selected).map(str::to_string) {
            self.set_expanded(&bot, true, cx);
        }
        self.sidebar_ui.reveal_pending = true;
        cx.notify();
    }

    /// Cmd/Ctrl+K.
    pub fn focus_search(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.sidebar_ui.search.update(cx, |s, cx| s.focus(window, cx));
    }

    /// `ArchivedChatsPage`: archived chats by bot, newest first, with Unarchive and Delete.
    pub(crate) fn render_archived_page(&mut self, cx: &mut Context<Self>) -> AnyElement {
        let t = theme::active(cx);
        let caps = self.caps();
        let query = self.sidebar_ui.archived_search.read(cx).value().trim().to_lowercase();
        let mut by_bot: Vec<(String, Vec<sidebar::ArchivedChat>)> = Vec::new();
        for item in &self.sidebar.groups.archived {
            let bot_name = self.sidebar.bot(&item.bot_id).map(|b| b.name.clone()).unwrap_or_else(|| item.bot_id.clone());
            let text = format!("{}\n{}\n{}", item.title, item.thread.thread_preview, bot_name).to_lowercase();
            if !query.is_empty() && !text.contains(&query) {
                continue;
            }
            match by_bot.iter_mut().find(|(b, _)| *b == item.bot_id) {
                Some((_, list)) => list.push(item.clone()),
                None => by_bot.push((item.bot_id.clone(), vec![item.clone()])),
            }
        }
        let mut page = div().w_full().max_w(zpx(760.)).mx_auto().flex().flex_col().gap_5();
        page = page
            .child(
                div()
                    .flex()
                    .flex_row()
                    .gap_3()
                    .items_center()
                    .child(
                        div()
                            .size(zpx(38.))
                            .flex()
                            .items_center()
                            .justify_center()
                            .rounded(zpx(8.))
                            .border_1()
                            .border_color(hex(t.line))
                            .bg(hex(t.bg_raised))
                            .text_color(hex(t.coral))
                            .child(icon("archive").size(zpx(20.))),
                    )
                    .child(div().text_size(zpx(21.)).font_weight(gpui::FontWeight::SEMIBOLD).child("Archived chats")),
            )
            .children(self.sidebar_ui.error.clone().map(|e| {
                div().px_3().py_2().rounded(zpx(theme::RADIUS)).bg(hexa(t.danger_soft)).text_xs().text_color(hex(t.danger)).child(e)
            }))
            .child(Input::new(&self.sidebar_ui.archived_search).small().prefix(div().text_color(hex(t.muted)).child(icon("search"))));
        if by_bot.is_empty() {
            let text = if query.is_empty() { "No archived chats." } else { "No matching archived chats." };
            page = page.child(div().py_8().text_center().text_xs().text_color(hex(t.muted)).child(text));
        }
        for (bot_id, items) in by_bot {
            let bot = self.sidebar.bot(&bot_id).cloned();
            let mut rows = div().flex().flex_col().rounded(zpx(8.)).border_1().border_color(hex(t.line)).bg(hex(t.bg_raised));
            for (ix, item) in items.iter().enumerate() {
                let id = item.thread.thread_id.clone();
                let archived_at = parse_iso_ms(&item.archived_at).map(local_time).unwrap_or_else(|| item.archived_at.clone());
                rows = rows.child(
                    div()
                        .flex()
                        .flex_row()
                        .gap_3()
                        .items_center()
                        .px_3()
                        .py_2()
                        .when(ix > 0, |d| d.border_t_1().border_color(hex(t.line_soft)))
                        .child(
                            div()
                                .flex_1()
                                .min_w_0()
                                .child(trunc(div().text_size(zpx(13.))).child(item.title.clone()))
                                .child(div().text_size(zpx(11.)).text_color(hex(t.muted)).child(format!("Archived {archived_at}"))),
                        )
                        .when(caps.sidebar_update, |d| {
                            let id = id.clone();
                            d.child(
                                Button::new(SharedString::from(format!("unarchive-{id}")))
                                    .outline()
                                    .small()
                                    .icon(icon("archive-restore"))
                                    .label("Unarchive")
                                    .on_click(cx.listener(move |this, _, window, cx| this.run_action(Action::Unarchive(id.clone()), window, cx))),
                            )
                        })
                        .when(caps.thread_close && caps.sidebar_update, |d| {
                            let id = id.clone();
                            d.child(
                                Button::new(SharedString::from(format!("archived-delete-{id}")))
                                    .outline()
                                    .small()
                                    .icon(icon("trash"))
                                    .label("Delete")
                                    .on_click(cx.listener(move |this, _, window, cx| this.run_action(Action::DeleteChat(id.clone()), window, cx))),
                            )
                        }),
                );
            }
            page = page.child(
                div()
                    .flex()
                    .flex_col()
                    .gap_1p5()
                    .child(
                        div()
                            .flex()
                            .flex_row()
                            .gap_2()
                            .items_center()
                            .text_xs()
                            .font_weight(gpui::FontWeight::SEMIBOLD)
                            .text_color(hex(t.muted))
                            .child(match bot.as_ref() { Some(b) => crate::assets::bot_record_avatar(b, 18., hex(t.text), hex(t.bg_panel)), None => harness_mark("", 18., hex(t.text), hex(t.bg_panel)) })
                            .child(bot.map(|b| b.name).unwrap_or(bot_id)),
                    )
                    .child(rows),
            );
        }
        div()
            .id("archived-page")
            .flex_1()
            .min_w_0()
            .h_full()
            .overflow_y_scroll()
            .px(zpx(56.))
            .pt(zpx(36.))
            .pb(zpx(64.))
            .bg(hex(t.bg_canvas))
            .child(page)
            .into_any_element()
    }

    /// `confirmDialog`, over everything.
    pub(crate) fn render_confirm(&self, cx: &mut Context<Self>) -> Option<AnyElement> {
        let confirm = self.sidebar_ui.confirm.as_ref()?;
        let t = theme::active(cx);
        let accept = Button::new("confirm-accept").small().label(confirm.button).on_click(cx.listener(|this, _, _, cx| this.accept_confirm(cx)));
        Some(modal(
            &t,
            zpx(420.),
            div()
                .flex()
                .flex_col()
                .gap_3()
                .child(div().text_size(zpx(14.)).font_weight(gpui::FontWeight::SEMIBOLD).child(confirm.title.clone()))
                .child(div().text_xs().text_color(hex(t.muted)).child(confirm.body.clone()))
                .child(
                    div()
                        .flex()
                        .flex_row()
                        .gap_2()
                        .justify_end()
                        .child(Button::new("confirm-cancel").ghost().small().label("Cancel").on_click(cx.listener(|this, _, _, cx| this.cancel_confirm(cx))))
                        .child(if confirm.danger { accept.danger() } else { accept.primary() }),
                ),
        ))
    }
}

/// A centered card over a dimmed backdrop.
pub(crate) fn modal(t: &Tokens, width: gpui::Pixels, body: impl IntoElement) -> AnyElement {
    let backdrop: Hsla = gpui::hsla(0., 0., 0., 0.45);
    div()
        .id("modal-backdrop")
        .absolute()
        .inset_0()
        .bg(backdrop)
        .flex()
        .items_center()
        .justify_center()
        .occlude()
        .child(
            div()
                .w(width)
                .p_5()
                .rounded(zpx(theme::RADIUS_LG))
                .border_1()
                .border_color(hex(t.line))
                .bg(hex(t.bg_raised))
                .text_color(hex(t.text))
                .shadow_lg()
                .child(body),
        )
        .into_any_element()
}

/// `toLocaleString()` without a locale database: `YYYY-MM-DD HH:MM` (UTC).
fn local_time(ms: i64) -> String {
    let iso = iso_from_ms(ms);
    format!("{} {} UTC", &iso[..10], &iso[11..16])
}

/// `app-drag` (macOS hidden title bar): a press on a drag bar that no control took moves the
/// window, a double-click zooms it, and neither starts a text selection.
pub(crate) fn titlebar_mouse_down(e: &gpui::MouseDownEvent, window: &mut gpui::Window, cx: &mut gpui::App) {
    if !cfg!(target_os = "macos") || window.default_prevented() {
        return;
    }
    gpui_component::GlobalState::suppress_text_selection(cx);
    if e.click_count >= 2 { window.titlebar_double_click() } else { window.start_window_move() }
}

/// A clickable div inside a drag bar takes its press, as a `Button` does (`app-no-drag`).
pub(crate) fn take_press(_: &gpui::MouseDownEvent, window: &mut gpui::Window, _: &mut gpui::App) {
    window.prevent_default();
}
