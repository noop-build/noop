//! The chat composer, ported from `UnifiedChatComposer.tsx` and its parts:
//! `UnifiedComposerToolbar`, `UnifiedPermissionModePicker`, `UnifiedModelOptionPicker`,
//! `UnifiedContextUsageRing`, `UnifiedComposerModeChip`, `UnifiedPromptQueue` and
//! `useSteerChordPreview`, inside `ConversationWorkspace`'s footer.

use crate::theme::TextSize as _;
use crate::scrollbar::Scrollbars as _;
use std::{cell::Cell, rc::Rc, time::Duration};

use gpui::{
    Anchor, AnyElement, AppContext as _, Bounds, ClickEvent, Context, Hsla, InteractiveElement as _,
    IntoElement, KeyDownEvent, ModifiersChangedEvent, MouseButton, MouseDownEvent, ParentElement as _, Pixels,
    SharedString, StatefulInteractiveElement as _, Styled as _, Window, anchored, canvas, deferred, div, point,
    Focusable as _, StyledImage as _, prelude::FluentBuilder as _, px, relative,
};
use gpui_component::{
    input::{Enter, Escape, IndentInline, Input, InputEvent, InputState, MoveDown, MoveUp, OutdentInline, Textarea},
    menu::DropdownMenu as _,
};

use crate::{
    MONO_FONT, NoopApp,
    chat::{Chord, DraggedQueued, Picker, SteerPreview},
    composer_model::{self, FollowUp, InteractionMode, PERMISSION_MODES, PermissionMode, PrimaryAction, SendState},
    controls::Button,
    theme::{self, RADIUS_LG, RADIUS_MD, RADIUS_SM, RADIUS_XL, hex, hexa, zpx},
};

/// `--composer-focus`, the card's border while the field has focus.
pub(crate) fn composer_focus(cx: &gpui::App) -> Hsla {
    hex(match cx.try_global::<theme::ActiveTheme>().map(|t| t.0).unwrap_or_default() {
        theme::ThemeId::Light => 0xc9c9ca,
        theme::ThemeId::Dark => 0x686868,
        theme::ThemeId::Dim => 0x6c6d73,
        theme::ThemeId::Warm => 0xb7b1a6,
    })
}

/// `--text-icon` (`text-ink-icon`).
pub(crate) fn text_icon(cx: &gpui::App) -> Hsla {
    hex(match cx.try_global::<theme::ActiveTheme>().map(|t| t.0).unwrap_or_default() {
        theme::ThemeId::Light => 0x5f6064,
        theme::ThemeId::Dark => 0xbdbdbd,
        theme::ThemeId::Dim => 0xb1b2b6,
        theme::ThemeId::Warm => 0x555a58,
    })
}

/// Records an element's bounds after layout (a popover trigger, the footer).
fn probe(cell: Rc<Cell<Bounds<Pixels>>>) -> impl IntoElement {
    canvas(move |bounds, _, _| cell.set(bounds), |_, _, _, _| {}).absolute().top_0().left_0().size_full()
}

/// A Radix popover's placement: above its trigger (`side="top"`), aligned to the trigger's
/// start or end, `offset` CSS px away. Put it in a wrapper around the trigger.
fn above(content: impl IntoElement, end: bool, offset: f32) -> AnyElement {
    div()
        .absolute()
        .top_0()
        .size_0()
        .map(|d| if end { d.right_0() } else { d.left_0() })
        .child(deferred(
            anchored()
                .anchor(if end { Anchor::BottomRight } else { Anchor::BottomLeft })
                .offset(point(px(0.), -zpx(offset)))
                .snap_to_window_with_margin(zpx(8.))
                .child(content),
        ))
        .into_any_element()
}

/// `PopoverContent` / `DropdownMenuContent`: `rounded-lg border bg-popover shadow-lg`.
fn popover_box(cx: &gpui::App) -> gpui::Div {
    let t = theme::active(cx);
    div()
        .occlude()
        .flex()
        .flex_col()
        .rounded(zpx(RADIUS_LG))
        .border_1()
        .border_color(hex(t.line))
        .bg(hex(t.bg_raised))
        .text_color(hex(t.text))
        .shadow(theme::shadow_lg())
}

/// The segmented radiogroup of the model popover (`rounded-md bg-muted p-0.5`).
fn segment(id: SharedString, label: &str, on: bool, disabled: bool, cx: &gpui::App) -> gpui::Stateful<gpui::Div> {
    let t = theme::active(cx);
    let fg = hex(t.text);
    div()
        .id(id)
        .rounded(zpx(RADIUS_SM))
        .px_2()
        .py_0p5()
        .text_size(zpx(11.))
        .when(on, |d| d.bg(hex(t.bg_canvas)).font_weight(crate::theme::medium()).text_color(fg).shadow(theme::shadow_2xs()))
        .when(!on, |d| d.text_color(hex(t.muted)))
        .when(disabled, |d| d.opacity(0.45))
        .when(!disabled, |d| d.cursor_pointer().when(!on, |d| d.hover(move |s| s.text_color(fg))))
        .child(label.to_string())
}

impl NoopApp {
    /// `ConversationWorkspace`'s footer (`w-[min(720px,calc(100%-64px))] pb-2.5`, `calc(100%-32px)`
    /// under 32rem) with the error and sign-in alerts above it, and in it the composer root
    /// (`data-composer-field`): the `$` / `/` menu, the team notices, the prompt queue and the card.
    pub(crate) fn render_composer(&mut self, window: &mut Window, cx: &mut Context<Self>) -> AnyElement {
        self.sync_placeholder(window, cx);
        self.load_models(cx);
        if !self.chat.composer_ready {
            self.chat.composer_ready = true;
            // `minHeight` 48 / `maxHeight` 192 at `text-sm leading-relaxed` (22.75px) with `py-1.5`.
            self.composer.update(cx, |state, cx| state.set_auto_grow(1, 8, cx));
        }
        let state = self.send_state(cx);
        let focused = self.composer.read(cx).focus_handle(cx).is_focused(window);
        if self.chat.chord != Chord::Up && (!focused || !window.is_window_active()) {
            self.chat.chord = Chord::Up;
        }
        let preview = self.steer_preview(&state, cx);
        let t = theme::active(cx);
        let blocked = self.blocked();

        let mut root = div().relative().w_full().flex().flex_col();
        root = root.children(self.render_suggestions(cx));
        root = root.children(self.render_member_requests(window, cx));
        root = root.children(self.render_team_notices(cx));
        root = root.children(self.render_queue(preview == Some(SteerPreview::SteerQueued), cx));

        // A flex box: in block layout the textarea's negative top margin would collapse through it.
        let textarea = div()
            .flex()
            .flex_col()
            .min_h(zpx(48.))
            .capture_action(cx.listener(|this, action: &Enter, window, cx| this.on_enter(action, window, cx)))
            .capture_action(cx.listener(|this, _: &Escape, window, cx| this.on_escape(window, cx)))
            .capture_action(cx.listener(|this, _: &MoveUp, window, cx| this.on_arrow(true, window, cx)))
            .capture_action(cx.listener(|this, _: &MoveDown, window, cx| this.on_arrow(false, window, cx)))
            .capture_action(cx.listener(|this, _: &IndentInline, window, cx| this.on_tab(false, window, cx)))
            .capture_action(cx.listener(|this, _: &OutdentInline, window, cx| this.on_tab(true, window, cx)))
            .on_key_down(cx.listener(|this, event: &KeyDownEvent, window, cx| this.on_key_down(event, window, cx)))
            .child(self.composer_textarea(blocked, cx));

        let toolbar = self.render_composer_toolbar(&state, preview, window, cx);
        let primary = hex(t.coral);
        let card = div()
            .id("composer-card")
            .w_full()
            .rounded(zpx(RADIUS_XL))
            .border_1()
            .border_color(if focused { composer_focus(cx) } else { hex(t.line_composer) })
            .bg(hex(t.bg_composer))
            .p_1p5()
            .shadow_xs()
            .when(blocked, |d| d.opacity(0.65))
            .children(self.render_attachments(cx))
            .child(textarea)
            .child(toolbar);
        #[cfg(not(target_family = "wasm"))]
        let card = card
            .drag_over::<gpui::ExternalPaths>(move |s, _, _, _| {
                s.border_color(primary).shadow(vec![gpui::BoxShadow::new(px(0.), px(0.), primary.opacity(0.2)).spread_radius(zpx(2.))])
            })
            .on_drop(cx.listener(|this, paths: &gpui::ExternalPaths, _, cx| this.add_paths(paths.paths().to_vec(), cx)));
        #[cfg(target_family = "wasm")]
        let _ = primary;
        root = root.child(card).children(self.tour_probe("composer"));

        let pad = zpx(16.);
        let column = |child: AnyElement| div().w_full().child(div().w_full().max_w(zpx(720.)).mx_auto().child(child));
        div()
            .relative()
            .w_full()
            .flex_none()
            .flex()
            .flex_col()
            .children(self.render_error(cx).map(|e| column(div().mb_2().child(e).into_any_element()).px(pad)))
            .children(self.render_credential_alert(cx).map(|e| column(div().mb(zpx(10.)).child(e).into_any_element()).px(pad)))
            .child(column(div().pb(zpx(10.)).child(root).into_any_element()).px(pad))
            .into_any_element()
    }

