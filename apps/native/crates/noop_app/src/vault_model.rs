//! Settings' "Vault" (`VaultSection.tsx`, `shared/vault.ts`): the items main lists for the renderer
//! (`desktop:vault-list`), which hold no passwords, TOTP keys, card numbers or env values, and the TS
//! display and form rules. Values typed into the editor go only into `desktop:vault-save`'s argument.

use serde::Deserialize;
use serde_json::{Map, Value, json};

/// `VAULT_KINDS`, in order.
pub const KINDS: [&str; 5] = ["login", "passkey", "payment", "contact", "env"];

/// `KIND_ORDER`: the renderer's display order (tabs, Add item menu, list groups).
pub const ORDER: [&str; 5] = ["login", "payment", "contact", "env", "passkey"];

/// `categories[kind]`: title, item name and icon.
pub fn category(kind: &str) -> (&'static str, &'static str, &'static str) {
    match kind {
        "login" => ("Logins", "login", "key-round"),
        "passkey" => ("Passkeys", "passkey", "fingerprint"),
        "payment" => ("Payments", "payment card", "credit-card"),
        "contact" => ("Contact info", "contact", "user-round"),
        _ => ("Env secrets", "env secret", "terminal"),
    }
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
#[serde(default)]
pub struct Grant {
    pub id: String,
    pub label: String,
    pub fields: Option<Vec<String>>,
}

/// `VaultItem`: every kind's fields in one struct.
#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct Item {
    pub id: String,
    pub kind: String,
    pub label: String,
    pub hint: String,
    pub origin: Option<String>,
    pub username: String,
    pub has_totp: bool,
    pub sign_in_url: String,
    pub last4: String,
    pub expiry: String,
    pub brand: Option<String>,
    pub name: String,
    pub email: String,
    pub phone: String,
    pub address: String,
    pub address_parts: Option<Address>,
    pub other_emails: Vec<String>,
    pub other_phones: Vec<String>,
    pub auth: Option<String>,
    pub allowed_agents: Vec<Grant>,
    pub totp_allowed_agents: Vec<Grant>,
}

/// `VaultAddress`.
#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct Address {
    pub line1: String,
    pub line2: String,
    pub city: String,
    pub region: String,
    pub postal_code: String,
    pub country: String,
}

/// `new URL(origin).host`.
pub fn url_host(origin: &str) -> String {
    let rest = origin.split_once("://").map_or(origin, |(_, r)| r);
    let end = rest.find(['/', '?', '#']).unwrap_or(rest.len());
    let authority = &rest[..end];
    authority.rsplit_once('@').map_or(authority, |(_, h)| h).to_lowercase()
}

/// `itemTitle(item)`.
pub fn item_title(item: &Item) -> String {
    if item.kind == "login" && item.label.is_empty() { url_host(item.origin.as_deref().unwrap_or_default()) } else { item.label.clone() }
}

/// `itemSubtitle(item)`.
pub fn subtitle(item: &Item) -> String {
    let host = || url_host(item.origin.as_deref().unwrap_or_default());
    match item.kind.as_str() {
        "login" => {
            let host = host();
            if !item.label.is_empty() && item.label != host { format!("{host} · {}", item.username) } else { item.username.clone() }
        }
        "contact" => [&item.name, &item.email, &item.phone, &item.address].into_iter().find(|v| !v.is_empty()).cloned().unwrap_or_default(),
        "payment" => format!("{} •••• {}", item.brand.as_deref().unwrap_or("Card"), item.last4),
        "passkey" => host(),
        _ => if item.origin.as_deref().unwrap_or_default().is_empty() { String::new() } else { host() },
    }
}

/// The search (title, hint, the contact fields or the subtitle), sorted as `sortItems`.
pub fn matches<'a>(items: &'a [Item], query: &str) -> Vec<&'a Item> {
    let needle = query.trim().to_lowercase();
    let mut found: Vec<&Item> = items
        .iter()
        .filter(|item| {
            let details: Vec<String> = if item.kind == "contact" {
                [item.name.clone(), item.email.clone(), item.phone.clone(), item.address.clone()].into_iter().chain(item.other_emails.iter().cloned()).chain(item.other_phones.iter().cloned()).collect()
            } else {
                vec![subtitle(item)]
            };
            [item_title(item), item.hint.clone()].into_iter().chain(details).any(|v| v.to_lowercase().contains(&needle))
        })
        .collect();
    let rank = |item: &Item| ORDER.iter().position(|k| *k == item.kind).unwrap_or(ORDER.len());
    found.sort_by(|a, b| rank(a).cmp(&rank(b)).then_with(|| item_title(a).to_lowercase().cmp(&item_title(b).to_lowercase())));
    found
}

