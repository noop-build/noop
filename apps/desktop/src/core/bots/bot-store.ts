import { mkdir, readdir, rename, rm } from 'node:fs/promises'
import path from 'node:path'
import {
  isAgentHarnessId,
  type AgentHarnessId,
} from '@noop-build/unified-agent-runtime/catalog'
import {
  createSerialQueue,
  isNotFound,
  readFileIfExists,
  writeFileAtomic,
} from './fs-utils'
import type {
  BotAvatarPalette,
  BotAvatarValue,
  BotCreatedBy,
  BotListResult,
  BotLoadProblem,
  BotRecord,
  CreateBotInput,
  UpdateBotPatch,
} from '@noop-build/agent-runtime-contracts' with { 'resolution-mode': 'import' }
import { aiMemoryProjectFor, isReservedAiMemoryProject } from '../ai-memory/project-name'

export type {
  BotAvatarPalette,
  BotAvatarValue,
  BotCreatedBy,
  BotListResult,
  BotLoadProblem,
  BotRecord,
  CreateBotInput,
  UpdateBotPatch,
}

const BOT_AVATAR_PALETTES: Record<BotAvatarPalette, true> = {
  coral: true,
  honey: true,
  lime: true,
  mint: true,
  sky: true,
  violet: true,
  orchid: true,
  graphite: true,
}

/** Main's palette check for stored and patched bots; the UI's palettes live in noop-ui. */
export function isBotAvatarPalette(value: unknown): value is BotAvatarPalette {
  return typeof value === 'string' && Object.hasOwn(BOT_AVATAR_PALETTES, value)
}

/** A palette name as is, or a `#rrggbb` color in either case lowercased; null for anything else. */
export function normalizeBotAvatar(value: unknown): BotAvatarValue | null {
  if (isBotAvatarPalette(value)) return value
  if (typeof value === 'string' && COLOR_PATTERN.test(value)) return value.toLowerCase() as `#${string}`
  return null
}

export const BOT_NAME_MAX = 60
export const BOT_CHARTER_MAX = 4_000
export const BOT_INTRO_MAX = 140
export const BOT_CAPABILITY_MAX = 40
export const BOT_CAPABILITIES_MAX = 20

const BOT_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,47}$/
const COLOR_PATTERN = /^#[0-9a-fA-F]{6}$/
const TRASH_DIR = '.trash'
const BOT_FILE = 'bot.json'
const BOT_WORKSPACE_DIR = 'workspace'

export class BotValidationError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'BotValidationError'
  }
}

export class BotNotFoundError extends Error {
  constructor(botId: string) {
    super(`Bot "${botId}" does not exist.`)
    this.name = 'BotNotFoundError'
  }
}

export function isValidBotId(value: unknown): value is string {
  return typeof value === 'string' && BOT_ID_PATTERN.test(value)
}

/** Turn a display name into a botId slug. Falls back to "bot" for names with no latin letters or digits. */
export function slugifyBotName(name: string) {
  const slug = name
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/g, '')
  return slug || 'bot'
}

export class BotStore {
  readonly root: string
  readonly botsDir: string
  readonly #now: () => Date
  readonly #locked = createSerialQueue()

  /** @param root The Noop home root (`NoopHome.root`); bots live in `<root>/bots`. */
  constructor(root: string, options: { now?: () => Date } = {}) {
    this.root = root
    this.botsDir = path.join(root, 'bots')
    this.#now = options.now ?? (() => new Date())
  }

  botDir(botId: string) {
    return path.join(this.botsDir, assertBotId(botId))
  }

  botFile(botId: string) {
    return path.join(this.botDir(botId), BOT_FILE)
  }

  /** The folder a bot's chats run in: its own `<bots>/<id>/workspace`. */
  folderFor(botId: string) {
    return path.join(this.botDir(botId), BOT_WORKSPACE_DIR)
  }

