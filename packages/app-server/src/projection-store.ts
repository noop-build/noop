import { chmodSync, closeSync, existsSync, mkdirSync, openSync, readSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync, type StatementSync } from 'node:sqlite'
import { StringDecoder } from 'node:string_decoder'
import type {
  AgentApproval,
  AgentProtocolEvent,
  AgentThread,
  AgentTurn,
  AgentUserInputRequest,
  RuntimeCommandIntent,
} from '@noop-build/agent-runtime-contracts'

/** A thread as `load` returns it. */
export type DurableThreadProjection = {
  thread: AgentThread
  events: AgentProtocolEvent[]
  approvals: Array<[string, AgentApproval]>
  userInputRequests: Array<[string, AgentUserInputRequest]>
  /** The directory the thread's session runs in, when it was started with a `cwd`. */
  workspaceRoot?: string
  /** Seeded with the journal snapshots that still equal the loaded turns. */
  journalTurns: JournalTurnCache
}

/** A live thread as `save` reads it. */
export type LiveThreadProjection = {
  thread: AgentThread
  events: AgentProtocolEvent[]
  approvals: ReadonlyMap<string, AgentApproval>
  userInputRequests: ReadonlyMap<string, AgentUserInputRequest>
  workspaceRoot?: string
}

export type AppServerProjectionSnapshot = {
  threads: DurableThreadProjection[]
  mutations: DurableMutationIntent[]
}

type MutationIdentity = {
  idempotencyKey: string
  method: string
  payloadDigest: string
  result: unknown
}

// Only a pending mutation is dispatched again, so an accepted one drops its command
// (which holds the whole prompt).
export type DurableMutationIntent =
  | (MutationIdentity & { status: 'pending'; command: RuntimeCommandIntent })
  | (MutationIdentity & { status: 'accepted' })

/**
 * Journal snapshots are immutable JSON copies of a turn. A thread.changed event carries
 * every turn again, so unchanged turns reuse the snapshot taken last. Every in-place turn
 * mutation is followed by a turn.changed or item.changed for that turn, which calls
 * `invalidate` first, so a cached snapshot is always the turn's current state.
 */
export class JournalTurnCache {
  readonly #latest = new Map<string, AgentTurn>()

  invalidate(turnId: string) {
    this.#latest.delete(turnId)
  }

  seed(snapshot: AgentTurn) {
    this.#latest.set(snapshot.turnId, snapshot)
  }

  capture(turn: AgentTurn): AgentTurn {
    let snapshot = this.#latest.get(turn.turnId)
    if (!snapshot) {
      snapshot = JSON.parse(JSON.stringify(turn)) as AgentTurn
      this.#latest.set(turn.turnId, snapshot)
    }
    return snapshot
  }
}

const SCHEMA = `
  CREATE TABLE threads (thread_id TEXT PRIMARY KEY, json TEXT NOT NULL);
  CREATE TABLE turns (
    thread_id TEXT NOT NULL,
    turn_id TEXT NOT NULL,
    position INTEGER NOT NULL,
    json TEXT NOT NULL,
    PRIMARY KEY (thread_id, turn_id)
  );
  CREATE TABLE journal_turns (id INTEGER PRIMARY KEY, thread_id TEXT NOT NULL, json TEXT NOT NULL);
  CREATE INDEX journal_turns_by_thread ON journal_turns (thread_id, id);
  CREATE TABLE events (
    thread_id TEXT NOT NULL,
    cursor INTEGER NOT NULL,
    type TEXT NOT NULL,
    occurred_at TEXT NOT NULL,
    json TEXT NOT NULL,
    PRIMARY KEY (thread_id, cursor)
  );
  CREATE TABLE mutations (idempotency_key TEXT PRIMARY KEY, json TEXT NOT NULL);
`

type SavedThread = {
  eventCount: number
  lastEvent: AgentProtocolEvent | undefined
  turnIds: string[]
}

type SaveStage = {
  saved: Map<string, SavedThread>
  journalIds: Map<AgentTurn, number>
}

