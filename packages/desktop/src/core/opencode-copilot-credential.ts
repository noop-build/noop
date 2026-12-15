import { readFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

export type DesktopOpenCodeCopilotCredential =
  | { state: 'missing' }
  | { state: 'invalid' }
  | { state: 'connected'; token: string }

export async function readDesktopOpenCodeCopilotCredential(
  home: string
): Promise<DesktopOpenCodeCopilotCredential> {
  const candidates = [
    desktopOpenCodeAuthPath(home),
    path.join(os.homedir(), '.local', 'share', 'opencode', 'auth.json'),
  ]
  let sawInvalid = false
  for (const candidate of candidates) {
    let parsed: unknown
    try {
      parsed = JSON.parse(await readFile(candidate, 'utf8'))
    } catch (error) {
      if (!isFileMissing(error)) sawInvalid = true
      continue
    }
    if (!isRecord(parsed)) {
      sawInvalid = true
      continue
    }
    const credential = parsed['github-copilot']
    // The isolated file also holds the user's other OpenCode provider logins.
    if (credential === undefined) continue
    if (
      isRecord(credential) &&
      credential.type === 'oauth' &&
      typeof credential.refresh === 'string' &&
      credential.refresh.trim()
    ) {
      return { state: 'connected', token: credential.refresh.trim() }
    }
    sawInvalid = true
  }
  return sawInvalid ? { state: 'invalid' } : { state: 'missing' }
}

export async function clearDesktopOpenCodeCopilotCredential(home: string) {
  await rm(desktopOpenCodeAuthPath(home), { force: true })
}

export function desktopOpenCodeAuthPath(home: string) {
  return path.join(home, 'data', 'opencode', 'auth.json')
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isFileMissing(error: unknown) {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT'
}
