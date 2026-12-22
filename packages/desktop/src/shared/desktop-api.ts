import type { ScheduledMessage, MessageDraft } from './schedules'
import type { VaultCard, VaultDraft, VaultItem } from './vault'
import type { CodexAccountKind } from '@noop-build/agent-runtime-contracts' with { 'resolution-mode': 'import' }
import type {
  ModelsChangedEvent,
  ModelsListParams,
  ModelsListResult,
} from '@noop-build/agent-runtime-contracts' with { 'resolution-mode': 'import' }
import type { CodexQuota } from '@noop-build/local-runtime-host' with { 'resolution-mode': 'import' }
import type {
  GeneratedClientNotification,
  GeneratedClientRequest,
  GeneratedServerNotification,
} from '@noop-build/agent-protocol/generated' with { 'resolution-mode': 'import' }
import type { AgentProtocolResponse } from '@noop-build/agent-protocol/envelope' with { 'resolution-mode': 'import' }
import type { DesktopAgentProtocolAvailability } from '../core/agent-protocol-availability'
import type { DesktopAppearanceStatus } from '../core/desktop-appearance'
import type { ClaudeUsage } from '../core/claude-usage'
import type { ReviewRunResult, ReviewTarget } from '../core/review'
import type {
  BotListResult,
  BotRecord,
  BotTemplate,
  CreateBotInput,
  MemoryEvent,
  MemoryFile,
  MemoryLayer,
  MemoryOperation,
  MemoryTarget,
  MemoryWriteResult,
  UpdateBotPatch,
} from '../core/bots'
import type { SidebarState, SidebarStatePatch } from './bot-sidebar-model'
import type {
  DiscoveredMcpServerRow,
  HostMcpChangedEvent,
  HostMcpMoveAllResult,
  HostMcpServer,
  HostMcpServerInput,
  HostMcpServerPatch,
  HostMcpServerProblem,
  HostMcpServerView,
  HostMcpWorkspaces,
  LinkWalletStatus,
  McpPasteResult,
  MoveResult,
} from '../integrations'
import type { DesktopHarnessUnifierSnapshot } from '../core/harness-unifier'
import type {
  DesktopLocalAgentSnapshot,
  DesktopLocalAgentStatus,
} from '../core/local-agent-snapshot'
import type { DesktopOpenCodeAccessStatus } from '../core/opencode-access-controller'
import type {
  CanvasLineageRecord,
  CanvasLineageRelation,
  OrchestrationSnapshot,
  Team,
  TeamMessage,
  TeamParty,
} from '../core/orchestration-coordinator'
import type {
  DesktopCloudProjectSummary,
  DesktopCloudProjectsStatus,
  DesktopCloudSandboxState,
} from '../core/cloud-project-controller'
import type {
  DesktopGitFileChange,
  DesktopGitStatusSnapshot,
} from '../core/git-status'
import type { DesktopLocalAgentId, DesktopThemeId } from './local-agents'
import type {
  RecapSourceKind,
  ThreadRecapRecord,
  ThreadRecapSnapshot,
} from './thread-recap-model'
import type { ThreadRecapSyncRequest } from '../core/thread-recap-service'
import type {
  MobileCompanionDevice,
  MobileCompanionPairingOffer,
  MobileCompanionStatus,
} from '../core/mobile-companion/mobile-companion-types'

export type { DesktopAgentAuth, DesktopAgentReadiness } from '../core/agent-readiness'
export type {
  CanvasLineageRecord,
  CanvasLineageRelation,
  DesktopAgentProtocolAvailability,
  DesktopAppearanceStatus,
  DesktopCloudProjectSummary,
  DesktopCloudProjectsStatus,
  DesktopCloudSandboxState,
  DesktopGitFileChange,
  DesktopGitStatusSnapshot,
  DesktopHarnessUnifierSnapshot,
  DesktopLocalAgentSnapshot,
  DesktopLocalAgentStatus,
  DesktopOpenCodeAccessStatus,
  MobileCompanionDevice,
  MobileCompanionPairingOffer,
  MobileCompanionStatus,
  OrchestrationSnapshot,
  RecapSourceKind,
  Team,
  TeamMessage,
  TeamParty,
  ThreadRecapRecord,
  ThreadRecapSnapshot,
  ThreadRecapSyncRequest,
}
export type { DesktopLocalAgentId, DesktopThemeId } from './local-agents'

