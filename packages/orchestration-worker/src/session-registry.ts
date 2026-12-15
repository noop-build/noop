import type { AgentSessionBinding } from '@noop-build/agent-runtime-contracts'

export class AgentSessionRegistry {
  readonly #sessions = new Map<string, AgentSessionBinding>()

  register(binding: AgentSessionBinding) {
    const current = this.#sessions.get(binding.sessionId)
    if (
      current &&
      current.generationFence !== binding.generationFence
    ) {
      throw new Error(
        `generation_fence_mismatch: session ${binding.sessionId} is owned by ${current.generationFence}.`
      )
    }
    this.#sessions.set(binding.sessionId, binding)
  }

  forget(sessionId: string) {
    this.#sessions.delete(sessionId)
  }

  get(sessionId: string) {
    return this.#sessions.get(sessionId) ?? null
  }

  snapshot() {
    return [...this.#sessions.values()]
  }
}
