import {
  chmod,
  mkdir,
  rename,
  writeFile,
} from 'node:fs/promises'
import { closeSync, existsSync, openSync, readSync } from 'node:fs'
import path from 'node:path'
import { StringDecoder } from 'node:string_decoder'
import type {
  AgentApproval,
  AgentProtocolEvent,
  AgentThread,
  AgentTurn,
  AgentUserInputRequest,
  RuntimeCommandIntent,
} from '@noop-build/agent-runtime-contracts'

export type DurableThreadProjection = {
  thread: AgentThread
  events: AgentProtocolEvent[]
  approvals: Array<[string, AgentApproval]>
  userInputRequests: Array<[string, AgentUserInputRequest]>
  /** The directory the thread's session runs in, when it was started with a `cwd` (absent on older snapshots). */
  workspaceRoot?: string
}

export type AppServerProjectionSnapshot = {
  threads: DurableThreadProjection[]
  mutations: DurableMutationIntent[]
}

export type DurableMutationIntent = {
  idempotencyKey: string
  method: string
  payloadDigest: string
  command: RuntimeCommandIntent
  status: 'pending' | 'accepted'
  result: unknown
}

type PersistedProjectionState = AppServerProjectionSnapshot & {
  schemaVersion: 2 | 3
}

// Journal snapshots are immutable. Keep one copy of an unchanged turn when
// a thread status update includes the whole conversation again.
export class JournalTurnCache {
  #latest = new Map<string, { json: string; turn: AgentTurn }>()

  capture(turn: AgentTurn): AgentTurn {
    const json = JSON.stringify(turn)
    const last = this.#latest.get(turn.turnId)
    if (last?.json === json) return last.turn
    const snapshot = JSON.parse(json) as AgentTurn
    this.#latest.set(turn.turnId, { json, turn: snapshot })
    return snapshot
  }
}

function packThread(projection: DurableThreadProjection) {
  const journalTurns: AgentTurn[] = []
  const indices = new Map<AgentTurn, number>()
  const events = projection.events.map((entry) => {
    if (entry.event.type !== 'thread.changed' || !entry.event.thread.turns) return entry
    const thread = entry.event.thread
    const turns = entry.event.thread.turns
    const data = turns.data.map((turn) => {
      const index = indices.get(turn)
      if (index !== undefined) return index
      const next = journalTurns.length
      journalTurns.push(turn)
      indices.set(turn, next)
      return next
    })
    return { ...entry, event: { ...entry.event, thread: { ...thread, turns: { ...turns, data } } } }
  })
  return { ...projection, events, journalTurns }
}

// The file is one JSON document with a line per thread, because the whole document can pass
// V8's maximum string length (512 MB). JSON.stringify never emits a raw newline, so every
// newline is one of these separators.
const HEADER = '{"schemaVersion":3,"threads":['
const MUTATIONS_PREFIX = '],"mutations":'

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

function readState(file: string): unknown {
  const lines = readLines(file)
  const first = lines.next().value ?? ''
  // Files written before threads had their own lines hold the whole document on one line.
  if (first !== HEADER) return JSON.parse([first, ...lines].join('\n'))
  const threads: unknown[] = []
  for (const line of lines) {
    if (line.startsWith(MUTATIONS_PREFIX)) {
      const mutations: unknown = JSON.parse(line.slice(MUTATIONS_PREFIX.length, -1))
      return { schemaVersion: 3, threads, mutations }
    }
    threads.push(JSON.parse(line.endsWith(',') ? line.slice(0, -1) : line))
  }
  throw new Error('app_server_projection_invalid: durable state is truncated.')
}

export class AppServerProjectionStore {
  readonly #statePath: string
  #activeSave: Promise<void> = Promise.resolve()
  #queuedSave: Promise<void> | null = null
  #pendingSnapshot: AppServerProjectionSnapshot | null = null

  constructor(stateDirectory: string) {
    this.#statePath = path.join(
      stateDirectory,
      'app-server-projection.json'
    )
  }

  load(): AppServerProjectionSnapshot {
    if (!existsSync(this.#statePath)) {
      return { threads: [], mutations: [] }
    }
    const value = readState(this.#statePath)
    if (!isPersistedProjectionState(value)) {
      throw new Error('app_server_projection_invalid: durable state is invalid.')
    }
    for (const stored of value.threads) {
      const dictionary = (stored as DurableThreadProjection & { journalTurns?: AgentTurn[] }).journalTurns
      const legacy = new JournalTurnCache()
      for (const { event } of stored.events) {
        if (event.type !== 'thread.changed' || !event.thread.turns) continue
        event.thread.turns.data = event.thread.turns.data.map((turn) => {
          if (value.schemaVersion === 2) return legacy.capture(turn)
          if (!Number.isInteger(turn) || typeof turn !== 'number' || !dictionary?.[turn]) {
            throw new Error('app_server_projection_invalid: invalid journal turn reference.')
          }
          return dictionary[turn]
        })
      }
    }
    return { threads: value.threads, mutations: value.mutations }
  }

  // The snapshot is the whole projection (tens of MB once threads carry long streams). Saves
  // come from every mutation plus a throttled save after runtime item/turn boundaries. Saves
  // that have not started collapse into one write of the newest snapshot, so a caller such as
  // turn/interrupt waits for at most the write in flight plus one more instead of the backlog.
  save(snapshot: AppServerProjectionSnapshot): Promise<void> {
    this.#pendingSnapshot = snapshot
    this.#queuedSave ??= this.#activeSave
      .catch(() => {})
      .then(() => {
        const next = this.#pendingSnapshot as AppServerProjectionSnapshot
        this.#pendingSnapshot = null
        this.#queuedSave = null
        this.#activeSave = this.#write(next)
        return this.#activeSave
      })
    return this.#queuedSave
  }

  async #write(snapshot: AppServerProjectionSnapshot): Promise<void> {
    // Serialized synchronously here, so the live objects in the snapshot need no clone.
    const last = snapshot.threads.length - 1
    const serialized = [
      Buffer.from(`${HEADER}\n`),
      ...snapshot.threads.map((thread, index) =>
        Buffer.from(`${JSON.stringify(packThread(thread))}${index < last ? ',' : ''}\n`)
      ),
      Buffer.from(`${MUTATIONS_PREFIX}${JSON.stringify(snapshot.mutations)}}\n`),
    ]
    const directory = path.dirname(this.#statePath)
    await mkdir(directory, { recursive: true, mode: 0o700 })
    await chmod(directory, 0o700)
    const temporaryPath = `${this.#statePath}.${process.pid}.tmp`
    await writeFile(temporaryPath, serialized, { mode: 0o600 })
    await rename(temporaryPath, this.#statePath)
    await chmod(this.#statePath, 0o600)
  }
}

function isPersistedProjectionState(
  value: unknown
): value is PersistedProjectionState {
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
  ) && value.mutations.every(isMutation)
}

function isMutation(value: unknown): value is DurableMutationIntent {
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
  return (
    Array.isArray(value) &&
    value.length === 2 &&
    typeof value[0] === 'string'
  )
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
