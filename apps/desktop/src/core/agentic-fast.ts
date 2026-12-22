import { chmod, lstat, mkdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import { writeFileAtomic } from './bots/fs-utils'
import type { NoopHome } from './noop-home'

// The CLI spawns processes and the hook is a shell script. Both need real files outside ASAR.
const root = path.resolve(__dirname, '../../node_modules/agentic-fast')
  .replace(/([/\\])app\.asar([/\\])/, '$1app.asar.unpacked$2')

export function shellQuote(value: string) {
  return "'" + value.replaceAll("'", "'\\''") + "'"
}

export async function copyFastSkill(skillsRoot: string) {
  const dir = path.join(skillsRoot, 'agentic-fast')
  const marker = path.join(dir, '.noop-builtin')
  // Never replace a personal skill or write through a unified skill symlink.
  const existing = await lstat(dir).catch(() => null)
  if (existing && (!existing.isDirectory() || !(await lstat(marker).catch(() => null)))) return
  if (!existing) {
    await mkdir(dir, { recursive: true })
    await writeFileAtomic(marker, '')
  }
  for (const file of ['SKILL.md', 'REFERENCE.md']) {
    await writeFileAtomic(path.join(dir, file), await readFile(path.join(root, 'skills/agentic-fast', file), 'utf8'))
  }
}

export async function installFast(home: NoopHome) {
  await copyFastSkill(home.skills.root)
  const bin = path.join(home.runtime.localDesktop.root, 'hooks', 'bin')
  const cli = path.join(root, 'bin', 'agentic-fast.js')
  const script = process.platform === 'win32'
    ? `@set ELECTRON_RUN_AS_NODE=1\r\n@"${process.execPath}" "${cli}" %*\r\n`
    : `#!/bin/sh\nexec env ELECTRON_RUN_AS_NODE=1 ${shellQuote(process.execPath)} ${shellQuote(cli)} "$@"\n`
  const target = path.join(bin, process.platform === 'win32' ? 'agentic-fast.cmd' : 'agentic-fast')
  await writeFileAtomic(target, script)
  await chmod(target, 0o700)
  for (const file of ['agentic-fast-hook', 'agentic-preview']) {
    await writeFileAtomic(path.join(bin, file), await readFile(path.join(root, 'bin', file), 'utf8'))
    await chmod(path.join(bin, file), 0o700)
  }
  const paths = (process.env.PATH ?? '').split(path.delimiter).filter(dir => dir !== bin)
  process.env.PATH = [bin, ...paths].join(path.delimiter)
}
