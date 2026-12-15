import {
  BotEditorDialog as BotEditorDialogView,
  type BotAccountChoices,
  type BotEditorDialogProps,
} from '@noop-build/unified-chat-ui'
import { codexAccountBadge } from '../../../shared/codex-profile-copy'

export type { BotEditorTarget } from '@noop-build/unified-chat-ui'

const ACCOUNT_STATUS_NOTE: Record<string, string> = {
  reauth_required: ' · needs sign-in',
  unavailable: ' · unavailable',
}

/** Registered accounts per harness, as App Server accountRefs (Claude refs are `claude:<id>`). */
export async function loadBotAccountChoices(): Promise<BotAccountChoices> {
  const [codex, claude] = await Promise.all([
    window.noopDesktop.codexAuth.getStatus(),
    window.noopDesktop.claudeAuth.getStatus(),
  ])
  return {
    codex: codex.accounts.map((account) => ({
      ref: account.accountRef,
      label: `${account.email ?? account.accountRef} · ${codexAccountBadge(account).label}${ACCOUNT_STATUS_NOTE[account.status] ?? ''}`,
      isDefault: account.isDefault,
    })),
    claude: claude.accounts.map((account) => ({
      ref: `claude:${account.accountRef}`,
      label: [account.label ?? account.email ?? account.accountRef, account.planType]
        .filter(Boolean)
        .join(' · ') + (ACCOUNT_STATUS_NOTE[account.status] ?? ''),
      isDefault: account.isDefault,
    })),
  }
}

export const createBot: BotEditorDialogProps['onCreateBot'] = (input) => window.noopDesktop.bots.create(input)
export const updateBot: BotEditorDialogProps['onUpdateBot'] = (botId, patch) =>
  window.noopDesktop.bots.update(botId, patch)

/** Create a bot (from a template or from scratch) or edit one, saved through main. */
export function BotEditorDialog(
  props: Omit<BotEditorDialogProps, 'onCreateBot' | 'onUpdateBot' | 'loadAccountChoices'>
) {
  return (
    <BotEditorDialogView
      {...props}
      onCreateBot={createBot}
      onUpdateBot={updateBot}
      loadAccountChoices={loadBotAccountChoices}
    />
  )
}
