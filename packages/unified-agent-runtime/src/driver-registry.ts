import type {
  AgentDriverFactory,
  AgentDriverFactoryInput,
  ResolvedAgentDriver,
} from '@noop-build/agent-runtime-contracts'

export class AgentDriverRegistry {
  readonly #factories = new Map<string, AgentDriverFactory>()

  register(factory: AgentDriverFactory) {
    const driverId = requiredIdentifier(
      factory.descriptor.driverId,
      'driverId'
    )
    requiredIdentifier(
      factory.descriptor.contractVersion,
      'contractVersion'
    )
    if (this.#factories.has(driverId)) {
      throw new Error(`Driver ${driverId} is already registered.`)
    }
    this.#factories.set(driverId, factory)
  }

  create(
    input: AgentDriverFactoryInput & { driverId: string }
  ): ResolvedAgentDriver {
    const factory = this.#factories.get(input.driverId)
    if (!factory) {
      throw new Error(`Driver ${input.driverId} is not registered.`)
    }
    return {
      descriptor: factory.descriptor,
      driver: factory.create({ configuration: input.configuration }),
    }
  }

  descriptors() {
    return [...this.#factories.values()]
      .map(({ descriptor }) => descriptor)
      .sort((left, right) => left.driverId.localeCompare(right.driverId))
  }
}

function requiredIdentifier(value: string, label: string) {
  const normalized = value.trim()
  if (!normalized || normalized.length > 128) {
    throw new Error(`Driver ${label} is invalid.`)
  }
  return normalized
}