export type DesktopCapabilities = {
  appVersion: string
  loginEnabled: boolean
  testModelCap?: 'luna' | null
}

export type DesktopAgentInventory = {
  coordinator: {
    driverId: 'codex' | 'opencode' | 'claude'
    source: 'explicit' | 'user'
    version: string | null
  } | null
}

export type DesktopDriverPreferenceStatus = {
  driverId: 'codex' | 'opencode' | 'claude'
  locked: boolean
  source: 'default' | 'preference' | 'environment'
}

export type DesktopCodexAuthStatus = {
  apiKey:
    | {
        provider: 'openai'
        model: string | null
      }
    | null
  requiresCredential: boolean
  /** `model_reasoning_effort` from the default account's Codex `config.toml` (read-only), when set. */
  configReasoningEffort?: string | null
  defaultAccountRef: string | null
  accounts: Array<{
    quota?: CodexQuota | null
    accountRef: string
    kind: CodexAccountKind
    email: string | null
    planType: string | null
    status: 'checking' | 'connected' | 'reauth_required' | 'unavailable'
    isLocal: boolean
    accessTokenExpiresAt: string | null
    models: Array<{
      id: string
      model: string
      displayName: string
      isDefault: boolean
    }>
    isDefault: boolean
  }>
  login:
    | { state: 'idle' }
    | {
        state: 'waiting' | 'verifying'
        accountRef: string
        verificationUrl: string
        userCode: string
        mode: 'add' | 'reauth'
      }
    | { state: 'error'; accountRef: string | null; message: string }
}

/** Noop's overlay on each harness's config (`<NOOP_HOME>/config/harness-overrides.json`). */
export type DesktopHarnessOverrideId = 'codex' | 'claude' | 'opencode'
export type DesktopHarnessOverrides = Partial<Record<DesktopHarnessOverrideId, { model?: string; effort?: string }>>

export type DesktopClaudeAuthStatus = {
  defaultAccountRef: string | null
  accounts: Array<{
    accountRef: string
    kind: 'apiKey' | 'oauth' | 'localCli'
    label: string | null
    email: string | null
    planType: string | null
    status: 'connected' | 'reauth_required'
    isDefault: boolean
    isLocal?: boolean
    authHint?: string | null
    models: Array<{
      value: string
      resolvedModel: string | null
      displayName: string
      description: string
    }>
    modelsError: string | null
  }>
  login:
    | { state: 'idle' }
    | { state: 'waiting'; verificationUrl: string }
    | { state: 'verifying' }
    | { state: 'error'; message: string }
}

export type DesktopCopilotAuthStatus = {
  defaultAccountRef: string
  accounts: Array<{
    accountRef: string
    kind: 'localCli' | 'token' | 'byok'
    label: string
    detail: string | null
    status:
      | 'checking'
      | 'connected'
      | 'reauth_required'
      | 'expired'
      | 'unavailable'
      | 'unchecked'
    statusDetail: string | null
    /** Premium request balance; token accounts only, null when GitHub did not report it. */
    quota?: {
      premiumRemaining: number | null
      premiumEntitlement: number | null
      premiumUnlimited: boolean | null
      resetDate: string | null
      plan: string | null
    } | null
    isDefault: boolean
    isLocal?: boolean
  }>
}

export type DesktopCopilotProviderType = 'openai' | 'azure' | 'anthropic' | 'google'

export type DesktopWorkspaceFile = {
  name: string
  relativePath: string
  kind: 'directory' | 'file' | 'symlink'
  depth: number
  ignored?: boolean
}

export type DesktopWorkspacePreviewStatus = {
  status: 'stopped' | 'starting' | 'running' | 'failed'
  url?: string
  port?: number
  error?: string
  reasonCode?: string
}

