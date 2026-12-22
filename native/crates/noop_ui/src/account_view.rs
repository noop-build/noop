//! The Noop account: the sidebar footer's account button (`BotSidebar`), the Account page
//! (`DesktopSettings` `AccountPanel`), both over the desktop bridge (`desktop:get-auth-status`,
//! `desktop:open-login`, `desktop:sign-out`, `desktop:auth-status-changed`; `loginEnabled` from
//! `desktop:get-capabilities`), and `ContinueOnAccountBanner`: after a Codex account limit fails
//! a chat's last turn, continue the chat on another signed-in Codex account.

use crate::theme::TextSize as _;
use crate::theme::zpx;
use gpui::{
    AnyElement, Context, InteractiveElement as _, IntoElement, ParentElement as _, SharedString,
    StatefulInteractiveElement as _, Styled as _, Window, div, prelude::FluentBuilder as _, relative,
};
use gpui_component::menu::{DropdownMenu as _, PopupMenuItem};
use serde::Deserialize;
use serde_json::json;

use crate::{
    NoopApp,
    accounts_model::{CodexAccount, codex_account_badge},
    assets::icon,
    controls::Button,
    composer_model::InteractionMode,
    sidebar_view::Page,
    theme::{self, Tokens, hex, hexa},
};

#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct AuthUser {
    pub name: Option<String>,
    pub email: Option<String>,
}

/// `DesktopAuthStatus`: `signedOut | signingIn | signedIn | error | unavailable`.
#[derive(Clone, Debug, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct AuthStatus {
    pub state: String,
    pub user: Option<AuthUser>,
    pub message: Option<String>,
}

impl Default for AuthStatus {
    /// `SIGNED_OUT` until main answers.
    fn default() -> Self {
        Self { state: "signedOut".into(), user: None, message: None }
    }
}

impl AuthStatus {
    fn signed_in(&self) -> bool {
        self.state == "signedIn"
    }
    fn name(&self) -> Option<&str> {
        self.user.as_ref().and_then(|u| u.name.as_deref())
    }
    fn email(&self) -> Option<&str> {
        self.user.as_ref().and_then(|u| u.email.as_deref())
    }
}

#[derive(Default)]
pub struct AccountUi {
    /// `capabilities.loginEnabled` (false until main answers).
    pub login_enabled: bool,
    pub auth: AuthStatus,
    /// The Continue-on-account banner (keyed by thread: a new thread resets it).
    pub banner: BannerUi,
}

#[derive(Default)]
pub struct BannerUi {
    pub thread_id: Option<String>,
    pub chosen_ref: Option<String>,
    pub busy: bool,
    pub error: Option<String>,
    /// The tile grid's last laid-out width (points), for `repeat(auto-fill, minmax(220px, 1fr))`.
    pub grid_width: std::rc::Rc<std::cell::Cell<f32>>,
}

/// The first letter of `name ?? email ?? fallback` (`AvatarFallback`).
fn initial(text: &str) -> String {
    text.chars().take(1).collect()
}

impl NoopApp {
    pub(crate) fn load_auth(&mut self, cx: &mut Context<Self>) {
        self.ensure_desktop_events(cx);
        let host = self.host.clone();
        let task = cx.spawn(async move |this, cx| {
            let (auth, caps) = (host.desktop_invoke("desktop:get-auth-status", Vec::new()).await, host.desktop_invoke("desktop:get-capabilities", Vec::new()).await);
            let _ = this.update(cx, |this, cx| {
                if let Some(auth) = auth.ok().and_then(|v| serde_json::from_value(v).ok()) {
                    this.settings.account.auth = auth;
                }
                if let Ok(caps) = caps {
                    this.settings.account.login_enabled = caps["loginEnabled"].as_bool().unwrap_or(false);
                }
                cx.notify();
            });
        });
        self._tasks.push(task);
    }

    /// `auth.openLogin()` / `auth.signOut()`: main publishes the new status.
    pub fn auth_call(&mut self, channel: &'static str, cx: &mut Context<Self>) {
        let host = self.host.clone();
        let task = cx.spawn(async move |_, _| {
            let _ = host.desktop_invoke(channel, Vec::new()).await;
        });
        self._tasks.push(task);
    }

