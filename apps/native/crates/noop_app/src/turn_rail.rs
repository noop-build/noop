//! The turn rail beside the transcript (`TurnRail.tsx`), drawn over the app's transcript list;
//! the model is `noop_ui::turn_rail`.

pub use noop_ui::turn_rail::*;

use gpui::{
    AnyElement, Bounds, Context, FontWeight, HighlightStyle, InteractiveElement as _, IntoElement as _, ListOffset,
    ParentElement as _, StatefulInteractiveElement as _, Styled as _, StyledText, Window, canvas, div, fill, point,
    prelude::FluentBuilder as _, px, size,
};

use crate::{
    NoopApp,
    theme::{self, hex, zpx},
    transcript as model,
};

impl NoopApp {
    /// Scrolls the transcript so turn `ix` starts 24px below the top, and stops following the tail.
    fn go_to_turn(&mut self, ix: usize, first: bool, cx: &mut Context<Self>) {
        self.list.pause_following_tail();
        // Each row starts with its 40px gap.
        self.list.scroll_to(ListOffset { item_ix: ix, offset_in_item: if first { px(0.) } else { zpx(16.) } });
        cx.notify();
    }

    /// `TurnRail`. Drawn after the list, so the ticks read this frame's scroll position.
    pub(crate) fn render_turn_rail(&mut self, window: &Window, cx: &mut Context<Self>) -> Option<AnyElement> {
        let layout = self.sidebar_layout_css(window);
        let chat_width = crate::right_sidebar_view::css_width(window) - layout.left_width - if self.right_visible() { layout.right_width } else { 0. };
        let rows: Vec<usize> = (0..self.turns.len()).filter(|ix| !model::is_empty_stopped_turn(&self.turns[*ix])).collect();
        if chat_width < MIN_CHAT_WIDTH || rows.len() < 2 {
            self.turn_rail = TurnRailUi::default();
            return None;
        }
        let thread_id = self.selected.clone()?;
        let t = theme::active(cx);
        let (fg, accent) = (hex(t.text), self.chat_accent(cx));
        let bookmarks = read_all(&self.chat.prefs).remove(&thread_id).unwrap_or_default();
        let marked: Vec<bool> = rows.iter().map(|ix| bookmarks.contains(&self.turns[*ix].turn_id)).collect();
        let pointed = self.turn_rail.pointed.filter(|n| *n < rows.len());

        let height = f32::from(self.list.viewport_bounds().size.height) / theme::ZOOM;
        let pitch = ((height - 48.) / rows.len() as f32).clamp(0., TICK_PITCH);
        let top = (height - pitch * rows.len() as f32) / 2.;

        let ticks = {
            let (list, rows, marked) = (self.list.clone(), rows.clone(), marked.clone());
            canvas(
                |_, _, _| {},
                move |bounds, _, window, _| {
                    let view = list.viewport_bounds();
                    for (n, ix) in rows.iter().enumerate() {
                        let on_screen = list.bounds_for_item(*ix).is_some_and(|b| b.bottom() > view.top() && b.top() < view.bottom());
                        let color = if pointed == Some(n) {
                            fg
                        } else if marked[n] {
                            accent
                        } else {
                            fg.opacity(if pointed.is_none() && on_screen { 0.6 } else { 0.2 })
                        };
                        let y = bounds.top() + zpx((n as f32 + 0.5) * pitch - 1.);
                        window.paint_quad(fill(Bounds::new(point(bounds.left() + zpx(8.), y), size(zpx(tick_width(n, pointed)), zpx(2.))), color));
                    }
                },
            )
            .absolute()
            .size_full()
        };
        let targets = rows.iter().enumerate().map(|(n, ix)| {
            let ix = *ix;
            div()
                .id(("turn-tick", n))
                .w_full()
                .h(zpx(pitch))
                .flex_none()
                .cursor_pointer()
                .on_hover(cx.listener(move |this, hovered: &bool, _, cx| {
                    this.turn_rail.hover_tick(n, *hovered);
                    cx.notify();
                }))
                .on_click(cx.listener(move |this, _, _, cx| this.go_to_turn(ix, n == 0, cx)))
        });
        let rail = div().absolute().left(zpx(8.)).top(zpx(top)).w(zpx(40.)).h(zpx(pitch * rows.len() as f32)).flex().flex_col().child(ticks).children(targets);

        let card = pointed.map(|n| {
            let y = (top + (n as f32 + 0.5) * pitch).min(height - CARD_EDGE).max(CARD_EDGE);
            self.render_turn_rail_card(n, rows[n], marked[n], y, thread_id, cx)
        });
        Some(div().absolute().top_0().left_0().size_full().child(rail).children(card).into_any_element())
    }

