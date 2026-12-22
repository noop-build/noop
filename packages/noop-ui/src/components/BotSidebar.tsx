import {
  Archive,
  ArchiveRestore,
  Brain,
  ChevronDown,
  ChevronRight,
  Copy,
  Crosshair,
  EyeOff,
  Folder,
  FolderInput,
  FolderPlus,
  GitFork,
  Mail,
  MailOpen,
  MessageSquare,
  MoreHorizontal,
  Pencil,
  Pin,
  PinOff,
  Plus,
  Search,
  Trash2,
  X,
  type LucideIcon,
} from 'lucide-react'
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type ReactNode,
} from 'react'
import type {
  BotRecord,
  CreateBotInput,
  SidebarState,
  SidebarStatePatch,
  Team,
  TeamMessage,
  TeamParty,
  UpdateBotPatch,
} from '@noop-build/agent-runtime-contracts'
import { Badge } from './ui/badge'
import { Button } from './ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from './ui/dropdown-menu'
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from './ui/tooltip'
import { cn } from '../lib/utils'
import { confirmDialog } from '../lib/confirm-dialog'
import { createFrameThrottle } from '../frame-throttle'
import { getChatAccent, type ChatAccentId } from '../lib/chat-accent'
import type { AgentThread } from '../types'
import {
  dropSectionInSidebar,
  groupBotSidebar,
  groupTeamSidebar,
  latestMessagePreview,
  moveBotInSidebar,
  moveSectionInSidebar,
  threadActivityAt,
  type SidebarBotEntry,
  type SidebarBotTarget,
  type SidebarChat,
} from '../bot-sidebar-model'
import { ipcErrorMessage, type BotTemplateView } from '../bots-ui-model'
import { AvatarCluster } from './GroupChatView'
import { BotAvatar } from './bots/BotAvatar'
import {
  BotEditorDialog,
  type BotAccountChoices,
  type BotEditorAgent,
  type BotEditorDialogProps,
  type BotEditorField,
  type BotEditorTarget,
} from './bots/BotEditorDialog'

const EPOCH = new Date(0).toISOString()
const BOT_DRAG_TYPE = 'application/x-noop-bot'
const SECTION_DRAG_TYPE = 'application/x-noop-section'

type Entry = SidebarBotEntry<BotRecord, AgentThread, TeamParty>
type Chat = SidebarChat<AgentThread, TeamParty>
type Editing = { kind: 'section' | 'chat' | 'group'; id: string } | null

function copyText(text: string) {
  void navigator.clipboard.writeText(text).catch(() => undefined)
}

function newSectionId() {
  return `sec-${crypto.randomUUID().slice(0, 8)}`
}

export type BotSidebarProps = {
  /**
   * The host's current view. The sidebar reads three values: 'agent' (a chat is
   * open), 'group' (a group chat is open) and 'archived' (the archived chats list).
   */
  section: string
  /** Generated recap titles, used when the harness has not named a thread. */
  recaps?: Readonly<Record<string, { title?: string | null }>>
  /** teamId → generated group title. */
  groupAutoTitles?: Readonly<Record<string, string>>
  accentForThread?: (threadId: string) => ChatAccentId
  bots: readonly BotRecord[]
  /** threadId → botId of each chat. */
  threadBots: Record<string, string>
  templates: readonly BotTemplateView[]
  /** Agents the bot editor offers. */
  availableAgents: readonly BotEditorAgent[]
  /** The chats to list under their bots. */
  threads: AgentThread[]
  /** Bot teams; Groups shows nothing without them. */
  teams?: Team[]
  parties?: TeamParty[]
  messages?: TeamMessage[]
  /** The team whose group chat is open (section 'group'). */
  selectedTeamId?: string | null
  selectedThreadId: string | null
  creating: boolean
  /** The sidebar layout (sections, pins, archive, read state, titles). */
  sidebarState: SidebarState
  /** Applies a layout change; the next render must pass the patched state. */
  onUpdateSidebar: (patch: SidebarStatePatch) => void
  onSelectThread: (threadId: string, projectId: string) => void
  onNewChat: (botId: string) => Promise<void> | void
  /** Shows the bot's Memory item when set. */
  onOpenBot?: (botId: string, tab: 'profile' | 'memory') => void
  /** Shows the chat's Fork item when set. */
  onForkThread?: (threadId: string) => Promise<void> | void
  /** Asks first and interrupts when the chat is running; resolves false when cancelled. */
  onArchiveThread: (thread: AgentThread, members: TeamParty[]) => Promise<boolean>
  onSelectGroup?: (teamId: string) => void
  /**
   * Closes and forgets the chats; throws (keeping their sidebar state) when one fails to close.
   * Omit when the host cannot delete chats: the chat menu then has no Delete item.
   */
  onDeleteThreads?: (threadIds: string[]) => Promise<void>
  /** Deletes the bot itself, after its chats were deleted. */
  onDeleteBot: (botId: string) => Promise<unknown>
  /** A host-provided bot the user cannot edit or delete (no Edit bot / Delete bot items). */
  isBuiltInBot?: (botId: string) => boolean
  /** The bot editor's save calls. */
  onCreateBot: (input: Omit<CreateBotInput, 'createdBy'>) => Promise<BotRecord>
  onUpdateBot: (botId: string, patch: UpdateBotPatch) => Promise<BotRecord>
  loadBotAccountChoices?: () => Promise<BotAccountChoices>
  /** Bot editor fields the host does not support; default: all render. */
  botEditorHiddenFields?: readonly BotEditorField[]
  /** Further bot editor options for hosts with fewer features; default: none. */
  botEditorOptions?: Pick<
    BotEditorDialogProps,
    'preselectSingleAgent' | 'hideEmptyTemplatePicker' | 'hasMemoryFeature'
  >
  /** False: creating a bot only adds it to the sidebar, with no chat. Default: true (opens its first chat). */
  startChatOnBotCreate?: boolean
  /**
   * When set, deleting a bot keeps its chats (the host moves them to this bot)
   * instead of deleting them. Default: the bot's chats are deleted first.
   */
  keepChatsOnBotDelete?: { fallbackBotName: string }
  /** Called after Copy bot ID / Copy conversation ID copies the id, e.g. to confirm it. */
  onCopyId?: (kind: 'bot' | 'conversation', id: string) => void
  /**
   * Renames the chat itself (the title is then the same everywhere). Default:
   * the new title is kept in the sidebar layout only.
   */
  onRenameThread?: (threadId: string, title: string) => Promise<unknown> | void
  /** Shows the Archived entry when set. */
  onShowArchived?: () => void
  /** Called by Reveal active chat before it scrolls to the chat. */
  /** Opens the Bots page (all bots, hidden ones included) from the Bots heading. */
  onOpenBots?: () => void
  onRevealActive?: () => void
  /** The Mod+, shortcut. */
  onOpenSettings?: () => void
  /** Content above the search field (e.g. a host window drag strip). */
  header?: ReactNode
  /** Rows under the search field (host navigation). */
  navigation?: ReactNode
  /** Content at the end of the scrolling list; gets the search query (trimmed, lower case). */
  listFooter?: (query: string) => ReactNode
  /** Content between the Archived entry and the toolbar. */
  footerNotice?: ReactNode
  /** Bottom toolbar content. The toolbar, with Reveal active chat, shows when either is set. */
  toolbarStart?: ReactNode
  toolbarEnd?: ReactNode
  resizeHandle?: ReactNode
}

/**
 * The bot-driven left sidebar (docs/design/bot-sidebar.md): Pinned, the
 * user's sections and Unassigned hold bot rows; a bot expands to its chats.
 * Groups lists teams as group chats.
 */
