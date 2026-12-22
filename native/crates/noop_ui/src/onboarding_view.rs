//! Desktop's first-run onboarding (`DesktopOnboarding.tsx`), over the desktop bridge. Desktop main
//! owns the appearance state: the native UI reads it (`desktop:get-appearance`), previews a theme
//! through `desktop:set-appearance-theme`, and finishes only through `desktop:complete-onboarding`.
//! It never writes the onboarding state itself, so a completed profile can never become
//! incomplete. Without the bridge, `render_onboarding_handoff` (settings_view.rs) still hands
//! over to the classic UI.

use crate::theme::TextSize as _;
use crate::scrollbar::Scrollbars as _;
use crate::theme::zpx;
use crate::controls::{Button, Switch};
use std::time::Duration;

use gpui::{
    Animation, AnimationExt as _, AnyElement, Context, InteractiveElement as _, IntoElement, ParentElement as _,
    SharedString, StatefulInteractiveElement as _, Styled as _, Window, div, prelude::FluentBuilder as _, px, relative,
};
use serde::Deserialize;
use serde_json::{Value, json};

use crate::{
    NoopApp,
    accounts_model::LocalAgentSnapshot,
    settings_view::error_text,
    theme::{self, ThemeId, Tokens, hex},
};

/// `DesktopAppearanceStatus`, the fields the native UI reads.
#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct AppearanceStatus {
    pub theme: String,
    pub onboarding_completed: bool,
    pub tour_completed: bool,
    pub managed_agent_ids: Vec<String>,
    pub memory_enabled: bool,
    pub memory_warning: Option<String>,
    pub worker_worktrees: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Step {
    Appearance,
    Agents,
}

/// `DesktopOnboarding`'s state.
pub struct OnboardingUi {
    pub step: Step,
    pub theme: ThemeId,
    pub snapshot: Option<LocalAgentSnapshot>,
    pub managed_agent_ids: Vec<String>,
    pub busy: bool,
    pub error: Option<String>,
    pub memory_enabled: bool,
    /// Bumped on every entry into the agents step; a stale probe answer is dropped (`active`).
    probe: u64,
}

impl OnboardingUi {
    pub fn new(appearance: &AppearanceStatus) -> Self {
        Self {
            step: Step::Appearance,
            theme: ThemeId::parse(&appearance.theme).unwrap_or_default(),
            snapshot: None,
            managed_agent_ids: appearance.managed_agent_ids.clone(),
            busy: false,
            error: None,
            memory_enabled: false,
            probe: 0,
        }
    }
}

/// The theme cards, in the TS order, with their copy.
pub const THEME_CARDS: [(ThemeId, &str, &str); 4] = [
    (ThemeId::Dark, "Dark", "Deep neutral grays for late-night sessions."),
    (ThemeId::Dim, "Dim", "A softer, lighter dark with lower contrast."),
    (ThemeId::Light, "Light", "Clean white surfaces for daytime reading."),
    (ThemeId::Warm, "Warm", "Soft beige paper tones that are easier on the eyes."),
];

/// `--preview-<theme>-canvas | chrome | body | line` and the ink (`tailwind.css`).
fn preview_colors(id: ThemeId) -> (u32, u32, u32, u32, u32) {
    match id {
        ThemeId::Dark => (0x202020, 0x2c2c2c, 0x202020, 0x3f3f3f, 0xf2f2f2),
        ThemeId::Dim => (0x2e2f33, 0x323337, 0x2e2f33, 0x47484d, 0xf2f2f2),
        ThemeId::Light => (0xffffff, 0xf7f7f7, 0xffffff, 0xe9e9e9, 0x1c1e1d),
        ThemeId::Warm => (0xfbfaf7, 0xefece6, 0xf6f4ef, 0xddd8ce, 0x1c1e1d),
    }
}

/// The agents the probe preselects: detected and manageable (`detectedIds`).
pub fn detected_manageable_ids(snapshot: &LocalAgentSnapshot) -> Vec<String> {
    snapshot.agents.iter().filter(|a| a.detected && a.management == "supported").map(|a| a.id.clone()).collect()
}

