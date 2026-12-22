//! The group chat (`GroupChatView.tsx`): a team's roster with Stop and "Add bots", every team
//! message in order, the live activity of working members, and the channel composer with
//! `@mentions` (`TeamComposer.tsx`). The model is `group_model.rs`; the data is the sidebar's
//! (teams, parties and every team message, reloaded on `orchestration/changed`).

use crate::theme::TextSize as _;
use crate::scrollbar::Scrollbars as _;
use crate::theme::zpx;
use std::collections::HashMap;

use gpui::{
    AnyElement, AppContext as _, Context, Entity, InteractiveElement as _, IntoElement, KeyDownEvent, ParentElement as _,
    ScrollHandle, SharedString, StatefulInteractiveElement as _, Styled as _, Subscription, Window, div,
    prelude::FluentBuilder as _, px,
};
use gpui_component::{
    input::{Enter, Escape, IndentInline, InputEvent, MoveDown, MoveUp, RopeExt as _, Textarea, TextareaState},
};
use gpui_base::text::{TextView, TextViewState};
use noop_client::{
    host::{now_ms, parse_iso_ms},
    protocol::{Party, Team},
};
use serde_json::json;

use crate::{
    NoopApp, local_time,
    assets::icon,
    controls::Button,
    group_model::{self, MentionQuery},
    sidebar::team_parties_in_order,
    sidebar_view::{Confirm, Confirmed, Page},
    theme::{self, Tokens, hex},
};

/// What the group page holds besides the sidebar's data.
pub struct GroupUi {
    pub team_id: String,
    pub composer: Entity<TextareaState>,
    /// Picked `@mentions`, by party name.
    pub mentions: Vec<String>,
    pub mention_ix: usize,
    /// The `@` whose list Esc closed.
    dismissed_start: Option<usize>,
    pub sending: bool,
    /// The composer's error (a failed post).
    pub post_error: Option<String>,
    /// The header's error (a failed Stop or Add).
    pub status_error: Option<String>,
    pub add_open: bool,
    pub add_picked: Vec<String>,
    adding: bool,
    markdown: HashMap<String, Entity<TextViewState>>,
    /// Thread id → what its running turn is doing now.
    pub live_activity: HashMap<String, String>,
    /// Working members' threads, followed with a watch: their latest turn, and the watch.
    live_turns: HashMap<String, noop_client::protocol::Turn>,
    live_watches: HashMap<String, gpui::Task<()>>,
    scroll: ScrollHandle,
    /// `atBottomRef`: the list keeps the newest message in view until the user scrolls up.
    /// Markdown lays out over a few frames here, so following holds until then too.
    follow: bool,
    last_sequence: Option<u64>,
    _subscription: Subscription,
}

/// `formatTime`: `toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })`.
fn format_time(iso: &str) -> String {
    parse_iso_ms(iso).map(|ms| local_time::time_text(ms, "2-digit")).unwrap_or_default()
}

/// `formatReset`: today's resets show the time, others the date and time, in local time.
pub(crate) fn format_reset(ms: i64) -> String {
    let (at, now) = (local_time::local_iso(ms), local_time::local_iso(now_ms()));
    if at[..10] == now[..10] { at[11..16].to_string() } else { format!("{} {}", &at[5..10], &at[11..16]) }
}

impl NoopApp {
    /// The team on the group page, if it still exists.
    pub fn group_team(&self) -> Option<&Team> {
        let id = &self.group.as_ref()?.team_id;
        self.sidebar.teams.iter().find(|t| &t.team_id == id)
    }

    /// `openGroup`: shows the team as a group chat.
    pub fn open_group(&mut self, team_id: String, window: &mut Window, cx: &mut Context<Self>) {
        if self.group.as_ref().is_some_and(|g| g.team_id == team_id) {
            self.sidebar_ui.page = Page::Group;
            self.sync_live_activity(cx);
            cx.notify();
            return;
        }
        let composer = cx.new(|cx| TextareaState::new(window, cx).rows(2).submit_on_enter(true).placeholder("Message the team, @ to mention"));
        let subscription = cx.subscribe(&composer, |this: &mut Self, state, event: &InputEvent, cx| {
            if !matches!(event, InputEvent::Change) {
                return;
            }
            if let Some(group) = this.group.as_mut() {
                let (text, caret) = {
                    let s = state.read(cx);
                    (s.value().to_string(), s.cursor())
                };
                // Esc keeps the list closed while the caret stays in the same @token.
                if group_model::find_mention_query(&text, caret).map(|q| q.start) != group.dismissed_start {
                    group.dismissed_start = None;
                }
                group.mention_ix = 0;
            }
            cx.notify();
        });
        self.group = Some(GroupUi {
            team_id,
            composer,
            mentions: Vec::new(),
            mention_ix: 0,
            dismissed_start: None,
            sending: false,
            post_error: None,
            status_error: None,
            add_open: false,
            add_picked: Vec::new(),
            adding: false,
            markdown: HashMap::new(),
            live_activity: HashMap::new(),
            live_turns: HashMap::new(),
            live_watches: HashMap::new(),
            scroll: ScrollHandle::new(),
            follow: true,
            last_sequence: None,
            _subscription: subscription,
        });
        self.sidebar_ui.page = Page::Group;
        self.sync_live_activity(cx);
        // The member cards' memories (`subscribeBotMemory`): read once, then on each write.
        let bots: Vec<String> = self
            .group_team()
            .map(|team| self.sidebar.parties.iter().filter(|p| p.team_id == team.team_id && !p.bot_id.is_empty()).map(|p| p.bot_id.clone()).collect())
            .unwrap_or_default();
        for bot in bots {
            if !self.memory.bot_entries.contains_key(&bot) {
                self.load_bot_entries(bot, cx);
            }
        }
        cx.notify();
    }

    /// `liveActivityByThread`: each working party's running turn, as one line. Desktop derives
    /// it from the live threads it already follows; here each working member's thread is read
    /// once and then watched from its cursor. A watch ends when the member stops working or the
    /// group page is left.
    pub fn sync_live_activity(&mut self, cx: &mut Context<Self>) {
        let on_page = self.sidebar_ui.page == Page::Group;
        let working: Vec<String> = match self.group_team() {
            Some(team) if on_page => self
                .sidebar
                .parties
                .iter()
                .filter(|p| p.team_id == team.team_id && p.status == "working")
                .filter_map(|p| p.thread_id.clone())
                .collect(),
            _ => Vec::new(),
        };
        let Some(group) = self.group.as_mut() else { return };
        group.live_watches.retain(|id, _| working.contains(id));
        group.live_turns.retain(|id, _| working.contains(id));
        group.live_activity.retain(|id, _| working.contains(id));
        let team_id = group.team_id.clone();
        for thread_id in working {
            if group.live_watches.contains_key(&thread_id) {
                continue;
            }
            let host = self.host.clone();
            let (id, team) = (thread_id.clone(), team_id.clone());
            let task = cx.spawn(async move |this, cx| {
                // The cursor first, so the watch replays anything newer than the read.
                let Ok((cursor, _)) = host.read_side_events(&id).await else { return };
                let Ok(thread) = host.read_thread(&id).await else { return };
                let last = thread.turns.and_then(|p| p.data.into_iter().last());
                if this.update(cx, |this, cx| this.update_live_turn(&team, &id, |turn| *turn = last, cx)).is_err() {
                    return;
                }
                let Ok(watch) = host.watch_thread(&id, Some(&cursor)).await else { return };
                while let Ok(noop_client::host::WatchUpdate::Batch(batch)) = watch.updates.recv().await {
                    let alive = this.update(cx, |this, cx| {
                        this.update_live_turn(&team, &id, |turn| {
                            for event in batch.events {
                                apply_live_event(turn, event.event);
                            }
                        }, cx)
                    });
                    if alive.is_err() {
                        return;
                    }
                }
            });
            group.live_watches.insert(thread_id, task);
        }
    }

