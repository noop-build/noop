import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { removeMcpEntries, writeConfigWithBackup } from './config-splice'

test('JSONC: comments, key order and CRLF line endings stay', () => {
  const before = [
    '{',
    '  // my servers',
    '  "theme": "dark",',
    '  "mcpServers": {',
    '    "a": { "command": "a" }, // keep a',
    '    "b": {',
    '      "command": "b"',
    '    },',
    '    /* c next */',
    '    "c": { "url": "https://c.example/mcp" }',
    '  },',
    '  "zeta": 1',
    '}',
    '',
  ].join('\r\n')
  const after = removeMcpEntries(before, [{ format: 'json', path: ['mcpServers', 'b'] }])
  assert.ok(!after.includes('"b"'))
  for (const kept of ['// my servers', '// keep a', '/* c next */', '"c"']) assert.ok(after.includes(kept), kept)
  assert.ok(!/[^\r]\n/.test(after), 'only CRLF line endings')
  assert.ok(after.indexOf('"theme"') < after.indexOf('"mcpServers"') && after.indexOf('"mcpServers"') < after.indexOf('"zeta"'))
})

test('JSON: the last entry, and the only entry, of a map', () => {
  const twoEntries = '{\n  "mcpServers": {\n    "a": { "command": "a" },\n    "b": { "command": "b" }\n  }\n}\n'
  assert.deepEqual(
    JSON.parse(removeMcpEntries(twoEntries, [{ format: 'json', path: ['mcpServers', 'b'] }])),
    { mcpServers: { a: { command: 'a' } } }
  )
  const oneEntry = '{\n  "mcpServers": {\n    "a": { "command": "a" }\n  },\n  "x": true\n}\n'
  assert.deepEqual(JSON.parse(removeMcpEntries(oneEntry, [{ format: 'json', path: ['mcpServers', 'a'] }])), {
    mcpServers: {},
    x: true,
  })
  // Claude project-local servers sit under projects[path].
  const claude = '{"projects":{"/repo/app":{"mcpServers":{"local":{"command":"x"}},"allowedTools":[]}}}'
  assert.deepEqual(
    JSON.parse(removeMcpEntries(claude, [{ format: 'json', path: ['projects', '/repo/app', 'mcpServers', 'local'] }])),
    { projects: { '/repo/app': { mcpServers: {}, allowedTools: [] } } }
  )
})

test('TOML: quoted and dotted keys, sub-tables, comments of neighbours', () => {
  const before = [
    'model = "o3"',
    'mcp_servers.inline.command = "inline-cmd"',
    'mcp_servers.inline.args = [',
    '  "--a",',
    '  "--b",',
    ']',
    '',
    '[mcp_servers."my.server"]',
    'command = "npx"',
    'args = ["my-server"] # trailing',
    '',
    '[mcp_servers."my.server".env]',
    'TOKEN = "t"',
    '',
    '# the docs server',
    '[mcp_servers.docs]',
    'url = "https://docs.example/mcp"',
    '',
  ].join('\n')
  const after = removeMcpEntries(before, [
    { format: 'toml', table: 'mcp_servers', key: 'my.server' },
    { format: 'toml', table: 'mcp_servers', key: 'inline' },
  ])
  assert.equal(
    after,
    ['model = "o3"', '', '# the docs server', '[mcp_servers.docs]', 'url = "https://docs.example/mcp"', ''].join('\n')
  )
})

test('TOML: the last server in the file', () => {
  const before = 'model = "o3"\n\n[mcp_servers.only]\ncommand = "x"\n'
  assert.equal(removeMcpEntries(before, [{ format: 'toml', table: 'mcp_servers', key: 'only' }]), 'model = "o3"\n')
})

test('an edit that does not come out as exactly the old config minus the entry is refused', () => {
  const inline = 'mcp_servers = { a = { command = "a" }, b = { command = "b" } }\n'
  assert.throws(() => removeMcpEntries(inline, [{ format: 'toml', table: 'mcp_servers', key: 'a' }]), {
    code: 'mcp_move_splice_mismatch',
  })
})

test('writes only over the bytes the edit was computed from, keeping one .bak', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'mcp-splice-'))
  try {
    const file = path.join(dir, 'config.json')
    await writeFile(file, 'v1')
    await writeConfigWithBackup(file, 'v1', 'v2')
    assert.equal(await readFile(file, 'utf8'), 'v2')
    assert.equal(await readFile(`${file}.bak`, 'utf8'), 'v1')
    await writeConfigWithBackup(file, 'v2', 'v3')
    assert.equal(await readFile(`${file}.bak`, 'utf8'), 'v2')

    await writeFile(file, 'changed by the agent')
    await assert.rejects(writeConfigWithBackup(file, 'v3', 'v4'), { code: 'mcp_move_file_changed' })
    assert.equal(await readFile(file, 'utf8'), 'changed by the agent')
    assert.equal(await readFile(`${file}.bak`, 'utf8'), 'v2')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
