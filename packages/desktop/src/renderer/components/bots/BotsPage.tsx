import {
  ArrowLeft,
  Brain,
  Eye,
  Loader2,
  MessageSquarePlus,
  MoreHorizontal,
  Pencil,
  Plus,
  Trash2,
  UserRound,
  Users,
} from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Switch } from '@/components/ui/switch'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { confirmDialog } from '@/lib/confirm-dialog'
import { cn } from '@/lib/utils'
import type { BotRecord } from '../../../core/bots'
import type {
  DesktopLocalAgentId,
  DesktopLocalAgentStatus,
} from '../../../shared/desktop-api'
import { botOriginLabel, charterSummary, ipcErrorMessage } from '@noop-build/unified-chat-ui'
import { useBots } from '../../hooks/useBots'
import { getSidebarState, updateSidebar, useSidebarState } from '../../hooks/useSidebarState'
import { LocalAgentIcon } from '../LocalAgentIcon'
import { botAccentColor } from '@noop-build/unified-chat-ui'
import { BotAvatar } from './BotAvatar'
import { BotEditorDialog, type BotEditorTarget } from './BotEditorDialog'
import { MemoryPanel } from './MemoryPanel'

export type BotsView =
  | { kind: 'list' }
  | { kind: 'bot'; botId: string; tab: 'profile' | 'memory' }
  | { kind: 'user' }

