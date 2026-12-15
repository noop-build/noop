import { Brain, ExternalLink, Loader2, Plus, Undo2 } from 'lucide-react'
import { useMemo, useState } from 'react'
import type { BotRecord, MemoryEvent } from '@noop-build/agent-runtime-contracts'
import { Button } from '../ui/button'
import { cn } from '../../lib/utils'
import type { AgentHarnessId } from '../../catalog'
import {
  ipcErrorMessage,
  memoryEventIndicator,
  memoryEventsForThread,
  undoableMemoryEventIds,
  type MemoryEventIndicator,
} from '../../bots-ui-model'
import { LocalAgentIcon } from '../LocalAgentIcon'
import { BotAvatar } from './BotAvatar'

export type BotChatChipProps = {
  bot: BotRecord
  /** The viewed chat has a turn running: running motion plus the ring (this is the current view). */
  running?: boolean
  /** Opens the bot. Without it the chip is a non-interactive label. */
  onOpen?: () => void
}

/** The conversation header's "who you are talking to": emoji + name, opens the bot. */
export function BotChatChip({ bot, running = false, onOpen }: BotChatChipProps) {
  if (!onOpen) {
    return (
      <span
        data-testid="conversation-bot-chip"
        title={`Talking to ${bot.name}`}
        className="inline-flex min-w-0 shrink items-center gap-1.5 rounded-full border border-border-subtle bg-inset py-0.5 pr-2 pl-0.5 text-[11.5px] font-medium text-foreground"
      >
        <BotAvatar bot={bot} size={18} running={running} ring={running} />
        <span className="max-w-[12ch] min-w-0 truncate">{bot.name}</span>
      </span>
    )
  }
  return (
    <button
      type="button"
      onClick={onOpen}
      data-testid="conversation-bot-chip"
      title={`Talking to ${bot.name} — open bot`}
      className="inline-flex min-w-0 shrink cursor-pointer items-center gap-1.5 rounded-full border border-border-subtle bg-inset py-0.5 pr-2 pl-0.5 text-[11.5px] font-medium text-foreground transition-colors outline-none hover:border-border hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-ring/50"
    >
      <BotAvatar bot={bot} size={18} running={running} ring={running} />
      {/* Up to 12 characters when there is room. No min-width: a floor here makes the
          name spill out of the shrunken chip and over the next header item. */}
      <span className="max-w-[12ch] min-w-0 truncate">{bot.name}</span>
    </button>
  )
}

const pickerButtonClass =
  'inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border px-2 text-xs font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring/50 disabled:cursor-default disabled:opacity-60'

/** The agent fields BotPickerRow reads; a host passes its richer agent records. */
export type BotPickerAgent = {
  id: AgentHarnessId
  name: string
  availability: string
  managed: boolean
}

export type BotPickerRowProps<A extends BotPickerAgent> = {
  bots: readonly BotRecord[]
  /** Local agents; the ones turned on in onboarding and installed get a one-click button. */
  agents: readonly A[]
  selectedBotId: string | null
  /** The bot whose chat is starting: shown as chosen, with a spinner. */
  startingBotId?: string | null
  disabled: boolean
  onPick: (botId: string) => void
  /** Creates a bot on this agent and opens its chat. */
  onQuickCreate: (agent: A) => Promise<void>
  onManage: () => void
  onCreate: () => void
  /** Opens the bot so the user can write its intro; shown on bots that have none. */
  onAddIntro?: (botId: string) => void
}

/**
 * Empty-chat bot picker: which bot this new chat talks to. With no bots, it
 * offers a one-click bot per connected agent, or the full New bot form.
 */
