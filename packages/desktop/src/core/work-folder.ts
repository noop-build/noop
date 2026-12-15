import { randomBytes } from 'node:crypto'
import path from 'node:path'
import { gitExec } from './review/review-target'

/** Where a member recruited with `noop-orch recruit --repo` works. `repoRoot` and `branch` only for a worktree. */
export type WorkFolder = { folder: string; repoRoot?: string; branch?: string }

/**
 * The work folder for `--repo <dir>`: with worktrees on and `dir` in a git
 * repository, a new worktree of that repository on the branch `noop/<name>`
 * cut from its HEAD, under `<worktreesRoot>/<repo basename>/<name>` (`dir`'s
 * subdirectory inside it when `dir` is one); otherwise `dir` itself.
 * A failing `git worktree add` rejects with git's stderr.
 */
export async function resolveWorkFolder(input: {
  dir: string
  botId: string
  worktrees: boolean
  worktreesRoot: string
}): Promise<WorkFolder> {
  if (!input.worktrees) return { folder: input.dir }
  const repoRoot = await gitExec(['rev-parse', '--show-toplevel'], input.dir).then(
    (out) => out.trim(),
    () => null
  )
  if (!repoRoot) return { folder: input.dir }
  // `dir` relative to the repository root, e.g. `packages/app/`; empty at the root.
  const prefix = (await gitExec(['rev-parse', '--show-prefix'], input.dir)).trim().replace(/\/$/, '')
  const name = `${input.botId}-${randomBytes(3).toString('hex')}`
  const branch = `noop/${name}`
  const worktree = path.join(input.worktreesRoot, path.basename(repoRoot), name)
  await gitExec(['worktree', 'add', '-b', branch, worktree, 'HEAD'], repoRoot)
  return { folder: prefix ? path.join(worktree, prefix) : worktree, repoRoot, branch }
}
