import { Duplex } from 'node:stream'
import {
  DEFAULT_RUNTIME_PROTOCOL_LIMITS,
  RuntimeProtocolError,
  runtimeProtocolError,
  validateRuntimeProtocolEnvelope,
  validateRuntimeProtocolMethodResult,
  type RuntimeProtocolErrorReason,
  type RuntimeProtocolPeer,
} from './protocol/method-registry.js'

export const RUNTIME_WEBSOCKET_PROTOCOL = 'noop-runtime.v1'

export type RuntimeWireRequest = {
  jsonrpc: '2.0'
  id: string | number
  method: string
  params?: unknown
}

export type RuntimeWireNotification = {
  jsonrpc: '2.0'
  method: string
  params?: unknown
}

export type RuntimeWireResponse =
  | {
      jsonrpc: '2.0'
      id: string | number
      result: unknown
      error?: never
    }
  | {
      jsonrpc: '2.0'
      id: string | number | null
      result?: never
      error: { code: number; message: string; data: { reason: string } }
    }

export class RuntimeWireError extends Error {
  readonly code: number
  readonly data: {
    reason: RuntimeProtocolErrorReason
    expectedSequence?: number
    retryAfterMs?: number
    supportedProtocolVersions?: string[]
  }

  constructor(
    reason: RuntimeProtocolErrorReason,
    message: string,
    data: Omit<RuntimeWireError['data'], 'reason'> = {}
  ) {
    super(message)
    this.name = 'RuntimeWireError'
    const error = runtimeProtocolError(reason, message)
    this.code = error.code
    this.data = { ...error.data, ...data }
  }
}

type RequestHandler = (
  params: unknown,
  method: string
) => Promise<unknown> | unknown
type NotificationHandler = (
  params: unknown,
  method: string
) => Promise<void> | void

export type RuntimePeerOptions = {
  queueCapacity: number
  requestTimeoutMs: number
  maxFrameBytes?: number
  maxJsonNestingDepth?: number
  protocolPeer: RuntimeProtocolPeer
}

