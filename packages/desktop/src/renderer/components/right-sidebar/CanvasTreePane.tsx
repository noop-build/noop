import {
  ArrowRightLeft,
  Crosshair,
  Ellipsis,
  ExternalLink,
  Folder,
  GitFork,
  ListFilter,
  Maximize2,
  Minus,
  Plus,
  RefreshCw,
  Sparkles,
  X,
} from 'lucide-react'
import { DropdownMenu as DropdownMenuPrimitive } from 'radix-ui'
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type WheelEvent as ReactWheelEvent,
} from 'react'
import type { AgentThread } from '@noop-build/unified-chat-ui'
import { Button } from '@/components/ui/button'
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'
import {
  buildCanvasTree,
  computeCanvasForestLayout,
  groupNodeId,
  threadNodeId,
  type CanvasNodeStatus,
  type CanvasPositionedNode,
  type CanvasProjectSummary,
} from '../../../shared/canvas-tree-model'
import type {
  CanvasLineageRecord,
  DesktopLocalAgentId,
  ThreadRecapRecord,
} from '../../../shared/desktop-api'
import type { Team, TeamParty } from '../../../shared/desktop-api'
import type { BotRecord } from '../../../core/bots'
import { BotAvatar } from '../bots/BotAvatar'
import { LocalAgentIcon } from '../LocalAgentIcon'

type CanvasScopeMode = 'all' | 'active'

const STATUS_LABELS: Record<CanvasNodeStatus, string> = {
  ready: 'Ready',
  running: 'Running',
  needs_input: 'Needs input',
  done: 'Done',
  failed: 'Failed',
}

const CANVAS_MENU_ITEM_CLASS =
  'flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 outline-hidden select-none focus:bg-accent focus:text-accent-foreground'

const STATUS_DOT_CLASSES: Record<CanvasNodeStatus, string> = {
  ready: 'bg-faint',
  running: 'bg-primary animate-pulse',
  needs_input: 'bg-warning',
  done: 'bg-success',
  failed: 'bg-destructive',
}

