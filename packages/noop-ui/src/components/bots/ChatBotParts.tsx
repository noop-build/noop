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
        className="ucu:inline-flex ucu:min-w-0 ucu:shrink ucu:items-center ucu:gap-1.5 ucu:rounded-full ucu:border ucu:border-border-subtle ucu:bg-inset ucu:py-0.5 ucu:pr-2 ucu:pl-0.5 ucu:text-[11.5px] ucu:font-medium ucu:text-foreground"
      >
        <BotAvatar bot={bot} size={18} running={running} ring={running} />
        <span className="ucu:max-w-[12ch] ucu:min-w-0 ucu:truncate">{bot.name}</span>
      </span>
    )
  }
  return (
    <button
      type="button"
      onClick={onOpen}
      data-testid="conversation-bot-chip"
      title={`Talking to ${bot.name} — open bot`}
      className="ucu:inline-flex ucu:min-w-0 ucu:shrink ucu:cursor-pointer ucu:items-center ucu:gap-1.5 ucu:rounded-full ucu:border ucu:border-border-subtle ucu:bg-inset ucu:py-0.5 ucu:pr-2 ucu:pl-0.5 ucu:text-[11.5px] ucu:font-medium ucu:text-foreground ucu:transition-colors ucu:outline-none ucu:hover:border-border ucu:hover:bg-accent/60 ucu:focus-visible:ring-2 ucu:focus-visible:ring-ring/50"
    >
      <BotAvatar bot={bot} size={18} running={running} ring={running} />
      {/* Up to 12 characters when there is room. No min-width: a floor here makes the
          name spill out of the shrunken chip and over the next header item. */}
      <span className="ucu:max-w-[12ch] ucu:min-w-0 ucu:truncate">{bot.name}</span>
    </button>
  )
}

