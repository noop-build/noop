import { useState } from 'react'
import { ChevronDownIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { cn } from '@/lib/utils'
import type { BotRecord } from '../../core/bots'
import type { DesktopCodexAuthStatus } from '../../shared/desktop-api'
import { formatReset, ipcErrorMessage } from '@noop-build/unified-chat-ui'
import { codexAccountBadge } from '../../shared/codex-profile-copy'
import type { AgentThread } from '../hooks/useAgentWorkspace'

export type ContinueOnAccountInput = {
  accountRef: string
  prompt: string
  fromTurnId: string | null
  /** Set (empty) when there is no earlier turn, so the child's first message is just the failed one. */
  fromSummary?: string
}

type CodexAccount = DesktopCodexAuthStatus['accounts'][number]

type AccountChoice = {
  account: CodexAccount
  isOwn: boolean
  exhausted: boolean
  usedPercent: number | null
  resetsAt: number | null
}

/** More selectable accounts than this switch the tiles to a dropdown. */
const MAX_TILES = 4

/** Usage of the account's main quota bucket, picked the same way as the Settings usage ring. */
function quotaState(account: CodexAccount): Pick<AccountChoice, 'exhausted' | 'usedPercent' | 'resetsAt'> {
  const quota = account.quota
  const empty = { exhausted: false, usedPercent: null, resetsAt: null }
  if (!quota || quota.error) return empty
  const hasWindow = (bucket: (typeof quota.buckets)[number]) => !!(bucket.primary || bucket.secondary)
  const bucket =
    quota.buckets.find((candidate) => candidate.limitId === 'codex' && hasWindow(candidate)) ??
    quota.buckets.find(hasWindow)
  if (!bucket) return empty
  const windows = [bucket.primary, bucket.secondary].flatMap((window) => (window ? [window] : []))
  const full = windows.filter((window) => window.usedPercent >= 100)
  // The account is usable again once the last full window resets.
  const resets = (full.length ? full : windows).flatMap((window) => (window.resetsAt ? [window.resetsAt] : []))
  return {
    exhausted: bucket.reached !== null || full.length > 0,
    usedPercent: Math.max(...windows.map((window) => window.usedPercent)),
    resetsAt: resets.length ? Math.max(...resets) : null,
  }
}

/** `resetsAt` is unix seconds. */
function accountName(account: CodexAccount) {
  return account.email ?? account.accountRef
}

function AccountSummary({ choice }: { choice: AccountChoice }) {
  const { account, isOwn, exhausted, usedPercent, resetsAt } = choice
  const name = accountName(account)
  return (
    <span className="flex min-w-0 flex-1 items-center gap-2.5">
      <span
        aria-hidden
        className={cn(
          'flex size-7 shrink-0 items-center justify-center rounded-full text-[11px] font-semibold uppercase',
          exhausted ? 'bg-muted text-muted-foreground' : 'bg-coral-soft text-coral-strong'
        )}
      >
        {name.slice(0, 1)}
      </span>
      <span className="grid min-w-0 flex-1 gap-0.5 text-left">
        <span className="flex min-w-0 items-center gap-1.5">
          <span className="truncate font-medium text-foreground">{name}</span>
          {isOwn ? (
            <span className="shrink-0 rounded-full border border-border-subtle px-1.5 text-[10px] leading-4 text-muted-foreground">
              This chat
            </span>
          ) : null}
        </span>
        <span className="text-[11px] leading-snug text-muted-foreground">
          {`${codexAccountBadge(account).label} · `}
          {exhausted
            ? resetsAt
              ? `Limit reached · resets ${formatReset(resetsAt)}`
              : 'Limit reached'
            : usedPercent !== null
              ? `${Math.round(usedPercent)}% used`
              : 'Available'}
        </span>
      </span>
    </span>
  )
}

/** After a Codex account limit fails a chat's last turn: continue in a child chat on another account. */
export function ContinueOnAccountBanner({
  thread,
  bot,
  codexAccounts,
  onContinue,
}: {
  thread: AgentThread | null
  bot: BotRecord | null
  codexAccounts: DesktopCodexAuthStatus['accounts']
  onContinue: (input: ContinueOnAccountInput) => Promise<void>
}) {
  const [chosenRef, setChosenRef] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  if (!thread || !bot || bot.harness !== 'codex') return null
  const turns = thread.turns?.data ?? []
  const failed = turns.at(-1)
  if (!failed || failed.status !== 'failed') return null
  const code = failed.error?.code
  if (code !== 'codex_usage_limit' && code !== 'codex_rate_limit') return null

  const ownRef = thread.accountRef ?? bot.accountRef
  const own = codexAccounts.find((a) => a.accountRef === ownRef) ?? null
  const others = codexAccounts.filter((a) => a.status === 'connected' && a.accountRef !== ownRef)
  const otherChoices: AccountChoice[] = others.map((account) => ({ account, isOwn: false, ...quotaState(account) }))
  const selectable = otherChoices.filter((choice) => !choice.exhausted)
  const unavailable: AccountChoice[] = [
    ...otherChoices.filter((choice) => choice.exhausted),
    ...(own ? [{ account: own, isOwn: true, ...quotaState(own), exhausted: true }] : []),
  ]
  const choices = [...selectable, ...unavailable]
  const chosen = selectable.find((choice) => choice.account.accountRef === chosenRef) ?? null
  const useDropdown = selectable.length > MAX_TILES

  const userMessage = failed.items.find((item) => item.type === 'userMessage')
  const prompt =
    userMessage?.type === 'userMessage'
      ? userMessage.content
          .flatMap((part) => (part.type === 'text' ? [part.text] : []))
          .join('\n')
          .trim()
      : ''
  const previousTurn = turns.at(-2) ?? null

  const continueOnChosen = async () => {
    if (!chosen) return
    setBusy(true)
    setError(null)
    try {
      await onContinue({
        accountRef: chosen.account.accountRef,
        prompt,
        fromTurnId: previousTurn?.turnId ?? null,
        ...(previousTurn ? {} : { fromSummary: '' }),
      })
    } catch (cause) {
      setError(ipcErrorMessage(cause))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="mx-auto w-[min(720px,calc(100%-42px))] pb-6" data-testid="continue-on-account">
      <div className="grid gap-3 rounded-lg border border-border-subtle bg-inset p-3 text-xs">
        <span className="text-foreground">
          {code === 'codex_usage_limit'
            ? "This chat's Codex account hit its usage limit."
            : "This chat's Codex account is rate limited."}
        </span>

        {useDropdown ? (
          <div className="flex flex-wrap items-center gap-2">
            <DropdownMenu>
              <DropdownMenuTrigger asChild disabled={busy}>
                <button
                  type="button"
                  data-testid="continue-on-account-select"
                  className={cn(
                    'flex h-11 w-[min(340px,100%)] min-w-0 items-center gap-2 rounded-md border bg-card px-2.5 transition-colors hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none disabled:pointer-events-none disabled:opacity-50',
                    chosen ? 'border-primary' : 'border-border-subtle'
                  )}
                >
                  {chosen ? (
                    <AccountSummary choice={chosen} />
                  ) : (
                    <span className="flex-1 text-left text-muted-foreground">
                      {`Choose one of ${selectable.length} accounts`}
                    </span>
                  )}
                  <ChevronDownIcon className="size-3.5 shrink-0 text-muted-foreground" />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" className="w-(--radix-dropdown-menu-trigger-width) min-w-72">
                {choices.map((choice) => (
                  <DropdownMenuItem
                    key={choice.account.accountRef}
                    disabled={choice.exhausted}
                    data-testid="continue-on-account-option"
                    className={cn(
                      'py-2',
                      choice.account.accountRef === chosen?.account.accountRef && 'bg-coral-soft'
                    )}
                    onSelect={() => setChosenRef(choice.account.accountRef)}
                  >
                    <AccountSummary choice={choice} />
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
            {chosen ? (
              <Button
                type="button"
                size="sm"
                disabled={busy || !prompt}
                data-testid="continue-on-account-confirm"
                onClick={() => void continueOnChosen()}
              >
                Continue
              </Button>
            ) : null}
          </div>
        ) : choices.length ? (
          <div className="grid grid-cols-[repeat(auto-fill,minmax(220px,1fr))] gap-2">
            {choices.map((choice) => {
              const isChosen = choice.account.accountRef === chosen?.account.accountRef
              return (
                <button
                  key={choice.account.accountRef}
                  type="button"
                  data-testid="continue-on-account-option"
                  aria-pressed={isChosen}
                  disabled={busy || choice.exhausted}
                  onClick={() => setChosenRef(choice.account.accountRef)}
                  className={cn(
                    'flex min-w-0 items-center rounded-md border px-2.5 py-2 transition-colors focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none',
                    choice.exhausted
                      ? 'cursor-not-allowed border-border-subtle bg-transparent opacity-55'
                      : isChosen
                        ? 'border-primary bg-coral-soft'
                        : 'border-border-subtle bg-card hover:border-border hover:bg-accent',
                    busy && !choice.exhausted && 'opacity-60'
                  )}
                >
                  <AccountSummary choice={choice} />
                </button>
              )
            })}
          </div>
        ) : null}

        {!useDropdown && chosen ? (
          <div className="flex flex-wrap items-center gap-2" data-testid="continue-on-account-confirm-row">
            <span className="min-w-0 flex-1 truncate text-foreground">
              {`Continue on ${accountName(chosen.account)}?`}
            </span>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={() => setChosenRef(null)}
            >
              Cancel
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={busy || !prompt}
              data-testid="continue-on-account-confirm"
              onClick={() => void continueOnChosen()}
            >
              Confirm
            </Button>
          </div>
        ) : null}

        {others.length === 0 ? (
          <span className="text-muted-foreground">
            No other signed-in Codex account. Sign in to one in Settings → Codex accounts.
          </span>
        ) : null}
        {error ? <span className="text-destructive">{error}</span> : null}
      </div>
    </div>
  )
}