export class RuntimeJsonlPeer {
  readonly #pending = new Map<
    string,
    {
      resolve(value: unknown): void
      reject(error: Error): void
      timeout: NodeJS.Timeout
      method: string
    }
  >()
  #requestHandler: RequestHandler = (_params, method) => {
    throw new Error(`runtime_method_not_found: ${method}`)
  }
  #notificationHandler: NotificationHandler = () => undefined
  #buffer = ''
  #closed = false
  #nextId = 1
  #queuedWrites = 0
  #activeInboundRequests = 0

  constructor(
    private readonly socket: Duplex,
    private readonly options: RuntimePeerOptions
  ) {
    socket.setEncoding('utf8')
    socket.on('data', (chunk: string) => this.#acceptChunk(chunk))
    socket.once('close', () => this.close())
    socket.once('error', (error) => this.close(error))
  }

  onRequest(handler: RequestHandler) {
    this.#requestHandler = handler
  }

  onNotification(handler: NotificationHandler) {
    this.#notificationHandler = handler
  }

  request(method: string, params?: unknown): Promise<unknown> {
    if (this.#closed) return Promise.reject(closedError())
    if (this.#pending.size >= this.options.queueCapacity) {
      return Promise.reject(
        new RuntimeWireError(
          'overloaded',
          `Pending request capacity ${this.options.queueCapacity} reached.`
        )
      )
    }
    const id = this.#nextId++
    const envelope =
      params === undefined
        ? { jsonrpc: '2.0' as const, id, method }
        : { jsonrpc: '2.0' as const, id, method, params }
    const validation = this.#validateOutgoingEnvelope(envelope)
    if (!validation.ok) return Promise.reject(wireErrorFromProtocol(validation.error))
    const key = requestKey(id)
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.#pending.delete(key)
        reject(
          new RuntimeWireError(
            'runtime_unavailable',
            `Request ${id} timed out after ${this.options.requestTimeoutMs}ms.`
          )
        )
      }, this.options.requestTimeoutMs)
      this.#pending.set(key, { resolve, reject, timeout, method })
      this.#write(envelope).catch((error) => {
          const pending = this.#pending.get(key)
          if (!pending) return
          clearTimeout(pending.timeout)
          this.#pending.delete(key)
          pending.reject(error as Error)
        })
    })
  }

  notify(method: string, params?: unknown): Promise<void> {
    const envelope =
      params === undefined
        ? { jsonrpc: '2.0' as const, method }
        : { jsonrpc: '2.0' as const, method, params }
    const validation = this.#validateOutgoingEnvelope(envelope)
    if (!validation.ok) return Promise.reject(wireErrorFromProtocol(validation.error))
    return this.#write(envelope)
  }

  close(error: Error = closedError()) {
    if (this.#closed) return
    this.#closed = true
    for (const pending of this.#pending.values()) {
      clearTimeout(pending.timeout)
      pending.reject(error)
    }
    this.#pending.clear()
    if (!this.socket.destroyed) this.socket.destroy()
  }

  async #write(message: Record<string, unknown> | Record<string, unknown>[]): Promise<void> {
    if (this.#closed || this.socket.destroyed) throw closedError()
    const frame = `${JSON.stringify(message)}\n`
    if (
      Buffer.byteLength(frame, 'utf8') >
      (this.options.maxFrameBytes ??
        DEFAULT_RUNTIME_PROTOCOL_LIMITS.maxFrameBytes)
    ) {
      throw new RuntimeWireError(
        'invalid_request',
        'Runtime JSONL frame is too large.'
      )
    }
    const depth = jsonDepth(message)
    const depthLimit =
      this.options.maxJsonNestingDepth ??
      DEFAULT_RUNTIME_PROTOCOL_LIMITS.maxJsonNestingDepth
    if (depth > depthLimit) {
      throw new RuntimeWireError(
        'invalid_request',
        `Runtime JSONL frame nesting depth ${depth} exceeds ${depthLimit}.`
      )
    }
    if (this.#queuedWrites >= this.options.queueCapacity) {
      throw new RuntimeWireError(
        'overloaded',
        `Writer queue capacity ${this.options.queueCapacity} reached.`
      )
    }
    this.#queuedWrites += 1
    try {
      await new Promise<void>((resolve, reject) => {
        this.socket.write(frame, (error) => {
          if (error) reject(error)
          else resolve()
        })
      })
    } finally {
      this.#queuedWrites -= 1
    }
  }

  #acceptChunk(chunk: string) {
    this.#buffer += chunk
    while (true) {
      const newline = this.#buffer.indexOf('\n')
      if (newline < 0) break
      const line = this.#buffer.slice(0, newline)
      this.#buffer = this.#buffer.slice(newline + 1)
      if (line.length === 0) continue
      if (
        Buffer.byteLength(line, 'utf8') >
        (this.options.maxFrameBytes ?? 1024 * 1024)
      ) {
        this.close(
          new RuntimeWireError(
            'invalid_request',
            'Runtime JSONL frame is too large.'
          )
        )
        return
      }
      let message: unknown
      try {
        message = JSON.parse(line) as unknown
      } catch {
        void this.#writeProtocolErrorAndClose(
          runtimeProtocolError(
            'invalid_request',
            'Runtime peer emitted malformed JSONL.'
          )
        )
        return
      }
      if (!isRecord(message) && !Array.isArray(message)) {
        void this.#writeProtocolErrorAndClose(
          runtimeProtocolError(
            'invalid_request',
            'Runtime Protocol envelope must be an object.'
          )
        )
        return
      }
      void this.#route(message).catch((error) => {
        this.close(error instanceof Error ? error : closedError())
      })
    }
    if (
      Buffer.byteLength(this.#buffer, 'utf8') >
        (this.options.maxFrameBytes ?? 1024 * 1024)
    ) {
      this.close(
        new RuntimeWireError(
          'invalid_request',
          'Runtime JSONL frame is too large.'
        )
      )
    }
  }

  async #route(message: Record<string, unknown> | unknown[]) {
    if (Array.isArray(message)) {
      await this.#routeBatch(message)
      return
    }
    if ('method' in message && typeof message.method === 'string') {
      if ('id' in message) {
        const response = await this.#handleIncomingRequest(message)
        if (response) await this.#write(response).catch(() => undefined)
      } else {
        await this.#handleIncomingNotification(message)
      }
      return
    }
    if ('method' in message) {
      await this.#write(
        invalidBatchItemResponse(
          runtimeProtocolError('invalid_request', 'Envelope method must be a string.'),
          safeResponseId(message)
        )
      ).catch(() => undefined)
      return
    }
    if (!('id' in message)) {
      await this.#writeProtocolErrorAndClose(
        runtimeProtocolError(
          'invalid_request',
          'Runtime response is missing id.'
        )
      )
      return
    }
    const responseValidation = validateRuntimeProtocolEnvelope(message)
    if (!responseValidation.ok) {
      await this.#writeProtocolErrorAndClose(responseValidation.error)
      return
    }
    this.#handleIncomingResponse(message)
  }

  async #routeBatch(batch: unknown[]) {
    const batchValidation = this.#validateIncomingBatchBounds(batch)
    if (!batchValidation.ok) {
      await this.#writeProtocolErrorAndClose(batchValidation.error)
      return
    }

    const responses: Record<string, unknown>[] = []
    for (const item of batch) {
      if (!isRecord(item)) {
        responses.push(invalidBatchItemResponse(runtimeProtocolError(
          'invalid_request',
          'Batch item must be an object.'
        )))
        continue
      }
      if ('method' in item && typeof item.method === 'string') {
        const validation = this.#validateIncomingEnvelope(item)
        if (!validation.ok) {
          responses.push(invalidBatchItemResponse(validation.error, safeResponseId(item)))
          continue
        }
        if ('id' in item) {
          const response = await this.#handleIncomingRequest(item)
          if (response) responses.push(response)
        } else {
          await this.#handleIncomingNotification(item)
        }
        continue
      }

      const responseValidation = validateRuntimeProtocolEnvelope(item)
      if (!responseValidation.ok) {
        responses.push(invalidBatchItemResponse(responseValidation.error, safeResponseId(item)))
        continue
      }
      this.#handleIncomingResponse(item)
    }

    if (responses.length > 0) {
      await this.#write(responses).catch(() => undefined)
    }
  }

  async #writeProtocolErrorAndClose(error: ReturnType<typeof runtimeProtocolError>) {
    await this.#write(invalidBatchItemResponse(error)).catch(() => undefined)
    this.close(wireErrorFromProtocol(error))
  }

  async #handleIncomingRequest(
    message: Record<string, unknown>
  ): Promise<Record<string, unknown> | null> {
    const validation = this.#validateIncomingEnvelope(message)
    if (!validation.ok) {
      return isRequestId(message.id)
        ? { jsonrpc: '2.0', id: message.id, error: validation.error }
        : invalidBatchItemResponse(validation.error, safeResponseId(message))
    }
    const id = message.id as string | number
    if (
      this.#activeInboundRequests >=
      Math.min(
        this.options.queueCapacity,
        DEFAULT_RUNTIME_PROTOCOL_LIMITS.maxInFlightRequests
      )
    ) {
      return {
        jsonrpc: '2.0',
        id,
        error: runtimeProtocolError(
          'overloaded',
          'Runtime inbound request capacity reached.'
        ),
      }
    }
    this.#activeInboundRequests += 1
    try {
      const result = await this.#requestHandler(message.params, message.method as string)
      const resultValidation = validateRuntimeProtocolMethodResult(
        message.method as string,
        result
      )
      if (!resultValidation.ok) {
        throw new RuntimeProtocolError(
          resultValidation.error.data.reason,
          resultValidation.error.message
        )
      }
      return { jsonrpc: '2.0', id, result }
    } catch (error) {
      return {
        jsonrpc: '2.0',
        id,
        error: {
          ...errorPayload(error),
        },
      }
    } finally {
      this.#activeInboundRequests -= 1
    }
  }

  async #handleIncomingNotification(message: Record<string, unknown>) {
    const validation = this.#validateIncomingEnvelope(message)
    if (!validation.ok) {
      this.close(wireErrorFromProtocol(validation.error))
      return
    }
    if (
      this.#activeInboundRequests >=
      Math.min(
        this.options.queueCapacity,
        DEFAULT_RUNTIME_PROTOCOL_LIMITS.maxInFlightRequests
      )
    ) {
      this.close(
        new RuntimeWireError(
          'overloaded',
          'Runtime inbound notification capacity reached.'
        )
      )
      return
    }
    this.#activeInboundRequests += 1
    try {
      await this.#notificationHandler(message.params, message.method as string)
    } catch (error) {
      this.close(
        error instanceof RuntimeProtocolError ||
          error instanceof RuntimeWireError
          ? error
          : new RuntimeWireError(
              'runtime_unavailable',
              errorMessage(error)
            )
      )
    } finally {
      this.#activeInboundRequests -= 1
    }
  }

  #handleIncomingResponse(message: Record<string, unknown>) {
    if (!isRequestId(message.id)) return
    const pending = this.#pending.get(
      requestKey(message.id as string | number)
    )
    if (!pending) return
    clearTimeout(pending.timeout)
    this.#pending.delete(requestKey(message.id as string | number))
    if ('error' in message) {
      pending.reject(wireErrorFromProtocol(message.error as ReturnType<typeof runtimeProtocolError>))
      return
    }
    const resultValidation = validateRuntimeProtocolMethodResult(
      pending.method,
      message.result
    )
    if (!resultValidation.ok) {
      pending.reject(wireErrorFromProtocol(resultValidation.error))
      return
    }
    pending.resolve(message.result)
  }

  #validateIncomingBatchBounds(batch: unknown[]) {
    if (batch.length === 0) {
      return {
        ok: false as const,
        error: runtimeProtocolError(
          'invalid_request',
          'JSON-RPC Batch must contain at least one item.'
        ),
      }
    }
    if (batch.length > DEFAULT_RUNTIME_PROTOCOL_LIMITS.maxBatchItems) {
      return {
        ok: false as const,
        error: runtimeProtocolError(
          'invalid_request',
          `JSON-RPC Batch contains more than ${DEFAULT_RUNTIME_PROTOCOL_LIMITS.maxBatchItems} items.`
        ),
      }
    }
    const depth = jsonDepth(batch)
    const limit =
      this.options.maxJsonNestingDepth ??
      DEFAULT_RUNTIME_PROTOCOL_LIMITS.maxJsonNestingDepth
    if (depth > limit) {
      return {
        ok: false as const,
        error: runtimeProtocolError(
          'invalid_request',
          `Runtime Protocol batch nesting depth ${depth} exceeds ${limit}.`
        ),
      }
    }
    return { ok: true as const }
  }

  #validateIncomingEnvelope(message: Record<string, unknown>) {
    return validateRuntimeProtocolEnvelope(message, {
      expectedSender: this.options.protocolPeer === 'worker' ? 'app_server' : 'worker',
      maxJsonNestingDepth:
        this.options.maxJsonNestingDepth ??
        DEFAULT_RUNTIME_PROTOCOL_LIMITS.maxJsonNestingDepth,
    })
  }

  #validateOutgoingEnvelope(message: Record<string, unknown>) {
    return validateRuntimeProtocolEnvelope(message, {
      expectedSender: this.options.protocolPeer,
      maxJsonNestingDepth:
        this.options.maxJsonNestingDepth ??
        DEFAULT_RUNTIME_PROTOCOL_LIMITS.maxJsonNestingDepth,
    })
  }
}