/// `emptyTitles[filter]`.
pub fn empty_title(filter: Option<&str>) -> &'static str {
    match filter {
        None => "Nothing saved yet",
        Some("login") => "No logins yet",
        Some("payment") => "No cards yet",
        Some("contact") => "No contact info yet",
        Some("env") => "No env secrets yet",
        _ => "No passkeys yet",
    }
}

/// `categories[kind].noun`.
pub fn noun(kind: &str) -> &'static str {
    match kind {
        "login" => "login",
        "passkey" => "passkey",
        "payment" => "card",
        "contact" => "contact info",
        _ => "secret",
    }
}

/// `DOTS`.
pub const DOTS: &str = "••••••••••••";

/// `categories[kind].menu`: the "Add item" menu label.
pub fn add_label(kind: &str) -> String {
    match kind {
        "login" => "Login",
        "passkey" => "Passkey",
        "payment" => "Payment card",
        "contact" => "Contact info",
        _ => "Env secret",
    }
    .into()
}

/// `VaultForm`'s single-line fields, in form order: (form name, label, required, max length,
/// masked). Contact phones and emails are lists of their own; the country is an input here.
pub fn fields(kind: &str, editing: Option<&Item>) -> Vec<(&'static str, String, bool, Option<usize>, bool)> {
    let mut out = vec![("label", if kind == "env" { "Variable name".to_string() } else { "Label".to_string() }, true, Some(200), false)];
    match kind {
        "login" => {
            out.push(("origin", "Website".into(), true, None, false));
            out.push(("username", "Username or email".into(), true, None, false));
        }
        "passkey" => out.push(("signInUrl", "Sign-in page".into(), true, Some(2048), false)),
        "contact" => {
            out.push(("name", "Full name".into(), false, Some(200), false));
            out.push(("line1", "Address".into(), false, Some(300), false));
            out.push(("line2", "Address line 2".into(), false, Some(300), false));
            out.push(("city", "City".into(), false, Some(200), false));
            out.push(("region", "State or region".into(), false, Some(200), false));
            out.push(("country", "Country".into(), false, None, false));
            out.push(("postalCode", "Postal code".into(), false, Some(40), false));
        }
        _ => {}
    }
    if matches!(kind, "login" | "payment" | "env") {
        let label = match kind {
            "payment" => "Card number",
            "env" => "Secret value",
            _ => "Password",
        };
        out.push(("secret", label.into(), editing.is_none(), None, true));
    }
    if kind == "payment" {
        out.push(("expiry", "Expiration date".into(), true, Some(5), false));
    }
    if kind == "login" {
        out.push(("totp", "TOTP setup key".into(), false, Some(4096), true));
    }
    if kind == "env" {
        out.push(("origin", "Allowed API origin".into(), false, None, false));
    }
    out.push(("hint", "Hints".into(), false, Some(500), false));
    out
}

/// The field's help line.
pub fn help(kind: &str, field: &str) -> Option<&'static str> {
    match field {
        "label" if kind != "env" => Some("Agents can see the label and hints."),
        "signInUrl" => Some("A direct HTTPS link without a query or fragment. Requires Google Chrome."),
        "secret" if kind == "login" => Some("You can’t view this password after you save it."),
        "totp" => Some("Noop fills codes for you. Agents never see the key."),
        _ => None,
    }
}

/// A field's placeholder.
pub fn placeholder(kind: &str, field: &str, editing: Option<&Item>) -> String {
    match field {
        "label" => match kind {
            "login" => "Work account",
            "passkey" => "Work passkey",
            "contact" => "Home",
            "payment" => "Travel card",
            _ => "SERVICE_API_KEY",
        }
        .into(),
        "origin" if kind == "login" => "https://example.com".into(),
        "origin" => "https://api.example.com".into(),
        "signInUrl" => "https://example.com/login".into(),
        "secret" => match editing {
            Some(item) if item.kind == "payment" => format!("•••• {}", item.last4),
            Some(_) => DOTS.into(),
            None => String::new(),
        },
        "totp" if editing.is_some_and(|i| i.has_totp) => DOTS.into(),
        "totp" => "Base32 key or otpauth:// link".into(),
        "expiry" => "MM/YY".into(),
        "hint" => "Tell agents when to use this item".into(),
        "country" => "Choose".into(),
        _ => String::new(),
    }
}

/// A field's saved value (`defaultValue`); secrets have none.
pub fn default_value(field: &str, item: Option<&Item>) -> String {
    let Some(item) = item else { return String::new() };
    let parts = item.address_parts.clone().unwrap_or(Address { line1: item.address.clone(), ..Default::default() });
    match field {
        "label" => item.label.clone(),
        "hint" => item.hint.clone(),
        "origin" => item.origin.clone().unwrap_or_default(),
        "username" => item.username.clone(),
        "signInUrl" => item.sign_in_url.clone(),
        "expiry" => item.expiry.clone(),
        "name" => item.name.clone(),
        "line1" => parts.line1,
        "line2" => parts.line2,
        "city" => parts.city,
        "region" => parts.region,
        "postalCode" => parts.postal_code,
        "country" => parts.country,
        _ => String::new(),
    }
}

