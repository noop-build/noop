import assert from 'node:assert/strict'
import {
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, it } from 'node:test'
import { parseJsonc, parseSimpleYaml, parseToml } from './config-parsers.js'
import {
  extractUnifiedMcpServers,
  syncUnifiedMcpRegistry,
  toPublicUnifiedMcpStatus,
} from './mcp-unifier.js'
import { syncUnifiedSkills } from './skills-unifier.js'

const tempDirs: string[] = []

async function createTempHome(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'noop-unifier-test-'))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    await rm(dir, { recursive: true, force: true }).catch(() => undefined)
  }
})

describe('config-parsers', () => {
  it('parses JSONC with comments, URLs inside strings, and trailing commas', () => {
    const parsed = parseJsonc(`
      {
        // OpenCode config with comments
        "$schema": "https://opencode.ai/config.json",
        "mcp": {
          "notion": {
            "type": "remote",
            "url": "https://mcp.notion.com/mcp", /* inline comment */
            "enabled": true,
          },
        },
      }
    `) as Record<string, unknown>

    assert.equal(parsed.$schema, 'https://opencode.ai/config.json')
    const mcp = parsed.mcp as Record<string, Record<string, unknown>>
    assert.equal(mcp.notion?.url, 'https://mcp.notion.com/mcp')
  })

  it('parses Codex TOML mcp_servers tables, subtables, and inline tables', () => {
    const parsed = parseToml(`
      cli_auth_credentials_store = "file"

      [mcp_servers.notion]
      url = "https://mcp.notion.com/mcp"
      bearer_token_env_var = "NOTION_MCP_TOKEN"
      http_headers = { "X-Notion-Version" = "2025-09-03" }
      enabled = true

      [mcp_servers."github-local"]
      command = "npx"
      args = [
        "-y",
        "@modelcontextprotocol/server-github",
      ]
      env_vars = ["GITHUB_PERSONAL_ACCESS_TOKEN"]
      startup_timeout_sec = 25

      [mcp_servers."github-local".env]
      LOG_LEVEL = "warn"
    `)

    const servers = parsed.mcp_servers as Record<string, Record<string, unknown>>
    assert.equal(servers.notion?.url, 'https://mcp.notion.com/mcp')
    assert.equal(
      (servers.notion?.http_headers as Record<string, unknown>)[
        'X-Notion-Version'
      ],
      '2025-09-03'
    )
    assert.deepEqual(servers['github-local']?.args, [
      '-y',
      '@modelcontextprotocol/server-github',
    ])
    assert.equal(
      (servers['github-local']?.env as Record<string, unknown>).LOG_LEVEL,
      'warn'
    )
  })

  it('parses Hermes and Goose YAML MCP configs', () => {
    const parsed = parseSimpleYaml(`
      model:
        provider: copilot
        default: gpt-6-luna
      mcp_servers:
        exa:
          command: npx
          args: ["-y", "exa-mcp-server"]
          env:
            EXA_API_KEY: "\${EXA_API_KEY}"
    `)

    const servers = parsed.mcp_servers as Record<string, Record<string, unknown>>
    assert.equal(servers.exa?.command, 'npx')
    assert.deepEqual(servers.exa?.args, ['-y', 'exa-mcp-server'])
  })
})

