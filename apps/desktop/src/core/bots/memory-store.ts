import { createHash, randomUUID } from 'node:crypto'
import { appendFile, mkdir } from 'node:fs/promises'
import path from 'node:path'
import { isValidBotId } from './bot-store'
import { createSerialQueue, readFileIfExists, writeFileAtomic } from './fs-utils'
import type {
  MemoryEntry,
  MemoryEvent,
  MemoryLayer,
  MemoryOperation,
  MemoryTarget,
} from '@noop-build/agent-runtime-contracts' with { 'resolution-mode': 'import' }

export type { MemoryEntry, MemoryEvent, MemoryLayer, MemoryOperation, MemoryTarget }

/**
 * Noop's own memory store (docs/design/unified-memory.md §3–§4):
 * - `<root>/memory/USER.md`: what all bots know about the user.
 * - `<root>/bots/<botId>/MEMORY.md`: one bot's own notes.
 * Entries are separated by a line holding only `§`. Files are bounded; a write
 * whose result is over the limit is refused so the bot consolidates.
 */

/** Who is writing. A bot may write USER.md and only its own MEMORY.md; the user may write anything. */
export type MemoryActor = { kind: 'user' } | { kind: 'bot'; botId: string }

export interface MemoryFile {
  layer: MemoryLayer
  botId: string | null
  path: string
  entries: MemoryEntry[]
  chars: number
  limit: number
  /** e.g. `67% — 1,474/2,200 chars` */
  usage: string
}

export interface MemoryWriteResult {
  /** False when the write was a no-op (e.g. adding an entry that already exists). */
  changed: boolean
  event: MemoryEvent | null
  file: MemoryFile
}

export type MemoryWriteErrorCode =
  | 'budget'
  | 'secret'
  | 'ownership'
  | 'no-match'
  | 'ambiguous'
  | 'invalid'
  | 'undo-conflict'
  | 'not-found'

export class MemoryWriteError extends Error {
  readonly code: MemoryWriteErrorCode
  constructor(code: MemoryWriteErrorCode, message: string) {
    super(message)
    this.name = 'MemoryWriteError'
    this.code = code
  }
}

export const DEFAULT_MEMORY_LIMITS: Readonly<Record<MemoryLayer, number>> = {
  user: 1_375,
  bot: 2_200,
}

export const MEMORY_ENTRY_DELIMITER = '\n§\n'

export interface MemoryStoreOptions {
  limits?: Partial<Record<MemoryLayer, number>>
  now?: () => Date
}

export interface MemoryWriteContext {
  actor: MemoryActor
  threadId?: string
}

export class MemoryStore {
  readonly root: string
  readonly limits: Readonly<Record<MemoryLayer, number>>
  readonly #now: () => Date
  readonly #locked = createSerialQueue()

  /** @param root The Noop home root (`NoopHome.root`). */
  constructor(root: string, options: MemoryStoreOptions = {}) {
    this.root = root
    this.limits = { ...DEFAULT_MEMORY_LIMITS, ...options.limits }
    this.#now = options.now ?? (() => new Date())
  }

  get eventsPath() {
    return path.join(this.root, 'memory', 'events.jsonl')
  }

  pathFor(target: MemoryTarget) {
    if (target.layer === 'user') return path.join(this.root, 'memory', 'USER.md')
    assertBotId(target.botId)
    return path.join(this.root, 'bots', target.botId, 'MEMORY.md')
  }

  async read(target: MemoryTarget): Promise<MemoryFile> {
    const raw = (await readFileIfExists(this.pathFor(target))) ?? ''
    return this.#toFile(target, parseEntries(raw))
  }

  async add(target: MemoryTarget, content: string, context: MemoryWriteContext) {
    return this.apply(target, [{ action: 'add', content }], context)
  }

  async patch(
    target: MemoryTarget,
    match: { oldText: string } | { entryId: string },
    content: string,
    context: MemoryWriteContext
  ) {
    return this.apply(target, [{ action: 'patch', ...match, content }], context)
  }

  async remove(
    target: MemoryTarget,
    match: { oldText: string } | { entryId: string },
    context: MemoryWriteContext
  ) {
    return this.apply(target, [{ action: 'remove', ...match }], context)
  }

