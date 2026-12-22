import { contextBridge, ipcRenderer } from 'electron'
import type { GeneratedServerNotification } from '@noop-build/agent-protocol/generated' with { 'resolution-mode': 'import' }
import type { AgentProtocolResponse } from '@noop-build/agent-protocol/envelope' with { 'resolution-mode': 'import' }
import type {
  ModelsChangedEvent,
  ModelsListParams,
  ModelsListResult,
} from '@noop-build/agent-runtime-contracts' with { 'resolution-mode': 'import' }
import type {
  CanvasLineageRecord,
  DesktopAuthStatus,
  DesktopCapabilities,
  DesktopAppearanceStatus,
  DesktopAgentInventory,
  DesktopCloudProjectsStatus,
  DesktopHarnessOverrides,
  DesktopHarnessUnifierSnapshot,
  DesktopLocalAgentSnapshot,
  DesktopDriverPreferenceStatus,
  DesktopCodexAuthStatus,
  DesktopClaudeAuthStatus,
  DesktopCopilotAuthStatus,
  DesktopOpenCodeAccessStatus,
  DesktopUpdateStatus,
  DesktopWorkspaceStatus,
  DesktopBrowserElementContext,
  DesktopBrowserViewport,
  DesktopBrowserDownload,
  DesktopBrowserGrabResult,
  DesktopAgentProtocolAvailability,
  DesktopGitStatusSnapshot,
  MobileCompanionStatus,
  OrchestrationSnapshot,
  ThreadRecapSnapshot,
  NoopDesktopApi,
} from './shared/desktop-api'
import type { HostMcpIpcResult, LinkWalletStatus } from './integrations'
import type { VaultCard } from './shared/vault'

/**
 * `desktop:mcp-servers:<name>`; a HostMcpError result rejects with an error
 * whose message starts `<code>: ` (read it with `hostMcpErrorCode`). The
 * sandboxed preload can import types only, so the error is built here.
 */
async function invokeMcp<T>(name: string, ...args: unknown[]): Promise<T> {
  const result = (await ipcRenderer.invoke(`desktop:mcp-servers:${name}`, ...args)) as HostMcpIpcResult<T>
  if (!result.ok) throw Object.assign(new Error(`${result.code}: ${result.message}`), { code: result.code })
  return result.value
}

/** Steer or drop a pending team message; main returns its failure as `{ ok: false, message }`. */
async function pendingMessageAction(channel: string, input: { messageId: string; party: string }): Promise<void> {
  const result = (await ipcRenderer.invoke(channel, input)) as { ok: true } | { ok: false; message: string }
  if (!result.ok) throw new Error(result.message)
}

