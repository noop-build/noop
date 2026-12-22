//! Save to Vault cards after a turn (`VaultSaveCard`, `useVaultCards`). Only Desktop's verified
//! suggestions render cards; assistant text and shell output never do.

use crate::scrollbar::Scrollbars as _;
use std::collections::{HashMap, HashSet};

use gpui::{
    AnyElement, Context, Entity, FontWeight, HighlightStyle, IntoElement, ParentElement, SharedString, Styled,
    StyledText, Subscription, Window, div, prelude::*,
};
use gpui_component::{
    input::{Input, InputEvent, InputState, Textarea, TextareaState},
    menu::DropdownMenu as _,
};
use serde::Deserialize;
use serde_json::{Map, Value, json};

use crate::{
    NoopApp,
    theme::TextSize as _,
    controls::{Button, TsInput as _, select_trigger},
    settings_view::error_text,
    theme::{self, hex, zpx},
    vault_model as vault,
};

#[derive(Clone, Debug, Deserialize, PartialEq)]
pub struct VaultApiCall {
    pub method: String,
    pub path: String,
    #[serde(default)]
    pub body: Option<String>,
}

#[derive(Clone, Debug, Deserialize, PartialEq)]
pub struct VaultAgent {
    pub id: String,
    pub label: String,
}

/// `VaultCard`.
#[derive(Clone, Debug, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct VaultCard {
    pub id: String,
    pub thread_id: String,
    pub turn_id: String,
    pub kind: String,
    #[serde(default)]
    pub label: String,
    #[serde(default)]
    pub wait_for_save: bool,
    #[serde(default)]
    pub api: Option<VaultApiCall>,
    #[serde(default)]
    pub login_origin: Option<String>,
    #[serde(default)]
    pub contact_fields: Option<Vec<String>>,
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub email: Option<String>,
    pub status: String,
    pub agent: VaultAgent,
    #[serde(default)]
    pub totp_only: bool,
}

/// The inline form of a request card (password, contact details or API key).
struct CardForm {
    inputs: Vec<(&'static str, Entity<InputState>)>,
    address: Option<Entity<TextareaState>>,
    approvals: HashMap<&'static str, &'static str>,
    auth: &'static str,
    _subs: Vec<Subscription>,
}

#[derive(Default)]
pub struct VaultCardsUi {
    /// `None` until `vault.cards()` (or the first change event) answers.
    cards: Option<Vec<VaultCard>>,
    loading: bool,
    forms: HashMap<String, CardForm>,
    busy: HashSet<String>,
    errors: HashMap<String, String>,
}

const INSTRUCTIONS: [(&str, &str); 5] = [
    ("contact", "Enter contact details in the local form. You choose which fields an agent can read."),
    ("login", "Enter your password and optional TOTP setup key locally. They stay out of chat."),
    ("passkey", "Add the sign-in page for a system passkey. Your private key stays with your provider."),
    ("env", "Enter your API key locally and choose which site can use it. The key stays out of chat."),
    ("payment", "Enter the card number and expiration date locally. You approve each fill and submit payment yourself."),
];

fn is_request(card: &VaultCard) -> bool {
    card.api.is_some() || card.login_origin.is_some() || card.contact_fields.is_some()
}

fn contact_label(field: &str) -> &'static str {
    match field {
        "name" => "Full name",
        "email" => "Email",
        "phone" => "Phone",
        _ => "Address",
    }
}

fn kind_static(kind: &str) -> &'static str {
    vault::KINDS.iter().copied().find(|k| *k == kind).unwrap_or("env")
}

/// `vaultApiOrigin`: an HTTPS origin without a path, query or fragment.
fn api_origin(site: &str) -> Option<String> {
    let site = site.trim();
    let url = if site.contains("://") { site.to_string() } else { format!("https://{site}") };
    let rest = url.strip_prefix("https://")?;
    let end = rest.find(['/', '?', '#']).unwrap_or(rest.len());
    let (host, tail) = rest.split_at(end);
    (!host.is_empty() && !host.contains('@') && (tail.is_empty() || tail == "/")).then(|| format!("https://{}", host.to_lowercase()))
}

