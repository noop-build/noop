// Pure view model for the bot sidebar (docs/design/bot-sidebar.md §5.3).
// No Node or DOM imports: the UI bundles this file and `tsx --test` runs its tests.

import type { SidebarSection, SidebarState } from '@noop-build/agent-runtime-contracts'
import { quietReplyIndex, teamMessageBatchCount } from './team-message'

export type SidebarThreadLike = {
  threadId: string
  projectId: string
  preview: string
  recencyAt?: string
  updatedAt?: string
  status: { state: string }
}

export type SidebarBotLike = {
  botId: string
  name: string
  createdAt: string
}

export type SidebarPartyLike = {
  teamId: string
  role: 'leader' | 'member'
  threadId: string | null
}

export type SidebarTeamLike = {
  teamId: string
  leaderThreadId: string
}

export type SidebarMember<T, D> = { thread: T; party: D }

export type SidebarChat<T, D> = {
  thread: T
  title: string
  unread: boolean
  archived: boolean
  members: SidebarMember<T, D>[]
}

export type SidebarBotEntry<B, T, D> = {
  bot: B
  /** Newest first. */
  chats: SidebarChat<T, D>[]
  /** Newest chat activity, or the bot's createdAt when it has no chats. */
  latestAt: string
  unread: boolean
  hidden: boolean
  /** Search matched one of its chats, so the bot shows expanded. */
  forceExpanded: boolean
}

export type SidebarGroups<B, T, D> = {
  pinned: SidebarBotEntry<B, T, D>[]
  sections: Array<{ section: SidebarSection; bots: SidebarBotEntry<B, T, D>[] }>
  unassigned: SidebarBotEntry<B, T, D>[]
  /** Every archived chat, newest archive first. */
  archived: Array<{ thread: T; botId: string; title: string; archivedAt: string }>
}

type PreviewItem = { type: string; text?: unknown; content?: unknown }
export type PreviewThreadLike = { turns?: { data: Array<{ items: PreviewItem[] }> } }

const PREVIEW_MAX = 200
const previewCache = new WeakMap<object, string>()

/** Markdown to one plain line, for a chat-list preview. */
export function plainTextPreview(markdown: string) {
  return markdown
    .replace(/```[^\n]*\n?/g, ' ')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^\s{0,3}(#{1,6}\s+|>\s?|[-*+]\s+|\d+\.\s+)/gm, '')
    .replace(/(\*\*|__|~~|`)/g, '')
    .replace(/(^|\s)[*_](\S[^*_]*\S|\S)[*_](?=\s|$|[.,!?;:])/g, '$1$2')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, PREVIEW_MAX)
}

function itemText(item: PreviewItem) {
  if (item.type === 'agentMessage') return typeof item.text === 'string' ? item.text : ''
  if (item.type !== 'userMessage' || !Array.isArray(item.content)) return ''
  const text = (item.content as Array<{ type?: string; text?: unknown }>)
    .filter((part) => part.type === 'text' && typeof part.text === 'string')
    .map((part) => part.text as string)
    .join(' ')
  // Session instructions and team-message batches Noop sends as a user message are not something anyone said.
  return text.trimStart().startsWith('<noop-session-instructions>') || teamMessageBatchCount(text) !== null ? '' : text
}

/**
 * The latest user or assistant message of a thread as one plain line, or '' when it
 * has none. Reads the turns the renderer already holds; cached per thread object,
 * which is replaced whenever the thread changes.
 */
export function latestMessagePreview(thread: PreviewThreadLike): string {
  const cached = previewCache.get(thread)
  if (cached !== undefined) return cached
  let preview = ''
  const turns = thread.turns?.data ?? []
  for (let t = turns.length - 1; t >= 0 && !preview; t--) {
    const items = turns[t]!.items
    const quiet = quietReplyIndex(items)
    for (let i = items.length - 1; i >= 0 && !preview; i--) {
      if (i === quiet) continue
      const text = itemText(items[i]!)
      if (text.trim()) preview = plainTextPreview(text)
    }
  }
  previewCache.set(thread, preview)
  return preview
}

export function threadActivityAt(thread: SidebarThreadLike) {
  return thread.recencyAt ?? thread.updatedAt ?? ''
}

