import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import QRCode from 'qrcode'
import nacl from 'tweetnacl'
import { WebSocketServer, type RawData, type WebSocket } from 'ws'
import {
  isFileMissing,
  writePrivate,
  type SafeStorage
} from '../account-registry-store'
import {
  buildMobileE2EEV2Ready,
  decodeCanonicalBase64,
  deriveMobileE2EEV2KeySchedule,
  encodeBase64,
  encodeMobileE2EEV2Transcript,
  openMobileE2EEV2Frame,
  parseMobileE2EEV2Hello,
  sealMobileE2EEV2Frame,
  type MobileE2EEPayloadKind,
  type MobileE2EEV2KeySchedule
} from './mobile-e2ee-v2'
import type {
  MobileCompanionDevice,
  MobileCompanionPairingOffer,
  MobileCompanionStatus
} from './mobile-companion-types'

export const MOBILE_COMPANION_DEFAULT_PORT = 6769
const OFFER_TTL_MS = 10 * 60 * 1000
const LAST_SEEN_PERSIST_MS = 60 * 1000
// Old hosts answer a hello they cannot read with 4001; the phone also reads it as an auth refusal.
const UNAUTHORIZED_CLOSE_CODE = 4001

export type MobileCompanionProject = {
  projectId: string
  root: string
  branch: string | null
}

export type MobileRpcStream = {
  /** Sends `{id, ok: true, streaming: true, result}`. */
  emit: (result: unknown) => void
  /** Sends the terminal `{type: 'end'}` stream event. */
  end: () => void
}

export type MobileRpcContext = {
  deviceId: string
  requestId: string
  /** Switches this request to streaming: the handler's return value is then not sent. */
  stream: () => MobileRpcStream
  /** Runs when the socket closes. */
  onClose: (cleanup: () => void) => void
}

export type MobileRpcHandler = (
  params: unknown,
  context: MobileRpcContext
) => unknown | Promise<unknown>

export class MobileRpcError extends Error {
  constructor(
    readonly code: string,
    message: string
  ) {
    super(message)
  }
}

export type MobileCompanionServerOptions = {
  hostKeyPath: string
  devicesPath: string
  safeStorage: SafeStorage
  appVersion: string
  listProjects: () => Promise<MobileCompanionProject[]>
  onChange?: (status: MobileCompanionStatus) => void
  /** Defaults to 6769; 0 asks the OS for a port. */
  port?: number
  /** Defaults to the first LAN IPv4 address (see selectLanAddress). */
  getLanAddress?: () => string | null
  platform?: NodeJS.Platform
  now?: () => number
}

type StoredDevice = MobileCompanionDevice & { tokenHash: string }
type PendingOffer = { token: string; expiresAt: number; offer: MobileCompanionPairingOffer }
type Connection = { socket: WebSocket; deviceId: string | null }

export class MobileCompanionServer {
  readonly #options: MobileCompanionServerOptions
  readonly #methods = new Map<string, MobileRpcHandler>()
  readonly #connections = new Set<Connection>()
  readonly #worktreeProjects = new Map<string, string>()
  #devices: StoredDevice[] = []
  #pending: PendingOffer | null = null
  #hostKey: nacl.BoxKeyPair | null = null
  #server: WebSocketServer | null = null
  #listening: { host: string; port: number } | null = null

  constructor(options: MobileCompanionServerOptions) {
    this.#options = options
    this.#registerBuiltInMethods()
  }

  registerMethod(name: string, handler: MobileRpcHandler): void {
    this.#methods.set(name, handler)
  }

  /** Loads paired devices and starts listening only when at least one exists. */
  async initialize(): Promise<void> {
    this.#devices = await this.#readDevices()
    if (this.#devices.length > 0) {
      await this.start()
    }
  }

