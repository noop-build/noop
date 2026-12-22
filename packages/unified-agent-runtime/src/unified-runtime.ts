import {
  CLAUDE_DRIVER_DESCRIPTOR,
  ClaudeAgentDriver,
  type ClaudeAgentDriverConfig,
  type ClaudeCredential,
} from './drivers/claude/index.js'
import {
  CODEX_DRIVER_DESCRIPTOR,
  CodexAgentDriver,
  type CodexAgentDriverConfig,
} from './drivers/codex/index.js'
import {
  OPENCODE_DRIVER_DESCRIPTOR,
  OpenCodeAgentDriver,
  type OpenCodeAgentDriverConfig,
} from './drivers/opencode/index.js'
import type {
  AiMemoryEnv,
  CodexAccountKind,
  OpenVaultTurn,
  ResolvedAgentDriver,
  SessionMcpResolver,
} from '@noop-build/agent-runtime-contracts'
import { AgentDriverRegistry } from './driver-registry.js'
import { AgentDriverRouter, type RoutedAgentDriver } from './driver-router.js'
import { AcpAgentDriver, type AcpAgentProfile } from './drivers/acp/acp-agent-driver.js'
import { COPILOT_ACP_PROFILE } from './drivers/acp/copilot-acp-profile.js'
import { GROK_ACP_PROFILE } from './drivers/acp/grok-acp-profile.js'
import {
  createHermesAcpProfile,
  HERMES_DRIVER_DESCRIPTOR,
  type HermesAcpDriverConfig,
} from './drivers/acp/hermes-acp-profile.js'
import {
  PI_DRIVER_DESCRIPTOR,
  PiRpcAgentDriver,
  type PiRpcAgentDriverConfig,
} from './drivers/pi/pi-rpc-driver.js'
import {
  createUniversalDriverDescriptor,
  UniversalCliAgentDriver,
  type UniversalCliAgentSpec,
} from './drivers/universal-cli/universal-cli-driver.js'

export type UnifiedCodexDriverSpec = CodexAgentDriverConfig & {
  driverId: 'codex'
  configRef?: string
}

export type UnifiedClaudeDriverSpec = Omit<
  ClaudeAgentDriverConfig,
  'credential'
> & {
  driverId: 'claude'
  credential: ClaudeCredential
  configRef?: string
}

export type UnifiedOpenCodeDriverSpec = OpenCodeAgentDriverConfig & {
  driverId: 'opencode'
  configRef?: string
}

export type UnifiedPiDriverSpec = PiRpcAgentDriverConfig & {
  driverId: 'pi'
  configRef?: string
}

export type UnifiedHermesDriverSpec = HermesAcpDriverConfig & {
  driverId: 'hermes'
  configRef?: string
}

/** Detected CLI agents that speak ACP get structured events instead of plain CLI text. */
const ACP_PROFILES: Record<string, AcpAgentProfile | undefined> = {
  grok: GROK_ACP_PROFILE,
  copilot: COPILOT_ACP_PROFILE,
}

function createDetectedAgentDriver(spec: UniversalCliAgentSpec) {
  const profile = ACP_PROFILES[spec.driverId]
  if (!profile) return new UniversalCliAgentDriver(spec)
  if (spec.driverId === 'copilot' && spec.hookPluginDir) {
    return new AcpAgentDriver({ ...profile, args: [...profile.args, '--plugin-dir', spec.hookPluginDir] }, spec)
  }
  return new AcpAgentDriver(profile, spec)
}

export type UnifiedUniversalDriverSpec = {
  driverId: 'universal'
  spec: UniversalCliAgentSpec
  configRef?: string
}

export type UnifiedAgentDriverSpec =
  | UnifiedCodexDriverSpec
  | UnifiedClaudeDriverSpec
  | UnifiedOpenCodeDriverSpec
  | UnifiedPiDriverSpec
  | UnifiedHermesDriverSpec
  | UnifiedUniversalDriverSpec

export type CreateUnifiedAgentRuntimeInput = {
  drivers: readonly UnifiedAgentDriverSpec[]
  /** Shared environment variables injected into every driver (e.g. orchestration bridge URL/token or cloud sandbox metadata). */
  sharedEnvironment?: Record<string, string>
  openVaultTurn?: OpenVaultTurn
  /** The host's MCP servers for each session; every driver calls it when a session starts. */
  resolveSessionMcpServers?: SessionMcpResolver
}

