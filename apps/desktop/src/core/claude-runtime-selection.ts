import { createHash } from 'node:crypto'
import { constants as fsConstants } from 'node:fs'
import { access, readFile, stat } from 'node:fs/promises'
import type { DiscoveredDeepAgent } from './deep-agent-discovery'

/**
 * The driver is only available when a local `claude` install is detected or
 * explicitly configured.
 */
export type DesktopClaudeRuntime = {
  binary: string
  sha256: string
  source: 'explicit' | 'user'
}

export async function selectDesktopClaudeRuntime(options: {
  agents: readonly DiscoveredDeepAgent[]
  env: NodeJS.ProcessEnv
}): Promise<DesktopClaudeRuntime | null> {
  const explicitBinary = options.env.NOOP_DESKTOP_CLAUDE_BINARY?.trim()
  if (explicitBinary) {
    if (!(await isExecutable(explicitBinary))) {
      throw new Error(`Configured Claude executable is unavailable: ${explicitBinary}`)
    }
    return {
      binary: explicitBinary,
      sha256:
        options.env.NOOP_DESKTOP_CLAUDE_BINARY_SHA256?.trim() ||
        (await sha256File(explicitBinary)),
      source: 'explicit',
    }
  }

  const discovered = options.agents.find((agent) => agent.id === 'claude')
  if (discovered && (await isExecutable(discovered.executablePath))) {
    return {
      binary: discovered.executablePath,
      sha256: await sha256File(discovered.executablePath),
      source: 'user',
    }
  }

  return null
}

async function sha256File(filePath: string): Promise<string> {
  return createHash('sha256').update(await readFile(filePath)).digest('hex')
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
