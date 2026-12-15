import {
  ArrowRightLeft,
  BookOpen,
  Bot,
  CircleHelp,
  Clock3,
  Cloud,
  Compass,
  ExternalLink,
  Github,
  Kanban,
  Keyboard,
  Loader2,
  Plus,
  RefreshCw,
  RotateCw,
  School,
  Settings,
  Trash2,
  UserRound,
  Workflow,
  X,
} from 'lucide-react'
import { useMemo, useState, type ReactNode } from 'react'
import {
  BotSidebar as BotSidebarView,
  SidebarNavRow,
  ThreadAccentDot,
  isThreadActiveOrBlocked,
  threadState,
  threadTitle,
  type ChatAccentId,
} from '@noop-build/unified-chat-ui'
import { Avatar, AvatarFallback } from '@/components/ui/avatar'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'
import type { BotRecord, BotTemplate } from '../../core/bots'
import type {
  DesktopAuthStatus,
  DesktopClaudeAuthStatus,
  DesktopCloudProjectsStatus,
  DesktopCodexAuthStatus,
  DesktopLocalAgentStatus,
  DesktopUpdateStatus,
} from '../../shared/desktop-api'
import type { Team, TeamMessage, TeamParty } from '../../shared/desktop-api'
import { codexPlanTier, codexPlanTierLabel } from '../../shared/codex-profile-copy'
import {
  isDesktopLocalAgentId,
  type DesktopLocalAgentId,
} from '../../shared/local-agents'
import type { AgentThread } from '../hooks/useAgentWorkspace'
import { updateSidebar, useSidebarState } from '../hooks/useSidebarState'
import type { DesktopSection } from './ActivityRail'
import { createBot, loadBotAccountChoices, updateBot } from './bots/BotEditorDialog'
import type { RightSidebarTab } from './right-sidebar/RightSidebar'

export { isThreadActiveOrBlocked, threadState, threadTitle }

const NOOP_GITHUB_URL = 'https://github.com/noop-build/Noop'
const NOOP_DOCS_URL = 'https://github.com/noop-build/Noop#readme'
const EMPTY_THREADS: AgentThread[] = []

type CodexAccount = Pick<
  DesktopCodexAuthStatus['accounts'][number],
  'accountRef' | 'kind' | 'planType'
>
type ClaudeAccount = Pick<
  DesktopClaudeAuthStatus['accounts'][number],
  'accountRef' | 'kind' | 'planType'
>

function openExternalHttpsUrl(url: string) {
  window.open(url, '_blank', 'noopener,noreferrer')
}

const deleteBot = (botId: string) => window.noopDesktop.bots.delete(botId)

/**
 * The Desktop left sidebar: the package's bot sidebar with the sidebar layout
 * and bot calls going to main, plus the shell's navigation, Cloud Sandboxes,
 * help, account and canvas controls.
 */
