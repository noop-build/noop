//! Settings' "Unified Skills" (`UnifiedHarnessSkillsPanel`), "Updates" (`updateTitle`) and "Mobile"
//! (`MobileCompanionPanel`): what Electron main answers through the desktop bridge and the TS
//! display rules.

use serde::Deserialize;
use serde_json::Value;

// --- Unified Skills ---

#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct Skill {
    pub slug: String,
    pub name: String,
    pub description: String,
    pub is_symlink: bool,
    pub owners: Vec<String>,
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct SkillsStatus {
    pub skills_dir: String,
    pub total_loaded: u64,
    pub cleaned_stale_links: u64,
    pub items: Vec<Skill>,
}

/// `DesktopHarnessUnifierSnapshot` (the fields the panel reads; `HARNESS_UNIFIER_DEFAULT` when unset).
#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct UnifierSnapshot {
    pub syncing: bool,
    pub error: Option<String>,
    pub skills: SkillsStatus,
}

/// The section title: `Unified Skills (N skills)`.
pub fn skills_title(snapshot: &UnifierSnapshot) -> String {
    format!("Unified Skills ({} skills)", snapshot.skills.total_loaded)
}

/// `filteredSkills`: name, slug, description or an owner contains the trimmed, lower-cased query.
pub fn filter_skills<'a>(snapshot: &'a UnifierSnapshot, query: &str) -> Vec<&'a Skill> {
    let q = query.trim().to_lowercase();
    snapshot
        .skills
        .items
        .iter()
        .filter(|s| {
            q.is_empty()
                || s.name.to_lowercase().contains(&q)
                || s.slug.to_lowercase().contains(&q)
                || s.description.to_lowercase().contains(&q)
                || s.owners.iter().any(|o| o.to_lowercase().contains(&q))
        })
        .collect()
}

/// The empty list's line.
pub fn skills_empty_text(snapshot: &UnifierSnapshot) -> &'static str {
    if snapshot.skills.total_loaded == 0 { "No global Agent Skills found to symlink yet." } else { "No skills match your filter." }
}

// --- Updates ---

/// `DesktopUpdateStatus` (`UPDATE_DISABLED` by default).
#[derive(Clone, Debug, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct UpdateStatus {
    pub phase: String,
    pub version: Option<String>,
    pub percent: Option<f64>,
    pub message: Option<String>,
}

impl Default for UpdateStatus {
    fn default() -> Self {
        Self { phase: "disabled".into(), version: None, percent: None, message: None }
    }
}

/// `updateTitle`.
pub fn update_title(update: &UpdateStatus) -> String {
    let version = update.version.as_deref().unwrap_or("null");
    match update.phase.as_str() {
        "available" => format!("Version {version} available"),
        "downloading" => format!("Downloading {}%", js_round(update.percent.unwrap_or(0.))),
        "ready" => format!("Version {version} ready"),
        "installing" => "Installing update".into(),
        "error" => update.message.clone().unwrap_or_else(|| "Update paused".into()),
        "checking" => "Checking for updates".into(),
        _ => "No updates available".into(),
    }
}

/// `Math.round`: halves round up.
fn js_round(value: f64) -> i64 {
    (value + 0.5).floor() as i64
}

/// The Help menu's "Check for Updates" is off while checking or downloading.
pub fn check_disabled(update: &UpdateStatus) -> bool {
    matches!(update.phase.as_str(), "checking" | "downloading")
}

// --- Mobile ---

