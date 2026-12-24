//! The Bots page and bot editor's pure model, ported from noop-ui `bots-ui-model.ts`
//! (form state, validation, create input, edit patch, origin label, charter summary),
//! `bot-avatar.ts` (palettes) and Desktop `core/bots/default-bot-name.ts`, plus the harness
//! display names of `catalog.ts`.

use noop_client::protocol::{Bot, BotTemplate};
use regex::Regex;
use serde_json::{Map, Value, json};

pub const BOT_FORM_NAME_MAX: usize = 60;
pub const BOT_FORM_CHARTER_MAX: usize = 4_000;
pub const BOT_FORM_INTRO_MAX: usize = 140;
pub const BOT_FORM_CAPABILITY_MAX: usize = 40;
pub const BOT_FORM_CAPABILITIES_MAX: usize = 20;

pub const CHARTER_PLACEHOLDER: &str = "Who this bot is and how it works. For example: \"Reviews pull requests for bugs and security issues. Ranks each finding P0–P3, cites file and line, and stays terse.\"";

/// `BOT_AVATAR_PALETTES`: id, [light, dark]. The dark stop is the bot's accent color.
pub const BOT_AVATAR_PALETTES: [(&str, [&str; 2]); 8] = [
    ("coral", ["#FF8A73", "#F04E37"]),
    ("honey", ["#FFD36B", "#E8A40C"]),
    ("lime", ["#B8E05A", "#6BAA18"]),
    ("mint", ["#5EE0B5", "#139C78"]),
    ("sky", ["#6CCBFF", "#1786D9"]),
    ("violet", ["#C29BFF", "#7A3FE6"]),
    ("orchid", ["#F49BE3", "#C23FA8"]),
    ("graphite", ["#8A93A3", "#3B4150"]),
];

/// The mark's color on a custom avatar whose dark stop is too light for white.
pub const DARK_MARK: u32 = 0x1b1f27;

/// A stored custom avatar color: exactly `#rrggbb`, lowercase.
pub fn is_custom_avatar(value: &str) -> bool {
    value.len() == 7 && value.starts_with('#') && value[1..].bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

/// Typed or pasted hex (with or without `#`, any case) as a stored custom color, when it is a
/// full 6-digit value.
pub fn normalize_hex_color(text: &str) -> Option<String> {
    let digits = text.trim();
    let digits = digits.strip_prefix('#').unwrap_or(digits);
    (digits.len() == 6 && digits.bytes().all(|b| b.is_ascii_hexdigit())).then(|| format!("#{}", digits.to_ascii_lowercase()))
}

/// `#rrggbb` (or `rrggbb`, any case) as 0xRRGGBB.
pub fn parse_rgb(color: &str) -> Option<u32> {
    normalize_hex_color(color).and_then(|c| u32::from_str_radix(&c[1..], 16).ok())
}

/// 0xRRGGBB as a stored custom color.
pub fn rgb_hex(rgb: u32) -> String {
    format!("#{:06x}", rgb & 0xffffff)
}

fn channels(rgb: u32) -> [u8; 3] {
    [(rgb >> 16) as u8, (rgb >> 8) as u8, rgb as u8]
}

/// A custom color's [light, dark] stops: dark is the color, light mixes each channel 40% toward
/// white.
pub fn custom_stops(rgb: u32) -> [u32; 2] {
    let [r, g, b] = channels(rgb).map(|c| (c as f64 + (255. - c as f64) * 0.4).round() as u32);
    [(r << 16) | (g << 8) | b, rgb & 0xffffff]
}

/// WCAG relative luminance.
fn luminance(rgb: u32) -> f64 {
    let [r, g, b] = channels(rgb).map(|c| {
        let c = c as f64 / 255.;
        if c <= 0.03928 { c / 12.92 } else { ((c + 0.055) / 1.055).powf(2.4) }
    });
    0.2126 * r + 0.7152 * g + 0.0722 * b
}

/// WCAG contrast ratio of two colors.
pub fn contrast_ratio(a: u32, b: u32) -> f64 {
    let (la, lb) = (luminance(a), luminance(b));
    (la.max(lb) + 0.05) / (la.min(lb) + 0.05)
}

/// The avatar's [light, dark] stops: a palette's, a custom color's, else coral's.
pub fn palette_stops(avatar: &str) -> [String; 2] {
    if is_custom_avatar(avatar) {
        return custom_stops(parse_rgb(avatar).unwrap_or(0)).map(rgb_hex);
    }
    let stops = BOT_AVATAR_PALETTES.iter().find(|(id, _)| *id == avatar).map_or(BOT_AVATAR_PALETTES[0].1, |(_, s)| *s);
    stops.map(str::to_string)
}

/// The avatar mark's color: white, or `DARK_MARK` on a custom color whose dark stop gives white
/// less than 3:1 contrast. Palettes always keep white.
pub fn avatar_mark_color(avatar: &str) -> u32 {
    match parse_rgb(avatar).filter(|_| is_custom_avatar(avatar)) {
        Some(rgb) if contrast_ratio(0xffffff, rgb) < 3. => DARK_MARK,
        _ => 0xffffff,
    }
}

fn is_palette(value: &str) -> bool {
    BOT_AVATAR_PALETTES.iter().any(|(id, _)| *id == value)
}

/// `paletteForBotId`: FNV-1a over UTF-16 units, stable for an id; `noop` is always coral.
pub fn palette_for_bot_id(bot_id: &str) -> &'static str {
    if bot_id == "noop" {
        return "coral";
    }
    let mut h: u32 = 0x811c9dc5;
    for unit in bot_id.encode_utf16() {
        h ^= unit as u32;
        h = h.wrapping_mul(0x01000193);
    }
    BOT_AVATAR_PALETTES[h as usize % BOT_AVATAR_PALETTES.len()].0
}

