import {
  Columns2,
  Globe,
  Maximize2,
  PanelRightClose,
  Workflow,
} from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { AgentThread } from '@noop-build/unified-chat-ui'
import { Button } from '@/components/ui/button'
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'
import type {
  CanvasPositionedNode,
  CanvasProjectSummary,
} from '../../../shared/canvas-tree-model'
import type {
  CanvasLineageRecord,
  DesktopLocalAgentId,
  ThreadRecapRecord,
} from '../../../shared/desktop-api'
import type { Team, TeamParty } from '../../../shared/desktop-api'
import type { BotRecord } from '../../../core/bots'
import { CanvasTreePane } from './CanvasTreePane'

export type RightSidebarTab = 'canvas' | 'browser'

export const RIGHT_SIDEBAR_TABS: readonly RightSidebarTab[] = [
  'canvas',
  'browser',
]

const RIGHT_SIDEBAR_MIN_WIDTH = 260
const RIGHT_SIDEBAR_DEFAULT_WIDTH = 340
const RIGHT_SIDEBAR_WIDE_CANVAS_WIDTH = 540
const RIGHT_SIDEBAR_WIDTH_KEY = 'noop.desktop.right-sidebar-width.v1'

export function loadStoredRightSidebarWidth(): number {
  try {
    const raw = Number(localStorage.getItem(RIGHT_SIDEBAR_WIDTH_KEY))
    if (Number.isFinite(raw) && raw >= RIGHT_SIDEBAR_MIN_WIDTH && raw <= 960) {
      return raw
    }
  } catch {
    // ignore storage errors
  }
  return RIGHT_SIDEBAR_DEFAULT_WIDTH
}

