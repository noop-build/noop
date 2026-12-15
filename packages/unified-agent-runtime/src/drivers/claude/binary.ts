import { constants as fsConstants, createReadStream } from 'node:fs'
import { access } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { ClaudeDriverError } from './errors.js'

export type VerifiedClaudeBinary = {
  path: string
  sha256: string
}

export async function verifyClaudeBinary(
  binaryPath: string,
  expectedSha256: string
): Promise<VerifiedClaudeBinary> {
  try {
    await access(binaryPath, fsConstants.X_OK)
  } catch {
    throw new ClaudeDriverError(
      'binary_not_executable',
      `Claude Code binary is unavailable or not executable: ${binaryPath}.`
    )
  }

  const digest = await sha256File(binaryPath)
  if (digest !== expectedSha256) {
    throw new ClaudeDriverError(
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
