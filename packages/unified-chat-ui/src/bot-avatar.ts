// Bot avatars: the bot's harness logo, animated, on a tile in the palette the user picked.
// No Node or DOM imports: the host stores the palette key (bot.json `avatar`), the UI
// draws it, and `tsx --test` runs the tests.
import type { BotAvatarPalette } from '@noop-build/agent-runtime-contracts'

export type { BotAvatarPalette }

/** Tile gradient per palette: [light, dark]. The dark stop is the bot's accent color. */
export const BOT_AVATAR_PALETTES = {
  coral: ['#FF8A73', '#F04E37'],
  tangerine: ['#FFB25C', '#F07A12'],
  honey: ['#FFD36B', '#E8A40C'],
  lime: ['#B8E05A', '#6BAA18'],
  mint: ['#5EE0B5', '#139C78'],
  teal: ['#4FD3D0', '#0E8C95'],
  sky: ['#6CCBFF', '#1786D9'],
  indigo: ['#8E9BFF', '#4A4FE0'],
  violet: ['#C29BFF', '#7A3FE6'],
  orchid: ['#F49BE3', '#C23FA8'],
  rose: ['#FF8FB0', '#E0346A'],
  graphite: ['#8A93A3', '#3B4150'],
} as const satisfies Record<BotAvatarPalette, readonly [string, string]>
export const BOT_AVATAR_PALETTE_IDS = Object.keys(BOT_AVATAR_PALETTES) as BotAvatarPalette[]

export type BotAvatarSpec = { palette: BotAvatarPalette }

export const DEFAULT_BOT_AVATAR_ID = 'noop'
const NOOP_PALETTE: BotAvatarPalette = 'coral'

export function isBotAvatarPalette(value: unknown): value is BotAvatarPalette {
  return typeof value === 'string' && Object.hasOwn(BOT_AVATAR_PALETTES, value)
}

function hash(text: string) {
  // FNV-1a, 32-bit.
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return h >>> 0
}

/** The palette a bot gets when it never chose one. Stable for an id; `noop` is always coral. */
export function paletteForBotId(botId: string): BotAvatarPalette {
  if (botId === DEFAULT_BOT_AVATAR_ID) return NOOP_PALETTE
  return BOT_AVATAR_PALETTE_IDS[hash(botId) % BOT_AVATAR_PALETTE_IDS.length]!
}

/** The bot's stored palette (bot.json `avatar`), or its derived default when absent or unknown. */
export function resolveBotAvatar(bot: { botId: string; avatar?: string | null }): BotAvatarSpec {
  return { palette: isBotAvatarPalette(bot.avatar) ? bot.avatar : paletteForBotId(bot.botId) }
}

/** The bot's accent color: the dark stop of its palette. */
export function botAccentColor(bot: { botId: string; avatar?: string | null }) {
  return BOT_AVATAR_PALETTES[resolveBotAvatar(bot).palette][1]
}

/** A random palette for a new bot, avoiding palettes already in use when possible. */
export function randomBotPalette(
  inUse: readonly BotAvatarPalette[],
  random: () => number = Math.random
): BotAvatarPalette {
  const free = BOT_AVATAR_PALETTE_IDS.filter((id) => !inUse.includes(id))
  const pool = free.length ? free : BOT_AVATAR_PALETTE_IDS
  return pool[Math.floor(random() * pool.length) % pool.length]!
}