    /// The warning alert while the harness needs a sign-in (`credentialRequired`).
    fn render_credential_alert(&self, cx: &mut Context<Self>) -> Option<AnyElement> {
        if !self.credential_required() {
            return None;
        }
        let t = theme::active(cx);
        let (title, description) = match self.harness().as_deref() {
            Some("codex") => (
                "Sign in to Codex.",
                "Run `codex login` in a terminal to use your own Codex account, then choose Check again in Settings.",
            ),
            Some("claude") => ("Sign in to Claude Code.", "Sign in with Claude or add an Anthropic API key in Settings."),
            _ => ("Sign in to Noop.", "Sign in to Noop in Settings to run Cloud Sandbox agents."),
        };
        Some(
            div()
                .flex()
                .flex_row()
                .flex_wrap()
                .items_center()
                .justify_between()
                .gap_4()
                .px_4()
                .py_3()
                .rounded(zpx(RADIUS_LG))
                .border_1()
                .border_color(hexa(t.amber_border))
                .bg(hexa(t.amber_soft))
                .text_color(hex(t.text))
                .child(
                    div()
                        .flex()
                        .flex_col()
                        .gap_1()
                        .child(div().t_xs().font_weight(gpui::FontWeight::SEMIBOLD).child(title))
                        .child(div().max_w(zpx(620.)).text_size(zpx(11.)).line_height(relative(1.625)).text_color(hex(t.text_secondary)).child(description)),
                )
                .child(
                    Button::new("credential-open-settings")
                        .outline()
                        .sm()
                        .label("Open Settings")
                        .on_click(cx.listener(|this, _, _, cx| this.open_settings(cx))),
                )
                .into_any_element(),
        )
    }

    /// The `$` skill menu or the `/` command menu (`mb-1.5 max-h-56 rounded-xl border bg-popover p-1 shadow-lg`).
    fn render_suggestions(&mut self, cx: &mut Context<Self>) -> Option<AnyElement> {
        let skills = self.skill_items(cx);
        let commands = if skills.is_empty() { self.slash_matches(cx) } else { Vec::new() };
        let n = skills.len().max(commands.len());
        if n == 0 {
            return None;
        }
        let t = theme::active(cx);
        let active_ix = self.chat.slash_ix.min(n - 1);
        let accent = self.chat_accent(cx);
        let (hover, muted) = (hex(t.bg_hover), hex(t.muted));
        let row = |id: SharedString| div().id(id).rounded(zpx(RADIUS_LG)).px(zpx(10.)).py_1p5().t_xs().cursor_pointer();
        let description = |text: String| {
            div().ml_auto().min_w_0().overflow_hidden().whitespace_nowrap().text_ellipsis().text_size(zpx(11.)).text_color(muted).child(text)
        };
        let mut list = div()
            .id("composer-suggestions")
            .track_scroll(&self.chat.suggest_scroll)
            .mb_1p5()
            .max_h(zpx(224.))
            .overflow_y_scroll()
            .rounded(zpx(RADIUS_XL))
            .border_1()
            .border_color(hex(t.line))
            .bg(hex(t.bg_raised))
            .p_1()
            .shadow(theme::shadow_lg())
            .flex()
            .flex_col();
        for (ix, skill) in skills.into_iter().enumerate() {
            let on = ix == active_ix;
            let picked = skill.clone();
            list = list.child(
                row(SharedString::from(format!("skill-{}", skill.slug)))
                    .flex()
                    .flex_row()
                    .items_center()
                    .gap_2()
                    .when(on, |d| d.bg(accent.opacity(0.14)))
                    .when(!on, |d| d.hover(move |s| s.bg(accent.opacity(0.08))))
                    .child(crate::assets::icon("skill").size(zpx(14.)).text_color(accent))
                    .child(div().min_w_0().overflow_hidden().whitespace_nowrap().text_ellipsis().font_weight(crate::theme::medium()).child(skill.slug.clone()))
                    .when(!skill.description.is_empty(), |d| d.child(description(skill.description.clone())))
                    .on_mouse_down(MouseButton::Left, |_, window, _| window.prevent_default())
                    .on_click(cx.listener(move |this, _, window, cx| this.pick_skill(picked.clone(), window, cx))),
            );
        }
        for (ix, command) in commands.into_iter().enumerate() {
            let on = ix == active_ix;
            let picked = command.clone();
            list = list.child(
                row(SharedString::from(format!("slash-{}", command.id)))
                    .flex()
                    .flex_row()
                    .items_baseline()
                    .justify_between()
                    .gap_3()
                    .when(on, |d| d.bg(hover))
                    .when(!on, |d| d.hover(move |s| s.bg(hover.opacity(0.6))))
                    .child(div().flex_none().font_family(MONO_FONT).font_weight(crate::theme::medium()).child(command.command.clone()))
                    .child(description(command.description.clone()))
                    .on_mouse_down(MouseButton::Left, |_, window, _| window.prevent_default())
                    .on_click(cx.listener(move |this, _, window, cx| this.execute_slash(picked.clone(), window, cx))),
            );
        }
        Some(list.scrollbars_tracked(&self.chat.suggest_scroll).into_any_element())
    }

    /// The chat's accent (`--chat-accent`), else the primary.
    pub(crate) fn chat_accent(&self, cx: &gpui::App) -> Hsla {
        self.selected.as_deref().map(|id| hex(crate::sidebar::chat_accent(id).2)).unwrap_or(hex(theme::active(cx).coral))
    }

