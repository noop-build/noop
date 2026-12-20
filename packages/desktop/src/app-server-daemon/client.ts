import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdir, open, readFile } from 'node:fs/promises'
import net from 'node:net'
import path from 'node:path'
import type { AgentProtocolEvent } from '@noop-build/agent-runtime-contracts' with { 'resolution-mode': 'import' }
import { JsonlPeer, type JsonRpcResponse } from './jsonl-peer'
import type { VaultHandler, VaultRequest } from '../shared/vault'
import type {
  AppServerDaemonMethod,
  AppServerDaemonNotification,
  AppServerDaemonNotifications,
  DaemonParams,
  DaemonResult,
} from './protocol'

export type WatchOutcome = 'runtime-restarted' | 'runtime-stopped' | 'daemon-shutdown' | 'connection-closed'

/**
 * The build on both ends of the socket (packages/desktop/package.json, the
 * version a release ships; esbuild inlines it into the bundled daemon).
 */
export const NOOP_BUILD_VERSION: string = (require('../../package.json') as { version: string }).version

/** How long a client waits for a daemon to shut down (its own drain deadline is 10s). */
const SHUTDOWN_WAIT_MS = 15_000

/** A client of the `noop app-server` daemon over its unix socket: Desktop main and the `noop` CLI. */
export class AppServerClient {
  readonly #peer: JsonlPeer
  /** Only Desktop main can service requests for the local Vault. */
  onVaultRequest?: VaultHandler
  readonly #listeners = new Map<string, Set<(params: never) => void>>()

  private constructor(socket: net.Socket) {
    this.#peer = new JsonlPeer(socket, socket, (message) => {
      if (message.id !== undefined) {
        if (message.method === 'vault/request' && this.onVaultRequest) {
          const id = message.id
          void this.onVaultRequest(message.params as VaultRequest).then(
            result => this.#peer.send({ jsonrpc: '2.0', id, result }),
            error => this.#peer.send({ jsonrpc: '2.0', id, error: {
              code: 'vault_error', message: error instanceof Error ? error.message : 'Vault request failed.',
            } })
          )
          return
        }
        this.#peer.send({ jsonrpc: '2.0', id: message.id, error: { code: 'invalid_request', message: 'Clients take no requests.' } })
        return
      }
      for (const listener of this.#listeners.get(message.method) ?? []) listener(message.params as never)
    })
  }

  static async connect(socketPath: string): Promise<AppServerClient> {
    const socket = await new Promise<net.Socket>((resolve, reject) => {
      const connection = net.connect(socketPath)
      connection.once('connect', () => {
        connection.off('error', reject)
        resolve(connection)
      })
      connection.once('error', reject)
    })
    return new AppServerClient(socket)
  }

  get closed() {
    return this.#peer.closed
  }

  onClose(listener: () => void): () => void {
    return this.#peer.onClose(listener)
  }

  close() {
    this.#peer.close()
  }

  /** A daemon method (protocol.ts); errors reject. */
  request<M extends AppServerDaemonMethod>(method: M, params: DaemonParams<M>): Promise<DaemonResult<M>> {
    return this.#peer.request<DaemonResult<M>>(method, params)
  }

  /** An Agent Protocol request; errors reject with JsonRpcRequestError. */
  agentRequest<T = unknown>(method: string, params: unknown): Promise<T> {
    return this.#peer.request<T>(method, params)
  }

  /** An Agent Protocol request whose response envelope (result or error) is returned as is. */
  agentCall(method: string, params: unknown): Promise<JsonRpcResponse> {
    return this.#peer.call(method, params)
  }

  notify(method: string, params?: unknown) {
    this.#peer.notify(method, params)
  }

  on<N extends AppServerDaemonNotification>(method: N, listener: (params: AppServerDaemonNotifications[N]) => void) {
    const listeners = this.#listeners.get(method) ?? new Set()
    listeners.add(listener as (params: never) => void)
    this.#listeners.set(method, listeners)
    return () => {
      listeners.delete(listener as (params: never) => void)
    }
  }

  /**
   * Streams a thread's events from `cursor` until `signal` aborts (resolves
   * 'connection-closed' only if the daemon went away first) or the daemon
   * ends it: its runtime restarted ('runtime-restarted') or stopped
   * ('runtime-stopped'), or it is shutting down ('daemon-shutdown'). A failed
   * watch rejects.
   */
  async watchEvents(input: {
    threadId: string
    cursor?: string
    signal: AbortSignal
    onEvents(batch: { cursor: string; events: AgentProtocolEvent[] }): void
  }): Promise<WatchOutcome> {
    const watchId = randomUUID()
    let finish!: (outcome: WatchOutcome | Error) => void
    const done = new Promise<WatchOutcome | Error>((resolve) => {
      finish = resolve
    })
    const offBatch = this.on('events/watch-batch', (params) => {
      if (params.watchId === watchId) input.onEvents({ cursor: params.cursor, events: params.events })
    })
    const offEnded = this.on('events/watch-ended', (params) => {
      if (params.watchId !== watchId) return
      finish(params.reason === 'failed' ? new Error(params.error ?? 'Event watch failed.') : params.reason)
    })
    const onAbort = () => finish('connection-closed')
    input.signal.addEventListener('abort', onAbort, { once: true })
    const offClose = this.onClose(() => finish('connection-closed'))
    try {
      await this.request('events/watch', {
        watchId,
        threadId: input.threadId,
        ...(input.cursor ? { cursor: input.cursor } : {}),
      })
      const outcome = await done
      if (outcome instanceof Error) throw outcome
      return outcome
    } finally {
      offBatch()
      offEnded()
      offClose()
      input.signal.removeEventListener('abort', onAbort)
      if (input.signal.aborted && !this.closed) {
        void this.request('events/unwatch', { watchId }).catch(() => undefined)
      }
    }
  }
}