export function BotSidebar({
  section,
  recaps,
  groupAutoTitles,
  accentForThread,
  bots,
  threadBots,
  templates,
  availableAgents,
  threads,
  teams = EMPTY_TEAMS,
  parties = EMPTY_PARTIES,
  messages = EMPTY_MESSAGES,
  selectedTeamId = null,
  selectedThreadId,
  creating,
  sidebarState,
  onUpdateSidebar,
  onSelectThread,
  onNewChat,
  onOpenBot,
  onForkThread,
  onArchiveThread,
  onSelectGroup,
  onDeleteThreads,
  onDeleteBot,
  isBuiltInBot,
  onCreateBot,
  onUpdateBot,
  loadBotAccountChoices,
  botEditorHiddenFields,
  botEditorOptions,
  startChatOnBotCreate = true,
  keepChatsOnBotDelete,
  onCopyId,
  onRenameThread,
  onShowArchived,
  onOpenBots,
  onRevealActive,
  onOpenSettings,
  header,
  navigation,
  listFooter,
  footerNotice,
  toolbarStart,
  toolbarEnd,
  resizeHandle,
}: BotSidebarProps) {
  const sidebar = sidebarState
  // The latest layout for event handlers that build the next patch, including
  // patches applied earlier in the same handler.
  const latestStateRef = useRef(sidebarState)
  const renderedStateRef = useRef(sidebarState)
  if (renderedStateRef.current !== sidebarState) {
    renderedStateRef.current = sidebarState
    latestStateRef.current = sidebarState
  }
  const onUpdateSidebarRef = useRef(onUpdateSidebar)
  onUpdateSidebarRef.current = onUpdateSidebar
  const getSidebarState = useCallback(() => latestStateRef.current, [])
  const updateSidebar = useCallback((patch: SidebarStatePatch) => {
    latestStateRef.current = { ...latestStateRef.current, ...patch }
    onUpdateSidebarRef.current(patch)
  }, [])
  const searchInputRef = useRef<HTMLInputElement | null>(null)
  const listScrollRef = useRef<HTMLDivElement | null>(null)
  const [searchQuery, setSearchQuery] = useState('')
  const [editing, setEditing] = useState<Editing>(null)
  const [editorTarget, setEditorTarget] = useState<BotEditorTarget | null>(null)
  const [editorSectionId, setEditorSectionId] = useState<string | null>(null)
  const [dragKind, setDragKind] = useState<'bot' | 'section' | null>(null)
  /** Where the dragged bot/section would land: a line before or after this row. */
  const [dropHint, setDropHint] = useState<{ id: string; after: boolean; top?: number } | null>(null)
  const [unreadOutOfView, setUnreadOutOfView] = useState<{ above: boolean; below: boolean }>({
    above: false,
    below: false,
  })
  const [actionError, setActionError] = useState<string | null>(null)

  const isMac =
    typeof navigator !== 'undefined' &&
    /mac/i.test(navigator.platform || navigator.userAgent)
  const modSymbol = isMac ? '⌘' : 'Ctrl+'

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const mod = isMac ? event.metaKey : event.ctrlKey
      if (!mod) return
      if (event.key.toLowerCase() === 'k' && !event.shiftKey && !event.altKey) {
        event.preventDefault()
        searchInputRef.current?.focus()
        searchInputRef.current?.select()
      } else if (event.key === ',' && !event.shiftKey && !event.altKey && onOpenSettings) {
        event.preventDefault()
        onOpenSettings()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [isMac, onOpenSettings])

  const localThreads = threads
  // Only member parties drive a thread's state; the leader's comes from its thread.
  const workerByThread = useMemo(
    () =>
      new Map(
        parties
          .filter((p) => p.role === 'member' && p.threadId !== null)
          .map((p) => [p.threadId!, p])
      ),
    [parties]
  )
  const botById = useMemo(() => new Map(bots.map((bot) => [bot.botId, bot])), [bots])

  const titleOf = useCallback(
    (thread: AgentThread) => sidebar.threadTitles[thread.threadId] ?? threadTitle(thread, recaps),
    [recaps, sidebar.threadTitles]
  )

  const normalizedQuery = searchQuery.trim().toLowerCase()
  const groups = useMemo(
    () =>
      groupBotSidebar({
        bots,
        threadBots,
        threads: localThreads,
        parties,
        teams,
        state: sidebar,
        titleOf,
        query: normalizedQuery,
      }),
    [bots, localThreads, normalizedQuery, parties, sidebar, teams, threadBots, titleOf]
  )
  const teamGroups = useMemo(
    () =>
      groupTeamSidebar({
        teams,
        parties,
        messages,
        threads: localThreads,
        state: sidebar,
        autoTitles: groupAutoTitles,
        query: normalizedQuery,
      }),
    [groupAutoTitles, localThreads, messages, normalizedQuery, parties, sidebar, teams]
  )

  // Opening a chat (or new output in the open chat) marks it read.
  const selectedActivity = useMemo(() => {
    const selected = localThreads.find((t) => t.threadId === selectedThreadId)
    return selected ? threadActivityAt(selected) : null
  }, [localThreads, selectedThreadId])
  useEffect(() => {
    if (!selectedThreadId || section !== 'agent' || selectedActivity === null) return
    const now = new Date().toISOString()
    const stamp = selectedActivity > now ? selectedActivity : now
    const current = getSidebarState().lastViewedAt[selectedThreadId]
    if (current && Date.parse(current) >= Date.parse(stamp) - 1000) return
    updateSidebar({ lastViewedAt: { ...getSidebarState().lastViewedAt, [selectedThreadId]: stamp } })
  }, [getSidebarState, section, selectedActivity, selectedThreadId, updateSidebar])

  // "More unreads": unread bot rows scrolled out of view, recomputed at most once per frame.
  const measureUnreads = useMemo(
    () =>
      createFrameThrottle(() => {
        const container = listScrollRef.current
        if (!container) return
        const box = container.getBoundingClientRect()
        let above = false
        let below = false
        for (const el of container.querySelectorAll<HTMLElement>('[data-unread-bot="true"]')) {
          const rect = el.getBoundingClientRect()
          if (rect.bottom < box.top + 4) above = true
          else if (rect.top > box.bottom - 4) below = true
        }
        setUnreadOutOfView((prev) =>
          prev.above === above && prev.below === below ? prev : { above, below }
        )
      }),
    []
  )
  useEffect(() => {
    measureUnreads()
  }, [groups, measureUnreads])
  useEffect(() => () => measureUnreads.cancel(), [measureUnreads])

  const jumpToUnread = useCallback(() => {
    const container = listScrollRef.current
    if (!container) return
    const box = container.getBoundingClientRect()
    const rows = [...container.querySelectorAll<HTMLElement>('[data-unread-bot="true"]')]
    const next =
      rows.find((el) => el.getBoundingClientRect().top > box.bottom - 4) ??
      rows.reverse().find((el) => el.getBoundingClientRect().bottom < box.top + 4)
    next?.scrollIntoView({ block: 'center', behavior: 'smooth' })
  }, [])

  // ---- sidebar state actions ----
  const moveBot = useCallback((botId: string, target: SidebarBotTarget) => {
    updateSidebar(moveBotInSidebar(getSidebarState(), botId, target))
  }, [getSidebarState, updateSidebar])

  const createSection = useCallback((botId?: string) => {
    const state = getSidebarState()
    const id = newSectionId()
    const sections = [...state.sections, { id, name: 'New section', collapsed: false, botIds: [] }]
    updateSidebar(
      botId
        ? moveBotInSidebar({ ...state, sections }, botId, { kind: 'section', sectionId: id })
        : { sections }
    )
    setEditing({ kind: 'section', id })
  }, [getSidebarState, updateSidebar])

  const patchSection = useCallback(
    (sectionId: string, patch: Partial<{ name: string; collapsed: boolean }>) => {
      updateSidebar({
        sections: getSidebarState().sections.map((s) => (s.id === sectionId ? { ...s, ...patch } : s)),
      })
    },
    [getSidebarState, updateSidebar]
  )

  const toggleBotExpanded = useCallback((botId: string, expand?: boolean) => {
    const current = getSidebarState().expandedBotIds
    const isOpen = current.includes(botId)
    const next = expand ?? !isOpen
    if (next === isOpen) return
    updateSidebar({ expandedBotIds: next ? [...current, botId] : current.filter((id) => id !== botId) })
  }, [getSidebarState, updateSidebar])

  const setViewed = useCallback((threadIds: string[], value: string) => {
    if (threadIds.length === 0) return
    const lastViewedAt = { ...getSidebarState().lastViewedAt }
    for (const id of threadIds) lastViewedAt[id] = value
    updateSidebar({ lastViewedAt })
  }, [getSidebarState, updateSidebar])

  const archiveChats = useCallback(
    async (chats: Chat[]) => {
      const archivedIds: string[] = []
      for (const chat of chats) {
        if (chat.archived) continue
        if (await onArchiveThread(chat.thread, chat.members.map((m) => m.party))) {
          archivedIds.push(chat.thread.threadId)
        }
      }
      if (archivedIds.length === 0) return false
      const now = new Date().toISOString()
      const archivedThreadIds = { ...getSidebarState().archivedThreadIds }
      for (const id of archivedIds) archivedThreadIds[id] = now
      updateSidebar({ archivedThreadIds })
      return true
    },
    [getSidebarState, onArchiveThread, updateSidebar]
  )

  const unarchive = useCallback((threadId: string) => {
    const { [threadId]: _removed, ...rest } = getSidebarState().archivedThreadIds
    updateSidebar({ archivedThreadIds: rest })
  }, [getSidebarState, updateSidebar])

  const deleteChat = useCallback(
    async (thread: AgentThread) => {
      if (
        !(await confirmDialog('The chat is closed and deleted. This cannot be undone.', {
          title: `Delete "${titleOf(thread)}"?`,
          confirmLabel: 'Delete chat',
          destructive: true,
        }))
      ) {
        return
      }
      await onDeleteThreads?.([thread.threadId])
    },
    [onDeleteThreads, titleOf]
  )

  // Deleting a bot deletes its chats (archived ones too); team member threads belong to their leader chat.
  const deleteBot = useCallback(
    async (bot: BotRecord) => {
      const memberThreadIds = new Set(parties.filter((p) => p.role === 'member').map((p) => p.threadId))
      const threadIds = localThreads
        .filter(
          (t) =>
            t.status.state !== 'closed' &&
            threadBots[t.threadId] === bot.botId &&
            !memberThreadIds.has(t.threadId)
        )
        .map((t) => t.threadId)
      const chatCount = `${threadIds.length} chat${threadIds.length === 1 ? '' : 's'}`
      if (
        !(await confirmDialog(
          keepChatsOnBotDelete && threadIds.length > 0
            ? `Its ${chatCount} ${threadIds.length === 1 ? 'moves' : 'move'} to ${keepChatsOnBotDelete.fallbackBotName}. This cannot be undone.`
            : 'This cannot be undone.',
          {
            title: keepChatsOnBotDelete
              ? `Delete bot ${bot.name}?`
              : `Delete bot ${bot.name} and its ${chatCount}?`,
            confirmLabel: 'Delete bot',
            destructive: true,
          }
        ))
      ) {
        return
      }
      // Throws on the first chat that fails to close; the bot is then kept.
      if (!keepChatsOnBotDelete) await onDeleteThreads?.(threadIds)
      await onDeleteBot(bot.botId)
      const state = getSidebarState()
      updateSidebar({
        ...moveBotInSidebar(state, bot.botId, { kind: 'unassigned' }),
        hiddenBotIds: state.hiddenBotIds.filter((id) => id !== bot.botId),
        expandedBotIds: state.expandedBotIds.filter((id) => id !== bot.botId),
      })
    },
    [getSidebarState, keepChatsOnBotDelete, localThreads, onDeleteBot, onDeleteThreads, parties, threadBots, updateSidebar]
  )

  const run = useCallback((work: () => Promise<unknown> | unknown) => {
    setActionError(null)
    void Promise.resolve()
      .then(work)
      .catch((caught: unknown) => setActionError(ipcErrorMessage(caught)))
  }, [])

  // ---- drag and drop ----
  // The Pinned drop target is a sticky overlay and Unassigned is appended at
  // the end, so nothing above the dragged row moves while dragging.
  const startDrag = (event: DragEvent, type: string, id: string, kind: 'bot' | 'section') => {
    event.dataTransfer.setData(type, id)
    event.dataTransfer.effectAllowed = 'move'
    window.setTimeout(() => setDragKind(kind), 0)
  }
  const endDrag = () => {
    setDragKind(null)
    setDropHint(null)
  }
  const showHint = (hint: { id: string; after: boolean; top?: number } | null) =>
    setDropHint((prev) =>
      prev === hint ||
      (prev && hint && prev.id === hint.id && prev.after === hint.after && prev.top === hint.top)
        ? prev
        : hint
    )
  /** A bot row: its bottom half means after it. */
  const botAnchor = (event: DragEvent, id: string) => {
    const rect = event.currentTarget.getBoundingClientRect()
    return { id, after: event.clientY > rect.top + rect.height / 2 }
  }
  /** A section: the header's top half means before it; its lower half or the body means after it. */
  const sectionAnchor = (event: DragEvent, id: string) => {
    const header = event.currentTarget.querySelector<HTMLElement>('[data-section-header]')
    const rect = (header ?? event.currentTarget).getBoundingClientRect()
    return { id: `section:${id}`, after: event.clientY > rect.top + rect.height / 2 }
  }
  const dropBotOn = (target: SidebarBotTarget) => (event: DragEvent) => {
    const botId = event.dataTransfer.getData(BOT_DRAG_TYPE)
    if (!botId) return
    event.preventDefault()
    event.stopPropagation()
    endDrag()
    moveBot(botId, target)
  }
  const dropSectionOn = (sectionId: string) => (event: DragEvent) => {
    const moving = event.dataTransfer.getData(SECTION_DRAG_TYPE)
    if (!moving) return
    event.preventDefault()
    event.stopPropagation()
    endDrag()
    const { after } = sectionAnchor(event, sectionId)
    updateSidebar({
      sections: dropSectionInSidebar(getSidebarState().sections, moving, { id: sectionId, after }),
    })
  }
  /** Over a group but not a row: the bot goes to the end, no line. */
  const allowDrop = (type: string) => (event: DragEvent) => {
    if (!event.dataTransfer.types.includes(type)) return
    event.preventDefault()
    if (type === BOT_DRAG_TYPE) showHint(null)
  }

  // ---- rendering ----
  const expanded = new Set(sidebar.expandedBotIds)
  const selectedBotId = useMemo(() => {
    if (!selectedThreadId) return null
    const all = [...groups.pinned, ...groups.sections.flatMap((g) => g.bots), ...groups.unassigned]
    return all.find((entry) => entry.chats.some((c) => c.thread.threadId === selectedThreadId || c.members.some((m) => m.thread.threadId === selectedThreadId)))?.bot.botId ?? null
  }, [groups, selectedThreadId])

  const renderBot = (entry: Entry, target: SidebarBotTarget) => {
    const { bot } = entry
    const liveChats = entry.chats.filter((c) => !c.archived)
    const latest = liveChats[0] ?? null
    const pinned = sidebar.pinnedBotIds.includes(bot.botId)
    const isExpandable = entry.chats.length > 1 || entry.forceExpanded
    const isOpen = entry.forceExpanded || (isExpandable && expanded.has(bot.botId))
    const busy = botBusyState(entry, workerByThread)
    const isSelectedBot = section === 'agent' && selectedBotId === bot.botId
    return (
      <div key={bot.botId} className="ucu:flex ucu:flex-col ucu:gap-0.5">
        <div
          data-bot-row={bot.botId}
          data-av-host
          data-unread-bot={entry.unread ? 'true' : undefined}
          data-testid="sidebar-bot-row"
          draggable
          onDragStart={(event) => startDrag(event, BOT_DRAG_TYPE, bot.botId, 'bot')}
          onDragEnd={endDrag}
          onDragOver={(event) => {
            if (!event.dataTransfer.types.includes(BOT_DRAG_TYPE)) return
            event.preventDefault()
            event.stopPropagation()
            showHint(target.kind === 'unassigned' ? null : botAnchor(event, bot.botId))
          }}
          onDrop={(event) =>
            dropBotOn(target.kind === 'unassigned' ? target : { ...target, anchor: botAnchor(event, bot.botId) })(event)
          }
          className={cn(
            'ucu:group/bot ucu:relative ucu:flex ucu:min-h-12 ucu:items-center ucu:gap-1 ucu:rounded-md ucu:px-1 ucu:transition-colors',
            isSelectedBot && !isOpen
              ? 'ucu:bg-foreground/[0.08] ucu:text-foreground'
              : 'ucu:text-sidebar-foreground ucu:hover:bg-sidebar-accent/60 ucu:hover:text-sidebar-accent-foreground'
          )}
        >
          <button
            type="button"
            aria-label={isOpen ? `Collapse ${bot.name}` : `Expand ${bot.name}`}
            disabled={!isExpandable}
            onClick={() => toggleBotExpanded(bot.botId)}
            className={cn(
              'ucu:grid ucu:size-4 ucu:shrink-0 ucu:cursor-pointer ucu:place-items-center ucu:rounded ucu:text-muted-foreground/80 ucu:hover:text-foreground',
              !isExpandable && 'ucu:invisible'
            )}
          >
            {isOpen ? <ChevronDown className="ucu:size-3.5" /> : <ChevronRight className="ucu:size-3.5" />}
          </button>
          {dragKind === 'bot' && dropHint?.id === bot.botId ? <DropLine after={dropHint.after} /> : null}
          <button
            type="button"
            onClick={() => {
              if (isSelectedBot && isExpandable) {
                toggleBotExpanded(bot.botId)
                return
              }
              if (latest) onSelectThread(latest.thread.threadId, latest.thread.projectId)
              else run(() => onNewChat(bot.botId))
            }}
            title={entry.hidden ? `${bot.name} (hidden from sidebar)` : bot.name}
            className="ucu:flex ucu:min-w-0 ucu:flex-1 ucu:cursor-pointer ucu:items-center ucu:gap-2 ucu:py-1 ucu:text-left ucu:outline-none"
          >
            <span className="ucu:relative ucu:inline-flex ucu:shrink-0">
              <BotAvatar
                bot={bot}
                size={34}
                running={busy === 'running'}
                // The rotating ring marks only the running bot the user is viewing.
                ring={busy === 'running' && isSelectedBot}
              />
              {busy ? (
                <span
                  aria-label={busy === 'running' ? 'Running' : 'Needs you'}
                  className={cn(
                    'ucu:absolute ucu:-right-0.5 ucu:-bottom-0.5 ucu:size-2.5 ucu:rounded-full ucu:ring-2 ucu:ring-sidebar',
                    busy === 'running' ? 'ucu:animate-pulse ucu:bg-success' : 'ucu:bg-warning'
                  )}
                />
              ) : null}
            </span>
            <span className="ucu:flex ucu:min-w-0 ucu:flex-1 ucu:flex-col">
              <span className="ucu:flex ucu:min-w-0 ucu:items-center ucu:gap-1.5">
                <span className={cn('ucu:min-w-0 ucu:flex-1 ucu:truncate ucu:text-[12.5px] ucu:leading-5', entry.unread ? 'ucu:font-semibold' : 'ucu:font-medium')}>
                  {bot.name}
                </span>
                {entry.hidden ? <EyeOff className="ucu:size-3 ucu:shrink-0 ucu:text-muted-foreground" aria-hidden="true" /> : null}
                {latest ? (
                  <span className="ucu:shrink-0 ucu:text-[10px] ucu:text-muted-foreground/75 ucu:tabular-nums">
                    {relativeTime(threadActivityAt(latest.thread))}
                  </span>
                ) : null}
              </span>
              <span className="ucu:flex ucu:min-w-0 ucu:items-center ucu:gap-1.5">
                <span
                  data-testid="sidebar-bot-preview"
                  className={cn(
                    'ucu:min-w-0 ucu:flex-1 ucu:truncate ucu:text-[11.5px] ucu:leading-4',
                    entry.unread ? 'ucu:text-foreground/80' : 'ucu:text-muted-foreground'
                  )}
                >
                  {latest ? latestMessagePreview(latest.thread) || latest.title : 'No chats yet'}
                </span>
                {entry.unread ? (
                  <span aria-label="Unread" className="ucu:size-2 ucu:shrink-0 ucu:rounded-full ucu:bg-blue-500" />
                ) : null}
              </span>
            </span>
          </button>
          <div className="ucu:flex ucu:shrink-0 ucu:items-center ucu:gap-0.5 ucu:opacity-0 ucu:transition-opacity ucu:group-hover/bot:opacity-100 ucu:group-focus-within/bot:opacity-100 ucu:has-[[data-state=open]]:opacity-100">
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label={`New chat with ${bot.name}`}
              disabled={creating}
              onClick={() => run(() => onNewChat(bot.botId))}
              className="ucu:size-5 ucu:text-muted-foreground ucu:hover:text-foreground"
            >
              <Plus className="ucu:size-3.5" />
            </Button>
            <DropdownMenu modal={false}>
              <DropdownMenuTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  aria-label={`More actions for ${bot.name}`}
                  className="ucu:size-5 ucu:text-muted-foreground ucu:hover:text-foreground"
                >
                  <MoreHorizontal className="ucu:size-3.5" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent side="right" align="start" className="ucu:w-52" onCloseAutoFocus={(event) => event.preventDefault()}>
                <DropdownMenuItem disabled={creating} onSelect={() => run(() => onNewChat(bot.botId))}>
                  <MessageSquare /> New chat
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  onSelect={() => moveBot(bot.botId, pinned ? { kind: 'unassigned' } : { kind: 'pinned' })}
                >
                  {pinned ? <PinOff /> : <Pin />} {pinned ? 'Unpin' : 'Pin'}
                </DropdownMenuItem>
                <DropdownMenuSub>
                  <DropdownMenuSubTrigger>
                    <FolderInput /> Move to
                  </DropdownMenuSubTrigger>
                  <DropdownMenuSubContent className="ucu:w-44">
                    {sidebar.sections.map((s) => (
                      <DropdownMenuItem
                        key={s.id}
                        disabled={s.botIds.includes(bot.botId)}
                        onSelect={() => moveBot(bot.botId, { kind: 'section', sectionId: s.id })}
                      >
                        <Folder /> <span className="ucu:truncate">{s.name}</span>
                      </DropdownMenuItem>
                    ))}
                    <DropdownMenuItem onSelect={() => moveBot(bot.botId, { kind: 'unassigned' })}>
                      <Folder /> Unassigned
                    </DropdownMenuItem>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem onSelect={() => createSection(bot.botId)}>
                      <FolderPlus /> New section…
                    </DropdownMenuItem>
                  </DropdownMenuSubContent>
                </DropdownMenuSub>
                <DropdownMenuItem
                  disabled={liveChats.length === 0}
                  onSelect={() =>
                    entry.unread
                      ? setViewed(liveChats.map((c) => c.thread.threadId), new Date().toISOString())
                      : latest && setViewed([latest.thread.threadId], EPOCH)
                  }
                >
                  {entry.unread ? <MailOpen /> : <Mail />} {entry.unread ? 'Mark as Read' : 'Mark as Unread'}
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                {isBuiltInBot?.(bot.botId) ? null : (
                  <DropdownMenuItem onSelect={() => setEditorTarget({ mode: 'edit', bot })}>
                    <Pencil /> Edit bot
                  </DropdownMenuItem>
                )}
                {onOpenBot ? (
                  <DropdownMenuItem onSelect={() => onOpenBot(bot.botId, 'memory')}>
                    <Brain /> Memory
                  </DropdownMenuItem>
                ) : null}
                <DropdownMenuItem
                  onSelect={() => {
                    copyText(bot.botId)
                    onCopyId?.('bot', bot.botId)
                  }}
                >
                  <Copy /> Copy bot ID
                </DropdownMenuItem>
                <DropdownMenuItem
                  disabled={liveChats.length === 0}
                  onSelect={() => run(() => archiveChats(liveChats))}
                >
                  <Archive /> Archive all chats
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  onSelect={() => {
                    const state = getSidebarState()
                    updateSidebar({
                      hiddenBotIds: entry.hidden
                        ? state.hiddenBotIds.filter((id) => id !== bot.botId)
                        : [...state.hiddenBotIds, bot.botId],
                    })
                  }}
                >
                  <EyeOff /> {entry.hidden ? 'Show in sidebar' : 'Hide from sidebar'}
                </DropdownMenuItem>
                {isBuiltInBot?.(bot.botId) ? null : (
                  <DropdownMenuItem
                    className="ucu:text-destructive ucu:focus:text-destructive"
                    onSelect={() => run(() => deleteBot(bot))}
                  >
                    <Trash2 /> Delete bot
                  </DropdownMenuItem>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>

        {isOpen ? (
          <div className="ucu:ml-4 ucu:flex ucu:flex-col ucu:gap-0.5 ucu:border-l ucu:border-border-subtle/70 ucu:pl-1.5">
            {entry.chats.map((chat) => renderChat(chat, bot))}
            <button
              type="button"
              disabled={creating}
              onClick={() => run(() => onNewChat(bot.botId))}
              className="ucu:flex ucu:w-full ucu:cursor-pointer ucu:items-center ucu:gap-2 ucu:rounded-md ucu:px-2 ucu:py-1 ucu:text-left ucu:text-[11.5px] ucu:text-muted-foreground ucu:transition-colors ucu:hover:bg-sidebar-accent ucu:hover:text-sidebar-accent-foreground ucu:disabled:cursor-not-allowed ucu:disabled:opacity-50"
            >
              <Plus size={12} aria-hidden="true" className="ucu:shrink-0" />
              <span className="ucu:truncate">New chat</span>
            </button>
          </div>
        ) : null}
      </div>
    )
  }

  const renderChat = (chat: Chat, bot: BotRecord) => {
    const { thread } = chat
    const active = section === 'agent' && thread.threadId === selectedThreadId
    const state = threadState(thread, workerByThread.get(thread.threadId))
    const isEditing = editing?.kind === 'chat' && editing.id === thread.threadId
    return (
      <div key={thread.threadId} className="ucu:flex ucu:flex-col ucu:gap-0.5">
        <div
          data-thread-row={thread.threadId}
          data-active={active}
          data-testid="desktop-thread-row"
          className={cn(
            'ucu:group/chat ucu:flex ucu:items-center ucu:gap-1 ucu:rounded-md ucu:border ucu:border-transparent ucu:pr-1 ucu:transition-colors',
            active
              ? 'ucu:border-border/60 ucu:bg-foreground/[0.08] ucu:text-foreground ucu:shadow-2xs'
              : 'ucu:text-sidebar-foreground ucu:hover:bg-sidebar-accent ucu:hover:text-sidebar-accent-foreground'
          )}
        >
          {isEditing ? (
            <InlineName
              initial={chat.title}
              label="Chat title"
              onDone={(name) => {
                setEditing(null)
                if (name === null) return
                const titles = { ...getSidebarState().threadTitles }
                if (name && !onRenameThread) titles[thread.threadId] = name
                else delete titles[thread.threadId]
                if (name && onRenameThread) run(() => onRenameThread(thread.threadId, name))
                if (!onRenameThread || thread.threadId in getSidebarState().threadTitles) {
                  updateSidebar({ threadTitles: titles })
                }
              }}
            />
          ) : (
            <button
              type="button"
              onClick={() => onSelectThread(thread.threadId, thread.projectId)}
              className="ucu:flex ucu:min-w-0 ucu:flex-1 ucu:cursor-pointer ucu:flex-col ucu:gap-0.5 ucu:px-2 ucu:py-1 ucu:text-left ucu:outline-none"
            >
              <span className="ucu:flex ucu:min-w-0 ucu:items-center ucu:gap-1.5">
                <span className="ucu:relative ucu:inline-flex ucu:shrink-0">
                  <MessageSquare className="ucu:size-3.5 ucu:text-muted-foreground" aria-hidden="true" />
                  <ThreadAccentDot threadId={thread.threadId} accentForThread={accentForThread} />
                </span>
                <span className={cn('ucu:min-w-0 ucu:flex-1 ucu:truncate ucu:text-[12px] ucu:leading-5', chat.unread ? 'ucu:font-semibold' : active ? 'ucu:font-medium' : 'ucu:font-normal')}>
                  {chat.title}
                </span>
                {chat.archived ? (
                  <Badge variant="outline" className="ucu:h-4 ucu:rounded ucu:px-1 ucu:py-0 ucu:text-[9.5px] ucu:font-medium ucu:text-muted-foreground">
                    Archived
                  </Badge>
                ) : null}
                {chat.unread ? <span aria-label="Unread" className="ucu:size-1.5 ucu:shrink-0 ucu:rounded-full ucu:bg-primary" /> : null}
                <span className="ucu:shrink-0 ucu:text-[10px] ucu:text-muted-foreground/75 ucu:tabular-nums">
                  {relativeTime(threadActivityAt(thread))}
                </span>
              </span>
              {state ? <ThreadStateLine state={state} /> : null}
            </button>
          )}
          {isEditing ? null : (
            <DropdownMenu modal={false}>
              <DropdownMenuTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  aria-label={`More actions for ${chat.title}`}
                  className="ucu:size-5 ucu:shrink-0 ucu:text-muted-foreground ucu:opacity-0 ucu:group-hover/chat:opacity-100 ucu:focus-visible:opacity-100 ucu:data-[state=open]:opacity-100"
                >
                  <MoreHorizontal className="ucu:size-3.5" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent side="right" align="start" className="ucu:w-48" onCloseAutoFocus={(event) => event.preventDefault()}>
                {chat.archived ? (
                  <DropdownMenuItem onSelect={() => unarchive(thread.threadId)}>
                    <ArchiveRestore /> Unarchive
                  </DropdownMenuItem>
                ) : (
                  <>
                    <DropdownMenuItem onSelect={() => setEditing({ kind: 'chat', id: thread.threadId })}>
                      <Pencil /> Rename
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      onSelect={() => setViewed([thread.threadId], chat.unread ? new Date().toISOString() : EPOCH)}
                    >
                      {chat.unread ? <MailOpen /> : <Mail />} {chat.unread ? 'Mark as Read' : 'Mark as Unread'}
                    </DropdownMenuItem>
                    <DropdownMenuItem onSelect={() => run(() => archiveChats([chat]))}>
                      <Archive /> Archive
                    </DropdownMenuItem>
                    {onForkThread ? (
                      <DropdownMenuItem onSelect={() => run(() => onForkThread(thread.threadId))}>
                        <GitFork /> Fork
                      </DropdownMenuItem>
                    ) : null}
                  </>
                )}
                <DropdownMenuItem
                  onSelect={() => {
                    copyText(thread.threadId)
                    onCopyId?.('conversation', thread.threadId)
                  }}
                >
                  <Copy /> Copy conversation ID
                </DropdownMenuItem>
                {onDeleteThreads ? (
                  <>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem
                      className="ucu:text-destructive ucu:focus:text-destructive"
                      onSelect={() => run(() => deleteChat(thread))}
                    >
                      <Trash2 /> Delete
                    </DropdownMenuItem>
                  </>
                ) : null}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>
      </div>
    )
  }

  const sectionCount = sidebar.sections.length
  const showUnassigned = groups.unassigned.length > 0 || dragKind === 'bot'
  const archivedCount = groups.archived.length
  const emptyList =
    groups.pinned.length === 0 && teamGroups.length === 0 && groups.sections.length === 0 && !showUnassigned

  const handleRevealActive = () => {
    onRevealActive?.()
    if (searchQuery) setSearchQuery('')
    if (selectedBotId) toggleBotExpanded(selectedBotId, true)
    window.requestAnimationFrame(() => {
      const container = listScrollRef.current
      if (!container || !selectedThreadId) return
      const el =
        container.querySelector<HTMLElement>(`[data-thread-row="${CSS.escape(selectedThreadId)}"]`) ??
        (selectedBotId ? container.querySelector<HTMLElement>(`[data-bot-row="${CSS.escape(selectedBotId)}"]`) : null)
      el?.scrollIntoView({ block: 'center', behavior: 'smooth' })
    })
  }

  return (
    <aside
      className="ucu:col-start-1 ucu:relative ucu:flex ucu:min-h-0 ucu:min-w-0 ucu:flex-col ucu:border-r ucu:bg-sidebar ucu:select-none"
      aria-label="Bots sidebar"
      data-testid="desktop-unified-sidebar"
    >
      {header}
      <div className="ucu:flex ucu:shrink-0 ucu:flex-col ucu:gap-0.5 ucu:px-2 ucu:pt-2.5 ucu:pb-1" data-testid="sidebar-upper-nav">
        <div className="ucu:group ucu:relative ucu:flex ucu:h-8 ucu:w-full ucu:items-center ucu:gap-2 ucu:rounded-md ucu:bg-foreground/[0.05] ucu:px-2.5 ucu:text-[13px] ucu:transition-colors ucu:focus-within:bg-foreground/[0.08] ucu:focus-within:ring-1 ucu:focus-within:ring-ring/40 ucu:hover:bg-foreground/[0.07]">
          <Search className="ucu:size-3.5 ucu:shrink-0 ucu:text-muted-foreground/70" strokeWidth={1.75} aria-hidden="true" />
          <input
            ref={searchInputRef}
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                setSearchQuery('')
                e.currentTarget.blur()
              }
            }}
            placeholder="Search"
            aria-label="Search bots, chats and sections"
            data-testid="sidebar-search-input"
            className="ucu:min-w-0 ucu:flex-1 ucu:bg-transparent ucu:text-[13px] ucu:font-medium ucu:tracking-tight ucu:text-foreground ucu:placeholder:text-muted-foreground/65 ucu:outline-none"
          />
          {searchQuery ? (
            <button
              type="button"
              aria-label="Clear search"
              onClick={() => {
                setSearchQuery('')
                searchInputRef.current?.focus()
              }}
              className="ucu:rounded ucu:p-0.5 ucu:text-muted-foreground ucu:hover:text-foreground"
            >
              <X className="ucu:size-3" />
            </button>
          ) : (
            <kbd className="ucu:pointer-events-none ucu:hidden ucu:rounded ucu:border ucu:border-border/70 ucu:bg-background/40 ucu:px-1 ucu:py-px ucu:text-[9.5px] ucu:font-medium ucu:text-muted-foreground/70 ucu:group-hover:inline-block ucu:group-focus-within:inline-block">
              {modSymbol}K
            </kbd>
          )}
        </div>

        {navigation}
      </div>

      <div className="ucu:relative ucu:mt-1.5 ucu:flex ucu:h-7 ucu:min-w-0 ucu:shrink-0 ucu:items-center ucu:justify-between ucu:gap-1 ucu:px-2">
        {/* With Pinned empty, its drop target covers this header row (above the
            list) while a bot is dragged, so no row moves and nothing in the list is covered. */}
        {dragKind === 'bot' && groups.pinned.length === 0 ? (
          <div
            onDragOver={(event) => {
              if (!event.dataTransfer.types.includes(BOT_DRAG_TYPE)) return
              event.preventDefault()
              showHint({ id: 'pinned', after: false })
            }}
            onDragLeave={() => showHint(null)}
            onDrop={dropBotOn({ kind: 'pinned' })}
            data-testid="sidebar-pinned-drop"
            className={cn(
              'ucu:absolute ucu:inset-x-2 ucu:inset-y-0 ucu:z-10 ucu:flex ucu:items-center ucu:justify-center ucu:gap-1.5 ucu:rounded-md ucu:border ucu:border-dashed ucu:bg-sidebar ucu:text-[11px] ucu:text-muted-foreground',
              dropHint?.id === 'pinned' ? 'ucu:border-primary ucu:text-foreground' : 'ucu:border-border'
            )}
          >
            <Pin className="ucu:size-3" aria-hidden="true" /> Pin here
          </div>
        ) : null}
        {onOpenBots ? (
          <button
            type="button"
            onClick={onOpenBots}
            aria-current={section === 'bots' ? 'page' : undefined}
            data-tour="nav-bots"
            data-testid="sidebar-bots-heading"
            className={cn(
              'ucu:cursor-pointer ucu:truncate ucu:rounded ucu:px-2 ucu:py-0.5 ucu:text-xs ucu:font-semibold ucu:outline-none ucu:hover:text-foreground ucu:focus-visible:ring-1 ucu:focus-visible:ring-ring',
              section === 'bots' ? 'ucu:text-foreground' : 'ucu:text-muted-foreground/80'
            )}
          >
            Bots
          </button>
        ) : (
          <span className="ucu:truncate ucu:pl-2 ucu:text-xs ucu:font-semibold ucu:text-muted-foreground/80">Bots</span>
        )}
        <div className="ucu:flex ucu:shrink-0 ucu:items-center ucu:gap-0.5">
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label="New section"
                onClick={() => createSection()}
                className="ucu:text-muted-foreground"
              >
                <FolderPlus className="ucu:size-3.5" />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="bottom" sideOffset={6}>New section</TooltipContent>
          </Tooltip>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="xs"
                aria-label="New bot"
                data-testid="sidebar-new-bot"
                data-tour="new-bot"
                onClick={() => {
                  setEditorSectionId(null)
                  setEditorTarget({ mode: 'create' })
                }}
                className="ucu:h-6 ucu:gap-1 ucu:px-1.5 ucu:text-[11.5px] ucu:text-muted-foreground"
              >
                <Plus className="ucu:size-3.5" strokeWidth={2.25} /> New bot
              </Button>
            </TooltipTrigger>
            <TooltipContent side="bottom" sideOffset={6}>New bot</TooltipContent>
          </Tooltip>
        </div>
      </div>

      <div className="ucu:relative ucu:flex ucu:min-h-0 ucu:flex-1 ucu:flex-col">
        <div
          ref={listScrollRef}
          onScroll={() => measureUnreads()}
          className="ucu:relative ucu:flex ucu:min-h-0 ucu:flex-1 ucu:flex-col ucu:gap-1 ucu:overflow-y-auto ucu:px-2 ucu:pt-0.5 ucu:pb-2.5"
          role="list"
          data-testid="sidebar-bots-list"
        >
          {dragKind === 'section' && dropHint?.top !== undefined ? (
            <span
              aria-hidden="true"
              data-testid="sidebar-section-drop-line"
              className="ucu:pointer-events-none ucu:absolute ucu:inset-x-3 ucu:z-10 ucu:h-0.5 ucu:rounded-full ucu:bg-primary"
              style={{ top: dropHint.top }}
            />
          ) : null}
          {actionError ? (
            <p role="alert" className="ucu:mx-1 ucu:rounded-md ucu:border ucu:border-danger-border ucu:bg-danger-soft ucu:px-2 ucu:py-1.5 ucu:text-[11px] ucu:text-destructive">
              {actionError}
            </p>
          ) : null}

          {emptyList && normalizedQuery ? (
            <div className="ucu:px-2 ucu:py-6 ucu:text-center ucu:text-xs ucu:text-muted-foreground">No matching bots or chats.</div>
          ) : emptyList && bots.length === 0 ? (
            <div className="ucu:grid ucu:justify-items-center ucu:gap-2 ucu:px-2 ucu:py-6 ucu:text-center" data-testid="sidebar-bots-empty">
              <p className="ucu:text-xs ucu:text-muted-foreground">No bots yet. Create one to start chatting.</p>
              <Button
                type="button"
                variant="outline"
                size="xs"
                onClick={() => {
                  setEditorSectionId(null)
                  setEditorTarget({ mode: 'create' })
                }}
              >
                <Plus /> New bot
              </Button>
            </div>
          ) : null}

          {groups.pinned.length > 0 ? (
            <div
              className="ucu:flex ucu:flex-col ucu:gap-0.5 ucu:rounded-md"
              onDragOver={allowDrop(BOT_DRAG_TYPE)}
              onDrop={dropBotOn({ kind: 'pinned' })}
              data-testid="sidebar-pinned"
            >
              <GroupHeader label="Pinned" />
              {groups.pinned.map((entry) => renderBot(entry, { kind: 'pinned' }))}
            </div>
          ) : null}

          {teamGroups.length > 0 ? (
            <div className="ucu:flex ucu:flex-col ucu:gap-0.5" data-testid="sidebar-groups">
              <GroupHeader label="Groups" />
              {teamGroups.map((group) => {
                const { team, leaderThread } = group
                const active = section === 'group' && selectedTeamId === team.teamId
                const busy = threadsBusyState(group.partyThreads, workerByThread)
                if (editing?.kind === 'group' && editing.id === team.teamId) {
                  return (
                    <div key={team.teamId} data-testid="sidebar-group-row" className="ucu:flex ucu:min-h-12 ucu:items-center ucu:px-1">
                      <InlineName
                        initial={group.title}
                        label="Group name"
                        onDone={(name) => {
                          setEditing(null)
                          // Confirming the shown title unchanged must not pin a generated name.
                          if (name === null || name === group.title) return
                          const titles = { ...getSidebarState().groupTitles }
                          if (name) titles[team.teamId] = name
                          else delete titles[team.teamId]
                          updateSidebar({ groupTitles: titles })
                        }}
                      />
                    </div>
                  )
                }
                return (
                  <div
                    key={team.teamId}
                    data-testid="sidebar-group-row"
                    data-team-id={team.teamId}
                    data-active={active}
                    className={cn(
                      'ucu:group/grp ucu:relative ucu:flex ucu:min-h-12 ucu:items-center ucu:gap-1 ucu:rounded-md ucu:px-1 ucu:transition-colors',
                      active
                        ? 'ucu:bg-foreground/[0.08] ucu:text-foreground'
                        : 'ucu:text-sidebar-foreground ucu:hover:bg-sidebar-accent/60 ucu:hover:text-sidebar-accent-foreground'
                    )}
                  >
                    <button
                      type="button"
                      onClick={() => onSelectGroup?.(team.teamId)}
                      title={group.title}
                      className="ucu:flex ucu:min-w-0 ucu:flex-1 ucu:cursor-pointer ucu:items-center ucu:gap-2 ucu:py-1 ucu:pl-1 ucu:text-left ucu:outline-none"
                    >
                      <span className="ucu:relative ucu:inline-flex ucu:shrink-0">
                        <AvatarCluster
                          parties={group.parties}
                          bots={bots}
                          size={22}
                          // The ring is the row's own surface (sidebar, hover tint, active tint) so the overlap reads as a gap.
                          ringClassName={
                            active
                              ? 'ucu:ring-[color-mix(in_srgb,var(--chat-fg)_8%,var(--chat-bg-subtle))]'
                              : 'ucu:ring-sidebar ucu:group-hover/grp:ring-[color-mix(in_oklab,var(--chat-bg-hover)_60%,var(--chat-bg-subtle))]'
                          }
                        />
                        {busy ? (
                          <span
                            aria-label={busy === 'running' ? 'Running' : 'Needs you'}
                            className={cn(
                              'ucu:absolute ucu:-right-0.5 ucu:-bottom-0.5 ucu:z-10 ucu:size-2.5 ucu:rounded-full ucu:ring-2 ucu:ring-sidebar',
                              busy === 'running' ? 'ucu:animate-pulse ucu:bg-success' : 'ucu:bg-warning'
                            )}
                          />
                        ) : null}
                      </span>
                      <span className="ucu:flex ucu:min-w-0 ucu:flex-1 ucu:flex-col">
                        <span className="ucu:flex ucu:min-w-0 ucu:items-center ucu:gap-1.5">
                          <span className="ucu:min-w-0 ucu:flex-1 ucu:truncate ucu:text-[12.5px] ucu:leading-5 ucu:font-medium">{group.title}</span>
                          <span className="ucu:shrink-0 ucu:text-[10px] ucu:text-muted-foreground/75 ucu:tabular-nums">
                            {relativeTime(group.latestAt)}
                          </span>
                        </span>
                        <span
                          data-testid="sidebar-group-preview"
                          className="ucu:min-w-0 ucu:truncate ucu:text-[11.5px] ucu:leading-4 ucu:text-muted-foreground"
                        >
                          {group.preview || group.parties.map((p) => p.name).join(', ')}
                        </span>
                      </span>
                    </button>
                    <DropdownMenu modal={false}>
                      <DropdownMenuTrigger asChild>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-xs"
                          aria-label={`More actions for ${group.title}`}
                          className="ucu:size-5 ucu:shrink-0 ucu:text-muted-foreground ucu:opacity-0 ucu:group-hover/grp:opacity-100 ucu:focus-visible:opacity-100 ucu:data-[state=open]:opacity-100"
                        >
                          <MoreHorizontal className="ucu:size-3.5" />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent side="right" align="start" className="ucu:w-48" onCloseAutoFocus={(event) => event.preventDefault()}>
                        <DropdownMenuItem onSelect={() => setEditing({ kind: 'group', id: team.teamId })}>
                          <Pencil /> Rename
                        </DropdownMenuItem>
                        <DropdownMenuItem onSelect={() => onSelectThread(leaderThread.threadId, leaderThread.projectId)}>
                          <MessageSquare /> Open leader chat
                        </DropdownMenuItem>
                        <DropdownMenuItem onSelect={() => copyText(team.teamId)}>
                          <Copy /> Copy team ID
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </div>
                )
              })}
            </div>
          ) : null}

          {groups.sections.map(({ section: s, bots: sectionBots }) => {
            const collapsed = s.collapsed && !normalizedQuery
            const unreadCount = sectionBots.filter((e) => e.unread).length
            const realIndex = sidebar.sections.findIndex((x) => x.id === s.id)
            const hiddenInSection = s.botIds.filter(
              (id) => botById.has(id) && sidebar.hiddenBotIds.includes(id)
            ).length
            return (
              <div
                key={s.id}
                className="ucu:relative ucu:flex ucu:flex-col ucu:gap-0.5"
                onDragOver={(event) => {
                  allowDrop(BOT_DRAG_TYPE)(event)
                  if (event.dataTransfer.types.includes(SECTION_DRAG_TYPE)) {
                    event.preventDefault()
                    // The line is placed from the target section's own box, in list coordinates.
                    const anchor = sectionAnchor(event, s.id)
                    const list = listScrollRef.current
                    const box = event.currentTarget.getBoundingClientRect()
                    const listTop = list ? list.getBoundingClientRect().top - list.scrollTop : 0
                    showHint({ ...anchor, top: Math.round((anchor.after ? box.bottom + 1 : box.top - 3) - listTop) })
                  }
                }}
                onDrop={(event) => {
                  dropSectionOn(s.id)(event)
                  dropBotOn({ kind: 'section', sectionId: s.id })(event)
                }}
                data-testid="sidebar-section"
              >
                <div
                  data-section-header
                  className="ucu:group/section ucu:flex ucu:h-7 ucu:items-center ucu:gap-1 ucu:rounded-md ucu:px-1.5 ucu:text-muted-foreground ucu:hover:bg-sidebar-accent/50"
                  draggable={editing?.id !== s.id}
                  onDragStart={(event) => startDrag(event, SECTION_DRAG_TYPE, s.id, 'section')}
                  onDragEnd={endDrag}
                >
                  {editing?.kind === 'section' && editing.id === s.id ? (
                    <InlineName
                      initial={s.name}
                      label="Section name"
                      onDone={(name) => {
                        setEditing(null)
                        if (name) patchSection(s.id, { name })
                      }}
                    />
                  ) : (
                    <button
                      type="button"
                      onClick={() => patchSection(s.id, { collapsed: !s.collapsed })}
                      className="ucu:flex ucu:min-w-0 ucu:flex-1 ucu:cursor-pointer ucu:items-center ucu:gap-1 ucu:text-left ucu:outline-none"
                      aria-expanded={!collapsed}
                    >
                      <span className="ucu:min-w-0 ucu:flex-1 ucu:truncate ucu:text-[11.5px] ucu:font-semibold">{s.name}</span>
                      {collapsed && sectionBots.length > 0 ? (
                        <span className={cn('ucu:shrink-0 ucu:font-mono ucu:text-[10px] ucu:tabular-nums', unreadCount > 0 ? 'ucu:text-primary' : 'ucu:text-muted-foreground/75')}>
                          {unreadCount > 0 ? unreadCount : sectionBots.length}
                        </span>
                      ) : null}
                      {collapsed ? <ChevronRight className="ucu:size-3.5 ucu:shrink-0" /> : <ChevronDown className="ucu:size-3.5 ucu:shrink-0" />}
                    </button>
                  )}
                  <DropdownMenu modal={false}>
                    <DropdownMenuTrigger asChild>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-xs"
                        aria-label={`Section actions for ${s.name}`}
                        className="ucu:size-5 ucu:shrink-0 ucu:opacity-0 ucu:group-hover/section:opacity-100 ucu:focus-visible:opacity-100 ucu:data-[state=open]:opacity-100"
                      >
                        <MoreHorizontal className="ucu:size-3.5" />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent side="right" align="start" className="ucu:w-48" onCloseAutoFocus={(event) => event.preventDefault()}>
                      <DropdownMenuItem onSelect={() => setEditing({ kind: 'section', id: s.id })}>
                        <Pencil /> Rename section
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        onSelect={() => {
                          setEditorSectionId(s.id)
                          setEditorTarget({ mode: 'create' })
                        }}
                      >
                        <Plus /> New bot in section
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        disabled={realIndex <= 0}
                        onSelect={() => updateSidebar({ sections: moveSectionInSidebar(getSidebarState().sections, s.id, realIndex - 1) })}
                      >
                        <ChevronRight className="ucu:-rotate-90" /> Move up
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        disabled={realIndex < 0 || realIndex >= sectionCount - 1}
                        onSelect={() => updateSidebar({ sections: moveSectionInSidebar(getSidebarState().sections, s.id, realIndex + 1) })}
                      >
                        <ChevronRight className="ucu:rotate-90" /> Move down
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        onSelect={() =>
                          updateSidebar({
                            sections: getSidebarState().sections.map((x) => ({ ...x, collapsed: x.id !== s.id })),
                          })
                        }
                      >
                        <ChevronDown /> Collapse all others
                      </DropdownMenuItem>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem
                        className="ucu:text-destructive ucu:focus:text-destructive"
                        onSelect={() =>
                          updateSidebar({ sections: getSidebarState().sections.filter((x) => x.id !== s.id) })
                        }
                      >
                        <Trash2 /> Delete section
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </div>
                {collapsed
                  ? null
                  : sectionBots.length === 0
                    ? (
                      <p className="ucu:px-2 ucu:py-1 ucu:text-[11px] ucu:text-muted-foreground/70">
                        {hiddenInSection > 0
                          ? `${hiddenInSection} hidden bot${hiddenInSection === 1 ? '' : 's'}`
                          : 'Drag bots here'}
                      </p>
                    )
                    : sectionBots.map((entry) => renderBot(entry, { kind: 'section', sectionId: s.id }))}
              </div>
            )
          })}

          {showUnassigned ? (
            <div
              className="ucu:flex ucu:flex-col ucu:gap-0.5"
              onDragOver={allowDrop(BOT_DRAG_TYPE)}
              onDrop={dropBotOn({ kind: 'unassigned' })}
              data-testid="sidebar-unassigned"
            >
              <GroupHeader label="Unassigned" />
              {groups.unassigned.map((entry) => renderBot(entry, { kind: 'unassigned' }))}
            </div>
          ) : null}

          {listFooter?.(normalizedQuery)}
        </div>

        {unreadOutOfView.above || unreadOutOfView.below ? (
          <button
            type="button"
            onClick={jumpToUnread}
            data-testid="sidebar-more-unreads"
            className="ucu:absolute ucu:bottom-2 ucu:left-1/2 ucu:inline-flex ucu:-translate-x-1/2 ucu:cursor-pointer ucu:items-center ucu:gap-1 ucu:rounded-full ucu:border ucu:border-border ucu:bg-popover ucu:px-2.5 ucu:py-1 ucu:text-[11px] ucu:font-medium ucu:text-foreground ucu:shadow-md ucu:hover:bg-accent"
          >
            {unreadOutOfView.below ? '↓' : '↑'} More unreads
          </button>
        ) : null}
      </div>

      {onShowArchived ? (
        <button
          type="button"
          onClick={onShowArchived}
          data-testid="sidebar-archived"
          aria-current={section === 'archived' ? 'page' : undefined}
          className={cn(
            'ucu:mx-2 ucu:mb-1 ucu:flex ucu:shrink-0 ucu:cursor-pointer ucu:items-center ucu:gap-2 ucu:rounded-md ucu:px-2 ucu:py-1.5 ucu:text-left ucu:text-[12px] ucu:font-medium ucu:transition-colors',
            section === 'archived' ? 'ucu:bg-sidebar-accent ucu:text-foreground' : 'ucu:text-muted-foreground ucu:hover:bg-foreground/[0.06] ucu:hover:text-foreground'
          )}
        >
          <Archive className="ucu:size-3.5 ucu:shrink-0" aria-hidden="true" />
          <span className="ucu:min-w-0 ucu:flex-1 ucu:truncate">Archived ({archivedCount})</span>
        </button>
      ) : null}

      {footerNotice}

      {toolbarStart !== undefined || toolbarEnd !== undefined ? (
        <div
          className="ucu:mt-auto ucu:flex ucu:shrink-0 ucu:items-center ucu:justify-between ucu:gap-1 ucu:border-t ucu:border-border-subtle ucu:px-2 ucu:py-2.5"
          data-testid="sidebar-bottom-toolbar"
        >
          <div className="ucu:flex ucu:min-w-0 ucu:items-center ucu:gap-0.5">{toolbarStart}</div>

          <div className="ucu:flex ucu:shrink-0 ucu:items-center ucu:gap-0.5">
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  aria-label="Reveal active chat"
                  data-testid="sidebar-reveal-active"
                  onClick={handleRevealActive}
                  className="ucu:text-muted-foreground ucu:hover:text-foreground"
                >
                  <Crosshair className="ucu:size-3.5" />
                </Button>
              </TooltipTrigger>
              <TooltipContent side="top" sideOffset={4}>Reveal active chat</TooltipContent>
            </Tooltip>
            {toolbarEnd}
          </div>
        </div>
      ) : null}

      {resizeHandle}

      <BotEditorDialog
        target={editorTarget}
        templates={templates}
        availableAgents={availableAgents}
        existingBots={bots}
        onCreateBot={onCreateBot}
        onUpdateBot={onUpdateBot}
        loadAccountChoices={loadBotAccountChoices}
        hiddenFields={botEditorHiddenFields}
        {...botEditorOptions}
        onClose={() => setEditorTarget(null)}
        onSaved={(bot) => {
          if (editorTarget?.mode !== 'create') return
          if (editorSectionId) {
            updateSidebar(moveBotInSidebar(getSidebarState(), bot.botId, { kind: 'section', sectionId: editorSectionId }))
          }
          if (startChatOnBotCreate) run(() => onNewChat(bot.botId))
        }}
      />
    </aside>
  )
}

const EMPTY_TEAMS: Team[] = []
const EMPTY_PARTIES: TeamParty[] = []
const EMPTY_MESSAGES: TeamMessage[] = []

/** The drop position line at the top or bottom edge of a row (parent is `relative`). */
function DropLine({ after }: { after: boolean }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        'ucu:pointer-events-none ucu:absolute ucu:inset-x-1 ucu:z-10 ucu:h-0.5 ucu:rounded-full ucu:bg-primary',
        after ? 'ucu:-bottom-px' : 'ucu:-top-px'
      )}
    />
  )
}