    /// `UnifiedPromptQueue`: a tab on top of the card (`mx-2 max-h-60 rounded-t-xl border border-b-0
    /// bg-muted/70 px-2.5 py-1`, rows divided).
    fn render_queue(&mut self, highlight_head: bool, cx: &mut Context<Self>) -> Option<AnyElement> {
        if self.chat.queue.is_empty() {
            return None;
        }
        let t = theme::active(cx);
        let (muted, fg, hover, line_soft) = (hex(t.muted), hex(t.text), hex(t.bg_hover), hex(t.line_soft));
        let n = self.chat.queue.len();
        let active = self.is_active();
        let send_hidden = active && !self.can_steer();
        let disabled = self.blocked();
        let mut list = div()
            .id("composer-queue")
            .mx_2()
            .max_h(zpx(240.))
            .overflow_y_scroll()
            .rounded_t(zpx(RADIUS_XL))
            .border_1()
            .border_b_0()
            .border_color(hex(t.line_composer))
            .bg(hex(t.bg_panel).opacity(0.7))
            .px(zpx(10.))
            .py_1()
            .flex()
            .flex_col();
        let icon_button = |id: String| {
            div()
                .id(SharedString::from(id))
                .flex_none()
                .p_1p5()
                .rounded(zpx(RADIUS_MD))
                .text_color(muted)
                .cursor_pointer()
                .hover(move |s| s.bg(hover).text_color(fg))
        };
        for (ix, item) in self.chat.queue.iter().enumerate() {
            let id = item.id.clone();
            let long = item.text.chars().count() > 140 || item.text.contains('\n');
            let expanded = self.chat.expanded_queued.contains(&id);
            let head = ix == 0 && highlight_head;
            let lead = if n > 1 {
                div()
                    .id(SharedString::from(format!("queued-grip-{id}")))
                    .flex_none()
                    .text_color(muted)
                    .cursor_grab()
                    .child(crate::assets::icon("grip-vertical").size(zpx(14.)))
                    .tooltip(|window, cx| gpui_component::tooltip::Tooltip::new("Drag to reorder").build(window, cx))
                    .on_drag(DraggedQueued { id: id.clone(), text: item.text.lines().next().unwrap_or("").to_string() }, |d, _, _, cx| {
                        cx.new(|_| d.clone())
                    })
                    .into_any_element()
            } else {
                crate::assets::icon("list-end").size(zpx(14.)).flex_none().text_color(muted).into_any_element()
            };
            let thumbs: Vec<_> = item.attachments.iter().filter_map(|a| self.chat.images.get(&a.id).cloned()).collect();
            let text = item.text.clone();
            let mut line = div()
                .flex()
                .flex_row()
                .min_w_0()
                .items_center()
                .gap_2()
                .child(lead)
                .when(!thumbs.is_empty(), |d| {
                    d.child(div().flex().flex_row().flex_none().max_w(zpx(96.)).gap_1().overflow_hidden().children(thumbs.into_iter().map(|image| {
                        gpui::img(image).size(zpx(28.)).flex_none().rounded(zpx(RADIUS_MD)).border_1().border_color(hex(t.line)).object_fit(gpui::ObjectFit::Cover)
                    })))
                })
                .child(
                    div()
                        .id(SharedString::from(format!("queued-text-{id}")))
                        .flex_1()
                        .min_w_0()
                        .overflow_hidden()
                        .whitespace_nowrap()
                        .text_ellipsis()
                        .t_sm()
                        .text_color(fg)
                        .child(text.clone())
                        .tooltip(move |window, cx| gpui_component::tooltip::Tooltip::new(text.clone()).build(window, cx)),
                );
            if long {
                let id = id.clone();
                line = line.child(
                    icon_button(format!("queued-expand-{id}"))
                        .p_1()
                        .child(crate::assets::icon(if expanded { "chevron-up" } else { "chevron-down" }).size(zpx(14.)))
                        .on_click(cx.listener(move |this, _, _, cx| {
                            if !this.chat.expanded_queued.remove(&id) {
                                this.chat.expanded_queued.insert(id.clone());
                            }
                            cx.notify();
                        })),
                );
            }
            if !send_hidden {
                let id = id.clone();
                let title = if active { "Submit without interrupting the model" } else { "Send this message now" };
                line = line.child(
                    div()
                        .id(SharedString::from(format!("queued-send-{id}")))
                        .flex()
                        .flex_row()
                        .flex_none()
                        .items_center()
                        .gap_1()
                        .rounded(zpx(RADIUS_MD))
                        .px_1p5()
                        .py_1()
                        .t_xs()
                        .text_color(muted)
                        .child(crate::assets::icon(if active { "corner-down-right" } else { "send" }).size(zpx(if active { 14. } else { 12. })))
                        .child(if active { "Steer" } else { "Send now" })
                        .tooltip(move |window, cx| gpui_component::tooltip::Tooltip::new(title).build(window, cx))
                        .when(disabled, |d| d.opacity(0.4))
                        .when(!disabled, |d| {
                            d.cursor_pointer()
                                .hover(move |s| s.bg(hover).text_color(fg))
                                .on_click(cx.listener(move |this, _, _, cx| this.send_queued_now(id.clone(), cx)))
                        }),
                );
            }
            let del = id.clone();
            line = line.child(
                icon_button(format!("queued-delete-{id}"))
                    .child(crate::assets::icon("trash-2").size(zpx(14.)))
                    .tooltip(|window, cx| gpui_component::tooltip::Tooltip::new("Delete").build(window, cx))
                    .on_click(cx.listener(move |this, _, _, cx| this.remove_queued(&del, cx))),
            );
            let (app, menu_id) = (cx.entity().downgrade(), id.clone());
            line = line.child(
                Button::new(SharedString::from(format!("queued-more-{id}")))
                    .ghost()
                    .icon_sm()
                    .size(zpx(26.))
                    .icon(crate::assets::icon("ellipsis"))
                    .icon_size(14.)
                    .dropdown_menu_with_anchor(Anchor::TopRight, move |menu, _, _| {
                        let item = |label: &str, name: &'static str, disabled: bool, run: fn(&mut NoopApp, &str, &mut Window, &mut Context<NoopApp>)| {
                            let (app, id) = (app.clone(), menu_id.clone());
                            crate::controls::menu_item(label.to_string()).icon(crate::assets::icon(name)).disabled(disabled).on_click(move |_, window, cx| {
                                let _ = app.update(cx, |this, cx| run(this, &id, window, cx));
                            })
                        };
                        menu.item(item("Edit message", "pencil", false, |this, id, window, cx| this.edit_queued(id, window, cx)))
                            .item(item("Move up", "arrow-up", ix == 0, |this, id, _, cx| this.move_queued(id, -1, cx)))
                            .item(item("Move down", "arrow-down", ix + 1 == n, |this, id, _, cx| this.move_queued(id, 1, cx)))
                            .item(item("Cancel queuing", "list-x", false, |this, id, _, cx| this.remove_queued(id, cx)))
                    }),
            );
            let target = id.clone();
            let accent_line = hex(t.coral);
            let row = div()
                .id(SharedString::from(format!("queued-row-{id}")))
                .py_1p5()
                .t_xs()
                .when(ix > 0, |d| d.border_t_1().border_color(line_soft))
                .when(head, |d| d.rounded(zpx(RADIUS_MD)).bg(hover).px_1p5())
                .child(line)
                .when(expanded, |d| {
                    d.child(
                        div()
                            .id(SharedString::from(format!("queued-full-{id}")))
                            .mt_1p5()
                            .max_h(zpx(192.))
                            .overflow_y_scroll()
                            .pl(zpx(22.))
                            .t_xs()
                            .line_height(relative(1.625))
                            .text_color(fg)
                            .child(item.text.clone())
                            .scrollbars(),
                    )
                })
                .drag_over::<DraggedQueued>(move |s, _, _, _| s.border_t_2().border_color(accent_line))
                .on_drop(cx.listener(move |this, d: &DraggedQueued, _, cx| this.reorder_queued(&d.id, &target, cx)));
            list = list.child(row);
        }
        Some(list.scrollbars().into_any_element())
    }

    /// The attachments inside the card (`mb-1.5 flex flex-wrap gap-2 px-1.5 pt-1.5`): 56px image
    /// thumbnails with their `#N`, file cards, and a round X on the corner of each.
    fn render_attachments(&self, cx: &mut Context<Self>) -> Option<AnyElement> {
        if self.chat.attachments.is_empty() {
            return None;
        }
        let t = theme::active(cx);
        let (line, bg, hover, fg) = (hex(t.line), hex(t.bg_canvas), hex(t.bg_hover), hex(t.text));
        let mut row = div().mb_1p5().flex().flex_row().flex_wrap().gap_2().px_1p5().pt_1p5();
        for (ix, att) in self.chat.attachments.iter().enumerate() {
            let id = att.id.clone();
            let remove = div()
                .id(SharedString::from(format!("attachment-remove-{id}")))
                .absolute()
                .top(-zpx(6.))
                .right(-zpx(6.))
                .size(zpx(16.))
                .flex()
                .items_center()
                .justify_center()
                .rounded_full()
                .border_1()
                .border_color(line)
                .bg(bg)
                .shadow_xs()
                .text_color(fg)
                .cursor_pointer()
                .hover(move |s| s.bg(hover))
                .child(crate::assets::icon("close").size(zpx(12.)))
                .on_click(cx.listener(move |this, _, _, cx| {
                    this.chat.attachments.retain(|a| a.id != id);
                    cx.notify();
                }));
            let item = match self.chat.images.get(&att.id).filter(|_| att.is_image()) {
                Some(image) => div()
                    .relative()
                    .size(zpx(56.))
                    .flex_none()
                    .child(
                        div()
                            .size_full()
                            .overflow_hidden()
                            .rounded(zpx(RADIUS_MD))
                            .border_1()
                            .border_color(line)
                            .bg(bg)
                            .child(gpui::img(image.clone()).size_full().object_fit(gpui::ObjectFit::Cover)),
                    )
                    .child(
                        div()
                            .absolute()
                            .bottom(zpx(2.))
                            .left(zpx(2.))
                            .rounded_full()
                            .bg(bg.opacity(0.85))
                            .px_1()
                            .text_size(zpx(10.))
                            .font_weight(crate::theme::medium())
                            .text_color(fg)
                            .child(format!("#{}", ix + 1)),
                    ),
                None => div()
                    .relative()
                    .h(zpx(48.))
                    .max_w(zpx(208.))
                    .flex()
                    .flex_row()
                    .items_center()
                    .gap_2()
                    .rounded(zpx(RADIUS_MD))
                    .border_1()
                    .border_color(line)
                    .bg(bg)
                    .pl(zpx(10.))
                    .pr(zpx(24.))
                    .t_xs()
                    .child(crate::assets::icon("file-text").size(zpx(16.)).flex_none())
                    .child(div().min_w_0().overflow_hidden().whitespace_nowrap().text_ellipsis().child(att.name.clone())),
            };
            row = row.child(item.child(remove));
        }
        Some(row.into_any_element())
    }

    /// The textarea: skill references drawn as tokens; pasted images and files become attachments.
    fn composer_textarea(&self, blocked: bool, cx: &mut Context<Self>) -> AnyElement {
        let accent = self.chat_accent(cx);
        // `draftTextClassName`: `px-2 py-1.5 text-sm leading-relaxed`. A multi-line gpui-component
        // input pads its editor by 10/8pt itself and sets its own size and leading; the margins
        // take that padding back to the TS one.
        let textarea = Textarea::new(&self.composer)
            .appearance(false)
            .disabled(blocked)
            .text_size(zpx(14.))
            .line_height(gpui::relative(1.625))
            .mx(zpx(8.) - px(10.))
            .my(zpx(6.) - px(8.))
            .token(move |token, _, _| {
            div()
                .h(token.line_height())
                .flex()
                .flex_row()
                .items_center()
                .gap(zpx(2.))
                .text_color(accent)
                .child(crate::assets::icon("skill").size(zpx(14. * 0.72)))
                .child(token.token().text().clone())
        });
        #[cfg(not(target_family = "wasm"))]
        let textarea = {
            let this = cx.entity().downgrade();
            textarea.on_paste(move |item, _, cx| {
                let mut images: Vec<(String, Vec<u8>)> = Vec::new();
                let mut paths: Vec<std::path::PathBuf> = Vec::new();
                for entry in item.entries() {
                    match entry {
                        gpui::ClipboardEntry::Image(image) => {
                            let ext = match image.format {
                                gpui::ImageFormat::Png => "png",
                                gpui::ImageFormat::Jpeg => "jpg",
                                gpui::ImageFormat::Gif => "gif",
                                gpui::ImageFormat::Webp => "webp",
                                gpui::ImageFormat::Bmp => "bmp",
                                gpui::ImageFormat::Tiff => "tiff",
                                _ => continue,
                            };
                            images.push((format!("pasted-image.{ext}"), image.bytes.clone()));
                        }
                        gpui::ClipboardEntry::ExternalPaths(external) => paths.extend(external.paths().iter().cloned()),
                        _ => {}
                    }
                }
                if images.is_empty() && paths.is_empty() {
                    return false;
                }
                let _ = this.update(cx, |this, cx| {
                    for (name, bytes) in images {
                        this.add_attachment(name, bytes, cx);
                    }
                    this.add_paths(paths, cx);
                });
                true
            })
        };
        textarea.into_any_element()
    }

    // ---- steer chord (`useSteerChordPreview`) ----

    fn chord_enabled(&self, state: &SendState) -> bool {
        state.alternate_send.is_some() || (state.chord_steers_head && self.steer_head_available())
    }

    /// The preview while the chord is held: what the primary button would do instead.
    fn steer_preview(&self, state: &SendState, cx: &gpui::App) -> Option<SteerPreview> {
        if self.chat.chord != Chord::Held || self.picker_len_for_preview(cx) {
            return None;
        }
        if state.has_draft {
            state.alternate_send.map(|f| if f == FollowUp::Steer { SteerPreview::Steer } else { SteerPreview::Queue })
        } else if state.chord_steers_head && self.steer_head_available() {
            Some(SteerPreview::SteerQueued)
        } else {
            None
        }
    }

    fn picker_len_for_preview(&self, cx: &gpui::App) -> bool {
        !self.skill_items(cx).is_empty() || !self.slash_matches(cx).is_empty()
    }

    /// Cmd (macOS) or Ctrl held alone for 150ms shows the preview; anything else releases it.
    fn on_chord_modifiers(&mut self, event: &ModifiersChangedEvent, window: &mut Window, cx: &mut Context<Self>) {
        let m = &event.modifiers;
        let alone = if cfg!(target_os = "macos") {
            m.platform && !m.control && !m.alt && !m.shift && !m.function
        } else {
            m.control && !m.platform && !m.alt && !m.shift && !m.function
        };
        if !alone {
            self.release_chord(cx);
            return;
        }
        let state = self.send_state(cx);
        if self.chat.chord != Chord::Up || !self.chord_enabled(&state) {
            return;
        }
        self.chat.chord = Chord::Down;
        cx.spawn_in(window, async move |this, cx| {
            cx.background_executor().timer(Duration::from_millis(150)).await;
            let _ = this.update_in(cx, |this, window, cx| {
                if this.chat.chord == Chord::Down {
                    this.chat.chord = if window.is_window_active() { Chord::Held } else { Chord::Up };
                    cx.notify();
                }
            });
        })
        .detach();
    }

    pub(crate) fn release_chord(&mut self, cx: &mut Context<Self>) {
        if self.chat.chord != Chord::Up {
            self.chat.chord = Chord::Up;
            cx.notify();
        }
    }

    // ---- toolbar (`UnifiedComposerToolbar`) ----

    fn render_composer_toolbar(&mut self, state: &SendState, preview: Option<SteerPreview>, window: &mut Window, cx: &mut Context<Self>) -> AnyElement {
        let (primary, primary_w) = self.render_primary(state, preview, window, cx);
        let controls = self.toolbar_controls(window);
        let open_more = self.chat.more_open;
        let active_ctl = self.chat.picker.map(|p| match p {
            Picker::Permission => Ctl::Permission,
            Picker::Model => Ctl::Model,
            Picker::Context => Ctl::Context,
        });
        // A picker opened from the More popover is not the row's control.
        let active_ctl = active_ctl.filter(|c| !self.chat.toolbar_hidden.contains(c));
        let (compact, hidden) = toolbar_layout(&controls, primary_w, open_more, active_ctl, self.chat.toolbar_width.get());
        self.chat.toolbar_hidden = hidden.clone();
        let show_more = !hidden.is_empty() || open_more;
        let mut left = div().flex().flex_row().gap_0p5().items_center().flex_shrink_0();
        let mut right = div().ml_auto().flex().flex_row().gap_1p5().items_center().flex_shrink_0();
        for c in controls.iter().filter(|c| !hidden.contains(&c.ctl)) {
            let el = self.toolbar_control(c.ctl, compact, window, cx);
            if c.left { left = left.child(el) } else { right = right.child(el) }
        }
        if show_more {
            left = left.child(self.render_more(window, cx));
        }
        right = right.child(primary);
        // The row's width, measured after layout for the next frame's fit.
        let measure = {
            let (width, entity) = (self.chat.toolbar_width.clone(), cx.entity_id());
            canvas(
                move |bounds, _, cx| {
                    let w = f32::from(bounds.size.width);
                    if width.replace(w) != w {
                        cx.notify(entity);
                    }
                },
                |_, _, _, _| {},
            )
            .absolute()
            .top_0()
            .left_0()
            .size_full()
        };
        let muted = hex(theme::active(cx).muted);
        div()
            .px_0p5()
            .pt_0p5()
            .child(
                div()
                    .relative()
                    .w_full()
                    .flex()
                    .flex_row()
                    .justify_between()
                    .items_center()
                    .gap_2()
                    .text_color(muted)
                    .on_modifiers_changed(cx.listener(|this, event: &ModifiersChangedEvent, window, cx| this.on_chord_modifiers(event, window, cx)))
                    .child(measure)
                    .child(left)
                    .child(right),
            )
            .into_any_element()
    }

    /// The primary button (Save, Stop, Steer, Queue or Send; the chord's preview while held)
    /// and its width.
    fn render_primary(&mut self, state: &SendState, preview: Option<SteerPreview>, window: &mut Window, cx: &mut Context<Self>) -> (AnyElement, f32) {
        let accent = self.chat_accent(cx);
        let editing = self.chat.editing_queued.is_some();
        let disabled = state.send_button_disabled;
        let pill_w = |label: &str, window: &mut Window| f32::from(zpx(12. + 14. + 6. + 12.)) + text_width(window, label, crate::theme::medium(), 0.75);
        let pill = |id: &'static str, icon: &'static str, label: &'static str| {
            Button::new(id)
                .sm()
                .h(zpx(32.))
                .px_3()
                .gap_1p5()
                .rounded_full()
                .t_xs()
                .icon(crate::assets::icon(icon))
                .icon_size(14.)
                .label(label)
        };
        if let Some(preview) = preview.filter(|p| !editing && (*p == SteerPreview::SteerQueued || !disabled)) {
            let (icon, label) = match preview {
                SteerPreview::Queue => ("list-end", "Queue"),
                SteerPreview::Steer => ("corner-down-right", "Steer"),
                SteerPreview::SteerQueued => ("corner-down-right", "Steer queued"),
            };
            let w = pill_w(label, window);
            let button = pill("composer-steer-preview", icon, label).on_click(cx.listener(move |this, event: &ClickEvent, window, cx| {
                if event.click_count() > 1 {
                    return;
                }
                this.chat.chord = Chord::Up;
                if preview == SteerPreview::SteerQueued { this.steer_head(cx) } else { this.trigger_send(true, window, cx) }
            }));
            return (button.into_any_element(), w);
        }
        let stops = state.stops;
        let on_click = cx.listener(move |this, event: &ClickEvent, window, cx| {
            // A double click's second press must not hit Stop after Send flips to it.
            if event.click_count() > 1 {
                return;
            }
            if stops { this.stop(cx) } else { this.trigger_send(false, window, cx) }
        });
        let (button, w) = match state.primary_action {
            PrimaryAction::Save => (
                Button::new("composer-submit").sm().icon(crate::assets::icon("save")).icon_size(14.).label("Save").disabled(disabled).on_click(on_click),
                f32::from(zpx(10. + 14. + 6. + 10.)) + text_width(window, "Save", crate::theme::medium(), 0.75),
            ),
            PrimaryAction::Stop => (
                Button::new("composer-submit")
                    .secondary()
                    .icon_md()
                    .rounded_full()
                    .icon(crate::assets::icon("square-fill"))
                    .icon_size(14.)
                    .disabled(disabled)
                    .on_click(on_click),
                f32::from(zpx(32.)),
            ),
            PrimaryAction::Steer | PrimaryAction::Queue => {
                let steer = state.primary_action == PrimaryAction::Steer;
                let label = if steer { "Steer" } else { "Queue" };
                (
                    pill("composer-submit", if steer { "corner-down-right" } else { "list-end" }, label)
                        .bg(accent)
                        .text_color(gpui::white())
                        .hover(move |s| s.bg(accent.opacity(0.9)))
                        .disabled(disabled)
                        .on_click(on_click),
                    pill_w(label, window),
                )
            }
            PrimaryAction::Send => (
                Button::new("composer-submit")
                    .icon_md()
                    .rounded_full()
                    .bg(accent)
                    .text_color(gpui::white())
                    .hover(move |s| s.bg(accent.opacity(0.9)))
                    .icon(crate::assets::icon("arrow-up"))
                    .icon_size(16.)
                    .disabled(disabled)
                    .on_click(on_click),
                f32::from(zpx(32.)),
            ),
        };
        // `sendHint` is the primary button's tooltip.
        let hint = state.send_blocked_reason.clone().or_else(|| match (state.stops, state.alternate_send) {
            (false, Some(FollowUp::Steer)) => Some(format!("{} to steer", chord_label())),
            (false, Some(FollowUp::Queue)) => Some(format!("{} to queue", chord_label())),
            _ => None,
        });
        let el = match hint {
            Some(hint) => div()
                .id("composer-submit-hint")
                .flex_none()
                .child(button)
                .tooltip(move |window, cx| gpui_component::tooltip::Tooltip::new(hint.clone()).build(window, cx))
                .into_any_element(),
            None => button.into_any_element(),
        };
        (el, w)
    }

    /// The toolbar's controls (`leftControls`, `rightControls`) with their widths, full and
    /// compact, in window points.
    fn toolbar_controls(&self, window: &mut Window) -> Vec<ToolbarCtl> {
        let z = |v: f32| f32::from(zpx(v));
        let mut out = Vec::new();
        #[cfg(not(target_family = "wasm"))]
        out.push(ToolbarCtl { ctl: Ctl::Attach, left: true, priority: Some(6), full: z(28.), compact: z(28.) });
        let permission = z(8. + 14. + 6. + 4. + 12. + 8.) + text_width(window, self.chat.permission.label(), gpui::FontWeight::NORMAL, 0.75);
        out.push(ToolbarCtl { ctl: Ctl::Permission, left: true, priority: Some(5), full: permission.min(z(176.)), compact: z(8. + 14. + 8.) });
        if self.chat.mode != InteractionMode::Default {
            let label = if self.chat.mode == InteractionMode::Plan { "Plan" } else { "Goal" };
            let full = z(8. + 14. + 4. + 8.) + text_width(window, label, crate::theme::medium(), 0.75);
            out.push(ToolbarCtl { ctl: Ctl::Mode, left: true, priority: Some(4), full, compact: z(8. + 14. + 8.) });
        }
        if let Some(model) = self.shown_model() {
            let mut full = z(8. + 13. + 6. + 6. + 12. + 8.) + text_width(window, &model.label, crate::theme::medium(), 0.75);
            if let Some(effort) = self.shown_effort() {
                full += z(6.) + text_width(window, effort, gpui::FontWeight::NORMAL, 0.75);
            }
            out.push(ToolbarCtl { ctl: Ctl::Model, left: false, priority: None, full: full.min(z(256.)), compact: z(30.) });
        }
        if self.context_summary().is_some() {
            out.push(ToolbarCtl { ctl: Ctl::Context, left: false, priority: Some(0), full: z(28.), compact: z(28.) });
        }
        out.push(ToolbarCtl { ctl: Ctl::Dictation, left: false, priority: Some(2), full: z(28.), compact: z(28.) });
        if self.chat.editing_queued.is_some() {
            let full = z(20.) + text_width(window, "Cancel", crate::theme::medium(), 0.75);
            out.push(ToolbarCtl { ctl: Ctl::Cancel, left: false, priority: Some(3), full, compact: full });
        }
        out
    }

    /// The model trigger's effort label (`effortLabel`).
    fn shown_effort(&self) -> Option<&'static str> {
        let harness = self.harness().unwrap_or_default();
        let value = self.current_effort()?;
        composer_model::effort_options(&harness)?.iter().find(|(v, _)| *v == value).map(|(_, label)| *label)
    }

    /// Opens a picker, or closes it when it is open (a trigger toggles its popover).
    fn toggle_picker(&mut self, picker: Picker, window: &mut Window, cx: &mut Context<Self>) {
        if self.chat.picker == Some(picker) {
            self.close_picker(window, cx);
            return;
        }
        self.chat.picker = Some(picker);
        if picker == Picker::Model {
            if let Some(query) = &self.chat.model_query {
                query.update(cx, |q, cx| q.focus(window, cx));
            }
        }
        cx.notify();
    }

    /// An outside press closes the open picker, unless it is on the picker's own trigger.
    fn close_on_outside(&mut self, event: &MouseDownEvent, window: &mut Window, cx: &mut Context<Self>) {
        if self.chat.picker.is_some() && !self.chat.picker_trigger.get().contains(&event.position) {
            self.close_picker(window, cx);
        }
    }

    /// One toolbar control; `compact` shows its icon without the label.
    fn toolbar_control(&mut self, ctl: Ctl, compact: bool, window: &mut Window, cx: &mut Context<Self>) -> AnyElement {
        let t = theme::active(cx);
        let (muted, fg, hover) = (hex(t.muted), hex(t.text), hex(t.bg_hover));
        let blocked = self.blocked();
        let chevron = || crate::assets::icon("chevron-down").size(zpx(12.)).flex_none().opacity(0.7);
        match ctl {
            Ctl::Attach => Button::new("composer-attach")
                .ghost()
                .icon_sm()
                .icon(crate::assets::icon("plus"))
                .icon_size(16.)
                .tooltip("Attach file")
                .disabled(blocked)
                .on_click(cx.listener(|this, _, _, cx| {
                    #[cfg(not(target_family = "wasm"))]
                    this.pick_files(cx);
                    #[cfg(target_family = "wasm")]
                    let _ = (this, cx);
                }))
                .into_any_element(),
            // `UnifiedComposerModeChip`: the mode's icon, an X while hovered; click leaves the mode.
            Ctl::Mode => {
                let plan = self.chat.mode == InteractionMode::Plan;
                let (label, icon, tip) = if plan { ("Plan", "pencil-ruler", "Exit plan mode") } else { ("Goal", "target", "Exit goal mode") };
                let bg = hex(t.bg_hover);
                div()
                    .id("composer-mode-chip")
                    .group("composer-mode-chip")
                    .flex()
                    .flex_row()
                    .flex_none()
                    .items_center()
                    .gap_1()
                    .h(zpx(24.))
                    .px_2()
                    .rounded(zpx(RADIUS_SM))
                    .border_1()
                    .border_color(hex(t.line_soft))
                    .bg(bg)
                    .t_xs()
                    .font_weight(crate::theme::medium())
                    .text_color(fg)
                    .child(div().group_hover("composer-mode-chip", |s| s.invisible()).child(crate::assets::icon(icon).size(zpx(14.))))
                    .child(
                        div()
                            .absolute()
                            .left(zpx(7.))
                            .invisible()
                            .group_hover("composer-mode-chip", |s| s.visible())
                            .child(crate::assets::icon("close").size(zpx(14.))),
                    )
                    .when(!compact, |d| d.child(label))
                    .tooltip(move |window, cx| gpui_component::tooltip::Tooltip::new(tip).build(window, cx))
                    .when(blocked, |d| d.opacity(0.5))
                    .when(!blocked, |d| {
                        d.cursor_pointer().hover(move |s| s.bg(bg.opacity(0.8))).on_click(cx.listener(|this, _, window, cx| {
                            this.chat.mode = InteractionMode::Default;
                            this.focus_composer(window, cx);
                            cx.notify();
                        }))
                    })
                    .into_any_element()
            }
            // `UnifiedPermissionModePicker`: the mode's icon and label (full access in the warning
            // colour) and a chevron; the menu opens above.
            Ctl::Permission => {
                let permission = self.chat.permission;
                let color = if permission == PermissionMode::FullAccess { hex(t.amber) } else { muted };
                let open = self.chat.picker == Some(Picker::Permission);
                let trigger = Button::new("composer-permission")
                    .ghost()
                    .xs()
                    .max_w(zpx(176.))
                    .min_w_0()
                    .gap_1()
                    .t_xs()
                    .font_weight(gpui::FontWeight::NORMAL)
                    .hover(move |s| s.text_color(fg))
                    .tooltip("Permissions")
                    .disabled(blocked)
                    .child(
                        div()
                            .flex()
                            .flex_row()
                            .min_w_0()
                            .items_center()
                            .gap_1p5()
                            .text_color(color)
                            .child(crate::assets::icon(permission_icon(permission)).size(zpx(14.)).flex_none())
                            .when(!compact, |d| d.child(div().min_w_0().overflow_hidden().whitespace_nowrap().text_ellipsis().child(permission.label()))),
                    )
                    .when(!compact, |d| d.child(chevron()))
                    .on_click(cx.listener(|this, _, window, cx| this.toggle_picker(Picker::Permission, window, cx)));
                div()
                    .relative()
                    .flex_none()
                    .min_w_0()
                    .child(trigger)
                    .when(open, |d| d.child(probe(self.chat.picker_trigger.clone())).child(above(self.render_permission_menu(cx), false, 6.)))
                    .into_any_element()
            }
            // `UnifiedModelOptionPicker`: harness mark, model (foreground), effort (muted), chevron;
            // compact, the sliders icon.
            Ctl::Model => {
                let harness = self.harness().unwrap_or_default();
                let label = self.shown_model().map(|m| m.label.clone()).unwrap_or_default();
                let open = self.chat.picker == Some(Picker::Model);
                let trigger = Button::new("composer-model")
                    .ghost()
                    .xs()
                    .max_w(zpx(256.))
                    .min_w_0()
                    .gap_1p5()
                    .px_2()
                    .t_xs()
                    .font_weight(gpui::FontWeight::NORMAL)
                    .hover(move |s| s.text_color(fg))
                    .map(|b| {
                        if compact {
                            b.child(crate::assets::icon("sliders-horizontal").size(zpx(14.)))
                        } else {
                            b.child(
                                div()
                                    .flex()
                                    .flex_row()
                                    .min_w_0()
                                    .items_center()
                                    .gap_1p5()
                                    .child(div().flex_none().child(crate::assets::harness_mark(&harness, 13., fg, hex(t.bg_panel))))
                                    .child(div().min_w_0().overflow_hidden().whitespace_nowrap().text_ellipsis().font_weight(crate::theme::medium()).text_color(fg).child(label))
                                    .children(self.shown_effort().map(|e| div().flex_none().text_color(muted).child(e)))
                                    .child(chevron()),
                            )
                        }
                    })
                    .on_click(cx.listener(|this, _, window, cx| this.toggle_picker(Picker::Model, window, cx)));
                let popover = open.then(|| self.render_model_popover(window, cx));
                div()
                    .relative()
                    .flex_none()
                    .min_w_0()
                    .child(trigger)
                    .when_some(popover, |d, popover| d.child(probe(self.chat.picker_trigger.clone())).child(above(popover, true, 8.)))
                    .into_any_element()
            }
            // `UnifiedContextUsageRing`: a 16px ring in a 28px button; hover (150ms) or a click opens
            // its card, leaving (100ms) or a right click closes it.
            Ctl::Context => {
                let summary = self.context_summary();
                let percentage = summary.as_ref().map_or(0, |s| s.percentage);
                let critical = percentage >= 90;
                let open = self.chat.picker == Some(Picker::Context);
                let ring_color = if critical { hex(t.danger) } else { muted };
                let trigger = div()
                    .id("composer-context")
                    .size(zpx(28.))
                    .flex()
                    .flex_none()
                    .items_center()
                    .justify_center()
                    .rounded(zpx(RADIUS_MD))
                    .cursor_pointer()
                    .text_color(ring_color)
                    .hover(move |s| if critical { s.bg(hover) } else { s.bg(hover).text_color(fg) })
                    .child(context_ring(percentage as f32))
                    .on_mouse_down(MouseButton::Left, |_, window, _| window.prevent_default())
                    .on_click(cx.listener(|this, _, _, cx| {
                        this.chat.picker = Some(Picker::Context);
                        cx.notify();
                    }));
                let card = open.then(|| self.render_context_card(cx));
                div()
                    .id("composer-context-wrap")
                    .relative()
                    .flex()
                    .flex_none()
                    .child(trigger)
                    .on_hover(cx.listener(|this, hovered: &bool, _, cx| this.context_hover(*hovered, cx)))
                    .on_mouse_down(MouseButton::Right, cx.listener(|this, _, _, cx| {
                        if this.chat.picker == Some(Picker::Context) {
                            this.chat.picker = None;
                            cx.notify();
                        }
                    }))
                    .when_some(card, |d, card| d.child(probe(self.chat.picker_trigger.clone())).child(above(card, true, 8.)))
                    .into_any_element()
            }
            // The dictation button (`size="icon-sm"`, ghost; secondary with the chat accent at 14%
            // and a filled square while dictating). Handy records and pastes the text.
            Ctl::Dictation => {
                let dictating = self.chat.dictating;
                let disabled = !self.chat.dictation_available || blocked;
                let accent = self.chat_accent(cx);
                let label = if dictating { "Stop dictation" } else { "Start dictation" };
                div()
                    .id("composer-dictate-button")
                    .size(zpx(28.))
                    .flex()
                    .flex_none()
                    .items_center()
                    .justify_center()
                    .rounded(zpx(RADIUS_MD))
                    .when(dictating, |d| d.border_1().border_color(hex(t.line_soft)).bg(accent.opacity(0.14)).text_color(accent))
                    .when(!dictating, |d| d.text_color(muted))
                    .child(if dictating {
                        crate::assets::icon("square-fill").size(zpx(14.))
                    } else {
                        crate::assets::icon("mic").size(zpx(16.))
                    })
                    .when(disabled, |d| d.opacity(0.5))
                    .when(!disabled, |d| {
                        d.cursor_pointer()
                            .when(!dictating, |d| d.hover(move |s| s.bg(hover).text_color(fg)))
                            .on_mouse_down(MouseButton::Left, |_, window, _| window.prevent_default())
                            .on_click(cx.listener(|this, _, window, cx| this.toggle_dictation(window, cx)))
                    })
                    .tooltip(move |window, cx| gpui_component::tooltip::Tooltip::new(label).build(window, cx))
                    .into_any_element()
            }
            Ctl::Cancel => Button::new("composer-edit-cancel")
                .ghost()
                .sm()
                .label("Cancel")
                .on_click(cx.listener(|this, _, window, cx| this.cancel_edit(window, cx)))
                .into_any_element(),
        }
    }

    /// The context card's hover: open after 150ms over the ring or card, close 100ms after leaving.
    fn context_hover(&mut self, hovered: bool, cx: &mut Context<Self>) {
        self.chat.context_hover += 1;
        let generation = self.chat.context_hover;
        cx.spawn(async move |this, cx| {
            cx.background_executor().timer(Duration::from_millis(if hovered { 150 } else { 100 })).await;
            let _ = this.update(cx, |this, cx| {
                if this.chat.context_hover != generation {
                    return;
                }
                if hovered {
                    if this.chat.picker.is_none() {
                        this.chat.picker = Some(Picker::Context);
                    }
                } else if this.chat.picker == Some(Picker::Context) {
                    this.chat.picker = None;
                }
                cx.notify();
            });
        })
        .detach();
    }

    /// The "More chat controls" trigger and its popover (`w-64`): the hidden controls in full.
    fn render_more(&mut self, window: &mut Window, cx: &mut Context<Self>) -> AnyElement {
        let trigger = Button::new("composer-more")
            .ghost()
            .icon_xs()
            .icon(crate::assets::icon("ellipsis"))
            .icon_size(16.)
            .on_click(cx.listener(|this, _, window, cx| {
                this.chat.more_open = !this.chat.more_open;
                if !this.chat.more_open {
                    this.focus_composer(window, cx);
                }
                cx.notify();
            }));
        let open = self.chat.more_open;
        let content = open.then(|| {
            let mut column = popover_box(cx)
                .w(zpx(256.))
                .p_2()
                .gap_1p5()
                .on_mouse_down_out(cx.listener(|this, event: &MouseDownEvent, window, cx| {
                    if this.chat.picker.is_none() && !this.chat.more_trigger.get().contains(&event.position) {
                        this.chat.more_open = false;
                        this.focus_composer(window, cx);
                        cx.notify();
                    }
                }));
            for ctl in self.chat.toolbar_hidden.clone() {
                column = column.child(div().flex().items_center().child(self.toolbar_control(ctl, false, window, cx)));
            }
            column
        });
        div()
            .relative()
            .flex_none()
            .child(trigger)
            .when_some(content, |d, content| d.child(probe(self.chat.more_trigger.clone())).child(above(content, false, 6.)))
            .into_any_element()
    }

    /// The permission menu (`w-72` radio items: name, description, check at the top right).
    fn render_permission_menu(&self, cx: &mut Context<Self>) -> AnyElement {
        let t = theme::active(cx);
        let (muted, hover, amber) = (hex(t.muted), hex(t.bg_hover), hex(t.amber));
        let agent = self.harness();
        let mut menu = popover_box(cx)
            .w(zpx(288.))
            .p_1()
            .on_mouse_down_out(cx.listener(|this, event: &MouseDownEvent, window, cx| this.close_on_outside(event, window, cx)))
            .on_key_down(cx.listener(|this, event: &KeyDownEvent, window, cx| {
                if event.keystroke.key == "escape" {
                    this.close_picker(window, cx);
                }
            }));
        let disabled = self.blocked();
        for mode in PERMISSION_MODES {
            let on = mode == self.chat.permission;
            let color = if mode == PermissionMode::FullAccess { amber } else { hex(t.text) };
            menu = menu.child(
                div()
                    .id(SharedString::from(format!("permission-{}", mode.as_str())))
                    .relative()
                    .flex()
                    .flex_row()
                    .items_start()
                    .gap_2()
                    .rounded(zpx(RADIUS_MD))
                    .py_1p5()
                    .pl_2()
                    .pr(zpx(28.))
                    .t_xs()
                    .when(disabled, |d| d.opacity(0.5))
                    .when(!disabled, |d| {
                        d.cursor_pointer().hover(move |s| s.bg(hover)).on_click(cx.listener(move |this, _, window, cx| {
                            this.set_permission(mode, cx);
                            this.close_picker(window, cx);
                        }))
                    })
                    .child(
                        div()
                            .min_w_0()
                            .py_0p5()
                            .child(
                                div()
                                    .flex()
                                    .flex_row()
                                    .items_center()
                                    .gap_1p5()
                                    .text_color(color)
                                    .child(crate::assets::icon(permission_icon(mode)).size(zpx(14.)).flex_none())
                                    .child(mode.label()),
                            )
                            .child(
                                div()
                                    .mt_0p5()
                                    .text_size(zpx(11.))
                                    .line_height(relative(1.375))
                                    .font_weight(gpui::FontWeight::NORMAL)
                                    .text_color(muted)
                                    .child(mode.description(agent.as_deref())),
                            ),
                    )
                    .when(on, |d| d.child(div().absolute().top_2().right_2().child(crate::assets::icon("check").size(zpx(14.))))),
            );
        }
        menu.into_any_element()
    }

    /// The model popover (`w-84 p-0`): search (more than four models), the grouped rows, then the
    /// Effort and Mode rows.
    fn render_model_popover(&mut self, window: &mut Window, cx: &mut Context<Self>) -> AnyElement {
        let t = theme::active(cx);
        let (muted, fg, hover, line_soft) = (hex(t.muted), hex(t.text), hex(t.bg_hover), hex(t.line_soft));
        let disabled = self.blocked();
        let many = self.model_choices().len() > 4;
        if many && self.chat.model_query.is_none() {
            let query = cx.new(|cx| InputState::new(window, cx).placeholder("Search models…"));
            cx.subscribe(&query, |_, _, event: &InputEvent, cx| {
                if matches!(event, InputEvent::Change) {
                    cx.notify();
                }
            })
            .detach();
            query.update(cx, |q, cx| q.focus(window, cx));
            self.chat.model_query = Some(query);
        }
        let query = self.chat.model_query.as_ref().map(|q| q.read(cx).value().to_string()).unwrap_or_default();
        let shown = self.shown_model().map(|m| m.id.clone());
        let mut popover = popover_box(cx)
            .w(zpx(336.))
            .overflow_hidden()
            .on_mouse_down_out(cx.listener(|this, event: &MouseDownEvent, window, cx| this.close_on_outside(event, window, cx)))
            .on_key_down(cx.listener(|this, event: &KeyDownEvent, window, cx| {
                if event.keystroke.key == "escape" {
                    cx.stop_propagation();
                    this.close_picker(window, cx);
                }
            }));
        if many {
            if let Some(field) = &self.chat.model_query {
                popover = popover.child(
                    div()
                        .flex()
                        .flex_row()
                        .items_center()
                        .gap_2()
                        .border_b_1()
                        .border_color(line_soft)
                        .px_3()
                        .py_2()
                        .child(crate::assets::icon("search").size(zpx(14.)).flex_none().text_color(muted))
                        .child(div().flex_1().min_w_0().t_xs().child(Input::new(field).appearance(false).t_xs())),
                );
            }
        }
        let filtered = composer_model::filter_models(self.model_choices(), &query);
        let mut list = div().id("model-list").max_h(zpx(224.)).overflow_y_scroll().p_1().flex().flex_col().gap_0p5();
        if filtered.is_empty() {
            list = list.child(div().px_3().py_4().text_center().t_xs().text_color(muted).child("No models match your search."));
        }
        for (group, choices) in composer_model::group_model_choices(&filtered) {
            if let Some(group) = group {
                list = list.child(div().px(zpx(10.)).pt_1p5().pb_0p5().text_size(zpx(11.)).font_weight(crate::theme::medium()).text_color(muted).child(group));
            }
            for model in choices {
                let current = shown.as_deref() == Some(model.id.as_str());
                let id = model.id.clone();
                let badges = composer_model::model_capability_badges(model);
                list = list.child(
                    div()
                        .id(SharedString::from(format!("model-{}", model.id)))
                        .flex()
                        .flex_row()
                        .items_center()
                        .gap_2()
                        .min_h(zpx(32.))
                        .rounded(zpx(RADIUS_MD))
                        .px(zpx(10.))
                        .py_1p5()
                        .t_xs()
                        .when(current, |d| d.bg(hover.opacity(0.6)).font_weight(crate::theme::medium()))
                        .when(disabled, |d| d.opacity(0.45))
                        .when(!disabled, |d| {
                            d.cursor_pointer().hover(move |s| s.bg(hover)).on_click(cx.listener(move |this, _, _, cx| {
                                if !current {
                                    this.pick_model(id.clone(), cx);
                                }
                            }))
                        })
                        .child(div().flex_1().min_w_0().overflow_hidden().whitespace_nowrap().text_ellipsis().text_color(fg).child(model.label.clone()))
                        .when(model.is_default, |d| d.child(div().flex_none().text_size(zpx(10.)).text_color(muted).child("Default")))
                        .when(!badges.is_empty(), |d| {
                            d.child(div().flex().flex_row().flex_none().items_center().gap_1().text_color(muted).children(badges.into_iter().map(|(key, label, title)| {
                                let el = match key {
                                    "context" => div()
                                        .rounded(zpx(RADIUS_SM))
                                        .bg(hex(t.bg_panel))
                                        .px_1()
                                        .py(px(1.))
                                        .text_size(zpx(10.))
                                        .line_height(zpx(16.))
                                        .font_features(theme::tabular_nums())
                                        .child(label),
                                    _ => div()
                                        .size(zpx(16.))
                                        .flex()
                                        .items_center()
                                        .justify_center()
                                        .child(crate::assets::icon(match key {
                                            "reasoning" => "brain",
                                            "images" => "eye",
                                            _ => "wrench",
                                        })
                                        .size(zpx(12.))),
                                };
                                el.id(SharedString::from(format!("model-{}-{key}", model.id)))
                                    .tooltip(move |window, cx| gpui_component::tooltip::Tooltip::new(title.clone()).build(window, cx))
                            })))
                        })
                        .child(div().size(zpx(14.)).flex_none().when(current, |d| d.child(crate::assets::icon("check").size(zpx(14.)).text_color(fg)))),
                );
            }
        }
        popover = popover.child(list.scrollbars());

        // The Effort and Mode rows (`space-y-1.5 border-t p-2`).
        let harness = self.harness().unwrap_or_default();
        let mut bottom = div().flex().flex_col().gap_1p5().border_t_1().border_color(line_soft).p_2();
        let row = |label: &'static str| div().flex().flex_row().items_center().justify_between().gap_2().px_1().child(div().t_xs().text_color(muted).child(label));
        let group = || div().flex().flex_row().items_center().gap_0p5().rounded(zpx(RADIUS_MD)).bg(hex(t.bg_panel)).p_0p5();
        if let (Some(options), Some(current)) = (composer_model::effort_options(&harness), self.current_effort()) {
            let mut efforts = group();
            for (value, label) in options {
                efforts = efforts.child(
                    segment(SharedString::from(format!("effort-{value}")), label, current == value, false, cx)
                        .tooltip(move |window, cx| gpui_component::tooltip::Tooltip::new(label).build(window, cx))
                        .on_click(cx.listener(move |this, _, window, cx| this.pick_effort(value, window, cx))),
                );
            }
            bottom = bottom.child(row("Effort").child(efforts));
        }
        let mut modes = group();
        let mut options = vec![(InteractionMode::Default, "Build"), (InteractionMode::Plan, "Plan")];
        if self.supports_goal() {
            options.push((InteractionMode::Goal, "Goal"));
        }
        for (mode, label) in options {
            modes = modes.child(
                segment(SharedString::from(format!("mode-{label}")), label, self.chat.mode == mode, disabled, cx).when(!disabled, |d| {
                    d.on_click(cx.listener(move |this, _, window, cx| {
                        this.chat.mode = mode;
                        this.close_picker(window, cx);
                    }))
                }),
            );
        }
        bottom = bottom.child(row("Mode").child(modes));
        popover.child(bottom).into_any_element()
    }

    /// The context card (`w-72 p-4`): "Context" and `used/window`, the bar, the rows, the note.
    fn render_context_card(&self, cx: &mut Context<Self>) -> AnyElement {
        let t = theme::active(cx);
        let (muted, fg) = (hex(t.muted), hex(t.text));
        let Some(summary) = self.context_summary() else { return div().into_any_element() };
        let filled = (summary.percentage.clamp(0, 100) as f32) / 100.;
        popover_box(cx)
            .id("composer-context-card")
            .w(zpx(288.))
            .p_4()
            .on_hover(cx.listener(|this, hovered: &bool, _, cx| this.context_hover(*hovered, cx)))
            .on_mouse_down_out(cx.listener(|this, event: &MouseDownEvent, window, cx| this.close_on_outside(event, window, cx)))
            .child(
                div()
                    .flex()
                    .flex_row()
                    .items_baseline()
                    .justify_between()
                    .gap_3()
                    .t_sm()
                    .child(div().font_weight(crate::theme::medium()).text_color(fg).child("Context"))
                    .child(div().font_features(theme::tabular_nums()).text_color(muted).child(format!(
                        "{}/{}",
                        composer_model::format_context_token_count(summary.used_tokens),
                        composer_model::format_context_token_count(summary.window_tokens)
                    ))),
            )
            .child(
                div()
                    .mt_2()
                    .h(zpx(6.))
                    .w_full()
                    .rounded_full()
                    .overflow_hidden()
                    .bg(hex(t.bg_hover))
                    .child(div().h_full().w(relative(filled)).bg(hex(t.coral))),
            )
            .when(!summary.rows.is_empty(), |d| {
                d.child(div().mt_3().flex().flex_col().gap_1().t_xs().children(summary.rows.iter().map(|row| {
                    div()
                        .flex()
                        .flex_row()
                        .items_baseline()
                        .justify_between()
                        .gap_3()
                        .child(div().min_w_0().overflow_hidden().whitespace_nowrap().text_ellipsis().text_color(fg).child(row.name))
                        .child(div().flex_none().font_features(theme::tabular_nums()).text_color(muted).child(format!("{}%", row.percentage)))
                })))
            })
            .when(summary.estimated, |d| d.child(div().mt_3().text_size(zpx(11.)).text_color(muted).child("Estimated from the last response.")))
            .into_any_element()
    }
}