/// The contact's phones or emails, first the main one (one empty row when there are none).
pub fn contact_list(item: Option<&Item>, emails: bool) -> Vec<String> {
    let Some(item) = item else { return vec![String::new()] };
    let (first, rest) = if emails { (&item.email, &item.other_emails) } else { (&item.phone, &item.other_phones) };
    std::iter::once(first.clone()).chain(rest.iter().cloned()).collect()
}

/// The contact part of the draft: the first phone and email, the others, and `addressParts`.
pub fn contact_draft(map: &mut Value, values: &[(&str, String)], emails: &[String], phones: &[String]) {
    let clean = |list: &[String]| list.iter().map(|v| v.trim().to_string()).filter(|v| !v.is_empty()).collect::<Vec<_>>();
    let value = |name: &str| values.iter().find(|(n, _)| *n == name).map(|(_, v)| v.clone()).unwrap_or_default();
    let (emails, phones) = (clean(emails), clean(phones));
    let o = map.as_object_mut().unwrap();
    for name in ["line1", "line2", "city", "region", "postalCode", "country"] {
        o.remove(name);
    }
    o.insert("email".into(), json!(emails.first().cloned().unwrap_or_default()));
    o.insert("phone".into(), json!(phones.first().cloned().unwrap_or_default()));
    o.insert("otherEmails".into(), json!(emails.iter().skip(1).collect::<Vec<_>>()));
    o.insert("otherPhones".into(), json!(phones.iter().skip(1).collect::<Vec<_>>()));
    o.insert(
        "addressParts".into(),
        json!({ "line1": value("line1"), "line2": value("line2"), "city": value("city"), "region": value("region"), "postalCode": value("postalCode"), "country": value("country") }),
    );
}

/// The `VaultDraft` the form submits: `{ id?, kind, ...FormData, removeTotp }` (FormData holds the
/// form's fields as strings; `auth` for env secrets).
pub fn draft(kind: &str, id: Option<&str>, values: &[(&str, String)], auth: Option<&str>, remove_totp: bool) -> Value {
    let mut map = Map::new();
    if let Some(id) = id {
        map.insert("id".into(), json!(id));
    }
    map.insert("kind".into(), json!(kind));
    for (name, value) in values {
        map.insert((*name).into(), json!(value));
    }
    if let Some(auth) = auth {
        map.insert("auth".into(), json!(auth));
    }
    map.insert("removeTotp".into(), json!(remove_totp));
    Value::Object(map)
}

/// Chromium's `required` validation message.
pub const REQUIRED_MESSAGE: &str = "Please fill out this field.";

