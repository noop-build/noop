import { execFile } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import path from 'node:path'

export type DesktopGitFileChange = {
  path: string
  status: 'modified' | 'added' | 'deleted' | 'renamed' | 'untracked'
  additions: number
  deletions: number
  diff: string
}

export type DesktopGitStatusSnapshot = {
  workspaceRoot: string
  isGitRepo: boolean
  branch: string | null
  ahead: number
  behind: number
  dirtyCount: number
  changes: DesktopGitFileChange[]
}

export async function inspectGitStatus(workspaceRoot: string): Promise<DesktopGitStatusSnapshot> {
  const check = await runGit(workspaceRoot, ['rev-parse', '--is-inside-work-tree'])
  if (check.code !== 0 || check.stdout.trim() !== 'true') {
    return {
      workspaceRoot,
      isGitRepo: false,
      branch: null,
      ahead: 0,
      behind: 0,
      dirtyCount: 0,
      changes: [],
    }
  }

  const [branchOut, porcelainOut, numstatOut, diffOut] = await Promise.all([
    runGit(workspaceRoot, ['status', '--porcelain=v1', '-b']),
    runGit(workspaceRoot, ['status', '--porcelain=v1']),
    runGit(workspaceRoot, ['diff', '--numstat', 'HEAD']),
    runGit(workspaceRoot, ['diff', 'HEAD', '--unified=3']),
  ])

  const headerLine = branchOut.stdout.split('\n')[0] ?? ''
  const branchMatch = /^##\s+([^\s.]+)/.exec(headerLine)
  const aheadMatch = /ahead\s+(\d+)/.exec(headerLine)
  const behindMatch = /behind\s+(\d+)/.exec(headerLine)
  const branch = branchMatch?.[1] ?? 'HEAD'
  const ahead = aheadMatch ? Number(aheadMatch[1]) : 0
  const behind = behindMatch ? Number(behindMatch[1]) : 0

  const statsByPath = new Map<string, { additions: number; deletions: number }>()
  for (const line of numstatOut.stdout.split('\n')) {
    const parts = line.trim().split('\t')
    if (parts.length >= 3) {
      const additions = Number.parseInt(parts[0] ?? '0', 10) || 0
      const deletions = Number.parseInt(parts[1] ?? '0', 10) || 0
      const filePath = parts.slice(2).join('\t')
      statsByPath.set(filePath, { additions, deletions })
    }
  }

  const diffsByPath = splitUnifiedDiffByFile(diffOut.stdout)
  const changes: DesktopGitFileChange[] = []
  for (const line of porcelainOut.stdout.split('\n')) {
    if (line.length < 4) continue
    const xy = line.slice(0, 2)
    const rawPath = line.slice(3).trim()
    const filePath = rawPath.includes(' -> ')
      ? (rawPath.split(' -> ').at(-1) ?? rawPath)
      : rawPath
    const status: DesktopGitFileChange['status'] =
      xy === '??'
        ? 'untracked'
        : xy.includes('A')
          ? 'added'
          : xy.includes('D')
            ? 'deleted'
            : xy.includes('R')
              ? 'renamed'
              : 'modified'
    const statEntry = statsByPath.get(filePath) ?? { additions: 0, deletions: 0 }
    let fileDiff = diffsByPath.get(filePath) ?? ''
    if (!fileDiff && status === 'untracked') {
      try {
        const content = await readFile(path.join(workspaceRoot, filePath), 'utf8')
        const previewLines = content.split('\n').slice(0, 120)
        statEntry.additions = content.split('\n').length
        fileDiff = [
          `--- /dev/null`,
          `+++ b/${filePath}`,
          `@@ -0,0 +1,${previewLines.length} @@`,
          ...previewLines.map((l) => `+${l}`),
        ].join('\n')
      } catch {
        fileDiff = `New untracked file: ${filePath}`
      }
    }
    changes.push({
      path: filePath,
      status,
      additions: statEntry.additions,
      deletions: statEntry.deletions,
      diff: fileDiff.slice(0, 24_000),
    })
  }

  return {
    workspaceRoot,
    isGitRepo: true,
    branch,
    ahead,
    behind,
    dirtyCount: changes.length,
    changes: changes.slice(0, 150),
  }
}

function splitUnifiedDiffByFile(rawDiff: string): Map<string, string> {
  const map = new Map<string, string>()
  const chunks = rawDiff.split(/^diff --git /m)
  for (const chunk of chunks) {
    if (!chunk.trim()) continue
    const firstLine = chunk.split('\n')[0] ?? ''
    const match = /a\/(.+?)\s+b\/(.+)$/.exec(firstLine)
    const filePath = match?.[2]?.trim()
    if (filePath) {
      map.set(filePath, `diff --git ${chunk}`)
    }
  }
  return map
}

function runGit(
  cwd: string,
  args: readonly string[]
): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile(
      'git',
      [...args],
      { cwd, maxBuffer: 8 * 1024 * 1024, timeout: 15_000 },
      (error, stdout, stderr) => {
        const code =
          error && typeof (error as { code?: unknown }).code === 'number'
            ? ((error as { code: number }).code)
            : error
              ? 1
              : 0
        resolve({
          code,
          stdout: String(stdout ?? ''),
          stderr: String(stderr ?? ''),
        })
      }
    )
  })
}
