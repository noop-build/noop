//! The Bots page (Desktop `BotsPage.tsx`: the card grid and a bot's profile) and the bot
//! editor (`BotEditorDialog.tsx`), opened from the page and from the sidebar's "New bot",
//! "New bot in section" and "Edit bot". The model is `bots_model.rs`. Everything that writes
//! is gated by the `bot_edit` capability.

use crate::theme::zpx;
use crate::controls::{TsButton as _, TsInput as _};
use crate::controls::Switch;
use gpui::{
    Focusable as _,
    AnyElement, AppContext as _, Context, Entity, InteractiveElement as _, IntoElement, ParentElement as _, SharedString,
    StatefulInteractiveElement as _, Styled as _, Subscription, Window, div, prelude::FluentBuilder as _, };
use gpui_component::{
    Disableable as _, Sizable as _,
    button::{Button, ButtonVariants as _},
    input::{Enter, Input, InputEvent, InputState, Textarea, TextareaState},
    menu::{DropdownMenu as _, PopupMenuItem},
};
use std::rc::Rc;

use noop_client::protocol::{Bot, BotTemplate};
use serde_json::{Value, json};

use crate::{
    NoopApp,
    assets::{harness_mark, icon},
    bots_model::{self as model, BotForm, BOT_AVATAR_PALETTES},
    sidebar::BotTarget,
    sidebar_view::{Confirm, Confirmed, Page},
    theme::{self, Tokens, hex},
};

/// The Bots page's own state.
#[derive(Default)]
pub struct BotsUi {
    /// The bot whose profile shows; none = the card grid.
    pub detail: Option<String>,
    pub editor: Option<BotEditor>,
    /// A failed Recruitable toggle or delete.
    pub error: Option<String>,
    /// The "About you" view (USER.md), with `memory`.
    pub about_you: bool,
    /// The profile shows its Memory tab instead of Profile.
    pub memory_tab: bool,
}

/// Where a created bot goes next.
#[derive(Clone, Debug, PartialEq)]
pub enum CreatedFrom {
    /// The Bots page: open its profile.
    Page,
    /// The sidebar: move it into the section (if any), then start a chat with it.
    Sidebar(Option<String>),
}

pub struct BotEditor {
    pub editing: Option<Bot>,
    pub from: CreatedFrom,
    pub form: BotForm,
    pub host_mcp_servers: bool,
    pub show_errors: bool,
    pub saving: bool,
    pub error: Option<String>,
    pub templates: Vec<BotTemplate>,
    /// Detected agents (`managedAgentIds` on Desktop's daemon host).
    pub agents: Vec<String>,
    /// `models/list` rows of the form's harness, offered as model suggestions (the datalist).
    pub model_suggestions: Vec<crate::composer_model::ModelChoice>,
    suggestions_harness: Option<String>,
    pub name: Entity<InputState>,
    pub charter: Entity<TextareaState>,
    pub intro: Entity<InputState>,
    pub model: Entity<InputState>,
    pub capability: Entity<InputState>,
    _subscriptions: Vec<Subscription>,
}

impl BotEditor {
    fn current_harness(&self) -> Option<&str> {
        self.editing.as_ref().and_then(|b| b.harness.as_deref())
    }

    pub fn errors(&self) -> model::BotFormErrors {
        model::validate_bot_form(&self.form, &self.agents, self.current_harness(), self.editing.is_none())
    }

    /// Harness choices: detected agents, plus the edited bot's harness if it is not detected.
    fn harness_choices(&self) -> Vec<(String, bool)> {
        let mut choices: Vec<(String, bool)> = self.agents.iter().map(|a| (a.clone(), true)).collect();
        if let Some(h) = self.current_harness().filter(|h| !self.agents.iter().any(|a| a == h)) {
            choices.push((h.to_string(), false));
        }
        choices
    }
}

impl NoopApp {
    fn palettes_in_use(&self) -> Vec<String> {
        self.sidebar.bots.iter().map(model::resolve_bot_palette).collect()
    }

    fn shuffled_palette(&self) -> String {
        model::random_bot_palette(&self.palettes_in_use(), rand_unit()).to_string()
    }

    /// Opens the editor: a new bot (`editing` none) or an existing one.
    pub fn open_bot_editor(&mut self, editing: Option<Bot>, from: CreatedFrom, window: &mut Window, cx: &mut Context<Self>) {
        if !self.caps().bot_edit {
            return;
        }
        let form = match &editing {
            Some(bot) => model::bot_form_from_record(bot),
            None => model::empty_bot_form("", Some(&self.shuffled_palette())),
        };
        let host_mcp_servers = editing.as_ref().is_none_or(|b| b.host_mcp_servers != Some(false));
        let name = cx.new(|cx| {
            let mut s = InputState::new(window, cx).placeholder(if editing.is_some() { "e.g. Reviewer" } else { "New bot" });
            s.set_value(form.name.clone(), window, cx);
            s
        });
        let charter = cx.new(|cx| {
            // The placeholder is drawn by the editor (wrapped); the textarea's own does not wrap.
            let mut s = TextareaState::new(window, cx).rows(5);
            s.set_value(form.charter.clone(), window, cx);
            s
        });
        let intro = cx.new(|cx| {
            let mut s = InputState::new(window, cx).placeholder("Good at… or Useful when…");
            s.set_value(form.intro.clone(), window, cx);
            s
        });
        let model_input = cx.new(|cx| {
            let mut s = InputState::new(window, cx).placeholder("Agent default");
            s.set_value(form.model_ref.clone(), window, cx);
            s
        });
        let capability = cx.new(|cx| InputState::new(window, cx));
        let mut subs = Vec::new();
        subs.push(cx.subscribe_in(&name, window, |this, state, event: &InputEvent, window, cx| {
            if matches!(event, InputEvent::Change) {
                let value = state.read(cx).value().to_string();
                // `maxLength={80}`.
                if value.encode_utf16().count() > 80 {
                    let cut: String = value.chars().scan(0, |n, c| { *n += c.len_utf16(); (*n <= 80).then_some(c) }).collect();
                    state.update(cx, |s, cx| s.set_value(cut, window, cx));
                    return;
                }
                if let Some(e) = this.bots_ui.editor.as_mut() {
                    e.form.name = value;
                }
                cx.notify();
            }
        }));
        subs.push(cx.subscribe(&charter, |this, state, event: &InputEvent, cx| {
            if matches!(event, InputEvent::Change) {
                if let Some(e) = this.bots_ui.editor.as_mut() {
                    e.form.charter = state.read(cx).value().to_string();
                }
                cx.notify();
            }
        }));
        subs.push(cx.subscribe(&intro, |this, state, event: &InputEvent, cx| {
            if matches!(event, InputEvent::Change) {
                if let Some(e) = this.bots_ui.editor.as_mut() {
                    e.form.intro = state.read(cx).value().to_string();
                }
                cx.notify();
            }
        }));
        subs.push(cx.subscribe(&model_input, |this, state, event: &InputEvent, cx| {
            if matches!(event, InputEvent::Change) {
                if let Some(e) = this.bots_ui.editor.as_mut() {
                    e.form.model_ref = state.read(cx).value().to_string();
                }
                cx.notify();
            }
        }));
        // Enter, "," or blur commits the capability draft.
        subs.push(cx.subscribe_in(&capability, window, |this, state, event: &InputEvent, window, cx| {
            let value = state.read(cx).value().to_string();
            let commit = match event {
                InputEvent::PressEnter { .. } | InputEvent::Blur => true,
                InputEvent::Change => value.contains(','),
                _ => false,
            };
            if commit {
                this.commit_capability_draft(window, cx);
            }
            cx.notify();
        }));
        self.bots_ui.editor = Some(BotEditor {
            editing,
            from,
            form,
            host_mcp_servers,
            show_errors: false,
            saving: false,
            error: None,
            templates: Vec::new(),
            agents: Vec::new(),
            model_suggestions: Vec::new(),
            suggestions_harness: None,
            name: name.clone(),
            charter,
            intro,
            model: model_input,
            capability,
            _subscriptions: subs,
        });
        name.update(cx, |s, cx| s.focus(window, cx));
        // Templates (create only) and the detected agents; a new bot starts on the first agent.
        let host = self.host.clone();
        let creating = self.bots_ui.editor.as_ref().is_some_and(|e| e.editing.is_none());
        let task = cx.spawn(async move |this, cx| {
            let agents = host.agent_ids().await.unwrap_or_default();
            let templates: Vec<BotTemplate> = if creating {
                host.request("bot/templates", json!({})).await.ok().and_then(|v| serde_json::from_value(v).ok()).unwrap_or_default()
            } else {
                Vec::new()
            };
            let _ = this.update(cx, |this, cx| {
                if let Some(e) = this.bots_ui.editor.as_mut() {
                    if creating && e.form.harness.is_empty() {
                        e.form.harness = agents.first().cloned().unwrap_or_default();
                    }
                    e.agents = agents;
                    e.templates = templates;
                }
                this.load_bot_model_suggestions(cx);
                cx.notify();
            });
        });
        self._tasks.push(task);
        cx.notify();
    }

