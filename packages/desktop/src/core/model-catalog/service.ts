import type {
  HarnessModel,
  HarnessModelCatalogEntry,
  ModelLister,
  ModelListContext,
  ModelsChangedEvent,
  ModelsListParams,
  ModelsListResult,
} from '@noop-build/agent-runtime-contracts' with { 'resolution-mode': 'import' }

/** What the service needs from a file watcher (see watch.ts). */
export type ModelCatalogWatcher = {
  /** Replaces the watched paths of one entry; an empty list stops watching it. */
  update(key: string, paths: readonly string[], onChange: () => void): void
  close(): void
}

export type ModelCatalogServiceOptions = {
  /** Per-lister deadline; a hung CLI becomes an `error` entry. Default 20s. */
  timeoutMs?: number
  /** A loaded entry older than this is re-read on the next `list`. Default: never (only invalidation re-reads). */
  staleMs?: number
  /** Base context for every lister call (project path, env). */
  context?: () => Omit<ModelListContext, 'accountRef' | 'signal'>
  watcher?: ModelCatalogWatcher
  now?: () => number
}

export type RegisterOptions = {
  /** Per-account listers: one entry per returned accountRef (`harness:accountRef`). */
  accounts?: () => readonly string[]
}

/** Builds a lister for a harness that has none registered; undefined = unsupported. */
export type FallbackListerFactory = (harness: string) => ModelLister | undefined

type Registration = { lister: ModelLister; accounts?: () => readonly string[] }

type EntryState = {
  key: string
  harness: string
  accountRef?: string
  lister: ModelLister | null
  entry: HarnessModelCatalogEntry
  loadedAt: number | null
  invalid: boolean
  inflight: Promise<void> | null
  again: boolean
  abort: AbortController | null
}

const DEFAULT_TIMEOUT_MS = 20_000
const DEFAULT_STALE_MS = Number.POSITIVE_INFINITY

export function catalogEntryKey(harness: string, accountRef?: string) {
  return accountRef ? `${harness}:${accountRef}` : harness
}

/**
 * One in-memory model catalog for every harness. `list` answers from the
 * cache at once and refreshes never-loaded, invalidated or stale entries in
 * the background. Refreshes are single-flight per entry, time-limited, and
 * never awaited on IPC or project paths (awaiting one deadlocked add-project).
 */
export class ModelCatalogService {
  readonly #options: ModelCatalogServiceOptions
  readonly #registrations = new Map<string, Registration>()
  readonly #entries = new Map<string, EntryState>()
  readonly #listeners = new Set<(event: ModelsChangedEvent) => void>()
  #fallback: { factory: FallbackListerFactory; harnesses?: () => readonly string[] } | null = null
  #revision = 0
  #disposed = false

  constructor(options: ModelCatalogServiceOptions = {}) {
    this.#options = options
  }

  get revision() {
    return this.#revision
  }