function GroupHeader({ label }: { label: string }) {
  return (
    <div className="ucu:flex ucu:h-6 ucu:items-center ucu:px-1.5">
      <span className="ucu:truncate ucu:text-[11.5px] ucu:font-semibold ucu:text-muted-foreground">{label}</span>
    </div>
  )
}

/** Inline rename field: Enter or blur commits, Escape cancels (null). */
function InlineName({
  initial,
  label,
  onDone,
}: {
  initial: string
  label: string
  onDone: (name: string | null) => void
}) {
  const [value, setValue] = useState(initial)
  const done = useRef(false)
  const finish = (name: string | null) => {
    if (done.current) return
    done.current = true
    onDone(name === null ? null : name.trim())
  }
  return (
    <input
      autoFocus
      aria-label={label}
      value={value}
      maxLength={120}
      onFocus={(event) => event.currentTarget.select()}
      onChange={(event) => setValue(event.target.value)}
      onBlur={() => finish(value)}
      onKeyDown={(event) => {
        if (event.key === 'Enter') finish(value)
        else if (event.key === 'Escape') finish(null)
      }}
      className="ucu:h-6 ucu:min-w-0 ucu:flex-1 ucu:rounded ucu:border ucu:border-input ucu:bg-field ucu:px-1.5 ucu:text-[12px] ucu:text-foreground ucu:outline-none ucu:focus:ring-1 ucu:focus:ring-ring/50"
    />
  )
}

