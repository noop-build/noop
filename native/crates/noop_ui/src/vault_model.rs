//! Settings' "Vault" (`VaultSection.tsx`, `shared/vault.ts`): the items main lists for the renderer
//! (`desktop:vault-list`), which hold no passwords, TOTP keys, card numbers or env values, and the TS
//! display and form rules. Values typed into the editor go only into `desktop:vault-save`'s argument.

use serde::Deserialize;
use serde_json::{Map, Value, json};

/// `VAULT_KINDS`, in order.
pub const KINDS: [&str; 5] = ["login", "passkey", "payment", "contact", "env"];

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
    pub name: String,
    pub email: String,
    pub phone: String,
    pub address: String,
    pub auth: Option<String>,
    pub allowed_agents: Vec<Grant>,
    pub totp_allowed_agents: Vec<Grant>,
}

/// `new URL(origin).host`.
pub fn url_host(origin: &str) -> String {
    let rest = origin.split_once("://").map_or(origin, |(_, r)| r);
    let end = rest.find(['/', '?', '#']).unwrap_or(rest.len());
    let authority = &rest[..end];
    authority.rsplit_once('@').map_or(authority, |(_, h)| h).to_lowercase()
}

/// `subtitle(item)`.
pub fn subtitle(item: &Item) -> String {
    match item.kind.as_str() {
        "contact" => [&item.name, &item.email, &item.phone, &item.address].into_iter().find(|v| !v.is_empty()).cloned().unwrap_or_default(),
        "payment" => format!("•••• {} · Expires {}", item.last4, item.expiry),
        "login" => format!("{} · {}{}", url_host(item.origin.as_deref().unwrap_or_default()), item.username, if item.has_totp { " · TOTP" } else { "" }),
        "passkey" => format!("{} · System passkey", url_host(item.origin.as_deref().unwrap_or_default())),
        _ => match item.origin.as_deref().filter(|o| !o.is_empty()) {
            Some(origin) => format!("{} · ••••••••", url_host(origin)),
            None => "••••••••".into(),
        },
    }
}

/// `matches`: the query in the label, hint, or the contact fields / subtitle.
pub fn matches<'a>(items: &'a [Item], query: &str) -> Vec<&'a Item> {
    let needle = query.trim().to_lowercase();
    items
        .iter()
        .filter(|item| {
            let details: Vec<String> = if item.kind == "contact" {
                vec![item.name.clone(), item.email.clone(), item.phone.clone(), item.address.clone()]
            } else {
                vec![subtitle(item)]
            };
            [item.label.clone(), item.hint.clone()].into_iter().chain(details).any(|v| v.to_lowercase().contains(&needle))
        })
        .collect()
}

/// The list's empty line.
pub fn empty_text(loaded: bool, error: bool, query: &str) -> &'static str {
    if !loaded {
        if error { "Vault unavailable" } else { "Opening Vault…" }
    } else if !query.is_empty() {
        "No matching items"
    } else {
        "No items here yet. Choose Add item to get started."
    }
}

/// The dialog's title.
pub fn title(kind: Option<&str>, editing: bool) -> String {
    match kind {
        Some(kind) => format!("{} {}", if editing { "Edit" } else { "Add" }, category(kind).1),
        None => "Vault".into(),
    }
}

/// The dialog's description.
pub fn description(kind: Option<&str>) -> &'static str {
    match kind {
        Some("env") => "Choose a trusted API origin. When an agent makes a request, you can allow it once or always allow that agent to use this key on this origin.",
        Some("payment") => "Noop asks every time before filling a card in Noop Browser. You submit the payment. Noop does not store the security code.",
        Some("login") => "Allow an agent to sign in once or always on this site. Passwords and TOTP codes have separate permissions.",
        Some("passkey") => "Save the sign-in page for an existing system passkey. Verify in a separate Chrome window and the agent will continue there. Close the window to end access.",
        Some("contact") => "Allow an agent to read specific fields once or always. Other fields still need your approval.",
        _ => "Agents can search names, hints, sites and card endings. Always allow follows a bot across chats and harnesses. In a chat without a bot, permission stays in that chat.",
    }
}

/// The "Add item" menu label: the item name with a capital first letter.
pub fn add_label(kind: &str) -> String {
    let item = category(kind).1;
    let mut chars = item.chars();
    chars.next().map(|c| c.to_uppercase().collect::<String>() + chars.as_str()).unwrap_or_default()
}

/// The editor's fields, in form order: (form name, label, required, max length, masked).
pub fn fields(kind: &str, editing: Option<&Item>) -> Vec<(&'static str, String, bool, Option<usize>, bool)> {
    let mut out = vec![("label", if kind == "env" { "Variable name".to_string() } else { "Item name".to_string() }, true, Some(200), false)];
    if kind == "login" {
        out.push(("origin", "Website".into(), true, None, false));
        out.push(("username", "Username or email".into(), true, None, false));
    }
    match kind {
        "passkey" => out.push(("signInUrl", "HTTPS sign-in URL".into(), true, Some(2048), false)),
        "contact" => {
            out.push(("name", "Full name".into(), false, None, false));
            out.push(("email", "Email".into(), false, None, false));
            out.push(("phone", "Phone".into(), false, None, false));
            out.push(("address", "Address".into(), false, None, false));
        }
        _ => {
            let label = match kind {
                "payment" => "Card number",
                "env" => "Secret value",
                _ => "Password",
            };
            out.push(("secret", label.into(), editing.is_none(), None, true));
        }
    }
    if kind == "login" {
        let saved = editing.is_some_and(|i| i.has_totp);
        out.push(("totp", format!("TOTP setup key {}", if saved { "· Saved" } else { "(optional)" }), false, Some(4096), true));
    }
    if kind == "payment" {
        out.push(("expiry", "Expiration date".into(), true, Some(5), false));
    }
    if kind == "env" {
        out.push(("origin", "Allowed API origin (optional)".into(), false, None, false));
    }
    out.push(("hint", "Hint for agents (optional)".into(), false, Some(500), false));
    out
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
            Some(item) if item.kind == "payment" => format!("•••• {} · Leave blank to keep", item.last4),
            Some(_) => "Leave blank to keep the saved value".into(),
            None => String::new(),
        },
        "totp" if editing.is_some_and(|i| i.has_totp) => "Leave blank to keep the saved key".into(),
        "totp" => "Base32 setup key or otpauth://totp/ link".into(),
        "expiry" => "MM/YY".into(),
        "hint" => "When should agents use this item?".into(),
        _ => String::new(),
    }
}

