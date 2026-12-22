//! The Bots page (Desktop `BotsPage.tsx`: the card grid and a bot's profile) and the bot
//! editor (`BotEditorDialog.tsx`), opened from the page and from the sidebar's "New bot",
//! "New bot in section" and "Edit bot". The model is `bots_model.rs`. Everything that writes
//! is gated by the `bot_edit` capability.

use crate::theme::TextSize as _;
use crate::scrollbar::Scrollbars as _;
use crate::theme::zpx;
use crate::controls::{BadgeVariant, Button, Switch, TsInput as _, badge, select_trigger, switch_label, tab_trigger, tabs_list};
use gpui::{
    Focusable as _,
    AnyElement, AppContext as _, Context, Entity, InteractiveElement as _, IntoElement, ParentElement as _, SharedString,
    StatefulInteractiveElement as _, Styled as _, Subscription, Window, div, prelude::FluentBuilder as _, };
use gpui_component::{
    input::{Enter, Input, InputEvent, InputState, Textarea, TextareaState},
    menu::DropdownMenu as _,
};
use std::rc::Rc;

use noop_client::protocol::{Bot, BotTemplate};
use serde_json::{Value, json};

use crate::{
    NoopApp,
    assets::{harness_mark, icon},
    bots_model::{self as model, BotForm, BOT_AVATAR_PALETTES},
    sidebar::BotTarget,
    dialog::modal,
    sidebar_view::{Confirm, Confirmed, Page},
    theme::{self, Tokens, hex, hexa},
};