export function CanvasTreePane({
  projects,
  activeProjectId,
  threads,
  selectedThreadId,
  lineage,
  recaps,
  generatingRecapIds,
  parties,
  teams,
  defaultAgentId,
  bots,
  threadBots,
  busy,
  resolveAgentForThread,
  onCreateBot,
  onSelectProject,
  onSelectConversation,
  onStartBotChat,
  onRequestHandoffFromNode,
  onForkFromNode,
  onRefreshNodeRecap,
  onCloseThread,
}: {
  /** Names chats without a bot; cloud projects always get a root. */
  projects: readonly CanvasProjectSummary[]
  activeProjectId: string | null
  threads: readonly AgentThread[]
  selectedThreadId: string | null
  lineage: Readonly<Record<string, CanvasLineageRecord>>
  recaps?: Readonly<Record<string, ThreadRecapRecord>>
  generatingRecapIds?: ReadonlySet<string>
  parties: readonly TeamParty[]
  teams: readonly Team[]
  /** Harness shown for a thread the canvas cannot attribute. */
  defaultAgentId: DesktopLocalAgentId
  /** Each bot is a canvas root; a tree sits under its root chat's bot. */
  bots: readonly BotRecord[]
  threadBots: Readonly<Record<string, string>>
  busy: boolean
  resolveAgentForThread: (thread: AgentThread) => DesktopLocalAgentId
  onCreateBot: () => void
  onSelectProject: (projectId: string) => Promise<void> | void
  onSelectConversation: (input: {
    projectId: string
    threadId: string
  }) => Promise<void> | void
  onStartBotChat: (botId: string) => Promise<void>
  onRequestHandoffFromNode: (node: CanvasPositionedNode) => void
  onForkFromNode: (node: CanvasPositionedNode) => Promise<void> | void
  onRefreshNodeRecap?: (threadId: string) => Promise<void> | void
  onCloseThread: (threadId: string) => Promise<void> | void
}) {
  const [scope, setScope] = useState<CanvasScopeMode>('all')
  const [filterQuery, setFilterQuery] = useState('')
  const viewportRef = useRef<HTMLDivElement | null>(null)
  // A ref, not state: the size is only read by event handlers (fit, focus,
  // zoom), so a resize must not re-render the whole canvas every frame.
  const viewportSizeRef = useRef({ width: 340, height: 520 })
  const [transform, setTransform] = useState({ x: 18, y: 18, scale: 0.85 })
  const [panning, setPanning] = useState(false)
  const panStartRef = useRef<{
    pointerId: number
    startX: number
    startY: number
    originX: number
    originY: number
  } | null>(null)

  const rawTreeNodes = useMemo(
    () =>
      buildCanvasTree({
        bots,
        threadBots,
        projects,
        threads,
        lineage,
        recaps,
        generatingThreadIds: generatingRecapIds,
        parties,
        teams,
        defaultAgentId,
        resolveAgentForThread,
      }),
    [
      bots,
      threadBots,
      generatingRecapIds,
      lineage,
      projects,
      recaps,
      resolveAgentForThread,
      teams,
      defaultAgentId,
      threads,
      parties,
    ]
  )

  // The current group: the selected chat's, else the active cloud project's.
  const activeGroupId = useMemo(() => {
    const selected = selectedThreadId
      ? rawTreeNodes.find((n) => n.threadId === selectedThreadId)
      : undefined
    if (selected) return selected.groupId
    const projectGroupId = activeProjectId ? `project:${activeProjectId}` : null
    return projectGroupId && rawTreeNodes.some((n) => n.groupId === projectGroupId)
      ? projectGroupId
      : null
  }, [activeProjectId, rawTreeNodes, selectedThreadId])

  const filteredTreeNodes = useMemo(() => {
    let scoped =
      scope === 'active' && activeGroupId
        ? rawTreeNodes.filter((n) => n.groupId === activeGroupId)
        : rawTreeNodes

    const q = filterQuery.trim().toLowerCase()
    if (!q) return scoped

    const byId = new Map(scoped.map((n) => [n.id, n]))
    const keepIds = new Set<string>()
    for (const node of scoped) {
      if (
        node.title.toLowerCase().includes(q) ||
        node.subtitle.toLowerCase().includes(q) ||
        node.groupTitle.toLowerCase().includes(q)
      ) {
        let cursor: typeof node | undefined = node
        while (cursor) {
          keepIds.add(cursor.id)
          cursor = cursor.parentNodeId
            ? byId.get(cursor.parentNodeId)
            : undefined
        }
      }
    }
    scoped = scoped.filter((n) => keepIds.has(n.id))
    return scoped
  }, [activeGroupId, filterQuery, rawTreeNodes, scope])

  const layout = useMemo(
    () => computeCanvasForestLayout(filteredTreeNodes),
    [filteredTreeNodes]
  )

  const selectedNodeId = selectedThreadId
    ? threadNodeId(selectedThreadId)
    : activeGroupId
      ? groupNodeId(activeGroupId)
      : null

  const activeAncestorEdgeIds = useMemo(() => {
    const set = new Set<string>()
    if (!selectedNodeId) return set
    const byId = new Map(layout.nodes.map((n) => [n.id, n]))
    let cursor = byId.get(selectedNodeId)
    while (cursor?.parentNodeId) {
      set.add(`${cursor.parentNodeId}->${cursor.id}`)
      cursor = byId.get(cursor.parentNodeId)
    }
    return set
  }, [layout.nodes, selectedNodeId])

  useEffect(() => {
    const el = viewportRef.current
    if (!el) return
    const updateSize = () => {
      const rect = el.getBoundingClientRect()
      if (rect.width > 0 && rect.height > 0) {
        viewportSizeRef.current = { width: rect.width, height: rect.height }
      }
    }
    updateSize()
    // resize-perf: writes a ref only; no React state update per resize frame.
    const observer = new ResizeObserver(updateSize)
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  const fitView = useCallback(() => {
    const { width: vw, height: vh } = viewportSizeRef.current
    if (vw <= 0 || vh <= 0 || layout.nodes.length === 0) return
    const pad = 28
    const scaleX = (vw - pad * 2) / layout.bounds.width
    const scaleY = (vh - pad * 2) / layout.bounds.height
    const nextScale = Math.max(0.38, Math.min(0.95, Math.min(scaleX, scaleY)))
    const contentW = layout.bounds.width * nextScale
    const contentH = layout.bounds.height * nextScale
    const nextX = Math.max(
      12,
      (vw - contentW) / 2 - layout.bounds.minX * nextScale
    )
    const nextY = Math.max(
      14,
      Math.min(36, (vh - contentH) / 2) - layout.bounds.minY * nextScale
    )
    setTransform({ x: nextX, y: nextY, scale: nextScale })
  }, [layout.bounds, layout.nodes.length])

  const focusSelectedNode = useCallback(() => {
    if (!selectedNodeId) {
      fitView()
      return
    }
    const found = layout.nodes.find((n) => n.id === selectedNodeId)
    if (!found) {
      fitView()
      return
    }
    const targetScale = Math.max(0.76, Math.min(1, transform.scale))
    const cx = found.x + found.width / 2
    const cy = found.y + found.height / 2
    setTransform({
      scale: targetScale,
      x: viewportSizeRef.current.width / 2 - cx * targetScale,
      y: viewportSizeRef.current.height / 2 - cy * targetScale,
    })
  }, [fitView, layout.nodes, selectedNodeId, transform.scale])

  useEffect(() => {
    if (viewportSizeRef.current.width > 100 && layout.nodes.length > 0) {
      fitView()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scope, activeGroupId])

  const handleWheel = useCallback((event: ReactWheelEvent<HTMLDivElement>) => {
    const rect = viewportRef.current?.getBoundingClientRect()
    if (!rect) return
    if (event.ctrlKey || event.metaKey) {
      event.preventDefault()
      const cursorX = event.clientX - rect.left
      const cursorY = event.clientY - rect.top
      const zoomFactor = Math.exp(-event.deltaY * 0.0025)
      setTransform((prev) => {
        const nextScale = Math.max(0.3, Math.min(1.65, prev.scale * zoomFactor))
        const ratio = nextScale / prev.scale
        return {
          scale: nextScale,
          x: cursorX - (cursorX - prev.x) * ratio,
          y: cursorY - (cursorY - prev.y) * ratio,
        }
      })
      return
    }
    setTransform((prev) => ({
      ...prev,
      x: prev.x - event.deltaX,
      y: prev.y - event.deltaY,
    }))
  }, [])

  const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return
    const target = event.target as HTMLElement | null
    // Portal content (card menus) bubbles React events here without being in the
    // viewport's DOM; capturing the pointer would swallow its click.
    if (!target || !event.currentTarget.contains(target)) return
    if (target.closest('[data-canvas-interactive="true"]')) {
      return
    }
    event.currentTarget.setPointerCapture(event.pointerId)
    setPanning(true)
    panStartRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      originX: transform.x,
      originY: transform.y,
    }
  }

  const handlePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const session = panStartRef.current
    if (!session || session.pointerId !== event.pointerId) return
    const dx = event.clientX - session.startX
    const dy = event.clientY - session.startY
    setTransform((prev) => ({
      ...prev,
      x: session.originX + dx,
      y: session.originY + dy,
    }))
  }

  const handlePointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (panStartRef.current?.pointerId === event.pointerId) {
      panStartRef.current = null
      setPanning(false)
    }
  }

  const adjustZoom = (delta: number) => {
    setTransform((prev) => {
      const nextScale = Math.max(0.3, Math.min(1.65, prev.scale + delta))
      const cx = viewportSizeRef.current.width / 2
      const cy = viewportSizeRef.current.height / 2
      const ratio = nextScale / prev.scale
      return {
        scale: nextScale,
        x: cx - (cx - prev.x) * ratio,
        y: cy - (cy - prev.y) * ratio,
      }
    })
  }

  const totalRunning = rawTreeNodes.filter(
    (n) => n.nodeKind !== 'group_root' && n.status === 'running'
  ).length
  const botCount = rawTreeNodes.filter((n) => n.nodeKind === 'group_root' && n.botId !== null).length

  return (
    <div
      className="flex h-full min-h-0 flex-1 flex-col overflow-hidden bg-sidebar"
      data-testid="conversation-canvas-pane"
      data-tour="canvas"
    >
      {/* Canvas Multi-Project Control Header */}
      <div className="shrink-0 space-y-2 border-b border-border px-2.5 py-2">
        <div className="flex items-center justify-between gap-1.5">
          <div
            role="tablist"
            aria-label="Canvas project scope"
            className="grid h-6 grid-cols-2 gap-0.5 rounded-md bg-muted p-0.5 text-[11px]"
          >
            <button
              type="button"
              role="tab"
              aria-selected={scope === 'all'}
              onClick={() => {
                setScope('all')
                requestAnimationFrame(() => fitView())
              }}
              className={cn(
                'cursor-pointer rounded-xs px-2 font-medium transition-colors',
                scope === 'all'
                  ? 'bg-card text-foreground shadow-2xs'
                  : 'text-muted-foreground hover:text-foreground'
              )}
            >
              All ({botCount})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={scope === 'active'}
              onClick={() => {
                setScope('active')
                requestAnimationFrame(() => fitView())
              }}
              className={cn(
                'cursor-pointer rounded-xs px-2 font-medium transition-colors',
                scope === 'active'
                  ? 'bg-card text-foreground shadow-2xs'
                  : 'text-muted-foreground hover:text-foreground'
              )}
            >
              Current
            </button>
          </div>

          <div className="flex items-center gap-1">
            {totalRunning > 0 ? (
              <span className="rounded-full border border-coral-border bg-coral-soft px-2 py-0.5 text-[10px] font-medium text-coral-strong tabular-nums">
                {totalRunning} running
              </span>
            ) : null}

            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  data-testid="canvas-new-bot-button"
                  aria-label="New bot"
                  onClick={onCreateBot}
                >
                  <Plus className="size-3.5" />
                </Button>
              </TooltipTrigger>
              <TooltipContent side="bottom" sideOffset={4}>
                New bot
              </TooltipContent>
            </Tooltip>
          </div>
        </div>

        <div className="flex h-7 items-center gap-1.5 rounded-md border border-border bg-field px-2 focus-within:border-ring">
          <ListFilter className="size-3.5 shrink-0 text-muted-foreground" />
          <input
            type="text"
            value={filterQuery}
            onChange={(e) => setFilterQuery(e.target.value)}
            placeholder="Filter bots or recaps…"
            aria-label="Filter canvas nodes"
            spellCheck={false}
            className="min-w-0 flex-1 bg-transparent text-xs text-foreground outline-none placeholder:text-muted-foreground"
          />
          {filterQuery ? (
            <button
              type="button"
              aria-label="Clear canvas filter"
              onClick={() => setFilterQuery('')}
              className="cursor-pointer rounded-xs p-0.5 text-muted-foreground hover:text-foreground"
            >
              <X className="size-3" />
            </button>
          ) : null}
        </div>
      </div>

      {/* Interactive 2D Tree Graph Surface */}
      <div
        ref={viewportRef}
        onWheel={handleWheel}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        style={{
          backgroundImage:
            'radial-gradient(color-mix(in srgb, var(--line) 85%, transparent) 1px, transparent 1px)',
          backgroundSize: `${Math.max(12, 20 * transform.scale)}px ${Math.max(12, 20 * transform.scale)}px`,
          backgroundPosition: `${transform.x}px ${transform.y}px`,
        }}
        className={cn(
          'relative min-h-0 flex-1 overflow-hidden bg-background/70 select-none',
          panning ? 'cursor-grabbing' : 'cursor-grab'
        )}
      >
        <div
          style={{
            transform: `translate3d(${transform.x}px, ${transform.y}px, 0) scale(${transform.scale})`,
            transformOrigin: '0 0',
            width: `${layout.bounds.maxX}px`,
            height: `${layout.bounds.maxY}px`,
          }}
          className="relative"
        >
          {/* SVG Lineage Edges */}
          <svg
            width={layout.bounds.maxX}
            height={layout.bounds.maxY}
            className="pointer-events-none absolute inset-0 overflow-visible"
            aria-hidden="true"
          >
            {layout.edges.map((edge) => {
              const midY = (edge.sourceY + edge.targetY) / 2
              const d = `M ${edge.sourceX} ${edge.sourceY} C ${edge.sourceX} ${midY}, ${edge.targetX} ${midY}, ${edge.targetX} ${edge.targetY}`
              const isHighlighted = activeAncestorEdgeIds.has(edge.id)
              const stroke = isHighlighted
                ? 'var(--coral)'
                : edge.edgeKind === 'handoff_child'
                  ? 'var(--coral-border)'
                  : 'var(--line-strong)'
              return (
                <g key={edge.id}>
                  <path
                    d={d}
                    fill="none"
                    stroke={stroke}
                    strokeWidth={isHighlighted ? 2.2 : 1.6}
                    strokeDasharray={
                      edge.edgeKind === 'fork_child' ? '5 3' : undefined
                    }
                  />
                  <circle
                    cx={edge.targetX}
                    cy={edge.targetY}
                    r={2.8}
                    fill={stroke}
                  />
                </g>
              )
            })}
          </svg>

          {/* Positioned Project Root & Spacious Recap Conversation Nodes */}
          {layout.nodes.map((node) =>
            node.nodeKind === 'group_root' ? (
              <GroupRootCard
                key={node.id}
                node={node}
                isActive={node.groupId === activeGroupId}
                bot={bots.find((b) => b.botId === node.botId)}
                busy={busy}
                onSelectProject={(projectId) => void onSelectProject(projectId)}
                onNewChat={(botId) =>
                  void onStartBotChat(botId).catch(
                    (error: unknown) => console.error('[bots] failed to start a chat', error)
                  )
                }
              />
            ) : (
              <ConversationNodeCard
                key={node.id}
                node={node}
                selected={node.threadId === selectedThreadId}
                busy={busy}
                onSelect={() => {
                  if (node.threadId && node.projectId) {
                    void onSelectConversation({
                      projectId: node.projectId,
                      threadId: node.threadId,
                    })
                  }
                }}
                onHandoff={() => onRequestHandoffFromNode(node)}
                onFork={() => void onForkFromNode(node)}
                onRefreshRecap={
                  onRefreshNodeRecap && node.threadId && node.turnCount > 0
                    ? () => void onRefreshNodeRecap(node.threadId!)
                    : undefined
                }
                onClose={() => {
                  if (node.threadId) void onCloseThread(node.threadId)
                }}
              />
            )
          )}
        </div>

        {/* Bottom row: zoom controls and legend share one line so they cannot overlap */}
        <div className="@container pointer-events-none absolute inset-x-2.5 bottom-2.5 z-10 flex items-end justify-between gap-2">
          {/* Floating Viewport Zoom & Fit Controls */}
          <div
            data-canvas-interactive="true"
            className="pointer-events-auto flex shrink-0 items-center gap-0.5 rounded-lg border border-border bg-card/95 p-0.5 shadow-md backdrop-blur-xs"
          >
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label="Zoom out"
              title="Zoom out"
              onClick={() => adjustZoom(-0.14)}
            >
              <Minus className="size-3" />
            </Button>
            <span className="min-w-9 text-center font-mono text-[10px] text-muted-foreground tabular-nums">
              {Math.round(transform.scale * 100)}%
            </span>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label="Zoom in"
              title="Zoom in"
              onClick={() => adjustZoom(0.14)}
            >
              <Plus className="size-3" />
            </Button>
            <span className="mx-0.5 h-3.5 w-px bg-border" />
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label="Fit canvas to view"
              title="Fit all trees"
              onClick={fitView}
            >
              <Maximize2 className="size-3" />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label="Center active node"
              title="Center active node"
              onClick={focusSelectedNode}
            >
              <Crosshair className="size-3" />
            </Button>
          </div>

          {/* Compact Legend Pill */}
          <div className="hidden min-w-0 flex-col items-start gap-0.5 overflow-hidden whitespace-nowrap rounded-lg border border-border bg-card/95 px-2 py-1 text-[10px] leading-3.5 text-muted-foreground shadow-md backdrop-blur-xs @min-[17rem]:flex">
            <span className="inline-flex items-center gap-1">
              <ArrowRightLeft className="size-2.5 text-primary" />
              Handoff = Child
            </span>
            <span className="inline-flex items-center gap-1">
              <GitFork className="size-2.5 text-muted-foreground" />
              Fork = Sibling
            </span>
          </div>
        </div>
      </div>
    </div>
  )
}