    /// The footer's account button, shown when login is enabled.
    pub(crate) fn render_account_button(&self, t: &Tokens, cx: &mut Context<Self>) -> Option<AnyElement> {
        let account = &self.settings.account;
        if !self.caps().desktop_auth || !account.login_enabled {
            return None;
        }
        let auth = &account.auth;
        let on_page = self.sidebar_ui.page == Page::Account;
        let (content, tooltip): (AnyElement, String) = if auth.signed_in() {
            let label = auth.name().or(auth.email()).unwrap_or("Account").to_string();
            let letter = initial(auth.name().or(auth.email()).unwrap_or("N"));
            (
                div()
                    .flex()
                    .flex_row()
                    .items_center()
                    .gap_1p5()
                    .min_w_0()
                    .child(div().size(zpx(16.)).flex_none().rounded_full().bg(hex(t.bg_panel)).flex().items_center().justify_center().text_size(zpx(9.)).child(letter))
                    .child(div().min_w_0().overflow_hidden().whitespace_nowrap().text_ellipsis().child(label))
                    .into_any_element(),
                auth.email().unwrap_or("Noop account").to_string(),
            )
        } else {
            (
                div().flex().flex_row().items_center().gap_1p5().child(icon("user-round").size(zpx(14.))).child("Sign in").into_any_element(),
                "Sign in to Noop".to_string(),
            )
        };
        Some(
            div()
                .id(if auth.signed_in() { "nav-user-menu-trigger" } else { "desktop-sidebar-sign-in" })
                .h(zpx(24.))
                .max_w(zpx(116.))
                .px_1p5()
                .flex()
                .items_center()
                .rounded(zpx(theme::RADIUS_MD))
                .text_size(zpx(11.))
                .font_weight(gpui::FontWeight::MEDIUM)
                .when(on_page, |d| d.bg(hex(t.bg_hover)).text_color(hex(t.text)))
                .when(!on_page, |d| d.cursor_pointer().text_color(hex(t.muted)).hover(|s| s.bg(hex(t.bg_hover)).text_color(hex(t.text))))
                .tooltip(move |window, cx| gpui_component::tooltip::Tooltip::new(tooltip.clone()).build(window, cx))
                .child(content)
                .on_click(cx.listener(|this, _, _, cx| this.open_account(cx)))
                .into_any_element(),
        )
    }

    /// Settings → Account: `AccountPanel`.
    pub(crate) fn render_account_panel(&mut self, cx: &mut Context<Self>) -> AnyElement {
        let t = theme::active(cx);
        let auth = self.settings.account.auth.clone();
        // `Avatar size-11` + `AvatarFallback`: a bordered `bg-card` circle, `text-xs font-semibold text-foreground`.
        let avatar = |content: AnyElement, text_px: f32| {
            div()
                .size(zpx(44.))
                .flex_none()
                .rounded_full()
                .border_1()
                .border_color(hex(t.line))
                .bg(hex(t.bg_raised))
                .flex()
                .items_center()
                .justify_center()
                .text_size(zpx(text_px))
                .font_weight(gpui::FontWeight::SEMIBOLD)
                .text_color(hex(t.text))
                .child(content)
        };
        // Signed in truncates both lines; "Local mode" alone has `leading-relaxed`.
        let text = |title: String, body: String, truncate: bool, relaxed: bool| {
            let clip = |d: gpui::Div| if truncate { d.overflow_hidden().whitespace_nowrap().text_ellipsis() } else { d };
            div()
                .flex_1()
                .min_w_0()
                .child(clip(div()).t_sm().font_weight(gpui::FontWeight::SEMIBOLD).child(title))
                .child(clip(div()).mt_1().t_xs().when(relaxed, |d| d.line_height(relative(1.625))).text_color(hex(t.muted)).child(body))
        };
        let card = div().id("account-panel").flex().flex_row().items_center().gap_3p5().p_5().rounded(zpx(theme::RADIUS_LG)).border_1().border_color(hex(t.line)).bg(hex(t.bg_inset)).shadow(theme::shadow_2xs());
        let panel = if auth.signed_in() {
            card.child(avatar(initial(auth.name().or(auth.email()).unwrap_or("N")).into_any_element(), 14.))
                .child(text(auth.name().unwrap_or("Noop account").into(), auth.email().unwrap_or("Signed in").into(), true, false))
                .child(Button::new("account-sign-out").outline().icon(icon("log-out")).icon_size(14.).label("Sign out").on_click(cx.listener(|this, _, _, cx| this.auth_call("desktop:sign-out", cx))))
        } else if !self.settings.account.login_enabled {
            card.child(avatar(icon("user-round").size(zpx(20.)).into_any_element(), 12.))
                .child(text("Local-only build".into(), "Use your installed Codex or provide your own API credentials.".into(), false, false))
        } else {
            let signing_in = auth.state == "signingIn";
            card.child(avatar(icon("user-round").size(zpx(20.)).into_any_element(), 12.))
                .child(text("Local mode".into(), "Sign in to use Noop. Your local projects and agent stay available without an account.".into(), false, true))
                .child(
                    Button::new("account-sign-in")
                        .label(if signing_in { "Opening…" } else { "Sign in" })
                        .disabled(signing_in)
                        .on_click(cx.listener(|this, _, _, cx| this.auth_call("desktop:open-login", cx))),
                )
        };
        panel.into_any_element()
    }
}