export function BotSidebar({
  section,
  rightSidebarOpen,
  rightSidebarTab,
  recaps,
  groupAutoTitles,
  accentForThread,
  bots,
  threadBots,
  templates,
  availableAgents,
  threads,
  teams,
  parties,
  messages,
  selectedTeamId,
  activeProjectId,
  activeProjectKind,
  cloudStatus,
  selectedThreadId,
  creating,
  auth,
  loginEnabled,
  update,
  switchingProject,
  onSelectSection,
  onOpenCanvas,
  onToggleCanvas,
  onOpenSettings,
  onStartTour,
  onAccount,
  onSelectThread,
  onNewChat,
  onOpenBot,
  onForkThread,
  onArchiveThread,
  onSelectGroup,
  onDeleteThreads,
  onSelectCloudProject,
  onCreateCloudProject,
  onRemoveCloudProject,
  onAssignAgent,
  onRestartRuntime,
  onCheckForUpdates,
  resizeHandle,
}: {
  section: DesktopSection
  rightSidebarOpen: boolean
  rightSidebarTab: RightSidebarTab
  /** Generated recap titles, used when the harness has not named a thread. */
  recaps?: Readonly<Record<string, { title?: string | null }>>
  /** teamId → generated group title. */
  groupAutoTitles?: Readonly<Record<string, string>>
  accentForThread?: (threadId: string) => ChatAccentId
  bots: readonly BotRecord[]
  threadBots: Record<string, string>
  templates: readonly BotTemplate[]
  availableAgents: DesktopLocalAgentStatus[]
  /** Every thread the active client lists (local, or the active cloud project's). */
  threads: AgentThread[]
  teams: Team[]
  parties: TeamParty[]
  messages: TeamMessage[]
  /** The team whose group chat is open (section 'group'). */
  selectedTeamId: string | null
  activeProjectId: string | null
  activeProjectKind: 'local' | 'cloud'
  cloudStatus?: DesktopCloudProjectsStatus
  codexAccounts: CodexAccount[]
  claudeAccounts: ClaudeAccount[]
  driverId: DesktopLocalAgentId
  selectedThreadId: string | null
  creating: boolean
  auth: DesktopAuthStatus
  loginEnabled: boolean
  update?: DesktopUpdateStatus
  switchingProject: boolean
  onSelectSection: (section: DesktopSection) => void
  onOpenCanvas: () => void
  onToggleCanvas: () => void
  onOpenSettings: () => void
  /** Replays the product tour (Help menu). */
  onStartTour: () => void
  onAccount: () => void
  onSelectThread: (threadId: string, projectId: string) => void
  onNewChat: (botId: string) => Promise<void> | void
  onOpenBot: (botId: string, tab: 'profile' | 'memory') => void
  onForkThread: (threadId: string) => Promise<void> | void
  /** Asks first and interrupts when the chat is running; resolves false when cancelled. */
  onArchiveThread: (thread: AgentThread, members: TeamParty[]) => Promise<boolean>
  onSelectGroup: (teamId: string) => void
  /** Closes and forgets the chats; throws (keeping their sidebar state) when one fails to close. */
  onDeleteThreads: (threadIds: string[]) => Promise<void>
  onSelectCloudProject?: (projectId: string) => void
  onCreateCloudProject?: () => Promise<void> | void
  onRemoveCloudProject?: (projectId: string) => Promise<void> | void
  onAssignAgent?: () => void
  onRestartRuntime?: () => Promise<void> | void
  onCheckForUpdates?: () => Promise<void> | void
  resizeHandle?: ReactNode
}) {
  const sidebar = useSidebarState()
  const [shortcutsNoticeOpen, setShortcutsNoticeOpen] = useState(false)
  const [restartingRuntime, setRestartingRuntime] = useState(false)

  const isMac =
    typeof navigator !== 'undefined' &&
    /mac/i.test(navigator.platform || navigator.userAgent)
  const modSymbol = isMac ? '⌘' : 'Ctrl+'

  const localThreads = activeProjectKind === 'cloud' ? EMPTY_THREADS : threads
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
  const attentionOrActiveCount = useMemo(
    () =>
      localThreads.filter(
        (thread) =>
          thread.status.state !== 'closed' &&
          !sidebar.archivedThreadIds[thread.threadId] &&
          isThreadActiveOrBlocked(thread, workerByThread.get(thread.threadId))
      ).length,
    [localThreads, sidebar.archivedThreadIds, workerByThread]
  )

  const canvasActive = section === 'agent' && rightSidebarOpen && rightSidebarTab === 'canvas'
  const chatActive = section === 'agent'

  return (
    <BotSidebarView
      section={section}
      recaps={recaps}
      groupAutoTitles={groupAutoTitles}
      accentForThread={accentForThread}
      bots={bots}
      threadBots={threadBots}
      templates={templates}
      availableAgents={availableAgents}
      threads={localThreads}
      teams={teams}
      parties={parties}
      messages={messages}
      selectedTeamId={selectedTeamId}
      selectedThreadId={selectedThreadId}
      creating={creating}
      sidebarState={sidebar}
      onUpdateSidebar={updateSidebar}
      onSelectThread={onSelectThread}
      onNewChat={onNewChat}
      onOpenBot={onOpenBot}
      onForkThread={onForkThread}
      onArchiveThread={onArchiveThread}
      onSelectGroup={onSelectGroup}
      onDeleteThreads={onDeleteThreads}
      onDeleteBot={deleteBot}
      onCreateBot={createBot}
      onUpdateBot={updateBot}
      loadBotAccountChoices={loadBotAccountChoices}
      onOpenBots={() => onSelectSection('bots')}
      onShowArchived={() => onSelectSection('archived')}
      onRevealActive={() => onSelectSection('agent')}
      onOpenSettings={onOpenSettings}
      resizeHandle={resizeHandle}
      header={
        // Clears the floating macOS traffic lights (main.ts hiddenInset) and
        // lets the window be dragged from the top of the sidebar.
        isMac ? (
          <div className="app-drag h-6 shrink-0" aria-hidden="true" data-testid="sidebar-titlebar-drag" />
        ) : null
      }
      navigation={
        <>
          <SidebarNavRow icon={Bot} label="Agent Chat" tourId="nav-agent" active={chatActive && !canvasActive} onClick={() => onSelectSection('agent')} />
          <SidebarNavRow
            icon={Workflow}
            label="Canvas"
            tourId="nav-canvas"
            active={canvasActive}
            badge={attentionOrActiveCount > 0 ? String(attentionOrActiveCount) : null}
            badgeTone="coral"
            onClick={onOpenCanvas}
          />
          {activeProjectKind === 'local' && (
            <SidebarNavRow icon={Clock3} label="Schedules" active={section === 'schedules'} onClick={() => onSelectSection('schedules')} />
          )}
        </>
      }
      listFooter={(query) =>
        (loginEnabled || cloudStatus?.available) && onSelectCloudProject ? (
          <CloudProjectsBlock
            cloudStatus={cloudStatus}
            auth={auth}
            activeProjectId={activeProjectId}
            activeProjectKind={activeProjectKind}
            threads={threads}
            section={section}
            selectedThreadId={selectedThreadId}
            creating={creating}
            switchingProject={switchingProject}
            query={query}
            recaps={recaps}
            accentForThread={accentForThread}
            onAccount={onAccount}
            onSelectThread={onSelectThread}
            onSelectCloudProject={onSelectCloudProject}
            onCreateCloudProject={onCreateCloudProject}
            onRemoveCloudProject={onRemoveCloudProject}
          />
        ) : null
      }
      footerNotice={
        shortcutsNoticeOpen ? (
        <div className="mx-2 mb-1.5 rounded-lg border border-border bg-card p-2.5 text-[11px] text-muted-foreground shadow-sm">
          <div className="mb-1.5 flex items-center justify-between font-semibold text-foreground">
            <span>Keyboard Shortcuts</span>
            <button
              type="button"
              aria-label="Close shortcuts"
              onClick={() => setShortcutsNoticeOpen(false)}
              className="rounded p-0.5 text-muted-foreground hover:text-foreground"
            >
              <X className="size-3" />
            </button>
          </div>
          <div className="grid gap-1">
            <ShortcutLine label="Search bots & chats" keys={`${modSymbol}K`} />
            <ShortcutLine label="Settings" keys={`${modSymbol},`} />
            <ShortcutLine label="Steer or queue (opposite of Enter)" keys={`${modSymbol}Enter`} />
          </div>
        </div>
      ) : null
      }
      toolbarStart={
        <>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant={section === 'settings' ? 'secondary' : 'ghost'}
                size="icon-xs"
                aria-label="Settings"
                data-testid="sidebar-settings-button"
                data-tour="nav-settings"
                aria-current={section === 'settings' ? 'page' : undefined}
                onClick={onOpenSettings}
                className={cn('text-muted-foreground hover:text-foreground', section === 'settings' && 'cursor-default active:translate-y-0')}
              >
                <Settings className="size-3.5" />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="top" sideOffset={4}>Settings ({modSymbol},)</TooltipContent>
          </Tooltip>

          <DropdownMenu modal={false}>
            <Tooltip>
              <TooltipTrigger asChild>
                <DropdownMenuTrigger asChild>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    aria-label="Help"
                    data-testid="sidebar-help-button"
                    className="text-muted-foreground hover:text-foreground"
                  >
                    <CircleHelp className="size-3.5" />
                  </Button>
                </DropdownMenuTrigger>
              </TooltipTrigger>
              <TooltipContent side="top" sideOffset={4}>Help</TooltipContent>
            </Tooltip>
            <DropdownMenuContent side="top" align="start" sideOffset={8} className="w-52">
              <DropdownMenuItem onSelect={() => setShortcutsNoticeOpen((prev) => !prev)}>
                <Keyboard className="size-3.5" /> Keyboard Shortcuts
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={onOpenSettings}>
                <School className="size-3.5" /> Agent Setup & Appearance
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={onStartTour}>
                <Compass className="size-3.5" /> Product Tour
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={() => openExternalHttpsUrl(NOOP_DOCS_URL)}>
                <BookOpen className="size-3.5" /> Docs
                <ExternalLink className="ml-auto size-3 text-muted-foreground" />
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => openExternalHttpsUrl(NOOP_GITHUB_URL)}>
                <Github className="size-3.5" /> GitHub
                <ExternalLink className="ml-auto size-3 text-muted-foreground" />
              </DropdownMenuItem>
              {onCheckForUpdates ? (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    disabled={update?.phase === 'checking' || update?.phase === 'downloading'}
                    onSelect={() => void onCheckForUpdates()}
                  >
                    {update?.phase === 'checking' ? <Loader2 className="size-3.5 animate-spin" /> : <RefreshCw className="size-3.5" />}
                    Check for Updates
                  </DropdownMenuItem>
                </>
              ) : null}
              {onRestartRuntime ? (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    disabled={restartingRuntime}
                    onSelect={async () => {
                      setRestartingRuntime(true)
                      try {
                        await onRestartRuntime()
                      } finally {
                        setRestartingRuntime(false)
                      }
                    }}
                  >
                    <RotateCw className={cn('size-3.5', restartingRuntime && 'animate-spin')} />
                    Restart Agent Runtime
                  </DropdownMenuItem>
                </>
              ) : null}
            </DropdownMenuContent>
          </DropdownMenu>

          {loginEnabled ? (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant={section === 'account' ? 'secondary' : 'ghost'}
                  size="xs"
                  data-testid={auth.state === 'signedIn' ? 'nav-user-menu-trigger' : 'desktop-sidebar-sign-in'}
                  aria-current={section === 'account' ? 'page' : undefined}
                  onClick={onAccount}
                  className={cn(
                    'h-6 max-w-[116px] gap-1.5 px-1.5 text-[11px] font-medium text-muted-foreground hover:text-foreground',
                    section === 'account' && 'cursor-default active:translate-y-0'
                  )}
                >
                  {auth.state === 'signedIn' ? (
                    <>
                      <Avatar className="size-4">
                        <AvatarFallback className="text-[9px]">
                          {(auth.user?.name ?? auth.user?.email ?? 'N').slice(0, 1)}
                        </AvatarFallback>
                      </Avatar>
                      <span className="truncate">{auth.user?.name ?? auth.user?.email ?? 'Account'}</span>
                    </>
                  ) : (
                    <>
                      <UserRound className="size-3.5 shrink-0" />
                      <span className="truncate">Sign in</span>
                    </>
                  )}
                </Button>
              </TooltipTrigger>
              <TooltipContent side="top" sideOffset={4}>
                {auth.state === 'signedIn' ? (auth.user?.email ?? 'Noop account') : 'Sign in to Noop'}
              </TooltipContent>
            </Tooltip>
          ) : null}
        </>
      }
      toolbarEnd={
        <>
          {onAssignAgent && activeProjectKind !== 'cloud' ? (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  aria-label="Assign to agent"
                  data-testid="sidebar-assign-agent"
                  disabled={!selectedThreadId || creating}
                  onClick={onAssignAgent}
                  className="text-muted-foreground hover:text-foreground"
                >
                  <ArrowRightLeft className="size-3.5" />
                </Button>
              </TooltipTrigger>
              <TooltipContent side="top" sideOffset={4}>Assign / hand off to agent</TooltipContent>
            </Tooltip>
          ) : null}

          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant={canvasActive ? 'secondary' : 'ghost'}
                size="icon-xs"
                aria-label={canvasActive ? 'Close workspace Canvas' : 'Workspace Canvas'}
                aria-pressed={canvasActive}
                data-testid="sidebar-toggle-canvas"
                onClick={onToggleCanvas}
                className="text-muted-foreground hover:text-foreground"
              >
                <Kanban className="size-3.5" />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="top" sideOffset={4}>
              {canvasActive ? 'Close workspace Canvas' : 'Workspace Canvas'}
            </TooltipContent>
          </Tooltip>
        </>
      }
    />
  )
}

