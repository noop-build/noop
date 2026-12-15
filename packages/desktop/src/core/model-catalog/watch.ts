import fs from 'node:fs'
import path from 'node:path'
import type { ModelCatalogWatcher } from './service'

type Subscription = {
  key: string
  /** Absolute path an event must touch; null = anything in the dir. */
  match: string | null
  /** inode/mtime/size of `match` when last seen: FSEvents may coalesce an atomic replace under the temp name only. */
  signature: string
}

export type ModelCatalogFileWatcherOptions = {
  debounceMs?: number
  maxWatchers?: number
  /** Injectable for tests. */
  watch?: typeof fs.watch
}

/**
 * Watches the config files listers name. Each file is watched through its
 * parent directory, so files that do not exist yet and editor/`mv` atomic
 * replaces (new inode) are seen. A missing parent falls back to the nearest
 * existing ancestor; watchers are re-armed after every change so a directory
 * created or removed later is picked up. Never throws for missing paths.
 */
export class ModelCatalogFileWatcher implements ModelCatalogWatcher {
  readonly #debounceMs: number
  readonly #maxWatchers: number
  readonly #watch: typeof fs.watch
  readonly #targets = new Map<string, { paths: string[]; onChange: () => void }>()
  readonly #watchers = new Map<string, fs.FSWatcher>()
  #subscriptions = new Map<string, Subscription[]>()
  readonly #timers = new Map<string, NodeJS.Timeout>()
  #rearmTimer: NodeJS.Timeout | null = null
  #warnedCap = false
  #closed = false

  constructor(options: ModelCatalogFileWatcherOptions = {}) {
    this.#debounceMs = options.debounceMs ?? 400
    this.#maxWatchers = options.maxWatchers ?? 64
    this.#watch = options.watch ?? fs.watch
  }

  update(key: string, paths: readonly string[], onChange: () => void) {
    if (this.#closed) return
    const resolved = [...new Set(paths.filter(Boolean).map((p) => path.resolve(p)))].sort()
    const previous = this.#targets.get(key)
    if (resolved.length === 0) {
      if (!previous) return
      this.#targets.delete(key)
      this.#clearTimer(key)
    } else {
      this.#targets.set(key, { paths: resolved, onChange })
      if (previous && previous.paths.join('\0') === resolved.join('\0')) return
    }
    this.#rearm()
  }

  close() {
    this.#closed = true
    for (const watcher of this.#watchers.values()) watcher.close()
    this.#watchers.clear()
    for (const timer of this.#timers.values()) clearTimeout(timer)
    this.#timers.clear()
    if (this.#rearmTimer) clearTimeout(this.#rearmTimer)
    this.#rearmTimer = null
    this.#targets.clear()
    this.#subscriptions.clear()
  }

  /** Number of open fs watchers (for tests and diagnostics). */
  get watcherCount() {
    return this.#watchers.size
  }

  #rearm() {
    if (this.#closed) return
    const desired = new Map<string, Subscription[]>()
    for (const [key, target] of this.#targets) {
      for (const file of target.paths) {
        const { dir, match } = watchPoint(file)
        if (!dir) continue
        const subs = desired.get(dir) ?? []
        const known = this.#subscriptions.get(dir)?.find((s) => s.key === key && s.match === match)
        subs.push({ key, match, signature: known?.signature ?? signature(match) })
        desired.set(dir, subs)
      }
    }
    for (const [dir, watcher] of this.#watchers) {
      if (!desired.has(dir)) {
        watcher.close()
        this.#watchers.delete(dir)
      }
    }
    for (const dir of desired.keys()) {
      if (this.#watchers.has(dir)) continue
      if (this.#watchers.size >= this.#maxWatchers) {
        if (!this.#warnedCap) {
          this.#warnedCap = true
          console.warn(`[model-catalog] watcher cap (${this.#maxWatchers}) reached; skipping ${dir}`)
        }
        continue
      }
      try {
        const watcher = this.#watch(dir, { persistent: false }, (_event, filename) =>
          this.#onEvent(dir, filename ? String(filename) : null)
        )
        watcher.on('error', () => {
          watcher.close()
          if (this.#watchers.get(dir) === watcher) this.#watchers.delete(dir)
          this.#scheduleRearm()
        })
        this.#watchers.set(dir, watcher)
      } catch {
        // Gone between the stat and the watch; the next rearm retries.
      }
    }
    this.#subscriptions = desired
  }

  #onEvent(dir: string, filename: string | null) {
    if (this.#closed) return
    const touched = filename ? path.resolve(dir, filename) : null
    for (const sub of this.#subscriptions.get(dir) ?? []) {
      const next = signature(sub.match)
      const moved = next !== sub.signature
      sub.signature = next
      if (
        moved ||
        sub.match === null ||
        touched === null ||
        touched === sub.match ||
        touched.startsWith(`${sub.match}${path.sep}`)
      ) {
        this.#schedule(sub.key)
      }
    }
    // Directories may have appeared or vanished: recompute watch points.
    this.#scheduleRearm()
  }

  #schedule(key: string) {
    this.#clearTimer(key)
    const timer = setTimeout(() => {
      this.#timers.delete(key)
      this.#targets.get(key)?.onChange()
    }, this.#debounceMs)
    timer.unref?.()
    this.#timers.set(key, timer)
  }

  #scheduleRearm() {
    if (this.#rearmTimer) clearTimeout(this.#rearmTimer)
    this.#rearmTimer = setTimeout(() => {
      this.#rearmTimer = null
      this.#rearm()
    }, this.#debounceMs)
    this.#rearmTimer.unref?.()
  }

  #clearTimer(key: string) {
    const timer = this.#timers.get(key)
    if (timer) clearTimeout(timer)
    this.#timers.delete(key)
  }
}

/**
 * Where to watch `file`: an existing directory is watched itself (any change
 * counts); otherwise its nearest existing ancestor, matching the path step
 * that leads toward the file.
 */
function watchPoint(file: string): { dir: string | null; match: string | null } {
  if (isDirectory(file)) return { dir: file, match: null }
  let child = file
  let dir = path.dirname(file)
  while (!isDirectory(dir)) {
    const parent = path.dirname(dir)
    if (parent === dir) return { dir: null, match: null }
    child = dir
    dir = parent
  }
  return { dir, match: child }
}

function signature(p: string | null) {
  if (!p) return ''
  try {
    const info = fs.statSync(p)
    return `${info.ino}:${info.mtimeMs}:${info.size}`
  } catch {
    return 'missing'
  }
}

function isDirectory(p: string) {
  try {
    return fs.statSync(p).isDirectory()
  } catch {
    return false
  }
}
