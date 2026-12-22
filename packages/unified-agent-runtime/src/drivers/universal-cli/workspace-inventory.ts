import { readdir, stat } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

const MAX_CHARS = 16_000

/**
 * A compact list of the workspace's files (relative path and size, never
 * contents), so an agent can skip its opening `ls`/`find` calls. Returns ''
 * when there is nothing to list, the list would exceed MAX_CHARS, or the
 * workspace cannot be read.
 */
export async function workspaceInventory(root: string): Promise<string> {
  // Noop's CLI project uses the home folder as its workspace. Reading
  // Desktop/Documents there pops macOS privacy dialogs, so never walk it.
  if (path.resolve(root) === path.resolve(os.homedir())) return ''
  const lines: string[] = []
  let chars = 0
  const walk = async (dir: string, prefix: string): Promise<boolean> => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const name = entry.name
      if (name.startsWith('.') || /[\r\n]/.test(name)) continue
      const full = path.join(dir, name)
      const rel = `${prefix}/${name}`
      if (entry.isDirectory()) {
        if (name === 'node_modules') continue
        if (!(await walk(full, rel))) return false
      } else if (entry.isFile()) {
        const line = `${rel} (${(await stat(full)).size} B)`
        chars += line.length + 1
        if (chars > MAX_CHARS) return false
        lines.push(line)
      }
    }
    return true
  }
  try {
    if (!(await walk(root, '.'))) return ''
  } catch {
    return ''
  }
  if (lines.length === 0) return ''
  lines.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
  const text = [`Files in the workspace (${lines.length}; hidden files, symlinks and node_modules not listed):`, ...lines].join('\n')
  return text.length > MAX_CHARS ? '' : text
}
