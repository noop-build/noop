import { execFile } from 'node:child_process'

// Structurally compatible with DriverReviewTarget in
// @noop-build/agent-runtime-contracts (runtime-contracts.ts).
export type ReviewTarget =
  | { type: 'uncommittedChanges' }
  | { type: 'baseBranch'; branch: string }
  | { type: 'commit'; sha: string; title?: string | null }
  | { type: 'custom'; instructions: string }

export type GitExec = (args: string[], cwd: string) => Promise<string>

export type ReviewInput = { description: string; diff: string; truncated: boolean }

export const REVIEW_DIFF_MAX_CHARS = 120_000

export const gitExec: GitExec = (args, cwd) =>
  new Promise((resolve, reject) => {
    execFile('git', args, { cwd, maxBuffer: 64 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error) {
        reject(new Error(`git ${args.join(' ')} failed: ${String(stderr).trim() || error.message}`))
        return
      }
      resolve(String(stdout))
    })
  })

export function describeReviewTarget(target: ReviewTarget): string {
  switch (target.type) {
    case 'uncommittedChanges':
      return 'Uncommitted changes in the working tree (staged, unstaged, and untracked files).'
    case 'baseBranch':
      return `Changes on the current branch relative to the merge base with ${target.branch}.`
    case 'commit':
      return target.title ? `Commit ${target.sha}: ${target.title}` : `Commit ${target.sha}`
    case 'custom':
      return 'Uncommitted changes in the working tree, reviewed with custom instructions.'
  }
}

// Local copy of the head+tail cut from agent-runtime-contracts' truncateMiddle:
// that package ships ESM-only TypeScript source, which the CommonJS main
// process build cannot value-import.
function truncateMiddle(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text
  const marker = (omitted: number) => `\n…[${omitted} chars truncated]…\n`
  const budget = Math.max(0, maxChars - marker(text.length).length)
  const head = Math.floor(budget / 2)
  const tail = budget - head
  return `${text.slice(0, head)}${marker(text.length - head - tail)}${text.slice(text.length - tail)}`
}

async function uncommittedDiff(cwd: string, exec: GitExec): Promise<string> {
  const diff = await exec(['diff', 'HEAD'], cwd)
  const untracked = (await exec(['ls-files', '--others', '--exclude-standard'], cwd)).trim()
  if (!untracked) return diff
  const list = untracked
    .split('\n')
    .map((file) => `  ${file}`)
    .join('\n')
  return `${diff}\n# Untracked files (contents not included; read them from disk):\n${list}\n`
}

export async function buildReviewInput(target: ReviewTarget, cwd: string, exec: GitExec): Promise<ReviewInput> {
  let diff: string
  switch (target.type) {
    case 'uncommittedChanges':
    case 'custom':
      diff = await uncommittedDiff(cwd, exec)
      break
    case 'baseBranch': {
      const mergeBase = (await exec(['merge-base', 'HEAD', target.branch], cwd)).trim()
      diff = await exec(['diff', mergeBase], cwd)
      break
    }
    case 'commit':
      diff = await exec(['show', target.sha], cwd)
      break
  }
  const bounded = truncateMiddle(diff, REVIEW_DIFF_MAX_CHARS)
  return { description: describeReviewTarget(target), diff: bounded, truncated: bounded !== diff }
}