    /// Changes a followed thread's latest turn and re-derives its activity line.
    fn update_live_turn(
        &mut self,
        team_id: &str,
        thread_id: &str,
        change: impl FnOnce(&mut Option<noop_client::protocol::Turn>),
        cx: &mut Context<Self>,
    ) {
        let Some(group) = self.group.as_mut().filter(|g| g.team_id == team_id) else { return };
        if !group.live_watches.contains_key(thread_id) {
            return;
        }
        let mut turn = group.live_turns.remove(thread_id);
        change(&mut turn);
        let text = turn.as_ref().and_then(|turn| {
            let items: Vec<&noop_client::protocol::Item> = turn.items.iter().collect();
            crate::transcript::describe_turn_working_status(turn, &items, now_ms()).live_activity_text
        });
        match text {
            Some(text) => group.live_activity.insert(thread_id.to_string(), text),
            None => group.live_activity.remove(thread_id),
        };
        if let Some(turn) = turn {
            group.live_turns.insert(thread_id.to_string(), turn);
        }
        cx.notify();
    }

    fn group_failed(&mut self, error: anyhow::Error, cx: &mut Context<Self>) {
        if let Some(group) = self.group.as_mut() {
            group.status_error = Some(format!("{error:#}"));
        }
        cx.notify();
    }

    // ---- composer (`TeamComposer`) ----

    fn group_text(&self, cx: &gpui::App) -> (String, usize) {
        self.group.as_ref().map_or((String::new(), 0), |g| {
            let s = g.composer.read(cx);
            (s.value().to_string(), s.cursor())
        })
    }

    /// The open mention list: its query and candidates, when the caret is in an `@token`.
    fn mention_list(&self, cx: &gpui::App) -> Option<(MentionQuery, Vec<Party>)> {
        let group = self.group.as_ref()?;
        let team = self.group_team()?;
        let (text, caret) = self.group_text(cx);
        let query = group_model::find_mention_query(&text, caret)?;
        if Some(query.start) == group.dismissed_start {
            return None;
        }
        let parties = team_parties_in_order(&self.sidebar.parties, &team.team_id);
        let candidates = group_model::mention_candidates(&parties, &query.query, &group.mentions);
        (!candidates.is_empty()).then_some((query, candidates))
    }

    fn pickable_count(candidates: &[Party]) -> usize {
        candidates.iter().filter(|p| group_model::mention_unavailable_reason(p).is_none()).count()
    }

    pub fn pick_mention(&mut self, name: String, window: &mut Window, cx: &mut Context<Self>) {
        let Some((query, _)) = self.mention_list(cx) else { return };
        let (text, _) = self.group_text(cx);
        let Some(group) = self.group.as_mut() else { return };
        let (next, caret, mentions) = group_model::apply_mention_pick(&text, &query, &name, &group.mentions);
        group.mentions = mentions;
        group.mention_ix = 0;
        group.composer.update(cx, |state, cx| {
            state.set_value(next.clone(), window, cx);
            let position = state.text().offset_to_position(caret);
            state.set_cursor_position(position, window, cx);
        });
        cx.notify();
    }

    fn on_group_enter(&mut self, action: &Enter, window: &mut Window, cx: &mut Context<Self>) {
        // Shift+Enter is a newline; Enter and Cmd/Ctrl+Enter send (`TeamComposer` onKeyDown).
        if action.shift {
            return;
        }
        cx.stop_propagation();
        if let Some((_, candidates)) = self.mention_list(cx) {
            let pickable = Self::pickable_count(&candidates);
            if pickable > 0 {
                let ix = self.group.as_ref().map_or(0, |g| g.mention_ix.min(pickable - 1));
                let name = candidates[ix].name.clone();
                self.pick_mention(name, window, cx);
                return;
            }
        }
        self.post_to_team(window, cx);
    }

    fn on_group_tab(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some((_, candidates)) = self.mention_list(cx) else { return };
        let pickable = Self::pickable_count(&candidates);
        if pickable == 0 {
            return;
        }
        cx.stop_propagation();
        let ix = self.group.as_ref().map_or(0, |g| g.mention_ix.min(pickable - 1));
        let name = candidates[ix].name.clone();
        self.pick_mention(name, window, cx);
    }

    fn on_group_arrow(&mut self, up: bool, cx: &mut Context<Self>) {
        let Some((_, candidates)) = self.mention_list(cx) else { return };
        let pickable = Self::pickable_count(&candidates);
        if pickable == 0 {
            return;
        }
        cx.stop_propagation();
        if let Some(group) = self.group.as_mut() {
            let active = group.mention_ix.min(pickable - 1);
            group.mention_ix = if up { (active + pickable - 1) % pickable } else { (active + 1) % pickable };
        }
        cx.notify();
    }

    fn on_group_escape(&mut self, cx: &mut Context<Self>) {
        let Some((query, _)) = self.mention_list(cx) else { return };
        cx.stop_propagation();
        if let Some(group) = self.group.as_mut() {
            group.dismissed_start = Some(query.start);
        }
        cx.notify();
    }

    /// Backspace at the very start drops the last mention chip.
    fn on_group_key_down(&mut self, event: &KeyDownEvent, cx: &mut Context<Self>) {
        if event.keystroke.key != "backspace" {
            return;
        }
        let Some(group) = self.group.as_mut() else { return };
        let range = group.composer.read(cx).selected_range();
        if !group.mentions.is_empty() && range.start == 0 && range.end == 0 {
            cx.stop_propagation();
            group.mentions.pop();
            cx.notify();
        }
    }

    /// `send`: `orchestration/post-to-team { teamId, body, mentions }`, then clears the composer.
    pub fn post_to_team(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if !self.caps().team_post {
            return;
        }
        let Some(team) = self.group_team().cloned() else { return };
        let (text, _) = self.group_text(cx);
        let parties = team_parties_in_order(&self.sidebar.parties, &team.team_id);
        let Some(group) = self.group.as_mut() else { return };
        let body = text.trim().to_string();
        if body.is_empty() || group.sending {
            return;
        }
        group.sending = true;
        group.post_error = None;
        let mentions = group_model::post_mentions(&group.mentions, &parties);
        let host = self.host.clone();
        cx.notify();
        let task = cx.spawn_in(window, async move |this, cx| {
            let params = json!({ "teamId": team.team_id, "body": body, "mentions": mentions });
            let result = host.request("orchestration/post-to-team", params).await;
            let _ = this.update_in(cx, |this, window, cx| {
                let Some(group) = this.group.as_mut() else { return };
                group.sending = false;
                match result {
                    Ok(_) => {
                        group.mentions.clear();
                        group.composer.update(cx, |state, cx| state.set_value("", window, cx));
                        this.load_sidebar(cx);
                    }
                    Err(error) => group.post_error = Some(format!("{error:#}")),
                }
                cx.notify();
            });
        });
        self._tasks.push(task);
    }

    // ---- roster actions ----

    /// `confirmAndStopParty`: asks, then `orchestration/stop-party { teamId, name }`.
    pub fn confirm_stop_party(&mut self, party: &Party, cx: &mut Context<Self>) {
        self.sidebar_ui.confirm = Some(Confirm {
            title: format!("Stop {}?", party.name),
            body: format!("{} stops working and leaves the team.", party.name),
            button: "Stop member",
            danger: true,
            action: Confirmed::StopParty { team_id: party.team_id.clone(), name: party.name.clone() },
        });
        cx.notify();
    }

