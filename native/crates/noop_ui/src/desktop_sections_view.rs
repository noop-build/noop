//! Settings' "Unified Skills" (`UnifiedHarnessSkillsPanel`), "Updates" (and the Help menu's "Check for
//! Updates"), "Mobile" (`MobileCompanionPanel`) and "Vault" (`VaultSection`), each through the desktop
//! bridge with the renderer's IPC channels, and the one place main's events for them are applied.
//! Vault values typed here go only into `desktop:vault-save`'s argument and are never logged; main
//! lists items without passwords, TOTP keys, card numbers or env values, as it does for the renderer.

use crate::theme::TextSize as _;
use crate::scrollbar::Scrollbars as _;
use crate::theme::zpx;
use std::sync::Arc;

use gpui::{
    AnyElement, AppContext as _, Context, Entity, InteractiveElement as _, IntoElement, ParentElement as _, SharedString,
    StatefulInteractiveElement as _, Styled as _, Subscription, Task, Window, div, img, prelude::FluentBuilder as _, };
use gpui_component::{
    input::{Input, InputEvent, InputState},
    menu::DropdownMenu as _,
};
use serde_json::{Value, json};

use crate::{
    controls::{Button, Checkbox, TsInput as _, select_trigger},
    NoopApp,
    assets::icon,
    connectors_view::alert,
    desktop_sections_model::{self as model, MobileStatus, UnifierSnapshot, UpdateStatus},
    settings_view::{error_text, settings_section},
    theme::{self, Tokens, hex},
    vault_model as vault,
};

#[derive(Default)]
pub struct SkillsUi {
    pub snapshot: UnifierSnapshot,
    pub busy: bool,
    query: Option<Entity<InputState>>,
    _subs: Vec<Subscription>,
}

#[derive(Default)]
pub struct UpdatesUi {
    pub status: UpdateStatus,
    /// `capabilities.appVersion` (`'0.0.0'` until read).
    pub app_version: Option<String>,
}

#[derive(Default)]
pub struct MobileUi {
    pub status: Option<MobileStatus>,
    pub operation: Option<&'static str>,
    pub error: Option<String>,
    pub copied: bool,
    /// The decoded QR image of the current offer, by its data URL.
    qr: Option<(String, Arc<gpui::Image>)>,
    tick: Option<Task<()>>,
}

/// The Vault form (`VaultForm`).
pub struct VaultEditor {
    pub kind: &'static str,
    pub item: Option<vault::Item>,
    inputs: Vec<(&'static str, Entity<InputState>)>,
    emails: Vec<Entity<InputState>>,
    phones: Vec<Entity<InputState>>,
    pub auth: String,
    pub remove_totp: bool,
}

/// The open dialog's page (`ItemView`, or the Link page).
#[derive(Clone, Debug, PartialEq)]
pub enum VaultView {
    Detail(String),
    Remove(String),
    Form,
    Link,
}

/// `LinkWalletStatus`.
#[derive(Clone, Debug, Default, serde::Deserialize)]
#[serde(default)]
pub struct LinkStatus {
    pub state: String,
    pub phrase: Option<String>,
    pub error: Option<String>,
}

#[derive(Default)]
pub struct VaultUi {
    pub view: Option<VaultView>,
    pub busy: bool,
    /// The search field replaces the category tabs.
    pub searching: bool,
    pub items: Option<Vec<vault::Item>>,
    pub filter: Option<&'static str>,
    pub error: String,
    pub copied: bool,
    /// The env value's copy failure, shown in its row.
    pub copy_error: String,
    pub editor: Option<VaultEditor>,
    /// The empty required field the last Save stopped at (its hint shows under it).
    pub missing: Option<&'static str>,
    /// The transcript's Save to Vault card the editor saves for (card id, wait for save).
    pub card: Option<(String, bool)>,
    pub link: LinkStatus,
    pub link_disconnecting: bool,
    /// Empty the search at the next render (`setQuery('')` after a save).
    clear_query: bool,
    query: Option<Entity<InputState>>,
    _subs: Vec<Subscription>,
}

impl NoopApp {
    /// Main → renderer events of the bridged sections ported after the first four.
    pub(crate) fn apply_bridge_section_event(&mut self, channel: &str, payload: &Value, cx: &mut Context<Self>) -> bool {
        match channel {
            "desktop:harness-unifier-changed" => {
                self.settings.skills.snapshot = serde_json::from_value(payload.clone()).unwrap_or_default();
                // `platform.unifier` also feeds the composer's `$` menu.
                if self.host.capabilities().desktop_skills {
                    self.chat.skills_loaded = true;
                    self.chat.skills = crate::composer_model::unifier_skills(payload);
                    self.sync_skill_tokens(cx);
                }
            }
            "desktop:update-status-changed" => self.settings.updates.status = serde_json::from_value(payload.clone()).unwrap_or_default(),
            "desktop:mobile-companion-changed" => {
                self.settings.mobile.status = serde_json::from_value(payload.clone()).ok();
                self.ensure_mobile_tick(cx);
            }
            _ => return self.apply_connectors_event(channel, payload, cx),
        }
        true
    }

    /// One `desktop_invoke` whose answer goes to `done`.
    fn bridge_call(&mut self, channel: &'static str, args: Vec<Value>, cx: &mut Context<Self>, done: impl FnOnce(&mut Self, anyhow::Result<Value>, &mut Context<Self>) + 'static) {
        let host = self.host.clone();
        cx.notify();
        let task = cx.spawn(async move |this, cx| {
            let result = host.desktop_invoke(channel, args).await;
            let _ = this.update(cx, |this, cx| {
                done(this, result, cx);
                cx.notify();
            });
        });
        self._tasks.push(task);
    }

    /// What `useDesktopPlatformState` and the panels load at start, for these sections.
    pub(crate) fn load_bridge_sections(&mut self, cx: &mut Context<Self>) {
        let caps = self.caps();
        if !(caps.desktop_skills || caps.desktop_updates || caps.desktop_mobile) {
            return;
        }
        self.ensure_desktop_events(cx);
        if caps.desktop_skills {
            // `.catch(() => HARNESS_UNIFIER_DEFAULT)`.
            self.bridge_call("desktop:get-harness-unifier-status", Vec::new(), cx, |this, result, _| {
                this.settings.skills.snapshot = result.ok().and_then(|v| serde_json::from_value(v).ok()).unwrap_or_default();
            });
        }
        if caps.desktop_updates {
            self.load_updates(cx);
        }
        if caps.desktop_mobile {
            self.bridge_call("desktop:mobile-companion-get-status", Vec::new(), cx, |this, result, cx| {
                if let Ok(status) = result {
                    this.settings.mobile.status = serde_json::from_value(status).ok();
                    this.ensure_mobile_tick(cx);
                }
            });
        }
    }

    /// The update status and the app version; the Help menu needs them outside Settings too.
    pub(crate) fn load_updates(&mut self, cx: &mut Context<Self>) {
        if !self.caps().desktop_updates {
            return;
        }
        self.ensure_desktop_events(cx);
        self.bridge_call("desktop:get-update-status", Vec::new(), cx, |this, result, _| {
            if let Ok(status) = result {
                this.settings.updates.status = serde_json::from_value(status).unwrap_or_default();
            }
        });
        self.bridge_call("desktop:get-capabilities", Vec::new(), cx, |this, result, _| {
            if let Ok(caps) = result {
                this.settings.updates.app_version = caps["appVersion"].as_str().map(str::to_string);
            }
        });
    }

    /// "Check for updates" (Settings) and "Check for Updates" (Help): the status arrives as main's event.
    pub fn check_for_updates(&mut self, cx: &mut Context<Self>) {
        self.bridge_call("desktop:check-for-update", Vec::new(), cx, |_, _, _| {});
    }

    /// "Sync": `unifier.sync()` keeps main's answer.
    pub fn sync_skills(&mut self, cx: &mut Context<Self>) {
        self.settings.skills.busy = true;
        self.bridge_call("desktop:sync-harness-unifier", Vec::new(), cx, |this, result, _| {
            this.settings.skills.busy = false;
            if let Ok(snapshot) = result {
                this.settings.skills.snapshot = serde_json::from_value(snapshot).unwrap_or_default();
            }
        });
    }

    /// `run(name, action)` of the Mobile panel.
    pub fn mobile_call(&mut self, operation: &'static str, channel: &'static str, args: Vec<Value>, cx: &mut Context<Self>) {
        let ui = &mut self.settings.mobile;
        if ui.operation.is_some() {
            return;
        }
        ui.operation = Some(operation);
        ui.error = None;
        self.bridge_call(channel, args, cx, |this, result, cx| {
            this.settings.mobile.operation = None;
            match result {
                Ok(status) => {
                    this.settings.mobile.status = serde_json::from_value(status).ok();
                    this.ensure_mobile_tick(cx);
                }
                Err(error) => this.settings.mobile.error = Some(error_text(&error, "")),
            }
        });
    }