const noopDesktopApi: NoopDesktopApi = {
  capabilities: {
    get: () =>
      ipcRenderer.invoke(
        'desktop:get-capabilities'
      ) as Promise<DesktopCapabilities>,
  },
  appearance: {
    get: () =>
      ipcRenderer.invoke(
        'desktop:get-appearance'
      ) as Promise<DesktopAppearanceStatus>,
    setTheme: (theme) =>
      ipcRenderer.invoke(
        'desktop:set-appearance-theme',
        theme
      ) as Promise<DesktopAppearanceStatus>,
    completeOnboarding: (input) =>
      ipcRenderer.invoke(
        'desktop:complete-onboarding',
        input
      ) as Promise<DesktopAppearanceStatus>,
    completeTour: () =>
      ipcRenderer.invoke('desktop:complete-tour') as Promise<DesktopAppearanceStatus>,
    setMemoryEnabled: (enabled) =>
      ipcRenderer.invoke(
        'desktop:set-memory-enabled',
        enabled
      ) as Promise<DesktopAppearanceStatus>,
    setWorkerWorktrees: (enabled) =>
      ipcRenderer.invoke(
        'desktop:set-worker-worktrees',
        enabled
      ) as Promise<DesktopAppearanceStatus>,
    setNativeUi: (enabled) =>
      ipcRenderer.invoke(
        'desktop:set-native-ui',
        enabled
      ) as Promise<DesktopAppearanceStatus>,
    onChange: (listener: (status: DesktopAppearanceStatus) => void) => {
      const wrapped = (
        _event: Electron.IpcRendererEvent,
        status: DesktopAppearanceStatus
      ) => listener(status)
      ipcRenderer.on('desktop:appearance-changed', wrapped)
      return () => {
        ipcRenderer.removeListener('desktop:appearance-changed', wrapped)
      }
    },
  },
  harnessOverrides: {
    get: () =>
      ipcRenderer.invoke('desktop:get-harness-overrides') as Promise<DesktopHarnessOverrides>,
    setDefaultModel: (harness, model) =>
      ipcRenderer.invoke('desktop:set-harness-default-model', { harness, model }) as Promise<DesktopHarnessOverrides>,
    setDefaultEffort: (harness, effort) =>
      ipcRenderer.invoke('desktop:set-harness-default-effort', { harness, effort }) as Promise<DesktopHarnessOverrides>,
    onChange: (listener: (overrides: DesktopHarnessOverrides) => void) => {
      const wrapped = (_event: Electron.IpcRendererEvent, overrides: DesktopHarnessOverrides) =>
        listener(overrides)
      ipcRenderer.on('desktop:harness-overrides-changed', wrapped)
      return () => {
        ipcRenderer.removeListener('desktop:harness-overrides-changed', wrapped)
      }
    },
  },
  agents: {
    getInventory: () =>
      ipcRenderer.invoke(
        'desktop:get-agent-inventory'
      ) as Promise<DesktopAgentInventory>,
    discoverLocal: (input) =>
      ipcRenderer.invoke(
        'desktop:discover-local-agents',
        input
      ) as Promise<DesktopLocalAgentSnapshot>,
    setManaged: (agentIds) =>
      ipcRenderer.invoke(
        'desktop:set-managed-agents',
        agentIds
      ) as Promise<DesktopLocalAgentSnapshot>,
    checkReadiness: (agentIds) =>
      ipcRenderer.invoke(
        'desktop:check-agent-readiness',
        agentIds
      ) as Promise<DesktopLocalAgentSnapshot>,
    signIn: (agentId) =>
      ipcRenderer.invoke(
        'desktop:sign-in-agent',
        agentId
      ) as Promise<DesktopLocalAgentSnapshot>,
    cancelSignIn: (agentId) =>
      ipcRenderer.invoke('desktop:cancel-agent-sign-in', agentId) as Promise<void>,
    setApiKey: (input) =>
      ipcRenderer.invoke(
        'desktop:set-agent-api-key',
        input
      ) as Promise<DesktopLocalAgentSnapshot>,
    onInventoryChange: (listener: (inventory: DesktopAgentInventory) => void) => {
      const wrapped = (
        _event: Electron.IpcRendererEvent,
        inventory: DesktopAgentInventory
      ) => listener(inventory)
      ipcRenderer.on('desktop:agent-inventory-changed', wrapped)
      return () => {
        ipcRenderer.removeListener('desktop:agent-inventory-changed', wrapped)
      }
    },
    onLocalAgentsChange: (
      listener: (snapshot: DesktopLocalAgentSnapshot) => void
    ) => {
      const wrapped = (
        _event: Electron.IpcRendererEvent,
        snapshot: DesktopLocalAgentSnapshot
      ) => listener(snapshot)
      ipcRenderer.on('desktop:local-agents-changed', wrapped)
      return () => {
        ipcRenderer.removeListener('desktop:local-agents-changed', wrapped)
      }
    },
  },
  unifier: {
    getStatus: () =>
      ipcRenderer.invoke(
        'desktop:get-harness-unifier-status'
      ) as Promise<DesktopHarnessUnifierSnapshot>,
    sync: () =>
      ipcRenderer.invoke(
        'desktop:sync-harness-unifier'
      ) as Promise<DesktopHarnessUnifierSnapshot>,
    onChange: (
      listener: (snapshot: DesktopHarnessUnifierSnapshot) => void
    ) => {
      const wrapped = (
        _event: Electron.IpcRendererEvent,
        snapshot: DesktopHarnessUnifierSnapshot
      ) => listener(snapshot)
      ipcRenderer.on('desktop:harness-unifier-changed', wrapped)
      return () => {
        ipcRenderer.removeListener('desktop:harness-unifier-changed', wrapped)
      }
    },
  },
  driverPreference: {
    get: () =>
      ipcRenderer.invoke(
        'desktop:get-driver-preference'
      ) as Promise<DesktopDriverPreferenceStatus>,
    select: (driverId) =>
      ipcRenderer.invoke(
        'desktop:select-driver-preference',
        driverId
      ) as Promise<DesktopDriverPreferenceStatus>,
    onChange: (listener: (status: DesktopDriverPreferenceStatus) => void) => {
      const wrapped = (
        _event: Electron.IpcRendererEvent,
        status: DesktopDriverPreferenceStatus
      ) => listener(status)
      ipcRenderer.on('desktop:driver-preference-changed', wrapped)
      return () => {
        ipcRenderer.removeListener('desktop:driver-preference-changed', wrapped)
      }
    },
  },
  codexAuth: {
    getStatus: () =>
      ipcRenderer.invoke(
        'desktop:get-codex-auth-status'
      ) as Promise<DesktopCodexAuthStatus>,
    saveApiKey: (input) =>
      ipcRenderer.invoke(
        'desktop:save-codex-api-key',
        input
      ) as Promise<DesktopCodexAuthStatus>,
    clearApiKey: () =>
      ipcRenderer.invoke(
        'desktop:clear-codex-api-key'
      ) as Promise<DesktopCodexAuthStatus>,
    startDeviceLogin: () =>
      ipcRenderer.invoke(
        'desktop:start-codex-device-login'
      ) as Promise<DesktopCodexAuthStatus>,
    cancelDeviceLogin: () =>
      ipcRenderer.invoke(
        'desktop:cancel-codex-device-login'
      ) as Promise<DesktopCodexAuthStatus>,
    copyDeviceLoginUrl: () =>
      ipcRenderer.invoke('desktop:copy-codex-device-login') as Promise<void>,
    popupDeviceLoginBrowsers: () =>
      ipcRenderer.invoke(
        'desktop:popup-codex-device-login-browsers'
      ) as Promise<void>,
    reauth: (accountRef) =>
      ipcRenderer.invoke(
        'desktop:reauth-codex-account',
        accountRef
      ) as Promise<DesktopCodexAuthStatus>,
    setDefault: (accountRef) =>
      ipcRenderer.invoke(
        'desktop:set-default-codex-account',
        accountRef
      ) as Promise<DesktopCodexAuthStatus>,
    remove: (accountRef) =>
      ipcRenderer.invoke(
        'desktop:remove-codex-account',
        accountRef
      ) as Promise<DesktopCodexAuthStatus>,
    onStatusChange: (listener: (status: DesktopCodexAuthStatus) => void) => {
      const wrapped = (
        _event: Electron.IpcRendererEvent,
        status: DesktopCodexAuthStatus
      ) => listener(status)
      ipcRenderer.on('desktop:codex-auth-status-changed', wrapped)
      return () => {
        ipcRenderer.removeListener('desktop:codex-auth-status-changed', wrapped)
      }
    },
  },
  models: {
    list: (params?: ModelsListParams) =>
      ipcRenderer.invoke('desktop:models-list', params ?? {}) as Promise<ModelsListResult>,
    refresh: (params?: { harness?: string }) =>
      ipcRenderer.invoke('desktop:models-refresh', params ?? {}) as Promise<void>,
    onChanged: (listener: (event: ModelsChangedEvent) => void) => {
      const wrapped = (_event: Electron.IpcRendererEvent, payload: ModelsChangedEvent) =>
        listener(payload)
      ipcRenderer.on('desktop:models-changed', wrapped)
      return () => {
        ipcRenderer.removeListener('desktop:models-changed', wrapped)
      }
    },
  },
  claudeAuth: {
    getUsage: () => ipcRenderer.invoke('desktop:get-claude-usage'),
    getStatus: () =>
      ipcRenderer.invoke(
        'desktop:get-claude-auth-status'
      ) as Promise<DesktopClaudeAuthStatus>,
    addAccount: (input) =>
      ipcRenderer.invoke(
        'desktop:add-claude-account',
        input
      ) as Promise<DesktopClaudeAuthStatus>,
    setDefault: (accountRef) =>
      ipcRenderer.invoke(
        'desktop:set-default-claude-account',
        accountRef
      ) as Promise<DesktopClaudeAuthStatus>,
    remove: (accountRef) =>
      ipcRenderer.invoke(
        'desktop:remove-claude-account',
        accountRef
      ) as Promise<DesktopClaudeAuthStatus>,
    startOAuthLogin: () =>
      ipcRenderer.invoke(
        'desktop:start-claude-oauth-login'
      ) as Promise<DesktopClaudeAuthStatus>,
    submitOAuthCode: (code) =>
      ipcRenderer.invoke(
        'desktop:submit-claude-oauth-code',
        code
      ) as Promise<DesktopClaudeAuthStatus>,
    cancelOAuthLogin: () =>
      ipcRenderer.invoke(
        'desktop:cancel-claude-oauth-login'
      ) as Promise<DesktopClaudeAuthStatus>,
    openOAuthLogin: () =>
      ipcRenderer.invoke('desktop:open-claude-oauth-login') as Promise<void>,
    onStatusChange: (listener: (status: DesktopClaudeAuthStatus) => void) => {
      const wrapped = (
        _event: Electron.IpcRendererEvent,
        status: DesktopClaudeAuthStatus
      ) => listener(status)
      ipcRenderer.on('desktop:claude-auth-status-changed', wrapped)
      return () => {
        ipcRenderer.removeListener('desktop:claude-auth-status-changed', wrapped)
      }
    },
  },
  copilotAuth: {
    getStatus: () =>
      ipcRenderer.invoke(
        'desktop:get-copilot-auth-status'
      ) as Promise<DesktopCopilotAuthStatus>,
    addTokenAccount: (input) =>
      ipcRenderer.invoke(
        'desktop:add-copilot-token-account',
        input
      ) as Promise<DesktopCopilotAuthStatus>,
    addByokAccount: (input) =>
      ipcRenderer.invoke(
        'desktop:add-copilot-byok-account',
        input
      ) as Promise<DesktopCopilotAuthStatus>,
    setDefault: (accountRef) =>
      ipcRenderer.invoke(
        'desktop:set-default-copilot-account',
        accountRef
      ) as Promise<DesktopCopilotAuthStatus>,
    remove: (accountRef) =>
      ipcRenderer.invoke(
        'desktop:remove-copilot-account',
        accountRef
      ) as Promise<DesktopCopilotAuthStatus>,
    onStatusChange: (listener: (status: DesktopCopilotAuthStatus) => void) => {
      const wrapped = (
        _event: Electron.IpcRendererEvent,
        status: DesktopCopilotAuthStatus
      ) => listener(status)
      ipcRenderer.on('desktop:copilot-auth-status-changed', wrapped)
      return () => {
        ipcRenderer.removeListener('desktop:copilot-auth-status-changed', wrapped)
      }
    },
  },
  openCodeAccess: {
    getStatus: () =>
      ipcRenderer.invoke(
        'desktop:get-opencode-access-status'
      ) as Promise<DesktopOpenCodeAccessStatus>,
    startLogin: () =>
      ipcRenderer.invoke(
        'desktop:start-opencode-login'
      ) as Promise<DesktopOpenCodeAccessStatus>,
    cancelLogin: () =>
      ipcRenderer.invoke(
        'desktop:cancel-opencode-login'
      ) as Promise<DesktopOpenCodeAccessStatus>,
    openLogin: () =>
      ipcRenderer.invoke('desktop:open-opencode-login') as Promise<void>,
    disconnect: () =>
      ipcRenderer.invoke(
        'desktop:disconnect-opencode'
      ) as Promise<DesktopOpenCodeAccessStatus>,
    onStatusChange: (listener: (status: DesktopOpenCodeAccessStatus) => void) => {
      const wrapped = (
        _event: Electron.IpcRendererEvent,
        status: DesktopOpenCodeAccessStatus
      ) => listener(status)
      ipcRenderer.on('desktop:opencode-access-status-changed', wrapped)
      return () => {
        ipcRenderer.removeListener(
          'desktop:opencode-access-status-changed',
          wrapped
        )
      }
    },
  },
  agentProtocol: {
    availability: () =>
      ipcRenderer.invoke(
        'desktop:agent-protocol-availability'
      ) as Promise<DesktopAgentProtocolAvailability>,
    restart: () =>
      ipcRenderer.invoke(
        'desktop:restart-agent-protocol'
      ) as Promise<DesktopAgentProtocolAvailability>,
    send: (envelope) =>
      ipcRenderer.invoke(
        'desktop:agent-protocol-send',
        envelope
      ) as Promise<AgentProtocolResponse | null>,
    subscribe: (input, listener, onError, onEnded) => {
      const subscriptionId = crypto.randomUUID()
      const wrapped = (
        _event: Electron.IpcRendererEvent,
        event: {
          subscriptionId: string
          notification?: GeneratedServerNotification
          error?: string
          ended?: 'runtime-restarted'
        }
      ) => {
        if (event.subscriptionId !== subscriptionId) return
        if (event.notification) listener(event.notification)
        if (event.error) onError?.(event.error)
        if (event.ended) {
          // Main dropped this subscription; the client resubscribes under a new id.
          ipcRenderer.removeListener('desktop:agent-protocol-event', wrapped)
          onEnded?.()
        }
      }
      ipcRenderer.on('desktop:agent-protocol-event', wrapped)
      ipcRenderer
        .invoke('desktop:agent-protocol-subscribe', {
          subscriptionId,
          ...input,
        })
        .catch((error: unknown) =>
          onError?.(error instanceof Error ? error.message : String(error))
        )
      return () => {
        ipcRenderer.removeListener('desktop:agent-protocol-event', wrapped)
        void ipcRenderer.invoke(
          'desktop:agent-protocol-unsubscribe',
          subscriptionId
        )
      }
    },
    onThreadStarted: (listener: () => void) => {
      const wrapped = () => listener()
      ipcRenderer.on('desktop:thread-started', wrapped)
      return () => {
        ipcRenderer.removeListener('desktop:thread-started', wrapped)
      }
    },
  },
  auth: {
    openLogin: () => ipcRenderer.invoke('desktop:open-login') as Promise<void>,
    getStatus: () =>
      ipcRenderer.invoke(
        'desktop:get-auth-status'
      ) as Promise<DesktopAuthStatus>,
    onStatusChange: (listener: (status: DesktopAuthStatus) => void) => {
      const wrapped = (
        _event: Electron.IpcRendererEvent,
        status: DesktopAuthStatus
      ) => {
        listener(status)
      }
      ipcRenderer.on('desktop:auth-status-changed', wrapped)
      return () => {
        ipcRenderer.removeListener('desktop:auth-status-changed', wrapped)
      }
    },
    signOut: () => ipcRenderer.invoke('desktop:sign-out') as Promise<void>,
  },
  workspace: {
    getStatus: () =>
      ipcRenderer.invoke(
        'desktop:get-workspace-status'
      ) as Promise<DesktopWorkspaceStatus>,
    refresh: () =>
      ipcRenderer.invoke(
        'desktop:refresh-workspace'
      ) as Promise<DesktopWorkspaceStatus>,
    select: (projectId) =>
      ipcRenderer.invoke(
        'desktop:select-workspace',
        projectId
      ) as Promise<DesktopWorkspaceStatus>,
    gitStatus: (projectId) =>
      ipcRenderer.invoke(
        'desktop:workspace-git-status',
        projectId
      ) as Promise<DesktopGitStatusSnapshot>,
    revealChatFile: (target) => ipcRenderer.invoke('desktop:reveal-chat-file', target),
    chatThumbnail: (target) => ipcRenderer.invoke('desktop:chat-thumbnail', target),
    revealInFinder: (input) =>
      ipcRenderer.invoke(
        'desktop:workspace-reveal-in-finder',
        input
      ) as Promise<void>,
    startPreview: () =>
      ipcRenderer.invoke(
        'desktop:start-workspace-preview'
      ) as Promise<DesktopWorkspaceStatus>,
    stopPreview: () =>
      ipcRenderer.invoke(
        'desktop:stop-workspace-preview'
      ) as Promise<DesktopWorkspaceStatus>,
    onStatusChange: (listener: (status: DesktopWorkspaceStatus) => void) => {
      const wrapped = (
        _event: Electron.IpcRendererEvent,
        status: DesktopWorkspaceStatus
      ) => {
        listener(status)
      }
      ipcRenderer.on('desktop:workspace-status-changed', wrapped)
      return () => {
        ipcRenderer.removeListener('desktop:workspace-status-changed', wrapped)
      }
    },
  },
  browser: {
    automate: (input, threadId) =>
      ipcRenderer.invoke('desktop:browser-automate', input, threadId) as Promise<unknown>,
    register: (input) =>
      ipcRenderer.invoke('desktop:browser-register', input) as Promise<void>,
    unregister: (pageId) =>
      ipcRenderer.invoke('desktop:browser-unregister', pageId) as Promise<void>,
    setActive: (pageId) =>
      ipcRenderer.invoke('desktop:browser-set-active', pageId) as Promise<void>,
    selectElement: (pageId) =>
      ipcRenderer.invoke(
        'desktop:browser-select-element',
        pageId
      ) as Promise<DesktopBrowserElementContext | null>,
    grabElement: (pageId) =>
      ipcRenderer.invoke(
        'desktop:browser-grab-element',
        pageId
      ) as Promise<DesktopBrowserGrabResult | null>,
    cancelPicker: (pageId) =>
      ipcRenderer.invoke('desktop:browser-cancel-picker', pageId) as Promise<void>,
    copyElement: (input) =>
      ipcRenderer.invoke('desktop:browser-copy-element', input) as Promise<void>,
    copyText: (text) =>
      ipcRenderer.invoke('desktop:browser-copy-text', text) as Promise<void>,
    capturePage: (pageId) =>
      ipcRenderer.invoke('desktop:browser-capture-page', pageId) as Promise<string>,
    copyImage: (dataUrl) =>
      ipcRenderer.invoke('desktop:browser-copy-image', dataUrl) as Promise<void>,
    showAnnotationMarker: (input) =>
      ipcRenderer.invoke(
        'desktop:browser-show-annotation-marker',
        input
      ) as Promise<void>,
    clearAnnotationMarkers: (pageId) =>
      ipcRenderer.invoke(
        'desktop:browser-clear-annotation-markers',
        pageId
      ) as Promise<void>,
    navigate: (pageId, url) =>
      ipcRenderer.invoke('desktop:browser-navigate', {
        pageId,
        url,
      }) as Promise<void>,
    history: (pageId, action) =>
      ipcRenderer.invoke('desktop:browser-history', {
        pageId,
        action,
      }) as Promise<void>,
    find: (input) =>
      ipcRenderer.invoke('desktop:browser-find', input) as Promise<{
        matches: number
        activeMatch: number
      }>,
    setZoomFactor: (pageId, factor) =>
      ipcRenderer.invoke('desktop:browser-set-zoom', {
        pageId,
        factor,
      }) as Promise<number>,
    openDevTools: (pageId) =>
      ipcRenderer.invoke('desktop:browser-open-devtools', pageId) as Promise<void>,
    openExternal: (pageId) =>
      ipcRenderer.invoke('desktop:browser-open-external', pageId) as Promise<void>,
    allowLocalCertificate: (pageId, url) =>
      ipcRenderer.invoke('desktop:browser-allow-local-certificate', {
        pageId,
        url,
      }) as Promise<void>,
    setViewport: (pageId, viewportId) =>
      ipcRenderer.invoke('desktop:browser-set-viewport', {
        pageId,
        viewportId,
      }) as Promise<DesktopBrowserViewport>,
    importCookies: (pageId) =>
      ipcRenderer.invoke('desktop:browser-import-cookies', pageId) as Promise<{
        imported: number
        rejected: number
        cancelled: boolean
      }>,
    downloadAction: (downloadId, action) =>
      ipcRenderer.invoke('desktop:browser-download-action', {
        downloadId,
        action,
      }) as Promise<void>,
    onDownload: (listener: (download: DesktopBrowserDownload) => void) => {
      const wrapped = (
        _event: Electron.IpcRendererEvent,
        download: DesktopBrowserDownload
      ) => listener(download)
      ipcRenderer.on('desktop:browser-download', wrapped)
      return () => ipcRenderer.removeListener('desktop:browser-download', wrapped)
    },
  },
  updates: {
    getStatus: () =>
      ipcRenderer.invoke(
        'desktop:get-update-status'
      ) as Promise<DesktopUpdateStatus>,
    check: () =>
      ipcRenderer.invoke(
        'desktop:check-for-update'
      ) as Promise<DesktopUpdateStatus>,
    download: () =>
      ipcRenderer.invoke(
        'desktop:download-update'
      ) as Promise<DesktopUpdateStatus>,
    install: () =>
      ipcRenderer.invoke(
        'desktop:install-update'
      ) as Promise<DesktopUpdateStatus>,
    onStatusChange: (listener: (status: DesktopUpdateStatus) => void) => {
      const wrapped = (
        _event: Electron.IpcRendererEvent,
        status: DesktopUpdateStatus
      ) => {
        listener(status)
      }
      ipcRenderer.on('desktop:update-status-changed', wrapped)
      return () => {
        ipcRenderer.removeListener('desktop:update-status-changed', wrapped)
      }
    },
  },
  fullDiskAccess: {
    wasPrompted: () =>
      ipcRenderer.invoke('desktop:get-file-access-prompted') as Promise<boolean>,
    onPrompted: (listener: () => void) => {
      const wrapped = () => {
        listener()
      }
      ipcRenderer.on('desktop:file-access-prompted', wrapped)
      return () => {
        ipcRenderer.removeListener('desktop:file-access-prompted', wrapped)
      }
    },
    openSettings: () =>
      ipcRenderer.invoke(
        'desktop:open-full-disk-access-settings'
      ) as Promise<void>,
  },
  orchestration: {
    getSnapshot: () =>
      ipcRenderer.invoke(
        'desktop:orchestration-get-snapshot'
      ) as Promise<OrchestrationSnapshot>,
    handoff: (input) =>
      ipcRenderer.invoke(
        'desktop:orchestration-handoff',
        input
      ) as Promise<{ threadId: string; projectId: string }>,
    recordLineage: (input) =>
      ipcRenderer.invoke(
        'desktop:orchestration-record-lineage',
        input
      ) as Promise<CanvasLineageRecord>,
    postToTeam: (input) =>
      ipcRenderer.invoke('desktop:orchestration-post-to-team', input) as Promise<{ messageId: string }>,
    addBots: (input) =>
      ipcRenderer.invoke('desktop:orchestration-add-bots', input) as Promise<{ teamId: string; added: string[] }>,
    stopParty: (input) =>
      ipcRenderer.invoke('desktop:orchestration-stop-party', input) as Promise<void>,
    steerPendingMessage: (input) => pendingMessageAction('desktop:orchestration-steer-pending-message', input),
    dropPendingMessage: (input) => pendingMessageAction('desktop:orchestration-drop-pending-message', input),
    onChange: (listener: (snapshot: OrchestrationSnapshot) => void) => {
      const wrapped = (
        _event: Electron.IpcRendererEvent,
        snapshot: OrchestrationSnapshot
      ) => listener(snapshot)
      ipcRenderer.on('desktop:orchestration-changed', wrapped)
      return () => {
        ipcRenderer.removeListener('desktop:orchestration-changed', wrapped)
      }
    },
  },
  cloudProjects: {
    getStatus: () =>
      ipcRenderer.invoke(
        'desktop:cloud-projects-status'
      ) as Promise<DesktopCloudProjectsStatus>,
    refresh: () =>
      ipcRenderer.invoke(
        'desktop:cloud-projects-refresh'
      ) as Promise<DesktopCloudProjectsStatus>,
    create: (input) =>
      ipcRenderer.invoke(
        'desktop:cloud-projects-create',
        input
      ) as Promise<DesktopCloudProjectsStatus>,
    remove: (projectId) =>
      ipcRenderer.invoke(
        'desktop:cloud-projects-remove',
        projectId
      ) as Promise<DesktopCloudProjectsStatus>,
    select: (projectId) =>
      ipcRenderer.invoke(
        'desktop:cloud-projects-select',
        projectId
      ) as Promise<DesktopCloudProjectsStatus>,
    startPreview: (projectId) =>
      ipcRenderer.invoke(
        'desktop:cloud-projects-start-preview',
        projectId
      ) as Promise<DesktopCloudProjectsStatus>,
    stopPreview: (projectId) =>
      ipcRenderer.invoke(
        'desktop:cloud-projects-stop-preview',
        projectId
      ) as Promise<DesktopCloudProjectsStatus>,
    onStatusChange: (
      listener: (status: DesktopCloudProjectsStatus) => void
    ) => {
      const wrapped = (
        _event: Electron.IpcRendererEvent,
        status: DesktopCloudProjectsStatus
      ) => listener(status)
      ipcRenderer.on('desktop:cloud-projects-changed', wrapped)
      return () => {
        ipcRenderer.removeListener('desktop:cloud-projects-changed', wrapped)
      }
    },
  },
  cloudAgentProtocol: {
    availability: () =>
      ipcRenderer.invoke(
        'desktop:cloud-agent-protocol-availability'
      ) as Promise<DesktopAgentProtocolAvailability>,
    restart: () =>
      ipcRenderer.invoke(
        'desktop:cloud-agent-protocol-restart'
      ) as Promise<DesktopAgentProtocolAvailability>,
    send: (envelope) =>
      ipcRenderer.invoke(
        'desktop:cloud-agent-protocol-send',
        envelope
      ) as Promise<AgentProtocolResponse | null>,
    subscribe: (input, listener, onError) => {
      const subscriptionId = crypto.randomUUID()
      const wrapped = (
        _event: Electron.IpcRendererEvent,
        event: {
          subscriptionId: string
          notification?: GeneratedServerNotification
          error?: string
        }
      ) => {
        if (event.subscriptionId !== subscriptionId) return
        if (event.notification) listener(event.notification)
        if (event.error) onError?.(event.error)
      }
      ipcRenderer.on('desktop:cloud-agent-protocol-event', wrapped)
      ipcRenderer
        .invoke('desktop:cloud-agent-protocol-subscribe', {
          subscriptionId,
          ...input,
        })
        .catch((error: unknown) =>
          onError?.(error instanceof Error ? error.message : String(error))
        )
      return () => {
        ipcRenderer.removeListener('desktop:cloud-agent-protocol-event', wrapped)
        void ipcRenderer.invoke(
          'desktop:cloud-agent-protocol-unsubscribe',
          subscriptionId
        )
      }
    },
  },
  threadRecap: {
    getSnapshot: () =>
      ipcRenderer.invoke(
        'desktop:thread-recap-get-snapshot'
      ) as Promise<ThreadRecapSnapshot>,
    sync: (requests) =>
      ipcRenderer.invoke(
        'desktop:thread-recap-sync',
        requests
      ) as Promise<ThreadRecapSnapshot>,
    onChange: (listener: (snapshot: ThreadRecapSnapshot) => void) => {
      const wrapped = (
        _event: Electron.IpcRendererEvent,
        snapshot: ThreadRecapSnapshot
      ) => listener(snapshot)
      ipcRenderer.on('desktop:thread-recap-changed', wrapped)
      return () => {
        ipcRenderer.removeListener('desktop:thread-recap-changed', wrapped)
      }
    },
  },
  mobileCompanion: {
    getStatus: () =>
      ipcRenderer.invoke(
        'desktop:mobile-companion-get-status'
      ) as Promise<MobileCompanionStatus>,
    createOffer: () =>
      ipcRenderer.invoke(
        'desktop:mobile-companion-create-offer'
      ) as Promise<MobileCompanionStatus>,
    removeDevice: (deviceId) =>
      ipcRenderer.invoke(
        'desktop:mobile-companion-remove-device',
        deviceId
      ) as Promise<MobileCompanionStatus>,
    onChange: (listener: (status: MobileCompanionStatus) => void) => {
      const wrapped = (
        _event: Electron.IpcRendererEvent,
        status: MobileCompanionStatus
      ) => listener(status)
      ipcRenderer.on('desktop:mobile-companion-changed', wrapped)
      return () => {
        ipcRenderer.removeListener('desktop:mobile-companion-changed', wrapped)
      }
    },
  },
  // --- approval rules + cross-harness review (W5) ---
  approvalRules: {
    list: () => ipcRenderer.invoke('desktop:approval-rules-list'),
    remove: (ruleId) => ipcRenderer.invoke('desktop:approval-rules-remove', ruleId),
  },
  review: {
    run: (request) => ipcRenderer.invoke('desktop:review-run', request),
  },
  // --- bots + memory (W4) ---
  bots: {
    getSnapshot: () => ipcRenderer.invoke('desktop:bots-snapshot'),
    get: (botId) => ipcRenderer.invoke('desktop:bots-get', botId),
    templates: () => ipcRenderer.invoke('desktop:bots-templates'),
    create: (input) => ipcRenderer.invoke('desktop:bots-create', input),
    update: (botId, patch) => ipcRenderer.invoke('desktop:bots-update', botId, patch),
    delete: (botId) => ipcRenderer.invoke('desktop:bots-delete', botId),
    startChat: (input) => ipcRenderer.invoke('desktop:bots-start-chat', input),
    ensureProject: (botId) => ipcRenderer.invoke('desktop:bots-ensure-project', botId),
    forgetThreads: (threadIds) => ipcRenderer.invoke('desktop:bots-forget-threads', threadIds),
    onChange: (listener) => {
      const wrapped = (_event: Electron.IpcRendererEvent, snapshot: Parameters<typeof listener>[0]) => listener(snapshot)
      ipcRenderer.on('desktop:bots-changed', wrapped)
      return () => {
        ipcRenderer.removeListener('desktop:bots-changed', wrapped)
      }
    },
  },
  vault: {
    list: () => ipcRenderer.invoke('desktop:vault-list'),
    copyEnv: id => ipcRenderer.invoke('desktop:vault-copy-env', id),
    cards: () => ipcRenderer.invoke('desktop:vault-cards'),
    onCardsChanged: listener => {
      const wrapped = (_event: Electron.IpcRendererEvent, cards: VaultCard[]) => listener(cards)
      ipcRenderer.on('desktop:vault-cards-changed', wrapped)
      return () => ipcRenderer.removeListener('desktop:vault-cards-changed', wrapped)
    },
    dismissCard: id => ipcRenderer.invoke('desktop:vault-dismiss-card', id),
    save: (draft, cardId) => ipcRenderer.invoke('desktop:vault-save', draft, cardId),
    remove: id => ipcRenderer.invoke('desktop:vault-remove', id),
    revoke: (id, agentId, scope) => ipcRenderer.invoke('desktop:vault-revoke', id, agentId, scope),
  },
  linkWallet: {
    status: () => ipcRenderer.invoke('desktop:link-wallet-status'),
    connect: () => ipcRenderer.invoke('desktop:link-wallet-connect'),
    cancel: () => ipcRenderer.invoke('desktop:link-wallet-cancel'),
    disconnect: () => ipcRenderer.invoke('desktop:link-wallet-disconnect'),
    onChanged: listener => {
      const wrapped = (_event: Electron.IpcRendererEvent, status: LinkWalletStatus) => listener(status)
      ipcRenderer.on('desktop:link-wallet-changed', wrapped)
      return () => ipcRenderer.removeListener('desktop:link-wallet-changed', wrapped)
    },
  },
  schedules: {
    list: () => ipcRenderer.invoke('desktop:schedule-list'),
    save: draft => ipcRenderer.invoke('desktop:schedule-save', draft),
    remove: id => ipcRenderer.invoke('desktop:schedule-remove', id),
  },
  sidebar: {
    get: () => ipcRenderer.invoke('desktop:sidebar-get'),
    update: (patch) => ipcRenderer.invoke('desktop:sidebar-update', patch),
    onChange: (listener) => {
      const wrapped = (_event: Electron.IpcRendererEvent, state: Parameters<typeof listener>[0]) => listener(state)
      ipcRenderer.on('desktop:sidebar-changed', wrapped)
      return () => {
        ipcRenderer.removeListener('desktop:sidebar-changed', wrapped)
      }
    },
  },
  mcpServers: {
    list: () => invokeMcp('list'),
    parsePaste: (text) => invokeMcp('parse-paste', text),
    add: (input) => invokeMcp('add', input),
    update: (id, patch) => invokeMcp('update', id, patch),
    remove: (id) => invokeMcp('remove', id),
    setAgentEnabled: (id, harnessId, enabled) => invokeMcp('set-agent-enabled', id, harnessId, enabled),
    setWorkspaces: (id, workspaces) => invokeMcp('set-workspaces', id, workspaces),
    setSharedProcess: (id, on) => invokeMcp('set-shared-process', id, on),
    signIn: {
      start: (id) => invokeMcp('sign-in-start', id),
      cancel: (attemptId) => invokeMcp('sign-in-cancel', attemptId),
    },
    signOut: (id) => invokeMcp('sign-out', id),
    discover: () => invokeMcp('discover'),
    copy: (rowKey) => invokeMcp('copy', rowKey),
    move: (rowKey) => invokeMcp('move', rowKey),
    moveAll: () => invokeMcp('move-all'),
    problems: () => invokeMcp('problems'),
    forSession: (input) => invokeMcp('for-session', input),
    onChanged: (listener) => {
      const wrapped = (_event: Electron.IpcRendererEvent, changed: Parameters<typeof listener>[0]) => listener(changed)
      ipcRenderer.on('desktop:mcp-servers-changed', wrapped)
      return () => {
        ipcRenderer.removeListener('desktop:mcp-servers-changed', wrapped)
      }
    },
  },
  memory: {
    read: (target) => ipcRenderer.invoke('desktop:memory-read', target),
    edit: (target, operations) => ipcRenderer.invoke('desktop:memory-edit', target, operations),
    undo: (eventId) => ipcRenderer.invoke('desktop:memory-undo', eventId),
    events: (filter) => ipcRenderer.invoke('desktop:memory-events', filter),
    onEvent: (listener) => {
      const wrapped = (_event: Electron.IpcRendererEvent, memoryEvent: Parameters<typeof listener>[0]) => listener(memoryEvent)
      ipcRenderer.on('desktop:memory-event', wrapped)
      return () => {
        ipcRenderer.removeListener('desktop:memory-event', wrapped)
      }
    },
  },
}

contextBridge.exposeInMainWorld('noopDesktop', noopDesktopApi)