function ThreadStateLine({ state }: { state: string }) {
  return (
    <small
      className={cn(
        'ucu:flex ucu:items-center ucu:gap-1.5 ucu:truncate ucu:pl-5 ucu:text-[10.5px] ucu:leading-tight',
        state === 'Running'
          ? 'ucu:text-success'
          : state === 'Approval required' || state === 'Input required'
            ? 'ucu:text-warning'
            : 'ucu:text-muted-foreground'
      )}
    >
      {state === 'Running' ? <span aria-hidden="true" className="ucu:size-1.5 ucu:shrink-0 ucu:rounded-full ucu:bg-current" /> : null}
      <span className="ucu:truncate">{state}</span>
    </small>
  )
}

/** A small dot in the chat's accent colour on a chat row's icon. */
export function ThreadAccentDot({
  threadId,
  accentForThread,
}: {
  threadId: string
  accentForThread?: (threadId: string) => ChatAccentId
}) {
  if (!accentForThread) return null
  return (
    <span
      aria-hidden="true"
      data-testid="desktop-thread-accent-dot"
      className="ucu:absolute ucu:-right-0.5 ucu:-bottom-0.5 ucu:size-[7px] ucu:rounded-full ucu:ring-[1.5px] ucu:ring-sidebar"
      style={{ backgroundColor: getChatAccent(accentForThread(threadId)).base }}
    />
  )
}