/// Text with bold spans (`<strong>`), wrapping as one paragraph.
fn rich(parts: &[(&str, bool)]) -> StyledText {
    let mut text = String::new();
    let mut highlights = Vec::new();
    for (part, bold) in parts {
        let start = text.len();
        text.push_str(part);
        if *bold {
            highlights.push((start..text.len(), HighlightStyle { font_weight: Some(FontWeight::SEMIBOLD), ..Default::default() }));
        }
    }
    StyledText::new(text).with_highlights(highlights)
}

/// `Button size="pill"` (`h-9 rounded-full px-4 text-[13px]`) as `strong`, `soft` or `ghost`.
fn pill(id: String, label: &str, variant: &str, cx: &Context<NoopApp>) -> Button {
    let t = theme::active(cx);
    let (fg, bg, hover) = (hex(t.text), hex(t.bg_canvas), hex(t.bg_hover));
    let line = hex(t.line);
    let button = Button::new(SharedString::from(id)).ghost().label(label.to_string()).h(zpx(36.)).rounded_full().px_4().text_size(zpx(13.));
    match variant {
        "strong" => button.bg(fg).text_color(bg).hover(move |s| s.bg(fg.opacity(0.85))),
        "soft" => button.bg(hover).text_color(fg).hover(move |s| s.bg(line)),
        _ => button,
    }
}

impl NoopApp {
    /// `useVaultCards`: loads the cards once, and makes the inline forms of pending request
    /// cards in the open chat (inputs need the window).
    pub(crate) fn ensure_vault_card_forms(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let caps = self.caps();
        if !caps.desktop_vault {
            return;
        }
        if self.vault_cards.cards.is_none() && !self.vault_cards.loading {
            self.vault_cards.loading = true;
            self.ensure_desktop_events(cx);
            let host = self.host.clone();
            let task = cx.spawn(async move |this, cx| {
                let result = host.desktop_invoke("desktop:vault-cards", Vec::new()).await;
                let _ = this.update(cx, |this, cx| {
                    this.vault_cards.loading = false;
                    // A change event that arrived first wins.
                    if this.vault_cards.cards.is_none() {
                        this.vault_cards.cards = Some(result.ok().and_then(|v| serde_json::from_value(v).ok()).unwrap_or_default());
                        cx.notify();
                    }
                });
            });
            self._tasks.push(task);
        }
        let Some(cards) = self.vault_cards.cards.as_ref() else { return };
        let pending: Vec<VaultCard> = cards.iter().filter(|c| c.status == "pending" && is_request(c)).cloned().collect();
        self.vault_cards.forms.retain(|id, _| pending.iter().any(|c| &c.id == id));
        for card in pending {
            if !self.vault_cards.forms.contains_key(&card.id) {
                let form = self.new_card_form(&card, window, cx);
                self.vault_cards.forms.insert(card.id.clone(), form);
            }
        }
    }

    /// `desktop:vault-cards-changed`.
    pub(crate) fn apply_vault_cards(&mut self, payload: &Value, cx: &mut Context<Self>) {
        self.vault_cards.cards = Some(serde_json::from_value(payload.clone()).unwrap_or_default());
        cx.notify();
    }