export class RuntimeWebSocketPeer {
  readonly #peer: RuntimeJsonlPeer

  constructor(
    private readonly webSocket: WebSocket,
    options: RuntimePeerOptions
  ) {
    this.#peer = new RuntimeJsonlPeer(
      new RuntimeWebSocketDuplex(webSocket),
      options
    )
  }

  onRequest(handler: RequestHandler) {
    this.#peer.onRequest(handler)
  }

  onNotification(handler: NotificationHandler) {
    this.#peer.onNotification(handler)
  }

  request(method: string, params?: unknown) {
    return this.#peer.request(method, params)
  }

  notify(method: string, params?: unknown) {
    return this.#peer.notify(method, params)
  }

  onClose(listener: () => void) {
    this.webSocket.addEventListener('close', listener, { once: true })
  }

  close(error?: Error) {
    this.#peer.close(error)
  }
}

export async function connectRuntimeWebSocketPeer(options: {
  endpoint: string
  peer: RuntimePeerOptions
  allowInsecureWebSocket?: boolean
  createWebSocket?: (
    endpoint: string,
    protocols: string[]
  ) => WebSocket
}) {
  const endpoint = validateRuntimeWebSocketEndpoint(
    options.endpoint,
    options.allowInsecureWebSocket === true
  )
  const webSocket = options.createWebSocket
    ? options.createWebSocket(endpoint.href, [RUNTIME_WEBSOCKET_PROTOCOL])
    : new WebSocket(endpoint, [RUNTIME_WEBSOCKET_PROTOCOL])
  await new Promise<void>((resolve, reject) => {
    const opened = () => {
      cleanup()
      resolve()
    }
    const failed = (event: Event) => {
      cleanup()
      const detail = runtimeWebSocketErrorDetail(event)
      reject(
        new RuntimeWireError(
          'runtime_unavailable',
          `Runtime WebSocket connection to ${endpoint.origin} failed${detail ? `: ${detail}` : '.'}`
        )
      )
    }
    const cleanup = () => {
      webSocket.removeEventListener('open', opened)
      webSocket.removeEventListener('error', failed)
    }
    webSocket.addEventListener('open', opened, { once: true })
    webSocket.addEventListener('error', failed, { once: true })
  })
  return new RuntimeWebSocketPeer(webSocket, options.peer)
}

