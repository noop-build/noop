import assert from 'node:assert/strict'
import { lstat, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, it } from 'node:test'
import { DesktopHarnessUnifierController } from './harness-unifier.js'
import { resolveNoopHome } from './noop-home.js'

const tempDirs: string[] = []

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    await rm(dir, { recursive: true, force: true }).catch(() => undefined)
  }
})

describe('DesktopHarnessUnifierController', () => {
  it('syncs skills via symlink and aggregates MCP servers when agents are added', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'noop-desktop-unifier-'))
    tempDirs.push(root)

    const noopHome = resolveNoopHome({ homePath: root })

    // Create a global non-symlink skill in `~/.agents/skills/my-global-skill`
    const globalSkill = path.join(root, '.agents', 'skills', 'my-global-skill')
    await mkdir(globalSkill, { recursive: true })
    await writeFile(
      path.join(globalSkill, 'SKILL.md'),
      '---\nname: My Global Skill\ndescription: Universal skill standard.\n---\n',
      'utf8'
    )

    // Create Codex `config.toml` with `notion` MCP (like the user's screenshot)
    await mkdir(path.join(root, '.codex'), { recursive: true })
    await writeFile(
      path.join(root, '.codex', 'config.toml'),
      `[mcp_servers.notion]\nurl = "https://mcp.notion.com/mcp"\n`,
      'utf8'
    )

    // Create OpenCode `opencode.jsonc` with `playwright` MCP
    await mkdir(path.join(root, '.config', 'opencode'), { recursive: true })
    await writeFile(
      path.join(root, '.config', 'opencode', 'opencode.jsonc'),
      `{\n  "mcp": {\n    "playwright": {\n      "type": "local",\n      "command": ["npx", "@playwright/mcp@latest"]\n    }\n  }\n}\n`,
      'utf8'
    )

    const events: number[] = []
    const controller = new DesktopHarnessUnifierController({
      noopHome,
      homePath: root,
      env: {},
      onChange: (snap) => events.push(snap.mcp.totalServers),
    })

    await controller.initialize()
    const initial = await controller.sync({
      reason: 'agent-added',
      agentIds: ['codex'],
    })

    assert.equal(initial.skills.totalLoaded, 1)
    assert.equal(initial.skills.symlinkedCount, 1)
    assert.equal(initial.mcp.totalServers, 1)
    assert.equal(initial.mcp.servers[0]?.name, 'notion')

    const skillStat = await lstat(
      path.join(noopHome.skills.root, 'my-global-skill')
    )
    assert.equal(skillStat.isSymbolicLink(), true)

    // Now user adds `opencode` -> additive MCP union keeps `notion` and adds `playwright`
    const afterAddingOpenCode = await controller.sync({
      reason: 'managed-agents-updated',
      agentIds: ['codex', 'opencode'],
    })

    assert.equal(afterAddingOpenCode.mcp.totalServers, 2)
    assert.deepEqual(
      afterAddingOpenCode.mcp.servers.map((s) => s.name),
      ['notion', 'playwright']
    )
    assert.ok(events.length >= 2)
  })
})