// ---- ContinueOnAccountBanner ----

#[derive(Clone, Debug, PartialEq)]
pub struct AccountChoice {
    pub account: CodexAccount,
    pub is_own: bool,
    pub exhausted: bool,
    pub used_percent: Option<f64>,
    /// Unix seconds.
    pub resets_at: Option<i64>,
}

/// `MAX_TILES`.
pub const MAX_TILES: usize = 4;

/// `quotaState`: the main quota bucket (`codex` with a window, else the first with one).
pub fn quota_state(account: &CodexAccount) -> (bool, Option<f64>, Option<i64>) {
    let Some(quota) = account.quota.as_ref().filter(|q| q.error.is_none()) else { return (false, None, None) };
    let has_window = |b: &&crate::accounts_model::QuotaBucket| b.primary.is_some() || b.secondary.is_some();
    let Some(bucket) = quota.buckets.iter().filter(has_window).find(|b| b.limit_id == "codex").or_else(|| quota.buckets.iter().find(has_window)) else {
        return (false, None, None);
    };
    let windows: Vec<_> = [&bucket.primary, &bucket.secondary].into_iter().flatten().collect();
    let full: Vec<_> = windows.iter().filter(|w| w.used_percent >= 100.).collect();
    let resets: Vec<i64> = if full.is_empty() { windows.iter().filter_map(|w| w.resets_at).collect() } else { full.iter().filter_map(|w| w.resets_at).collect() };
    (bucket.reached.is_some() || !full.is_empty(), windows.iter().map(|w| w.used_percent).reduce(f64::max), resets.into_iter().max())
}

/// `accountName`.
pub fn account_name(account: &CodexAccount) -> String {
    account.email.clone().unwrap_or_else(|| account.account_ref.clone())
}

/// The banner's model, or `None` when it does not show.
#[derive(Clone, Debug, PartialEq)]
pub struct Banner {
    pub code: String,
    /// Selectable accounts first, then the exhausted others and this chat's own.
    pub choices: Vec<AccountChoice>,
    pub selectable: usize,
    pub others: usize,
    pub prompt: String,
}

