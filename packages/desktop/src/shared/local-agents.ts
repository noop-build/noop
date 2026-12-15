import {
  AGENT_HARNESS_CATALOG,
  AGENT_HARNESS_IDS,
  getAgentHarnessCatalogEntry,
  isAgentHarnessId,
  type AgentHarnessAvailability,
  type AgentHarnessCatalogEntry,
  type AgentHarnessId,
  type AgentHarnessManagement,
  type AgentProtocolKind,
} from '@noop-build/unified-agent-runtime/catalog'

export const DESKTOP_LOCAL_AGENT_IDS = AGENT_HARNESS_IDS
export type DesktopLocalAgentId = AgentHarnessId
export type DesktopThemeId = 'light' | 'warm' | 'dark' | 'dim'

export function isDarkDesktopTheme(theme: DesktopThemeId) {
  return theme === 'dark' || theme === 'dim'
}

export function isDesktopThemeId(value: unknown): value is DesktopThemeId {
  return (
    value === 'light' || value === 'warm' || value === 'dark' || value === 'dim'
  )
}
export type DesktopLocalAgentManagement = AgentHarnessManagement
export type DesktopLocalAgentAvailability = AgentHarnessAvailability
export type DesktopLocalAgentProtocolKind = AgentProtocolKind
export type DesktopLocalAgentCatalogEntry = AgentHarnessCatalogEntry

export const DESKTOP_LOCAL_AGENT_CATALOG: readonly DesktopLocalAgentCatalogEntry[] =
  AGENT_HARNESS_CATALOG

export const isDesktopLocalAgentId = isAgentHarnessId
export const desktopLocalAgentCatalogEntry = getAgentHarnessCatalogEntry
