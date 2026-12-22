import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'

/**
 * The native UI's channel to Electron main: a unix socket (JSONL JSON-RPC, like the daemon
 * socket) that main listens on while the native child runs.
 *
 * - request `desktop/invoke { channel, args }` runs the same handler `ipcMain.handle(channel)`
 *   runs for the renderer and answers its result (or `{ error: { message } }`);
 * - notification `desktop/event { channel, payload }` forwards a main → renderer event.
 *
 * Only the channels below cross the bridge: the ones the native UI calls. Each is a renderer
 * channel already, so the native UI gets nothing the renderer cannot get.
 */
export const NATIVE_UI_BRIDGE_CHANNELS: ReadonlySet<string> = new Set([
  // Agent accounts (DesktopSettings `AgentAccountsPanel`) and the agents turned on.
  'desktop:discover-local-agents',
  'desktop:get-codex-auth-status',
  'desktop:save-codex-api-key',
  'desktop:clear-codex-api-key',
  'desktop:start-codex-device-login',
  'desktop:cancel-codex-device-login',
  'desktop:copy-codex-device-login',
  'desktop:popup-codex-device-login-browsers',
  'desktop:reauth-codex-account',
  'desktop:set-default-codex-account',
  'desktop:remove-codex-account',
  'desktop:get-claude-auth-status',
  'desktop:get-claude-usage',
  'desktop:add-claude-account',
  'desktop:set-default-claude-account',
  'desktop:remove-claude-account',
  'desktop:start-claude-oauth-login',
  'desktop:submit-claude-oauth-code',
  'desktop:cancel-claude-oauth-login',
  'desktop:open-claude-oauth-login',
  'desktop:get-copilot-auth-status',
  'desktop:add-copilot-token-account',
  'desktop:add-copilot-byok-account',
  'desktop:set-default-copilot-account',
  'desktop:remove-copilot-account',
  'desktop:get-opencode-access-status',
  'desktop:start-opencode-login',
  'desktop:cancel-opencode-login',
  'desktop:open-opencode-login',
  'desktop:disconnect-opencode',
  // Default models (`DefaultModelsPanel`, `useHarnessModelCatalog`).
  'desktop:get-harness-overrides',
  'desktop:set-harness-default-model',
  'desktop:set-harness-default-effort',
  'desktop:models-list',
  // Supported coding agents (`LocalAgentsPanel`, `AgentReadinessNotice`).
  'desktop:set-managed-agents',
  'desktop:check-agent-readiness',
  'desktop:sign-in-agent',
  'desktop:cancel-agent-sign-in',
  'desktop:set-agent-api-key',
  // Agent runtime (`DriverPreferenceSelect`) and the Help menu's "Restart Agent Runtime".
  'desktop:get-agent-inventory',
  'desktop:get-driver-preference',
  'desktop:select-driver-preference',
  'desktop:restart-agent-protocol',
  // Connectors (`McpServersSection`, `McpServerPage`, `AddMcpServerDialog`, `useMcpSignIn`): the
  // preload's `invokeMcp(name)` calls `desktop:mcp-servers:<name>`; the workspaces checklist and
  // "Reveal in Finder".
  ...[
    'list',
    'parse-paste',
    'add',
    'update',
    'remove',
    'set-agent-enabled',
    'set-workspaces',
    'set-shared-process',
    'sign-in-start',
    'sign-in-cancel',
    'sign-out',
    'discover',
    'copy',
    'move',
    'move-all',
    'problems',
  ].map((name) => `desktop:mcp-servers:${name}`),
  'desktop:get-workspace-status',
  'desktop:reveal-chat-file',
  // Unified Skills (`UnifiedHarnessSkillsPanel`).
  'desktop:get-harness-unifier-status',
  'desktop:sync-harness-unifier',
  // Updates (Settings and the Help menu's "Check for Updates"; the version from capabilities).
  'desktop:get-capabilities',
  'desktop:get-update-status',
  'desktop:check-for-update',
  // The update notice and the Full Disk Access tip (`DesktopUpdateNotice`, `FullDiskAccessTip`).
  'desktop:download-update',
  'desktop:install-update',
  'desktop:get-file-access-prompted',
  'desktop:open-full-disk-access-settings',
  // Vault (`VaultSection`): the renderer's view, without passwords, keys, card numbers or env values.
  'desktop:vault-list',
  'desktop:vault-save',
  'desktop:vault-remove',
  'desktop:vault-revoke',
  'desktop:vault-copy-env',
  // Vault's Link wallet (`useLinkWallet`).
  'desktop:link-wallet-status',
  'desktop:link-wallet-connect',
  'desktop:link-wallet-cancel',
  'desktop:link-wallet-disconnect',
  // The transcript's Save to Vault cards (`VaultSaveCard`).
  'desktop:vault-cards',
  'desktop:vault-dismiss-card',
  // Mobile (`MobileCompanionPanel`).
  'desktop:mobile-companion-get-status',
  'desktop:mobile-companion-create-offer',
  'desktop:mobile-companion-remove-device',
  // Onboarding, the product tour and the theme (appearance state stays main's).
  'desktop:get-appearance',
  'desktop:set-appearance-theme',
  'desktop:complete-onboarding',
  'desktop:complete-tour',
  // Settings' "Bots & memory" switches.
  'desktop:set-memory-enabled',
  'desktop:set-worker-worktrees',
  // The sidebar's account button and the Account page.
  'desktop:get-auth-status',
  'desktop:open-login',
  'desktop:sign-out',
  // The active project, its git status, and a bot's project.
  'desktop:select-workspace',
  'desktop:workspace-git-status',
  'desktop:bots-ensure-project',
  // SPIKE, bridge only (no renderer use): the Browser tab's Electron window (`native-browser-dock.ts`).
  'desktop:native-browser-dock',
])