/** Grok-Bot-style roster: every bot, its detail (profile + memory), and the shared "About you" memory. */
export function BotsPage({
  view,
  onViewChange,
  availableAgents,
  canStartChat,
  onStartChat,
  onBack,
}: {
  view: BotsView
  onViewChange: (view: BotsView) => void
  availableAgents: readonly DesktopLocalAgentStatus[]
  /** False when no local project is open (a chat needs one). */
  canStartChat: boolean
  onStartChat: (botId: string) => Promise<void>
  onBack: () => void
}) {
  const { snapshot, templates, error } = useBots()
  const sidebar = useSidebarState()
  const [editorTarget, setEditorTarget] = useState<BotEditorTarget | null>(null)
  const [startingBotId, setStartingBotId] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const bots = snapshot?.bots ?? []

  const agentName = (id: string) => availableAgents.find((agent) => agent.id === id)?.name ?? id

  const startChat = async (botId: string) => {
    setStartingBotId(botId)
    setActionError(null)
    try {
      await onStartChat(botId)
    } catch (caught) {
      setActionError(ipcErrorMessage(caught))
    } finally {
      setStartingBotId(null)
    }
  }

  const deleteBot = async (bot: BotRecord) => {
    if (
      !(await confirmDialog(
        `${bot.name} and its memory move to the bots trash folder. Existing chats keep their history.`,
        { title: `Delete ${bot.name}?`, confirmLabel: 'Delete bot', destructive: true }
      ))
    ) {
      return
    }
    try {
      await window.noopDesktop.bots.delete(bot.botId)
      if (view.kind === 'bot' && view.botId === bot.botId) onViewChange({ kind: 'list' })
    } catch (caught) {
      setActionError(ipcErrorMessage(caught))
    }
  }

  const setRecruitable = async (bot: BotRecord, recruitable: boolean) => {
    try {
      await window.noopDesktop.bots.update(bot.botId, { recruitable })
    } catch (caught) {
      setActionError(ipcErrorMessage(caught))
    }
  }

  const selectedBot = view.kind === 'bot' ? (bots.find((bot) => bot.botId === view.botId) ?? null) : null

  // A bot hidden from the sidebar is unhidden here.
  const showInSidebar = (bot: BotRecord) =>
    updateSidebar({ hiddenBotIds: getSidebarState().hiddenBotIds.filter((id) => id !== bot.botId) })

  const actions = {
    startChat,
    deleteBot,
    setRecruitable,
    showInSidebar,
    edit: (bot: BotRecord) => setEditorTarget({ mode: 'edit', bot }),
  }

  return (
    <main
      className="col-span-full col-start-2 min-h-0 min-w-0 overflow-y-auto bg-background px-[clamp(28px,5vw,72px)] pt-9 pb-16"
      data-testid="desktop-bots"
    >
      <div className="mx-auto grid max-w-[960px] gap-5">
        {view.kind === 'list' || (view.kind === 'bot' && !selectedBot && snapshot) ? (
          <>
            <header className="grid grid-cols-[38px_minmax(0,1fr)_auto] items-start gap-3.5" data-tour="bot-teams">
              <span className="grid size-[38px] place-items-center rounded-lg border bg-card text-primary">
                <Users size={20} />
              </span>
              <div className="min-w-0">
                <h1 className="text-[21px] font-semibold tracking-tight text-foreground">Bots</h1>
                <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">
                  Named teammates with their own charter, memory, and default agent. A bot can recruit
                  others, delegate work, and bring the results back.
                </p>
              </div>
              <div className="flex items-center gap-2">
                <Button type="button" variant="outline" onClick={() => onViewChange({ kind: 'user' })}>
                  <UserRound size={15} aria-hidden="true" />
                  About you
                </Button>
                <Button type="button" data-testid="bots-new" onClick={() => setEditorTarget({ mode: 'create' })}>
                  <Plus size={15} aria-hidden="true" />
                  New bot
                </Button>
              </div>
            </header>

            {error ? <ErrorLine message={error} /> : null}
            {actionError ? <ErrorLine message={actionError} /> : null}
            {snapshot?.problems.length ? (
              <p className="rounded-md border border-warning-border bg-warning-soft px-3 py-2 text-xs text-warning">
                {snapshot.problems.length} bot folder{snapshot.problems.length === 1 ? '' : 's'} could not be read
                and {snapshot.problems.length === 1 ? 'is' : 'are'} hidden:{' '}
                {snapshot.problems.map((problem) => problem.botId).join(', ')}.
              </p>
            ) : null}

            {!snapshot ? (
              <div className="flex items-center gap-2 py-10 text-xs text-muted-foreground">
                <Loader2 className="size-4 animate-spin" /> Loading bots…
              </div>
            ) : bots.length === 0 ? (
              <EmptyRoster onCreate={() => setEditorTarget({ mode: 'create' })} />
            ) : (
              <ul className="grid grid-cols-[repeat(auto-fill,minmax(280px,1fr))] gap-3" aria-label="Bots">
                {bots.map((bot) => (
                  <BotCard
                    key={bot.botId}
                    bot={bot}
                    origin={botOriginLabel(bot, bots)}
                    agentName={agentName(bot.harness)}
                    canStartChat={canStartChat}
                    starting={startingBotId === bot.botId}
                    hidden={sidebar.hiddenBotIds.includes(bot.botId)}
                    onOpen={() => onViewChange({ kind: 'bot', botId: bot.botId, tab: 'profile' })}
                    actions={actions}
                  />
                ))}
              </ul>
            )}
          </>
        ) : view.kind === 'user' ? (
          <>
            <DetailHeader onBack={() => onViewChange({ kind: 'list' })} onBackToChat={onBack}>
              <span className="grid size-10 place-items-center rounded-full border bg-card text-primary">
                <UserRound size={19} />
              </span>
              <div className="min-w-0">
                <h1 className="text-[19px] font-semibold tracking-tight text-foreground">About you</h1>
                <p className="mt-1 text-xs text-muted-foreground">
                  What every bot knows about you (USER.md). Bots add to it as they learn; you can edit or
                  undo anything.
                </p>
              </div>
            </DetailHeader>
            <section className="rounded-xl border bg-inset p-5">
              <MemoryPanel
                target={{ layer: 'user' }}
                bots={bots}
                emptyHint="Nothing yet. Bots save what they learn about you here — your preferences, your stack, how you like to work."
              />
            </section>
          </>
        ) : selectedBot && view.kind === 'bot' ? (
          <>
            <DetailHeader onBack={() => onViewChange({ kind: 'list' })} onBackToChat={onBack}>
              <BotAvatar bot={selectedBot} size={44} />
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h1 className="text-[19px] font-semibold tracking-tight text-foreground">{selectedBot.name}</h1>
                  <HarnessBadge harness={selectedBot.harness} name={agentName(selectedBot.harness)} />
                </div>
                <p className="mt-1 text-xs text-muted-foreground">
                  {botOriginLabel(selectedBot, bots)}
                  {selectedBot.modelRef ? ` · ${selectedBot.modelRef}` : ''}
                </p>
              </div>
              <div className="flex items-center gap-2">
                <Button type="button" variant="outline" onClick={() => actions.edit(selectedBot)}>
                  <Pencil size={14} aria-hidden="true" />
                  Edit
                </Button>
                <Button
                  type="button"
                  disabled={!canStartChat || startingBotId !== null}
                  title={canStartChat ? undefined : 'Open a local project first'}
                  onClick={() => void startChat(selectedBot.botId)}
                >
                  {startingBotId === selectedBot.botId ? (
                    <Loader2 size={14} className="animate-spin" aria-hidden="true" />
                  ) : (
                    <MessageSquarePlus size={14} aria-hidden="true" />
                  )}
                  Start chat
                </Button>
              </div>
            </DetailHeader>
            {actionError ? <ErrorLine message={actionError} /> : null}
            <Tabs
              value={view.tab}
              onValueChange={(tab) =>
                onViewChange({ kind: 'bot', botId: selectedBot.botId, tab: tab as 'profile' | 'memory' })
              }
              className="gap-4"
            >
              <TabsList>
                <TabsTrigger value="profile">Profile</TabsTrigger>
                <TabsTrigger value="memory">
                  <Brain aria-hidden="true" /> Memory
                </TabsTrigger>
              </TabsList>
              <TabsContent value="profile">
                <BotProfile
                  bot={selectedBot}
                  onRecruitableChange={(value) => void setRecruitable(selectedBot, value)}
                  onDelete={() => void deleteBot(selectedBot)}
                  onOpenAboutYou={() => onViewChange({ kind: 'user' })}
                />
              </TabsContent>
              <TabsContent value="memory">
                <section className="rounded-xl border bg-inset p-5">
                  <MemoryPanel
                    target={{ layer: 'bot', botId: selectedBot.botId }}
                    bots={bots}
                    emptyHint={`${selectedBot.name} has no notes yet. It saves what it learns while working — project conventions, decisions, lessons — and you can add your own.`}
                  />
                </section>
              </TabsContent>
            </Tabs>
          </>
        ) : (
          <div className="flex items-center gap-2 py-10 text-xs text-muted-foreground">
            <Loader2 className="size-4 animate-spin" /> Loading…
          </div>
        )}
      </div>

      <BotEditorDialog
        target={editorTarget}
        templates={templates}
        availableAgents={availableAgents}
        existingBots={bots}
        onClose={() => setEditorTarget(null)}
        onSaved={(bot) => {
          if (editorTarget?.mode === 'create') {
            onViewChange({ kind: 'bot', botId: bot.botId, tab: 'profile' })
          }
        }}
      />
    </main>
  )
}