    /// The offer's countdown: a render every second while an offer is pending.
    fn ensure_mobile_tick(&mut self, cx: &mut Context<Self>) {
        let has_offer = self.settings.mobile.status.as_ref().is_some_and(|s| s.pending_offer.is_some());
        if !has_offer {
            self.settings.mobile.tick = None;
            return;
        }
        if self.settings.mobile.tick.is_some() {
            return;
        }
        self.settings.mobile.tick = Some(cx.spawn(async move |this, cx| {
            loop {
                cx.background_executor().timer(std::time::Duration::from_secs(1)).await;
                if this.update(cx, |_, cx| cx.notify()).is_err() {
                    break;
                }
            }
        }));
    }

    /// "Copy pairing code": the deep link, then "Copied" for 1.6 s.
    pub fn copy_pairing_code(&mut self, cx: &mut Context<Self>) {
        let Some(link) = self.settings.mobile.status.as_ref().and_then(|s| s.pending_offer.as_ref()).map(|o| o.deep_link.clone()) else { return };
        self.copy_text(link, cx);
        self.settings.mobile.copied = true;
        cx.notify();
        let task = cx.spawn(async move |this, cx| {
            cx.background_executor().timer(std::time::Duration::from_millis(1600)).await;
            let _ = this.update(cx, |this, cx| {
                this.settings.mobile.copied = false;
                cx.notify();
            });
        });
        self._tasks.push(task);
    }

    fn ensure_section_inputs(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.settings.skills.query.is_none() {
            let query = cx.new(|cx| InputState::new(window, cx).placeholder("Filter symlinked skills…"));
            let sub = cx.subscribe(&query, |_, _, event: &InputEvent, cx| {
                if matches!(event, InputEvent::Change) {
                    cx.notify();
                }
            });
            self.settings.skills.query = Some(query);
            self.settings.skills._subs = vec![sub];
        }
        if self.settings.vault.query.is_none() {
            let query = cx.new(|cx| InputState::new(window, cx).placeholder("Search Vault"));
            // `onBlur={() => { if (!query.trim()) closeSearch() }}`.
            let sub = cx.subscribe(&query, |this, state, event: &InputEvent, cx| match event {
                InputEvent::Change => cx.notify(),
                InputEvent::Blur if state.read(cx).value().trim().is_empty() => {
                    this.settings.vault.searching = false;
                    cx.notify();
                }
                _ => {}
            });
            self.settings.vault.query = Some(query);
            self.settings.vault._subs = vec![sub];
        }
    }

    /// The whole "Unified Skills" section.
    pub(crate) fn render_skills(&mut self, t: &Tokens, window: &mut Window, cx: &mut Context<Self>) -> AnyElement {
        self.ensure_section_inputs(window, cx);
        let ui = &self.settings.skills;
        let snapshot = &ui.snapshot;
        let syncing = ui.busy || snapshot.syncing;
        let query_input = ui.query.clone().unwrap();
        let query = query_input.read(cx).value().to_string();
        let sync = Button::new("skills-sync")
            .outline()
            .sm()
            .icon(icon("refresh-cw"))
            .icon_size(13.)
            .spinning(syncing)
            .label(if syncing { "Unifying…" } else { "Sync" })
            .disabled(syncing)
            .on_click(cx.listener(|this, _, _, cx| this.sync_skills(cx)));
        let visible = model::filter_skills(snapshot, &query);
        let mut list = div().id("skills-list").mt_3().max_h(zpx(320.)).overflow_y_scroll().rounded(zpx(theme::RADIUS_LG)).border_1().border_color(hex(t.line)).bg(hex(t.bg_raised));
        if visible.is_empty() {
            list = list.child(div().px_4().py_6().text_center().t_xs().text_color(hex(t.muted)).child(model::skills_empty_text(snapshot)));
        }
        for (ix, skill) in visible.iter().enumerate() {
            let mut name = div().flex().flex_row().flex_wrap().items_center().gap_1p5().child(div().text_color(hex(t.coral)).child(icon("sparkles").size(zpx(12.)))).child(div().font_weight(gpui::FontWeight::SEMIBOLD).child(skill.name.clone()));
            if skill.is_symlink {
                name = name.child(skill_badge(true, cx).child(icon("link-2").size(zpx(10.))).child("Symlink"));
            }
            let mut text = div().flex_1().min_w_0().flex().flex_col().gap_1().child(name);
            if !skill.description.is_empty() {
                text = text.child(div().text_size(zpx(11.)).text_color(hex(t.muted)).overflow_hidden().whitespace_nowrap().text_ellipsis().child(skill.description.clone()));
            }
            let owners = div().flex().flex_row().flex_wrap().items_center().gap_1().children(skill.owners.iter().map(|o| skill_badge(false, cx).child(o.clone())));
            list = list.child(
                div()
                    .id(SharedString::from(format!("desktop-unified-skill-{}", skill.slug)))
                    .flex()
                    .flex_row()
                    .flex_wrap()
                    .items_start()
                    .justify_between()
                    .gap_3()
                    .px_3p5()
                    .py_2p5()
                    .t_xs()
                    .when(ix > 0, |d| d.border_t_1().border_color(hex(t.line_soft)))
                    .child(text)
                    .child(owners),
            );
        }
        let mut footer = div().mt_2p5().flex().flex_row().flex_wrap().items_center().justify_between().gap_2().text_size(zpx(11.)).text_color(hex(t.muted)).child(div().font_family(crate::MONO_FONT).overflow_hidden().text_ellipsis().child(snapshot.skills.skills_dir.clone()));
        if snapshot.skills.cleaned_stale_links > 0 {
            footer = footer.child(format!("Cleaned {} stale symlinks", snapshot.skills.cleaned_stale_links));
        }
        settings_section(
            t,
            "settings-unified-skills".into(),
            model::skills_title(snapshot).into(),
            "Symlinks all global Agent Skills from your connected agent harnesses into ~/.noop/skills.",
            Some(sync.into_any_element()),
        )
        .child(div().mt_3p5().flex().flex_row().items_center().child(div().flex_1().min_w(zpx(192.)).max_w(zpx(320.)).child(Input::new(&query_input).ts(cx))))
        .children(snapshot.error.clone().map(|e| alert(true, e, cx).mt_3()))
        .child(list.scrollbars())
        .child(footer)
        .into_any_element()
    }

    /// The "Updates" section body.
    pub(crate) fn render_updates(&mut self, t: &Tokens, cx: &mut Context<Self>) -> Vec<AnyElement> {
        let ui = &self.settings.updates;
        vec![
            div()
                .flex()
                .flex_row()
                .items_center()
                .justify_between()
                .gap_5()
                .pt_3p5()
                .child(
                    div()
                        .flex()
                        .flex_col()
                        .gap_1()
                        .child(div().t_xs().font_weight(crate::theme::medium()).child(model::update_title(&ui.status)))
                        .child(div().text_size(zpx(11.)).text_color(hex(t.muted)).child(format!("Current version {}", ui.app_version.as_deref().unwrap_or("0.0.0")))),
                )
                .child(Button::new("updates-check").outline().label("Check for updates").on_click(cx.listener(|this, _, _, cx| this.check_for_updates(cx))))
                .into_any_element(),
        ]
    }

