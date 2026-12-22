import type {
  AgentProtocolNotification,
  AgentProtocolRequest,
  AgentProtocolResponse,
} from '@noop-build/agent-protocol'
import { AgentProtocolError, findMethod } from '@noop-build/agent-protocol'
import type { BoundedTaskQueue } from './bounded-queue.js'
import { failureResponse } from './jsonrpc-processing.js'
import type { AppServerMessageProcessor } from './message-processor.js'

export type AppServerConnectionHandle = {
  readonly connectionId: string
  close(reason: string): Promise<void>
}

type SharedQueues = {
  ingress: BoundedTaskQueue
  outgoing: BoundedTaskQueue
  control: BoundedTaskQueue
  writer: BoundedTaskQueue
}

export class InProcessAgentProtocolClient
  implements AppServerConnectionHandle
{
  #closed = false

  constructor(
    readonly connectionId: string,
    private readonly processor: AppServerMessageProcessor,
    private readonly queues: SharedQueues,
    private readonly onClose: (connectionId: string) => void
  ) {}

  request(request: AgentProtocolRequest): Promise<AgentProtocolResponse> {
    if (this.#closed) return closedResponse(request.id)
    // A protocol failure (a full or closed queue) is a response, not a rejection.
    return this.queues.ingress
      .run(() => this.processor.request(this.connectionId, request), this.#lane(request))
      .catch((error: unknown) => {
        if (error instanceof AgentProtocolError) {
          return failureResponse(request.id, error.code, error.message)
        }
        throw error
      })
  }

  // Requests about one thread keep their order; other threads, this connection's own
  // requests and each global method run in lanes of their own.
  #lane(request: AgentProtocolRequest): string {
    const threadId = (request.params as { threadId?: unknown } | null | undefined)?.threadId
    if (typeof threadId === 'string') return `thread:${threadId}`
    const serialization = findMethod(request.method)?.serialization
    if (!serialization || serialization.access === 'none') return ''
    if (serialization.resource === 'connection') return `connection:${this.connectionId}`
    if (serialization.resource === 'global') return `global:${serialization.key}`
    return ''
  }

  notify(notification: AgentProtocolNotification): Promise<void> {
    if (this.#closed) {
      return Promise.reject(
        new AgentProtocolError('connection_closed', 'Connection is closed.')
      )
    }
    return this.queues.control.run(() =>
      this.processor.notification(this.connectionId, notification)
    )
  }

  waitForEvents(input: {
    threadId: string
    cursor: string
    signal?: AbortSignal
  }): Promise<void> {
    if (this.#closed) return Promise.resolve()
    return this.processor.waitForEvents(input)
  }

  async close(reason: string): Promise<void> {
    void reason
    if (this.#closed) return
    this.#closed = true
    this.processor.close(this.connectionId)
    this.onClose(this.connectionId)
  }
}

function closedResponse(id: string | number): Promise<AgentProtocolResponse> {
  return Promise.resolve(
    failureResponse(id, 'connection_closed', 'Connection is closed.')
  )
}
