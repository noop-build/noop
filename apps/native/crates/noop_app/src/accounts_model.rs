//! Settings' "Agent accounts" (`DesktopSettings.tsx` `AgentAccountsPanel` and the Codex, Claude
//! Code, Copilot and OpenCode panels): the statuses Electron main answers through the desktop
//! bridge (`desktop-api.ts` `DesktopCodexAuthStatus`, ...) and the TS display rules.

use serde::Deserialize;
use serde_json::Value;

/// `ACCOUNT_AGENT_IDS`, in display order.
pub const ACCOUNT_AGENT_IDS: [&str; 4] = ["codex", "claude", "copilot", "opencode"];

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Tone {
    Success,
    Warning,
    Danger,
    Muted,
}

/// `AccountStatusView`.
#[derive(Clone, Debug, PartialEq)]
pub struct StatusView {
    pub tone: Tone,
    pub text: String,
    pub title: Option<String>,
}

/// `accountStatusView(status, uncheckedText = 'Not checked')`.
pub fn account_status_view(status: &str, unchecked: &str) -> StatusView {
    let (tone, text) = match status {
        "connected" => (Tone::Success, "Connected"),
        "reauth_required" => (Tone::Warning, "Reauth required"),
        "expired" => (Tone::Danger, "Expired"),
        "unavailable" => (Tone::Danger, "Unavailable"),
        "checking" => (Tone::Muted, "Checking…"),
        _ => (Tone::Muted, unchecked),
    };
    StatusView { tone, text: text.to_string(), title: None }
}

// --- `DesktopLocalAgentSnapshot` (the agents turned on) ---

/// `DesktopAgentReadinessFix`: `{ kind: 'login' }` or `{ kind: 'api-key', envName }`.
#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct ReadinessFix {
    pub kind: String,
    pub env_name: String,
}

/// `DesktopAgentReadiness`.
#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct Readiness {
    /// "checking" | "ready" | "not-ready" | "unknown".
    pub state: String,
    pub auth: Option<String>,
    pub reason: Option<String>,
    pub fixes: Vec<ReadinessFix>,
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct SignInFailure {
    pub reason: Option<String>,
}

/// `DesktopAgentCliModel`.
#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct AgentCliModel {
    pub id: String,
    pub display_name: String,
    pub is_default: bool,
}

/// `DesktopLocalAgentStatus`.
#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct LocalAgent {
    pub id: String,
    pub name: String,
    pub vendor: Option<String>,
    pub summary: String,
    /// "supported" | "coming-soon".
    pub management: String,
    pub availability: String,
    pub detected: bool,
    pub executable_path: Option<String>,
    pub managed: bool,
    pub models: Option<Vec<AgentCliModel>>,
    pub models_error: Option<String>,
    pub readiness: Option<Readiness>,
    pub signing_in: Option<bool>,
    pub sign_in_failure: Option<SignInFailure>,
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct LocalAgentSnapshot {
    pub scanning: bool,
    pub agents: Vec<LocalAgent>,
}

impl LocalAgentSnapshot {
    pub fn managed(&self, id: &str) -> bool {
        self.agents.iter().any(|a| a.managed && a.id == id)
    }
}

// --- Codex ---