export type DesktopWorkspaceStatus = {
  projectId: string
  root: string
  displayName: string
  projects: Array<{
    projectId: string
    root: string
    displayName: string
  }>
  files: DesktopWorkspaceFile[]
  truncated: boolean
  preview: DesktopWorkspacePreviewStatus
}

export type DesktopBrowserRect = {
  x: number
  y: number
  width: number
  height: number
}

export type DesktopBrowserElementContext = {
  pageUrl: string
  pageTitle: string
  capturedAt: string
  tag: string
  selector: string
  domPath: string
  classes: string[]
  attributes: Record<string, string>
  role: string | null
  accessibleName: string | null
  text: string
  html: string
  rect: DesktopBrowserRect
  pageRect: DesktopBrowserRect
  fixed: boolean
  styles: Record<string, string>
  source: string | null
}

export type DesktopBrowserAnnotation = {
  id: string
  number: number
  intent: 'change' | 'question'
  priority: 'important' | 'normal'
  comment: string
  element: DesktopBrowserElementContext
}

export type DesktopBrowserViewport = {
  id: 'default' | 'mobile' | 'tablet' | 'laptop' | 'desktop'
  label: string
  width: number | null
  height: number | null
  mobile: boolean
}

export type DesktopBrowserDownload = {
  id: string
  pageId: string
  fileName: string
  state: 'progressing' | 'completed' | 'cancelled' | 'interrupted'
  receivedBytes: number
  totalBytes: number
}

export type DesktopBrowserGrabResult = {
  action: 'copy' | 'screenshot' | 'menu'
  element: DesktopBrowserElementContext
}

export type DesktopBrowserAutomationInput =
  | { operation: 'snapshot' | 'screenshot' }
  | { operation: 'navigate'; url: string }
  | { operation: 'click'; selector: string }
  | { operation: 'fill'; selector: string; value: string }
  | { operation: 'keyboard'; key: string }
  | { operation: 'scroll'; x: number; y: number }
  | { operation: 'read'; selector: string | null }

export type DesktopAuthUser = {
  id: string
  email: string
  name: string
  image: string | null
}

export type DesktopAuthStatus =
  | { state: 'signedOut'; user: null; message: null }
  | { state: 'signingIn'; user: null; message: null }
  | { state: 'signedIn'; user: DesktopAuthUser | null; message: null }
  | { state: 'error'; user: null; message: string }
  | { state: 'unavailable'; user: null; message: string }

export type DesktopUpdateStatus = {
  phase:
    | 'disabled'
    | 'idle'
    | 'checking'
    | 'available'
    | 'downloading'
    | 'ready'
    | 'installing'
    | 'error'
  version: string | null
  percent: number | null
  message: string | null
}