function ShortcutLine({ label, keys }: { label: string; keys: string }) {
  return (
    <div className="flex items-center justify-between">
      <span>{label}</span>
      <kbd className="rounded border bg-field px-1 text-[10px]">{keys}</kbd>
    </div>
  )
}

function CloudProjectsBlock({
  cloudStatus,
  auth,
  activeProjectId,
  activeProjectKind,
  threads,
  section,
  selectedThreadId,
  creating,
  switchingProject,
  query,
  recaps,
  accentForThread,
  onAccount,
  onSelectThread,
  onSelectCloudProject,
  onCreateCloudProject,
  onRemoveCloudProject,
}: {
  cloudStatus?: DesktopCloudProjectsStatus
  auth: DesktopAuthStatus
  activeProjectId: string | null
  activeProjectKind: 'local' | 'cloud'
  threads: AgentThread[]
  section: DesktopSection
  selectedThreadId: string | null
  creating: boolean
  switchingProject: boolean
  query: string
  recaps?: Readonly<Record<string, { title?: string | null }>>
  accentForThread?: (threadId: string) => ChatAccentId
  onAccount: () => void
  onSelectThread: (threadId: string, projectId: string) => void
  onSelectCloudProject: (projectId: string) => void
  onCreateCloudProject?: () => Promise<void> | void
  onRemoveCloudProject?: (projectId: string) => Promise<void> | void
}) {
  return (
    <div className="mt-2.5 border-t border-border-subtle/70 pt-2" data-testid="sidebar-cloud-projects-section">
      <div className="mb-1 flex h-6 items-center justify-between px-1.5">
        <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-muted-foreground/80">
          <Cloud className="size-3.5 text-muted-foreground" />
          <span>Cloud Sandboxes</span>
        </span>
        {onCreateCloudProject ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label="New Cloud Sandbox project"
                data-testid="desktop-new-cloud-project"
                disabled={switchingProject || cloudStatus?.loading}
                onClick={() => void onCreateCloudProject()}
                className="size-5 text-muted-foreground hover:text-foreground"
              >
                {cloudStatus?.loading ? <Loader2 className="size-3 animate-spin" /> : <Plus className="size-3.5" />}
              </Button>
            </TooltipTrigger>
            <TooltipContent side="right" sideOffset={6}>
              {auth.state === 'signedIn' ? 'New Cloud Sandbox project' : 'Sign in to create a Cloud Sandbox project'}
            </TooltipContent>
          </Tooltip>
        ) : null}
      </div>

      {auth.state !== 'signedIn' ? (
        <button
          type="button"
          data-testid="desktop-cloud-signin-cta"
          onClick={onAccount}
          className="flex w-full cursor-pointer items-center gap-2 rounded-md border border-dashed border-border/70 px-2.5 py-2 text-left text-[11.5px] text-muted-foreground transition-colors hover:bg-sidebar-accent/60 hover:text-foreground"
        >
          <Cloud className="size-3.5 shrink-0 text-muted-foreground/80" />
          <span className="min-w-0 flex-1 truncate">Sign in for optional Cloud Sandboxes</span>
        </button>
      ) : (cloudStatus?.projects.length ?? 0) === 0 ? (
        <button
          type="button"
          disabled={cloudStatus?.loading || switchingProject}
          onClick={() => void onCreateCloudProject?.()}
          className="flex w-full cursor-pointer items-center gap-2 rounded-md border border-dashed border-border/70 px-2.5 py-2 text-left text-[11.5px] text-muted-foreground transition-colors hover:bg-sidebar-accent/60 hover:text-foreground disabled:opacity-50"
        >
          <Plus className="size-3.5 shrink-0 text-muted-foreground/80" />
          <span className="min-w-0 flex-1 truncate">
            {cloudStatus?.loading ? 'Loading Cloud Sandboxes…' : 'Create Cloud Sandbox project'}
          </span>
        </button>
      ) : (
        <div className="flex flex-col gap-0.5">
          {cloudStatus!.projects
            .filter((cp) => !query || cp.displayName.toLowerCase().includes(query))
            .map((cp) => {
              const isActiveCloud = activeProjectKind === 'cloud' && cp.projectId === activeProjectId
              const cloudThreads = isActiveCloud
                ? threads.filter((t) => t.projectId === cp.projectId && t.status.state !== 'closed')
                : []
              return (
                <div key={cp.projectId} className="flex flex-col gap-0.5">
                  <div
                    data-project-row={cp.projectId}
                    data-project-kind="cloud"
                    data-active={isActiveCloud}
                    className={cn(
                      'group/cloud flex h-7 items-center gap-1 rounded-md px-1.5 transition-colors',
                      isActiveCloud
                        ? 'bg-primary/10 text-foreground'
                        : 'text-sidebar-foreground hover:bg-sidebar-accent/60 hover:text-sidebar-accent-foreground'
                    )}
                  >
                    <button
                      type="button"
                      onClick={() => onSelectCloudProject(cp.projectId)}
                      title={`Cloud Sandbox: ${cp.displayName} (${cp.sandboxState})`}
                      className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-left outline-none"
                    >
                      <Cloud className={cn('size-3.5 shrink-0', isActiveCloud ? 'text-primary' : 'text-muted-foreground')} aria-hidden="true" />
                      <span className={cn('min-w-0 flex-1 truncate text-[12.5px] leading-5', isActiveCloud ? 'font-semibold' : 'font-medium')}>
                        {cp.displayName}
                      </span>
                      <span
                        aria-label={`Sandbox ${cp.sandboxState}`}
                        title={`Sandbox ${cp.sandboxState}`}
                        className={cn(
                          'size-1.5 shrink-0 rounded-full',
                          cp.sandboxState === 'ready'
                            ? 'bg-success'
                            : cp.sandboxState === 'starting' || cp.sandboxState === 'pending'
                              ? 'animate-pulse bg-warning'
                              : cp.sandboxState === 'failed'
                                ? 'bg-destructive'
                                : 'bg-muted-foreground/40'
                        )}
                      />
                    </button>
                    <div className="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-hover/cloud:opacity-100 group-focus-within/cloud:opacity-100">
                      {onRemoveCloudProject ? (
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-xs"
                          aria-label={`Delete Cloud project ${cp.displayName}`}
                          onClick={(e) => {
                            e.stopPropagation()
                            void onRemoveCloudProject(cp.projectId)
                          }}
                          className="size-5 text-muted-foreground hover:text-destructive"
                        >
                          <Trash2 className="size-3" />
                        </Button>
                      ) : null}
                    </div>
                  </div>
                  {isActiveCloud ? (
                    <div className="ml-3 flex flex-col gap-0.5 border-l border-border-subtle/70 pl-1.5">
                      {cloudThreads.map((thread) => {
                          const active = section === 'agent' && thread.threadId === selectedThreadId
                          const state = threadState(thread)
                          return (
                            <button
                              type="button"
                              role="listitem"
                              key={thread.threadId}
                              data-thread-row={thread.threadId}
                              data-active={active}
                              onClick={() => onSelectThread(thread.threadId, cp.projectId)}
                              className={cn(
                                'flex w-full shrink-0 cursor-pointer flex-col gap-0.5 rounded-md border border-transparent px-2 py-1.5 text-left text-sidebar-foreground transition-colors outline-none hover:bg-sidebar-accent hover:text-sidebar-accent-foreground',
                                active && 'border-border/60 bg-foreground/[0.08] text-foreground shadow-2xs'
                              )}
                            >
                              <span className="flex min-w-0 items-center gap-2">
                                <span className="relative inline-flex shrink-0">
                                  <Cloud className="size-3.5 shrink-0 text-primary/80" />
                                  <ThreadAccentDot threadId={thread.threadId} accentForThread={accentForThread} />
                                </span>
                                <strong className={cn('min-w-0 flex-1 truncate text-[12.5px] leading-5 font-normal', active && 'font-medium')}>
                                  {threadTitle(thread, recaps)}
                                </strong>
                                <Badge variant="outline" className="h-4 rounded px-1 py-0 text-[9.5px] font-medium text-muted-foreground">
                                  Cloud
                                </Badge>
                              </span>
                              {state ? (
                                <small className="flex items-center gap-1.5 truncate pl-[22px] text-[10.5px] leading-tight text-muted-foreground">
                                  <span className="truncate">{state}</span>
                                </small>
                              ) : null}
                            </button>
                          )
                        })}
                    </div>
                  ) : null}
                </div>
              )
            })}
        </div>
      )}
    </div>
  )
}

