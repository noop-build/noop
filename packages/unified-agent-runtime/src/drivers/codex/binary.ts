import { constants as fsConstants, createReadStream } from 'node:fs'
import { access } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { CodexDriverError } from './errors.js'

export type VerifiedCodexBinary = {
  path: string
  sha256: string
}

export async function verifyCodexBinary(
  binaryPath: string,
  expectedSha256: string
): Promise<VerifiedCodexBinary> {
  try {
    await access(binaryPath, fsConstants.X_OK)
  } catch {
    throw new CodexDriverError(
      'binary_not_executable',
      `Codex binary is unavailable or not executable: ${binaryPath}.`
    )
  }

  const digest = await sha256File(binaryPath)
  if (digest !== expectedSha256) {
    throw new CodexDriverError(
      'binary_digest_mismatch',
      `Expected ${expectedSha256}, received ${digest}.`
    )
  }
  return { path: binaryPath, sha256: digest }
}

async function sha256File(filePath: string): Promise<string> {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(filePath)) hash.update(chunk)
  return hash.digest('hex')
}
