// Pure view-model helpers for the Bots UI. No Node or DOM imports:
// the UI bundles this file and `tsx --test` runs its tests.
import type {
  BotRecord,
  BotTemplate,
  CreateBotInput,
  MemoryEvent,
  UpdateBotPatch,
} from '@noop-build/agent-runtime-contracts'
import type { AgentHarnessId } from './catalog'
import {
  botAvatarColors,
  paletteForBotId,
  resolveBotAvatar,
  type BotAvatarSpec,
} from './bot-avatar'

// Mirrors Desktop's core/bots/bot-store.ts. The store re-validates every write; these
// only let the form explain a problem before the round trip.
export const BOT_FORM_NAME_MAX = 60
export const BOT_FORM_CHARTER_MAX = 4_000
export const BOT_FORM_INTRO_MAX = 140
export const BOT_FORM_CAPABILITY_MAX = 40
export const BOT_FORM_CAPABILITIES_MAX = 20

export const CHARTER_PLACEHOLDER =
  'Who this bot is and how it works. For example: "Reviews pull requests for bugs and security issues. Ranks each finding P0–P3, cites file and line, and stays terse."'

export type BotFormState = {
  /** null = start from scratch. */
  templateId: string | null
  name: string
  avatar: BotAvatarSpec
  /** One sentence shown beside the bot in the picker. */
  intro: string
  charter: string
  harness: AgentHarnessId | ''
  modelRef: string
  /** App Server accountRef for this harness; '' = the harness's default account. */
  accountRef: string
  capabilities: string[]
  recruitable: boolean
}

export type BotFormErrors = Partial<
  Record<'name' | 'intro' | 'charter' | 'harness' | 'capabilities', string>
>

export function emptyBotForm(
  harness: AgentHarnessId | '',
  avatar: BotAvatarSpec = { palette: paletteForBotId('') }
): BotFormState {
  return {
    templateId: null,
    name: '',
    avatar,
    intro: '',
    charter: '',
    harness,
    modelRef: '',
    accountRef: '',
    capabilities: [],
    recruitable: true,
  }
}

/**
 * Fill the form from a template. The harness the user already picked (possibly
 * none yet) is kept, so a template never picks the agent for them.
 */
/** A bot template as the UI reads it: hosts whose templates have no intro may leave it out. */
export type BotTemplateView = Omit<BotTemplate, 'intro'> & { intro?: string }

export function applyBotTemplate(form: BotFormState, template: BotTemplateView): BotFormState {
  return {
    ...form,
    templateId: template.templateId,
    name: template.name,
    avatar: { palette: paletteForBotId(template.templateId) },
    intro: template.intro ?? '',
    charter: template.charter,
    capabilities: [...template.capabilities],
  }
}

export function botFormFromRecord(bot: BotRecord): BotFormState {
  return {
    templateId: null,
    name: bot.name,
    avatar: resolveBotAvatar(bot),
    intro: bot.intro ?? '',
    charter: bot.charter,
    harness: bot.harness,
    modelRef: bot.modelRef ?? '',
    accountRef: bot.accountRef ?? '',
    capabilities: [...bot.capabilities],
    recruitable: bot.recruitable,
  }
}

/**
 * @param availableHarnesses Harnesses detected on this computer. A bot that
 * already runs on an undetected harness may keep it (`currentHarness`).
 * @param nameOptional True when creating: a blank name is allowed (the host names it `New bot`).
 */
export function validateBotForm(
  form: BotFormState,
  availableHarnesses: readonly AgentHarnessId[],
  currentHarness?: AgentHarnessId,
  nameOptional = false
): BotFormErrors {
  const errors: BotFormErrors = {}
  const name = form.name.trim()
  if (!name) {
    if (!nameOptional) errors.name = 'Give the bot a name.'
  } else if (name.length > BOT_FORM_NAME_MAX) {
    errors.name = `Keep the name under ${BOT_FORM_NAME_MAX} characters.`
  }
  if (normalizeIntro(form.intro).length > BOT_FORM_INTRO_MAX) {
    errors.intro = `Keep the intro under ${BOT_FORM_INTRO_MAX} characters.`
  }
  if (form.charter.trim().length > BOT_FORM_CHARTER_MAX) {
    errors.charter = `Keep the charter under ${BOT_FORM_CHARTER_MAX.toLocaleString('en-US')} characters.`
  }
  if (!form.harness) errors.harness = 'Pick the agent this bot runs on.'
  else if (!availableHarnesses.includes(form.harness) && form.harness !== currentHarness) {
    errors.harness = 'That agent is not available on this computer.'
  }
  if (form.capabilities.length > BOT_FORM_CAPABILITIES_MAX) {
    errors.capabilities = `At most ${BOT_FORM_CAPABILITIES_MAX} capabilities.`
  }
  return errors
}