export function createStandardDriverRegistry(
  universalSpecs: readonly UniversalCliAgentSpec[] = []
): AgentDriverRegistry {
  const registry = new AgentDriverRegistry()
  registry.register({
    descriptor: CODEX_DRIVER_DESCRIPTOR,
    create(input) {
      return new CodexAgentDriver(input.configuration as CodexAgentDriverConfig)
    },
  })
  registry.register({
    descriptor: OPENCODE_DRIVER_DESCRIPTOR,
    create(input) {
      return new OpenCodeAgentDriver(
        input.configuration as OpenCodeAgentDriverConfig
      )
    },
  })
  registry.register({
    descriptor: CLAUDE_DRIVER_DESCRIPTOR,
    create(input) {
      return new ClaudeAgentDriver(
        input.configuration as ClaudeAgentDriverConfig
      )
    },
  })
  registry.register({
    descriptor: PI_DRIVER_DESCRIPTOR,
    create(input) {
      return new PiRpcAgentDriver(input.configuration as PiRpcAgentDriverConfig)
    },
  })
  registry.register({
    descriptor: HERMES_DRIVER_DESCRIPTOR,
    create(input) {
      const config = input.configuration as HermesAcpDriverConfig
      return new AcpAgentDriver(createHermesAcpProfile(config), config)
    },
  })
  const registeredUniversalIds = new Set<string>()
  for (const spec of universalSpecs) {
    // Several lanes of one agent (e.g. Copilot accounts) share one descriptor.
    if (registeredUniversalIds.has(spec.driverId)) continue
    registeredUniversalIds.add(spec.driverId)
    registry.register({
      descriptor:
        ACP_PROFILES[spec.driverId]?.descriptor ??
        createUniversalDriverDescriptor(spec.driverId),
      create() {
        return createDetectedAgentDriver(spec)
      },
    })
  }
  return registry
}

/**
 * Environment-agnostic multi-agent unification factory.
 * Works identically inside:
 * 1. Local Desktop (`local-runtime-host` -> `orchestration-worker`)
 * 2. Cloud / Web Sandbox (`sandbox-service` -> container `orchestration-worker`)
 */
export function createUnifiedAgentRuntime(
  input: CreateUnifiedAgentRuntimeInput
): ResolvedAgentDriver {
  if (input.drivers.length === 0) {
    throw new Error(
      'createUnifiedAgentRuntime requires at least one configured agent driver.'
    )
  }

  const sharedEnv = input.sharedEnvironment ?? {}
  const openVaultTurn = input.openVaultTurn
  const sessionMcp = input.resolveSessionMcpServers
    ? { resolveSessionMcpServers: input.resolveSessionMcpServers }
    : {}
  const universalSpecs = input.drivers
    .filter(
      (entry): entry is UnifiedUniversalDriverSpec =>
        entry.driverId === 'universal'
    )
    .map((entry) => ({
      ...entry.spec,
      ...sessionMcp,
      openVaultTurn,
      environment: {
        ...sharedEnv,
        ...(entry.spec.environment ?? {}),
      },
    }))

  const registry = createStandardDriverRegistry(universalSpecs)
  // Each Codex / OpenCode route's driver config, to start a per-bot process from it (deriveBotDriver).
  const codexConfigs = new Map<string | undefined, CodexAgentDriverConfig>()
  const openCodeConfigs = new Map<string | undefined, OpenCodeAgentDriverConfig>()

  const routed: RoutedAgentDriver[] = input.drivers.map((entry) => {
    if (entry.driverId === 'universal') {
      const mergedSpec: UniversalCliAgentSpec = {
        ...entry.spec,
        ...sessionMcp,
        openVaultTurn,
        environment: {
          ...sharedEnv,
          ...(entry.spec.environment ?? {}),
        },
      }
      const driver = createDetectedAgentDriver(mergedSpec)
      return {
        descriptor: driver.descriptor(),
        driver,
        ...(entry.configRef ? { configRef: entry.configRef } : {}),
      }
    }

    if (entry.driverId === 'codex') {
      const { driverId: _id, configRef, ...codexCfg } = entry
      const configuration: CodexAgentDriverConfig = {
        ...codexCfg,
        ...sessionMcp,
        environment: {
          ...sharedEnv,
          ...(codexCfg.environment ?? {}),
        },
      }
      codexConfigs.set(configRef, configuration)
      const resolved = registry.create({ driverId: 'codex', configuration })
      return {
        ...resolved,
        ...(configRef ? { configRef } : {}),
        ...(codexCfg.kind ? { kind: codexCfg.kind as CodexAccountKind } : {}),
      }
    }

    if (entry.driverId === 'claude') {
      const { driverId: _id, configRef, ...claudeCfg } = entry
      const resolved = registry.create({
        driverId: 'claude',
        configuration: {
          ...claudeCfg,
          ...sessionMcp,
          environment: {
            ...sharedEnv,
            ...(claudeCfg.environment ?? {}),
          },
        },
      })
      return {
        ...resolved,
        ...(configRef ? { configRef } : {}),
      }
    }

    if (entry.driverId === 'opencode') {
      const { driverId: _id, configRef, ...openCodeCfg } = entry
      openCodeConfigs.set(configRef, { ...openCodeCfg, ...sessionMcp })
      const resolved = registry.create({
        driverId: 'opencode',
        configuration: {
          ...openCodeCfg,
          ...sessionMcp,
          environment: {
            ...sharedEnv,
            ...(openCodeCfg.environment ?? {}),
          },
        },
      })
      return {
        ...resolved,
        ...(configRef ? { configRef } : {}),
      }
    }

    if (entry.driverId === 'pi') {
      const { driverId: _id, configRef, ...piCfg } = entry
      const resolved = registry.create({
        driverId: 'pi',
        configuration: {
          ...piCfg,
          ...sessionMcp,
          environment: {
            ...sharedEnv,
            ...(piCfg.environment ?? {}),
          },
        },
      })
      return {
        ...resolved,
        ...(configRef ? { configRef } : {}),
      }
    }

    const { driverId: _id, configRef, ...hermesCfg } = entry
    const resolved = registry.create({
      driverId: 'hermes',
      configuration: {
        ...hermesCfg,
        ...sessionMcp,
        openVaultTurn,
        environment: {
          ...sharedEnv,
          ...(hermesCfg.environment ?? {}),
        },
      },
    })
    return {
      ...resolved,
      ...(configRef ? { configRef } : {}),
    }
  })

  const router = new AgentDriverRouter(routed, {
    skillsRoot: sharedEnv.NOOP_UNIFIED_SKILLS_ROOT,
    deriveBotDriver: (base, aiMemoryEnv) =>
      base.descriptor.driverId === 'codex'
        ? deriveCodexBotDriver(base, codexConfigs.get(base.configRef), aiMemoryEnv)
        : base.descriptor.driverId === 'opencode'
          ? deriveOpenCodeBotDriver(base, openCodeConfigs.get(base.configRef), aiMemoryEnv)
          : null,
  })
  return {
    descriptor: router.descriptor(),
    driver: router,
  }
}