    pub fn stop_party(&mut self, team_id: String, name: String, cx: &mut Context<Self>) {
        let host = self.host.clone();
        let task = cx.spawn(async move |this, cx| {
            let result = host.request("orchestration/stop-party", json!({ "teamId": team_id, "name": name })).await;
            let _ = this.update(cx, |this, cx| match result {
                Ok(_) => {
                    if let Some(group) = this.group.as_mut() {
                        group.status_error = None;
                    }
                    this.load_sidebar(cx);
                }
                Err(error) => this.group_failed(error, cx),
            });
        });
        self._tasks.push(task);
    }

    /// `AddBotsMenu` confirm: `orchestration/add-bots { threadId: <leader>, botIds }`.
    pub fn add_bots(&mut self, cx: &mut Context<Self>) {
        let Some(team) = self.group_team().cloned() else { return };
        let Some(group) = self.group.as_mut() else { return };
        let bot_ids = std::mem::take(&mut group.add_picked);
        group.add_open = false;
        if bot_ids.is_empty() || group.adding {
            return;
        }
        group.adding = true;
        let host = self.host.clone();
        cx.notify();
        let task = cx.spawn(async move |this, cx| {
            let params = json!({ "threadId": team.leader_thread_id, "botIds": bot_ids });
            let result = host.request("orchestration/add-bots", params).await;
            let _ = this.update(cx, |this, cx| {
                if let Some(group) = this.group.as_mut() {
                    group.adding = false;
                }
                match result {
                    Ok(_) => {
                        if let Some(group) = this.group.as_mut() {
                            group.status_error = None;
                        }
                        this.load_sidebar(cx);
                    }
                    Err(error) => this.group_failed(error, cx),
                }
            });
        });
        self._tasks.push(task);
    }

    fn close_add_bots(&mut self, cx: &mut Context<Self>) {
        if let Some(group) = self.group.as_mut() {
            group.add_open = false;
            group.add_picked.clear();
        }
        cx.notify();
    }

    // ---- rendering ----

    fn group_markdown(&mut self, id: &str, body: &str, cx: &mut Context<Self>) -> Option<Entity<TextViewState>> {
        let group = self.group.as_mut()?;
        if let Some(state) = group.markdown.get(id) {
            return Some(state.clone());
        }
        let text = group_model::team_body_markdown(body);
        let state = cx.new(|cx| TextViewState::markdown(&text, cx).selectable(true));
        // The parse lands on a background task; repaint when it does.
        cx.observe(&state, |_, _, cx| cx.notify()).detach();
        group.markdown.insert(id.to_string(), state.clone());
        Some(state)
    }

    fn party_chip(&self, party: &Party, ended: bool, t: &Tokens, cx: &mut Context<Self>) -> AnyElement {
        let status = group_model::party_status_text(party, &format_reset);
        let status_color = if party.status == "failed" {
            t.danger
        } else if status.as_deref() == Some("Running") {
            t.mint
        } else {
            t.muted
        };
        let thread = party.thread_id.clone();
        let mut name = div()
            .id(SharedString::from(format!("party-{}", party.name)))
            .flex()
            .flex_row()
            .gap_1p5()
            .items_center()
            .min_w_0()
            .child(crate::assets::party_avatar(self.sidebar.bot(&party.bot_id), &party.bot_id, &party.agent_id, 18., hex(t.text), hex(t.bg_panel)))
            .child(div().max_w(zpx(160.)).overflow_hidden().whitespace_nowrap().text_ellipsis().font_weight(crate::theme::medium()).child(party.name.clone()))
            .children(party_badges(party, t))
            .children(status.map(|s| div().min_w_0().overflow_hidden().whitespace_nowrap().text_ellipsis().text_size(zpx(11.)).text_color(hex(status_color)).child(s)));
        if let Some(thread) = thread {
            let (p, bot, tokens) = (party.clone(), self.sidebar.bot(&party.bot_id).cloned(), t.clone());
            let memory = self.memory.bot_entries.get(&party.bot_id).cloned().unwrap_or_default();
            name = name
                .cursor_pointer()
                .tooltip(move |window, cx| {
                    let (p, bot, tokens, memory) = (p.clone(), bot.clone(), tokens.clone(), memory.clone());
                    gpui_component::tooltip::Tooltip::element(move |_, _| party_profile(&p, bot.as_ref(), &memory, &tokens)).build(window, cx)
                })
                .on_click(cx.listener(move |this, _, _, cx| this.open_thread(thread.clone(), cx)));
        }
        let stop = (!ended && group_model::is_stoppable_party(party) && self.caps().team_stop_party).then(|| {
            let party = party.clone();
            Button::new(SharedString::from(format!("party-stop-{}", party.name)))
                .ghost()
                .icon_xs()
                .size(zpx(16.))
                .text_color(hex(t.muted))
                .hover({
                    let fg = hex(t.text);
                    move |s| s.text_color(fg)
                })
                .icon(icon("square"))
                .icon_size(10.)
                .tooltip(format!("Stop {}", party.name))
                .on_click(cx.listener(move |this, _, _, cx| this.confirm_stop_party(&party, cx)))
        });
        div()
            .flex()
            .flex_row()
            .gap_1()
            .items_center()
            .min_w_0()
            .rounded_full()
            .border_1()
            .border_color(hex(t.line_soft))
            .bg(hex(t.bg_canvas))
            .py_0p5()
            .pl_0p5()
            .pr_1p5()
            .t_xs()
            .child(name)
            .children(stop)
            .into_any_element()
    }