/// The onboarding switch: adds the agent at the end, or removes it.
pub fn toggle_id(ids: &[String], id: &str) -> Vec<String> {
    if ids.iter().any(|i| i == id) {
        ids.iter().filter(|i| *i != id).cloned().collect()
    } else {
        ids.iter().cloned().chain([id.to_string()]).collect()
    }
}

/// `AI_MEMORY_NOTICE` (`ai-memory-notice.ts`).
pub const AI_MEMORY_NOTICE: &str = "Sessions Noop starts in Claude Code, Codex and Cursor are recorded, and can recall what earlier sessions learned. Noop adds this only to its own sessions. Your Claude Code, Codex and Cursor configuration is not changed, and sessions you start outside Noop are not recorded.";

impl NoopApp {
    /// Reads main's appearance: onboarding shows while it is not completed, the tour while it is
    /// completed and the tour is not. Without an answer, the file check decides as before.
    pub(crate) fn load_appearance(&mut self, cx: &mut Context<Self>) {
        self.ensure_desktop_events(cx);
        let host = self.host.clone();
        let task = cx.spawn(async move |this, cx| {
            let result = host.desktop_invoke("desktop:get-appearance", Vec::new()).await;
            let _ = this.update(cx, |this, cx| {
                match result.ok().and_then(|v| serde_json::from_value::<AppearanceStatus>(v).ok()) {
                    Some(status) => this.apply_appearance(status, cx),
                    None => this.check_onboarding(cx),
                }
                cx.notify();
            });
        });
        self._tasks.push(task);
    }

    /// `platform.appearance` changed (the first read, `desktop:appearance-changed`, or an answer).
    pub(crate) fn apply_appearance(&mut self, status: AppearanceStatus, cx: &mut Context<Self>) {
        if let Some(id) = ThemeId::parse(&status.theme) {
            theme::apply(id, cx);
        }
        if status.onboarding_completed {
            self.onboarding = None;
        } else if self.onboarding.is_none() {
            self.onboarding = Some(OnboardingUi::new(&status));
        }
        self.appearance = Some(status);
    }

    /// `chooseTheme`: previews at once and keeps the preview if saving fails.
    pub fn onboarding_choose_theme(&mut self, id: ThemeId, cx: &mut Context<Self>) {
        let Some(ui) = self.onboarding.as_mut() else { return };
        ui.theme = id;
        theme::apply(id, cx);
        let host = self.host.clone();
        let task = cx.spawn(async move |_, _| {
            let _ = host.desktop_invoke("desktop:set-appearance-theme", vec![json!(id.as_str())]).await;
        });
        self._tasks.push(task);
        cx.notify();
    }

    pub fn onboarding_back(&mut self, cx: &mut Context<Self>) {
        if let Some(ui) = self.onboarding.as_mut() {
            ui.step = Step::Appearance;
        }
        cx.notify();
    }

    /// "Continue": the agents step probes the local CLIs (at least 700 ms of scanning), selects the
    /// detected manageable ones and checks their readiness.
    pub fn onboarding_continue(&mut self, cx: &mut Context<Self>) {
        let Some(ui) = self.onboarding.as_mut() else { return };
        ui.step = Step::Agents;
        ui.snapshot = None;
        ui.probe += 1;
        let probe = ui.probe;
        let host = self.host.clone();
        let task = cx.spawn(async move |this, cx| {
            let started = web_time::Instant::now();
            let result = host.desktop_invoke("desktop:discover-local-agents", vec![json!({ "refresh": true })]).await;
            if result.is_ok() {
                let left = Duration::from_millis(700).saturating_sub(started.elapsed());
                cx.background_executor().timer(left).await;
            }
            let _ = this.update(cx, |this, cx| {
                let Some(ui) = this.onboarding.as_mut().filter(|ui| ui.probe == probe && ui.step == Step::Agents) else { return };
                match result {
                    Ok(value) => {
                        let snapshot: LocalAgentSnapshot = serde_json::from_value(value).unwrap_or_default();
                        let detected = detected_manageable_ids(&snapshot);
                        ui.snapshot = Some(snapshot);
                        ui.managed_agent_ids = detected.clone();
                        if !detected.is_empty() {
                            this.agent_readiness_call("desktop:check-agent-readiness", json!(detected), cx);
                        }
                    }
                    Err(error) => ui.error = Some(error_text(&error, "Could not probe local agents.")),
                }
                cx.notify();
            });
        });
        self._tasks.push(task);
        cx.notify();
    }