/**
 * One `codex app-server` per (bot, account): Codex gives hook commands the
 * app-server's start-time environment, so a bot's sessions need a process of
 * their own with the bot's ai-memory env. It reuses the account lane's config
 * but no quota file or accountRef, so only the account's own process polls
 * and writes the account quota.
 */
export function deriveCodexBotDriver(
  base: RoutedAgentDriver,
  config: CodexAgentDriverConfig | undefined,
  aiMemoryEnv: AiMemoryEnv
): RoutedAgentDriver {
  if (!config) {
    throw new Error(`No Codex driver config for route ${base.configRef ?? 'codex'}.`)
  }
  return {
    descriptor: base.descriptor,
    driver: new CodexAgentDriver(codexBotDriverConfig(config, aiMemoryEnv)),
    ...(base.configRef ? { configRef: base.configRef } : {}),
    ...(base.kind ? { kind: base.kind } : {}),
    aiMemoryEnv,
  }
}

/** The account lane's Codex config for one bot's app-server. */
export function codexBotDriverConfig(
  config: CodexAgentDriverConfig,
  aiMemoryEnv: AiMemoryEnv
): CodexAgentDriverConfig {
  const { quotaFile: _quotaFile, accountRef: _accountRef, ...laneConfig } = config
  return {
    ...laneConfig,
    environment: { ...(laneConfig.environment ?? {}), ...aiMemoryEnv },
  }
}

/**
 * One `opencode acp` per bot: ai-memory's OpenCode plugin runs inside that
 * process and reads the scope from its environment, so a bot's sessions need
 * a process of their own with the bot's ai-memory env.
 */
export function deriveOpenCodeBotDriver(
  base: RoutedAgentDriver,
  config: OpenCodeAgentDriverConfig | undefined,
  aiMemoryEnv: AiMemoryEnv
): RoutedAgentDriver {
  if (!config) {
    throw new Error(`No OpenCode driver config for route ${base.configRef ?? 'opencode'}.`)
  }
  return {
    descriptor: base.descriptor,
    driver: new OpenCodeAgentDriver(openCodeBotDriverConfig(config, aiMemoryEnv)),
    ...(base.configRef ? { configRef: base.configRef } : {}),
    aiMemoryEnv,
  }
}

/** The OpenCode route's config for one bot's process: the same config layer, plus the bot's env. */
export function openCodeBotDriverConfig(
  config: OpenCodeAgentDriverConfig,
  aiMemoryEnv: AiMemoryEnv
): OpenCodeAgentDriverConfig {
  return { ...config, environment: { ...(config.environment ?? {}), ...aiMemoryEnv } }
}
