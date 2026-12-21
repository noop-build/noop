import path from 'node:path'
import os from 'node:os'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, readFile } from 'node:fs/promises'
import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import {
  AppServerConnection,
  connectOrStartAppServer,
  NOOP_BUILD_VERSION,
  stopAppServerDaemon,
  type AppServerClient,
  type AppServerLaunch
} from './app-server-daemon/client'
import type {
  AppServerRuntimeConfig,
  BotsSnapshot,
  HostContext
} from './app-server-daemon/protocol'
import { stringEnvironment } from './app-server-daemon/runtime-discovery'
import { watchWithRetry } from './app-server-daemon/watch-retry'
import {
  agentProtocolAvailabilityFromInitialize,
  unavailableDesktopAgentProtocol,
  type DesktopAgentProtocolAvailability
} from './core/agent-protocol-availability'
import { createDesktopWorkspaceController } from './core/workspace-controller'
import {
  FULL_DISK_ACCESS_SETTINGS_URL,
  hasFullDiskAccess,
  watchFileAccessPrompts
} from './core/full-disk-access'
import { createDesktopLocalPreviewManager } from './core/local-preview'
import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  Menu,
  net,
  nativeImage,
  nativeTheme,
  protocol,
  safeStorage,
  shell,
  type IpcMainInvokeEvent,
  type WebContents
} from 'electron'
import { autoUpdater } from 'electron-updater'
import {
  DESKTOP_APP_SCHEME,
  findDesktopDeepLink,
  isDesktopDeepLink
} from './core/auth'
import {
  DesktopCredentialStore,
  DesktopNativeAuthController
} from './core/native-auth'
import { OPENAI_API_KEY_ACCOUNT_REF } from './core/codex-profile-ids'
import {
  DesktopCodexCredentialManager,
  DesktopCodexCredentialStore,
  type DesktopCodexApiKeyInput
} from './core/codex-credential-manager'
import {
  DesktopCodexLoginController,
} from './core/codex-login-controller'
import { DesktopCodexAccountManager } from './core/codex-account-manager'
import {
  DesktopClaudeAccountManager,
  readClaudeCliModels
} from './core/claude-account-manager'
import {
  DesktopCopilotAccountManager,
  LOCAL_COPILOT_CLI_ACCOUNT_REF,
  copilotAccountLanes,
  probeCopilotCliLogin,
} from './core/copilot-account-manager'
import { AgentApiKeyStore, withAgentApiKeys } from './core/agent-api-key-store'
import { VaultStore } from './core/vault'
import { VaultPasskeyBrowser } from './core/vault-passkey'
import type { VaultApproval, VaultDraft } from './shared/vault'
import { HostMcpError } from './core/mcp-servers/errors'
import { defaultBotName } from './core/bots/default-bot-name'
import { McpOAuthSignIn } from './core/mcp-servers/oauth-sign-in'
import { HostMcpService, type HostMcpChangedEvent } from './core/mcp-servers/service'
import { HostMcpServerStore } from './core/mcp-servers/store'
import type { HostMcpIpcResult } from './shared/host-mcp-ipc'
import {
  AGENT_READINESS_TABLE,
  AGENT_STATUS_COMMAND_TIMEOUT_MS,
  agentApiKeyEnvNames,
  agentLoginCommand,
  checkAgentReadiness,
  lastOutputLine,
  type AgentReadinessDeps,
  type DesktopAgentReadiness
} from './core/agent-readiness'
import {
  COPILOT_AUTH_STATUS_CHANGED_CHANNEL,
  registerCopilotAccountIpc,
} from './core/copilot-account-ipc'
import { buildCodexRuntimeLanes } from './core/codex-runtime-lanes'
import {
  listDesktopLoginBrowsers,
  openUrlInLoginBrowser
} from './core/login-browsers'
import { NativeUiLauncher, resolveNativeUiBin } from './core/native-ui-launcher'
import { NativeUiBridge, captureIpcHandlers, forwardSends, nativeUiBridgeSocketPath } from './core/native-ui-bridge'
import { resolveNoopHome, type NoopHome } from './core/noop-home'
import {
  DESKTOP_RENDERER_BASE_URL,
  DESKTOP_RENDERER_PROTOCOL,
  resolveRendererProtocolFilePath
} from './core/renderer-protocol'
import {
  isTrustedRendererUrl,
  resolveDevelopmentRendererUrl
} from './core/renderer-trust'
import {
  createDesktopUpdaterController,
  type DesktopUpdaterController
} from './core/desktop-updater'
import { resolveDesktopWindowPresentation } from './core/window-presentation'
import { loadDesktopEnvironment } from './core/desktop-env'
import { resolveDesktopAppVersion } from './core/desktop-app-version'
import {
  requiresDesktopCodexCredential,
  selectDesktopCodexRuntime,
  type DesktopCodexRuntime
} from './core/codex-runtime-selection'
import {
  discoverDeepAgents,
  refreshDeepAgentDiscovery,
  type DeepAgentDiscoveryResult
} from './core/deep-agent-discovery'
import {
  DesktopAppearanceController,
  type DesktopAppearanceStatus,
  type DesktopThemeId
} from './core/desktop-appearance'
import {
  type ClaudeEffort,
  HarnessOverridesStore,
  isHarnessEffort,
  isHarnessOverrideId,
  overlayCodexConfigOverrides,
  readCodexConfigReasoningEffort,
  overlayModelRef
} from './core/harness-overrides'
import { readAgentHooks } from './core/agent-hooks'
import { buildDesktopLocalAgentSnapshot, type DesktopLocalAgentSnapshot } from './core/local-agent-snapshot'
import {
  agentCliModelsCacheKey,
  type AgentCliModelsInput,
  type CliModelListAgentId,
  type DesktopAgentCliModelsEntry
} from './core/agent-cli-models'
// ---- model catalog ----
import { ModelCatalogService } from './core/model-catalog/service'
import { ModelCatalogFileWatcher } from './core/model-catalog/watch'
import { createCodexModelLister } from './core/model-catalog/codex-lister'
import { createClaudeModelLister } from './core/model-catalog/claude-lister'
import {
  createCliModelListers,
  harnessModelToDesktopAgentCliModel
} from './core/model-catalog/cli-listers'
import { universalCliFallbackLister } from './core/model-catalog/universal-cli-lister'
import type {
  ModelsListParams
} from '@noop-build/agent-runtime-contracts' with { 'resolution-mode': 'import' }
// ---- end model catalog ----
import { getAgentCliModelChoices } from '@noop-build/unified-agent-runtime/catalog'
import {
  COPILOT_SCRUBBED_ENVIRONMENT,
  hermesSpawnEnvironment,
  openCodeEnvironment,
  userOpenCodePaths,
  writeIsolatedOpenCodeAuth
} from '@noop-build/unified-agent-runtime/harness-environment'
import {
  DESKTOP_LOCAL_AGENT_IDS,
  isDesktopLocalAgentId,
  isDarkDesktopTheme,
  isDesktopThemeId,
  type DesktopLocalAgentId
} from './shared/local-agents'
import {
  selectDesktopOpenCodeRuntime,
  type DesktopOpenCodeRuntime
} from './core/opencode-runtime-selection'
import {
  DesktopOpenCodeAccessController,
  isDesktopOpenCodeDeviceVerificationUrl,
  type DesktopOpenCodeAccessStatus
} from './core/opencode-access-controller'
import { readDesktopOpenCodeCopilotCredential } from './core/opencode-copilot-credential'
import {
  selectDesktopClaudeRuntime,
  type DesktopClaudeRuntime
} from './core/claude-runtime-selection'
import {
  DesktopDriverPreferenceController,
  installedDesktopDrivers,
  type DesktopDriverId
} from './core/driver-preference'
import { mapLimited, THREAD_READ_CONCURRENCY } from './shared/map-limited'
import { isAgentProtocolClientEnvelope } from './shared/agent-protocol-envelope'
import {
  DesktopBrowserGuestManager,
  isAllowedBrowserPartition,
  isAllowedBrowserUrl
} from './core/browser-guest-manager'
import { harnessAccountRef } from './core/orchestration-coordinator'
import { inspectGitStatus } from './core/git-status'
import { MobileCompanionServer } from './core/mobile-companion/mobile-companion-server'
import {
  MobileSessionBridge,
  type MobileThreadDeps
} from './core/mobile-companion/mobile-session-bridge'
import type {
  AgentProtocolEvent,
  AgentThread
} from '@noop-build/agent-runtime-contracts' with { 'resolution-mode': 'import' }
import { DesktopCloudProjectController } from './core/cloud-project-controller'
import {
  DesktopHarnessUnifierController,
  type DesktopHarnessUnifierSnapshot,
} from './core/harness-unifier'
import type { ThreadRecapSnapshot } from './shared/thread-recap-model'

type DesktopAgentRuntimeDriverConfig = AppServerRuntimeConfig['driver']
/** An Agent Protocol response as main's callers read it (results are checked where they are used). */
type AgentProtocolPayload = { jsonrpc: '2.0'; id: unknown; result?: any; error?: any } | null

let mainWindow: BrowserWindow | null = null
let fileAccessPrompted = false
let stopFileAccessPromptWatch: (() => void) | null = null
// The `noop app-server` daemon (src/app-server-daemon) owns the runtime host,
// bots, memory and the sidebar; Desktop is one of its clients.
let appServerConnection: AppServerConnection | null = null
let harnessUnifierController: DesktopHarnessUnifierController | null = null
/** The daemon's thread recaps as last pushed (the phone's thread titles). */
let latestThreadRecaps: ThreadRecapSnapshot = { recaps: {}, generatingThreadIds: [] }
let mobileCompanionServer: MobileCompanionServer | null = null
let mobileSessionBridge: MobileSessionBridge | null = null
let cloudProjectController: DesktopCloudProjectController | null = null
let nativeAuth: DesktopNativeAuthController | null = null
let desktopLoginEnabled = false
let productBffUrl: string | null = null
let selectedAgentRuntime:
  | { driverId: 'codex'; runtime: DesktopCodexRuntime }
  | { driverId: 'opencode'; runtime: DesktopOpenCodeRuntime }
  | { driverId: 'claude'; runtime: DesktopClaudeRuntime }
  | null = null
let driverPreferenceController: DesktopDriverPreferenceController | null = null
let appearanceController: DesktopAppearanceController | null = null
let harnessOverrides: HarnessOverridesStore | null = null
let discoveredDeepAgents: DeepAgentDiscoveryResult | null = null
let configureDesktopDriver:
  | ((driverId: DesktopDriverId) => Promise<void>)
  | null = null
let codexCredentialManager: DesktopCodexCredentialManager | null = null
let codexLoginController: DesktopCodexLoginController | null = null
let codexAccountManager: DesktopCodexAccountManager | null = null
let claudeAccountManager: DesktopClaudeAccountManager | null = null
// ---- model catalog: one in-memory model list per harness (and account) ----
const MODELS_CHANGED_CHANNEL = 'desktop:models-changed'
/** The CLI lanes (binary, env, cwd, cache key) from the last refreshAgentCliModels. */
let cliModelLaneInputs = new Map<string, AgentCliModelsInput>()
let cliModelProjectPath: string | null = null
let cliModelEnv: NodeJS.ProcessEnv = process.env
let cliModelListersRegistered = false
const modelCatalog = new ModelCatalogService({
  watcher: new ModelCatalogFileWatcher(),
  context: () => (cliModelProjectPath ? { projectPath: cliModelProjectPath } : {})
})
modelCatalog.onChanged((event) => {
  if (discoveredDeepAgents && appearanceController) publishLocalAgents()
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) window.webContents.send(MODELS_CHANGED_CHANNEL, event)
  }
})
modelCatalog.register(
  createCodexModelLister({
    accounts: () => codexAccountManager?.status().accounts.map((a) => a.accountRef) ?? [],
    models: (accountRef) => codexAccountManager?.models(accountRef) ?? [],
    unavailableReason: (accountRef) => {
      const account = codexAccountManager
        ?.status()
        .accounts.find((a) => a.accountRef === accountRef)
      if (!account || account.status === 'connected') return null
      return account.status === 'reauth_required'
        ? 'This Codex account needs to sign in again.'
        : account.status === 'checking'
          ? 'Checking this Codex account.'
          : 'This Codex account is unavailable.'
    }
  }),
  { accounts: () => codexAccountManager?.status().accounts.map((a) => a.accountRef) ?? [] }
)
modelCatalog.register(
  createClaudeModelLister({
    accounts: () => claudeAccountManager?.status().accounts.map((a) => a.accountRef) ?? [],
    models: (accountRef) => claudeAccountManager?.models(accountRef) ?? [],
    modelsError: (accountRef) => claudeAccountManager?.modelsError(accountRef) ?? null,
    refresh: (accountRef) => claudeAccountManager?.refreshModels([accountRef]),
    settingsPaths: async (accountRef) => {
      const account = (await claudeAccountManager?.runtimeAccounts().catch(() => []))?.find(
        (a) => a.accountRef === accountRef
      )
      return account ? [path.join(account.claudeConfigDir, 'settings.json')] : []
    }
  }),
  { accounts: () => claudeAccountManager?.status().accounts.map((a) => a.accountRef) ?? [] }
)
modelCatalog.registerFallback(universalCliFallbackLister, {
  harnesses: () =>
    (discoveredDeepAgents?.agents ?? []).filter((a) => a.executablePath).map((a) => a.id)
})

/**
 * Takes the lanes refreshAgentCliModels computed: the CLI listers read them,
 * and only harnesses whose cache key changed are re-read (in the background).
 */
function applyCliModelLanes(
  inputs: AgentCliModelsInput[],
  projectPath: string,
  env: NodeJS.ProcessEnv
) {
  const previous = cliModelLaneInputs
  cliModelLaneInputs = new Map(inputs.map((input) => [input.id, input]))
  cliModelProjectPath = projectPath
  cliModelEnv = env
  if (!cliModelListersRegistered) {
    cliModelListersRegistered = true
    for (const lister of createCliModelListers({
      resolveLane: async (harness, ctx) => {
        const lane = cliModelLaneInputs.get(
          harness === 'copilot' ? `copilot:${ctx.accountRef ?? ''}` : harness
        )
        return lane?.binaryPath
          ? { binaryPath: lane.binaryPath, env: lane.env, ...(lane.cwd ? { cwd: lane.cwd } : {}) }
          : null
      },
      env: () => cliModelEnv
    })) {
      modelCatalog.register(
        lister,
        lister.harness === 'copilot'
          ? {
              accounts: () =>
                [...cliModelLaneInputs.keys()]
                  .filter((id) => id.startsWith('copilot:'))
                  .map((id) => id.slice('copilot:'.length))
            }
          : {}
      )
    }
  }
  const changed = new Set<string>()
  for (const input of inputs) {
    const old = previous.get(input.id)
    if (!old || old.cacheKey !== input.cacheKey || !old.binaryPath !== !input.binaryPath) {
      changed.add(input.agentId)
    }
  }
  for (const [id, old] of previous) if (!cliModelLaneInputs.has(id)) changed.add(old.agentId)
  for (const harness of changed) void modelCatalog.invalidate({ harness })
}

/** A CLI lane's list as a DesktopAgentCliModelsEntry, read from the catalog. */
function cliModelsEntry(laneId: string): DesktopAgentCliModelsEntry | undefined {
  // Not installed: no list (the lane is dropped, as before).
  if (!cliModelLaneInputs.get(laneId)?.binaryPath) return undefined
  const split = laneId.indexOf(':')
  const entry =
    split < 0
      ? modelCatalog.get(laneId)
      : modelCatalog.get(laneId.slice(0, split), laneId.slice(split + 1))
  if (!entry || entry.status === 'loading' || entry.status === 'unsupported') return undefined
  return {
    models: entry.models.map(harnessModelToDesktopAgentCliModel),
    error: entry.status === 'error' ? (entry.error ?? 'Could not read models.') : null
  }
}

function sanitizeModelsListParams(input: unknown): ModelsListParams {
  const params: ModelsListParams = {}
  if (!isRecord(input)) return params
  for (const key of ['harness', 'accountRef', 'projectPath'] as const) {
    const value = input[key]
    if (typeof value === 'string' && value.trim()) params[key] = value.trim()
  }
  return params
}
// ---- end model catalog ----
let copilotAccountManager: DesktopCopilotAccountManager | null = null
let agentApiKeys: AgentApiKeyStore | null = null
let vault: VaultStore
const passkeyBrowser = new VaultPasskeyBrowser()
let hostMcp: HostMcpService | null = null
/** The last readiness check per agent; in memory only, shown on the agent rows. */
const agentReadiness = new Map<DesktopLocalAgentId, DesktopAgentReadiness>()
/** Login commands in progress; a second sign-in for the same agent joins the running one. */
type AgentSignIn = { promise: Promise<DesktopLocalAgentSnapshot>; child: ChildProcess | null; cancelled: boolean }
const agentSignIns = new Map<DesktopLocalAgentId, AgentSignIn>()
/** Why the last sign-in left the agent not ready (the CLI's last output line, or null); cleared by the next check. */
const agentSignInFailures = new Map<DesktopLocalAgentId, string | null>()
let noopHome: NoopHome | null = null
let openCodeAccessController: DesktopOpenCodeAccessController | null = null
let queuedDeepLink: string | null = null
let desktopUpdater: DesktopUpdaterController | null = null
type DesktopAgentRuntimeStatus =
  | { state: 'stopped' | 'starting' | 'running' }
  | { state: 'failed'; message: string }
/** The daemon's runtime host as Desktop last configured it. */
let agentRuntimeStatus: DesktopAgentRuntimeStatus = { state: 'stopped' }
/** The projects of that configuration; a project added since gets its threads' `cwd` from Desktop. */
let agentRuntimeProjects: Array<{ projectId: string; root: string }> | null = null
let agentRuntimeStart: Promise<unknown> | null = null
let agentProtocolAvailabilityProbe: Promise<DesktopAgentProtocolAvailability> | null =
  null
let agentRuntimeConfig: {
  driver: DesktopAgentRuntimeDriverConfig
  resolveEnvironment(): Promise<NodeJS.ProcessEnv>
} | null = null
const desktopWorkspacePreviews = createDesktopLocalPreviewManager()
let desktopWorkspaceController: ReturnType<
  typeof createDesktopWorkspaceController
> | null = null
// The renderer may re-run its handshake (reconnects, onboarding completion);
// the server accepts one initialize per connection, so Main replays the first
// handshake result of each daemon connection instead.
let agentProtocolInitialization: {
  client: AppServerClient
  response: Promise<AgentProtocolPayload>
} | null = null
const agentProtocolSubscriptions = new Map<
  string,
  { controller: AbortController; target: WebContents }
>()
// Renderer subscriptions dropped by a runtime rotation, told to resubscribe
// only once the replacement runtime start has settled.
const restartedAgentProtocolSubscriptions = new Map<string, WebContents>()
const cloudAgentProtocolSubscriptions = new Map<
  string,
  { controller: AbortController; target: WebContents }
>()
// Renderers whose reload/destroy already aborts their subscriptions.
const subscriptionOwnerCleanupRegistered = new WeakSet<WebContents>()
const desktopWindowPresentation = resolveDesktopWindowPresentation()
const desktopBrowserGuests = new DesktopBrowserGuestManager()

app.on(
  'certificate-error',
  (event, contents, url, _error, _certificate, callback) => {
    if (desktopBrowserGuests.shouldAllowCertificate(contents, url)) {
      event.preventDefault()
      callback(true)
      return
    }
    callback(false)
  }
)

if (desktopWindowPresentation.macActivationPolicy) {
  app.setActivationPolicy(desktopWindowPresentation.macActivationPolicy)
}

function publishWorkspaceStatus(status: unknown) {
  pushHostContext()
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('desktop:workspace-status-changed', status)
  }
}

function publishAgentInventory() {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(
      'desktop:agent-inventory-changed',
      publicDesktopAgentInventory()
    )
  }
}

function publishDriverPreference() {
  if (driverPreferenceController && mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(
      'desktop:driver-preference-changed',
      driverPreferenceController.status()
    )
  }
}

function publishAppearance(status?: DesktopAppearanceStatus) {
  if (!appearanceController || !mainWindow || mainWindow.isDestroyed()) return
  mainWindow.webContents.send(
    'desktop:appearance-changed',
    status ?? appearanceController.status()
  )
}

// The native UI reaches main through the renderer's own IPC handlers (recorded as they are
// registered) and hears the main window's renderer events; the bridge allows only its channels.
const nativeUiIpcHandlers = captureIpcHandlers(ipcMain)
const nativeUiBridge = new NativeUiBridge({
  socketPath: () => nativeUiBridgeSocketPath(requireNoopHome().run.appServerSocket),
  invoke: (channel, args) => {
    const handler = nativeUiIpcHandlers.get(channel)
    if (!handler) throw new Error(`${channel} is not registered.`)
    if (!mainWindow || mainWindow.isDestroyed()) throw new Error('Desktop window is not ready.')
    // As if the hidden main window's renderer asked.
    return handler({ sender: mainWindow.webContents, senderFrame: mainWindow.webContents.mainFrame }, ...args)
  },
})
app.on('web-contents-created', (_event, contents) => {
  if (contents.getType() === 'window') forwardSends(contents, (channel, payload) => nativeUiBridge.notify(channel, payload))
})

// Experimental native UI: while it runs, Desktop keeps its window hidden but
// keeps running (it owns the daemon, vault and accounts).
const nativeUi = new NativeUiLauncher({
  bin: () => resolveNativeUiBin(),
  exists: existsSync,
  spawn: (bin, args) => spawn(bin, args, { stdio: 'inherit' }),
  ...(process.platform === 'win32' ? {} : { bridge: nativeUiBridge }),
  onExit: (exit) => {
    const controller = appearanceController
    void controller
      ?.runExclusive(async () => {
        await controller.reloadTheme()
        // Every exit shows the classic window, so the switch goes off with it.
        publishAppearance(await controller.setNativeUi(false))
      })
      .catch((error) => console.error('[native-ui] could not sync appearance', error))
    if (exit === 'crashed') console.error('[native-ui] Native UI exited unexpectedly')
    showMainWindow()
  },
})
// The startup launch waits for the daemon; until then the window stays hidden.
let nativeUiStartPending = false

function nativeUiOwnsScreen() {
  return nativeUi.running() || nativeUiStartPending
}

function showMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    createMainWindow()
    return
  }
  if (mainWindow.isMinimized()) mainWindow.restore()
  mainWindow.show()
  mainWindow.focus()
}

