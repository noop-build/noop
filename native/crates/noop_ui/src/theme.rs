//! The TS UI's four themes (`DesktopThemeId` in `packages/desktop/src/shared/local-agents.ts`)
//! mapped onto the gpui-component theme. Token values are copied from
//! `packages/desktop/src/renderer/styles/tailwind.css` (`:root` light-dark() pairs and the
//! `html[data-theme="dim"|"warm"]` overrides); `warm` keeps the light values of the tokens it
//! does not override, `dim` the dark ones.

use gpui::{App, BoxShadow, Hsla, Pixels, hsla, px, rgb, rgba};
use gpui_component::{Theme, ThemeMode};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub enum ThemeId {
    #[default]
    Light,
    Warm,
    Dark,
    Dim,
}

impl ThemeId {
    pub const ALL: [ThemeId; 4] = [ThemeId::Light, ThemeId::Warm, ThemeId::Dark, ThemeId::Dim];

    /// `isDesktopThemeId`: anything else is not a theme.
    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "light" => Some(Self::Light),
            "warm" => Some(Self::Warm),
            "dark" => Some(Self::Dark),
            "dim" => Some(Self::Dim),
            _ => None,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Light => "light",
            Self::Warm => "warm",
            Self::Dark => "dark",
            Self::Dim => "dim",
        }
    }

    /// `isDarkDesktopTheme`.
    pub fn is_dark(self) -> bool {
        matches!(self, Self::Dark | Self::Dim)
    }
}

/// The TS CSS custom properties the native UI uses, as `0xRRGGBB` (or `0xRRGGBBAA` for the
/// translucent ones).
#[derive(Clone, Copy, Debug)]
pub struct Tokens {
    pub bg_canvas: u32,
    pub bg_raised: u32,
    pub bg_hover: u32,
    pub bg_chrome: u32,
    pub bg_sidebar: u32,
    pub bg_panel: u32,
    pub bg_field: u32,
    pub bg_composer: u32,
    /// `--bg-deep` (onboarding) and `--bg-inset` (banners).
    pub bg_deep: u32,
    pub bg_inset: u32,
    pub line: u32,
    pub line_soft: u32,
    pub line_strong: u32,
    /// `--line-composer`: the composer card's border.
    pub line_composer: u32,
    pub text: u32,
    pub text_secondary: u32,
    pub muted: u32,
    pub faint: u32,
    pub text_on_accent: u32,
    pub coral: u32,
    pub coral_strong: u32,
    /// rgba
    pub coral_soft: u32,
    pub mint: u32,
    pub amber: u32,
    pub danger: u32,
    /// rgba
    pub danger_soft: u32,
    /// rgba
    pub danger_border: u32,
    pub danger_foreground: u32,
    /// rgba
    pub coral_border: u32,
    /// rgba `--amber-soft` (`bg-warning-soft`).
    pub amber_soft: u32,
    /// rgba `--amber-border` (`border-warning-border`).
    pub amber_border: u32,
    /// rgba `--mint-soft` (`bg-success-soft`).
    pub mint_soft: u32,
    /// `--text-icon` (`text-ink-icon`).
    pub text_icon: u32,
}

const LIGHT: Tokens = Tokens {
    bg_canvas: 0xffffff,
    bg_raised: 0xffffff,
    bg_hover: 0xf2f2f3,
    bg_chrome: 0xf7f7f7,
    bg_sidebar: 0xfcfcfc,
    bg_panel: 0xf5f5f5,
    bg_field: 0xffffff,
    bg_composer: 0xffffff,
    bg_deep: 0xf7f7f7,
    bg_inset: 0xffffff,
    line: 0xe9e9e9,
    line_soft: 0xf0f0f0,
    line_strong: 0xd4d4d5,
    line_composer: 0xe6e6e6,
    text: 0x212327,
    text_secondary: 0x404145,
    muted: 0x5f6064,
    faint: 0x8e8f92,
    text_on_accent: 0xffffff,
    coral: 0xc83d2e,
    coral_strong: 0xb33325,
    coral_soft: 0xc83d2e1c,
    mint: 0x1b7d5b,
    amber: 0x8f5c0c,
    danger: 0xb83b33,
    danger_soft: 0xb83b3314,
    danger_border: 0xb83b335c,
    danger_foreground: 0x962923,
    coral_border: 0xc83d2e6b,
    amber_soft: 0x8f5c0c1a,
    amber_border: 0x8f5c0c66,
    mint_soft: 0x1b7d5b1a,
    text_icon: 0x5f6064,
};

