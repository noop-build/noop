import { contrastRatio, hexToRgb, rgbToHex } from '../../../src/lib/color/color'
import { codeFontFamily } from './code-font'

// Desktop's main.css tokens per base; components read roles from `colors`, never a color value.

export type ThemeBase = 'light' | 'dark'

const darkBase = {
  // --background, --sidebar, --secondary, --border
  bgBase: '#0a0a0a',
  bgPanel: '#171717',
  bgRaised: '#262626',
  borderSubtle: 'rgba(255, 255, 255, 0.07)',
  editorSurface: '#1e1e1e',
  // Sheets sit a step above the screen, their groups a step above the sheet (the desktop's sidebar and secondary).
  sheetSurface: '#171717',
  sheetGroup: '#262626',
  // A translucent grey that reads on any surface: off switches, and chips or picked segments on a sheet group.
  translucentFill: 'rgba(120, 120, 128, 0.36)',
  // --chat-composer-surface painted over --chat-canvas, and --chat-composer-border.
  composerSurface: '#1f1f1f',
  composerBorder: 'rgba(250, 250, 250, 0.09)',
  composerControl: '#262626',
  // A text field's edge, 3:1 on the screen, a sheet and a sheet group (WCAG 1.4.11): desktop's dark --ring.
  inputBorder: '#737373',
  skillToken: '#8ab4f8',
  skillTokenSurface: 'rgba(59, 130, 246, 0.2)',
  // Your own message: --chat-user-surface and --chat-user-border over --chat-canvas, text in --chat-foreground-strong.
  chatUserSurface: '#262626',
  chatUserBorder: 'rgba(250, 250, 250, 0.06)',
  chatForegroundStrong: '#e3e3e3',

  // --foreground, --muted-foreground, --chat-foreground-faint
  textPrimary: '#fafafa',
  textSecondary: '#acacac',
  textMuted: '#898989',

  // --primary: the filled primary-action surface.
  surfaceBright: '#e5e5e5',

  // --status-success, --status-warning, --destructive
  statusGreen: '#86efac',
  statusAmber: '#eab308',
  statusRed: '#ff6568',
  // Desktop's --destructive-foreground: dark ink on the light-red dark fill.
  onStatusRed: '#450a0a',
  // Match desktop’s merge CTA fill and text.
  mergeGreen: '#16a34a',
  onMergeGreen: '#ffffff',
  // Desktop's merged-PR purple (`dark:text-purple-300`).
  statusPurple: '#d8b4fe',
  // Blue that means something (a renamed file, a note callout, an avatar tone), so it stays blue under any accent.
  statusBlue: '#3276f2',
  gitDecorationAdded: '#81b88b',
  gitDecorationDeleted: '#c74e39',
  // GitHub's (Primer) diff colours, Kelvin's choice for every phone diff: row ground, line-number cell over it,
  // the +/− sign, unchanged line numbers, and the blue "unchanged lines" fold band.
  diffAddedBg: 'rgba(46, 160, 67, 0.15)',
  diffDeletedBg: 'rgba(248, 81, 73, 0.13)',
  diffAddedGutter: 'rgba(63, 185, 80, 0.3)',
  diffDeletedGutter: 'rgba(248, 81, 73, 0.3)',
  diffAddedSign: '#3fb950',
  diffDeletedSign: '#f85149',
  diffLineNumber: '#6e7681',
  diffFoldBg: 'rgba(56, 139, 253, 0.1)',
  diffFoldGutter: 'rgba(56, 139, 253, 0.22)',
  diffFoldText: '#4493f8',
  // Desktop's `--chat-diff-*`: decoration mixed toward foreground for tinted rows.
  chatDiffAdded: '#a5ccac',
  chatDiffRemoved: '#d68273',

  // GitHub's Primer dark syntax palette (prettylights); type is its built-in orange, tag covers keys and tag names.
  syntaxComment: '#8b949e',
  syntaxKeyword: '#ff7b72',
  syntaxString: '#a5d6ff',
  syntaxNumber: '#79c0ff',
  syntaxType: '#ffa657',
  syntaxFunction: '#d2a8ff',
  syntaxVariable: '#ffa657',
  syntaxMeta: '#79c0ff',
  syntaxTag: '#7ee787',

  // Terminal WebView background (Tokyonight) — separate from app chrome
  terminalBg: '#1a1b26'
}

type BasePalette = { readonly [K in keyof typeof darkBase]: string }