/** The chat the classic UI has selected (its `localStorage`), for the native client to open first. */
async function classicSelectedThread(): Promise<string | undefined> {
  const contents = mainWindow && !mainWindow.isDestroyed() ? mainWindow.webContents : null
  // A page still loading would hold the start until it loads.
  if (!contents || contents.isLoading()) return undefined
  try {
    const id: unknown = await contents.executeJavaScript(
      "localStorage.getItem('noop.desktop.selected-thread.v1')"
    )
    return typeof id === 'string' && id ? id : undefined
  } catch {
    return undefined
  }
}

/** At launch with the switch on: open the native client once the daemon answers. */
async function startNativeUiAtLaunch() {
  try {
    if (!appServerConnection) throw new Error('App Server connection is not ready.')
    await appServerConnection.client()
    const started = nativeUi.start(requireNoopHome().run.appServerSocket, await classicSelectedThread())
    if (!started.ok) {
      console.error(`[native-ui] ${started.error}`)
      const controller = appearanceController
      if (controller) {
        await controller.runExclusive(async () => publishAppearance(await controller.setNativeUi(false)))
      }
    }
  } catch (error) {
    console.error('[native-ui] could not start', error)
  } finally {
    nativeUiStartPending = false
    if (!nativeUi.running()) showMainWindow()
  }
}

function publishLocalAgents(snapshot = publicLocalAgentSnapshot()) {
  pushHostContext()
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('desktop:local-agents-changed', snapshot)
  }
}

function publishHarnessUnifier(snapshot?: DesktopHarnessUnifierSnapshot) {
  if (!harnessUnifierController || !mainWindow || mainWindow.isDestroyed()) {
    return
  }
  mainWindow.webContents.send(
    'desktop:harness-unifier-changed',
    snapshot ?? harnessUnifierController.status()
  )
}

async function triggerHarnessUnification(
  reason: string
): Promise<DesktopHarnessUnifierSnapshot | null> {
  if (!harnessUnifierController) return null
  return harnessUnifierController.sync({ reason, ...(await harnessUnifierInputs()) })
}

/** The agents, account-lane homes and workspace roots whose config files hold the agents' MCP servers and skills. */
async function harnessUnifierInputs() {
  const managed = new Set<DesktopLocalAgentId>(
    appearanceController?.status().managedAgentIds ?? []
  )
  const discoveredIds = (discoveredDeepAgents?.agents ?? []).map((a) => a.id)
  const activeAgentIds = new Set<DesktopLocalAgentId>([
    'codex',
    'opencode',
    ...discoveredIds.filter((id) => managed.size === 0 || managed.has(id)),
  ])
  for (const id of managed) {
    if (discoveredIds.includes(id) || id === 'codex' || id === 'opencode') {
      activeAgentIds.add(id)
    }
  }
  // Always include Claude if any Claude account is configured
  if ((claudeAccountManager?.status().accounts.length ?? 0) > 0) {
    activeAgentIds.add('claude')
  }

  const codexHomes = (codexAccountManager?.runtimeAccounts() ?? []).map(
    (acc) => acc.codexHome
  )
  const claudeAccounts =
    (await claudeAccountManager?.runtimeAccounts().catch(() => [])) ?? []
  const claudeDirs = claudeAccounts.map((acc) => acc.claudeConfigDir)
  const wsStatus = await desktopWorkspaceController
    ?.getStatus()
    .catch(() => null)
  const workspaceRoots = (wsStatus?.projects ?? []).map((p) => p.root)

  return {
    agentIds: [...activeAgentIds],
    extraCodexHomes: codexHomes,
    extraClaudeConfigDirs: claudeDirs,
    workspaceRoots,
  }
}

function applyNativeTheme(theme: DesktopThemeId) {
  nativeTheme.themeSource = isDarkDesktopTheme(theme) ? 'dark' : 'light'
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.setBackgroundColor(windowBackgroundForTheme(theme))
  }
}

function windowBackgroundForTheme(theme: DesktopThemeId) {
  if (theme === 'dark') return '#202020'
  if (theme === 'dim') return '#2a2b2e'
  return theme === 'warm' ? '#f3f1ec' : '#f7f7f7'
}

function publicAppearanceStatus(): DesktopAppearanceStatus {
  if (!appearanceController) {
    throw new Error('Desktop appearance is not ready.')
  }
  return appearanceController.status()
}

function publicLocalAgentSnapshot(scanning = false) {
  if (!discoveredDeepAgents || !appearanceController) {
    throw new Error('Local agent discovery is not ready.')
  }
  return buildDesktopLocalAgentSnapshot({
    discovery: discoveredDeepAgents,
    managedAgentIds: appearanceController.status().managedAgentIds,
    scanning,
    cliModels: publishedCliModels(),
    readiness: agentReadiness,
    signingIn: new Set(agentSignIns.keys()),
    signInFailures: agentSignInFailures
  })
}

function driverFromManagedAgents(
  agentIds: readonly DesktopLocalAgentId[]
): DesktopDriverId {
  const supported = agentIds.filter(
    (id): id is DesktopDriverId => id === 'codex' || id === 'opencode'
  )
  if (supported.includes('opencode') && !supported.includes('codex')) {
    return 'opencode'
  }
  return 'codex'
}

function publishOpenCodeAccessStatus(status?: DesktopOpenCodeAccessStatus) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(
      'desktop:opencode-access-status-changed',
      status ?? publicOpenCodeAccessStatus()
    )
  }
}

/** The daemon's runtime config: Desktop's drivers and decrypted account lanes, sent over the 0600 socket only. */
async function runtimeConfigForProjects(
  projects: ReadonlyArray<{ projectId: string; root: string }>
): Promise<AppServerRuntimeConfig> {
  if (!agentRuntimeConfig) {
    throw new Error('The local agent runtime is not configured.')
  }
  const driver = agentRuntimeConfig.driver
  return {
    driver,
    additionalDrivers: cachedMultiAgentDrivers.additionalDrivers.filter(
      (extra) => extra.driverId !== driver.driverId
    ),
    universalDrivers: cachedMultiAgentDrivers.universalDrivers,
    projects: projects.map((project) => ({
      projectId: project.projectId,
      workspaceRoot: project.root,
    })),
    environment: stringEnvironment(await agentRuntimeConfig.resolveEnvironment()),
    aiMemoryEnabled: appearanceController?.status().memoryEnabled === true,
    agentHooks: await readAgentHooks(requireNoopHome().config.agentHooks),
    hostMcpCredentials: (await hostMcp?.runtimeCredentials()) ?? {},
    host: hostContext(),
  }
}

/** What the daemon's orchestration needs from Desktop: installed harnesses, default accounts, model lists, open projects. */
function hostContext(): HostContext {
  const claudeModels: HostContext['claudeModels'] = {}
  for (const account of claudeAccountManager?.status().accounts ?? []) {
    claudeModels[`claude:${account.accountRef}`] = claudeAccountManager!.models(account.accountRef)
  }
  const cliModels: HostContext['cliModels'] = {}
  const defaultModelRefs: HostContext['defaultModelRefs'] = {}
  for (const agentId of DESKTOP_LOCAL_AGENT_IDS) {
    const models = laneCliModels(agentId)
    if (models.length > 0) cliModels[agentId] = [...models]
    const modelRef = harnessOverrideModelRef(agentId)
    if (modelRef) defaultModelRefs[agentId] = modelRef
  }
  return {
    availableAgentIds:
      discoveredDeepAgents && appearanceController
        ? publicLocalAgentSnapshot()
            .agents.filter((agent) => agent.availability === 'detected')
            .map((agent) => agent.id)
        : [],
    codexDefaultAccountRef: codexAccountManager?.status().defaultAccountRef ?? null,
    claudeDefaultAccountRef: claudeAccountManager?.status().defaultAccountRef ?? null,
    claudeModels,
    cliModels,
    defaultModelRefs,
    projects: desktopWorkspaceController?.catalog().map((project) => ({ projectId: project.projectId, root: project.root })) ?? [],
    productBffUrl,
  }
}

let hostContextPushQueued = false

/**
 * Sends the daemon the current host context (agents, accounts, models or
 * projects changed) without a runtime restart; a burst of changes sends one.
 */
function pushHostContext() {
  if (hostContextPushQueued || !appServerConnection || !agentRuntimeConfig) return
  hostContextPushQueued = true
  queueMicrotask(() => {
    hostContextPushQueued = false
    void requireAppServerClient()
      .then((client) => client.request('host/update-context', { context: hostContext() }))
      .catch((error) => console.error('[app-server] host context update failed', error))
  })
}

/**
 * (Re)configures the daemon's runtime host with `projects`; the daemon restarts it in place.
 * `reuse` (launch, or a reconnect): a daemon already running this config, or running turns, keeps its runtime.
 */
async function startAgentRuntime(
  projects: ReadonlyArray<{ projectId: string; root: string }>,
  reuse = false
): Promise<DesktopAgentRuntimeStatus> {
  agentRuntimeProjects = projects.map((project) => ({ ...project }))
  agentRuntimeStatus = { state: 'starting' }
  try {
    const config = await runtimeConfigForProjects(projects)
    const state = await (await requireAppServerClient()).request('runtime/configure', { config, reuse })
    agentRuntimeStatus =
      state.state === 'running'
        ? { state: 'running' }
        : {
            state: 'failed',
            message: state.state === 'failed' ? state.message : 'The local agent runtime did not start.',
          }
  } catch (error) {
    agentRuntimeStatus = {
      state: 'failed',
      message: error instanceof Error ? error.message : String(error),
    }
  }
  return agentRuntimeStatus
}

/** The same projects again, with the current drivers and accounts. */
async function restartAgentRuntime() {
  return await startAgentRuntime(agentRuntimeProjects ?? (await currentDesktopProjects()))
}

async function stopAgentRuntime() {
  if (agentRuntimeStatus.state === 'stopped') return
  agentRuntimeStatus = { state: 'stopped' }
  await (await requireAppServerClient()).request('runtime/stop', {}).catch(() => undefined)
}

function requireAppServerClient() {
  if (!appServerConnection) throw new Error('The Noop App Server is not connected yet.')
  return appServerConnection.client()
}

/**
 * Opt-in strict noop-orch guard for Cursor: the Cursor driver loads the Noop
 * preToolUse hook plugin and the bridge requires its nonce. Default: no hook.
 */
const CURSOR_STRICT_GUARD = process.env.NOOP_CURSOR_STRICT_GUARD === '1'

let cachedMultiAgentDrivers: {
  additionalDrivers: DesktopAgentRuntimeDriverConfig[]
  universalDrivers: Array<{
    driverId: string
    binary: string
    binarySha256?: string
    configRef?: string
    accountRef?: string
    environment?: Record<string, string>
    cursorStrictGuard?: boolean
  }>
} = { additionalDrivers: [], universalDrivers: [] }

let cohostedOpenCodeConnected = false

async function refreshMultiAgentDrivers() {
  const additionalDrivers: DesktopAgentRuntimeDriverConfig[] = []
  const universalDrivers: Array<{
    driverId: string
    binary: string
    binarySha256?: string
    configRef?: string
    accountRef?: string
    environment?: Record<string, string>
    cursorStrictGuard?: boolean
  }> = []
  const selectedNoopHome = noopHome
  const discovered = discoveredDeepAgents?.agents ?? []
  if (!selectedNoopHome) return

  const openCodeHome = selectedNoopHome.runtime.localDesktop.openCodeHome
  const copilotCred = await readDesktopOpenCodeCopilotCredential(openCodeHome).catch(
    () => ({ state: 'missing' as const })
  )
  cohostedOpenCodeConnected = copilotCred.state === 'connected'
  const capLuna = process.env.NOOP_TEST_MODEL_CAP?.trim().toLowerCase() === 'luna'

  // Co-host Codex if not already the primary selected driver
  if (selectedAgentRuntime?.driverId !== 'codex' && codexAccountManager) {
    try {
      const codexRt = await selectDesktopCodexRuntime({
        agents: discovered,
        env: process.env,
        homePath: os.homedir(),
        noopUserDataPath: app.getPath('userData'),
      })
      additionalDrivers.push({
        driverId: 'codex',
        binary: codexRt.binary,
        binarySha256: codexRt.sha256,
        home: selectedNoopHome.runtime.localDesktop.fallbackCodexHome,
        accounts: await runtimeAccountLanes(),
      })
    } catch {
      // Optional secondary driver
    }
  }

  // Co-host Claude Code whenever `claude` CLI is detected
  if (selectedAgentRuntime?.driverId !== 'claude' && claudeAccountManager) {
    try {
      const claudeRt = await selectDesktopClaudeRuntime({
        agents: discovered,
        env: process.env,
      })
      if (claudeRt) {
        const claudeAccounts = await claudeAccountManager.runtimeAccounts()
        additionalDrivers.push({
          driverId: 'claude',
          binary: claudeRt.binary,
          binarySha256: claudeRt.sha256,
          home: selectedNoopHome.runtime.localDesktop.fallbackClaudeHome,
          accounts: claudeAccounts.map((acc) =>
            acc.credential.type === 'localCli'
              ? {
                  accountRef: acc.accountRef,
                  home: acc.claudeConfigDir,
                  localCli: true as const,
                }
              : acc.credential.type === 'oauth'
                ? {
                    accountRef: acc.accountRef,
                    home: acc.claudeConfigDir,
                    oauthToken: acc.credential.oauthToken,
                  }
                : {
                    accountRef: acc.accountRef,
                    home: acc.claudeConfigDir,
                    apiKey: acc.credential.apiKey,
                  }
          ),
          ...claudeLaunchOverlay(),
        })
      }
    } catch {
      // Optional secondary driver
    }
  }

  // OpenCode lane the model list is read for: the selected runtime, else the co-hosted one.
  let openCodeModelsLane: { binary: string; home: string } | null =
    selectedAgentRuntime?.driverId === 'opencode'
      ? {
          binary: selectedAgentRuntime.runtime.binary,
          home: selectedAgentRuntime.runtime.home
        }
      : null

  // Co-host OpenCode
  if (selectedAgentRuntime?.driverId !== 'opencode') {
    try {
      const openCodeRt = await selectDesktopOpenCodeRuntime({
        agents: discovered,
        env: process.env,
        homePath: os.homedir(),
        noopUserDataPath: app.getPath('userData'),
      })
      openCodeModelsLane = { binary: openCodeRt.binary, home: openCodeHome }
      additionalDrivers.push({
        driverId: 'opencode',
        binary: openCodeRt.binary,
        binarySha256: openCodeRt.sha256,
        home: openCodeHome,
        // Noop's default-model overlay, else the OpenCode config's model (the list's default row).
        model: openCodeOverlayModel() ?? cliModelDefault('opencode', capLuna),
        ...(copilotCred.state === 'connected' ? { copilotToken: copilotCred.token } : {}),
      })
    } catch {
      // Optional secondary driver
    }
  }

  // Co-host Pi RPC whenever `pi` CLI is detected
  const piAgent = discovered.find((a) => a.id === 'pi')
  if (piAgent) {
    try {
      const piBytes = await readFile(piAgent.executablePath)
      const piSha = createHash('sha256').update(piBytes).digest('hex')
      additionalDrivers.push({
        driverId: 'pi',
        binary: piAgent.executablePath,
        binarySha256: piSha,
        home: path.join(selectedNoopHome.runtime.localDesktop.state, 'pi-home'),
        model: cliModelDefault('pi', capLuna),
        ...(copilotCred.state === 'connected'
          ? { copilotToken: copilotCred.token }
          : {}),
      })
    } catch {
      // Optional secondary driver
    }
  }

  // Co-host Hermes ACP whenever `hermes` / `hermes-acp` CLI is detected
  const hermesAgent = discovered.find((a) => a.id === 'hermes')
  const hermesModel = cliModelDefault('hermes', capLuna)
  if (hermesAgent) {
    try {
      const hermesBytes = await readFile(hermesAgent.executablePath)
      const hermesSha = createHash('sha256').update(hermesBytes).digest('hex')
      additionalDrivers.push({
        driverId: 'hermes',
        binary: hermesAgent.executablePath,
        binarySha256: hermesSha,
        home: path.join(selectedNoopHome.runtime.localDesktop.state, 'hermes-home'),
        ...(hermesModel ? { model: hermesModel } : {}),
        ...(copilotCred.state === 'connected' ? { copilotToken: copilotCred.token } : {}),
      })
    } catch {
      // Optional secondary driver
    }
  }

  // Co-host all other detected Orca CLI agents via UniversalCliAgentDriver
  for (const detectedAgent of discovered) {
    if (
      detectedAgent.id === 'codex' ||
      detectedAgent.id === 'claude' ||
      detectedAgent.id === 'opencode' ||
      detectedAgent.id === 'pi' ||
      detectedAgent.id === 'hermes'
    ) {
      continue
    }
    universalDrivers.push({
      driverId: detectedAgent.id,
      binary: detectedAgent.executablePath,
      ...(detectedAgent.id === 'cursor' && CURSOR_STRICT_GUARD ? { cursorStrictGuard: true } : {}),
    })
  }
  universalDrivers.push(
    ...(await copilotAccountLanes(copilotAccountManager, discovered))
  )

  cachedMultiAgentDrivers = { additionalDrivers, universalDrivers }
  publishOpenCodeAccessStatus()

  cliModelLanes = {
    openCode: openCodeModelsLane
      ? {
          ...openCodeModelsLane,
          ...(copilotCred.state === 'connected' ? { copilotToken: copilotCred.token } : {}),
        }
      : null,
    copilotToken: copilotCred.state === 'connected' ? copilotCred.token : null,
    hermes: hermesAgent
      ? {
          binary: hermesAgent.executablePath,
          home: path.join(selectedNoopHome.runtime.localDesktop.state, 'hermes-home'),
          ...(hermesModel ? { model: hermesModel } : {}),
        }
      : null,
  }
  // Not awaited: refreshAgentCliModels reads the workspace status, which is
  // serialized behind workspace operations. refreshMultiAgentDrivers runs inside
  // one of them (ensureProject -> replaceRuntimeCatalog), so awaiting here
  // deadlocked adding a project. The model list catches up once it settles.
  void refreshAgentCliModels().catch((error) =>
    console.error('[agent-cli-models] refresh failed', error)
  )
}

/** What the model listers need from the last driver refresh. */
let cliModelLanes: {
  openCode: { binary: string; home: string; copilotToken?: string } | null
  copilotToken: string | null
  hermes: { binary: string; home: string; model?: string } | null
} | null = null

/** Provider key variables whose presence (never value) changes what a CLI lists. */
const PROVIDER_KEY_ENV_NAMES = [
  'ANTHROPIC_API_KEY',
  'OPENAI_API_KEY',
  'OPENROUTER_API_KEY',
  'GEMINI_API_KEY',
  'GOOGLE_API_KEY',
  'GOOGLE_GENERATIVE_AI_API_KEY',
  'XAI_API_KEY',
  'GROQ_API_KEY',
  'DEEPSEEK_API_KEY',
  'MISTRAL_API_KEY',
  'AWS_PROFILE',
  'AWS_ACCESS_KEY_ID',
  'AZURE_OPENAI_API_KEY',
  'GITHUB_TOKEN',
  'GH_TOKEN',
  'COPILOT_GITHUB_TOKEN',
  'CURSOR_API_KEY',
]

/**
 * Model pickers come from each CLI for its current login, read with the
 * binary, env and cwd the driver runs with. Each lane is re-read only when its
 * cache key (account, auth/config file stats, provider key names, binary) changes.
 */