function runtimeWebSocketErrorDetail(event: Event) {
  const candidate = event as Event & {
    message?: unknown
    error?: unknown
  }
  if (typeof candidate.message === 'string' && candidate.message.trim()) {
    return candidate.message.trim()
  }
  if (candidate.error instanceof Error && candidate.error.message.trim()) {
    return candidate.error.message.trim()
  }
  return ''
}

class RuntimeWebSocketDuplex extends Duplex {
  #outbound = ''

  constructor(private readonly webSocket: WebSocket) {
    super()
    webSocket.addEventListener('message', (event) => {
      if (typeof event.data !== 'string') {
        this.destroy(
          new RuntimeWireError(
            'invalid_request',
            'Runtime WebSocket accepts text frames only.'
          )
        )
        return
      }
      this.push(`${event.data}\n`)
    })
    webSocket.addEventListener(
      'close',
      () => {
        this.push(null)
        this.destroy()
      },
      { once: true }
    )
    webSocket.addEventListener(
      'error',
      () => {
        this.destroy(
          new RuntimeWireError(
            'runtime_unavailable',
            'Runtime WebSocket transport failed.'
          )
        )
      },
      { once: true }
    )
  }

  override _read() {}

  override _write(
    chunk: Buffer | string,
    _encoding: BufferEncoding,
    callback: (error?: Error | null) => void
  ) {
    this.#outbound += chunk.toString()
    try {
      while (true) {
        const newline = this.#outbound.indexOf('\n')
        if (newline < 0) break
        const frame = this.#outbound.slice(0, newline)
        this.#outbound = this.#outbound.slice(newline + 1)
        if (frame.length > 0) this.webSocket.send(frame)
      }
      callback()
    } catch (error) {
      callback(error instanceof Error ? error : closedError())
    }
  }