export type AppServerLaunch = {
  command: string
  args: string[]
  env: NodeJS.ProcessEnv
}

/**
 * Connects to the daemon on `socketPath`, starting it detached first when
 * nothing answers there. The daemon outlives whoever started it. A daemon of
 * another build is always stopped and replaced, even with turns running: the
 * app and its daemon must run the same build (an update ends running turns).
 */
export async function connectOrStartAppServer(input: {
  socketPath: string
  logFile: string
  launch: () => AppServerLaunch
  version: string
  startupTimeoutMs?: number
}): Promise<AppServerClient> {
  assertSocketPathFits(input.socketPath)
  // Nothing answering is fine: start one (the daemon removes a socket left by a crash).
  const running = await AppServerClient.connect(input.socketPath).catch(() => null)
  if (running && (await keepRunningDaemon(running, input.version))) return running
  await startDetachedAppServer(input)
  return await AppServerClient.connect(input.socketPath)
}

async function keepRunningDaemon(client: AppServerClient, version: string) {
  const status = await client.request('daemon/status', {}).catch(error => {
    if (client.closed) return null
    throw error
  })
  if (!status) return false
  if (status.draining) {
    if (await shutdownAppServerDaemon(client)) return false
    client.close()
    throw new Error(`The noop app-server (pid ${status.pid}) is still shutting down.`)
  }
  if (status.version === version) return true
  console.error(`[app-server] replacing the daemon (pid ${status.pid}) of build ${status.version} with build ${version}`)
  await stopDaemon(client, status.pid)
  return false
}

/**
 * Stops the daemon for sure: asks it to shut down and kills it when it has not
 * closed in time. `client` is a connection to it when the caller has one;
 * otherwise this connects to `socketPath`, and does nothing when no daemon
 * answers (it never starts one).
 */
export async function stopAppServerDaemon(socketPath: string, client?: AppServerClient | null) {
  const target = client ?? (await AppServerClient.connect(socketPath).catch(() => null))
  if (!target) return
  const { pid } = await target.request('daemon/status', {})
  await stopDaemon(target, pid)
}

async function stopDaemon(client: AppServerClient, pid: number) {
  if (await shutdownAppServerDaemon(client)) return
  console.error(`[app-server] the daemon (pid ${pid}) did not stop in time; killing it`)
  try {
    process.kill(pid, 'SIGKILL')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ESRCH') return
    throw error
  }
  // Wait for the process to be gone so its files (the app binary on Windows) are released.
  const deadline = Date.now() + 5_000
  while (Date.now() < deadline) {
    try {
      process.kill(pid, 0)
    } catch {
      return
    }
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  throw new Error(`The noop app-server (pid ${pid}) is still running after being killed.`)
}

/**
 * Asks the daemon to shut down and waits until it closes this connection,
 * which it does after releasing its socket and state lock. False when it
 * took longer than `timeoutMs`.
 */
export async function shutdownAppServerDaemon(client: AppServerClient, timeoutMs = SHUTDOWN_WAIT_MS): Promise<boolean> {
  const closed = new Promise<true>((resolve) => client.onClose(() => resolve(true)))
  void client.request('daemon/shutdown', {}).catch(() => undefined)
  let timer: NodeJS.Timeout | undefined
  const timedOut = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), timeoutMs)
  })
  const stopped = await Promise.race([closed, timedOut])
  clearTimeout(timer)
  return stopped
}