    fn new_card_form(&mut self, card: &VaultCard, window: &mut Window, cx: &mut Context<Self>) -> CardForm {
        // (name, default value, placeholder, masked)
        let mut fields: Vec<(&'static str, String, &'static str, bool)> = Vec::new();
        let mut approvals = HashMap::new();
        let mut address = None;
        if let Some(origin) = &card.login_origin {
            if !card.totp_only {
                let label = if card.label.is_empty() { origin.clone() } else { card.label.clone() };
                fields.push(("label", label, "", false));
                fields.push(("username", String::new(), "", false));
                fields.push(("secret", String::new(), "", true));
                approvals.insert("loginApproval", "once");
            }
            fields.push(("totp", String::new(), "Base32 setup key or otpauth://totp/ URI", true));
            approvals.insert("totpApproval", "once");
        } else if let Some(contact) = &card.contact_fields {
            fields.push(("label", card.label.clone(), "Work contact", false));
            for field in contact {
                match field.as_str() {
                    "name" => fields.push(("name", card.name.clone().unwrap_or_default(), "", false)),
                    "email" => fields.push(("email", card.email.clone().unwrap_or_default(), "", false)),
                    "phone" => fields.push(("phone", String::new(), "", false)),
                    "address" => address = Some(cx.new(|cx| TextareaState::new(window, cx).auto_grow(2, 20))),
                    _ => {}
                }
            }
            approvals.insert("contactApproval", "once");
        } else {
            fields.push(("label", card.label.clone(), "SERVICE_API_KEY", false));
            fields.push(("secret", String::new(), "Enter API key", true));
            fields.push(("origin", String::new(), "https://api.example.com", false));
            approvals.insert("apiApproval", "once");
        }
        let mut subs = Vec::new();
        let inputs = fields
            .into_iter()
            .map(|(name, value, placeholder, masked)| {
                let state = cx.new(|cx| {
                    let mut s = InputState::new(window, cx).placeholder(placeholder).masked(masked);
                    s.set_value(value, window, cx);
                    s
                });
                // The API URL preview and the TOTP access choice follow what is typed.
                subs.push(cx.subscribe(&state, |_, _, event: &InputEvent, cx| {
                    if matches!(event, InputEvent::Change) {
                        cx.notify();
                    }
                }));
                (name, state)
            })
            .collect();
        CardForm { inputs, address, approvals, auth: "bearer", _subs: subs }
    }

    fn card_value(&self, card_id: &str, name: &str, cx: &gpui::App) -> String {
        let Some(form) = self.vault_cards.forms.get(card_id) else { return String::new() };
        if name == "address" {
            return form.address.as_ref().map(|a| a.read(cx).value().to_string()).unwrap_or_default();
        }
        form.inputs.iter().find(|(n, _)| *n == name).map(|(_, i)| i.read(cx).value().to_string()).unwrap_or_default()
    }

    /// `respond(draft)`: save with the card id, or dismiss the card.
    fn respond_vault_card(&mut self, card_id: String, draft: Option<Value>, cx: &mut Context<Self>) {
        if !self.vault_cards.busy.insert(card_id.clone()) {
            return;
        }
        self.vault_cards.errors.remove(&card_id);
        let host = self.host.clone();
        cx.notify();
        let task = cx.spawn(async move |this, cx| {
            let result = match draft {
                Some(draft) => host.desktop_invoke("desktop:vault-save", vec![draft, json!(card_id)]).await,
                None => host.desktop_invoke("desktop:vault-dismiss-card", vec![json!(card_id)]).await,
            };
            let _ = this.update(cx, |this, cx| {
                this.vault_cards.busy.remove(&card_id);
                if let Err(error) = result {
                    this.vault_cards.errors.insert(card_id, error_text(&error, "Could not update Vault."));
                }
                cx.notify();
            });
        });
        self._tasks.push(task);
    }