    /// `onLocalAgentsChange` while on the agents step: only once the probe answered.
    pub(crate) fn onboarding_local_agents_changed(&mut self, payload: &Value) {
        if let Some(ui) = self.onboarding.as_mut().filter(|ui| ui.step == Step::Agents && ui.snapshot.is_some()) {
            ui.snapshot = serde_json::from_value(payload.clone()).ok().or(ui.snapshot.take());
        }
    }

    pub fn onboarding_toggle_agent(&mut self, id: String, cx: &mut Context<Self>) {
        if let Some(ui) = self.onboarding.as_mut() {
            ui.managed_agent_ids = toggle_id(&ui.managed_agent_ids, &id);
        }
        cx.notify();
    }

    pub fn onboarding_toggle_memory(&mut self, cx: &mut Context<Self>) {
        if let Some(ui) = self.onboarding.as_mut() {
            ui.memory_enabled = !ui.memory_enabled;
        }
        cx.notify();
    }

    /// "Continue to Noop": `completeOnboarding({ theme, managedAgentIds, memoryEnabled })`.
    pub fn onboarding_finish(&mut self, cx: &mut Context<Self>) {
        let Some(ui) = self.onboarding.as_mut() else { return };
        if ui.busy || ui.snapshot.is_none() {
            return;
        }
        ui.busy = true;
        ui.error = None;
        let input = json!({ "theme": ui.theme.as_str(), "managedAgentIds": ui.managed_agent_ids, "memoryEnabled": ui.memory_enabled });
        let host = self.host.clone();
        let task = cx.spawn(async move |this, cx| {
            let result = host.desktop_invoke("desktop:complete-onboarding", vec![input]).await;
            let _ = this.update(cx, |this, cx| {
                match result.and_then(|v| Ok(serde_json::from_value::<AppearanceStatus>(v)?)) {
                    Ok(status) => {
                        this.apply_appearance(status, cx);
                        // `workspace.reconnect()`.
                        this.reconnect_workspace(cx);
                    }
                    Err(error) => {
                        if let Some(ui) = this.onboarding.as_mut() {
                            ui.busy = false;
                            ui.error = Some(error_text(&error, "Could not finish setup."));
                        }
                    }
                }
                cx.notify();
            });
        });
        self._tasks.push(task);
        cx.notify();
    }