    /// The whole "Mobile" section.
    pub(crate) fn render_mobile(&mut self, t: &Tokens, cx: &mut Context<Self>) -> AnyElement {
        let ui = &self.settings.mobile;
        let action = Button::new("mobile-pair")
            .sm()
            .label(if ui.operation == Some("pairing") { "Preparing…" } else { "Pair a phone" })
            .disabled(ui.operation.is_some())
            .on_click(cx.listener(|this, _, _, cx| this.mobile_call("pairing", "desktop:mobile-companion-create-offer", Vec::new(), cx)));
        let mut section = settings_section(t, "settings-mobile".into(), "Mobile".into(), "Pair a phone on the same network to follow your local projects.", Some(action.into_any_element())).child(
            div().flex().flex_row().items_center().justify_between().gap_5().pt_3p5().child(
                div()
                    .flex()
                    .flex_col()
                    .gap_1()
                    .child(div().t_xs().font_weight(crate::theme::medium()).child("Listener"))
                    .child(div().text_size(zpx(11.)).text_color(hex(t.muted)).child(model::listener_text(ui.status.as_ref()))),
            ),
        );
        if let Some(error) = &ui.error {
            section = section.child(alert(true, error.clone(), cx).mt_3());
        }
        let offer = ui.status.as_ref().and_then(|s| s.pending_offer.clone());
        let now = web_time::SystemTime::now().duration_since(web_time::UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0);
        if let Some(offer) = offer
            && offer.expires_at - now > 0
        {
            if self.settings.mobile.qr.as_ref().is_none_or(|(url, _)| *url != offer.qr_data_url)
                && let Some(png) = model::png_from_data_url(&offer.qr_data_url)
            {
                self.settings.mobile.qr = Some((offer.qr_data_url.clone(), Arc::new(gpui::Image::from_bytes(gpui::ImageFormat::Png, png))));
            }
            let qr = self.settings.mobile.qr.as_ref().map(|(_, image)| image.clone());
            let copied = self.settings.mobile.copied;
            section = section.child(
                div()
                    .mt_3()
                    .flex()
                    .flex_row()
                    .items_start()
                    .gap_4()
                    .p_3p5()
                    .rounded(zpx(theme::RADIUS_LG))
                    .border_1()
                    .border_color(hex(t.line))
                    .bg(hex(t.bg_panel))
                    .child(div().size(zpx(160.)).flex_none().p_1().rounded(zpx(theme::RADIUS_XS)).bg(gpui::white()).children(qr.map(|image| img(image).size_full())))
                    .child(
                        div()
                            .flex_1()
                            .min_w_0()
                            .flex()
                            .flex_col()
                            .gap_2()
                            .child(div().text_size(zpx(11.)).text_color(hex(t.muted)).child("Scan this code with the Noop mobile app."))
                            .child({
                                let endpoint = offer.endpoint.clone();
                                div()
                                    .id("mobile-endpoint")
                                    .font_family(crate::MONO_FONT)
                                    .t_xs()
                                    .text_color(hex(t.text_secondary))
                                    .overflow_hidden()
                                    .whitespace_nowrap()
                                    .text_ellipsis()
                                    .tooltip(move |window, cx| gpui_component::tooltip::Tooltip::new(endpoint.clone()).build(window, cx))
                                    .child(offer.endpoint.clone())
                            })
                            .child(div().text_size(zpx(11.)).text_color(hex(t.muted)).child(model::expires_text(offer.expires_at - now)))
                            .child(div().flex().child(Button::new("mobile-copy").outline().sm().label(if copied { "Copied" } else { "Copy pairing code" }).child(icon("copy").size(zpx(13.))).on_click(cx.listener(|this, _, _, cx| this.copy_pairing_code(cx))))),
                    ),
            );
        }
        let ui = &self.settings.mobile;
        let devices = ui.status.as_ref().map(|s| s.devices.clone()).unwrap_or_default();
        if devices.is_empty() {
            section = section.child(div().pt_3p5().t_xs().text_color(hex(t.muted)).child("No paired devices."));
        } else {
            let busy = ui.operation.is_some();
            let mut rows = div().mt_3().flex().flex_col().rounded(zpx(theme::RADIUS_LG)).border_1().border_color(hex(t.line)).bg(hex(t.bg_raised));
            for (ix, device) in devices.iter().enumerate() {
                let id = device.device_id.clone();
                rows = rows.child(
                    div()
                        .flex()
                        .flex_row()
                        .items_center()
                        .justify_between()
                        .gap_3()
                        .px_3p5()
                        .py_2p5()
                        .t_xs()
                        .when(ix > 0, |d| d.border_t_1().border_color(hex(t.line_soft)))
                        .child(
                            div()
                                .flex()
                                .flex_col()
                                .gap_0p5()
                                .min_w_0()
                                .child(div().font_weight(crate::theme::medium()).overflow_hidden().whitespace_nowrap().text_ellipsis().child(device.name.clone()))
                                .child(div().text_size(zpx(11.)).text_color(hex(t.muted)).child(model::last_seen_text(device))),
                        )
                        .child(Button::new(SharedString::from(format!("mobile-remove-{id}"))).ghost().sm().icon(icon("trash")).icon_size(13.).label("Remove").disabled(busy).on_click(cx.listener(move |this, _, _, cx| {
                            this.mobile_call("removing", "desktop:mobile-companion-remove-device", vec![json!(id)], cx)
                        }))),
                );
            }
            section = section.child(rows);
        }
        section.into_any_element()
    }

    /// Types the skills filter (headless scripts).
    pub fn set_skills_query(&mut self, value: &str, window: &mut Window, cx: &mut Context<Self>) {
        self.ensure_section_inputs(window, cx);
        let query = self.settings.skills.query.clone().unwrap();
        let value = value.to_string();
        query.update(cx, |s, cx| s.set_value(value, window, cx));
    }

    /// Types into one Vault editor field (headless scripts); `email` / `phone` are the first row.
    pub fn set_vault_field(&mut self, field: &str, value: &str, window: &mut Window, cx: &mut Context<Self>) {
        let Some(editor) = self.settings.vault.editor.as_ref() else { return };
        let input = match field {
            "email" => editor.emails.first().cloned(),
            "phone" => editor.phones.first().cloned(),
            _ => editor.inputs.iter().find(|(n, _)| *n == field).map(|(_, i)| i.clone()),
        };
        let Some(input) = input else { return };
        let value = value.to_string();
        input.update(cx, |s, cx| s.set_value(value, window, cx));
    }

    // ---- Vault ----

