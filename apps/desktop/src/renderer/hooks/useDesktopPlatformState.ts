import { useEffect, useRef, useState } from 'react'
import type {
  DesktopAuthStatus,
  DesktopCapabilities,
  DesktopAppearanceStatus,
  DesktopAgentInventory,
  DesktopHarnessOverrides,
  DesktopHarnessUnifierSnapshot,
  DesktopLocalAgentSnapshot,
  DesktopDriverPreferenceStatus,
  DesktopCodexAuthStatus,
  DesktopClaudeAuthStatus,
  DesktopCopilotAuthStatus,
  DesktopOpenCodeAccessStatus,
  DesktopUpdateStatus,
} from '../../shared/desktop-api'
import type { DesktopLocalAgentId, DesktopThemeId } from '../../shared/local-agents'
import { applyRendererTheme } from '../theme'

const SIGNED_OUT: DesktopAuthStatus = {
  state: 'signedOut',
  user: null,
  message: null,
}

const UPDATE_DISABLED: DesktopUpdateStatus = {
  phase: 'disabled',
  version: null,
  percent: null,
  message: null,
}
const CAPABILITIES_DEFAULT: DesktopCapabilities = {
  appVersion: '0.0.0',
  loginEnabled: false,
}
const AGENT_INVENTORY_DEFAULT: DesktopAgentInventory = {
  coordinator: null,
}
const APPEARANCE_DEFAULT: DesktopAppearanceStatus = {
  theme: 'dark',
  onboardingCompleted: false,
  tourCompleted: false,
  managedAgentIds: ['codex', 'opencode'],
  memoryEnabled: false,
  workerWorktrees: true,
  nativeUi: false,
  memoryWarning: null,
}
const LOCAL_AGENTS_DEFAULT: DesktopLocalAgentSnapshot = {
  scanning: false,
  runtimeSupported: true,
  agents: [],
}
const DRIVER_PREFERENCE_DEFAULT: DesktopDriverPreferenceStatus = {
  driverId: 'codex',
  locked: false,
  source: 'default',
}
const CODEX_AUTH_DEFAULT: DesktopCodexAuthStatus = {
  apiKey: null,
  requiresCredential: false,
  defaultAccountRef: null,
  accounts: [],
  login: { state: 'idle' },
}
const OPENCODE_ACCESS_DEFAULT: DesktopOpenCodeAccessStatus = {
  state: 'required',
}
const CLAUDE_AUTH_DEFAULT: DesktopClaudeAuthStatus = {
  defaultAccountRef: null,
  accounts: [],
  login: { state: 'idle' },
}
const COPILOT_AUTH_DEFAULT: DesktopCopilotAuthStatus = {
  defaultAccountRef: 'copilot-local',
  accounts: [],
}
const HARNESS_UNIFIER_DEFAULT: DesktopHarnessUnifierSnapshot = {
  syncing: false,
  lastSyncedAt: null,
  lastReason: null,
  error: null,
  skills: {
    skillsDir: '',
    totalLoaded: 0,
    symlinkedCount: 0,
    createdLinks: 0,
    updatedLinks: 0,
    cleanedStaleLinks: 0,
    items: [],
  },
  mcp: {
    registryPath: '',
    updatedAt: null,
    totalServers: 0,
    scannedFiles: 0,
    warningsCount: 0,
    servers: [],
  },
}