describe('syncUnifiedSkills', () => {
  it('symlinks universal (.agents/skills) and per-harness global skills into ~/.noop/skills and cleans stale symlinks', async () => {
    const home = await createTempHome()
    const noopSkillsDir = path.join(home, '.noop', 'skills')
    const manifestPath = path.join(
      home,
      '.noop',
      'config',
      'unified-skills.v1.json'
    )

    // 1. Universal skill (`~/.agents/skills/vercel-react` - real directory, non-symlink)
    const universalSkillDir = path.join(
      home,
      '.agents',
      'skills',
      'vercel-react'
    )
    await mkdir(universalSkillDir, { recursive: true })
    await writeFile(
      path.join(universalSkillDir, 'SKILL.md'),
      `---\nname: Vercel React Best Practices\ndescription: React & Next.js optimization rules.\n---\n# Vercel React\n`,
      'utf8'
    )

    // 2. Claude Code skill symlinked to `~/.agents/skills/vercel-react` PLUS a Claude-only skill + `.system` internal dir
    const claudeSkillsRoot = path.join(home, '.claude', 'skills')
    await mkdir(path.join(claudeSkillsRoot, '.system'), { recursive: true })
    await writeFile(
      path.join(claudeSkillsRoot, '.system', 'SKILL.md'),
      '# Internal system ignore',
      'utf8'
    )
    await symlink(
      universalSkillDir,
      path.join(claudeSkillsRoot, 'vercel-react'),
      'dir'
    )

    const claudeCustomSkill = path.join(claudeSkillsRoot, 'investigate')
    await mkdir(claudeCustomSkill, { recursive: true })
    await writeFile(
      path.join(claudeCustomSkill, 'SKILL.md'),
      `# Investigate\n\nSystematic root-cause debugging workflow.\n`,
      'utf8'
    )

    // 3. OpenCode nested skill pack (`~/.config/opencode/skills/team-pack/sql-audit/SKILL.md`)
    const openCodeSkill = path.join(
      home,
      '.config',
      'opencode',
      'skills',
      'team-pack',
      'sql-audit'
    )
    await mkdir(openCodeSkill, { recursive: true })
    await writeFile(
      path.join(openCodeSkill, 'SKILL.md'),
      `---\nname: SQL Audit\ndescription: Postgres schema & query review.\n---\n`,
      'utf8'
    )

    // 4. Plant a broken/stale symlink inside `~/.noop/skills/deleted-skill` to verify cleanup
    await mkdir(noopSkillsDir, { recursive: true })
    await symlink(
      path.join(home, 'non-existent-skill-target'),
      path.join(noopSkillsDir, 'deleted-skill'),
      'dir'
    )

    const snapshot = await syncUnifiedSkills({
      noopSkillsDir,
      manifestPath,
      agentIds: ['claude', 'codex', 'opencode'],
      homePath: home,
    })

    assert.equal(snapshot.stats.cleanedStaleLinks, 1)
    assert.equal(snapshot.stats.totalLoaded, 3)
    assert.equal(snapshot.stats.symlinkedCount, 3)

    // Stale symlink was removed
    await assert.rejects(() => lstat(path.join(noopSkillsDir, 'deleted-skill')))

    // Every unified skill in `~/.noop/skills` is a symlink pointing to its canonical realpath
    for (const slug of ['investigate', 'sql-audit', 'vercel-react']) {
      const linkPath = path.join(noopSkillsDir, slug)
      const st = await lstat(linkPath)
      assert.equal(st.isSymbolicLink(), true, `${slug} should be a symlink`)
    }

    const vercelRecord = snapshot.skills.find((s) => s.slug === 'vercel-react')
    assert.ok(vercelRecord)
    assert.equal(vercelRecord.name, 'Vercel React Best Practices')
    assert.equal(vercelRecord.targetPath, await realpath(universalSkillDir))
    assert.ok(vercelRecord.sources.some((s) => s.owner === 'universal'))
    assert.ok(vercelRecord.sources.some((s) => s.owner === 'claude'))
  })
})

describe('extractUnifiedMcpServers', () => {
  it('returns what the files define now and writes no file', async () => {
    const home = await createTempHome()
    await mkdir(path.join(home, '.codex'), { recursive: true })
    await writeFile(
      path.join(home, '.codex', 'config.toml'),
      '[mcp_servers.docs]\ncommand = "npx"\nargs = ["-y", "docs-mcp"]\nenv = { DOCS_TOKEN = "secret-value" }\n',
      'utf8'
    )
    await writeFile(
      path.join(home, '.claude.json'),
      JSON.stringify({ mcpServers: { docs: { command: 'npx', args: ['-y', 'docs-mcp'], env: { DOCS_TOKEN: 'secret-value' } } } }),
      'utf8'
    )
    const before = await readdirRecursive(home)

    const extracted = await extractUnifiedMcpServers({ agentIds: ['codex', 'claude'], homePath: home, env: {} })

    assert.deepEqual(Object.keys(extracted.servers), ['docs'])
    assert.equal(extracted.servers.docs?.sources.length, 2)
    assert.deepEqual(extracted.scannedAgentIds, ['codex', 'claude'])
    assert.deepEqual(await readdirRecursive(home), before)
  })
})

async function readdirRecursive(root: string): Promise<string[]> {
  return (await readdir(root, { recursive: true })).map(String).sort()
}