const DARK: Tokens = Tokens {
    bg_canvas: 0x202020,
    bg_raised: 0x2c2c2c,
    bg_hover: 0x363636,
    bg_chrome: 0x202020,
    bg_sidebar: 0x2c2c2c,
    bg_panel: 0x1c1c1c,
    bg_field: 0x262626,
    bg_composer: 0x383838,
    bg_deep: 0x202020,
    bg_inset: 0x262626,
    line: 0x3f3f3f,
    line_soft: 0x333333,
    line_strong: 0x5a5a5a,
    line_composer: 0x4c4c4c,
    text: 0xf2f2f2,
    text_secondary: 0xd0d0d0,
    muted: 0xababab,
    faint: 0x8a8a8a,
    text_on_accent: 0x202020,
    coral: 0xff695a,
    coral_strong: 0xff7c6e,
    coral_soft: 0xff695a24,
    mint: 0x8fe0bd,
    amber: 0xf4b955,
    danger: 0xff7168,
    danger_soft: 0xff71681a,
    danger_border: 0xff716861,
    danger_foreground: 0xffaaa4,
    coral_border: 0xff695a70,
    amber_soft: 0xf4b9551f,
    amber_border: 0xf4b95573,
    mint_soft: 0x8fe0bd1f,
    text_icon: 0xbdbdbd,
};

const DIM: Tokens = Tokens {
    bg_canvas: 0x2e2f33,
    bg_raised: 0x36373b,
    bg_hover: 0x3e3f44,
    bg_chrome: 0x2a2b2e,
    bg_sidebar: 0x323337,
    bg_panel: 0x2a2b2e,
    bg_field: 0x313236,
    bg_composer: 0x393a3f,
    bg_deep: 0x2a2b2e,
    bg_inset: 0x313236,
    line: 0x47484d,
    line_soft: 0x3c3d42,
    line_strong: 0x5d5e64,
    line_composer: 0x505157,
    text: 0xe4e4e7,
    text_secondary: 0xc3c4c8,
    muted: 0x9d9ea3,
    faint: 0x7f8085,
    text_on_accent: 0x2a2b2e,
    text_icon: 0xb1b2b6,
    ..DARK
};

const WARM: Tokens = Tokens {
    bg_canvas: 0xfbfaf7,
    bg_raised: 0xfdfcf9,
    bg_hover: 0xece9e2,
    bg_chrome: 0xefece6,
    bg_sidebar: 0xf4f1eb,
    bg_panel: 0xf7f5f0,
    bg_field: 0xfdfcf9,
    bg_composer: 0xfdfcf9,
    bg_deep: 0xf3f1ec,
    bg_inset: 0xfdfcf9,
    line: 0xddd8ce,
    line_soft: 0xe7e2d8,
    line_strong: 0xc4beb3,
    line_composer: 0xd4cfc4,
    text: 0x1c1e1d,
    text_secondary: 0x3f4342,
    muted: 0x555a58,
    faint: 0x767b79,
    text_on_accent: 0xfdfcf9,
    text_icon: 0x555a58,
    ..LIGHT
};

/// Tailwind `blue-500`: the TS sidebar's bot unread dot.
pub const UNREAD_BLUE: u32 = 0x3b82f6;

pub fn tokens(id: ThemeId) -> Tokens {
    match id {
        ThemeId::Light => LIGHT,
        ThemeId::Warm => WARM,
        ThemeId::Dark => DARK,
        ThemeId::Dim => DIM,
    }
}

/// The active theme id, kept as a global so views can read the TS-only tokens (faint,
/// text-secondary, line-soft, coral-soft, amber) that gpui-component has no field for.
#[derive(Clone, Copy, Debug, Default)]
pub struct ActiveTheme(pub ThemeId);

impl gpui::Global for ActiveTheme {}

pub fn hex(c: u32) -> Hsla {
    rgb(c).into()
}

pub fn hexa(c: u32) -> Hsla {
    rgba(c).into()
}

/// The TS tokens of the active theme.
pub fn active(cx: &App) -> Tokens {
    tokens(cx.try_global::<ActiveTheme>().map(|t| t.0).unwrap_or_default())
}

/// Desktop's window zoom (`DEFAULT_WINDOW_ZOOM_FACTOR = 1.2 ** 0.5` in `main.ts`: one Cmd+Plus
/// step). TS lengths are CSS px at this zoom; the native UI draws them through `zpx` and the rem.
pub const ZOOM: f32 = 1.095_445_1;

