import { spawn } from 'node:child_process'
import { open } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'

export const FULL_DISK_ACCESS_SETTINGS_URL =
  'x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles'

export async function hasFullDiskAccess(
  tccDbPath = join(homedir(), 'Library/Application Support/com.apple.TCC/TCC.db')
): Promise<boolean> {
  if (process.platform !== 'darwin') return true
  // TCC.db is readable only with Full Disk Access, and reading it never shows a prompt.
  try {
    const handle = await open(tccDbPath, 'r')
    await handle.close()
    return true
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    return code !== 'EPERM' && code !== 'EACCES'
  }
}

// tccd logs one of these lines each time the user answers a file access prompt.
const FILE_ACCESS_PROMPT_PREDICATE =
  'process == "tccd" AND eventMessage CONTAINS "CFUserNotification response" AND eventMessage CONTAINS "kTCCServiceSystemPolicy"'

export function isFileAccessPromptLine(line: string, bundleId: string): boolean {
  return line.includes(`subject ${bundleId}`)
}

export function watchFileAccessPrompts(bundleId: string, onPrompt: () => void): () => void {
  const child = spawn(
    '/usr/bin/log',
    ['stream', '--info', '--style', 'ndjson', '--predicate', FILE_ACCESS_PROMPT_PREDICATE],
    { stdio: ['ignore', 'pipe', 'ignore'] }
  )
  child.on('error', () => {})
  createInterface({ input: child.stdout }).on('line', (line) => {
    if (isFileAccessPromptLine(line, bundleId)) onPrompt()
  })
  return () => {
    child.kill()
  }
}