/** Unix socket paths fit in sockaddr_un.sun_path (104 bytes on macOS, 108 on Linux, NUL included). */
export function assertSocketPathFits(socketPath: string) {
  if (process.platform === 'win32') return
  const limit = process.platform === 'linux' ? 107 : 103
  if (Buffer.byteLength(socketPath) > limit) {
    throw new Error(`The app-server socket path is too long for a unix socket (over ${limit} bytes): ${socketPath}`)
  }
}

async function startDetachedAppServer(input: {
  socketPath: string
  logFile: string
  launch: () => AppServerLaunch
  startupTimeoutMs?: number
}) {
  await mkdir(path.dirname(input.logFile), { recursive: true, mode: 0o700 })
  const log = await open(input.logFile, 'a', 0o600)
  const launch = input.launch()
  const child = spawn(launch.command, launch.args, {
    env: launch.env,
    detached: true,
    stdio: ['ignore', log.fd, log.fd],
  })
  await log.close()
  let exited: { code: number | null; signal: NodeJS.Signals | null } | null = null
  child.once('exit', (code, signal) => {
    exited = { code, signal }
  })
  child.unref()
  const deadline = Date.now() + (input.startupTimeoutMs ?? 30_000)
  while (Date.now() < deadline) {
    if (await socketAnswers(input.socketPath)) return
    if (exited) {
      // Another start won the race and is serving: fine.
      if (await socketAnswers(input.socketPath)) return
      const { code, signal } = exited as { code: number | null; signal: NodeJS.Signals | null }
      throw new Error(
        `noop app-server exited during startup (code=${String(code)} signal=${String(signal)}).${await logTail(input.logFile)}`
      )
    }
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  throw new Error(`noop app-server did not start listening on ${input.socketPath} in time.${await logTail(input.logFile)}`)
}

/** Whether a daemon answers on the socket (a leftover socket file from a crash does not). */
export function socketAnswers(socketPath: string) {
  return new Promise<boolean>((resolve) => {
    const socket = net.connect(socketPath)
    socket.once('connect', () => {
      socket.destroy()
      resolve(true)
    })
    socket.once('error', () => resolve(false))
  })
}

async function logTail(logFile: string) {
  const text = await readFile(logFile, 'utf8').catch(() => '')
  const tail = text.trim().split('\n').slice(-5).join('\n')
  return tail ? `\n${tail}` : ''
}

/**
 * Desktop's one link to the daemon: connects (starting the daemon if needed),
 * runs `onConnected` for each new connection, and reconnects the same way
 * when the daemon goes away, until close().
 */
export class AppServerConnection {
  #client: Promise<AppServerClient>
  #connected: AppServerClient | null = null
  #closed = false

  constructor(
    private readonly options: {
      connect: () => Promise<AppServerClient>
      onConnected: (client: AppServerClient, reconnect: boolean) => Promise<void>
      onError?: (error: unknown) => void
    }
  ) {
    this.#client = this.#open(false)
  }

  /** The live client, waiting for a (re)connect in flight; a failed connect is retried here, once for all callers. */
  client(): Promise<AppServerClient> {
    const current = this.#client
    return current.catch(() => {
      if (this.#closed) throw new Error('App Server connection closed.')
      if (this.#client === current) this.#client = this.#open(true)
      return this.#client
    })
  }

  /** The client of a finished connect that is still open; never waits for, or starts, a connect. */
  connected(): AppServerClient | null {
    return this.#connected && !this.#connected.closed ? this.#connected : null
  }

  close() {
    this.stopReconnecting()
    void this.#client.then((client) => client.close()).catch(() => undefined)
  }

  /** The daemon is about to go away on purpose (app quit): do not start another. */
  stopReconnecting() {
    this.#closed = true
  }

  #open(reconnect: boolean): Promise<AppServerClient> {
    return (async () => {
      const client = await this.options.connect()
      try {
        await this.options.onConnected(client, reconnect)
      } catch (error) {
        client.close()
        throw error
      }
      this.#connected = client
      // A daemon that went away during onConnected fires this at once.
      client.onClose(() => {
        if (this.#connected === client) this.#connected = null
        if (this.#closed) return
        this.#client = this.#open(true)
        this.#client.catch((error) => this.options.onError?.(error))
      })
      return client
    })()
  }
}