/**
 * The App Server projection in SQLite. Saves are synchronous and write only what changed
 * since the last save: callers mark threads, turns and mutations dirty, and the event
 * journal is diffed against what was saved (it only appends, or replaces its last entry).
 */
export class AppServerProjectionStore {
  readonly #directory: string
  readonly #database: DatabaseSync
  #statements: ReturnType<typeof prepareStatements> | undefined
  readonly #saved = new Map<string, SavedThread>()
  readonly #journalIds = new WeakMap<AgentTurn, number>()
  readonly #dirtyThreads = new Set<string>()
  readonly #dirtyTurns = new Map<string, Set<string>>()
  readonly #dirtyMutations = new Set<string>()

  constructor(stateDirectory: string) {
    this.#directory = stateDirectory
    mkdirSync(stateDirectory, { recursive: true, mode: 0o700 })
    chmodSync(stateDirectory, 0o700)
    const file = path.join(stateDirectory, 'app-server-projection.sqlite')
    this.#database = new DatabaseSync(file)
    // Before WAL mode creates the -wal and -shm files, which take the database's mode.
    chmodSync(file, 0o600)
    this.#database.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      PRAGMA busy_timeout = 5000;
    `)
  }

  load(): AppServerProjectionSnapshot {
    const version = this.#database.prepare('PRAGMA user_version').get() as { user_version: number }
    if (version.user_version === 0) return this.#install()
    if (version.user_version !== 1) {
      throw new Error(`app_server_projection_invalid: unknown schema version ${version.user_version}.`)
    }
    const statements = (this.#statements = prepareStatements(this.#database))
    const mutations: DurableMutationIntent[] = []
    for (const row of statements.selectMutations.iterate()) {
      mutations.push(JSON.parse((row as { json: string }).json) as DurableMutationIntent)
    }
    const threads: DurableThreadProjection[] = []
    for (const row of statements.selectThreads.iterate()) {
      const { thread_id: threadId, json } = row as { thread_id: string; json: string }
      threads.push(this.#loadThread(statements, threadId, json))
    }
    return { threads, mutations }
  }

  #loadThread(
    statements: ReturnType<typeof prepareStatements>,
    threadId: string,
    json: string
  ): DurableThreadProjection {
    const stored = JSON.parse(json) as Omit<DurableThreadProjection, 'events' | 'journalTurns'>
    const journal = new Map<number, AgentTurn>()
    const latestJson = new Map<string, { json: string; turn: AgentTurn }>()
    for (const row of statements.selectJournalTurns.iterate(threadId)) {
      const { id, json: turnJson } = row as { id: number; json: string }
      const turn = JSON.parse(turnJson) as AgentTurn
      journal.set(id, turn)
      this.#journalIds.set(turn, id)
      latestJson.set(turn.turnId, { json: turnJson, turn })
    }
    const journalTurns = new JournalTurnCache()
    const turnIds: string[] = []
    if (stored.thread.turns) {
      const data: AgentTurn[] = []
      for (const row of statements.selectTurns.iterate(threadId)) {
        const { json: turnJson } = row as { json: string }
        const turn = JSON.parse(turnJson) as AgentTurn
        data.push(turn)
        turnIds.push(turn.turnId)
        const latest = latestJson.get(turn.turnId)
        if (latest?.json === turnJson) journalTurns.seed(latest.turn)
      }
      stored.thread.turns.data = data
    }
    const resolve = (id: unknown) => {
      const turn = typeof id === 'number' ? journal.get(id) : undefined
      if (!turn) throw new Error('app_server_projection_invalid: invalid journal turn reference.')
      return turn
    }
    const events: AgentProtocolEvent[] = []
    for (const row of statements.selectEvents.iterate(threadId)) {
      const entry = JSON.parse((row as { json: string }).json) as AgentProtocolEvent
      const event = entry.event
      if (event.type === 'thread.changed' && event.thread.turns) {
        event.thread.turns.data = event.thread.turns.data.map(resolve)
      } else if (event.type === 'turn.changed') {
        event.turn = resolve(event.turn)
      }
      events.push(entry)
    }
    this.#saved.set(threadId, { eventCount: events.length, lastEvent: events.at(-1), turnIds })
    return { ...stored, events, journalTurns }
  }

  // A new database: create the schema and import the JSON projection earlier versions
  // wrote, in the transaction that sets the schema version, so a crash midway imports again.
  // The JSON file is left as it was.
  #install(): AppServerProjectionSnapshot {
    const legacyPath = path.join(this.#directory, 'app-server-projection.json')
    const database = this.#database
    database.exec('BEGIN IMMEDIATE')
    try {
      database.exec(SCHEMA)
      const statements = (this.#statements = prepareStatements(database))
      const snapshot = existsSync(legacyPath) ? readLegacyProjection(legacyPath) : { threads: [], mutations: [] }
      const stage: SaveStage = { saved: new Map(), journalIds: new Map() }
      for (const projection of snapshot.threads) {
        this.#writeThread(
          statements,
          projection.thread.threadId,
          {
            ...projection,
            approvals: new Map(projection.approvals),
            userInputRequests: new Map(projection.userInputRequests),
          },
          undefined,
          stage
        )
      }
      for (const mutation of snapshot.mutations) {
        statements.upsertMutation.run(mutation.idempotencyKey, JSON.stringify(mutation))
      }
      database.exec('PRAGMA user_version = 1')
      database.exec('COMMIT')
      this.#applyStage(stage)
      return snapshot
    } catch (error) {
      if (database.isTransaction) database.exec('ROLLBACK')
      this.#statements = undefined
      throw error
    }
  }

  markThread(threadId: string) {
    this.#dirtyThreads.add(threadId)
  }

  markTurn(threadId: string, turnId: string) {
    this.#dirtyThreads.add(threadId)
    let turns = this.#dirtyTurns.get(threadId)
    if (!turns) this.#dirtyTurns.set(threadId, (turns = new Set()))
    turns.add(turnId)
  }

  markMutation(idempotencyKey: string) {
    this.#dirtyMutations.add(idempotencyKey)
  }

  /**
   * Writes what was marked dirty in one transaction. On failure nothing is written and the
   * dirty marks stay, so the next save writes it again.
   */
  save(
    threads: ReadonlyMap<string, LiveThreadProjection>,
    mutations: ReadonlyMap<string, DurableMutationIntent>
  ) {
    if (this.#dirtyThreads.size === 0 && this.#dirtyMutations.size === 0) return
    const statements = this.#statements
    if (!statements) throw new Error('app_server_projection_unloaded: load the projection before saving.')
    const database = this.#database
    const stage: SaveStage = { saved: new Map(), journalIds: new Map() }
    database.exec('BEGIN IMMEDIATE')
    try {
      for (const threadId of this.#dirtyThreads) {
        const projection = threads.get(threadId)
        if (projection) {
          this.#writeThread(statements, threadId, projection, this.#dirtyTurns.get(threadId), stage)
        }
      }
      for (const idempotencyKey of this.#dirtyMutations) {
        const mutation = mutations.get(idempotencyKey)
        if (mutation) statements.upsertMutation.run(idempotencyKey, JSON.stringify(mutation))
      }
      database.exec('COMMIT')
    } catch (error) {
      if (database.isTransaction) database.exec('ROLLBACK')
      throw error
    }
    this.#applyStage(stage)
    this.#dirtyThreads.clear()
    this.#dirtyTurns.clear()
    this.#dirtyMutations.clear()
  }

  close() {
    if (this.#database.isOpen) this.#database.close()
  }

  #applyStage(stage: SaveStage) {
    for (const [threadId, saved] of stage.saved) this.#saved.set(threadId, saved)
    for (const [turn, id] of stage.journalIds) this.#journalIds.set(turn, id)
  }

  #writeThread(
    statements: ReturnType<typeof prepareStatements>,
    threadId: string,
    projection: LiveThreadProjection,
    dirtyTurns: ReadonlySet<string> | undefined,
    stage: SaveStage
  ) {
    const { thread, events } = projection
    statements.upsertThread.run(
      threadId,
      JSON.stringify({
        thread: thread.turns ? { ...thread, turns: { ...thread.turns, data: [] } } : thread,
        approvals: [...projection.approvals],
        userInputRequests: [...projection.userInputRequests],
        ...(projection.workspaceRoot !== undefined ? { workspaceRoot: projection.workspaceRoot } : {}),
      })
    )

    const saved = this.#saved.get(threadId)
    const data = thread.turns?.data ?? []
    const turnIds = data.map((turn) => turn.turnId)
    const previous = saved?.turnIds ?? []
    const writeTurn = (index: number) =>
      statements.upsertTurn.run(threadId, turnIds[index]!, index, JSON.stringify(data[index]))
    if (turnIds.length === previous.length && turnIds.every((turnId, index) => turnId === previous[index])) {
      for (const turnId of dirtyTurns ?? []) {
        const index = turnIds.indexOf(turnId)
        if (index !== -1) writeTurn(index)
      }
    } else {
      const current = new Set(turnIds)
      for (const turnId of previous) {
        if (!current.has(turnId)) statements.deleteTurn.run(threadId, turnId)
      }
      const positions = new Map(previous.map((turnId, index) => [turnId, index]))
      for (let index = 0; index < turnIds.length; index += 1) {
        if (positions.get(turnIds[index]!) !== index || dirtyTurns?.has(turnIds[index]!)) writeTurn(index)
      }
    }

    // #emit only appends, or replaces the last entry with a newer one (a higher cursor).
    let start = saved?.eventCount ?? 0
    if (saved?.lastEvent && events[start - 1] !== saved.lastEvent) {
      statements.deleteEvent.run(threadId, Number(saved.lastEvent.cursor))
      start -= 1
    }
    for (let index = start; index < events.length; index += 1) {
      const entry = events[index]!
      statements.insertEvent.run(
        threadId,
        Number(entry.cursor),
        entry.event.type,
        entry.occurredAt,
        this.#encodeEvent(statements, threadId, entry, stage)
      )
    }
    stage.saved.set(threadId, { eventCount: events.length, lastEvent: events.at(-1), turnIds })
  }

  // Turn snapshots are stored once in journal_turns; events refer to them by id.
  #encodeEvent(
    statements: ReturnType<typeof prepareStatements>,
    threadId: string,
    entry: AgentProtocolEvent,
    stage: SaveStage
  ) {
    const event = entry.event
    if (event.type === 'thread.changed' && event.thread.turns) {
      const turns = event.thread.turns
      const data = turns.data.map((turn) => this.#journalId(statements, threadId, turn, stage))
      return JSON.stringify({ ...entry, event: { ...event, thread: { ...event.thread, turns: { ...turns, data } } } })
    }
    if (event.type === 'turn.changed') {
      return JSON.stringify({
        ...entry,
        event: { ...event, turn: this.#journalId(statements, threadId, event.turn, stage) },
      })
    }
    return JSON.stringify(entry)
  }

  #journalId(
    statements: ReturnType<typeof prepareStatements>,
    threadId: string,
    turn: AgentTurn,
    stage: SaveStage
  ) {
    let id = this.#journalIds.get(turn) ?? stage.journalIds.get(turn)
    if (id === undefined) {
      id = Number(statements.insertJournalTurn.run(threadId, JSON.stringify(turn)).lastInsertRowid)
      stage.journalIds.set(turn, id)
    }
    return id
  }
}

function prepareStatements(database: DatabaseSync) {
  const prepare = (sql: string): StatementSync => database.prepare(sql)
  return {
    selectThreads: prepare('SELECT thread_id, json FROM threads ORDER BY rowid'),
    selectTurns: prepare('SELECT json FROM turns WHERE thread_id = ? ORDER BY position'),
    selectJournalTurns: prepare('SELECT id, json FROM journal_turns WHERE thread_id = ? ORDER BY id'),
    selectEvents: prepare('SELECT json FROM events WHERE thread_id = ? ORDER BY cursor'),
    selectMutations: prepare('SELECT json FROM mutations'),
    // ON CONFLICT DO UPDATE keeps the row's rowid, and with it the thread's load order.
    upsertThread: prepare(
      'INSERT INTO threads (thread_id, json) VALUES (?, ?) ON CONFLICT (thread_id) DO UPDATE SET json = excluded.json'
    ),
    upsertTurn: prepare(
      `INSERT INTO turns (thread_id, turn_id, position, json) VALUES (?, ?, ?, ?)
       ON CONFLICT (thread_id, turn_id) DO UPDATE SET position = excluded.position, json = excluded.json`
    ),
    deleteTurn: prepare('DELETE FROM turns WHERE thread_id = ? AND turn_id = ?'),
    insertJournalTurn: prepare('INSERT INTO journal_turns (thread_id, json) VALUES (?, ?)'),
    insertEvent: prepare(
      'INSERT INTO events (thread_id, cursor, type, occurred_at, json) VALUES (?, ?, ?, ?, ?)'
    ),
    deleteEvent: prepare('DELETE FROM events WHERE thread_id = ? AND cursor = ?'),
    upsertMutation: prepare(
      'INSERT INTO mutations (idempotency_key, json) VALUES (?, ?) ON CONFLICT (idempotency_key) DO UPDATE SET json = excluded.json'
    ),
  }
}

// --- Import of the JSON projection written by earlier versions -------------------------

type LegacyMutation = MutationIdentity & {
  command: RuntimeCommandIntent
  status: 'pending' | 'accepted'
}

type LegacyThread = Omit<DurableThreadProjection, 'journalTurns'> & { journalTurns?: AgentTurn[] }

type LegacyProjectionState = {
  schemaVersion: 2 | 3
  threads: LegacyThread[]
  mutations: LegacyMutation[]
}

// The file is one JSON document with a line per thread, because the whole document can pass
// V8's maximum string length (512 MB). JSON.stringify never emits a raw newline, so every
// newline is one of these separators.
const LEGACY_HEADER = '{"schemaVersion":3,"threads":['
const LEGACY_MUTATIONS_PREFIX = '],"mutations":'

function* readLines(file: string): Generator<string> {
  const descriptor = openSync(file, 'r')
  try {
    const buffer = Buffer.allocUnsafe(16 * 1024 * 1024)
    const decoder = new StringDecoder('utf8')
    let line = ''
    let size: number
    while ((size = readSync(descriptor, buffer)) > 0) {
      const chunk = buffer.subarray(0, size)
      let start = 0
      let end: number
      while ((end = chunk.indexOf('\n', start)) !== -1) {
        yield line + decoder.write(chunk.subarray(start, end))
        line = ''
        start = end + 1
      }
      line += decoder.write(chunk.subarray(start))
    }
    if (line) yield line
  } finally {
    closeSync(descriptor)
  }
}

function readLegacyState(file: string): unknown {
  const lines = readLines(file)
  const first = lines.next().value ?? ''
  // Files written before threads had their own lines hold the whole document on one line.
  if (first !== LEGACY_HEADER) return JSON.parse([first, ...lines].join('\n'))
  const threads: unknown[] = []
  for (const line of lines) {
    if (line.startsWith(LEGACY_MUTATIONS_PREFIX)) {
      const mutations: unknown = JSON.parse(line.slice(LEGACY_MUTATIONS_PREFIX.length, -1))
      return { schemaVersion: 3, threads, mutations }
    }
    threads.push(JSON.parse(line.endsWith(',') ? line.slice(0, -1) : line))
  }
  throw new Error('app_server_projection_invalid: durable state is truncated.')
}

function readLegacyProjection(file: string): AppServerProjectionSnapshot {
  const value = readLegacyState(file)
  if (!isLegacyProjectionState(value)) {
    throw new Error('app_server_projection_invalid: durable state is invalid.')
  }
  const threads = value.threads.map(({ journalTurns: dictionary, ...stored }): DurableThreadProjection => {
    // Schema 2 stored every turn in full; keep one copy of consecutive equal snapshots.
    const latest = new Map<string, { json: string; turn: AgentTurn }>()
    const dedupe = (turn: AgentTurn) => {
      const json = JSON.stringify(turn)
      const last = latest.get(turn.turnId)
      if (last?.json === json) return last.turn
      latest.set(turn.turnId, { json, turn })
      return turn
    }
    for (const { event } of stored.events) {
      if (event.type !== 'thread.changed' || !event.thread.turns) continue
      event.thread.turns.data = event.thread.turns.data.map((turn) => {
        if (value.schemaVersion === 2) return dedupe(turn)
        if (!Number.isInteger(turn) || typeof turn !== 'number' || !dictionary?.[turn]) {
          throw new Error('app_server_projection_invalid: invalid journal turn reference.')
        }
        return dictionary[turn]
      })
    }
    // Logs written before #emit dropped superseded snapshots hold one full item copy per
    // streamed delta; keep only the last of each consecutive run.
    const events = stored.events.filter((event, index, all) => !supersedesItemSnapshot(event, all[index + 1]))
    // Seed the cache with the newest snapshot of each turn that still equals the turn, so the
    // first thread.changed after the import does not copy and store every turn again.
    const snapshots = new Map<string, AgentTurn>()
    for (const { event } of events) {
      if (event.type === 'thread.changed') {
        for (const turn of event.thread.turns?.data ?? []) snapshots.set(turn.turnId, turn)
      } else if (event.type === 'turn.changed') {
        snapshots.set(event.turn.turnId, event.turn)
      }
    }
    const journalTurns = new JournalTurnCache()
    for (const turn of stored.thread.turns?.data ?? []) {
      const snapshot = snapshots.get(turn.turnId)
      if (snapshot && JSON.stringify(snapshot) === JSON.stringify(turn)) journalTurns.seed(snapshot)
    }
    return { ...stored, events, journalTurns }
  })
  const mutations = value.mutations.map(({ command, ...mutation }): DurableMutationIntent =>
    mutation.status === 'pending' ? { ...mutation, status: 'pending', command } : { ...mutation, status: 'accepted' }
  )
  return { threads, mutations }
}

/** Whether `next` is a newer snapshot of the same item as `event`, making `event` redundant. */
function supersedesItemSnapshot(event: AgentProtocolEvent, next: AgentProtocolEvent | undefined) {
  return (
    event.event.type === 'item.changed' &&
    next?.event.type === 'item.changed' &&
    next.event.item.itemId === event.event.item.itemId
  )
}

function isLegacyProjectionState(value: unknown): value is LegacyProjectionState {
  if (!isRecord(value)) return false
  if (
    (value.schemaVersion !== 2 && value.schemaVersion !== 3) ||
    !Array.isArray(value.threads) ||
    !Array.isArray(value.mutations)
  ) {
    return false
  }
  return value.threads.every(
    (thread) =>
      isRecord(thread) &&
      isRecord(thread.thread) &&
      Array.isArray(thread.events) &&
      Array.isArray(thread.approvals) &&
      thread.approvals.every(isTuple) &&
      Array.isArray(thread.userInputRequests) &&
      thread.userInputRequests.every(isTuple)
  ) && value.mutations.every(isLegacyMutation)
}

function isLegacyMutation(value: unknown): value is LegacyMutation {
  return (
    isRecord(value) &&
    typeof value.idempotencyKey === 'string' &&
    typeof value.method === 'string' &&
    typeof value.payloadDigest === 'string' &&
    isRecord(value.command) &&
    (value.status === 'pending' || value.status === 'accepted') &&
    'result' in value
  )
}

function isTuple(value: unknown): value is [string, unknown] {
  return Array.isArray(value) && value.length === 2 && typeof value[0] === 'string'
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
