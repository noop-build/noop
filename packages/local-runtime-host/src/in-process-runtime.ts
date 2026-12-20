import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type {
  AgentRuntime,
  CodexAccountKind,
  ExecutionProfile,
  RuntimeAcceptance,
  RuntimeCommandIntent,
  RuntimeCursor,
  RuntimeEvent,
  RuntimeEventBatch,
  RuntimeSnapshot,
  SessionMcpResolver,
  ShutdownReason,
} from '@noop-build/agent-runtime-contracts'
import { cwdFromWorkspaceRef, parseCodexAccountKind } from '@noop-build/agent-runtime-contracts'
import {
  canonicalRuntimeCommandPayloadDigest,
  createOrchestrationWorker,
  openSQLiteRuntimeStore,
} from '@noop-build/orchestration-worker'
import {
  createCodexExecutionOptionsResolver,
  createUnifiedAgentRuntime,
  type ClaudeAccountLane,
  type UnifiedAgentDriverSpec,
  type UnifiedClaudeDriverSpec,
} from '@noop-build/unified-agent-runtime'
import { cliStorageEnvironment, localClaudeHome } from '@noop-build/unified-agent-runtime/harness-environment'
import { createCodexAgentInputResolver } from './codex-agent-input-resolver.js'
import type {
  LocalRuntimePrimaryDriverConfig,
  LocalRuntimeHostConfig,
  LocalRuntimeUniversalDriverConfig,
} from './index.js'

const SQLITE_OUTBOX_CAPACITY = 4_096

export type InProcessLocalRuntimeProject = {
  projectId: string
  workspaceRoot: string
  workspaceRef: string
  executionProfile: ExecutionProfile
  accountRefs?: readonly string[]
}

export type InProcessLocalRuntime = AgentRuntime & {
  waitForEvents(
    cursor: RuntimeCursor,
    options?: { signal?: AbortSignal }
  ): Promise<void>
}