  override _destroy(
    error: Error | null,
    callback: (error?: Error | null) => void
  ) {
    if (
      this.webSocket.readyState === WebSocket.CONNECTING ||
      this.webSocket.readyState === WebSocket.OPEN
    ) {
      this.webSocket.close()
    }
    callback(error)
  }
}

function validateRuntimeWebSocketEndpoint(
  value: string,
  allowInsecureWebSocket: boolean
) {
  let endpoint: URL
  try {
    endpoint = new URL(value)
  } catch {
    throw new RuntimeWireError(
      'invalid_params',
      'Runtime WebSocket endpoint is invalid.'
    )
  }
  const loopback =
    endpoint.hostname === '127.0.0.1' ||
    endpoint.hostname === 'localhost' ||
    endpoint.hostname === '::1'
  if (
    endpoint.protocol !== 'wss:' &&
    !(endpoint.protocol === 'ws:' && (loopback || allowInsecureWebSocket))
  ) {
    throw new RuntimeWireError(
      'invalid_params',
      'Runtime WebSocket requires wss, except for loopback integration tests.'
    )
  }
  return endpoint
}

function requestKey(id: string | number) {
  return `${typeof id}:${String(id)}`
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isRequestId(value: unknown): value is string | number {
  return typeof value === 'string' || Number.isInteger(value)
}

function invalidBatchItemResponse(
  error: ReturnType<typeof runtimeProtocolError>,
  id: string | number | null = null
) {
  return { jsonrpc: '2.0', id, error }
}

function safeResponseId(value: Record<string, unknown>) {
  return isRequestId(value.id) ? value.id : null
}

function jsonDepth(value: unknown): number {
  if (typeof value !== 'object' || value === null) return 0
  if (Array.isArray(value)) {
    return 1 + Math.max(0, ...value.map((item) => jsonDepth(item)))
  }
  return (
    1 +
    Math.max(
      0,
      ...Object.values(value as Record<string, unknown>).map((item) =>
        jsonDepth(item)
      )
    )
  )
}

function closedError() {
  return new RuntimeWireError(
    'runtime_unavailable',
    'Runtime Protocol peer is closed.'
  )
}

function errorPayload(error: unknown) {
  if (error instanceof RuntimeProtocolError) return error.toJSON()
  if (error instanceof RuntimeWireError) {
    return {
      code: error.code,
      message: error.message,
      data: error.data,
    }
  }
  const message = errorMessage(error)
  const separator = message.indexOf(':')
  const reason = reasonFromLegacyCode(
    separator > 0 ? message.slice(0, separator) : 'runtime_unavailable'
  )
  return runtimeProtocolError(reason, message)
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error)
}

function reasonFromLegacyCode(code: string): RuntimeProtocolErrorReason {
  if (code === 'runtime_wire_overloaded' || code === 'queue_overloaded') {
    return 'overloaded'
  }
  if (code === 'runtime_not_initialized') return 'not_initialized'
  if (code === 'already_initialized') return 'already_initialized'
  if (code === 'unsupported_protocol_version') return 'unsupported_protocol'
  if (code === 'generation_fence_mismatch') return 'stale_generation'
  if (code === 'sequence_gap') return 'sequence_gap'
  if (code === 'duplicate_conflict') return 'duplicate_conflict'
  if (code === 'draining') return 'draining'
  if (code === 'runtime_method_not_found') return 'method_not_found'
  if (code === 'runtime_wire_protocol_error') return 'invalid_request'
  return 'runtime_unavailable'
}

function wireErrorFromProtocol(error: ReturnType<typeof runtimeProtocolError>) {
  const { reason, ...data } = error.data
  const runtimeError = new RuntimeWireError(reason, error.message, data)
  return runtimeError
}