/** Unread when the chat moved after the user last viewed it; a chat never viewed in this sidebar counts as read. */
export function isThreadUnread(thread: SidebarThreadLike, lastViewedAt: Record<string, string>) {
  const viewed = lastViewedAt[thread.threadId]
  if (viewed === undefined) return false
  const activity = Date.parse(threadActivityAt(thread))
  return Number.isFinite(activity) && activity > (Date.parse(viewed) || 0)
}

/**
 * for each open thread t:
 *   a member party's thread → member row under its team's leaderThreadId
 *   else                      → chat row under threadBots[t] (skipped when it has no existing bot)
 * each bot (not hidden) goes to Pinned | its section | Unassigned.
 */
export function groupBotSidebar<
  B extends SidebarBotLike,
  T extends SidebarThreadLike,
  D extends SidebarPartyLike,
>(input: {
  bots: readonly B[]
  threadBots: Record<string, string>
  threads: readonly T[]
  parties: readonly D[]
  teams: readonly SidebarTeamLike[]
  state: SidebarState
  titleOf: (thread: T) => string
  query?: string
}): SidebarGroups<B, T, D> {
  const { state } = input
  const query = (input.query ?? '').trim().toLowerCase()
  const botIds = new Set(input.bots.map((bot) => bot.botId))
  const openThreads = input.threads.filter((thread) => thread.status.state !== 'closed')
  const openIds = new Set(openThreads.map((thread) => thread.threadId))

  const leaderByTeam = new Map(input.teams.map((team) => [team.teamId, team.leaderThreadId]))
  const membersByLeader = new Map<string, SidebarMember<T, D>[]>()
  const memberThreadIds = new Set<string>()
  const threadById = new Map(openThreads.map((thread) => [thread.threadId, thread]))
  for (const party of input.parties) {
    if (party.role !== 'member' || !party.threadId) continue
    const leader = leaderByTeam.get(party.teamId)
    if (!leader) continue
    memberThreadIds.add(party.threadId)
    const thread = threadById.get(party.threadId)
    // A member follows its leader chat: hidden when the leader is archived or gone.
    if (!thread || !openIds.has(leader) || state.archivedThreadIds[leader]) continue
    const list = membersByLeader.get(leader) ?? []
    list.push({ thread, party })
    membersByLeader.set(leader, list)
  }

  const chatsByBot = new Map<string, SidebarChat<T, D>[]>()
  const archived: SidebarGroups<B, T, D>['archived'] = []
  for (const thread of openThreads) {
    if (memberThreadIds.has(thread.threadId)) continue
    const botId = input.threadBots[thread.threadId]
    if (!botId || !botIds.has(botId)) continue
    const title = input.titleOf(thread)
    const archivedAt = state.archivedThreadIds[thread.threadId]
    if (archivedAt) archived.push({ thread, botId, title, archivedAt })
    if (archivedAt && !query) continue
    const list = chatsByBot.get(botId) ?? []
    list.push({
      thread,
      title,
      unread: !archivedAt && isThreadUnread(thread, state.lastViewedAt),
      archived: Boolean(archivedAt),
      members: membersByLeader.get(thread.threadId) ?? [],
    })
    chatsByBot.set(botId, list)
  }
  archived.sort((a, b) => b.archivedAt.localeCompare(a.archivedAt))

  const hidden = new Set(state.hiddenBotIds)
  // A section whose name matches the search shows all of its bots.
  const inMatchingSection = new Set(
    query ? state.sections.filter((s) => s.name.toLowerCase().includes(query)).flatMap((s) => s.botIds) : []
  )
  const entries = new Map<string, SidebarBotEntry<B, T, D>>()
  for (const bot of input.bots) {
    const isHidden = hidden.has(bot.botId)
    if (isHidden && !query) continue
    const sectionMatch = !isHidden && inMatchingSection.has(bot.botId)
    let chats = (chatsByBot.get(bot.botId) ?? []).sort((a, b) =>
      threadActivityAt(b.thread).localeCompare(threadActivityAt(a.thread))
    )
    let forceExpanded = false
    if (query && !sectionMatch) {
      if (!bot.name.toLowerCase().includes(query)) {
        chats = chats.filter((chat) => `${chat.title}\n${chat.thread.preview}`.toLowerCase().includes(query))
        if (chats.length === 0) continue
        forceExpanded = true
      }
    } else {
      chats = chats.filter((chat) => !chat.archived)
    }
    const liveChats = chats.filter((chat) => !chat.archived)
    entries.set(bot.botId, {
      bot,
      chats,
      latestAt: liveChats[0] ? threadActivityAt(liveChats[0].thread) : bot.createdAt,
      unread: liveChats.some((chat) => chat.unread),
      hidden: isHidden,
      forceExpanded,
    })
  }

  const placed = new Set<string>()
  const take = (botId: string) => {
    if (placed.has(botId)) return null
    const entry = entries.get(botId)
    if (!entry) return null
    placed.add(botId)
    return entry
  }
  const pinned = state.pinnedBotIds.flatMap((botId) => take(botId) ?? [])
  const sections = state.sections
    .map((section) => ({ section, bots: section.botIds.flatMap((botId) => take(botId) ?? []) }))
    .filter((group) => !query || group.bots.length > 0)
  const unassigned = [...entries.values()]
    .filter((entry) => !placed.has(entry.bot.botId))
    .sort((a, b) => b.latestAt.localeCompare(a.latestAt) || a.bot.name.localeCompare(b.bot.name))

  return { pinned, sections, unassigned, archived }
}

