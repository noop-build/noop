import { AgentProtocolError } from '@noop-build/agent-protocol'

type QueueItem<T> = {
  task(): Promise<T>
  resolve(value: T): void
  reject(error: unknown): void
}

/**
 * Runs tasks with one total capacity (running plus waiting). Tasks in the same lane run one
 * at a time in FIFO order; different lanes run concurrently.
 */
export class BoundedTaskQueue {
  // A lane exists while it has tasks; its first task is the one running.
  readonly #lanes = new Map<string, QueueItem<unknown>[]>()
  readonly #capacity: number
  readonly #name: string
  #size = 0
  #closed = false

  constructor(name: string, capacity: number) {
    if (!Number.isInteger(capacity) || capacity < 1) {
      throw new Error(`${name} queue capacity must be a positive integer.`)
    }
    this.#name = name
    this.#capacity = capacity
  }

  run<T>(task: () => Promise<T>, lane = ''): Promise<T> {
    if (this.#closed) {
      return Promise.reject(
        new AgentProtocolError(
          'connection_closed',
          `${this.#name} queue is closed.`
        )
      )
    }
    if (this.#size >= this.#capacity) {
      return Promise.reject(
        new AgentProtocolError(
          'queue_overloaded',
          `${this.#name} queue capacity ${this.#capacity} reached.`
        )
      )
    }
    return new Promise<T>((resolve, reject) => {
      const item = {
        task,
        resolve: resolve as (value: unknown) => void,
        reject,
      }
      this.#size += 1
      const items = this.#lanes.get(lane)
      if (items) {
        items.push(item)
        return
      }
      this.#lanes.set(lane, [item])
      void this.#drain(lane)
    })
  }

  close() {
    if (this.#closed) return
    this.#closed = true
    const error = new AgentProtocolError(
      'connection_closed',
      `${this.#name} queue is closed.`
    )
    // Running tasks finish; waiting ones are rejected.
    for (const items of this.#lanes.values()) {
      const waiting = items.splice(1)
      this.#size -= waiting.length
      for (const item of waiting) item.reject(error)
    }
  }

  async #drain(lane: string) {
    const items = this.#lanes.get(lane)!
    try {
      while (items.length > 0) {
        const item = items[0]!
        try {
          item.resolve(await item.task())
        } catch (error) {
          item.reject(error)
        } finally {
          items.shift()
          this.#size -= 1
        }
      }
    } finally {
      this.#lanes.delete(lane)
    }
  }
}
