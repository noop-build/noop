// Bot avatar tile colors: the preset palettes and the stops/mark math for a custom color.
// Dependency-free on purpose: mobile imports this file by path (it cannot resolve the workspace
// packages that bot-avatar.ts imports), and the Rust UI implements the same rules.

/** Tile gradient per preset palette: [light, dark]. The dark stop is the bot's accent color. */
export const BOT_AVATAR_PRESET_STOPS = {
  coral: ['#FF8A73', '#F04E37'],
  honey: ['#FFD36B', '#E8A40C'],
  lime: ['#B8E05A', '#6BAA18'],
  mint: ['#5EE0B5', '#139C78'],
  sky: ['#6CCBFF', '#1786D9'],
  violet: ['#C29BFF', '#7A3FE6'],
  orchid: ['#F49BE3', '#C23FA8'],
  graphite: ['#8A93A3', '#3B4150'],
} as const

export type BotAvatarStops = readonly [light: string, dark: string]

const PRESET_MARK = '#fff'
/** The mark on a custom color too light for white. */
const DARK_MARK = '#1b1f27'
const CUSTOM_COLOR_PATTERN = /^#[0-9a-f]{6}$/

/** A stored custom avatar color: exactly lowercase `#rrggbb`. */
export function isCustomAvatarColor(value: unknown): value is `#${string}` {
  return typeof value === 'string' && CUSTOM_COLOR_PATTERN.test(value)
}

function channels(hex: string): [number, number, number] {
  return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as [number, number, number]
}

function toHex(rgb: readonly number[]) {
  return `#${rgb.map((c) => c.toString(16).padStart(2, '0')).join('')}`
}

/** Stops for a custom color: dark is the color itself, light mixes each channel 40% toward white. */
export function customAvatarStops(hex: string): BotAvatarStops {
  const color = hex.toLowerCase()
  return [toHex(channels(color).map((c) => Math.round(c + (255 - c) * 0.4))), color]
}

function relativeLuminance(hex: string) {
  const [r, g, b] = channels(hex).map((c) => {
    const s = c / 255
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!
}

/** Mark color on a custom color: white, unless white's WCAG contrast against it is under 3:1. */
export function customAvatarMark(hex: string) {
  const contrast = 1.05 / (relativeLuminance(hex) + 0.05)
  return contrast < 3 ? DARK_MARK : PRESET_MARK
}

/** Stops and mark color for a preset name or a custom `#rrggbb`; null for anything else. */
export function avatarColors(value: string): { stops: BotAvatarStops; mark: string } | null {
  if (Object.hasOwn(BOT_AVATAR_PRESET_STOPS, value)) {
    return { stops: BOT_AVATAR_PRESET_STOPS[value as keyof typeof BOT_AVATAR_PRESET_STOPS], mark: PRESET_MARK }
  }
  if (isCustomAvatarColor(value)) return { stops: customAvatarStops(value), mark: customAvatarMark(value) }
  return null
}
