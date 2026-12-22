import path from 'node:path'
import { readFileIfExists, writeFileAtomic } from './bots/fs-utils'
import {
  normalizeSidebarState,
  SIDEBAR_STATE_KEYS,
  type SidebarState,
} from '../shared/bot-sidebar-model'

export {
  emptySidebarState,
  normalizeSidebarState,
  type SidebarSection,
  type SidebarState,
  type SidebarStatePatch,
} from '../shared/bot-sidebar-model'

const SIDEBAR_FILE = 'sidebar.v1.json'

/** `<state>/sidebar.v1.json`, owned by main (docs/design/bot-sidebar.md §5.2). */
export class SidebarStore {
  readonly file: string
  #state: SidebarState | null = null
  #persist: Promise<void> = Promise.resolve()

  constructor(stateDirectory: string) {
    this.file = path.join(stateDirectory, SIDEBAR_FILE)
  }

  async get(): Promise<SidebarState> {
    if (!this.#state) {
      const raw = await readFileIfExists(this.file)
      let parsed: unknown = null
      try {
        parsed = raw ? JSON.parse(raw) : null
      } catch {
        parsed = null
      }
      this.#state = normalizeSidebarState(parsed)
    }
    return this.#state
  }

  /** Replaces the given top-level keys and writes the file. */
  async update(patch: unknown): Promise<SidebarState> {
    const current = await this.get()
    const incoming = normalizeSidebarState(patch)
    const next: SidebarState = { ...current }
    const p = patch && typeof patch === 'object' ? (patch as Record<string, unknown>) : {}
    for (const key of SIDEBAR_STATE_KEYS) {
      if (p[key] !== undefined) (next as Record<string, unknown>)[key] = incoming[key]
    }
    this.#state = next
    const body = `${JSON.stringify(next, null, 2)}\n`
    this.#persist = this.#persist
      .catch(() => undefined)
      .then(() => writeFileAtomic(this.file, body))
    await this.#persist
    return next
  }
}