async function refreshAgentCliModels() {
  const lanes = cliModelLanes
  if (!lanes) return
  const runtimeEnv = (await agentRuntimeConfig?.resolveEnvironment()) ?? process.env
  const workspaceRoot =
    (await desktopWorkspaceController?.getStatus().catch(() => null))?.root ?? os.homedir()
  const discovered = discoveredDeepAgents?.agents ?? []
  const detectedPath = (id: DesktopLocalAgentId) =>
    discovered.find((a) => a.id === id)?.executablePath ?? null
  const home = os.homedir()
  const secretDigest = (value: string | null | undefined) =>
    value ? createHash('sha256').update(value).digest('hex') : null
  const inputs: AgentCliModelsInput[] = []

  // OpenCode: the isolated data home the driver uses (the user's logins plus
  // Noop's Copilot login), and the user's own config as OpenCode reads it.
  const openCode = lanes.openCode
  if (openCode) {
    const dataHome = path.join(openCode.home, 'data')
    await writeIsolatedOpenCodeAuth({
      dataHome,
      environment: runtimeEnv,
      ...(openCode.copilotToken ? { copilotToken: openCode.copilotToken } : {}),
    })
    const env = openCodeEnvironment(runtimeEnv, { dataHome })
    const userPaths = userOpenCodePaths(runtimeEnv)
    inputs.push({
      id: 'opencode',
      agentId: 'opencode',
      binaryPath: openCode.binary,
      env,
      cwd: workspaceRoot,
      cacheKey: await agentCliModelsCacheKey({
        parts: ['opencode', openCode.home, workspaceRoot, secretDigest(openCode.copilotToken)],
        env,
        envNames: ['OPENCODE_CONFIG', 'OPENCODE_CONFIG_DIR', ...PROVIDER_KEY_ENV_NAMES],
        files: [
          openCode.binary,
          path.join(dataHome, 'opencode', 'auth.json'),
          userPaths.auth,
          ...userPaths.configs,
          path.join(workspaceRoot, 'opencode.json'),
          path.join(workspaceRoot, 'opencode.jsonc'),
          path.join(workspaceRoot, '.opencode', 'opencode.json'),
          path.join(workspaceRoot, '.opencode', 'opencode.jsonc'),
          runtimeEnv.OPENCODE_CONFIG?.trim(),
        ],
      }),
    })
  } else {
    inputs.push({ id: 'opencode', agentId: 'opencode', binaryPath: null, env: runtimeEnv, cacheKey: '' })
  }

  // Copilot: one list per account lane (the local CLI login and each stored account).
  const copilotBinary = detectedPath('copilot')
  const copilotEnvBase = Object.fromEntries(
    Object.entries(runtimeEnv).filter(
      ([name]) => !(COPILOT_SCRUBBED_ENVIRONMENT as readonly string[]).includes(name)
    )
  )
  const userCopilotHome = runtimeEnv.COPILOT_HOME?.trim() || path.join(home, '.copilot')
  const copilotAccounts = [
    { accountRef: LOCAL_COPILOT_CLI_ACCOUNT_REF, environment: {} as Record<string, string> },
    ...((await copilotAccountManager?.runtimeAccounts().catch(() => [])) ?? []),
  ]
  for (const account of copilotAccounts) {
    const env = { ...copilotEnvBase, ...account.environment }
    inputs.push({
      id: `copilot:${account.accountRef}`,
      agentId: 'copilot',
      binaryPath: copilotBinary,
      env,
      cacheKey: await agentCliModelsCacheKey({
        parts: ['copilot', account.accountRef, secretDigest(JSON.stringify(account.environment))],
        env,
        envNames: ['COPILOT_HOME', 'COPILOT_PROVIDERS_CONFIG'],
        files: [
          copilotBinary,
          path.join(home, '.config', 'gh', 'hosts.yml'),
          path.join(userCopilotHome, 'config.json'),
          path.join(userCopilotHome, 'settings.json'),
          runtimeEnv.COPILOT_PROVIDERS_CONFIG?.trim() || path.join(userCopilotHome, 'providers.json'),
        ],
      }),
    })
  }

  // Hermes: the HERMES_HOME and env its ACP driver spawns with.
  const hermes = lanes.hermes
  if (hermes) {
    const hermesConfig = {
      home: hermes.home,
      ...(lanes.copilotToken ? { copilotToken: lanes.copilotToken } : {}),
      ...(hermes.model ? { model: hermes.model } : {}),
    }
    const spawnEnv = await hermesSpawnEnvironment(hermesConfig, workspaceRoot)
    // spawnEnv carries the Copilot token only when Hermes runs on Noop's Copilot
    // login; a Hermes with its own provider keeps the user's home and settings.
    const env = { ...runtimeEnv, ...spawnEnv }
    const hermesHome = spawnEnv.HERMES_HOME!
    inputs.push({
      id: 'hermes',
      agentId: 'hermes',
      binaryPath: hermes.binary,
      env,
      cacheKey: await agentCliModelsCacheKey({
        parts: ['hermes', hermesHome, secretDigest(lanes.copilotToken), hermes.model],
        env,
        envNames: PROVIDER_KEY_ENV_NAMES,
        files: [
          hermes.binary,
          path.join(hermesHome, 'config.yaml'),
          path.join(hermesHome, 'auth.json'),
          path.join(hermesHome, '.env'),
        ],
      }),
    })
  } else {
    inputs.push({ id: 'hermes', agentId: 'hermes', binaryPath: null, env: runtimeEnv, cacheKey: '' })
  }

  // Pi, Grok, Cursor: the host env (Pi also gets the Copilot token its driver gets).
  const piEnv = {
    ...runtimeEnv,
    ...(lanes.copilotToken ? { COPILOT_GITHUB_TOKEN: lanes.copilotToken } : {}),
  }
  const piDir = runtimeEnv.PI_CODING_AGENT_DIR?.trim() || path.join(home, '.pi', 'agent')
  const simpleLanes: Array<{
    agentId: CliModelListAgentId
    env: NodeJS.ProcessEnv
    parts: Array<string | null>
    files: string[]
  }> = [
    {
      agentId: 'pi',
      env: piEnv,
      parts: [secretDigest(lanes.copilotToken)],
      files: [path.join(piDir, 'auth.json'), path.join(piDir, 'settings.json'), path.join(piDir, 'models-store.json'), path.join(piDir, 'models.json')],
    },
    {
      agentId: 'grok',
      env: runtimeEnv,
      parts: [],
      files: [path.join(home, '.grok', 'auth.json'), path.join(home, '.grok', 'config.toml')],
    },
    {
      agentId: 'cursor',
      env: runtimeEnv,
      parts: [],
      files: [path.join(home, '.cursor', 'cli-config.json')],
    },
  ]
  for (const lane of simpleLanes) {
    const binaryPath = detectedPath(lane.agentId)
    inputs.push({
      id: lane.agentId,
      agentId: lane.agentId,
      binaryPath,
      env: lane.env,
      cacheKey: await agentCliModelsCacheKey({
        parts: [lane.agentId, ...lane.parts],
        env: lane.env,
        envNames: ['PI_CODING_AGENT_DIR', ...PROVIDER_KEY_ENV_NAMES],
        files: [binaryPath, ...lane.files],
      }),
    })
  }
  applyCliModelLanes(inputs, workspaceRoot, runtimeEnv)
}

/**
 * Model lists as the renderer sees them, one per agent. Copilot shows the
 * default account's list (the account the composer sends to).
 */
function publishedCliModels(): Partial<Record<DesktopLocalAgentId, DesktopAgentCliModelsEntry>> {
  const lists: Partial<Record<DesktopLocalAgentId, DesktopAgentCliModelsEntry>> = {}
  for (const agentId of ['opencode', 'grok', 'cursor', 'pi', 'hermes'] as const) {
    const entry = cliModelsEntry(agentId)
    if (entry) lists[agentId] = entry
  }
  const copilot = cliModelsEntry(`copilot:${copilotDefaultAccountRef()}`)
  if (copilot) lists.copilot = copilot
  return lists
}

function copilotDefaultAccountRef() {
  return copilotAccountManager?.status().defaultAccountRef ?? LOCAL_COPILOT_CLI_ACCOUNT_REF
}

/** The model list a lane uses: Copilot's local-CLI lane, else the agent's single lane. */
function laneCliModels(agentId: string) {
  return (
    cliModelsEntry(agentId === 'copilot' ? `copilot:${LOCAL_COPILOT_CLI_ACCOUNT_REF}` : agentId)
      ?.models ?? []
  )
}

/**
 * The default row of an agent CLI's model list as last read (luna-capped when
 * asked). An empty id (OpenCode's own default) means no model is passed.
 */
function cliModelDefault(agentId: CliModelListAgentId, capLuna: boolean) {
  return (
    getAgentCliModelChoices(laneCliModels(agentId), capLuna ? 'luna' : null).find(
      (choice) => choice.isDefault
    )?.id || undefined
  )
}

function requireHarnessOverrides() {
  if (!harnessOverrides) throw new Error('Harness overrides are not ready.')
  return harnessOverrides
}

/** The OpenCode driver's model from Noop's overlay (not under the luna test cap), or null. */
function openCodeOverlayModel() {
  const capLuna = process.env.NOOP_TEST_MODEL_CAP?.trim().toLowerCase() === 'luna'
  return capLuna ? null : harnessOverrideModelRef('opencode')
}

/** Noop's launch overlay for Claude: the default effort when one is set (ai-memory adds its layer in the daemon). */
function claudeLaunchOverlay() {
  const effort = harnessOverrides?.status().claude?.effort as ClaudeEffort | undefined
  return effort ? { overlay: { effort } } : {}
}

/** Noop's default-model overlay for an agent as a modelRef, or null (the agent's own config applies). */
function harnessOverrideModelRef(agentId: string) {
  return harnessOverrides ? overlayModelRef(harnessOverrides.status(), agentId) : null
}

async function configureSelectedCodexRuntime(runtime: DesktopCodexRuntime) {
  await openCodeAccessController?.dispose()
  openCodeAccessController = null
  publishOpenCodeAccessStatus()
  selectedAgentRuntime = { driverId: 'codex', runtime }
  const previousLoginController = codexLoginController
  const previousAccountManager = codexAccountManager
  // Accounts are always managed by Noop: the user's own Codex login is adopted
  // as the default account and further accounts are added on top of it.
  codexLoginController = null
  await previousLoginController?.dispose()
  if (previousAccountManager) {
    await previousAccountManager.cancelLogin().catch(() => undefined)
  }
  codexAccountManager = null
  const selectedNoopHome = requireNoopHome()
  const runtimeHome = selectedNoopHome.runtime.localDesktop.fallbackCodexHome
  await mkdir(runtimeHome, { recursive: true, mode: 0o700 })
  const manager = new DesktopCodexAccountManager({
    noopHome: selectedNoopHome,
    localCodexHome:
      process.env.CODEX_HOME?.trim() || path.join(os.homedir(), '.codex'),
    binaryPath: runtime.binary,
    loginEnabled: true,
    onStatusChange: () => {
      publishCodexAuthStatus()
    }
  })
  codexAccountManager = manager
  await manager.initialize()
  await syncManagedCodexProfiles()
  agentRuntimeConfig = {
    driver: {
      driverId: 'codex',
      binary: runtime.binary,
      binarySha256: runtime.sha256,
      home: runtimeHome,
      accounts: await runtimeAccountLanes()
    },
    resolveEnvironment: resolveHostRuntimeEnvironment
  }
  publishCodexAuthStatus()
}

async function configureSelectedOpenCodeRuntime(
  runtime: DesktopOpenCodeRuntime
) {
  await codexLoginController?.dispose()
  codexLoginController = null
  await codexAccountManager?.cancelLogin().catch(() => undefined)
  codexAccountManager = null
  await openCodeAccessController?.dispose()
  selectedAgentRuntime = { driverId: 'opencode', runtime }
  await mkdir(runtime.home, { recursive: true, mode: 0o700 })
  const controller = new DesktopOpenCodeAccessController({
    binaryPath: runtime.binary,
    home: runtime.home,
    onCredentialChanged: async (token) => {
      const preference = driverPreferenceController
      if (!preference) {
        throw new Error('Desktop Driver preference is not ready.')
      }
      await preference.runExclusive(() => {
        if (controller.status().state !== 'waiting') {
          throw new Error('OpenCode login is no longer active.')
        }
        return applySelectedOpenCodeCredential(controller, token)
      })
    },
    onStatusChange: (status) => {
      if (openCodeAccessController === controller) {
        publishOpenCodeAccessStatus(status)
      }
    }
  })
  openCodeAccessController = controller
  await controller.initialize()
  configureSelectedOpenCodeRuntimeCredential(runtime, controller.credential())
  publishOpenCodeAccessStatus()
  publishCodexAuthStatus()
}

function configureSelectedOpenCodeRuntimeCredential(
  runtime: DesktopOpenCodeRuntime,
  copilotToken: string | null
) {
  agentRuntimeConfig = {
    driver: {
      driverId: 'opencode',
      binary: runtime.binary,
      binarySha256: runtime.sha256,
      home: runtime.home,
      ...(copilotToken ? { copilotToken } : {}),
      ...(openCodeOverlayModel() ? { model: openCodeOverlayModel()! } : {})
    },
    resolveEnvironment: resolveOpenCodeRuntimeEnvironment
  }
}

async function applySelectedOpenCodeCredential(
  controller: DesktopOpenCodeAccessController,
  token: string | null
) {
  if (
    openCodeAccessController !== controller ||
    selectedAgentRuntime?.driverId !== 'opencode'
  ) {
    throw new Error('OpenCode access controller is no longer selected.')
  }
  if (!desktopWorkspaceController) {
    throw new Error('Desktop workspace is not ready.')
  }
  const runtime = selectedAgentRuntime.runtime
  const workspace = await desktopWorkspaceController.getStatus()
  configureSelectedOpenCodeRuntimeCredential(runtime, token)
  await replaceAgentRuntimeProjects(
    workspace.projects.map((project) => ({
      projectId: project.projectId,
      root: project.root
    }))
  )
}

async function configureSelectedClaudeRuntime(runtime: DesktopClaudeRuntime) {
  selectedAgentRuntime = { driverId: 'claude', runtime }
  await configureSelectedClaudeRuntimeAccounts(runtime)
  publishClaudeAuthStatus()
}

async function configureSelectedClaudeRuntimeAccounts(
  runtime: DesktopClaudeRuntime
) {
  const accounts = await requireClaudeAccountManager().runtimeAccounts()
  agentRuntimeConfig = {
    driver: {
      driverId: 'claude',
      binary: runtime.binary,
      binarySha256: runtime.sha256,
      home: requireNoopHome().runtime.localDesktop.fallbackClaudeHome,
      accounts: accounts.map((account) =>
        account.credential.type === 'localCli'
          ? {
              accountRef: account.accountRef,
              home: account.claudeConfigDir,
              localCli: true as const
            }
          : account.credential.type === 'oauth'
            ? {
                accountRef: account.accountRef,
                home: account.claudeConfigDir,
                oauthToken: account.credential.oauthToken
              }
            : {
                accountRef: account.accountRef,
                home: account.claudeConfigDir,
                apiKey: account.credential.apiKey
              }
      ),
      ...claudeLaunchOverlay()
    },
    resolveEnvironment: resolveHostRuntimeEnvironment
  }
}

/** Re-applies the current Claude account set to an already-running Agent Runtime. */
async function applyClaudeAccountsChange() {
  void triggerHarnessUnification('claude-accounts-changed').catch(
    () => undefined
  )
  if (
    selectedAgentRuntime?.driverId !== 'claude' ||
    !desktopWorkspaceController
  ) {
    return
  }
  await configureSelectedClaudeRuntimeAccounts(selectedAgentRuntime.runtime)
  const workspace = await desktopWorkspaceController.getStatus()
  await replaceAgentRuntimeProjects(
    workspace.projects.map((project) => ({
      projectId: project.projectId,
      root: project.root
    }))
  )
}

async function startInitialAgentRuntime(args: {
  projects: ReadonlyArray<{ projectId: string; root: string }>
}) {
  const status = await startAgentRuntime(args.projects, true)
  agentProtocolAvailabilityProbe = Promise.resolve(
    status.state === 'running'
      ? await probeAgentProtocolAvailabilityNow()
      : unavailableDesktopAgentProtocol(
          status.state === 'failed'
            ? status.message
            : 'The local agent runtime did not become ready.'
        )
  )
  return status
}

/**
 * Codex and Claude run with the user's own environment as-is: their provider
 * keys, CODEX_HOME / CLAUDE_CONFIG_DIR and config overrides apply. A Noop-managed
 * account lane still sets its own credential for that lane only (see
 * sanitizeCodexEnvironment and claudeEnvironment in the drivers). API keys the
 * user entered in Noop are added on top (they win over the host env).
 */
async function resolveHostRuntimeEnvironment() {
  return withAgentApiKeys(process.env, await storedAgentApiKeys())
}

/**
 * The OpenCode lane keeps host provider keys too. Only a host Copilot token is
 * dropped, since the driver passes Noop's own Copilot login.
 */
async function resolveOpenCodeRuntimeEnvironment() {
  const { COPILOT_GITHUB_TOKEN: _hostCopilotToken, ...safeProcessEnv } = process.env
  return withAgentApiKeys(safeProcessEnv, await storedAgentApiKeys())
}

/** The user's stored agent API keys; an unreadable store must not stop the runtime. */
async function storedAgentApiKeys(): Promise<Record<string, string>> {
  if (!agentApiKeys) return {}
  return await agentApiKeys.entries().catch((error) => {
    console.error('[agent-api-keys] stored keys could not be read', error)
    return {}
  })
}

/** The env harnesses are spawned with (the daemon adopts the runtime config's env). */
async function harnessSpawnEnvironment() {
  return (await agentRuntimeConfig?.resolveEnvironment()) ?? (await resolveHostRuntimeEnvironment())
}

function detectedExecutablePath(agentId: DesktopLocalAgentId) {
  return discoveredDeepAgents?.agents.find((agent) => agent.id === agentId)?.executablePath ?? null
}

/** Noop's own account status for the harnesses whose credentials Noop manages. */
async function noopAccountSignedIn(agentId: DesktopLocalAgentId): Promise<boolean | null> {
  if (agentId === 'codex') {
    return codexAccountManager ? !(await publicCodexAuthStatus()).requiresCredential : null
  }
  if (agentId === 'claude') {
    return claudeAccountManager
      ? claudeAccountManager.status().accounts.some((account) => account.status === 'connected')
      : null
  }
  if (agentId === 'copilot') {
    if (!copilotAccountManager) return null
    if (copilotAccountManager.status().accounts.some((account) => account.status === 'connected')) {
      return true
    }
    const binary = detectedExecutablePath('copilot')
    if (!binary) return false
    const check = await probeCopilotCliLogin(binary, requireNoopHome())
    return check.status === 'connected' ? true : check.status === 'reauth_required' ? false : null
  }
  // OpenCode also runs on its own logins and providers, so only Noop's credential is conclusive.
  if (agentId === 'opencode') {
    return publicOpenCodeAccessStatus().state === 'connected' ? true : null
  }
  return null
}

/** Runs a harness status command; rejects when it cannot start or times out. */
function runAgentStatusCommand(
  file: string,
  args: readonly string[],
  options: { env: Readonly<Record<string, string | undefined>>; timeoutMs: number }
): Promise<{ exitCode: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    execFile(
      file,
      [...args],
      { env: options.env as NodeJS.ProcessEnv, timeout: options.timeoutMs, maxBuffer: 1024 * 1024 },
      (error, stdout, stderr) => {
        if (!error) resolve({ exitCode: 0, stdout, stderr })
        else if (typeof error.code === 'number' && !error.killed) resolve({ exitCode: error.code, stdout, stderr })
        else reject(error)
      }
    )
  })
}

/**
 * Marks the agents `checking` and publishes that right away, then checks each
 * one, publishes the results and returns the snapshot.
 */
function checkAgentsReadiness(agentIds: readonly DesktopLocalAgentId[]) {
  for (const agentId of agentIds) {
    agentSignInFailures.delete(agentId)
    // Harnesses without a check stay `unknown`; a re-check keeps the last reason on the row.
    if (AGENT_READINESS_TABLE[agentId]) {
      agentReadiness.set(agentId, { ...agentReadiness.get(agentId), state: 'checking' })
    }
  }
  publishLocalAgents()
  return (async () => {
    const env = await harnessSpawnEnvironment()
    const deps: Omit<AgentReadinessDeps, 'executablePath'> = {
      env,
      homePath: os.homedir(),
      runCommand: runAgentStatusCommand,
      readTextFile: (filePath) => readFile(filePath, 'utf8').catch(() => null),
      fetchStatus: async (url, headers) =>
        (await fetch(url, { headers, signal: AbortSignal.timeout(AGENT_STATUS_COMMAND_TIMEOUT_MS) })).status,
      noopAccountSignedIn
    }
    await Promise.all(
      agentIds.map(async (agentId) => {
        const result = await checkAgentReadiness(agentId, {
          ...deps,
          executablePath: detectedExecutablePath(agentId)
        }).catch((): DesktopAgentReadiness => ({ state: 'unknown', auth: 'unknown' }))
        agentReadiness.set(agentId, result)
      })
    )
    const snapshot = publicLocalAgentSnapshot()
    publishLocalAgents(snapshot)
    return snapshot
  })()
}

const AGENT_LOGIN_TIMEOUT_MS = 5 * 60_000

/**
 * Runs the harness's login command (it opens the browser), waits for it to
 * exit, then re-checks. A second call for the same agent returns the running
 * sign-in. If the agent is still not ready afterwards (and the user did not
 * cancel), the CLI's last output line is kept as the failure reason.
 */
function signInAgent(agentId: DesktopLocalAgentId): Promise<DesktopLocalAgentSnapshot> {
  const running = agentSignIns.get(agentId)
  if (running) return running.promise
  const args = agentLoginCommand(agentId)
  const binary = detectedExecutablePath(agentId)
  if (!args || !binary) return Promise.reject(new Error('This agent has no sign-in command.'))
  const signIn = { child: null, cancelled: false } as AgentSignIn
  const promise = (async () => {
    let output = ''
    try {
      const env = await harnessSpawnEnvironment()
      if (!signIn.cancelled) {
        await new Promise<void>((resolve) => {
          const child = spawn(binary, [...args], { env, stdio: ['ignore', 'pipe', 'pipe'] })
          signIn.child = child
          const collect = (chunk: Buffer) => {
            output = (output + chunk.toString('utf8')).slice(-4096)
          }
          child.stdout?.on('data', collect)
          child.stderr?.on('data', collect)
          const timer = setTimeout(() => child.kill(), AGENT_LOGIN_TIMEOUT_MS)
          const done = () => {
            clearTimeout(timer)
            resolve()
          }
          child.once('error', done)
          child.once('close', done)
        })
      }
    } finally {
      agentSignIns.delete(agentId)
    }
    // Noop reads the local Claude login at startup; pick up the new one.
    if (agentId === 'claude') await claudeAccountManager?.refreshLocalCli().catch(() => undefined)
    const snapshot = await checkAgentsReadiness([agentId])
    const ready = snapshot.agents.find((agent) => agent.id === agentId)?.readiness?.state === 'ready'
    if (ready || signIn.cancelled) return snapshot
    agentSignInFailures.set(agentId, lastOutputLine(output))
    const failed = publicLocalAgentSnapshot()
    publishLocalAgents(failed)
    return failed
  })()
  signIn.promise = promise
  agentSignIns.set(agentId, signIn)
  agentSignInFailures.delete(agentId)
  publishLocalAgents()
  return promise
}

/** Kills the agent's running login command; the sign-in then ends without a failure. */
function cancelAgentSignIn(agentId: DesktopLocalAgentId) {
  const running = agentSignIns.get(agentId)
  if (!running) return
  running.cancelled = true
  running.child?.kill()
}

async function publicCodexAuthStatus() {
  const credential = await codexCredentialManager?.status()
  const accounts = await codexAccountManager?.statusWithQuotas() ?? {
    defaultAccountRef: null,
    accounts: [],
    login: { state: 'idle' as const }
  }
  // The effort the default account's own config.toml sets (shown in chat when no overlay is set).
  const defaultHome = codexAccountManager
    ?.runtimeAccounts()
    .find((account) => account.accountRef === accounts.defaultAccountRef)?.codexHome
  return {
    configReasoningEffort: defaultHome ? await readCodexConfigReasoningEffort(defaultHome) : null,
    apiKey: credential?.apiKey ?? null,
    requiresCredential: requiresDesktopCodexCredential(
      Boolean(credential?.apiKey),
      accounts.accounts.some((account) => account.status === 'connected')
    ),
    ...accounts
  }
}

function publicOpenCodeAccessStatus(): DesktopOpenCodeAccessStatus {
  if (openCodeAccessController) return openCodeAccessController.status()
  return cohostedOpenCodeConnected ? { state: 'connected' } : { state: 'required' }
}

function publishCodexAuthStatus() {
  pushHostContext()
  // Model catalog: account changes may change which Codex lists exist (cheap: no spawn).
  void modelCatalog.invalidate({ harness: 'codex' })
  void publicCodexAuthStatus().then((status) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('desktop:codex-auth-status-changed', status)
    }
  })
}

function publicClaudeAuthStatus() {
  return (
    claudeAccountManager?.status() ?? {
      defaultAccountRef: null,
      accounts: [],
      login: { state: 'idle' as const }
    }
  )
}

function requireActiveClaudeLoginUrl() {
  const status = requireClaudeAccountManager().status().login
  if (status.state !== 'waiting') {
    throw new Error('Claude OAuth login is not waiting for a code.')
  }
  return status.verificationUrl
}

function publishClaudeAuthStatus() {
  pushHostContext()
  // Model catalog: accounts or their CLI model reads changed.
  void modelCatalog.invalidate({ harness: 'claude' })
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(
      'desktop:claude-auth-status-changed',
      publicClaudeAuthStatus()
    )
  }
}