  async list(): Promise<BotListResult> {
    let entries: string[]
    try {
      entries = await readdir(this.botsDir)
    } catch (error) {
      if (isNotFound(error)) return { bots: [], problems: [] }
      throw error
    }
    const bots: BotRecord[] = []
    const problems: BotLoadProblem[] = []
    for (const entry of entries.sort()) {
      if (!isValidBotId(entry)) continue
      const file = path.join(this.botsDir, entry, BOT_FILE)
      try {
        const raw = await readFileIfExists(file)
        if (raw === null) {
          // A folder without bot.json is not a bot (yet); only report real folders.
          continue
        }
        bots.push(parseBotRecord(raw, entry))
      } catch (error) {
        problems.push({ botId: entry, path: file, error: errorMessage(error) })
      }
    }
    bots.sort(
      (a, b) => a.createdAt.localeCompare(b.createdAt) || a.botId.localeCompare(b.botId)
    )
    return { bots, problems }
  }

  /** Returns null when the bot does not exist. Throws when bot.json is corrupt. */
  async get(botId: string): Promise<BotRecord | null> {
    if (!isValidBotId(botId)) return null
    const raw = await readFileIfExists(this.botFile(botId))
    if (raw === null) return null
    return parseBotRecord(raw, botId)
  }

  async create(input: CreateBotInput): Promise<BotRecord> {
    return this.#locked(() => this.#createUnlocked(input))
  }

  async update(botId: string, patch: UpdateBotPatch): Promise<BotRecord> {
    return this.#locked(async () => {
      const file = this.botFile(botId)
      const raw = await readFileIfExists(file)
      if (raw === null) throw new BotNotFoundError(botId)
      const existing = JSON.parse(raw) as Record<string, unknown>
      const current = parseBotRecord(raw, botId)
      const validated = validatePatch(patch, current)
      if (validated.name !== undefined && validated.name !== current.name) {
        await this.#assertNameFree({ botId, name: validated.name })
      }
      const next: BotRecord = {
        ...current,
        ...validated,
        botId: current.botId,
        createdBy: current.createdBy,
        createdAt: current.createdAt,
        updatedAt: this.#now().toISOString(),
      }
      // An empty intro clears it.
      if (!next.intro) delete next.intro
      // Keep unknown fields written by newer versions.
      await writeFileAtomic(file, serialize({ ...existing, ...next }, next))
      return next
    })
  }

  /** Moves the bot folder (identity and memory) to `<root>/bots/.trash/` instead of deleting it. */
  async delete(botId: string): Promise<{ trashedTo: string }> {
    return this.#locked(async () => {
      const dir = this.botDir(botId)
      const trashDir = path.join(this.botsDir, TRASH_DIR)
      await mkdir(trashDir, { recursive: true })
      const stamp = this.#now().toISOString().replace(/[:.]/g, '-')
      const target = path.join(trashDir, `${botId}-${stamp}`)
      try {
        await rename(dir, target)
      } catch (error) {
        if (isNotFound(error)) throw new BotNotFoundError(botId)
        throw error
      }
      return { trashedTo: target }
    })
  }

  /** Deletes a temporary bot's folder (identity and memory) for good; no trash. */
  async deleteTemporary(botId: string): Promise<void> {
    return this.#locked(async () => {
      const bot = await this.get(botId)
      if (!bot) return
      if (!bot.temporary) throw new BotValidationError(`Bot "${botId}" is not temporary.`)
      await rm(this.botDir(botId), { recursive: true, force: true })
    })
  }

  async #createUnlocked(input: CreateBotInput): Promise<BotRecord> {
    const fields = validatePatch({
      name: input.name,
      charter: input.charter ?? '',
      harness: input.harness,
      accountRef: input.accountRef ?? null,
      modelRef: input.modelRef ?? null,
      capabilities: input.capabilities ?? [],
      recruitable: input.recruitable ?? true,
      harnessConfig: input.harnessConfig,
      ...(input.hostMcpServers !== undefined ? { hostMcpServers: input.hostMcpServers } : {}),
      ...(input.intro !== undefined ? { intro: input.intro } : {}),
      ...(input.emoji !== undefined ? { emoji: input.emoji } : {}),
      ...(input.color !== undefined ? { color: input.color } : {}),
      ...(input.avatar !== undefined ? { avatar: input.avatar } : {}),
    })
    const createdBy = validateCreatedBy(input.createdBy)
    const botId = await this.#uniqueBotId(slugifyBotName(fields.name!))
    await this.#assertNameFree({ botId, name: fields.name! })
    const now = this.#now().toISOString()
    const record: BotRecord = {
      botId,
      name: fields.name!,
      charter: fields.charter!,
      harness: fields.harness!,
      accountRef: fields.accountRef ?? null,
      modelRef: fields.modelRef ?? null,
      capabilities: fields.capabilities!,
      recruitable: fields.recruitable!,
      ...(fields.harnessConfig ? { harnessConfig: fields.harnessConfig } : {}),
      ...(fields.hostMcpServers === false ? { hostMcpServers: false } : {}),
      createdBy,
      ...(fields.intro ? { intro: fields.intro } : {}),
      ...(fields.emoji !== undefined ? { emoji: fields.emoji } : {}),
      ...(fields.color !== undefined ? { color: fields.color } : {}),
      ...(fields.avatar !== undefined ? { avatar: fields.avatar } : {}),
      ...(input.temporary ? { temporary: true } : {}),
      createdAt: now,
      updatedAt: now,
    }
    await mkdir(this.botDir(botId), { recursive: true })
    await writeFileAtomic(this.botFile(botId), serialize(record, record))
    return record
  }

  async #uniqueBotId(base: string) {
    const taken = new Set<string>()
    try {
      for (const entry of await readdir(this.botsDir)) taken.add(entry)
    } catch (error) {
      if (!isNotFound(error)) throw error
    }
    if (!taken.has(base)) return base
    for (let n = 2; ; n += 1) {
      const candidate = `${base}-${n}`
      if (!taken.has(candidate)) return candidate
    }
  }

  /**
   * A bot's name is its ai-memory project key once normalized
   * (memory-ai-memory.md §4.4), so two bots may not share it after
   * normalization, and reserved project names are refused.
   */
  async #assertNameFree(bot: { botId: string; name: string }) {
    const project = aiMemoryProjectFor(bot)
    if (isReservedAiMemoryProject(project)) {
      throw new BotValidationError(`The name "${bot.name}" is reserved. Choose another name.`)
    }
    const { bots } = await this.list()
    const clash = bots.find((other) => other.botId !== bot.botId && aiMemoryProjectFor(other) === project)
    if (clash) {
      throw new BotValidationError(
        `A bot named "${clash.name}" already exists. Bot names must differ by more than case, spaces, or punctuation.`
      )
    }
  }
}