/// `ContinueOnAccountBanner`'s gate and choices: a Codex bot's chat whose last turn failed on
/// `codex_usage_limit` / `codex_rate_limit`.
pub fn banner(bot_harness: Option<&str>, own_ref: Option<&str>, turns: &[noop_client::protocol::Turn], accounts: &[CodexAccount]) -> Option<Banner> {
    if bot_harness != Some("codex") {
        return None;
    }
    let failed = turns.last().filter(|t| t.status == "failed")?;
    let code = failed.error.as_ref().map(|e| e.code.clone()).filter(|c| c == "codex_usage_limit" || c == "codex_rate_limit")?;
    let own = accounts.iter().find(|a| Some(a.account_ref.as_str()) == own_ref);
    let others: Vec<_> = accounts.iter().filter(|a| a.status == "connected" && Some(a.account_ref.as_str()) != own_ref).collect();
    let choice = |account: &CodexAccount, is_own: bool| {
        let (exhausted, used_percent, resets_at) = quota_state(account);
        AccountChoice { account: account.clone(), is_own, exhausted: exhausted || is_own, used_percent, resets_at }
    };
    let other_choices: Vec<_> = others.iter().map(|a| choice(a, false)).collect();
    let mut choices: Vec<_> = other_choices.iter().filter(|c| !c.exhausted).cloned().collect();
    let selectable = choices.len();
    choices.extend(other_choices.iter().filter(|c| c.exhausted).cloned());
    choices.extend(own.map(|a| choice(a, true)));
    let prompt = failed.items.iter().find(|i| matches!(i.body, noop_client::protocol::ItemBody::UserMessage(_))).map(|i| i.user_text().trim().to_string()).unwrap_or_default();
    Some(Banner { code, choices, selectable, others: others.len(), prompt })
}

/// `AccountSummary`'s second line.
pub fn summary_line(choice: &AccountChoice) -> String {
    let status = if choice.exhausted {
        match choice.resets_at {
            Some(at) => format!("Limit reached · resets {}", crate::group_view::format_reset(at * 1000)),
            None => "Limit reached".into(),
        }
    } else {
        match choice.used_percent {
            Some(p) => format!("{}% used", (p + 0.5).floor()),
            None => "Available".into(),
        }
    };
    format!("{} · {status}", codex_account_badge(&choice.account).1)
}

impl NoopApp {
    fn current_banner(&self) -> Option<Banner> {
        let thread_id = self.selected.as_deref()?;
        let bot = self.sidebar.bot_of_thread(thread_id)?;
        let own_ref = self.sidebar.chat(thread_id).and_then(|c| c.account_ref.clone()).or_else(|| bot.account_ref.clone());
        let accounts = self.settings.accounts.statuses.codex.as_ref().map(|s| s.accounts.as_slice()).unwrap_or_default();
        banner(bot.harness.as_deref(), own_ref.as_deref(), &self.turns, accounts)
    }

    fn banner_state(&mut self) -> &mut BannerUi {
        let banner = &mut self.settings.account.banner;
        if banner.thread_id != self.selected {
            *banner = BannerUi { thread_id: self.selected.clone(), ..Default::default() };
        }
        banner
    }

    pub(crate) fn choose_account(&mut self, account_ref: Option<String>, cx: &mut Context<Self>) {
        self.banner_state().chosen_ref = account_ref;
        cx.notify();
    }

    /// `onContinue`: moves the thread to the account (`thread/resume` with `accountRef`), then
    /// retries the failed prompt.
    fn continue_on_account(&mut self, account_ref: String, prompt: String, cx: &mut Context<Self>) {
        let Some(thread_id) = self.selected.clone() else { return };
        let state = self.banner_state();
        state.busy = true;
        state.error = None;
        let host = self.host.clone();
        cx.notify();
        let task = cx.spawn(async move |this, cx| {
            let moved = host.request("thread/resume", json!({ "threadId": thread_id, "accountRef": account_ref, "idempotencyKey": noop_client::host::unique_id("switch-account") })).await;
            let sent = match moved {
                Ok(_) => match this.update(cx, |this, cx| this.send_task(prompt, Vec::new(), InteractionMode::Default, cx)) {
                    Ok(task) => task.await.then_some(()).ok_or(None),
                    Err(_) => Err(None),
                },
                Err(error) => Err(Some(error.to_string())),
            };
            let _ = this.update(cx, |this, cx| {
                let state = this.banner_state();
                state.busy = false;
                if let Err(error) = sent {
                    // A failed send shows its own error in the composer.
                    state.error = error;
                }
                cx.notify();
            });
        });
        self._tasks.push(task);
    }