function requireClaudeAccountManager() {
  if (!claudeAccountManager) {
    throw new Error('Claude account management is unavailable.')
  }
  return claudeAccountManager
}

function requireNoopHome() {
  if (!noopHome) throw new Error('Noop Home is not ready.')
  return noopHome
}

function requireCodexAccountManager() {
  if (!codexAccountManager) {
    throw new Error('Codex account management is unavailable.')
  }
  return codexAccountManager
}

function requireActiveCodexLoginUrl() {
  const status = requireCodexAccountManager().status().login
  if (status.state !== 'waiting' && status.state !== 'verifying') {
    throw new Error('Codex device login is not active.')
  }
  return status.verificationUrl
}

function ensureNoCodexAccountLogin(manager: DesktopCodexAccountManager) {
  const state = manager.status().login.state
  if (state === 'waiting' || state === 'verifying') {
    throw new Error('Finish or cancel the current Codex account login first.')
  }
}

async function runtimeAccountLanes() {
  const openaiApiKey = await codexCredentialManager
    ?.loadApiKey()
    .catch(() => null)
  const lanes = buildCodexRuntimeLanes({
    noopHome: requireNoopHome(),
    accounts: (codexAccountManager?.runtimeAccounts() ?? []).map((account) => ({
      accountRef: account.accountRef,
      home: account.codexHome,
      quotaFile: account.quotaFile,
      kind: account.kind,
    })),
    openaiApiKey,
  })
  // Noop's default effort as a `-c` launch value; a per-turn effort still wins.
  const overlay = harnessOverrides ? overlayCodexConfigOverrides(harnessOverrides.status()) : []
  return overlay.length > 0
    ? lanes.map((lane) => ({ ...lane, configOverrides: [...(lane.configOverrides ?? []), ...overlay] }))
    : lanes
}

async function syncManagedCodexProfiles() {
  const manager = codexAccountManager
  if (!manager) return
  const byok = Boolean((await codexCredentialManager?.status())?.apiKey)
  await manager.syncManagedAccount({
    accountRef: OPENAI_API_KEY_ACCOUNT_REF,
    kind: 'byok',
    present: byok,
    connected: byok,
  })
}

async function syncCodexAccountRuntimeConfig() {
  requireCodexAccountManager()
  if (!agentRuntimeConfig || agentRuntimeConfig.driver.driverId !== 'codex') {
    throw new Error('Codex runtime is not configured.')
  }
  agentRuntimeConfig.driver = {
    ...agentRuntimeConfig.driver,
    accounts: await runtimeAccountLanes()
  }
}

/** The App Server accountRef that runs a chat on `harness` (mirrors the mobile startThread rule). */
function reviewerAccountRef(harness: string, accountRef?: string): string | null {
  return (
    accountRef ??
    harnessAccountRef(harness, {
      primaryDriverId: selectedAgentRuntime?.driverId ?? null,
      codexDefaultAccountRef: codexAccountManager?.status().defaultAccountRef ?? null,
      claudeDefaultAccountRef: claudeAccountManager?.status().defaultAccountRef ?? null,
    })
  )
}

async function currentDesktopProjects() {
  if (!desktopWorkspaceController) {
    throw new Error('Desktop workspace is not ready.')
  }
  const workspace = await desktopWorkspaceController.getStatus()
  return workspace.projects.map((project) => ({
    projectId: project.projectId,
    root: project.root
  }))
}

async function restartCodexAccountRuntime() {
  await syncCodexAccountRuntimeConfig()
  if (desktopWorkspaceController) {
    await replaceAgentRuntimeProjects(await currentDesktopProjects())
  }
  publishCodexAuthStatus()
}

async function syncManagedProfilesIntoRuntime() {
  if (!codexAccountManager) return
  await syncManagedCodexProfiles()
  if (!agentRuntimeConfig || agentRuntimeConfig.driver.driverId !== 'codex') {
    publishCodexAuthStatus()
    return
  }
  await restartCodexAccountRuntime()
}

async function stopCodexAccountRuntime() {
  rotateAgentProtocolConnection()
  await stopAgentRuntime()
  agentProtocolAvailabilityProbe = null
}

async function ensureNoActiveAgentTurns() {
  if (agentRuntimeStatus.state !== 'running') return
  const threads = await readDesktopThreads()
  if (threads.some((thread) => thread.status.state === 'active')) {
    throw new Error('Finish or stop active tasks before changing Codex accounts.')
  }
}

async function ensureCodexAccountUnused(accountRef: string) {
  const threads = await readDesktopThreads()
  if (
    threads.some(
      (thread) =>
        thread.accountRef === accountRef && thread.status.state !== 'closed'
    )
  ) {
    throw new Error('Close this account’s threads before removing it.')
  }
}

async function readDesktopThreads() {
  const listed = await sendAgentProtocolEnvelope({
    jsonrpc: '2.0',
    id: `codex-accounts-list-${randomUUID()}`,
    method: 'thread/list',
    params: {}
  })
  if (!listed || !('result' in listed) || !isRecord(listed.result)) return []
  const summaries: unknown[] = Array.isArray(listed.result.threads)
    ? listed.result.threads
    : []
  const threadIds = summaries.flatMap((summary) =>
    isRecord(summary) && typeof summary.threadId === 'string' ? [summary.threadId] : []
  )
  const threads = await mapLimited(threadIds, THREAD_READ_CONCURRENCY, (threadId) =>
    sendAgentProtocolEnvelope({
      jsonrpc: '2.0',
      id: `codex-accounts-read-${randomUUID()}`,
      method: 'thread/read',
      params: { threadId }
    })
  )
  return threads.flatMap((response) =>
    response &&
    'result' in response &&
    isRecord(response.result) &&
    isRecord(response.result.thread) &&
    isRecord(response.result.thread.status) &&
    typeof response.result.thread.status.state === 'string'
      ? [
          response.result.thread as {
            accountRef?: string
            status: { state: string }
          }
        ]
      : []
  )
}

function completeCodexAccountLogin(manager: DesktopCodexAccountManager) {
  void manager
    .waitForLoginCompletion()
    .catch(() => undefined)
    .then(async () => {
      void triggerHarnessUnification('codex-account-connected').catch(
        () => undefined
      )
      if (codexAccountManager !== manager || !driverPreferenceController) return
      await driverPreferenceController.runExclusive(async () => {
        if (codexAccountManager !== manager) return
        if (agentRuntimeStatus.state === 'running') return
        await restartCodexAccountRuntime()
      })
    })
    .catch(() => publishCodexAuthStatus())
}

async function restartAgentRuntimeForCodexCredential() {
  rotateAgentProtocolConnection()
  agentProtocolAvailabilityProbe = null
  // Point at the in-flight restart so requireAgentRuntime() waits for it
  // instead of reading the stopped runtime.
  const restart = restartAgentRuntime()
  agentRuntimeStart = restart
  const status = await restart
  notifyAgentProtocolSubscriptionsRestarted()
  if (status.state !== 'running') {
    throw new Error(
      status.state === 'failed'
        ? unavailableDesktopAgentProtocol(status.message).message
        : 'The local agent runtime did not restart.'
    )
  }
  resumeMobileCompanion()
}

async function replaceAgentRuntimeProjects(
  projects: Array<{ projectId: string; root: string }>
) {
  void triggerHarnessUnification('workspace-projects-changed').catch(
    () => undefined
  )
  await refreshMultiAgentDrivers()
  rotateAgentProtocolConnection()
  agentProtocolAvailabilityProbe = null
  const start = startAgentRuntime(projects)
  agentRuntimeStart = start
  const status = await start
  notifyAgentProtocolSubscriptionsRestarted()
  if (status.state !== 'running') {
    throw new Error(
      status.state === 'failed'
        ? unavailableDesktopAgentProtocol(status.message).message
        : 'The local agent runtime did not start.'
    )
  }
  resumeMobileCompanion()
}

function rotateAgentProtocolConnection() {
  // Stop reading from the old runtime now; the renderer hears about it later
  // from notifyAgentProtocolSubscriptionsRestarted().
  for (const [subscriptionId, { controller, target }] of agentProtocolSubscriptions) {
    restartedAgentProtocolSubscriptions.set(subscriptionId, target)
    controller.abort()
  }
  agentProtocolSubscriptions.clear()
  for (const controller of mobileCompanionThreadWatchers) {
    controller.abort()
  }
  mobileCompanionThreadWatchers.clear()
}

/** Call after `agentRuntimeStart` points at the settled replacement runtime. */
function notifyAgentProtocolSubscriptionsRestarted() {
  // Each renderer stream re-reads its thread and resubscribes.
  for (const [subscriptionId, target] of restartedAgentProtocolSubscriptions) {
    if (!target.isDestroyed()) {
      target.send('desktop:agent-protocol-event', {
        subscriptionId,
        ended: 'runtime-restarted'
      })
    }
  }
  restartedAgentProtocolSubscriptions.clear()
}

/**
 * A reloaded or destroyed page never unsubscribes, so abort the event pumps it
 * owned when its main frame navigates to a new document or it is destroyed.
 */
function registerSubscriptionOwnerCleanup(target: WebContents) {
  if (subscriptionOwnerCleanupRegistered.has(target)) return
  subscriptionOwnerCleanupRegistered.add(target)
  const abortOwnedSubscriptions = () => {
    for (const subscriptions of [
      agentProtocolSubscriptions,
      cloudAgentProtocolSubscriptions
    ]) {
      for (const [subscriptionId, entry] of subscriptions) {
        if (entry.target !== target) continue
        entry.controller.abort()
        subscriptions.delete(subscriptionId)
      }
    }
    for (const [subscriptionId, owner] of restartedAgentProtocolSubscriptions) {
      if (owner === target) restartedAgentProtocolSubscriptions.delete(subscriptionId)
    }
  }
  target.on('did-start-navigation', (details) => {
    if (details.isMainFrame && !details.isSameDocument) abortOwnedSubscriptions()
  })
  target.once('destroyed', abortOwnedSubscriptions)
}

let quitAfterRuntimeStop = false
let runtimeStopBeforeQuit: Promise<void> | null = null

if (!app.isPackaged) {
  app.setName('Noop')
}

// A profile is one NOOP_HOME root. Its Electron userData lives inside it, so two
// instances on different profiles share nothing (not even the single-instance lock).
if (process.env.NOOP_DESKTOP_USER_DATA_DIR) {
  app.setPath('userData', process.env.NOOP_DESKTOP_USER_DATA_DIR)
} else if (process.env.NOOP_HOME?.trim()) {
  app.setPath(
    'userData',
    path.join(path.resolve(process.env.NOOP_HOME.trim()), 'electron-user-data')
  )
}

protocol.registerSchemesAsPrivileged([
  {
    scheme: DESKTOP_RENDERER_PROTOCOL,
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true
    }
  }
])

function getBuiltRendererHtmlPath() {
  return path.join(__dirname, 'renderer/index.html')
}

function getBuiltRendererRootPath() {
  return path.dirname(getBuiltRendererHtmlPath())
}

function getDevelopmentRendererUrl() {
  return resolveDevelopmentRendererUrl(
    process.env.NOOP_DESKTOP_RENDERER_URL,
    app.isPackaged
  )
}

function isTrustedSender(event: IpcMainInvokeEvent) {
  return isTrustedRendererUrl(
    event.senderFrame?.url,
    getBuiltRendererHtmlPath(),
    getDevelopmentRendererUrl()
  )
}

function assertTrustedSender(event: IpcMainInvokeEvent) {
  if (!isTrustedSender(event)) {
    throw new Error('Blocked desktop IPC from an untrusted renderer.')
  }
}

function renderLoadFailureHtml(error: unknown) {
  const message = error instanceof Error ? error.message : String(error)
  const escaped = message
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')

  return [
    '<!doctype html>',
    '<html><head><meta charset="utf-8">',
    '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'">',
    '<title>Noop Desktop load error</title>',
    '<style>',
    'body{margin:0;font-family:-apple-system,BlinkMacSystemFont,Segoe UI,sans-serif;background:#f7f7f6;color:#242629;display:grid;place-items:center;min-height:100vh}',
    'main{max-width:520px;padding:24px;border:1px solid #ddd;border-radius:8px;background:white;box-shadow:0 14px 38px rgba(0,0,0,.08)}',
    'h1{font-size:18px;margin:0 0 8px}p{line-height:1.5;color:#666b70}code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;color:#242629}',
    '</style></head><body><main>',
    '<h1>Noop Desktop could not load</h1>',
    '<p>The renderer bundle is unavailable. Run <code>pnpm --filter @noop-build/desktop build</code> and restart the app.</p>',
    `<p><code>${escaped}</code></p>`,
    '</main></body></html>'
  ].join('')
}

function registerRendererProtocol() {
  protocol.handle(DESKTOP_RENDERER_PROTOCOL, async (request) => {
    const resolved = resolveRendererProtocolFilePath(
      request.url,
      getBuiltRendererRootPath()
    )
    if (!resolved.ok) {
      return new Response('Not found', { status: 404 })
    }

    try {
      return await net.fetch(pathToFileURL(resolved.filePath).toString())
    } catch {
      return new Response('Not found', { status: 404 })
    }
  })
}

async function loadRenderer(window: BrowserWindow) {
  const rendererUrl = getDevelopmentRendererUrl()

  try {
    if (rendererUrl) {
      await window.loadURL(rendererUrl)
      return
    }

    await window.loadURL(DESKTOP_RENDERER_BASE_URL)
  } catch (error) {
    await window.loadURL(
      `data:text/html;charset=utf-8,${encodeURIComponent(
        renderLoadFailureHtml(error)
      )}`
    )
  }
}

// One "Zoom In" (Cmd+Plus) step: Electron's zoomIn role adds 0.5 to the zoom
// level, and a zoom level maps to a factor of 1.2^level.
const DEFAULT_WINDOW_ZOOM_FACTOR = 1.2 ** 0.5

function createMainWindow() {
  const theme = appearanceController?.status().theme ?? 'dark'
  mainWindow = new BrowserWindow({
    width: 1200,
    height: 820,
    minWidth: 980,
    minHeight: 680,
    show: desktopWindowPresentation.showOnCreate && !nativeUiOwnsScreen(),
    backgroundColor: windowBackgroundForTheme(theme),
    // macOS: no separate title bar; traffic lights float over the content.
    // Gated because any non-default titleBarStyle makes the window frameless
    // on Windows/Linux.
    ...(process.platform === 'darwin'
      ? { titleBarStyle: 'hiddenInset' as const }
      : {}),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webviewTag: true,
      zoomFactor: DEFAULT_WINDOW_ZOOM_FACTOR
    }
  })

  mainWindow.webContents.on(
    'will-attach-webview',
    (event, webPreferences, params) => {
      delete webPreferences.preload
      webPreferences.nodeIntegration = false
      webPreferences.contextIsolation = true
      webPreferences.sandbox = true
      if (
        !isAllowedBrowserUrl(params.src) ||
        !isAllowedBrowserPartition(params.partition)
      ) {
        event.preventDefault()
      }
    }
  )

  mainWindow.webContents.on('did-attach-webview', (_event, guest) => {
    guest.setWindowOpenHandler(({ url }) => {
      if (isAllowedBrowserUrl(url) && url !== 'about:blank') {
        void shell.openExternal(url)
      }
      return { action: 'deny' }
    })
    guest.on('will-navigate', (event, url) => {
      if (!isAllowedBrowserUrl(url)) event.preventDefault()
    })
    guest.on('context-menu', (_event, params) => {
      Menu.buildFromTemplate([
        { role: 'copy', enabled: params.editFlags.canCopy },
        { role: 'paste', enabled: params.editFlags.canPaste },
        { type: 'separator' },
        {
          label: 'Back',
          enabled: guest.navigationHistory.canGoBack(),
          click: () => guest.navigationHistory.goBack()
        },
        {
          label: 'Forward',
          enabled: guest.navigationHistory.canGoForward(),
          click: () => guest.navigationHistory.goForward()
        },
        { role: 'reload' },
        { type: 'separator' },
        {
          label: 'Inspect element',
          click: () => guest.inspectElement(params.x, params.y)
        }
      ]).popup()
    })
  })

  const ownerWebContentsId = mainWindow.webContents.id
  mainWindow.webContents.once('destroyed', () => {
    desktopBrowserGuests.disposeOwner(ownerWebContentsId)
  })

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) {
      void shell.openExternal(url)
    }

    return { action: 'deny' }
  })

  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (
      !isTrustedRendererUrl(
        url,
        getBuiltRendererHtmlPath(),
        getDevelopmentRendererUrl()
      )
    ) {
      event.preventDefault()
    }
  })

  void loadRenderer(mainWindow)
}

async function maybeConsumeProtocolUrl(candidate: string) {
  if (!isDesktopDeepLink(candidate)) {
    return false
  }
  if (!nativeAuth) {
    queuedDeepLink = candidate
    return true
  }
  return await nativeAuth.consumeDeepLink(candidate)
}

function registerDeepLinkHandling() {
  app.setAsDefaultProtocolClient(DESKTOP_APP_SCHEME)

  app.on('open-url', (event, url) => {
    event.preventDefault()
    void maybeConsumeProtocolUrl(url)
  })

  const singleInstance = app.requestSingleInstanceLock()
  if (!singleInstance) {
    app.quit()
    return false
  }

  app.on('second-instance', (_event, argv) => {
    const deepLink = findDesktopDeepLink(argv)
    if (deepLink) {
      void maybeConsumeProtocolUrl(deepLink)
    }

    if (desktopWindowPresentation.background || nativeUiOwnsScreen()) {
      return
    }

    if (!mainWindow || mainWindow.isDestroyed()) {
      if (app.isReady()) createMainWindow()
      return
    }

    if (mainWindow.isMinimized()) {
      mainWindow.restore()
    }
    mainWindow.focus()
  })

  return true
}

async function confirmVaultAccess(message: string, detail: string, allowAlways = false): Promise<VaultApproval> {
  if (!mainWindow || mainWindow.isDestroyed()) return 'deny'
  const { response } = await dialog.showMessageBox(mainWindow, {
    type: 'question', title: 'Noop Vault', message, detail,
    buttons: allowAlways ? ['Deny', 'Allow once', 'Always allow'] : ['Cancel', 'Allow once'],
    defaultId: 0, cancelId: 0,
  })
  if (response === 2 && allowAlways) return 'always'
  return response === 1 ? 'once' : 'deny'
}