  async start(): Promise<void> {
    if (this.#server) return
    await this.#loadHostKey()
    const preferredPort = this.#options.port ?? MOBILE_COMPANION_DEFAULT_PORT
    let server: WebSocketServer
    try {
      server = await listen(preferredPort)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw error
      server = await listen(0)
    }
    server.on('connection', (socket) => this.#handleConnection(socket))
    const address = server.address()
    this.#server = server
    this.#listening =
      typeof address === 'object' && address
        ? { host: address.address, port: address.port }
        : null
    this.#publish()
  }

  async stop(): Promise<void> {
    const server = this.#server
    if (!server) return
    this.#server = null
    this.#listening = null
    for (const connection of this.#connections) connection.socket.terminate()
    this.#connections.clear()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }

  async createPairingOffer(): Promise<MobileCompanionPairingOffer> {
    await this.start()
    const host = (this.#options.getLanAddress ?? selectLanAddress)()
    if (!host || !this.#listening) {
      throw new Error('No local network address is available for pairing.')
    }
    const token = randomBytes(32).toString('hex')
    const endpoint = `ws://${host}:${this.#listening.port}`
    const code = Buffer.from(
      JSON.stringify({
        v: 2,
        endpoint,
        deviceToken: token,
        publicKeyB64: encodeBase64(this.#hostKey!.publicKey)
      }),
      'utf8'
    ).toString('base64url')
    const deepLink = `noop://pair?code=${code}`
    const offer: MobileCompanionPairingOffer = {
      deepLink,
      qrDataUrl: await QRCode.toDataURL(deepLink),
      endpoint,
      expiresAt: this.#now() + OFFER_TTL_MS
    }
    this.#pending = { token, expiresAt: offer.expiresAt, offer }
    this.#publish()
    return offer
  }

  async removeDevice(deviceId: string): Promise<void> {
    this.#devices = this.#devices.filter((device) => device.deviceId !== deviceId)
    await this.#writeDevices()
    for (const connection of this.#connections) {
      if (connection.deviceId === deviceId) {
        connection.socket.close(UNAUTHORIZED_CLOSE_CODE, 'device removed')
      }
    }
    this.#publish()
  }

  getStatus(): MobileCompanionStatus {
    const pending =
      this.#pending && this.#pending.expiresAt > this.#now() ? this.#pending.offer : null
    return {
      listening: this.#listening,
      pendingOffer: pending,
      devices: this.#devices.map(({ deviceId, name, pairedAt, lastSeenAt }) => ({
        deviceId,
        name,
        pairedAt,
        lastSeenAt
      }))
    }
  }

  #handleConnection(socket: WebSocket): void {
    const connection: Connection = { socket, deviceId: null }
    this.#connections.add(connection)
    const cleanups: (() => void)[] = []
    let stage: 'hello' | 'auth' | 'ready' = 'hello'
    let schedule: MobileE2EEV2KeySchedule | null = null
    let inboundCounter = 0n
    let outboundCounter = 0n
    let queue = Promise.resolve()

    const seal = (payload: Uint8Array, kind: MobileE2EEPayloadKind) => {
      const frame = sealMobileE2EEV2Frame({
        payload,
        key: schedule!.desktopToMobileKey,
        sessionId: schedule!.sessionId,
        direction: 'desktop-to-mobile',
        payloadKind: kind,
        counter: outboundCounter
      })
      outboundCounter++
      return frame
    }
    const sendText = (value: unknown) => {
      if (socket.readyState !== socket.OPEN) return
      const frame = seal(Buffer.from(JSON.stringify(value), 'utf8'), 'text')
      socket.send(encodeBase64(frame))
    }
    const open = (data: RawData, isBinary: boolean): string | null => {
      const bytes = isBinary
        ? toBuffer(data)
        : decodeCanonicalBase64(toBuffer(data).toString('utf8'))
      if (!bytes) return null
      const plaintext = openMobileE2EEV2Frame({
        frame: bytes,
        key: schedule!.mobileToDesktopKey,
        sessionId: schedule!.sessionId,
        direction: 'mobile-to-desktop',
        payloadKind: isBinary ? 'binary' : 'text',
        counter: inboundCounter
      })
      if (!plaintext) return null
      inboundCounter++
      // Binary payloads carry nothing this server reads yet; they only advance the counter.
      return isBinary ? '' : Buffer.from(plaintext).toString('utf8')
    }
    const refuse = (message: string) => {
      if (schedule) sendText({ type: 'e2ee_error', message })
      socket.close(UNAUTHORIZED_CLOSE_CODE, message)
    }

    const handleMessage = async (data: RawData, isBinary: boolean) => {
      if (socket.readyState !== socket.OPEN) return
      if (stage === 'hello') {
        const parsed = isBinary ? null : parseMobileE2EEV2Hello(parseJson(toBuffer(data).toString('utf8')))
        if (!parsed) {
          socket.close(UNAUTHORIZED_CLOSE_CODE, 'unsupported hello')
          return
        }
        const hostKey = this.#hostKey!
        const desktopNonce = nacl.randomBytes(32)
        const ready = buildMobileE2EEV2Ready(parsed.hello, hostKey.publicKey, desktopNonce)
        schedule = deriveMobileE2EEV2KeySchedule({
          sharedSecret: nacl.box.before(parsed.clientPublicKey, hostKey.secretKey),
          transcript: encodeMobileE2EEV2Transcript({
            hello: parsed.hello,
            ready,
            clientPublicKey: parsed.clientPublicKey,
            desktopPublicKey: hostKey.publicKey,
            clientNonce: parsed.clientNonce,
            desktopNonce
          }),
          clientNonce: parsed.clientNonce,
          desktopNonce
        })
        stage = 'auth'
        socket.send(JSON.stringify(ready))
        return
      }

      const plaintext = open(data, isBinary)
      if (plaintext === null) {
        refuse('invalid frame')
        return
      }
      if (stage === 'auth') {
        const auth = parseJson(plaintext)
        const transcriptHashB64 = encodeBase64(schedule!.transcriptHash)
        if (
          !isRecord(auth) ||
          auth.type !== 'e2ee_auth' ||
          auth.v !== 2 ||
          auth.transcriptHashB64 !== transcriptHashB64 ||
          typeof auth.deviceToken !== 'string'
        ) {
          refuse('invalid auth')
          return
        }
        const deviceId = await this.#authenticate(auth.deviceToken)
        if (!deviceId) {
          refuse('unauthorized')
          return
        }
        connection.deviceId = deviceId
        stage = 'ready'
        sendText({ type: 'e2ee_authenticated', v: 2, transcriptHashB64 })
        return
      }
      if (isBinary) return
      void this.#dispatch(parseJson(plaintext), connection, sendText, cleanups)
    }

    socket.on('message', (data, isBinary) => {
      queue = queue.then(() => handleMessage(data, isBinary)).catch((error) => {
        console.error('[mobile-companion] message failed', error)
        socket.close(1011, 'internal error')
      })
    })
    socket.on('close', () => {
      this.#connections.delete(connection)
      for (const cleanup of cleanups.splice(0)) {
        try {
          cleanup()
        } catch (error) {
          console.error('[mobile-companion] close cleanup failed', error)
        }
      }
    })
    socket.on('error', () => undefined)
  }

  async #dispatch(
    request: unknown,
    connection: Connection,
    sendText: (value: unknown) => void,
    cleanups: (() => void)[]
  ): Promise<void> {
    if (!isRecord(request) || typeof request.id !== 'string') return
    const id = request.id
    const fail = (code: string, message: string) =>
      sendText({ id, ok: false, error: { code, message } })
    if (
      typeof request.deviceToken !== 'string' ||
      this.#deviceIdForToken(request.deviceToken) !== connection.deviceId
    ) {
      fail('unauthorized', 'Device is not paired with this desktop.')
      return
    }
    this.#noteSeen(connection.deviceId)
    const handler = typeof request.method === 'string' ? this.#methods.get(request.method) : undefined
    if (!handler) {
      fail('method_not_found', `Unknown method: ${String(request.method)}`)
      return
    }
    let streaming = false
    const context: MobileRpcContext = {
      deviceId: connection.deviceId!,
      requestId: id,
      stream: () => {
        streaming = true
        return {
          emit: (result) => sendText({ id, ok: true, streaming: true, result }),
          end: () => sendText({ id, ok: true, streaming: true, result: { type: 'end' } })
        }
      },
      onClose: (cleanup) => {
        cleanups.push(cleanup)
      }
    }
    try {
      const result = await handler(request.params, context)
      if (!streaming) sendText({ id, ok: true, result: result ?? null })
    } catch (error) {
      if (error instanceof MobileRpcError) {
        fail(error.code, error.message)
      } else {
        fail('internal_error', error instanceof Error ? error.message : String(error))
      }
    }
  }

  async #authenticate(token: string): Promise<string | null> {
    const existing = this.#deviceIdForToken(token)
    const pending = this.#pending
    let device = existing
      ? this.#devices.find((entry) => entry.deviceId === existing)!
      : null
    if (!device && pending && pending.expiresAt > this.#now() && pending.token === token) {
      device = {
        deviceId: randomUUID(),
        name: 'Phone',
        pairedAt: new Date(this.#now()).toISOString(),
        lastSeenAt: null,
        tokenHash: hashToken(token)
      }
      this.#devices.push(device)
      this.#pending = null
    }
    if (!device) return null
    device.lastSeenAt = new Date(this.#now()).toISOString()
    await this.#writeDevices()
    this.#publish()
    return device.deviceId
  }

  /** Restamps a device's lastSeenAt on RPC activity, persisting at most once a minute. */
  #noteSeen(deviceId: string | null): void {
    const device = this.#devices.find((entry) => entry.deviceId === deviceId)
    if (!device) return
    const now = this.#now()
    if (device.lastSeenAt && now - Date.parse(device.lastSeenAt) < LAST_SEEN_PERSIST_MS) return
    device.lastSeenAt = new Date(now).toISOString()
    this.#writeDevices().catch((error) =>
      console.error('[mobile-companion] lastSeenAt write failed', error)
    )
    this.#publish()
  }

