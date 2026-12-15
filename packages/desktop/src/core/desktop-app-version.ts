import { readFileSync } from 'node:fs'
import path from 'node:path'

export function resolveDesktopAppVersion(input: {
  isPackaged: boolean
  packagedVersion: string
  packageDirectory: string
}) {
  if (input.isPackaged) return input.packagedVersion

  const pkg = JSON.parse(
    readFileSync(path.join(input.packageDirectory, 'package.json'), 'utf8')
  ) as { version?: unknown }
  if (typeof pkg.version !== 'string' || !pkg.version.trim()) {
    throw new Error('Desktop package.json is missing a version.')
  }
  return pkg.version.trim()
}
