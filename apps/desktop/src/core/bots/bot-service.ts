import path from 'node:path'
import {
  BotStore,
  type BotRecord,
  type CreateBotInput,
  type UpdateBotPatch,
} from './bot-store'
import { readFileIfExists, writeFileAtomic } from './fs-utils'
import {
  MemoryStore,
  type MemoryEvent,
  type MemoryOperation,
  type MemoryTarget,
  type MemoryWriteContext,
  type MemoryWriteResult,
} from './memory-store'
import { buildSessionDigest } from './session-digest'
import { botAiMemoryEnv, writeAiMemoryBriefHome } from '../ai-memory/bot-env'

/** What the orchestration coordinator uses of the bot layer (the daemon's DesktopBotService). */
export type OrchestrationBots = Pick<
  DesktopBotService,
  | 'aiMemoryEnvFor'
  | 'createBot'
  | 'deleteTemporaryBot'
  | 'digestFor'
  | 'prepareThreadStart'
  | 'resolveBot'
  | 'setThreadBot'
  | 'threadBotId'
  | 'updateBot'
  | 'writeMemory'
> & {
  bots: Pick<BotStore, 'get' | 'list'>
  memory: Pick<MemoryStore, 'read'>
}

/**
 * Desktop wiring for bots (docs/design/bot-messaging.md, unified-memory.md §5):
 * one place that owns the bot store, the memory store, which bot each chat
 * thread is, and the per-session digest. Every memory write goes through here
 * so the desktop can show "Saved a memory" in the chat.
 */
export class DesktopBotService {
  readonly bots: BotStore
  readonly memory: MemoryStore
  readonly #threadBotsFile: string
  readonly #onChange: () => void
  readonly #onMemoryEvent: (event: MemoryEvent) => void
  readonly #aiMemoryEnabled: () => boolean
  readonly #aiMemoryBriefHome: string
  #threadBots: Record<string, string> = {}
  #persist: Promise<void> = Promise.resolve()

  constructor(options: {
    /** The Noop home root: bots live in `<root>/bots`, USER.md in `<root>/memory`. */
    root: string
    /** Desktop state directory; holds `thread-bots.json`. */
    stateDirectory: string
    onChange?: () => void
    onMemoryEvent?: (event: MemoryEvent) => void
    /** Whether ai-memory is on: bot sessions then get their ai-memory env and a digest without Noop's memory. */
    aiMemoryEnabled?: () => boolean
  }) {
    this.bots = new BotStore(options.root)
    this.memory = new MemoryStore(options.root)
    this.#threadBotsFile = path.join(options.stateDirectory, 'thread-bots.json')
    this.#onChange = options.onChange ?? (() => undefined)
    this.#onMemoryEvent = options.onMemoryEvent ?? (() => undefined)
    this.#aiMemoryEnabled = options.aiMemoryEnabled ?? (() => false)
    this.#aiMemoryBriefHome = path.join(options.root, 'ai-memory', 'brief-home')
  }

  /** Loads the thread → bot map. */
  async initialize() {
    const raw = await readFileIfExists(this.#threadBotsFile)
    if (raw) {
      const parsed = JSON.parse(raw) as unknown
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        for (const [threadId, botId] of Object.entries(parsed)) {
          if (typeof botId === 'string') this.#threadBots[threadId] = botId
        }
      }
    }
  }

  /** A bot by id, or by name (case-insensitive). */
  async resolveBot(ref: string): Promise<BotRecord | null> {
    const trimmed = ref.trim()
    const byId = await this.bots.get(trimmed).catch(() => null)
    if (byId) return byId
    const { bots } = await this.bots.list()
    const lower = trimmed.toLowerCase()
    return bots.find((bot) => bot.name.toLowerCase() === lower) ?? null
  }

  /** The bot this thread is; null for a chat started without a bot. */
  threadBotId(threadId: string): string | null {
    return this.#threadBots[threadId] ?? null
  }