export async function createInProcessLocalRuntime(input: {
  runtimeId: string
  generation: number
  bootId: string
  databasePath: string
  stateDirectory: string
  queueCapacity: number
  shutdownTimeoutMs: number
  primaryDrivers: readonly LocalRuntimePrimaryDriverConfig[]
  universalDrivers: readonly LocalRuntimeUniversalDriverConfig[]
  orchestrationBridge?: LocalRuntimeHostConfig['orchestrationBridge']
  unifiedSkillsRoot?: string
  projects: readonly InProcessLocalRuntimeProject[]
  resolveSessionMcpServers?: SessionMcpResolver
}): Promise<InProcessLocalRuntime> {
  const resolveWorkspace = createLocalWorkspaceResolver(input.projects)

  const driverSpecs = buildUnifiedDriverSpecs({
    stateDirectory: input.stateDirectory,
    primaryDrivers: input.primaryDrivers,
    universalDrivers: input.universalDrivers,
    queueCapacity: input.queueCapacity,
    shutdownTimeoutMs: input.shutdownTimeoutMs,
    resolveWorkspace,
  })

  const sharedEnvironment = buildOrchestrationBridgeEnvironment(
    input.orchestrationBridge
  )
  if (input.unifiedSkillsRoot) {
    sharedEnvironment.NOOP_UNIFIED_SKILLS_ROOT = input.unifiedSkillsRoot
  }

  const resolvedDriver = createUnifiedAgentRuntime({
    drivers: driverSpecs,
    sharedEnvironment,
    openVaultTurn: input.orchestrationBridge?.openVaultTurn,
    ...(input.resolveSessionMcpServers ? { resolveSessionMcpServers: input.resolveSessionMcpServers } : {}),
  })

  const runtimeStore = await openSQLiteRuntimeStore({
    databasePath: input.databasePath,
    runtimeId: input.runtimeId,
    generation: input.generation,
    bootId: input.bootId,
    maxUnacknowledgedEvents: Math.max(
      input.queueCapacity,
      SQLITE_OUTBOX_CAPACITY
    ),
    commandHistoryCapacity: input.queueCapacity * 4,
  })
  const store = runtimeStore.store

  const bufferedEvents: Array<{ sequence: number; event: RuntimeEvent }> = []
  const eventWaiters = new Set<() => void>()
  let lastDrainedSequence = 0
  let draining = false
  let commandChain: Promise<unknown> = Promise.resolve()
  let flushChain: Promise<void> = Promise.resolve()

  const wakeEventWaiters = () => {
    for (const waiter of eventWaiters) waiter()
    eventWaiters.clear()
  }

  const drainOutbox = () => {
    const next = flushChain.then(async () => {
      if (draining) return
      const drained = await store.acknowledgeOutbox()
      if (drained.events.length === 0) return

      let appended = false
      for (const envelope of drained.events) {
        if (envelope.sequence <= lastDrainedSequence) continue
        lastDrainedSequence = envelope.sequence
        bufferedEvents.push({
          sequence: envelope.sequence,
          event: {
            eventId: envelope.eventId,
            sessionId: envelope.sessionId,
            cursor: String(envelope.sequence),
            payload: envelope.agentEvent.event,
          },
        })
        appended = true
      }

      // No size cap: these events are already acknowledged out of the durable outbox, so
      // dropping any would lose them permanently. events() prunes consumed entries.
      if (appended) wakeEventWaiters()
    })
    flushChain = next.then(
      () => undefined,
      () => undefined
    )
    return next
  }

  const worker = createOrchestrationWorker({
    driver: resolvedDriver.driver,
    runtimeId: input.runtimeId,
    runtimeGeneration: input.generation,
    workspaceResolver: resolveWorkspace,
    runtimeStore: store,
    onEventsReady: () => drainOutbox(),
    driverId: resolvedDriver.descriptor.driverId,
    driverContractVersion: resolvedDriver.descriptor.contractVersion,
    commandHistoryCapacity: input.queueCapacity * 4,
  })

  await drainOutbox()

  return {
    dispatch(intent: RuntimeCommandIntent): Promise<RuntimeAcceptance> {
      const operation = commandChain.then(async () => {
        const requiredCapability =
          intent.requiredCapability ?? intent.command.kind
        const acceptance = await worker.dispatch({
          ...intent,
          runtimeId: intent.runtimeId ?? input.runtimeId,
          generation: intent.generation ?? input.generation,
          requiredCapability,
          payloadDigest:
            intent.payloadDigest ??
            canonicalRuntimeCommandPayloadDigest({
              requiredCapability,
              command: intent.command,
            }),
        })
        await drainOutbox()
        return acceptance
      })
      commandChain = operation.then(
        () => undefined,
        () => undefined
      )
      return operation
    },

    // Readers only wait for drains already queued: the worker signals onEventsReady after
    // every append, and a drain per reader call re-read the whole durable state each time.
    async *events(cursor: RuntimeCursor): AsyncIterable<RuntimeEventBatch> {
      await flushChain
      const after = parseCursorValue(cursor.value)
      const matching = bufferedEvents.filter((entry) => entry.sequence > after)
      if (matching.length === 0) return

      const pruneIndex = bufferedEvents.findIndex(
        (entry) => entry.sequence > after
      )
      if (pruneIndex > 0) {
        bufferedEvents.splice(0, pruneIndex)
      }

      yield {
        cursor: { value: String(matching.at(-1)!.sequence) },
        events: matching.map((entry) => entry.event),
      }
    },

    async waitForEvents(
      cursor: RuntimeCursor,
      options?: { signal?: AbortSignal }
    ): Promise<void> {
      await flushChain
      const after = parseCursorValue(cursor.value)
      if (bufferedEvents.some((entry) => entry.sequence > after)) return
      if (draining || options?.signal?.aborted) return

      await new Promise<void>((resolve) => {
        const done = () => {
          eventWaiters.delete(done)
          options?.signal?.removeEventListener('abort', done)
          resolve()
        }
        eventWaiters.add(done)
        options?.signal?.addEventListener('abort', done, { once: true })
      })
    },

    async snapshot(): Promise<RuntimeSnapshot> {
      await drainOutbox()
      return await worker.snapshot()
    },

    async shutdown(reason: ShutdownReason): Promise<void> {
      if (draining) return
      draining = true
      wakeEventWaiters()
      try {
        await worker.shutdown(reason)
      } finally {
        await runtimeStore.close().catch(() => undefined)
      }
    },
  }
}