    pub(crate) fn render_onboarding(&mut self, window: &mut Window, cx: &mut Context<Self>) -> AnyElement {
        let t = theme::active(cx);
        let Some(ui) = self.onboarding.as_ref() else { return div().into_any_element() };
        let step = ui.step;
        let bar = |on: bool| div().h(zpx(4.)).w(zpx(28.)).rounded_full().bg(hex(if on { t.coral } else { t.line }));
        let heading = |title: &'static str, body: &'static str| {
            div()
                .child(div().mt_2().text_size(zpx(28.)).line_height(relative(1.25)).font_weight(gpui::FontWeight::SEMIBOLD).child(title))
                .child(div().mt_2().max_w(zpx(400.)).text_size(zpx(14.)).line_height(relative(1.625)).text_color(hex(t.text_secondary)).child(body))
        };
        let mut column = div()
            .w_full()
            .max_w(zpx(720.))
            .flex()
            .flex_col()
            .gap(zpx(28.))
            .child(noop_mark(&t))
            .child(div().flex().flex_row().gap_2().child(bar(step == Step::Appearance)).child(bar(step == Step::Agents)));
        match step {
            Step::Appearance => {
                let two = window.viewport_size().width > zpx(720.);
                let mut grid = div().grid().grid_cols(if two { 2 } else { 1 }).gap_3();
                for (id, title, description) in THEME_CARDS {
                    grid = grid.child(theme_card(&t, id, ui.theme == id, title, description, window, cx).on_click(cx.listener(move |this, _, _, cx| this.onboarding_choose_theme(id, cx))));
                }
                column = column
                    .child(heading("Choose how Noop should look", "Pick a theme now. You can change it later in Settings. Local agent work stays on this computer either way."))
                    .child(grid)
                    .child(
                        div().flex().flex_row().justify_end().gap_2().child(
                            Button::new("desktop-onboarding-continue").lg().label("Continue").on_click(cx.listener(|this, _, _, cx| this.onboarding_continue(cx))),
                        ),
                    );
            }
            Step::Agents => {
                let card = || div().rounded(zpx(theme::RADIUS_XL)).border_1().border_color(hex(t.line)).bg(hex(t.bg_raised));
                let detected: Vec<_> = ui.snapshot.as_ref().map(|s| s.agents.iter().filter(|a| a.detected).cloned().collect()).unwrap_or_default();
                let agents = match &ui.snapshot {
                    Some(_) if detected.is_empty() => card()
                        .id("desktop-onboarding-no-agents")
                        .p_4()
                        .t_xs()
                        .text_color(hex(t.muted))
                        .child("No local agent CLIs found. You can add them later in Settings.")
                        .into_any_element(),
                    Some(_) => {
                        let mut list = card().id("desktop-onboarding-agents").max_h(zpx(360.)).overflow_y_scroll();
                        for (ix, agent) in detected.iter().enumerate() {
                            let selected = ui.managed_agent_ids.contains(&agent.id);
                            list = list.child(self.render_local_agent_row(&t, agent, ix > 0, Some(selected), cx));
                        }
                        list.scrollbars().into_any_element()
                    }
                    None => card()
                        .id("desktop-onboarding-scan")
                        .p_4()
                        .flex()
                        .flex_col()
                        .gap_2p5()
                        .child(div().t_xs().font_weight(gpui::FontWeight::SEMIBOLD).child("Scanning local CLIs"))
                        .child(div().t_xs().text_color(hex(t.muted)).child("PATH, login shell, and common install locations."))
                        .child(indeterminate_bar(&t))
                        .into_any_element(),
                };
                let memory = card()
                    .id("desktop-onboarding-memory")
                    .p_4()
                    .flex()
                    .flex_row()
                    .items_start()
                    .justify_between()
                    .gap_4()
                    .child(
                        div()
                            .flex_1()
                            .min_w_0()
                            .flex()
                            .flex_col()
                            .gap_1()
                            .child(div().t_xs().font_weight(gpui::FontWeight::SEMIBOLD).child("Memory"))
                            .child(div().t_xs().line_height(relative(1.625)).text_color(hex(t.muted)).child(AI_MEMORY_NOTICE)),
                    )
                    .child(
                        Switch::new("desktop-onboarding-memory-switch")
                            .checked(ui.memory_enabled)
                            .on_click(cx.listener(|this, _: &bool, _, cx| this.onboarding_toggle_memory(cx))),
                    );
                let error = ui.error.clone().map(|error| {
                    crate::controls::alert(true, None, error, cx)
                });
                let (busy, ready) = (ui.busy, ui.snapshot.is_some());
                column = column
                    .child(heading("Agents on this computer", "Choose which local CLIs Noop should manage."))
                    .child(agents)
                    .child(memory)
                    .children(error)
                    .child(
                        div()
                            .flex()
                            .flex_row()
                            .justify_end()
                            .gap_2()
                            .child(Button::new("desktop-onboarding-back").outline().lg().label("Back").on_click(cx.listener(|this, _, _, cx| this.onboarding_back(cx))))
                            .child(
                                Button::new("desktop-onboarding-finish")
                                    .lg()
                                    .label(if busy { "Saving…" } else { "Continue to Noop" })
                                    .disabled(busy || !ready)
                                    .on_click(cx.listener(|this, _, _, cx| this.onboarding_finish(cx))),
                            ),
                    );
            }
        }
        div()
            .id("desktop-onboarding")
            .size_full()
            .overflow_y_scroll()
            .bg(hex(t.bg_deep))
            .text_color(hex(t.text))
            .px_6()
            .py_8()
            .child(div().min_h_full().flex().items_center().justify_center().child(column))
            .scrollbars()
            .into_any_element()
    }
}

