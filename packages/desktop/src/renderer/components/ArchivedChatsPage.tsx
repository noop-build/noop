import { Archive, ArchiveRestore, Search, Trash2 } from 'lucide-react'
import { useMemo, useState } from 'react'
import { Button } from '@/components/ui/button'
import { confirmDialog } from '@/lib/confirm-dialog'
import type { BotRecord } from '../../core/bots'
import { groupBotSidebar } from '@noop-build/unified-chat-ui'
import type { AgentThread } from '../hooks/useAgentWorkspace'
import type { Team, TeamParty } from '../../shared/desktop-api'
import { ipcErrorMessage } from '@noop-build/unified-chat-ui'
import { getSidebarState, updateSidebar, useSidebarState } from '../hooks/useSidebarState'
import { BotAvatar } from './bots/BotAvatar'
import { threadTitle } from './BotSidebar'

/** Archived chats (docs/design/bot-sidebar.md §2.5): grouped by bot, newest first, with Unarchive and Delete. */
export function ArchivedChatsPage({
  bots,
  threadBots,
  threads,
  teams,
  parties,
  recaps,
  onDeleteThreads,
}: {
  bots: readonly BotRecord[]
  threadBots: Record<string, string>
  threads: AgentThread[]
  teams: Team[]
  parties: TeamParty[]
  recaps?: Readonly<Record<string, { title?: string | null }>>
  /** Throws (keeping the sidebar state) when the chat fails to close. */
  onDeleteThreads: (threadIds: string[]) => Promise<void>
}) {
  const sidebar = useSidebarState()
  const [query, setQuery] = useState('')
  const [error, setError] = useState<string | null>(null)
  const byBot = useMemo(() => {
    const { archived } = groupBotSidebar({
      bots,
      threadBots,
      threads,
      parties,
      teams,
      state: sidebar,
      titleOf: (thread) => sidebar.threadTitles[thread.threadId] ?? threadTitle(thread, recaps),
    })
    const q = query.trim().toLowerCase()
    const groups = new Map<string, typeof archived>()
    const nameOf = (botId: string) => bots.find((bot) => bot.botId === botId)?.name ?? botId
    for (const item of archived) {
      if (q && !`${item.title}\n${item.thread.preview}\n${nameOf(item.botId)}`.toLowerCase().includes(q)) continue
      const list = groups.get(item.botId) ?? []
      list.push(item)
      groups.set(item.botId, list)
    }
    return [...groups.entries()].map(([botId, items]) => ({
      bot: bots.find((bot) => bot.botId === botId) ?? null,
      botId,
      items,
    }))
  }, [bots, parties, query, recaps, sidebar, teams, threadBots, threads])

  const unarchive = (threadId: string) => {
    const { [threadId]: _removed, ...rest } = getSidebarState().archivedThreadIds
    updateSidebar({ archivedThreadIds: rest })
  }

  const remove = async (threadId: string, title: string) => {
    if (
      !(await confirmDialog('The chat is closed and deleted. This cannot be undone.', {
        title: `Delete "${title}"?`,
        confirmLabel: 'Delete chat',
        destructive: true,
      }))
    ) {
      return
    }
    setError(null)
    try {
      await onDeleteThreads([threadId])
    } catch (caught) {
      setError(ipcErrorMessage(caught))
    }
  }

  return (
    <main
      className="col-span-full col-start-2 min-h-0 min-w-0 overflow-y-auto bg-background px-[clamp(28px,5vw,72px)] pt-9 pb-16"
      data-testid="desktop-archived-chats"
    >
      <div className="mx-auto grid max-w-[760px] gap-5">
        <header className="flex items-center gap-3">
          <span className="grid size-[38px] place-items-center rounded-lg border bg-card text-primary">
            <Archive size={20} />
          </span>
          <h1 className="text-[21px] font-semibold tracking-tight text-foreground">Archived chats</h1>
        </header>
        {error ? (
          <p role="alert" className="rounded-md border border-danger-border bg-danger-soft px-3 py-2 text-xs text-destructive">
            {error}
          </p>
        ) : null}
        <label className="flex h-8 items-center gap-2 rounded-md border border-input bg-field px-2.5">
          <Search className="size-3.5 text-muted-foreground" aria-hidden="true" />
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search archived chats"
            aria-label="Search archived chats"
            className="min-w-0 flex-1 bg-transparent text-[13px] outline-none placeholder:text-muted-foreground/70"
          />
        </label>
        {byBot.length === 0 ? (
          <p className="py-8 text-center text-xs text-muted-foreground">
            {query ? 'No matching archived chats.' : 'No archived chats.'}
          </p>
        ) : (
          byBot.map(({ bot, botId, items }) => (
            <section key={botId} className="grid gap-1.5">
              <h2 className="flex items-center gap-2 text-xs font-semibold text-muted-foreground">
                <BotAvatar bot={bot} size={18} />
                {bot?.name ?? botId}
              </h2>
              <ul className="grid divide-y divide-border-subtle rounded-lg border bg-card">
                {items.map((item) => (
                  <li key={item.thread.threadId} className="flex items-center gap-3 px-3 py-2">
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-[13px] text-foreground">{item.title}</p>
                      <p className="text-[11px] text-muted-foreground">
                        Archived {new Date(item.archivedAt).toLocaleString()}
                      </p>
                    </div>
                    <Button type="button" size="sm" variant="outline" onClick={() => unarchive(item.thread.threadId)}>
                      <ArchiveRestore /> Unarchive
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="hover:text-destructive"
                      onClick={() => void remove(item.thread.threadId, item.title)}
                    >
                      <Trash2 /> Delete
                    </Button>
                  </li>
                ))}
              </ul>
            </section>
          ))
        )}
      </div>
    </main>
  )
}