export function BotPickerRow<A extends BotPickerAgent>({
  bots,
  agents,
  selectedBotId,
  startingBotId = null,
  disabled,
  onPick,
  onQuickCreate,
  onManage,
  onCreate,
  onAddIntro,
}: BotPickerRowProps<A>) {
  const chosenBotId = startingBotId ?? selectedBotId
  const [creatingAgentId, setCreatingAgentId] = useState<string | null>(null)
  const [createError, setCreateError] = useState<string | null>(null)
  if (bots.length === 0) {
    const connected = agents.filter((agent) => agent.availability === 'detected' && agent.managed)
    return (
      <div className="grid justify-items-center gap-3" data-testid="conversation-bot-picker">
        <div className="grid gap-1">
          <span className="text-base font-medium text-foreground">Create your first bot</span>
          <span className="max-w-[360px] text-sm text-muted-foreground">
            Every chat is with a bot. Pick the agent it runs on, then start chatting.
          </span>
        </div>
        {connected.length > 0 ? (
          <div className="flex flex-wrap justify-center gap-1.5">
            {connected.map((agent) => (
              <button
                key={agent.id}
                type="button"
                disabled={disabled || creatingAgentId !== null}
                onClick={async () => {
                  setCreatingAgentId(agent.id)
                  setCreateError(null)
                  try {
                    await onQuickCreate(agent)
                  } catch (caught) {
                    setCreateError(ipcErrorMessage(caught))
                  } finally {
                    setCreatingAgentId(null)
                  }
                }}
                className={cn(pickerButtonClass, 'border-border bg-card text-ink-secondary hover:text-foreground')}
              >
                <LocalAgentIcon agentId={agent.id} size={20} />
                {agent.name}
              </button>
            ))}
          </div>
        ) : null}
        {createError ? <p className="text-[11px] text-destructive">{createError}</p> : null}
        <Button type="button" size="sm" onClick={onCreate}>
          New bot
        </Button>
      </div>
    )
  }
  return (
    <div className="grid w-[min(560px,100%)] gap-2 text-left" data-testid="conversation-bot-picker">
      <span className="px-3 text-sm font-medium text-muted-foreground">Talk to</span>
      {/* No scroll area of its own: a long list scrolls with the chat pane. */}
      <div className="flex flex-col gap-0.5" role="radiogroup" aria-label="Bot for this chat">
        {bots.map((bot) => {
          const chosen = chosenBotId === bot.botId
          const starting = startingBotId === bot.botId
          const intro = bot.intro?.trim()
          return (
            <div
              key={bot.botId}
              className={cn(
                'flex items-center rounded-xl transition-colors',
                chosen ? 'bg-coral-soft/40' : 'hover:bg-accent/60'
              )}
            >
              <button
                type="button"
                role="radio"
                aria-checked={chosen}
                aria-busy={starting}
                disabled={disabled}
                onClick={() => onPick(bot.botId)}
                className={cn(
                  'flex min-h-12 min-w-0 flex-1 cursor-pointer items-center gap-4 rounded-xl px-3 py-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring/50 disabled:cursor-default disabled:opacity-60',
                  chosen ? 'text-foreground' : 'text-ink-secondary hover:text-foreground',
                  // The starting bot stays at full strength while the others dim.
                  starting && 'disabled:opacity-100'
                )}
              >
                {/* A fixed share for the name so the intros line up down the list. */}
                <span className="flex min-w-0 shrink-0 basis-[36%] items-center gap-2.5">
                  <BotAvatar bot={bot} size={24} />
                  <span className="min-w-0 truncate text-sm font-medium">{bot.name}</span>
                </span>
                {intro ? (
                  <span className="line-clamp-2 min-w-0 flex-1 text-xs leading-snug text-muted-foreground" title={intro}>
                    {intro}
                  </span>
                ) : null}
                {starting ? (
                  <Loader2 className="ml-auto size-3.5 shrink-0 animate-spin text-muted-foreground" aria-hidden="true" />
                ) : null}
              </button>
              {!intro && onAddIntro ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  className="mr-2 shrink-0 text-muted-foreground"
                  onClick={() => onAddIntro(bot.botId)}
                >
                  <Plus /> Add intro
                </Button>
              ) : null}
            </div>
          )
        })}
      </div>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="h-8 justify-self-start px-3 text-xs text-muted-foreground"
        onClick={onManage}
      >
        Manage bots
      </Button>
    </div>
  )
}

export type ThreadMemoryNotesProps = {
  threadId: string | null
  events: readonly MemoryEvent[]
  bots: readonly BotRecord[]
  onOpen: (target: MemoryEventIndicator['target']) => void
  /** Undoes one memory write. */
  onUndo: (eventId: string) => Promise<unknown>
}

/** Inline "Saved a memory" notes for one thread, at the end of the transcript. */
export function ThreadMemoryNotes({ threadId, events, bots, onOpen, onUndo }: ThreadMemoryNotesProps) {
  const threadEvents = useMemo(() => memoryEventsForThread(events, threadId), [events, threadId])
  const undoable = useMemo(() => undoableMemoryEventIds(events), [events])
  const [busyId, setBusyId] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  if (threadEvents.length === 0) return null
  return (
    <div className="@container mx-auto grid w-[min(720px,calc(100%-42px))] gap-1.5 pb-6" data-testid="thread-memory-notes">
      {threadEvents.map((event) => {
        const view = memoryEventIndicator(event, bots)
        return (
          <div
            key={event.id}
            role="status"
            // Narrow panes put the actions on their own row so the text keeps the full width.
            className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-2.5 gap-y-1 rounded-lg border border-border-subtle bg-inset px-3 py-2 text-xs @[26rem]:grid-cols-[auto_minmax(0,1fr)_auto]"
          >
            <Brain className="mt-0.5 size-3.5 self-start text-primary @[26rem]:mt-0 @[26rem]:self-center" aria-hidden="true" />
            <span className="min-w-0">
              <span className="font-medium text-foreground">{view.verb}</span>
              <span className="text-muted-foreground"> · {view.layerLabel}</span>
              {view.text ? (
                <span className="mt-0.5 block truncate text-ink-secondary" title={view.text}>
                  {view.text}
                </span>
              ) : null}
            </span>
            <span className="col-start-2 -ml-2 flex items-center gap-0.5 @[26rem]:col-start-auto @[26rem]:ml-0">
              {undoable.has(event.id) ? (
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  disabled={busyId !== null}
                  onClick={async () => {
                    setBusyId(event.id)
                    setError(null)
                    try {
                      await onUndo(event.id)
                    } catch (caught) {
                      setError(ipcErrorMessage(caught))
                    } finally {
                      setBusyId(null)
                    }
                  }}
                >
                  <Undo2 /> Undo
                </Button>
              ) : null}
              <Button type="button" size="xs" variant="ghost" onClick={() => onOpen(view.target)}>
                <ExternalLink /> Open
              </Button>
            </span>
          </div>
        )
      })}
      {error ? <p className="px-1 text-[11px] text-destructive">{error}</p> : null}
    </div>
  )
}
