import type { ThreadReadResponse } from '@noop-build/agent-protocol/generated' with { 'resolution-mode': 'import' }
import type { CanvasLineageRecord } from './desktop-api'
import { isDesktopLocalAgentId, type DesktopLocalAgentId } from './local-agents'
import {
  buildDeterministicFilteredRecap,
  filterThreadForRecap,
  sanitizeDialogueProse,
  stripHarnessDispatchBoilerplate,
  type RecapSourceKind,
  type ThreadRecapRecord,
} from './thread-recap-model'

type CanvasAgentThread = ThreadReadResponse['thread'] & {
  goal?: {
    objective: string
    status: string
  }
}


/** A team party as the canvas reads it (bot-messaging §4). */
export type CanvasPartyLike = {
  teamId: string
  threadId: string | null
  agentId: string
  status: string
}

export type CanvasTeamLike = {
  teamId: string
  leaderThreadId: string
}

export type CanvasNodeKind = 'group_root' | 'thread' | 'handoff' | 'fork'
export type CanvasNodeStatus =
  | 'ready'
  | 'running'
  | 'needs_input'
  | 'done'
  | 'failed'

/** A project that can hold chats without a bot (a Cloud Sandbox project). */
export type CanvasProjectSummary = {
  projectId: string
  root: string
  displayName: string
}

export type CanvasBotSummary = {
  botId: string
  name: string
}

export type CanvasTreeNode = {
  id: string
  /** `bot:<botId>`, or `project:<projectId>` for a tree whose root chat has no known bot. */
  groupId: string
  groupTitle: string
  /** The group's bot; `null` for a project group. */
  botId: string | null
  /** A conversation's own project; for a root, the project group's project (`null` for a bot group). */
  projectId: string | null
  threadId: string | null
  /**
   * `null` ONLY for `group_root` nodes.
   * For every conversation node, points to either its group root or `"thread:<parentThreadId>"`.
   */
  parentNodeId: string | null
  forkedFromThreadId: string | null
  nodeKind: CanvasNodeKind
  title: string
  subtitle: string
  recapSource: RecapSourceKind | null
  recapGenerating: boolean
  recapMilestone: string | null
  status: CanvasNodeStatus
  agentId: DesktopLocalAgentId | null
  turnCount: number
  threadCount?: number
  runningCount?: number
  createdAt: string
  recencyAt: string
}

export type CanvasPositionedNode = CanvasTreeNode & {
  x: number
  y: number
  width: number
  height: number
  depth: number
}

export type CanvasLayoutEdge = {
  id: string
  sourceId: string
  targetId: string
  edgeKind: 'group_child' | 'handoff_child' | 'fork_child'
  sourceX: number
  sourceY: number
  targetX: number
  targetY: number
  forkedFromNodeId: string | null
}

export type CanvasForestLayout = {
  nodes: CanvasPositionedNode[]
  edges: CanvasLayoutEdge[]
  bounds: {
    minX: number
    minY: number
    maxX: number
    maxY: number
    width: number
    height: number
  }
}

export const CANVAS_NODE_WIDTH = 276
export const CANVAS_GROUP_NODE_HEIGHT = 86
export const CANVAS_THREAD_NODE_HEIGHT = 148
export const CANVAS_H_GAP = 28
export const CANVAS_V_GAP = 50
export const CANVAS_TREE_GAP = 56
export const CANVAS_PADDING = 28

export function groupNodeId(groupId: string): string {
  return `group:${groupId}`
}

export function threadNodeId(threadId: string): string {
  return `thread:${threadId}`
}

/**
 * Universal lineage invariant:
 * - Every bot is a root node `group:bot:<botId>`; a tree is grouped by its root chat's bot.
 * - Initial conversation of bot B -> parent is B's group root.
 * - Handoff from Conversation X -> creates a CHILD of X (`parent = thread:<X>`), whichever bot it goes to.
 * - Fork from Conversation X -> creates a SIBLING of X (`parent = parent(X)`).
 *   Specifically, if X is an initial conversation, `Fork(X)` ALSO attaches
 *   directly under X's group root alongside X!
 */