type CardActions = {
  startChat: (botId: string) => Promise<void>
  deleteBot: (bot: BotRecord) => Promise<void>
  setRecruitable: (bot: BotRecord, value: boolean) => Promise<void>
  showInSidebar: (bot: BotRecord) => void
  edit: (bot: BotRecord) => void
}

function BotCard({
  bot,
  origin,
  agentName,
  canStartChat,
  starting,
  hidden,
  onOpen,
  actions,
}: {
  bot: BotRecord
  origin: string
  agentName: string
  canStartChat: boolean
  starting: boolean
  hidden: boolean
  onOpen: () => void
  actions: CardActions
}) {
  return (
    <li
      className="group relative flex min-w-0 flex-col gap-3 rounded-xl border bg-card p-4 transition-colors hover:border-foreground/20"
      data-testid={`bot-card-${bot.botId}`}
      style={{ boxShadow: `inset 3px 0 0 ${botAccentColor(bot)}` }}
    >
      <div className="flex min-w-0 items-start gap-3">
        <BotAvatar bot={bot} size={40} />
        <div className="min-w-0 flex-1">
          <button
            type="button"
            onClick={onOpen}
            className="block max-w-full cursor-pointer truncate text-left text-sm font-semibold text-foreground outline-none after:absolute after:inset-0 after:rounded-xl focus-visible:after:ring-2 focus-visible:after:ring-ring/50"
          >
            {bot.name}
          </button>
          <p className="mt-0.5 truncate text-[11px] text-muted-foreground">
            {origin}
            {hidden ? ' · Hidden from sidebar' : ''}
          </p>
        </div>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label={`More actions for ${bot.name}`}
              className="relative z-10"
            >
              <MoreHorizontal />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onSelect={() => actions.edit(bot)}>
              <Pencil /> Edit
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={onOpen}>
              <Brain /> Memory & profile
            </DropdownMenuItem>
            {hidden ? (
              <DropdownMenuItem onSelect={() => actions.showInSidebar(bot)}>
                <Eye /> Show in sidebar
              </DropdownMenuItem>
            ) : null}
            <DropdownMenuSeparator />
            <DropdownMenuItem className="text-destructive focus:text-destructive" onSelect={() => void actions.deleteBot(bot)}>
              <Trash2 /> Delete
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      <p className="line-clamp-2 min-h-[2.6em] text-xs leading-relaxed text-ink-secondary">
        {charterSummary(bot.charter) || <span className="text-muted-foreground italic">No charter yet.</span>}
      </p>

      <div className="relative z-10 mt-auto flex flex-wrap items-center justify-between gap-2">
        <HarnessBadge harness={bot.harness} name={agentName} />
        <div className="flex items-center gap-2">
          <label className="flex cursor-pointer items-center gap-1.5 text-[11px] text-muted-foreground" title="Let other bots recruit this bot">
            <Switch
              checked={bot.recruitable}
              onCheckedChange={(value) => void actions.setRecruitable(bot, value)}
              aria-label={`Let other bots recruit ${bot.name}`}
              className="scale-90"
            />
            Recruitable
          </label>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={!canStartChat || starting}
            title={canStartChat ? undefined : 'Open a local project first'}
            onClick={() => void actions.startChat(bot.botId)}
          >
            {starting ? <Loader2 className="animate-spin" /> : <MessageSquarePlus />}
            Chat
          </Button>
        </div>
      </div>
    </li>
  )
}