function createLocalWorkspaceResolver(projects: readonly InProcessLocalRuntimeProject[]) {
  // Every harness gets its cwd here, and a harness cannot start in a missing
  // directory: a folder deleted since the project was listed is recreated.
  const existing = (root: string) => {
    mkdirSync(root, { recursive: true })
    return root
  }
  return (workspaceRef: string) => {
    const cwd = cwdFromWorkspaceRef(workspaceRef)
    if (cwd) return existing(cwd)
    const project = projects.find(
      (candidate) => candidate.workspaceRef === workspaceRef
    )
    if (project) return existing(project.workspaceRoot)
    throw new Error(
      `workspace_not_found: Project ${workspaceRef} is not in the local project catalog.`
    )
  }
}

function buildOrchestrationBridgeEnvironment(bridge?: {
  url: string
  token: string
  binDir: string
  skillsDir: string
}): Record<string, string> {
  const env: Record<string, string> = {}
  if (!bridge) return env
  env.NOOP_ORCHESTRATION_URL = bridge.url
  env.NOOP_ORCHESTRATION_TOKEN = bridge.token
  env.NOOP_ORCHESTRATION_SKILLS_DIR = bridge.skillsDir
  if (bridge.binDir && process.env.PATH) {
    env.PATH = `${bridge.binDir}${path.delimiter}${process.env.PATH}`
  }
  return env
}