    fn commit_capability_draft(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(e) = self.bots_ui.editor.as_mut() else { return };
        let draft = e.capability.read(cx).value().to_string();
        if draft.trim().is_empty() {
            return;
        }
        e.form.capabilities = model::add_capabilities(&e.form.capabilities, &draft);
        e.capability.update(cx, |s, cx| s.set_value("", window, cx));
    }

    /// Fills every text input from the form (after a template or Blank).
    fn sync_editor_inputs(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(e) = self.bots_ui.editor.as_ref() else { return };
        let form = e.form.clone();
        e.name.update(cx, |s, cx| s.set_value(form.name.clone(), window, cx));
        e.charter.update(cx, |s, cx| s.set_value(form.charter.clone(), window, cx));
        e.intro.update(cx, |s, cx| s.set_value(form.intro.clone(), window, cx));
        e.model.update(cx, |s, cx| s.set_value(form.model_ref.clone(), window, cx));
        self.load_bot_model_suggestions(cx);
    }

    /// `modelSuggestions`: the model list of the form's harness (capability-gated `models/list`).
    fn load_bot_model_suggestions(&mut self, cx: &mut Context<Self>) {
        if !self.host.capabilities().models_list {
            return;
        }
        let Some(e) = self.bots_ui.editor.as_mut() else { return };
        let harness = e.form.harness.clone();
        if harness.is_empty() || e.suggestions_harness.as_deref() == Some(harness.as_str()) {
            return;
        }
        e.suggestions_harness = Some(harness.clone());
        e.model_suggestions.clear();
        let host = self.host.clone();
        #[cfg(not(target_family = "wasm"))]
        let luna_cap = std::env::var("NOOP_TEST_MODEL_CAP").is_ok_and(|v| v == "luna");
        #[cfg(target_family = "wasm")]
        let luna_cap = false;
        let task = cx.spawn(async move |this, cx| {
            let Ok(result) = host.request("models/list", json!({ "harness": harness })).await else { return };
            let _ = this.update(cx, |this, cx| {
                if let Some(e) = this.bots_ui.editor.as_mut().filter(|e| e.suggestions_harness.as_deref() == Some(harness.as_str())) {
                    e.model_suggestions = crate::composer_model::models_list_choices(&result, &harness, luna_cap);
                    cx.notify();
                }
            });
        });
        self._tasks.push(task);
    }

    pub fn close_bot_editor(&mut self, cx: &mut Context<Self>) {
        if self.bots_ui.editor.as_ref().is_some_and(|e| e.saving) {
            return;
        }
        self.bots_ui.editor = None;
        cx.notify();
    }

    /// `save`: validates, then `bot/create { input }` (a blank name becomes `defaultBotName`)
    /// or `bot/update { botId, patch }` with the changed fields only.
    pub fn save_bot_editor(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.commit_capability_draft(window, cx);
        let Some(e) = self.bots_ui.editor.as_mut() else { return };
        if e.saving {
            return;
        }
        if e.errors().any() {
            e.show_errors = true;
            cx.notify();
            return;
        }
        let editing = e.editing.clone();
        let (form, host_mcp, from) = (e.form.clone(), e.host_mcp_servers, e.from.clone());
        e.saving = true;
        e.error = None;
        cx.notify();
        let host = self.host.clone();
        let task = cx.spawn_in(window, async move |this, cx| {
            let result: anyhow::Result<Option<Bot>> = async {
                match &editing {
                    Some(bot) => {
                        let mut patch = model::bot_form_to_patch(&form, bot);
                        if host_mcp != (bot.host_mcp_servers != Some(false)) {
                            patch.insert("hostMcpServers".into(), json!(host_mcp));
                        }
                        if patch.is_empty() {
                            return Ok(None);
                        }
                        let saved = host.request("bot/update", json!({ "botId": bot.bot_id, "patch": patch })).await?;
                        Ok(serde_json::from_value(saved).ok())
                    }
                    None => {
                        let mut input = model::bot_form_to_create_input(&form);
                        if !host_mcp {
                            input.insert("hostMcpServers".into(), json!(false));
                        }
                        if input["name"].as_str().unwrap_or("").is_empty() {
                            let list = host.request("bot/list", json!({})).await?;
                            let bots: Vec<Bot> = serde_json::from_value(list["bots"].clone()).unwrap_or_default();
                            input.insert("name".into(), json!(model::default_bot_name(&bots)));
                        }
                        input.insert("createdBy".into(), json!("user"));
                        let saved = host.request("bot/create", json!({ "input": Value::Object(input) })).await?;
                        Ok(Some(serde_json::from_value(saved)?))
                    }
                }
            }
            .await;
            let _ = this.update_in(cx, |this, window, cx| {
                match result {
                    Ok(saved) => {
                        this.bots_ui.editor = None;
                        if let (None, Some(bot)) = (&editing, saved) {
                            match from {
                                CreatedFrom::Page => this.bots_ui.detail = Some(bot.bot_id.clone()),
                                CreatedFrom::Sidebar(section) => {
                                    if let Some(section) = section {
                                        this.run_action(
                                            crate::sidebar_view::Action::MoveBot(bot.bot_id.clone(), BotTarget::Section(section, None)),
                                            window,
                                            cx,
                                        );
                                    }
                                    this.start_chat_with(bot.bot_id.clone(), window, cx);
                                }
                            }
                        }
                        this.load_sidebar(cx);
                    }
                    Err(error) => {
                        if let Some(e) = this.bots_ui.editor.as_mut() {
                            e.saving = false;
                            e.error = Some(format!("{error:#}"));
                        }
                    }
                }
                cx.notify();
            });
        });
        self._tasks.push(task);
    }