function BotProfile({
  bot,
  onRecruitableChange,
  onDelete,
  onOpenAboutYou,
}: {
  bot: BotRecord
  onRecruitableChange: (value: boolean) => void
  onDelete: () => void
  onOpenAboutYou: () => void
}) {
  return (
    <div className="grid gap-3.5">
      <section className="rounded-xl border bg-inset p-5">
        <h2 className="text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">Charter</h2>
        {bot.charter ? (
          <p className="mt-2 text-[13px] leading-relaxed whitespace-pre-wrap text-foreground">{bot.charter}</p>
        ) : (
          <p className="mt-2 text-xs text-muted-foreground italic">No charter yet. Edit the bot to give it one.</p>
        )}
        {bot.capabilities.length > 0 ? (
          <div className="mt-4 flex flex-wrap gap-1.5">
            {bot.capabilities.map((cap) => (
              <Badge key={cap} variant="secondary">
                {cap}
              </Badge>
            ))}
          </div>
        ) : null}
      </section>
      <section className="grid gap-0 divide-y divide-border-subtle rounded-xl border bg-inset">
        <label className="flex cursor-pointer items-center justify-between gap-4 px-5 py-3.5">
          <span className="min-w-0">
            <span className="block text-xs font-medium text-foreground">Allow other bots to recruit this bot</span>
            <span className="mt-0.5 block text-[11px] text-muted-foreground">
              A lead bot can bring {bot.name} onto a team and delegate tasks to it.
            </span>
          </span>
          <Switch checked={bot.recruitable} onCheckedChange={onRecruitableChange} aria-label="Allow other bots to recruit this bot" />
        </label>
        <div className="flex items-center justify-between gap-4 px-5 py-3.5">
          <span className="min-w-0">
            <span className="block text-xs font-medium text-foreground">Shared memory</span>
            <span className="mt-0.5 block text-[11px] text-muted-foreground">
              Every bot also reads what it knows about you.
            </span>
          </span>
          <Button type="button" size="sm" variant="outline" onClick={onOpenAboutYou}>
            <UserRound /> About you
          </Button>
        </div>
        <div className="flex items-center justify-between gap-4 px-5 py-3.5">
          <span className="min-w-0">
            <span className="block text-xs font-medium text-foreground">Delete bot</span>
            <span className="mt-0.5 block text-[11px] text-muted-foreground">
              Moves {bot.name} and its memory to the trash folder.
            </span>
          </span>
          <Button type="button" size="sm" variant="outline" className="hover:text-destructive" onClick={onDelete}>
            <Trash2 /> Delete
          </Button>
        </div>
      </section>
    </div>
  )
}

function DetailHeader({
  onBack,
  onBackToChat,
  children,
}: {
  onBack: () => void
  onBackToChat: () => void
  children: ReactNode
}) {
  return (
    <header className="grid gap-4">
      <div className="flex items-center justify-between">
        <Button type="button" variant="ghost" size="sm" className="-ml-2.5 text-muted-foreground" onClick={onBack}>
          <ArrowLeft /> All bots
        </Button>
        <Button type="button" variant="ghost" size="sm" className="text-muted-foreground" onClick={onBackToChat}>
          Back to chat
        </Button>
      </div>
      <div className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-3.5">{children}</div>
    </header>
  )
}

export function HarnessBadge({ harness, name, className }: { harness: DesktopLocalAgentId; name: string; className?: string }) {
  return (
    <span
      className={cn(
        'inline-flex shrink-0 items-center gap-1 rounded-full border border-border-subtle bg-inset px-2 py-0.5 text-[11px] font-medium text-ink-secondary',
        className
      )}
    >
      <LocalAgentIcon agentId={harness} size={12} />
      {name}
    </span>
  )
}

function EmptyRoster({ onCreate }: { onCreate: () => void }) {
  return (
    <div className="grid place-items-center gap-3 rounded-xl border border-dashed border-border px-6 py-14 text-center">
      <div>
        <h2 className="text-sm font-semibold text-foreground">No bots yet</h2>
        <p className="mt-1 max-w-sm text-xs leading-relaxed text-muted-foreground">
          Create a bot from a template — a Coder, a Copywriter, a Reviewer — or write your own charter.
        </p>
      </div>
      <Button type="button" onClick={onCreate}>
        <Plus size={15} /> New bot
      </Button>
    </div>
  )
}

function ErrorLine({ message }: { message: string }) {
  return (
    <p role="alert" className="rounded-md border border-danger-border bg-danger-soft px-3 py-2 text-xs text-destructive">
      {message}
    </p>
  )
}