    /// `VaultDialog card={card}`: opens straight on the add form, prefilled from the card;
    /// Save passes the card id and closes the dialog.
    pub fn open_vault_card_editor(&mut self, card_id: String, kind: &'static str, values: &[(&'static str, String)], wait_for_save: bool, window: &mut Window, cx: &mut Context<Self>) {
        self.settings.vault.error.clear();
        self.open_vault_editor(kind, None, window, cx);
        for (field, value) in values {
            self.set_vault_field(field, value, window, cx);
        }
        self.settings.vault.card = Some((card_id, wait_for_save));
    }

    /// `load`: lists the items (`vault.list()` on the section's mount) and reads Link's status
    /// (`useLinkWallet`).
    pub fn open_vault(&mut self, cx: &mut Context<Self>) {
        let ui = &mut self.settings.vault;
        ui.view = None;
        ui.searching = false;
        ui.clear_query = true;
        ui.items = None;
        ui.filter = None;
        ui.error.clear();
        ui.editor = None;
        ui.copied = false;
        self.bridge_call("desktop:vault-list", Vec::new(), cx, |this, result, _| match result {
            Ok(items) => this.settings.vault.items = Some(serde_json::from_value(items).unwrap_or_default()),
            Err(error) => this.settings.vault.error = error_text(&error, "Could not open Vault."),
        });
        self.ensure_desktop_events(cx);
        self.bridge_call("desktop:link-wallet-status", Vec::new(), cx, |this, result, _| {
            if let Ok(status) = result {
                this.settings.vault.link = serde_json::from_value(status).unwrap_or_default();
            }
        });
    }

    pub fn close_vault(&mut self, cx: &mut Context<Self>) {
        if self.settings.vault.busy {
            return;
        }
        let ui = &mut self.settings.vault;
        ui.view = None;
        ui.editor = None;
        ui.card = None;
        ui.error.clear();
        cx.notify();
    }

    /// A row's detail view.
    pub fn open_vault_detail(&mut self, id: String, cx: &mut Context<Self>) {
        let ui = &mut self.settings.vault;
        ui.error.clear();
        ui.copied = false;
        ui.copy_error.clear();
        ui.editor = None;
        ui.view = Some(VaultView::Detail(id));
        cx.notify();
    }

    /// The form's Cancel: back to the item's detail when editing, else closed.
    pub fn vault_back(&mut self, cx: &mut Context<Self>) {
        let id = self.settings.vault.editor.as_ref().and_then(|e| e.item.as_ref()).map(|i| i.id.clone()).filter(|_| self.settings.vault.card.is_none());
        match id {
            Some(id) => self.open_vault_detail(id, cx),
            None => self.close_vault(cx),
        }
    }

    /// `setView({ mode: 'form', kind, id })`: the form with the item's saved values (secrets stay empty).
    pub fn open_vault_editor(&mut self, kind: &'static str, item: Option<vault::Item>, window: &mut Window, cx: &mut Context<Self>) {
        let input = |value: String, placeholder: String, masked: bool, window: &mut Window, cx: &mut Context<Self>| {
            cx.new(|cx| {
                let mut s = InputState::new(window, cx).placeholder(placeholder).masked(masked);
                s.set_value(value, window, cx);
                s
            })
        };
        let mut inputs = Vec::new();
        for (name, _, _, _, masked) in vault::fields(kind, item.as_ref()) {
            let value = vault::default_value(name, item.as_ref());
            let placeholder = vault::placeholder(kind, name, item.as_ref());
            inputs.push((name, input(value, placeholder, masked, window, cx)));
        }
        let (mut emails, mut phones) = (Vec::new(), Vec::new());
        if kind == "contact" {
            for value in vault::contact_list(item.as_ref(), true) {
                emails.push(input(value, String::new(), false, window, cx));
            }
            for value in vault::contact_list(item.as_ref(), false) {
                phones.push(input(value, String::new(), false, window, cx));
            }
        }
        let auth = item.as_ref().and_then(|i| i.auth.clone()).unwrap_or_else(|| "bearer".into());
        let ui = &mut self.settings.vault;
        ui.missing = None;
        ui.error.clear();
        ui.view = Some(VaultView::Form);
        ui.editor = Some(VaultEditor { kind, item, inputs, emails, phones, auth, remove_totp: false });
        cx.notify();
    }

    /// "Add phone" / "Add email".
    fn add_vault_contact_row(&mut self, emails: bool, window: &mut Window, cx: &mut Context<Self>) {
        let row = cx.new(|cx| InputState::new(window, cx));
        if let Some(e) = self.settings.vault.editor.as_mut() {
            if emails { e.emails.push(row) } else { e.phones.push(row) }
        }
        cx.notify();
    }

    fn vault_values(&self, cx: &gpui::App) -> Vec<(&'static str, String)> {
        let Some(editor) = self.settings.vault.editor.as_ref() else { return Vec::new() };
        let mut values: Vec<(&'static str, String)> = Vec::new();
        for (name, _, _, max, _) in vault::fields(editor.kind, editor.item.as_ref()) {
            let mut value = editor.inputs.iter().find(|(n, _)| *n == name).map(|(_, i)| i.read(cx).value().to_string()).unwrap_or_default();
            // `maxLength`.
            if let Some(max) = max
                && value.encode_utf16().count() > max
            {
                value = value.chars().scan(0, |n, c| { *n += c.len_utf16(); (*n <= max).then_some(c) }).collect();
            }
            values.push((name, value));
        }
        values
    }

    /// Submit: save, then close (the filter follows the saved kind).
    pub fn save_vault_item(&mut self, cx: &mut Context<Self>) {
        let values = self.vault_values(cx);
        let ui = &self.settings.vault;
        let Some(editor) = ui.editor.as_ref() else { return };
        if ui.busy {
            return;
        }
        let fields = vault::fields(editor.kind, editor.item.as_ref());
        let missing = vault::missing_required(&fields, &values);
        let kind = editor.kind;
        let mut draft = vault::draft(kind, editor.item.as_ref().map(|i| i.id.as_str()), &values, (kind == "env").then_some(editor.auth.as_str()), editor.remove_totp);
        if kind == "contact" {
            let list = |rows: &[Entity<InputState>]| rows.iter().map(|r| r.read(cx).value().to_string()).collect::<Vec<_>>();
            vault::contact_draft(&mut draft, &values, &list(&editor.emails), &list(&editor.phones));
        }
        let ui = &mut self.settings.vault;
        ui.missing = missing;
        if ui.missing.is_some() {
            cx.notify();
            return;
        }
        ui.busy = true;
        ui.error.clear();
        let mut args = vec![draft];
        args.extend(ui.card.as_ref().map(|(id, _)| json!(id)));
        self.bridge_call("desktop:vault-save", args, cx, move |this, result, cx| {
            let ui = &mut this.settings.vault;
            ui.busy = false;
            match result {
                Ok(_) if ui.card.is_some() => this.close_vault(cx),
                Ok(items) => {
                    ui.items = Some(serde_json::from_value(items).unwrap_or_default());
                    if ui.filter.is_some() {
                        ui.filter = Some(kind);
                    }
                    this.close_vault(cx);
                }
                Err(error) => ui.error = error_text(&error, "Could not save the item."),
            }
        });
    }

    fn vault_view_id(&self) -> Option<String> {
        match &self.settings.vault.view {
            Some(VaultView::Detail(id) | VaultView::Remove(id)) => Some(id.clone()),
            _ => None,
        }
    }

    /// `RemoveConfirm`'s Remove: `vault.remove(id)`, then closed.
    pub fn remove_vault_item(&mut self, cx: &mut Context<Self>) {
        let Some(id) = self.vault_view_id() else { return };
        self.settings.vault.busy = true;
        self.settings.vault.error.clear();
        self.bridge_call("desktop:vault-remove", vec![json!(id)], cx, |this, result, cx| {
            this.settings.vault.busy = false;
            match result {
                Ok(items) => {
                    this.settings.vault.items = Some(serde_json::from_value(items).unwrap_or_default());
                    this.close_vault(cx);
                }
                Err(error) => this.settings.vault.error = error_text(&error, "Could not remove the item."),
            }
        });
    }

    /// "Revoke": the detail view stays on the item.
    pub fn revoke_vault_access(&mut self, agent_id: String, scope: Option<&'static str>, _window: &mut Window, cx: &mut Context<Self>) {
        let Some(id) = self.vault_view_id() else { return };
        self.settings.vault.busy = true;
        self.settings.vault.error.clear();
        let mut args = vec![json!(id), json!(agent_id)];
        args.extend(scope.map(|s| json!(s)));
        self.bridge_call("desktop:vault-revoke", args, cx, |this, result, _| {
            this.settings.vault.busy = false;
            match result {
                Ok(items) => this.settings.vault.items = Some(serde_json::from_value(items).unwrap_or_default()),
                Err(error) => this.settings.vault.error = error_text(&error, "Could not revoke access."),
            }
        });
    }

    /// The env secret's copy button: main copies the value; the answer says whether it did.
    pub fn copy_vault_env(&mut self, cx: &mut Context<Self>) {
        let Some(id) = self.vault_view_id() else { return };
        self.settings.vault.copy_error.clear();
        self.bridge_call("desktop:vault-copy-env", vec![json!(id)], cx, |this, result, _| match result {
            Ok(copied) => this.settings.vault.copied = copied.as_bool().unwrap_or(false),
            Err(error) => this.settings.vault.copy_error = error_text(&error, "Could not copy the secret."),
        });
    }

    /// `useLinkWallet`'s calls: an answer with a status replaces it; a failure keeps the state
    /// (a pending connect falls back to disconnected) with the error.
    fn link_call(&mut self, channel: &'static str, cx: &mut Context<Self>) {
        self.bridge_call(channel, Vec::new(), cx, move |this, result, _| {
            let link = &mut this.settings.vault.link;
            match result {
                Ok(Value::Null) if channel == "desktop:link-wallet-cancel" => *link = LinkStatus { state: "disconnected".into(), ..Default::default() },
                Ok(Value::Null) => {}
                Ok(status) => *link = serde_json::from_value(status).unwrap_or_default(),
                Err(error) => {
                    let state = if link.state == "connecting" { "disconnected".into() } else { link.state.clone() };
                    *link = LinkStatus { state, phrase: None, error: Some(error_text(&error, "Could not reach Link.")) };
                }
            }
            if channel == "desktop:link-wallet-disconnect" {
                this.settings.vault.link_disconnecting = false;
            }
        });
    }

    pub fn link_connect(&mut self, cx: &mut Context<Self>) {
        // The phrase takes a few seconds: link-cli has to start first.
        self.settings.vault.link = LinkStatus { state: "connecting".into(), ..Default::default() };
        self.link_call("desktop:link-wallet-connect", cx);
    }

    fn link_disconnect(&mut self, cx: &mut Context<Self>) {
        self.settings.vault.link_disconnecting = true;
        self.link_call("desktop:link-wallet-disconnect", cx);
    }

    fn open_link_page(&mut self, cx: &mut Context<Self>) {
        self.settings.vault.view = Some(VaultView::Link);
        cx.notify();
    }

    /// The "Vault" section (`VaultSection`), embedded in Settings: the category tabs (or the
    /// search field), "Add item", the list box and the footer line.
    pub(crate) fn render_vault_section(&mut self, t: &Tokens, window: &mut Window, cx: &mut Context<Self>) -> AnyElement {
        self.ensure_section_inputs(window, cx);
        if std::mem::take(&mut self.settings.vault.clear_query)
            && let Some(query) = self.settings.vault.query.clone()
        {
            query.update(cx, |s, cx| s.set_value("", window, cx));
        }
        let ui = &self.settings.vault;
        let query_input = ui.query.clone().unwrap();
        let query = query_input.read(cx).value().trim().to_string();
        let items = ui.items.clone().unwrap_or_default();
        let matches = vault::matches(&items, &query);
        let filter = ui.filter;
        let link_connected = ui.link.state == "connected";
        let link_matches = "link pay from your link wallet".contains(&query.to_lowercase());
        let app = cx.entity().downgrade();
        let add = Button::new("vault-add")
            .strong()
            .pill()
            .label("Add item")
            .child(icon("chevron-down").size(zpx(16.)))
            .disabled(ui.items.is_none())
            // `DropdownMenuContent align="end" className="min-w-44"`; items `h-9 text-[13px]`, `gap-2` to
            // the 14px icon. PopupMenu rows are 2px apart, so a row is 34px (35 at the menu's ends).
            .dropdown_menu_with_anchor(gpui::Anchor::TopRight, move |mut menu, _, _| {
                menu = menu.min_w(zpx(176.));
                let last = vault::ORDER.len() - 1;
                for (ix, kind) in vault::ORDER.into_iter().enumerate() {
                    let app = app.clone();
                    let row = gpui_component::menu::PopupMenuItem::element(move |_, _| {
                        div()
                            .flex_1()
                            .min_w_0()
                            .flex()
                            .flex_row()
                            .items_center()
                            .gap_2()
                            .h(zpx(34.))
                            .when(ix == 0, |d| d.mt(zpx(1.)))
                            .when(ix == last, |d| d.mb(zpx(1.)))
                            .text_size(zpx(13.))
                            .child(icon(vault::category(kind).2))
                            .child(vault::add_label(kind))
                    });
                    menu = menu.item(row.on_click(move |_, window, cx| {
                        let _ = app.update(cx, |this, cx| this.open_vault_editor(kind, None, window, cx));
                    }));
                }
                menu
            });
        let mut bar = div().flex().flex_row().min_w_0().items_center().gap_2();
        if ui.searching {
            bar = bar.child(
                div()
                    .flex_1()
                    .min_w_0()
                    .child(Input::new(&query_input).ts(cx).appearance(false).h(zpx(36.)).px(zpx(14.)).rounded_full().border_1().border_color(hex(t.line)).bg(hex(t.bg_raised)).t_sm().prefix(div().text_color(hex(t.muted)).child(icon("search").size(zpx(16.))))),
            );
        } else {
            // `flex gap-0.5 overflow-x-auto pr-3` (no scrollbar) under a 16px fade to the page colour.
            let mut tabs = div().id("vault-filters").size_full().flex().flex_row().gap_0p5().pr_3().overflow_x_scroll();
            for key in std::iter::once(None).chain(vault::ORDER.iter().copied().map(Some)) {
                let count = matches.iter().filter(|i| key.is_none_or(|k| i.kind == k)).count() + usize::from(link_connected && link_matches && key.is_none_or(|k| k == "payment"));
                let selected = filter == key;
                tabs = tabs.child(
                    div()
                        .id(SharedString::from(format!("vault-filter-{}", key.unwrap_or("all"))))
                        .flex()
                        .flex_none()
                        .flex_row()
                        .items_center()
                        .gap_1p5()
                        .h(zpx(32.))
                        .px_2p5()
                        .rounded_full()
                        .text_size(zpx(13.))
                        .whitespace_nowrap()
                        .cursor_pointer()
                        .map(|d| if selected { d.bg(hex(t.line)).text_color(hex(t.text)) } else { d.text_color(hex(t.muted)).hover(|s| s.text_color(hex(t.text))) })
                        .child(key.map_or("All", |k| vault::category(k).0))
                        .child(div().font_features(crate::accounts_view::tabular_nums()).child(count.to_string()))
                        .on_click(cx.listener(move |this, _, _, cx| {
                            this.settings.vault.filter = key;
                            cx.notify();
                        })),
                );
            }
            let search = query_input.clone();
            let bg = hex(t.bg_canvas);
            let fade = div().absolute().top_0().bottom_0().right_0().w_4().bg(gpui::linear_gradient(
                90.,
                gpui::linear_color_stop(bg.opacity(0.), 0.),
                gpui::linear_color_stop(bg, 1.),
            ));
            bar = bar.child(div().relative().min_w_0().flex_1().child(tabs).child(fade)).child(
                Button::new("vault-search")
                    .outline()
                    .icon_pill()
                    .icon(icon("search"))
                    .shadow(Vec::new())
                    .text_color(hex(t.muted))
                    .on_click(cx.listener(move |this, _, window, cx| {
                        this.settings.vault.searching = true;
                        search.update(cx, |s, cx| s.focus(window, cx));
                        cx.notify();
                    })),
            );
        }
        bar = bar.child(add);
        let message = |title: String, hint: Option<String>| {
            div()
                .flex()
                .flex_col()
                .items_center()
                .gap_1()
                .px_6()
                .py_12()
                .text_center()
                .child(div().t_sm().font_weight(crate::theme::medium()).text_color(hex(t.text)).child(title))
                .children(hint.map(|h| div().text_size(zpx(13.)).text_color(hex(t.muted)).child(h)))
        };
        let mut list = div().flex().flex_col().rounded(zpx(24.)).border_1().border_color(hex(t.line)).bg(hex(t.bg_raised)).p_1p5();
        if ui.items.is_none() {
            list = if ui.error.is_empty() {
                let bar = |w: f32, h: f32| div().w(zpx(w)).h(zpx(h)).rounded_full().bg(hex(t.bg_hover));
                list.children((0..3).map(|_| {
                    div()
                        .flex()
                        .flex_row()
                        .items_center()
                        .gap_3p5()
                        .px_3p5()
                        .h(zpx(58.))
                        .child(div().size(zpx(28.)).rounded(zpx(7.)).bg(hex(t.bg_hover)))
                        .child(div().flex().flex_col().gap_2().child(bar(160., 12.)).child(bar(112., 10.)))
                }))
            } else {
                list.child(message("Vault didn’t open".into(), Some(ui.error.clone())).child(
                    div().flex().justify_center().pb_12().child(Button::new("vault-retry").soft().pill_sm().label("Try again").on_click(cx.listener(|this, _, _, cx| this.open_vault(cx)))),
                ))
            };
        } else {
            let mut rows = 0;
            for kind in filter.map_or(vault::ORDER.to_vec(), |k| vec![k]) {
                let group: Vec<&vault::Item> = matches.iter().copied().filter(|i| i.kind == kind).collect();
                let link_row = kind == "payment" && link_connected && link_matches;
                if (!group.is_empty() || link_row) && filter.is_none() && !query.is_empty() {
                    list = list.child(div().px_3p5().pt(zpx(if rows == 0 { 8. } else { 12. })).pb_1().t_xs().text_color(hex(t.muted)).child(vault::category(kind).0));
                }
                for row in group {
                    rows += 1;
                    let id = row.id.clone();
                    let subtitle = vault::subtitle(row);
                    list = list.child(
                        vault_row(SharedString::from(format!("vault-item-{}", row.id)), !subtitle.is_empty(), t)
                            .on_click(cx.listener(move |this, _, _, cx| this.open_vault_detail(id.clone(), cx)))
                            .child(vault_tile(kind, t))
                            .child(vault_row_text(vault::item_title(row), subtitle, t))
                            .child(div().flex_none().text_color(hex(t.muted)).child(icon("chevron-right").size(zpx(16.)))),
                    );
                }
                if link_row {
                    rows += 1;
                    list = list.child(
                        vault_row("vault-link".into(), true, t)
                            .on_click(cx.listener(|this, _, _, cx| this.open_link_page(cx)))
                            .child(link_mark(28., 6.3))
                            .child(vault_row_text("Link".into(), "Pay from your Link wallet".into(), t))
                            .child(div().flex_none().text_size(zpx(13.)).text_color(hex(t.muted)).child("Manage")),
                    );
                }
            }
            if rows == 0 {
                list = if query.is_empty() {
                    list.child(message(vault::empty_title(filter).into(), Some("Use Add item to save one.".into())))
                } else {
                    list.child(message(format!("No results for “{query}”"), None))
                };
            }
        }
        div()
            .id("settings-vault")
            .flex()
            .flex_col()
            .min_w_0()
            .gap_4()
            .child(bar)
            .child(list)
            .when(filter == Some("payment") && !link_connected && link_matches, |d| {
                d.child(
                    div()
                        .flex()
                        .flex_col()
                        .gap_2()
                        .child(div().px_1().pt_2().t_xs().text_color(hex(t.muted)).child("Payment accounts"))
                        .child(
                            div().flex().flex_col().rounded(zpx(24.)).border_1().border_color(hex(t.line)).bg(hex(t.bg_raised)).p_1p5().child(
                                div()
                                    .flex()
                                    .flex_row()
                                    .items_center()
                                    .gap_3p5()
                                    .px_3p5()
                                    .h(zpx(58.))
                                    .child(link_mark(28., 6.3))
                                    .child(vault_row_text("Link".into(), "Pay with your Link account".into(), t))
                                    .child(Button::new("vault-link-connect").strong().pill_sm().label("Connect").on_click(cx.listener(|this, _, _, cx| {
                                        this.open_link_page(cx);
                                        if this.settings.vault.link.state != "connecting" {
                                            this.link_connect(cx);
                                        }
                                    }))),
                            ),
                        ),
                )
            })
            .child(div().px_1().pt_2().t_xs().text_color(hex(t.muted)).child("Encrypted on this device. Agents can find items by name, site and hint, but never see passwords, card numbers or keys."))
            .into_any_element()
    }

    /// The Vault dialog (`DialogShell`), over everything: an item's detail, remove and form views,
    /// or the Link page.
    pub(crate) fn render_vault_dialog(&mut self, _window: &mut Window, cx: &mut Context<Self>) -> Option<AnyElement> {
        let view = self.settings.vault.view.clone()?;
        let t = theme::active(cx);
        let item = self.vault_view_id().and_then(|id| self.settings.vault.items.as_ref()?.iter().find(|i| i.id == id).cloned());
        let body = match &view {
            VaultView::Form if self.settings.vault.editor.is_some() => self.render_vault_form(&t, cx),
            VaultView::Detail(_) => self.render_vault_detail(&t, item?, cx),
            VaultView::Remove(_) => self.render_vault_remove(&t, item?, cx),
            VaultView::Link => self.render_link_page(&t, cx),
            VaultView::Form => return None,
        };
        let shadow = vec![gpui::BoxShadow::new(gpui::px(0.), zpx(24.), gpui::hsla(0., 0., 0., 0.28)).blur_radius(zpx(64.)).spread_radius(zpx(-12.))];
        Some(
            crate::dialog::modal(if view == VaultView::Link { 640. } else { 480. }, div().id("vault-dialog").flex().flex_col().min_h_0().child(body))
                .flush()
                .backdrop(0.4)
                .max_h(f32::INFINITY, 48.)
                // `rounded-3xl bg-card shadow-[0_24px_64px_-12px_rgb(0_0_0/0.28)]`, no border.
                .card(move |c| c.rounded(zpx(24.)).border_0().shadow(shadow))
                .on_close(cx.listener(|this, _, _, cx| this.close_vault(cx)))
                .into_any_element(),
        )
    }

    fn vault_close_button(&self, cx: &mut Context<Self>) -> Button {
        Button::new("vault-close").ghost().icon_pill().icon(icon("close")).tooltip("Close").on_click(cx.listener(|this, _, _, cx| this.close_vault(cx)))
    }

    /// `<p className="px-6 pt-3 text-[13px] text-destructive">`.
    fn vault_error(&self, t: &Tokens) -> Option<gpui::Div> {
        let error = &self.settings.vault.error;
        (!error.is_empty()).then(|| div().px_6().pt_3().text_size(zpx(13.)).text_color(hex(t.danger)).child(error.clone()))
    }

    /// `ItemDetail`.
    fn render_vault_detail(&mut self, t: &Tokens, item: vault::Item, cx: &mut Context<Self>) -> AnyElement {
        let busy = self.settings.vault.busy;
        let mut rows = Vec::new();
        let mut row = |label: String, value: AnyElement, action: Option<AnyElement>| {
            let first = rows.is_empty();
            rows.push(
                div()
                    .flex()
                    .flex_row()
                    .items_center()
                    .gap_3()
                    .min_h(zpx(48.))
                    .px_4()
                    .py_3()
                    .when(!first, |d| d.border_t_1().border_color(hex(t.line)))
                    .child(div().w(zpx(110.)).flex_none().t_xs().text_color(hex(t.muted)).child(label))
                    .child(div().flex_1().min_w_0().t_sm().child(value))
                    .child(action.unwrap_or_else(|| div().into_any_element())),
            );
        };
        let text = |s: String| div().child(s).into_any_element();
        let dots = || text(vault::DOTS.into());
        let round_icon = |id: &'static str, name: &'static str| Button::new(id).ghost().icon_sm().rounded_full().icon(icon(name)).icon_size(16.);
        match item.kind.as_str() {
            "login" => {
                let origin = item.origin.clone().unwrap_or_default();
                let host = vault::url_host(&origin);
                let open = round_icon("vault-open-site", "arrow-up-right").tooltip(format!("Open {host}")).on_click(move |_, _, cx| crate::net::open_url(&origin, cx));
                row("Website".into(), text(host), Some(open.into_any_element()));
                row("Username".into(), text(item.username.clone()), None);
                row("Password".into(), dots(), None);
                if item.has_totp {
                    row("TOTP setup key".into(), text("Saved".into()), None);
                }
            }
            "passkey" => {
                row("Website".into(), text(vault::url_host(item.origin.as_deref().unwrap_or_default())), None);
                row("Sign-in page".into(), text(item.sign_in_url.clone()), None);
            }
            "payment" => {
                row("Card".into(), text(format!("{} •••• {}", item.brand.as_deref().unwrap_or("Card"), item.last4)), None);
                row("Expires".into(), text(item.expiry.clone()), None);
            }
            "contact" => {
                let list = |first: &String, rest: &Vec<String>| std::iter::once(first.clone()).chain(rest.iter().cloned()).filter(|v| !v.is_empty()).collect::<Vec<_>>();
                let block = |values: Vec<String>| div().flex().flex_col().children(values.into_iter().map(|v| div().child(v))).into_any_element();
                if !item.name.is_empty() {
                    row("Full name".into(), text(item.name.clone()), None);
                }
                let emails = list(&item.email, &item.other_emails);
                if !emails.is_empty() {
                    row(if emails.len() > 1 { "Emails" } else { "Email" }.into(), block(emails), None);
                }
                let phones = list(&item.phone, &item.other_phones);
                if !phones.is_empty() {
                    row(if phones.len() > 1 { "Phones" } else { "Phone" }.into(), block(phones), None);
                }
                if !item.address.is_empty() {
                    row("Address".into(), text(item.address.clone()), None);
                }
            }
            _ => {
                let ui = &self.settings.vault;
                row("Variable".into(), div().font_family(crate::MONO_FONT).text_size(zpx(13.)).child(item.label.clone()).into_any_element(), None);
                let copy = round_icon("vault-copy-env", if ui.copied { "check" } else { "copy" })
                    .tooltip(if ui.copied { "Copied" } else { "Copy value" })
                    .on_click(cx.listener(|this, _, _, cx| this.copy_vault_env(cx)));
                let value = div()
                    .child(vault::DOTS)
                    .when(!ui.copy_error.is_empty(), |d| d.child(div().mt_1().t_xs().text_color(hex(t.danger)).child(ui.copy_error.clone())))
                    .into_any_element();
                row("Value".into(), value, Some(copy.into_any_element()));
                if let Some(origin) = item.origin.as_deref().filter(|o| !o.is_empty()) {
                    row("API origin".into(), text(vault::url_host(origin)), None);
                    row("Authentication".into(), text(if item.auth.as_deref() == Some("x-api-key") { "X-API-Key" } else { "Authorization · Bearer" }.into()), None);
                }
            }
        }
        if !item.hint.is_empty() {
            row("Hints".into(), text(item.hint.clone()), None);
        }
        let boxed = || div().flex().flex_col().rounded(zpx(12.)).border_1().border_color(hex(t.line));
        let allowed = vault::grants(&item);
        let mut body = div().id("vault-detail").flex().flex_col().min_h_0().overflow_y_scroll().px_6().child(boxed().children(rows));
        if !allowed.is_empty() {
            let mut list = boxed();
            for (i, (agent, label, scope, totp)) in allowed.into_iter().enumerate() {
                list = list.child(
                    div()
                        .flex()
                        .flex_row()
                        .items_center()
                        .gap_3()
                        .min_h(zpx(48.))
                        .px_4()
                        .py_2p5()
                        .when(i > 0, |d| d.border_t_1().border_color(hex(t.line)))
                        .child(div().flex_1().min_w_0().flex().flex_col().child(div().t_sm().child(label)).child(div().t_xs().text_color(hex(t.muted)).child(scope)))
                        .child(Button::new(SharedString::from(format!("vault-revoke-{agent}-{totp}"))).soft().pill_sm().label("Revoke").disabled(busy).on_click(cx.listener(move |this, _, window, cx| {
                            this.revoke_vault_access(agent.clone(), totp.then_some("totp"), window, cx)
                        }))),
                );
            }
            body = body.child(div().mt_5().flex().flex_col().child(div().px_1().pb_2().t_xs().text_color(hex(t.muted)).child("Allowed without asking")).child(list));
        }
        let id = item.id.clone();
        let danger_soft = theme::hexa(t.danger_soft);
        let edit_item = item.clone();
        let remove_id = item.id.clone();
        div()
            .flex()
            .flex_col()
            .min_h_0()
            .child(
                div()
                    .flex()
                    .flex_row()
                    .items_center()
                    .gap_3()
                    .px_6()
                    .pt_6()
                    .pb_4()
                    .child(vault_tile(&item.kind, t))
                    .child(div().flex_1().min_w_0().text_size(zpx(17.)).font_weight(crate::theme::medium()).overflow_hidden().whitespace_nowrap().text_ellipsis().child(vault::item_title(&item)))
                    .child(self.vault_close_button(cx)),
            )
            .child(body.scrollbars())
            .children(self.vault_error(t))
            .child(
                div()
                    .flex()
                    .flex_row()
                    .items_center()
                    .gap_2()
                    .px_6()
                    .pt_5()
                    .pb_6()
                    .child(
                        Button::new("vault-remove").ghost().pill().ml(zpx(-12.)).text_color(hex(t.danger)).hover(move |s| s.bg(danger_soft)).label("Remove").disabled(busy).on_click(cx.listener(move |this, _, _, cx| {
                            this.settings.vault.error.clear();
                            this.settings.vault.view = Some(VaultView::Remove(remove_id.clone()));
                            cx.notify();
                        })),
                    )
                    .child(div().flex_1())
                    .child(Button::new("vault-edit").soft().pill().label("Edit").disabled(busy).on_click(cx.listener(move |this, _, window, cx| {
                        let kind = vault::KINDS.iter().copied().find(|k| *k == edit_item.kind).unwrap_or("env");
                        this.open_vault_editor(kind, Some(edit_item.clone()), window, cx);
                    })))
                    .child(Button::new("vault-done").strong().pill().label("Done").disabled(busy).on_click(cx.listener(|this, _, _, cx| this.close_vault(cx)))),
            )
            .id(SharedString::from(format!("vault-detail-{id}")))
            .into_any_element()
    }

    /// `RemoveConfirm`.
    fn render_vault_remove(&mut self, t: &Tokens, item: vault::Item, cx: &mut Context<Self>) -> AnyElement {
        let busy = self.settings.vault.busy;
        let id = item.id.clone();
        div()
            .flex()
            .flex_col()
            .child(div().px_6().pt_6().pb_2().text_size(zpx(17.)).font_weight(crate::theme::medium()).child(format!("Remove “{}”?", vault::item_title(&item))))
            .child(div().px_6().t_sm().text_color(hex(t.muted)).child("It is deleted from this device and agents lose access to it. This can’t be undone."))
            .children(self.vault_error(t))
            .child(
                div()
                    .flex()
                    .flex_row()
                    .items_center()
                    .justify_end()
                    .gap_2()
                    .px_6()
                    .pt_6()
                    .pb_6()
                    .child(Button::new("vault-remove-cancel").soft().pill().label("Cancel").disabled(busy).on_click(cx.listener(move |this, _, _, cx| this.open_vault_detail(id.clone(), cx))))
                    .child(Button::new("vault-remove-confirm").destructive().pill().label(if busy { "Removing…" } else { "Remove" }).disabled(busy).on_click(cx.listener(|this, _, _, cx| this.remove_vault_item(cx)))),
            )
            .into_any_element()
    }

    /// `VaultForm`.
    fn render_vault_form(&mut self, t: &Tokens, cx: &mut Context<Self>) -> AnyElement {
        let ui = &self.settings.vault;
        let editor = ui.editor.as_ref().unwrap();
        let (kind, item) = (editor.kind, editor.item.clone());
        let busy = ui.busy;
        let muted = hex(t.muted);
        let field_input = |input: &Entity<InputState>, cx: &mut Context<Self>| {
            // `fieldClass`: `h-[38px] rounded-xl px-3.5 text-sm shadow-none`.
            Input::new(input).ts(cx).h(zpx(38.)).min_h(zpx(38.)).max_h(zpx(38.)).rounded(zpx(12.)).px(zpx(14.)).t_sm().shadow(Vec::new()).disabled(busy)
        };
        let caption = |label: String, optional: bool| {
            div().px_1().t_xs().text_color(muted).child(if optional { format!("{label} (Optional)") } else { label })
        };
        let help_line = |s: &str| div().px_1().t_xs().line_height(gpui::relative(1.625)).text_color(muted).child(s.to_string());
        let field_box = |label: Option<gpui::Div>, el: AnyElement, help: Option<&str>| div().flex().flex_col().min_w_0().gap_1p5().children(label).child(el).children(help.map(help_line));
        let input_of = |name: &str| editor.inputs.iter().find(|(n, _)| *n == name).map(|(_, i)| i.clone()).unwrap();
        let fields = vault::fields(kind, item.as_ref());
        let mut form = div().flex().flex_col().gap_4().pb_6();
        for (name, label, required, _, _) in fields.iter().cloned() {
            let optional = !required && name != "secret";
            let el: AnyElement = match name {
                "postalCode" => continue,
                "country" => {
                    let postal = fields.iter().find(|f| f.0 == "postalCode").unwrap().1.clone();
                    let pair = div()
                        .flex()
                        .flex_row()
                        .gap_3()
                        .child(div().flex_1().min_w_0().child(field_box(Some(caption(label, true)), field_input(&input_of("country"), cx).into_any_element(), None)))
                        .child(div().flex_1().min_w_0().child(field_box(Some(caption(postal, true)), field_input(&input_of("postalCode"), cx).into_any_element(), None)));
                    form = form.child(pair);
                    for emails in [false, true] {
                        let rows = if emails { editor.emails.clone() } else { editor.phones.clone() };
                        let (label, add) = if emails { ("Email address", "Add email") } else { ("Phone", "Add phone") };
                        let mut list = div().flex().flex_col().gap_1p5();
                        for (i, row) in rows.iter().enumerate() {
                            let row_label = (i == 0).then(|| caption(label.into(), true));
                            list = list.child(
                                div()
                                    .flex()
                                    .flex_row()
                                    .items_end()
                                    .gap_1p5()
                                    .child(div().flex_1().min_w_0().child(field_box(row_label, field_input(row, cx).into_any_element(), None)))
                                    .when(i > 0, |d| {
                                        d.child(Button::new(SharedString::from(format!("vault-remove-{label}-{i}"))).ghost().icon_pill().icon(icon("close")).on_click(cx.listener(move |this, _, _, cx| {
                                            if let Some(e) = this.settings.vault.editor.as_mut() {
                                                let rows = if emails { &mut e.emails } else { &mut e.phones };
                                                rows.remove(i);
                                            }
                                            cx.notify();
                                        })))
                                    }),
                            );
                        }
                        list = list.child(
                            div().flex().child(Button::new(SharedString::from(format!("vault-add-{label}"))).ghost().pill_sm().px_2().icon(icon("plus")).label(add).on_click(cx.listener(move |this, _, window, cx| this.add_vault_contact_row(emails, window, cx)))),
                        );
                        form = form.child(list);
                    }
                    continue;
                }
                "totp" => {
                    let mut block = div().flex().flex_col().gap_2().child(field_box(Some(caption(label, true)), field_input(&input_of(name), cx).into_any_element(), vault::help(kind, name)));
                    if item.as_ref().is_some_and(|i| i.has_totp) {
                        block = block.child(
                            div().px_1().child(Checkbox::new("vault-remove-totp").checked(editor.remove_totp).disabled(busy).label(div().text_size(zpx(13.)).child("Remove the TOTP setup key on save")).on_click(cx.listener(|this, on: &bool, _, cx| {
                                if let Some(e) = this.settings.vault.editor.as_mut() {
                                    e.remove_totp = *on;
                                }
                                cx.notify();
                            }))),
                        );
                    }
                    block.into_any_element()
                }
                "origin" if kind == "env" => {
                    let auth_label = vault::AUTH_OPTIONS.iter().find(|(v, _)| *v == editor.auth).map_or("", |(_, l)| *l);
                    let app = cx.entity().downgrade();
                    let current = editor.auth.clone();
                    let select = select_trigger("vault-auth", auth_label, false, cx).w(zpx(208.)).h(zpx(38.)).rounded(zpx(12.)).px(zpx(14.)).t_sm().shadow(Vec::new()).disabled(busy).dropdown_menu(move |mut menu, _, _| {
                        for (value, label) in vault::AUTH_OPTIONS {
                            let app = app.clone();
                            menu = menu.item(crate::controls::menu_item(label).checked(value == current).on_click(move |_, _, cx| {
                                let _ = app.update(cx, |this, cx| {
                                    if let Some(e) = this.settings.vault.editor.as_mut() {
                                        e.auth = value.into();
                                    }
                                    cx.notify();
                                });
                            }));
                        }
                        menu
                    });
                    div()
                        .flex()
                        .flex_col()
                        .gap_1p5()
                        .child(
                            div()
                                .flex()
                                .flex_row()
                                .gap_4()
                                .child(div().flex_1().min_w_0().child(field_box(Some(caption(label, true)), field_input(&input_of(name), cx).into_any_element(), None)))
                                .child(field_box(Some(caption("Authentication".into(), false)), select.into_any_element(), None)),
                        )
                        .child(help_line("Leave the origin blank to turn off API requests."))
                        .into_any_element()
                }
                _ => field_box(Some(caption(label, optional)), field_input(&input_of(name), cx).into_any_element(), vault::help(kind, name)).into_any_element(),
            };
            form = form.child(el);
            // The browser's validation bubble, under the field it stopped at.
            if self.settings.vault.missing == Some(name) {
                form = form.child(
                    div()
                        .id("vault-required-hint")
                        .mt(zpx(-10.))
                        .flex()
                        .flex_row()
                        .items_center()
                        .gap_1p5()
                        .self_start()
                        .px_2p5()
                        .py_1p5()
                        .rounded(zpx(theme::RADIUS_MD))
                        .border_1()
                        .border_color(hex(t.line))
                        .bg(hex(t.bg_raised))
                        .shadow_md()
                        .t_xs()
                        .child(div().size(zpx(16.)).flex_none().rounded(zpx(3.)).bg(hex(t.amber)).flex().items_center().justify_center().text_color(gpui::white()).font_weight(gpui::FontWeight::BOLD).child("!"))
                        .child(vault::REQUIRED_MESSAGE),
                );
            }
        }
        let ui = &self.settings.vault;
        let noun = vault::noun(kind);
        let editing_id = item.as_ref().filter(|_| ui.card.is_none()).map(|i| i.id.clone());
        div()
            .flex()
            .flex_col()
            .min_h_0()
            .flex_1()
            .child(
                div()
                    .flex()
                    .flex_row()
                    .items_center()
                    .gap_3()
                    .px_6()
                    .pt_6()
                    .pb_4()
                    .child(div().flex_1().min_w_0().text_size(zpx(17.)).font_weight(crate::theme::medium()).overflow_hidden().whitespace_nowrap().text_ellipsis().child(format!("{} {noun}", if item.is_some() { "Edit" } else { "New" })))
                    .when(!busy, |d| d.child(self.vault_close_button(cx))),
            )
            .child(div().id("vault-form").flex_1().min_h_0().overflow_y_scroll().px_6().child(form).scrollbars())
            .children(self.vault_error(t))
            .child(
                div()
                    .flex()
                    .flex_row()
                    .items_center()
                    .gap_2()
                    .px_6()
                    .pt_4()
                    .pb_6()
                    .children(editing_id.map(|id| {
                        Button::new("vault-remove").soft_destructive().pill().label("Remove").disabled(busy).on_click(cx.listener(move |this, _, _, cx| {
                            this.settings.vault.error.clear();
                            this.settings.vault.view = Some(VaultView::Remove(id.clone()));
                            cx.notify();
                        }))
                    }))
                    .child(div().flex_1())
                    .child(Button::new("vault-cancel").soft().pill().label("Cancel").disabled(busy).on_click(cx.listener(|this, _, _, cx| this.vault_back(cx))))
                    .child(
                        Button::new("vault-save")
                            .strong()
                            .pill()
                            .label(if busy { "Saving…".to_string() } else if ui.card.as_ref().is_some_and(|(_, wait)| *wait) { "Save and continue".to_string() } else { format!("Save {noun}") })
                            .disabled(busy)
                            .on_click(cx.listener(|this, _, _, cx| this.save_vault_item(cx))),
                    ),
            )
            .into_any_element()
    }

    /// `LinkPage`.
    fn render_link_page(&mut self, t: &Tokens, cx: &mut Context<Self>) -> AnyElement {
        let ui = &self.settings.vault;
        let status = ui.link.clone();
        let state = status.state.as_str();
        let mut title_row = div()
            .flex()
            .flex_row()
            .items_center()
            .gap_4()
            .child(link_mark(56., 13.))
            .child(div().flex_1().min_w_0().text_size(zpx(20.)).line_height(gpui::relative(1.4)).font_weight(crate::theme::medium()).child("Link"));
        if state == "connected" {
            title_row = title_row
                .child(div().text_size(zpx(13.)).text_color(hex(t.muted)).child("Connected"))
                .child(Button::new("link-disconnect").soft().pill().label(if ui.link_disconnecting { "Disconnecting…" } else { "Disconnect" }).disabled(ui.link_disconnecting).on_click(cx.listener(|this, _, _, cx| this.link_disconnect(cx))));
        } else if state != "connecting" {
            title_row = title_row.child(Button::new("link-connect").strong().pill().label("Connect").on_click(cx.listener(|this, _, _, cx| this.link_connect(cx))));
        }
        let info_row = |i: usize, label: &str, value: AnyElement| {
            div()
                .flex()
                .flex_row()
                .items_center()
                .justify_between()
                .gap_4()
                .min_h(zpx(48.))
                .px_4()
                .py_3()
                .when(i > 0, |d| d.border_t_1().border_color(hex(t.line)))
                .child(div().t_sm().child(label.to_string()))
                .child(div().min_w_0().t_sm().text_color(hex(t.muted)).child(value))
        };
        let site = div()
            .id("link-site")
            .flex()
            .flex_row()
            .items_center()
            .gap_1()
            .cursor_pointer()
            .hover(|s| s.text_color(hex(t.text)).underline())
            .child("link.com")
            .child(icon("arrow-up-right").size(zpx(14.)))
            .on_click(|_, _, cx| crate::net::open_url("https://link.com", cx));
        let body = div()
            .id("link-page")
            .min_h_0()
            .overflow_y_scroll()
            .px_10()
            .pt_2()
            .pb_10()
            .child(title_row)
            .child(div().mt_4().t_sm().line_height(gpui::relative(1.625)).text_color(hex(t.muted)).child("Pay with one-time cards from your Link wallet. You approve every purchase in Link."))
            .children(status.error.clone().map(|e| div().mt_4().text_size(zpx(13.)).text_color(hex(t.danger)).child(e)))
            .when(state == "connecting", |d| {
                let what = match status.phrase.clone() {
                    Some(phrase) => div()
                        .flex()
                        .flex_col()
                        .gap_3()
                        .child(div().font_family(crate::MONO_FONT).text_size(zpx(24.)).line_height(zpx(32.)).child(phrase))
                        .child(div().t_sm().text_color(hex(t.muted)).child("Approve in the Link page that just opened. Check that it shows this phrase.")),
                    None => div().t_sm().text_color(hex(t.muted)).child("Opening Link in your browser…"),
                };
                d.child(
                    div()
                        .mt_6()
                        .flex()
                        .flex_col()
                        .gap_3()
                        .rounded(zpx(12.))
                        .border_1()
                        .border_color(hex(t.line))
                        .p_5()
                        .child(what)
                        .child(div().flex().child(Button::new("link-cancel").soft().pill().label("Cancel").on_click(cx.listener(|this, _, _, cx| this.link_call("desktop:link-wallet-cancel", cx))))),
                )
            })
            .child(div().mt_8().px_1().pb_2().t_xs().text_color(hex(t.muted)).child("Information"))
            .child(
                div()
                    .flex()
                    .flex_col()
                    .rounded(zpx(12.))
                    .border_1()
                    .border_color(hex(t.line))
                    .child(info_row(0, "Developer", div().child("Stripe").into_any_element()))
                    .child(info_row(1, "Website", site.into_any_element()))
                    .child(info_row(2, "Available to", div().child("All your agents").into_any_element()))
                    .child(info_row(3, "Approval", div().child("Every purchase, in Link").into_any_element())),
            )
            .child(div().mt_3().px_1().t_xs().text_color(hex(t.muted)).child("Link agent payments are not available in every country."));
        div()
            .flex()
            .flex_col()
            .min_h_0()
            .child(
                div()
                    .flex()
                    .flex_row()
                    .items_center()
                    .justify_between()
                    .px_4()
                    .pt_4()
                    .child(Button::new("link-back").ghost().icon_pill().icon(icon("chevron-left")).tooltip("Back to Vault").on_click(cx.listener(|this, _, _, cx| this.close_vault(cx))))
                    .child(self.vault_close_button(cx)),
            )
            .child(body.scrollbars())
            .into_any_element()
    }
}