    fn render_add_bots(&self, team: &Team, parties: &[Party], t: &Tokens, cx: &mut Context<Self>) -> Option<AnyElement> {
        if team.ended_at.is_some() || !self.caps().team_add_bots {
            return None;
        }
        let leader_bot = self.sidebar.chat(&team.leader_thread_id).map(|c| c.bot_id.clone()).filter(|b| !b.is_empty())?;
        let group = self.group.as_ref()?;
        let button = Button::new("group-add-bots").outline().xs().icon(icon("user-plus")).label("Add bots").on_click(cx.listener(
            |this, _, _, cx| {
                if let Some(group) = this.group.as_mut() {
                    group.add_open = !group.add_open;
                    group.add_picked.clear();
                }
                cx.notify();
            },
        ));
        let mut column = div().relative().child(button);
        if group.add_open {
            let bots = group_model::addable_bots(&self.sidebar.bots, parties, Some(&leader_bot));
            // `DropdownMenuContent align="end" className="w-60"`: rounded-[10px] p-1, outside click and Esc close.
            let mut menu = div()
                .id("group-add-bots-menu")
                .occlude()
                .absolute()
                .top(zpx(28.))
                .right_0()
                .w(zpx(240.))
                .p_1()
                .rounded(zpx(theme::RADIUS_LG))
                .border_1()
                .border_color(hex(t.line))
                .bg(hex(t.bg_raised))
                .shadow(theme::shadow_lg())
                .flex()
                .flex_col()
                .t_sm()
                .on_mouse_down_out(cx.listener(|this, _, _, cx| this.close_add_bots(cx)))
                .on_key_down(cx.listener(|this, event: &KeyDownEvent, _, cx| {
                    if event.keystroke.key == "escape" {
                        cx.stop_propagation();
                        this.close_add_bots(cx);
                    }
                }))
                .child(div().px_2().py_1p5().text_size(zpx(11.)).font_weight(crate::theme::medium()).text_color(hex(t.muted)).child("Add bots to this chat"));
            let mut list = div().flex().flex_col();
            if bots.is_empty() {
                list = list.child(div().px_2().py_1p5().opacity(0.5).child("No other bots"));
            }
            for bot in &bots {
                let picked = group.add_picked.contains(&bot.bot_id);
                let id = bot.bot_id.clone();
                list = list.child(
                    div()
                        .id(SharedString::from(format!("group-add-{}", bot.bot_id)))
                        .relative()
                        .flex()
                        .flex_row()
                        .gap_2()
                        .items_center()
                        .py_1p5()
                        .pl(zpx(32.))
                        .pr_2()
                        .rounded(zpx(theme::RADIUS_MD))
                        .cursor_pointer()
                        .hover(|s| s.bg(hex(t.bg_hover)))
                        .when(picked, |d| {
                            d.child(div().absolute().left_2().size(zpx(14.)).flex().items_center().justify_center().child(icon("check").size(zpx(16.))))
                        })
                        .child(crate::assets::bot_record_avatar(bot, 16., hex(t.text), hex(t.bg_panel)))
                        .child(div().min_w_0().overflow_hidden().whitespace_nowrap().text_ellipsis().font_weight(crate::theme::medium()).child(match bot.emoji.as_deref().filter(|e| !e.is_empty()) {
                            Some(emoji) => format!("{emoji} {}", bot.name),
                            None => bot.name.clone(),
                        }))
                        .child(div().ml_auto().flex_none().text_size(zpx(11.)).text_color(hex(t.muted)).child(bot.harness.clone().unwrap_or_default()))
                        .on_click(cx.listener(move |this, _, _, cx| {
                            if let Some(group) = this.group.as_mut() {
                                if let Some(ix) = group.add_picked.iter().position(|b| *b == id) {
                                    group.add_picked.remove(ix);
                                } else {
                                    group.add_picked.push(id.clone());
                                }
                            }
                            cx.notify();
                        })),
                );
            }
            let n = group.add_picked.len();
            let disabled = n == 0 || group.adding;
            menu = menu.child(list).child(div().h(px(1.)).mx(zpx(-4.)).my_1().bg(hex(t.line))).child(
                div()
                    .id("group-add-confirm")
                    .px_2()
                    .py_1p5()
                    .rounded(zpx(theme::RADIUS_MD))
                    .child(if n > 1 { format!("Add {n} bots") } else { "Add bot".to_string() })
                    .when(disabled, |d| d.opacity(0.5))
                    .when(!disabled, |d| d.cursor_pointer().hover(|s| s.bg(hex(t.bg_hover))).on_click(cx.listener(|this, _, _, cx| this.add_bots(cx)))),
            );
            column = column.child(menu);
        }
        Some(column.into_any_element())
    }

    fn render_group_composer(&self, team: &Team, t: &Tokens, window: &mut Window, cx: &mut Context<Self>) -> AnyElement {
        let Some(group) = self.group.as_ref() else { return div().into_any_element() };
        let (text, _) = self.group_text(cx);
        let mut column = div().flex().flex_col().gap_1p5();
        if let Some(error) = &group.post_error {
            column = column.child(crate::controls::alert(true, None, error.clone(), cx));
        }
        if let Some((_, candidates)) = self.mention_list(cx) {
            let pickable = Self::pickable_count(&candidates);
            let active = group.mention_ix.min(pickable.saturating_sub(1));
            let mut menu = div()
                .id("team-mention-menu")
                .max_h(zpx(192.))
                .overflow_y_scroll()
                .p_1()
                .rounded(zpx(theme::RADIUS_XL))
                .border_1()
                .border_color(hex(t.line))
                .bg(hex(t.bg_raised))
                .shadow(theme::shadow_lg())
                .flex()
                .flex_col();
            for (ix, party) in candidates.iter().enumerate() {
                let unavailable = group_model::mention_unavailable_reason(party);
                let name = party.name.clone();
                let available = unavailable.is_none();
                menu = menu.child(
                    div()
                        .id(SharedString::from(format!("mention-{}", party.name)))
                        .flex()
                        .flex_row()
                        .gap_1p5()
                        .items_center()
                        .px_2()
                        .py_1()
                        .rounded(zpx(theme::RADIUS_LG))
                        .t_xs()
                        .when(!available, |d| d.opacity(0.6).cursor_not_allowed())
                        .when(available && ix == active, |d| d.bg(hex(t.bg_hover)).text_color(hex(t.text)))
                        .when(available && ix != active, |d| d.hover(|s| s.bg(hex(t.bg_hover).opacity(0.6))))
                        .when(available, |d| {
                            d.cursor_pointer().on_click(cx.listener(move |this, _, window, cx| this.pick_mention(name.clone(), window, cx)))
                        })
                        .child(crate::assets::harness_mark(&party.agent_id, 13., hex(t.text), hex(t.bg_panel)))
                        .child(div().min_w_0().overflow_hidden().whitespace_nowrap().text_ellipsis().font_weight(crate::theme::medium()).child(party.name.clone()))
                        .children(party_badges(party, t))
                        .children(unavailable.as_ref().map(|reason| {
                            div()
                                .min_w_0()
                                .overflow_hidden()
                                .whitespace_nowrap()
                                .text_ellipsis()
                                .text_size(zpx(11.))
                                .text_color(hex(if party.status == "failed" { t.danger } else { t.muted }))
                                .child(reason.clone())
                        }))
                        .child(div().flex_1())
                        .child(div().flex_none().text_size(zpx(11.)).text_color(hex(t.muted)).child(if available {
                            format!("{} · {}", party.agent_id, party.status)
                        } else {
                            party.agent_id.clone()
                        })),
                );
            }
            column = column.child(menu.scrollbars());
        }
        let focused = gpui::Focusable::focus_handle(group.composer.read(cx), cx).is_focused(window);
        let mut field = div()
            .flex()
            .flex_row()
            .flex_wrap()
            .gap_1()
            .items_center()
            .px_2()
            .py_1p5()
            .rounded(zpx(theme::RADIUS_MD))
            .border_1()
            .border_color(if focused { crate::composer_view::composer_focus(cx) } else { hex(t.line) })
            .bg(hex(t.bg_field))
            .shadow(theme::shadow_2xs());
        for name in &group.mentions {
            // `Badge variant="secondary" className="rounded-sm px-1.5 py-0 text-[11px] font-medium"`.
            field = field.child(
                div()
                    .flex_none()
                    .px_1p5()
                    .rounded(zpx(theme::RADIUS_SM))
                    .border_1()
                    .border_color(hex(t.line_soft))
                    .bg(hex(t.bg_hover))
                    .text_color(hex(t.text))
                    .text_size(zpx(11.))
                    .font_weight(crate::theme::medium())
                    .child(format!("@{name}")),
            );
        }
        field = field.child(
            div()
                .flex_1()
                .min_w(zpx(96.))
                .capture_action(cx.listener(|this, action: &Enter, window, cx| this.on_group_enter(action, window, cx)))
                .capture_action(cx.listener(|this, _: &Escape, _, cx| this.on_group_escape(cx)))
                .capture_action(cx.listener(|this, _: &MoveUp, _, cx| this.on_group_arrow(true, cx)))
                .capture_action(cx.listener(|this, _: &MoveDown, _, cx| this.on_group_arrow(false, cx)))
                .capture_action(cx.listener(|this, _: &IndentInline, window, cx| this.on_group_tab(window, cx)))
                .on_key_down(cx.listener(|this, event: &KeyDownEvent, _, cx| this.on_group_key_down(event, cx)))
                .child(Textarea::new(&group.composer).appearance(false).t_xs().line_height(zpx(16.))),
        );
        column = column.child(field).child(
            div()
                .flex()
                .flex_row()
                .gap_2()
                .items_center()
                .justify_between()
                .child(div().min_w_0().overflow_hidden().whitespace_nowrap().text_ellipsis().text_size(zpx(11.)).text_color(hex(t.muted)).child(group_model::handlers_hint(&group.mentions)))
                .child(
                    Button::new("team-send")
                        .xs()
                        .label("Send")
                        .disabled(text.trim().is_empty() || group.sending)
                        .on_click(cx.listener(|this, _, window, cx| this.post_to_team(window, cx))),
                ),
        );
        let _ = team;
        column.into_any_element()
    }