/// A TS CSS length, in window points at Desktop's zoom. Hairlines (`px(1.)`) stay 1pt, as
/// Chromium draws them; window-level numbers (window size, traffic lights) are not zoomed.
pub fn zpx(css: f32) -> Pixels {
    px(css * ZOOM)
}

/// TS radii (`tailwind.css` `@theme`): `rounded-xs` 4, `rounded-sm` 6, `rounded-md` 8,
/// `rounded-lg` 10, `rounded-xl` 12, in CSS px.
pub const RADIUS_XS: f32 = 4.;
pub const RADIUS_SM: f32 = 6.;
pub const RADIUS_MD: f32 = 8.;
pub const RADIUS_LG: f32 = 10.;
pub const RADIUS_XL: f32 = 12.;

/// Tailwind `shadow-2xs`: a hairline, so it stays 1pt.
pub fn shadow_2xs() -> Vec<BoxShadow> {
    vec![BoxShadow::new(px(0.), px(1.), hsla(0., 0., 0., 0.05))]
}

/// Tailwind `shadow-lg`.
pub fn shadow_lg() -> Vec<BoxShadow> {
    vec![
        BoxShadow::new(px(0.), zpx(10.), hsla(0., 0., 0., 0.1)).blur_radius(zpx(15.)).spread_radius(zpx(-3.)),
        BoxShadow::new(px(0.), zpx(4.), hsla(0., 0., 0., 0.1)).blur_radius(zpx(6.)).spread_radius(zpx(-4.)),
    ]
}

/// Tailwind `shadow-xl`.
pub fn shadow_xl() -> Vec<BoxShadow> {
    vec![
        BoxShadow::new(px(0.), zpx(20.), hsla(0., 0., 0., 0.1)).blur_radius(zpx(25.)).spread_radius(zpx(-5.)),
        BoxShadow::new(px(0.), zpx(8.), hsla(0., 0., 0., 0.1)).blur_radius(zpx(10.)).spread_radius(zpx(-6.)),
    ]
}

/// Tailwind `shadow-2xl`.
pub fn shadow_2xl() -> Vec<BoxShadow> {
    vec![BoxShadow::new(px(0.), zpx(25.), hsla(0., 0., 0., 0.25)).blur_radius(zpx(50.)).spread_radius(zpx(-12.))]
}
/// Tailwind `font-medium` (500). font-kit reports the macOS system font's Medium face at 530-540,
/// so CSS matching for 500 lands on Regular; ask for just above 500 instead (Chromium
/// draws SF Pro Medium). Inter, Geist and the bundled fonts keep 500.
pub fn medium() -> gpui::FontWeight {
    if crate::ui_font().starts_with('.') { gpui::FontWeight(510.) } else { gpui::FontWeight::MEDIUM }
}

/// Tailwind `tabular-nums` (`font-variant-numeric: tabular-nums`): pass to `font_features`.
pub fn tabular_nums() -> gpui::FontFeatures {
    gpui::FontFeatures(std::sync::Arc::new(vec![("tnum".into(), 1)]))
}

/// TS `body { font-size: 13px }`; the rem is Tailwind's 16px (both zoomed, `ZOOM`).
pub const BASE_TEXT: f32 = 13.;

/// Preflight's `html { line-height: 1.5 }`, inherited as a ratio.
pub const BASE_LEADING: f32 = 1.5;

/// Tailwind v4 font sizes with their paired line heights. v4 writes those as unitless ratios
/// (`--text-xs--line-height: calc(1 / 0.75)`), so children inherit the ratio, as GPUI's
/// relative line height does. Arbitrary `text-[Npx]` sets only the size (`text_size`).
pub(crate) trait TextSize: gpui::Styled + Sized {
    /// `text-xs`: 12/16.
    fn t_xs(self) -> Self {
        self.text_size(zpx(12.)).line_height(gpui::relative(1. / 0.75))
    }
    /// `text-sm`: 14/20.
    fn t_sm(self) -> Self {
        self.text_size(zpx(14.)).line_height(gpui::relative(1.25 / 0.875))
    }
    /// `text-base`: 16/24.
    fn t_base(self) -> Self {
        self.text_size(zpx(16.)).line_height(gpui::relative(1.5))
    }
    /// `text-lg`: 18/28.
    fn t_lg(self) -> Self {
        self.text_size(zpx(18.)).line_height(gpui::relative(1.75 / 1.125))
    }
}
impl<E: gpui::Styled> TextSize for E {}