    /// `transcriptFooter`'s `ContinueOnAccountBanner`.
    pub(crate) fn render_continue_on_account(&mut self, _window: &mut Window, cx: &mut Context<Self>) -> Option<AnyElement> {
        let banner = self.current_banner()?;
        let t = theme::active(cx);
        let (chosen_ref, busy, error, grid_width) = {
            let state = self.banner_state();
            (state.chosen_ref.clone(), state.busy, state.error.clone(), state.grid_width.clone())
        };
        let chosen = banner.choices.iter().take(banner.selectable).find(|c| Some(&c.account.account_ref) == chosen_ref.as_ref()).cloned();
        let use_dropdown = banner.selectable > MAX_TILES;
        let prompt = banner.prompt.clone();
        let mut card = div()
            .id("continue-on-account")
            .flex()
            .flex_col()
            .gap_3()
            .p_3()
            .rounded(zpx(theme::RADIUS_LG))
            .border_1()
            .border_color(hex(t.line_soft))
            .bg(hex(t.bg_inset))
            .t_xs()
            .child(div().child(if banner.code == "codex_usage_limit" {
                "This chat's Codex account hit its usage limit."
            } else {
                "This chat's Codex account is rate limited."
            }));
        let confirm = |label: &'static str, chosen: &AccountChoice, cx: &mut Context<Self>| {
            let (account_ref, prompt) = (chosen.account.account_ref.clone(), prompt.clone());
            Button::new("continue-on-account-confirm")
                .sm()
                .label(label)
                .disabled(busy || prompt.is_empty())
                .on_click(cx.listener(move |this, _, _, cx| this.continue_on_account(account_ref.clone(), prompt.clone(), cx)))
        };
        if use_dropdown {
            let app = cx.entity().downgrade();
            let choices = banner.choices.clone();
            let chosen_for_menu = chosen.as_ref().map(|c| c.account.account_ref.clone());
            let trigger_content = match &chosen {
                Some(choice) => account_summary(&t, choice),
                None => div().flex_1().text_color(hex(t.muted)).child(format!("Choose one of {} accounts", banner.selectable)).into_any_element(),
            };
            let trigger = div()
                .w_full()
                .min_w_0()
                .flex()
                .flex_row()
                .items_center()
                .gap_2()
                .child(trigger_content)
                .child(div().flex_none().text_color(hex(t.muted)).child(icon("chevron-down").size(zpx(14.))));
            let tc = t;
            let menu = Button::new("continue-on-account-select")
                .outline()
                .h(zpx(44.))
                .w(zpx(340.))
                .px(zpx(10.))
                .bg(hex(t.bg_raised))
                .shadow_none()
                .border_color(hex(if chosen.is_some() { t.coral } else { t.line_soft }))
                .child(trigger)
                .disabled(busy)
                .dropdown_menu(move |mut menu, _, _| {
                    for choice in &choices {
                        let (app, account_ref, row) = (app.clone(), choice.account.account_ref.clone(), choice.clone());
                        // The chosen row is `bg-coral-soft` (no check mark), across the item's 8px padding.
                        let is_chosen = chosen_for_menu.as_ref() == Some(&account_ref);
                        menu = menu.item(
                            PopupMenuItem::element(move |_, _| {
                                div().py_1().mx(-zpx(8.)).px(zpx(8.)).rounded(zpx(theme::RADIUS_SM)).when(is_chosen, |d| d.bg(hexa(tc.coral_soft))).child(account_summary(&tc, &row))
                            })
                                .disabled(choice.exhausted)
                                .on_click(move |_, _, cx| {
                                    let account_ref = account_ref.clone();
                                    let _ = app.update(cx, |this, cx| this.choose_account(Some(account_ref), cx));
                                }),
                        );
                    }
                    menu.min_w(zpx(340.))
                });
            let mut row = div().flex().flex_row().flex_wrap().items_center().gap_2().child(menu);
            if let Some(chosen) = &chosen {
                row = row.child(confirm("Continue", chosen, cx));
            }
            card = card.child(row);
        } else if !banner.choices.is_empty() {
            // `repeat(auto-fill, minmax(220px, 1fr))`: as many 220px+ columns as the measured width holds.
            let (gap, min) = (f32::from(zpx(8.)), f32::from(zpx(220.)));
            let measured = grid_width.get();
            let cols = if measured > 0. { ((measured + gap) / (min + gap)).floor().max(1.) as u16 } else { 3 };
            let measure = gpui::canvas(
                move |bounds, window, _| {
                    let width = f32::from(bounds.size.width);
                    if (width - grid_width.get()).abs() > 0.5 {
                        grid_width.set(width);
                        window.refresh();
                    }
                },
                |_, _, _, _| {},
            )
            .absolute()
            .inset_0();
            let mut grid = div().relative().grid().grid_cols(cols).gap_2().child(measure);
            for choice in &banner.choices {
                let is_chosen = chosen.as_ref().is_some_and(|c| c.account.account_ref == choice.account.account_ref);
                let account_ref = choice.account.account_ref.clone();
                let exhausted = choice.exhausted;
                grid = grid.child(
                    div()
                        .id(SharedString::from(format!("continue-on-account-option-{account_ref}")))
                        .min_w_0()
                        .flex()
                        .items_center()
                        .px_2p5()
                        .py_2()
                        .rounded(zpx(theme::RADIUS_MD))
                        .border_1()
                        .when(exhausted, |d| d.border_color(hex(t.line_soft)).opacity(0.55))
                        .when(!exhausted && is_chosen, |d| d.border_color(hex(t.coral)).bg(hexa(t.coral_soft)))
                        .when(!exhausted && !is_chosen, |d| d.border_color(hex(t.line_soft)).bg(hex(t.bg_raised)).hover(|s| s.border_color(hex(t.line)).bg(hex(t.bg_hover))))
                        .when(busy && !exhausted, |d| d.opacity(0.6))
                        .when(!exhausted && !busy, |d| d.cursor_pointer().on_click(cx.listener(move |this, _, _, cx| this.choose_account(Some(account_ref.clone()), cx))))
                        .child(account_summary(&t, choice)),
                );
            }
            card = card.child(grid);
        }
        if let (false, Some(chosen)) = (use_dropdown, &chosen) {
            card = card.child(
                div()
                    .id("continue-on-account-confirm-row")
                    .flex()
                    .flex_row()
                    .flex_wrap()
                    .items_center()
                    .gap_2()
                    .child(div().flex_1().min_w_0().overflow_hidden().whitespace_nowrap().text_ellipsis().child(format!("Continue on {}?", account_name(&chosen.account))))
                    .child(Button::new("continue-on-account-cancel").ghost().sm().label("Cancel").disabled(busy).on_click(cx.listener(|this, _, _, cx| this.choose_account(None, cx))))
                    .child(confirm("Confirm", chosen, cx)),
            );
        }
        if banner.others == 0 {
            card = card.child(div().text_color(hex(t.muted)).child("No other signed-in Codex account. Sign in to one in Settings → Codex accounts."));
        }
        if let Some(error) = error {
            card = card.child(div().text_color(hex(t.danger)).child(error));
        }
        // `w-[min(720px,calc(100%-64px))] @max-[32rem]/chat:w-[calc(100%-32px)]`.
        let column = crate::transcript_view::chat_column(card).pb_6();
        Some(if self.transcript_ui.narrow { column.px(zpx(16.)) } else { column }.into_any_element())
    }
}