    pub(crate) fn render_group_page(&mut self, window: &mut Window, cx: &mut Context<Self>) -> AnyElement {
        let t = theme::active(cx);
        let Some(team) = self.group_team().cloned() else {
            // The team is gone (`section = 'agent'`): back to the chat page.
            self.sidebar_ui.page = Page::Chat;
            return div().flex_1().into_any_element();
        };
        let caps = self.caps();
        let parties = team_parties_in_order(&self.sidebar.parties, &team.team_id);
        let rows = group_model::group_rows(&team, &parties, &self.sidebar.team_messages);
        let ended = team.ended_at.is_some();
        let title = self.sidebar.team_groups.iter().find(|g| g.team.team_id == team.team_id).map(|g| g.title.clone()).unwrap_or_else(|| {
            crate::sidebar::team_group_title(&team.team_id, &parties, &self.sidebar.state.group_titles, &self.sidebar.group_auto_titles)
        });

        // Header: avatars, title, Add bots; the roster; the loop-held line and errors.
        let mut cluster = div().flex().flex_row().flex_none().items_center();
        for (ix, party) in parties.iter().take(3).enumerate() {
            cluster = cluster.child(
                // `ring-2 ring-background`: a ring drawn outside the avatar, so it takes no layout space.
                div()
                    .relative()
                    .when(ix > 0, |d| d.ml(zpx(-8.)))
                    .child(div().absolute().top(zpx(-2.)).left(zpx(-2.)).size(zpx(28.)).rounded(zpx(28. * 0.3)).bg(hex(t.bg_canvas)))
                    .child(crate::assets::party_avatar(self.sidebar.bot(&party.bot_id), &party.bot_id, &party.agent_id, 24., hex(t.text), hex(t.bg_panel))),
            );
        }
        if parties.len() > 3 {
            cluster = cluster.child(div().ml(zpx(-4.)).px_1().rounded_full().bg(hex(t.bg_panel)).text_size(zpx(10.)).font_weight(crate::theme::medium()).font_features(theme::tabular_nums()).text_color(hex(t.muted)).child(format!("+{}", parties.len() - 3)));
        }
        let mut roster = div().flex().flex_row().flex_wrap().gap_1p5();
        for party in &parties {
            roster = roster.child(self.party_chip(party, ended, &t, cx));
        }
        let status_error = self.group.as_ref().and_then(|g| g.status_error.clone());
        let header = div()
            .flex_none()
            .px_4()
            .py_2p5()
            .flex()
            .flex_col()
            .gap_2()
            .border_b_1()
            .border_color(hex(t.line_soft))
            .child(
                // `app-drag`: the avatars-and-title row moves the window.
                div()
                    .flex()
                    .flex_row()
                    .gap_2p5()
                    .items_center()
                    .min_w_0()
                    .on_mouse_down(gpui::MouseButton::Left, crate::sidebar_view::titlebar_mouse_down)
                    .child(cluster)
                    .child(div().flex_1().min_w_0().overflow_hidden().whitespace_nowrap().text_ellipsis().t_sm().font_weight(gpui::FontWeight::SEMIBOLD).child(title))
                    .children(self.render_add_bots(&team, &parties, &t, cx)),
            )
            .child(roster)
            .when(team.loop_held, |d| d.child(div().text_size(zpx(11.)).text_color(hex(t.muted)).child("Member-to-member messages are paused until the leader acts.")))
            .children(status_error.map(|e| crate::controls::alert(true, None, e, cx)));

        // Messages.
        let last_sequence = rows.last().map(|r| r.message.sequence);
        let scroll = match self.group.as_mut() {
            Some(g) => {
                let gap = g.scroll.max_offset().y + g.scroll.offset().y;
                // Back at the bottom, or a new message while within 48px of it.
                if gap < px(1.) || (g.last_sequence != last_sequence && gap < zpx(48.)) {
                    g.follow = true;
                }
                g.last_sequence = last_sequence;
                if g.follow {
                    g.scroll.scroll_to_bottom();
                }
                g.scroll.clone()
            }
            None => ScrollHandle::new(),
        };
        let mut list = div().w_full().max_w(zpx(768.)).mx_auto().px(zpx(24.)).py_6().flex().flex_col();
        for (ix, row) in rows.iter().enumerate() {
            list = list.child(self.render_group_message(row, ix == 0, &parties, &t, cx));
        }
        let messages = div()
            .id("group-message-list")
            .flex_1()
            .min_h_0()
            .overflow_y_scroll()
            .track_scroll(&scroll)
            .on_scroll(cx.listener(|this, event: &gpui::ScrollEvent, window, _| {
                if event.delta.pixel_delta(window.line_height()).y > px(0.) {
                    if let Some(g) = this.group.as_mut() {
                        g.follow = false;
                    }
                }
            }))
            .when(rows.is_empty(), |d| {
                d.child(div().py_10().text_center().t_sm().text_color(hex(t.muted)).child("No messages yet. Post below to start the team."))
            })
            .child(list);

        // Live activity of working parties.
        let working: Vec<&Party> = parties.iter().filter(|p| p.status == "working").collect();
        let live = (!working.is_empty()).then(|| {
            let activity = self.group.as_ref().map(|g| g.live_activity.clone()).unwrap_or_default();
            let mut ul = div().w_full().max_w(zpx(752.)).mx_auto().px(zpx(16.)).pb_2().flex().flex_col().gap_1().flex_none();
            for party in working {
                let what = party.thread_id.as_ref().and_then(|id| activity.get(id)).cloned().unwrap_or_else(|| "Working".into());
                ul = ul.child(
                    div()
                        .flex()
                        .flex_row()
                        .gap_1p5()
                        .items_center()
                        .min_w_0()
                        .text_size(zpx(11.))
                        .text_color(hex(t.muted))
                        .child({
                            // `PartyAvatar running`.
                            let motion = self.avatar_motion(format!("av-live-{}", party.name), true, false);
                            crate::assets::party_avatar_motion(self.sidebar.bot(&party.bot_id), &party.bot_id, &party.agent_id, 16., hex(t.text), hex(t.bg_panel), &motion, cx.reduce_motion())
                        })
                        .child(
                            div()
                                .min_w_0()
                                .overflow_hidden()
                                .whitespace_nowrap()
                                .text_ellipsis()
                                .child(div().flex().flex_row().child(div().font_weight(crate::theme::medium()).child(party.name.clone())).child(format!(" · {what}"))),
                        ),
                );
            }
            ul
        });

        let footer = if ended {
            Some(div().text_size(zpx(11.)).text_color(hex(t.muted)).child("This team has ended.").into_any_element())
        } else if caps.team_post {
            Some(self.render_group_composer(&team, &t, window, cx))
        } else {
            None
        };
        div()
            .id("group-chat-view")
            .flex_1()
            .min_w_0()
            .h_full()
            .flex()
            .flex_col()
            .bg(hex(t.bg_canvas))
            .child(header)
            .child(messages.scrollbars_tracked(&scroll))
            .children(live)
            .children(footer.map(|f| {
                div().flex_none().border_t_1().border_color(hex(t.line_soft)).py_3().child(div().w_full().max_w(zpx(752.)).mx_auto().px(zpx(16.)).child(f))
            }))
            .into_any_element()
    }