export type NoopDesktopApi = {
  capabilities: {
    get(): Promise<DesktopCapabilities>
  }
  appearance: {
    get(): Promise<DesktopAppearanceStatus>
    setTheme(theme: DesktopThemeId): Promise<DesktopAppearanceStatus>
    completeOnboarding(input: {
      theme: DesktopThemeId
      managedAgentIds: DesktopLocalAgentId[]
      memoryEnabled: boolean
    }): Promise<DesktopAppearanceStatus>
    /** Records that the product tour was finished or skipped, so it shows once. */
    completeTour(): Promise<DesktopAppearanceStatus>
    /** Turns ai-memory on or off (starts or stops Noop's server; harness hooks follow on relaunch). */
    setMemoryEnabled(enabled: boolean): Promise<DesktopAppearanceStatus>
    /** Whether a member recruited with `noop-orch recruit --repo` gets its own git worktree. */
    setWorkerWorktrees(enabled: boolean): Promise<DesktopAppearanceStatus>
    /** Experimental: opens the native client and hides this window (on), or closes it and shows this window (off). */
    setNativeUi(enabled: boolean): Promise<DesktopAppearanceStatus>
    onChange(listener: (status: DesktopAppearanceStatus) => void): () => void
  }
  harnessOverrides: {
    get(): Promise<DesktopHarnessOverrides>
    /** Sets a harness's default model; null falls back to the user's own harness config. */
    setDefaultModel(harness: DesktopHarnessOverrideId, model: string | null): Promise<DesktopHarnessOverrides>
    /** Sets Codex's or Claude Code's default reasoning effort and relaunches idle harnesses; null falls back to the user's own config. */
    setDefaultEffort(harness: 'codex' | 'claude', effort: string | null): Promise<DesktopHarnessOverrides>
    onChange(listener: (overrides: DesktopHarnessOverrides) => void): () => void
  }
  agents: {
    getInventory(): Promise<DesktopAgentInventory>
    discoverLocal(input?: {
      refresh?: boolean
    }): Promise<DesktopLocalAgentSnapshot>
    setManaged(agentIds: DesktopLocalAgentId[]): Promise<DesktopLocalAgentSnapshot>
    /** Checks sign-in / API keys; rows show `checking` until the result is published. */
    checkReadiness(agentIds: DesktopLocalAgentId[]): Promise<DesktopLocalAgentSnapshot>
    /** Runs the agent's login command (opens the browser), waits for it, then re-checks. A second call joins the running sign-in. */
    signIn(agentId: DesktopLocalAgentId): Promise<DesktopLocalAgentSnapshot>
    /** Kills the agent's running login command. */
    cancelSignIn(agentId: DesktopLocalAgentId): Promise<void>
    /** Stores an API key for the agent (encrypted) and re-checks. */
    setApiKey(input: {
      agentId: DesktopLocalAgentId
      envName: string
      value: string
    }): Promise<DesktopLocalAgentSnapshot>
    onInventoryChange(
      listener: (inventory: DesktopAgentInventory) => void
    ): () => void
    onLocalAgentsChange(
      listener: (snapshot: DesktopLocalAgentSnapshot) => void
    ): () => void
  }
  unifier: {
    getStatus(): Promise<DesktopHarnessUnifierSnapshot>
    sync(): Promise<DesktopHarnessUnifierSnapshot>
    onChange(
      listener: (snapshot: DesktopHarnessUnifierSnapshot) => void
    ): () => void
  }
  driverPreference: {
    get(): Promise<DesktopDriverPreferenceStatus>
    select(
      driverId: DesktopDriverPreferenceStatus['driverId']
    ): Promise<DesktopDriverPreferenceStatus>
    onChange(
      listener: (status: DesktopDriverPreferenceStatus) => void
    ): () => void
  }
  codexAuth: {
    getStatus(): Promise<DesktopCodexAuthStatus>
    saveApiKey(input: {
      provider: 'openai'
      apiKey: string
      model?: string
    }): Promise<DesktopCodexAuthStatus>
    clearApiKey(): Promise<DesktopCodexAuthStatus>
    startDeviceLogin(): Promise<DesktopCodexAuthStatus>
    cancelDeviceLogin(): Promise<DesktopCodexAuthStatus>
    copyDeviceLoginUrl(): Promise<void>
    popupDeviceLoginBrowsers(): Promise<void>
    reauth(accountRef: string): Promise<DesktopCodexAuthStatus>
    setDefault(accountRef: string): Promise<DesktopCodexAuthStatus>
    remove(accountRef: string): Promise<DesktopCodexAuthStatus>
    onStatusChange(
      listener: (status: DesktopCodexAuthStatus) => void
    ): () => void
  }
  /** Cross-harness model catalog (cached in main; refreshes run in the background). */
  models: {
    /** Cached entries at once; never-loaded or invalidated entries refresh in the background. */
    list(params?: ModelsListParams): Promise<ModelsListResult>
    /** Re-reads one harness (or all) in the background; resolves without waiting for it. */
    refresh(params?: { harness?: string }): Promise<void>
    onChanged(listener: (event: ModelsChangedEvent) => void): () => void
  }
  claudeAuth: {
    getStatus(): Promise<DesktopClaudeAuthStatus>
    getUsage(): Promise<ClaudeUsage>
    addAccount(input: {
      apiKey: string
      label?: string
    }): Promise<DesktopClaudeAuthStatus>
    setDefault(accountRef: string): Promise<DesktopClaudeAuthStatus>
    remove(accountRef: string): Promise<DesktopClaudeAuthStatus>
    startOAuthLogin(): Promise<DesktopClaudeAuthStatus>
    submitOAuthCode(code: string): Promise<DesktopClaudeAuthStatus>
    cancelOAuthLogin(): Promise<DesktopClaudeAuthStatus>
    openOAuthLogin(): Promise<void>
    onStatusChange(
      listener: (status: DesktopClaudeAuthStatus) => void
    ): () => void
  }
  copilotAuth: {
    getStatus(): Promise<DesktopCopilotAuthStatus>
    addTokenAccount(input: {
      token: string
      label?: string
    }): Promise<DesktopCopilotAuthStatus>
    addByokAccount(input: {
      providerType: DesktopCopilotProviderType
      baseUrl: string
      model: string
      apiKey?: string
      label?: string
    }): Promise<DesktopCopilotAuthStatus>
    setDefault(accountRef: string): Promise<DesktopCopilotAuthStatus>
    remove(accountRef: string): Promise<DesktopCopilotAuthStatus>
    onStatusChange(
      listener: (status: DesktopCopilotAuthStatus) => void
    ): () => void
  }
  openCodeAccess: {
    getStatus(): Promise<DesktopOpenCodeAccessStatus>
    startLogin(): Promise<DesktopOpenCodeAccessStatus>
    cancelLogin(): Promise<DesktopOpenCodeAccessStatus>
    openLogin(): Promise<void>
    disconnect(): Promise<DesktopOpenCodeAccessStatus>
    onStatusChange(
      listener: (status: DesktopOpenCodeAccessStatus) => void
    ): () => void
  }
  agentProtocol: {
    availability(): Promise<DesktopAgentProtocolAvailability>
    restart(): Promise<DesktopAgentProtocolAvailability>
    send(
      envelope: GeneratedClientRequest | GeneratedClientNotification
    ): Promise<AgentProtocolResponse | null>
    subscribe(
      input: { threadId?: string; cursor?: string },
      listener: (notification: GeneratedServerNotification) => void,
      onError?: (message: string) => void,
      onEnded?: () => void
    ): () => void
    /** A thread was started by any client of the App Server (Desktop, `noop exec`, the phone, a team). */
    onThreadStarted(listener: () => void): () => void
  }
  auth: {
    openLogin(): Promise<void>
    getStatus(): Promise<DesktopAuthStatus>
    onStatusChange(listener: (status: DesktopAuthStatus) => void): () => void
    signOut(): Promise<void>
  }
  workspace: {
    revealChatFile(path: string): Promise<void>
    chatThumbnail(path: string): Promise<string | null>
    getStatus(): Promise<DesktopWorkspaceStatus>
    refresh(): Promise<DesktopWorkspaceStatus>
    select(projectId: string): Promise<DesktopWorkspaceStatus>
    gitStatus(projectId?: string): Promise<DesktopGitStatusSnapshot>
    revealInFinder(input?: {
      projectId?: string
      relativePath?: string
    }): Promise<void>
    startPreview(): Promise<DesktopWorkspaceStatus>
    stopPreview(): Promise<DesktopWorkspaceStatus>
    onStatusChange(
      listener: (status: DesktopWorkspaceStatus) => void
    ): () => void
  }
  browser: {
    automate(input: DesktopBrowserAutomationInput, threadId: string | null): Promise<unknown>
    register(input: {
      pageId: string
      webContentsId: number
      profileId: string
    }): Promise<void>
    unregister(pageId: string): Promise<void>
    setActive(pageId: string): Promise<void>
    selectElement(pageId: string): Promise<DesktopBrowserElementContext | null>
    grabElement(pageId: string): Promise<DesktopBrowserGrabResult | null>
    cancelPicker(pageId: string): Promise<void>
    copyElement(input: {
      pageId: string
      element: DesktopBrowserElementContext
      kind: 'content' | 'screenshot'
    }): Promise<void>
    copyText(text: string): Promise<void>
    capturePage(pageId: string): Promise<string>
    copyImage(dataUrl: string): Promise<void>
    showAnnotationMarker(input: {
      pageId: string
      annotation: DesktopBrowserAnnotation
    }): Promise<void>
    clearAnnotationMarkers(pageId: string): Promise<void>
    navigate(pageId: string, url: string): Promise<void>
    history(
      pageId: string,
      action: 'back' | 'forward' | 'reload' | 'stop'
    ): Promise<void>
    find(input: {
      pageId: string
      text: string
      forward?: boolean
      findNext?: boolean
    }): Promise<{ matches: number; activeMatch: number }>
    setZoomFactor(pageId: string, factor: number): Promise<number>
    openDevTools(pageId: string): Promise<void>
    openExternal(pageId: string): Promise<void>
    allowLocalCertificate(pageId: string, url: string): Promise<void>
    setViewport(
      pageId: string,
      viewportId: DesktopBrowserViewport['id']
    ): Promise<DesktopBrowserViewport>
    importCookies(pageId: string): Promise<{
      imported: number
      rejected: number
      cancelled: boolean
    }>
    downloadAction(
      downloadId: string,
      action: 'cancel' | 'open' | 'reveal' | 'dismiss'
    ): Promise<void>
    onDownload(listener: (download: DesktopBrowserDownload) => void): () => void
  }
  updates: {
    getStatus(): Promise<DesktopUpdateStatus>
    check(): Promise<DesktopUpdateStatus>
    download(): Promise<DesktopUpdateStatus>
    install(): Promise<DesktopUpdateStatus>
    onStatusChange(listener: (status: DesktopUpdateStatus) => void): () => void
  }
  fullDiskAccess: {
    wasPrompted(): Promise<boolean>
    onPrompted(listener: () => void): () => void
    openSettings(): Promise<void>
  }
  orchestration: {
    getSnapshot(): Promise<OrchestrationSnapshot>
    /** Hands work to a bot; the child chat runs in that bot's folder. */
    handoff(input: {
      fromThreadId?: string | null
      fromTurnId?: string | null
      fromSummary?: string
      /** Runs this child chat on another account; the bot keeps its own. */
      accountRef?: string | null
      botId: string
      prompt: string
    }): Promise<{ threadId: string; projectId: string }>
    recordLineage(input: {
      threadId: string
      projectId: string
      parentThreadId: string | null
      relation: CanvasLineageRelation
      forkedFromThreadId?: string | null
      forkedFromTurnId?: string | null
      handoffFromTurnId?: string | null
      handoffSummary?: string | null
      handoffSummaryConsumed?: boolean
    }): Promise<CanvasLineageRecord>
    /** The user's post into a team channel; `mentions` are party names (`leader` or members). */
    postToTeam(input: { teamId: string; body: string; mentions: string[] }): Promise<{ messageId: string }>
    /**
     * Adds the user's bots to the chat's team, creating it with this chat as
     * leader when it has none. Members are registered but not started; each
     * starts on its first delivered message. Returns the added member names.
     */
    addBots(input: { threadId: string; botIds: string[] }): Promise<{ teamId: string; added: string[] }>
    /** Stops one member party; refuses the leader. */
    stopParty(input: { teamId: string; name: string; reason?: string }): Promise<void>
    /** Delivers one pending team message into the party's running turn; on failure it stays pending. */
    steerPendingMessage(input: { messageId: string; party: string }): Promise<void>
    /** Drops one pending team message for the party, and the assignment it created. */
    dropPendingMessage(input: { messageId: string; party: string }): Promise<void>
    onChange(listener: (snapshot: OrchestrationSnapshot) => void): () => void
  }
  cloudProjects: {
    getStatus(): Promise<DesktopCloudProjectsStatus>
    refresh(): Promise<DesktopCloudProjectsStatus>
    create(input?: { title?: string }): Promise<DesktopCloudProjectsStatus>
    remove(projectId: string): Promise<DesktopCloudProjectsStatus>
    select(projectId: string | null): Promise<DesktopCloudProjectsStatus>
    startPreview(projectId?: string): Promise<DesktopCloudProjectsStatus>
    stopPreview(projectId?: string): Promise<DesktopCloudProjectsStatus>
    onStatusChange(
      listener: (status: DesktopCloudProjectsStatus) => void
    ): () => void
  }
  cloudAgentProtocol: {
    availability(): Promise<DesktopAgentProtocolAvailability>
    restart(): Promise<DesktopAgentProtocolAvailability>
    send(
      envelope: GeneratedClientRequest | GeneratedClientNotification
    ): Promise<AgentProtocolResponse | null>
    subscribe(
      input: { threadId?: string; cursor?: string },
      listener: (notification: GeneratedServerNotification) => void,
      onError?: (message: string) => void
    ): () => void
  }
  threadRecap: {
    getSnapshot(): Promise<ThreadRecapSnapshot>
    sync(requests: readonly ThreadRecapSyncRequest[]): Promise<ThreadRecapSnapshot>
    onChange(listener: (snapshot: ThreadRecapSnapshot) => void): () => void
  }
  mobileCompanion: {
    getStatus(): Promise<MobileCompanionStatus>
    createOffer(): Promise<MobileCompanionStatus>
    removeDevice(deviceId: string): Promise<MobileCompanionStatus>
    onChange(listener: (status: MobileCompanionStatus) => void): () => void
  }
  // --- approval rules + cross-harness review (W5) ---
  approvalRules: {
    list(): Promise<DesktopApprovalRule[]>
    remove(ruleId: string): Promise<DesktopApprovalRule[]>
  }
  review: {
    run(request: DesktopReviewRequest): Promise<ReviewRunResult>
  }
  // --- bots + memory (W4) ---
  bots: {
    /** Every bot, the default bot, and which bot each chat thread is. */
    getSnapshot(): Promise<DesktopBotsSnapshot>
    get(botId: string): Promise<BotRecord | null>
    templates(): Promise<readonly BotTemplate[]>
    /** createdBy is always `user`. */
    create(input: Omit<CreateBotInput, 'createdBy'>): Promise<BotRecord>
    /** The user may edit any bot. */
    update(botId: string, patch: UpdateBotPatch): Promise<BotRecord>
    /** Moves the bot (and its MEMORY.md) to `<NOOP_HOME>/bots/.trash/`. */
    delete(botId: string): Promise<{ trashedTo: string }>
    /** A new chat with the bot, on its harness/account/model, carrying its digest; it runs in the bot's folder. */
    startChat(input: { botId: string }): Promise<DesktopBotChat>
    /** Registers the bot's own folder as a runtime project. */
    ensureProject(botId: string): Promise<DesktopBotProject>
    /** Drops the thread → bot mapping of deleted chats. */
    forgetThreads(threadIds: string[]): Promise<void>
    onChange(listener: (snapshot: DesktopBotsSnapshot) => void): () => void
  }
  vault: {
    list(): Promise<VaultItem[]>
    copyEnv(id: string): Promise<boolean>
    cards(): Promise<VaultCard[]>
    onCardsChanged(listener: (cards: VaultCard[]) => void): () => void
    dismissCard(id: string): Promise<void>
    save(draft: VaultDraft, cardId?: string): Promise<VaultItem[]>
    remove(id: string): Promise<VaultItem[]>
    revoke(id: string, agentId: string, scope?: 'totp'): Promise<VaultItem[]>
  }
  linkWallet: {
    status(): Promise<LinkWalletStatus>
    connect(): Promise<LinkWalletStatus>
    cancel(): Promise<void>
    disconnect(): Promise<LinkWalletStatus>
    onChanged(listener: (status: LinkWalletStatus) => void): () => void
  }
  // --- bot sidebar layout (docs/design/bot-sidebar.md §5.2) ---
  schedules: {
    list(): Promise<ScheduledMessage[]>
    save(draft: MessageDraft): Promise<ScheduledMessage[]>
    remove(id: string): Promise<ScheduledMessage[]>
  }
  sidebar: {
    get(): Promise<SidebarState>
    /** Replaces the given top-level keys. */
    update(patch: SidebarStatePatch): Promise<SidebarState>
    onChange(listener: (state: SidebarState) => void): () => void
  }
  memory: {
    /** USER.md (`{ layer: 'user' }`) or one bot's MEMORY.md, as entries with usage. */
    read(target: MemoryTarget): Promise<MemoryFile>
    /** The user's own edits (add / patch / remove), all or nothing. */
    edit(target: MemoryTarget, operations: MemoryOperation[]): Promise<MemoryWriteResult>
    undo(eventId: string): Promise<MemoryWriteResult>
    /** Past writes, newest first. */
    events(filter?: { layer?: MemoryLayer; botId?: string; threadId?: string; limit?: number }): Promise<MemoryEvent[]>
    /** Every write (by a bot or the user) as it happens: the chat's "Saved a memory". */
    onEvent(listener: (event: MemoryEvent) => void): () => void
  }
  /**
   * Noop's own MCP servers (given to every new agent session). A failed call
   * rejects with an error whose HostMcpError code `hostMcpErrorCode()`
   * (`integrations/mcp/ipc-result.ts`) reads. No result holds a saved secret value.
   */
  mcpServers: {
    list(): Promise<{ servers: HostMcpServerView[]; credentialsUnavailable: boolean }>
    /** Values in a candidate are the ones the user just pasted. */
    parsePaste(text: string): Promise<McpPasteResult>
    /** `needsSignIn`: a headerless URL server that asked for a sign-in. */
    add(input: HostMcpServerInput): Promise<{ server: HostMcpServer; needsSignIn: boolean }>
    /** A `null` secret value keeps the saved one. `needsSignIn` only when the URL changed. */
    update(id: string, patch: HostMcpServerPatch): Promise<{ server: HostMcpServer; needsSignIn: boolean }>
    remove(id: string): Promise<void>
    setAgentEnabled(id: string, harnessId: string, enabled: boolean): Promise<HostMcpServer>
    /** Keys are project ids, or `folder:<absolute path>`. */
    setWorkspaces(id: string, workspaces: HostMcpWorkspaces): Promise<HostMcpServer>
    setSharedProcess(id: string, on: boolean): Promise<HostMcpServer>
    signIn: {
      /** Opens the browser; the outcome arrives through `onChanged` with `signIn`. */
      start(id: string): Promise<{ attemptId: string; authorizeUrl: string }>
      cancel(attemptId: string): Promise<void>
    }
    signOut(id: string): Promise<void>
    /** Servers in the agents' own config files. */
    discover(): Promise<DiscoveredMcpServerRow[]>
    copy(rowKey: string): Promise<HostMcpServer>
    move(rowKey: string): Promise<MoveResult>
    moveAll(): Promise<HostMcpMoveAllResult>
    /** One check per server; call when Settings opens or on refresh. */
    problems(): Promise<HostMcpServerProblem[]>
    /** Names of the Noop servers a session of this harness in this folder gets now. */
    forSession(input: { harnessId: string; cwd: string }): Promise<{ names: string[] }>
    onChanged(listener: (event: HostMcpChangedEvent) => void): () => void
  }
}

export type DesktopBotsSnapshot = BotListResult & {
  /** threadId → botId for bot chats; any other thread has no bot. */
  threadBots: Record<string, string>
}

export type DesktopBotProject = {
  projectId: string
  root: string
}

export type DesktopBotChat = {
  threadId: string
  projectId: string
  botId: string
  harness: string
  accountRef: string | null
  modelRef: string | null
}

/** A Noop "always allow commands starting with <prefix>" rule. */
export type DesktopApprovalRule = {
  id: string
  prefix: string
  /** null = all projects. */
  projectRoot: string | null
  createdAt: string | null
}

export type DesktopReviewRequest = {
  /** Reviewer harness driver id, e.g. 'codex' reviewing a Claude chat. */
  harness: string
  accountRef?: string
  modelRef?: string
  target: ReviewTarget
  /** Root of the open project to review. */
  projectRoot: string
}