export function threadHarness(
  thread: AgentThread,
  codexAccounts: CodexAccount[],
  claudeAccounts: ClaudeAccount[],
  driverId: DesktopLocalAgentId,
  workerAgentId?: DesktopLocalAgentId
): { agentId: DesktopLocalAgentId; plan: string | null } {
  if (workerAgentId) return { agentId: workerAgentId, plan: null }
  const ref = thread.accountRef
  if (ref?.startsWith('claude:')) {
    const rawId = ref.slice('claude:'.length)
    const claude = claudeAccounts.find((item) => item.accountRef === rawId)
    return { agentId: 'claude', plan: claude ? claudePlanWord(claude) : null }
  }
  if (ref === 'opencode:copilot' || ref === 'agent:opencode') {
    return { agentId: 'opencode', plan: 'Copilot' }
  }
  if (ref?.startsWith('copilot:')) return { agentId: 'copilot', plan: null }
  if (ref?.startsWith('agent:')) {
    const candidate = ref.slice('agent:'.length)
    if (isDesktopLocalAgentId(candidate)) {
      return { agentId: candidate, plan: null }
    }
  }
  const codex = codexAccounts.find((item) => item.accountRef === ref)
  if (codex) return { agentId: 'codex', plan: codexPlanWord(codex) }
  const claude = claudeAccounts.find((item) => item.accountRef === ref)
  if (claude) return { agentId: 'claude', plan: claudePlanWord(claude) }
  return { agentId: driverId, plan: null }
}

function codexPlanWord(account: CodexAccount) {
  if (account.kind === 'noop') return 'Noop'
  if (account.kind === 'byok') return 'API'
  if (codexPlanTier(account.planType) === 'unknown') return null
  return codexPlanTierLabel(account.planType).split(' ')[0] ?? null
}

function claudePlanWord(account: ClaudeAccount) {
  if (account.kind === 'apiKey') return 'API'
  const word = account.planType?.match(/[a-z]+/i)?.[0]
  return word ? word[0]!.toUpperCase() + word.slice(1).toLowerCase() : null
}