export function resolveForkParentThreadId(input: {
  sourceThreadId: string
  threads: readonly CanvasAgentThread[]
  lineage: Readonly<Record<string, CanvasLineageRecord>>
  parties?: readonly CanvasPartyLike[]
  teams?: readonly CanvasTeamLike[]
}): string | null {
  const activeThreads = input.threads.filter(
    (t) => t.status.state !== 'closed'
  )
  const threadsById = new Map(activeThreads.map((t) => [t.threadId, t]))
  const source = threadsById.get(input.sourceThreadId)
  if (!source) return null

  const resolved = resolveConversationParent({
    thread: source,
    threadsById,
    lineage: input.lineage,
    parties: input.parties ?? [],
    teams: input.teams ?? [],
    visited: new Set(),
  })
  return resolved.parentThreadId
}

function resolveConversationParent(input: {
  thread: CanvasAgentThread
  threadsById: ReadonlyMap<string, CanvasAgentThread>
  lineage: Readonly<Record<string, CanvasLineageRecord>>
  parties: readonly CanvasPartyLike[]
  teams: readonly CanvasTeamLike[]
  visited: Set<string>
}): {
  parentThreadId: string | null
  nodeKind: Exclude<CanvasNodeKind, 'group_root'>
  forkedFromThreadId: string | null
} {
  const { thread, threadsById, lineage, parties, teams, visited } = input
  if (visited.has(thread.threadId)) {
    return {
      parentThreadId: null,
      nodeKind: 'thread',
      forkedFromThreadId: null,
    }
  }
  visited.add(thread.threadId)

  const explicit = lineage[thread.threadId]
  if (explicit) {
    const validParent =
      explicit.parentThreadId &&
      explicit.parentThreadId !== thread.threadId &&
      threadsById.has(explicit.parentThreadId) &&
      !createsCycle(explicit.parentThreadId, thread.threadId, lineage, threadsById)
        ? explicit.parentThreadId
        : null
    if (explicit.relation === 'fork') {
      return {
        parentThreadId: validParent,
        nodeKind: 'fork',
        forkedFromThreadId:
          explicit.forkedFromThreadId ?? thread.forkedFromThreadId ?? null,
      }
    }
    if (explicit.relation === 'handoff') {
      return {
        parentThreadId: validParent,
        nodeKind: validParent ? 'handoff' : 'thread',
        forkedFromThreadId: null,
      }
    }
    return {
      parentThreadId: null,
      nodeKind: 'thread',
      forkedFromThreadId: null,
    }
  }

  // Fallback for threads forked via `thread/fork` without an explicit lineage record:
  // A fork of S is ALWAYS a sibling of S, so it inherits S's parent!
  if (thread.forkedFromThreadId && thread.forkedFromThreadId !== thread.threadId) {
    const origin = threadsById.get(thread.forkedFromThreadId)
    if (origin) {
      const originParent = resolveConversationParent({
        thread: origin,
        threadsById,
        lineage,
        parties,
        teams,
        visited,
      })
      return {
        parentThreadId: originParent.parentThreadId,
        nodeKind: 'fork',
        forkedFromThreadId: thread.forkedFromThreadId,
      }
    }
    return {
      parentThreadId: null,
      nodeKind: 'fork',
      forkedFromThreadId: thread.forkedFromThreadId,
    }
  }

  // Fallback for team member threads: nest under the team's leader chat.
  const party = parties.find((p) => p.threadId === thread.threadId)
  if (party) {
    const team = teams.find((t) => t.teamId === party.teamId)
    if (
      team?.leaderThreadId &&
      team.leaderThreadId !== thread.threadId &&
      threadsById.has(team.leaderThreadId)
    ) {
      return {
        parentThreadId: team.leaderThreadId,
        nodeKind: 'handoff',
        forkedFromThreadId: null,
      }
    }
  }

  return {
    parentThreadId: null,
    nodeKind: 'thread',
    forkedFromThreadId: null,
  }
}

function createsCycle(
  candidateParentId: string,
  childId: string,
  lineage: Readonly<Record<string, CanvasLineageRecord>>,
  threadsById: ReadonlyMap<string, CanvasAgentThread>
): boolean {
  let cursor: string | null = candidateParentId
  const seen = new Set<string>([childId])
  while (cursor) {
    if (seen.has(cursor)) return true
    seen.add(cursor)
    const rec: CanvasLineageRecord | undefined = lineage[cursor]
    if (rec) {
      cursor = rec.parentThreadId
    } else {
      const t = threadsById.get(cursor)
      cursor = t?.forkedFromThreadId ?? null
    }
  }
  return false
}