/** A full-width navigation row, for the `navigation` slot. */
export function SidebarNavRow({
  icon: Icon,
  label,
  active,
  badge,
  badgeTone = 'neutral',
  tourId,
  onClick,
}: {
  icon: LucideIcon
  label: string
  /** The product tour's anchor (`data-tour`). */
  tourId?: string
  active: boolean
  badge?: string | null
  badgeTone?: 'neutral' | 'coral'
  onClick: () => void
}) {
  return (
    <button
      type="button"
      aria-current={active ? 'page' : undefined}
      data-tour={tourId}
      onClick={onClick}
      className={cn(
        'ucu:flex ucu:w-full ucu:cursor-pointer ucu:items-center ucu:gap-2.5 ucu:rounded-md ucu:px-2 ucu:py-1.5 ucu:text-left ucu:text-[13px] ucu:font-medium ucu:tracking-tight ucu:transition-colors ucu:outline-none ucu:focus-visible:ring-1 ucu:focus-visible:ring-ring',
        active
          ? 'ucu:bg-sidebar-accent ucu:text-foreground'
          : 'ucu:text-sidebar-foreground/75 ucu:hover:bg-foreground/[0.06] ucu:hover:text-foreground'
      )}
    >
      <Icon
        className={cn('ucu:size-4 ucu:shrink-0', active ? 'ucu:text-foreground' : 'ucu:text-muted-foreground/70')}
        strokeWidth={active ? 2.1 : 1.75}
        aria-hidden="true"
      />
      <span className="ucu:min-w-0 ucu:flex-1 ucu:truncate">{label}</span>
      {badge ? (
        <span
          className={cn(
            'ucu:shrink-0 ucu:rounded-full ucu:px-1.5 ucu:py-px ucu:font-mono ucu:text-[10px] ucu:tabular-nums',
            badgeTone === 'coral' ? 'ucu:bg-coral-soft ucu:text-coral-strong' : 'ucu:bg-foreground/[0.08] ucu:text-muted-foreground'
          )}
        >
          {badge}
        </span>
      ) : null}
    </button>
  )
}