    fn render_group_message(&mut self, row: &group_model::GroupRow, first: bool, parties: &[Party], t: &Tokens, cx: &mut Context<Self>) -> AnyElement {
        let message = &row.message;
        let body = self.group_markdown(&message.message_id, &message.body, cx);
        // `MessageResponse`: Streamdown's typography at the row's `text-sm`; the message is an `li`,
        // so its lists get `[li_&]:pl-6`.
        let style = crate::code_view::text_view_style(14., 24., cx);
        let style = if group_model::kind_of(message) == "assignment" { style.with_foreground(hex(t.muted)) } else { style };
        let body = body.map(|state| TextView::new(&state).style(style).selectable(true).into_any_element()).unwrap_or_else(|| div().child(message.body.clone()).into_any_element());
        let mut meta = div().flex().flex_row().gap_2().items_center().min_w_0();
        if let Some(label) = row.kind_label {
            meta = meta.child(div().flex_none().px_1p5().rounded_sm().bg(hex(t.bg_panel)).text_size(zpx(11.)).text_color(hex(t.muted)).child(label));
        }
        if !row.targets.is_empty() {
            meta = meta.child(
                div()
                    .flex()
                    .flex_row()
                    .gap_1()
                    .items_center()
                    .min_w_0()
                    .t_xs()
                    .text_color(hex(t.muted))
                    .child(icon("chevron-right").size(zpx(14.)))
                    .child(div().min_w_0().overflow_hidden().whitespace_nowrap().text_ellipsis().child(row.targets.join(", "))),
            );
        }
        let iso = message.created_at.clone();
        meta = meta.child(
            div()
                .id(SharedString::from(format!("group-time-{}", message.message_id)))
                .flex_none()
                .text_size(zpx(11.))
                .text_color(hex(t.muted))
                .font_features(theme::tabular_nums())
                .tooltip(move |window, cx| gpui_component::tooltip::Tooltip::new(iso.clone()).build(window, cx))
                .child(format_time(&message.created_at)),
        );
        let pending = row.pending.clone().map(|p| div().mt_1().text_size(zpx(11.)).text_color(hex(t.muted)).child(p));
        if row.from_user {
            return div()
                .flex()
                .flex_col()
                .items_end()
                .min_w_0()
                .mt(zpx(if row.continued { 4. } else if first { 0. } else { 16. }))
                .when(!row.continued, |d| {
                    d.child(div().mb_1().flex().flex_row().gap_2().items_center().child(div().t_sm().font_weight(gpui::FontWeight::SEMIBOLD).child("You")).child(meta))
                })
                .child(div().max_w(gpui::relative(0.7)).min_w_0().rounded(zpx(16.)).rounded_tr(zpx(theme::RADIUS_SM)).bg(hex(t.bg_panel)).px(zpx(14.)).py_2().t_sm().child(body))
                .children(pending)
                .into_any_element();
        }
        let party = group_model::party_of(&message.from, parties);
        let assignment = group_model::kind_of(message) == "assignment";
        div()
            .min_w_0()
            .mt(zpx(if row.continued { 4. } else if first { 0. } else { 20. }))
            .when(!row.continued, |d| {
                d.child(
                    div()
                        .mb_1p5()
                        .flex()
                        .flex_row()
                        .gap_2()
                        .items_center()
                        .min_w_0()
                        .children(party.map(|p| crate::assets::party_avatar(self.sidebar.bot(&p.bot_id), &p.bot_id, &p.agent_id, 28., hex(t.text), hex(t.bg_panel))))
                        .child(div().min_w_0().overflow_hidden().whitespace_nowrap().text_ellipsis().t_sm().font_weight(gpui::FontWeight::SEMIBOLD).child(row.sender.clone()))
                        .when(message.from == "leader", |d| d.child(badge("leader", false, t)))
                        .child(meta),
                )
            })
            .child(
                div()
                    .min_w_0()
                    .t_sm()
                    .when(assignment, |d| d.mt_1().rounded(zpx(theme::RADIUS_MD)).border_1().border_color(hex(t.line_soft)).bg(hex(t.bg_panel).opacity(0.4)).px_3().py_2().text_color(hex(t.muted)))
                    .child(body),
            )
            .children(pending)
            .into_any_element()
    }

    /// The crew pill (`conversation-crew-pill`): the selected chat's running team and its live members.
    pub(crate) fn crew_pill(&self, cx: &mut Context<Self>) -> Option<AnyElement> {
        if !self.caps().group_chat {
            return None;
        }
        let selected = self.selected.as_deref()?;
        let team = group_model::open_team_of_thread(&self.sidebar.teams, &self.sidebar.parties, selected)?;
        let n = group_model::live_worker_count(&self.sidebar.parties, &team.team_id);
        if n == 0 {
            return None;
        }
        let team_id = team.team_id.clone();
        Some(
            Button::new("conversation-crew-pill")
                .outline()
                .sm()
                .icon(icon("workflow"))
                .label(format!("{n} member{}", if n == 1 { "" } else { "s" }))
                .on_click(cx.listener(move |this, _, window, cx| this.open_group(team_id.clone(), window, cx)))
                .into_any_element(),
        )
    }
}

/// `PartyBadges`: "leader" and "temporary".
fn party_badges(party: &Party, t: &Tokens) -> Vec<AnyElement> {
    let mut out = Vec::new();
    if party.role == "leader" {
        out.push(badge("leader", false, t));
    }
    if party.temporary {
        out.push(badge("temporary", true, t));
    }
    out
}

/// `Badge variant="secondary|outline" className="rounded-sm px-1 py-0 text-[10px] font-normal"`.
fn badge(label: &str, outline: bool, t: &Tokens) -> AnyElement {
    div()
        .flex_none()
        .px_1()
        .rounded(zpx(theme::RADIUS_SM))
        .border_1()
        .text_size(zpx(10.))
        .whitespace_nowrap()
        .when(outline, |d| d.border_color(hex(t.line)).bg(hex(t.bg_raised)).text_color(hex(t.muted)))
        .when(!outline, |d| d.border_color(hex(t.line_soft)).bg(hex(t.bg_hover)).text_color(hex(t.text)))
        .child(label.to_string())
        .into_any_element()
}

/// `PartyProfile` (the hover card on a member's name), without the memory lines.
fn party_profile(party: &Party, bot: Option<&noop_client::protocol::Bot>, memory: &[crate::memory_model::MemoryEntry], t: &Tokens) -> AnyElement {
    let charter = bot.map(|b| b.charter.trim().to_string()).filter(|c| !c.is_empty());
    let mut caps = div().flex().flex_row().flex_wrap().gap_1();
    for cap in bot.map(|b| b.capabilities.clone()).unwrap_or_default() {
        caps = caps.child(
            div()
                .flex_none()
                .px_1p5()
                .rounded(zpx(theme::RADIUS_SM))
                .border_1()
                .border_color(hex(t.line_soft))
                .bg(hex(t.bg_hover))
                .text_color(hex(t.text))
                .text_size(zpx(10.))
                .child(cap),
        );
    }
    div()
        .w(zpx(288.))
        .t_xs()
        .flex()
        .flex_col()
        .gap_1()
        .child(div().flex().flex_row().gap_1p5().items_center().child(div().font_weight(gpui::FontWeight::SEMIBOLD).child(party.name.clone())).children(party_badges(party, t)))
        .children(charter.map(|c| div().text_size(zpx(11.)).line_clamp(3).text_ellipsis().child(c)))
        .child(caps)
        .children(crate::memory_view::party_memory(memory, t))
        .children(party.last_error.clone().filter(|e| !e.is_empty()).map(|e| div().text_size(zpx(11.)).line_clamp(3).text_ellipsis().text_color(hex(t.danger)).child(e)))
        .into_any_element()
}

