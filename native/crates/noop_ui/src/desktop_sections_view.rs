//! Settings' "Unified Skills" (`UnifiedHarnessSkillsPanel`), "Updates" (and the Help menu's "Check for
//! Updates"), "Mobile" (`MobileCompanionPanel`) and "Vault" (`VaultSection`), each through the desktop
//! bridge with the renderer's IPC channels, and the one place main's events for them are applied.
//! Vault values typed here go only into `desktop:vault-save`'s argument and are never logged; main
//! lists items without passwords, TOTP keys, card numbers or env values, as it does for the renderer.

use crate::theme::zpx;
use std::sync::Arc;

use gpui::{
    AnyElement, AppContext as _, Context, Entity, InteractiveElement as _, IntoElement, ParentElement as _, SharedString,
    StatefulInteractiveElement as _, Styled as _, Subscription, Task, Window, div, img, prelude::FluentBuilder as _, };
use gpui_component::{
    Disableable as _, Sizable as _,
    button::{Button, ButtonVariants as _},
    checkbox::Checkbox,
    input::{Input, InputEvent, InputState, Textarea, TextareaState},
    menu::{DropdownMenu as _, PopupMenuItem},
};
use serde_json::{Value, json};

use crate::{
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

/// The Vault editor (`VaultPanel`'s form).
pub struct VaultEditor {
    pub kind: &'static str,
    pub item: Option<vault::Item>,
    inputs: Vec<(&'static str, Entity<InputState>)>,
    address: Option<Entity<TextareaState>>,
    pub auth: String,
    pub remove_totp: bool,
}

#[derive(Default)]
pub struct VaultUi {
    pub open: bool,
    pub busy: bool,
    pub items: Option<Vec<vault::Item>>,
    pub filter: Option<&'static str>,
    pub error: String,
    pub removing: bool,
    pub copied: bool,
    pub editor: Option<VaultEditor>,
    /// The empty required field the last Save stopped at (its hint shows under it).
    pub missing: Option<&'static str>,
    /// Empty the search at the next render (`setQuery('')` after a save).
    clear_query: bool,
    query: Option<Entity<InputState>>,
    _subs: Vec<Subscription>,
}

impl NoopApp {
    /// Main → renderer events of the bridged sections ported after the first four.
    pub(crate) fn apply_bridge_section_event(&mut self, channel: &str, payload: &Value, cx: &mut Context<Self>) -> bool {
        match channel {
            "desktop:harness-unifier-changed" => self.settings.skills.snapshot = serde_json::from_value(payload.clone()).unwrap_or_default(),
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
            let sub = cx.subscribe(&query, |_, _, event: &InputEvent, cx| {
                if matches!(event, InputEvent::Change) {
                    cx.notify();
                }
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
            .small()
            .icon(icon(if syncing { "loader-circle" } else { "refresh-cw" }))
            .label(if syncing { "Unifying…" } else { "Sync" })
            .disabled(syncing)
            .on_click(cx.listener(|this, _, _, cx| this.sync_skills(cx)));
        let visible = model::filter_skills(snapshot, &query);
        let mut list = div().id("skills-list").mt_3().max_h(zpx(320.)).overflow_y_scroll().rounded(zpx(theme::RADIUS_LG)).border_1().border_color(hex(t.line)).bg(hex(t.bg_raised));
        if visible.is_empty() {
            list = list.child(div().px_4().py_6().text_center().text_xs().text_color(hex(t.muted)).child(model::skills_empty_text(snapshot)));
        }
        for (ix, skill) in visible.iter().enumerate() {
            let mut name = div().flex().flex_row().flex_wrap().items_center().gap_1p5().child(div().text_color(hex(t.coral)).child(icon("sparkles").size(zpx(12.)))).child(div().font_weight(gpui::FontWeight::SEMIBOLD).child(skill.name.clone()));
            if skill.is_symlink {
                name = name.child(badge(t, true).flex().flex_row().items_center().gap_1().child(icon("link-2").size(zpx(10.))).child("Symlink"));
            }
            let mut text = div().flex_1().min_w_0().flex().flex_col().gap_1().child(name);
            if !skill.description.is_empty() {
                text = text.child(div().text_size(zpx(11.)).text_color(hex(t.muted)).overflow_hidden().whitespace_nowrap().text_ellipsis().child(skill.description.clone()));
            }
            let owners = div().flex().flex_row().flex_wrap().items_center().gap_1().children(skill.owners.iter().map(|o| badge(t, false).child(o.clone())));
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
                    .text_xs()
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
            "sparkles",
            model::skills_title(snapshot).into(),
            "Symlinks all global Agent Skills from your connected agent harnesses into ~/.noop/skills.",
            Some(sync.into_any_element()),
        )
        .child(div().mt_3p5().flex().flex_row().items_center().child(div().flex_1().min_w(zpx(192.)).max_w(zpx(320.)).child(Input::new(&query_input).small())))
        .children(snapshot.error.clone().map(|e| alert(t, true, e).mt_3()))
        .child(list)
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
                        .child(div().text_xs().font_weight(gpui::FontWeight::MEDIUM).child(model::update_title(&ui.status)))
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
            .primary()
            .small()
            .label(if ui.operation == Some("pairing") { "Preparing…" } else { "Pair a phone" })
            .disabled(ui.operation.is_some())
            .on_click(cx.listener(|this, _, _, cx| this.mobile_call("pairing", "desktop:mobile-companion-create-offer", Vec::new(), cx)));
        let mut section = settings_section(t, "settings-mobile".into(), "smartphone", "Mobile".into(), "Pair a phone on the same network to follow your local projects.", Some(action.into_any_element())).child(
            div().flex().flex_row().items_center().justify_between().gap_5().pt_3p5().child(
                div()
                    .flex()
                    .flex_col()
                    .gap_1()
                    .child(div().text_xs().font_weight(gpui::FontWeight::MEDIUM).child("Listener"))
                    .child(div().text_size(zpx(11.)).text_color(hex(t.muted)).child(model::listener_text(ui.status.as_ref()))),
            ),
        );
        if let Some(error) = &ui.error {
            section = section.child(alert(t, true, error.clone()).mt_3());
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
                    .bg(hex(t.bg_hover))
                    .child(div().size(zpx(160.)).flex_none().p_1().rounded(zpx(4.)).bg(gpui::white()).children(qr.map(|image| img(image).size_full())))
                    .child(
                        div()
                            .flex_1()
                            .min_w_0()
                            .flex()
                            .flex_col()
                            .gap_2()
                            .child(div().text_size(zpx(11.)).text_color(hex(t.muted)).child("Scan this code with the Noop mobile app."))
                            .child(div().font_family(crate::MONO_FONT).text_xs().overflow_hidden().whitespace_nowrap().text_ellipsis().child(offer.endpoint.clone()))
                            .child(div().text_size(zpx(11.)).text_color(hex(t.muted)).child(model::expires_text(offer.expires_at - now)))
                            .child(div().flex().child(Button::new("mobile-copy").outline().small().label(if copied { "Copied" } else { "Copy pairing code" }).icon(icon("copy")).on_click(cx.listener(|this, _, _, cx| this.copy_pairing_code(cx))))),
                    ),
            );
        }
        let ui = &self.settings.mobile;
        let devices = ui.status.as_ref().map(|s| s.devices.clone()).unwrap_or_default();
        if devices.is_empty() {
            section = section.child(div().pt_3p5().text_xs().text_color(hex(t.muted)).child("No paired devices."));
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
                        .text_xs()
                        .when(ix > 0, |d| d.border_t_1().border_color(hex(t.line_soft)))
                        .child(
                            div()
                                .flex()
                                .flex_col()
                                .gap_0p5()
                                .min_w_0()
                                .child(div().font_weight(gpui::FontWeight::MEDIUM).overflow_hidden().whitespace_nowrap().text_ellipsis().child(device.name.clone()))
                                .child(div().text_size(zpx(11.)).text_color(hex(t.muted)).child(model::last_seen_text(device))),
                        )
                        .child(Button::new(SharedString::from(format!("mobile-remove-{id}"))).ghost().small().icon(icon("trash")).label("Remove").disabled(busy).on_click(cx.listener(move |this, _, _, cx| {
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

    /// Types into one Vault editor field (headless scripts).
    pub fn set_vault_field(&mut self, field: &str, value: &str, window: &mut Window, cx: &mut Context<Self>) {
        let Some(editor) = self.settings.vault.editor.as_ref() else { return };
        let value = value.to_string();
        if field == "address" {
            let address = editor.address.clone().unwrap();
            address.update(cx, |s, cx| s.set_value(value, window, cx));
            return;
        }
        let input = editor.inputs.iter().find(|(n, _)| *n == field).map(|(_, i)| i.clone()).expect("vault field");
        input.update(cx, |s, cx| s.set_value(value, window, cx));
    }

    // ---- Vault ----

    /// "Open Vault": lists the items (`vault.list()` on the panel's mount).
    pub fn open_vault(&mut self, cx: &mut Context<Self>) {
        let ui = &mut self.settings.vault;
        ui.open = true;
        ui.items = None;
        ui.filter = None;
        ui.error.clear();
        ui.editor = None;
        ui.removing = false;
        ui.copied = false;
        self.bridge_call("desktop:vault-list", Vec::new(), cx, |this, result, _| match result {
            Ok(items) => this.settings.vault.items = Some(serde_json::from_value(items).unwrap_or_default()),
            Err(error) => this.settings.vault.error = error_text(&error, "Could not open Vault."),
        });
    }

    pub fn close_vault(&mut self, cx: &mut Context<Self>) {
        if self.settings.vault.busy {
            return;
        }
        self.settings.vault.open = false;
        self.settings.vault.editor = None;
        cx.notify();
    }

    /// `back`.
    pub fn vault_back(&mut self, cx: &mut Context<Self>) {
        let ui = &mut self.settings.vault;
        ui.error.clear();
        ui.copied = false;
        ui.editor = None;
        ui.removing = false;
        cx.notify();
    }

    /// `setEditor({ kind, item })`: the form with the item's saved values (secrets stay empty).
    pub fn open_vault_editor(&mut self, kind: &'static str, item: Option<vault::Item>, window: &mut Window, cx: &mut Context<Self>) {
        let mut inputs = Vec::new();
        let mut address = None;
        for (name, _, _, _, masked) in vault::fields(kind, item.as_ref()) {
            let value = vault::default_value(name, item.as_ref());
            let placeholder = vault::placeholder(kind, name, item.as_ref());
            if name == "address" {
                address = Some(cx.new(|cx| {
                    let mut s = TextareaState::new(window, cx).rows(2);
                    s.set_value(value, window, cx);
                    s
                }));
                continue;
            }
            inputs.push((name, cx.new(|cx| {
                let mut s = InputState::new(window, cx).placeholder(placeholder).masked(masked);
                s.set_value(value, window, cx);
                s
            })));
        }
        let auth = item.as_ref().and_then(|i| i.auth.clone()).unwrap_or_else(|| "bearer".into());
        self.settings.vault.missing = None;
        self.settings.vault.editor = Some(VaultEditor { kind, item, inputs, address, auth, remove_totp: false });
        cx.notify();
    }

    fn vault_values(&self, cx: &gpui::App) -> Vec<(&'static str, String)> {
        let Some(editor) = self.settings.vault.editor.as_ref() else { return Vec::new() };
        let mut values: Vec<(&'static str, String)> = Vec::new();
        for (name, _, _, max, _) in vault::fields(editor.kind, editor.item.as_ref()) {
            let mut value = if name == "address" {
                editor.address.as_ref().map(|a| a.read(cx).value().to_string()).unwrap_or_default()
            } else {
                editor.inputs.iter().find(|(n, _)| *n == name).map(|(_, i)| i.read(cx).value().to_string()).unwrap_or_default()
            };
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

    /// `change(draft)`: save, then back to the list (the filter follows the saved kind).
    pub fn save_vault_item(&mut self, cx: &mut Context<Self>) {
        let values = self.vault_values(cx);
        let ui = &mut self.settings.vault;
        let Some(editor) = ui.editor.as_ref() else { return };
        if ui.busy || ui.removing {
            return;
        }
        let fields = vault::fields(editor.kind, editor.item.as_ref());
        ui.missing = vault::missing_required(&fields, &values);
        if ui.missing.is_some() {
            cx.notify();
            return;
        }
        let kind = editor.kind;
        let draft = vault::draft(kind, editor.item.as_ref().map(|i| i.id.as_str()), &values, (kind == "env").then_some(editor.auth.as_str()), editor.remove_totp);
        ui.busy = true;
        ui.error.clear();
        self.bridge_call("desktop:vault-save", vec![draft], cx, move |this, result, cx| {
            let ui = &mut this.settings.vault;
            ui.busy = false;
            match result {
                Ok(items) => {
                    ui.items = Some(serde_json::from_value(items).unwrap_or_default());
                    ui.clear_query = true;
                    if this.settings.vault.filter.is_some() {
                        this.settings.vault.filter = Some(kind);
                    }
                    this.vault_back(cx);
                }
                Err(error) => ui.error = error_text(&error, "Could not update Vault."),
            }
        });
    }

    /// "Remove item": `vault.remove(id)`.
    pub fn remove_vault_item(&mut self, cx: &mut Context<Self>) {
        let ui = &mut self.settings.vault;
        let Some(id) = ui.editor.as_ref().and_then(|e| e.item.as_ref()).map(|i| i.id.clone()) else { return };
        ui.busy = true;
        ui.error.clear();
        self.bridge_call("desktop:vault-remove", vec![json!(id)], cx, |this, result, cx| {
            this.settings.vault.busy = false;
            match result {
                Ok(items) => {
                    this.settings.vault.items = Some(serde_json::from_value(items).unwrap_or_default());
                    this.vault_back(cx);
                }
                Err(error) => this.settings.vault.error = error_text(&error, "Could not update Vault."),
            }
        });
    }

    /// "Revoke": the item's new grants; the editor stays on it.
    pub fn revoke_vault_access(&mut self, agent_id: String, scope: Option<&'static str>, window: &mut Window, cx: &mut Context<Self>) {
        let ui = &mut self.settings.vault;
        let Some(id) = ui.editor.as_ref().and_then(|e| e.item.as_ref()).map(|i| i.id.clone()) else { return };
        ui.busy = true;
        ui.error.clear();
        let mut args = vec![json!(id), json!(agent_id)];
        if let Some(scope) = scope {
            args.push(json!(scope));
        }
        let host = self.host.clone();
        cx.notify();
        let window_handle = window.window_handle();
        let task = cx.spawn(async move |this, cx| {
            let result = host.desktop_invoke("desktop:vault-revoke", args).await;
            let _ = cx.update_window(window_handle, |_, window, cx| {
                let _ = this.update(cx, |this, cx| {
                    this.settings.vault.busy = false;
                    match result {
                        Ok(items) => {
                            let items: Vec<vault::Item> = serde_json::from_value(items).unwrap_or_default();
                            let current = items.iter().find(|i| i.id == id).cloned();
                            this.settings.vault.items = Some(items);
                            match current {
                                Some(item) => {
                                    let kind = vault::KINDS.iter().copied().find(|k| *k == item.kind).unwrap_or("env");
                                    this.open_vault_editor(kind, Some(item), window, cx);
                                }
                                None => this.settings.vault.editor = None,
                            }
                        }
                        Err(error) => this.settings.vault.error = error_text(&error, "Could not revoke access."),
                    }
                    cx.notify();
                });
            });
        });
        self._tasks.push(task);
    }

    /// "Copy saved value": main copies it; the answer says whether it did.
    pub fn copy_vault_env(&mut self, cx: &mut Context<Self>) {
        let ui = &mut self.settings.vault;
        let Some(id) = ui.editor.as_ref().and_then(|e| e.item.as_ref()).map(|i| i.id.clone()) else { return };
        ui.busy = true;
        ui.error.clear();
        self.bridge_call("desktop:vault-copy-env", vec![json!(id)], cx, |this, result, _| {
            let ui = &mut this.settings.vault;
            ui.busy = false;
            match result {
                Ok(copied) => ui.copied = copied.as_bool().unwrap_or(false),
                Err(error) => ui.error = error_text(&error, "Could not copy the secret."),
            }
        });
    }

    /// The "Vault" section (`VaultSection`): one header row with "Open Vault", without the
    /// sections' divider (it is its own card in TS, not a `SettingsSection`).
    pub(crate) fn render_vault_section(&mut self, t: &Tokens, cx: &mut Context<Self>) -> AnyElement {
        div()
            .id("settings-vault")
            .flex()
            .flex_row()
            .items_start()
            .gap_2p5()
            .p_5()
            .rounded(zpx(crate::theme::RADIUS_LG))
            .border_1()
            .border_color(hex(t.line))
            .bg(hex(t.bg_inset))
            .child(div().mt_0p5().text_color(hex(t.coral)).child(crate::assets::icon("vault").size(zpx(17.))))
            .child(
                div()
                    .flex_1()
                    .min_w_0()
                    .child(div().text_size(zpx(13.)).font_weight(gpui::FontWeight::SEMIBOLD).child("Vault"))
                    .child(div().mt_1().text_size(zpx(11.)).text_color(hex(t.muted)).child("Manage logins, passkeys, cards, contact info and env secrets for your local agents.")),
            )
            .child(Button::new("vault-open").outline().small().label("Open Vault").on_click(cx.listener(|this, _, _, cx| this.open_vault(cx))))
            .into_any_element()
    }

    /// The Vault dialog, over everything.
    pub(crate) fn render_vault_dialog(&mut self, window: &mut Window, cx: &mut Context<Self>) -> Option<AnyElement> {
        if !self.settings.vault.open {
            return None;
        }
        self.ensure_section_inputs(window, cx);
        if std::mem::take(&mut self.settings.vault.clear_query)
            && let Some(query) = self.settings.vault.query.clone()
        {
            query.update(cx, |s, cx| s.set_value("", window, cx));
        }
        let t = theme::active(cx);
        let ui = &self.settings.vault;
        let busy = ui.busy;
        let kind = ui.editor.as_ref().map(|e| e.kind);
        let editing = ui.editor.as_ref().is_some_and(|e| e.item.is_some());
        let lead: AnyElement = if kind.is_some() {
            Button::new("vault-back").ghost().small().icon(icon("chevron-left")).tooltip("Back to Vault").disabled(busy).on_click(cx.listener(|this, _, _, cx| this.vault_back(cx))).into_any_element()
        } else {
            icon("vault").size(zpx(19.)).into_any_element()
        };
        let header = div()
            .flex()
            .flex_row()
            .items_center()
            .gap_2()
            .child(lead)
            .child(div().flex_1().text_base().font_weight(gpui::FontWeight::SEMIBOLD).child(vault::title(kind, editing)))
            .child(Button::new("vault-close").ghost().small().icon(icon("close")).tooltip("Close Vault").disabled(busy).on_click(cx.listener(|this, _, _, cx| this.close_vault(cx))));
        let mut body = div().id("vault-dialog").flex().flex_col().child(header).child(div().pt_3().pb_4().text_xs().text_color(hex(t.muted)).child(vault::description(kind)));
        if !ui.error.is_empty() {
            body = body.child(div().mb_3().text_xs().text_color(hex(t.danger)).child(ui.error.clone()));
        }
        body = if kind.is_some() { body.child(self.render_vault_form(&t, cx)) } else { body.child(self.render_vault_list(&t, cx)) };
        Some(crate::sidebar_view::modal(&t, zpx(720.), body))
    }

    fn render_vault_list(&mut self, t: &Tokens, cx: &mut Context<Self>) -> AnyElement {
        let ui = &self.settings.vault;
        let query_input = ui.query.clone().unwrap();
        let query = query_input.read(cx).value().to_string();
        let items = ui.items.clone().unwrap_or_default();
        let matches = vault::matches(&items, &query);
        let filter = ui.filter;
        let app = cx.entity().downgrade();
        let add = Button::new("vault-add").primary().small().label("Add item").dropdown_caret(true).disabled(ui.items.is_none()).dropdown_menu(move |mut menu, _, _| {
            for kind in vault::KINDS {
                let app = app.clone();
                menu = menu.item(PopupMenuItem::new(vault::add_label(kind)).icon(icon(vault::category(kind).2)).on_click(move |_, window, cx| {
                    let _ = app.update(cx, |this, cx| this.open_vault_editor(kind, None, window, cx));
                }));
            }
            menu
        });
        let mut categories = div().flex().flex_row().flex_wrap().gap_1().py_3();
        for key in std::iter::once(None).chain(vault::KINDS.iter().copied().map(Some)) {
            let count = matches.iter().filter(|i| key.is_none_or(|k| i.kind == k)).count();
            let label = key.map_or("All", |k| vault::category(k).0);
            let mut b = Button::new(SharedString::from(format!("vault-filter-{}", key.unwrap_or("all")))).small().label(format!("{label} {count}"));
            b = if filter == key { b.with_variant(gpui_component::button::ButtonVariant::Secondary) } else { b.ghost() };
            categories = categories.child(b.on_click(cx.listener(move |this, _, _, cx| {
                this.settings.vault.filter = key;
                cx.notify();
            })));
        }
        let visible: Vec<&vault::Item> = matches.iter().copied().filter(|i| filter.is_none_or(|k| i.kind == k)).collect();
        let mut list = div().id("vault-list").max_h(zpx(360.)).overflow_y_scroll().rounded(zpx(theme::RADIUS_LG)).border_1().border_color(hex(t.line_soft));
        for (ix, row) in visible.iter().enumerate() {
            let item = (*row).clone();
            let kind = vault::KINDS.iter().copied().find(|k| *k == row.kind).unwrap_or("env");
            list = list.child(
                div()
                    .id(SharedString::from(format!("vault-item-{}", row.id)))
                    .flex()
                    .flex_row()
                    .items_center()
                    .gap_3()
                    .px_3p5()
                    .py_3()
                    .cursor_pointer()
                    .hover(|s| s.bg(hex(t.bg_hover)))
                    .when(ix > 0, |d| d.border_t_1().border_color(hex(t.line_soft)))
                    .on_click(cx.listener(move |this, _, window, cx| this.open_vault_editor(kind, Some(item.clone()), window, cx)))
                    .child(div().size(zpx(32.)).flex_none().flex().items_center().justify_center().rounded(zpx(8.)).border_1().border_color(hex(t.line)).bg(hex(t.bg_panel)).text_color(hex(t.muted)).child(icon(vault::category(kind).2).size(zpx(16.))))
                    .child(
                        div()
                            .flex_1()
                            .min_w_0()
                            .flex()
                            .flex_col()
                            .gap_1()
                            .child(div().text_size(zpx(13.)).font_weight(gpui::FontWeight::MEDIUM).overflow_hidden().whitespace_nowrap().text_ellipsis().child(row.label.clone()))
                            .child(div().text_xs().text_color(hex(t.muted)).overflow_hidden().whitespace_nowrap().text_ellipsis().child(vault::subtitle(row))),
                    )
                    .child(div().text_color(hex(t.muted)).child(icon("chevron-right").size(zpx(15.)))),
            );
        }
        if visible.is_empty() {
            list = list.child(div().py_10().text_center().text_xs().text_color(hex(t.muted)).child(vault::empty_text(ui.items.is_some(), !ui.error.is_empty(), &query)));
        }
        div()
            .flex()
            .flex_col()
            .child(div().flex().flex_row().items_center().gap_2().child(div().flex_1().min_w_0().child(Input::new(&query_input).prefix(icon("search").size(zpx(14.))))).child(add))
            .child(categories)
            .child(list)
            .child(div().pt_4().flex().flex_row().items_center().gap_1p5().text_size(zpx(11.)).text_color(hex(t.muted)).child(icon("lock-keyhole").size(zpx(12.))).child("Encrypted on this device"))
            .into_any_element()
    }

    fn render_vault_form(&mut self, t: &Tokens, cx: &mut Context<Self>) -> AnyElement {
        let ui = &self.settings.vault;
        let editor = ui.editor.as_ref().unwrap();
        let (kind, item) = (editor.kind, editor.item.clone());
        let disabled = ui.busy || ui.removing;
        let hint_text = |s: &str| div().text_size(zpx(11.)).font_weight(gpui::FontWeight::NORMAL).text_color(hex(t.muted)).child(s.to_string());
        let field = |name: &str| editor.inputs.iter().find(|(n, _)| *n == name).map(|(_, i)| i.clone());
        let labeled = |label: String, el: AnyElement| div().flex().flex_col().gap_1p5().child(label).child(el);
        let mut form = div().flex().flex_col().gap_3().text_xs().font_weight(gpui::FontWeight::MEDIUM);
        for (name, label, _, _, _) in vault::fields(kind, item.as_ref()) {
            match name {
                "email" | "phone" => continue,
                "name" => {
                    form = form.child(labeled(label, Input::new(&field("name").unwrap()).disabled(disabled).into_any_element()));
                    form = form.child(
                        div()
                            .flex()
                            .flex_row()
                            .gap_3()
                            .child(div().flex_1().child(labeled("Email".into(), Input::new(&field("email").unwrap()).disabled(disabled).into_any_element())))
                            .child(div().flex_1().child(labeled("Phone".into(), Input::new(&field("phone").unwrap()).disabled(disabled).into_any_element()))),
                    );
                }
                "address" => form = form.child(labeled(label, Textarea::new(editor.address.as_ref().unwrap()).h(zpx(56.)).into_any_element())),
                "signInUrl" => {
                    form = form.child(labeled(label, Input::new(&field(name).unwrap()).disabled(disabled).into_any_element()).child(hint_text(
                        "Use a direct link without a query or fragment. Requires Google Chrome and a compatible passkey provider. Your private key stays with the provider.",
                    )))
                }
                "totp" => {
                    let mut block = div().flex().flex_col().gap_1p5().child(labeled(label, Input::new(&field(name).unwrap()).disabled(disabled).into_any_element())).child(hint_text(
                        "Noop generates and submits codes locally when the site asks for one. Agents cannot read the setup key or code.",
                    ));
                    if item.as_ref().is_some_and(|i| i.has_totp) {
                        block = block.child(
                            Checkbox::new("vault-remove-totp").checked(editor.remove_totp).disabled(disabled).label("Remove TOTP and its permissions on save").on_click(cx.listener(|this, on: &bool, _, cx| {
                                if let Some(e) = this.settings.vault.editor.as_mut() {
                                    e.remove_totp = *on;
                                }
                                cx.notify();
                            })),
                        );
                    }
                    form = form.child(block);
                }
                "origin" if kind == "env" => {
                    let auth_label = vault::AUTH_OPTIONS.iter().find(|(v, _)| *v == editor.auth).map_or("", |(_, l)| *l);
                    let app = cx.entity().downgrade();
                    let current = editor.auth.clone();
                    let select = Button::new("vault-auth").outline().small().w(zpx(192.)).label(auth_label).dropdown_caret(true).disabled(disabled).dropdown_menu(move |mut menu, _, _| {
                        for (value, label) in vault::AUTH_OPTIONS {
                            let app = app.clone();
                            menu = menu.item(PopupMenuItem::new(label).checked(value == current).on_click(move |_, _, cx| {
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
                    form = form.child(
                        div()
                            .flex()
                            .flex_col()
                            .gap_1p5()
                            .child(
                                div()
                                    .flex()
                                    .flex_row()
                                    .gap_3()
                                    .child(div().flex_1().child(labeled(label, Input::new(&field(name).unwrap()).disabled(disabled).into_any_element())))
                                    .child(labeled("Authentication".into(), select.into_any_element())),
                            )
                            .child(hint_text("Leave the origin blank to disable API calls. Use an HTTPS domain without a path.")),
                    );
                }
                "hint" => {
                    if let Some(item) = item.as_ref() {
                        form = self.vault_grants(t, form, item, disabled, cx);
                    }
                    form = form.child(labeled(label, Input::new(&field(name).unwrap()).disabled(disabled).into_any_element())).child(hint_text("Keep private details out of the name and hint. All local agents can see them."));
                }
                _ => {
                    form = form.child(labeled(label, Input::new(&field(name).unwrap()).disabled(disabled).into_any_element()));
                    // "Copy saved value" follows the env secret's value field.
                    if name == "secret" && item.as_ref().is_some_and(|i| i.kind == "env") {
                        let copied = self.settings.vault.copied;
                        form = form.child(div().flex().child(Button::new("vault-copy-env").outline().small().icon(icon("copy")).label(if copied { "Copied" } else { "Copy saved value" }).on_click(cx.listener(|this, _, _, cx| this.copy_vault_env(cx)))));
                    }
                }
            }
            // The browser's validation bubble, under the field it stopped at.
            if self.settings.vault.missing == Some(name) {
                form = form.child(
                    div()
                        .id("vault-required-hint")
                        .mt(zpx(-6.))
                        .flex()
                        .flex_row()
                        .items_center()
                        .gap_1p5()
                        .self_start()
                        .px_2p5()
                        .py_1p5()
                        .rounded(zpx(theme::RADIUS))
                        .border_1()
                        .border_color(hex(t.line))
                        .bg(hex(t.bg_raised))
                        .shadow_md()
                        .font_weight(gpui::FontWeight::NORMAL)
                        .child(div().size(zpx(16.)).flex_none().rounded(zpx(3.)).bg(hex(t.amber)).flex().items_center().justify_center().text_color(gpui::white()).font_weight(gpui::FontWeight::BOLD).child("!"))
                        .child(vault::REQUIRED_MESSAGE),
                );
            }
        }
        let ui = &self.settings.vault;
        let footer = if ui.removing && item.is_some() {
            div()
                .flex()
                .flex_row()
                .items_center()
                .gap_2()
                .child(div().flex_1().text_xs().child("Permanently remove this item?"))
                .child(Button::new("vault-remove-cancel").outline().label("Cancel").disabled(ui.busy).on_click(cx.listener(|this, _, _, cx| {
                    this.settings.vault.removing = false;
                    cx.notify();
                })))
                .child(Button::new("vault-remove-confirm").danger().label("Remove item").disabled(ui.busy).on_click(cx.listener(|this, _, _, cx| this.remove_vault_item(cx))))
        } else {
            div()
                .flex()
                .flex_row()
                .items_center()
                .gap_2()
                .children(item.as_ref().map(|_| {
                    Button::new("vault-remove").ghost().icon(icon("trash")).label("Remove").disabled(ui.busy).on_click(cx.listener(|this, _, _, cx| {
                        this.settings.vault.removing = true;
                        cx.notify();
                    }))
                }))
                .child(div().flex_1())
                .child(Button::new("vault-cancel").outline().label("Cancel").disabled(ui.busy).on_click(cx.listener(|this, _, _, cx| this.vault_back(cx))))
                .child(Button::new("vault-save").primary().label(if ui.busy { "Saving…" } else { "Save" }).disabled(ui.busy).on_click(cx.listener(|this, _, _, cx| this.save_vault_item(cx))))
        };
        div()
            .id("vault-form")
            .max_h(zpx(520.))
            .overflow_y_scroll()
            .child(form)
            .child(div().mt_5().pt_4().border_t_1().border_color(hex(t.line_soft)).child(footer))
            .into_any_element()
    }

    /// The "Always allowed" boxes with Revoke.
    fn vault_grants(&self, t: &Tokens, mut form: gpui::Div, item: &vault::Item, _disabled: bool, cx: &mut Context<Self>) -> gpui::Div {
        let boxed = || div().flex().flex_col().gap_1p5().px_3().py_2p5().rounded(zpx(theme::RADIUS_LG)).border_1().border_color(hex(t.line_soft)).bg(hex(t.bg_panel));
        let note = |s: String| div().text_size(zpx(11.)).font_weight(gpui::FontWeight::NORMAL).text_color(hex(t.muted)).child(s);
        if vault::shows_grants(item) {
            let mut b = boxed().child(div().font_weight(gpui::FontWeight::SEMIBOLD).child(vault::grants_heading(item)));
            for agent in &item.allowed_agents {
                let id = agent.id.clone();
                b = b.child(
                    div()
                        .flex()
                        .flex_row()
                        .items_center()
                        .justify_between()
                        .gap_3()
                        .child(
                            div()
                                .flex()
                                .flex_col()
                                .gap_0p5()
                                .min_w_0()
                                .font_weight(gpui::FontWeight::NORMAL)
                                .child(agent.label.clone())
                                .children(agent.fields.as_ref().map(|f| div().text_color(hex(t.muted)).child(f.join(", ")))),
                        )
                        .child(Button::new(SharedString::from(format!("vault-revoke-{id}"))).outline().small().label("Revoke").on_click(cx.listener(move |this, _, window, cx| {
                            this.revoke_vault_access(id.clone(), None, window, cx)
                        }))),
                );
            }
            form = form.child(b.child(note(vault::grants_note(&item.kind))));
        }
        if item.kind == "login" && !item.totp_allowed_agents.is_empty() {
            let mut b = boxed().child(div().font_weight(gpui::FontWeight::SEMIBOLD).child(format!("Always allowed to use TOTP on {}", item.origin.as_deref().unwrap_or_default())));
            for agent in &item.totp_allowed_agents {
                let id = agent.id.clone();
                b = b.child(
                    div().flex().flex_row().items_center().justify_between().gap_3().child(div().font_weight(gpui::FontWeight::NORMAL).child(agent.label.clone())).child(
                        Button::new(SharedString::from(format!("vault-revoke-totp-{id}"))).outline().small().label("Revoke").on_click(cx.listener(move |this, _, window, cx| {
                            this.revoke_vault_access(id.clone(), Some("totp"), window, cx)
                        })),
                    ),
                );
            }
            form = form.child(b.child(note("Changing or removing the setup key clears TOTP access.".into())));
        }
        form
    }
}

/// `Badge` (`outline` or `secondary`), 10px text.
fn badge(t: &Tokens, outline: bool) -> gpui::Div {
    div()
        .px_1p5()
        .py_0p5()
        .rounded(zpx(4.))
        .text_size(zpx(10.))
        .when(outline, |d| d.border_1().border_color(hex(t.line)))
        .when(!outline, |d| d.bg(hex(t.bg_hover)))
}