/** Parse and validate a bot.json body. Unknown fields are tolerated (and dropped from the result). */
export function parseBotRecord(raw: string, expectedBotId?: string): BotRecord {
  let value: unknown
  try {
    value = JSON.parse(raw)
  } catch {
    throw new BotValidationError('bot.json is not valid JSON.')
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new BotValidationError('bot.json must be a JSON object.')
  }
  const v = value as Record<string, unknown>
  if (!isValidBotId(v.botId)) throw new BotValidationError('botId is invalid.')
  if (expectedBotId !== undefined && v.botId !== expectedBotId) {
    throw new BotValidationError(
      `botId "${v.botId}" does not match its folder "${expectedBotId}".`
    )
  }
  const fields = validatePatch({
    name: v.name as string,
    charter: (v.charter ?? '') as string,
    harness: v.harness as AgentHarnessId,
    accountRef: (v.accountRef ?? null) as string | null,
    modelRef: (v.modelRef ?? null) as string | null,
    capabilities: (v.capabilities ?? []) as string[],
    recruitable: (v.recruitable ?? true) as boolean,
    harnessConfig: v.harnessConfig as BotRecord['harnessConfig'],
    ...(v.hostMcpServers !== undefined ? { hostMcpServers: v.hostMcpServers as boolean } : {}),
    ...(v.intro !== undefined && v.intro !== null ? { intro: v.intro as string } : {}),
    ...(v.emoji !== undefined && v.emoji !== null ? { emoji: v.emoji as string } : {}),
    ...(v.color !== undefined && v.color !== null ? { color: v.color as string } : {}),
    // Unknown values (such as old cartoon avatar objects or removed palettes) are dropped; the UI derives a palette.
    ...(normalizeBotAvatar(v.avatar) ? { avatar: v.avatar as BotAvatarValue } : {}),
  })
  const createdBy = validateCreatedBy(v.createdBy)
  if (typeof v.createdAt !== 'string' || !v.createdAt) {
    throw new BotValidationError('createdAt is required.')
  }
  const updatedAt = typeof v.updatedAt === 'string' && v.updatedAt ? v.updatedAt : v.createdAt
  return {
    botId: v.botId,
    name: fields.name!,
    charter: fields.charter!,
    harness: fields.harness!,
    accountRef: fields.accountRef ?? null,
    modelRef: fields.modelRef ?? null,
    capabilities: fields.capabilities!,
    recruitable: fields.recruitable!,
    ...(fields.harnessConfig ? { harnessConfig: fields.harnessConfig } : {}),
    ...(fields.hostMcpServers === false ? { hostMcpServers: false } : {}),
    createdBy,
    ...(fields.intro ? { intro: fields.intro } : {}),
    ...(fields.emoji !== undefined ? { emoji: fields.emoji } : {}),
    ...(fields.color !== undefined ? { color: fields.color } : {}),
    ...(fields.avatar !== undefined ? { avatar: fields.avatar } : {}),
    ...(v.temporary === true ? { temporary: true } : {}),
    createdAt: v.createdAt,
    updatedAt,
  }
}