/// The Bots page's own state.
#[derive(Default)]
pub struct BotsUi {
    /// The bot whose profile shows; none = the card grid.
    pub detail: Option<String>,
    pub editor: Option<BotEditor>,
    /// A failed Recruitable toggle or delete (`actionError`).
    pub error: Option<String>,
    /// The bots failed to load (`useBots` `error`): the last sidebar reload's failure.
    pub load_error: Option<String>,
    /// The "About you" view (USER.md), with `memory`.
    pub about_you: bool,
    /// The profile shows its Memory tab instead of Profile.
    pub memory_tab: bool,
    /// The bot whose chat is starting from the page (`startingBotId`).
    pub starting: Option<String>,
    /// The card grid's width in CSS px, as last laid out (0 before the first frame).
    pub grid_width: Rc<std::cell::Cell<f32>>,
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
    /// The Model field's laid-out width (the suggestion list matches it).
    model_width: Rc<std::cell::Cell<f32>>,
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
            let mut s = TextareaState::new(window, cx).auto_grow(4, 20);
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
            model_width: Default::default(),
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
        // `availability === 'detected'` agents when the snapshot is loaded, else the host's list.
        let detected: Option<Vec<String>> = self
            .settings
            .accounts
            .statuses
            .local_agents
            .as_ref()
            .map(|s| s.agents.iter().filter(|a| a.availability == "detected").map(|a| a.id.clone()).collect());
        let task = cx.spawn(async move |this, cx| {
            let agents = match detected {
                Some(ids) => ids,
                None => host.agent_ids().await.unwrap_or_default(),
            };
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
                                CreatedFrom::Page => {
                                    this.bots_ui.detail = Some(bot.bot_id.clone());
                                    this.bots_ui.memory_tab = false;
                                }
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

    /// The bots the page lists (`snapshot.bots`): not temporary (the sidebar data already
    /// leaves those out), hidden ones too, in the store's order (`createdAt`, then `botId`).
    fn page_bots(&self) -> Vec<Bot> {
        let mut bots = self.sidebar.bots.clone();
        bots.sort_by(|a, b| a.created_at.cmp(&b.created_at).then_with(|| a.bot_id.cmp(&b.bot_id)));
        bots
    }

    /// `startChat` of the page: the chat starts, then the chat view opens; a failure is the
    /// page's `actionError`.
    fn start_chat_from_page(&mut self, bot_id: String, cx: &mut Context<Self>) {
        if self.bots_ui.starting.is_some() {
            return;
        }
        self.bots_ui.starting = Some(bot_id.clone());
        self.bots_ui.error = None;
        cx.notify();
        let host = self.host.clone();
        let model_ref = self.sidebar.bot(&bot_id).and_then(|b| b.model_ref.clone());
        let task = cx.spawn(async move |this, cx| {
            let result = host.start_bot_thread(&bot_id, model_ref.as_deref()).await;
            let _ = this.update(cx, |this, cx| {
                this.bots_ui.starting = None;
                match result {
                    Ok(thread_id) => {
                        this.sidebar_ui.page = Page::Chat;
                        this.selected_bot = Some(bot_id);
                        this.load_sidebar(cx);
                        this.open_thread(thread_id, cx);
                    }
                    Err(error) => this.bots_ui.error = Some(format!("{error:#}")),
                }
                cx.notify();
            });
        });
        self._tasks.push(task);
    }

    fn open_bot_detail(&mut self, bot_id: String, cx: &mut Context<Self>) {
        self.bots_ui.detail = Some(bot_id);
        self.bots_ui.about_you = false;
        self.bots_ui.memory_tab = false;
        cx.notify();
    }

    pub(crate) fn render_bots_page(&mut self, window: &mut Window, cx: &mut Context<Self>) -> AnyElement {
        let t = theme::active(cx);
        let detail = self.bots_ui.detail.clone().and_then(|id| self.sidebar.bot(&id).cloned());
        let memory = self.caps().memory;
        let body = match detail {
            Some(bot) => self.render_bot_profile(&bot, &t, window, cx),
            None if memory && self.bots_ui.about_you => self.render_about_you(&t, window, cx),
            None => self.render_bot_grid(&t, window, cx),
        };
        // `main px-[clamp(28px,5vw,72px)] pt-9 pb-16` around `mx-auto grid max-w-[960px] gap-5`.
        let pad = (0.05 * crate::right_sidebar_view::css_width(window) as f32).clamp(28., 72.);
        div()
            .id("bots-page")
            .flex_1()
            .min_w_0()
            .h_full()
            .overflow_y_scroll()
            .bg(hex(t.bg_canvas))
            .px(zpx(pad))
            .pt_9()
            .pb_16()
            .child(div().w_full().max_w(zpx(960.)).mx_auto().flex().flex_col().gap_5().children(body))
            .scrollbars()
            .into_any_element()
    }

    /// `ErrorLine`.
    fn bots_error_line(message: &str, t: &Tokens) -> AnyElement {
        div()
            .px_3()
            .py_2()
            .rounded(zpx(theme::RADIUS_MD))
            .border_1()
            .border_color(hexa(t.danger_border))
            .bg(hexa(t.danger_soft))
            .t_xs()
            .text_color(hex(t.danger))
            .child(message.to_string())
            .into_any_element()
    }

    /// `Loader2 size-4 animate-spin` and its label, `py-10`.
    fn bots_loading(label: &'static str, t: &Tokens) -> AnyElement {
        div()
            .flex()
            .flex_row()
            .items_center()
            .gap_2()
            .py_10()
            .t_xs()
            .text_color(hex(t.muted))
            .child(crate::assets::spin(icon("loader-circle").size(zpx(16.)), "bots-loading"))
            .child(label)
            .into_any_element()
    }

    fn render_bot_grid(&self, t: &Tokens, window: &mut Window, cx: &mut Context<Self>) -> Vec<AnyElement> {
        let caps = self.caps();
        let bots = self.page_bots();
        let mut out = Vec::new();
        out.push(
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
                        .child(div().mt_1p5().t_xs().line_height(gpui::relative(1.625)).text_color(hex(t.muted)).child(
                            "Named teammates with their own charter, memory, and default agent. A bot can recruit others, delegate work, and bring the results back.",
                        )),
                )
                .child(
                    div()
                        .flex()
                        .flex_row()
                        .items_center()
                        .gap_2()
                        .when(caps.memory, |d| {
                            d.child(Button::new("bots-about-you").outline().icon(icon("user-round")).icon_size(15.).label("About you").on_click(cx.listener(|this, _, _, cx| {
                                this.open_memory(crate::memory_model::MemoryTarget::User, cx)
                            })))
                        })
                        .when(caps.bot_edit, |d| {
                            d.child(Button::new("bots-new").icon(icon("plus")).icon_size(15.).label("New bot").on_click(cx.listener(|this, _, window, cx| {
                                this.open_bot_editor(None, CreatedFrom::Page, window, cx)
                            })))
                        }),
                )
                .into_any_element(),
        );
        for error in [&self.bots_ui.load_error, &self.bots_ui.error].into_iter().flatten() {
            out.push(Self::bots_error_line(error, t));
        }
        let problems = &self.sidebar.bot_problems;
        if !problems.is_empty() {
            let n = problems.len();
            out.push(
                div()
                    .px_3()
                    .py_2()
                    .rounded(zpx(theme::RADIUS_MD))
                    .border_1()
                    .border_color(hexa(t.amber_border))
                    .bg(hexa(t.amber_soft))
                    .t_xs()
                    .text_color(hex(t.amber))
                    .child(format!(
                        "{n} bot folder{} could not be read and {} hidden: {}.",
                        if n == 1 { "" } else { "s" },
                        if n == 1 { "is" } else { "are" },
                        problems.iter().map(|p| p.bot_id.clone()).collect::<Vec<_>>().join(", ")
                    ))
                    .into_any_element(),
            );
        }
        if self.sidebar_load_ms.is_none() {
            out.push(Self::bots_loading("Loading bots…", t));
            return out;
        }
        if bots.is_empty() {
            // `EmptyRoster`.
            out.push(
                div()
                    .flex()
                    .flex_col()
                    .items_center()
                    .gap_3()
                    .px_6()
                    .py(zpx(56.))
                    .rounded(zpx(theme::RADIUS_XL))
                    .border_1()
                    .border_dashed()
                    .border_color(hex(t.line))
                    .text_center()
                    .child(
                        div()
                            .flex()
                            .flex_col()
                            .items_center()
                            .child(div().t_sm().font_weight(gpui::FontWeight::SEMIBOLD).child("No bots yet"))
                            .child(div().mt_1().max_w(zpx(384.)).t_xs().line_height(gpui::relative(1.625)).text_color(hex(t.muted)).child(
                                "Create a bot from a template — a Coder, a Copywriter, a Reviewer — or write your own charter.",
                            )),
                    )
                    .when(caps.bot_edit, |d| {
                        d.child(Button::new("bots-empty-new").icon(icon("plus")).icon_size(15.).label("New bot").on_click(cx.listener(|this, _, window, cx| {
                            this.open_bot_editor(None, CreatedFrom::Page, window, cx)
                        })))
                    })
                    .into_any_element(),
            );
            return out;
        }
        // `grid-cols-[repeat(auto-fill,minmax(280px,1fr))] gap-3`: as many 280px columns as fit,
        // stretched equally. The grid's width is measured each frame; a change in the column
        // count renders again.
        let measured = self.bots_ui.grid_width.get();
        let width = if measured > 0. {
            measured
        } else {
            let pad = (0.05 * crate::right_sidebar_view::css_width(window) as f32).clamp(28., 72.);
            (crate::right_sidebar_view::css_width(window) as f32 - self.sidebar_layout_css(window).left_width as f32 - 2. * pad).min(960.)
        };
        let columns = grid_columns(width);
        let cell = self.bots_ui.grid_width.clone();
        let entity = cx.entity_id();
        let measure = gpui::canvas(
            move |bounds, _, cx| {
                let w = f32::from(bounds.size.width) / theme::ZOOM;
                let before = cell.replace(w);
                if grid_columns(before) != grid_columns(w) {
                    cx.notify(entity);
                }
            },
            |_, _, _, _| {},
        )
        .absolute()
        .size_full();
        let mut grid = div().relative().w_full().grid().grid_cols(columns).gap_3().child(measure);
        for bot in &bots {
            grid = grid.child(self.render_bot_card(bot, &bots, t, window, cx));
        }
        out.push(grid.into_any_element());
        out
    }

    fn render_bot_card(&self, bot: &Bot, bots: &[Bot], t: &Tokens, window: &mut Window, cx: &mut Context<Self>) -> AnyElement {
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
        let starting = self.bots_ui.starting.as_deref() == Some(bot.bot_id.as_str());
        // "More actions for <name>": Edit, Memory & profile, Show in sidebar (hidden bots), Delete.
        let actions = {
            let app = cx.entity().downgrade();
            let (b, edit, show) = (bot.clone(), caps.bot_edit, hidden && caps.sidebar_update);
            Button::new(SharedString::from(format!("bot-more-{id}")))
                .ghost()
                .icon_xs()
                .icon(icon("ellipsis"))
                .dropdown_menu_with_anchor(gpui::Anchor::TopRight, move |mut menu, _, _| {
                    let item = |label: &str, name: &'static str, run: Rc<dyn Fn(&mut NoopApp, &mut Window, &mut Context<NoopApp>)>| {
                        let app = app.clone();
                        crate::controls::menu_item(label.to_string()).icon(icon(name)).on_click(move |_, window, cx| {
                            let _ = app.update(cx, |this, cx| run(this, window, cx));
                        })
                    };
                    if edit {
                        let b = b.clone();
                        menu = menu.item(item("Edit", "pencil", Rc::new(move |this, window, cx| this.open_bot_editor(Some(b.clone()), CreatedFrom::Page, window, cx))));
                    }
                    let id = b.bot_id.clone();
                    menu = menu.item(item("Memory & profile", "brain", Rc::new(move |this, _, cx| this.open_bot_detail(id.clone(), cx))));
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
        let (open_id, key_id, chat_id, rec_id) = (id.clone(), id.clone(), id.clone(), id.clone());
        // The name button's `after:inset-0` covers the card: the whole card opens the profile,
        // and it takes the focus ring.
        let focus = window.use_keyed_state(SharedString::from(format!("bot-card-focus-{id}")), cx, |_, cx| cx.focus_handle()).read(cx).clone();
        let ring = hex(t.coral);
        let hover_border = hex(t.text).opacity(0.2);
        // `relative z-10`: presses here are not card presses.
        let stop = |d: gpui::Div| d.on_mouse_down(gpui::MouseButton::Left, |_, _, cx| cx.stop_propagation());
        div()
            .id(SharedString::from(format!("bot-card-{id}")))
            .relative()
            .min_w_0()
            .flex()
            .flex_col()
            .gap_3()
            .p_4()
            .rounded(zpx(theme::RADIUS_XL))
            .border_1()
            .border_color(hex(t.line))
            .overflow_hidden()
            .bg(hex(t.bg_raised))
            .cursor_pointer()
            .hover(move |s| s.border_color(hover_border))
            .track_focus(&focus)
            .tab_index(0)
            .focus_visible(move |s| s.shadow(vec![gpui::BoxShadow::new(gpui::px(0.), gpui::px(0.), ring.opacity(0.5)).spread_radius(zpx(2.))]))
            .on_click(cx.listener(move |this, _, _, cx| this.open_bot_detail(open_id.clone(), cx)))
            .on_key_down(cx.listener(move |this, e: &gpui::KeyDownEvent, _, cx| {
                if matches!(e.keystroke.key.as_str(), "enter" | "space") {
                    cx.stop_propagation();
                    this.open_bot_detail(key_id.clone(), cx);
                }
            }))
            // `box-shadow: inset 3px 0 0 <accent>`.
            .child(div().absolute().left_0().top_0().bottom_0().w(zpx(3.)).bg(theme::hex(u32::from_str_radix(&accent[1..], 16).unwrap_or(0))))
            .child(
                div()
                    .flex()
                    .flex_row()
                    .min_w_0()
                    .items_start()
                    .gap_3()
                    .child(crate::assets::bot_record_avatar(bot, 40., hex(t.text), hex(t.bg_panel)))
                    .child(
                        div()
                            .flex_1()
                            .min_w_0()
                            .child(div().overflow_hidden().whitespace_nowrap().text_ellipsis().t_sm().font_weight(gpui::FontWeight::SEMIBOLD).child(bot.name.clone()))
                            .child(div().mt_0p5().text_size(zpx(11.)).text_color(hex(t.muted)).overflow_hidden().whitespace_nowrap().text_ellipsis().child(origin)),
                    )
                    .child(stop(div()).child(actions)),
            )
            .child(
                div()
                    .min_h(zpx(12. * 2.6))
                    .t_xs()
                    .line_height(gpui::relative(1.625))
                    .line_clamp(2).text_ellipsis()
                    .text_color(hex(if summary.is_empty() { t.muted } else { t.text_secondary }))
                    .when(summary.is_empty(), |d| d.italic())
                    .child(if summary.is_empty() { "No charter yet.".to_string() } else { summary }),
            )
            .child(
                stop(div())
                    .mt_auto()
                    .flex()
                    .flex_row()
                    .flex_wrap()
                    .items_center()
                    .justify_between()
                    .gap_2()
                    .child(harness_badge(&harness, &self.agent_display_name(&harness), t))
                    .child(
                        div()
                            .flex()
                            .flex_row()
                            .items_center()
                            .gap_2()
                            .when(caps.bot_edit, |d| {
                                d.child(switch_label(
                                    div()
                                        .id(SharedString::from(format!("bot-recruitable-label-{rec_id}")))
                                        .flex()
                                        .flex_row()
                                        .items_center()
                                        .gap_1p5()
                                        .text_size(zpx(11.))
                                        .text_color(hex(t.muted))
                                        .tooltip(|window, cx| gpui_component::tooltip::Tooltip::new("Let other bots recruit this bot").build(window, cx))
                                        .child(Switch::new(SharedString::from(format!("bot-recruitable-{rec_id}"))).checked(bot.recruitable).scale(0.9))
                                        .child("Recruitable"),
                                    bot.recruitable,
                                    false,
                                    cx.listener(move |this, checked: &bool, _, cx| this.set_recruitable(rec_id.clone(), *checked, cx)),
                                ))
                            })
                            .child(
                                Button::new(SharedString::from(format!("bot-chat-{id}")))
                                    .outline()
                                    .sm()
                                    .icon(icon(if starting { "loader-circle" } else { "message-square-plus" }))
                                    .spinning(starting)
                                    .label("Chat")
                                    .disabled(starting)
                                    .on_click(cx.listener(move |this, _, _, cx| this.start_chat_from_page(chat_id.clone(), cx))),
                            ),
                    ),
            )
            .into_any_element()
    }

    /// `agentName`: the detected agent's name, else the id.
    pub(crate) fn agent_display_name(&self, id: &str) -> String {
        self.settings
            .accounts
            .statuses
            .local_agents
            .as_ref()
            .and_then(|s| s.agents.iter().find(|a| a.id == id))
            .map(|a| a.name.clone())
            .unwrap_or_else(|| model::harness_name(id))
    }

    /// `DetailHeader`: "All bots" and "Back to chat", then the `[auto 1fr auto]` row.
    fn detail_header(&self, leading: AnyElement, middle: AnyElement, trailing: Option<AnyElement>, t: &Tokens, cx: &mut Context<Self>) -> AnyElement {
        let muted = hex(t.muted);
        div()
            .flex()
            .flex_col()
            .gap_4()
            .child(
                div()
                    .flex()
                    .flex_row()
                    .items_center()
                    .justify_between()
                    .child(Button::new("bots-all").ghost().sm().ml(zpx(-10.)).text_color(muted).icon(icon("arrow-left")).label("All bots").on_click(cx.listener(|this, _, _, cx| {
                        this.bots_ui.detail = None;
                        this.bots_ui.about_you = false;
                        cx.notify();
                    })))
                    .child(Button::new("bots-back-to-chat").ghost().sm().text_color(muted).label("Back to chat").on_click(cx.listener(|this, _, _, cx| {
                        this.sidebar_ui.page = Page::Chat;
                        cx.notify();
                    }))),
            )
            .child(div().flex().flex_row().items_center().gap_3p5().child(leading).child(div().flex_1().min_w_0().child(middle)).children(trailing))
            .into_any_element()
    }

    /// The bot's detail: header, error, then Profile | Memory.
    fn render_bot_profile(&mut self, bot: &Bot, t: &Tokens, window: &mut Window, cx: &mut Context<Self>) -> Vec<AnyElement> {
        let caps = self.caps();
        let bots = self.page_bots();
        let mut origin = model::bot_origin_label(bot, &bots);
        if let Some(m) = bot.model_ref.as_deref().filter(|m| !m.is_empty()) {
            origin.push_str(&format!(" · {m}"));
        }
        let id = bot.bot_id.clone();
        let harness = bot.harness.clone().unwrap_or_default();
        let starting = self.bots_ui.starting.clone();
        let (edit_bot, chat_id) = (bot.clone(), id.clone());
        let middle = div()
            .child(
                div()
                    .flex()
                    .flex_row()
                    .flex_wrap()
                    .items_center()
                    .gap_2()
                    .child(div().text_size(zpx(19.)).font_weight(gpui::FontWeight::SEMIBOLD).child(bot.name.clone()))
                    .child(harness_badge(&harness, &self.agent_display_name(&harness), t)),
            )
            .child(div().mt_1().t_xs().text_color(hex(t.muted)).child(origin))
            .into_any_element();
        let trailing = div()
            .flex()
            .flex_row()
            .items_center()
            .gap_2()
            .when(caps.bot_edit, |d| {
                d.child(Button::new("bot-profile-edit").outline().icon(icon("pencil")).label("Edit").on_click(cx.listener(
                    move |this, _, window, cx| this.open_bot_editor(Some(edit_bot.clone()), CreatedFrom::Page, window, cx),
                )))
            })
            .child(
                Button::new("bot-profile-chat")
                    .icon(icon(if starting.as_deref() == Some(id.as_str()) { "loader-circle" } else { "message-square-plus" }))
                    .spinning(starting.as_deref() == Some(id.as_str()))
                    .label("Start chat")
                    .disabled(starting.is_some())
                    .on_click(cx.listener(move |this, _, _, cx| this.start_chat_from_page(chat_id.clone(), cx))),
            )
            .into_any_element();
        let mut out = vec![self.detail_header(crate::assets::bot_record_avatar(bot, 44., hex(t.text), hex(t.bg_panel)), middle, Some(trailing), t, cx)];
        if let Some(error) = &self.bots_ui.error {
            out.push(Self::bots_error_line(error, t));
        }
        let memory_tab = caps.memory && self.bots_ui.memory_tab;
        // `Tabs className="gap-4"`: the list, then the open tab's content.
        let tabs = if caps.memory {
            div().flex().child(
                tabs_list(cx)
                    .child(tab_trigger("bot-tab-profile", None, "Profile", !memory_tab, cx).on_click(cx.listener(|this, _, _, cx| {
                        this.bots_ui.memory_tab = false;
                        cx.notify();
                    })))
                    .child(tab_trigger("bot-tab-memory", Some("brain"), "Memory", memory_tab, cx).on_click(cx.listener(|this, _, _, cx| {
                        this.bots_ui.memory_tab = true;
                        cx.notify();
                    }))),
            )
        } else {
            div().t_xs().font_weight(gpui::FontWeight::SEMIBOLD).text_color(hex(t.muted)).child("Profile")
        };
        let content = if memory_tab {
            let hint = format!(
                "{} has no notes yet. It saves what it learns while working — project conventions, decisions, lessons — and you can add your own.",
                bot.name
            );
            self.render_memory_panel(crate::memory_model::MemoryTarget::Bot(bot.bot_id.clone()), hint, window, cx)
        } else {
            self.render_bot_profile_tab(bot, t, cx)
        };
        out.push(div().flex().flex_col().gap_4().child(tabs).child(content).into_any_element());
        out
    }

    /// `BotProfile`.
    fn render_bot_profile_tab(&self, bot: &Bot, t: &Tokens, cx: &mut Context<Self>) -> AnyElement {
        let caps = self.caps();
        let danger = hex(t.danger);
        let mut charter = div()
            .p_5()
            .rounded(zpx(theme::RADIUS_XL))
            .border_1()
            .border_color(hex(t.line))
            .bg(hex(t.bg_inset))
            .child(div().text_size(zpx(11.)).font_weight(gpui::FontWeight::SEMIBOLD).text_color(hex(t.muted)).child("CHARTER"))
            .child(if bot.charter.is_empty() {
                div().mt_2().t_xs().italic().text_color(hex(t.muted)).child("No charter yet. Edit the bot to give it one.")
            } else {
                div().mt_2().text_size(zpx(13.)).line_height(gpui::relative(1.625)).text_color(hex(t.text)).child(bot.charter.clone())
            });
        if !bot.capabilities.is_empty() {
            charter = charter.child(div().mt_4().flex().flex_row().flex_wrap().gap_1p5().children(bot.capabilities.iter().map(|c| badge(BadgeVariant::Secondary, c.clone(), cx))));
        }
        type Toggle = Option<(bool, Box<dyn Fn(&bool, &mut Window, &mut gpui::App)>)>;
        let row = |key: &str, title: &str, body: String, control: AnyElement, toggle: Toggle, first: bool| {
            let row = div()
                .id(SharedString::from(format!("bot-profile-row-{key}")))
                .flex()
                .flex_row()
                .items_center()
                .justify_between()
                .gap_4()
                .px_5()
                .py_3p5()
                .when(!first, |d| d.border_t_1().border_color(hex(t.line_soft)));
            match toggle {
                Some((checked, f)) => switch_label(row, checked, false, f),
                None => row,
            }
            .child(
                div()
                    .min_w_0()
                    .child(div().t_xs().font_weight(gpui::FontWeight::MEDIUM).text_color(hex(t.text)).child(title.to_string()))
                    .child(div().mt_0p5().text_size(zpx(11.)).text_color(hex(t.muted)).child(body)),
            )
            .child(control)
        };
        let (rec_id, del_bot) = (bot.bot_id.clone(), bot.clone());
        let mut settings = div().flex().flex_col().rounded(zpx(theme::RADIUS_XL)).border_1().border_color(hex(t.line)).bg(hex(t.bg_inset));
        let mut first = true;
        if caps.bot_edit {
            settings = settings.child(row(
                "recruitable",
                "Allow other bots to recruit this bot",
                format!("A lead bot can bring {} onto a team and delegate tasks to it.", bot.name),
                Switch::new("bot-profile-recruitable").checked(bot.recruitable).into_any_element(),
                Some((bot.recruitable, Box::new(cx.listener(move |this, checked: &bool, _, cx| this.set_recruitable(rec_id.clone(), *checked, cx))))),
                first,
            ));
            first = false;
        }
        if caps.memory {
            settings = settings.child(row(
                "shared-memory",
                "Shared memory",
                "Every bot also reads what it knows about you.".into(),
                Button::new("bot-profile-about-you")
                    .outline()
                    .sm()
                    .icon(icon("user-round"))
                    .label("About you")
                    .on_click(cx.listener(|this, _, _, cx| this.open_memory(crate::memory_model::MemoryTarget::User, cx)))
                    .into_any_element(),
                None,
                first,
            ));
            first = false;
        }
        if caps.bot_edit {
            settings = settings.child(row(
                "delete",
                "Delete bot",
                format!("Moves {} and its memory to the trash folder.", bot.name),
                Button::new("bot-profile-delete")
                    .outline()
                    .sm()
                    .hover(move |s| s.text_color(danger))
                    .icon(icon("trash"))
                    .label("Delete")
                    .on_click(cx.listener(move |this, _, _, cx| this.confirm_delete_bot_from_page(&del_bot, cx)))
                    .into_any_element(),
                None,
                first,
            ));
            first = false;
        }
        div().flex().flex_col().gap_3p5().child(charter).when(!first, |d| d.child(settings)).into_any_element()
    }

    /// The "About you" view: USER.md's panel.
    fn render_about_you(&mut self, t: &Tokens, window: &mut Window, cx: &mut Context<Self>) -> Vec<AnyElement> {
        let panel = self.render_memory_panel(
            crate::memory_model::MemoryTarget::User,
            "Nothing yet. Bots save what they learn about you here — your preferences, your stack, how you like to work.".into(),
            window,
            cx,
        );
        let leading = div()
            .size(zpx(40.))
            .flex_none()
            .rounded_full()
            .border_1()
            .border_color(hex(t.line))
            .bg(hex(t.bg_raised))
            .flex()
            .items_center()
            .justify_center()
            .text_color(hex(t.coral))
            .child(icon("user-round").size(zpx(19.)))
            .into_any_element();
        let middle = div()
            .child(div().text_size(zpx(19.)).font_weight(gpui::FontWeight::SEMIBOLD).child("About you"))
            .child(div().mt_1().t_xs().text_color(hex(t.muted)).child(
                "What every bot knows about you (USER.md). Bots add to it as they learn; you can edit or undo anything.",
            ))
            .into_any_element();
        vec![self.detail_header(leading, middle, None, t, cx), panel]
    }

    /// `loadBotAccountChoices` for the form's harness (Codex and Claude only): `(ref, label)`,
    /// the saved ref kept when it is no longer registered.
    fn bot_account_choices(&self, harness: &str, saved: &str) -> Option<Vec<(String, String)>> {
        let note = |status: &str| match status {
            "reauth_required" => " · needs sign-in",
            "unavailable" => " · unavailable",
            _ => "",
        };
        let default = |d: bool| if d { " (default)" } else { "" };
        let statuses = &self.settings.accounts.statuses;
        let mut choices: Vec<(String, String)> = match harness {
            "codex" => statuses
                .codex
                .iter()
                .flat_map(|s| &s.accounts)
                .map(|a| {
                    let badge = crate::accounts_model::codex_account_badge(a).1;
                    let name = a.email.clone().unwrap_or_else(|| a.account_ref.clone());
                    (a.account_ref.clone(), format!("{name} · {badge}{}{}", note(&a.status), default(a.is_default)))
                })
                .collect(),
            "claude" => statuses
                .claude
                .iter()
                .flat_map(|s| &s.accounts)
                .map(|a| {
                    let name = a.label.clone().or_else(|| a.email.clone()).unwrap_or_else(|| a.account_ref.clone());
                    let label = [Some(name), a.plan_type.clone()].into_iter().flatten().filter(|s| !s.is_empty()).collect::<Vec<_>>().join(" · ");
                    (format!("claude:{}", a.account_ref), format!("{label}{}{}", note(&a.status), default(a.is_default)))
                })
                .collect(),
            _ => return None,
        };
        if !saved.is_empty() && !choices.iter().any(|(r, _)| r == saved) {
            choices.push((saved.to_string(), format!("{saved} (not registered)")));
        }
        Some(choices)
    }

    pub(crate) fn render_bot_editor(&self, window: &mut Window, cx: &mut Context<Self>) -> Option<AnyElement> {
        let e = self.bots_ui.editor.as_ref()?;
        let t = theme::active(cx);
        let errors = e.errors();
        let shown = |error: &Option<String>| if e.show_errors { error.clone() } else { None };
        // `Field`: an 11px label (a press focuses its control), the hint at its right.
        let field = |key: &str, label: &str, focus: Option<gpui::FocusHandle>, hint: Option<String>, error: Option<String>, body: AnyElement| {
            div()
                .flex()
                .flex_col()
                .gap_1p5()
                .child(
                    div()
                        .flex()
                        .flex_row()
                        .items_baseline()
                        .justify_between()
                        .gap_2()
                        .child(
                            div()
                                .id(SharedString::from(format!("bot-field-label-{key}")))
                                .text_size(zpx(11.))
                                .font_weight(gpui::FontWeight::MEDIUM)
                                .text_color(hex(t.muted))
                                .child(label.to_string())
                                .when_some(focus, |d, focus| d.on_click(move |_, window, cx| window.focus(&focus, cx))),
                        )
                        .children(hint.map(|h| div().text_size(zpx(10.5)).text_color(hex(t.muted).opacity(0.75)).font_features(theme::tabular_nums()).child(h))),
                )
                .child(body)
                .children(error.map(|e| div().text_size(zpx(11.)).text_color(hex(t.danger)).child(e)))
        };
        let [name_focus, intro_focus, model_focus, capability_focus] = [&e.name, &e.intro, &e.model, &e.capability].map(|s| s.read(cx).focus_handle(cx));
        // `ChoiceChip`.
        let chip = |id: String, selected: bool| {
            let (line, text) = (hex(t.line), hex(t.text));
            let ring = hex(t.coral);
            div()
                .id(SharedString::from(id))
                .flex()
                .flex_row()
                .items_center()
                .gap_1p5()
                .px_2p5()
                .py_1p5()
                .rounded(zpx(theme::RADIUS_MD))
                .border_1()
                .t_xs()
                .font_weight(gpui::FontWeight::MEDIUM)
                .cursor_pointer()
                .tab_index(0)
                .focus_visible(move |s| s.shadow(vec![gpui::BoxShadow::new(gpui::px(0.), gpui::px(0.), ring.opacity(0.5)).spread_radius(zpx(2.))]))
                .map(|d| {
                    if selected {
                        d.border_color(hex(t.coral)).bg(hexa(t.coral_soft)).text_color(text)
                    } else {
                        d.border_color(hex(t.line_soft)).bg(hex(t.bg_inset)).text_color(hex(t.muted)).hover(move |s| s.border_color(line).text_color(text))
                    }
                })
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
            form = form.child(field("template", "Start from", None, None, None, chips.into_any_element()));
        }

        form = form.child(field("name", "Name", Some(name_focus), None, shown(&errors.name), Input::new(&e.name).ts(cx).into_any_element()));

        let mut swatches = div().flex_1().min_w_0().flex().flex_row().flex_wrap().gap_2().items_center();
        let (ring_fg, ring_gap, focus_ring) = (hex(t.text).opacity(0.7), hex(t.bg_raised), hex(t.coral));
        for (palette, _) in BOT_AVATAR_PALETTES {
            let selected = e.form.palette == palette;
            // `rounded-[30%] ring-2 ring-foreground/70 ring-offset-2 ring-offset-card`.
            let ring = |color: gpui::Hsla| vec![gpui::BoxShadow::new(gpui::px(0.), gpui::px(0.), ring_gap).spread_radius(zpx(2.)), gpui::BoxShadow::new(gpui::px(0.), gpui::px(0.), color).spread_radius(zpx(4.))];
            swatches = swatches.child(
                div()
                    .id(SharedString::from(format!("bot-avatar-{palette}")))
                    .rounded(zpx(24. * 0.3))
                    .cursor_pointer()
                    .tab_index(0)
                    .when(selected, |d| d.shadow(ring(ring_fg)))
                    .focus_visible(move |s| s.shadow(ring(focus_ring)))
                    .child(swatch(palette, 24.))
                    .on_click(cx.listener(move |this, _, _, cx| {
                        if let Some(e) = this.bots_ui.editor.as_mut() {
                            e.form.palette = palette.to_string();
                        }
                        cx.notify();
                    })),
            );
        }
        // `AvatarPicker`: "Avatar" with Shuffle on its right, then a box with the 64px preview and the swatches.
        let shuffle = Button::new("bot-avatar-shuffle").ghost().xs().h(zpx(24.)).text_size(zpx(11.)).icon(icon("shuffle")).icon_size(12.).label("Shuffle").on_click(cx.listener(|this, _, _, cx| {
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
                .child(
                    div()
                        .flex()
                        .flex_row()
                        .items_baseline()
                        .justify_between()
                        .gap_2()
                        .child(div().text_size(zpx(11.)).font_weight(gpui::FontWeight::MEDIUM).text_color(hex(t.muted)).child("Avatar"))
                        .child(shuffle),
                )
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
                        // `data-av-host`: entering the block plays the avatar's hover reaction.
                        .id("bot-avatar-host")
                        .on_hover(cx.listener(|this, hovered: &bool, _, cx| this.avatar_host_hovered("av-editor", *hovered, cx)))
                        .child({
                            let motion = self.avatar_motion("av-editor".into(), false, false);
                            crate::assets::bot_avatar_motion(&e.form.harness, &e.form.palette, 64., hex(t.text), hex(t.bg_panel), &motion, cx.reduce_motion())
                        })
                        .child(swatches),
                ),
        );

        let charter_len = e.form.charter.trim().encode_utf16().count();
        form = form.child(field(
            "charter",
            "Charter",
            Some(e.charter.read(cx).focus_handle(cx)),
            Some(format!("{} / 4,000", group_thousands(charter_len))),
            shown(&errors.charter),
            div()
                .relative()
                .child(Textarea::new(&e.charter).ts(cx).min_h(zpx(112.)).text_size(zpx(13.)).line_height(gpui::relative(1.625)))
                .when(e.form.charter.is_empty(), |d| {
                    d.child(
                        div()
                            .absolute()
                            .top_0()
                            .left_0()
                            .right_0()
                            .px(zpx(10.))
                            .py(zpx(8.))
                            .text_size(zpx(13.))
                            .line_height(gpui::relative(1.625))
                            .text_color(hex(t.muted))
                            .child(model::CHARTER_PLACEHOLDER),
                    )
                })
                .into_any_element(),
        ));
        form = form.child(field(
            "intro",
            "Intro",
            Some(intro_focus),
            Some(format!("{} / {}", model::normalize_intro(&e.form.intro).encode_utf16().count(), model::BOT_FORM_INTRO_MAX)),
            shown(&errors.intro),
            div()
                .flex()
                .flex_col()
                .gap_1p5()
                .child(Input::new(&e.intro).ts(cx))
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
                .rounded(zpx(theme::RADIUS_MD))
                .border_1()
                .border_dashed()
                .border_color(hex(t.line))
                .t_xs()
                .text_color(hex(t.muted))
                .child("No agents are installed on this computer yet. Install one from Settings, then come back.")
        } else {
            let mut chips = div().flex().flex_row().flex_wrap().gap_1p5();
            for (id, detected) in &choices {
                let agent = id.clone();
                chips = chips.child(
                    chip(format!("bot-agent-{id}"), e.form.harness == *id)
                        .child(harness_mark(id, 14., hex(t.text), hex(t.bg_panel)))
                        .child(self.agent_display_name(id))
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
        form = form.child(field("agent", "Agent", None, None, shown(&errors.harness), agents.into_any_element()));

        // `Account`: the harness's default account, or one registered account.
        if let Some(accounts) = self.bot_account_choices(&e.form.harness, &e.form.account_ref) {
            let current = if e.form.account_ref.is_empty() {
                "Default account".to_string()
            } else {
                accounts.iter().find(|(r, _)| *r == e.form.account_ref).map(|(_, l)| l.clone()).unwrap_or_default()
            };
            let selected = e.form.account_ref.clone();
            let app = cx.entity().downgrade();
            let select = select_trigger("bot-account", current, false, cx).w_full().dropdown_menu(move |mut menu, _, _| {
                let options = std::iter::once((String::new(), "Default account".to_string())).chain(accounts.clone());
                for (account_ref, label) in options {
                    let app = app.clone();
                    menu = menu.item(crate::controls::menu_item(label).checked(account_ref == selected).on_click(move |_, _, cx| {
                        let _ = app.update(cx, |this, cx| {
                            if let Some(e) = this.bots_ui.editor.as_mut() {
                                e.form.account_ref = account_ref.clone();
                            }
                            cx.notify();
                        });
                    }));
                }
                menu
            });
            form = form.child(field("account", "Account", None, None, None, select.into_any_element()));
        }

        // `<datalist id="bot-model-suggestions">`: the agent's models (else `models/list`); while
        // the field has focus, the ones whose id or name contain what is typed float under it.
        let model_field = {
            let typed = e.model.read(cx).value().to_lowercase();
            let focused = e.model.read(cx).focus_handle(cx).is_focused(window);
            let agent_models: Option<Vec<(String, String)>> = self
                .settings
                .accounts
                .statuses
                .local_agents
                .as_ref()
                .and_then(|s| s.agents.iter().find(|a| a.id == e.form.harness))
                .and_then(|a| a.models.as_ref())
                .map(|m| m.iter().map(|m| (m.id.clone(), m.display_name.clone())).collect());
            let suggestions = agent_models.unwrap_or_else(|| e.model_suggestions.iter().map(|m| (m.id.clone(), m.label.clone())).collect());
            let matches: Vec<(String, String)> = suggestions
                .into_iter()
                .filter(|(id, _)| !id.is_empty() && id.to_lowercase() != typed)
                .filter(|(id, label)| id.to_lowercase().contains(&typed) || label.to_lowercase().contains(&typed))
                .collect();
            let width = e.model_width.clone();
            let measure = gpui::canvas(move |bounds, _, _| width.set(f32::from(bounds.size.width)), |_, _, _, _| {}).absolute().size_full();
            let mut column = div().relative().child(measure).child(Input::new(&e.model).ts(cx));
            if focused && !matches.is_empty() {
                let mut list = div()
                    .id("bot-model-suggestions")
                    .w(gpui::px(e.model_width.get().max(1.)))
                    .max_h(zpx(180.))
                    .mt_1()
                    .overflow_y_scroll()
                    .rounded(zpx(theme::RADIUS_MD))
                    .border_1()
                    .border_color(hex(t.line))
                    .bg(hex(t.bg_panel))
                    .shadow(theme::shadow_lg())
                    .py_1()
                    .flex()
                    .flex_col();
                for (id, label) in matches {
                    let pick = id.clone();
                    list = list.child(
                        div()
                            .id(SharedString::from(format!("bot-model-suggestion-{id}")))
                            .px_2()
                            .py_1()
                            .flex()
                            .flex_row()
                            .gap_2()
                            .t_xs()
                            .cursor_pointer()
                            .hover(|s| s.bg(hex(t.bg_hover)))
                            .child(div().font_family(crate::MONO_FONT).child(id))
                            .child(div().text_color(hex(t.muted)).child(label))
                            // Pick on mouse down, before the field loses focus and the list closes.
                            .on_mouse_down(gpui::MouseButton::Left, cx.listener(move |this, _, window, cx| {
                                cx.stop_propagation();
                                if let Some(e) = this.bots_ui.editor.as_mut() {
                                    e.form.model_ref = pick.clone();
                                    e.model.update(cx, |s, cx| s.set_value(pick.clone(), window, cx));
                                }
                                cx.notify();
                            })),
                    );
                }
                column = column.child(div().absolute().top_full().left_0().child(gpui::deferred(gpui::anchored().child(list.scrollbars())).with_priority(1)));
            }
            column.into_any_element()
        };
        form = form.child(field("model", "Model", Some(model_focus), Some("Optional".into()), None, model_field));

        let capability_focused = capability_focus.is_focused(window);
        let mut caps_box = div()
            .flex()
            .flex_row()
            .flex_wrap()
            .items_center()
            .gap_1p5()
            .min_h(zpx(32.))
            .px_2()
            .py_1()
            .rounded(zpx(theme::RADIUS_MD))
            .border_1()
            .border_color(hex(t.line))
            .bg(hex(t.bg_field))
            .when(capability_focused, |d| d.shadow(vec![gpui::BoxShadow::new(gpui::px(0.), gpui::px(0.), hex(t.coral).opacity(0.4)).spread_radius(zpx(2.))]));
        for cap in &e.form.capabilities {
            let c = cap.clone();
            let text = hex(t.text);
            caps_box = caps_box.child(
                div()
                    .flex()
                    .flex_row()
                    .items_center()
                    .gap_1()
                    .px_2()
                    .py_0p5()
                    .rounded_full()
                    .bg(hex(t.bg_hover))
                    .text_size(zpx(11.))
                    .font_weight(gpui::FontWeight::MEDIUM)
                    .text_color(hex(t.text_secondary))
                    .child(cap.clone())
                    .child(
                        div()
                            .id(SharedString::from(format!("bot-cap-remove-{cap}")))
                            .cursor_pointer()
                            .rounded_full()
                            .text_color(hex(t.muted))
                            .hover(move |s| s.text_color(text))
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
                .child(Input::new(&e.capability).appearance(false).h(zpx(24.)).max_h(zpx(24.)).px_0().t_xs()),
        );
        form = form.child(field("capabilities", "Capabilities", Some(capability_focus), None, shown(&errors.capabilities), caps_box.into_any_element()));

        let switch_row = |id: &'static str, title: &str, body: &str, checked: bool, on_toggle: Box<dyn Fn(&bool, &mut Window, &mut gpui::App)>| {
            switch_label(div().id(id), checked, false, on_toggle)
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
                .bg(hex(t.bg_inset))
                .child(
                    div()
                        .min_w_0()
                        .child(div().t_xs().font_weight(gpui::FontWeight::MEDIUM).text_color(hex(t.text)).child(title.to_string()))
                        .child(div().mt_0p5().text_size(zpx(11.)).text_color(hex(t.muted)).child(body.to_string())),
                )
                .child(Switch::new(SharedString::from(format!("{id}-switch"))).checked(checked))
        };
        form = form
            .child(switch_row(
                "bot-editor-recruitable",
                "Allow other bots to recruit this bot",
                "A lead bot can bring it onto a team and delegate tasks to it.",
                e.form.recruitable,
                Box::new(cx.listener(|this, checked: &bool, _, cx| {
                    if let Some(e) = this.bots_ui.editor.as_mut() {
                        e.form.recruitable = *checked;
                    }
                    cx.notify();
                })),
            ))
            .child(switch_row(
                "bot-editor-connectors",
                "Use your connectors",
                "This bot gets the connectors you turned on for its agent.",
                e.host_mcp_servers,
                Box::new(cx.listener(|this, checked: &bool, _, cx| {
                    if let Some(e) = this.bots_ui.editor.as_mut() {
                        e.host_mcp_servers = *checked;
                    }
                    cx.notify();
                })),
            ));
        if let Some(error) = &e.error {
            form = form.child(div().px_3().py_2().rounded(zpx(theme::RADIUS_MD)).border_1().border_color(hexa(t.danger_border)).bg(hexa(t.danger_soft)).t_xs().text_color(hex(t.danger)).child(error.clone()));
        }

        let title = match &e.editing {
            Some(bot) => format!("Edit {}", bot.name),
            None => "New bot".into(),
        };
        let subtitle = if e.editing.is_some() {
            "Changes apply to new chats with this bot."
        } else if self.caps().memory {
            "A named teammate with its own charter, memory, and default agent."
        } else {
            "A named teammate with its own charter and default agent."
        };
        let header = div()
            .flex()
            .flex_row()
            .items_start()
            .justify_between()
            .gap_3()
            .px_5()
            .pt_5()
            .pb_4()
            .border_b_1()
            .border_color(hex(t.line_soft))
            .child(
                div()
                    .flex()
                    .flex_row()
                    .min_w_0()
                    .items_center()
                    .gap_3()
                    .child(crate::assets::bot_avatar(&e.form.harness, &e.form.palette, 40., hex(t.text), hex(t.bg_panel)))
                    .child(
                        div()
                            .min_w_0()
                            .child(div().t_sm().font_weight(gpui::FontWeight::SEMIBOLD).child(title))
                            .child(div().mt_0p5().t_xs().text_color(hex(t.muted)).child(subtitle)),
                    ),
            )
            .child(Button::new("bot-editor-close").ghost().icon_xs().icon(icon("close")).icon_size(16.).disabled(e.saving).on_click(cx.listener(|this, _, _, cx| this.close_bot_editor(cx))));
        let footer = div()
            .flex()
            .flex_row()
            .items_center()
            .justify_end()
            .gap_2()
            .px_5()
            .py_3p5()
            .border_t_1()
            .border_color(hex(t.line_soft))
            .child(Button::new("bot-editor-cancel").outline().label("Cancel").disabled(e.saving).on_click(cx.listener(|this, _, _, cx| this.close_bot_editor(cx))))
            .child(
                Button::new("bot-editor-save")
                    .when(e.saving, |b| b.icon(icon("loader-circle")).spinning(true))
                    .label(if e.editing.is_some() { "Save changes" } else { "Create bot" })
                    .disabled(e.saving || choices.is_empty())
                    .on_click(cx.listener(|this, _, window, cx| this.save_bot_editor(window, cx))),
            );
        let saving = e.saving;
        let card = div()
            .id("bot-editor-dialog")
            .flex()
            .flex_col()
            .min_h_0()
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
            .child(form.scrollbars())
            .child(footer);
        Some(
            modal(620., card)
                .flush()
                .max_h(760., 48.)
                .on_close(cx.listener(move |this, _, _, cx| {
                    if !saving {
                        this.close_bot_editor(cx);
                    }
                }))
                .into_any_element(),
        )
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

/// `repeat(auto-fill, minmax(280px, 1fr))` with `gap-3`: the column count for a grid `width` wide.
fn grid_columns(width: f32) -> u16 {
    (((width + 12.) / (280. + 12.)).floor() as u16).max(1)
}

/// `HarnessBadge`.
fn harness_badge(harness: &str, name: &str, t: &Tokens) -> AnyElement {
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
        .child(harness_mark(harness, 12., hex(t.text), hex(t.bg_panel)))
        .child(name.to_string())
        .into_any_element()
}
