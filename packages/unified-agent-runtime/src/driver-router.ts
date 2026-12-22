import { lstat, readFile, realpath } from 'node:fs/promises'
import path from 'node:path'
import { skillTokens, type AgentInputPart } from '@noop-build/agent-runtime-contracts/canonical-input'
import type { AiMemoryEnv, CodexAccountKind } from '@noop-build/agent-runtime-contracts'
import type {
  AgentCommand,
  AgentCommandAcceptance,
  AgentDriverInitialization,
  AgentDriverInitializeInput,
  AgentEventBatch,
  AgentEventCursor,
  AgentServerResponse,
  AgentSessionBinding,
  BundledAgentDriver,
  DriverDescriptor,
  ExecutionProfile,
  InterruptAgentSession,
  ResumeAgentSession,
  ShutdownReason,
  StartAgentSession,
} from '@noop-build/agent-runtime-contracts'
import {
  DRIVER_CONTRACT_VERSION,
  EXECUTION_PROFILE_VERSION,
} from '@noop-build/agent-runtime-contracts'
import {
  structuredOutputInstruction,
  structuredOutputMode,
} from '@noop-build/agent-runtime-contracts/structured-output'

export type RoutedAgentDriver = {
  descriptor: DriverDescriptor
  driver: BundledAgentDriver
  configRef?: string
  kind?: CodexAccountKind
  /** Set on a per-bot route derived from a base route (ExecutionProfile.aiMemoryEnv). */
  aiMemoryEnv?: AiMemoryEnv
}

/**
 * Builds a route for one Noop bot (its ai-memory env) from a base route, for
 * drivers whose harness process is shared by many sessions (Codex app-server,
 * OpenCode ACP): hooks and plugins see the process environment, so each bot
 * needs its own process. Returns null when the base route's driver already
 * sets the environment per session (Claude, Pi, Cursor), so the base route is used.
 */
export type DeriveBotDriver = (
  base: RoutedAgentDriver,
  aiMemoryEnv: AiMemoryEnv
) => RoutedAgentDriver | null

/** Resolve selections before driver-specific formatting, including plain CLI and delegated turns. */
async function resolveSkills(parts: AgentInputPart[], root: string, native: boolean) {
  const names = new Set<string>()
  for (const part of parts) {
    if (part.type === 'skill') names.add(part.name)
    if (part.type === 'text') {
      for (const match of skillTokens(part.text)) names.add(match[1]!)
    }
  }
  const selected = new Map<string, AgentInputPart>()
  for (const name of names) {
    if (!/^[\w-][\w.-]*$/.test(name)) continue
    // The unifier links directories. Never read a client-supplied skillRef or a linked file.
    const dir = await realpath(path.join(root, name)).catch(() => null)
    if (!dir) continue
    const file = path.join(dir, 'SKILL.md')
    if (!(await lstat(file).catch(() => null))?.isFile()) continue
    selected.set(name, native
      ? { type: 'skill', name, skillRef: file }
      : { type: 'text', text: `\n\nUse the selected $${name} skill. Resolve relative paths from ${JSON.stringify(dir)}.\n\n${await readFile(file, 'utf8')}` })
  }
  if (!selected.size) return parts
  return [
    ...parts.filter(part => part.type !== 'skill' || !selected.has(part.name)),
    ...selected.values(),
  ]
}

/** These drivers deliver instructions themselves, including on resumed sessions. */
const DRIVER_MANAGED_INSTRUCTIONS: ReadonlySet<string> = new Set(['claude', 'codex', 'cursor'])

/** Fences session instructions placed before a harness's user input. */
export function sessionInstructionsPart(instructions: string): { type: 'text'; text: string } {
  return {
    type: 'text',
    text: `<noop-session-instructions>\nNoop gives you these instructions for this whole session. Follow them; do not reply to this block.\n\n${instructions.trim()}\n</noop-session-instructions>\n\n`,
  }
}