/** Running (green) or waiting on the user (amber) in any chat or team member of the bot. */
function botBusyState(
  entry: Entry,
  workerByThread: ReadonlyMap<string, TeamParty>
): 'running' | 'blocked' | null {
  return threadsBusyState(
    entry.chats.filter((chat) => !chat.archived).flatMap((chat) => [chat.thread, ...chat.members.map((m) => m.thread)]),
    workerByThread
  )
}

/** Running (green) or waiting on the user (amber) in any of these threads. */
function threadsBusyState(
  threads: readonly AgentThread[],
  workerByThread: ReadonlyMap<string, TeamParty>
): 'running' | 'blocked' | null {
  let running = false
  for (const thread of threads) {
    const state = threadState(thread, workerByThread.get(thread.threadId))
    if (state === 'Approval required' || state === 'Input required') return 'blocked'
    if (state === 'Running') running = true
  }
  return running ? 'running' : null
}

function relativeTime(iso: string) {
  const at = Date.parse(iso)
  if (!Number.isFinite(at)) return ''
  const minutes = Math.floor((Date.now() - at) / 60_000)
  if (minutes < 1) return 'now'
  if (minutes < 60) return `${minutes}m`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}h`
  const days = Math.floor(hours / 24)
  if (days < 7) return `${days}d`
  return new Date(at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

export function isThreadActiveOrBlocked(
  thread: AgentThread,
  worker?: TeamParty
): boolean {
  if (
    thread.status.state === 'active' ||
    thread.status.state === 'systemError' ||
    thread.status.blockers.length > 0
  ) {
    return true
  }
  if (worker && (worker.status === 'starting' || worker.status === 'working')) {
    return true
  }
  return Boolean(
    thread.turns?.data.some((turn) => ['accepted', 'queued', 'inProgress'].includes(turn.status))
  )
}

export function threadTitle(
  thread: AgentThread,
  recaps?: Readonly<Record<string, { title?: string | null }>>
) {
  if (thread.title?.trim()) return thread.title
  const recapTitle = recaps?.[thread.threadId]?.title?.trim()
  if (recapTitle) return recapTitle
  if (thread.preview.trim()) return thread.preview
  return 'Chat'
}

export function threadState(
  thread: AgentThread,
  worker?: TeamParty
) {
  if (thread.status.blockers.includes('approval')) return 'Approval required'
  if (thread.status.blockers.includes('userInput')) return 'Input required'
  if (thread.status.state === 'active' || worker?.status === 'working') return 'Running'
  if (thread.status.state === 'systemError') return 'Needs attention'
  const lastTurn = thread.turns?.data.at(-1)
  if (lastTurn?.status === 'failed') return 'Failed'
  if (lastTurn?.status === 'interrupted') return 'Interrupted'
  if (lastTurn?.status === 'cancelled') return 'Cancelled'
  return null
}