    /// The form's submit: `{ kind, hint: '', label, origin: loginOrigin, ...fields }`.
    fn submit_vault_card(&mut self, card: &VaultCard, cx: &mut Context<Self>) {
        let Some(form) = self.vault_cards.forms.get(&card.id) else { return };
        let mut draft = Map::new();
        draft.insert("kind".into(), json!(card.kind));
        draft.insert("hint".into(), json!(""));
        draft.insert("label".into(), json!(card.label));
        if let Some(origin) = &card.login_origin {
            draft.insert("origin".into(), json!(origin));
        }
        let totp = self.card_value(&card.id, "totp", cx);
        let mut names: Vec<&'static str> = form.inputs.iter().map(|(n, _)| *n).collect();
        if form.address.is_some() {
            names.push("address");
        }
        for name in &names {
            let value = self.card_value(&card.id, name, cx);
            // `required`: every field but the optional TOTP setup key of a password request.
            let optional = *name == "totp" && !card.totp_only;
            if value.trim().is_empty() && !optional {
                self.vault_cards.errors.insert(card.id.clone(), vault::REQUIRED_MESSAGE.into());
                cx.notify();
                return;
            }
            draft.insert((*name).into(), json!(value));
        }
        for (name, value) in &form.approvals {
            // The TOTP access choice shows only once a setup key is typed.
            if *name == "totpApproval" && totp.is_empty() && !card.totp_only {
                continue;
            }
            draft.insert((*name).into(), json!(value));
        }
        if card.api.is_some() {
            draft.insert("auth".into(), json!(form.auth));
        }
        self.respond_vault_card(card.id.clone(), Some(Value::Object(draft)), cx);
    }

    /// "Enter details" / "Edit": the Vault form for the card, prefilled from it.
    fn open_card_in_vault(&mut self, card: &VaultCard, window: &mut Window, cx: &mut Context<Self>) {
        let mut values = vec![("label", card.label.clone())];
        if card.kind == "contact" {
            values.push(("name", card.name.clone().unwrap_or_default()));
            values.push(("email", card.email.clone().unwrap_or_default()));
        }
        self.open_vault_card_editor(card.id.clone(), kind_static(&card.kind), &values, card.wait_for_save, window, cx);
    }

    /// `renderTurnFooter`: turn `ix`'s Save to Vault cards, each `-mt-4` after the turn.
    pub(crate) fn render_vault_cards(&mut self, ix: usize, gap: f32, cx: &mut Context<Self>) -> Option<AnyElement> {
        let thread = self.selected.as_deref()?;
        let turn_id = &self.turns.get(ix)?.turn_id;
        let cards: Vec<VaultCard> = self
            .vault_cards
            .cards
            .as_ref()?
            .iter()
            .filter(|c| c.thread_id == thread && &c.turn_id == turn_id)
            .cloned()
            .collect();
        if cards.is_empty() {
            return None;
        }
        let mut column = div().flex().flex_col();
        for card in &cards {
            column = column.child(div().mt(zpx(gap - 16.)).child(self.render_vault_card(card, cx)));
        }
        Some(column.into_any_element())
    }