/// `PendingTeamMessages` state: expanded rows, the row being steered or deleted, and the error.
#[derive(Default)]
pub struct NoticesUi {
    pub expanded: std::collections::HashSet<String>,
    pub pending_id: Option<String>,
    pub error: Option<String>,
}

impl NoopApp {
    /// Steer (`orchestration/steer-pending-message`) or delete (`orchestration/drop-pending-message`)
    /// one undelivered team message for `party`.
    pub fn run_pending_message(&mut self, method: &'static str, message_id: String, party: String, cx: &mut Context<Self>) {
        self.team_notices.pending_id = Some(message_id.clone());
        self.team_notices.error = None;
        let host = self.host.clone();
        cx.notify();
        let task = cx.spawn(async move |this, cx| {
            let result = host.request(method, json!({ "messageId": message_id, "party": party })).await;
            let _ = this.update(cx, |this, cx| {
                this.team_notices.pending_id = None;
                match result {
                    Ok(_) => this.load_sidebar(cx),
                    Err(error) => this.team_notices.error = Some(group_model::pending_error_text(&format!("{error:#}"))),
                }
                cx.notify();
            });
        });
        self._tasks.push(task);
    }

    /// `PendingTeamMessages` over the composer of a live party's chat.
    pub(crate) fn render_team_notices(&self, cx: &mut Context<Self>) -> Option<AnyElement> {
        let selected = self.selected.as_deref()?;
        let party = group_model::live_party_of_thread(&self.sidebar.teams, &self.sidebar.parties, selected)?.clone();
        let messages = group_model::pending_messages_for(&self.sidebar.team_messages, &party);
        let notices = &self.team_notices;
        if messages.is_empty() && notices.error.is_none() {
            return None;
        }
        let t = theme::active(cx);
        let caps = self.caps();
        let parties = team_parties_in_order(&self.sidebar.parties, &party.team_id);
        let address = group_model::party_address(&party).to_string();
        let can_steer = self.is_active() && self.chat.meta.can_steer && caps.team_pending_messages;
        let mut list = div()
            .id("team-pending-messages")
            .mx_2()
            .max_h(zpx(240.))
            .overflow_y_scroll()
            .rounded_t(zpx(theme::RADIUS_XL))
            .border_1()
            .border_b_0()
            .border_color(hex(t.line_composer))
            .bg(hex(t.bg_panel).opacity(0.7))
            .px_2p5()
            .py_1()
            .flex()
            .flex_col();
        // `divide-y divide-border-subtle`: a line above every row but the first.
        let mut rows = 0usize;
        let divided = |d: gpui::Div, rows: &mut usize| {
            *rows += 1;
            d.when(*rows > 1, |d| d.border_t_1().border_color(hex(t.line_soft)))
        };
        if let Some(error) = &notices.error {
            list = list.child(
                divided(div(), &mut rows).flex().flex_row().gap_2().items_center().py_1p5().t_xs().text_color(hex(t.danger)).child(div().flex_1().min_w_0().child(error.clone())).child(
                    Button::new("team-pending-dismiss").ghost().icon_xs().size(zpx(22.)).rounded(zpx(theme::RADIUS_MD)).icon(icon("close")).icon_size(14.).on_click(cx.listener(|this, _, _, cx| {
                        this.team_notices.error = None;
                        cx.notify();
                    })),
                ),
            );
        }
        if !messages.is_empty() {
            if let Some(until) = party.limited_until.as_deref().filter(|u| !u.is_empty()) {
                let text = match parse_iso_ms(until) {
                    Some(ms) => format!("Held until the usage limit resets ({})", format_reset(ms)),
                    None => "Held until the usage limit resets".into(),
                };
                list = list.child(divided(div(), &mut rows).py_1p5().t_xs().text_color(hex(t.muted)).child(text));
            }
        }
        let busy = notices.pending_id.is_some();
        for message in messages {
            let id = message.message_id.clone();
            let sender = crate::sidebar::team_sender_name(&message.from, &parties);
            let first_line = message.body.split('\n').next().unwrap_or("").to_string();
            let long = message.body.encode_utf16().count() > 140 || message.body.contains('\n');
            let expanded = notices.expanded.contains(&id);
            let mut row = div()
                .flex()
                .flex_row()
                .gap_2()
                .items_center()
                .min_w_0()
                .child(div().flex_none().text_color(hex(t.muted)).child(icon("inbox").size(zpx(14.))))
                .child(div().flex_none().font_weight(crate::theme::medium()).child(sender.clone()))
                .child(div().flex_none().text_color(hex(t.muted)).child(group_model::kind_of(&message).to_string()))
                .child({
                    let body = message.body.clone();
                    div()
                        .id(SharedString::from(format!("team-pending-text-{id}")))
                        .flex_1()
                        .min_w_0()
                        .overflow_hidden()
                        .whitespace_nowrap()
                        .text_ellipsis()
                        .t_sm()
                        .tooltip(move |window, cx| gpui_component::tooltip::Tooltip::new(body.clone()).build(window, cx))
                        .child(first_line)
                })
                .child(div().flex_none().text_size(zpx(11.)).text_color(hex(t.muted)).child("Not delivered yet"));
            if long {
                let id = id.clone();
                row = row.child(
                    Button::new(SharedString::from(format!("team-pending-expand-{id}")))
                        .ghost()
                        .icon_xs()
                        .size(zpx(22.))
                        .rounded(zpx(theme::RADIUS_MD))
                        .icon(icon(if expanded { "chevron-up" } else { "chevron-down" }))
                        .icon_size(14.)
                        .on_click(cx.listener(move |this, _, _, cx| {
                            if !this.team_notices.expanded.remove(&id) {
                                this.team_notices.expanded.insert(id.clone());
                            }
                            cx.notify();
                        })),
                );
            }
            if can_steer {
                let (id, party) = (id.clone(), address.clone());
                let steering = notices.pending_id.as_deref() == Some(id.as_str());
                row = row.child(
                    Button::new(SharedString::from(format!("team-pending-steer-{id}")))
                        .ghost()
                        .xs()
                        .t_xs()
                        .px(zpx(6.))
                        .gap_1()
                        .rounded(zpx(theme::RADIUS_MD))
                        .icon(icon("corner-down-right"))
                        .icon_size(14.)
                        .label(if steering { "Steering…" } else { "Steer" })
                        .tooltip("Deliver this message into the running turn")
                        .disabled(busy)
                        .on_click(cx.listener(move |this, _, _, cx| {
                            this.run_pending_message("orchestration/steer-pending-message", id.clone(), party.clone(), cx)
                        })),
                );
            }
            if caps.team_pending_messages {
                let (id, party) = (id.clone(), address.clone());
                let whose = if message.from == "user" { "Your".to_string() } else { format!("{sender}'s") };
                row = row.child(
                    Button::new(SharedString::from(format!("team-pending-delete-{id}")))
                        .ghost()
                        .icon_xs()
                        .size(zpx(26.))
                        .rounded(zpx(theme::RADIUS_MD))
                        .icon(icon("trash-2"))
                        .icon_size(14.)
                        .tooltip("Delete")
                        .disabled(busy)
                        .on_click(cx.listener(move |this, _, _, cx| {
                            this.sidebar_ui.confirm = Some(Confirm {
                                title: "Delete undelivered message?".into(),
                                body: format!(
                                    "{whose} message will not be delivered to this chat. If it gave this chat its task, the task is cleared too."
                                ),
                                button: "Delete message",
                                danger: true,
                                action: Confirmed::DropPending { message_id: id.clone(), party: party.clone() },
                            });
                            cx.notify();
                        })),
                );
            }
            let mut item = divided(div(), &mut rows).py_1p5().t_xs().child(row);
            if expanded {
                item = item.child(
                    div()
                        .id(SharedString::from(format!("team-pending-body-{id}")))
                        .mt_1p5()
                        .max_h(zpx(192.))
                        .overflow_y_scroll()
                        .pl(zpx(22.))
                        .t_xs()
                        .line_height(gpui::relative(1.625))
                        .text_color(hex(t.text))
                        .child(message.body.clone())
                        .scrollbars(),
                );
            }
            list = list.child(item);
        }
        Some(list.scrollbars().into_any_element())
    }
}