/// Switches the gpui-component theme to `id`, with the TS palette and radii.
pub fn apply(id: ThemeId, cx: &mut App) {
    cx.set_global(ActiveTheme(id));
    // The mode switch loads gpui-component's own light/dark theme; the colours go on top of it.
    Theme::change(if id.is_dark() { ThemeMode::Dark } else { ThemeMode::Light }, None, cx);
    let t = tokens(id);
    Theme::update(cx, |theme| {
        theme.font_family = crate::ui_font().into();
        theme.mono_font_family = crate::MONO_FONT.into();
        // gpui-component controls (inputs, menus): TS `rounded-md`; its large radius is `rounded-xl`.
        theme.radius = zpx(RADIUS_MD);
        theme.radius_lg = zpx(RADIUS_XL);
        // Root sets the rem from this each frame: Tailwind's 16px rem at Desktop's zoom.
        theme.font_size = zpx(16.);
        let c = &mut theme.colors;
        c.background = hex(t.bg_canvas);
        c.foreground = hex(t.text);
        c.border = hex(t.line);
        c.input = hex(t.line);
        c.muted = hex(t.bg_panel);
        c.muted_foreground = hex(t.muted);
        c.accent = hex(t.bg_hover);
        c.accent_foreground = hex(t.text);
        c.primary = hex(t.coral);
        c.primary_hover = hex(t.coral_strong);
        c.primary_active = hex(t.coral_strong);
        c.primary_foreground = hex(t.text_on_accent);
        c.secondary = hex(t.bg_hover);
        c.secondary_hover = hex(t.bg_hover);
        c.secondary_active = hex(t.line);
        c.secondary_foreground = hex(t.text);
        c.popover = hex(t.bg_raised);
        c.popover_foreground = hex(t.text);
        c.group_box = hex(t.bg_raised);
        c.group_box_foreground = hex(t.text);
        c.sidebar = hex(t.bg_sidebar);
        c.sidebar_foreground = hex(t.text_secondary);
        c.sidebar_accent = hex(t.bg_hover);
        c.sidebar_accent_foreground = hex(t.text);
        c.sidebar_border = hex(t.line);
        c.sidebar_primary = hex(t.coral);
        c.sidebar_primary_foreground = hex(t.text_on_accent);
        c.danger = hex(t.danger);
        c.danger_hover = hex(t.danger);
        c.danger_active = hex(t.danger);
        c.danger_foreground = hex(t.danger_foreground);
        c.warning = hex(t.amber);
        c.success = hex(t.mint);
        c.info = hex(UNREAD_BLUE);
        c.ring = hex(t.coral);
        c.caret = hex(t.coral);
        c.selection = hexa(t.coral_soft);
        c.link = hex(t.coral);
        c.link_hover = hex(t.coral_strong);
        c.link_active = hex(t.coral_strong);
        c.list = hex(t.bg_canvas);
        c.list_hover = hex(t.bg_hover);
        c.list_active = hexa(t.coral_soft);
        c.list_active_border = hex(t.coral);
        c.title_bar = hex(t.bg_chrome);
        c.title_bar_border = hex(t.line);
        c.scrollbar = gpui::transparent_black();
        c.button_primary = hex(t.coral);
        c.button_primary_hover = hex(t.coral_strong);
        c.button_primary_active = hex(t.coral_strong);
        c.button_primary_foreground = hex(t.text_on_accent);
        c.button_danger = hex(t.danger);
        c.button_danger_foreground = hex(t.text_on_accent);
    });
    // TextView reads the gpui-base theme, which is rebuilt from these fields here.
    Theme::sync_base(cx);
    gpui_base::Theme::global_mut(cx).scrollbar = crate::scrollbar::base_theme(t.line);
    cx.refresh_windows();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn theme_ids_parse_as_is_desktop_theme_id() {
        for id in ThemeId::ALL {
            assert_eq!(ThemeId::parse(id.as_str()), Some(id));
        }
        assert_eq!(ThemeId::parse("system"), None);
        assert!(ThemeId::Dim.is_dark() && !ThemeId::Warm.is_dark());
    }

    #[test]
    fn warm_and_dim_inherit_the_tokens_they_do_not_override() {
        // tailwind.css: warm overrides surfaces and text only; coral comes from the light pair.
        assert_eq!(tokens(ThemeId::Warm).coral, 0xc83d2e);
        assert_eq!(tokens(ThemeId::Dim).coral, 0xff695a);
        assert_eq!(tokens(ThemeId::Dim).bg_canvas, 0x2e2f33);
        assert_eq!(tokens(ThemeId::Warm).bg_sidebar, 0xf4f1eb);
    }
}
