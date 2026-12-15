import { AgentProtocolError } from '@noop-build/agent-protocol'

type QueueItem<T> = {
  task(): Promise<T>
  resolve(value: T): void
  reject(error: unknown): void
}

export class BoundedTaskQueue {
  readonly #items: QueueItem<unknown>[] = []
  readonly #capacity: number
  readonly #name: string
  #running = false
  #closed = false

  constructor(name: string, capacity: number) {
    if (!Number.isInteger(capacity) || capacity < 1) {
      throw new Error(`${name} queue capacity must be a positive integer.`)
    }
    this.#name = name
    this.#capacity = capacity
  }

  run<T>(task: () => Promise<T>): Promise<T> {
    if (this.#closed) {
      return Promise.reject(
        new AgentProtocolError(
          'connection_closed',
          `${this.#name} queue is closed.`
        )
      )
    }
    if (this.#items.length + Number(this.#running) >= this.#capacity) {
      return Promise.reject(
        new AgentProtocolError(
          'queue_overloaded',
          `${this.#name} queue capacity ${this.#capacity} reached.`
        )
      )
    }
    return new Promise<T>((resolve, reject) => {
      this.#items.push({
        task,
        resolve: resolve as (value: unknown) => void,
        reject,
      })
      void this.#drain()
    })
  }

  close() {
    if (this.#closed) return
    this.#closed = true
    const error = new AgentProtocolError(
      'connection_closed',
      `${this.#name} queue is closed.`
    )
    for (const item of this.#items.splice(0)) item.reject(error)
  }

  async #drain() {
    if (this.#running) return
    this.#running = true
    try {
      while (!this.#closed) {
        const item = this.#items.shift()
        if (!item) break
        try {
          item.resolve(await item.task())
        } catch (error) {
          item.reject(error)
        }
      }
    } finally {
      this.#running = false
    }
  }
}