  #deviceIdForToken(token: string): string | null {
    const tokenHash = hashToken(token)
    return this.#devices.find((device) => device.tokenHash === tokenHash)?.deviceId ?? null
  }

  #registerBuiltInMethods(): void {
    const status = () => ({
      protocolVersion: 3,
      minCompatibleMobileVersion: 2,
      appVersion: this.#options.appVersion,
      capabilities: [],
      hostPlatform: this.#options.platform ?? process.platform,
      machineName: os.hostname()
    })
    this.registerMethod('status.get', status)
    this.registerMethod('runtime.clientCapabilities.update', () => ({}))
    this.registerMethod('repo.list', async () => ({
      repos: (await this.#options.listProjects()).map((project) => ({
        id: project.projectId,
        path: project.root,
        displayName: path.basename(project.root),
        badgeColor: '#737373',
        addedAt: 0,
        connectionId: null
      }))
    }))
    this.registerMethod('worktree.ps', async () => {
      const rows = await this.#worktreeRows()
      return {
        worktrees: rows,
        totalCount: rows.length,
        truncated: false,
        snapshotId: createHash('sha256').update(JSON.stringify(rows)).digest('hex').slice(0, 32)
      }
    })
  }

  /** Maps a phone worktree selector (`id:<repoId>::<path>`) back to its Noop project. */
  async resolveWorktree(
    selector: unknown
  ): Promise<{ worktreeId: string; projectId: string } | null> {
    if (typeof selector !== 'string') return null
    const worktreeId = selector.startsWith('id:') ? selector.slice(3) : selector
    if (!this.#worktreeProjects.has(worktreeId)) await this.#worktreeRows()
    const projectId = this.#worktreeProjects.get(worktreeId)
    return projectId ? { worktreeId, projectId } : null
  }

  /** Each listed Noop project's phone worktree id (as worktree.ps returns it), by project id. */
  async worktreeIdsByProject(): Promise<Map<string, string>> {
    return new Map((await this.#worktreeRows()).map((row) => [row.repoId, row.worktreeId]))
  }

  // The phone protocol lists "worktrees"; each Noop project is one, its main one.
  // The phone requires `worktreeId` to read `<repoId>::<path>`, and its chat view needs the
  // repo whose id is that prefix (repo.list) to have no connectionId.
  async #worktreeRows() {
    const projects = await this.#options.listProjects()
    const rows = projects.map((project) => {
      const repo = path.basename(project.root)
      return {
        repoId: project.projectId,
        repo,
        liveTerminalCount: 0,
        hasAttachedPty: false,
        unread: false,
        isPinned: false,
        linkedPR: null,
        worktreeId: `${project.projectId}::${project.root}`,
        projectId: project.projectId,
        branch: project.branch ?? '',
        displayName: repo,
        path: project.root,
        isMainWorktree: true
      }
    })
    for (const { worktreeId, projectId } of rows) this.#worktreeProjects.set(worktreeId, projectId)
    return rows.map(({ projectId: _projectId, ...row }) => row)
  }

  async #loadHostKey(): Promise<void> {
    if (this.#hostKey) return
    const { safeStorage, hostKeyPath } = this.#options
    if (!safeStorage.isEncryptionAvailable()) {
      throw new Error('Secure credential storage is unavailable on this device.')
    }
    let encrypted: Buffer | null = null
    try {
      encrypted = await readFile(hostKeyPath)
    } catch (error) {
      if (!isFileMissing(error)) throw error
    }
    if (encrypted) {
      const parsed = JSON.parse(safeStorage.decryptString(encrypted)) as {
        version?: unknown
        secretKeyB64?: unknown
      }
      const secretKey = parsed.version === 1 ? decodeCanonicalBase64(parsed.secretKeyB64, 32) : null
      if (!secretKey) throw new Error('Mobile companion host key is unreadable.')
      this.#hostKey = nacl.box.keyPair.fromSecretKey(secretKey)
      return
    }
    const keyPair = nacl.box.keyPair()
    await writePrivate(
      hostKeyPath,
      safeStorage.encryptString(
        JSON.stringify({ version: 1, secretKeyB64: encodeBase64(keyPair.secretKey) })
      )
    )
    this.#hostKey = keyPair
  }

  async #readDevices(): Promise<StoredDevice[]> {
    let raw: string
    try {
      raw = await readFile(this.#options.devicesPath, 'utf8')
    } catch (error) {
      if (isFileMissing(error)) return []
      throw error
    }
    const parsed = JSON.parse(raw) as { version?: unknown; devices?: unknown }
    return parsed.version === 1 && Array.isArray(parsed.devices)
      ? (parsed.devices as StoredDevice[])
      : []
  }

  async #writeDevices(): Promise<void> {
    await writePrivate(
      this.#options.devicesPath,
      `${JSON.stringify({ version: 1, devices: this.#devices }, null, 2)}\n`
    )
  }

  #publish(): void {
    this.#options.onChange?.(this.getStatus())
  }

  #now(): number {
    return (this.#options.now ?? Date.now)()
  }
}