/// `useTeamMemberRequests`: in a leader chat, the pending approvals and questions of the team's
/// live members. Each member thread's side events are read once (`events/read` metadataOnly),
/// then followed with a watch from that cursor; an entry leaves when it is no longer pending.
#[derive(Default)]
pub struct MemberRequests {
    /// The member threads followed, in roster order.
    pub threads: Vec<String>,
    /// Thread id → member name.
    pub names: HashMap<String, String>,
    pub approvals: Vec<noop_client::protocol::Approval>,
    pub user_inputs: Vec<noop_client::protocol::UserInputRequest>,
    /// The strip's error (a failed answer).
    pub error: Option<String>,
    watches: Vec<noop_client::host::ThreadWatch>,
    _tasks: Vec<gpui::Task<()>>,
}

impl MemberRequests {
    fn apply(&mut self, events: Vec<noop_client::protocol::ProtocolEvent>) {
        use noop_client::protocol::EventPayload;
        for event in events {
            match event.event {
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
                _ => {}
            }
        }
    }

    pub fn pending_approvals(&self) -> Vec<&noop_client::protocol::Approval> {
        self.approvals.iter().filter(|a| a.status == "pending").collect()
    }

    pub fn pending_user_inputs(&self) -> Vec<&noop_client::protocol::UserInputRequest> {
        self.user_inputs.iter().filter(|r| r.status == "pending").collect()
    }

    /// `memberName`.
    pub fn member_name(&self, thread_id: &str) -> String {
        self.names.get(thread_id).cloned().unwrap_or_else(|| "Member".into())
    }
}

impl NoopApp {
    /// `teamMembersOfLeader`: the live members (with a thread) of the team the selected chat leads.
    fn leader_members(&self) -> Vec<(String, String)> {
        let Some(selected) = self.selected.as_deref() else { return Vec::new() };
        let Some(party) = group_model::live_party_of_thread(&self.sidebar.teams, &self.sidebar.parties, selected) else {
            return Vec::new();
        };
        if party.role != "leader" {
            return Vec::new();
        }
        self.sidebar
            .parties
            .iter()
            .filter(|p| p.team_id == party.team_id && p.role == "member" && p.status != "stopped" && p.status != "failed")
            .filter_map(|p| Some((p.thread_id.clone()?, p.name.clone())))
            .collect()
    }

    /// Follows the selected leader chat's member threads; called when the selection or the
    /// sidebar's teams change. Changing the set starts over, as the TS hook's effect does.
    pub fn sync_member_requests(&mut self, cx: &mut Context<Self>) {
        let members = self.leader_members();
        let threads: Vec<String> = members.iter().map(|(t, _)| t.clone()).collect();
        self.member_requests.names = members.into_iter().collect();
        if threads == self.member_requests.threads {
            return;
        }
        let names = std::mem::take(&mut self.member_requests.names);
        self.member_requests = MemberRequests { threads: threads.clone(), names, ..Default::default() };
        let mut tasks = Vec::new();
        for thread_id in threads {
            let host = self.host.clone();
            tasks.push(cx.spawn(async move |this, cx| {
                let Ok((cursor, events)) = host.read_side_events(&thread_id).await else { return };
                if this.update(cx, |this, cx| {
                    this.member_requests.apply(events);
                    cx.notify();
                }).is_err() {
                    return;
                }
                let Ok(watch) = host.watch_thread(&thread_id, Some(&cursor)).await else { return };
                let updates = watch.updates.clone();
                if this.update(cx, |this, _| this.member_requests.watches.push(watch)).is_err() {
                    return;
                }
                while let Ok(update) = updates.recv().await {
                    let noop_client::host::WatchUpdate::Batch(batch) = update else { break };
                    if this.update(cx, |this, cx| {
                        this.member_requests.apply(batch.events);
                        cx.notify();
                    }).is_err() {
                        break;
                    }
                }
            }));
        }
        self.member_requests._tasks = tasks;
    }

    /// `MemberRequestsStrip`: each pending member approval and question, under the member's name.
    pub(crate) fn render_member_requests(&mut self, window: &mut Window, cx: &mut Context<Self>) -> Option<AnyElement> {
        let approvals: Vec<noop_client::protocol::Approval> =
            self.member_requests.pending_approvals().into_iter().cloned().collect();
        let inputs: Vec<noop_client::protocol::UserInputRequest> =
            self.member_requests.pending_user_inputs().into_iter().cloned().collect();
        if approvals.is_empty() && inputs.is_empty() {
            return None;
        }
        let t = theme::active(cx);
        let label = |name: String| div().text_size(zpx(11.)).font_weight(crate::theme::medium()).text_color(hex(t.muted)).child(name);
        // `mx-2 mb-2 max-h-80 space-y-2`; each card sits 4px under its member's name.
        let mut strip = div().id("member-requests").mx_2().mb_2().max_h(zpx(320.)).overflow_y_scroll().flex().flex_col().gap_2();
        for approval in &approvals {
            let card = self.render_approval(approval, cx);
            strip = strip.child(div().child(label(self.member_requests.member_name(&approval.thread_id))).child(div().mt_1().child(card)));
        }
        for request in &inputs {
            let card = self.render_user_input(request, window, cx);
            strip = strip.child(div().child(label(self.member_requests.member_name(&request.thread_id))).child(div().mt_1().child(card)));
        }
        if let Some(error) = &self.member_requests.error {
            strip = strip.child(div().t_xs().text_color(hex(t.danger)).child(error.clone()));
        }
        Some(strip.scrollbars().into_any_element())
    }
}

/// Folds one watched event into a member's latest turn: a newer turn replaces it, the same
/// turn's status and items are upserted.
fn apply_live_event(turn: &mut Option<noop_client::protocol::Turn>, event: noop_client::protocol::EventPayload) {
    use noop_client::protocol::{EventPayload, Turn};
    match event {
        EventPayload::TurnChanged { turn: next } => match turn.as_mut().filter(|t| t.turn_id == next.turn_id) {
            Some(current) => {
                current.status = next.status;
                current.error = next.error;
                current.started_at = next.started_at.or(current.started_at.take());
                current.completed_at = next.completed_at.or(current.completed_at.take());
                for item in next.items {
                    match current.items.iter_mut().find(|i| i.item_id == item.item_id) {
                        Some(existing) => *existing = item,
                        None => current.items.push(item),
                    }
                }
            }
            None => *turn = Some(next),
        },
        EventPayload::ItemChanged { item } => {
            let current = match turn.as_mut().filter(|t| t.turn_id == item.turn_id) {
                Some(current) => current,
                None => turn.insert(Turn { turn_id: item.turn_id.clone(), status: "inProgress".into(), ..Default::default() }),
            };
            match current.items.iter_mut().find(|i| i.item_id == item.item_id) {
                Some(existing) => *existing = item,
                None => current.items.push(item),
            }
        }
        _ => {}
    }
}