function registerIpcHandlers() {
  registerHostMcpIpc()
  ipcMain.handle('desktop:vault-list', event => {
    assertTrustedSender(event)
    return vault.list()
  })
  ipcMain.handle('desktop:vault-copy-env', async (event, id: string) => {
    assertTrustedSender(event)
    const item = (await vault.list()).find(item => item.id === id && item.kind === 'env')
    if (!item || await confirmVaultAccess(`Copy ${item.label} to the clipboard?`,
      'Other apps and clipboard history may access this secret. Never paste it into chat.') !== 'once') return false
    await vault.copyEnv(id, value => clipboard.writeText(value))
    return true
  })
  ipcMain.handle('desktop:vault-cards', event => {
    assertTrustedSender(event)
    return vault.cards()
  })
  ipcMain.handle('desktop:vault-dismiss-card', (event, id: string) => {
    assertTrustedSender(event)
    return vault.dismissCard(id)
  })
  ipcMain.handle('desktop:vault-save', async (event, draft: VaultDraft, cardId?: string) => {
    assertTrustedSender(event)
    const items = await vault.save(draft, cardId)
    if (draft.kind === 'login' && draft.id) desktopBrowserGuests.endVaultLogin(draft.id)
    if (draft.kind === 'passkey' && draft.id) await passkeyBrowser.end(draft.id)
    return items
  })
  ipcMain.handle('desktop:vault-remove', async (event, id: string) => {
    assertTrustedSender(event)
    const items = await vault.remove(id)
    desktopBrowserGuests.endVaultLogin(id)
    await passkeyBrowser.end(id)
    return items
  })
  ipcMain.handle('desktop:vault-revoke', async (event, id: string, agentId: string, scope?: 'totp') => {
    assertTrustedSender(event)
    const items = await vault.revoke(id, agentId, scope)
    desktopBrowserGuests.endVaultLogin(id, agentId)
    return items
  })
  // ---- model catalog IPC ----
  ipcMain.handle('desktop:models-list', (event, params: unknown) => {
    assertTrustedSender(event)
    return modelCatalog.list(sanitizeModelsListParams(params))
  })
  ipcMain.handle('desktop:models-refresh', (event, params: unknown) => {
    assertTrustedSender(event)
    const harness = sanitizeModelsListParams(params).harness
    // Fire-and-forget: never hold the IPC reply on CLI spawns.
    void modelCatalog.invalidate(harness ? { harness } : {})
  })
  // ---- end model catalog IPC ----
  ipcMain.handle('desktop:get-capabilities', (event) => {
    assertTrustedSender(event)
    return {
      appVersion: resolveDesktopAppVersion({
        isPackaged: app.isPackaged,
        packagedVersion: app.getVersion(),
        packageDirectory: path.join(__dirname, '..')
      }),
      loginEnabled: desktopLoginEnabled,
      testModelCap:
        process.env.NOOP_TEST_MODEL_CAP?.trim().toLowerCase() === 'luna'
          ? ('luna' as const)
          : null
    }
  })
  ipcMain.handle('desktop:browser-automate', async (event, input: unknown, threadId: string | null) => {
    assertTrustedSender(event)
    return await desktopBrowserGuests.automate(input, threadId)
  })
  ipcMain.handle('desktop:browser-register', (event, input: unknown) => {
    assertTrustedSender(event)
    if (!isRecord(input)) throw new Error('Browser registration is invalid.')
    desktopBrowserGuests.register(event.sender, {
      pageId: input.pageId,
      webContentsId: input.webContentsId,
      profileId: input.profileId
    })
  })
  ipcMain.handle('desktop:browser-unregister', (event, pageId: unknown) => {
    assertTrustedSender(event)
    desktopBrowserGuests.unregister(event.sender, pageId)
  })
  ipcMain.handle('desktop:browser-set-active', (event, pageId: unknown) => {
    assertTrustedSender(event)
    desktopBrowserGuests.setActive(event.sender, pageId)
  })
  ipcMain.handle(
    'desktop:browser-select-element',
    async (event, pageId: unknown) => {
      assertTrustedSender(event)
      return await desktopBrowserGuests.selectElement(event.sender, pageId)
    }
  )
  ipcMain.handle(
    'desktop:browser-grab-element',
    async (event, pageId: unknown) => {
      assertTrustedSender(event)
      return await desktopBrowserGuests.grabElement(event.sender, pageId)
    }
  )
  ipcMain.handle(
    'desktop:browser-cancel-picker',
    async (event, pageId: unknown) => {
      assertTrustedSender(event)
      await desktopBrowserGuests.cancelPicker(event.sender, pageId)
    }
  )
  ipcMain.handle(
    'desktop:browser-copy-element',
    async (event, input: unknown) => {
      assertTrustedSender(event)
      if (!isRecord(input)) throw new Error('Browser Grab copy is invalid.')
      await desktopBrowserGuests.copyElement(event.sender, input)
    }
  )
  ipcMain.handle('desktop:browser-copy-text', (event, text: unknown) => {
    assertTrustedSender(event)
    if (typeof text !== 'string' || text.length === 0 || text.length > 64_000) {
      throw new Error('Browser clipboard text is invalid.')
    }
    clipboard.writeText(text)
  })
  ipcMain.handle(
    'desktop:browser-capture-page',
    async (event, pageId: unknown) => {
      assertTrustedSender(event)
      return await desktopBrowserGuests.capturePage(event.sender, pageId)
    }
  )
  ipcMain.handle('desktop:browser-copy-image', (event, dataUrl: unknown) => {
    assertTrustedSender(event)
    if (
      typeof dataUrl !== 'string' ||
      !dataUrl.startsWith('data:image/png;base64,') ||
      dataUrl.length > 12 * 1024 * 1024
    ) {
      throw new Error('Browser clipboard image is invalid.')
    }
    const image = nativeImage.createFromDataURL(dataUrl)
    if (image.isEmpty()) throw new Error('Browser clipboard image is invalid.')
    clipboard.writeImage(image)
  })
  ipcMain.handle(
    'desktop:browser-show-annotation-marker',
    async (event, input: unknown) => {
      assertTrustedSender(event)
      if (!isRecord(input)) throw new Error('Browser annotation is invalid.')
      await desktopBrowserGuests.showAnnotationMarker(event.sender, {
        pageId: input.pageId,
        annotation: input.annotation
      })
    }
  )
  ipcMain.handle(
    'desktop:browser-clear-annotation-markers',
    async (event, pageId: unknown) => {
      assertTrustedSender(event)
      await desktopBrowserGuests.clearAnnotationMarkers(event.sender, pageId)
    }
  )
  ipcMain.handle('desktop:browser-navigate', async (event, input: unknown) => {
    assertTrustedSender(event)
    if (!isRecord(input)) throw new Error('Browser navigation is invalid.')
    await desktopBrowserGuests.navigate(event.sender, input)
  })
  ipcMain.handle('desktop:browser-history', async (event, input: unknown) => {
    assertTrustedSender(event)
    if (!isRecord(input)) throw new Error('Browser history action is invalid.')
    await desktopBrowserGuests.history(event.sender, input)
  })
  ipcMain.handle('desktop:browser-find', async (event, input: unknown) => {
    assertTrustedSender(event)
    if (!isRecord(input)) throw new Error('Browser find input is invalid.')
    return await desktopBrowserGuests.find(event.sender, input)
  })
  ipcMain.handle('desktop:browser-set-zoom', (event, input: unknown) => {
    assertTrustedSender(event)
    if (!isRecord(input)) throw new Error('Browser zoom input is invalid.')
    return desktopBrowserGuests.setZoomFactor(
      event.sender,
      input.pageId,
      input.factor
    )
  })
  ipcMain.handle('desktop:browser-open-devtools', (event, pageId: unknown) => {
    assertTrustedSender(event)
    desktopBrowserGuests.openDevTools(event.sender, pageId)
  })
  ipcMain.handle(
    'desktop:browser-open-external',
    async (event, pageId: unknown) => {
      assertTrustedSender(event)
      await desktopBrowserGuests.openExternal(event.sender, pageId)
    }
  )
  ipcMain.handle(
    'desktop:browser-allow-local-certificate',
    (event, input: unknown) => {
      assertTrustedSender(event)
      if (!isRecord(input)) {
        throw new Error('Browser certificate recovery input is invalid.')
      }
      desktopBrowserGuests.allowLocalCertificate(event.sender, input)
    }
  )
  ipcMain.handle(
    'desktop:browser-set-viewport',
    async (event, input: unknown) => {
      assertTrustedSender(event)
      if (!isRecord(input)) throw new Error('Browser viewport is invalid.')
      return await desktopBrowserGuests.setViewport(event.sender, input)
    }
  )
  ipcMain.handle(
    'desktop:browser-import-cookies',
    async (event, pageId: unknown) => {
      assertTrustedSender(event)
      const window = BrowserWindow.fromWebContents(event.sender)
      if (!window) throw new Error('Desktop browser window is unavailable.')
      const result = await dialog.showOpenDialog(window, {
        title: 'Import browser cookies',
        properties: ['openFile'],
        filters: [{ name: 'Cookie JSON', extensions: ['json'] }]
      })
      if (result.canceled || !result.filePaths[0]) {
        return { imported: 0, rejected: 0, cancelled: true }
      }
      const filePath = result.filePaths[0]
      const bytes = await readFile(filePath)
      if (bytes.byteLength > 2 * 1024 * 1024) {
        throw new Error('Browser cookie import is too large.')
      }
      const parsed = JSON.parse(bytes.toString('utf8'))
      const records = Array.isArray(parsed)
        ? parsed
        : isRecord(parsed) && Array.isArray(parsed.cookies)
          ? parsed.cookies
          : null
      const summary = await desktopBrowserGuests.importCookies(
        event.sender,
        pageId,
        records
      )
      return { ...summary, cancelled: false }
    }
  )
  ipcMain.handle(
    'desktop:browser-download-action',
    async (event, input: unknown) => {
      assertTrustedSender(event)
      if (!isRecord(input))
        throw new Error('Browser download action is invalid.')
      await desktopBrowserGuests.downloadAction(event.sender, input)
    }
  )
  ipcMain.handle('desktop:get-agent-inventory', (event) => {
    assertTrustedSender(event)
    return publicDesktopAgentInventory()
  })
  ipcMain.handle('desktop:get-appearance', (event) => {
    assertTrustedSender(event)
    return publicAppearanceStatus()
  })
  ipcMain.handle(
    'desktop:set-appearance-theme',
    async (event, theme: unknown) => {
      assertTrustedSender(event)
      if (!isDesktopThemeId(theme)) {
        throw new Error('Desktop theme is invalid.')
      }
      if (!appearanceController) {
        throw new Error('Desktop appearance is not ready.')
      }
      const status = await appearanceController.setTheme(theme)
      applyNativeTheme(status.theme)
      publishAppearance(status)
      return status
    }
  )
  ipcMain.handle(
    'desktop:complete-onboarding',
    async (event, input: unknown) => {
      assertTrustedSender(event)
      if (!appearanceController) {
        throw new Error('Desktop appearance is not ready.')
      }
      if (!isRecord(input)) throw new Error('Onboarding payload is invalid.')
      if (!isDesktopThemeId(input.theme)) {
        throw new Error('Desktop theme is invalid.')
      }
      if (
        !Array.isArray(input.managedAgentIds) ||
        input.managedAgentIds.some((id) => !isDesktopLocalAgentId(id))
      ) {
        throw new Error('Managed agent selection is invalid.')
      }
      const managedAgentIds = input.managedAgentIds as DesktopLocalAgentId[]
      if (typeof input.memoryEnabled !== 'boolean') {
        throw new Error('Memory choice is invalid.')
      }
      // The user ticked memory on in onboarding: start the server before recording it.
      if (input.memoryEnabled) await setDaemonMemoryEnabled(true)
      const status = await appearanceController.completeOnboarding({
        theme: input.theme,
        managedAgentIds,
        memoryEnabled: input.memoryEnabled
      })
      applyNativeTheme(status.theme)
      publishAppearance(status)
      publishLocalAgents()
      void triggerHarnessUnification('onboarding-completed').catch(
        () => undefined
      )
      const preferredDriver = driverFromManagedAgents(status.managedAgentIds)
      if (
        driverPreferenceController &&
        !driverPreferenceController.status().locked &&
        driverPreferenceController.status().source !== 'environment' &&
        driverPreferenceController.status().driverId !== preferredDriver
      ) {
        await selectDriverPreference(preferredDriver)
      }
      return status
    }
  )
  ipcMain.handle('desktop:get-harness-overrides', (event) => {
    assertTrustedSender(event)
    return requireHarnessOverrides().status()
  })
  ipcMain.handle('desktop:set-harness-default-model', async (event, input: unknown) => {
    assertTrustedSender(event)
    if (
      !isRecord(input) ||
      !isHarnessOverrideId(input.harness) ||
      (input.model !== null && typeof input.model !== 'string')
    ) {
      throw new Error('Default model choice is invalid.')
    }
    const overrides = await requireHarnessOverrides().setModel(input.harness, input.model)
    pushHostContext()
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('desktop:harness-overrides-changed', overrides)
    }
    return overrides
  })
  ipcMain.handle('desktop:set-harness-default-effort', async (event, input: unknown) => {
    assertTrustedSender(event)
    if (
      !isRecord(input) ||
      !isHarnessOverrideId(input.harness) ||
      (input.effort !== null && !isHarnessEffort(input.harness, input.effort))
    ) {
      throw new Error('Default effort choice is invalid.')
    }
    const overrides = await requireHarnessOverrides().setEffort(input.harness, input.effort)
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('desktop:harness-overrides-changed', overrides)
    }
    // Effort is a launch value: relaunch the harnesses so the next session picks it up.
    await restartIdleAgentRuntime()
    return overrides
  })
  ipcMain.handle('desktop:complete-tour', async (event) => {
    assertTrustedSender(event)
    if (!appearanceController) throw new Error('Desktop appearance is not ready.')
    const status = await appearanceController.completeTour()
    publishAppearance(status)
    return status
  })
  ipcMain.handle(
    'desktop:set-memory-enabled',
    async (event, enabled: unknown) => {
      assertTrustedSender(event)
      if (typeof enabled !== 'boolean') throw new Error('Memory switch is invalid.')
      const controller = appearanceController
      if (!controller) throw new Error('Desktop appearance is not ready.')
      return await controller.runExclusive(async () => {
        if (controller.status().memoryEnabled === enabled) return controller.status()
        await setDaemonMemoryEnabled(enabled)
        const status = await controller.setMemoryEnabled(enabled)
        publishAppearance(status)
        // Hooks are given to the harness at launch, so a running runtime picks
        // up the switch only when it restarts.
        await restartIdleAgentRuntime()
        return status
      })
    }
  )
  ipcMain.handle(
    'desktop:set-worker-worktrees',
    async (event, enabled: unknown) => {
      assertTrustedSender(event)
      if (typeof enabled !== 'boolean') throw new Error('Worktree switch is invalid.')
      const controller = appearanceController
      if (!controller) throw new Error('Desktop appearance is not ready.')
      return await controller.runExclusive(async () => {
        // The daemon reads the file at each recruit, so nothing restarts.
        const status = await controller.setWorkerWorktrees(enabled)
        publishAppearance(status)
        return status
      })
    }
  )
  ipcMain.handle(
    'desktop:set-native-ui',
    async (event, enabled: unknown) => {
      assertTrustedSender(event)
      if (typeof enabled !== 'boolean') throw new Error('Native UI switch is invalid.')
      const controller = appearanceController
      if (!controller) throw new Error('Desktop appearance is not ready.')
      return await controller.runExclusive(async () => {
        if (!enabled) {
          nativeUi.stop()
          const status = await controller.setNativeUi(false)
          publishAppearance(status)
          showMainWindow()
          return status
        }
        const started = nativeUi.start(requireNoopHome().run.appServerSocket, await classicSelectedThread())
        if (!started.ok) {
          if (controller.status().nativeUi) publishAppearance(await controller.setNativeUi(false))
          throw new Error(started.error)
        }
        const status = await controller.setNativeUi(true)
        publishAppearance(status)
        if (mainWindow && !mainWindow.isDestroyed()) mainWindow.hide()
        return status
      })
    }
  )
  ipcMain.handle(
    'desktop:discover-local-agents',
    async (event, input: unknown) => {
      assertTrustedSender(event)
      const refresh = isRecord(input) && input.refresh === true
      if (refresh) {
        discoveredDeepAgents = await refreshDeepAgentDiscovery()
        void triggerHarnessUnification('agents-scanned').catch(() => undefined)
      }
      const snapshot = publicLocalAgentSnapshot()
      publishLocalAgents(snapshot)
      return snapshot
    }
  )
  ipcMain.handle(
    'desktop:set-managed-agents',
    async (event, agentIds: unknown) => {
      assertTrustedSender(event)
      if (!appearanceController) {
        throw new Error('Desktop appearance is not ready.')
      }
      if (
        !Array.isArray(agentIds) ||
        agentIds.some((id) => !isDesktopLocalAgentId(id))
      ) {
        throw new Error('Managed agent selection is invalid.')
      }
      const previouslyManaged = new Set(appearanceController.status().managedAgentIds)
      const status = await appearanceController.setManagedAgents(
        agentIds as DesktopLocalAgentId[]
      )
      publishAppearance(status)
      void triggerHarnessUnification('managed-agents-updated').catch(
        () => undefined
      )
      const enabled = status.managedAgentIds.filter(
        (id) => !previouslyManaged.has(id) && detectedExecutablePath(id)
      )
      if (enabled.length > 0) {
        void checkAgentsReadiness(enabled).catch((error) =>
          console.error('[agent-readiness] check failed', error)
        )
      }
      const snapshot = publicLocalAgentSnapshot()
      publishLocalAgents(snapshot)
      return snapshot
    }
  )
  ipcMain.handle('desktop:check-agent-readiness', async (event, agentIds: unknown) => {
    assertTrustedSender(event)
    if (!Array.isArray(agentIds) || agentIds.some((id) => !isDesktopLocalAgentId(id))) {
      throw new Error('Agent selection is invalid.')
    }
    return await checkAgentsReadiness(agentIds as DesktopLocalAgentId[])
  })
  ipcMain.handle('desktop:sign-in-agent', async (event, agentId: unknown) => {
    assertTrustedSender(event)
    if (!isDesktopLocalAgentId(agentId)) throw new Error('Agent is invalid.')
    return await signInAgent(agentId)
  })
  ipcMain.handle('desktop:cancel-agent-sign-in', (event, agentId: unknown) => {
    assertTrustedSender(event)
    if (!isDesktopLocalAgentId(agentId)) throw new Error('Agent is invalid.')
    cancelAgentSignIn(agentId)
  })
  ipcMain.handle('desktop:set-agent-api-key', async (event, input: unknown) => {
    assertTrustedSender(event)
    if (
      !isRecord(input) ||
      !isDesktopLocalAgentId(input.agentId) ||
      typeof input.envName !== 'string' ||
      !agentApiKeyEnvNames(input.agentId).includes(input.envName) ||
      typeof input.value !== 'string'
    ) {
      throw new Error('API key input is invalid.')
    }
    if (!agentApiKeys) throw new Error('API key storage is not ready.')
    await agentApiKeys.set(input.envName, input.value)
    // Harnesses get the key when they are next spawned; restart an idle runtime now.
    void restartIdleAgentRuntime().catch((error) =>
      console.error('[agent-api-keys] runtime restart failed', error)
    )
    // The CLI lists its models with this key too.
    void refreshAgentCliModels().catch((error) =>
      console.error('[agent-api-keys] model refresh failed', error)
    )
    return await checkAgentsReadiness([input.agentId])
  })
  ipcMain.handle('desktop:get-harness-unifier-status', (event) => {
    assertTrustedSender(event)
    if (!harnessUnifierController) {
      throw new Error('Harness unifier is not ready.')
    }
    return harnessUnifierController.status()
  })
  ipcMain.handle('desktop:sync-harness-unifier', async (event) => {
    assertTrustedSender(event)
    if (!harnessUnifierController) {
      throw new Error('Harness unifier is not ready.')
    }
    const synced = await triggerHarnessUnification('manual-sync')
    return synced ?? harnessUnifierController.status()
  })
  ipcMain.handle('desktop:get-driver-preference', (event) => {
    assertTrustedSender(event)
    if (!driverPreferenceController) {
      throw new Error('Desktop Driver preference is not ready.')
    }
    return driverPreferenceController.status()
  })
  ipcMain.handle(
    'desktop:select-driver-preference',
    async (event, driverId: unknown) => {
      assertTrustedSender(event)
      if (
        driverId !== 'codex' &&
        driverId !== 'opencode' &&
        driverId !== 'claude'
      ) {
        throw new Error('Desktop Driver selection is invalid.')
      }
      return await selectDriverPreference(driverId)
    }
  )
  ipcMain.handle('desktop:get-codex-auth-status', async (event) => {
    assertTrustedSender(event)
    return await publicCodexAuthStatus()
  })
  ipcMain.handle('desktop:get-opencode-access-status', (event) => {
    assertTrustedSender(event)
    return publicOpenCodeAccessStatus()
  })
  ipcMain.handle('desktop:start-opencode-login', async (event) => {
    assertTrustedSender(event)
    const preference = driverPreferenceController
    const controller = openCodeAccessController
    if (!preference || !controller) {
      throw new Error('OpenCode GitHub Copilot login is unavailable.')
    }
    return await preference.runExclusive(async () => {
      if (
        openCodeAccessController !== controller ||
        selectedAgentRuntime?.driverId !== 'opencode'
      ) {
        throw new Error('OpenCode GitHub Copilot login is unavailable.')
      }
      return await controller.start()
    })
  })
  ipcMain.handle('desktop:cancel-opencode-login', async (event) => {
    assertTrustedSender(event)
    if (!openCodeAccessController) {
      throw new Error('OpenCode GitHub Copilot login is unavailable.')
    }
    return await openCodeAccessController.cancel()
  })
  ipcMain.handle('desktop:open-opencode-login', async (event) => {
    assertTrustedSender(event)
    const status = openCodeAccessController?.status()
    if (
      status?.state !== 'waiting' ||
      !isDesktopOpenCodeDeviceVerificationUrl(status.verificationUrl)
    ) {
      throw new Error('OpenCode GitHub Copilot login is not waiting.')
    }
    await shell.openExternal(status.verificationUrl)
  })
  ipcMain.handle('desktop:disconnect-opencode', async (event) => {
    assertTrustedSender(event)
    const preference = driverPreferenceController
    const controller = openCodeAccessController
    if (!preference || !controller) {
      throw new Error('OpenCode GitHub Copilot access is unavailable.')
    }
    return await preference.runExclusive(async () => {
      if (
        openCodeAccessController !== controller ||
        selectedAgentRuntime?.driverId !== 'opencode'
      ) {
        throw new Error('OpenCode GitHub Copilot access is unavailable.')
      }
      return await controller.disconnect((token) =>
        applySelectedOpenCodeCredential(controller, token)
      )
    })
  })
  ipcMain.handle(
    'desktop:save-codex-api-key',
    async (event, value: unknown) => {
      assertTrustedSender(event)
      if (!codexCredentialManager || !isDesktopCodexApiKeyInput(value)) {
        throw new Error('Codex API key input is invalid.')
      }
      await codexCredentialManager.saveApiKey(value)
      if (codexAccountManager) {
        await syncManagedProfilesIntoRuntime()
      } else {
        await restartAgentRuntimeForCodexCredential()
      }
      publishCodexAuthStatus()
      return await publicCodexAuthStatus()
    }
  )
  ipcMain.handle('desktop:clear-codex-api-key', async (event) => {
    assertTrustedSender(event)
    await codexCredentialManager?.clear()
    if (codexAccountManager) {
      await syncManagedProfilesIntoRuntime()
    } else {
      await restartAgentRuntimeForCodexCredential()
    }
    publishCodexAuthStatus()
    return await publicCodexAuthStatus()
  })
  ipcMain.handle('desktop:start-codex-device-login', async (event) => {
    assertTrustedSender(event)
    const manager = requireCodexAccountManager()
    if (!driverPreferenceController) {
      throw new Error('Desktop Driver preference is not ready.')
    }
    return await driverPreferenceController.runExclusive(async () => {
      ensureNoCodexAccountLogin(manager)
      await ensureNoActiveAgentTurns()
      await stopCodexAccountRuntime()
      try {
        await manager.startAdd()
        completeCodexAccountLogin(manager)
        publishCodexAuthStatus()
        return await publicCodexAuthStatus()
      } catch (error) {
        await restartCodexAccountRuntime()
        throw error
      }
    })
  })
  ipcMain.handle('desktop:cancel-codex-device-login', async (event) => {
    assertTrustedSender(event)
    const manager = requireCodexAccountManager()
    if (!driverPreferenceController) {
      throw new Error('Desktop Driver preference is not ready.')
    }
    return await driverPreferenceController.runExclusive(async () => {
      await manager.cancelLogin()
      await restartCodexAccountRuntime()
      return await publicCodexAuthStatus()
    })
  })
  ipcMain.handle('desktop:copy-codex-device-login', async (event) => {
    assertTrustedSender(event)
    clipboard.writeText(requireActiveCodexLoginUrl())
  })
  ipcMain.handle(
    'desktop:popup-codex-device-login-browsers',
    async (event) => {
      assertTrustedSender(event)
      const url = requireActiveCodexLoginUrl()
      const window = BrowserWindow.fromWebContents(event.sender)
      const browsers = await listDesktopLoginBrowsers()
      Menu.buildFromTemplate([
        {
          label: 'Copy login link',
          click: () => clipboard.writeText(url)
        },
        { type: 'separator' },
        ...browsers.map((browser) => ({
          label: `Open in ${browser.name}`,
          click: () => openUrlInLoginBrowser(url, browser)
        })),
        ...(browsers.length > 0 ? [{ type: 'separator' as const }] : []),
        {
          label: 'Open in system default browser',
          click: () => {
            void shell.openExternal(url)
          }
        }
      ]).popup({ window: window ?? undefined })
    }
  )
  ipcMain.handle(
    'desktop:reauth-codex-account',
    async (event, accountRef: unknown) => {
      assertTrustedSender(event)
      const manager = requireCodexAccountManager()
      const ref = codexAccountRef(accountRef)
      if (!driverPreferenceController) {
        throw new Error('Desktop Driver preference is not ready.')
      }
      return await driverPreferenceController.runExclusive(async () => {
        ensureNoCodexAccountLogin(manager)
        await ensureNoActiveAgentTurns()
        await stopCodexAccountRuntime()
        try {
          await manager.startReauth(ref)
          completeCodexAccountLogin(manager)
          publishCodexAuthStatus()
          return await publicCodexAuthStatus()
        } catch (error) {
          await restartCodexAccountRuntime()
          throw error
        }
      })
    }
  )
  ipcMain.handle(
    'desktop:set-default-codex-account',
    async (event, accountRef: unknown) => {
      assertTrustedSender(event)
      await requireCodexAccountManager().setDefault(codexAccountRef(accountRef))
      publishCodexAuthStatus()
      return await publicCodexAuthStatus()
    }
  )
  ipcMain.handle(
    'desktop:remove-codex-account',
    async (event, accountRef: unknown) => {
      assertTrustedSender(event)
      const manager = requireCodexAccountManager()
      const ref = codexAccountRef(accountRef)
      if (!driverPreferenceController) {
        throw new Error('Desktop Driver preference is not ready.')
      }
      return await driverPreferenceController.runExclusive(async () => {
        ensureNoCodexAccountLogin(manager)
        await ensureNoActiveAgentTurns()
        await ensureCodexAccountUnused(ref)
        await stopCodexAccountRuntime()
        await manager.remove(ref)
        await restartCodexAccountRuntime()
        return await publicCodexAuthStatus()
      })
    }
  )

  registerCopilotAccountIpc({
    ipcMain,
    assertTrustedSender,
    manager: () => copilotAccountManager,
    applyAccountsChange: async () => {
      if (!desktopWorkspaceController) return
      const workspace = await desktopWorkspaceController.getStatus()
      await replaceAgentRuntimeProjects(
        workspace.projects.map((project) => ({
          projectId: project.projectId,
          root: project.root
        }))
      )
    }
  })

  ipcMain.handle('desktop:get-claude-auth-status', (event) => {
    assertTrustedSender(event)
    return publicClaudeAuthStatus()
  })
  ipcMain.handle('desktop:get-claude-usage', async (event) => {
    assertTrustedSender(event)
    const account = publicClaudeAuthStatus().accounts.find(account => account.kind === 'localCli')
    if (!account?.email) throw new Error('Local Claude CLI unavailable.')
    return (await requireAppServerClient()).request('usage/claude', { expectedEmail: account.email })
  })
  ipcMain.handle(
    'desktop:add-claude-account',
    async (event, value: unknown) => {
      assertTrustedSender(event)
      const manager = requireClaudeAccountManager()
      const input = claudeAddAccountInput(value)
      const status = await manager.add(input)
      publishClaudeAuthStatus()
      await applyClaudeAccountsChange()
      return status
    }
  )
  ipcMain.handle(
    'desktop:remove-claude-account',
    async (event, accountRef: unknown) => {
      assertTrustedSender(event)
      const status = await requireClaudeAccountManager().remove(
        claudeAccountRef(accountRef)
      )
      publishClaudeAuthStatus()
      await applyClaudeAccountsChange()
      return status
    }
  )
  ipcMain.handle(
    'desktop:set-default-claude-account',
    async (event, accountRef: unknown) => {
      assertTrustedSender(event)
      const status = await requireClaudeAccountManager().setDefault(
        claudeAccountRef(accountRef)
      )
      publishClaudeAuthStatus()
      return status
    }
  )
  ipcMain.handle('desktop:start-claude-oauth-login', async (event) => {
    assertTrustedSender(event)
    const status = await requireClaudeAccountManager().startOAuthLogin()
    publishClaudeAuthStatus()
    if (status.login.state === 'waiting') {
      void shell.openExternal(status.login.verificationUrl)
    }
    return status
  })
  ipcMain.handle(
    'desktop:submit-claude-oauth-code',
    async (event, code: unknown) => {
      assertTrustedSender(event)
      if (typeof code !== 'string' || !code.trim()) {
        throw new Error('Authorization code is required.')
      }
      const status = await requireClaudeAccountManager().submitOAuthCode(code)
      publishClaudeAuthStatus()
      await applyClaudeAccountsChange()
      return status
    }
  )
  ipcMain.handle('desktop:cancel-claude-oauth-login', async (event) => {
    assertTrustedSender(event)
    const status = await requireClaudeAccountManager().cancelOAuthLogin()
    publishClaudeAuthStatus()
    return status
  })
  ipcMain.handle('desktop:open-claude-oauth-login', async (event) => {
    assertTrustedSender(event)
    await shell.openExternal(requireActiveClaudeLoginUrl())
  })

  ipcMain.handle('desktop:agent-protocol-availability', async (event) => {
    assertTrustedSender(event)
    agentProtocolAvailabilityProbe ??= probeAgentProtocolAvailability()
    return await agentProtocolAvailabilityProbe
  })

  ipcMain.handle('desktop:restart-agent-protocol', async (event) => {
    assertTrustedSender(event)
    rotateAgentProtocolConnection()
    // The renderer asked for this restart and reconnects on its own.
    restartedAgentProtocolSubscriptions.clear()
    agentProtocolAvailabilityProbe = null
    const restart = restartAgentRuntime()
    agentRuntimeStart = restart
    const status = await restart
    if (status.state === 'running') resumeMobileCompanion()
    const availability =
      status.state === 'running'
        ? await probeAgentProtocolAvailability()
        : unavailableDesktopAgentProtocol(
            status.state === 'failed'
              ? status.message
              : 'The local agent runtime did not restart.'
          )
    agentProtocolAvailabilityProbe = Promise.resolve(availability)
    return availability
  })

  ipcMain.handle(
    'desktop:agent-protocol-send',
    async (event, envelope: unknown) => {
      assertTrustedSender(event)
      if (!isAgentProtocolClientEnvelope(envelope)) {
        throw new Error('Invalid Agent Protocol client envelope.')
      }
      // bots (W4): the daemon turns thread/start's `botId` into the bot's digest
      // and ai-memory env; the renderer never chooses that env itself.
      if (envelope.method === 'thread/start' && isRecord(envelope.params)) {
        const { aiMemoryEnv: _rendererEnv, ...params } = envelope.params
        return await sendGatedAgentProtocolEnvelope({ ...envelope, params })
      }
      return await sendGatedAgentProtocolEnvelope(envelope)
    }
  )

  ipcMain.handle(
    'desktop:agent-protocol-subscribe',
    async (
      event,
      input: {
        subscriptionId?: unknown
        threadId?: unknown
        cursor?: unknown
      }
    ) => {
      assertTrustedSender(event)
      const subscriptionId = boundedString(input.subscriptionId, 128)
      const threadId = boundedString(input.threadId, 256)
      const cursor =
        input.cursor === undefined ? undefined : boundedString(input.cursor, 64)
      const client = await requireAgentRuntime()
      agentProtocolSubscriptions.get(subscriptionId)?.controller.abort()
      const controller = new AbortController()
      const target = event.sender
      const entry = { controller, target }
      agentProtocolSubscriptions.set(subscriptionId, entry)
      registerSubscriptionOwnerCleanup(target)
      void client
        .watchEvents({
          threadId,
          ...(cursor ? { cursor } : {}),
          signal: controller.signal,
          onEvents({ cursor: batchCursor, events }) {
            if (!target.isDestroyed()) {
              target.send('desktop:agent-protocol-event', {
                subscriptionId,
                notification: {
                  jsonrpc: '2.0',
                  method: 'events/batch',
                  params: { cursor: batchCursor, events }
                }
              })
            }
          }
        })
        .then(() => {
          // The runtime restarted or the daemon went away: the renderer re-reads
          // the thread and resubscribes once the runtime is back.
          if (!controller.signal.aborted && !target.isDestroyed()) {
            target.send('desktop:agent-protocol-event', {
              subscriptionId,
              ended: 'runtime-restarted'
            })
          }
        })
        .catch((error) => {
          if (!controller.signal.aborted && !target.isDestroyed()) {
            target.send('desktop:agent-protocol-event', {
              subscriptionId,
              error:
                error instanceof Error
                  ? error.message
                  : 'Agent Protocol event stream failed.'
            })
          }
        })
        .finally(() => {
          if (agentProtocolSubscriptions.get(subscriptionId) === entry) {
            agentProtocolSubscriptions.delete(subscriptionId)
          }
        })
    }
  )

  ipcMain.handle(
    'desktop:agent-protocol-unsubscribe',
    (event, subscriptionId: unknown) => {
      assertTrustedSender(event)
      const id = boundedString(subscriptionId, 128)
      agentProtocolSubscriptions.get(id)?.controller.abort()
      agentProtocolSubscriptions.delete(id)
    }
  )

  ipcMain.handle('desktop:open-login', async (event) => {
    assertTrustedSender(event)
    if (!nativeAuth) throw new Error('Desktop auth is not ready.')
    await shell.openExternal(await nativeAuth.prepareLoginUrl())
  })

  ipcMain.handle('desktop:get-auth-status', (event) => {
    assertTrustedSender(event)
    if (!nativeAuth) {
      return {
        state: 'unavailable',
        user: null,
        message: 'Desktop sign-in is disabled in this build.'
      }
    }
    return nativeAuth.getStatus()
  })

  ipcMain.handle('desktop:sign-out', async (event) => {
    assertTrustedSender(event)
    await nativeAuth?.signOut()
  })

  ipcMain.handle('desktop:get-workspace-status', async (event) => {
    assertTrustedSender(event)
    if (!desktopWorkspaceController) {
      throw new Error('Desktop workspace is not ready.')
    }
    return await desktopWorkspaceController.getStatus()
  })

  ipcMain.handle('desktop:refresh-workspace', async (event) => {
    assertTrustedSender(event)
    if (!desktopWorkspaceController) {
      throw new Error('Desktop workspace is not ready.')
    }
    return await desktopWorkspaceController.refresh()
  })

  ipcMain.handle(
    'desktop:select-workspace',
    async (event, projectId: unknown) => {
      assertTrustedSender(event)
      if (
        !desktopWorkspaceController ||
        typeof projectId !== 'string' ||
        !/^[a-z0-9][a-z0-9-]{0,63}$/.test(projectId)
      ) {
        throw new Error('Desktop project selection is invalid.')
      }
      await cloudProjectController?.selectProject(null).catch(() => undefined)
      return await desktopWorkspaceController.select(projectId)
    }
  )

  ipcMain.handle(
    'desktop:workspace-reveal-in-finder',
    async (event, input: unknown) => {
      assertTrustedSender(event)
      if (!desktopWorkspaceController) {
        throw new Error('Desktop workspace is not ready.')
      }
      const opts = isRecord(input) ? input : {}
      const targetPath = await desktopWorkspaceController.resolvePathForReveal({
        projectId:
          typeof opts.projectId === 'string' ? opts.projectId : undefined,
        relativePath:
          typeof opts.relativePath === 'string' ? opts.relativePath : undefined,
      })
      shell.showItemInFolder(targetPath)
    }
  )

  ipcMain.handle('desktop:reveal-chat-file', (event, target: unknown) => {
    assertTrustedSender(event)
    if (typeof target !== 'string' || !path.isAbsolute(target)) throw new Error('Expected an absolute path.')
    shell.showItemInFolder(target)
  })
  ipcMain.handle('desktop:chat-thumbnail', async (event, target: unknown) => {
    assertTrustedSender(event)
    if (typeof target !== 'string' || !path.isAbsolute(target) || !/\.(png|jpe?g|gif|webp)$/i.test(target)) return null
    const image = nativeImage.createFromPath(target)
    if (image.isEmpty()) return null
    const size = image.getSize()
    return image.resize({ width: Math.max(1, Math.round(size.width * Math.min(1, 512 / Math.max(size.width, size.height)))) }).toDataURL()
  })

  ipcMain.handle('desktop:start-workspace-preview', async (event) => {
    assertTrustedSender(event)
    if (!desktopWorkspaceController) {
      throw new Error('Desktop workspace is not ready.')
    }
    return await desktopWorkspaceController.startPreview()
  })

  ipcMain.handle('desktop:stop-workspace-preview', async (event) => {
    assertTrustedSender(event)
    if (!desktopWorkspaceController) {
      throw new Error('Desktop workspace is not ready.')
    }
    return await desktopWorkspaceController.stopPreview()
  })

  ipcMain.handle('desktop:get-update-status', (event) => {
    assertTrustedSender(event)
    if (!desktopUpdater) throw new Error('Desktop updater is not ready.')
    return desktopUpdater.status()
  })

  ipcMain.handle('desktop:check-for-update', async (event) => {
    assertTrustedSender(event)
    if (!desktopUpdater) throw new Error('Desktop updater is not ready.')
    return desktopUpdater.check()
  })

  ipcMain.handle('desktop:download-update', async (event) => {
    assertTrustedSender(event)
    if (!desktopUpdater) throw new Error('Desktop updater is not ready.')
    return desktopUpdater.download()
  })

  ipcMain.handle('desktop:install-update', async (event) => {
    assertTrustedSender(event)
    if (!desktopUpdater) throw new Error('Desktop updater is not ready.')
    return desktopUpdater.install()
  })

  ipcMain.handle('desktop:get-file-access-prompted', (event) => {
    assertTrustedSender(event)
    return fileAccessPrompted
  })

  ipcMain.handle('desktop:open-full-disk-access-settings', async (event) => {
    assertTrustedSender(event)
    if (process.platform === 'darwin') {
      await shell.openExternal(FULL_DISK_ACCESS_SETTINGS_URL)
    }
  })

  // --- bot teams: run by the daemon, which validates every payload ---
  const relayToDaemon = <M extends 'orchestration/snapshot' | 'orchestration/handoff' | 'orchestration/record-lineage' | 'orchestration/post-to-team' | 'orchestration/add-bots' | 'orchestration/stop-party'>(
    channel: string,
    method: M
  ) =>
    ipcMain.handle(channel, async (event, input: unknown) => {
      assertTrustedSender(event)
      if (method !== 'orchestration/snapshot' && !isRecord(input)) throw new Error('Invalid orchestration request.')
      return await (await requireAppServerClient()).request(method, (input ?? {}) as never)
    })
  relayToDaemon('desktop:orchestration-get-snapshot', 'orchestration/snapshot')
  relayToDaemon('desktop:orchestration-handoff', 'orchestration/handoff')
  relayToDaemon('desktop:orchestration-record-lineage', 'orchestration/record-lineage')
  relayToDaemon('desktop:orchestration-post-to-team', 'orchestration/post-to-team')
  relayToDaemon('desktop:orchestration-add-bots', 'orchestration/add-bots')
  relayToDaemon('desktop:orchestration-stop-party', 'orchestration/stop-party')
  // A pending message can be delivered while the user decides, so a failure here
  // is expected: it comes back as `{ ok: false, message }` (preload rethrows it)
  // instead of an unhandled handler error in main.
  const relayPendingMessageAction = (
    channel: string,
    method: 'orchestration/steer-pending-message' | 'orchestration/drop-pending-message'
  ) =>
    ipcMain.handle(channel, async (event, input: unknown) => {
      assertTrustedSender(event)
      if (!isRecord(input)) throw new Error('Invalid orchestration request.')
      try {
        await (await requireAppServerClient()).request(method, input as never)
        return { ok: true }
      } catch (error) {
        return { ok: false, message: error instanceof Error ? error.message : String(error) }
      }
    })
  relayPendingMessageAction('desktop:orchestration-steer-pending-message', 'orchestration/steer-pending-message')
  relayPendingMessageAction('desktop:orchestration-drop-pending-message', 'orchestration/drop-pending-message')

  ipcMain.handle('desktop:mobile-companion-get-status', (event) => {
    assertTrustedSender(event)
    if (!mobileCompanionServer) throw new Error('Mobile companion is unavailable.')
    return mobileCompanionServer.getStatus()
  })
  ipcMain.handle('desktop:mobile-companion-create-offer', async (event) => {
    assertTrustedSender(event)
    if (!mobileCompanionServer) throw new Error('Mobile companion is unavailable.')
    await mobileCompanionServer.createPairingOffer()
    return mobileCompanionServer.getStatus()
  })
  ipcMain.handle('desktop:mobile-companion-remove-device', async (event, deviceId: unknown) => {
    assertTrustedSender(event)
    if (!mobileCompanionServer || typeof deviceId !== 'string') {
      throw new Error('Mobile device removal is invalid.')
    }
    await mobileCompanionServer.removeDevice(deviceId)
    return mobileCompanionServer.getStatus()
  })
  ipcMain.handle('desktop:workspace-git-status', async (event, projectId: unknown) => {
    assertTrustedSender(event)
    if (
      cloudProjectController &&
      typeof projectId === 'string' &&
      cloudProjectController
        .status()
        .projects.some((p) => p.projectId === projectId)
    ) {
      return await cloudProjectController.gitStatus(projectId)
    }
    if (!desktopWorkspaceController) {
      throw new Error('Desktop workspace is not ready.')
    }
    const workspace = await desktopWorkspaceController.getStatus()
    const requestedId = typeof projectId === 'string' ? projectId : workspace.projectId
    const root =
      workspace.projects.find((p) => p.projectId === requestedId)?.root ??
      workspace.root
    return await inspectGitStatus(root)
  })

  ipcMain.handle('desktop:cloud-projects-status', (event) => {
    assertTrustedSender(event)
    return (
      cloudProjectController?.status() ?? {
        available: false,
        signedIn: false,
        loading: false,
        projects: [],
        activeCloudProjectId: null,
        sandboxState: 'absent',
        preview: { status: 'stopped' },
        files: [],
        filesTruncated: false,
        error: null,
      }
    )
  })

  ipcMain.handle('desktop:cloud-projects-refresh', async (event) => {
    assertTrustedSender(event)
    if (!cloudProjectController) {
      throw new Error('Cloud project controller is not ready.')
    }
    return await cloudProjectController.refresh()
  })

  ipcMain.handle(
    'desktop:cloud-projects-create',
    async (event, input: unknown) => {
      assertTrustedSender(event)
      if (!cloudProjectController) {
        throw new Error('Cloud project controller is not ready.')
      }
      const title =
        isRecord(input) && typeof input.title === 'string'
          ? input.title
          : undefined
      return await cloudProjectController.createProject({ title })
    }
  )

  ipcMain.handle(
    'desktop:cloud-projects-remove',
    async (event, projectId: unknown) => {
      assertTrustedSender(event)
      if (!cloudProjectController || typeof projectId !== 'string') {
        throw new Error('Invalid Cloud project id.')
      }
      return await cloudProjectController.deleteProject(projectId)
    }
  )

  ipcMain.handle(
    'desktop:cloud-projects-select',
    async (event, projectId: unknown) => {
      assertTrustedSender(event)
      if (!cloudProjectController) {
        throw new Error('Cloud project controller is not ready.')
      }
      if (projectId !== null && typeof projectId !== 'string') {
        throw new Error('Invalid Cloud project selection.')
      }
      return await cloudProjectController.selectProject(projectId)
    }
  )

  ipcMain.handle(
    'desktop:cloud-projects-start-preview',
    async (event, projectId: unknown) => {
      assertTrustedSender(event)
      if (!cloudProjectController) {
        throw new Error('Cloud project controller is not ready.')
      }
      return await cloudProjectController.startPreview(
        typeof projectId === 'string' ? projectId : undefined
      )
    }
  )

  ipcMain.handle(
    'desktop:cloud-projects-stop-preview',
    (event, projectId: unknown) => {
      assertTrustedSender(event)
      if (!cloudProjectController) {
        throw new Error('Cloud project controller is not ready.')
      }
      return cloudProjectController.stopPreview(
        typeof projectId === 'string' ? projectId : undefined
      )
    }
  )

  ipcMain.handle('desktop:cloud-agent-protocol-availability', async (event) => {
    assertTrustedSender(event)
    if (!cloudProjectController) {
      return unavailableDesktopAgentProtocol(
        'Cloud Sandbox projects are unavailable.'
      )
    }
    const result = await cloudProjectController.availability()
    return result.available
      ? { available: true as const }
      : unavailableDesktopAgentProtocol(result.message)
  })

  ipcMain.handle('desktop:cloud-agent-protocol-restart', async (event) => {
    assertTrustedSender(event)
    if (!cloudProjectController) {
      return unavailableDesktopAgentProtocol(
        'Cloud Sandbox projects are unavailable.'
      )
    }
    const result = await cloudProjectController.restartProtocol()
    return result.available
      ? { available: true as const }
      : unavailableDesktopAgentProtocol(result.message)
  })

  ipcMain.handle(
    'desktop:cloud-agent-protocol-send',
    async (event, envelope: unknown) => {
      assertTrustedSender(event)
      if (!cloudProjectController) {
        throw new Error('Cloud Agent Protocol is not configured.')
      }
      if (!isAgentProtocolClientEnvelope(envelope)) {
        throw new Error('Agent Protocol client envelope is invalid.')
      }
      return await cloudProjectController.sendAgentProtocolEnvelope(envelope)
    }
  )

  ipcMain.handle(
    'desktop:cloud-agent-protocol-subscribe',
    async (
      event,
      input: {
        subscriptionId?: unknown
        threadId?: unknown
        cursor?: unknown
      }
    ) => {
      assertTrustedSender(event)
      if (!cloudProjectController) {
        throw new Error('Cloud Agent Protocol is not configured.')
      }
      const subscriptionId = boundedString(input.subscriptionId, 128)
      const threadId = boundedString(input.threadId, 256)
      const cursor =
        input.cursor === undefined ? undefined : boundedString(input.cursor, 64)
      cloudAgentProtocolSubscriptions.get(subscriptionId)?.controller.abort()
      const controller = new AbortController()
      const target = event.sender
      const entry = { controller, target }
      cloudAgentProtocolSubscriptions.set(subscriptionId, entry)
      registerSubscriptionOwnerCleanup(target)
      void cloudProjectController
        .pumpAgentProtocolEvents({
          threadId,
          cursor,
          signal: controller.signal,
          onNotification(notification) {
            if (!target.isDestroyed()) {
              target.send('desktop:cloud-agent-protocol-event', {
                subscriptionId,
                notification,
              })
            }
          },
        })
        .catch((error) => {
          if (!controller.signal.aborted && !target.isDestroyed()) {
            target.send('desktop:cloud-agent-protocol-event', {
              subscriptionId,
              error:
                error instanceof Error
                  ? error.message
                  : 'Cloud Agent Protocol event stream failed.',
            })
          }
        })
        .finally(() => {
          if (cloudAgentProtocolSubscriptions.get(subscriptionId) === entry) {
            cloudAgentProtocolSubscriptions.delete(subscriptionId)
          }
        })
    }
  )

  ipcMain.handle(
    'desktop:cloud-agent-protocol-unsubscribe',
    (event, subscriptionId: unknown) => {
      assertTrustedSender(event)
      const id = boundedString(subscriptionId, 128)
      cloudAgentProtocolSubscriptions.get(id)?.controller.abort()
      cloudAgentProtocolSubscriptions.delete(id)
    }
  )

  // --- bots + memory (W4): served by the daemon, which validates every payload ---
  const daemonRequest: AppServerClient['request'] = async (method, params) =>
    (await requireAppServerClient()).request(method, params)
  ipcMain.handle('desktop:bots-snapshot', async (event) => {
    assertTrustedSender(event)
    return rendererBotsSnapshot(await daemonRequest('bot/list', {}))
  })
  ipcMain.handle('desktop:bots-templates', async (event) => {
    assertTrustedSender(event)
    return await daemonRequest('bot/templates', {})
  })
  ipcMain.handle('desktop:bots-get', async (event, botId: unknown) => {
    assertTrustedSender(event)
    return await daemonRequest('bot/get', { botId: botId as string })
  })
  ipcMain.handle('desktop:bots-create', async (event, input: unknown) => {
    assertTrustedSender(event)
    if (!isRecord(input)) throw new Error('Invalid bot.')
    return await createUserBot(input)
  })
  ipcMain.handle('desktop:bots-update', async (event, botId: unknown, patch: unknown) => {
    assertTrustedSender(event)
    return await daemonRequest('bot/update', { botId: botId as string, patch: patch as never })
  })
  ipcMain.handle('desktop:bots-delete', async (event, botId: unknown) => {
    assertTrustedSender(event)
    return await daemonRequest('bot/delete', { botId: botId as string })
  })
  ipcMain.handle('desktop:bots-ensure-project', async (event, botId: unknown) => {
    assertTrustedSender(event)
    if (typeof botId !== 'string') throw new Error('Invalid bot id.')
    return await ensureBotProject(botId)
  })
  ipcMain.handle('desktop:bots-forget-threads', async (event, threadIds: unknown) => {
    assertTrustedSender(event)
    await daemonRequest('bot/forget-threads', { threadIds: threadIds as string[] })
  })
  ipcMain.handle('desktop:schedule-list', event => {
    assertTrustedSender(event)
    return daemonRequest('schedule/list', {})
  })
  ipcMain.handle('desktop:schedule-save', (event, draft: unknown) => {
    assertTrustedSender(event)
    if (!isRecord(draft)) throw new Error('Invalid schedule.')
    return daemonRequest('schedule/save', draft as import('./shared/schedules').MessageDraft)
  })
  ipcMain.handle('desktop:schedule-remove', (event, id: string) => {
    assertTrustedSender(event)
    return daemonRequest('schedule/remove', { id })
  })
  ipcMain.handle('desktop:sidebar-get', async (event) => {
    assertTrustedSender(event)
    return await daemonRequest('sidebar/get', {})
  })
  ipcMain.handle('desktop:sidebar-update', async (event, patch: unknown) => {
    assertTrustedSender(event)
    if (!isRecord(patch)) throw new Error('Invalid sidebar update.')
    // The daemon tells every client (this window included) through sidebar/changed,
    // and ends the team of a leader chat this archives.
    return await daemonRequest('sidebar/update', { patch })
  })
  ipcMain.handle('desktop:bots-start-chat', async (event, input: unknown) => {
    assertTrustedSender(event)
    if (!isRecord(input) || typeof input.botId !== 'string') {
      throw new Error('Invalid start-chat request.')
    }
    return await startBotChat(input.botId, `bot-chat-${randomUUID()}`)
  })
  ipcMain.handle('desktop:memory-read', async (event, target: unknown) => {
    assertTrustedSender(event)
    return await daemonRequest('memory/read', { target: target as never })
  })
  ipcMain.handle('desktop:memory-edit', async (event, target: unknown, operations: unknown) => {
    assertTrustedSender(event)
    return await daemonRequest('memory/edit', { target: target as never, operations: operations as never })
  })
  ipcMain.handle('desktop:memory-undo', async (event, eventId: unknown) => {
    assertTrustedSender(event)
    return await daemonRequest('memory/undo', { eventId: eventId as string })
  })
  ipcMain.handle('desktop:memory-events', async (event, filter: unknown) => {
    assertTrustedSender(event)
    return await daemonRequest('memory/events', { filter: (isRecord(filter) ? filter : {}) as never })
  })
  // --- end bots + memory ---

  // --- approval rules, cross-harness review, thread recaps: served by the daemon ---
  ipcMain.handle('desktop:approval-rules-list', async (event) => {
    assertTrustedSender(event)
    return await daemonRequest('approval-rules/list', {})
  })
  ipcMain.handle('desktop:approval-rules-remove', async (event, ruleId: unknown) => {
    assertTrustedSender(event)
    if (typeof ruleId !== 'string' || !ruleId) throw new Error('Invalid approval rule id.')
    return await daemonRequest('approval-rules/remove', { ruleId })
  })
  ipcMain.handle('desktop:review-run', async (event, request: unknown) => {
    assertTrustedSender(event)
    if (!isRecord(request) || typeof request.projectRoot !== 'string') {
      throw new Error('Invalid review request.')
    }
    const projectRoot = request.projectRoot
    const project = (await currentDesktopProjects()).find((p) => p.root === projectRoot)
    if (!project) throw new Error('The project to review is not open.')
    return await daemonRequest('review/run', {
      ...request,
      projectId: project.projectId,
      projectRoot: project.root,
    } as never)
  })
  ipcMain.handle('desktop:thread-recap-get-snapshot', async (event) => {
    assertTrustedSender(event)
    return await daemonRequest('thread-recap/snapshot', {})
  })
  ipcMain.handle('desktop:thread-recap-sync', async (event, requests: unknown) => {
    assertTrustedSender(event)
    if (!Array.isArray(requests)) throw new Error('Invalid thread recap sync payload.')
    return await daemonRequest('thread-recap/sync', { requests })
  })
}