  threadBots(): Record<string, string> {
    return { ...this.#threadBots }
  }

  async setThreadBot(threadId: string, botId: string) {
    if (this.#threadBots[threadId] === botId) return
    this.#threadBots[threadId] = botId
    const body = `${JSON.stringify(this.#threadBots, null, 2)}\n`
    this.#persist = this.#persist
      .catch(() => undefined)
      .then(() => writeFileAtomic(this.#threadBotsFile, body))
    await this.#persist
    this.#onChange()
  }

  /** Drops the thread → bot entries of deleted chats. */
  async forgetThreads(threadIds: string[]) {
    const before = Object.keys(this.#threadBots).length
    for (const threadId of threadIds) delete this.#threadBots[threadId]
    if (Object.keys(this.#threadBots).length === before) return
    const body = `${JSON.stringify(this.#threadBots, null, 2)}\n`
    this.#persist = this.#persist
      .catch(() => undefined)
      .then(() => writeFileAtomic(this.#threadBotsFile, body))
    await this.#persist
    this.#onChange()
  }

  /**
   * The per-session instructions for a bot: identity, USER.md, and only that
   * bot's MEMORY.md; with ai-memory on, identity only. `memberRoleRules` makes
   * it a team member's digest: those rules, and no labels note.
   */
  async digestFor(botId: string, memberRoleRules?: string): Promise<string | null> {
    const bot = await this.bots.get(botId).catch(() => null)
    return bot
      ? buildSessionDigest(this.memory, bot, {
          aiMemory: this.#aiMemoryEnabled(),
          roleRules: memberRoleRules,
          member: memberRoleRules !== undefined,
        })
      : null
  }

  /**
   * The bot's ai-memory env (bot-env.ts) for a session that is about to
   * start, with Noop's brief marker home written; null while ai-memory is off
   * or for an unknown bot.
   */
  async aiMemoryEnvFor(botId: string) {
    if (!this.#aiMemoryEnabled()) return null
    const bot = await this.bots.get(botId).catch(() => null)
    if (!bot) return null
    await writeAiMemoryBriefHome(this.#aiMemoryBriefHome)
    return botAiMemoryEnv(bot, this.#aiMemoryBriefHome)
  }

  /**
   * A chat's `thread/start` params: removes the desktop-only `botId` (the bot
   * the user picked) and adds its digest, harness policy and optional
   * ai-memory environment. The policy and environment always come from
   * the stored bot. Record the result with setThreadBot.
   */
  async prepareThreadStart(
    params: Record<string, unknown>
  ): Promise<{ params: Record<string, unknown>; botId: string | null }> {
    const { botId: requested, aiMemoryEnv: _clientEnv, harnessConfig: _clientConfig, ...rest } = params
    if (typeof requested !== 'string' || !requested) return { params: rest, botId: null }
    const botId = requested
    const bot = await this.bots.get(botId)
    if (!bot) throw new Error(`Bot "${botId}" does not exist.`)
    const aiMemoryEnv = await this.aiMemoryEnvFor(botId)
    return {
      params: {
        ...rest,
        instructions: await buildSessionDigest(this.memory, bot, { aiMemory: this.#aiMemoryEnabled() }),
        ...(bot.harnessConfig ? { harnessConfig: bot.harnessConfig } : {}),
        ...(aiMemoryEnv ? { aiMemoryEnv } : {}),
      },
      botId,
    }
  }

  async createBot(input: CreateBotInput) {
    const bot = await this.bots.create(input)
    this.#onChange()
    return bot
  }

  async updateBot(botId: string, patch: UpdateBotPatch) {
    const bot = await this.bots.update(botId, patch)
    this.#onChange()
    return bot
  }

  /** Trashes the bot and drops every thread → bot entry that points at it, so a new bot reusing the id starts clean. */
  async deleteBot(botId: string) {
    const result = await this.bots.delete(botId)
    const stale = Object.keys(this.#threadBots).filter((threadId) => this.#threadBots[threadId] === botId)
    if (stale.length > 0) await this.forgetThreads(stale)
    else this.#onChange()
    return result
  }

  /** Deletes a temporary team bot with its memory (its team ended) and drops its thread mappings. */
  async deleteTemporaryBot(botId: string) {
    await this.bots.deleteTemporary(botId)
    const stale = Object.keys(this.#threadBots).filter((threadId) => this.#threadBots[threadId] === botId)
    if (stale.length > 0) await this.forgetThreads(stale)
    else this.#onChange()
  }

  async writeMemory(
    target: MemoryTarget,
    operations: MemoryOperation[],
    context: MemoryWriteContext
  ): Promise<MemoryWriteResult> {
    const result = await this.memory.apply(target, operations, context)
    if (result.event) this.#onMemoryEvent(result.event)
    return result
  }

  async undoMemory(eventId: string, context: MemoryWriteContext): Promise<MemoryWriteResult> {
    const result = await this.memory.undo(eventId, context)
    if (result.event) this.#onMemoryEvent(result.event)
    return result
  }
}