    fn render_turn_rail_card(&self, n: usize, ix: usize, marked: bool, y: f32, thread_id: String, cx: &mut Context<Self>) -> AnyElement {
        let t = theme::active(cx);
        let turn = &self.turns[ix];
        let turn_id = turn.turn_id.clone();
        let preview = turn_preview(turn);
        let paragraphs = preview.paragraphs.into_iter().map(two_lines).enumerate().map(|(ix, segments)| {
            let (mut text, mut bold) = (String::new(), Vec::new());
            for (part, is_bold) in segments {
                let start = text.len();
                text.push_str(&part);
                if is_bold {
                    bold.push((start..text.len(), HighlightStyle { font_weight: Some(FontWeight::SEMIBOLD), ..Default::default() }));
                }
            }
            div().w_full().line_clamp(2).text_ellipsis().when(ix > 0, |d| d.mt(zpx(8.))).child(StyledText::new(text).with_highlights(bold))
        });
        let body = div()
            .id("turn-rail-card-body")
            .flex_1()
            .min_w_0()
            .cursor_pointer()
            .on_click(cx.listener(move |this, _, _, cx| this.go_to_turn(ix, n == 0, cx)))
            .child(div().w_full().truncate().font_weight(FontWeight::SEMIBOLD).child(preview.title))
            .children(paragraphs);
        let (muted, fg) = (hex(t.muted), hex(t.text));
        let bookmark = div()
            .id("turn-rail-bookmark")
            .flex_none()
            .mt(zpx(2.))
            .p(zpx(2.))
            .cursor_pointer()
            .text_color(if marked { self.chat_accent(cx) } else { muted })
            .when(!marked, |d| d.hover(move |s| s.text_color(fg)))
            .child(crate::assets::icon(if marked { "bookmark-fill" } else { "bookmark" }))
            .on_click(cx.listener(move |this, _, _, cx| {
                toggle_bookmark(&this.chat.prefs, &thread_id, &turn_id);
                cx.notify();
            }));
        // Centered on the tick; the 6px of left padding bridges the rail and the card.
        div()
            .absolute()
            .left(zpx(48.))
            .top(zpx(y - CARD_EDGE))
            .h(zpx(CARD_EDGE * 2.))
            .flex()
            .items_center()
            .child(
                div()
                    .id("turn-rail-card")
                    .pl(zpx(6.))
                    .occlude()
                    .on_hover(cx.listener(move |this, hovered: &bool, _, cx| {
                        this.turn_rail.hover_card(n, *hovered);
                        cx.notify();
                    }))
                    .child(
                        div()
                            .w(zpx(336.))
                            .flex()
                            .flex_row()
                            .items_start()
                            .gap(zpx(8.))
                            .p(zpx(10.))
                            .rounded(zpx(14.))
                            .border_1()
                            .border_color(hex(t.line))
                            .bg(hex(t.bg_raised))
                            .shadow_lg()
                            .text_size(zpx(13.))
                            .line_height(zpx(22.))
                            .text_color(fg)
                            .child(body)
                            .child(bookmark),
                    ),
            )
            .into_any_element()
    }
}