fn permission_icon(mode: PermissionMode) -> &'static str {
    match mode {
        PermissionMode::AcceptEdits => "file-pen-line",
        PermissionMode::Auto => "shield-check",
        PermissionMode::FullAccess => "shield-alert",
        PermissionMode::Ask => "hand",
    }
}

/// `UnifiedContextUsageRing`'s ring: 16px, 2px stroke with round caps, a 25% track and the used
/// arc clockwise from the top, in the current text colour.
fn context_ring(percentage: f32) -> AnyElement {
    div()
        .size(zpx(16.))
        .child(
            canvas(
                |_, _, _| {},
                move |bounds, _, window, cx| {
                    let color = window.text_style().color;
                    let _ = cx;
                    let center = bounds.center();
                    let stroke = zpx(2.);
                    let radius = zpx(7.);
                    let arc = |from: f32, to: f32| {
                        let mut path = gpui::PathBuilder::stroke(stroke);
                        let steps = ((to - from) * 96.).ceil().max(1.) as usize;
                        for i in 0..=steps {
                            let angle = (from + (to - from) * i as f32 / steps as f32) * std::f32::consts::TAU - std::f32::consts::FRAC_PI_2;
                            let p = point(center.x + radius * angle.cos(), center.y + radius * angle.sin());
                            if i == 0 { path.move_to(p) } else { path.line_to(p) }
                        }
                        path.build().ok()
                    };
                    if let Some(track) = arc(0., 1.) {
                        window.paint_path(track, color.opacity(0.25));
                    }
                    let used = (percentage / 100.).clamp(0., 1.);
                    if used > 0. {
                        if let Some(path) = arc(0., used) {
                            window.paint_path(path, color);
                        }
                        // `strokeLinecap="round"`: a dot on each end of the arc.
                        for end in [0., used] {
                            let angle = end * std::f32::consts::TAU - std::f32::consts::FRAC_PI_2;
                            let c = point(center.x + radius * angle.cos(), center.y + radius * angle.sin());
                            let r = stroke / 2.;
                            window.paint_quad(gpui::fill(Bounds::new(point(c.x - r, c.y - r), gpui::size(stroke, stroke)), color).corner_radii(r));
                        }
                    }
                },
            )
            .size_full(),
        )
        .into_any_element()
}

