import {
  chmod,
  mkdir,
  rename,
  writeFile,
} from 'node:fs/promises'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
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
    const value = JSON.parse(
      readFileSync(this.#statePath, 'utf8')
    ) as unknown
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
    const state = { schemaVersion: 3, threads: snapshot.threads.map(packThread), mutations: snapshot.mutations }
    const serialized = `${JSON.stringify(state)}\n`
    const directory = path.dirname(this.#statePath)
    await mkdir(directory, { recursive: true, mode: 0o700 })
    await chmod(directory, 0o700)
    const temporaryPath = `${this.#statePath}.${process.pid}.tmp`
    await writeFile(temporaryPath, serialized, { encoding: 'utf8', mode: 0o600 })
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