/// `ItemTile`: the kind's icon on a 28px tile (the site's own icon needs the network).
fn vault_tile(kind: &str, t: &Tokens) -> gpui::Div {
    div()
        .size(zpx(28.))
        .flex_none()
        .flex()
        .items_center()
        .justify_center()
        .rounded(zpx(7.))
        .border_1()
        .border_color(hex(t.line))
        .bg(hex(t.bg_raised))
        .text_color(hex(t.text_icon))
        .child(icon(vault::category(kind).2).size(zpx(15.)))
}

/// A list box row button (`rowClass`): 58px with a subtitle, else 44px.
fn vault_row(id: SharedString, two_lines: bool, t: &Tokens) -> gpui::Stateful<gpui::Div> {
    let hover = hex(t.bg_hover);
    div().id(id).flex().flex_row().items_center().gap_3p5().px_3p5().h(zpx(if two_lines { 58. } else { 44. })).rounded(zpx(16.)).cursor_pointer().hover(move |s| s.bg(hover))
}

/// `RowText`.
fn vault_row_text(title: String, subtitle: String, t: &Tokens) -> gpui::Div {
    div()
        .flex_1()
        .min_w_0()
        .flex()
        .flex_col()
        .child(div().t_sm().text_color(hex(t.text)).overflow_hidden().whitespace_nowrap().text_ellipsis().child(title))
        .when(!subtitle.is_empty(), |d| d.child(div().text_size(zpx(13.)).text_color(hex(t.muted)).overflow_hidden().whitespace_nowrap().text_ellipsis().child(subtitle)))
}

/// `LinkMark`: the dark arrow on a green rounded square.
fn link_mark(size: f32, radius: f32) -> gpui::Div {
    div()
        .size(zpx(size))
        .flex_none()
        .rounded(zpx(radius))
        .bg(gpui::rgb(0x00D66F))
        .child(gpui::svg().path("icons/link-mark.svg").size(zpx(size)).text_color(gpui::rgb(0x011E0F)))
}

/// `Badge variant="outline" | "secondary"` with `text-[10px]`, children added by the caller.
fn skill_badge(outline: bool, cx: &gpui::App) -> gpui::Div {
    let t = theme::active(cx);
    let (bg, fg, border) = if outline { (t.bg_raised, t.text_secondary, t.line) } else { (t.bg_hover, t.text, t.line_soft) };
    div()
        .flex_none()
        .flex()
        .flex_row()
        .items_center()
        .gap_1()
        .px_2()
        .py_0p5()
        .rounded_full()
        .border_1()
        .border_color(hex(border))
        .bg(hex(bg))
        .text_color(hex(fg))
        .text_size(zpx(10.))
        .font_weight(crate::theme::medium())
        .whitespace_nowrap()
}
