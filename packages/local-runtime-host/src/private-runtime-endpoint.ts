import { createHash } from 'node:crypto'
import { chmod, mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

export type PrivateRuntimeEndpoint =
  | {
      endpoint: string
      privateDirectory: string
      transport: 'unix-domain-socket'
    }
  | {
      endpoint: string
      privateDirectory: null
      transport: 'named-pipe'
    }

export async function createPrivateRuntimeEndpoint(input: {
  platform: NodeJS.Platform
  runtimeId: string
  stateDirectory: string
}): Promise<PrivateRuntimeEndpoint> {
  void input.stateDirectory
  if (input.platform === 'win32') {
    const suffix = createHash('sha256')
      .update(input.runtimeId)
      .digest('hex')
      .slice(0, 24)
    return {
      endpoint: `\\\\.\\pipe\\noop-runtime-${suffix}`,
      privateDirectory: null,
      transport: 'named-pipe',
    }
  }
  const privateDirectory = await mkdtemp(
    path.join(os.tmpdir(), 'noop-r-')
  )
  await chmod(privateDirectory, 0o700)
  return {
    endpoint: path.join(privateDirectory, 'r.sock'),
    privateDirectory,
    transport: 'unix-domain-socket',
  }
}

export async function removePrivateRuntimeEndpoint(
  endpoint: PrivateRuntimeEndpoint
): Promise<void> {
  if (endpoint.privateDirectory === null) return
  await rm(endpoint.privateDirectory, { recursive: true, force: true })
}
