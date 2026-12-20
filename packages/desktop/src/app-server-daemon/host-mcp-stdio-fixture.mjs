// A tiny stdio MCP server for host-mcp.test.ts. It accepts one `initialize`
// only (a second one is an error, as for a real single-session server) and
// has one tool, `whoami`, that answers with its pid, the caller's text, and
// FIXTURE_TOKEN from its env.
import { createInterface } from 'node:readline'

let initialized = false
const send = (message) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`)

const input = createInterface({ input: process.stdin })
if (process.argv.includes('--slow-exit')) input.on('close', () => setTimeout(() => {}, 150))
input.on('line', (line) => {
  const message = JSON.parse(line)
  if (message.id === undefined || message.method === undefined) return
  const { id, method, params } = message
  if (method === 'initialize') {
    if (initialized) return send({ id, error: { code: -32600, message: 'already initialized' } })
    initialized = true
    return send({
      id,
      result: { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'fixture', version: '1.0.0' } },
    })
  }
  if (method === 'tools/call') {
    const text = `${process.pid}:${params.arguments.text}:${process.env.FIXTURE_TOKEN}`
    // Answer late so requests from both clients are in flight at once.
    return setTimeout(() => send({ id, result: { content: [{ type: 'text', text }] } }), 30)
  }
  send({ id, error: { code: -32601, message: `no method ${method}` } })
})
