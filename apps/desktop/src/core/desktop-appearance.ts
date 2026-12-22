import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import {
  DESKTOP_LOCAL_AGENT_CATALOG,
  isDesktopLocalAgentId,
  isDesktopThemeId,
  type DesktopLocalAgentId,
  type DesktopThemeId,
} from '../shared/local-agents'

export type { DesktopThemeId }

export type DesktopAppearanceStatus = {
  theme: DesktopThemeId
  onboardingCompleted: boolean
  /** The product tour after onboarding was finished or skipped. */
  tourCompleted: boolean
  managedAgentIds: DesktopLocalAgentId[]
  /** ai-memory hooks ride along on Noop's Claude Code and Codex launches (core/ai-memory/hooks.ts). */
  memoryEnabled: boolean
  /** A member recruited with `noop-orch recruit --repo` gets its own git worktree; off: it works in the folder itself. */
  workerWorktrees: boolean
  /** Experimental: Desktop opens the native (Rust/GPUI) client on this profile and hides its own window. */
  nativeUi: boolean
  /** What is wrong with memory right now (server down, no model provider); runtime only, never persisted. */
  memoryWarning: string | null
}

const APPEARANCE_FILE = 'desktop-appearance.json'
const SUPPORTED_MANAGED_AGENT_IDS = DESKTOP_LOCAL_AGENT_CATALOG.filter(
  (agent) => agent.management === 'supported'
).map((agent) => agent.id)

export class DesktopAppearanceController {
  readonly #filePath: string
  readonly #suggestedTheme: DesktopThemeId
  #status: DesktopAppearanceStatus | null = null
  #exclusiveOperation: Promise<void> = Promise.resolve()

  constructor(options: {
    userDataDirectory: string
    suggestedTheme?: DesktopThemeId
  }) {
    this.#filePath = path.join(options.userDataDirectory, APPEARANCE_FILE)
    this.#suggestedTheme = options.suggestedTheme ?? 'dark'
  }