  /**
   * Apply operations all or nothing. The character limit is checked on the
   * result of the whole call, so a bot can remove and add in one go.
   */
  async apply(
    target: MemoryTarget,
    operations: MemoryOperation[],
    context: MemoryWriteContext
  ): Promise<MemoryWriteResult> {
    assertOwnership(target, context.actor)
    if (operations.length === 0) {
      throw new MemoryWriteError('invalid', 'No memory operations given.')
    }
    for (const op of operations) {
      if (op.action !== 'remove') assertSafeContent(op.content)
    }
    return this.#locked(async () => {
      const filePath = this.pathFor(target)
      const before = (await readFileIfExists(filePath)) ?? ''
      const entries = parseEntries(before)
      let next = entries.slice()
      for (const op of operations) next = applyOperation(next, op)
      const after = renderEntries(next)
      if (after === renderEntries(entries)) {
        return { changed: false, event: null, file: this.#toFile(target, next) }
      }
      this.#assertWithinLimit(target, entries, next)
      await writeFileAtomic(filePath, after)
      const op = operations.length === 1 ? operations[0]!.action : 'batch'
      const event = await this.#appendEvent({
        target,
        actor: context.actor,
        op,
        operations,
        before,
        after,
        threadId: context.threadId,
      })
      return { changed: true, event, file: this.#toFile(target, next) }
    })
  }

  /**
   * Undo one event. Entries the event added are removed and entries it
   * removed come back; later, unrelated changes to the file are kept.
   */
  async undo(eventId: string, context: MemoryWriteContext): Promise<MemoryWriteResult> {
    return this.#locked(async () => {
      const events = await this.#readEvents()
      const event = events.find((candidate) => candidate.id === eventId)
      if (!event) throw new MemoryWriteError('not-found', `Memory event ${eventId} does not exist.`)
      if (event.op === 'undo') {
        throw new MemoryWriteError('invalid', 'An undo cannot itself be undone.')
      }
      if (events.some((candidate) => candidate.undoOf === eventId)) {
        throw new MemoryWriteError('undo-conflict', `Memory event ${eventId} was already undone.`)
      }
      const target: MemoryTarget =
        event.layer === 'user' ? { layer: 'user' } : { layer: 'bot', botId: event.botId! }
      assertOwnership(target, context.actor)
      const filePath = this.pathFor(target)
      const current = (await readFileIfExists(filePath)) ?? ''
      const currentEntries = parseEntries(current)
      const beforeTexts = parseEntries(event.before)
      const afterTexts = parseEntries(event.after)
      const added = afterTexts.filter((text) => !beforeTexts.includes(text))
      const removed = beforeTexts.filter((text) => !afterTexts.includes(text))
      let next = currentEntries.filter((text) => !added.includes(text))
      for (const text of removed) if (!next.includes(text)) next.push(text)
      const after = renderEntries(next)
      if (after === renderEntries(currentEntries)) {
        throw new MemoryWriteError(
          'undo-conflict',
          'Nothing to undo: the memory this event changed has been changed again since.'
        )
      }
      this.#assertWithinLimit(target, currentEntries, next)
      await writeFileAtomic(filePath, after)
      const undoEvent = await this.#appendEvent({
        target,
        actor: context.actor,
        op: 'undo',
        before: current,
        after,
        threadId: context.threadId ?? event.threadId,
        undoOf: eventId,
      })
      return { changed: true, event: undoEvent, file: this.#toFile(target, next) }
    })
  }

  /** Newest first. */
  async listEvents(
    filter: { layer?: MemoryLayer; botId?: string; threadId?: string; limit?: number } = {}
  ): Promise<MemoryEvent[]> {
    const events = (await this.#readEvents()).filter(
      (event) =>
        (filter.layer === undefined || event.layer === filter.layer) &&
        (filter.botId === undefined || event.botId === filter.botId) &&
        (filter.threadId === undefined || event.threadId === filter.threadId)
    )
    events.reverse()
    return filter.limit === undefined ? events : events.slice(0, filter.limit)
  }

  #assertWithinLimit(target: MemoryTarget, beforeEntries: string[], nextEntries: string[]) {
    const limit = this.limits[target.layer]
    const beforeChars = contentLength(beforeEntries)
    const nextChars = contentLength(nextEntries)
    // A hand-edited file may already be over the limit; allow writes that do not grow it.
    if (nextChars <= limit || nextChars <= beforeChars) return
    const name = target.layer === 'user' ? 'USER.md' : 'MEMORY.md'
    const listing = beforeEntries
      .map((text) => `- [${entryId(text)}] ${text.replace(/\n/g, ' ')}`)
      .join('\n')
    throw new MemoryWriteError(
      'budget',
      `${name} is full: the result would be ${formatNumber(nextChars)} chars, over the ${formatNumber(limit)} char limit. ` +
        `Free at least ${formatNumber(nextChars - limit)} chars: retry with one call that removes or shortens entries and adds the new one. ` +
        `Current entries (${formatNumber(beforeChars)} chars):\n${listing || '(none)'}`
    )
  }

  async #appendEvent(input: {
    target: MemoryTarget
    actor: MemoryActor
    op: MemoryEvent['op']
    operations?: MemoryOperation[]
    before: string
    after: string
    threadId?: string
    undoOf?: string
  }) {
    const event: MemoryEvent = {
      id: randomUUID(),
      ts: this.#now().toISOString(),
      layer: input.target.layer,
      botId:
        input.target.layer === 'bot'
          ? input.target.botId
          : input.actor.kind === 'bot'
            ? input.actor.botId
            : null,
      by: input.actor.kind === 'user' ? 'user' : `bot:${input.actor.botId}`,
      op: input.op,
      ...(input.operations ? { operations: input.operations } : {}),
      before: input.before,
      after: input.after,
      ...(input.threadId ? { threadId: input.threadId } : {}),
      ...(input.undoOf ? { undoOf: input.undoOf } : {}),
    }
    await mkdir(path.dirname(this.eventsPath), { recursive: true })
    await appendFile(this.eventsPath, `${JSON.stringify(event)}\n`, 'utf8')
    return event
  }

  async #readEvents(): Promise<MemoryEvent[]> {
    const raw = await readFileIfExists(this.eventsPath)
    if (!raw) return []
    const events: MemoryEvent[] = []
    for (const line of raw.split('\n')) {
      if (!line.trim()) continue
      try {
        events.push(JSON.parse(line) as MemoryEvent)
      } catch {
        // Skip a torn or hand-mangled line rather than losing the whole log.
      }
    }
    return events
  }

  #toFile(target: MemoryTarget, entries: string[]): MemoryFile {
    const chars = contentLength(entries)
    const limit = this.limits[target.layer]
    return {
      layer: target.layer,
      botId: target.layer === 'bot' ? target.botId : null,
      path: this.pathFor(target),
      entries: entries.map((text) => ({ id: entryId(text), text })),
      chars,
      limit,
      usage: formatUsage(chars, limit),
    }
  }
}