function validatePatch(patch: UpdateBotPatch, current?: BotRecord): UpdateBotPatch {
  const out: UpdateBotPatch = {}
  if (patch.name !== undefined) {
    if (typeof patch.name !== 'string') throw new BotValidationError('name must be a string.')
    const name = patch.name.trim().replace(/\s+/g, ' ')
    if (!name) throw new BotValidationError('name is required.')
    if (name.length > BOT_NAME_MAX) {
      throw new BotValidationError(`name must be at most ${BOT_NAME_MAX} characters.`)
    }
    out.name = name
  }
  if (patch.charter !== undefined) {
    if (typeof patch.charter !== 'string') throw new BotValidationError('charter must be a string.')
    const charter = patch.charter.trim()
    if (charter.length > BOT_CHARTER_MAX) {
      throw new BotValidationError(`charter must be at most ${BOT_CHARTER_MAX} characters.`)
    }
    out.charter = charter
  }
  if (patch.intro !== undefined) {
    if (typeof patch.intro !== 'string') throw new BotValidationError('intro must be a string.')
    const intro = patch.intro.replace(/\s+/g, ' ').trim()
    if (intro.length > BOT_INTRO_MAX) {
      throw new BotValidationError(`intro must be at most ${BOT_INTRO_MAX} characters.`)
    }
    out.intro = intro
  }
  if (patch.harness !== undefined) {
    if (!isAgentHarnessId(patch.harness)) {
      throw new BotValidationError(`harness "${String(patch.harness)}" is not a known agent.`)
    }
    out.harness = patch.harness
  }
  if ((patch.harnessConfig ?? current?.harnessConfig) && (patch.harness ?? current?.harness) !== 'claude') {
    throw new BotValidationError('harnessConfig requires the claude harness.')
  }
  if (patch.harnessConfig !== undefined) {
    const config = patch.harnessConfig
    const isObject = (v: unknown) => !!v && typeof v === 'object' && !Array.isArray(v)
    if (!isObject(config) || Object.keys(config).some(key => key !== 'claude') || !isObject(config.claude)) {
      throw new BotValidationError('harnessConfig must contain only a claude object.')
    }
    for (const [key, value] of Object.entries(config.claude)) {
      if (key === 'settings' && isObject(value)) continue
      if (key === 'permissionMode' && typeof value === 'string' && ['default', 'acceptEdits', 'bypassPermissions'].includes(value)) continue
      if (Array.isArray(value) && value.every(item => typeof item === 'string')) {
        if (['tools', 'allowedTools', 'disallowedTools', 'additionalDirectories'].includes(key)) continue
        if (key === 'settingSources' && value.every(source => ['user', 'project', 'local'].includes(source))) continue
      }
      throw new BotValidationError('Invalid harnessConfig.claude.' + key + '.')
    }
    out.harnessConfig = config
  }
  if (patch.accountRef !== undefined) out.accountRef = optionalRef(patch.accountRef, 'accountRef')
  if (patch.modelRef !== undefined) out.modelRef = optionalRef(patch.modelRef, 'modelRef')
  if (patch.capabilities !== undefined) {
    if (!Array.isArray(patch.capabilities)) {
      throw new BotValidationError('capabilities must be an array of strings.')
    }
    const caps: string[] = []
    for (const cap of patch.capabilities) {
      if (typeof cap !== 'string') throw new BotValidationError('capabilities must be strings.')
      const trimmed = cap.trim()
      if (!trimmed) continue
      if (trimmed.length > BOT_CAPABILITY_MAX) {
        throw new BotValidationError(
          `capability "${trimmed.slice(0, 20)}…" must be at most ${BOT_CAPABILITY_MAX} characters.`
        )
      }
      if (!caps.includes(trimmed)) caps.push(trimmed)
    }
    if (caps.length > BOT_CAPABILITIES_MAX) {
      throw new BotValidationError(`at most ${BOT_CAPABILITIES_MAX} capabilities.`)
    }
    out.capabilities = caps
  }
  if (patch.recruitable !== undefined) {
    if (typeof patch.recruitable !== 'boolean') {
      throw new BotValidationError('recruitable must be a boolean.')
    }
    out.recruitable = patch.recruitable
  }
  if (patch.hostMcpServers !== undefined) {
    if (typeof patch.hostMcpServers !== 'boolean') {
      throw new BotValidationError('hostMcpServers must be a boolean.')
    }
    out.hostMcpServers = patch.hostMcpServers
  }
  if (patch.emoji !== undefined) {
    if (typeof patch.emoji !== 'string' || patch.emoji.length > 16) {
      throw new BotValidationError('emoji must be a short string.')
    }
    out.emoji = patch.emoji
  }
  if (patch.color !== undefined) {
    if (typeof patch.color !== 'string' || !COLOR_PATTERN.test(patch.color)) {
      throw new BotValidationError('color must be a #rrggbb hex color.')
    }
    out.color = patch.color.toLowerCase()
  }
  if (patch.avatar !== undefined) {
    const avatar = normalizeBotAvatar(patch.avatar)
    if (!avatar) throw new BotValidationError('avatar must be a palette name or a #rrggbb hex color.')
    out.avatar = avatar
  }
  return out
}

