import assert from 'node:assert/strict'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import {
  NATIVE_UI_BRIDGE_CHANNELS,
  NATIVE_UI_BRIDGE_EVENTS,
  NativeUiBridge,
  captureIpcHandlers,
  forwardSends,
  nativeUiBridgeSocketPath,
} from './native-ui-bridge'

test('the bridge offers only channels and events the renderer preload already uses', () => {
  const preload = fs.readFileSync(path.join(__dirname, '..', 'preload.ts'), 'utf8')
  for (const channel of [...NATIVE_UI_BRIDGE_CHANNELS, ...NATIVE_UI_BRIDGE_EVENTS]) {
    // The native UI's Browser tab window: a bridge-only channel.
    if (channel === 'desktop:native-browser-dock') continue
    // `invokeMcp(name)` builds `desktop:mcp-servers:<name>`.
    const mcp = /^desktop:mcp-servers:(.+)$/.exec(channel)
    const literal = mcp ? `invokeMcp('${mcp[1]}'` : `'${channel}'`
    assert.ok(preload.includes(literal), `${channel} is not a renderer channel`)
  }
})

/** A JSONL client like the native `DaemonHost`'s desktop connection. */
async function connect(socketPath: string) {
  const socket = net.createConnection(socketPath)
  await new Promise<void>((resolve, reject) => socket.once('connect', resolve).once('error', reject))
  const lines: unknown[] = []
  const waiters: Array<() => void> = []
  let buffered = ''
  socket.setEncoding('utf8')
  socket.on('data', (chunk: string) => {
    buffered += chunk
    let newline = buffered.indexOf('\n')
    while (newline >= 0) {
      lines.push(JSON.parse(buffered.slice(0, newline)))
      buffered = buffered.slice(newline + 1)
      newline = buffered.indexOf('\n')
      waiters.shift()?.()
    }
  })
  const next = async () => {
    if (lines.length === 0) await new Promise<void>((resolve) => waiters.push(resolve))
    return lines.shift() as Record<string, unknown>
  }
  return { socket, next, send: (message: object) => socket.write(`${JSON.stringify(message)}\n`) }
}

test('the bridge socket is named next to the app-server socket', () => {
  assert.equal(
    nativeUiBridgeSocketPath('/home/me/.noop/run/app-server-cb4961ad30d4bb46.sock'),
    '/home/me/.noop/run/desktop-bridge-cb4961ad30d4bb46.sock'
  )
})

test('invoke calls the captured ipc handler, events are forwarded, and the socket is 0600 and removed on stop', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'noop-bridge-'))
  const socketPath = path.join(dir, 'desktop-bridge-test.sock')
  const registered: string[] = []
  const ipc = { handle: (channel: string) => void registered.push(channel) }
  const handlers = captureIpcHandlers(ipc)
  ipc.handle('desktop:get-codex-auth-status', (_event: unknown, ...args: unknown[]) => ({ accounts: [], args }))
  ipc.handle('desktop:browser-capture-page', () => ['not for the bridge'])
  assert.deepEqual(registered, ['desktop:get-codex-auth-status', 'desktop:browser-capture-page'])

  const events: Array<[string, unknown]> = []
  const bridge = new NativeUiBridge({
    socketPath: () => socketPath,
    invoke: (channel, args) => handlers.get(channel)!({ sender: 'main-window' }, ...args),
  })
  assert.equal(bridge.start(), socketPath)
  assert.equal(fs.statSync(socketPath).mode & 0o777, 0o600)

  const renderer = { send: (channel: string, payload: unknown) => void events.push([channel, payload]) }
  forwardSends(renderer, (channel, payload) => bridge.notify(channel, payload))

  const client = await connect(socketPath)
  client.send({ jsonrpc: '2.0', id: 1, method: 'desktop/invoke', params: { channel: 'desktop:get-codex-auth-status', args: ['x'] } })
  assert.deepEqual(await client.next(), { jsonrpc: '2.0', id: 1, result: { accounts: [], args: ['x'] } })
  client.send({ jsonrpc: '2.0', id: 2, method: 'desktop/invoke', params: { channel: 'desktop:browser-capture-page', args: [] } })
  assert.deepEqual(await client.next(), {
    jsonrpc: '2.0',
    id: 2,
    error: { code: 'invalid_request', message: 'desktop:browser-capture-page is not available to the native UI.' },
  })

  renderer.send('desktop:browser-download', { ignored: true })
  renderer.send('desktop:codex-auth-status-changed', { accounts: [1] })
  assert.deepEqual(await client.next(), {
    jsonrpc: '2.0',
    method: 'desktop/event',
    params: { channel: 'desktop:codex-auth-status-changed', payload: { accounts: [1] } },
  })
  assert.deepEqual(events.map(([channel]) => channel), ['desktop:browser-download', 'desktop:codex-auth-status-changed'])

  const closed = new Promise((resolve) => client.socket.once('close', resolve))
  bridge.stop()
  await closed
  assert.equal(fs.existsSync(socketPath), false)
  fs.rmSync(dir, { recursive: true, force: true })
})