export function useDesktopPlatformState() {
  const agentInventoryRevision = useRef(0)
  const [ready, setReady] = useState(false)
  const [auth, setAuth] = useState<DesktopAuthStatus>(SIGNED_OUT)
  const [capabilities, setCapabilities] =
    useState<DesktopCapabilities>(CAPABILITIES_DEFAULT)
  const [agents, setAgents] = useState<DesktopAgentInventory>(
    AGENT_INVENTORY_DEFAULT
  )
  const [appearance, setAppearance] =
    useState<DesktopAppearanceStatus>(APPEARANCE_DEFAULT)
  const [localAgents, setLocalAgents] = useState<DesktopLocalAgentSnapshot>(
    LOCAL_AGENTS_DEFAULT
  )
  const [driverPreference, setDriverPreference] =
    useState<DesktopDriverPreferenceStatus>(DRIVER_PREFERENCE_DEFAULT)
  const [codexAuth, setCodexAuth] =
    useState<DesktopCodexAuthStatus>(CODEX_AUTH_DEFAULT)
  const [claudeAuth, setClaudeAuth] =
    useState<DesktopClaudeAuthStatus>(CLAUDE_AUTH_DEFAULT)
  const [copilotAuth, setCopilotAuth] =
    useState<DesktopCopilotAuthStatus>(COPILOT_AUTH_DEFAULT)
  const [openCodeAccess, setOpenCodeAccess] =
    useState<DesktopOpenCodeAccessStatus>(OPENCODE_ACCESS_DEFAULT)
  const [unifier, setUnifier] =
    useState<DesktopHarnessUnifierSnapshot>(HARNESS_UNIFIER_DEFAULT)
  const [update, setUpdate] = useState<DesktopUpdateStatus>(UPDATE_DISABLED)
  const [harnessOverrides, setHarnessOverrides] = useState<DesktopHarnessOverrides>({})

  useEffect(() => {
    let active = true
    const unsubscribe = window.noopDesktop.harnessOverrides.onChange(setHarnessOverrides)
    void window.noopDesktop.harnessOverrides
      .get()
      .then((overrides) => {
        if (active) setHarnessOverrides(overrides)
      })
      .catch(() => undefined)
    return () => {
      active = false
      unsubscribe()
    }
  }, [])

  useEffect(() => {
    let active = true
    const applyAppearance = (status: DesktopAppearanceStatus) => {
      applyRendererTheme(status.theme)
      setAppearance(status)
    }
    const authUnsubscribe = window.noopDesktop.auth.onStatusChange(setAuth)
    const appearanceUnsubscribe =
      window.noopDesktop.appearance.onChange(applyAppearance)
    const localAgentsUnsubscribe =
      window.noopDesktop.agents.onLocalAgentsChange(setLocalAgents)
    const unifierUnsubscribe =
      window.noopDesktop.unifier?.onChange(setUnifier) ?? (() => undefined)
    const codexAuthUnsubscribe =
      window.noopDesktop.codexAuth.onStatusChange(setCodexAuth)
    const claudeAuthUnsubscribe =
      window.noopDesktop.claudeAuth.onStatusChange(setClaudeAuth)
    // Copilot account checks finish asynchronously in main and push their
    // result; a push must win over the slower initial snapshot below.
    let copilotAuthPushed = false
    const copilotAuthUnsubscribe =
      window.noopDesktop.copilotAuth.onStatusChange((status) => {
        copilotAuthPushed = true
        setCopilotAuth(status)
      })
    const openCodeAccessUnsubscribe =
      window.noopDesktop.openCodeAccess.onStatusChange(setOpenCodeAccess)
    const initialAgentInventoryRevision = agentInventoryRevision.current
    const agentInventoryUnsubscribe =
      window.noopDesktop.agents.onInventoryChange((inventory) => {
        agentInventoryRevision.current += 1
        setAgents(inventory)
      })
    const driverPreferenceUnsubscribe =
      window.noopDesktop.driverPreference.onChange(setDriverPreference)
    const updateUnsubscribe =
      window.noopDesktop.updates.onStatusChange(setUpdate)
    void Promise.all([
      window.noopDesktop.capabilities.get(),
      window.noopDesktop.appearance.get(),
      window.noopDesktop.agents.getInventory(),
      window.noopDesktop.agents.discoverLocal(),
      window.noopDesktop.driverPreference.get(),
      window.noopDesktop.codexAuth.getStatus(),
      window.noopDesktop.claudeAuth.getStatus(),
      window.noopDesktop.copilotAuth.getStatus(),
      window.noopDesktop.openCodeAccess.getStatus(),
      window.noopDesktop.auth.getStatus(),
      window.noopDesktop.updates.getStatus(),
      window.noopDesktop.unifier
        ? window.noopDesktop.unifier
            .getStatus()
            .catch(() => HARNESS_UNIFIER_DEFAULT)
        : Promise.resolve(HARNESS_UNIFIER_DEFAULT),
    ])
      .then(
        ([
          nextCapabilities,
          nextAppearance,
          nextAgents,
          nextLocalAgents,
          nextDriverPreference,
          nextCodexAuth,
          nextClaudeAuth,
          nextCopilotAuth,
          nextOpenCodeAccess,
          nextAuth,
          nextUpdate,
          nextUnifier,
        ]) => {
          if (!active) return
          setCapabilities(nextCapabilities)
          applyAppearance(nextAppearance)
          if (agentInventoryRevision.current === initialAgentInventoryRevision) {
            setAgents(nextAgents)
          }
          setLocalAgents(nextLocalAgents)
          setDriverPreference(nextDriverPreference)
          setCodexAuth(nextCodexAuth)
          setClaudeAuth(nextClaudeAuth)
          if (!copilotAuthPushed) setCopilotAuth(nextCopilotAuth)
          setOpenCodeAccess(nextOpenCodeAccess)
          setAuth(nextAuth)
          setUpdate(nextUpdate)
          setUnifier(nextUnifier)
          setReady(true)
        }
      )
      .catch(() => {
        if (active) setReady(true)
      })
    const quotaPoll = window.setInterval(() => {
      void window.noopDesktop.codexAuth
        .getStatus()
        .then((status) => {
          if (active) setCodexAuth(status)
        })
        .catch(() => undefined)
    }, 5000)
    return () => {
      window.clearInterval(quotaPoll)
      active = false
      authUnsubscribe()
      appearanceUnsubscribe()
      localAgentsUnsubscribe()
      unifierUnsubscribe()
      agentInventoryUnsubscribe()
      driverPreferenceUnsubscribe()
      codexAuthUnsubscribe()
      claudeAuthUnsubscribe()
      copilotAuthUnsubscribe()
      openCodeAccessUnsubscribe()
      updateUnsubscribe()
    }
  }, [])

  return {
    agents,
    appearance,
    auth,
    capabilities,
    codexAuth,
    claudeAuth,
    copilotAuth,
    driverPreference,
    harnessOverrides,
    localAgents,
    openCodeAccess,
    ready,
    completeOnboarding: (status: DesktopAppearanceStatus) => {
      applyRendererTheme(status.theme)
      setAppearance(status)
    },
    selectTheme: async (theme: DesktopThemeId) => {
      applyRendererTheme(theme)
      setAppearance((prev) => ({ ...prev, theme }))
      const status = await window.noopDesktop.appearance.setTheme(theme)
      applyRendererTheme(status.theme)
      setAppearance(status)
      return status
    },
    setManagedAgents: async (agentIds: DesktopLocalAgentId[]) => {
      const snapshot = await window.noopDesktop.agents.setManaged(agentIds)
      setLocalAgents(snapshot)
      return snapshot
    },
    refreshLocalAgents: async () => {
      const snapshot = await window.noopDesktop.agents.discoverLocal({
        refresh: true,
      })
      setLocalAgents(snapshot)
      return snapshot
    },
    selectDriver: async (
      driverId: DesktopDriverPreferenceStatus['driverId']
    ) => {
      const status = await window.noopDesktop.driverPreference.select(driverId)
      setDriverPreference(status)
      return status
    },
    syncUnifier: async () => {
      if (!window.noopDesktop.unifier) return HARNESS_UNIFIER_DEFAULT
      const next = await window.noopDesktop.unifier.sync()
      setUnifier(next)
      return next
    },
    unifier,
    update,
  }
}