export type SidebarGroupTeamLike = SidebarTeamLike & { createdAt: string }
export type SidebarGroupPartyLike = SidebarPartyLike & { name: string; createdAt: string }
export type SidebarGroupMessageLike = {
  teamId: string
  from: string
  body: string
  sequence: number
  createdAt: string
}

export type SidebarTeamGroup<Tm, T, D> = {
  team: Tm
  leaderThread: T
  /** See teamGroupTitle. */
  title: string
  /** Leader first, then members in the order they joined. */
  parties: D[]
  /** The open threads of the leader and the members, for the busy state. */
  partyThreads: T[]
  /** "<sender>: <first line>" of the latest team message, or '' when there is none. */
  preview: string
  /** The latest message's createdAt, else the team's createdAt. */
  latestAt: string
}

/** A team message's sender as people read it: the leader's bot name, "You" for the user. */
export function teamSenderName(from: string, parties: readonly { role: string; name: string }[]) {
  if (from === 'user') return 'You'
  if (from === 'leader') return parties.find((p) => p.role === 'leader')?.name ?? 'Leader'
  return from
}

/** A team's parties: leader first, then members in the order they joined. */
export function teamPartiesInOrder<D extends Pick<SidebarGroupPartyLike, 'teamId' | 'role' | 'createdAt'>>(
  parties: readonly D[],
  teamId: string
) {
  return parties
    .filter((p) => p.teamId === teamId)
    .sort((a, b) => (a.role === b.role ? a.createdAt.localeCompare(b.createdAt) : a.role === 'leader' ? -1 : 1))
}

/**
 * A group chat's title: the user's rename, else the generated title, else the
 * party names (leader first, then members in join order), deduplicated.
 */
export function teamGroupTitle(input: {
  teamId: string
  parties: readonly { name: string }[]
  state: Pick<SidebarState, 'groupTitles'>
  autoTitles?: Readonly<Record<string, string>>
}) {
  return (
    input.state.groupTitles[input.teamId] ||
    input.autoTitles?.[input.teamId] ||
    [...new Set(input.parties.map((p) => p.name))].join(', ')
  )
}

/**
 * The sidebar's Groups: one per team whose leader chat is open and not archived
 * (ended teams included) and that has at least one member; newest activity first.
 * A query matches the title or a party name.
 */
export function groupTeamSidebar<
  Tm extends SidebarGroupTeamLike,
  T extends SidebarThreadLike,
  D extends SidebarGroupPartyLike,
  M extends SidebarGroupMessageLike,