    /// The card's Recruitable switch: `bot/update { botId, patch: { recruitable } }`.
    pub fn set_recruitable(&mut self, bot_id: String, recruitable: bool, cx: &mut Context<Self>) {
        let host = self.host.clone();
        let task = cx.spawn(async move |this, cx| {
            let result = host.request("bot/update", json!({ "botId": bot_id, "patch": { "recruitable": recruitable } })).await;
            let _ = this.update(cx, |this, cx| {
                match result {
                    Ok(_) => this.load_sidebar(cx),
                    Err(error) => this.bots_ui.error = Some(format!("{error:#}")),
                }
                cx.notify();
            });
        });
        self._tasks.push(task);
    }

    /// The page's Delete: confirms, then `bot/delete { botId }` (chats keep their history).
    pub fn confirm_delete_bot_from_page(&mut self, bot: &Bot, cx: &mut Context<Self>) {
        self.sidebar_ui.confirm = Some(Confirm {
            title: format!("Delete {}?", bot.name),
            body: format!("{} and its memory move to the bots trash folder. Existing chats keep their history.", bot.name),
            button: "Delete bot",
            danger: true,
            action: Confirmed::DeleteBotOnly(bot.bot_id.clone()),
        });
        cx.notify();
    }

    pub fn delete_bot_only(&mut self, bot_id: String, cx: &mut Context<Self>) {
        let host = self.host.clone();
        let task = cx.spawn(async move |this, cx| {
            let result = host.request("bot/delete", json!({ "botId": bot_id })).await;
            let _ = this.update(cx, |this, cx| {
                match result {
                    Ok(_) => {
                        if this.bots_ui.detail.as_deref() == Some(bot_id.as_str()) {
                            this.bots_ui.detail = None;
                        }
                        this.load_sidebar(cx);
                    }
                    Err(error) => this.bots_ui.error = Some(format!("{error:#}")),
                }
                cx.notify();
            });
        });
        self._tasks.push(task);
    }

    fn start_chat_with(&mut self, bot_id: String, window: &mut Window, cx: &mut Context<Self>) {
        self.sidebar_ui.page = Page::Chat;
        self.run_action(crate::sidebar_view::Action::NewChat(bot_id), window, cx);
    }

    // ---- rendering ----

    /// The bots the page lists: not temporary (the sidebar data already leaves those out),
    /// hidden ones too, by creation time.
    fn page_bots(&self) -> Vec<Bot> {
        let mut bots = self.sidebar.bots.clone();
        bots.sort_by(|a, b| a.created_at.cmp(&b.created_at));
        bots
    }

    pub(crate) fn render_bots_page(&mut self, window: &mut Window, cx: &mut Context<Self>) -> AnyElement {
        let t = theme::active(cx);
        let detail = self.bots_ui.detail.clone().and_then(|id| self.sidebar.bot(&id).cloned());
        let memory = self.caps().memory;
        let body = match detail {
            Some(bot) => {
                let profile = self.render_bot_profile(&bot, &t, cx);
                if memory && self.bots_ui.memory_tab {
                    let hint = format!(
                        "{} has no notes yet. It saves what it learns while working — project conventions, decisions, lessons — and you can add your own.",
                        bot.name
                    );
                    let panel = self.render_memory_panel(crate::memory_model::MemoryTarget::Bot(bot.bot_id.clone()), hint, window, cx);
                    profile.child(panel).into_any_element()
                } else {
                    profile.into_any_element()
                }
            }
            None if memory && self.bots_ui.about_you => self.render_about_you(&t, window, cx),
            None => self.render_bot_grid(&t, window, cx),
        };
        div().id("bots-page").flex_1().min_w_0().h_full().overflow_y_scroll().bg(hex(t.bg_canvas)).child(body).into_any_element()
    }

    fn render_bot_grid(&self, t: &Tokens, window: &Window, cx: &mut Context<Self>) -> AnyElement {
        let caps = self.caps();
        let bots = self.page_bots();
        // `px-[clamp(28px,5vw,72px)] pt-9 pb-16`, `max-w-[960px] gap-5`.
        let pad = (0.05 * crate::right_sidebar_view::css_width(window) as f32).clamp(28., 72.);
        let mut page = div().w_full().max_w(zpx(960.)).mx_auto().px(zpx(pad)).pt_9().pb_16().flex().flex_col().gap_5();
        page = page.child(
            div()
                .relative()
                .children(self.tour_probe("bot-teams"))
                .flex()
                .flex_row()
                .items_start()
                .gap_3p5()
                .child(
                    div()
                        .size(zpx(38.))
                        .flex_shrink_0()
                        .flex()
                        .items_center()
                        .justify_center()
                        .rounded(zpx(theme::RADIUS_LG))
                        .border_1()
                        .border_color(hex(t.line))
                        .bg(hex(t.bg_raised))
                        .child(icon("users").size(zpx(20.)).text_color(hex(t.coral))),
                )
                .child(
                    div()
                        .flex_1()
                        .min_w_0()
                        .child(div().text_size(zpx(21.)).font_weight(gpui::FontWeight::SEMIBOLD).child("Bots"))
                        .child(div().mt_1p5().text_xs().line_height(gpui::relative(1.625)).text_color(hex(t.muted)).child(
                            "Named teammates with their own charter, memory, and default agent. A bot can recruit others, delegate work, and bring the results back.",
                        )),
                )
                .when(caps.memory, |d| {
                    d.child(Button::new("bots-about-you").outline().ts_sm().icon(icon("user-round")).label("About you").on_click(cx.listener(|this, _, _, cx| {
                        this.open_memory(crate::memory_model::MemoryTarget::User, cx)
                    })))
                })
                .when(caps.bot_edit, |d| {
                    d.child(
                        Button::new("bots-new").primary().ts_sm().icon(icon("plus")).label("New bot").on_click(cx.listener(|this, _, window, cx| {
                            this.open_bot_editor(None, CreatedFrom::Page, window, cx)
                        })),
                    )
                }),
        );
        let problems = &self.sidebar.bot_problems;
        if !problems.is_empty() {
            let n = problems.len();
            page = page.child(
                div().px_3().py_2().rounded(zpx(theme::RADIUS)).border_1().border_color(hex(t.amber)).text_xs().child(format!(
                    "{n} bot folder{} could not be read and {} hidden: {}",
                    if n == 1 { "" } else { "s" },
                    if n == 1 { "is" } else { "are" },
                    problems.iter().map(|p| p.bot_id.clone()).collect::<Vec<_>>().join(", ")
                )),
            );
        }
        if let Some(error) = &self.bots_ui.error {
            page = page.child(div().px_3().py_2().rounded(zpx(theme::RADIUS)).bg(hex(t.danger_soft)).text_xs().text_color(hex(t.danger)).child(error.clone()));
        }
        if self.sidebar_load_ms.is_none() {
            return page.child(div().text_xs().text_color(hex(t.muted)).child("Loading bots…")).into_any_element();
        }
        if bots.is_empty() {
            return page
                .child(
                    div()
                        .py_10()
                        .flex()
                        .flex_col()
                        .items_center()
                        .gap_1()
                        .child(div().text_sm().font_weight(gpui::FontWeight::MEDIUM).child("No bots yet"))
                        .child(div().text_xs().text_color(hex(t.muted)).child("Create a bot from a template — a Coder, a Copywriter, a Reviewer — or write your own charter.")),
                )
                .into_any_element();
        }
        let mut grid = div().flex().flex_row().flex_wrap().gap_3();
        for bot in &bots {
            grid = grid.child(self.render_bot_card(bot, &bots, t, cx));
        }
        page.child(grid).into_any_element()
    }