/** First non-internal IPv4: RFC1918 first, then CGNAT/Tailscale (100.64.0.0/10); skips virtual interfaces. */
export function selectLanAddress(
  interfaces: NodeJS.Dict<os.NetworkInterfaceInfo[]> = os.networkInterfaces()
): string | null {
  const candidates: string[] = []
  for (const [name, entries] of Object.entries(interfaces)) {
    for (const entry of entries ?? []) {
      if (entry.family !== 'IPv4' || entry.internal) continue
      const cgnat = isCgnat(entry.address)
      if (/^(docker|br-|vmnet|vboxnet|awdl|llw|bridge)/.test(name)) continue
      if (name.startsWith('utun') && !cgnat) continue
      candidates.push(entry.address)
    }
  }
  return candidates.find(isPrivate) ?? candidates.find(isCgnat) ?? null
}

function isPrivate(address: string): boolean {
  const [a, b] = address.split('.').map(Number) as [number, number]
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)
}

function isCgnat(address: string): boolean {
  const [a, b] = address.split('.').map(Number) as [number, number]
  return a === 100 && b >= 64 && b <= 127
}

function listen(port: number): Promise<WebSocketServer> {
  return new Promise((resolve, reject) => {
    const server = new WebSocketServer({ host: '0.0.0.0', port })
    server.once('listening', () => {
      server.off('error', reject)
      server.on('error', (error) => console.error('[mobile-companion] server error', error))
      resolve(server)
    })
    server.once('error', reject)
  })
}

function hashToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex')
}

function toBuffer(data: RawData): Buffer {
  if (Buffer.isBuffer(data)) return data
  if (Array.isArray(data)) return Buffer.concat(data)
  return Buffer.from(data)
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