/// `resolveBotAvatar`: the stored palette or custom color, or the derived palette when absent
/// or unknown.
pub fn resolve_bot_palette(bot: &Bot) -> String {
    match bot.avatar.as_deref() {
        Some(p) if is_palette(p) || is_custom_avatar(p) => p.to_string(),
        _ => palette_for_bot_id(&bot.bot_id).to_string(),
    }
}

/// `botAccentColor`: the avatar's dark stop.
pub fn bot_accent_color(bot: &Bot) -> String {
    let [_, dark] = palette_stops(&resolve_bot_palette(bot));
    dark
}

/// `randomBotPalette`: a palette not in use when one is free. `random` is in [0, 1).
pub fn random_bot_palette(in_use: &[String], random: f64) -> &'static str {
    let free: Vec<&'static str> = BOT_AVATAR_PALETTES.iter().map(|(id, _)| *id).filter(|id| !in_use.iter().any(|u| u == id)).collect();
    let pool: Vec<&'static str> = if free.is_empty() { BOT_AVATAR_PALETTES.iter().map(|(id, _)| *id).collect() } else { free };
    pool[((random * pool.len() as f64).floor() as usize) % pool.len()]
}

/// `BotFormState`.
#[derive(Clone, Debug, PartialEq)]
pub struct BotForm {
    pub template_id: Option<String>,
    pub name: String,
    /// The avatar: a palette id or a custom `#rrggbb` color.
    pub palette: String,
    pub intro: String,
    pub charter: String,
    pub harness: String,
    pub model_ref: String,
    pub account_ref: String,
    pub capabilities: Vec<String>,
    pub recruitable: bool,
}

/// `BotFormErrors`.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct BotFormErrors {
    pub name: Option<String>,
    pub intro: Option<String>,
    pub charter: Option<String>,
    pub harness: Option<String>,
    pub capabilities: Option<String>,
}

impl BotFormErrors {
    /// `hasBotFormErrors`.
    pub fn any(&self) -> bool {
        self.name.is_some() || self.intro.is_some() || self.charter.is_some() || self.harness.is_some() || self.capabilities.is_some()
    }
}

/// `emptyBotForm`.
pub fn empty_bot_form(harness: &str, palette: Option<&str>) -> BotForm {
    BotForm {
        template_id: None,
        name: String::new(),
        palette: palette.unwrap_or_else(|| palette_for_bot_id("")).to_string(),
        intro: String::new(),
        charter: String::new(),
        harness: harness.to_string(),
        model_ref: String::new(),
        account_ref: String::new(),
        capabilities: Vec::new(),
        recruitable: true,
    }
}

/// `applyBotTemplate`: keeps the harness (and account) the user already picked.
pub fn apply_bot_template(form: &BotForm, template: &BotTemplate) -> BotForm {
    BotForm {
        template_id: Some(template.template_id.clone()),
        name: template.name.clone(),
        palette: palette_for_bot_id(&template.template_id).to_string(),
        intro: template.intro.clone(),
        charter: template.charter.clone(),
        capabilities: template.capabilities.clone(),
        ..form.clone()
    }
}

