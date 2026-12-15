import type {
  DeepAgentDiscoveryResult,
  DeepAgentInstallSource,
} from './deep-agent-discovery'
import type { DesktopAgentCliModel, DesktopAgentCliModelsEntry } from './agent-cli-models'
import type { DesktopAgentReadiness } from './agent-readiness'
import {
  DESKTOP_LOCAL_AGENT_CATALOG,
  type DesktopLocalAgentAvailability,
  type DesktopLocalAgentId,
} from '../shared/local-agents'

export type DesktopLocalAgentStatus = {
  id: DesktopLocalAgentId
  name: string
  vendor?: string
  summary: string
  protocol: 'codex-app-server' | 'claude-sdk' | 'acp' | 'pi-rpc' | 'cli-stream'
  management: 'supported' | 'coming-soon'
  availability: DesktopLocalAgentAvailability
  detected: boolean
  executablePath: string | null
  source: DeepAgentInstallSource | null
  managed: boolean
  /** The CLI's own model list, for agents whose picker is read from their CLI. */
  models?: DesktopAgentCliModel[]
  modelsError?: string | null
  /** The last sign-in / API key check, kept in memory by main. */
  readiness?: DesktopAgentReadiness
  /** True while main runs the agent's login command. */
  signingIn?: boolean
  /** Set when the last sign-in ended with the agent still not ready; reason is the CLI's last output line. */
  signInFailure?: { reason: string | null }
}

export type DesktopLocalAgentSnapshot = {
  scanning: boolean
  runtimeSupported: boolean
  agents: DesktopLocalAgentStatus[]
}

export function buildDesktopLocalAgentSnapshot(options: {
  discovery: DeepAgentDiscoveryResult
  managedAgentIds: readonly DesktopLocalAgentId[]
  scanning?: boolean
  cliModels?: Partial<Record<DesktopLocalAgentId, DesktopAgentCliModelsEntry>>
  readiness?: ReadonlyMap<DesktopLocalAgentId, DesktopAgentReadiness>
  signingIn?: ReadonlySet<DesktopLocalAgentId>
  signInFailures?: ReadonlyMap<DesktopLocalAgentId, string | null>
}): DesktopLocalAgentSnapshot {
  const managed = new Set(options.managedAgentIds)
  return {
    scanning: options.scanning === true,
    runtimeSupported: options.discovery.runtime.supported,
    agents: DESKTOP_LOCAL_AGENT_CATALOG.map((entry) => {
      const detected = options.discovery.agents.find(
        (agent) => agent.id === entry.id
      )
      const availability = resolveAvailability(
        entry.management,
        Boolean(detected)
      )
      const cliModels = options.cliModels?.[entry.id]
      const readiness = options.readiness?.get(entry.id)
      return {
        id: entry.id,
        name: entry.name,
        vendor: entry.vendor,
        summary: entry.summary,
        protocol: entry.protocol,
        management: entry.management,
        availability,
        detected: Boolean(detected),
        executablePath: detected?.executablePath ?? null,
        source: detected?.source ?? null,
        managed: managed.has(entry.id),
        ...(cliModels
          ? { models: cliModels.models, modelsError: cliModels.error }
          : {}),
        ...(readiness ? { readiness } : {}),
        ...(options.signingIn?.has(entry.id) ? { signingIn: true } : {}),
        ...(options.signInFailures?.has(entry.id)
          ? { signInFailure: { reason: options.signInFailures.get(entry.id) ?? null } }
          : {}),
      }
    }),
  }
}

function resolveAvailability(
  management: 'supported' | 'coming-soon',
  detected: boolean,
): DesktopLocalAgentAvailability {
  if (management === 'coming-soon') return 'coming-soon'
  if (detected) return 'detected'
  return 'missing'
}
