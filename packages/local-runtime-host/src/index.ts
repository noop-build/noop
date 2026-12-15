export type { CodexQuota } from '@noop-build/agent-runtime-contracts'
export {
  defaultAccountRefAfterAdding,
  OPENAI_API_KEY_ACCOUNT_REF,
  parseCodexAccountKind,
} from '@noop-build/agent-runtime-contracts'
export type { CodexAccountKind } from '@noop-build/agent-runtime-contracts'
import { randomUUID } from 'node:crypto'
import { chmod, mkdir } from 'node:fs/promises'
import path from 'node:path'
import type {
  AgentProtocolNotification,
  AgentProtocolRequest,
  AgentProtocolResponse,
} from '@noop-build/agent-protocol'
import type { ExecutionProfile, SessionMcpResolver } from '@noop-build/agent-runtime-contracts'
import { EXECUTION_PROFILE_VERSION } from '@noop-build/agent-runtime-contracts'
import { createAppServer } from '@noop-build/app-server'
import {
  CODEX_DRIVER_DESCRIPTOR,
  verifyCodexBinary,
} from '@noop-build/codex-agent-driver'
import {
  CLAUDE_DRIVER_DESCRIPTOR,
  verifyClaudeBinary,
  type ClaudeMcpServers,
} from '@noop-build/claude-agent-driver'
import {
  OPENCODE_DRIVER_DESCRIPTOR,
  verifyOpenCodeBinary,
} from '@noop-build/opencode-agent-driver'
import {
  HERMES_DRIVER_DESCRIPTOR,
  PI_DRIVER_DESCRIPTOR,
  parseClaudeAccountLanes,
  parseCodexAccountLanes,
  type ClaudeAccountLane,
  type UniversalCliAgentSpec,
} from '@noop-build/unified-agent-runtime'
import { createInProcessLocalRuntime } from './in-process-runtime.js'
import { createCommandApprovalRuleFile } from './command-approval-rule-file.js'

export { createCodexAgentInputResolver } from './codex-agent-input-resolver.js'
export { parseCodexAccountLanes, parseClaudeAccountLanes }
export type { UniversalCliAgentSpec }

/** A detected CLI agent lane; `configRef` separates several lanes of one agent (e.g. Copilot accounts). */
export type LocalRuntimeUniversalDriverConfig = UniversalCliAgentSpec & {
  configRef?: string
}

export type ClaudeLaunchOverlay = {
  /** Flag settings (`--settings`). */
  settings?: Record<string, unknown>
  mcpServers?: ClaudeMcpServers
  /** Local plugin directories. */
  plugins?: string[]
  /** Noop's default reasoning effort (the SDK's `effort` option). */
  effort?: 'low' | 'medium' | 'high' | 'xhigh' | 'max'
}

export type PiLaunchOverlay = {
  /** Extension files (`--extension`). */
  extensions?: string[]
  /** Skill directories (`--skill`). */
  skills?: string[]
}

export type LocalRuntimePrimaryDriverConfig =
  | {
      driverId: 'codex'
      binary: string
      binarySha256: string
      home: string
      /** Launch settings shared by all accounts, including the default process without a lane. */
      configOverrides?: string[]
      accounts?: ReadonlyArray<{
        accountRef: string
        home: string
        quotaFile?: string
        kind?: string
        env?: Record<string, string>
        configOverrides?: string[]
      }>
    }
  | {
      driverId: 'opencode'
      binary: string
      binarySha256: string
      home: string
      copilotToken?: string
      model?: string
      /** Noop's OpenCode config layer (ai-memory's plugin, MCP server and skills); never written to OpenCode's files. */
      configOverlay?: Record<string, unknown>
    }
  | {
      driverId: 'claude'
      binary: string
      binarySha256: string
      home: string
      apiKey?: string
      accounts?: ReadonlyArray<ClaudeAccountLane>
      /** Noop's overlay for every Claude lane (e.g. ai-memory hooks, MCP server, skills plugin); never written to Claude's files. */
      overlay?: ClaudeLaunchOverlay
    }
  | {
      driverId: 'pi'
      binary: string
      binarySha256: string
      home: string
      model?: string
      copilotToken?: string
      /** Noop's overlay for every Pi process (ai-memory's extension and skills); never written to Pi's files. */
      overlay?: PiLaunchOverlay
    }
  | {
      driverId: 'hermes'
      binary: string
      binarySha256: string
      home: string
      model?: string
      copilotToken?: string
    }

export type LocalRuntimeHostConfig = {
  driver: LocalRuntimePrimaryDriverConfig
  additionalDrivers?: ReadonlyArray<LocalRuntimePrimaryDriverConfig>
  universalDrivers?: ReadonlyArray<LocalRuntimeUniversalDriverConfig>
  orchestrationBridge?: {
    url: string
    token: string
    binDir: string
    skillsDir: string
  }
  runtimeGeneration?: number
  stateDirectory?: string
  queueCapacity: number
  heartbeatIntervalMs: number
  shutdownTimeoutMs: number
  projects?: ReadonlyArray<{ projectId: string; workspaceRoot: string }>
  /** Noop's "always allow <command prefix>" rules file (`<NOOP_HOME>/approval-rules.json`). */
  approvalRulesFile?: string
  /** The host's MCP servers for each agent session (Noop's own server list). */
  resolveSessionMcpServers?: SessionMcpResolver
}

export type LocalInProcessClient = {
  request(request: AgentProtocolRequest): Promise<AgentProtocolResponse>
  notify(notification: AgentProtocolNotification): Promise<void>
  /** Resolves once the thread has events past `cursor` (or the signal aborts). */
  waitForEvents(input: {
    threadId: string
    cursor: string
    signal?: AbortSignal
  }): Promise<void>
  close(reason: string): Promise<void>
}