/// `getSubmitChordShortcutLabel`.
fn chord_label() -> &'static str {
    if cfg!(target_os = "macos") { "⌘⏎" } else { "Ctrl+Enter" }
}

/// A composer toolbar control (`UnifiedComposerControl.id`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Ctl {
    Attach,
    Mode,
    Permission,
    Model,
    Context,
    Dictation,
    Cancel,
}

/// A toolbar control's side, `priority` (lower collapses first; `None` stays) and widths.
#[derive(Clone, Copy, Debug)]
pub struct ToolbarCtl {
    pub ctl: Ctl,
    pub left: bool,
    pub priority: Option<u8>,
    pub full: f32,
    pub compact: f32,
}

/// `UnifiedComposerToolbar`'s `measure`: (compact, hidden) for a row `width` wide (0: not laid
/// out yet, everything shows). Compact first; then the lowest priorities hide, the open
/// picker's control last.
pub fn toolbar_layout(controls: &[ToolbarCtl], primary: f32, open: bool, active: Option<Ctl>, width: f32) -> (bool, Vec<Ctl>) {
    if width <= 0. {
        return (false, Vec::new());
    }
    let z = |v: f32| f32::from(zpx(v));
    let (left_gap, right_gap, group_gap, more_w) = (z(2.), z(6.), z(8.), z(24.));
    let required = |compact: bool, hidden: &[Ctl]| {
        let shown = || controls.iter().filter(|c| !hidden.contains(&c.ctl));
        let leading = shown().filter(|c| c.left).count();
        let trailing = shown().filter(|c| !c.left).count();
        let more = !hidden.is_empty() || open;
        shown().map(|c| if compact { c.compact } else { c.full }).sum::<f32>()
            + primary
            + if more { more_w } else { 0. }
            + (leading + more as usize).saturating_sub(1) as f32 * left_gap
            + trailing as f32 * right_gap
            + if leading > 0 || more { group_gap } else { 0. }
    };
    if required(false, &[]) <= width {
        return (false, Vec::new());
    }
    let mut hidden = Vec::new();
    let mut candidates: Vec<&ToolbarCtl> = controls.iter().filter(|c| c.priority.is_some() && Some(c.ctl) != active).collect();
    candidates.sort_by_key(|c| c.priority);
    for c in candidates {
        if required(true, &hidden) <= width {
            break;
        }
        hidden.push(c.ctl);
    }
    (true, hidden)
}