    fn render_vault_card(&mut self, card: &VaultCard, cx: &mut Context<Self>) -> AnyElement {
        let t = theme::active(cx);
        let (fg, muted, danger, line) = (hex(t.text), hex(t.muted), hex(t.danger), hex(t.line));
        let (title, item, icon_name) = vault::category(&card.kind);
        if card.status == "saved" {
            let what = if card.totp_only { "TOTP".to_string() } else { capitalize(item) };
            return div()
                .flex()
                .flex_row()
                .items_center()
                .gap_2()
                .t_xs()
                .text_color(muted)
                .child(crate::assets::icon("check").size(zpx(15.)))
                .child(format!("Saved to Vault · {what}"))
                .into_any_element();
        }
        let busy = self.vault_cards.busy.contains(&card.id);
        let error = self.vault_cards.errors.get(&card.id).cloned();
        let header = div()
            .flex()
            .flex_row()
            .items_center()
            .gap_2()
            .t_sm()
            .font_weight(crate::theme::medium())
            .child(crate::assets::icon("vault").size(zpx(17.)).text_color(hex(t.text_icon)))
            .child(if card.wait_for_save { "Save to Vault to continue" } else { "Save to Vault?" })
            .child(
                div()
                    .ml_auto()
                    .flex()
                    .flex_row()
                    .items_center()
                    .gap_1()
                    .text_size(zpx(11.))
                    .font_weight(FontWeight::NORMAL)
                    .text_color(muted)
                    .child(crate::assets::icon("lock-keyhole").size(zpx(12.)))
                    .child("On this device"),
            );
        // `grid gap-4 rounded-2xl border bg-card p-5`.
        let section = |max_w: f32| {
            div()
                .flex()
                .flex_col()
                .gap_4()
                .w_full()
                .max_w(zpx(max_w))
                .rounded(zpx(16.))
                .border_1()
                .border_color(line)
                .bg(hex(t.bg_raised))
                .p_5()
                .text_color(fg)
                .child(header)
        };
        if is_request(card) {
            let body = self.render_card_request(card, busy, cx);
            let id = card.id.clone();
            let submit_card = card.clone();
            return section(540.)
                .child(
                    div()
                        .flex()
                        .flex_col()
                        .gap_4()
                        .min_w_0()
                        .t_xs()
                        .children(body)
                        .when_some(error, |d, e| d.child(div().text_color(danger).child(e)))
                        .child(
                            div()
                                .flex()
                                .flex_row()
                                .flex_wrap()
                                .items_center()
                                .justify_between()
                                .gap_2()
                                .child(pill(format!("vault-dismiss-{id}"), "Dismiss", "ghost", cx).disabled(busy).on_click(cx.listener({
                                    let id = id.clone();
                                    move |this, _, _, cx| this.respond_vault_card(id.clone(), None, cx)
                                })))
                                .child(
                                    pill(format!("vault-submit-{id}"), if busy { "Saving…" } else { "Save and continue" }, "strong", cx)
                                        .disabled(busy)
                                        .on_click(cx.listener(move |this, _, _, cx| this.submit_vault_card(&submit_card, cx))),
                                ),
                        ),
                )
                .into_any_element();
        }
        let direct = card.kind == "contact" && !card.label.is_empty() && (card.name.is_some() || card.email.is_some());
        let instruction = if direct {
            "Agents can search the item name. Reading contact details requires your permission."
        } else {
            INSTRUCTIONS.iter().find(|(k, _)| *k == card.kind).map_or("", |(_, text)| *text)
        };
        let id = card.id.clone();
        let edit_card = card.clone();
        let save_card = card.clone();
        section(480.)
            .child(
                div()
                    .flex()
                    .flex_row()
                    .items_center()
                    .gap_3()
                    .rounded(zpx(theme::RADIUS_XL))
                    .border_1()
                    .border_color(line)
                    .p_3()
                    .child(
                        div()
                            .flex_none()
                            .size(zpx(36.))
                            .flex()
                            .items_center()
                            .justify_center()
                            .rounded(zpx(9.))
                            .border_1()
                            .border_color(line)
                            .bg(hex(t.bg_raised))
                            .text_color(hex(t.text_icon))
                            .child(crate::assets::icon(icon_name).size(zpx(18.))),
                    )
                    .child(
                        div()
                            .flex()
                            .flex_col()
                            .gap_0p5()
                            .min_w_0()
                            .t_xs()
                            .text_color(muted)
                            .child(title)
                            .when(!card.label.is_empty(), |d| {
                                d.child(div().text_size(zpx(13.)).font_weight(crate::theme::medium()).text_color(fg).child(card.label.clone()))
                            })
                            .children(card.name.clone())
                            .children(card.email.clone()),
                    ),
            )
            .child(
                div()
                    .flex()
                    .flex_col()
                    .gap_1()
                    .t_xs()
                    .line_height(gpui::relative(1.625))
                    .text_color(muted)
                    .when(card.wait_for_save, |d| {
                        d.child(
                            div()
                                .font_weight(crate::theme::medium())
                                .text_color(fg)
                                .child("Your agent is waiting. Saving resumes this task automatically."),
                        )
                    })
                    .child(instruction),
            )
            .when_some(error, |d, e| d.child(div().t_xs().text_color(danger).child(e)))
            .child(
                div()
                    .flex()
                    .flex_row()
                    .flex_wrap()
                    .items_center()
                    .justify_end()
                    .gap_2()
                    .child(pill(format!("vault-dismiss-{id}"), "Dismiss", "ghost", cx).mr_auto().disabled(busy).on_click(cx.listener({
                        let id = id.clone();
                        move |this, _, _, cx| this.respond_vault_card(id.clone(), None, cx)
                    })))
                    .child(
                        pill(format!("vault-edit-{id}"), if direct { "Edit" } else { "Enter details" }, if direct { "soft" } else { "strong" }, cx)
                            .disabled(busy)
                            .on_click(cx.listener(move |this, _, window, cx| this.open_card_in_vault(&edit_card, window, cx))),
                    )
                    .when(direct, |d| {
                        d.child(
                            pill(format!("vault-save-{id}"), if card.wait_for_save { "Save and continue" } else { "Save to Vault" }, "strong", cx)
                                .disabled(busy)
                                .on_click(cx.listener(move |this, _, _, cx| {
                                    let draft = json!({
                                        "kind": "contact",
                                        "label": save_card.label,
                                        "hint": "",
                                        "name": save_card.name,
                                        "email": save_card.email,
                                    });
                                    this.respond_vault_card(save_card.id.clone(), Some(draft), cx)
                                })),
                        )
                    }),
            )
            .into_any_element()
    }