export function parseEntries(raw: string): string[] {
  const normalized = raw.replace(/\r\n?/g, '\n')
  const entries: string[] = []
  for (const part of normalized.split(/^§[ \t]*$/m)) {
    const text = part.trim()
    if (text && !entries.includes(text)) entries.push(text)
  }
  return entries
}

export function renderEntries(entries: string[]) {
  return entries.length === 0 ? '' : `${entries.join(MEMORY_ENTRY_DELIMITER)}\n`
}

/** Characters counted against a file's limit: the entries and their delimiters. */
export function contentLength(entries: string[]) {
  return entries.join(MEMORY_ENTRY_DELIMITER).length
}

export function entryId(text: string) {
  return createHash('sha256').update(text).digest('hex').slice(0, 10)
}

export function formatUsage(chars: number, limit: number) {
  const percent = limit > 0 ? Math.round((chars / limit) * 100) : 0
  return `${percent}% — ${formatNumber(chars)}/${formatNumber(limit)} chars`
}

function formatNumber(value: number) {
  return value.toLocaleString('en-US')
}

function applyOperation(entries: string[], op: MemoryOperation): string[] {
  if (op.action === 'add') {
    const content = normalizeContent(op.content)
    return entries.includes(content) ? entries : [...entries, content]
  }
  const index = findEntry(entries, op)
  const next = entries.slice()
  if (op.action === 'remove') {
    next.splice(index, 1)
    return next
  }
  const content = normalizeContent(op.content, { allowEmpty: op.oldText !== undefined })
  const replaced =
    op.oldText !== undefined
      ? entries[index]!.replace(op.oldText.trim(), () => content).trim()
      : content
  if (!replaced) {
    next.splice(index, 1)
  } else if (next.includes(replaced) && next.indexOf(replaced) !== index) {
    next.splice(index, 1)
  } else {
    next[index] = replaced
  }
  return next
}

