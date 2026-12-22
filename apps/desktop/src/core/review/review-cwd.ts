import { readdir, realpath } from 'node:fs/promises'
import path from 'node:path'
import { gitExec, type GitExec } from './review-target'

export type ReviewCwd = {
  /** The directory git runs in for the review. */
  cwd: string
  /** How it was chosen, for the receipt. */
  source: 'flag' | 'caller' | 'project' | 'nested'
}

// How deep under the project root to look for a nested repository, and what to skip.
const NESTED_REPO_MAX_DEPTH = 3
const SKIPPED_DIRS = new Set(['node_modules'])

/**
 * Picks the git repository `noop-orch review` runs in. `explicitCwd` (`--cwd`,
 * relative to the caller's cwd) must be inside the project root. Without it:
 * the caller's own cwd when it is inside the project and in a git repo, else
 * the project root, else the single git repo nested under the project root.
 */
export async function resolveReviewCwd(input: {
  projectRoot: string
  explicitCwd?: string | null
  callerCwd?: string | null
  git?: GitExec
}): Promise<ReviewCwd> {
  const git = input.git ?? gitExec
  const root = await realpath(input.projectRoot)
  const inRepo = async (dir: string) => {
    try {
      return (await git(['rev-parse', '--is-inside-work-tree'], dir)).trim() === 'true'
    } catch {
      return false
    }
  }
  const callerCwd = input.callerCwd ? await realpath(input.callerCwd).catch(() => null) : null

  if (input.explicitCwd) {
    const requested = path.resolve(callerCwd ?? root, input.explicitCwd)
    const resolved = await realpath(requested).catch(() => {
      throw new Error(`--cwd ${input.explicitCwd} does not exist (resolved to ${requested}).`)
    })
    if (!isInside(root, resolved)) {
      throw new Error(`--cwd ${resolved} is outside the project root ${root}; review only runs inside your project.`)
    }
    if (!(await inRepo(resolved))) throw new Error(`--cwd ${resolved} is not inside a git repository.`)
    return { cwd: resolved, source: 'flag' }
  }

  if (callerCwd && isInside(root, callerCwd) && (await inRepo(callerCwd))) {
    return { cwd: callerCwd, source: 'caller' }
  }
  if (await inRepo(root)) return { cwd: root, source: 'project' }

  const nested = await findNestedRepos(root, NESTED_REPO_MAX_DEPTH)
  if (nested.length === 1) return { cwd: nested[0]!, source: 'nested' }
  if (nested.length === 0) {
    throw new Error('No git repository found in this project.')
  }
  throw new Error(
    `This project holds several git repositories: ${nested
      .map((dir) => path.relative(root, dir))
      .join(', ')}. Open the one you want to review as its own project.`
  )
}

function isInside(root: string, dir: string) {
  const relative = path.relative(root, dir)
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative))
}

/** Directories under `root` that hold a `.git` entry; a repo's own subdirectories are not searched. */
async function findNestedRepos(root: string, maxDepth: number): Promise<string[]> {
  const found: string[] = []
  const walk = async (dir: string, depth: number) => {
    if (depth > maxDepth) return
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => [])
    if (depth > 0 && entries.some((entry) => entry.name === '.git')) {
      found.push(dir)
      return
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith('.') || SKIPPED_DIRS.has(entry.name)) continue
      await walk(path.join(dir, entry.name), depth + 1)
    }
  }
  await walk(root, 0)
  return found.sort()
}