    fn render_bot_card(&self, bot: &Bot, bots: &[Bot], t: &Tokens, cx: &mut Context<Self>) -> AnyElement {
        let caps = self.caps();
        let hidden = self.sidebar.state.hidden_bot_ids.contains(&bot.bot_id);
        let mut origin = model::bot_origin_label(bot, bots);
        if hidden {
            origin.push_str(" · Hidden from sidebar");
        }
        let summary = model::charter_summary(&bot.charter, 140);
        let harness = bot.harness.clone().unwrap_or_default();
        let id = bot.bot_id.clone();
        let accent = model::bot_accent_color(bot);
        // "More actions for <name>": Edit, Memory & profile, Show in sidebar (hidden bots), Delete.
        let actions = {
            let app = cx.entity().downgrade();
            let (b, edit, show) = (bot.clone(), caps.bot_edit, hidden && caps.sidebar_update);
            Button::new(SharedString::from(format!("bot-more-{id}")))
                .ghost()
                .xsmall()
                .icon(icon("ellipsis"))
                .tooltip(format!("More actions for {}", bot.name))
                .dropdown_menu_with_anchor(gpui::Anchor::TopRight, move |mut menu, _, _| {
                    let item = |label: &str, name: &'static str, run: Rc<dyn Fn(&mut NoopApp, &mut Window, &mut Context<NoopApp>)>| {
                        let app = app.clone();
                        PopupMenuItem::new(label.to_string()).icon(icon(name)).on_click(move |_, window, cx| {
                            let _ = app.update(cx, |this, cx| run(this, window, cx));
                        })
                    };
                    if edit {
                        let b = b.clone();
                        menu = menu.item(item("Edit", "pencil", Rc::new(move |this, window, cx| this.open_bot_editor(Some(b.clone()), CreatedFrom::Page, window, cx))));
                    }
                    let id = b.bot_id.clone();
                    menu = menu.item(item("Memory & profile", "brain", Rc::new(move |this, _, cx| {
                        this.bots_ui.detail = Some(id.clone());
                        this.bots_ui.memory_tab = false;
                        cx.notify();
                    })));
                    if show {
                        let id = b.bot_id.clone();
                        menu = menu.item(item("Show in sidebar", "eye", Rc::new(move |this, window, cx| this.run_action(crate::sidebar_view::Action::SetHidden(id.clone(), false), window, cx))));
                    }
                    if edit {
                        let b = b.clone();
                        menu = menu.separator().item(item("Delete", "trash", Rc::new(move |this, _, cx| this.confirm_delete_bot_from_page(&b, cx))).danger());
                    }
                    menu
                })
        };
        let name_id = id.clone();
        let chat_id = id.clone();
        let rec_id = id.clone();
        div()
            .id(SharedString::from(format!("bot-card-{id}")))
            .w(zpx(290.))
            .flex_grow(1.)
            .flex()
            .flex_col()
            .gap_2()
            .p_3()
            .rounded(zpx(theme::RADIUS_LG))
            .border_1()
            .border_color(hex(t.line))
            .relative()
            .overflow_hidden()
            .pl(zpx(16.))
            .bg(hex(t.bg_raised))
            .child(div().absolute().left_0().top_0().bottom_0().w(zpx(4.)).bg(theme::hex(u32::from_str_radix(&accent[1..], 16).unwrap_or(0))))
            .child(
                div()
                    .flex()
                    .flex_row()
                    .gap_2p5()
                    .items_center()
                    .child(crate::assets::bot_record_avatar(bot, 40., hex(t.text), hex(t.bg_panel)))
                    .child(
                        div()
                            .flex_1()
                            .min_w_0()
                            .child(
                                div()
                                    .id(SharedString::from(format!("bot-name-{id}")))
                                    .cursor_pointer()
                                    .overflow_hidden()
                                    .whitespace_nowrap()
                                    .text_ellipsis()
                                    .text_sm()
                                    .font_weight(gpui::FontWeight::SEMIBOLD)
                                    .child(bot.name.clone())
                                    .on_click(cx.listener(move |this, _, _, cx| {
                                        this.bots_ui.detail = Some(name_id.clone());
                                        this.bots_ui.memory_tab = false;
                                        cx.notify();
                                    })),
                            )
                            .child(div().text_size(zpx(11.)).text_color(hex(t.muted)).overflow_hidden().whitespace_nowrap().text_ellipsis().child(origin)),
                    )
                    .child(actions),
            )
            .child(div().text_xs().text_color(hex(if summary.is_empty() { t.muted } else { t.text_secondary })).when(summary.is_empty(), |d| d.italic()).line_clamp(2).child(if summary.is_empty() {
                "No charter yet.".to_string()
            } else {
                summary
            }))
            .child(
                div()
                    .flex()
                    .flex_row()
                    .items_center()
                    .gap_2()
                    // `HarnessBadge`.
                    .child(
                        div()
                            .flex()
                            .flex_row()
                            .flex_shrink_0()
                            .items_center()
                            .gap_1()
                            .px_2()
                            .py_0p5()
                            .rounded_full()
                            .border_1()
                            .border_color(hex(t.line_soft))
                            .bg(hex(t.bg_inset))
                            .text_size(zpx(11.))
                            .font_weight(gpui::FontWeight::MEDIUM)
                            .text_color(hex(t.text_secondary))
                            .child(harness_mark(&harness, 12., hex(t.text), hex(t.bg_panel)))
                            .child(model::harness_name(&harness)),
                    )
                    .child(div().flex_1())
                    .when(caps.bot_edit, |d| {
                        d.child(
                            div().flex().flex_row().items_center().gap_1p5().text_size(zpx(11.)).text_color(hex(t.muted)).child(
                                Switch::new(SharedString::from(format!("bot-recruitable-{rec_id}")))
                                    .checked(bot.recruitable)
                                    .scale(0.9)
                                    .tooltip("Let other bots recruit this bot")
                                    .on_click(cx.listener(move |this, checked: &bool, _, cx| this.set_recruitable(rec_id.clone(), *checked, cx))),
                            )
                            .child("Recruitable"),
                        )
                    })
                    .child(Button::new(SharedString::from(format!("bot-chat-{id}"))).outline().ts_sm().icon(icon("message-square-plus")).label("Chat").on_click(
                        cx.listener(move |this, _, window, cx| this.start_chat_with(chat_id.clone(), window, cx)),
                    )),
            )
            .into_any_element()
    }

    /// The bot's detail: header, then its Profile tab (or, with `memory`, the tab row; the
    /// caller appends the Memory tab's panel).
    fn render_bot_profile(&self, bot: &Bot, t: &Tokens, cx: &mut Context<Self>) -> gpui::Div {
        let caps = self.caps();
        let bots = self.page_bots();
        let mut origin = model::bot_origin_label(bot, &bots);
        if let Some(m) = bot.model_ref.as_deref().filter(|m| !m.is_empty()) {
            origin.push_str(&format!(" · {m}"));
        }
        let id = bot.bot_id.clone();
        let charter = bot.charter.trim().to_string();
        let row = |title: &str, body: String, control: AnyElement| {
            div()
                .flex()
                .flex_row()
                .items_center()
                .gap_4()
                .px_3p5()
                .py_3()
                .rounded(zpx(theme::RADIUS_LG))
                .border_1()
                .border_color(hex(t.line_soft))
                .child(
                    div()
                        .flex_1()
                        .min_w_0()
                        .child(div().text_xs().font_weight(gpui::FontWeight::MEDIUM).child(title.to_string()))
                        .child(div().mt_0p5().text_size(zpx(11.)).text_color(hex(t.muted)).child(body)),
                )
                .child(control)
        };
        let mut caps_row = div().flex().flex_row().flex_wrap().gap_1p5();
        for cap in &bot.capabilities {
            caps_row = caps_row.child(div().px_2().py_0p5().rounded_full().bg(hex(t.bg_panel)).text_size(zpx(11.)).child(cap.clone()));
        }
        let (edit_bot, rec_id, del_bot, chat_id) = (bot.clone(), id.clone(), bot.clone(), id.clone());
        let mut page = div()
            .w_full()
            .max_w(zpx(760.))
            .mx_auto()
            .px_6()
            .py_6()
            .flex()
            .flex_col()
            .gap_4()
            .child(
                div()
                    .flex()
                    .flex_row()
                    .gap_2()
                    .child(Button::new("bots-all").ghost().xsmall().icon(icon("arrow-left")).label("All bots").on_click(cx.listener(|this, _, _, cx| {
                        this.bots_ui.detail = None;
                        this.bots_ui.about_you = false;
                        cx.notify();
                    })))
                    .child(Button::new("bots-back-to-chat").ghost().xsmall().label("Back to chat").on_click(cx.listener(|this, _, _, cx| {
                        this.sidebar_ui.page = Page::Chat;
                        cx.notify();
                    }))),
            )
            .child(
                div()
                    .flex()
                    .flex_row()
                    .gap_3()
                    .items_center()
                    .child(crate::assets::bot_record_avatar(bot, 44., hex(t.text), hex(t.bg_panel)))
                    .child(
                        div()
                            .flex_1()
                            .min_w_0()
                            .child(div().text_size(zpx(18.)).font_weight(gpui::FontWeight::SEMIBOLD).child(bot.name.clone()))
                            .child(div().text_xs().text_color(hex(t.muted)).child(origin)),
                    )
                    .when(caps.bot_edit, |d| {
                        d.child(Button::new("bot-profile-edit").outline().small().icon(icon("pencil")).label("Edit").on_click(cx.listener(
                            move |this, _, window, cx| this.open_bot_editor(Some(edit_bot.clone()), CreatedFrom::Page, window, cx),
                        )))
                    })
                    .child(Button::new("bot-profile-chat").primary().small().icon(icon("message-square-plus")).label("Start chat").on_click(cx.listener(
                        move |this, _, window, cx| this.start_chat_with(chat_id.clone(), window, cx),
                    ))),
            )
            .child(if caps.memory {
                // `TabsList`: Profile | Memory.
                let memory_tab = self.bots_ui.memory_tab;
                div()
                    .flex()
                    .flex_row()
                    .gap_1()
                    .child(Button::new("bot-tab-profile").small().label("Profile").when(!memory_tab, |b| b.outline()).when(memory_tab, |b| b.ghost()).on_click(cx.listener(|this, _, _, cx| {
                        this.bots_ui.memory_tab = false;
                        cx.notify();
                    })))
                    .child(Button::new("bot-tab-memory").small().icon(icon("brain")).label("Memory").when(memory_tab, |b| b.outline()).when(!memory_tab, |b| b.ghost()).on_click(cx.listener(|this, _, _, cx| {
                        this.bots_ui.memory_tab = true;
                        cx.notify();
                    })))
            } else {
                div().text_xs().font_weight(gpui::FontWeight::SEMIBOLD).text_color(hex(t.muted)).child("Profile")
            });
        if caps.memory && self.bots_ui.memory_tab {
            return page;
        }
        if let Some(error) = &self.bots_ui.error {
            page = page.child(div().px_3().py_2().rounded(zpx(theme::RADIUS)).bg(hex(t.danger_soft)).text_xs().text_color(hex(t.danger)).child(error.clone()));
        }
        page = page.child(if charter.is_empty() {
            div().text_xs().italic().text_color(hex(t.muted)).child("No charter yet. Edit the bot to give it one.")
        } else {
            div()
                .flex()
                .flex_col()
                .gap_1()
                .child(div().text_xs().font_weight(gpui::FontWeight::MEDIUM).child("Charter"))
                .child(div().text_sm().child(charter))
        });
        if !bot.capabilities.is_empty() {
            page = page.child(caps_row);
        }
        if caps.bot_edit {
            page = page
                .child(row(
                    "Allow other bots to recruit this bot",
                    format!("A lead bot can bring {} onto a team and delegate tasks to it.", bot.name),
                    Switch::new("bot-profile-recruitable")
                        .checked(bot.recruitable)
                        .on_click(cx.listener(move |this, checked: &bool, _, cx| this.set_recruitable(rec_id.clone(), *checked, cx)))
                        .into_any_element(),
                ))
                .when(caps.memory, |d| {
                    d.child(row(
                        "Shared memory",
                        "Every bot also reads what it knows about you.".into(),
                        Button::new("bot-profile-about-you")
                            .outline()
                            .small()
                            .icon(icon("user-round"))
                            .label("About you")
                            .on_click(cx.listener(|this, _, _, cx| this.open_memory(crate::memory_model::MemoryTarget::User, cx)))
                            .into_any_element(),
                    ))
                })
                .child(row(
                    "Delete bot",
                    format!("Moves {} and its memory to the trash folder.", bot.name),
                    Button::new("bot-profile-delete")
                        .outline()
                        .small()
                        .label("Delete")
                        .on_click(cx.listener(move |this, _, _, cx| this.confirm_delete_bot_from_page(&del_bot, cx)))
                        .into_any_element(),
                ));
        }
        page
    }

    /// The "About you" view: USER.md's panel.
    fn render_about_you(&mut self, t: &Tokens, window: &mut Window, cx: &mut Context<Self>) -> AnyElement {
        let panel = self.render_memory_panel(
            crate::memory_model::MemoryTarget::User,
            "Nothing yet. Bots save what they learn about you here — your preferences, your stack, how you like to work.".into(),
            window,
            cx,
        );
        div()
            .w_full()
            .max_w(zpx(760.))
            .mx_auto()
            .px_6()
            .py_6()
            .flex()
            .flex_col()
            .gap_4()
            .child(
                div()
                    .flex()
                    .flex_row()
                    .gap_2()
                    .child(Button::new("about-you-all").ghost().xsmall().icon(icon("arrow-left")).label("All bots").on_click(cx.listener(|this, _, _, cx| {
                        this.bots_ui.about_you = false;
                        cx.notify();
                    })))
                    .child(Button::new("about-you-back-to-chat").ghost().xsmall().label("Back to chat").on_click(cx.listener(|this, _, _, cx| {
                        this.sidebar_ui.page = Page::Chat;
                        cx.notify();
                    }))),
            )
            .child(
                div()
                    .flex()
                    .flex_row()
                    .gap_3()
                    .items_center()
                    .child(div().size(zpx(40.)).rounded_full().border_1().border_color(hex(t.line)).bg(hex(t.bg_raised)).flex().items_center().justify_center().text_color(hex(t.coral)).child(icon("user-round")))
                    .child(
                        div()
                            .flex_1()
                            .min_w_0()
                            .child(div().text_size(zpx(18.)).font_weight(gpui::FontWeight::SEMIBOLD).child("About you"))
                            .child(div().mt_1().text_xs().text_color(hex(t.muted)).child(
                                "What every bot knows about you (USER.md). Bots add to it as they learn; you can edit or undo anything.",
                            )),
                    ),
            )
            .child(panel)
            .into_any_element()
    }

    pub(crate) fn render_bot_editor(&self, window: &mut Window, cx: &mut Context<Self>) -> Option<AnyElement> {
        let e = self.bots_ui.editor.as_ref()?;
        let t = theme::active(cx);
        let errors = e.errors();
        let shown = |error: &Option<String>| if e.show_errors { error.clone() } else { None };
        let field = |label: &str, hint: Option<String>, error: Option<String>, body: AnyElement| {
            div()
                .flex()
                .flex_col()
                .gap_1p5()
                .child(
                    div()
                        .flex()
                        .flex_row()
                        .justify_between()
                        .child(div().text_xs().font_weight(gpui::FontWeight::MEDIUM).child(label.to_string()))
                        .children(hint.map(|h| div().text_size(zpx(11.)).text_color(hex(t.muted)).child(h))),
                )
                .child(body)
                .children(error.map(|e| div().text_size(zpx(11.)).text_color(hex(t.danger)).child(e)))
        };
        let chip = |id: String, selected: bool| {
            div()
                .id(SharedString::from(id))
                .flex()
                .flex_row()
                .items_center()
                .gap_1p5()
                .px_2p5()
                .py_1()
                .rounded_full()
                .border_1()
                .border_color(hex(if selected { t.coral } else { t.line }))
                .when(selected, |d| d.bg(hex(t.coral).opacity(0.12)))
                .text_xs()
                .cursor_pointer()
        };
        let mut form = div().id("bot-editor-form").flex_1().min_h_0().overflow_y_scroll().px_5().py_4().flex().flex_col().gap_4();

        if e.editing.is_none() {
            let mut chips = div().flex().flex_row().flex_wrap().gap_1p5();
            for template in &e.templates {
                let tpl = template.clone();
                chips = chips.child(
                    chip(format!("bot-template-{}", template.template_id), e.form.template_id.as_deref() == Some(template.template_id.as_str()))
                        // `BotAvatar harness={suggestedHarness} palette={paletteForBotId(templateId)}`.
                        .child(crate::assets::bot_avatar(&template.suggested_harness, model::palette_for_bot_id(&template.template_id), 16., hex(t.text), hex(t.bg_panel)))
                        .child(template.name.clone())
                        .on_click(cx.listener(move |this, _, window, cx| {
                            if let Some(e) = this.bots_ui.editor.as_mut() {
                                e.form = model::apply_bot_template(&e.form, &tpl);
                            }
                            this.sync_editor_inputs(window, cx);
                            cx.notify();
                        })),
                );
            }
            chips = chips.child(chip("bot-template-blank".into(), e.form.template_id.is_none()).child(icon("sparkles").size(zpx(14.))).child("Blank").on_click(
                cx.listener(|this, _, window, cx| {
                    let palette = this.shuffled_palette();
                    if let Some(e) = this.bots_ui.editor.as_mut() {
                        e.form = model::empty_bot_form(&e.form.harness, Some(&palette));
                    }
                    this.sync_editor_inputs(window, cx);
                    cx.notify();
                }),
            ));
            form = form.child(field("Start from", None, None, chips.into_any_element()));
        }

        form = form.child(field("Name", None, shown(&errors.name), Input::new(&e.name).ts().into_any_element()));

        let mut swatches = div().flex_1().min_w_0().flex().flex_row().flex_wrap().gap_2().items_center();
        for (palette, _) in BOT_AVATAR_PALETTES {
            let selected = e.form.palette == palette;
            swatches = swatches.child(
                div()
                    .id(SharedString::from(format!("bot-avatar-{palette}")))
                    .p_0p5()
                    .rounded(zpx(9.))
                    .border_2()
                    .border_color(if selected { hex(t.text).opacity(0.7) } else { gpui::transparent_black() })
                    .cursor_pointer()
                    .child(swatch(palette, 24.))
                    .on_click(cx.listener(move |this, _, _, cx| {
                        if let Some(e) = this.bots_ui.editor.as_mut() {
                            e.form.palette = palette.to_string();
                        }
                        cx.notify();
                    })),
            );
        }
        // `BotAvatarPicker`: "Avatar" with Shuffle on its right, then a box with the 64px preview and the swatches.
        let shuffle = Button::new("bot-avatar-shuffle").ghost().ts_xs().icon(icon("shuffle")).label("Shuffle").on_click(cx.listener(|this, _, _, cx| {
            let palette = this.shuffled_palette();
            if let Some(e) = this.bots_ui.editor.as_mut() {
                e.form.palette = palette;
            }
            cx.notify();
        }));
        form = form.child(
            div()
                .flex()
                .flex_col()
                .gap_1p5()
                .child(div().flex().flex_row().items_center().justify_between().child(div().text_xs().font_weight(gpui::FontWeight::MEDIUM).child("Avatar")).child(shuffle))
                .child(
                    div()
                        .flex()
                        .flex_row()
                        .items_center()
                        .gap_4()
                        .p_3()
                        .rounded(zpx(theme::RADIUS_LG))
                        .border_1()
                        .border_color(hex(t.line_soft))
                        .bg(hex(t.bg_inset))
                        .child(crate::assets::bot_avatar(&e.form.harness, &e.form.palette, 64., hex(t.text), hex(t.bg_panel)))
                        .child(swatches),
                ),
        );

        let charter_len = e.form.charter.trim().encode_utf16().count();
        form = form.child(field(
            "Charter",
            Some(format!("{} / 4,000", group_thousands(charter_len))),
            shown(&errors.charter),
            div()
                .relative()
                .child(Textarea::new(&e.charter).h(zpx(112.)))
                .when(e.form.charter.is_empty(), |d| {
                    d.child(
                        div()
                            .absolute()
                            .top_0()
                            .left_0()
                            .right_0()
                            .px_3()
                            .py_2()
                            .text_sm()
                            .line_height(gpui::relative(1.625))
                            .text_color(hex(t.muted))
                            .child(model::CHARTER_PLACEHOLDER),
                    )
                })
                .into_any_element(),
        ));
        form = form.child(field(
            "Intro",
            Some(format!("{} / {}", model::normalize_intro(&e.form.intro).encode_utf16().count(), model::BOT_FORM_INTRO_MAX)),
            shown(&errors.intro),
            div()
                .flex()
                .flex_col()
                .gap_1()
                .child(Input::new(&e.intro).ts())
                .child(div().text_size(zpx(11.)).text_color(hex(t.muted)).child(
                    "One sentence shown beside the bot when you choose who to talk to. The bot keeps it current from its memory.",
                ))
                .into_any_element(),
        ));

        let choices = e.harness_choices();
        let agents = if choices.is_empty() {
            div()
                .px_3()
                .py_2()
                .rounded(zpx(theme::RADIUS))
                .border_1()
                .border_dashed()
                .border_color(hex(t.line))
                .text_xs()
                .text_color(hex(t.muted))
                .child("No agents are installed on this computer yet. Install one from Settings, then come back.")
        } else {
            let mut chips = div().flex().flex_row().flex_wrap().gap_1p5();
            for (id, detected) in &choices {
                let agent = id.clone();
                chips = chips.child(
                    chip(format!("bot-agent-{id}"), e.form.harness == *id)
                        .child(harness_mark(id, 14., hex(t.text), hex(t.bg_panel)))
                        .child(model::harness_name(id))
                        .when(!detected, |d| d.child(div().text_size(zpx(10.)).text_color(hex(t.muted)).child("(not installed)")))
                        .on_click(cx.listener(move |this, _, window, cx| {
                            let changed = this.bots_ui.editor.as_ref().is_some_and(|e| e.form.harness != agent);
                            if changed {
                                if let Some(e) = this.bots_ui.editor.as_mut() {
                                    e.form.harness = agent.clone();
                                    e.form.model_ref.clear();
                                    e.form.account_ref.clear();
                                }
                                this.sync_editor_inputs(window, cx);
                            }
                            cx.notify();
                        })),
                );
            }
            chips
        };
        form = form.child(field("Agent", None, shown(&errors.harness), agents.into_any_element()));
        // `<datalist id="bot-model-suggestions">`: while the field has focus, the suggestions
        // whose id or name contain what is typed; picking one fills the field.
        let model_field = {
            let typed = e.model.read(cx).value().to_lowercase();
            let focused = e.model.read(cx).focus_handle(cx).is_focused(window);
            let matches: Vec<&crate::composer_model::ModelChoice> = e
                .model_suggestions
                .iter()
                .filter(|m| !m.id.is_empty() && m.id.to_lowercase() != typed)
                .filter(|m| m.id.to_lowercase().contains(&typed) || m.label.to_lowercase().contains(&typed))
                .collect();
            let mut column = div().flex().flex_col().gap_1().child(Input::new(&e.model).ts());
            if focused && !matches.is_empty() {
                let mut list = div()
                    .id("bot-model-suggestions")
                    .max_h(zpx(180.))
                    .overflow_y_scroll()
                    .rounded(zpx(theme::RADIUS))
                    .border_1()
                    .border_color(hex(t.line))
                    .bg(hex(t.bg_panel))
                    .py_1()
                    .flex()
                    .flex_col();
                for m in matches {
                    let id = m.id.clone();
                    list = list.child(
                        div()
                            .id(SharedString::from(format!("bot-model-suggestion-{}", m.id)))
                            .px_2()
                            .py_1()
                            .flex()
                            .flex_row()
                            .gap_2()
                            .text_xs()
                            .cursor_pointer()
                            .hover(|s| s.bg(hex(t.bg_hover)))
                            .child(div().font_family(crate::MONO_FONT).child(m.id.clone()))
                            .child(div().text_color(hex(t.muted)).child(m.label.clone()))
                            // Pick on mouse down, before the field loses focus and the list closes.
                            .on_mouse_down(gpui::MouseButton::Left, cx.listener(move |this, _, window, cx| {
                                if let Some(e) = this.bots_ui.editor.as_mut() {
                                    e.form.model_ref = id.clone();
                                    e.model.update(cx, |s, cx| s.set_value(id.clone(), window, cx));
                                }
                                cx.notify();
                            })),
                    );
                }
                column = column.child(list);
            }
            column.into_any_element()
        };
        form = form.child(field("Model", Some("Optional".into()), None, model_field));

        let mut caps_box = div().flex().flex_row().flex_wrap().items_center().gap_1p5().px_2().py_1().rounded(zpx(theme::RADIUS)).border_1().border_color(hex(t.line));
        for cap in &e.form.capabilities {
            let c = cap.clone();
            caps_box = caps_box.child(
                div()
                    .flex()
                    .flex_row()
                    .items_center()
                    .gap_1()
                    .px_2()
                    .py_0p5()
                    .rounded_full()
                    .bg(hex(t.bg_panel))
                    .text_size(zpx(11.))
                    .child(cap.clone())
                    .child(
                        div()
                            .id(SharedString::from(format!("bot-cap-remove-{cap}")))
                            .cursor_pointer()
                            .text_color(hex(t.muted))
                            .child(icon("close").size(zpx(12.)))
                            .on_click(cx.listener(move |this, _, _, cx| {
                                if let Some(e) = this.bots_ui.editor.as_mut() {
                                    e.form.capabilities.retain(|x| *x != c);
                                }
                                cx.notify();
                            })),
                    ),
            );
        }
        let placeholder = if e.form.capabilities.is_empty() { "e.g. code-review, testing" } else { "Add…" };
        e.capability.update(cx, |s, cx| s.set_placeholder(placeholder, window, cx));
        caps_box = caps_box.child(
            div()
                .flex_1()
                .min_w(zpx(96.))
                .on_key_down(cx.listener(|this, event: &gpui::KeyDownEvent, _, cx| {
                    if event.keystroke.key != "backspace" {
                        return;
                    }
                    let Some(e) = this.bots_ui.editor.as_mut() else { return };
                    if e.capability.read(cx).value().is_empty() && e.form.capabilities.pop().is_some() {
                        cx.stop_propagation();
                        cx.notify();
                    }
                }))
                .child(Input::new(&e.capability).xsmall().appearance(false)),
        );
        form = form.child(field("Capabilities", None, shown(&errors.capabilities), caps_box.into_any_element()));

        let switch_row = |title: &str, body: &str, control: AnyElement| {
            div()
                .flex()
                .flex_row()
                .items_start()
                .justify_between()
                .gap_4()
                .px_3p5()
                .py_3()
                .rounded(zpx(theme::RADIUS_LG))
                .border_1()
                .border_color(hex(t.line_soft))
                .bg(hex(t.bg_panel).opacity(0.4))
                .child(
                    div()
                        .min_w_0()
                        .child(div().text_xs().font_weight(gpui::FontWeight::MEDIUM).child(title.to_string()))
                        .child(div().mt_0p5().text_size(zpx(11.)).text_color(hex(t.muted)).child(body.to_string())),
                )
                .child(control)
        };
        form = form
            .child(switch_row(
                "Allow other bots to recruit this bot",
                "A lead bot can bring it onto a team and delegate tasks to it.",
                Switch::new("bot-editor-recruitable")
                    .checked(e.form.recruitable)
                    .on_click(cx.listener(|this, checked: &bool, _, cx| {
                        if let Some(e) = this.bots_ui.editor.as_mut() {
                            e.form.recruitable = *checked;
                        }
                        cx.notify();
                    }))
                    .into_any_element(),
            ))
            .child(switch_row(
                "Use your connectors",
                "This bot gets the connectors you turned on for its agent.",
                Switch::new("bot-editor-connectors")
                    .checked(e.host_mcp_servers)
                    .on_click(cx.listener(|this, checked: &bool, _, cx| {
                        if let Some(e) = this.bots_ui.editor.as_mut() {
                            e.host_mcp_servers = *checked;
                        }
                        cx.notify();
                    }))
                    .into_any_element(),
            ));
        if let Some(error) = &e.error {
            form = form.child(div().px_3().py_2().rounded(zpx(theme::RADIUS)).bg(hex(t.danger_soft)).text_xs().text_color(hex(t.danger)).child(error.clone()));
        }

        let title = match &e.editing {
            Some(bot) => format!("Edit {}", bot.name),
            None => "New bot".into(),
        };
        let subtitle = if e.editing.is_some() {
            "Changes apply to new chats with this bot."
        } else {
            "A named teammate with its own charter, memory, and default agent."
        };
        let header = div()
            .flex()
            .flex_row()
            .items_start()
            .gap_3()
            .px_5()
            .pt_5()
            .pb_4()
            .border_b_1()
            .border_color(hex(t.line_soft))
            .child(crate::assets::bot_avatar(&e.form.harness, &e.form.palette, 40., hex(t.text), hex(t.bg_panel)))
            .child(
                div()
                    .flex_1()
                    .min_w_0()
                    .child(div().text_sm().font_weight(gpui::FontWeight::SEMIBOLD).child(title))
                    .child(div().mt_0p5().text_xs().text_color(hex(t.muted)).child(subtitle)),
            )
            .child(Button::new("bot-editor-close").ghost().xsmall().icon(icon("close")).disabled(e.saving).on_click(cx.listener(|this, _, _, cx| this.close_bot_editor(cx))));
        let footer = div()
            .flex()
            .flex_row()
            .justify_end()
            .gap_2()
            .px_5()
            .py_3p5()
            .border_t_1()
            .border_color(hex(t.line_soft))
            .child(Button::new("bot-editor-cancel").outline().ts_md().label("Cancel").disabled(e.saving).on_click(cx.listener(|this, _, _, cx| this.close_bot_editor(cx))))
            .child(
                Button::new("bot-editor-save")
                    .primary()
                    .ts_md()
                    .loading(e.saving)
                    .label(if e.editing.is_some() { "Save changes" } else { "Create bot" })
                    .disabled(e.saving || choices.is_empty())
                    .on_click(cx.listener(|this, _, window, cx| this.save_bot_editor(window, cx))),
            );
        let height = (window.viewport_size().height - zpx(48.)).min(zpx(760.));
        let card = div()
            .id("bot-editor-dialog")
            .h(height)
            .flex()
            .flex_col()
            .on_action(cx.listener(|this, action: &Enter, window, cx| {
                // Enter in a one-line field submits the form (the charter's Enter is a newline).
                if !action.secondary {
                    let charter_focused = this.bots_ui.editor.as_ref().is_some_and(|e| e.charter.read(cx).focus_handle(cx).is_focused(window));
                    let capability_focused = this.bots_ui.editor.as_ref().is_some_and(|e| e.capability.read(cx).focus_handle(cx).is_focused(window));
                    if !charter_focused && !capability_focused {
                        this.save_bot_editor(window, cx);
                    }
                }
            }))
            .child(header)
            .child(form)
            .child(footer);
        Some(modal_flush(&t, zpx(620.), card))
    }
}