#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct QuotaWindow {
    pub used_percent: f64,
    pub window_duration_mins: Option<i64>,
    /// Seconds since the epoch.
    pub resets_at: Option<i64>,
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct Credits {
    pub has_credits: bool,
    pub unlimited: bool,
    pub balance: Option<String>,
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct QuotaBucket {
    pub limit_id: String,
    pub limit_name: Option<String>,
    pub primary: Option<QuotaWindow>,
    pub secondary: Option<QuotaWindow>,
    pub reached: Option<String>,
    pub credits: Option<Credits>,
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct CodexQuota {
    pub fetched_at: String,
    pub buckets: Vec<QuotaBucket>,
    pub error: Option<String>,
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct CodexModel {
    pub id: String,
    pub model: String,
    pub display_name: String,
    pub is_default: bool,
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct CodexAccount {
    pub quota: Option<CodexQuota>,
    pub account_ref: String,
    /// "chatgpt" | "byok" | "noop".
    pub kind: String,
    pub email: Option<String>,
    pub plan_type: Option<String>,
    pub status: String,
    pub is_local: bool,
    pub access_token_expires_at: Option<String>,
    pub models: Vec<CodexModel>,
    pub is_default: bool,
}

/// `login`: `{ state: 'idle' }`, `{ state: 'waiting' | 'verifying', verificationUrl, userCode, ... }`,
/// `{ state: 'error', message }` (Codex); Claude's is `idle | waiting | verifying | error`.
#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct Login {
    pub state: String,
    pub verification_url: String,
    pub user_code: String,
    pub message: String,
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct CodexStatus {
    pub requires_credential: bool,
    pub accounts: Vec<CodexAccount>,
    pub login: Login,
    /// The `model_reasoning_effort` in the user's Codex `config.toml`.
    pub config_reasoning_effort: Option<String>,
}

impl CodexStatus {
    pub fn login_active(&self) -> bool {
        matches!(self.login.state.as_str(), "waiting" | "verifying")
    }
}

/// `codexProfileKindLabel`.
pub fn codex_profile_kind_label(kind: &str) -> &'static str {
    match kind {
        "noop" => "Noop",
        "byok" => "OpenAI API key",
        _ => "ChatGPT",
    }
}

/// `codexPlanTier`: `planType` lowercased, without a leading "chatgpt", if it is a known tier.
pub fn codex_plan_tier(plan_type: Option<&str>) -> &'static str {
    let normalized = plan_type.map(|p| {
        let lower = p.to_lowercase();
        let rest = lower.strip_prefix("chatgpt").map(|r| r.strip_prefix(['-', '_', ' ']).unwrap_or(r)).unwrap_or(&lower);
        rest.trim().to_string()
    });
    match normalized.as_deref() {
        Some("free") => "free",
        Some("plus") => "plus",
        Some("pro") => "pro",
        Some("prolite") => "prolite",
        Some("team") => "team",
        Some("business") => "business",
        Some("enterprise") => "enterprise",
        Some("edu") => "edu",
        _ => "unknown",
    }
}

/// `PLAN_TIER_LABELS`.
fn plan_tier_label(tier: &str) -> &'static str {
    match tier {
        "free" => "Free",
        "plus" => "Plus",
        "pro" => "Pro 20x",
        "prolite" => "Pro 5x",
        "team" => "Team",
        "business" => "Business",
        "enterprise" => "Enterprise",
        "edu" => "Edu",
        _ => "Unknown",
    }
}

/// `codexAccountBadge`: (tier, label).
pub fn codex_account_badge(account: &CodexAccount) -> (&'static str, &'static str) {
    match account.kind.as_str() {
        "noop" => ("noop", "Noop"),
        "byok" => ("byok", "API key"),
        _ => {
            let tier = codex_plan_tier(account.plan_type.as_deref());
            (tier, plan_tier_label(tier))
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum BadgeVariant {
    Success,
    Warning,
    Coral,
    Outline,
}

/// `planTierVariant`.
pub fn plan_tier_variant(tier: &str) -> BadgeVariant {
    match tier {
        "plus" => BadgeVariant::Success,
        "pro" | "prolite" => BadgeVariant::Warning,
        "team" | "business" | "enterprise" | "edu" => BadgeVariant::Coral,
        _ => BadgeVariant::Outline,
    }
}

/// `MODEL_RANK` / `topCodexModelName`: the best-ranked model's display name.
pub fn top_codex_model_name(models: &[CodexModel]) -> Option<String> {
    // A stable sort, as `Array.prototype.sort`.
    let mut sorted: Vec<&CodexModel> = models.iter().collect();
    sorted.sort_by_key(|m| codex_model_rank(m));
    sorted.first().map(|m| m.display_name.clone())
}

/// `modelRank(modelSlug(model))` (harness-catalog.ts), the key of `compareCodexModels`.
pub fn codex_model_rank(m: &CodexModel) -> usize {
    const RANK: [&str; 4] = ["gpt-6.3-astra", "gpt-6.2-sol", "gpt-6.1-terra", "gpt-6-luna"];
    let raw = if !m.model.is_empty() { &m.model } else if !m.id.is_empty() { &m.id } else { &m.display_name };
    let slug = raw.strip_prefix("openai/").unwrap_or(raw).to_lowercase();
    RANK.iter().position(|e| slug == *e || slug.ends_with(&format!("/{e}")) || slug.contains(e)).unwrap_or(RANK.len())
}

/// `CodexQuotaRing`: the bucket shown and its most-used window, when the ring shows.
pub fn codex_ring(account: &CodexAccount) -> Option<(f64, bool)> {
    let quota = account.quota.as_ref()?;
    if account.status != "connected" || quota.error.is_some() {
        return None;
    }
    let has_window = |b: &&QuotaBucket| b.primary.is_some() || b.secondary.is_some();
    let bucket = quota.buckets.iter().find(|b| b.limit_id == "codex" && has_window(b)).or_else(|| quota.buckets.iter().find(has_window))?;
    let used = [&bucket.primary, &bucket.secondary]
        .iter()
        .map(|w| w.as_ref().map_or(0., |w| w.used_percent.clamp(0., 100.)))
        .fold(f64::MIN, f64::max);
    Some((used, bucket.reached.is_some()))
}

/// `CodexAccountQuota`'s window label.
pub fn quota_window_label(primary: bool, mins: Option<i64>) -> String {
    match mins {
        None => format!("{} window", if primary { "Primary" } else { "Secondary" }),
        Some(m) if m % 1440 == 0 => format!("{}-day limit", m / 1440),
        Some(m) if m % 60 == 0 => format!("{}-hour limit", m / 60),
        Some(m) => format!("{m}-minute limit"),
    }
}

/// The credits line of a bucket.
pub fn credits_text(credits: &Credits) -> String {
    if credits.unlimited {
        "Unlimited credits".into()
    } else if let Some(balance) = &credits.balance {
        format!("Credits: {balance}")
    } else if credits.has_credits {
        "Credits available".into()
    } else {
        "No extra credits".into()
    }
}

// --- Claude Code ---

#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct ClaudeAccount {
    pub account_ref: String,
    /// "apiKey" | "oauth" | "localCli".
    pub kind: String,
    pub label: Option<String>,
    pub email: Option<String>,
    pub plan_type: Option<String>,
    pub status: String,
    pub is_default: bool,
    pub is_local: bool,
    pub auth_hint: Option<String>,
    pub models: Vec<ClaudeCliModel>,
    pub models_error: Option<String>,
}

/// `ClaudeCliModel`: one row of the account's Claude CLI model list.
#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct ClaudeCliModel {
    pub value: String,
    pub resolved_model: Option<String>,
    pub display_name: String,
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct ClaudeStatus {
    pub accounts: Vec<ClaudeAccount>,
    pub login: Login,
}

impl ClaudeStatus {
    /// The account whose usage is read (`kind === 'localCli'`).
    pub fn local(&self) -> Option<&ClaudeAccount> {
        self.accounts.iter().find(|a| a.kind == "localCli")
    }
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct UsageWindow {
    pub used_percent: f64,
    pub resets_at: String,
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct BotUsage {
    pub bot_id: Option<String>,
    pub total_tokens: u64,
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct RecentUsage {
    pub total_tokens: u64,
    pub bots: Vec<BotUsage>,
}

/// `ClaudeUsage` (`core/claude-usage.ts`).
#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct ClaudeUsage {
    pub plan_tier: Option<String>,
    pub fetched_at: Option<String>,
    pub refresh_failed: bool,
    pub five_hour: Option<UsageWindow>,
    pub weekly: Option<UsageWindow>,
    pub recent: RecentUsage,
}

impl ClaudeUsage {
    /// `ClaudeQuotaRing`: the higher of the two windows.
    pub fn used(&self) -> Option<f64> {
        [&self.five_hour, &self.weekly].iter().filter_map(|w| w.as_ref().map(|w| w.used_percent)).reduce(f64::max)
    }
}

/// The Claude row's second line: kind, plan (unless the usage shows it), auth hint.
pub fn claude_secondary(account: &ClaudeAccount, usage_plan_shown: bool) -> String {
    let kind = match account.kind.as_str() {
        "localCli" => "Local CLI",
        "oauth" => "Claude account",
        _ => "API key",
    };
    let plan = if account.kind == "localCli" && usage_plan_shown { None } else { account.plan_type.as_deref() };
    [Some(kind), plan, account.auth_hint.as_deref()].into_iter().flatten().filter(|s| !s.is_empty()).collect::<Vec<_>>().join(" · ")
}

/// `usage.planTier.replaceAll('_', ' ')`, shown capitalized (`capitalize`: each word's first letter).
pub fn plan_tier_badge(tier: &str) -> String {
    tier.replace('_', " ")
        .split(' ')
        .map(|w| {
            let mut c = w.chars();
            c.next().map(|f| f.to_uppercase().collect::<String>() + c.as_str()).unwrap_or_default()
        })
        .collect::<Vec<_>>()
        .join(" ")
}

// --- GitHub Copilot CLI ---

#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct CopilotQuota {
    pub premium_remaining: Option<f64>,
    pub premium_entitlement: Option<f64>,
    pub premium_unlimited: Option<bool>,
    pub reset_date: Option<String>,
    pub plan: Option<String>,
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct CopilotAccount {
    pub account_ref: String,
    /// "localCli" | "token" | "byok".
    pub kind: String,
    pub label: String,
    pub detail: Option<String>,
    pub status: String,
    pub status_detail: Option<String>,
    pub quota: Option<CopilotQuota>,
    pub is_default: bool,
    pub is_local: bool,
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct CopilotStatus {
    pub accounts: Vec<CopilotAccount>,
}

/// `COPILOT_PROVIDER_OPTIONS`.
pub const COPILOT_PROVIDERS: [(&str, &str); 4] =
    [("openai", "OpenAI-compatible"), ("azure", "Azure"), ("anthropic", "Anthropic"), ("google", "Google")];

/// The Copilot row's second line.
pub fn copilot_secondary(account: &CopilotAccount) -> String {
    let first = if account.kind == "localCli" { Some("Uses the copilot CLI login") } else { account.detail.as_deref() };
    let second = if account.status == "unchecked" { None } else { account.status_detail.as_deref() };
    [first, second].into_iter().flatten().filter(|s| !s.is_empty()).collect::<Vec<_>>().join(" · ")
}

/// `CopilotQuotaRing`: (used percent, balance text, bar shown, reset date), when the ring shows.
pub fn copilot_ring(quota: &CopilotQuota) -> Option<(f64, String, bool, Option<String>)> {
    let unlimited = quota.premium_unlimited.unwrap_or(false);
    if !unlimited && (quota.premium_remaining.is_none() || quota.premium_entitlement.is_none()) {
        return None;
    }
    let entitlement = quota.premium_entitlement.unwrap_or(0.);
    let used = if unlimited { 0. } else { (entitlement - quota.premium_remaining.unwrap_or(0.)).max(0.) };
    let percent = if unlimited { 0. } else if entitlement > 0. { used / entitlement * 100. } else { 100. };
    let balance = if unlimited { "Unlimited".to_string() } else { format!("{} / {} used", js_number(used), js_number(entitlement)) };
    // `new Date(`${resetDate}T00:00:00Z`).toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' })`.
    let reset = quota.reset_date.as_deref().and_then(|d| noop_client::host::parse_iso_ms(&format!("{d}T00:00:00Z"))).map(utc_short_date);
    Some((percent, balance, !unlimited, reset))
}

/// "Mon D" of a UTC day.
fn utc_short_date(ms: i64) -> String {
    const MONTHS: [&str; 12] = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    let iso = noop_client::host::iso_from_ms(ms);
    let month: usize = iso[5..7].parse().unwrap_or(1);
    let day: u32 = iso[8..10].parse().unwrap_or(1);
    format!("{} {day}", MONTHS[month.saturating_sub(1).min(11)])
}

/// A number as JS prints it (no ".0" for whole numbers).
fn js_number(n: f64) -> String {
    if n.fract() == 0. { format!("{}", n as i64) } else { format!("{n}") }
}

// --- OpenCode ---

#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct OpenCodeStatus {
    /// "connected" | "waiting" | "error" | anything else (not connected).
    pub state: String,
    pub verification_url: String,
    pub user_code: String,
    pub message: String,
}

/// OpenCode's status column.
pub fn opencode_status_view(status: &OpenCodeStatus) -> StatusView {
    let (tone, text) = match status.state.as_str() {
        "connected" => (Tone::Success, "Connected"),
        "waiting" => (Tone::Muted, "Waiting…"),
        "error" => (Tone::Danger, "Error"),
        _ => (Tone::Warning, "Not connected"),
    };
    StatusView { tone, text: text.into(), title: None }
}

/// `openCodeAccessDescription`.
pub fn opencode_description(status: &OpenCodeStatus) -> String {
    match status.state.as_str() {
        "waiting" => url_origin(&status.verification_url),
        "connected" => "OpenCode can start local agent turns.".into(),
        "error" => status.message.clone(),
        _ => "Required before starting an OpenCode turn.".into(),
    }
}

/// `new URL(url).origin` for an http(s) URL.
pub fn url_origin(url: &str) -> String {
    let Some((scheme, rest)) = url.split_once("://") else { return url.to_string() };
    let host = rest.split(['/', '?', '#']).next().unwrap_or("");
    let host = host.rsplit_once('@').map_or(host, |(_, h)| h);
    let host = match (scheme, host.rsplit_once(':')) {
        ("https", Some((h, "443"))) | ("http", Some((h, "80"))) => h,
        _ => host,
    };
    format!("{}://{}", scheme.to_lowercase(), host.to_lowercase())
}

/// `USAGE_BLUE`, `USAGE_AMBER`, `USAGE_RED` as oklch (L, C, h).
const USAGE_BLUE: (f64, f64, f64) = (0.62, 0.12, 255.);
const USAGE_AMBER: (f64, f64, f64) = (0.78, 0.13, 75.);
const USAGE_RED: (f64, f64, f64) = (0.63, 0.16, 25.);

/// `usageColor`: blue up to 50%, mixed in oklab to amber at 75%, then to red at 100%; 0xRRGGBB.
pub fn usage_color(used_percent: f64, limit_reached: bool) -> u32 {
    let lab = |(l, c, h): (f64, f64, f64)| (l, c * h.to_radians().cos(), c * h.to_radians().sin());
    // `color-mix(in oklab, A p%, B)`, with `p` rounded as `Math.round` does.
    let mix = |a: (f64, f64, f64), b: (f64, f64, f64), t: f64| {
        let p = (t * 100.).round() / 100.;
        let (a, b) = (lab(a), lab(b));
        (a.0 * p + b.0 * (1. - p), a.1 * p + b.1 * (1. - p), a.2 * p + b.2 * (1. - p))
    };
    let (l, a, b) = if limit_reached || used_percent >= 100. {
        lab(USAGE_RED)
    } else if used_percent <= 50. {
        lab(USAGE_BLUE)
    } else if used_percent <= 75. {
        mix(USAGE_AMBER, USAGE_BLUE, (used_percent - 50.) / 25.)
    } else {
        mix(USAGE_RED, USAGE_AMBER, (used_percent - 75.) / 25.)
    };
    // Oklab to sRGB (Björn Ottosson's reference matrices).
    let l_ = (l + 0.3963377774 * a + 0.2158037573 * b).powi(3);
    let m_ = (l - 0.1055613458 * a - 0.0638541728 * b).powi(3);
    let s_ = (l - 0.0894841775 * a - 1.2914855480 * b).powi(3);
    let linear = [
        4.0767416621 * l_ - 3.3077115913 * m_ + 0.2309699292 * s_,
        -1.2684380046 * l_ + 2.6097574011 * m_ - 0.3413193965 * s_,
        -0.0041960863 * l_ - 0.7034186147 * m_ + 1.7076147010 * s_,
    ];
    linear.iter().fold(0u32, |acc, &x| {
        let x = x.clamp(0., 1.);
        let v = if x <= 0.0031308 { 12.92 * x } else { 1.055 * x.powf(1. / 2.4) - 0.055 };
        (acc << 8) | (v * 255.).round() as u32
    })
}

/// Every status of the section, as main answered it (each `None` until loaded).
#[derive(Clone, Debug, Default)]
pub struct AccountStatuses {
    pub local_agents: Option<LocalAgentSnapshot>,
    pub codex: Option<CodexStatus>,
    pub claude: Option<ClaudeStatus>,
    pub copilot: Option<CopilotStatus>,
    pub opencode: Option<OpenCodeStatus>,
}

impl AccountStatuses {
    /// Applies a main → renderer event; false when it is not one of these.
    pub fn apply_event(&mut self, channel: &str, payload: Value) -> bool {
        match channel {
            "desktop:local-agents-changed" => self.local_agents = serde_json::from_value(payload).ok(),
            "desktop:codex-auth-status-changed" => self.codex = serde_json::from_value(payload).ok(),
            "desktop:claude-auth-status-changed" => self.claude = serde_json::from_value(payload).ok(),
            "desktop:copilot-auth-status-changed" => self.copilot = serde_json::from_value(payload).ok(),
            "desktop:opencode-access-status-changed" => self.opencode = serde_json::from_value(payload).ok(),
            _ => return false,
        }
        true
    }

    /// The agents whose panel shows, in `ACCOUNT_AGENT_IDS` order.
    pub fn shown(&self) -> Vec<&'static str> {
        let Some(local) = &self.local_agents else { return Vec::new() };
        ACCOUNT_AGENT_IDS.into_iter().filter(|id| local.managed(id)).collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    // DesktopSettings.tsx `accountStatusView`, and the Copilot `statusDetail` fallback text.
    #[test]
    fn status_views_match_ts() {
        let text = |s: &str| account_status_view(s, "Not checked").text;
        assert_eq!(
            ["connected", "reauth_required", "expired", "unavailable", "checking", "unchecked"].map(text),
            ["Connected", "Reauth required", "Expired", "Unavailable", "Checking…", "Not checked"]
        );
        assert_eq!(account_status_view("unchecked", "Token not checked yet").text, "Token not checked yet");
        assert_eq!(account_status_view("expired", "x").tone, Tone::Danger);
    }

    // `codex-profile-copy.test.ts`: plan tiers, badges and profile kind labels.
    #[test]
    fn codex_plan_badges_match_codex_profile_copy() {
        let account = |kind: &str, plan: Option<&str>| CodexAccount { kind: kind.into(), plan_type: plan.map(str::to_string), ..Default::default() };
        assert_eq!(codex_account_badge(&account("chatgpt", Some("ChatGPT-Pro"))), ("pro", "Pro 20x"));
        assert_eq!(codex_account_badge(&account("chatgpt", Some("prolite"))), ("prolite", "Pro 5x"));
        assert_eq!(codex_account_badge(&account("chatgpt", Some("chatgpt_plus"))), ("plus", "Plus"));
        assert_eq!(codex_account_badge(&account("chatgpt", None)), ("unknown", "Unknown"));
        assert_eq!(codex_account_badge(&account("byok", Some("plus"))), ("byok", "API key"));
        assert_eq!(codex_account_badge(&account("noop", None)), ("noop", "Noop"));
        assert_eq!([codex_profile_kind_label("noop"), codex_profile_kind_label("byok"), codex_profile_kind_label("chatgpt")], ["Noop", "OpenAI API key", "ChatGPT"]);
        assert_eq!(plan_tier_variant("team"), BadgeVariant::Coral);
        assert_eq!(plan_tier_variant("free"), BadgeVariant::Outline);
    }

    // `topCodexModelName`: the `MODEL_RANK` order, unknown models last, ties keep their order.
    #[test]
    fn top_codex_model_follows_model_rank() {
        let m = |model: &str, name: &str| CodexModel { model: model.into(), display_name: name.into(), ..Default::default() };
        assert_eq!(top_codex_model_name(&[m("gpt-6-luna", "Luna"), m("openai/gpt-6.2-sol", "Sol"), m("other", "Other")]).as_deref(), Some("Sol"));
        assert_eq!(top_codex_model_name(&[m("a", "A"), m("b", "B")]).as_deref(), Some("A"));
        assert_eq!(top_codex_model_name(&[]), None);
    }

    // `CodexQuotaRing` / `CodexAccountQuota`: the "codex" bucket with a window first, the larger
    // window, limit labels and credit lines.
    #[test]
    fn codex_quota_ring_and_labels() {
        let account: CodexAccount = serde_json::from_value(json!({
            "accountRef": "codex:a", "kind": "chatgpt", "status": "connected",
            "quota": { "fetchedAt": "2026-12-21T00:00:00.000Z", "error": null, "buckets": [
                { "limitId": "other", "primary": { "usedPercent": 90, "windowDurationMins": 60, "resetsAt": null } },
                { "limitId": "codex", "primary": { "usedPercent": 12.4, "windowDurationMins": 300, "resetsAt": 1 },
                  "secondary": { "usedPercent": 40, "windowDurationMins": 10080, "resetsAt": 2 }, "reached": null } ] }
        }))
        .unwrap();
        assert_eq!(codex_ring(&account), Some((40., false)));
        let mut off = account.clone();
        off.status = "reauth_required".into();
        assert_eq!(codex_ring(&off), None);
        assert_eq!(quota_window_label(true, Some(300)), "5-hour limit");
        assert_eq!(quota_window_label(false, Some(10080)), "7-day limit");
        assert_eq!(quota_window_label(true, Some(45)), "45-minute limit");
        assert_eq!(quota_window_label(false, None), "Secondary window");
        let c = |has: bool, unlimited: bool, balance: Option<&str>| credits_text(&Credits { has_credits: has, unlimited, balance: balance.map(str::to_string) });
        assert_eq!([c(true, true, None), c(true, false, Some("12")), c(true, false, None), c(false, false, None)], ["Unlimited credits", "Credits: 12", "Credits available", "No extra credits"]);
    }

    // `CopilotQuotaRing`: unlimited, used / entitlement, nothing without the numbers.
    #[test]
    fn copilot_quota_ring() {
        let q = |remaining: Option<f64>, entitlement: Option<f64>, unlimited: Option<bool>| CopilotQuota {
            premium_remaining: remaining,
            premium_entitlement: entitlement,
            premium_unlimited: unlimited,
            reset_date: Some("2027-01-01".into()),
            plan: None,
        };
        assert_eq!(copilot_ring(&q(Some(200.), Some(300.), Some(false))), Some((100. / 300. * 100., "100 / 300 used".into(), true, Some("Jan 1".into()))));
        assert_eq!(copilot_ring(&q(None, None, Some(true))).map(|r| (r.0, r.1, r.2)), Some((0., "Unlimited".into(), false)));
        assert_eq!(copilot_ring(&q(None, Some(300.), Some(false))), None);
        assert_eq!(copilot_ring(&q(Some(0.), Some(0.), None)).map(|r| r.0), Some(100.));
    }

    // The Claude and Copilot rows' second lines, and `openCodeAccessDescription`.
    #[test]
    fn row_texts_match_ts() {
        let claude = ClaudeAccount { kind: "localCli".into(), plan_type: Some("max".into()), auth_hint: Some("Run claude auth login".into()), ..Default::default() };
        assert_eq!(claude_secondary(&claude, false), "Local CLI · max · Run claude auth login");
        assert_eq!(claude_secondary(&claude, true), "Local CLI · Run claude auth login");
        assert_eq!(claude_secondary(&ClaudeAccount { kind: "apiKey".into(), ..Default::default() }, true), "API key");
        assert_eq!(plan_tier_badge("max_20x"), "Max 20x");
        let copilot = CopilotAccount { kind: "token".into(), detail: Some("github_pat…1234".into()), status: "unchecked".into(), status_detail: Some("Not checked yet".into()), ..Default::default() };
        assert_eq!(copilot_secondary(&copilot), "github_pat…1234");
        assert_eq!(copilot_secondary(&CopilotAccount { kind: "localCli".into(), status: "connected".into(), status_detail: Some("ok".into()), ..Default::default() }), "Uses the copilot CLI login · ok");
        let oc = |state: &str| OpenCodeStatus { state: state.into(), verification_url: "https://github.com/login/device?x=1".into(), message: "boom".into(), ..Default::default() };
        assert_eq!(opencode_description(&oc("waiting")), "https://github.com");
        assert_eq!(opencode_description(&oc("connected")), "OpenCode can start local agent turns.");
        assert_eq!(opencode_description(&oc("error")), "boom");
        assert_eq!(opencode_description(&oc("idle")), "Required before starting an OpenCode turn.");
        assert_eq!(opencode_status_view(&oc("idle")).text, "Not connected");
    }

    // `usageColor`: the three anchors and the clamp to red at 100% or a reached limit.
    #[test]
    fn usage_color_anchors() {
        let blue = usage_color(10., false);
        assert_eq!(usage_color(50., false), blue);
        assert_eq!(usage_color(100., false), usage_color(5., true));
        assert_ne!(usage_color(60., false), blue);
        // oklch(0.62 0.12 255) is a mid blue: blue channel highest.
        assert!((blue & 0xff) > (blue >> 16));
    }

    // `AgentAccountsPanel`: only managed agents, in `ACCOUNT_AGENT_IDS` order; events replace a status.
    #[test]
    fn shown_panels_and_events() {
        let mut s = AccountStatuses::default();
        assert!(s.shown().is_empty());
        assert!(s.apply_event("desktop:local-agents-changed", json!({ "agents": [
            { "id": "opencode", "managed": true }, { "id": "codex", "managed": true }, { "id": "claude", "managed": false }, { "id": "pi", "managed": true } ] })));
        assert_eq!(s.shown(), ["codex", "opencode"]);
        assert!(s.apply_event("desktop:opencode-access-status-changed", json!({ "state": "connected" })));
        assert_eq!(s.opencode.as_ref().unwrap().state, "connected");
        assert!(!s.apply_event("desktop:workspace-status-changed", json!({})));
    }
}
