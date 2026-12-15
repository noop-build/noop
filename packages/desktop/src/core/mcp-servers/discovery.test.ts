import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import {
  copyDiscoveredMcpServer,
  discoverAgentMcpServers,
  moveDiscoveredMcpServer,
  type McpDiscoveryOptions,
} from './discovery'
import { HostMcpServerStore } from './store'

const fakeSafeStorage = {
  isEncryptionAvailable: () => true,
  encryptString: (value: string) => Buffer.from(Buffer.from(value).toString('base64')),
  decryptString: (value: Buffer) => Buffer.from(value.toString(), 'base64').toString(),
}

const CLAUDE_JSON = `{
  "numStartups": 3,
  "mcpServers": {
    "github": { "type": "stdio", "command": "npx", "args": ["-y", "github-mcp"], "env": { "GITHUB_HOST": "github.com" } },
    "legacy": { "type": "sse", "url": "https://legacy.example/sse" },
    "templated": { "type": "http", "url": "https://t.example/mcp", "headers": { "Authorization": "Bearer \${TOKEN}" } }
  },
  "projects": {
    "/repo/app": {
      "mcpServers": { "local-db": { "command": "db-mcp", "args": [] } },
      "allowedTools": []
    }
  }
}
`

const CODEX_TOML = `model = "o3"

# GitHub tools
[mcp_servers.github]
command = "npx"
args = ["-y", "github-mcp"]
enabled = false

[mcp_servers.github.env]
GITHUB_HOST = "github.com"

[mcp_servers.filtered]
command = "x"
enabled_tools = ["read"]
`

async function setup() {
  const home = await mkdtemp(path.join(os.tmpdir(), 'mcp-discovery-home-'))
  await mkdir(path.join(home, '.codex'))
  await writeFile(path.join(home, '.claude.json'), CLAUDE_JSON)
  await writeFile(path.join(home, '.codex', 'config.toml'), CODEX_TOML)
  const store = new HostMcpServerStore(
    { servers: path.join(home, 'noop', 'mcp', 'servers.v1.json'), credentials: path.join(home, 'noop', 'mcp', 'credentials.v1.enc') },
    fakeSafeStorage
  )
  const options: McpDiscoveryOptions = { agentIds: ['claude', 'codex'], homePath: home, platform: 'linux', env: {} }
  return { home, store, options }
}

test('rows say which servers Noop can run as the agent does, and why not', async () => {
  const { home, store, options } = await setup()
  try {
    const rows = await discoverAgentMcpServers(options, store)
    const byName = Object.fromEntries(rows.map((row) => [row.name, row]))
    assert.deepEqual(byName.github!.harnesses.sort(), ['claude', 'codex'])
    assert.equal(byName.github!.movable, true)
    assert.deepEqual(byName.legacy!.blockers, ['sse'])
    assert.deepEqual(byName.templated!.blockers, ['agent_fills_values'])
    assert.deepEqual(byName.filtered!.blockers, ['tool_filters'])
    assert.ok(!JSON.stringify(rows).includes('github.com'), 'rows carry no env values')
    await assert.rejects(copyDiscoveredMcpServer({ options, store, row: byName.legacy! }), { code: 'mcp_not_movable' })
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})

test('Move copies into Noop and splices the identical entries out of every agent file', async () => {
  const { home, store, options } = await setup()
  try {
    const row = (await discoverAgentMcpServers(options, store)).find((item) => item.name === 'github')!
    const result = await moveDiscoveredMcpServer({ options, store, row })
    assert.deepEqual(result.server.transport, {
      type: 'stdio',
      command: 'npx',
      args: ['-y', 'github-mcp'],
      env: { GITHUB_HOST: 'github.com' },
      secretEnvKeys: [],
    })
    // Switched off in Codex, so it stays off for Codex.
    assert.deepEqual(result.server.agentsOff, ['codex'])
    assert.equal(result.removedFrom.length, 2)

    const claude = JSON.parse(await readFile(path.join(home, '.claude.json'), 'utf8'))
    assert.deepEqual(Object.keys(claude.mcpServers), ['legacy', 'templated'])
    assert.equal(claude.numStartups, 3)
    const codex = await readFile(path.join(home, '.codex', 'config.toml'), 'utf8')
    // The comment right above the removed table went with it.
    assert.equal(codex, 'model = "o3"\n\n[mcp_servers.filtered]\ncommand = "x"\nenabled_tools = ["read"]\n')
    assert.equal(await readFile(path.join(home, '.codex', 'config.toml.bak'), 'utf8'), CODEX_TOML)
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})

test('a Claude project-local server stays limited to that folder', async () => {
  const { home, store, options } = await setup()
  try {
    const row = (await discoverAgentMcpServers(options, store)).find((item) => item.name === 'local-db')!
    const server = await copyDiscoveredMcpServer({ options, store, row })
    assert.deepEqual(server.workspaces, { later: false, on: ['folder:/repo/app'], off: [] })
    assert.deepEqual(server.agentsOff, [])
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})

test('Move refuses when a file changed after it was listed, and changes nothing', async () => {
  const { home, store, options } = await setup()
  try {
    const row = (await discoverAgentMcpServers(options, store)).find((item) => item.name === 'github')!
    const changed = `${CODEX_TOML}\n# edited\n`
    await writeFile(path.join(home, '.codex', 'config.toml'), changed)
    await assert.rejects(moveDiscoveredMcpServer({ options, store, row }), { code: 'mcp_discovery_stale' })
    assert.deepEqual(await store.list(), [])
    assert.equal(await readFile(path.join(home, '.codex', 'config.toml'), 'utf8'), changed)
    assert.equal(await readFile(path.join(home, '.claude.json'), 'utf8'), CLAUDE_JSON)
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})
