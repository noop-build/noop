import { randomBytes } from 'node:crypto'
import { chmod, mkdir, rename, unlink, writeFile } from 'node:fs/promises'
import path from 'node:path'

/**
 * Shared, agent-agnostic account-manager plumbing: atomic private-file
 * writes and the Electron `safeStorage` shape, extracted out of
 * codex-account-manager.ts so a second per-agent account manager
 * (claude-account-manager.ts) doesn't have to redefine them. Business logic
 * that's genuinely per-agent (account-kind unions, default-account
 * priority, login state machines) stays in each manager — only the
 * mechanical file-I/O primitives live here. See docs/verification/
 * claude-driver-integration.md for why this stayed intentionally small.
 */
export type SafeStorage = {
  isEncryptionAvailable(): boolean
  encryptString(value: string): Buffer
  decryptString(value: Buffer): string
  getSelectedStorageBackend?(): string
}

export async function writePrivate(
  filePath: string,
  content: string | Buffer
): Promise<void> {
  await mkdir(path.dirname(filePath), { recursive: true, mode: 0o700 })
  const temporary = `${filePath}.${randomBytes(8).toString('hex')}.tmp`
  try {
    await writeFile(temporary, content, { flag: 'wx', mode: 0o600 })
    await chmod(temporary, 0o600)
    await rename(temporary, filePath)
    await chmod(filePath, 0o600)
  } finally {
    await unlink(temporary).catch(ignoreMissing)
  }
}

export async function atomicWrite(filePath: string, content: string): Promise<void> {
  await writePrivate(filePath, content)
}

export function ignoreMissing(error: NodeJS.ErrnoException): void {
  if (error.code !== 'ENOENT') throw error
}

export function isFileMissing(error: unknown): boolean {
  return error instanceof Error && 'code' in error && (error as NodeJS.ErrnoException).code === 'ENOENT'
}
