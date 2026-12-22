import path from 'node:path'
import type { IpcMain, IpcMainInvokeEvent } from 'electron'
import { LinkWallet } from './link/wallet'
import { HostMcpError } from './mcp/errors'
import type { HostMcpIpcResult } from './mcp/ipc-result'
import { McpOAuthSignIn } from './mcp/oauth-sign-in'
import { HostMcpService, type HostMcpServiceDeps } from './mcp/service'
import { HostMcpServerStore, type SafeStorage } from './mcp/store'

/** Noop's MCP servers and Stripe Link in Electron main. */
export type Integrations = { mcp: HostMcpService; link: LinkWallet }

export type IntegrationsDeps = {
  /** `$NOOP_HOME/mcp`: the server list, the encrypted credentials file, and the folder Link's auth file goes in. */
  mcpHome: { root: string; servers: string; credentials: string }
  safeStorage: SafeStorage
  openExternal: (url: string) => Promise<void>
  /** Sends an event to the main window while it is open. */
  send: (channel: string, payload: unknown) => void
  /** The environment agents are spawned with. */
  spawnEnvironment: () => Promise<NodeJS.ProcessEnv>
  notifyDaemon: HostMcpServiceDeps['notifyDaemon']
  namesForSession: HostMcpServiceDeps['namesForSession']
  discoveryOptions: HostMcpServiceDeps['discoveryOptions']
}

export function createIntegrations(deps: IntegrationsDeps): Integrations {
  const store = new HostMcpServerStore({ servers: deps.mcpHome.servers, credentials: deps.mcpHome.credentials }, deps.safeStorage)
  const mcp = new HostMcpService({
    store,
    signIn: new McpOAuthSignIn({ store, openExternal: deps.openExternal }),
    notifyDaemon: deps.notifyDaemon,
    publish: (event) => deps.send('desktop:mcp-servers-changed', event),
    discoveryOptions: deps.discoveryOptions,
    spawnPath: async () => {
      const env = await deps.spawnEnvironment()
      return env.PATH ?? env.Path ?? ''
    },
    namesForSession: deps.namesForSession,
  })
  const link = new LinkWallet({
    env: deps.spawnEnvironment,
    authFile: path.join(deps.mcpHome.root, 'link-auth.json'),
    openExternal: deps.openExternal,
    mcp,
    publish: (status) => deps.send('desktop:link-wallet-changed', status),
  })
  return { mcp, link }
}

/**
 * Registers the `desktop:mcp-servers:<name>` and `desktop:link-wallet-*` handlers.
 * They are registered before `createIntegrations` runs and throw "not ready" until then.
 * A HostMcpError comes back as `{ ok: false, code, message }` so the renderer can read the code.
 */
export function registerIntegrationsIpc(deps: {
  ipcMain: Pick<IpcMain, 'handle'>
  assertTrustedSender: (event: IpcMainInvokeEvent) => void
  integrations: () => Integrations | null
}) {
  const handle = (name: string, run: (service: HostMcpService, ...args: unknown[]) => unknown) => {
    deps.ipcMain.handle(`desktop:mcp-servers:${name}`, async (event, ...args: unknown[]): Promise<HostMcpIpcResult<unknown>> => {
      deps.assertTrustedSender(event)
      const service = deps.integrations()?.mcp
      if (!service) throw new Error('MCP servers are not ready.')
      try {
        return { ok: true, value: await run(service, ...args) }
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

  const requireLinkWallet = () => {
    const link = deps.integrations()?.link
    if (!link) throw new Error('Link is not ready.')
    return link
  }
  deps.ipcMain.handle('desktop:link-wallet-status', event => {
    deps.assertTrustedSender(event)
    return requireLinkWallet().status()
  })
  deps.ipcMain.handle('desktop:link-wallet-connect', event => {
    deps.assertTrustedSender(event)
    return requireLinkWallet().connect()
  })
  deps.ipcMain.handle('desktop:link-wallet-cancel', event => {
    deps.assertTrustedSender(event)
    requireLinkWallet().cancel()
  })
  deps.ipcMain.handle('desktop:link-wallet-disconnect', event => {
    deps.assertTrustedSender(event)
    return requireLinkWallet().disconnect()
  })
}
