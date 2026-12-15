import assert from 'node:assert/strict'
import test from 'node:test'
import { acpSessionMcpServers } from './session-mcp.js'

test('session MCP servers become ACP mcpServers, URL servers only for an agent with mcpCapabilities.http', () => {
  const servers = [
    { type: 'http' as const, name: 'docs', url: 'http://127.0.0.1:9/mcp-servers/s1', headers: { Authorization: 'Bearer relay' } },
    { type: 'stdio' as const, name: 'files', command: 'files-mcp', args: ['--ro'], env: { FILES_TOKEN: 'secret' } },
  ]
  const files = { name: 'files', command: 'files-mcp', args: ['--ro'], env: [{ name: 'FILES_TOKEN', value: 'secret' }] }
  assert.deepEqual(acpSessionMcpServers(servers, { http: true }), [
    { type: 'http', name: 'docs', url: 'http://127.0.0.1:9/mcp-servers/s1', headers: [{ name: 'Authorization', value: 'Bearer relay' }] },
    files,
  ])
  assert.deepEqual(acpSessionMcpServers(servers, {}), [files])
})