/// `botFormFromRecord`.
pub fn bot_form_from_record(bot: &Bot) -> BotForm {
    BotForm {
        template_id: None,
        name: bot.name.clone(),
        palette: resolve_bot_palette(bot),
        intro: bot.intro.clone().unwrap_or_default(),
        charter: bot.charter.clone(),
        harness: bot.harness.clone().unwrap_or_default(),
        model_ref: bot.model_ref.clone().unwrap_or_default(),
        account_ref: bot.account_ref.clone().unwrap_or_default(),
        capabilities: bot.capabilities.clone(),
        recruitable: bot.recruitable,
    }
}

fn js_len(s: &str) -> usize {
    s.encode_utf16().count()
}

/// `validateBotForm`.
pub fn validate_bot_form(form: &BotForm, available: &[String], current_harness: Option<&str>, name_optional: bool) -> BotFormErrors {
    let mut errors = BotFormErrors::default();
    let name = form.name.trim();
    if name.is_empty() {
        if !name_optional {
            errors.name = Some("Give the bot a name.".into());
        }
    } else if js_len(name) > BOT_FORM_NAME_MAX {
        errors.name = Some(format!("Keep the name under {BOT_FORM_NAME_MAX} characters."));
    }
    if js_len(&normalize_intro(&form.intro)) > BOT_FORM_INTRO_MAX {
        errors.intro = Some(format!("Keep the intro under {BOT_FORM_INTRO_MAX} characters."));
    }
    if js_len(form.charter.trim()) > BOT_FORM_CHARTER_MAX {
        errors.charter = Some("Keep the charter under 4,000 characters.".into());
    }
    if form.harness.is_empty() {
        errors.harness = Some("Pick the agent this bot runs on.".into());
    } else if !available.iter().any(|a| *a == form.harness) && Some(form.harness.as_str()) != current_harness {
        errors.harness = Some("That agent is not available on this computer.".into());
    }
    if form.capabilities.len() > BOT_FORM_CAPABILITIES_MAX {
        errors.capabilities = Some(format!("At most {BOT_FORM_CAPABILITIES_MAX} capabilities."));
    }
    errors
}

/// `addCapabilities`: comma-separated, trimmed, slugged, de-duplicated.
pub fn add_capabilities(current: &[String], raw: &str) -> Vec<String> {
    let space = Regex::new(r"\s+").unwrap();
    let mut next = current.to_vec();
    for part in raw.split(',') {
        let cap: String = space.replace_all(part.trim(), "-").to_lowercase();
        let cap: String = {
            // `.slice(0, 40)` counts UTF-16 units.
            let mut out = String::new();
            let mut n = 0;
            for c in cap.chars() {
                n += c.len_utf16();
                if n > BOT_FORM_CAPABILITY_MAX {
                    break;
                }
                out.push(c);
            }
            out
        };
        if !cap.is_empty() && !next.contains(&cap) {
            next.push(cap);
        }
    }
    next
}

/// `normalizeIntro`: whitespace collapsed, trimmed.
pub fn normalize_intro(intro: &str) -> String {
    Regex::new(r"\s+").unwrap().replace_all(intro, " ").trim().to_string()
}

/// `botFormToCreateInput` (without `createdBy`), as JSON in the protocol's field names.
pub fn bot_form_to_create_input(form: &BotForm) -> Map<String, Value> {
    let intro = normalize_intro(&form.intro);
    let mut input = Map::new();
    input.insert("name".into(), json!(form.name.trim()));
    if !intro.is_empty() {
        input.insert("intro".into(), json!(intro));
    }
    input.insert("charter".into(), json!(form.charter.trim()));
    input.insert("harness".into(), json!(form.harness));
    let model = form.model_ref.trim();
    input.insert("modelRef".into(), if model.is_empty() { Value::Null } else { json!(model) });
    input.insert("accountRef".into(), if form.account_ref.is_empty() { Value::Null } else { json!(form.account_ref) });
    input.insert("capabilities".into(), json!(form.capabilities));
    input.insert("recruitable".into(), json!(form.recruitable));
    input.insert("avatar".into(), json!(form.palette));
    let [_, dark] = palette_stops(&form.palette);
    input.insert("color".into(), json!(dark.to_lowercase()));
    input
}

