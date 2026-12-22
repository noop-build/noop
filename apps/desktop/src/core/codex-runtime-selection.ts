import { createHash } from 'node:crypto'
import { constants as fsConstants } from 'node:fs'
import { access, readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import type { DiscoveredDeepAgent } from './deep-agent-discovery'

/**
 * Noop Desktop does not ship its own Codex. The driver runs the Codex CLI the
 * user installed, or one named explicitly through NOOP_DESKTOP_CODEX_BINARY.
 */
export type DesktopCodexRuntime = {
  binary: string
  home: string
  sha256: string
  source: 'explicit' | 'user'
  version: string | null
}

export type SelectDesktopCodexRuntimeOptions = {
  agents: readonly DiscoveredDeepAgent[]
  env: NodeJS.ProcessEnv
  homePath: string
  noopUserDataPath?: string
}

export async function selectDesktopCodexRuntime(
  options: SelectDesktopCodexRuntimeOptions
): Promise<DesktopCodexRuntime> {
  const home =
    options.env.NOOP_DESKTOP_CODEX_HOME?.trim() ||
    path.join(options.noopUserDataPath ?? options.homePath, 'codex-agent')
  const explicitBinary = options.env.NOOP_DESKTOP_CODEX_BINARY?.trim()
  if (explicitBinary) {
    if (!(await isExecutable(explicitBinary))) {
      throw new Error(
        `Configured Codex executable is unavailable: ${explicitBinary}`
      )
    }
    const selected = await runtimeSelection({
      binary: explicitBinary,
      home,
      source: 'explicit',
      version: null,
    })
    return {
      ...selected,
      sha256:
        options.env.NOOP_DESKTOP_CODEX_BINARY_SHA256?.trim() || selected.sha256,
    }
  }

  const discovered = options.agents.find((agent) => agent.id === 'codex')
  if (discovered && (await isExecutable(discovered.executablePath))) {
    return runtimeSelection({
      binary: discovered.executablePath,
      home,
      source: 'user',
      version: null,
    })
  }

  throw new Error(
    'No local Codex install was detected. Install the `codex` CLI and try again.'
  )
}

export function requiresDesktopCodexCredential(
  hasApiKey: boolean,
  hasConnectedDeviceLogin: boolean
): boolean {
  return !hasApiKey && !hasConnectedDeviceLogin
}

async function runtimeSelection(input: {
  binary: string
  home: string
  source: DesktopCodexRuntime['source']
  version: string | null
}): Promise<DesktopCodexRuntime> {
  return {
    ...input,
    sha256: createHash('sha256')
      .update(await readFile(input.binary))
      .digest('hex'),
  }
}

async function isExecutable(filePath: string): Promise<boolean> {
  try {
    if (!(await stat(filePath)).isFile()) return false
    if (process.platform !== 'win32') await access(filePath, fsConstants.X_OK)
    return true
  } catch {
    return false
  }
}
