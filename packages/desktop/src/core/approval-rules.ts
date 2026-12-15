import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { DesktopApprovalRule } from '../shared/desktop-api'

/**
 * Noop's own "always allow commands starting with <prefix>" rules. The local
 * runtime's App Server adds and applies them (see
 * `@noop-build/agent-runtime-contracts` command-approval-rules); Desktop only
 * lists and removes them for Settings. Harness settings are never touched.
 */
export function approvalRulesFilePath(noopHomeRoot: string) {
  return path.join(noopHomeRoot, 'approval-rules.json')
}

export async function listApprovalRules(file: string): Promise<DesktopApprovalRule[]> {
  const stored = await readRulesFile(file)
  return stored.flatMap((entry) => {
    if (!isRecord(entry) || typeof entry.id !== 'string') return []
    if (!Array.isArray(entry.prefix) || !entry.prefix.every((t) => typeof t === 'string')) return []
    const scope = isRecord(entry.scope) ? entry.scope : null
    const root =
      scope?.kind === 'project' && typeof scope.root === 'string' ? scope.root : null
    if (scope?.kind !== 'global' && !root) return []
    return [
      {
        id: entry.id,
        prefix: (entry.prefix as string[]).join(' '),
        projectRoot: root,
        createdAt: typeof entry.createdAt === 'string' ? entry.createdAt : null,
      },
    ]
  })
}

export async function removeApprovalRule(file: string, ruleId: string) {
  const stored = await readRulesFile(file)
  const rules = stored.filter((entry) => !isRecord(entry) || entry.id !== ruleId)
  if (rules.length !== stored.length) {
    await mkdir(path.dirname(file), { recursive: true, mode: 0o700 })
    const temporary = `${file}.${process.pid}.tmp`
    await writeFile(temporary, `${JSON.stringify({ version: 1, rules }, null, 2)}\n`, {
      mode: 0o600,
    })
    await rename(temporary, file)
  }
  return listApprovalRules(file)
}

async function readRulesFile(file: string): Promise<unknown[]> {
  let text: string
  try {
    text = await readFile(file, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
  const parsed = JSON.parse(text) as unknown
  return isRecord(parsed) && Array.isArray(parsed.rules) ? parsed.rules : []
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