/** A bot's root (its chats start here), or a cloud project's. */
function GroupRootCard({
  node,
  isActive,
  bot,
  busy,
  onSelectProject,
  onNewChat,
}: {
  node: CanvasPositionedNode
  isActive: boolean
  bot: BotRecord | undefined
  busy: boolean
  onSelectProject: (projectId: string) => void
  onNewChat: (botId: string) => void
}) {
  const projectId = node.projectId
  const select = () => {
    if (projectId) onSelectProject(projectId)
  }
  return (
    <div
      data-canvas-interactive="true"
      data-testid="canvas-group-node"
      data-group-id={node.groupId}
      role="treeitem"
      aria-selected={isActive}
      tabIndex={0}
      onClick={select}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          select()
        }
      }}
      style={{
        left: `${node.x}px`,
        top: `${node.y}px`,
        width: `${node.width}px`,
        height: `${node.height}px`,
      }}
      className={cn(
        'absolute flex flex-col justify-between rounded-xl border bg-card px-3 py-2 text-left shadow-sm transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring',
        projectId && 'cursor-pointer',
        isActive
          ? 'border-primary/70 ring-1 ring-coral-border'
          : 'border-border hover:border-line-strong'
      )}
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          {bot ? (
            <BotAvatar bot={bot} size={14} />
          ) : (
            <Folder className="size-3.5 shrink-0 text-success" />
          )}
          <strong className="truncate text-[12.5px] font-semibold text-foreground">
            {node.title}
          </strong>
          <span className="shrink-0 font-mono text-[10px] text-faint tabular-nums">
            · {node.threadCount ?? 0}
          </span>
        </div>

        <div
          className="flex shrink-0 items-center gap-1"
          onClick={(e) => e.stopPropagation()}
        >
          <DropdownMenuPrimitive.Root>
            <DropdownMenuPrimitive.Trigger asChild>
              <button
                type="button"
                aria-label={`More actions for ${node.title}`}
                className="inline-flex size-5 cursor-pointer items-center justify-center rounded-md border border-border-subtle bg-inset text-muted-foreground transition-colors hover:border-border hover:text-foreground"
              >
                <Ellipsis className="size-3" />
              </button>
            </DropdownMenuPrimitive.Trigger>
            <DropdownMenuPrimitive.Portal>
              <DropdownMenuPrimitive.Content
                align="end"
                sideOffset={6}
                className="z-50 min-w-48 rounded-lg border bg-popover p-1 text-xs text-popover-foreground shadow-xl"
              >
                <DropdownMenuPrimitive.Item
                  onSelect={() => {
                    void (async () => {
                      const target = bot
                        ? (await window.noopDesktop.bots.ensureProject(bot.botId)).projectId
                        : projectId
                      if (target) await window.noopDesktop.workspace.revealInFinder({ projectId: target })
                    })().catch((error: unknown) => console.error('[canvas] failed to reveal the folder', error))
                  }}
                  className={CANVAS_MENU_ITEM_CLASS}
                >
                  <ExternalLink className="size-3.5 text-muted-foreground" />
                  <span>Reveal in Finder</span>
                </DropdownMenuPrimitive.Item>
              </DropdownMenuPrimitive.Content>
            </DropdownMenuPrimitive.Portal>
          </DropdownMenuPrimitive.Root>
        </div>
      </div>

      <div className="flex items-center justify-between gap-2">
        {bot ? (
          <button
            type="button"
            data-testid="canvas-group-new-chat"
            disabled={busy}
            onClick={(e) => {
              e.stopPropagation()
              onNewChat(bot.botId)
            }}
            className="inline-flex h-5 min-w-0 cursor-pointer items-center gap-0.5 rounded-md border border-border bg-inset px-1.5 text-[10.5px] font-medium text-foreground transition-colors hover:border-coral-border hover:bg-coral-soft hover:text-coral-strong disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Plus className="size-2.5 shrink-0" />
            <span className="truncate">New {bot.name} chat</span>
          </button>
        ) : (
          <span
            className="min-w-0 flex-1 truncate font-mono text-[10px] text-muted-foreground"
            title={node.subtitle}
          >
            {node.subtitle}
          </span>
        )}
        {isActive ? (
          <span className="shrink-0 rounded-full border border-coral-border bg-coral-soft px-1.5 py-0 text-[9.5px] font-medium text-coral-strong">
            Active
          </span>
        ) : null}
      </div>
    </div>
  )
}

