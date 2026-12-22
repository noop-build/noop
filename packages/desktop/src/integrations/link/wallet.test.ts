import assert from 'node:assert/strict'
import type { ChildProcess } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import test from 'node:test'
import type { LinkWalletStatus } from './status'
import { LinkWallet } from './wallet'

const authFile = '/tmp/noop-link-test/auth.json'

function setup() {
  const children: Array<{ args: string[]; env: NodeJS.ProcessEnv; stdout: PassThrough; killed: boolean; exit(): void }> = []
  const servers: Array<{ id: string; name: string; transport: { type: 'stdio'; env: Record<string, string> } }> = []
  const published: LinkWalletStatus[] = []
  const opened: string[] = []
  const wallet = new LinkWallet({
    env: async () => ({ PATH: '/bin' }),
    authFile,
    openExternal: url => opened.push(url),
    publish: status => published.push(status),
    mcp: {
      list: async () => ({ servers, credentialsUnavailable: false }),
      add: async (input: any) => {
        servers.push({ id: String(servers.length), ...input })
        return { server: input, needsSignIn: false }
      },
      remove: async () => {},
    } as never,
    spawn: (_command, args, options) => {
      const child = new EventEmitter() as EventEmitter & { stdout: PassThrough; kill(): boolean }
      child.stdout = new PassThrough()
      const record = {
        args, env: options.env!, stdout: child.stdout, killed: false,
        // A real process emits close after its output stream ends.
        exit: () => {
          child.stdout.once('end', () => child.emit('close', 0))
          child.stdout.end()
        },
      }
      child.kill = () => (record.killed = true)
      children.push(record)
      return child as unknown as ChildProcess
    },
  })
  const line = (child: (typeof children)[number], value: unknown) => child.stdout.write(JSON.stringify(value) + '\n')
  const phrase = { type: 'chunk', data: { verification_url: 'https://app.link.com/device/setup?code=a-b-c-d', phrase: 'a-b-c-d' } }
  return { wallet, children, servers, published, opened, line, phrase }
}

const settle = () => new Promise(resolve => setTimeout(resolve, 10))

test('Connect shows the phrase, then adds the Link MCP server once', async () => {
  const { wallet, children, servers, published, opened, line, phrase } = setup()
  const connecting = wallet.connect()
  await settle()
  const [login] = children
  assert.equal(login.env.LINK_AUTH_FILE, authFile)
  assert.ok(login.args.includes('login'))
  login.stdout.write('npm notice New version available\n')
  line(login, phrase)
  assert.deepEqual(await connecting, { state: 'connecting', phrase: 'a-b-c-d' })
  assert.deepEqual(await wallet.connect(), { state: 'connecting', phrase: 'a-b-c-d' })
  assert.equal(children.length, 1)
  assert.deepEqual(opened, [phrase.data.verification_url])
  line(login, { type: 'chunk', data: { authenticated: false, pending: true } })
  line(login, { type: 'chunk', data: { authenticated: true } })
  line(login, { type: 'done', ok: true })
  login.exit()
  await settle()
  assert.deepEqual(published.at(-1), { state: 'connected' })
  assert.equal(servers.length, 1)
  assert.equal(servers[0].transport.env.LINK_AUTH_FILE, authFile)

  // A second approval finds the server by its auth file and does not add it again.
  servers[0].name = 'renamed'
  void wallet.connect()
  await settle()
  line(children[1], { type: 'chunk', data: { authenticated: true } })
  children[1].exit()
  await settle()
  assert.deepEqual(published.at(-1), { state: 'connected' })
  assert.equal(servers.length, 1)
})

test('A login that ends without approval reports an error', async () => {
  const { wallet, children, servers, published, line, phrase } = setup()
  const connecting = wallet.connect()
  await settle()
  line(children[0], phrase)
  await connecting
  line(children[0], { type: 'chunk', data: { authenticated: false, pending: true } })
  line(children[0], { type: 'done', ok: true })
  children[0].exit()
  await settle()
  const last = published.at(-1)
  assert.equal(last?.state, 'disconnected')
  assert.ok(last?.error)
  assert.equal(servers.length, 0)
})

test('Cancel stops the login without an error', async () => {
  const { wallet, children, published, line, phrase } = setup()
  const connecting = wallet.connect()
  await settle()
  line(children[0], phrase)
  await connecting
  wallet.cancel()
  assert.ok(children[0].killed)
  assert.deepEqual(published.at(-1), { state: 'disconnected' })
  assert.deepEqual(await wallet.status(), { state: 'disconnected' })
})