/// `botFormToPatch`: only the changed fields; an empty patch means nothing to save.
pub fn bot_form_to_patch(form: &BotForm, bot: &Bot) -> Map<String, Value> {
    let next = bot_form_to_create_input(form);
    let mut patch = Map::new();
    let s = |k: &str| next.get(k).and_then(Value::as_str).map(str::to_string);
    if s("name").unwrap_or_default() != bot.name {
        patch.insert("name".into(), next["name"].clone());
    }
    if s("intro").unwrap_or_default() != bot.intro.clone().unwrap_or_default() {
        patch.insert("intro".into(), json!(s("intro").unwrap_or_default()));
    }
    if s("charter").unwrap_or_default() != bot.charter {
        patch.insert("charter".into(), next["charter"].clone());
    }
    if s("harness") != bot.harness {
        patch.insert("harness".into(), next["harness"].clone());
    }
    if s("modelRef") != bot.model_ref {
        patch.insert("modelRef".into(), next["modelRef"].clone());
    }
    if s("accountRef") != bot.account_ref {
        patch.insert("accountRef".into(), next["accountRef"].clone());
    }
    if form.capabilities.join("\n") != bot.capabilities.join("\n") {
        patch.insert("capabilities".into(), next["capabilities"].clone());
    }
    if form.recruitable != bot.recruitable {
        patch.insert("recruitable".into(), json!(form.recruitable));
    }
    if form.palette != resolve_bot_palette(bot) {
        patch.insert("avatar".into(), next["avatar"].clone());
        patch.insert("color".into(), next["color"].clone());
    }
    patch
}

/// `botOriginLabel`.
pub fn bot_origin_label(bot: &Bot, bots: &[Bot]) -> String {
    match bot.created_by.as_str() {
        "system" => "Default bot".into(),
        "user" => "Created by you".into(),
        other => {
            let id = other.strip_prefix("bot:").unwrap_or(other);
            format!("Recruited by {}", bots.iter().find(|b| b.bot_id == id).map_or(id, |b| b.name.as_str()))
        }
    }
}

/// `charterSummary`: the first sentence (or line), cut to `max` UTF-16 units with "…".
pub fn charter_summary(charter: &str, max: usize) -> String {
    let text = charter.trim().split('\n').next().unwrap_or("").trim();
    if text.is_empty() {
        return String::new();
    }
    let sentence = Regex::new(r"^(.+?[.!?])(\s|$)").unwrap().captures(text).map_or(text.to_string(), |c| c[1].to_string());
    if js_len(&sentence) <= max {
        return sentence;
    }
    let mut out = String::new();
    let mut n = 0;
    for c in sentence.chars() {
        n += c.len_utf16();
        if n > max - 1 {
            break;
        }
        out.push(c);
    }
    format!("{}…", out.trim_end())
}

/// `normalizeAiMemoryProjectName`.
fn normalize_project_name(name: &str) -> String {
    let lower = name.to_lowercase();
    let replaced: String = lower.chars().map(|c| if c.is_ascii_lowercase() || c.is_ascii_digit() || ".-_".contains(c) { c } else { '-' }).collect();
    let collapsed = Regex::new(r"-+").unwrap().replace_all(&replaced, "-").to_string();
    let trimmed = collapsed.trim_start_matches(|c: char| !(c.is_ascii_lowercase() || c.is_ascii_digit()));
    trimmed.chars().take(512).collect()
}

/// `defaultBotName`: `New bot`, else the first free `New bot N`, compared as ai-memory projects.
pub fn default_bot_name(bots: &[Bot]) -> String {
    let taken: std::collections::HashSet<String> = bots
        .iter()
        .map(|b| {
            let n = normalize_project_name(&b.name);
            if n.is_empty() { b.bot_id.clone() } else { n }
        })
        .collect();
    (1..)
        .map(|n| if n == 1 { "New bot".to_string() } else { format!("New bot {n}") })
        .find(|name| !taken.contains(&normalize_project_name(name)))
        .unwrap()
}