const pickerButtonClass =
  'ucu:inline-flex ucu:h-8 ucu:cursor-pointer ucu:items-center ucu:gap-1.5 ucu:rounded-lg ucu:border ucu:px-2 ucu:text-xs ucu:font-medium ucu:transition-colors ucu:outline-none ucu:focus-visible:ring-2 ucu:focus-visible:ring-ring/50 ucu:disabled:cursor-default ucu:disabled:opacity-60'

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
      <div className="ucu:grid ucu:justify-items-center ucu:gap-3" data-testid="conversation-bot-picker">
        <div className="ucu:grid ucu:gap-1">
          <span className="ucu:text-base ucu:font-medium ucu:text-foreground">Create your first bot</span>
          <span className="ucu:max-w-[360px] ucu:text-sm ucu:text-muted-foreground">
            Every chat is with a bot. Pick the agent it runs on, then start chatting.
          </span>
        </div>
        {connected.length > 0 ? (
          <div className="ucu:flex ucu:flex-wrap ucu:justify-center ucu:gap-1.5">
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
                className={cn(pickerButtonClass, 'ucu:border-border ucu:bg-card ucu:text-ink-secondary ucu:hover:text-foreground')}
              >
                <LocalAgentIcon agentId={agent.id} size={20} />
                {agent.name}
              </button>
            ))}
          </div>
        ) : null}
        {createError ? <p className="ucu:text-[11px] ucu:text-destructive">{createError}</p> : null}
        <Button type="button" size="sm" onClick={onCreate}>
          New bot
        </Button>
      </div>
    )
  }
  return (
    <div className="ucu:grid ucu:w-[min(560px,100%)] ucu:gap-2 ucu:text-left" data-testid="conversation-bot-picker">
      <span className="ucu:px-3 ucu:text-sm ucu:font-medium ucu:text-muted-foreground">Talk to</span>
      {/* No scroll area of its own: a long list scrolls with the chat pane. */}
      <div className="ucu:flex ucu:flex-col ucu:gap-0.5" role="radiogroup" aria-label="Bot for this chat">
        {bots.map((bot) => {
          const chosen = chosenBotId === bot.botId
          const starting = startingBotId === bot.botId
          const intro = bot.intro?.trim()
          return (
            <div
              key={bot.botId}
              className={cn(
                'ucu:flex ucu:items-center ucu:rounded-xl ucu:transition-colors',
                chosen ? 'ucu:bg-coral-soft/40' : 'ucu:hover:bg-accent/60'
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
                  'ucu:flex ucu:min-h-12 ucu:min-w-0 ucu:flex-1 ucu:cursor-pointer ucu:items-center ucu:gap-4 ucu:rounded-xl ucu:px-3 ucu:py-2 ucu:text-left ucu:outline-none ucu:focus-visible:ring-2 ucu:focus-visible:ring-ring/50 ucu:disabled:cursor-default ucu:disabled:opacity-60',
                  chosen ? 'ucu:text-foreground' : 'ucu:text-ink-secondary ucu:hover:text-foreground',
                  // The starting bot stays at full strength while the others dim.
                  starting && 'ucu:disabled:opacity-100'
                )}
              >
                {/* A fixed share for the name so the intros line up down the list. */}
                <span className="ucu:flex ucu:min-w-0 ucu:shrink-0 ucu:basis-[36%] ucu:items-center ucu:gap-2.5">
                  <BotAvatar bot={bot} size={24} />
                  <span className="ucu:min-w-0 ucu:truncate ucu:text-sm ucu:font-medium">{bot.name}</span>
                </span>
                {intro ? (
                  <span className="ucu:line-clamp-2 ucu:min-w-0 ucu:flex-1 ucu:text-xs ucu:leading-snug ucu:text-muted-foreground" title={intro}>
                    {intro}
                  </span>
                ) : null}
                {starting ? (
                  <Loader2 className="ucu:ml-auto ucu:size-3.5 ucu:shrink-0 ucu:animate-spin ucu:text-muted-foreground" aria-hidden="true" />
                ) : null}
              </button>
              {!intro && onAddIntro ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  className="ucu:mr-2 ucu:shrink-0 ucu:text-muted-foreground"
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
        className="ucu:h-8 ucu:justify-self-start ucu:px-3 ucu:text-xs ucu:text-muted-foreground"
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
    <div className="ucu:@container ucu:mx-auto ucu:grid ucu:w-[min(720px,calc(100%-48px))] ucu:gap-1.5 ucu:pb-6" data-testid="thread-memory-notes">
      {threadEvents.map((event) => {
        const view = memoryEventIndicator(event, bots)
        return (
          <div
            key={event.id}
            role="status"
            // Narrow panes put the actions on their own row so the text keeps the full width.
            className="ucu:grid ucu:grid-cols-[auto_minmax(0,1fr)] ucu:items-center ucu:gap-x-2.5 ucu:gap-y-1 ucu:rounded-lg ucu:border ucu:border-border-subtle ucu:bg-inset ucu:px-3 ucu:py-2 ucu:text-xs ucu:@[26rem]:grid-cols-[auto_minmax(0,1fr)_auto]"
          >
            <Brain className="ucu:mt-0.5 ucu:size-3.5 ucu:self-start ucu:text-primary ucu:@[26rem]:mt-0 ucu:@[26rem]:self-center" aria-hidden="true" />
            <span className="ucu:min-w-0">
              <span className="ucu:font-medium ucu:text-foreground">{view.verb}</span>
              <span className="ucu:text-muted-foreground"> · {view.layerLabel}</span>
              {view.text ? (
                <span className="ucu:mt-0.5 ucu:block ucu:truncate ucu:text-ink-secondary" title={view.text}>
                  {view.text}
                </span>
              ) : null}
            </span>
            <span className="ucu:col-start-2 ucu:-ml-2 ucu:flex ucu:items-center ucu:gap-0.5 ucu:@[26rem]:col-start-auto ucu:@[26rem]:ml-0">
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
      {error ? <p className="ucu:px-1 ucu:text-[11px] ucu:text-destructive">{error}</p> : null}
    </div>
  )
}
