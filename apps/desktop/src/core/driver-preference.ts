import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { DiscoveredDeepAgent } from './deep-agent-discovery'

export type DesktopDriverId = 'codex' | 'opencode' | 'claude'

/** Desktop's primary drivers, in the order the first installed one is chosen. */
const DESKTOP_DRIVER_IDS: readonly DesktopDriverId[] = ['codex', 'claude', 'opencode']

/** The primary drivers installed here: discovered on PATH or named through NOOP_DESKTOP_<ID>_BINARY. */
export function installedDesktopDrivers(
  agents: readonly DiscoveredDeepAgent[],
  env: NodeJS.ProcessEnv
): ReadonlySet<DesktopDriverId> {
  return new Set(
    DESKTOP_DRIVER_IDS.filter(
      (id) =>
        agents.some((agent) => agent.id === id) ||
        Boolean(env[`NOOP_DESKTOP_${id.toUpperCase()}_BINARY`]?.trim())
    )
  )
}

/** The preferred driver when it is installed, otherwise the first installed one; null when none is. */
export function choosePrimaryDriver(
  preferred: DesktopDriverId,
  installed: ReadonlySet<DesktopDriverId>
): DesktopDriverId | null {
  if (installed.has(preferred)) return preferred
  return DESKTOP_DRIVER_IDS.find((id) => installed.has(id)) ?? null
}

export type DesktopDriverPreferenceStatus = {
  driverId: DesktopDriverId
  locked: boolean
  source: 'default' | 'preference' | 'environment'
}

const PREFERENCE_FILE = 'desktop-driver-preference.json'

export class DesktopDriverPreferenceController {
  readonly #filePath: string
  readonly #environmentOverride: DesktopDriverId | null
  #status: DesktopDriverPreferenceStatus | null = null
  #exclusiveOperation: Promise<void> = Promise.resolve()

  constructor(options: {
    userDataDirectory: string
    environmentOverride?: string
  }) {
    this.#filePath = path.join(options.userDataDirectory, PREFERENCE_FILE)
    this.#environmentOverride = parseEnvironmentOverride(
      options.environmentOverride
    )
  }

  /**
   * Resolves the driver to run: the stored, environment or default preference
   * when that driver is installed, otherwise the first installed driver. With
   * none installed it keeps the preference; the caller then configures nothing.
   */
  async initialize(
    installed: ReadonlySet<DesktopDriverId>
  ): Promise<DesktopDriverPreferenceStatus> {
    if (this.#status) return this.#status
    const preferred = await this.#preferred()
    this.#status = {
      ...preferred,
      driverId: choosePrimaryDriver(preferred.driverId, installed) ?? preferred.driverId,
    }
    return this.#status
  }

  async #preferred(): Promise<DesktopDriverPreferenceStatus> {
    const stored = await readStoredPreference(this.#filePath)
    if (stored?.locked) {
      return { driverId: stored.driverId, locked: true, source: 'preference' }
    }
    if (this.#environmentOverride) {
      return { driverId: this.#environmentOverride, locked: false, source: 'environment' }
    }
    return {
      driverId: stored?.driverId ?? 'codex',
      locked: false,
      source: stored ? 'preference' : 'default',
    }
  }

  status(): DesktopDriverPreferenceStatus {
    if (!this.#status) {
      throw new Error('Desktop Driver preference is not initialized.')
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

  async lock(): Promise<DesktopDriverPreferenceStatus> {
    const current = this.status()
    if (current.locked) return current
    await this.#persist(current.driverId, true)
    this.#status = { ...current, locked: true }
    return this.#status
  }

  async select(
    driverId: DesktopDriverId
  ): Promise<DesktopDriverPreferenceStatus> {
    const current = this.status()
    if (this.#environmentOverride) {
      throw new Error(
        'Driver selection is controlled by NOOP_DESKTOP_AGENT_DRIVER.'
      )
    }
    await this.#persist(driverId, current.locked)
    this.#status = { driverId, locked: current.locked, source: 'preference' }
    return this.#status
  }

  async #persist(driverId: DesktopDriverId, locked: boolean) {
    await mkdir(path.dirname(this.#filePath), { recursive: true, mode: 0o700 })
    await writeFile(
      this.#filePath,
      `${JSON.stringify({ version: 1, driverId, locked })}\n`,
      { encoding: 'utf8', mode: 0o600 }
    )
  }
}

async function readStoredPreference(
  filePath: string
): Promise<{ driverId: DesktopDriverId; locked: boolean } | null> {
  let source: string
  try {
    source = await readFile(filePath, 'utf8')
  } catch (error) {
    if (isFileMissing(error)) return null
    throw error
  }
  const parsed = JSON.parse(source) as {
    version?: unknown
    driverId?: unknown
    locked?: unknown
  }
  if (
    parsed.version !== 1 ||
    (parsed.driverId !== 'codex' &&
      parsed.driverId !== 'opencode' &&
      parsed.driverId !== 'claude') ||
    typeof parsed.locked !== 'boolean'
  ) {
    throw new Error('Desktop Driver preference is invalid.')
  }
  return { driverId: parsed.driverId, locked: parsed.locked }
}

function parseEnvironmentOverride(
  value: string | undefined
): DesktopDriverId | null {
  const selected = value?.trim()
  if (!selected) return null
  if (selected !== 'codex' && selected !== 'opencode' && selected !== 'claude') {
    throw new Error(
      'NOOP_DESKTOP_AGENT_DRIVER must be codex, opencode, or claude.'
    )
  }
  return selected
}

function isFileMissing(error: unknown) {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT'
}
