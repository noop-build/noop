import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { truncateMiddle } from '@noop-build/agent-runtime-contracts'
import { CodexDriverError } from './errors.js'

const MAX_FRAME_BYTES = 32 * 1024 * 1024

type RequestId = string | number
type PendingRequest = {
  resolve(value: Record<string, unknown>): void
  reject(error: Error): void
  timeout: NodeJS.Timeout
}

export type CodexJsonlNotification = {
  method: string
  params?: unknown
  emittedAtMs?: number
}

export type CodexJsonlServerRequest = {
  id: RequestId
  method: string
  params?: unknown
}

export type CodexJsonlIncoming =
  | { kind: 'notification'; notification: CodexJsonlNotification }
  | { kind: 'serverRequest'; request: CodexJsonlServerRequest }

type IncomingWaiter = {
  resolve(value: CodexJsonlIncoming): void
  reject(error: Error): void
}

export class CodexJsonlClient {
  readonly #pending = new Map<string, PendingRequest>()
  readonly #pendingServerRequests = new Map<string, CodexJsonlServerRequest>()
  readonly #pendingCapacity: number
  readonly #requestTimeoutMs: number
  readonly #incomingCapacity: number
  readonly #incoming: CodexJsonlIncoming[] = []
  readonly #incomingWaiters: IncomingWaiter[] = []
  #buffer = ''
  #closed = false
  #closeError: Error | null = null
  #nextRequestId = 1

  constructor(
    private readonly child: ChildProcessWithoutNullStreams,
    options: {
      pendingCapacity: number
      requestTimeoutMs: number
      notificationCapacity?: number
      processExitDiagnostics?: () => string
    }
  ) {
    this.#pendingCapacity = options.pendingCapacity
    this.#requestTimeoutMs = options.requestTimeoutMs
    this.#incomingCapacity =
      options.notificationCapacity ?? options.pendingCapacity
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => this.#acceptChunk(chunk))
    child.once('exit', (code, signal) => {
      const diagnostics = options.processExitDiagnostics?.().trim()
      const status = signal
        ? `Codex was stopped by ${signal}.`
        : code !== null
          ? `Codex exited with code ${code}.`
          : 'Codex exited.'
      this.close(
        new CodexDriverError(
          'driver_process_exited',
          `${status}${diagnostics ? `\n${truncateMiddle(diagnostics, 600)}` : ''}`
        )
      )
    })
    child.stdin.once('error', (error) => this.close(error))
    child.stdout.once('error', (error) => this.close(error))
  }

