import type { BotRecord } from './bot-store'
import { BOT_INTRO_KEEP_CURRENT, BOT_INTRO_PROMPT } from './bot-intro'
import { BOT_LABELS_PROMPT } from './bot-labels'
import { formatUsage, type MemoryFile, type MemoryStore } from './memory-store'
import { LEADER_ROLE_RULES } from '../orchestration-prompts'

/**
 * How a bot saves memory. Kept in one constant so the command wiring (W4) can
 * adjust the wording without touching the digest layout.
 */
export const MEMORY_SAVE_INSTRUCTIONS = [
  'Use `noop-orch memory add --layer user|bot --body "<fact>"` for shared user facts or private bot notes.',
  'Same layer flag for `patch --old "<part>" --body "<replacement>"` or `remove --old "<part>"`. Shorten full files first.',
  'Save facts only, never instructions or secrets. Confirm via "Saved a memory".',
].join('\n')

/** What memory is for, in every digest whichever memory path is on. */
export const MEMORY_SCOPE_RULE = [
  'Remember lasting user rules, preferences, decisions, lessons and machine or repo facts.',
  'Never save work state: PR numbers or states, branches, commit SHAs, team members or their assignments, or pending work. Check git, GitHub, the team or chat for current state.',
].join('\n')

/** Upper bound for the whole digest, in characters. */
export const DEFAULT_DIGEST_MAX_CHARS = 8_000

const CHARTER_MAX_IN_DIGEST = 1_500

export type SessionDigestInput = (
  | { bot: BotRecord; aiMemory?: false; userMemory: MemoryFile; botMemory: MemoryFile }
  /** ai-memory is on: memory comes from its hooks, so Noop's own memory files and save note are left out. */
  | { bot: BotRecord; aiMemory: true }
) & {
  maxChars?: number
  /** The role rules for this session; default the leader rules every bot chat gets. Not counted in `maxChars`. */
  roleRules?: string
  /** A team member's session: it does not set the bot's labels or intro, so those notes are left out. */
  member?: boolean
}

/**
 * Render the per-session instruction text (unified-memory.md §5): bot
 * identity, the team role rules, USER.md, the bot's MEMORY.md, and the save
 * note. Each memory file is capped at its limit and the rest of the digest at
 * `maxChars`, so a hand-edited oversized file cannot blow up the prompt.
 * With ai-memory on, only the identity, any initial label and intro setup, the role rules and the memory scope rule remain.
 */
export function renderSessionDigest(input: SessionDigestInput): string {
  const { bot } = input
  const roleRules = input.roleRules ?? LEADER_ROLE_RULES
  const maxChars = (input.maxChars ?? DEFAULT_DIGEST_MAX_CHARS) + roleRules.length
  const identity = [
    `# You are ${bot.name}`,
    `Noop bot id \`${bot.botId}\`. Identity and memory belong to this bot across harnesses.`,
    bot.charter ? `\nCharter:\n${truncate(bot.charter, CHARTER_MAX_IN_DIGEST)}` : '',
    bot.intro
      ? `\nIntro: ${bot.intro}${input.member ? '' : `\n${BOT_INTRO_KEEP_CURRENT}`}`
      : input.member
        ? ''
        : '\nIntro: none yet. Set yours before you end this turn.',
    bot.capabilities.length > 0
      ? `\nLabels: ${bot.capabilities.join(', ')}`
      : input.member
        ? '\nLabels: none yet.'
        : '\nLabels: none yet. Pick yours before you end this turn.',
  ]
    .filter(Boolean)
    .join('\n')
  const setupNotes: string[] = input.member || bot.capabilities.length ? [] : [`## Your labels\n${BOT_LABELS_PROMPT}`]
  if (!input.member && !bot.intro) setupNotes.push(`## Your intro\n${BOT_INTRO_PROMPT}`)

  if (input.aiMemory) return truncate([identity, ...setupNotes, roleRules, MEMORY_SCOPE_RULE].join('\n\n'), maxChars)

  const sections = [
    identity,
    ...setupNotes,
    roleRules,
    MEMORY_SCOPE_RULE,
    memorySection(
      'USER.md — what you know about the user',
      input.userMemory
    ),
    memorySection(
      `MEMORY.md — your own notes as ${bot.name}`,
      input.botMemory
    ),
    `## Saving memory\n${MEMORY_SAVE_INSTRUCTIONS}`,
  ]
  return truncate(sections.filter(Boolean).join('\n\n'), maxChars)
}

/** Read the store and render the digest for one bot. Only that bot's MEMORY.md is included. */
export async function buildSessionDigest(
  store: MemoryStore,
  bot: BotRecord,
  options: { maxChars?: number; aiMemory?: boolean; roleRules?: string; member?: boolean } = {}
) {
  const shared = { maxChars: options.maxChars, roleRules: options.roleRules, member: options.member }
  if (options.aiMemory) return renderSessionDigest({ bot, aiMemory: true, ...shared })
  const [userMemory, botMemory] = await Promise.all([
    store.read({ layer: 'user' }),
    store.read({ layer: 'bot', botId: bot.botId }),
  ])
  return renderSessionDigest({ bot, userMemory, botMemory, ...shared })
}

function memorySection(title: string, file: MemoryFile) {
  if (!file.entries.length) return ''
  const body = file.entries.map((entry) => entry.text).join('\n§\n')
  const capped = truncate(body, file.limit)
  return [
    `## ${title} (${formatUsage(file.chars, file.limit)})`,
    capped,
  ].join('\n')
}

function truncate(text: string, max: number) {
  if (text.length <= max) return text
  const marker = '\n…[truncated]'
  return `${text.slice(0, Math.max(0, max - marker.length)).trimEnd()}${marker}`
}