function findEntry(
  entries: string[],
  op: Extract<MemoryOperation, { action: 'patch' | 'remove' }>
) {
  if (op.entryId !== undefined) {
    const index = entries.findIndex((text) => entryId(text) === op.entryId)
    if (index < 0) {
      throw new MemoryWriteError('no-match', `No memory entry has id ${op.entryId}.`)
    }
    return index
  }
  const oldText = op.oldText?.trim()
  if (!oldText) {
    throw new MemoryWriteError('invalid', `${op.action} needs old_text (a unique part of an entry) or an entry id.`)
  }
  const matches = entries.flatMap((text, index) => (text.includes(oldText) ? [index] : []))
  if (matches.length === 0) {
    throw new MemoryWriteError('no-match', `No memory entry contains "${oldText}".`)
  }
  if (matches.length > 1) {
    throw new MemoryWriteError(
      'ambiguous',
      `"${oldText}" matches ${matches.length} entries; give a longer, unique part of the entry.`
    )
  }
  return matches[0]!
}

function normalizeContent(content: string, options: { allowEmpty?: boolean } = {}) {
  if (typeof content !== 'string') throw new MemoryWriteError('invalid', 'Memory content must be text.')
  const text = content.replace(/\r\n?/g, '\n').trim()
  if (!text && !options.allowEmpty) throw new MemoryWriteError('invalid', 'Memory content is empty.')
  if (/^§[ \t]*$/m.test(text)) {
    throw new MemoryWriteError('invalid', 'Memory content may not contain a line holding only "§".')
  }
  return text
}

function assertOwnership(target: MemoryTarget, actor: MemoryActor) {
  if (target.layer === 'bot') assertBotId(target.botId)
  if (actor.kind === 'bot') assertBotId(actor.botId)
  if (target.layer === 'bot' && actor.kind === 'bot' && actor.botId !== target.botId) {
    throw new MemoryWriteError(
      'ownership',
      `Bot "${actor.botId}" may not write bot "${target.botId}"'s memory. A bot writes only USER.md and its own MEMORY.md.`
    )
  }
}

function assertBotId(botId: string) {
  if (!isValidBotId(botId)) throw new MemoryWriteError('invalid', `botId "${botId}" is invalid.`)
}

const SECRET_PATTERNS: Array<[string, RegExp]> = [
  ['private key', /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ['Anthropic/OpenAI key', /\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{20,}/],
  ['GitHub token', /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,})/],
  ['AWS access key', /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/],
  ['Slack token', /\bxox[abprs]-[A-Za-z0-9-]{10,}/],
  ['Google API key', /\bAIza[0-9A-Za-z_-]{35}\b/],
  ['JWT', /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/],
  ['bearer token', /\bbearer\s+[A-Za-z0-9._~+/-]{20,}=*/i],
  [
    'credential assignment',
    /\b(?:api[_-]?key|secret|token|password|passwd|access[_-]?key)\b["']?\s*[:=]\s*["']?[^\s"']{12,}/i,
  ],
]

// Zero-width and bidi control characters can hide instructions from the user.
const HIDDEN_CHARS = /[​-‏‪-‮⁠-⁤⁦-⁩﻿]/

function assertSafeContent(content: string) {
  if (typeof content !== 'string') throw new MemoryWriteError('invalid', 'Memory content must be text.')
  for (const [label, pattern] of SECRET_PATTERNS) {
    if (pattern.test(content)) {
      throw new MemoryWriteError(
        'secret',
        `Refused: this looks like a secret (${label}). Never store secrets in memory; the memory is sent to every agent vendor a bot runs on.`
      )
    }
  }
  if (HIDDEN_CHARS.test(content)) {
    throw new MemoryWriteError('invalid', 'Refused: memory content contains hidden characters.')
  }
}
