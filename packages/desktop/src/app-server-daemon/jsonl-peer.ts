import type { Readable, Writable } from 'node:stream'

export type JsonRpcId = string | number

export type JsonRpcError = { code: number | string; message: string; data?: unknown }

export type JsonRpcResponse =
  | { jsonrpc: '2.0'; id: JsonRpcId | null; result: unknown }
  | { jsonrpc: '2.0'; id: JsonRpcId | null; error: JsonRpcError }

/** A request (with id) or notification (without) the other side sent. */
export type JsonRpcIncoming = { jsonrpc: '2.0'; id?: JsonRpcId; method: string; params?: unknown }

export class JsonRpcRequestError extends Error {
  constructor(
    readonly method: string,
    readonly code: number | string,
    message: string,
    readonly data?: unknown
  ) {
    super(message)
    this.name = 'JsonRpcRequestError'
  }
}

/**
 * One JSON-RPC 2.0 peer over a JSONL stream pair (unix socket, stdio): it
 * sends requests and matches their responses, and hands every request or
 * notification from the other side to `onMessage`. Both the daemon (per
 * connection) and its clients use it.
 */
export class JsonlPeer {
  #nextId = 1
  #closed = false
  readonly #pending = new Map<
    number,
    { method: string; resolve: (response: JsonRpcResponse) => void; reject: (error: Error) => void }
  >()
  readonly #closeListeners: Array<() => void> = []

  constructor(
    private readonly input: Readable,
    private readonly output: Writable,
    private readonly onMessage: (message: JsonRpcIncoming) => void
  ) {
    let buffered = ''
    input.setEncoding?.('utf8')
    input.on('data', (chunk: string | Buffer) => {
      buffered += typeof chunk === 'string' ? chunk : chunk.toString('utf8')
      let newline = buffered.indexOf('\n')
      while (newline >= 0) {
        const line = buffered.slice(0, newline)
        buffered = buffered.slice(newline + 1)
        if (line.trim()) this.#receive(line)
        newline = buffered.indexOf('\n')
      }
    })
    input.once('close', () => this.#markClosed())
    input.once('end', () => this.#markClosed())
    input.once('error', () => this.#markClosed())
    output.once('error', () => this.#markClosed())
  }

  get closed() {
    return this.#closed
  }

  /** Runs `listener` once the connection closes (now, if it already has); returns its removal. */
  onClose(listener: () => void): () => void {
    if (this.#closed) listener()
    else this.#closeListeners.push(listener)
    return () => {
      const index = this.#closeListeners.indexOf(listener)
      if (index >= 0) this.#closeListeners.splice(index, 1)
    }
  }

  /** Sends a request and resolves with its response envelope, error or not. */
  call(method: string, params: unknown): Promise<JsonRpcResponse> {
    if (this.#closed) return Promise.reject(new Error('App Server connection closed.'))
    const id = this.#nextId++
    return new Promise<JsonRpcResponse>((resolve, reject) => {
      this.#pending.set(id, { method, resolve, reject })
      this.send({ jsonrpc: '2.0', id, method, params })
    })
  }

  /** Sends a request; a JSON-RPC error rejects with JsonRpcRequestError. */
  async request<T = unknown>(method: string, params: unknown): Promise<T> {
    const response = await this.call(method, params)
    if ('error' in response) {
      throw new JsonRpcRequestError(method, response.error.code, response.error.message, response.error.data)
    }
    return response.result as T
  }

  notify(method: string, params?: unknown) {
    this.send({ jsonrpc: '2.0', method, ...(params === undefined ? {} : { params }) })
  }

  send(message: unknown) {
    if (this.#closed || this.output.writableEnded) return
    this.output.write(`${JSON.stringify(message)}\n`)
  }

  close() {
    if (!this.output.writableEnded) this.output.end()
    this.input.destroy()
    this.#markClosed()
  }

  #receive(line: string) {
    let message: unknown
    try {
      message = JSON.parse(line)
    } catch {
      this.send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Invalid JSON.' } })
      return
    }
    if (typeof message !== 'object' || message === null || Array.isArray(message)) {
      this.send({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Expected one JSON-RPC object per line.' } })
      return
    }
    const envelope = message as Record<string, unknown>
    if (typeof envelope.method === 'string') {
      this.onMessage(envelope as JsonRpcIncoming)
      return
    }
    const pending = typeof envelope.id === 'number' ? this.#pending.get(envelope.id) : undefined
    if (!pending) return
    this.#pending.delete(envelope.id as number)
    pending.resolve(envelope as JsonRpcResponse)
  }

  #markClosed() {
    if (this.#closed) return
    this.#closed = true
    for (const pending of this.#pending.values()) {
      pending.reject(new Error('App Server connection closed.'))
    }
    this.#pending.clear()
    for (const listener of this.#closeListeners.splice(0)) listener()
  }
}