export function hasBotFormErrors(errors: BotFormErrors) {
  return Object.keys(errors).length > 0
}

/** Add one or more comma-separated capabilities, trimmed and de-duplicated. */
export function addCapabilities(current: readonly string[], raw: string): string[] {
  const next = [...current]
  for (const part of raw.split(',')) {
    const cap = part.trim().replace(/\s+/g, '-').toLowerCase().slice(0, BOT_FORM_CAPABILITY_MAX)
    if (cap && !next.includes(cap)) next.push(cap)
  }
  return next
}

/** The intro as the store keeps it: whitespace collapsed, trimmed. */
export function normalizeIntro(intro: string) {
  return intro.replace(/\s+/g, ' ').trim()
}

export function botFormToCreateInput(form: BotFormState): Omit<CreateBotInput, 'createdBy'> {
  if (!form.harness) throw new Error('A bot needs a harness.')
  const intro = normalizeIntro(form.intro)
  return {
    name: form.name.trim(),
    ...(intro ? { intro } : {}),
    charter: form.charter.trim(),
    harness: form.harness,
    modelRef: form.modelRef.trim() || null,
    accountRef: form.accountRef || null,
    capabilities: form.capabilities,
    recruitable: form.recruitable,
    avatar: form.avatar.palette,
    // The accent color other surfaces read follows the avatar's dark stop.
    color: botAvatarColors(form.avatar.palette).stops[1].toLowerCase(),
  }
}

/** Only the fields the user changed; an empty patch means nothing to save. */
export function botFormToPatch(form: BotFormState, bot: BotRecord): UpdateBotPatch {
  const next = botFormToCreateInput(form)
  const patch: UpdateBotPatch = {}
  if (next.name !== bot.name) patch.name = next.name
  if ((next.intro ?? '') !== (bot.intro ?? '')) patch.intro = next.intro ?? ''
  if (next.charter !== bot.charter) patch.charter = next.charter
  if (next.harness !== bot.harness) patch.harness = next.harness
  if ((next.modelRef ?? null) !== (bot.modelRef ?? null)) patch.modelRef = next.modelRef ?? null
  if ((next.accountRef ?? null) !== (bot.accountRef ?? null)) patch.accountRef = next.accountRef ?? null
  if (next.capabilities!.join('\n') !== bot.capabilities.join('\n')) {
    patch.capabilities = next.capabilities
  }
  if (next.recruitable !== bot.recruitable) patch.recruitable = next.recruitable
  const current = resolveBotAvatar(bot)
  if (next.avatar !== current.palette) {
    patch.avatar = next.avatar
    patch.color = next.color
  }
  return patch
}

/** "Default bot" (a system bot), "Created by you", or "Recruited by <bot>". */
export function botOriginLabel(bot: BotRecord, bots: readonly BotRecord[]) {
  if (bot.createdBy === 'system') return 'Default bot'
  if (bot.createdBy === 'user') return 'Created by you'
  const creatorId = bot.createdBy.slice('bot:'.length)
  const creator = bots.find((candidate) => candidate.botId === creatorId)
  return `Recruited by ${creator?.name ?? creatorId}`
}

/** First sentence (or line) of a charter, for cards. */
export function charterSummary(charter: string, max = 140) {
  const text = charter.trim().split('\n')[0]!.trim()
  if (!text) return ''
  const sentence = /^(.+?[.!?])(\s|$)/.exec(text)?.[1] ?? text
  return sentence.length > max ? `${sentence.slice(0, max - 1).trimEnd()}…` : sentence
}

export function resolveThreadBotId(
  snapshot: { threadBots: Record<string, string> } | null,
  threadId: string | null | undefined
) {
  if (!snapshot || !threadId) return null
  return snapshot.threadBots[threadId] ?? null
}

// ---- memory budget ----

export type MemoryBudget = {
  chars: number
  limit: number
  /** 0–100, clamped. */
  percent: number
  tone: 'ok' | 'warn' | 'full'
  label: string
}

export function memoryBudget(chars: number, limit: number): MemoryBudget {
  const ratio = limit > 0 ? chars / limit : 1
  const percent = Math.max(0, Math.min(100, Math.round(ratio * 100)))
  return {
    chars,
    limit,
    percent,
    tone: ratio >= 0.95 ? 'full' : ratio >= 0.8 ? 'warn' : 'ok',
    label: `${chars.toLocaleString('en-US')} / ${limit.toLocaleString('en-US')} chars`,
  }
}