/** The output format instruction appended to a validated-mode JSON-only turn. */
export function structuredOutputPart(schema?: Record<string, unknown>): { type: 'text'; text: string } {
  return { type: 'text', text: `\n\n${structuredOutputInstruction(schema)}` }
}

export class AgentDriverRouter implements BundledAgentDriver {
  readonly #drivers: Map<string, RoutedAgentDriver>
  readonly #sessionDrivers = new Map<string, string>()
  /**
   * Instructions still to deliver on a session's first turn, for drivers with
   * no native instruction channel (OpenCode, ACP, pi, universal CLI).
   */
  readonly #skillsRoot: string | undefined
  readonly #pendingInstructions = new Map<string, string>()
  readonly #deriveBotDriver: DeriveBotDriver | null
  readonly #derivingBotDrivers = new Map<string, Promise<RoutedAgentDriver>>()
  #routeAdded = createSignal()
  #initializeInput: AgentDriverInitializeInput | null = null
  #initialization: AgentDriverInitialization | null = null

  constructor(
    drivers: RoutedAgentDriver[],
    options: { deriveBotDriver?: DeriveBotDriver; skillsRoot?: string } = {}
  ) {
    this.#skillsRoot = options.skillsRoot
    this.#deriveBotDriver = options.deriveBotDriver ?? null
    if (drivers.length < 1) {
      throw new Error('Agent Driver Router requires at least one Driver.')
    }
    this.#drivers = new Map(
      drivers.map((driver) => [routedDriverKey(driver), driver])
    )
    if (this.#drivers.size !== drivers.length) {
      throw new Error('Agent Driver Router received a duplicate Driver route.')
    }
  }

  descriptor(): DriverDescriptor {
    const descriptors = [...this.#drivers.values()].map(
      ({ descriptor }) => descriptor
    )
    return {
      driverId: 'noop-agent-router',
      contractVersion: DRIVER_CONTRACT_VERSION,
      nativeSchemaVersion: 'noop-agent-router-v1',
      supportedExecutionProfileVersions: [EXECUTION_PROFILE_VERSION],
      capabilities: unique(
        descriptors.flatMap(({ capabilities }) => capabilities)
      ),
      supportedInputParts: unique(
        descriptors.flatMap(({ supportedInputParts }) => supportedInputParts)
      ),
      supportedEventTypes: unique(
        descriptors.flatMap(({ supportedEventTypes }) => supportedEventTypes)
      ),
      requiredArtifacts: unique(
        descriptors.flatMap(({ requiredArtifacts }) => requiredArtifacts)
      ),
    }
  }

  supportsExecutionProfile(profile: ExecutionProfile) {
    const routed = this.#profileDriver(profile)
    return (
      routed?.descriptor.contractVersion ===
        profile.driver.requiredContractVersion &&
      routed.descriptor.supportedExecutionProfileVersions.includes(
        profile.profileVersion
      )
    )
  }

  driverIdForSession(sessionId: string) {
    if (sessionId === 'runtime') return this.descriptor().driverId
    return this.#requiredSessionDriverId(sessionId)
  }

  async initialize(
    input: AgentDriverInitializeInput
  ): Promise<AgentDriverInitialization> {
    if (this.#initialization) return this.#initialization
    this.#initializeInput = input
    const routes = [...this.#drivers.values()]
    const settled = await Promise.allSettled(
      routes.map(({ driver }) => driver.initialize(input))
    )
    const initialized: AgentDriverInitialization[] = []
    for (let i = 0; i < settled.length; i++) {
      const outcome = settled[i]!
      if (outcome.status === 'fulfilled') {
        initialized.push(outcome.value)
      } else {
        const failedRoute = routes[i]!
        this.#drivers.delete(routedDriverKey(failedRoute))
        process.stderr.write(
          `driver_route_init_skipped: ${failedRoute.descriptor.driverId}${
            failedRoute.configRef ? ` (${failedRoute.configRef})` : ''
          }: ${
            outcome.reason instanceof Error
              ? outcome.reason.message
              : String(outcome.reason)
          }\n`
        )
      }
    }
    if (initialized.length === 0) {
      const firstErr = settled.find((s) => s.status === 'rejected')
      throw firstErr?.status === 'rejected'
        ? firstErr.reason
        : new Error('No agent drivers initialized.')
    }
    this.#initialization = {
      capabilities: {
        sessions: true,
        turns: true,
        interrupts: initialized.every(
          ({ capabilities }) => capabilities.interrupts
        ),
        steer: initialized.every(({ capabilities }) => capabilities.steer),
        serverRequests: initialized.some(
          ({ capabilities }) => capabilities.serverRequests
        ),
      },
      driverGeneration: Math.max(
        ...initialized.map(({ driverGeneration }) => driverGeneration)
      ),
    }
    return this.#initialization
  }

  async startSession(input: StartAgentSession) {
    const routed = await this.#sessionRoute(input.executionProfile)
    const key = routedDriverKey(routed)
    this.#sessionDrivers.set(input.sessionId, key)
    try {
      const binding = await routed.driver.startSession(input)
      this.#sessionDrivers.set(binding.sessionId, key)
      const instructions = input.executionProfile.instructions?.trim()
      if (instructions && !DRIVER_MANAGED_INSTRUCTIONS.has(routed.descriptor.driverId)) {
        this.#pendingInstructions.set(binding.sessionId, instructions)
      }
      return binding
    } catch (error) {
      this.#sessionDrivers.delete(input.sessionId)
      throw error
    }
  }

  async resumeSession(input: ResumeAgentSession) {
    if (!input.executionProfile) {
      throw new Error(
        `Execution profile is required to resume routed session ${input.sessionId}.`
      )
    }
    const routed = await this.#sessionRoute(input.executionProfile)
    const key = routedDriverKey(routed)
    if (input.fromExecutionProfile) {
      // Another account: the route the session runs on now (or, when it never ran
      // in this process, its old account's route) hands it over first.
      const from =
        this.#drivers.get(this.#sessionDrivers.get(input.sessionId) ?? '') ??
        this.#requiredProfileDriver(input.fromExecutionProfile)
      if (!routed.driver.takeOverSession) {
        throw new Error(
          `Driver ${routed.descriptor.driverId} cannot take over a session from another account.`
        )
      }
      await routed.driver.takeOverSession({
        sessionId: input.sessionId,
        nativeSessionId: input.nativeSessionId,
        from: from.driver,
      })
    }
    this.#sessionDrivers.set(input.sessionId, key)
    try {
      const binding = await routed.driver.resumeSession(input)
      this.#sessionDrivers.set(binding.sessionId, key)
      return binding
    } catch (error) {
      this.#sessionDrivers.delete(input.sessionId)
      throw error
    }
  }

  async dispatch(input: AgentCommand): Promise<AgentCommandAcceptance> {
    // A session never started or resumed in this process (an older thread)
    // has no live driver session, so there is nothing to close.
    if (input.command.kind === 'session.close' && !this.#sessionDrivers.has(input.command.sessionId)) {
      return { accepted: true, commandId: input.commandId }
    }
    const routed = this.#requiredSessionDriver(input.command.sessionId)
    if (this.#skillsRoot && (input.command.kind === 'turn.dispatch' || input.command.kind === 'turn.steer')) {
      const command = input.command
      const parts = await resolveSkills(command.input.parts, this.#skillsRoot, routed.descriptor.driverId === 'codex')
      if (parts !== command.input.parts) {
        input = { ...input }
        input.command = { ...command, input: { ...command.input, parts } }
      }
    }
    const pending =
      input.command.kind === 'turn.dispatch'
        ? this.#pendingInstructions.get(input.command.sessionId)
        : undefined
    // A JSON-only turn the harness cannot enforce natively gets the output
    // format instruction after the prompt; the App Server validates the result.
    const outputFormat =
      input.command.kind === 'turn.dispatch' &&
      structuredOutputMode(routed.descriptor.driverId, input.command.options) === 'validated'
        ? structuredOutputPart(input.command.options?.outputSchema)
        : undefined
    if ((pending || outputFormat) && input.command.kind === 'turn.dispatch') {
      input = {
        ...input,
        command: {
          ...input.command,
          input: {
            ...input.command.input,
            parts: [
              ...(pending ? [sessionInstructionsPart(pending)] : []),
              ...input.command.input.parts,
              ...(outputFormat ? [outputFormat] : []),
            ],
          },
        },
      }
    }
    const acceptance = await routed.driver.dispatch(input)
    if (pending) this.#pendingInstructions.delete(input.command.sessionId)
    if (acceptance.sessionBinding) {
      this.#sessionDrivers.set(
        acceptance.sessionBinding.sessionId,
        routedDriverKey(routed)
      )
    }
    return acceptance
  }

  async *events(input: AgentEventCursor): AsyncIterable<AgentEventBatch> {
    type Next = { key: string; result: IteratorResult<AgentEventBatch> }
    const routes = new Map<string, RoutedAgentDriver>()
    const iterators = new Map<string, AsyncIterator<AgentEventBatch>>()
    const pending = new Map<string, Promise<Next | null>>()
    // Per-bot routes are added after this loop starts; pick them up as they appear.
    const watchRoutes = () => {
      for (const [key, route] of this.#drivers) {
        if (iterators.has(key)) continue
        const iterator = route.driver.events(input)[Symbol.asyncIterator]()
        routes.set(key, route)
        iterators.set(key, iterator)
        pending.set(key, iterator.next().then((result) => ({ key, result })))
      }
      if (this.#deriveBotDriver) {
        pending.set(ROUTE_ADDED, this.#routeAdded.promise.then(() => null))
      }
    }
    watchRoutes()
    while ([...pending.keys()].some((key) => key !== ROUTE_ADDED)) {
      const next = await Promise.race(pending.values())
      if (next === null) {
        watchRoutes()
        continue
      }
      const { key, result } = next
      if (result.done) {
        pending.delete(key)
        continue
      }
      pending.set(
        key,
        iterators.get(key)!.next().then((value) => ({ key, result: value }))
      )
      const route = routes.get(key)!
      const prefix = `${route.configRef ?? route.descriptor.driverId}${
        route.aiMemoryEnv ? `@${aiMemoryScopeKey(route.aiMemoryEnv)}` : ''
      }`
      yield {
        ...result.value,
        events: result.value.events.map((event) => ({
          ...event,
          eventId: `${prefix}:${event.eventId}`,
        })),
      }
      // The consumer still resolves the driver of a closing session while it
      // handles thread.closed, so the route is dropped only after that batch.
      for (const event of result.value.events) {
        if (event.payload.type === 'thread.closed') {
          this.#sessionDrivers.delete(event.sessionId)
        }
      }
    }
  }

  async respond(input: AgentServerResponse) {
    await this.#requiredSessionDriver(input.sessionId).driver.respond(input)
  }

  async interrupt(input: InterruptAgentSession) {
    await this.#requiredSessionDriver(input.sessionId).driver.interrupt(input)
  }

  async forkSession(input: {
    sessionId: string
    newSessionId: string
    generationFence: string
    lastTurnId?: string | null
  }): Promise<AgentSessionBinding> {
    const routed = this.#requiredSessionDriver(input.sessionId)
    if (
      !('forkSession' in routed.driver) ||
      typeof routed.driver.forkSession !== 'function'
    ) {
      throw new Error(
        `Driver ${routed.descriptor.driverId} does not support session fork.`
      )
    }
    const binding = await routed.driver.forkSession(input)
    this.#sessionDrivers.set(binding.sessionId, routedDriverKey(routed))
    return binding
  }

  diagnostics() {
    const diagnostics = [...this.#drivers.values()].flatMap(({ driver }) =>
      driver.diagnostics ? [driver.diagnostics()] : []
    )
    return {
      processIds: unique(diagnostics.flatMap(({ processIds }) => processIds)),
      driverGeneration: Math.max(
        0,
        ...diagnostics.map(({ driverGeneration }) => driverGeneration)
      ),
    }
  }

  async shutdown(reason: ShutdownReason) {
    await Promise.all(
      [...this.#drivers.values()].map(({ driver }) => driver.shutdown(reason))
    )
  }

  #requiredProfileDriver(profile: ExecutionProfile) {
    if (!this.supportsExecutionProfile(profile)) {
      throw new Error(
        `Execution profile requires unavailable Driver ${profile.driver.driverId}@${profile.driver.requiredContractVersion}.`
      )
    }
    return this.#profileDriver(profile)!
  }

  /** The route a new or resumed session runs on: a bot's own route when its profile carries an ai-memory env. */
  async #sessionRoute(profile: ExecutionProfile): Promise<RoutedAgentDriver> {
    const base = this.#requiredProfileDriver(profile)
    const aiMemoryEnv = profile.aiMemoryEnv
    const derive = this.#deriveBotDriver
    if (!aiMemoryEnv || !derive) return base
    const key = routedDriverKey({ ...base, aiMemoryEnv })
    const existing = this.#drivers.get(key)
    if (existing) return existing
    let deriving = this.#derivingBotDrivers.get(key)
    if (!deriving) {
      deriving = (async () => {
        const derived = derive(base, aiMemoryEnv)
        if (!derived) return base
        if (!this.#initializeInput) {
          throw new Error('Agent Driver Router must initialize before starting a session.')
        }
        await derived.driver.initialize(this.#initializeInput)
        this.#drivers.set(key, derived)
        const added = this.#routeAdded
        this.#routeAdded = createSignal()
        added.resolve()
        return derived
      })().finally(() => this.#derivingBotDrivers.delete(key))
      this.#derivingBotDrivers.set(key, deriving)
    }
    return deriving
  }

  #requiredSessionDriver(sessionId: string) {
    const key = this.#requiredSessionDriverId(sessionId)
    return this.#drivers.get(key)!
  }

  #requiredSessionDriverId(sessionId: string) {
    const key = this.#sessionDrivers.get(sessionId)
    if (!key) throw new Error(`Session ${sessionId} has no routed Driver.`)
    return key
  }

  #profileDriver(profile: ExecutionProfile) {
    const exact = this.#drivers.get(
      driverRouteKey(profile.driver.driverId, profile.driver.configRef)
    )
    if (exact || profile.driver.configRef) return exact
    return [...this.#drivers.values()].find(
      (route) => route.descriptor.driverId === profile.driver.driverId
    )
  }
}

function routedDriverKey(
  driver: Pick<RoutedAgentDriver, 'descriptor' | 'configRef' | 'aiMemoryEnv'>
) {
  const key = driverRouteKey(driver.descriptor.driverId, driver.configRef)
  return driver.aiMemoryEnv ? `${key}\u0000${aiMemoryScopeKey(driver.aiMemoryEnv)}` : key
}

/** A bot's scope; a renamed bot (new project) gets a new process, since the env is fixed at spawn. */
function aiMemoryScopeKey(env: AiMemoryEnv) {
  return `${env.AI_MEMORY_WORKSPACE}/${env.AI_MEMORY_PROJECT}`
}

const ROUTE_ADDED = '\u0000route-added'

function createSignal() {
  let resolve!: () => void
  const promise = new Promise<void>((r) => {
    resolve = r
  })
  return { promise, resolve }
}

function driverRouteKey(driverId: string, configRef?: string) {
  return `${driverId}\u0000${configRef ?? ''}`
}

function unique<T>(values: T[]) {
  return [...new Set(values)]
}
