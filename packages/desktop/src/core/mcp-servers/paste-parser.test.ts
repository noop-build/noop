import assert from 'node:assert/strict'
import test from 'node:test'
import { parseMcpServersPaste } from './paste-parser'

function candidates(text: string) {
  const result = parseMcpServersPaste(text)
  assert.ok(result.ok, JSON.stringify(result))
  return result.candidates
}

function refusal(text: string) {
  const result = parseMcpServersPaste(text)
  assert.ok(!result.ok, JSON.stringify(result))
  return result.code
}

test('a bare URL', () => {
  assert.deepEqual(candidates(' https://mcp.sentry.dev/mcp '), [
    { name: 'sentry', transport: { type: 'http', url: 'https://mcp.sentry.dev/mcp', headers: {} } },
  ])
})

test('a start command line with env assignments', () => {
  assert.deepEqual(candidates('API_KEY=abc npx -y @modelcontextprotocol/server-filesystem@latest /tmp'), [
    {
      name: 'filesystem',
      transport: {
        type: 'stdio',
        command: 'npx',
        args: ['-y', '@modelcontextprotocol/server-filesystem@latest', '/tmp'],
        env: { API_KEY: 'abc' },
      },
    },
  ])
})

test('an mcpServers JSONC block with several servers', () => {
  const result = candidates(`{
    // copied from the docs
    "mcpServers": {
      "github": { "command": "npx", "args": ["-y", "github-mcp"], "env": { "GITHUB_TOKEN": "ghp_x" } },
      "linear": { "type": "http", "url": "https://mcp.linear.app/mcp", "headers": { "X-Key": "k" } },
    }
  }`)
  assert.deepEqual(result, [
    { name: 'github', transport: { type: 'stdio', command: 'npx', args: ['-y', 'github-mcp'], env: { GITHUB_TOKEN: 'ghp_x' } } },
    { name: 'linear', transport: { type: 'http', url: 'https://mcp.linear.app/mcp', headers: { 'X-Key': 'k' } } },
  ])
})

test('a single entry object and a copied "name": { … } fragment', () => {
  assert.deepEqual(candidates('{ "command": "uvx", "args": ["mcp-server-git"] }'), [
    { name: 'git', transport: { type: 'stdio', command: 'uvx', args: ['mcp-server-git'], env: {} } },
  ])
  assert.deepEqual(candidates('"context7": { "url": "https://mcp.context7.com/mcp" },'), [
    { name: 'context7', transport: { type: 'http', url: 'https://mcp.context7.com/mcp', headers: {} } },
  ])
})

test('claude mcp add: http with headers, and stdio with variadic env after --', () => {
  assert.deepEqual(
    candidates('claude mcp add --transport http corridor https://app.corridor.dev/api/mcp --header "Authorization: Bearer abc"'),
    [{ name: 'corridor', transport: { type: 'http', url: 'https://app.corridor.dev/api/mcp', headers: { Authorization: 'Bearer abc' } } }]
  )
  assert.deepEqual(candidates('claude mcp add my-server -s user -e API_KEY=xxx OTHER=y -- node ./my-server.js --flag'), [
    { name: 'my-server', transport: { type: 'stdio', command: 'node', args: ['./my-server.js', '--flag'], env: { API_KEY: 'xxx', OTHER: 'y' } } },
  ])
})

test('claude mcp add-json', () => {
  assert.deepEqual(candidates(`claude mcp add-json weather '{"type":"stdio","command":"/path/weather","args":["--api-key","abc"]}'`), [
    { name: 'weather', transport: { type: 'stdio', command: '/path/weather', args: ['--api-key', 'abc'], env: {} } },
  ])
})

test('codex mcp add: --url and -- command with --env', () => {
  assert.deepEqual(candidates('codex mcp add docs --url https://docs.example.com/mcp'), [
    { name: 'docs', transport: { type: 'http', url: 'https://docs.example.com/mcp', headers: {} } },
  ])
  assert.deepEqual(candidates('codex mcp add db --env DB_URL=postgres://x -- npx -y db-mcp'), [
    { name: 'db', transport: { type: 'stdio', command: 'npx', args: ['-y', 'db-mcp'], env: { DB_URL: 'postgres://x' } } },
  ])
})

test('refusals', () => {
  assert.equal(refusal('   '), 'mcp_paste_empty')
  assert.equal(refusal('{ "mcpServers": '), 'mcp_paste_invalid_json')
  assert.equal(refusal('{ "theme": "dark" }'), 'mcp_paste_unrecognized')
  assert.equal(refusal('claude mcp add -t sse old https://old.example/sse'), 'mcp_paste_transport_unsupported')
  assert.equal(refusal('{ "mcpServers": { "a": { "type": "sse", "url": "https://a.example/sse" } } }'), 'mcp_paste_transport_unsupported')
  assert.equal(refusal('{ "url": "https://a.example/mcp", "headers": { "Authorization": "Bearer ${TOKEN}" } }'), 'mcp_paste_env_reference')
  assert.equal(refusal('codex mcp add a --url https://a.example/mcp --bearer-token-env-var TOKEN'), 'mcp_paste_env_reference')
  assert.equal(refusal('claude mcp add --client-id abc -t http a https://a.example/mcp'), 'mcp_paste_own_oauth_client')
  assert.equal(refusal('claude mcp add-json a -'), 'mcp_paste_stdin')
  assert.equal(refusal('claude mcp add'), 'mcp_paste_missing_name')
  assert.equal(refusal('codex mcp add a'), 'mcp_paste_missing_command')
  assert.equal(refusal('{ "command": "x", "cwd": "/repo" }'), 'mcp_paste_unsupported_field')
})
