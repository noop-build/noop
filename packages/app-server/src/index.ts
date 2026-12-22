import type { ShutdownReason } from '@noop-build/agent-protocol'
import type { AgentRuntime } from '@noop-build/agent-runtime-contracts'
import { BoundedTaskQueue } from './bounded-queue.js'
import {
  AppServerMessageProcessor,
  type AppServerProject,
  type CommandApprovalRuleStore,
  type ModelCatalogProvider,
} from './message-processor.js'
import {
  InProcessAgentProtocolClient,
  type AppServerConnectionHandle,
} from './transports.js'
import { AppServerProjectionStore } from './projection-store.js'

export type NoopAppServerOptions = {
  runtime: AgentRuntime
  queueCapacity: number
  projects?: ReadonlyArray<AppServerProject>
  stateDirectory?: string
  commandApprovalRules?: CommandApprovalRuleStore
  models?: ModelCatalogProvider
}

export class NoopAppServer {
  readonly #runtime: AgentRuntime
  readonly #processor: AppServerMessageProcessor
  readonly #connections = new Map<string, AppServerConnectionHandle>()
  readonly #queues: {
    ingress: BoundedTaskQueue
    outgoing: BoundedTaskQueue
    control: BoundedTaskQueue
    writer: BoundedTaskQueue
  }
  #state: 'ready' | 'draining' | 'stopped' = 'ready'

  constructor(options: NoopAppServerOptions) {
    this.#runtime = options.runtime
    this.#processor = new AppServerMessageProcessor(
      options.runtime,
      options.projects,
      options.stateDirectory
        ? new AppServerProjectionStore(options.stateDirectory)
        : undefined,
      {
        commandApprovalRules: options.commandApprovalRules,
        ...(options.models ? { models: options.models } : {}),
      }
    )
    this.#queues = {
      ingress: new BoundedTaskQueue('app-server ingress', options.queueCapacity),
      outgoing: new BoundedTaskQueue(
        'app-server outgoing',
        options.queueCapacity
      ),
      control: new BoundedTaskQueue('app-server control', options.queueCapacity),
      writer: new BoundedTaskQueue('app-server writer', options.queueCapacity),
    }
  }

  createInProcessClient(connectionId: string): InProcessAgentProtocolClient {
    this.#assertAccepting()
    this.#processor.open(connectionId)
    const client = new InProcessAgentProtocolClient(
      connectionId,
      this.#processor,
      this.#queues,
      (id) => this.#connections.delete(id)
    )
    this.#connections.set(connectionId, client)
    return client
  }

  async shutdown(reason: ShutdownReason): Promise<void> {
    if (this.#state === 'stopped') return
    this.#state = 'draining'
    this.#processor.stopEventWaits()
    await Promise.all(
      [...this.#connections.values()].map((connection) =>
        connection.close(reason)
      )
    )
    this.#connections.clear()
    for (const queue of Object.values(this.#queues)) queue.close()
    try {
      await this.#processor.flushProjection()
    } finally {
      try {
        await this.#runtime.shutdown(reason)
      } finally {
        // After the runtime, so requests still in flight during its shutdown can save.
        this.#processor.closeProjection()
      }
    }
    this.#state = 'stopped'
  }

  #assertAccepting() {
    if (this.#state !== 'ready') {
      throw new Error(`App Server is ${this.#state}.`)
    }
  }
}

export function createAppServer(options: NoopAppServerOptions) {
  return new NoopAppServer(options)
}

export const APP_SERVER_OWNED_BOUNDARIES = [
  'agent-protocol-connection',
  'local-product-interface',
  'runtime-protocol-client',
  'local-projection-persistence',
] as const

export { BoundedTaskQueue } from './bounded-queue.js'
export { InProcessAgentProtocolClient } from './transports.js'
export type { CommandApprovalRuleStore, ModelCatalogProvider } from './message-processor.js'
