import type { IpcMain, IpcMainInvokeEvent } from 'electron'
import {
  COPILOT_PROVIDER_TYPES,
  LOCAL_COPILOT_CLI_ACCOUNT_REF,
  type CopilotProviderType,
  type DesktopCopilotAccountManager,
  type DesktopCopilotAccountsStatus,
} from './copilot-account-manager'

export const COPILOT_AUTH_STATUS_CHANGED_CHANNEL = 'desktop:copilot-auth-status-changed'

const EMPTY_STATUS: DesktopCopilotAccountsStatus = {
  defaultAccountRef: LOCAL_COPILOT_CLI_ACCOUNT_REF,
  accounts: [],
}

/** Copilot account IPC, mirroring the Claude account channels in main.ts. */
export function registerCopilotAccountIpc(args: {
  ipcMain: IpcMain
  assertTrustedSender: (event: IpcMainInvokeEvent) => void
  manager: () => DesktopCopilotAccountManager | null
  /** Rebuilds the runtime so the per-account lanes match the stored accounts. */
  applyAccountsChange: () => Promise<void>
}) {
  const requireManager = () => {
    const manager = args.manager()
    if (!manager) throw new Error('Copilot account management is unavailable.')
    return manager
  }

  args.ipcMain.handle('desktop:get-copilot-auth-status', (event) => {
    args.assertTrustedSender(event)
    return args.manager()?.status() ?? EMPTY_STATUS
  })
  args.ipcMain.handle('desktop:add-copilot-token-account', async (event, value: unknown) => {
    args.assertTrustedSender(event)
    const input = record(value)
    const status = await requireManager().addToken({
      token: requiredString(input.token, 'GitHub token'),
      label: optionalString(input.label),
    })
    await args.applyAccountsChange()
    return status
  })
  args.ipcMain.handle('desktop:add-copilot-byok-account', async (event, value: unknown) => {
    args.assertTrustedSender(event)
    const input = record(value)
    const providerType = input.providerType
    if (!COPILOT_PROVIDER_TYPES.includes(providerType as CopilotProviderType)) {
      throw new Error('Provider type is invalid.')
    }
    const status = await requireManager().addByok({
      providerType: providerType as CopilotProviderType,
      baseUrl: requiredString(input.baseUrl, 'Provider base URL'),
      model: requiredString(input.model, 'Model'),
      apiKey: optionalString(input.apiKey),
      label: optionalString(input.label),
    })
    await args.applyAccountsChange()
    return status
  })
  args.ipcMain.handle('desktop:remove-copilot-account', async (event, accountRef: unknown) => {
    args.assertTrustedSender(event)
    const status = await requireManager().remove(copilotAccountRef(accountRef))
    await args.applyAccountsChange()
    return status
  })
  args.ipcMain.handle(
    'desktop:set-default-copilot-account',
    async (event, accountRef: unknown) => {
      args.assertTrustedSender(event)
      return requireManager().setDefault(copilotAccountRef(accountRef))
    }
  )
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Copilot account input is invalid.')
  }
  return value as Record<string, unknown>
}

function requiredString(value: unknown, name: string) {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`${name} is required.`)
  return value
}

function optionalString(value: unknown) {
  return typeof value === 'string' && value.trim() ? value : undefined
}

function copilotAccountRef(value: unknown) {
  if (typeof value !== 'string' || !/^[a-z0-9][a-z0-9-]{2,80}$/.test(value)) {
    throw new Error('Copilot account reference is invalid.')
  }
  return value
}
