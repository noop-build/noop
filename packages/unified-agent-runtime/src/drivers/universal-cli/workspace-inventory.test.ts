import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { it } from 'node:test'
import { workspaceInventory } from './workspace-inventory.js'

async function withTempDir(run: (dir: string) => Promise<void>) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'workspace-inventory-'))
  try {
    await run(dir)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

it('lists files with relative paths and sizes, leaving out dot entries, node_modules and symlinks', async () => {
  await withTempDir(async (dir) => {
    await mkdir(path.join(dir, 'src', 'lib'), { recursive: true })
    await writeFile(path.join(dir, 'README.md'), 'hello')
    await writeFile(path.join(dir, 'src', 'lib', 'util.ts'), 'x'.repeat(1154))
    await writeFile(path.join(dir, '.env'), 'SECRET=1')
    await mkdir(path.join(dir, '.git'))
    await writeFile(path.join(dir, '.git', 'HEAD'), 'ref')
    await mkdir(path.join(dir, 'node_modules', 'pkg'), { recursive: true })
    await writeFile(path.join(dir, 'node_modules', 'pkg', 'index.js'), '')
    await symlink(path.join(dir, 'README.md'), path.join(dir, 'link.md'))
    await symlink(path.join(dir, 'src'), path.join(dir, 'linked-src'))

    assert.equal(
      await workspaceInventory(dir),
      'Files in the workspace (2; hidden files, symlinks and node_modules not listed):\n./README.md (5 B)\n./src/lib/util.ts (1154 B)'
    )
  })
})

it('returns an empty string when the list would exceed the limit', async () => {
  await withTempDir(async (dir) => {
    for (let i = 0; i < 1000; i++) await writeFile(path.join(dir, `file-${String(i).padStart(4, '0')}.txt`), '')
    assert.equal(await workspaceInventory(dir), '')
  })
})

it('returns an empty string for the home directory', async () => {
  await withTempDir(async (dir) => {
    await writeFile(path.join(dir, 'notes.txt'), 'hi')
    const savedHome = process.env.HOME
    process.env.HOME = dir
    try {
      assert.equal(await workspaceInventory(dir), '')
    } finally {
      if (savedHome === undefined) delete process.env.HOME
      else process.env.HOME = savedHome
    }
  })
})
