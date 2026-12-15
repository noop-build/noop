import { randomBytes } from 'node:crypto'
import { chmod, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import path from 'node:path'

type SafeStorage = {
  isEncryptionAvailable(): boolean
  encryptString(value: string): Buffer
  decryptString(value: Buffer): string
  getSelectedStorageBackend?(): string
}

const ENV_NAME = /^[A-Z][A-Z0-9_]{0,127}$/

/**
 * API keys the user entered for agent harnesses (env var name -> secret),
 * encrypted with Electron safeStorage. Every harness is spawned with them.
 */
export class AgentApiKeyStore {
  readonly filePath: string
  #entries: Record<string, string> | null = null
  #operation: Promise<unknown> = Promise.resolve()

  constructor(
    directory: string,
    private readonly safeStorage: SafeStorage,
    private readonly platform = process.platform
  ) {
    this.filePath = path.join(directory, 'agent-api-keys.v1.enc')
  }

  #assertAvailable() {
    if (
      !this.safeStorage.isEncryptionAvailable() ||
      (this.platform === 'linux' && this.safeStorage.getSelectedStorageBackend?.() === 'basic_text')
    ) {
      throw new Error('Secure API key storage is unavailable.')
    }
  }

  #serialize<T>(operation: () => Promise<T>): Promise<T> {
    const next = this.#operation.then(operation, operation)
    this.#operation = next.catch(() => undefined)
    return next
  }

  async #load(): Promise<Record<string, string>> {
    if (this.#entries) return this.#entries
    let encrypted: Buffer
    try {
      encrypted = await readFile(this.filePath)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      this.#entries = {}
      return this.#entries
    }
    this.#assertAvailable()
    const parsed = JSON.parse(this.safeStorage.decryptString(encrypted)) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('Stored agent API keys are invalid.')
    }
    this.#entries = Object.fromEntries(
      Object.entries(parsed).filter(
        (entry): entry is [string, string] => ENV_NAME.test(entry[0]) && typeof entry[1] === 'string'
      )
    )
    return this.#entries
  }

  /** env var name -> key. */
  entries(): Promise<Record<string, string>> {
    return this.#serialize(async () => ({ ...(await this.#load()) }))
  }

  set(envName: string, value: string): Promise<void> {
    return this.#serialize(async () => {
      const key = value.trim()
      if (!ENV_NAME.test(envName)) throw new Error('API key name is invalid.')
      if (!key || key.length > 4096 || /\s/.test(key)) throw new Error('API key is invalid.')
      this.#assertAvailable()
      const next = { ...(await this.#load()), [envName]: key }
      await mkdir(path.dirname(this.filePath), { recursive: true, mode: 0o700 })
      const temporaryPath = `${this.filePath}.${randomBytes(8).toString('hex')}.tmp`
      try {
        await writeFile(temporaryPath, this.safeStorage.encryptString(JSON.stringify(next)), {
          flag: 'wx',
          mode: 0o600,
        })
        await rename(temporaryPath, this.filePath)
        await chmod(this.filePath, 0o600)
      } finally {
        await unlink(temporaryPath).catch(() => undefined)
      }
      this.#entries = next
    })
  }
}

/** The env a harness is spawned with: stored keys win over the host env. */
export function withAgentApiKeys(
  env: NodeJS.ProcessEnv,
  storedKeys: Readonly<Record<string, string>>
): NodeJS.ProcessEnv {
  return { ...env, ...storedKeys }
}