const lightBase: BasePalette = {
  bgBase: '#ffffff',
  bgPanel: '#fafafa',
  bgRaised: '#f5f5f5',
  borderSubtle: '#e5e5e5',
  editorSurface: '#ffffff',
  // Light inverts it: a grey sheet under white groups, as iOS does.
  sheetSurface: '#f5f5f5',
  sheetGroup: '#ffffff',
  translucentFill: 'rgba(120, 120, 128, 0.16)',
  composerSurface: '#ffffff',
  composerBorder: 'rgba(10, 10, 10, 0.11)',
  composerControl: '#f5f5f5',
  // Desktop's light --ring (#a1a1a1) is under 3:1 on white, so both schemes share the dark one.
  inputBorder: '#737373',
  skillToken: '#1d4ed8',
  skillTokenSurface: 'rgba(59, 130, 246, 0.12)',
  chatUserSurface: '#f5f5f5',
  chatUserBorder: 'rgba(10, 10, 10, 0.07)',
  chatForegroundStrong: '#1e1e1e',

  textPrimary: '#0a0a0a',
  textSecondary: '#696969',
  textMuted: '#696969',

  surfaceBright: '#171717',

  statusGreen: '#147638',
  statusAmber: '#ca8a04',
  statusRed: '#e40014',
  onStatusRed: '#ffffff',
  mergeGreen: '#16a34a',
  onMergeGreen: '#ffffff',
  statusPurple: '#9333ea',
  statusBlue: '#225be3',
  gitDecorationAdded: '#587c0c',
  gitDecorationDeleted: '#ad0707',
  diffAddedBg: '#dafbe1',
  diffDeletedBg: '#ffebe9',
  diffAddedGutter: '#aceebb',
  diffDeletedGutter: '#ffcecb',
  diffAddedSign: '#1a7f37',
  diffDeletedSign: '#cf222e',
  diffLineNumber: '#6e7781',
  diffFoldBg: '#ddf4ff',
  diffFoldGutter: 'rgba(84, 174, 255, 0.4)',
  diffFoldText: '#0969da',
  chatDiffAdded: '#415a0b',
  chatDiffRemoved: '#7c0808',

  // GitHub's Primer light syntax palette (prettylights).
  syntaxComment: '#59636e',
  syntaxKeyword: '#cf222e',
  syntaxString: '#0a3069',
  syntaxNumber: '#0550ae',
  syntaxType: '#953800',
  syntaxFunction: '#8250df',
  syntaxVariable: '#953800',
  syntaxMeta: '#0550ae',
  syntaxTag: '#116329',

  terminalBg: '#1a1b26'
}

/** The four accent roles for one base. */
export type AccentRoles = {
  /** Fill of a selected switch, badge or accent button. */
  readonly accent: string
  /** Text and icons on `accent`. */
  readonly onAccent: string
  /** Links and accent-colored text or icons on a page or sheet. */
  readonly accentText: string
  /** Tinted background. */
  readonly accentSoft: string
}

/** An accent: its roles for each base. A host may pass its own to `setThemeAccent`. */
export type Accent = Readonly<Record<ThemeBase, AccentRoles>>

export const blueAccent: Accent = {
  light: {
    accent: '#225be3',
    onAccent: '#ffffff',
    accentText: '#225be3',
    accentSoft: 'rgba(59, 130, 246, 0.12)'
  },
  dark: {
    // White on desktop's #3276f2 is 4.19:1; this step darker reaches 4.5:1 for body-size labels.
    accent: '#2e6fea',
    onAccent: '#ffffff',
    // Desktop's #3276f2 is 4.28:1 on the sheet surface; this step lighter reaches 4.5:1 there.
    accentText: '#3c7cf3',
    accentSoft: 'rgba(59, 130, 246, 0.2)'
  }
}

export const coralAccent: Accent = {
  light: {
    accent: '#c83d2e',
    onAccent: '#ffffff',
    accentText: '#c83d2e',
    accentSoft: 'rgba(200, 61, 46, 0.12)'
  },
  dark: {
    accent: '#ff695a',
    // White on this coral is 2.83:1; near-black reaches 5.76:1.
    onAccent: '#202020',
    accentText: '#ff695a',
    accentSoft: 'rgba(255, 105, 90, 0.2)'
  }
}

const INKS = ['#ffffff', '#202020'] as const

// Moves a `#rrggbb` color `t` (0-1) of the way to black or white, rounded to `#rrggbb`.
function mixToward(hex: string, target: 0 | 255, t: number): string {
  return rgbToHex(hexToRgb(hex).map((c) => c + (target - c) * t))
}

// The first 1% step from `hex` toward black (light) or white (dark) that `passes`; black or
// white itself always passes the checks below, so this never runs out.
function firstPassingStep<R>(
  hex: string,
  base: ThemeBase,
  passes: (color: string) => R | null
): R {
  const target = base === 'light' ? 0 : 255
  for (let step = 0; step <= 100; step++) {
    const result = passes(mixToward(hex, target, step / 100))
    if (result !== null) {
      return result
    }
  }
  throw new Error(`No readable accent for ${hex}`)
}