/// `NoopMark size={28} label`: the app mark and "Noop".
fn noop_mark(t: &Tokens) -> AnyElement {
    let mark = div().size(zpx(28.)).flex_none().rounded(zpx(7.)).overflow_hidden();
    #[cfg(not(target_family = "wasm"))]
    let mark = mark.child(gpui::img(noop_mark_image()).size_full());
    #[cfg(target_family = "wasm")]
    let mark = mark.bg(hex(t.coral));
    div()
        .flex()
        .flex_row()
        .items_center()
        .gap_2()
        .child(mark)
        .child(div().t_sm().font_weight(gpui::FontWeight::SEMIBOLD).text_color(hex(t.text)).child("Noop"))
        .into_any_element()
}

/// `assets/noop-mark.png`, only in the desktop build (the browser build has no onboarding).
#[cfg(not(target_family = "wasm"))]
fn noop_mark_image() -> std::sync::Arc<gpui::Image> {
    static BYTES: &[u8] = include_bytes!("../../../../packages/desktop/src/renderer/assets/noop-mark.png");
    std::sync::Arc::new(gpui::Image::from_bytes(gpui::ImageFormat::Png, BYTES.to_vec()))
}

/// `ThemeCard`: the preview (chrome bar with two pills, a 20px rail) and its title and description.
fn theme_card(t: &Tokens, id: ThemeId, selected: bool, title: &'static str, description: &'static str, window: &mut Window, cx: &mut gpui::App) -> gpui::Stateful<gpui::Div> {
    let card_id = SharedString::from(format!("desktop-onboarding-theme-{}", id.as_str()));
    // A `<button>`: focusable by Tab, Enter or Space clicks it, `focus-visible:ring-2 ring-ring/50`.
    let focus = window.use_keyed_state(card_id.clone(), cx, |_, cx| cx.focus_handle()).read(cx).clone();
    let coral = hex(t.coral);
    let selected_ring = gpui::BoxShadow { color: coral, offset: gpui::point(px(0.), px(0.)), blur_radius: px(0.), spread_radius: px(1.), inset: false };
    let focus_ring = gpui::BoxShadow { color: coral.opacity(0.5), offset: gpui::point(px(0.), px(0.)), blur_radius: px(0.), spread_radius: zpx(2.), inset: false };
    let (canvas, chrome, body, line, ink) = preview_colors(id);
    let pill = || div().h(zpx(4.)).w(zpx(28.)).rounded_full().bg(hex(ink).opacity(0.3));
    let preview = div()
        .h(zpx(92.))
        .overflow_hidden()
        .rounded(zpx(theme::RADIUS_LG))
        .border_1()
        .border_color(hex(t.line_soft))
        .bg(hex(canvas))
        .child(div().h(zpx(20.)).flex().flex_row().items_center().gap_1().px_2().border_b_1().border_color(hex(line)).bg(hex(chrome)).child(pill()).child(pill()))
        .child(div().h(zpx(70.)).flex().flex_row().bg(hex(body)).child(div().w(zpx(20.)).h_full().border_r_1().border_color(hex(line)).bg(hex(chrome))));
    div()
        .id(card_id)
        .track_focus(&focus)
        .tab_index(0)
        .min_h(zpx(44.))
        .p_3()
        .flex()
        .flex_col()
        .gap_3()
        .cursor_pointer()
        .rounded(zpx(theme::RADIUS_XL))
        .border_1()
        .border_color(hex(if selected { t.coral } else { t.line }))
        .when(selected, |d| d.shadow(vec![selected_ring.clone()]))
        .focus_visible(move |s| s.shadow(if selected { vec![selected_ring.clone(), focus_ring.clone()] } else { vec![focus_ring.clone()] }))
        .bg(hex(t.bg_raised))
        .hover(|s| s.bg(hex(t.bg_hover)))
        .child(preview)
        .child(
            div()
                .flex()
                .flex_col()
                .gap_0p5()
                .child(div().text_size(zpx(13.)).font_weight(gpui::FontWeight::SEMIBOLD).child(title))
                .child(div().text_size(zpx(11.)).text_color(hex(t.muted)).child(description)),
        )
}