/// `catalog.ts` harness display names.
pub fn harness_name(id: &str) -> String {
    let name = match id {
        "codex" => "Codex",
        "claude" => "Claude Code",
        "opencode" => "OpenCode",
        "pi" => "Pi",
        "omp" => "Oh My Pi",
        "gemini" => "Gemini CLI",
        "antigravity" => "Antigravity",
        "cursor" => "Cursor Agent",
        "grok" => "Grok CLI",
        "aider" => "Aider",
        "goose" => "Goose",
        "amp" => "Amp",
        "droid" => "Factory Droid",
        "kimi" => "Kimi Code",
        "qwen-code" => "Qwen Code",
        "copilot" => "GitHub Copilot CLI",
        "mistral-vibe" => "Mistral Vibe",
        "kilo" => "Kilo Code",
        "kiro" => "Kiro CLI",
        "crush" => "Crush",
        "aug" => "Augment",
        "cline" => "Cline",
        "continue" => "Continue",
        "hermes" => "Hermes Agent",
        "devin" => "Devin CLI",
        "trae" => "TRAE CLI",
        "openclaude" => "OpenClaude",
        "codebuddy" => "CodeBuddy",
        "autohand" => "Autohand",
        "mimo-code" => "MiMo Code",
        "prime-agent" => "Prime Agent",
        "qoder" => "Qoder",
        "qoder-cn" => "Qoder CN",
        "codebuff" => "Codebuff",
        "freebuff" => "Freebuff",
        "command-code" => "Command Code",
        "rovo" => "Rovo Dev",
        "ante" => "Ante",
        "muse" => "Muse",
        "zcode" => "ZCode",
        "dsh" => "DeepSeek Harness",
        "jcode" => "Jcode",
        other => other,
    };
    name.to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn coder_template() -> BotTemplate {
        BotTemplate {
            template_id: "coder".into(),
            name: "Coder".into(),
            charter: "Writes and fixes code.".into(),
            intro: String::new(),
            capabilities: vec!["coding".into(), "testing".into()],
            suggested_harness: "claude".into(),
        }
    }

    fn bot() -> Bot {
        Bot {
            bot_id: "coder".into(),
            name: "Coder".into(),
            charter: "Writes and fixes code.".into(),
            harness: Some("claude".into()),
            capabilities: vec!["coding".into()],
            recruitable: true,
            created_by: "user".into(),
            color: Some("#3b82f6".into()),
            created_at: "2026-11-01T00:00:00.000Z".into(),
            ..Default::default()
        }
    }

    fn strs(v: &[&str]) -> Vec<String> {
        v.iter().map(|s| s.to_string()).collect()
    }

    // bots-ui-model.test.ts: "a template fills the form and keeps the harness the user picked"
    #[test]
    fn template_fills_the_form_and_keeps_the_harness() {
        let applied = apply_bot_template(&BotForm { account_ref: "acct-1".into(), ..empty_bot_form("codex", None) }, &coder_template());
        assert_eq!(applied.template_id.as_deref(), Some("coder"));
        assert_eq!(applied.name, "Coder");
        assert_eq!(applied.palette, palette_for_bot_id("coder"));
        assert_eq!(applied.harness, "codex");
        assert_eq!(applied.account_ref, "acct-1");
        assert_eq!(applied.capabilities, strs(&["coding", "testing"]));
        assert_eq!(apply_bot_template(&empty_bot_form("", None), &coder_template()).harness, "");
    }

    // "form validation explains missing name, unavailable harness, and long charter"
    #[test]
    fn validation_explains_name_harness_and_charter() {
        let form = BotForm { name: "   ".into(), ..empty_bot_form("", None) };
        let claude = strs(&["claude"]);
        let errors = validate_bot_form(&form, &claude, None, false);
        assert!(errors.name.is_some() && errors.harness.is_some() && errors.any());
        assert!(validate_bot_form(&form, &claude, None, true).name.is_none());
        let grok = BotForm { name: "A".into(), harness: "grok".into(), ..form.clone() };
        assert!(validate_bot_form(&grok, &claude, None, false).harness.unwrap().contains("not available"));
        assert!(validate_bot_form(&grok, &claude, Some("grok"), false).harness.is_none());
        let long = BotForm { name: "A".into(), harness: "claude".into(), charter: "x".repeat(4001), ..form.clone() };
        assert!(validate_bot_form(&long, &claude, None, false).charter.is_some());
        let ok = BotForm { name: "Ok".into(), harness: "claude".into(), ..form };
        assert!(!validate_bot_form(&ok, &claude, None, false).any());
    }

    // "capabilities are split on commas, slugged, and de-duplicated"
    #[test]
    fn capabilities_are_split_slugged_and_deduplicated() {
        assert_eq!(add_capabilities(&strs(&["coding"]), "Code Review, coding, , testing"), strs(&["coding", "code-review", "testing"]));
    }

    // "create input trims fields and an edit patch carries only changed fields"
    #[test]
    fn create_input_trims_and_patch_carries_changes() {
        let input = bot_form_to_create_input(&BotForm {
            name: "  Writer ".into(),
            charter: " Writes. ".into(),
            model_ref: " ".into(),
            ..empty_bot_form("claude", None)
        });
        assert_eq!(input["name"], "Writer");
        assert_eq!(input["charter"], "Writes.");
        assert_eq!(input["modelRef"], Value::Null);
        assert_eq!(input["harness"], "claude");
        let record = bot();
        assert!(bot_form_to_patch(&bot_form_from_record(&record), &record).is_empty());
        let edited = BotForm { name: "Builder".into(), recruitable: false, model_ref: "sonnet".into(), ..bot_form_from_record(&record) };
        assert_eq!(Value::Object(bot_form_to_patch(&edited, &record)), json!({ "name": "Builder", "modelRef": "sonnet", "recruitable": false }));
    }

    // "the account is stored as its accountRef, and the default account as null"
    #[test]
    fn account_ref_round_trips() {
        assert_eq!(bot_form_to_create_input(&empty_bot_form("codex", None))["accountRef"], Value::Null);
        let record = bot();
        let on_account = BotForm { account_ref: "codex-free-2".into(), ..bot_form_from_record(&record) };
        assert_eq!(Value::Object(bot_form_to_patch(&on_account, &record)), json!({ "accountRef": "codex-free-2" }));
        let saved = Bot { account_ref: Some("codex-free-2".into()), ..bot() };
        assert_eq!(bot_form_from_record(&saved).account_ref, "codex-free-2");
        let cleared = BotForm { account_ref: String::new(), ..bot_form_from_record(&saved) };
        assert_eq!(Value::Object(bot_form_to_patch(&cleared, &saved)), json!({ "accountRef": null }));
    }

    // "origin labels name a system bot, the user, and the recruiting bot"
    #[test]
    fn origin_labels() {
        let bots = vec![Bot { bot_id: "lead".into(), name: "Lead".into(), ..bot() }];
        assert_eq!(bot_origin_label(&Bot { bot_id: "noop".into(), created_by: "system".into(), ..bot() }, &bots), "Default bot");
        assert_eq!(bot_origin_label(&bot(), &bots), "Created by you");
        assert_eq!(bot_origin_label(&Bot { created_by: "bot:lead".into(), ..bot() }, &bots), "Recruited by Lead");
        assert_eq!(bot_origin_label(&Bot { created_by: "bot:gone".into(), ..bot() }, &bots), "Recruited by gone");
    }

    // "charter summary is the first sentence, truncated"
    #[test]
    fn charter_summary_is_the_first_sentence() {
        assert_eq!(charter_summary("Writes code. Then tests it.", 140), "Writes code.");
        assert_eq!(charter_summary("", 140), "");
        assert_eq!(charter_summary(&"x".repeat(200), 20).chars().count(), 20);
    }

    // bot-avatar.test.ts: deterministic palettes, `noop` is coral, unknown stored avatars fall back.
    #[test]
    fn palettes_are_deterministic() {
        assert_eq!(palette_for_bot_id("noop"), "coral");
        assert_eq!(palette_for_bot_id("coder"), palette_for_bot_id("coder"));
        // The TS `paletteForBotId` hash, modulo the 8 palettes.
        for (id, palette) in [("coder", "lime"), ("reviewer", "lime"), ("writer", "lime"), ("", "violet"), ("ui-polish", "graphite")] {
            assert_eq!(palette_for_bot_id(id), palette, "{id}");
        }
        let sky = Bot { avatar: Some("sky".into()), ..bot() };
        assert_eq!(resolve_bot_palette(&sky), "sky");
        // Unknown and removed palette names fall back to the derived palette.
        for stored in ["neon", "teal", "tangerine", "indigo", "rose", "#0E8C95", "#0e8c9"] {
            let b = Bot { avatar: Some(stored.into()), ..bot() };
            assert_eq!(resolve_bot_palette(&b), palette_for_bot_id("coder"), "{stored}");
        }
        let b = Bot { avatar: Some("mint".into()), ..bot() };
        assert_eq!(bot_accent_color(&b), "#139C78");
        let custom = Bot { avatar: Some("#0e8c95".into()), ..bot() };
        assert_eq!(resolve_bot_palette(&custom), "#0e8c95");
        assert_eq!(bot_accent_color(&custom), "#0e8c95");
        assert_eq!(random_bot_palette(&strs(&["coral"]), 0.0), "honey");
        assert_eq!(random_bot_palette(&strs(&["#0e8c95"]), 0.0), "coral");
    }

    #[test]
    fn custom_avatar_stops_and_mark() {
        assert_eq!(palette_stops("#0e8c95"), ["#6ebabf".to_string(), "#0e8c95".to_string()]);
        assert_eq!(palette_stops("#000000"), ["#666666".to_string(), "#000000".to_string()]);
        assert_eq!(palette_stops("#ffffff"), ["#ffffff".to_string(), "#ffffff".to_string()]);
        assert_eq!(palette_stops("sky"), ["#6CCBFF".to_string(), "#1786D9".to_string()]);
        assert_eq!(palette_stops("teal"), palette_stops("coral"));
        // White on the dark stop: kept at 3:1 or more, else the dark mark.
        assert_eq!(avatar_mark_color("#0e8c95"), 0xffffff);
        assert_eq!(avatar_mark_color("#1b1f27"), 0xffffff);
        assert_eq!(avatar_mark_color("#f5e663"), DARK_MARK);
        assert_eq!(avatar_mark_color("#ffffff"), DARK_MARK);
        // 3:1 boundary: #959595 is just under, #949494 just over.
        assert!(contrast_ratio(0xffffff, 0x959595) < 3. && contrast_ratio(0xffffff, 0x949494) >= 3.);
        assert_eq!(avatar_mark_color("#959595"), DARK_MARK);
        assert_eq!(avatar_mark_color("#949494"), 0xffffff);
        // Presets keep white even when light.
        assert_eq!(avatar_mark_color("honey"), 0xffffff);
    }

    #[test]
    fn hex_input_normalizes() {
        assert_eq!(normalize_hex_color("#0E8C95").as_deref(), Some("#0e8c95"));
        assert_eq!(normalize_hex_color(" 0e8c95 ").as_deref(), Some("#0e8c95"));
        assert_eq!(normalize_hex_color("#0e8c9"), None);
        assert_eq!(normalize_hex_color("#0e8c95a"), None);
        assert_eq!(normalize_hex_color("#gg8c95"), None);
        assert!(is_custom_avatar("#0e8c95") && !is_custom_avatar("#0E8C95") && !is_custom_avatar("0e8c95"));
    }

    #[test]
    fn custom_avatar_create_and_patch() {
        let form = BotForm { palette: "#0e8c95".into(), ..empty_bot_form("codex", None) };
        let input = bot_form_to_create_input(&form);
        assert_eq!((input["avatar"].clone(), input["color"].clone()), (json!("#0e8c95"), json!("#0e8c95")));
        let record = Bot { avatar: Some("mint".into()), ..bot() };
        let custom = BotForm { palette: "#f5e663".into(), ..bot_form_from_record(&record) };
        assert_eq!(Value::Object(bot_form_to_patch(&custom, &record)), json!({ "avatar": "#f5e663", "color": "#f5e663" }));
        let saved = Bot { avatar: Some("#f5e663".into()), ..bot() };
        assert_eq!(bot_form_from_record(&saved).palette, "#f5e663");
        assert!(bot_form_to_patch(&bot_form_from_record(&saved), &saved).is_empty());
        let back = BotForm { palette: "sky".into(), ..bot_form_from_record(&saved) };
        assert_eq!(Value::Object(bot_form_to_patch(&back, &saved)), json!({ "avatar": "sky", "color": "#1786d9" }));
    }

    // default-bot-name.test.ts: "defaultBotName picks the first name free after normalization"
    #[test]
    fn default_bot_name_picks_the_first_free_name() {
        let b = |id: &str, name: &str| Bot { bot_id: id.into(), name: name.into(), ..Default::default() };
        assert_eq!(default_bot_name(&[]), "New bot");
        assert_eq!(default_bot_name(&[b("a", "new_bot"), b("b", "NEW BOT 2"), b("c", "New bot 4")]), "New bot");
        assert_eq!(default_bot_name(&[b("a", "New-Bot"), b("b", " new  bot 2"), b("c", "New bot 4")]), "New bot 3");
    }
}