#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
#[serde(default)]
pub struct Listening {
    pub host: String,
    pub port: u64,
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct PairingOffer {
    pub qr_data_url: String,
    pub endpoint: String,
    pub deep_link: String,
    /// Epoch ms.
    pub expires_at: i64,
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct Device {
    pub device_id: String,
    pub name: String,
    /// Epoch ms or an ISO string, as `new Date(lastSeenAt)` takes either.
    pub last_seen_at: Option<Value>,
}

/// `MobileCompanionStatus`.
#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct MobileStatus {
    pub listening: Option<Listening>,
    pub pending_offer: Option<PairingOffer>,
    pub devices: Vec<Device>,
}

/// The Listener row's value.
pub fn listener_text(status: Option<&MobileStatus>) -> String {
    match status.and_then(|s| s.listening.as_ref()) {
        Some(l) => format!("{}:{}", l.host, l.port),
        None => "not listening".into(),
    }
}

/// "Expires in M:SS".
pub fn expires_text(remaining_ms: i64) -> String {
    let remaining = remaining_ms.max(0);
    format!("Expires in {}:{:02}", remaining / 60000, (remaining % 60000) / 1000)
}

/// The device row's second line (`toLocaleString()` in the local time zone).
pub fn last_seen_text(device: &Device) -> String {
    let ms = match &device.last_seen_at {
        Some(Value::Number(n)) => n.as_f64().map(|v| v as i64),
        Some(Value::String(s)) if !s.is_empty() => noop_client::host::parse_iso_ms(s),
        _ => None,
    };
    match ms {
        Some(ms) => format!("Last seen {}", crate::local_time::naive_local_text(ms).replace('T', " ")),
        None => "Never connected".into(),
    }
}

/// The PNG bytes of a `data:image/png;base64,` URL.
pub fn png_from_data_url(url: &str) -> Option<Vec<u8>> {
    let data = url.strip_prefix("data:image/png;base64,")?;
    base64_decode(data)
}

fn base64_decode(text: &str) -> Option<Vec<u8>> {
    let value = |c: u8| -> Option<u32> {
        Some(match c {
            b'A'..=b'Z' => c - b'A',
            b'a'..=b'z' => c - b'a' + 26,
            b'0'..=b'9' => c - b'0' + 52,
            b'+' => 62,
            b'/' => 63,
            _ => return None,
        } as u32)
    };
    let bytes: Vec<u8> = text.bytes().filter(|c| !c.is_ascii_whitespace() && *c != b'=').collect();
    let mut out = Vec::with_capacity(bytes.len() * 3 / 4);
    for chunk in bytes.chunks(4) {
        let mut acc = 0u32;
        for (i, c) in chunk.iter().enumerate() {
            acc |= value(*c)? << (18 - 6 * i);
        }
        let n = chunk.len();
        if n < 2 {
            return None;
        }
        out.push((acc >> 16) as u8);
        if n > 2 {
            out.push((acc >> 8) as u8);
        }
        if n > 3 {
            out.push(acc as u8);
        }
    }
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    // DesktopSettings.tsx `UnifiedHarnessSkillsPanel`: the title count, the filter and the empty lines.
    #[test]
    fn skills_panel_matches_ts() {
        let s: UnifierSnapshot = serde_json::from_value(json!({ "syncing": false, "skills": { "skillsDir": "~/.noop/skills", "totalLoaded": 2, "items": [
            { "slug": "pdf-tools", "name": "PDF tools", "description": "Read PDFs", "isSymlink": true, "owners": ["claude"] },
            { "slug": "lint", "name": "Lint", "description": "", "isSymlink": false, "owners": ["codex", "pi"] } ] } }))
        .unwrap();
        assert_eq!(skills_title(&s), "Unified Skills (2 skills)");
        assert_eq!(filter_skills(&s, " PDF ").len(), 1);
        assert_eq!(filter_skills(&s, "pi").iter().map(|k| k.slug.as_str()).collect::<Vec<_>>(), ["lint"]);
        assert_eq!(filter_skills(&s, "").len(), 2);
        assert_eq!(skills_empty_text(&s), "No skills match your filter.");
        assert_eq!(skills_empty_text(&UnifierSnapshot::default()), "No global Agent Skills found to symlink yet.");
        assert_eq!(skills_title(&UnifierSnapshot::default()), "Unified Skills (0 skills)");
    }

    // `updateTitle` and the Help menu's disabled rule.
    #[test]
    fn update_titles_match_ts() {
        let u = |phase: &str, version: Option<&str>, percent: Option<f64>, message: Option<&str>| UpdateStatus {
            phase: phase.into(),
            version: version.map(str::to_string),
            percent,
            message: message.map(str::to_string),
        };
        assert_eq!(update_title(&u("available", Some("1.2.3"), None, None)), "Version 1.2.3 available");
        assert_eq!(update_title(&u("downloading", None, Some(41.5), None)), "Downloading 42%");
        assert_eq!(update_title(&u("downloading", None, None, None)), "Downloading 0%");
        assert_eq!(update_title(&u("ready", Some("1.2.3"), None, None)), "Version 1.2.3 ready");
        assert_eq!(update_title(&u("installing", None, None, None)), "Installing update");
        assert_eq!(update_title(&u("error", None, None, None)), "Update paused");
        assert_eq!(update_title(&u("error", None, None, Some("Offline"))), "Offline");
        assert_eq!(update_title(&u("checking", None, None, None)), "Checking for updates");
        assert_eq!(update_title(&UpdateStatus::default()), "No updates available");
        assert!(check_disabled(&u("downloading", None, None, None)));
        assert!(!check_disabled(&u("idle", None, None, None)));
    }

    // `MobileCompanionPanel`: listener, countdown and the QR image.
    #[test]
    fn mobile_panel_matches_ts() {
        assert_eq!(listener_text(None), "not listening");
        let s: MobileStatus = serde_json::from_value(json!({ "listening": { "host": "192.0.2.10", "port": 4317 }, "pendingOffer": null, "devices": [{ "deviceId": "d", "name": "Phone", "lastSeenAt": null }] })).unwrap();
        assert_eq!(listener_text(Some(&s)), "192.0.2.10:4317");
        assert_eq!(expires_text(125_000), "Expires in 2:05");
        assert_eq!(expires_text(-5), "Expires in 0:00");
        assert_eq!(last_seen_text(&s.devices[0]), "Never connected");
        assert_eq!(base64_decode("aGk="), Some(b"hi".to_vec()));
        assert_eq!(png_from_data_url("data:image/png;base64,iVBORw=="), Some(vec![0x89, b'P', b'N', b'G']));
        assert_eq!(png_from_data_url("data:text/plain,x"), None);
    }
}