/// `AccountSummary`: initial, name with "This chat", and the badge and quota line.
fn account_summary(t: &Tokens, choice: &AccountChoice) -> AnyElement {
    let name = account_name(&choice.account);
    div()
        .flex()
        .flex_row()
        .flex_1()
        .min_w_0()
        .items_center()
        .gap_2p5()
        .child(
            div()
                .size(zpx(28.))
                .flex_none()
                .rounded_full()
                .flex()
                .items_center()
                .justify_center()
                .text_size(zpx(11.))
                .font_weight(gpui::FontWeight::SEMIBOLD)
                .when(choice.exhausted, |d| d.bg(hex(t.bg_panel)).text_color(hex(t.muted)))
                .when(!choice.exhausted, |d| d.bg(hexa(t.coral_soft)).text_color(hex(t.coral_strong)))
                .child(name.chars().take(1).flat_map(char::to_uppercase).collect::<String>()),
        )
        .child(
            div()
                .flex_1()
                .min_w_0()
                .flex()
                .flex_col()
                .gap_0p5()
                .child(
                    div()
                        .flex()
                        .flex_row()
                        .min_w_0()
                        .items_center()
                        .gap_1p5()
                        .child(div().min_w_0().overflow_hidden().whitespace_nowrap().text_ellipsis().font_weight(gpui::FontWeight::MEDIUM).text_color(hex(t.text)).child(name.clone()))
                        .when(choice.is_own, |d| {
                            d.child(div().flex_none().rounded_full().border_1().border_color(hex(t.line_soft)).px_1p5().text_size(zpx(10.)).text_color(hex(t.muted)).child("This chat"))
                        }),
                )
                .child(div().text_size(zpx(11.)).text_color(hex(t.muted)).child(summary_line(choice))),
        )
        .into_any_element()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::accounts_model::{CodexQuota, QuotaBucket, QuotaWindow};
    use noop_client::protocol::{AgentError, Turn};

    fn account(r: &str, status: &str, used: Option<f64>) -> CodexAccount {
        CodexAccount {
            account_ref: r.into(),
            email: Some(format!("{r}@example.test")),
            status: status.into(),
            kind: "chatgpt".into(),
            plan_type: Some("plus".into()),
            quota: used.map(|u| CodexQuota {
                buckets: vec![QuotaBucket { limit_id: "codex".into(), primary: Some(QuotaWindow { used_percent: u, window_duration_mins: Some(300), resets_at: None }), ..Default::default() }],
                ..Default::default()
            }),
            ..Default::default()
        }
    }

    fn failed(code: &str) -> Turn {
        Turn { turn_id: "t2".into(), status: "failed".into(), items: Vec::new(), usage_reports: Vec::new(), error: Some(AgentError { code: code.into(), message: String::new(), retryable: false }), started_at: None, completed_at: None, duration_ms: None }
    }

    // ContinueOnAccountBanner.tsx: codex bots only, last turn failed on a Codex limit.
    #[test]
    fn banner_gate_matches_ts() {
        let accounts = [account("acct-a", "connected", Some(20.)), account("acct-b", "connected", None)];
        assert!(banner(Some("claude"), Some("acct-a"), &[failed("codex_usage_limit")], &accounts).is_none());
        assert!(banner(Some("codex"), Some("acct-a"), &[failed("other")], &accounts).is_none());
        let b = banner(Some("codex"), Some("acct-a"), &[failed("codex_rate_limit")], &accounts).unwrap();
        // Selectable others first, then this chat's own account, always unavailable.
        assert_eq!(b.choices.iter().map(|c| (c.account.account_ref.as_str(), c.is_own, c.exhausted)).collect::<Vec<_>>(), [("acct-b", false, false), ("acct-a", true, true)]);
        assert_eq!((b.selectable, b.others), (1, 1));
    }

    // `quotaState` and `AccountSummary`: a full window is exhausted; otherwise "N% used" / "Available".
    #[test]
    fn quota_lines_match_ts() {
        assert_eq!(quota_state(&account("a", "connected", Some(100.))), (true, Some(100.), None));
        let choice = |used: Option<f64>| {
            let a = account("a", "connected", used);
            let (exhausted, used_percent, resets_at) = quota_state(&a);
            AccountChoice { account: a, is_own: false, exhausted, used_percent, resets_at }
        };
        assert_eq!(summary_line(&choice(Some(42.4))), "Plus · 42% used");
        assert_eq!(summary_line(&choice(None)), "Plus · Available");
        assert_eq!(summary_line(&choice(Some(100.))), "Plus · Limit reached");
    }

    // `DesktopAuthStatus` and the footer button's label (`name ?? email ?? 'Account'`).
    #[test]
    fn auth_status_parses_main_answer() {
        let status: AuthStatus = serde_json::from_value(json!({ "state": "signedIn", "user": { "email": "me@example.test" }, "message": null })).unwrap();
        assert!(status.signed_in());
        assert_eq!(status.name().or(status.email()), Some("me@example.test"));
        assert_eq!(AuthStatus::default().state, "signedOut");
    }
}