  async initialize(): Promise<DesktopAppearanceStatus> {
    if (this.#status) return this.#status
    const stored = await readStoredAppearance(this.#filePath)
    if (stored) {
      this.#status = stored
      return this.#status
    }
    this.#status = {
      theme: this.#suggestedTheme,
      onboardingCompleted: false,
      tourCompleted: false,
      managedAgentIds: [...SUPPORTED_MANAGED_AGENT_IDS],
      memoryEnabled: false,
      workerWorktrees: true,
      nativeUi: false,
      memoryWarning: null,
    }
    return this.#status
  }

  status(): DesktopAppearanceStatus {
    if (!this.#status) {
      throw new Error('Desktop appearance is not initialized.')
    }
    return this.#status
  }

  runExclusive<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.#exclusiveOperation.then(operation, operation)
    this.#exclusiveOperation = result.then(
      () => undefined,
      () => undefined
    )
    return result
  }

  /** Picks up the theme the native UI wrote to the file while it ran. */
  async reloadTheme(): Promise<DesktopAppearanceStatus> {
    const stored = await readStoredAppearance(this.#filePath)
    if (stored) this.#status = { ...this.status(), theme: stored.theme }
    return this.status()
  }

  async setTheme(theme: DesktopThemeId): Promise<DesktopAppearanceStatus> {
    const current = this.status()
    if (current.theme === theme) return current
    const next = { ...current, theme }
    await this.#persist(next)
    this.#status = next
    return next
  }

  async setManagedAgents(
    agentIds: readonly DesktopLocalAgentId[]
  ): Promise<DesktopAppearanceStatus> {
    const current = this.status()
    const managedAgentIds = normalizeManagedAgentIds(agentIds)
    const next = { ...current, managedAgentIds }
    await this.#persist(next)
    this.#status = next
    return next
  }

  async setMemoryEnabled(memoryEnabled: boolean): Promise<DesktopAppearanceStatus> {
    const next = { ...this.status(), memoryEnabled }
    await this.#persist(next)
    this.#status = next
    return next
  }

  async setWorkerWorktrees(workerWorktrees: boolean): Promise<DesktopAppearanceStatus> {
    const next = { ...this.status(), workerWorktrees }
    await this.#persist(next)
    this.#status = next
    return next
  }

  async setNativeUi(nativeUi: boolean): Promise<DesktopAppearanceStatus> {
    const next = { ...this.status(), nativeUi }
    await this.#persist(next)
    this.#status = next
    return next
  }

  async completeTour(): Promise<DesktopAppearanceStatus> {
    const current = this.status()
    if (current.tourCompleted) return current
    const next = { ...current, tourCompleted: true }
    await this.#persist(next)
    this.#status = next
    return next
  }

  /** Not persisted: the warning describes this run of Noop. */
  setMemoryWarning(memoryWarning: string | null): DesktopAppearanceStatus {
    this.#status = { ...this.status(), memoryWarning }
    return this.#status
  }

  async completeOnboarding(input: {
    theme: DesktopThemeId
    managedAgentIds: readonly DesktopLocalAgentId[]
    memoryEnabled: boolean
  }): Promise<DesktopAppearanceStatus> {
    const next: DesktopAppearanceStatus = {
      theme: input.theme,
      onboardingCompleted: true,
      tourCompleted: this.#status?.tourCompleted ?? false,
      managedAgentIds: normalizeManagedAgentIds(input.managedAgentIds),
      memoryEnabled: input.memoryEnabled,
      workerWorktrees: this.#status?.workerWorktrees ?? true,
      nativeUi: this.#status?.nativeUi ?? false,
      memoryWarning: this.#status?.memoryWarning ?? null,
    }
    await this.#persist(next)
    this.#status = next
    return next
  }

  async #persist(status: DesktopAppearanceStatus) {
    await mkdir(path.dirname(this.#filePath), { recursive: true, mode: 0o700 })
    await writeFile(
      this.#filePath,
      `${JSON.stringify({
        version: 1,
        theme: status.theme,
        onboardingCompleted: status.onboardingCompleted,
        tourCompleted: status.tourCompleted,
        managedAgentIds: status.managedAgentIds,
        memoryEnabled: status.memoryEnabled,
        workerWorktrees: status.workerWorktrees,
        nativeUi: status.nativeUi,
      })}\n`,
      { encoding: 'utf8', mode: 0o600 }
    )
  }
}

function normalizeManagedAgentIds(
  agentIds: readonly DesktopLocalAgentId[]
): DesktopLocalAgentId[] {
  const seen = new Set<DesktopLocalAgentId>()
  const normalized: DesktopLocalAgentId[] = []
  for (const id of agentIds) {
    if (!isDesktopLocalAgentId(id) || seen.has(id)) continue
    seen.add(id)
    normalized.push(id)
  }
  return normalized
}

/** Whether the user turned memory on (Desktop's appearance file); a daemon nobody configured reads it. */
export async function storedMemoryEnabled(userDataDirectory: string) {
  return (await readStoredAppearance(path.join(userDataDirectory, APPEARANCE_FILE)).catch(() => null))?.memoryEnabled === true
}

/** Whether a member recruited with `--repo` gets its own git worktree (default on); the daemon reads it at recruit time. */
export async function storedWorkerWorktrees(userDataDirectory: string) {
  return (await readStoredAppearance(path.join(userDataDirectory, APPEARANCE_FILE)).catch(() => null))?.workerWorktrees !== false
}

async function readStoredAppearance(
  filePath: string
): Promise<DesktopAppearanceStatus | null> {
  let source: string
  try {
    source = await readFile(filePath, 'utf8')
  } catch (error) {
    if (isFileMissing(error)) return null
    throw error
  }
  const parsed = JSON.parse(source) as {
    version?: unknown
    theme?: unknown
    onboardingCompleted?: unknown
    tourCompleted?: unknown
    managedAgentIds?: unknown
    memoryEnabled?: unknown
    workerWorktrees?: unknown
    nativeUi?: unknown
  }
  if (
    parsed.version !== 1 ||
    !isDesktopThemeId(parsed.theme) ||
    typeof parsed.onboardingCompleted !== 'boolean' ||
    !Array.isArray(parsed.managedAgentIds) ||
    parsed.managedAgentIds.some((id) => !isDesktopLocalAgentId(id))
  ) {
    throw new Error('Desktop appearance is invalid.')
  }
  return {
    theme: parsed.theme,
    onboardingCompleted: parsed.onboardingCompleted,
    tourCompleted: parsed.tourCompleted === true,
    managedAgentIds: normalizeManagedAgentIds(parsed.managedAgentIds),
    // Absent in a file written before the switch existed: memory stays off.
    memoryEnabled: parsed.memoryEnabled === true,
    // Absent means on.
    workerWorktrees: parsed.workerWorktrees !== false,
    nativeUi: parsed.nativeUi === true,
    memoryWarning: null,
  }
}

function isFileMissing(error: unknown) {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT'
}