/// The first empty `required` field: the browser shows its message next to that field.
pub fn missing_required(fields: &[(&'static str, String, bool, Option<usize>, bool)], values: &[(&str, String)]) -> Option<&'static str> {
    fields.iter().find(|(name, _, required, _, _)| *required && values.iter().any(|(n, v)| n == name && v.is_empty())).map(|(name, ..)| *name)
}

/// `contactFieldLabels`.
fn contact_field_label(field: &str) -> &str {
    match field {
        "name" => "Full name",
        "email" => "Email",
        "phone" => "Phone",
        "address" => "Address",
        other => other,
    }
}

/// `grants(item)`: (agent id, label, scope, TOTP).
pub fn grants(item: &Item) -> Vec<(String, String, String, bool)> {
    let mut rows = Vec::new();
    match item.kind.as_str() {
        "login" => {
            rows.extend(item.allowed_agents.iter().map(|a| (a.id.clone(), a.label.clone(), "Password".to_string(), false)));
            rows.extend(item.totp_allowed_agents.iter().map(|a| (a.id.clone(), a.label.clone(), "TOTP codes".to_string(), true)));
        }
        "contact" => rows.extend(item.allowed_agents.iter().map(|a| {
            let scope = a.fields.as_ref().filter(|f| !f.is_empty()).map(|f| f.iter().map(|x| contact_field_label(x)).collect::<Vec<_>>().join(", "));
            (a.id.clone(), a.label.clone(), scope.unwrap_or_else(|| "Contact info".into()), false)
        })),
        "env" => rows.extend(item.allowed_agents.iter().map(|a| (a.id.clone(), a.label.clone(), "API requests".to_string(), false))),
        _ => {}
    }
    rows
}

/// The env secret's Authentication choices.
pub const AUTH_OPTIONS: [(&str, &str); 2] = [("bearer", "Authorization · Bearer"), ("x-api-key", "X-API-Key")];

#[cfg(test)]
mod tests {
    use super::*;

    fn item(v: Value) -> Item {
        serde_json::from_value(v).unwrap()
    }

    // VaultSection.tsx `subtitle` for every kind.
    #[test]
    fn subtitles_match_ts() {
        assert_eq!(subtitle(&item(json!({ "kind": "login", "label": "Work", "origin": "https://Example.test:8443/x", "username": "dev" }))), "example.test:8443 · dev");
        assert_eq!(subtitle(&item(json!({ "kind": "login", "origin": "https://example.test", "username": "dev" }))), "dev");
        assert_eq!(item_title(&item(json!({ "kind": "login", "origin": "https://example.test" }))), "example.test");
        assert_eq!(subtitle(&item(json!({ "kind": "passkey", "origin": "https://example.test" }))), "example.test");
        assert_eq!(subtitle(&item(json!({ "kind": "payment", "last4": "0000", "brand": "Visa" }))), "Visa •••• 0000");
        assert_eq!(subtitle(&item(json!({ "kind": "contact", "name": "", "email": "a@example.test" }))), "a@example.test");
        assert_eq!(subtitle(&item(json!({ "kind": "env" }))), "");
        assert_eq!(subtitle(&item(json!({ "kind": "env", "origin": "https://api.example.test" }))), "api.example.test");
    }

    // The search, the category counts' source and the empty lines.
    #[test]
    fn search_and_empty_lines() {
        let items = vec![
            item(json!({ "id": "1", "kind": "login", "label": "Work", "hint": "", "origin": "https://example.test", "username": "dev" })),
            item(json!({ "id": "2", "kind": "contact", "label": "Home", "hint": "", "address": "1 Example Road" })),
        ];
        assert_eq!(matches(&items, "").len(), 2);
        assert_eq!(matches(&items, " EXAMPLE.TEST ").iter().map(|i| i.id.as_str()).collect::<Vec<_>>(), ["1"]);
        assert_eq!(matches(&items, "road").iter().map(|i| i.id.as_str()).collect::<Vec<_>>(), ["2"]);
        assert_eq!(empty_title(None), "Nothing saved yet");
        assert_eq!(empty_title(Some("payment")), "No cards yet");
        assert_eq!(noun("payment"), "card");
        assert_eq!(add_label("payment"), "Payment card");
    }

    // The form's fields, required flags and the submitted draft.
    #[test]
    fn form_matches_ts() {
        let names = |kind: &str, editing: Option<&Item>| fields(kind, editing).into_iter().map(|f| f.0).collect::<Vec<_>>();
        assert_eq!(names("login", None), ["label", "origin", "username", "secret", "totp", "hint"]);
        assert_eq!(names("passkey", None), ["label", "signInUrl", "hint"]);
        assert_eq!(names("contact", None), ["label", "name", "line1", "line2", "city", "region", "country", "postalCode", "hint"]);
        assert_eq!(names("payment", None), ["label", "secret", "expiry", "hint"]);
        assert_eq!(names("env", None), ["label", "secret", "origin", "hint"]);
        let saved = item(json!({ "kind": "payment", "last4": "4242" }));
        assert!(!fields("payment", Some(&saved))[1].2, "the card number may stay blank when editing");
        assert_eq!(placeholder("payment", "secret", Some(&saved)), "•••• 4242");
        let f = fields("payment", None);
        assert_eq!(missing_required(&f, &[("label", "Card".into()), ("secret", "".into())]), Some("secret"));
        let d = draft("env", Some("e1"), &[("label", "K".into()), ("secret", "".into())], Some("x-api-key"), false);
        assert_eq!(d, json!({ "id": "e1", "kind": "env", "label": "K", "secret": "", "auth": "x-api-key", "removeTotp": false }));
        let mut c = draft("contact", None, &[("label", "Home".into()), ("city", "Paris".into())], None, false);
        contact_draft(&mut c, &[("label", "Home".into()), ("city", "Paris".into())], &[" a@example.test ".into(), "b@example.test".into()], &["".into()]);
        assert_eq!(c["email"], "a@example.test");
        assert_eq!(c["otherEmails"], json!(["b@example.test"]));
        assert_eq!(c["phone"], "");
        assert_eq!(c["addressParts"]["city"], "Paris");
        assert!(c.get("city").is_none());
        let login = item(json!({ "kind": "login", "origin": "https://example.test", "allowedAgents": [{ "id": "a", "label": "Codex" }], "totpAllowedAgents": [{ "id": "b", "label": "Claude" }] }));
        assert_eq!(grants(&login).iter().map(|g| g.2.as_str()).collect::<Vec<_>>(), ["Password", "TOTP codes"]);
        let contact = item(json!({ "kind": "contact", "allowedAgents": [{ "id": "a", "label": "Codex", "fields": ["name", "email"] }] }));
        assert_eq!(grants(&contact)[0].2, "Full name, Email");
    }
}