/** Main → renderer events the native UI listens to. */
export const NATIVE_UI_BRIDGE_EVENTS: ReadonlySet<string> = new Set([
  'desktop:local-agents-changed',
  'desktop:codex-auth-status-changed',
  'desktop:claude-auth-status-changed',
  'desktop:copilot-auth-status-changed',
  'desktop:opencode-access-status-changed',
  'desktop:harness-overrides-changed',
  'desktop:models-changed',
  'desktop:agent-inventory-changed',
  'desktop:driver-preference-changed',
  'desktop:mcp-servers-changed',
  'desktop:workspace-status-changed',
  'desktop:harness-unifier-changed',
  'desktop:update-status-changed',
  'desktop:mobile-companion-changed',
  'desktop:appearance-changed',
  'desktop:auth-status-changed',
  'desktop:file-access-prompted',
  'desktop:vault-cards-changed',
  'desktop:link-wallet-changed',
])

export type IpcHandler = (event: unknown, ...args: unknown[]) => unknown

/**
 * Records every `ipc.handle(channel, listener)` from now on (and still registers it), so the
 * bridge can call the same handler bodies without touching their registrations.
 */
export function captureIpcHandlers(ipc: {
  handle(channel: string, listener: IpcHandler): void
}): Map<string, IpcHandler> {
  const handlers = new Map<string, IpcHandler>()
  const handle = ipc.handle.bind(ipc)
  ipc.handle = (channel, listener) => {
    handlers.set(channel, listener)
    handle(channel, listener)
  }
  return handlers
}

/** Calls `notify` for every `send(channel, payload)` on `target`, then sends it as before. */
export function forwardSends(
  target: { send(channel: string, ...args: unknown[]): void },
  notify: (channel: string, payload: unknown) => void
) {
  const send = target.send.bind(target)
  target.send = (channel, ...args) => {
    notify(channel, args[0] ?? null)
    send(channel, ...args)
  }
}

/** Next to the app-server socket, named the same way: `desktop-bridge-<hash>.sock`. */
export function nativeUiBridgeSocketPath(appServerSocket: string) {
  return path.join(
    path.dirname(appServerSocket),
    path.basename(appServerSocket).replace(/^app-server-/, 'desktop-bridge-')
  )
}

export class NativeUiBridge {
  #server: net.Server | null = null
  #socketPath: string | null = null
  readonly #sockets = new Set<net.Socket>()

  constructor(
    private readonly deps: {
      socketPath: () => string
      invoke: (channel: string, args: unknown[]) => unknown
    }
  ) {}

  /** Listens (mode 0600) and answers the socket path; a running bridge answers its path. */
  start(): string {
    if (this.#server && this.#socketPath) return this.#socketPath
    const socketPath = this.deps.socketPath()
    // A file left by a main that crashed.
    fs.rmSync(socketPath, { force: true })
    const server = net.createServer((socket) => this.#accept(socket))
    server.listen(socketPath)
    fs.chmodSync(socketPath, 0o600)
    this.#server = server
    this.#socketPath = socketPath
    return socketPath
  }

  /** Forwards `desktop/event` to every connected client, for the events the native UI uses. */
  notify(channel: string, payload: unknown) {
    if (!NATIVE_UI_BRIDGE_EVENTS.has(channel) || this.#sockets.size === 0) return
    const line = `${JSON.stringify({ jsonrpc: '2.0', method: 'desktop/event', params: { channel, payload } })}\n`
    for (const socket of this.#sockets) socket.write(line)
  }

  stop() {
    const server = this.#server
    const socketPath = this.#socketPath
    this.#server = null
    this.#socketPath = null
    for (const socket of this.#sockets) socket.destroy()
    this.#sockets.clear()
    server?.close()
    if (socketPath) fs.rmSync(socketPath, { force: true })
  }

  #accept(socket: net.Socket) {
    this.#sockets.add(socket)
    socket.on('close', () => this.#sockets.delete(socket))
    socket.on('error', () => socket.destroy())
    let buffered = ''
    socket.setEncoding('utf8')
    socket.on('data', (chunk: string) => {
      buffered += chunk
      let newline = buffered.indexOf('\n')
      while (newline >= 0) {
        const line = buffered.slice(0, newline).trim()
        buffered = buffered.slice(newline + 1)
        if (line) void this.#answer(socket, line)
        newline = buffered.indexOf('\n')
      }
    })
  }

  async #answer(socket: net.Socket, line: string) {
    let message: { id?: unknown; method?: unknown; params?: { channel?: unknown; args?: unknown } }
    try {
      message = JSON.parse(line)
    } catch {
      return
    }
    if (message.id === undefined) return
    const reply = (body: object) => {
      if (!socket.destroyed) socket.write(`${JSON.stringify({ jsonrpc: '2.0', id: message.id, ...body })}\n`)
    }
    const channel = message.params?.channel
    const args = message.params?.args ?? []
    if (message.method !== 'desktop/invoke' || typeof channel !== 'string' || !Array.isArray(args)) {
      reply({ error: { code: 'invalid_request', message: 'Unknown bridge request.' } })
      return
    }
    if (!NATIVE_UI_BRIDGE_CHANNELS.has(channel)) {
      reply({ error: { code: 'invalid_request', message: `${channel} is not available to the native UI.` } })
      return
    }
    try {
      reply({ result: (await this.deps.invoke(channel, args)) ?? null })
    } catch (error) {
      reply({ error: { message: error instanceof Error ? error.message : String(error) } })
    }
  }
}