export function buildCanvasTree(input: {
  bots: readonly CanvasBotSummary[]
  /** threadId -> botId for bot chats. */
  threadBots: Readonly<Record<string, string>>
  /** Names for chats without a bot; a cloud project (`cloud://` root) always gets a root. */
  projects: readonly CanvasProjectSummary[]
  threads: readonly CanvasAgentThread[]
  lineage: Readonly<Record<string, CanvasLineageRecord>>
  recaps?: Readonly<Record<string, ThreadRecapRecord>>
  generatingThreadIds?: ReadonlySet<string>
  parties?: readonly CanvasPartyLike[]
  teams?: readonly CanvasTeamLike[]
  defaultAgentId?: DesktopLocalAgentId
  resolveAgentForThread?: (thread: CanvasAgentThread) => DesktopLocalAgentId
}): CanvasTreeNode[] {
  const parties = input.parties ?? []
  const teams = input.teams ?? []
  const recaps = input.recaps ?? {}
  const generatingThreadIds = input.generatingThreadIds ?? new Set<string>()
  const visibleThreads = input.threads.filter(
    (t) => t.status.state !== 'closed'
  )
  const threadsById = new Map(visibleThreads.map((t) => [t.threadId, t]))
  const workerByThread = new Map(
    parties.filter((p) => p.threadId !== null).map((p) => [p.threadId!, p])
  )
  const botsById = new Map(input.bots.map((bot) => [bot.botId, bot]))
  const projectsById = new Map(input.projects.map((p) => [p.projectId, p]))

  type Group = { groupId: string; title: string; botId: string | null; projectId: string | null }
  // Every bot has a root from the very start; so does every cloud project.
  const groups = new Map<string, Group>()
  for (const bot of input.bots) {
    groups.set(`bot:${bot.botId}`, { groupId: `bot:${bot.botId}`, title: bot.name, botId: bot.botId, projectId: null })
  }
  const projectGroup = (projectId: string): Group => {
    const groupId = `project:${projectId}`
    const existing = groups.get(groupId)
    if (existing) return existing
    const group = { groupId, title: projectsById.get(projectId)?.displayName ?? projectId, botId: null, projectId }
    groups.set(groupId, group)
    return group
  }
  for (const proj of input.projects) {
    if (proj.root.startsWith('cloud://')) projectGroup(proj.projectId)
  }

  const parentInfoByThread = new Map(
    visibleThreads.map((thread) => [
      thread.threadId,
      resolveConversationParent({
        thread,
        threadsById,
        lineage: input.lineage,
        parties,
        teams,
        visited: new Set(),
      }),
    ])
  )
  // A tree's group is its root chat's bot (else its project), so handoffs and
  // team members stay under the chat they came from.
  const groupOf = (thread: CanvasAgentThread): Group => {
    let root = thread
    const seen = new Set<string>()
    while (!seen.has(root.threadId)) {
      seen.add(root.threadId)
      const parentId = parentInfoByThread.get(root.threadId)?.parentThreadId
      const parent = parentId ? threadsById.get(parentId) : undefined
      if (!parent) break
      root = parent
    }
    const bot = botsById.get(input.threadBots[root.threadId] ?? '')
    return bot ? groups.get(`bot:${bot.botId}`)! : projectGroup(root.projectId)
  }

  const conversationNodes: CanvasTreeNode[] = []
  const countsByGroup = new Map<
    string,
    { threads: number; running: number; latestRecency: string }
  >()

  // Sort threads chronologically by creation time so siblings appear left-to-right in creation order
  const orderedThreads = [...visibleThreads].sort((a, b) =>
    a.createdAt.localeCompare(b.createdAt)
  )

  for (const thread of orderedThreads) {
    const group = groupOf(thread)
    const worker = workerByThread.get(thread.threadId)
    const parentInfo = parentInfoByThread.get(thread.threadId)!
    const parentThreadId =
      parentInfo.parentThreadId && threadsById.has(parentInfo.parentThreadId)
        ? parentInfo.parentThreadId
        : null

    const parentNodeId = parentThreadId
      ? threadNodeId(parentThreadId)
      : groupNodeId(group.groupId)

    const status = deriveCanvasThreadStatus(thread, worker)
    const agentId = input.resolveAgentForThread
      ? input.resolveAgentForThread(thread)
      : inferThreadAgentId(thread, worker, input.defaultAgentId ?? 'codex')

    const stats = countsByGroup.get(group.groupId) ?? {
      threads: 0,
      running: 0,
      latestRecency: '',
    }
    stats.threads += 1
    if (status === 'running') stats.running += 1
    if (thread.recencyAt > stats.latestRecency) {
      stats.latestRecency = thread.recencyAt
    }
    countsByGroup.set(group.groupId, stats)

    const turnCount = thread.turns?.data.length ?? 0
    const recapEntry = recaps[thread.threadId]
    const filteredFallback =
      !recapEntry && turnCount > 0
        ? buildDeterministicFilteredRecap(filterThreadForRecap(thread))
        : null

    const resolvedTitle =
      recapEntry?.title?.trim() ||
      filteredFallback?.title ||
      deriveThreadTitle(thread)
    const lastTurn = thread.turns?.data.at(-1)
    const terminalMessage = lastTurn?.status === 'failed'
      ? `Turn failed: ${lastTurn.error?.message.split(' stderr:')[0].split('\n')[0] || 'Execution failed.'}`
      : lastTurn?.status === 'interrupted' ? 'Turn interrupted.' : null
    const resolvedSubtitle =
      terminalMessage || recapEntry?.recap?.trim() ||
      filteredFallback?.recap ||
      deriveThreadSummary(thread)

    conversationNodes.push({
      id: threadNodeId(thread.threadId),
      groupId: group.groupId,
      groupTitle: group.title,
      botId: group.botId,
      projectId: thread.projectId,
      threadId: thread.threadId,
      parentNodeId,
      forkedFromThreadId: parentInfo.forkedFromThreadId,
      nodeKind: parentThreadId
        ? parentInfo.nodeKind
        : parentInfo.nodeKind === 'fork'
          ? 'fork'
          : 'thread',
      title: resolvedTitle,
      subtitle: resolvedSubtitle,
      recapSource: recapEntry?.source ?? (filteredFallback ? 'filtered-digest' : null),
      recapGenerating: generatingThreadIds.has(thread.threadId),
      recapMilestone: recapEntry?.milestoneKey ?? null,
      status,
      agentId,
      turnCount,
      createdAt: thread.createdAt,
      recencyAt: thread.recencyAt,
    })
  }

  const groupRootNodes: CanvasTreeNode[] = [...groups.values()].map(
    (group) => {
      const stats = countsByGroup.get(group.groupId) ?? {
        threads: 0,
        running: 0,
        latestRecency: '',
      }
      const status: CanvasNodeStatus =
        stats.running > 0 ? 'running' : 'ready'
      return {
        id: groupNodeId(group.groupId),
        groupId: group.groupId,
        groupTitle: group.title,
        botId: group.botId,
        projectId: group.projectId,
        threadId: null,
        parentNodeId: null,
        forkedFromThreadId: null,
        nodeKind: 'group_root',
        title: group.title,
        subtitle: group.projectId ? (projectsById.get(group.projectId)?.root ?? group.projectId) : '',
        recapSource: null,
        recapGenerating: false,
        recapMilestone: null,
        status,
        agentId: null,
        turnCount: 0,
        threadCount: stats.threads,
        runningCount: stats.running,
        createdAt: '',
        recencyAt: stats.latestRecency,
      }
    }
  )

  return [...groupRootNodes, ...conversationNodes]
}