>(input: {
  teams: readonly Tm[]
  parties: readonly D[]
  messages: readonly M[]
  threads: readonly T[]
  state: SidebarState
  /** teamId → generated title. */
  autoTitles?: Readonly<Record<string, string>>
  query?: string
}): SidebarTeamGroup<Tm, T, D>[] {
  const query = (input.query ?? '').trim().toLowerCase()
  const threadById = new Map(
    input.threads.filter((t) => t.status.state !== 'closed').map((t) => [t.threadId, t])
  )
  const groups: SidebarTeamGroup<Tm, T, D>[] = []
  for (const team of input.teams) {
    const leaderThread = threadById.get(team.leaderThreadId)
    if (!leaderThread || input.state.archivedThreadIds[team.leaderThreadId]) continue
    const parties = teamPartiesInOrder(input.parties, team.teamId)
    if (!parties.some((p) => p.role === 'member')) continue
    const title = teamGroupTitle({ teamId: team.teamId, parties, state: input.state, autoTitles: input.autoTitles })
    if (query && ![title, ...parties.map((p) => p.name)].some((text) => text.toLowerCase().includes(query))) continue
    let last: M | null = null
    for (const message of input.messages) {
      if (message.teamId === team.teamId && (!last || message.sequence > last.sequence)) last = message
    }
    const partyThreads = parties.flatMap((p) => (p.threadId ? (threadById.get(p.threadId) ?? []) : []))
    if (!partyThreads.includes(leaderThread)) partyThreads.unshift(leaderThread)
    groups.push({
      team,
      leaderThread,
      title,
      parties,
      partyThreads,
      preview: last
        ? `${teamSenderName(last.from, parties)}: ${plainTextPreview(last.body.trimStart().split('\n', 1)[0] ?? '')}`
        : '',
      latestAt: last?.createdAt ?? team.createdAt,
    })
  }
  return groups.sort((a, b) => b.latestAt.localeCompare(a.latestAt))
}

/** Where a dropped item goes relative to the row under the pointer. */
export type SidebarDropAnchor = { id: string; after: boolean }

export type SidebarBotTarget =
  | { kind: 'pinned'; anchor?: SidebarDropAnchor }
  | { kind: 'section'; sectionId: string; anchor?: SidebarDropAnchor }
  | { kind: 'unassigned' }

/** Inserts `id` before/after the anchor in a list that no longer holds `id`; at the end without an anchor. */
function insertAt(list: readonly string[], id: string, anchor?: SidebarDropAnchor) {
  const next = [...list]
  const at = anchor ? next.indexOf(anchor.id) : -1
  next.splice(at < 0 ? next.length : at + (anchor!.after ? 1 : 0), 0, id)
  return next
}

/** Moves a bot to exactly one place: Pinned, one section, or Unassigned. Dropping a bot on itself keeps it in place. */
export function moveBotInSidebar(
  state: SidebarState,
  botId: string,
  target: SidebarBotTarget
): Pick<SidebarState, 'pinnedBotIds' | 'sections'> {
  if (target.kind !== 'unassigned' && target.anchor?.id === botId) {
    return { pinnedBotIds: state.pinnedBotIds, sections: state.sections }
  }
  const pinnedBotIds = state.pinnedBotIds.filter((id) => id !== botId)
  const sections = state.sections.map((section) => ({
    ...section,
    botIds: section.botIds.filter((id) => id !== botId),
  }))
  if (target.kind === 'pinned') {
    return { pinnedBotIds: insertAt(pinnedBotIds, botId, target.anchor), sections }
  }
  if (target.kind === 'section') {
    return {
      pinnedBotIds,
      sections: sections.map((section) =>
        section.id === target.sectionId
          ? { ...section, botIds: insertAt(section.botIds, botId, target.anchor) }
          : section
      ),
    }
  }
  return { pinnedBotIds, sections }
}

/** Moves a section to `toIndex`, an index in the order without the moved section (Move up/down). */
export function moveSectionInSidebar(sections: readonly SidebarSection[], sectionId: string, toIndex: number) {
  const from = sections.findIndex((section) => section.id === sectionId)
  if (from < 0) return [...sections]
  const next = [...sections]
  const [moved] = next.splice(from, 1)
  next.splice(Math.max(0, Math.min(toIndex, next.length)), 0, moved!)
  return next
}

/** Drops a section before or after another section (drag and drop). */
export function dropSectionInSidebar(
  sections: readonly SidebarSection[],
  sectionId: string,
  anchor: SidebarDropAnchor
) {
  if (anchor.id === sectionId) return [...sections]
  const moving = sections.find((section) => section.id === sectionId)
  if (!moving) return [...sections]
  const order = insertAt(
    sections.filter((section) => section.id !== sectionId).map((section) => section.id),
    sectionId,
    anchor
  )
  return order.map((id) => sections.find((section) => section.id === id)!)
}
