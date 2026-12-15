import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { promisify } from 'node:util'
import { buildReviewInput, gitExec, resolveReviewCwd } from './index.ts'

const run = promisify(execFile)

async function gitRepo(dir: string, file: string, content: string) {
  await mkdir(dir, { recursive: true })
  const git = (...args: string[]) => run('git', args, { cwd: dir })
  await git('init', '-q')
  await git('config', 'user.email', 'test@example.com')
  await git('config', 'user.name', 'Test')
  await writeFile(path.join(dir, file), content)
  await git('add', '.')
  await git('commit', '-q', '-m', `add ${file}`)
  return (await git('rev-parse', '--short', 'HEAD')).stdout.trim()
}

async function withProject(fn: (root: string) => Promise<void>) {
  const dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'noop-review-cwd-')))
  try {
    await fn(path.join(dir, 'project'))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

test('review finds the only nested git repo when the project root is not one, and git show works there', async () => {
  await withProject(async (root) => {
    const repo = path.join(root, 'personal-site')
    const sha = await gitRepo(repo, 'about.md', 'Postdoc at Stanford\n')
    await mkdir(path.join(root, 'notes'), { recursive: true })

    const resolved = await resolveReviewCwd({ projectRoot: root })
    assert.deepEqual(resolved, { cwd: repo, source: 'nested' })
    const input = await buildReviewInput({ type: 'commit', sha }, resolved.cwd, gitExec)
    assert.match(input.diff, /Postdoc at Stanford/)

    // From the project root itself, git show fails: the bug this fixes.
    await assert.rejects(gitExec(['show', sha], root), /git show/)
  })
})

test("review uses the caller's cwd inside a nested repo even when the project root is a repo", async () => {
  await withProject(async (root) => {
    await gitRepo(root, 'README.md', 'outer\n')
    const nested = path.join(root, 'personal-site')
    await gitRepo(nested, 'about.md', 'inner\n')
    const sub = path.join(nested, 'sub')
    await mkdir(sub)

    assert.deepEqual(await resolveReviewCwd({ projectRoot: root, callerCwd: sub }), { cwd: sub, source: 'caller' })
    assert.deepEqual(await resolveReviewCwd({ projectRoot: root }), { cwd: root, source: 'project' })
    // A caller outside the project falls back to the project root.
    assert.deepEqual(await resolveReviewCwd({ projectRoot: root, callerCwd: os.tmpdir() }), {
      cwd: root,
      source: 'project',
    })
  })
})

test('review --cwd resolves relative to the caller, must stay inside the project, and must be a repo', async () => {
  await withProject(async (root) => {
    await gitRepo(path.join(root, 'a'), 'a.txt', 'a\n')
    await gitRepo(path.join(root, 'b'), 'b.txt', 'b\n')
    await mkdir(path.join(root, 'plain'))

    assert.deepEqual(await resolveReviewCwd({ projectRoot: root, explicitCwd: 'b', callerCwd: root }), {
      cwd: path.join(root, 'b'),
      source: 'flag',
    })
    assert.deepEqual(
      await resolveReviewCwd({ projectRoot: root, explicitCwd: '../b', callerCwd: path.join(root, 'a') }),
      { cwd: path.join(root, 'b'), source: 'flag' }
    )
    await assert.rejects(
      resolveReviewCwd({ projectRoot: root, explicitCwd: '..', callerCwd: root }),
      /outside the project root/
    )
    await assert.rejects(resolveReviewCwd({ projectRoot: root, explicitCwd: '/' }), /outside the project root/)
    await assert.rejects(resolveReviewCwd({ projectRoot: root, explicitCwd: 'missing' }), /does not exist/)
    await assert.rejects(resolveReviewCwd({ projectRoot: root, explicitCwd: 'plain' }), /not inside a git repository/)
    // Two nested repos and no hint: refuse and name them.
    await assert.rejects(resolveReviewCwd({ projectRoot: root }), /holds several git repositories: a, b\. Open the one/)
  })
})

test('review with no git repo anywhere in the project says so', async () => {
  await withProject(async (root) => {
    await mkdir(path.join(root, 'docs'), { recursive: true })
    await assert.rejects(resolveReviewCwd({ projectRoot: root }), /No git repository found/)
  })
})