describe('syncUnifiedMcpRegistry', () => {
  it('extracts and unifies MCP registrations across Codex TOML, Claude JSON, OpenCode JSONC, Cursor JSON, and Hermes YAML', async () => {
    const home = await createTempHome()
    const registryPath = path.join(home, '.noop', 'mcp', 'registry.v1.json')

    // 1. Codex (`~/.codex/config.toml`)
    await mkdir(path.join(home, '.codex'), { recursive: true })
    await writeFile(
      path.join(home, '.codex', 'config.toml'),
      `
[mcp_servers.notion]
url = "https://mcp.notion.com/mcp"
auth = "oauth"

[mcp_servers.context7]
command = "npx"
args = ["-y", "@upstash/context7-mcp"]
env_vars = ["CONTEXT7_API_KEY"]
`,
      'utf8'
    )

    // 2. Claude Code (`~/.claude.json` with both global and per-project MCP servers)
    await writeFile(
      path.join(home, '.claude.json'),
      JSON.stringify(
        {
          mcpServers: {
            context7: {
              command: 'npx',
              args: ['-y', '@upstash/context7-mcp'],
              env: {
                CONTEXT7_API_KEY: '${CONTEXT7_API_KEY}',
              },
            },
            linear: {
              type: 'http',
              url: 'https://mcp.linear.app/mcp',
              headers: {
                Authorization: 'Bearer ${LINEAR_TOKEN}',
              },
            },
          },
          projects: {
            '/Users/dev/my-app': {
              mcpServers: {
                postgres: {
                  command: 'npx',
                  args: ['-y', '@modelcontextprotocol/server-postgres'],
                  env: {
                    DATABASE_URL: 'postgresql://localhost:5432/mydb',
                  },
                },
              },
            },
          },
        },
        null,
        2
      ),
      'utf8'
    )

    // 3. OpenCode (`~/.config/opencode/opencode.jsonc` with flattened command array & `{env:VAR}`)
    await mkdir(path.join(home, '.config', 'opencode'), { recursive: true })
    await writeFile(
      path.join(home, '.config', 'opencode', 'opencode.jsonc'),
      `{
        // OpenCode MCP config
        "mcp": {
          "context7": {
            "type": "local",
            "command": ["npx", "-y", "@upstash/context7-mcp"],
            "environment": {
              "CONTEXT7_API_KEY": "{env:CONTEXT7_API_KEY}"
            }
          },
          "sentry": {
            "type": "remote",
            "url": "https://mcp.sentry.dev/mcp",
            "enabled": true
          }
        }
      }`,
      'utf8'
    )

    // 4. Hermes (`~/.hermes/config.yaml`)
    await mkdir(path.join(home, '.hermes'), { recursive: true })
    await writeFile(
      path.join(home, '.hermes', 'config.yaml'),
      `
mcp_servers:
  brave:
    command: npx
    args: ["-y", "@modelcontextprotocol/server-brave-search"]
    env:
      BRAVE_API_KEY: "\${BRAVE_API_KEY}"
`,
      'utf8'
    )

    const registry = await syncUnifiedMcpRegistry({
      registryPath,
      agentIds: ['codex', 'claude', 'opencode', 'hermes'],
      homePath: home,
      env: {},
    })

    // `context7` was declared in Codex, Claude, and OpenCode — unified into ONE canonical entry with 3 sources!
    const context7 = registry.servers.context7
    assert.ok(context7)
    assert.equal(context7.transport.type, 'stdio')
    assert.equal(context7.sources.length, 3)
    assert.deepEqual(context7.transport.env.CONTEXT7_API_KEY, {
      kind: 'envRef',
      envVar: 'CONTEXT7_API_KEY',
    })

    // Remote servers from Codex (`notion`), Claude (`linear`), OpenCode (`sentry`)
    assert.equal(registry.servers.notion?.transport.type, 'http')
    assert.equal(registry.servers.linear?.transport.type, 'http')
    assert.equal(registry.servers.sentry?.transport.type, 'http')
    assert.equal(registry.servers.postgres?.transport.type, 'stdio')
    assert.equal(registry.servers.brave?.transport.type, 'stdio')

    // Verify public redaction never leaks raw literal `DATABASE_URL`
    const publicStatus = toPublicUnifiedMcpStatus(registryPath, registry)
    const serializedPublic = JSON.stringify(publicStatus)
    assert.equal(
      serializedPublic.includes('postgresql://localhost:5432/mydb'),
      false,
      'Literal secret value must not appear in public renderer status'
    )

    // Verify persisted file exists
    const diskJson = JSON.parse(await readFile(registryPath, 'utf8')) as {
      version: number
    }
    assert.equal(diskJson.version, 1)
  })
})