/// A palette tile: the [light, dark] gradient's dark stop over its light one.
fn swatch(palette: &str, size: f32) -> AnyElement {
    let [light, dark] = model::palette_stops(palette);
    let parse = |s: &str| theme::hex(u32::from_str_radix(&s[1..], 16).unwrap_or(0));
    div()
        .size(zpx(size))
        .rounded(zpx(if size <= 20. { 4. } else { 7. }))
        .bg(gpui::linear_gradient(135., gpui::linear_color_stop(parse(light), 0.), gpui::linear_color_stop(parse(dark), 1.)))
        .into_any_element()
}

fn group_thousands(n: usize) -> String {
    let s = n.to_string();
    let mut out = String::new();
    for (i, c) in s.chars().enumerate() {
        if i > 0 && (s.len() - i) % 3 == 0 {
            out.push(',');
        }
        out.push(c);
    }
    out
}

/// A number in [0, 1) from the clock (for `randomBotPalette`; no RNG dependency).
fn rand_unit() -> f64 {
    (noop_client::host::now_ms().rem_euclid(997)) as f64 / 997.0
}

/// `modal` without the card's padding (the editor lays out its own header and footer).
fn modal_flush(t: &Tokens, width: gpui::Pixels, body: impl IntoElement) -> AnyElement {
    div()
        .id("bot-editor-backdrop")
        .absolute()
        .inset_0()
        .bg(gpui::hsla(0., 0., 0., 0.55))
        .flex()
        .items_center()
        .justify_center()
        .occlude()
        .child(
            div()
                .w(width)
                .rounded(zpx(theme::RADIUS_LG))
                .border_1()
                .border_color(hex(t.line))
                .bg(hex(t.bg_raised))
                .text_color(hex(t.text))
                .shadow_lg()
                .overflow_hidden()
                .child(body),
        )
        .into_any_element()
}