/// The scanning card's `animate-indeterminate` bar: a 40% band sliding from -120% to 280%.
fn indeterminate_bar(t: &Tokens) -> AnyElement {
    let coral = hex(t.coral);
    div()
        .h(zpx(4.))
        .w_full()
        .relative()
        .overflow_hidden()
        .rounded_full()
        .bg(hex(t.line_soft))
        .child(
            div().absolute().top_0().h_full().w(relative(0.4)).rounded_full().bg(coral).with_animation(
                "desktop-onboarding-indeterminate",
                Animation::new(Duration::from_millis(1100)).repeat().with_easing(gpui::ease_in_out),
                |el, delta| el.left(relative(0.4 * (-1.2 + 4.0 * delta))),
            ),
        )
        .into_any_element()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::accounts_model::LocalAgent;

    fn agent(id: &str, detected: bool, management: &str) -> LocalAgent {
        LocalAgent { id: id.into(), name: id.into(), detected, management: management.into(), ..Default::default() }
    }

    // DesktopOnboarding.tsx: the probe selects `agent.detected && agent.management === 'supported'`.
    #[test]
    fn probe_selects_detected_manageable_agents() {
        let snapshot = LocalAgentSnapshot {
            scanning: false,
            agents: vec![agent("codex", true, "supported"), agent("pi", true, "coming-soon"), agent("claude", false, "supported"), agent("cursor", true, "supported")],
        };
        assert_eq!(detected_manageable_ids(&snapshot), ["codex", "cursor"]);
    }

    // DesktopOnboarding.tsx `setManagedAgentIds`: remove when present, else append.
    #[test]
    fn switch_toggles_like_the_ts_updater() {
        let ids = vec!["codex".to_string()];
        assert_eq!(toggle_id(&ids, "cursor"), ["codex", "cursor"]);
        assert_eq!(toggle_id(&["codex".into(), "cursor".into()], "codex"), ["cursor"]);
    }

    // DesktopOnboarding.tsx ThemeCard order and copy; the preview colours are `--preview-*`.
    #[test]
    fn theme_cards_match_ts() {
        let titles: Vec<_> = THEME_CARDS.iter().map(|(id, title, _)| (id.as_str(), *title)).collect();
        assert_eq!(titles, [("dark", "Dark"), ("dim", "Dim"), ("light", "Light"), ("warm", "Warm")]);
        assert_eq!(preview_colors(ThemeId::Warm), (0xfbfaf7, 0xefece6, 0xf6f4ef, 0xddd8ce, 0x1c1e1d));
    }

    // `DesktopAppearanceStatus` as main answers it.
    #[test]
    fn appearance_status_parses_main_answer() {
        let status: AppearanceStatus = serde_json::from_value(json!({
            "theme": "dim", "onboardingCompleted": true, "tourCompleted": false, "managedAgentIds": ["codex"],
            "memoryEnabled": false, "workerWorktrees": true, "nativeUi": true
        }))
        .unwrap();
        assert!(status.onboarding_completed && !status.tour_completed);
        assert_eq!(OnboardingUi::new(&status).theme, ThemeId::Dim);
    }
}