async function bootstrap() {
  if (!registerDeepLinkHandling()) return
  await app.whenReady()
  const desktopEnvironment = loadDesktopEnvironment({
    appPath: app.getAppPath(),
    env: process.env,
    isPackaged: app.isPackaged,
    resourcesPath: process.resourcesPath
  })
  desktopLoginEnabled = desktopEnvironment.loginEnabled
  productBffUrl = desktopEnvironment.productBffUrl
  noopHome = resolveNoopHome({ env: process.env, homePath: os.homedir() })
  if (desktopLoginEnabled) {
    nativeAuth = new DesktopNativeAuthController({
      authServiceUrl: desktopEnvironment.authServiceUrl,
      productBffUrl: desktopEnvironment.productBffUrl ?? undefined,
      callbackUrl:
        process.env.DESKTOP_AUTH_CALLBACK_URL ||
        `${DESKTOP_APP_SCHEME}://auth/callback`,
      store: new DesktopCredentialStore(
        requireNoopHome().identity.root,
        safeStorage
      )
    })
    await nativeAuth.initialize()
    if (queuedDeepLink) {
      const deepLink = queuedDeepLink
      queuedDeepLink = null
      await nativeAuth.consumeDeepLink(deepLink).catch(() => undefined)
    }
  } else {
    queuedDeepLink = null
  }
  cloudProjectController = new DesktopCloudProjectController({
    productBffUrl,
    getAccessToken: async () => (await nativeAuth?.getAccessToken()) ?? null,
    isSignedIn: () => nativeAuth?.getStatus().state === 'signedIn',
  })
  cloudProjectController.onChange((status) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('desktop:cloud-projects-changed', status)
    }
  })
  if (nativeAuth?.getStatus().state === 'signedIn') {
    void cloudProjectController.refresh().catch(() => undefined)
  }
  discoveredDeepAgents = await discoverDeepAgents()
  codexCredentialManager = new DesktopCodexCredentialManager({
    store: new DesktopCodexCredentialStore(
      requireNoopHome().accounts.codex.root,
      safeStorage
    )
  })
  agentApiKeys = new AgentApiKeyStore(requireNoopHome().config.root, safeStorage)
  vault = new VaultStore(requireNoopHome().config.root, safeStorage, () => nativeAuth?.getStatus().user?.id)
  vault.onCardsChanged = cards => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('desktop:vault-cards-changed', cards)
  }
  hostMcp = createHostMcpService()
  claudeAccountManager = new DesktopClaudeAccountManager({
    noopHome: requireNoopHome(),
    safeStorage,
    detectLocalCli: true,
    resolveBinaryPath: async () =>
      (
        await selectDesktopClaudeRuntime({
          agents: discoveredDeepAgents?.agents ?? [],
          env: process.env
        })
      )?.binary ?? null,
    onStatusChange: () => {
      publishClaudeAuthStatus()
      void applyClaudeAccountsChange()
    },
    readModels: readClaudeCliModels,
    onModelsChange: publishClaudeAuthStatus
  })
  await claudeAccountManager.initialize()
  copilotAccountManager = new DesktopCopilotAccountManager({
    noopHome: requireNoopHome(),
    safeStorage,
    resolveLocalCliBinary: () =>
      discoveredDeepAgents?.agents.find((agent) => agent.id === 'copilot')
        ?.executablePath ?? null,
    onStatusChange: (status) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send(COPILOT_AUTH_STATUS_CHANGED_CHANNEL, status)
      }
      // A new or removed account (or default) changes which model lists exist and show.
      void refreshAgentCliModels()
      if (discoveredDeepAgents && appearanceController) publishLocalAgents()
    }
  })
  await copilotAccountManager.initialize()
  connectAppServer()
  const configureOpenCode = async () => {
    const runtime = await selectDesktopOpenCodeRuntime({
      agents: discoveredDeepAgents?.agents ?? [],
      env: process.env,
      homePath: os.homedir(),
      noopUserDataPath: app.getPath('userData')
    })
    await configureSelectedOpenCodeRuntime({
      ...runtime,
      home: requireNoopHome().runtime.localDesktop.openCodeHome
    })
  }
  const configureCodex = async () => {
    await configureSelectedCodexRuntime(
      await selectDesktopCodexRuntime({
        agents: discoveredDeepAgents?.agents ?? [],
        env: process.env,
        homePath: os.homedir(),
        noopUserDataPath: app.getPath('userData')
      })
    )
  }
  const configureClaude = async () => {
    const runtime = await selectDesktopClaudeRuntime({
      agents: discoveredDeepAgents?.agents ?? [],
      env: process.env
    })
    if (!runtime) {
      throw new Error(
        'Claude Code is not installed. Install the `claude` CLI and try again.'
      )
    }
    await configureSelectedClaudeRuntime(runtime)
  }
  configureDesktopDriver = (driverId) =>
    driverId === 'opencode'
      ? configureOpenCode()
      : driverId === 'claude'
        ? configureClaude()
        : configureCodex()
  driverPreferenceController = new DesktopDriverPreferenceController({
    userDataDirectory: requireNoopHome().config.root,
    environmentOverride: process.env.NOOP_DESKTOP_AGENT_DRIVER
  })
  const installedDrivers = installedDesktopDrivers(
    discoveredDeepAgents?.agents ?? [],
    process.env
  )
  const initialDriverPreference =
    await driverPreferenceController.initialize(installedDrivers)
  appearanceController = new DesktopAppearanceController({
    userDataDirectory: requireNoopHome().config.root,
    suggestedTheme: nativeTheme.shouldUseDarkColors ? 'dark' : 'light'
  })
  const initialAppearance = await appearanceController.initialize()
  harnessOverrides = new HarnessOverridesStore(requireNoopHome().config.harnessOverrides)
  await harnessOverrides.initialize()
  applyNativeTheme(initialAppearance.theme)
  // With no supported harness installed nothing is configured: the app opens on its no-agent state.
  if (installedDrivers.has(initialDriverPreference.driverId)) {
    await configureDesktopDriver(initialDriverPreference.driverId)
  }
  const configuredAgentWorkspaceRoot =
    process.env.NOOP_DESKTOP_AGENT_PROJECT_ROOT?.trim() ||
    path.join(requireNoopHome().workspaces.root, 'local-workspace')
  desktopWorkspaceController = createDesktopWorkspaceController({
    initialRoot: configuredAgentWorkspaceRoot,
    userDataDirectory: requireNoopHome().workspaces.root,
    noopHomeRoot: requireNoopHome().root,
    preferInitialRoot: Boolean(
      process.env.NOOP_DESKTOP_AGENT_PROJECT_ROOT?.trim()
    ),
    previews: desktopWorkspacePreviews,
    onChange: publishWorkspaceStatus
  })
  const agentWorkspace = await desktopWorkspaceController.initialize()
  mobileCompanionServer = new MobileCompanionServer({
    hostKeyPath: requireNoopHome().identity.mobileCompanionHostKey,
    devicesPath: requireNoopHome().identity.mobileDevices,
    safeStorage,
    appVersion: resolveDesktopAppVersion({
      isPackaged: app.isPackaged,
      packagedVersion: app.getVersion(),
      packageDirectory: path.join(__dirname, '..')
    }),
    listProjects: async () => {
      if (!desktopWorkspaceController) return []
      return await Promise.all(
        desktopWorkspaceController
          .catalog()
          .map(async (project) => ({
            projectId: project.projectId,
            root: project.root,
            branch: (await inspectGitStatus(project.root).catch(() => null))?.branch ?? null
          }))
      )
    },
    onChange: (status) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('desktop:mobile-companion-changed', status)
      }
    }
  })
  mobileSessionBridge = new MobileSessionBridge({
    server: mobileCompanionServer,
    deps: mobileThreadDeps
  })
  await mobileCompanionServer
    .initialize()
    .catch((error) => console.error('[mobile-companion] start failed', error))
  harnessUnifierController = new DesktopHarnessUnifierController({
    noopHome: requireNoopHome(),
    homePath: os.homedir(),
    platform: process.platform,
    env: process.env,
    onChange: publishHarnessUnifier,
  })
  await harnessUnifierController.initialize()
  void triggerHarnessUnification('startup').catch(() => undefined)
  await refreshMultiAgentDrivers()
  const initialRuntimeStart = startInitialAgentRuntime({
    projects: agentWorkspace.projects
  })
  agentRuntimeStart = initialRuntimeStart
  void initialRuntimeStart
    .then((status) => {
      if (status.state === 'running') resumeMobileCompanion()
    })
    .catch(() => undefined)

  registerRendererProtocol()
  desktopUpdater = createDesktopUpdaterController({
    enabled: app.isPackaged,
    updater: autoUpdater,
    drainRuntime: async () => {
      await stopDesktopRuntimeGraph()
    },
    markInstallQuit: () => {
      quitAfterRuntimeStop = true
    },
    openDownloadPage:
      process.platform === 'darwin'
        ? () => shell.openExternal('https://noop.build/download')
        : undefined
  })
  registerIpcHandlers()
  nativeUiStartPending = initialAppearance.nativeUi && !desktopWindowPresentation.background
  createMainWindow()
  if (nativeUiStartPending) void startNativeUiAtLaunch()
  if (nativeAuth) {
    let vaultOwner = nativeAuth.getStatus().user?.id
    nativeAuth.onStatusChange((status) => {
      if (status.user?.id !== vaultOwner) {
        vault.clearCards()
        desktopBrowserGuests.endVaultLogin()
        void passkeyBrowser.end()
        vaultOwner = status.user?.id
      }
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('desktop:auth-status-changed', status)
      }
      if (status.state === 'signedIn' || status.state === 'signedOut') {
        void cloudProjectController?.handleAuthStateChanged()
      }
    })
    nativeAuth.startServiceAvailabilityMonitor()
  }
  desktopUpdater.onStatusChange((status) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('desktop:update-status-changed', status)
    }
  })
  desktopUpdater.start()
  void startFileAccessPromptWatch()

  const deepLinkArg = process.argv.find((arg) =>
    arg.startsWith(`${DESKTOP_APP_SCHEME}://`)
  )
  if (deepLinkArg) {
    void maybeConsumeProtocolUrl(deepLinkArg)
  }

  app.on('activate', () => {
    if (nativeUiOwnsScreen()) return
    if (BrowserWindow.getAllWindows().length === 0) {
      createMainWindow()
    }
  })
}