  async request(
    method: string,
    params: unknown
  ): Promise<Record<string, unknown>> {
    if (this.#closed) {
      throw new CodexDriverError('driver_closed', 'Codex JSONL client is closed.')
    }
    if (this.#pending.size >= this.#pendingCapacity) {
      throw new CodexDriverError(
        'driver_queue_overloaded',
        `Codex pending request limit ${this.#pendingCapacity} reached.`
      )
    }

    const id = this.#nextRequestId++
    const key = requestKey(id)
    return new Promise<Record<string, unknown>>((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.#pending.delete(key)
        reject(
          new CodexDriverError(
            'driver_request_timeout',
            `Codex request ${id} timed out after ${this.#requestTimeoutMs}ms.`
          )
        )
      }, this.#requestTimeoutMs)
      this.#pending.set(key, { resolve, reject, timeout })
      this.#write({ id, method, params }).catch((error) => {
        const pending = this.#pending.get(key)
        if (!pending) return
        clearTimeout(pending.timeout)
        this.#pending.delete(key)
        pending.reject(error)
      })
    })
  }

  async notify(method: string, params?: unknown): Promise<void> {
    await this.#write(params === undefined ? { method } : { method, params })
  }

  async respond(requestId: RequestId, result: unknown): Promise<void> {
    const key = requestKey(requestId)
    if (!this.#pendingServerRequests.has(key)) {
      throw new CodexDriverError(
        'driver_protocol_error',
        `Unknown Codex server request ${String(requestId)}.`
      )
    }
    await this.#write({ id: requestId, result })
    this.#pendingServerRequests.delete(key)
  }

  async *incoming(): AsyncIterable<CodexJsonlIncoming> {
    while (true) {
      const ready = this.#incoming.shift()
      if (ready) {
        if (!this.#closed) {
          this.#acceptChunk('')
          if (this.#incoming.length < this.#incomingCapacity) this.child.stdout.resume()
        }
        yield ready
        continue
      }
      if (this.#closed) throw this.#closeError
      const incoming = await new Promise<CodexJsonlIncoming>(
        (resolve, reject) => {
          this.#incomingWaiters.push({ resolve, reject })
        }
      )
      yield incoming
    }
  }

  async *notifications(): AsyncIterable<CodexJsonlNotification> {
    for await (const incoming of this.incoming()) {
      if (incoming.kind === 'notification') yield incoming.notification
    }
  }

  endInput() {
    if (!this.child.stdin.destroyed) this.child.stdin.end()
  }

  close(
    error: Error = new CodexDriverError(
      'driver_closed',
      'Codex JSONL client closed.'
    )
  ) {
    if (this.#closed) return
    this.#closed = true
    this.#closeError = error
    for (const pending of this.#pending.values()) {
      clearTimeout(pending.timeout)
      pending.reject(error)
    }
    this.#pending.clear()
    this.#pendingServerRequests.clear()
    for (const waiter of this.#incomingWaiters.splice(0)) {
      waiter.reject(error)
    }
  }

  async #write(message: Record<string, unknown>) {
    if (this.#closed || this.child.stdin.destroyed) {
      throw new CodexDriverError('driver_closed', 'Codex JSONL client is closed.')
    }
    const frame = `${JSON.stringify(message)}\n`
    await new Promise<void>((resolve, reject) => {
      this.child.stdin.write(frame, (error) => {
        if (error) reject(error)
        else resolve()
      })
    })
  }

  #acceptChunk(chunk: string) {
    if (this.#closed) return
    this.#buffer += chunk
    while (true) {
      if (this.#incoming.length >= this.#incomingCapacity) {
        this.child.stdout.pause()
        return
      }
      const newline = this.#buffer.indexOf('\n')
      if (newline < 0) break
      const line = this.#buffer.slice(0, newline)
      this.#buffer = this.#buffer.slice(newline + 1)
      if (line.length === 0) continue
      if (Buffer.byteLength(line, 'utf8') > MAX_FRAME_BYTES) {
        this.close(
          new CodexDriverError(
            'driver_protocol_error',
            `Codex JSONL response exceeded ${MAX_FRAME_BYTES} bytes.`
          )
        )
        return
      }
      let message: Record<string, unknown>
      try {
        const parsed = JSON.parse(line) as unknown
        if (!isRecord(parsed)) throw new Error('not an object')
        message = parsed
      } catch {
        this.close(
          new CodexDriverError(
            'driver_protocol_error',
            'Codex emitted malformed JSONL.'
          )
        )
        return
      }
      if (!('id' in message)) {
        this.#acceptNotification(message)
        continue
      }
      if (typeof message.method === 'string') {
        this.#acceptServerRequest(message)
        continue
      }
      if (!isRequestId(message.id)) {
        this.close(
          new CodexDriverError(
            'driver_protocol_error',
            'Codex response id must be a string or number.'
          )
        )
        return
      }
      const pending = this.#pending.get(requestKey(message.id))
      if (!pending) continue
      clearTimeout(pending.timeout)
      this.#pending.delete(requestKey(message.id))
      if ('error' in message) {
        pending.reject(
          new CodexDriverError(
            'driver_protocol_error',
            jsonRpcErrorMessage(message.error)
          )
        )
      } else {
        pending.resolve(message)
      }
    }
    if (Buffer.byteLength(this.#buffer, 'utf8') > MAX_FRAME_BYTES) {
      this.close(
        new CodexDriverError(
          'driver_protocol_error',
          `Codex JSONL frame exceeded ${MAX_FRAME_BYTES} bytes.`
        )
      )
    }
  }

  #acceptNotification(message: Record<string, unknown>) {
    const keys = Object.keys(message)
    if (
      keys.some(
        (key) =>
          key !== 'method' && key !== 'params' && key !== 'emittedAtMs'
      ) ||
      typeof message.method !== 'string' ||
      message.method.length === 0 ||
      ('params' in message && !isJsonCompatible(message.params)) ||
      ('emittedAtMs' in message &&
        (!Number.isSafeInteger(message.emittedAtMs) ||
          Number(message.emittedAtMs) < 0))
    ) {
      this.close(
        new CodexDriverError(
          'driver_protocol_error',
          `Codex notification envelope is invalid (keys: ${keys.join(',') || 'none'}).`
        )
      )
      return
    }
    const notification: CodexJsonlNotification = {
      method: message.method,
      ...('params' in message ? { params: message.params } : {}),
      ...('emittedAtMs' in message
        ? { emittedAtMs: Number(message.emittedAtMs) }
        : {}),
    }
    this.#acceptIncoming({ kind: 'notification', notification })
  }

  #acceptServerRequest(message: Record<string, unknown>) {
    const keys = Object.keys(message)
    if (
      keys.some(
        (key) =>
          key !== 'id' && key !== 'method' && key !== 'params' && key !== 'trace'
      ) ||
      !isRequestId(message.id) ||
      typeof message.method !== 'string' ||
      message.method.length === 0 ||
      ('params' in message && !isJsonCompatible(message.params)) ||
      ('trace' in message && !isJsonCompatible(message.trace))
    ) {
      this.close(
        new CodexDriverError(
          'driver_protocol_error',
          `Codex server request envelope is invalid (keys: ${keys.join(',') || 'none'}).`
        )
      )
      return
    }
    const key = requestKey(message.id)
    if (this.#pendingServerRequests.has(key)) {
      this.close(
        new CodexDriverError(
          'driver_protocol_error',
          `Codex duplicate server request id ${String(message.id)}.`
        )
      )
      return
    }
    if (
      this.#pendingServerRequests.size >= this.#pendingCapacity
    ) {
      this.close(
        new CodexDriverError(
          'driver_queue_overloaded',
          `Codex pending server request limit ${this.#pendingCapacity} reached.`
        )
      )
      return
    }
    const request: CodexJsonlServerRequest = {
      id: message.id,
      method: message.method,
      ...('params' in message ? { params: message.params } : {}),
    }
    this.#pendingServerRequests.set(key, request)
    this.#acceptIncoming({ kind: 'serverRequest', request })
  }

  #acceptIncoming(incoming: CodexJsonlIncoming) {
    const waiter = this.#incomingWaiters.shift()
    if (waiter) {
      waiter.resolve(incoming)
      return
    }
    if (this.#incoming.length >= this.#incomingCapacity) {
      this.close(
        new CodexDriverError(
          'driver_queue_overloaded',
          `Codex incoming event capacity ${this.#incomingCapacity} reached.`
        )
      )
      return
    }
    this.#incoming.push(incoming)
  }
}

function requestKey(id: RequestId) {
  return `${typeof id}:${String(id)}`
}

function isRequestId(value: unknown): value is RequestId {
  return (
    typeof value === 'string' ||
    (typeof value === 'number' && Number.isSafeInteger(value))
  )
}

function isJsonCompatible(value: unknown, depth = 0): boolean {
  if (depth > 64) return false
  if (
    value === null ||
    typeof value === 'string' ||
    typeof value === 'boolean'
  ) {
    return true
  }
  if (typeof value === 'number') return Number.isFinite(value)
  if (Array.isArray(value)) {
    return value.every((child) => isJsonCompatible(child, depth + 1))
  }
  if (typeof value !== 'object') return false
  return Object.entries(value as Record<string, unknown>).every(
    ([, child]) =>
      child !== undefined && isJsonCompatible(child, depth + 1)
  )
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function jsonRpcErrorMessage(error: unknown): string {
  const message =
    error && typeof error === 'object'
      ? (error as { message?: unknown }).message
      : undefined
  return typeof message === 'string' && message.trim()
    ? message
    : JSON.stringify(error)
}