export function RightSidebar({
  tab,
  onTabChange,
  width,
  onWidthChange,
  onClose,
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
  utilityPanel,
  resizeHandle,
}: {
  tab: RightSidebarTab
  onTabChange: (tab: RightSidebarTab) => void
  width: number
  onWidthChange: (nextWidth: number) => void
  onClose: () => void
  projects: readonly CanvasProjectSummary[]
  activeProjectId: string | null
  threads: readonly AgentThread[]
  selectedThreadId: string | null
  lineage: Readonly<Record<string, CanvasLineageRecord>>
  recaps?: Readonly<Record<string, ThreadRecapRecord>>
  generatingRecapIds?: ReadonlySet<string>
  parties: readonly TeamParty[]
  teams: readonly Team[]
  defaultAgentId: DesktopLocalAgentId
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
  /** Body for the browser / orchestration tabs. */
  utilityPanel: React.ReactNode
  resizeHandle?: React.ReactNode
}) {
  const [resizing, setResizing] = useState(false)
  const dragSessionRef = useRef<{
    startX: number
    startWidth: number
  } | null>(null)

  const clampSidebarWidth = useCallback((candidate: number) => {
    const winW = typeof window !== 'undefined' ? window.innerWidth : 1280
    const maxW = Math.max(RIGHT_SIDEBAR_MIN_WIDTH, Math.min(920, winW - 580))
    return Math.max(RIGHT_SIDEBAR_MIN_WIDTH, Math.min(maxW, Math.round(candidate)))
  }, [])

  useEffect(() => {
    if (!resizing) return
    const onMove = (e: PointerEvent) => {
      const session = dragSessionRef.current
      if (!session) return
      const delta = session.startX - e.clientX
      const next = clampSidebarWidth(session.startWidth + delta)
      onWidthChange(next)
    }
    const onUp = () => {
      setResizing(false)
      dragSessionRef.current = null
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    return () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
    }
  }, [clampSidebarWidth, onWidthChange, resizing])

  const isWide = width >= 460
  const toggleWideWidth = () => {
    const target = isWide
      ? RIGHT_SIDEBAR_DEFAULT_WIDTH
      : RIGHT_SIDEBAR_WIDE_CANVAS_WIDTH
    onWidthChange(clampSidebarWidth(target))
  }

  const activeThreadsCount = threads.filter(
    (t) =>
      t.status.state !== 'closed' &&
      (t.status.state === 'active' ||
        t.turns?.data.some((turn) =>
          ['accepted', 'queued', 'inProgress'].includes(turn.status)
        ))
  ).length

  return (
    <aside
      className="relative col-start-3 flex min-h-0 min-w-0 flex-col border-l border-border bg-sidebar"
      data-testid="desktop-utility-pane"
    >
      {resizeHandle ?? (
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize right sidebar"
          onPointerDown={(e) => {
            e.preventDefault()
            dragSessionRef.current = { startX: e.clientX, startWidth: width }
            setResizing(true)
          }}
          className={cn(
            'absolute top-0 bottom-0 -left-1 z-20 w-2 cursor-col-resize transition-colors hover:bg-primary/40',
            resizing && 'bg-primary/60'
          )}
        />
      )}

      {/* 1:1 Orca RightSidebarTopActivityBar — Canvas & Browser */}
      <div className="app-drag flex h-11 min-h-11 shrink-0 items-center justify-between border-b border-border-subtle px-1.5">
        <div className="app-no-drag flex min-w-0 items-center overflow-x-auto">
          <ActivityTabButton
            active={tab === 'canvas'}
            label="Canvas"
            testId="right-sidebar-tab-canvas"
            icon={<Workflow className="size-4" />}
            badge={
              activeThreadsCount > 0 ? String(activeThreadsCount) : null
            }
            badgeTone="coral"
            onClick={() => onTabChange('canvas')}
          />
          <ActivityTabButton
            active={tab === 'browser'}
            label="Browser"
            iconOnly
            testId="right-sidebar-tab-browser"
            icon={<Globe className="size-4" />}
            onClick={() => onTabChange('browser')}
          />
        </div>

        <div className="app-no-drag flex items-center gap-0.5">
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label={
                  isWide ? 'Restore compact sidebar' : 'Expand sidebar width'
                }
                onClick={toggleWideWidth}
                className="text-muted-foreground hover:text-foreground"
              >
                {isWide ? (
                  <Columns2 className="size-3.5" />
                ) : (
                  <Maximize2 className="size-3.5" />
                )}
              </Button>
            </TooltipTrigger>
            <TooltipContent side="bottom" sideOffset={4}>
              {isWide ? 'Compact width' : 'Wide Canvas view'}
            </TooltipContent>
          </Tooltip>

          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label="Close right sidebar"
                onClick={onClose}
                className="text-muted-foreground hover:text-foreground"
              >
                <PanelRightClose className="size-4" />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="bottom" sideOffset={4}>
              Close sidebar
            </TooltipContent>
          </Tooltip>
        </div>
      </div>

      {/* Active Right Sidebar Panel */}
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        {tab === 'canvas' ? (
          <CanvasTreePane
            projects={projects}
            activeProjectId={activeProjectId}
            threads={threads}
            selectedThreadId={selectedThreadId}
            lineage={lineage}
            recaps={recaps}
            generatingRecapIds={generatingRecapIds}
            parties={parties}
            teams={teams}
            defaultAgentId={defaultAgentId}
            bots={bots}
            threadBots={threadBots}
            busy={busy}
            resolveAgentForThread={resolveAgentForThread}
            onCreateBot={onCreateBot}
            onSelectProject={onSelectProject}
            onSelectConversation={onSelectConversation}
            onStartBotChat={onStartBotChat}
            onRequestHandoffFromNode={onRequestHandoffFromNode}
            onForkFromNode={onForkFromNode}
            onRefreshNodeRecap={onRefreshNodeRecap}
            onCloseThread={onCloseThread}
          />
        ) : (
          utilityPanel
        )}
      </div>
    </aside>
  )
}

function ActivityTabButton({
  active,
  label,
  iconOnly = false,
  testId,
  icon,
  badge,
  badgeTone = 'neutral',
  onClick,
}: {
  active: boolean
  label: string
  iconOnly?: boolean
  testId: string
  icon: React.ReactNode
  badge?: string | null
  badgeTone?: 'neutral' | 'coral'
  onClick: () => void
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          data-testid={testId}
          aria-label={label}
          aria-current={active ? 'page' : undefined}
          onClick={onClick}
          className={cn(
            'relative flex h-11 shrink-0 cursor-pointer items-center gap-1.5 px-2.5 text-xs font-medium transition-colors outline-none focus-visible:ring-1 focus-visible:ring-ring',
            active
              ? 'text-foreground'
              : 'text-muted-foreground/75 hover:text-foreground'
          )}
        >
          {icon}
          {iconOnly && !active ? null : <span>{label}</span>}
          {badge ? (
            <span
              className={cn(
                'rounded-full px-1.5 py-0 font-mono text-[10px] tabular-nums',
                badgeTone === 'coral'
                  ? 'bg-coral-soft text-coral-strong'
                  : 'bg-muted text-muted-foreground'
              )}
            >
              {badge}
            </span>
          ) : null}
          {active ? (
            <span className="absolute right-2 bottom-0 left-2 h-[2px] rounded-t bg-foreground" />
          ) : null}
        </button>
      </TooltipTrigger>
      <TooltipContent side="bottom" sideOffset={4}>
        {label}
      </TooltipContent>
    </Tooltip>
  )
}