async function startFileAccessPromptWatch() {
  if (process.platform !== 'darwin' || (await hasFullDiskAccess())) return
  const bundleId = app.isPackaged ? 'build.noop.desktop' : 'build.noop.desktop.dev'
  stopFileAccessPromptWatch = watchFileAccessPrompts(bundleId, () => {
    fileAccessPrompted = true
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('desktop:file-access-prompted')
    }
  })
}

function publicDesktopAgentInventory() {
  return {
    coordinator: selectedAgentRuntime
      ? {
          driverId: selectedAgentRuntime.driverId,
          source: selectedAgentRuntime.runtime.source,
          version:
            'version' in selectedAgentRuntime.runtime
              ? selectedAgentRuntime.runtime.version
              : null
        }
      : null
  }
}

void bootstrap()

// On macOS closing the last window keeps Noop (and its app-server daemon)
// running; the Dock icon opens a window again. Windows and Linux have no tray,
// so closing the last window quits Noop, which stops the daemon.
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

app.on('before-quit', (event) => {
  desktopUpdater?.stop()
  nativeAuth?.stopServiceAvailabilityMonitor()
  stopFileAccessPromptWatch?.()
  nativeUi.stop()
  if (quitAfterRuntimeStop) return

  event.preventDefault()
  // Windows go first: the renderer must not send requests over the daemon link
  // while it closes, and the app looks quit while the daemon drains.
  for (const window of BrowserWindow.getAllWindows()) window.destroy()
  runtimeStopBeforeQuit ??= stopDesktopRuntimeGraph()
    .catch(() => undefined)
    .then(() => {
      quitAfterRuntimeStop = true
      app.quit()
    })
})

async function stopDesktopRuntimeGraph() {
  await passkeyBrowser.end()
  modelCatalog.dispose()
  for (const sub of cloudAgentProtocolSubscriptions.values()) sub.controller.abort()
  cloudAgentProtocolSubscriptions.clear()
  cloudProjectController?.dispose()
  await mobileCompanionServer?.stop()
  await codexLoginController?.dispose()
  await openCodeAccessController?.dispose()
  await Promise.all([
    shutdownAppServer(),
    desktopWorkspaceController?.dispose() ?? Promise.resolve()
  ])
}

async function ensureDesktopAgentProtocolInitialized() {
  return await initializeAgentProtocolConnection({
    jsonrpc: '2.0',
    id: `main-init-${randomUUID()}`,
    method: 'initialize',
    params: {
      protocolVersion: '1',
      clientInfo: {
        name: 'noop_desktop',
        title: 'Noop Desktop',
        version: '0.1.0',
      },
    },
  })
}

/** The daemon client once Desktop's runtime configuration is running. */
async function requireAgentRuntime() {
  await agentRuntimeStart
  const status = agentRuntimeStatus
  if (status.state !== 'running') {
    throw new Error(
      status.state === 'failed'
        ? unavailableDesktopAgentProtocol(status.message).message
        : 'The local agent runtime did not start.'
    )
  }
  return await requireAppServerClient()
}

async function probeAgentProtocolAvailability() {
  try {
    await requireAgentRuntime()
    return await probeAgentProtocolAvailabilityNow()
  } catch (error) {
    return unavailableDesktopAgentProtocol(
      error instanceof Error ? error.message : String(error)
    )
  }
}

/** Main's own handshake answer, without waiting on agentRuntimeStart (the initial start calls this). */
async function probeAgentProtocolAvailabilityNow() {
  try {
    return agentProtocolAvailabilityFromInitialize(await ensureDesktopAgentProtocolInitialized())
  } catch (error) {
    return unavailableDesktopAgentProtocol(
      error instanceof Error ? error.message : String(error)
    )
  }
}

// ---- the `noop app-server` daemon ----

/**
 * How Desktop starts the daemon: this Electron binary as Node, running the
 * `noop` entry on the NOOP_HOME socket. Discovery is off: only Desktop
 * configures the runtime of a daemon it started.
 */
function appServerLaunch(): AppServerLaunch {
  const entry = app.isPackaged
    ? path.join(__dirname, 'app-server', 'noop.mjs')
    : path.join(__dirname, '..', 'bin', 'noop.mjs')
  return {
    command: process.execPath,
    args: [entry, 'app-server'],
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', NOOP_APP_SERVER_DISCOVERY: '0' }
  }
}

/**
 * Connects to the daemon (starting it detached when none answers; a CLI-started
 * one is reused) and mirrors its bot, memory and sidebar changes to the
 * window. When the daemon goes away, the same path starts a new one, configures
 * it with Desktop's last runtime config, and the renderer's streams resubscribe.
 */
function connectAppServer() {
  const home = requireNoopHome()
  appServerConnection = new AppServerConnection({
    connect: () =>
      connectOrStartAppServer({
        socketPath: home.run.appServerSocket,
        logFile: home.run.appServerLog,
        launch: appServerLaunch,
        version: NOOP_BUILD_VERSION
      }),
    onConnected: async (client, reconnect) => {
      client.on('vault/cancel-wait', ({ threadId, turnId }) => vault.cancelWaits(threadId, turnId))
      client.onClose(() => vault.cancelWaits())
      client.onVaultRequest = request => vault.request(request, {
        confirm: confirmVaultAccess,
        prepareFill: (origin, owner) => desktopBrowserGuests.prepareVaultFill(origin, owner),
        passkey: (owner, url) => passkeyBrowser.signIn(owner, url),
        passkeyBrowser: owner => passkeyBrowser.automate(owner),
        browser: owner => desktopBrowserGuests.automate(owner.input, owner.threadId, owner),
      })
      client.on('bot/changed', (snapshot) => publishBots(snapshot))
      client.on('memory/event', (memoryEvent) => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('desktop:memory-event', memoryEvent)
        }
      })
      client.on('sidebar/changed', (state) => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('desktop:sidebar-changed', state)
        }
      })
      client.on('orchestration/changed', (snapshot) => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('desktop:orchestration-changed', snapshot)
        }
      })
      client.on('thread-recap/changed', (snapshot) => {
        latestThreadRecaps = snapshot
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('desktop:thread-recap-changed', snapshot)
        }
      })
      // A thread another client started (`noop exec`, the phone, a team) joins the window's lists;
      // a bot's thread first lists the bot's folder as a project so the chat can open.
      client.on('thread/started', ({ botId }) => {
        void (botId ? ensureBotProject(botId) : Promise.resolve())
          .catch((error) => console.error('[bots] could not list the bot folder', error))
          .then(() => {
            if (mainWindow && !mainWindow.isDestroyed()) {
              mainWindow.webContents.send('desktop:thread-started')
            }
          })
      })
      client.on('mcp-servers/oauth-refreshed', ({ serverId, oauth }) => {
        void hostMcp?.oauthRefreshed(serverId, oauth).catch((error) =>
          console.error('[mcp-servers] refreshed sign-in could not be saved', error)
        )
      })
      client.on('mcp-servers/oauth-rejected', ({ serverId }) => hostMcp?.oauthRejected(serverId))
      client.on('ai-memory/changed', ({ warning }) => {
        if (appearanceController) publishAppearance(appearanceController.setMemoryWarning(warning))
      })
      publishBots(await client.request('bot/list', {}))
      latestThreadRecaps = await client.request('thread-recap/snapshot', {})
      if (!reconnect || !agentRuntimeProjects) return
      console.error('[app-server] reconnected to a new daemon; reconfiguring its runtime')
      rotateAgentProtocolConnection()
      agentProtocolAvailabilityProbe = null
      const projects = agentRuntimeProjects
      // Runs once this connection is the live one (startAgentRuntime awaits it).
      const restart = Promise.resolve().then(() => startAgentRuntime(projects, true))
      agentRuntimeStart = restart
      void restart.then((status) => {
        notifyAgentProtocolSubscriptionsRestarted()
        if (status.state === 'running') resumeMobileCompanion()
      })
    },
    onError: (error) => console.error('[app-server] reconnect failed', error)
  })
}