    /// `LoginRequest`, `ContactRequest` or `ApiKeyRequest`.
    fn render_card_request(&self, card: &VaultCard, busy: bool, cx: &mut Context<Self>) -> Vec<AnyElement> {
        let t = theme::active(cx);
        let muted = hex(t.muted);
        let Some(form) = self.vault_cards.forms.get(&card.id) else { return Vec::new() };
        let input = |name: &str| form.inputs.iter().find(|(n, _)| *n == name).map(|(_, i)| i.clone());
        let field = |label: &str, name: &str, cx: &Context<Self>| -> AnyElement {
            let control = match (name, input(name)) {
                ("address", _) => form
                    .address
                    .as_ref()
                    .map(|a| Textarea::new(a).ts(cx).rounded(zpx(theme::RADIUS_XL)).px(zpx(14.)).py_2().text_size(zpx(14.)).shadow(Vec::new()).disabled(busy).into_any_element()),
                (_, Some(state)) => Some(
                    Input::new(&state).ts(cx).h(zpx(38.)).rounded(zpx(theme::RADIUS_XL)).px(zpx(14.)).text_size(zpx(14.)).shadow(Vec::new()).disabled(busy).into_any_element(),
                ),
                _ => None,
            };
            div().flex().flex_col().gap_1p5().min_w_0().flex_1().text_color(muted).child(label.to_string()).children(control).into_any_element()
        };
        let pair = |a: AnyElement, b: AnyElement| div().flex().flex_row().gap_3().child(a).child(b).into_any_element();
        let footnote = |text: &str| div().text_size(zpx(11.)).line_height(gpui::relative(1.625)).text_color(muted).child(text.to_string()).into_any_element();
        let bot = card.agent.id.starts_with("bot:");
        let who = if bot { card.agent.label.as_str() } else { "This chat" };
        let scope = if bot { "across this bot’s chats" } else { "in this chat only" };
        let mut out: Vec<AnyElement> = Vec::new();
        if let Some(origin) = &card.login_origin {
            let lead = if card.totp_only { vec![(" needs a TOTP code for ", false), (card.label.as_str(), true), (" on ", false)] } else { vec![(" wants to sign in to ", false)] };
            let mut parts = vec![(who, true)];
            parts.extend(lead);
            parts.extend([(origin.as_str(), true), (". Noop will submit the form and let the agent continue in this tab.", false)]);
            out.push(div().child(rich(&parts)).into_any_element());
            if !card.totp_only {
                out.push(field("Item name", "label", cx));
                out.push(pair(field("Username or email", "username", cx), field("Password", "secret", cx)));
                out.push(self.access_choice(card, "loginApproval", "Password access", "Only this sign-in.", format!("Future sign-ins to this account {scope}."), busy, cx));
            }
            out.push(field(if card.totp_only { "TOTP setup key" } else { "TOTP setup key (optional)" }, "totp", cx));
            if card.totp_only || !self.card_value(&card.id, "totp", cx).is_empty() {
                out.push(self.access_choice(card, "totpApproval", "TOTP access", "One code for this sign-in.", format!("Future codes for this account {scope}."), busy, cx));
            }
            out.push(footnote("Passwords, setup keys and codes stay out of chat. Agents can search the item name and site."));
        } else if let Some(fields) = &card.contact_fields {
            out.push(div().child(rich(&[(who, true), (" needs the following contact details. Saving shares them with the agent and resumes this task.", false)])).into_any_element());
            out.push(field("Item name", "label", cx));
            for name in fields {
                out.push(field(contact_label(name), name, cx));
            }
            out.push(self.access_choice(card, "contactApproval", "Contact access", "Share these fields once.", format!("Read these fields again {scope}."), busy, cx));
            out.push(footnote("Shared details may appear in chat history. All agents can search the item name."));
        } else if let Some(api) = &card.api {
            out.push(div().child(rich(&[(who, true), (" needs an API key. Saving sends the request below and resumes this task.", false)])).into_any_element());
            out.push(pair(field("Variable name", "label", cx), field("Secret value", "secret", cx)));
            // `VaultApiFields`: the origin and the authentication header.
            let card_id = card.id.clone();
            let app = cx.entity().downgrade();
            let auth = form.auth;
            let auth_label = vault::AUTH_OPTIONS.iter().find(|(v, _)| *v == auth).map_or("", |(_, l)| *l);
            let select = select_trigger(SharedString::from(format!("vault-card-auth-{}", card.id)), auth_label, false, cx)
                .w(zpx(208.))
                .h(zpx(38.))
                .rounded(zpx(theme::RADIUS_XL))
                .px(zpx(14.))
                .text_size(zpx(14.))
                .disabled(busy)
                .dropdown_menu(move |mut menu, _, _| {
                    for (value, label) in vault::AUTH_OPTIONS {
                        let (app, card_id) = (app.clone(), card_id.clone());
                        menu = menu.item(crate::controls::menu_item(label).checked(value == auth).on_click(move |_, _, cx| {
                            let _ = app.update(cx, |this, cx| {
                                if let Some(form) = this.vault_cards.forms.get_mut(&card_id) {
                                    form.auth = value;
                                }
                                cx.notify();
                            });
                        }));
                    }
                    menu
                });
            let label = |text: &str| div().px_1().t_xs().text_color(muted).child(text.to_string());
            out.push(
                div()
                    .flex()
                    .flex_row()
                    .gap_4()
                    .child(
                        div().flex().flex_col().gap_1p5().flex_1().min_w_0().child(label("Allowed API origin")).children(
                            input("origin").map(|s| Input::new(&s).ts(cx).h(zpx(38.)).rounded(zpx(theme::RADIUS_XL)).px(zpx(14.)).text_size(zpx(14.)).shadow(Vec::new()).disabled(busy)),
                        ),
                    )
                    .child(div().flex().flex_col().gap_1p5().child(label("Authentication")).child(select))
                    .into_any_element(),
            );
            let origin = api_origin(&self.card_value(&card.id, "origin", cx));
            let target = match origin {
                Some(origin) if api.path.starts_with('/') => format!("{origin}{}", api.path),
                Some(origin) => format!("{origin}/{}", api.path),
                None => api.path.clone(),
            };
            out.push(
                div()
                    .flex()
                    .flex_col()
                    .gap_1p5()
                    .min_w_0()
                    .rounded(zpx(theme::RADIUS_XL))
                    .border_1()
                    .border_color(hex(t.line))
                    .px(zpx(14.))
                    .py_3()
                    .font_family(crate::MONO_FONT)
                    .child(format!("{} {target}", api.method))
                    .when_some(api.body.clone(), |d, body| {
                        d.child(div().id(SharedString::from(format!("vault-card-body-{}", card.id))).max_h(zpx(128.)).overflow_y_scroll().child(body).scrollbars())
                    })
                    .into_any_element(),
            );
            out.push(self.access_choice(
                card,
                "apiApproval",
                "",
                "Only this request.",
                format!("All GET and POST requests on this origin {scope}."),
                busy,
                cx,
            ));
            out.push(footnote("The service receives the key. The agent sees the response. Calls may change data or incur charges."));
        }
        out
    }