/// A field's saved value (`defaultValue`); secrets have none.
pub fn default_value(field: &str, item: Option<&Item>) -> String {
    let Some(item) = item else { return String::new() };
    match field {
        "label" => item.label.clone(),
        "hint" => item.hint.clone(),
        "origin" => item.origin.clone().unwrap_or_default(),
        "username" => item.username.clone(),
        "signInUrl" => item.sign_in_url.clone(),
        "expiry" => item.expiry.clone(),
        "name" => item.name.clone(),
        "email" => item.email.clone(),
        "phone" => item.phone.clone(),
        "address" => item.address.clone(),
        _ => String::new(),
    }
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

/// The "Always allowed" box's heading.
pub fn grants_heading(item: &Item) -> String {
    match item.kind.as_str() {
        "contact" => "Always allowed for this contact".into(),
        "login" => format!("Always allowed to use the password on {}", item.origin.as_deref().unwrap_or_default()),
        _ => format!("Always allowed on {}", item.origin.as_deref().unwrap_or_default()),
    }
}

/// The note under the grants.
pub fn grants_note(kind: &str) -> String {
    let rest = match kind {
        "contact" => "Editing a field clears access to that field.",
        "login" => "Changing the website, username or password clears these permissions.",
        _ => "Changing the key, origin or authentication clears these permissions.",
    };
    format!("Revoking takes effect immediately. {rest}")
}

/// Whether the grants box shows.
pub fn shows_grants(item: &Item) -> bool {
    item.kind != "payment" && item.kind != "passkey" && !item.allowed_agents.is_empty()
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
        assert_eq!(subtitle(&item(json!({ "kind": "login", "origin": "https://Example.test:8443/x", "username": "dev", "hasTotp": true }))), "example.test:8443 · dev · TOTP");
        assert_eq!(subtitle(&item(json!({ "kind": "passkey", "origin": "https://example.test" }))), "example.test · System passkey");
        assert_eq!(subtitle(&item(json!({ "kind": "payment", "last4": "0000", "expiry": "01/30" }))), "•••• 0000 · Expires 01/30");
        assert_eq!(subtitle(&item(json!({ "kind": "contact", "name": "", "email": "a@example.test" }))), "a@example.test");
        assert_eq!(subtitle(&item(json!({ "kind": "env" }))), "••••••••");
        assert_eq!(subtitle(&item(json!({ "kind": "env", "origin": "https://api.example.test" }))), "api.example.test · ••••••••");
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
        assert_eq!(empty_text(false, false, ""), "Opening Vault…");
        assert_eq!(empty_text(false, true, ""), "Vault unavailable");
        assert_eq!(empty_text(true, false, "x"), "No matching items");
        assert_eq!(title(Some("payment"), false), "Add payment card");
        assert_eq!(title(Some("env"), true), "Edit env secret");
        assert_eq!(add_label("payment"), "Payment card");
    }

    // The form's fields, required flags and the submitted draft.
    #[test]
    fn form_matches_ts() {
        let names = |kind: &str, editing: Option<&Item>| fields(kind, editing).into_iter().map(|f| f.0).collect::<Vec<_>>();
        assert_eq!(names("login", None), ["label", "origin", "username", "secret", "totp", "hint"]);
        assert_eq!(names("passkey", None), ["label", "signInUrl", "hint"]);
        assert_eq!(names("contact", None), ["label", "name", "email", "phone", "address", "hint"]);
        assert_eq!(names("payment", None), ["label", "secret", "expiry", "hint"]);
        assert_eq!(names("env", None), ["label", "secret", "origin", "hint"]);
        let saved = item(json!({ "kind": "payment", "last4": "4242" }));
        assert!(!fields("payment", Some(&saved))[1].2, "the card number may stay blank when editing");
        assert_eq!(placeholder("payment", "secret", Some(&saved)), "•••• 4242 · Leave blank to keep");
        let f = fields("payment", None);
        assert_eq!(missing_required(&f, &[("label", "Card".into()), ("secret", "".into())]), Some("secret"));
        let d = draft("env", Some("e1"), &[("label", "K".into()), ("secret", "".into())], Some("x-api-key"), false);
        assert_eq!(d, json!({ "id": "e1", "kind": "env", "label": "K", "secret": "", "auth": "x-api-key", "removeTotp": false }));
        let login = item(json!({ "kind": "login", "origin": "https://example.test", "allowedAgents": [{ "id": "a", "label": "Codex" }] }));
        assert!(shows_grants(&login));
        assert_eq!(grants_heading(&login), "Always allowed to use the password on https://example.test");
        assert_eq!(grants_note("contact"), "Revoking takes effect immediately. Editing a field clears access to that field.");
    }
}