function buildUnifiedDriverSpecs(input: {
  stateDirectory: string
  primaryDrivers: readonly LocalRuntimePrimaryDriverConfig[]
  universalDrivers: readonly LocalRuntimeUniversalDriverConfig[]
  queueCapacity: number
  shutdownTimeoutMs: number
  resolveWorkspace: (workspaceRef: string) => string
}): UnifiedAgentDriverSpec[] {
  const specs: UnifiedAgentDriverSpec[] = []

  for (const drv of input.primaryDrivers) {
    if (drv.driverId === 'codex') {
      const lanes: Array<{
        accountRef: string | null
        home: string
        quotaFile?: string
        kind: CodexAccountKind
        env?: Record<string, string>
        configOverrides?: string[]
      }> =
        drv.accounts && drv.accounts.length > 0
          ? drv.accounts.map((lane) => ({
              accountRef: lane.accountRef,
              home: lane.home,
              quotaFile: lane.quotaFile,
              kind: lane.kind
                ? parseCodexAccountKind(lane.kind)
                : ('chatgpt' as const),
              env: lane.env,
              configOverrides: lane.configOverrides,
            }))
          : [{ accountRef: null, home: drv.home, kind: 'chatgpt' }]

      const binarySha256 = drv.binarySha256?.trim() || sha256File(drv.binary)
      for (const lane of lanes) {
        mkdirSync(lane.home, { recursive: true })
        specs.push({
          driverId: 'codex',
          codexBinary: drv.binary,
          codexBinarySha256: binarySha256,
          codexHome: lane.home,
          quotaFile: lane.quotaFile,
          accountRef: lane.accountRef ?? undefined,
          configOverrides: [...(lane.configOverrides ?? []), ...(drv.configOverrides ?? [])],
          environment: lane.env ?? {},
          kind: lane.kind,
          pendingRequestCapacity: input.queueCapacity,
          requestTimeoutMs: 15_000,
          shutdownTimeoutMs: input.shutdownTimeoutMs,
          inputResolver: createCodexAgentInputResolver(),
          executionOptionsResolver: createCodexExecutionOptionsResolver({
            resolveWorkspace: input.resolveWorkspace,
          }),
          ...(lane.accountRef
            ? { configRef: `codex-account:${lane.accountRef}` }
            : {}),
        })
      }
      continue
    }

    if (drv.driverId === 'opencode') {
      mkdirSync(drv.home, { recursive: true })
      const copilotToken = drv.copilotToken?.trim() || undefined
      if (!copilotToken) {
        rmSync(path.join(drv.home, 'data', 'opencode', 'auth.json'), {
          force: true,
        })
      }
      specs.push({
        driverId: 'opencode',
        binary: drv.binary,
        binarySha256: drv.binarySha256?.trim() || sha256File(drv.binary),
        home: drv.home,
        model: drv.model?.trim() || undefined,
        copilotToken,
        ...(drv.configOverlay ? { configOverlay: drv.configOverlay } : {}),
        pendingRequestCapacity: input.queueCapacity,
        requestTimeoutMs: 120_000,
        shutdownTimeoutMs: input.shutdownTimeoutMs,
      })
      continue
    }

    if (drv.driverId === 'claude') {
      const lanes: ReadonlyArray<
        | ClaudeAccountLane
        | { accountRef: string | null; home: string; apiKey: string }
      > =
        drv.accounts && drv.accounts.length > 0
          ? drv.accounts
          : drv.apiKey?.trim()
            ? [{ accountRef: null, home: drv.home, apiKey: drv.apiKey.trim() }]
            : [
                {
                  accountRef: 'claude-local',
                  home: path.join(os.homedir(), '.claude'),
                  localCli: true,
                },
              ]
      const binarySha256 = drv.binarySha256?.trim() || sha256File(drv.binary)
      for (const lane of lanes) {
        const claudeConfigDir = 'localCli' in lane
          ? localClaudeHome(path.join(drv.home, 'local'), lane.home)
          : lane.home
        mkdirSync(claudeConfigDir, { recursive: true })
        specs.push({
          driverId: 'claude',
          claudeBinary: drv.binary,
          claudeBinarySha256: binarySha256,
          claudeConfigDir,
          credential:
            'localCli' in lane
              ? ({ type: 'localCli' } as const)
              : 'oauthToken' in lane
                ? ({ type: 'oauth', oauthToken: lane.oauthToken } as const)
                : ({ type: 'apiKey', apiKey: lane.apiKey } as const),
          accountRef: lane.accountRef ? `claude:${lane.accountRef}` : undefined,
          ...(drv.overlay?.settings
            ? { settings: drv.overlay.settings as UnifiedClaudeDriverSpec['settings'] }
            : {}),
          ...(drv.overlay?.mcpServers ? { mcpServers: drv.overlay.mcpServers } : {}),
          ...(drv.overlay?.plugins ? { plugins: drv.overlay.plugins } : {}),
          ...(drv.overlay?.effort ? { effort: drv.overlay.effort } : {}),
          // The default for sessions without a bot-specific permission mode.
          permissionMode: 'bypassPermissions',
          pendingRequestCapacity: input.queueCapacity,
          requestTimeoutMs: 120_000,
          shutdownTimeoutMs: input.shutdownTimeoutMs,
          ...(lane.accountRef
            ? { configRef: `claude-account:${lane.accountRef}` }
            : {}),
        })
      }
      continue
    }

    if (drv.driverId === 'pi') {
      mkdirSync(drv.home, { recursive: true })
      const copilotToken = drv.copilotToken?.trim() || undefined
      specs.push({
        driverId: 'pi',
        binary: drv.binary,
        binarySha256: drv.binarySha256?.trim() || sha256File(drv.binary),
        home: drv.home,
        // No model: Pi runs with its own default for the current login.
        model: drv.model?.trim() || undefined,
        ...(drv.overlay?.extensions ? { extensions: drv.overlay.extensions } : {}),
        ...(drv.overlay?.skills ? { skills: drv.overlay.skills } : {}),
        environment: copilotToken
          ? { COPILOT_GITHUB_TOKEN: copilotToken }
          : undefined,
      })
      continue
    }

    if (drv.driverId === 'hermes') {
      mkdirSync(drv.home, { recursive: true })
      const copilotToken = drv.copilotToken?.trim() || undefined
      specs.push({
        driverId: 'hermes',
        binary: drv.binary,
        binarySha256: drv.binarySha256?.trim() || sha256File(drv.binary),
        home: drv.home,
        model: drv.model?.trim() || undefined,
        copilotToken,
        environment: copilotToken
          ? { COPILOT_GITHUB_TOKEN: copilotToken }
          : undefined,
      })
    }
  }

  for (const { configRef, ...spec } of input.universalDrivers) {
    spec.environment = {
      ...spec.environment,
      ...cliStorageEnvironment(input.stateDirectory, spec.driverId, spec.accountRef),
    }
    specs.push({ driverId: 'universal', spec, ...(configRef ? { configRef } : {}) })
  }

  return specs
}

function parseCursorValue(value: string) {
  const parsed = Number.parseInt(value, 10)
  return Number.isFinite(parsed) ? parsed : 0
}

function sha256File(filePath: string) {
  return createHash('sha256').update(readFileSync(filePath)).digest('hex')
}