function optionalRef(value: unknown, field: string): string | null {
  if (value === null) return null
  if (typeof value !== 'string') throw new BotValidationError(`${field} must be a string or null.`)
  const trimmed = value.trim()
  if (!trimmed) return null
  if (trimmed.length > 200) throw new BotValidationError(`${field} is too long.`)
  return trimmed
}

function validateCreatedBy(value: unknown): BotCreatedBy {
  if (value === 'user' || value === 'system') return value
  if (typeof value === 'string' && value.startsWith('bot:') && isValidBotId(value.slice(4))) {
    return value as BotCreatedBy
  }
  throw new BotValidationError('createdBy must be "user", "system", or "bot:<botId>".')
}

function assertBotId(botId: string) {
  if (!isValidBotId(botId)) throw new BotValidationError(`botId "${botId}" is invalid.`)
  return botId
}

/** Serialize with known fields in a stable order, followed by any extra fields from `merged`. */
function serialize(merged: object, record: BotRecord) {
  const ordered: Record<string, unknown> = {
    botId: record.botId,
    name: record.name,
    charter: record.charter,
    harness: record.harness,
    accountRef: record.accountRef,
    modelRef: record.modelRef,
    capabilities: record.capabilities,
    recruitable: record.recruitable,
    ...(record.harnessConfig ? { harnessConfig: record.harnessConfig } : {}),
    ...(record.hostMcpServers === false ? { hostMcpServers: false } : {}),
    createdBy: record.createdBy,
    ...(record.intro ? { intro: record.intro } : {}),
    ...(record.emoji !== undefined ? { emoji: record.emoji } : {}),
    ...(record.color !== undefined ? { color: record.color } : {}),
    ...(record.avatar !== undefined ? { avatar: record.avatar } : {}),
    ...(record.temporary ? { temporary: true } : {}),
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  }
  for (const [key, value] of Object.entries(merged)) {
    if (!(key in ordered) && !KNOWN_FIELDS.has(key)) ordered[key] = value
  }
  return `${JSON.stringify(ordered, null, 2)}\n`
}

const KNOWN_FIELDS = new Set([
  'botId',
  'name',
  'charter',
  'harness',
  'accountRef',
  'modelRef',
  'capabilities',
  'recruitable',
  'hostMcpServers',
  'harnessConfig',
  'createdBy',
  'intro',
  'emoji',
  'color',
  'avatar',
  'temporary',
  'createdAt',
  'updatedAt',
])

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error)
}
