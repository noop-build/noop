import { createHash, randomBytes } from 'node:crypto'
import {
  chmod,
  mkdir,
  readFile,
  rename,
  unlink,
  writeFile,
} from 'node:fs/promises'
import path from 'node:path'

export type DesktopCodexCredentialStatus = {
  apiKey: {
        provider: DesktopCodexApiKeyProvider
        model: string | null
      }
    | null
}

export type DesktopCodexApiKeyProvider = 'openai'

export type DesktopCodexApiKeyInput = {
  provider: DesktopCodexApiKeyProvider
  apiKey: string
  model?: string
}

type SafeStorage = {
  isEncryptionAvailable(): boolean
  encryptString(value: string): Buffer
  decryptString(value: Buffer): string
  getSelectedStorageBackend?(): string
}

type StoredCodexCredentialBundle = {
  version: 2
  provider: DesktopCodexApiKeyProvider
  apiKey: string
  model: string | null
  fingerprint: string
  importedAt: string
}

type LoadedCodexCredentialBundle = {
  provider: DesktopCodexApiKeyProvider
  apiKey: string
  model: string | null
}

// One OpenAI API key is an alternative to account login.
const FILE_NAME = 'desktop-codex-openai-api-key.v1.enc'
const INVALID_OPENAI_KEY_MESSAGE = 'OpenAI API key is invalid.'
const STORAGE_UNAVAILABLE_MESSAGE =
  'Secure Codex credential storage is unavailable.'

export class DesktopCodexCredentialStoreUnavailableError extends Error {}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function normalizeOpenAiApiKey(value: string) {
  const key = value.trim()
  if (
    key.length < 12 ||
    key.length > 512 ||
    key !== value ||
    !/^sk-[A-Za-z0-9_-]+$/.test(key)
  ) {
    throw new Error(INVALID_OPENAI_KEY_MESSAGE)
  }
  return key
}

function normalizeCredential(input: DesktopCodexApiKeyInput) {
    return {
      provider: input.provider,
      apiKey: normalizeOpenAiApiKey(input.apiKey),
      model: null,
  } satisfies LoadedCodexCredentialBundle
}

function fingerprintKey(value: string) {
  return createHash('sha256').update(value).digest('hex')
}

function parseStoredCodexCredentialBundle(
  value: unknown
): LoadedCodexCredentialBundle | null {
  if (!isPlainRecord(value)) return null
  if (
    value.version !== 2 ||
    value.provider !== 'openai' ||
    typeof value.apiKey !== 'string' ||
    (value.model !== null && typeof value.model !== 'string') ||
    typeof value.fingerprint !== 'string' ||
    typeof value.importedAt !== 'string'
  ) {
    return null
  }
  try {
    const normalized = normalizeCredential({
      provider: value.provider,
      apiKey: value.apiKey,
      ...(value.model ? { model: value.model } : {}),
    })
    return value.fingerprint === fingerprintKey(normalized.apiKey)
      ? normalized
      : null
  } catch {
    return null
  }
}

export class DesktopCodexCredentialStore {
  readonly filePath: string
  private operation = Promise.resolve()

  constructor(
    userDataDirectory: string,
    private readonly safeStorage: SafeStorage,
    private readonly platform = process.platform
  ) {
    this.filePath = path.join(userDataDirectory, FILE_NAME)
  }

  assertAvailable() {
    if (
      !this.safeStorage.isEncryptionAvailable() ||
      (this.platform === 'linux' &&
        this.safeStorage.getSelectedStorageBackend?.() === 'basic_text')
    ) {
      throw new DesktopCodexCredentialStoreUnavailableError(
        STORAGE_UNAVAILABLE_MESSAGE
      )
    }
  }

  private serialize<T>(operation: () => Promise<T>) {
    const next = this.operation.then(operation, operation)
    this.operation = next.then(
      () => undefined,
      () => undefined
    )
    return next
  }

  private async loadUnsafe(): Promise<LoadedCodexCredentialBundle | null> {
    let encrypted: Buffer
    try {
      encrypted = await readFile(this.filePath)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
      throw error
    }

    this.assertAvailable()
    try {
      const parsed = JSON.parse(
        this.safeStorage.decryptString(encrypted)
      ) as unknown
      const bundle = parseStoredCodexCredentialBundle(parsed)
      if (!bundle) {
        throw new Error('Invalid Codex credential bundle.')
      }
      return bundle
    } catch {
      await this.clearUnsafe()
      return null
    }
  }

  private async saveUnsafe(input: DesktopCodexApiKeyInput) {
    this.assertAvailable()
    const normalized = normalizeCredential(input)
    await mkdir(path.dirname(this.filePath), { recursive: true, mode: 0o700 })
    const temporaryPath = `${this.filePath}.${randomBytes(8).toString('hex')}.tmp`
    const encrypted = this.safeStorage.encryptString(
      JSON.stringify({
        version: 2,
        provider: normalized.provider,
        apiKey: normalized.apiKey,
        model: normalized.model,
        fingerprint: fingerprintKey(normalized.apiKey),
        importedAt: new Date().toISOString(),
      } satisfies StoredCodexCredentialBundle)
    )
    try {
      await writeFile(temporaryPath, encrypted, { flag: 'wx', mode: 0o600 })
      await chmod(temporaryPath, 0o600)
      await rename(temporaryPath, this.filePath)
      await chmod(this.filePath, 0o600)
    } finally {
      await unlink(temporaryPath).catch(() => undefined)
    }
  }

  private async clearUnsafe() {
    await unlink(this.filePath).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error
    })
  }

  load() {
    return this.serialize(() => this.loadUnsafe())
  }

  save(input: DesktopCodexApiKeyInput) {
    return this.serialize(() => this.saveUnsafe(input))
  }

  clear() {
    return this.serialize(() => this.clearUnsafe())
  }
}

export class DesktopCodexCredentialManager {
  constructor(private readonly args: { store: DesktopCodexCredentialStore }) {}

  async status(): Promise<DesktopCodexCredentialStatus> {
    try {
      const bundle = await this.args.store.load()
      return {
        apiKey: bundle
          ? { provider: bundle.provider, model: bundle.model }
          : null,
      }
    } catch (error) {
      if (error instanceof DesktopCodexCredentialStoreUnavailableError) {
        return { apiKey: null }
      }
      throw error
    }
  }

  saveApiKey(input: DesktopCodexApiKeyInput) {
    return this.args.store.save(input)
  }

  clear() {
    return this.args.store.clear()
  }

  /** The stored key for the API key profile lane; the host env is not touched. */
  async loadApiKey(): Promise<string | null> {
    return (await this.args.store.load())?.apiKey ?? null
  }
}