/** The file's size after replacing (or adding) one entry, counted the way the store counts it. */
export function projectedMemoryChars(
  entries: readonly { id: string; text: string }[],
  draft: string,
  replaceEntryId?: string | null
) {
  const texts = entries
    .filter((entry) => entry.id !== replaceEntryId)
    .map((entry) => entry.text)
  const content = draft.trim()
  if (content) texts.push(content)
  return texts.join('\n§\n').length
}

// ---- memory events → "Saved a memory" indicator ----

function parseMemoryEntries(raw: string) {
  const entries: string[] = []
  for (const part of raw.replace(/\r\n?/g, '\n').split(/^§[ \t]*$/m)) {
    const text = part.trim()
    if (text && !entries.includes(text)) entries.push(text)
  }
  return entries
}

export type MemoryEventIndicator = {
  eventId: string
  verb: 'Saved a memory' | 'Updated a memory' | 'Removed a memory' | 'Updated memories' | 'Undid a memory change'
  /** "About you" or "<bot>'s memory". */
  layerLabel: string
  /** The entry text that changed (the removed text for a removal). */
  text: string
  /** Who wrote it: "You" or the bot's name. */
  actor: string
  target: { layer: 'user' } | { layer: 'bot'; botId: string }
}

export function memoryEventIndicator(
  event: MemoryEvent,
  bots: readonly Pick<BotRecord, 'botId' | 'name'>[]
): MemoryEventIndicator {
  const before = parseMemoryEntries(event.before)
  const after = parseMemoryEntries(event.after)
  const added = after.filter((entry) => !before.includes(entry))
  const removed = before.filter((entry) => !after.includes(entry))
  const verb: MemoryEventIndicator['verb'] =
    event.op === 'undo'
      ? 'Undid a memory change'
      : event.op === 'add'
        ? 'Saved a memory'
        : event.op === 'patch'
          ? 'Updated a memory'
          : event.op === 'remove'
            ? 'Removed a memory'
            : added.length > 0 && removed.length === 0 && added.length === 1
              ? 'Saved a memory'
              : 'Updated memories'
  const text = (added.length > 0 ? added : removed).join('\n')
  const nameOf = (botId: string) => bots.find((bot) => bot.botId === botId)?.name ?? botId
  const actor = event.by === 'user' ? 'You' : nameOf(event.by.slice('bot:'.length))
  const target: MemoryEventIndicator['target'] =
    event.layer === 'bot' && event.botId
      ? { layer: 'bot', botId: event.botId }
      : { layer: 'user' }
  return {
    eventId: event.id,
    verb,
    layerLabel: target.layer === 'user' ? 'About you' : `${nameOf(target.botId)}'s memory`,
    text,
    actor,
    target,
  }
}

/** Events that can still be undone: not undo events themselves, and not already undone. */
export function undoableMemoryEventIds(events: readonly MemoryEvent[]) {
  const undone = new Set(events.filter((e) => e.op === 'undo' && e.undoOf).map((e) => e.undoOf!))
  return new Set(events.filter((e) => e.op !== 'undo' && !undone.has(e.id)).map((e) => e.id))
}

/** One thread's memory events, oldest first, for inline transcript indicators. */
export function memoryEventsForThread(events: readonly MemoryEvent[], threadId: string | null | undefined) {
  if (!threadId) return []
  return events
    .filter((event) => event.threadId === threadId)
    .slice()
    .sort((a, b) => a.ts.localeCompare(b.ts))
}

/** Newest first, de-duplicated by id; keeps at most `limit`. */
export function mergeMemoryEvents(
  current: readonly MemoryEvent[],
  incoming: readonly MemoryEvent[],
  limit = 200
) {
  const byId = new Map<string, MemoryEvent>()
  for (const event of [...incoming, ...current]) if (!byId.has(event.id)) byId.set(event.id, event)
  return [...byId.values()].sort((a, b) => b.ts.localeCompare(a.ts)).slice(0, limit)
}

/**
 * Strip Electron's "Error invoking remote method 'x': Error: " prefix. A
 * non-Error value gives `fallback` when one is passed, else its string form.
 */
export function ipcErrorMessage(error: unknown, fallback?: string) {
  if (!(error instanceof Error) && fallback !== undefined) return fallback
  const message = error instanceof Error ? error.message : String(error)
  return message.replace(/^Error invoking remote method '[^']+': (\w*Error: )?/, '')
}
