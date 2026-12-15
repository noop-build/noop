import { createHash } from 'node:crypto'
import { constants as fsConstants } from 'node:fs'
import { access, readFile, realpath, stat } from 'node:fs/promises'
import { OpenCodeDriverError } from './errors.js'

export async function verifyOpenCodeBinary(
  binaryPath: string,
  expectedSha256: string
) {
  let resolved: string
  try {
    resolved = await realpath(binaryPath)
    if (!(await stat(resolved)).isFile()) throw new Error('not a file')
    if (process.platform !== 'win32') {
      await access(resolved, fsConstants.X_OK)
    }
  } catch {
    throw new OpenCodeDriverError(
      'binary_not_executable',
      `OpenCode binary is not executable: ${binaryPath}.`
    )
  }
  const sha256 = createHash('sha256')
    .update(await readFile(resolved))
    .digest('hex')
  if (sha256 !== expectedSha256.trim().toLowerCase()) {
    throw new OpenCodeDriverError(
      'binary_digest_mismatch',
      'OpenCode binary digest does not match the selected artifact.'
    )
  }
  return { path: resolved, sha256 }
}
