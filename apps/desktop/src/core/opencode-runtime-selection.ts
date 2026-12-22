import { createHash } from 'node:crypto'
import { constants as fsConstants } from 'node:fs'
import { access, readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import type { DiscoveredDeepAgent } from './deep-agent-discovery'

/**
 * Noop Desktop does not ship its own OpenCode. The driver runs the OpenCode
 * CLI the user installed, or one named through NOOP_DESKTOP_OPENCODE_BINARY.
 */
export type DesktopOpenCodeRuntime = {
  binary: string
  home: string
  sha256: string
  source: 'explicit' | 'user'
  version: string | null
}

export async function selectDesktopOpenCodeRuntime(options: {
  agents: readonly DiscoveredDeepAgent[]
  env: NodeJS.ProcessEnv
  homePath: string
  noopUserDataPath?: string
}): Promise<DesktopOpenCodeRuntime> {
  const home =
    options.env.NOOP_DESKTOP_OPENCODE_HOME?.trim() ||
    path.join(options.noopUserDataPath ?? options.homePath, 'opencode-agent')
  const explicitBinary = options.env.NOOP_DESKTOP_OPENCODE_BINARY?.trim()
  if (explicitBinary) {
    if (!(await isExecutable(explicitBinary))) {
      throw new Error(
        `Configured OpenCode executable is unavailable: ${explicitBinary}`
      )
    }
    const runtime = await runtimeSelection({
      binary: explicitBinary,
      home,
      source: 'explicit',
      version: null,
    })
    return {
      ...runtime,
      sha256:
        options.env.NOOP_DESKTOP_OPENCODE_BINARY_SHA256?.trim() ||
        runtime.sha256,
    }
  }

  const discovered = options.agents.find((agent) => agent.id === 'opencode')
  if (discovered && (await isExecutable(discovered.executablePath))) {
    return runtimeSelection({
      binary: discovered.executablePath,
      home,
      source: 'user',
      version: null,
    })
  }

  throw new Error(
    'No local OpenCode install was detected. Install the `opencode` CLI and try again.'
  )
}

async function runtimeSelection(input: {
  binary: string
  home: string
  source: DesktopOpenCodeRuntime['source']
  version: string | null
}): Promise<DesktopOpenCodeRuntime> {
  return {
    ...input,
    sha256: createHash('sha256')
      .update(await readFile(input.binary))
      .digest('hex'),
  }
}

async function isExecutable(filePath: string) {
  try {
    if (!(await stat(filePath)).isFile()) return false
    if (process.platform !== 'win32') await access(filePath, fsConstants.X_OK)
    return true
  } catch {
    return false
  }
}
