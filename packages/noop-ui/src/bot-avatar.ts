// Bot avatars: the bot's harness logo, animated, on a tile in the palette or custom color the user
// picked. No Node or DOM imports: the host stores the avatar (bot.json `avatar`), the UI draws it,
// and `tsx --test` runs the tests.
import type { BotAvatarPalette, BotAvatarValue } from '@noop-build/agent-runtime-contracts'
import {
  BOT_AVATAR_PRESET_STOPS,
  avatarColors,
  isCustomAvatarColor,
  type BotAvatarStops,
} from './lib/bot-avatars/colors'

export type { BotAvatarPalette, BotAvatarValue, BotAvatarStops }
export { customAvatarStops, customAvatarMark, isCustomAvatarColor } from './lib/bot-avatars/colors'

/** Tile gradient per preset palette: [light, dark]. The dark stop is the bot's accent color. */
export const BOT_AVATAR_PALETTES = BOT_AVATAR_PRESET_STOPS satisfies Record<
  BotAvatarPalette,
  readonly [string, string]
>
export const BOT_AVATAR_PALETTE_IDS = Object.keys(BOT_AVATAR_PALETTES) as BotAvatarPalette[]

/** `palette` is a preset name or a custom lowercase `#rrggbb`. */
export type BotAvatarSpec = { palette: BotAvatarValue }

export const DEFAULT_BOT_AVATAR_ID = 'noop'
const NOOP_PALETTE: BotAvatarPalette = 'coral'

export function isBotAvatarPalette(value: unknown): value is BotAvatarPalette {
  return typeof value === 'string' && Object.hasOwn(BOT_AVATAR_PALETTES, value)
}

/** A preset name or a custom lowercase `#rrggbb`. */
export function isBotAvatarValue(value: unknown): value is BotAvatarValue {
  return isBotAvatarPalette(value) || isCustomAvatarColor(value)
}

/** Tile stops [light, dark] and mark color for an avatar value; presets keep a white mark. */
export function botAvatarColors(value: BotAvatarValue): { stops: BotAvatarStops; mark: string } {
  return avatarColors(value) ?? avatarColors(NOOP_PALETTE)!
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

/** The bot's stored avatar (bot.json `avatar`), or its derived default when absent or unknown. */
export function resolveBotAvatar(bot: { botId: string; avatar?: string | null }): BotAvatarSpec {
  return { palette: isBotAvatarValue(bot.avatar) ? bot.avatar : paletteForBotId(bot.botId) }
}

/** The bot's accent color: the dark stop of its avatar. */
export function botAccentColor(bot: { botId: string; avatar?: string | null }) {
  return botAvatarColors(resolveBotAvatar(bot).palette).stops[1]
}

/** A random preset for a new bot, avoiding presets already in use when possible. Never a custom color. */
export function randomBotPalette(
  inUse: readonly string[],
  random: () => number = Math.random
): BotAvatarPalette {
  const free = BOT_AVATAR_PALETTE_IDS.filter((id) => !inUse.includes(id))
  const pool = free.length ? free : BOT_AVATAR_PALETTE_IDS
  return pool[Math.floor(random() * pool.length) % pool.length]!
}