function accentRolesFromColor(hex: string, base: ThemeBase): AccentRoles {
  const { bgBase, sheetSurface, sheetGroup } = bases[base]
  const surfaces = [bgBase, sheetSurface, sheetGroup]
  // A fill reads as a control against every surface (3:1) and carries a label (4.5:1); white first.
  const fill = firstPassingStep(hex, base, (color) => {
    if (!surfaces.every((surface) => contrastRatio(color, surface) >= 3)) {
      return null
    }
    const ink = INKS.find((candidate) => contrastRatio(candidate, color) >= 4.5)
    return ink === undefined ? null : { accent: color, onAccent: ink }
  })
  const accentText = firstPassingStep(hex, base, (color) =>
    surfaces.every((surface) => contrastRatio(color, surface) >= 4.5) ? color : null
  )
  const [r, g, b] = hexToRgb(fill.accent)
  return {
    ...fill,
    accentText,
    accentSoft: `rgba(${r}, ${g}, ${b}, ${base === 'light' ? 0.12 : 0.2})`
  }
}

/**
 * An accent from one picked `#rrggbb` color. Each role starts at the color and steps toward black
 * in light or white in dark until its text and fill contrast holds, so a color that already reads
 * well stays exact.
 */
export function accentFromColor(hex: string): Accent {
  const color = hex.toLowerCase()
  return { light: accentRolesFromColor(color, 'light'), dark: accentRolesFromColor(color, 'dark') }
}

export type Theme = {
  readonly base: ThemeBase
  readonly accent: Accent
  /** Counts theme changes: a cheap key for a cache that only compares with the last theme. */
  readonly revision: number
}

export type Palette = BasePalette & AccentRoles

const bases: Record<ThemeBase, BasePalette> = { dark: darkBase, light: lightBase }

export function paletteFor(theme: { base: ThemeBase; accent: Accent }): Palette {
  return { ...bases[theme.base], ...theme.accent[theme.base] }
}

let currentTheme: Theme = { base: 'dark', accent: blueAccent, revision: 0 }

// Live object rewritten in place on a theme change; read it at render time, never copy at module scope.
export const colors: Palette = paletteFor(currentTheme)

const themeListeners = new Set<() => void>()

/** The current base and accent; a new object after every change, so it works as a store snapshot. */
export function getTheme(): Theme {
  return currentTheme
}

function applyTheme(base: ThemeBase, accent: Accent): void {
  if (base === currentTheme.base && accent === currentTheme.accent) {
    return
  }
  const next = { base, accent, revision: currentTheme.revision + 1 }
  currentTheme = next
  Object.assign(colors, paletteFor(next))
  for (const listener of themeListeners) {
    listener()
  }
}

export function setThemeBase(base: ThemeBase): void {
  applyTheme(base, currentTheme.accent)
}

export function setThemeAccent(accent: Accent): void {
  applyTheme(currentTheme.base, accent)
}

export function subscribeTheme(listener: () => void): () => void {
  themeListeners.add(listener)
  return () => {
    themeListeners.delete(listener)
  }
}

export const spacing = {
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  xl: 24
} as const

// Three shape types: one radius for what you tap, one for what holds content, and concentric nesting.
export const radii = {
  /** Everything you tap: buttons, icon buttons, text fields, pickers, segmented controls, key caps. */
  control: 12,
  /** Labels and round buttons: badges, chips, status pills, dots, avatars, and the composer's own buttons. */
  pill: 999,
  /** Everything that holds content: cards, groups, sheets, banners, code boxes, multi-line boxes, menus. */
  surface: 16,
  /** Layers floating over content: the composer box and dialogs. */
  floating: 24,
  /** Square icon tiles. */
  tile: 10,
  /** Inline code, check squares and tiny icons. */
  mark: 4
} as const

/** A shape inside another keeps its curve parallel to the parent's: the parent radius minus the gap between them. */
export function concentricRadius(parentRadius: number, inset: number): number {
  return Math.max(radii.mark, parentRadius - inset)
}

export const typography = {
  titleSize: 18,
  bodySize: 14,
  metaSize: 12,
  monoFamily: codeFontFamily
} as const

// One press and one disabled look for every control; fills on press use colors.translucentFill.
export const feedback = {
  pressedOpacity: 0.7,
  disabledOpacity: 0.4
} as const

/** The pressed look for a button: `style={({ pressed }) => [styles.button, pressed && pressedStyle]}`. */
export const pressedStyle = { opacity: feedback.pressedOpacity } as const