export type LocalRuntimeHost = {
  createInProcessClient(connectionId: string): LocalInProcessClient
  shutdown(reason: string): Promise<void>
}

/**
 * Single-process Local Runtime Host (Orca-style pure local architecture).
 * Runs `NoopAppServer` and `OrchestrationWorker` directly in the same Node process
 * via in-memory calls — eliminating extra App Server / Worker child processes and
 * Unix socket / heartbeat overhead.
 */
export async function startLocalRuntimeHost(
  config: LocalRuntimeHostConfig
): Promise<LocalRuntimeHost> {
  const allPrimaryDrivers: LocalRuntimePrimaryDriverConfig[] = [
    config.driver,
    ...(config.additionalDrivers ?? []).filter(
      (extra) => extra.driverId !== config.driver.driverId
    ),
  ]
  for (const drv of allPrimaryDrivers) {
    if (drv.driverId === 'codex') {
      await verifyCodexBinary(drv.binary, drv.binarySha256)
    } else if (drv.driverId === 'opencode') {
      await verifyOpenCodeBinary(drv.binary, drv.binarySha256)
    } else if (drv.driverId === 'claude') {
      await verifyClaudeBinary(drv.binary, drv.binarySha256)
    }
  }
  const runtimeId = 'local-desktop'
  const generation = config.runtimeGeneration ?? 1
  if (!Number.isSafeInteger(generation) || generation < 1) {
    throw new Error('Local runtime generation must be a positive integer.')
  }
  const bootId = `boot-${randomUUID()}`
  const stateDirectory =
    config.stateDirectory ?? path.join(config.driver.home, 'noop-runtime')
  const databasePath = path.join(stateDirectory, 'orchestration-worker.sqlite')

  await mkdir(stateDirectory, { recursive: true, mode: 0o700 })
  await chmod(stateDirectory, 0o700)
  process.env.NOOP_RUNTIME_STATE_DIRECTORY = stateDirectory

  const codexDriver = allPrimaryDrivers.find(
    (
      drv
    ): drv is Extract<LocalRuntimePrimaryDriverConfig, { driverId: 'codex' }> =>
      drv.driverId === 'codex'
  )
  const projectCatalog = (config.projects ?? []).map((project) => ({
    ...project,
    workspaceRef: `workspace:${project.projectId}`,
    executionProfile: localExecutionProfile(
      `workspace:${project.projectId}`,
      config.driver
    ),
    ...(codexDriver?.accounts?.length
      ? {
          accountRefs: codexDriver.accounts.map(
            (account) => account.accountRef
          ),
        }
      : {}),
  }))

  const inProcessRuntime = await createInProcessLocalRuntime({
    runtimeId,
    generation,
    bootId,
    databasePath,
    stateDirectory,
    queueCapacity: config.queueCapacity,
    shutdownTimeoutMs: config.shutdownTimeoutMs,
    primaryDrivers: allPrimaryDrivers,
    universalDrivers: config.universalDrivers ?? [],
    orchestrationBridge: config.orchestrationBridge,
    projects: projectCatalog,
    ...(config.resolveSessionMcpServers ? { resolveSessionMcpServers: config.resolveSessionMcpServers } : {}),
  })

  const appServer = createAppServer({
    runtime: inProcessRuntime,
    queueCapacity: config.queueCapacity,
    projects: projectCatalog,
    stateDirectory,
    ...(config.approvalRulesFile
      ? {
          commandApprovalRules: createCommandApprovalRuleFile(
            config.approvalRulesFile
          ),
        }
      : {}),
  })

  let state: 'ready' | 'draining' | 'stopped' = 'ready'

  return {
    createInProcessClient(connectionId) {
      const client = appServer.createInProcessClient(connectionId)
      return {
        request: (request) => client.request(request),
        notify: (notification) => client.notify(notification),
        waitForEvents: (input) => client.waitForEvents(input),
        close: (reason) => client.close(reason),
      }
    },
    async shutdown(reason) {
      if (state === 'stopped') return
      state = 'draining'
      await appServer.shutdown(reason).catch(() => undefined)
      state = 'stopped'
    },
  }
}

function localExecutionProfile(
  workspaceRef: string,
  driver: LocalRuntimeHostConfig['driver']
): ExecutionProfile {
  const descriptor =
    driver.driverId === 'codex'
      ? CODEX_DRIVER_DESCRIPTOR
      : driver.driverId === 'claude'
        ? CLAUDE_DRIVER_DESCRIPTOR
        : driver.driverId === 'pi'
          ? PI_DRIVER_DESCRIPTOR
          : driver.driverId === 'hermes'
            ? HERMES_DRIVER_DESCRIPTOR
            : OPENCODE_DRIVER_DESCRIPTOR
  return {
    profileVersion: EXECUTION_PROFILE_VERSION,
    driver: {
      driverId: descriptor.driverId,
      requiredContractVersion: descriptor.contractVersion,
    },
    ...(driver.driverId === 'opencode' && driver.model
      ? { modelRef: driver.model }
      : {}),
    workspaceRef,
    approvalPolicy: { policyRef: 'never' },
    toolGrants: ['noop:browser'],
    mcpServerRefs: [],
    credentialRefs:
      driver.driverId === 'opencode' ? ['model:github-copilot'] : [],
  }
}

export {
  createPrivateRuntimeEndpoint,
  removePrivateRuntimeEndpoint,
} from './private-runtime-endpoint.js'
export { AgentDriverRegistry } from './driver-registry.js'