  register(lister: ModelLister, options: RegisterOptions = {}): () => void {
    this.#registrations.set(lister.harness, {
      lister,
      ...(options.accounts ? { accounts: options.accounts } : {}),
    })
    // Entries built by the fallback (or an earlier registration) are replaced.
    for (const state of [...this.#entries.values()]) {
      if (state.harness === lister.harness) this.#drop(state)
    }
    return () => {
      if (this.#registrations.get(lister.harness)?.lister !== lister) return
      this.#registrations.delete(lister.harness)
      for (const state of [...this.#entries.values()]) {
        if (state.harness === lister.harness) this.#drop(state)
      }
    }
  }

  /**
   * Answers harnesses with no registered lister. `harnesses` names the ones
   * that should appear in an unfiltered `list()` (e.g. the detected agents).
   */
  registerFallback(factory: FallbackListerFactory, options: { harnesses?: () => readonly string[] } = {}) {
    this.#fallback = { factory, ...(options.harnesses ? { harnesses: options.harnesses } : {}) }
  }

  onChanged(listener: (event: ModelsChangedEvent) => void): () => void {
    this.#listeners.add(listener)
    return () => this.#listeners.delete(listener)
  }

  /** Cached entries now; never-loaded, invalidated or stale ones refresh in the background. */
  list(params: ModelsListParams = {}): ModelsListResult {
    const states = this.#sync(params.harness)
    const now = this.#now()
    const staleMs = this.#options.staleMs ?? DEFAULT_STALE_MS
    const entries: HarnessModelCatalogEntry[] = []
    for (const state of states) {
      if (params.accountRef !== undefined && state.accountRef !== params.accountRef) continue
      if (
        state.lister &&
        !state.inflight &&
        (state.invalid || state.loadedAt === null || now - state.loadedAt >= staleMs)
      ) {
        void this.#refresh(state)
      }
      entries.push(state.entry)
    }
    return { revision: this.#revision, entries }
  }

  /** The cached entry, without scheduling anything. */
  get(harness: string, accountRef?: string): HarnessModelCatalogEntry | undefined {
    return this.#entries.get(catalogEntryKey(harness, accountRef))?.entry
  }

  /**
   * Re-reads entries (all, or one harness's) in the background. The promise
   * is for tests; production callers must not await it on IPC/project paths.
   */
  refresh(params: { harness?: string } = {}): Promise<void> {
    const states = this.#sync(params.harness)
    return Promise.all(states.map((state) => this.#refresh(state))).then(() => undefined)
  }

  /** Marks entries out of date (watched file changed, project switched) and re-reads them. */
  invalidate(params: { harness?: string } = {}): Promise<void> {
    for (const state of this.#entries.values()) {
      if (!params.harness || state.harness === params.harness) state.invalid = true
    }
    return this.refresh(params)
  }

  dispose() {
    this.#disposed = true
    this.#options.watcher?.close()
    for (const state of this.#entries.values()) state.abort?.abort()
    this.#listeners.clear()
  }

  /** Creates/drops entry states to match registrations and accounts; returns the requested ones. */
  #sync(harness?: string): EntryState[] {
    const harnesses = harness
      ? [harness]
      : [
          ...new Set([
            ...this.#registrations.keys(),
            ...(this.#fallback?.harnesses?.() ?? []),
            ...[...this.#entries.values()].map((state) => state.harness),
          ]),
        ]
    const result: EntryState[] = []
    for (const id of harnesses) {
      const registration = this.#registrations.get(id)
      if (registration) {
        const refs = registration.accounts ? [...new Set(registration.accounts())] : [undefined]
        const keep = new Set(refs.map((ref) => catalogEntryKey(id, ref)))
        for (const state of [...this.#entries.values()]) {
          if (state.harness === id && !keep.has(state.key)) this.#drop(state)
        }
        for (const ref of refs) result.push(this.#state(id, ref, registration.lister))
        continue
      }
      const existing = this.#entries.get(id)
      if (existing) {
        result.push(existing)
        continue
      }
      let lister: ModelLister | undefined
      try {
        lister = this.#fallback?.factory(id)
      } catch {
        lister = undefined
      }
      result.push(this.#state(id, undefined, lister ?? null))
    }
    return result
  }

  #state(harness: string, accountRef: string | undefined, lister: ModelLister | null): EntryState {
    const key = catalogEntryKey(harness, accountRef)
    let state = this.#entries.get(key)
    if (state && state.lister === lister) return state
    if (state) this.#drop(state)
    state = {
      key,
      harness,
      ...(accountRef ? { accountRef } : {}),
      lister,
      entry: {
        harness,
        ...(accountRef ? { accountRef } : {}),
        status: lister ? 'loading' : 'unsupported',
        models: [],
      },
      loadedAt: null,
      invalid: false,
      inflight: null,
      again: false,
      abort: null,
    }
    this.#entries.set(key, state)
    return state
  }

  #drop(state: EntryState) {
    state.abort?.abort()
    this.#entries.delete(state.key)
    this.#options.watcher?.update(state.key, [], () => undefined)
  }

  #refresh(state: EntryState): Promise<void> {
    if (!state.lister || this.#disposed) return Promise.resolve()
    if (state.inflight) {
      // Something changed while reading: read once more when this read ends.
      state.again = true
      return state.inflight
    }
    state.again = false
    state.inflight = this.#read(state).finally(() => {
      state.inflight = null
      state.abort = null
      if (state.again && this.#entries.get(state.key) === state && !this.#disposed) {
        void this.#refresh(state)
      }
    })
    return state.inflight
  }

  async #read(state: EntryState) {
    const lister = state.lister!
    const abort = new AbortController()
    state.abort = abort
    const ctx: ModelListContext = {
      ...(this.#options.context?.() ?? {}),
      ...(state.accountRef ? { accountRef: state.accountRef } : {}),
      signal: abort.signal,
    }
    state.invalid = false
    let next: HarnessModelCatalogEntry
    try {
      const models = await withTimeout(
        new Promise<HarnessModel[]>((resolve) => resolve(lister.list(ctx))),
        this.#options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
        abort,
        state.harness
      )
      next = {
        harness: state.harness,
        ...(state.accountRef ? { accountRef: state.accountRef } : {}),
        status: 'ready',
        models: models.map((model) =>
          state.accountRef && !model.accountRef ? { ...model, accountRef: state.accountRef } : model
        ),
        refreshedAt: new Date(this.#now()).toISOString(),
      }
    } catch (error) {
      next = {
        harness: state.harness,
        ...(state.accountRef ? { accountRef: state.accountRef } : {}),
        status: 'error',
        // The last good list stays usable.
        models: state.entry.models,
        error: error instanceof Error && error.message ? error.message : String(error),
        ...(state.entry.refreshedAt ? { refreshedAt: state.entry.refreshedAt } : {}),
      }
    }
    if (this.#entries.get(state.key) !== state || this.#disposed) return
    state.loadedAt = this.#now()
    const changed = !sameEntry(state.entry, next)
    state.entry = next
    void this.#watch(state, ctx)
    if (changed) this.#emit([state.harness])
  }

  async #watch(state: EntryState, ctx: ModelListContext) {
    const watcher = this.#options.watcher
    if (!watcher || !state.lister?.watchPaths) return
    let paths: readonly string[]
    try {
      paths = await state.lister.watchPaths({ ...ctx, signal: undefined })
    } catch {
      return
    }
    if (this.#entries.get(state.key) !== state || this.#disposed) return
    watcher.update(state.key, paths, () => {
      if (this.#entries.get(state.key) !== state) return
      state.invalid = true
      void this.#refresh(state)
    })
  }

  #emit(harnesses: string[]) {
    this.#revision += 1
    const event: ModelsChangedEvent = { revision: this.#revision, harnesses }
    for (const listener of this.#listeners) {
      try {
        listener(event)
      } catch (error) {
        console.error('[model-catalog] change listener failed', error)
      }
    }
  }

  #now() {
    return this.#options.now?.() ?? Date.now()
  }
}

function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  abort: AbortController,
  harness: string
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      abort.abort()
      reject(new Error(`Listing ${harness} models timed out after ${Math.round(timeoutMs / 1000)}s.`))
    }, timeoutMs)
    timer.unref?.()
    promise.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      (error) => {
        clearTimeout(timer)
        reject(error)
      }
    )
  })
}

/** Status, error and models (refreshedAt ignored), compared structurally. */
function sameEntry(a: HarnessModelCatalogEntry, b: HarnessModelCatalogEntry) {
  return (
    a.status === b.status &&
    (a.error ?? '') === (b.error ?? '') &&
    stableJson(a.models) === stableJson(b.models)
  )
}

function stableJson(models: readonly HarnessModel[]) {
  return JSON.stringify(models, (_key, value) =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value).sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0)))
      : value
  )
}
