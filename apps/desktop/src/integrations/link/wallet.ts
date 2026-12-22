import type { ChildProcess, SpawnOptions } from 'node:child_process'
import { createInterface } from 'node:readline'
import crossSpawn from 'cross-spawn'
import type { LinkWalletStatus } from './status'
import { HostMcpError } from '../mcp/errors'
import type { HostMcpService } from '../mcp/service'

const LINK_CLI = ['-y', '@stripe/link-cli@latest']
const LOGIN_ARGS = [
  ...LINK_CLI, 'auth', 'login', '--client-name', 'Noop', '--no-financial-insights',
  '--interval', '3', '--timeout', '300', '--format', 'jsonl',
]

export type LinkWalletDeps = {
  /** The environment agents are spawned with, so `npx` resolves the same way. */
  env(): Promise<NodeJS.ProcessEnv>
  /** Noop's own Link credential file. Disconnecting never touches the user's own link-cli session. */
  authFile: string
  openExternal(url: string): unknown
  mcp: Pick<HostMcpService, 'list' | 'add' | 'remove'>
  publish(status: LinkWalletStatus): void
  spawn?: (command: string, args: string[], options: SpawnOptions) => ChildProcess
}

type Attempt = { child: ChildProcess; status: LinkWalletStatus; resolve(status: LinkWalletStatus): void }

/**
 * Connects Stripe Link's agent wallet through the official link-cli device approval,
 * then gives every agent the link-cli MCP server. Never log the phrase, URL or credentials.
 */
export class LinkWallet {
  #attempt?: Attempt

  constructor(private readonly deps: LinkWalletDeps) {}

  async #env() {
    return { ...await this.deps.env(), LINK_AUTH_FILE: this.deps.authFile, NO_UPDATE_NOTIFIER: '1' }
  }

  #spawn(args: string[], env: NodeJS.ProcessEnv) {
    return (this.deps.spawn ?? crossSpawn)('npx', args, { env, stdio: ['ignore', 'pipe', 'ignore'] })
  }

  /** Runs a short link-cli command and returns its stdout. */
  async #run(args: string[]) {
    const child = this.#spawn([...LINK_CLI, ...args], await this.#env())
    return new Promise<string>((resolve, reject) => {
      let out = ''
      child.stdout?.on('data', chunk => { out += chunk })
      child.once('error', reject)
      child.once('close', () => resolve(out))
    })
  }

  async #ours() {
    const { servers } = await this.deps.mcp.list()
    return servers.find(server => server.transport.type === 'stdio' && server.transport.env.LINK_AUTH_FILE === this.deps.authFile)
  }

  async #install(): Promise<LinkWalletStatus> {
    if (await this.#ours()) return { state: 'connected' }
    try {
      await this.deps.mcp.add({
        name: 'link',
        transport: {
          type: 'stdio', command: 'npx', args: [...LINK_CLI, '--mcp'],
          env: { LINK_AUTH_FILE: this.deps.authFile, NO_UPDATE_NOTIFIER: '1' },
        },
      })
      return { state: 'connected' }
    } catch (error) {
      if (error instanceof HostMcpError && error.code === 'mcp_server_name_taken') {
        return { state: 'disconnected', error: 'Another connector is named "link". Rename or remove it in Connectors, then connect again.' }
      }
      return { state: 'disconnected', error: 'Noop could not add the Link connector. Try again.' }
    }
  }

  #finish(attempt: Attempt, status: LinkWalletStatus) {
    if (this.#attempt !== attempt) return
    this.#attempt = undefined
    attempt.resolve(status)
    this.deps.publish(status)
  }

  /** Resolves once Link shows the approval phrase. The result arrives later through publish. */
  async connect(): Promise<LinkWalletStatus> {
    if (this.#attempt) return this.#attempt.status
    const env = await this.#env()
    // Another call may have started while the environment resolved.
    const started = this.#attempt as Attempt | undefined
    if (started) return started.status
    const child = this.#spawn(LOGIN_ARGS, env)
    return new Promise(resolve => {
      const attempt: Attempt = { child, status: { state: 'connecting' }, resolve }
      this.#attempt = attempt
      let authenticated = false
      createInterface({ input: child.stdout! }).on('line', line => {
        // A session already in Noop's file ends login without a phrase.
        if (/already logged in/i.test(line)) authenticated = true
        let data
        try {
          data = JSON.parse(line)?.data
        } catch {
          return // npm notices and other plain lines
        }
        if (data?.authenticated === true) authenticated = true
        if (typeof data?.phrase === 'string' && !attempt.status.phrase && this.#attempt === attempt) {
          attempt.status = { state: 'connecting', phrase: data.phrase }
          let origin = ''
          try {
            origin = new URL(data.verification_url).origin
          } catch {}
          if (origin === 'https://app.link.com') void this.deps.openExternal(data.verification_url)
          resolve(attempt.status)
          this.deps.publish(attempt.status)
        }
      })
      child.once('error', (error: NodeJS.ErrnoException) => {
        this.#finish(attempt, {
          state: 'disconnected',
          error: error.code === 'ENOENT' ? 'Install Node.js to connect Link, then try again.' : 'Link could not start. Try again.',
        })
      })
      child.once('close', async () => {
        if (this.#attempt !== attempt) return
        this.#finish(attempt, authenticated
          ? await this.#install()
          : { state: 'disconnected', error: 'Link approval was not completed in time. Connect again.' })
      })
    })
  }

  cancel() {
    const attempt = this.#attempt
    if (!attempt) return
    attempt.child.kill()
    this.#finish(attempt, { state: 'disconnected' })
  }

  async status(): Promise<LinkWalletStatus> {
    if (this.#attempt) return this.#attempt.status
    if (!await this.#ours()) return { state: 'disconnected' }
    try {
      const out = await this.#run(['auth', 'status', '--format', 'json'])
      const [row] = JSON.parse(out.slice(out.indexOf('[')))
      if (row?.authenticated === false) return { state: 'disconnected', error: 'Link signed out. Connect again.' }
    } catch {
      // Offline or an unreadable answer: keep showing the saved connection.
    }
    return { state: 'connected' }
  }

  async disconnect(): Promise<LinkWalletStatus> {
    this.cancel()
    await this.#run(['auth', 'logout']).catch(() => undefined)
    const ours = await this.#ours()
    if (ours) await this.deps.mcp.remove(ours.id)
    const status: LinkWalletStatus = { state: 'disconnected' }
    this.deps.publish(status)
    return status
  }
}
