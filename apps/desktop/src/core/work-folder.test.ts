import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { promisify } from 'node:util'
import { resolveWorkFolder } from './work-folder'

const run = promisify(execFile)
const git = async (cwd: string, ...args: string[]) => (await run('git', args, { cwd })).stdout.trim()

test('a --repo work folder: a new worktree with worktrees on, else the folder itself', async () => {
  const dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'noop-work-folder-')))
  try {
    const repo = path.join(dir, 'app')
    await mkdir(path.join(repo, 'pkg'), { recursive: true })
    await writeFile(path.join(repo, 'pkg', 'a.txt'), 'a\n')
    await git(repo, 'init', '-q')
    await git(repo, 'add', '.')
    await git(repo, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-qm', 'init')
    const worktreesRoot = path.join(dir, 'worktrees')

    // On, from a subdirectory: the same subdirectory inside a new worktree on noop/<botId>-<hex>.
    const made = await resolveWorkFolder({ dir: path.join(repo, 'pkg'), botId: 'noop', worktrees: true, worktreesRoot })
    assert.equal(made.repoRoot, repo)
    assert.match(made.branch!, /^noop\/noop-[0-9a-f]{6}$/)
    const worktree = path.join(worktreesRoot, 'app', made.branch!.slice('noop/'.length))
    assert.equal(made.folder, path.join(worktree, 'pkg'))
    assert.equal(await git(worktree, 'branch', '--show-current'), made.branch)
    assert.equal(await git(worktree, 'rev-parse', 'HEAD'), await git(repo, 'rev-parse', 'HEAD'))

    // Off: the folder itself.
    assert.deepEqual(await resolveWorkFolder({ dir: repo, botId: 'noop', worktrees: false, worktreesRoot }), { folder: repo })

    // Not a git repository: the folder itself.
    const plain = path.join(dir, 'plain')
    await mkdir(plain)
    assert.deepEqual(await resolveWorkFolder({ dir: plain, botId: 'noop', worktrees: true, worktreesRoot }), { folder: plain })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
