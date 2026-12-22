import assert from 'node:assert/strict'
import { mkdir, mkdtemp, realpath, rm, stat, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { createDesktopWorkspaceController } from './workspace-controller'

test('a listed project whose folder is gone stays listed: recreated inside NOOP_HOME, moved into it otherwise', async () => {
  const dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'noop-workspace-controller-')))
  try {
    const home = path.join(dir, 'noop-home')
    const userData = path.join(home, 'workspaces')
    const botFolder = path.join(home, 'bots', 'bot-1', 'workspace')
    const userRepo = path.join(dir, 'moved-repo')
    await mkdir(userData, { recursive: true })
    await writeFile(
      path.join(userData, 'desktop-workspace.v2.json'),
      JSON.stringify({
        version: 2,
        activeProjectId: 'local-repo',
        projects: [
          { projectId: 'local-bot', root: botFolder },
          { projectId: 'local-repo', root: userRepo },
        ],
      })
    )
    const controller = createDesktopWorkspaceController({
      initialRoot: path.join(userData, 'local-workspace'),
      userDataDirectory: userData,
      noopHomeRoot: home,
      preferInitialRoot: false,
      previews: { status: () => ({ status: 'stopped' }) } as never,
    })

    const { activeRoot, projects } = await controller.initialize()

    const movedRepo = path.join(userData, 'local-repo')
    assert.equal(activeRoot, movedRepo)
    assert.deepEqual(projects, [
      { projectId: 'local-bot', root: botFolder },
      { projectId: 'local-repo', root: movedRepo },
    ])
    for (const project of projects) assert.ok((await stat(project.root)).isDirectory())
    // Nothing is created outside NOOP_HOME.
    await assert.rejects(stat(userRepo), { code: 'ENOENT' })
    assert.equal((await controller.select('local-bot')).root, botFolder)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