/**
 * Deterministic hierarchical forest layout:
 * Places each group root at the top of its subtree, centers parent nodes above their children,
 * and packs multiple trees left-to-right without any node overlap.
 */
export function computeCanvasForestLayout(
  nodes: readonly CanvasTreeNode[]
): CanvasForestLayout {
  if (nodes.length === 0) {
    return {
      nodes: [],
      edges: [],
      bounds: { minX: 0, minY: 0, maxX: 320, maxY: 200, width: 320, height: 200 },
    }
  }

  const nodeById = new Map(nodes.map((n) => [n.id, n]))
  const childrenByParent = new Map<string, CanvasTreeNode[]>()
  const roots: CanvasTreeNode[] = []

  for (const node of nodes) {
    if (!node.parentNodeId || !nodeById.has(node.parentNodeId)) {
      roots.push(node)
    } else {
      const list = childrenByParent.get(node.parentNodeId) ?? []
      list.push(node)
      childrenByParent.set(node.parentNodeId, list)
    }
  }

  const subtreeWidth = new Map<string, number>()
  const measure = (id: string, seen: Set<string>): number => {
    if (seen.has(id)) return CANVAS_NODE_WIDTH
    seen.add(id)
    const kids = childrenByParent.get(id) ?? []
    if (kids.length === 0) {
      subtreeWidth.set(id, CANVAS_NODE_WIDTH)
      return CANVAS_NODE_WIDTH
    }
    let sum = 0
    for (let i = 0; i < kids.length; i++) {
      if (i > 0) sum += CANVAS_H_GAP
      sum += measure(kids[i]!.id, seen)
    }
    const w = Math.max(CANVAS_NODE_WIDTH, sum)
    subtreeWidth.set(id, w)
    return w
  }

  for (const root of roots) {
    measure(root.id, new Set())
  }

  const positioned: CanvasPositionedNode[] = []
  const posById = new Map<string, CanvasPositionedNode>()

  const place = (
    node: CanvasTreeNode,
    leftX: number,
    topY: number,
    depth: number,
    seen: Set<string>
  ) => {
    if (seen.has(node.id)) return
    seen.add(node.id)
    const spanW = subtreeWidth.get(node.id) ?? CANVAS_NODE_WIDTH
    const height =
      node.nodeKind === 'group_root'
        ? CANVAS_GROUP_NODE_HEIGHT
        : CANVAS_THREAD_NODE_HEIGHT
    const x = leftX + (spanW - CANVAS_NODE_WIDTH) / 2
    const y = topY
    const placed: CanvasPositionedNode = {
      ...node,
      x,
      y,
      width: CANVAS_NODE_WIDTH,
      height,
      depth,
    }
    positioned.push(placed)
    posById.set(node.id, placed)

    const kids = childrenByParent.get(node.id) ?? []
    if (kids.length === 0) return

    const totalKidsW = kids.reduce(
      (acc, k, idx) =>
        acc +
        (idx > 0 ? CANVAS_H_GAP : 0) +
        (subtreeWidth.get(k.id) ?? CANVAS_NODE_WIDTH),
      0
    )
    let childLeft = leftX + (spanW - totalKidsW) / 2
    const childTop = y + height + CANVAS_V_GAP

    for (const kid of kids) {
      const kw = subtreeWidth.get(kid.id) ?? CANVAS_NODE_WIDTH
      place(kid, childLeft, childTop, depth + 1, seen)
      childLeft += kw + CANVAS_H_GAP
    }
  }

  let cursorX = CANVAS_PADDING
  for (const root of roots) {
    const rw = subtreeWidth.get(root.id) ?? CANVAS_NODE_WIDTH
    place(root, cursorX, CANVAS_PADDING, 0, new Set())
    cursorX += rw + CANVAS_TREE_GAP
  }

  const edges: CanvasLayoutEdge[] = []
  for (const node of positioned) {
    if (!node.parentNodeId) continue
    const parent = posById.get(node.parentNodeId)
    if (!parent) continue
    const edgeKind: CanvasLayoutEdge['edgeKind'] =
      node.nodeKind === 'handoff'
        ? 'handoff_child'
        : node.nodeKind === 'fork'
          ? 'fork_child'
          : 'group_child'
    edges.push({
      id: `${parent.id}->${node.id}`,
      sourceId: parent.id,
      targetId: node.id,
      edgeKind,
      sourceX: parent.x + parent.width / 2,
      sourceY: parent.y + parent.height,
      targetX: node.x + node.width / 2,
      targetY: node.y,
      forkedFromNodeId: node.forkedFromThreadId
        ? threadNodeId(node.forkedFromThreadId)
        : null,
    })
  }

  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const n of positioned) {
    if (n.x < minX) minX = n.x
    if (n.y < minY) minY = n.y
    if (n.x + n.width > maxX) maxX = n.x + n.width
    if (n.y + n.height > maxY) maxY = n.y + n.height
  }
  minX = Math.max(0, minX - CANVAS_PADDING)
  minY = Math.max(0, minY - CANVAS_PADDING)
  maxX += CANVAS_PADDING
  maxY += CANVAS_PADDING

  return {
    nodes: positioned,
    edges,
    bounds: {
      minX,
      minY,
      maxX,
      maxY,
      width: Math.max(320, maxX - minX),
      height: Math.max(220, maxY - minY),
    },
  }
}