/// The width of `text` in the UI font at `rem` rems, in window points.
fn text_width(window: &mut Window, text: &str, weight: gpui::FontWeight, rem: f32) -> f32 {
    let font = gpui::Font { weight, ..gpui::font(crate::ui_font()) };
    let size = window.rem_size() * rem;
    let run = gpui::TextRun { len: text.len(), font, color: gpui::black(), background_color: None, underline: None, strikethrough: None };
    f32::from(window.text_system().layout_line(text, size, &[run], None).width)
}

#[cfg(test)]
mod toolbar_tests {
    use super::*;

    fn ctl(ctl: Ctl, left: bool, priority: Option<u8>, full: f32, compact: f32) -> ToolbarCtl {
        ToolbarCtl { ctl, left, priority, full, compact }
    }

    #[test]
    fn toolbar_collapses_labels_then_hides_lowest_priority() {
        let controls = [
            ctl(Ctl::Attach, true, Some(6), 30., 30.),
            ctl(Ctl::Permission, true, Some(5), 160., 33.),
            ctl(Ctl::Model, false, None, 160., 33.),
            ctl(Ctl::Context, false, Some(0), 30., 30.),
        ];
        assert_eq!(toolbar_layout(&controls, 35., false, None, 0.), (false, vec![]));
        assert_eq!(toolbar_layout(&controls, 35., false, None, 600.), (false, vec![]));
        assert_eq!(toolbar_layout(&controls, 35., false, None, 300.), (true, vec![]));
        assert_eq!(toolbar_layout(&controls, 35., false, None, 180.), (true, vec![Ctl::Context]));
        // The open picker's control stays in the row.
        assert_eq!(toolbar_layout(&controls, 35., false, Some(Ctl::Context), 180.), (true, vec![Ctl::Permission]));
    }

    #[test]
    fn toolbar_hides_dictation_after_context_and_before_permission() {
        // `rightControls` order: model, context, dictation (priority 2).
        let controls = [
            ctl(Ctl::Attach, true, Some(6), 30., 30.),
            ctl(Ctl::Permission, true, Some(5), 160., 33.),
            ctl(Ctl::Model, false, None, 160., 33.),
            ctl(Ctl::Context, false, Some(0), 30., 30.),
            ctl(Ctl::Dictation, false, Some(2), 28., 28.),
        ];
        assert_eq!(toolbar_layout(&controls, 35., false, None, 300.), (true, vec![]));
        assert_eq!(toolbar_layout(&controls, 35., false, None, 215.), (true, vec![Ctl::Context]));
        assert_eq!(toolbar_layout(&controls, 35., false, None, 200.), (true, vec![Ctl::Context, Ctl::Dictation]));
        assert_eq!(toolbar_layout(&controls, 35., false, None, 160.), (true, vec![Ctl::Context, Ctl::Dictation, Ctl::Permission]));
    }
}