    /// `AccessChoice`: "Allow once" / "Always allow" radio cards, once checked by default.
    #[allow(clippy::too_many_arguments)]
    fn access_choice(&self, card: &VaultCard, name: &'static str, title: &str, once: &str, always: String, busy: bool, cx: &mut Context<Self>) -> AnyElement {
        let t = theme::active(cx);
        let (fg, muted, line) = (hex(t.text), hex(t.muted), hex(t.line));
        let current = self.vault_cards.forms.get(&card.id).and_then(|f| f.approvals.get(name).copied()).unwrap_or("once");
        let option = |value: &'static str, heading: &str, detail: String, cx: &mut Context<Self>| {
            let checked = current == value;
            let card_id = card.id.clone();
            let radio = div()
                .flex_none()
                .mt_0p5()
                .size(zpx(14.))
                .rounded_full()
                .flex()
                .items_center()
                .justify_center()
                .map(|d| if checked { d.bg(fg) } else { d.border_1().border_color(hex(t.faint)).bg(hex(t.bg_field)) })
                .when(checked, |d| d.child(div().size(zpx(5.)).rounded_full().bg(hex(t.bg_raised))));
            div()
                .id(SharedString::from(format!("vault-card-{name}-{value}-{}", card.id)))
                .flex_1()
                .min_w_0()
                .flex()
                .flex_row()
                .items_start()
                .gap_2p5()
                .rounded(zpx(theme::RADIUS_XL))
                .border_1()
                .border_color(if checked { fg.opacity(0.5) } else { line })
                .p_3()
                .text_size(zpx(13.))
                .when(!busy, |d| d.cursor_pointer())
                .child(radio)
                .child(
                    div()
                        .min_w_0()
                        .font_weight(crate::theme::medium())
                        .child(heading.to_string())
                        .child(div().mt_1().t_xs().font_weight(FontWeight::NORMAL).text_color(muted).child(detail)),
                )
                .when(!busy, |d| {
                    d.on_click(cx.listener(move |this, _, _, cx| {
                        if let Some(form) = this.vault_cards.forms.get_mut(&card_id) {
                            form.approvals.insert(name, value);
                        }
                        cx.notify();
                    }))
                })
        };
        div()
            .flex()
            .flex_col()
            .min_w_0()
            .when(!title.is_empty(), |d| d.child(div().mb_2().t_xs().text_color(muted).child(title.to_string())))
            .child(
                div()
                    .flex()
                    .flex_row()
                    .gap_2()
                    .child(option("once", "Allow once", once.to_string(), cx))
                    .child(option("always", "Always allow", always, cx)),
            )
            .into_any_element()
    }
}

fn capitalize(s: &str) -> String {
    let mut chars = s.chars();
    chars.next().map(|c| c.to_uppercase().chain(chars).collect()).unwrap_or_default()
}