export function buildThreadHandoffSummary(
  thread: CanvasAgentThread | null | undefined,
  upToTurnId?: string | null
): string {
  if (!thread) return ''
  const allTurns = thread.turns?.data ?? []
  if (allTurns.length === 0) {
    return thread.title?.trim() || thread.preview.trim() || ''
  }

  const endIndex = upToTurnId
    ? allTurns.findIndex((t) => t.turnId === upToTurnId)
    : -1
  const slice =
    endIndex >= 0 ? allTurns.slice(0, endIndex + 1) : allTurns

  const lines: string[] = []
  const title = deriveThreadTitle(thread)
  lines.push(`Source conversation: ${title}`)
  if (thread.goal?.objective) {
    lines.push(`Active goal: ${thread.goal.objective}`)
  }

  const changedPaths = new Set<string>()
  const recentExchanges: string[] = []

  for (const turn of slice.slice(-4)) {
    let userText = ''
    let assistantText = ''
    for (const item of turn.items) {
      if (item.type === 'userMessage') {
        userText = stripHarnessDispatchBoilerplate(
          item.content
            .filter(
              (p): p is Extract<(typeof item.content)[number], { type: 'text' }> =>
                p.type === 'text'
            )
            .map((p) => p.text.trim())
            .filter(Boolean)
            .join(' ')
        ).slice(0, 280)
      } else if (item.type === 'agentMessage' && item.phase !== 'commentary') {
        assistantText = sanitizeDialogueProse(item.text).slice(0, 520)
      } else if (item.type === 'fileChange') {
        for (const ch of item.changes) {
          changedPaths.add(ch.path.displayPath ?? ch.path.relativePath)
        }
      }
    }
    if (userText) recentExchanges.push(`User: ${userText}`)
    if (assistantText) recentExchanges.push(`Assistant: ${assistantText}`)
  }

  if (changedPaths.size > 0) {
    lines.push(`Touched files: ${[...changedPaths].slice(0, 12).join(', ')}`)
  }
  if (recentExchanges.length > 0) {
    lines.push('Recent context:')
    lines.push(...recentExchanges)
  }

  return lines.join('\n')
}