/**
 * High-Density Conversation Recap Card (`276px × 148px`):
 * - Slim 20px single-line header with Agent icon, concise title, micro-lineage glyph, and status dot.
 * - Floating top-right action bar (`Refresh recap`, `Close`, `Fork sibling`, `+ Handoff child`) on hover/focus/selection,
 *   eliminating the bulky bottom toolbar so the middle Recap area gets **6 full lines** of readable text!
 */
function ConversationNodeCard({
  node,
  selected,
  busy,
  onSelect,
  onHandoff,
  onFork,
  onRefreshRecap,
  onClose,
}: {
  node: CanvasPositionedNode
  selected: boolean
  busy: boolean
  onSelect: () => void
  onHandoff: () => void
  onFork: () => void
  onRefreshRecap?: () => void
  onClose: () => void
}) {
  const isEmptyThread = node.turnCount === 0

  return (
    <div
      data-canvas-interactive="true"
      data-testid="canvas-work-node"
      data-node-id={node.id}
      data-thread-id={node.threadId ?? undefined}
      data-node-kind={node.nodeKind}
      data-recap-source={node.recapSource ?? undefined}
      role="treeitem"
      aria-selected={selected}
      tabIndex={0}
      onClick={onSelect}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          onSelect()
        }
      }}
      style={{
        left: `${node.x}px`,
        top: `${node.y}px`,
        width: `${node.width}px`,
        height: `${node.height}px`,
      }}
      className={cn(
        'group/node absolute flex cursor-pointer flex-col rounded-xl border bg-card px-3 py-2.5 text-left shadow-sm transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring',
        selected
          ? 'border-primary ring-2 ring-coral-border'
          : 'border-border hover:border-line-strong'
      )}
    >
      {/* Compact 20px Single-Line Header */}
      <div className="flex h-5 shrink-0 items-center justify-between gap-1.5">
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          {node.agentId ? (
            <LocalAgentIcon agentId={node.agentId} size={13} />
          ) : null}
          {node.nodeKind === 'handoff' ? (
            <span
              data-testid="canvas-work-node-origin-badge"
              title="Handoff child conversation"
              className="inline-flex shrink-0 items-center text-coral-strong"
            >
              <ArrowRightLeft className="size-3" />
            </span>
          ) : node.nodeKind === 'fork' ? (
            <span
              data-testid="canvas-work-node-origin-badge"
              title="Forked sibling conversation"
              className="inline-flex shrink-0 items-center text-muted-foreground"
            >
              <GitFork className="size-3" />
            </span>
          ) : null}
          <span
            className="min-w-0 flex-1 truncate text-[12px] font-semibold text-foreground"
            title={node.title}
          >
            {node.title}
          </span>
        </div>

        {/* Passive Status Dot & Turn Count (replaced cleanly by Action Cluster on hover) */}
        <div className="flex shrink-0 items-center gap-1 group-hover/node:hidden group-focus-within/node:hidden">
          {node.recapGenerating ? (
            <Sparkles
              aria-label="Generating recap"
              className="size-3 animate-pulse text-primary"
            />
          ) : null}
          {node.turnCount > 0 ? (
            <span className="font-mono text-[9.5px] text-faint tabular-nums">
              {node.turnCount}t
            </span>
          ) : null}
          <span
            title={STATUS_LABELS[node.status]}
            aria-label={STATUS_LABELS[node.status]}
            className={cn(
              'size-2 shrink-0 rounded-full',
              STATUS_DOT_CLASSES[node.status]
            )}
          />
        </div>

        {/* Hover / Focus Compact Action Cluster — Zero vertical height stolen from Recap body! */}
        <div
          className="hidden shrink-0 items-center gap-0.5 rounded-md border border-border-subtle bg-inset/95 px-0.5 py-0.5 shadow-2xs group-hover/node:flex group-focus-within/node:flex"
          onClick={(e) => e.stopPropagation()}
        >
          {onRefreshRecap ? (
            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  data-testid="canvas-refresh-recap-button"
                  aria-label="Refresh thread recap"
                  disabled={busy || node.recapGenerating}
                  onClick={onRefreshRecap}
                  className="inline-flex size-5 cursor-pointer items-center justify-center rounded text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-45"
                >
                  <RefreshCw
                    className={cn(
                      'size-2.5',
                      node.recapGenerating && 'animate-spin'
                    )}
                  />
                </button>
              </TooltipTrigger>
              <TooltipContent side="top" sideOffset={4}>
                Refresh recap
              </TooltipContent>
            </Tooltip>
          ) : null}

          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                data-testid="canvas-fork-node-button"
                aria-label={`Fork ${node.title} as sibling`}
                disabled={busy}
                onClick={onFork}
                className="inline-flex size-5 cursor-pointer items-center justify-center rounded text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50"
              >
                <GitFork className="size-3" />
              </button>
            </TooltipTrigger>
            <TooltipContent side="top" sideOffset={4}>
              Fork conversation (add sibling)
            </TooltipContent>
          </Tooltip>

          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                data-testid="canvas-handoff-node-button"
                aria-label={`Hand off from ${node.title} to child`}
                disabled={busy}
                onClick={onHandoff}
                className="inline-flex size-5 cursor-pointer items-center justify-center rounded text-foreground transition-colors hover:bg-coral-soft hover:text-coral-strong disabled:cursor-not-allowed disabled:opacity-50"
              >
                <Plus className="size-3" />
              </button>
            </TooltipTrigger>
            <TooltipContent side="top" sideOffset={4}>
              Hand off from latest (add child)
            </TooltipContent>
          </Tooltip>

          {node.status !== 'running' ? (
            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  aria-label={`Close ${node.title}`}
                  disabled={busy}
                  onClick={onClose}
                  className="inline-flex size-5 cursor-pointer items-center justify-center rounded text-muted-foreground transition-colors hover:bg-danger-soft hover:text-destructive"
                >
                  <X className="size-3" />
                </button>
              </TooltipTrigger>
              <TooltipContent side="top" sideOffset={4}>
                Close conversation
              </TooltipContent>
            </Tooltip>
          ) : null}
        </div>
      </div>

      {/* Expansive 6-Line Thread Recap Body (~106px uninterrupted text area!) */}
      <div className="mt-1.5 min-h-0 flex-1 overflow-hidden">
        <p
          data-testid="canvas-work-node-recap"
          title={isEmptyThread ? undefined : node.subtitle}
          className={cn(
            'line-clamp-6 text-[11.5px] leading-[16.8px] break-words',
            isEmptyThread
              ? 'text-faint italic'
              : 'text-ink-secondary'
          )}
        >
          {node.subtitle}
        </p>
      </div>
    </div>
  )
}