/**
 * App quit and update install: the daemon stops with Desktop, killed when it
 * does not stop in time, so an update never leaves the old build running (on
 * Windows it would also keep the app binary locked). Only the daemon of a
 * Desktop that connected is stopped (even while reconnecting); quitting never
 * starts one.
 */
async function shutdownAppServer() {
  const connection = appServerConnection
  appServerConnection = null
  if (!connection) return
  connection.stopReconnecting()
  await stopAppServerDaemon(requireNoopHome().run.appServerSocket, connection.connected())
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** The phone's thread watchers start again after the runtime (re)started. */
function resumeMobileCompanion() {
  void (async () => {
    await ensureDesktopAgentProtocolInitialized()
    await mobileSessionBridge?.rearm()
  })().catch((error) => console.error('[mobile-companion] re-watch failed', error))
}

async function selectDriverPreference(driverId: DesktopDriverId) {
  if (!driverPreferenceController || !configureDesktopDriver) {
    throw new Error('Desktop Driver preference is not ready.')
  }
  const controller = driverPreferenceController
  const configure = configureDesktopDriver
  return await controller.runExclusive(async () => {
    const current = controller.status()
    const status = await controller.select(driverId)
    publishDriverPreference()
    if (current.driverId === driverId) {
      return status
    }
    if (!desktopWorkspaceController) {
      throw new Error('Desktop workspace is not ready.')
    }
    const workspace = await desktopWorkspaceController.getStatus()
    rotateAgentProtocolConnection()
    await stopAgentRuntime()
    await configure(driverId)
    publishAgentInventory()
    await replaceAgentRuntimeProjects(
      workspace.projects.map((project) => ({
        projectId: project.projectId,
        root: project.root
      }))
    )
    return status
  })
}

/** The renderer's (and the phone's) path, under the driver-preference lock. */
// ---- bots + memory (W4) ----

/**
 * The runtime project a bot's chats run in (docs/design/bot-sidebar.md §4):
 * its own `<NOOP_HOME>/bots/<id>/workspace` (the daemon creates it), listed as
 * a Desktop project without switching the active one. Its threads run there
 * as `cwd`, so listing it never restarts the runtime.
 */
async function ensureBotProject(botId: string) {
  if (!desktopWorkspaceController) throw new Error('Desktop workspace is not ready.')
  const { root } = await (await requireAppServerClient()).request('bot/folder', { botId })
  const projectId = await desktopWorkspaceController.ensureProject(root)
  return { projectId, root }
}

/** Creates one of the user's bots (the bot editor, and the phone's bots.create). */
async function createUserBot(input: Record<string, unknown>) {
  // The app only creates the user's own bots.
  const { createdBy: _createdBy, temporary: _temporary, ...fields } = input
  const client = await requireAppServerClient()
  // An unnamed bot gets the first free `New bot` / `New bot N`.
  if (typeof fields.name !== 'string' || !fields.name.trim()) {
    fields.name = defaultBotName((await client.request('bot/list', {})).bots)
  }
  return await client.request('bot/create', {
    input: { ...fields, createdBy: 'user' } as never,
  })
}

/** Starts a new chat with a bot (the bot sidebar's New chat, and the phone's bots.startChat). */
async function startBotChat(botId: string, idempotencyKey: string) {
  const client = await requireAppServerClient()
  const bot = await client.request('bot/get', { botId })
  if (!bot) throw new Error(`Bot "${botId}" does not exist.`)
  // The chat runs in the bot's folder (the daemon passes it as `cwd`), so
  // listing the folder as a project never restarts the runtime.
  const { projectId } = await ensureBotProject(bot.botId)
  await ensureDesktopAgentProtocolInitialized()
  const accountRef = reviewerAccountRef(bot.harness, bot.accountRef ?? undefined)
  const res = await sendGatedAgentProtocolEnvelope({
    jsonrpc: '2.0',
    id: `bot-chat-${randomUUID()}`,
    method: 'thread/start',
    params: {
      projectId,
      ...(accountRef ? { accountRef } : {}),
      ...(bot.modelRef ? { modelRef: bot.modelRef } : {}),
      botId: bot.botId,
      idempotencyKey,
    },
  })
  if (!isRecord(res) || 'error' in res || !isRecord(res.result) || typeof res.result.threadId !== 'string') {
    const message = isRecord(res) && isRecord(res.error) ? res.error.message : undefined
    throw new Error(typeof message === 'string' ? message : 'Failed to start a chat with this bot.')
  }
  return { threadId: res.result.threadId, projectId, botId: bot.botId, harness: bot.harness, accountRef, modelRef: bot.modelRef }
}

/** The user's bot list: temporary team bots (`recruit --agent`) are not in it. */
function rendererBotsSnapshot(snapshot: BotsSnapshot) {
  return { bots: snapshot.bots.filter((bot) => !bot.temporary), problems: snapshot.problems, threadBots: snapshot.threadBots }
}

function publishBots(snapshot: BotsSnapshot) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('desktop:bots-changed', rendererBotsSnapshot(snapshot))
  }
}

// ---- host MCP servers ----

function createHostMcpService() {
  const home = requireNoopHome()
  const store = new HostMcpServerStore({ servers: home.mcp.servers, credentials: home.mcp.credentials }, safeStorage)
  return new HostMcpService({
    store,
    signIn: new McpOAuthSignIn({ store, openExternal: (url) => shell.openExternal(url) }),
    notifyDaemon: async (credentials) => {
      // Without a daemon yet, runtime/configure brings the credentials.
      if (!appServerConnection) return
      await (await requireAppServerClient()).request('mcp-servers/changed', { credentials })
    },
    publish: publishHostMcpChanged,
    discoveryOptions: async () => ({
      ...(await harnessUnifierInputs()),
      homePath: os.homedir(),
      platform: process.platform,
      env: process.env,
    }),
    spawnPath: async () => {
      const env = await harnessSpawnEnvironment()
      return env.PATH ?? env.Path ?? ''
    },
    namesForSession: async (input) =>
      (await (await requireAppServerClient()).request('mcp-servers/for-session', input)).names,
  })
}

function publishHostMcpChanged(event: HostMcpChangedEvent) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('desktop:mcp-servers-changed', event)
  }
}

/** `desktop:mcp-servers:<name>`: a HostMcpError comes back as `{ ok: false, code, message }` so the renderer can read the code. */
function registerHostMcpIpc() {
  const handle = (name: string, run: (service: HostMcpService, ...args: unknown[]) => unknown) => {
    ipcMain.handle(`desktop:mcp-servers:${name}`, async (event, ...args: unknown[]): Promise<HostMcpIpcResult<unknown>> => {
      assertTrustedSender(event)
      if (!hostMcp) throw new Error('MCP servers are not ready.')
      try {
        return { ok: true, value: await run(hostMcp, ...args) }
      } catch (error) {
        if (error instanceof HostMcpError) return { ok: false, code: error.code, message: error.message }
        throw error
      }
    })
  }
  handle('list', (service) => service.list())
  handle('parse-paste', (service, text) => service.parsePaste(text))
  handle('add', (service, input) => service.add(input))
  handle('update', (service, id, patch) => service.update(id, patch))
  handle('remove', (service, id) => service.remove(id))
  handle('set-agent-enabled', (service, id, harnessId, enabled) => service.setAgentEnabled(id, harnessId, enabled))
  handle('set-workspaces', (service, id, workspaces) => service.setWorkspaces(id, workspaces))
  handle('set-shared-process', (service, id, on) => service.setSharedProcess(id, on))
  handle('sign-in-start', (service, id) => service.startSignIn(id))
  handle('sign-in-cancel', (service, attemptId) => service.cancelSignIn(attemptId))
  handle('sign-out', (service, id) => service.signOut(id))
  handle('discover', (service) => service.discover())
  handle('copy', (service, rowKey) => service.copy(rowKey))
  handle('move', (service, rowKey) => service.move(rowKey))
  handle('move-all', (service) => service.moveAll())
  handle('problems', (service) => service.problems())
  handle('for-session', (service, input) => service.forSession(input))
}

// ---- end host MCP servers ----

/** Starts or stops ai-memory's server in the daemon; a failed start throws the sentence the user sees. */
async function setDaemonMemoryEnabled(enabled: boolean) {
  await (await requireAppServerClient()).request('ai-memory/set-enabled', { enabled })
}

/**
 * Restarts the agent runtime so harnesses relaunch with the current memory
 * hooks and stored API keys. With a turn running it leaves the runtime alone;
 * the change then applies at the next runtime start.
 */
async function restartIdleAgentRuntime() {
  if (!agentRuntimeConfig || !desktopWorkspaceController) return
  if (agentRuntimeStatus.state === 'running') {
    const threads = await readDesktopThreads()
    if (threads.some((thread) => thread.status.state === 'active')) return
  }
  if (agentRuntimeConfig.driver.driverId === 'codex' && codexAccountManager) {
    await syncCodexAccountRuntimeConfig()
  } else if (selectedAgentRuntime?.driverId === 'claude') {
    await configureSelectedClaudeRuntimeAccounts(selectedAgentRuntime.runtime)
  }
  await replaceAgentRuntimeProjects(await currentDesktopProjects())
}

// ---- end bots + memory ----

async function sendGatedAgentProtocolEnvelope(envelope: {
  jsonrpc: '2.0'
  id?: string | number
  method: string
  params?: unknown
}) {
  // The daemon puts user turns before team messages and ends a closed leader chat's team.
  const send = () => sendAgentProtocolEnvelope(envelope)
  // Model catalog lives in main: answer models/list here (never awaits a CLI spawn).
  if (envelope.method === 'models/list' && envelope.id !== undefined) {
    return {
      jsonrpc: '2.0' as const,
      id: envelope.id,
      result: modelCatalog.list(sanitizeModelsListParams(envelope.params))
    }
  }
  if (
    envelope.method === 'thread/start' ||
    envelope.method === 'thread/list' ||
    envelope.method === 'turn/start'
  ) {
    if (!driverPreferenceController) {
      throw new Error('Desktop Driver preference is not ready.')
    }
    return await driverPreferenceController.runExclusive(send)
  }
  return await send()
}

/** One gated Agent Protocol call for the mobile companion; protocol errors throw. */
async function companionAgentProtocolRequest(method: string, params: unknown) {
  await ensureDesktopAgentProtocolInitialized()
  const res = await sendGatedAgentProtocolEnvelope({
    jsonrpc: '2.0',
    id: `mobile-${randomUUID()}`,
    method,
    params,
  })
  if (!isRecord(res) || 'error' in res) {
    const message = isRecord(res) && isRecord(res.error) ? res.error.message : undefined
    throw new Error(typeof message === 'string' ? message : `${method} failed.`)
  }
  return isRecord(res.result) ? res.result : {}
}

// Main-owned event streams for threads the phone watches; rotateAgentProtocolConnection
// aborts them and resumeOrchestration re-arms them through the bridge.
const mobileCompanionThreadWatchers = new Set<AbortController>()

function watchMobileCompanionThread(
  threadId: string,
  cursor: string | undefined,
  onEvents: (events: AgentProtocolEvent[]) => void
) {
  const controller = new AbortController()
  mobileCompanionThreadWatchers.add(controller)
  // A failed watch resumes from its last cursor; normal ends are re-armed by resumeOrchestration.
  void watchWithRetry(
    async (input) => (await requireAgentRuntime()).watchEvents(input),
    {
      threadId,
      ...(cursor ? { cursor } : {}),
      signal: controller.signal,
      onEvents: ({ events }) => onEvents(events),
    }
  )
    .catch((error) => {
      if (!controller.signal.aborted) {
        console.error('[mobile-companion] thread watcher failed', threadId, error)
      }
    })
    .finally(() => mobileCompanionThreadWatchers.delete(controller))
  return () => {
    controller.abort()
    mobileCompanionThreadWatchers.delete(controller)
  }
}

const mobileThreadDeps: MobileThreadDeps = {
  chatRequest: companionAgentProtocolRequest,
  chatModels: (harness, accountRef) => ({
    modelCatalog: modelCatalog.list({ harness }).entries.filter(
      (entry) => !entry.accountRef || entry.accountRef === accountRef ||
        (harness === 'claude' && `claude:${entry.accountRef}` === accountRef)
    ),
    codexModels: harness === 'codex' && accountRef ? codexAccountManager?.models(accountRef) : undefined,
    claudeModels: harness === 'claude' && accountRef
      ? claudeAccountManager?.models(accountRef.replace(/^claude:/, '')) : undefined,
    testModelCap: process.env.NOOP_TEST_MODEL_CAP === 'luna' ? 'luna' : null,
  }),
  listThreadIds: async () => {
    const result = await companionAgentProtocolRequest('thread/list', {})
    return Array.isArray(result.threads)
      ? result.threads.flatMap((summary) =>
          isRecord(summary) && typeof summary.threadId === 'string' ? [summary.threadId] : []
        )
      : []
  },
  readThread: async (threadId) =>
    (await companionAgentProtocolRequest('thread/read', { threadId })).thread as AgentThread,
  readEvents: async (threadId) => {
    const result = await companionAgentProtocolRequest('events/read', { threadId })
    return {
      events: Array.isArray(result.events) ? (result.events as AgentProtocolEvent[]) : [],
      cursor: typeof result.cursor === 'string' ? result.cursor : undefined,
    }
  },
  watchThread: watchMobileCompanionThread,
  recapTitles: () => latestThreadRecaps.recaps,
  botSidebar: async () => {
    const client = await requireAppServerClient()
    const [snapshot, sidebar, orchestration] = await Promise.all([
      client.request('bot/list', {}),
      client.request('sidebar/get', {}),
      client.request('orchestration/snapshot', {}),
    ])
    const { bots, threadBots } = rendererBotsSnapshot(snapshot)
    const teamIds = new Set(orchestration.teams.map((team) => team.teamId))
    return {
      bots,
      threadBots,
      sidebar,
      memberThreadIds: orchestration.parties.flatMap((party) =>
        party.role === 'member' && party.threadId && teamIds.has(party.teamId) ? [party.threadId] : []
      ),
    }
  },
  lastViewedAt: async () => (await (await requireAppServerClient()).request('sidebar/get', {})).lastViewedAt,
  // The daemon replaces lastViewedAt whole and broadcasts sidebar/changed, so the desktop sidebar sees it too.
  markThreadViewed: async (threadId, stamp) => {
    const client = await requireAppServerClient()
    const { lastViewedAt } = await client.request('sidebar/get', {})
    await client.request('sidebar/update', { patch: { lastViewedAt: { ...lastViewedAt, [threadId]: stamp } } })
  },
  startBotChat: async (botId, idempotencyKey) => (await startBotChat(botId, idempotencyKey)).threadId,
  // The bot editor's agent choices: detected agents only (BotEditorDialog readyAgents).
  botHarnesses: () =>
    discoveredDeepAgents && appearanceController
      ? publicLocalAgentSnapshot()
          .agents.filter((agent) => agent.availability === 'detected')
          .map((agent) => ({ id: agent.id, label: agent.name }))
      : [],
  createBot: async (input) => {
    const bot = await createUserBot(input)
    return { botId: bot.botId, name: bot.name }
  },
  drivers: () => ({
    defaultDriverId: selectedAgentRuntime?.driverId ?? null,
    driverIds: [
      ...(selectedAgentRuntime ? [selectedAgentRuntime.driverId] : []),
      ...cachedMultiAgentDrivers.additionalDrivers.map((driver) => driver.driverId),
      ...cachedMultiAgentDrivers.universalDrivers.map((driver) => driver.driverId),
    ],
  }),
  startThread: async (projectId, idempotencyKey, driverId = selectedAgentRuntime?.driverId) => {
    // The accountRef picks the driver (app-server accountExecutionProfile), as the renderer
    // sends it; the default driver needs none, except Codex, which the runtime refuses
    // without an account (same rule as orchestration).
    const accountRef =
      driverId === 'codex'
        ? (codexAccountManager?.status().defaultAccountRef ?? null)
        : !driverId || driverId === selectedAgentRuntime?.driverId
          ? null
          : driverId === 'claude'
            ? `claude:${claudeAccountManager?.status().defaultAccountRef ?? 'claude-local'}`
            : driverId === 'opencode'
              ? 'opencode:copilot'
              : `agent:${driverId}`
    const result = await companionAgentProtocolRequest('thread/start', {
      projectId,
      ...(accountRef ? { accountRef } : {}),
      idempotencyKey,
    })
    if (typeof result.threadId !== 'string') throw new Error('thread/start returned no thread.')
    return result.threadId
  },
  startTurn: async (threadId, text, idempotencyKey) => {
    await companionAgentProtocolRequest('turn/start', {
      threadId,
      input: { schemaVersion: '1', parts: [{ type: 'text', text }] },
      idempotencyKey,
    })
  },
  steerTurn: async (threadId, turnId, text, idempotencyKey) => {
    await companionAgentProtocolRequest('turn/steer', {
      threadId,
      turnId,
      input: { schemaVersion: '1', parts: [{ type: 'text', text }] },
      idempotencyKey,
    })
  },
  interruptTurn: async (threadId, turnId, idempotencyKey) => {
    await companionAgentProtocolRequest('turn/interrupt', { threadId, turnId, idempotencyKey })
  },
  respondApproval: async (threadId, approvalId, choiceId, idempotencyKey) => {
    await companionAgentProtocolRequest('approval/respond', {
      threadId,
      approvalId,
      choiceId,
      idempotencyKey,
    })
  },
  respondUserInput: async (threadId, inputRequestId, answers, idempotencyKey) => {
    await companionAgentProtocolRequest('user-input/respond', {
      threadId,
      inputRequestId,
      answers,
      idempotencyKey,
    })
  },
}

async function sendAgentProtocolEnvelope(envelope: {
  jsonrpc: '2.0'
  id?: string | number
  method: string
  params?: unknown
}): Promise<AgentProtocolPayload> {
  if (envelope.method === 'initialized') return null
  if (envelope.method === 'initialize') {
    return await initializeAgentProtocolConnection(envelope)
  }
  return await postAgentProtocolEnvelope(envelope)
}

async function initializeAgentProtocolConnection(envelope: {
  jsonrpc: '2.0'
  id?: string | number
  method: string
  params?: unknown
}): Promise<AgentProtocolPayload> {
  const client = await requireAppServerClient()
  if (agentProtocolInitialization?.client === client) {
    const response = await agentProtocolInitialization.response
    return response ? { ...response, id: envelope.id ?? null } : response
  }
  const response = (async () => {
    const payload = await postAgentProtocolEnvelope(envelope)
    if (isRecord(payload) && 'error' in payload) return payload
    await postAgentProtocolEnvelope({ jsonrpc: '2.0', method: 'initialized' })
    return payload
  })()
  const initialization = { client, response }
  agentProtocolInitialization = initialization
  const forget = () => {
    if (agentProtocolInitialization === initialization) {
      agentProtocolInitialization = null
    }
  }
  const payload = await response.catch((failure: unknown) => {
    forget()
    throw failure
  })
  if (isRecord(payload) && 'error' in payload) forget()
  return payload
}

async function postAgentProtocolEnvelope(envelope: {
  jsonrpc: '2.0'
  id?: string | number
  method: string
  params?: unknown
}): Promise<AgentProtocolPayload> {
  // The handshake goes out before the runtime is marked running (the startup probe sends it).
  const client =
    envelope.method === 'initialize' || envelope.method === 'initialized'
      ? await requireAppServerClient()
      : await requireAgentRuntime()
  if (envelope.id === undefined) {
    client.notify(envelope.method, envelope.params)
    return null
  }
  const payload = { ...(await client.agentCall(envelope.method, envelope.params)), id: envelope.id }
  await lockDriverPreferenceAfterAgentResponse(envelope.method, payload)
  return payload
}

async function lockDriverPreferenceAfterAgentResponse(
  method: string,
  payload: unknown
) {
  if (!driverPreferenceController || !isRecord(payload) || 'error' in payload) {
    return
  }
  const result = isRecord(payload.result) ? payload.result : null
  const hasThread =
    (method === 'thread/start' &&
      result?.accepted === true &&
      typeof result.threadId === 'string') ||
    (method === 'thread/list' &&
      result !== null &&
      Array.isArray(result.threads) &&
      result.threads.length > 0)
  if (!hasThread || driverPreferenceController.status().locked) return
  await driverPreferenceController.lock()
  publishDriverPreference()
}

function isDesktopCodexApiKeyInput(
  value: unknown
): value is DesktopCodexApiKeyInput {
  return (
    isRecord(value) &&
    value.provider === 'openai' &&
    typeof value.apiKey === 'string' &&
    (value.model === undefined || typeof value.model === 'string')
  )
}

function boundedString(value: unknown, maxLength: number) {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > maxLength
  ) {
    throw new Error('Desktop Agent Protocol input is invalid.')
  }
  return value
}

function codexAccountRef(value: unknown) {
  if (
    typeof value !== 'string' ||
    !/^[a-z0-9][a-z0-9-]{7,80}$/.test(value)
  ) {
    throw new Error('Codex account reference is invalid.')
  }
  return value
}

function claudeAccountRef(value: unknown) {
  if (
    typeof value !== 'string' ||
    !/^[a-z0-9][a-z0-9-]{2,80}$/.test(value)
  ) {
    throw new Error('Claude account reference is invalid.')
  }
  return value
}

function claudeAddAccountInput(
  value: unknown
): { apiKey: string; label?: string } {
  if (
    !isRecord(value) ||
    typeof value.apiKey !== 'string' ||
    !value.apiKey.trim() ||
    (value.label !== undefined && typeof value.label !== 'string')
  ) {
    throw new Error('Claude account input is invalid.')
  }
  return {
    apiKey: value.apiKey,
    ...(value.label ? { label: value.label } : {})
  }
}