function deriveCanvasThreadStatus(
  thread: CanvasAgentThread,
  worker?: CanvasPartyLike
): CanvasNodeStatus {
  if (thread.turns?.data.at(-1)?.status === 'failed') return 'failed'
  if (
    thread.status.blockers.includes('approval') ||
    thread.status.blockers.includes('userInput')
  ) {
    return 'needs_input'
  }
  const lastTurn = thread.turns?.data.at(-1)
  if (
    thread.status.state === 'active' ||
    worker?.status === 'working' ||
    worker?.status === 'starting' ||
    (lastTurn && ['accepted', 'queued', 'inProgress'].includes(lastTurn.status))
  ) {
    return 'running'
  }
  if (thread.status.state === 'systemError' || lastTurn?.status === 'failed') {
    return 'failed'
  }
  if (lastTurn?.status === 'completed') {
    return 'done'
  }
  return 'ready'
}

function inferThreadAgentId(
  thread: CanvasAgentThread,
  worker: CanvasPartyLike | undefined,
  fallback: DesktopLocalAgentId
): DesktopLocalAgentId {
  if (worker?.agentId && isDesktopLocalAgentId(worker.agentId)) return worker.agentId
  const ref = thread.accountRef
  if (ref?.startsWith('claude:')) return 'claude'
  if (ref?.startsWith('copilot:')) return 'copilot'
  if (ref === 'opencode:copilot' || ref === 'agent:opencode') return 'opencode'
  if (ref?.startsWith('agent:')) {
    const candidate = ref.slice('agent:'.length)
    if (isDesktopLocalAgentId(candidate)) return candidate
  }
  return fallback
}

function deriveThreadTitle(thread: CanvasAgentThread): string {
  const cleanTitle = sanitizeDialogueProse(
    stripHarnessDispatchBoilerplate(thread.title ?? '')
  )
  if (cleanTitle) return cleanTitle.slice(0, 56)

  const firstUser = thread.turns?.data[0]?.items.find(
    (i): i is Extract<(typeof i), { type: 'userMessage' }> =>
      i.type === 'userMessage'
  )
  const firstText = firstUser?.content
    .filter((p): p is Extract<(typeof p), { type: 'text' }> => p.type === 'text')
    .map((p) => p.text)
    .join('\n')
  const cleanFirst = sanitizeDialogueProse(
    stripHarnessDispatchBoilerplate(firstText ?? '')
  )
  if (cleanFirst) return cleanFirst.slice(0, 56)

  const cleanPreview = sanitizeDialogueProse(
    stripHarnessDispatchBoilerplate(thread.preview ?? '')
  )
  if (cleanPreview) return cleanPreview.slice(0, 56)

  return 'New conversation'
}

function deriveThreadSummary(thread: CanvasAgentThread): string {
  const cleanPreview = sanitizeDialogueProse(
    stripHarnessDispatchBoilerplate(thread.preview ?? '')
  )
  if (cleanPreview) return cleanPreview.slice(0, 260)
  return 'Waiting for first prompt…'
}
