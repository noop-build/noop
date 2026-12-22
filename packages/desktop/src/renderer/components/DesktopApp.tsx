import {
  Loader2,
  PanelRightOpen,
  RefreshCw,
  TriangleAlert,
  Users,
} from 'lucide-react'
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from 'react'
import {
  CLI_LISTED_MODEL_AGENT_IDS,
  catalogAgentModels,
  defaultChatAccentForThread,
  getHarnessModelChoices,
  mergeAgentModels,
  NoticeToaster,
  type ComposerFollowUpBehavior,
  type HarnessModelChoice,
  type TranscriptCommand,
} from '@noop-build/unified-chat-ui'
import { useAgentWorkspace } from '../hooks/useAgentWorkspace'
import { useHarnessModelCatalog } from '../hooks/useHarnessModelCatalog'
import type { AgentThread, AgentToolCall } from '../hooks/useAgentWorkspace'
import {
  buildThreadHandoffSummary,
  resolveForkParentThreadId,
} from '../../shared/canvas-tree-model'
import type {
  DesktopBrowserAutomationInput,
  DesktopHarnessOverrideId,
  DesktopLocalAgentId,
  DesktopLocalAgentStatus,
  DesktopWorkspaceStatus,
} from '../../shared/desktop-api'
import type { TeamParty } from '../../shared/desktop-api'
import { defaultLunaCodexModel } from '../../shared/codex-profile-copy'
import {
  DEFAULT_LEFT_SIDEBAR_WIDTH,
  DEFAULT_RIGHT_SIDEBAR_WIDTH,
  MAX_LEFT_SIDEBAR_WIDTH,
  MAX_RIGHT_SIDEBAR_WIDTH,
  MIN_LEFT_SIDEBAR_WIDTH,
  MIN_RIGHT_SIDEBAR_WIDTH,
  parseStoredSidebarWidth,
  resolveDynamicSidebarMaxWidth,
  desktopSidebarLayoutChanged,
  resolveDesktopSidebarLayout,
  type DesktopSidebarLayout,
  resolveMinCenterWidth,
} from '../../shared/sidebar-resize'
import { useCloudProjects } from '../hooks/useCloudProjects'
import { useDesktopPlatformState } from '../hooks/useDesktopPlatformState'
import { useDesktopWorkspace } from '../hooks/useDesktopWorkspace'
import { useOrchestrationState } from '../hooks/useOrchestrationState'
import { useTeamMemberRequests } from '../hooks/useTeamMemberRequests'
import { useThreadRecaps } from '../hooks/useThreadRecaps'
import { useViewportDerivedValue } from '../hooks/useViewportDerivedValue'
import { Button } from '@/components/ui/button'
import { TooltipProvider } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'
import { shouldReconnectOpenCodeWorkspace } from '../open-code-workspace-reconnect'
import type { DesktopSection } from './ActivityRail'
import { ConversationWorkspace } from './ConversationWorkspace'
import { ContinueOnAccountBanner } from './ContinueOnAccountBanner'
import { DesktopOnboarding } from './DesktopOnboarding'
import { ProductTour } from './ProductTour'
import { DesktopSettings } from './DesktopSettings'
import { SchedulesPage } from './SchedulesPage'
import { ArchivedChatsPage } from './ArchivedChatsPage'
import { BotSidebar, isThreadActiveOrBlocked, threadHarness, threadTitle } from './BotSidebar'
import {
  SidebarResizeHandle,
  useCssVarSidebarResize,
} from './SidebarResizeHandle'
import {
  HandoffDialog,
  type HandoffDialogTarget,
} from './right-sidebar/HandoffDialog'
import {
  ReviewChangesDialog,
  type ReviewChangesTarget,
} from './ReviewChangesDialog'
import {
  loadStoredRightSidebarWidth,
  RIGHT_SIDEBAR_TABS,
  RightSidebar,
  type RightSidebarTab,
} from './right-sidebar/RightSidebar'
import { UtilityPanel } from './UtilityPane'
import { GroupChatView } from './GroupChatView'
import { MemberRequestsStrip, PendingTeamMessages } from './TeamComposerNotices'
import { confirmDialog } from '@/lib/confirm-dialog'
// --- bots (W6) ---
import { BotsPage, type BotsView } from './bots/BotsPage'
import { BotChatChip, BotPickerRow, ThreadMemoryNotes } from './bots/ChatBotParts'
import { getSidebarState, updateSidebar, useSidebarState } from '../hooks/useSidebarState'
import { findBot, useBots } from '../hooks/useBots'
import { useMemoryEvents } from '../hooks/useMemoryEvents'
import { ipcErrorMessage, resolveThreadBotId } from '@noop-build/unified-chat-ui'
import { BotEditorDialog, type BotEditorTarget } from './bots/BotEditorDialog'
import { useMcpChangeNotices } from './mcp-servers/change-notices'
import { parseTeamMessages } from '@noop-build/unified-chat-ui'
import { teamGroupTitle, teamPartiesInOrder } from '@noop-build/unified-chat-ui'
import { renderTeamCommand } from './TeamCommandCard'
import { useVaultCards } from './VaultSaveCard'
import { openChatInProject } from '../../shared/open-chat'
// --- end bots ---

// Stable: the dialog resets its form whenever `target` changes identity.
const CREATE_BOT_TARGET: BotEditorTarget = { mode: 'create' }
const SELECTED_CODEX_MODEL_KEY = 'noop.desktop.codex-model.v1'
const SELECTED_MODELS_BY_AGENT_KEY = 'noop.desktop.models-by-agent.v1'
const LEFT_SIDEBAR_WIDTH_KEY = 'noop.desktop.left-sidebar-width.v1'
const RIGHT_SIDEBAR_TAB_KEY = 'noop.desktop.right-sidebar-tab.v1'
const RIGHT_SIDEBAR_WIDTH_KEY = 'noop.desktop.right-sidebar-width.v1'
const FOLLOW_UP_BEHAVIOR_KEY = 'noop.desktop.follow-up-behavior.v1'

function loadStoredFollowUpBehavior(): ComposerFollowUpBehavior {
  try {
    if (localStorage.getItem(FOLLOW_UP_BEHAVIOR_KEY) === 'steer') return 'steer'
  } catch {
    // ignore storage errors
  }
  return 'queue'
}

function loadStoredModelsByAgent(): Partial<Record<DesktopLocalAgentId, string>> {
  try {
    const raw = localStorage.getItem(SELECTED_MODELS_BY_AGENT_KEY)
    if (raw) {
      const parsed = JSON.parse(raw) as unknown
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Partial<Record<DesktopLocalAgentId, string>>
      }
    }
  } catch {
    // ignore corrupt storage
  }
  const legacyCodex = localStorage.getItem(SELECTED_CODEX_MODEL_KEY)
  return legacyCodex ? { codex: legacyCodex } : {}
}

function loadStoredRightSidebarTab(): RightSidebarTab {
  try {
    const raw = localStorage.getItem(RIGHT_SIDEBAR_TAB_KEY)
    const stored = RIGHT_SIDEBAR_TABS.find((candidate) => candidate === raw)
    if (stored) return stored
  } catch {
    // ignore storage errors
  }
  return 'canvas'
}

export function DesktopApp() {
  const project = useDesktopWorkspace()
  const cloud = useCloudProjects()
  const platform = useDesktopPlatformState()
  const isCloudMode = Boolean(cloud.status.activeCloudProjectId)
  const activeCloudProject = useMemo(
    () =>
      cloud.status.activeCloudProjectId
        ? (cloud.status.projects.find(
            (p) => p.projectId === cloud.status.activeCloudProjectId
          ) ?? null)
        : null,
    [cloud.status.activeCloudProjectId, cloud.status.projects]
  )
  const effectiveProjectId = isCloudMode
    ? cloud.status.activeCloudProjectId
    : (project.status?.projectId ?? null)
  const orchestration = useOrchestrationState(effectiveProjectId)

  const [modelsByAgent, setModelsByAgent] = useState<
    Partial<Record<string, string>>
  >(loadStoredModelsByAgent)

  const testModelCap = platform.capabilities.testModelCap ?? null
  // Cross-harness model catalog (null when main has no `models` bridge).
  const modelCatalog = useHarnessModelCatalog()
  // Model lists main reads from each agent's own CLI (opencode, grok, cursor,
  // pi...): catalog lists win per harness, the local-agent snapshot fills the rest.
  const agentModels = useMemo(() => {
    const lists: Partial<Record<string, readonly HarnessModelChoice[]>> = {}
    for (const agent of platform.localAgents.agents) {
      if (agent.models) lists[agent.id] = agent.models
    }
    return modelCatalog ? mergeAgentModels(lists, catalogAgentModels(modelCatalog)) : lists
  }, [modelCatalog, platform.localAgents.agents])
  // Chats opened under a project other than their own projectId (a legacy `cwd:` chat; see openChatInProject).
  const [placedThreadProjects, setPlacedThreadProjects] = useState<Readonly<Record<string, string>>>({})
  const workspace = useAgentWorkspace(
    effectiveProjectId,
    modelsByAgent,
    platform.codexAuth.accounts,
    platform.claudeAuth.accounts,
    agentModels,
    testModelCap,
    isCloudMode ? 'cloud' : 'local',
    placedThreadProjects,
    platform.unifier?.skills.items
  )
  const { codexModels, selectedCodexModel, claudeModels } = workspace
  const mcpChangeNotices = useMcpChangeNotices()
  const toastWarnings = useMemo(
    () => [...workspace.toastNotices, ...mcpChangeNotices],
    [workspace.toastNotices, mcpChangeNotices]
  )

  const effectiveWorkspaceStatus: DesktopWorkspaceStatus | null = useMemo(() => {
    if (!isCloudMode || !activeCloudProject) return project.status
    return {
      projectId: activeCloudProject.projectId,
      root: `cloud://${activeCloudProject.projectId}`,
      displayName: activeCloudProject.displayName,
      projects: project.status?.projects ?? [],
      files: cloud.status.files,
      truncated: cloud.status.filesTruncated,
      preview: cloud.status.preview,
    }
  }, [
    activeCloudProject,
    cloud.status.files,
    cloud.status.filesTruncated,
    cloud.status.preview,
    isCloudMode,
    project.status,
  ])

  const [section, setSection] = useState<DesktopSection>('agent')
  // The team whose group chat shows while section is 'group'; not persisted.
  const [selectedTeamId, setSelectedTeamId] = useState<string | null>(null)
  const openGroup = useCallback((teamId: string) => {
    setSelectedTeamId(teamId)
    setSection('group')
  }, [])
  // The product tour shows once after onboarding ('auto') and replays from Help ('open').
  const [tourMode, setTourMode] = useState<'auto' | 'open' | 'closed'>('auto')
  const tourOpen = tourMode === 'open' || (tourMode === 'auto' && !platform.appearance.tourCompleted)
  // --- bots (W6) ---
  const [botsView, setBotsView] = useState<BotsView>({ kind: 'list' })
  const botsState = useBots()
  const sidebarState = useSidebarState()
  const memoryEvents = useMemoryEvents()
  // --- end bots ---
  const [rightSidebarTab, setRightSidebarTab] = useState<RightSidebarTab>(
    loadStoredRightSidebarTab
  )
  const [rightSidebarOpen, setRightSidebarOpen] = useState(true)
  const layoutRef = useRef<HTMLDivElement | null>(null)
  const [leftSidebarWidth, setLeftSidebarWidth] = useState<number>(() =>
    parseStoredSidebarWidth(
      localStorage.getItem(LEFT_SIDEBAR_WIDTH_KEY),
      DEFAULT_LEFT_SIDEBAR_WIDTH,
      MIN_LEFT_SIDEBAR_WIDTH,
      MAX_LEFT_SIDEBAR_WIDTH
    )
  )
  const [rightSidebarWidth, setRightSidebarWidth] = useState<number>(() =>
    parseStoredSidebarWidth(
      localStorage.getItem(RIGHT_SIDEBAR_WIDTH_KEY),
      loadStoredRightSidebarWidth(),
      MIN_RIGHT_SIDEBAR_WIDTH,
      MAX_RIGHT_SIDEBAR_WIDTH
    )
  )
  const [handoffTarget, setHandoffTarget] =
    useState<HandoffDialogTarget | null>(null)
  const [reviewTarget, setReviewTarget] =
    useState<ReviewChangesTarget | null>(null)

  const [followUpBehavior, setFollowUpBehavior] =
    useState<ComposerFollowUpBehavior>(loadStoredFollowUpBehavior)
  const selectFollowUpBehavior = useCallback(
    (next: ComposerFollowUpBehavior) => {
      setFollowUpBehavior(next)
      try {
        localStorage.setItem(FOLLOW_UP_BEHAVIOR_KEY, next)
      } catch {
        // ignore storage errors
      }
    },
    []
  )

  const selectRightSidebarTab = useCallback((nextTab: RightSidebarTab) => {
    setRightSidebarTab(nextTab)
    try {
      localStorage.setItem(RIGHT_SIDEBAR_TAB_KEY, nextTab)
    } catch {
      // ignore storage errors
    }
  }, [])

  const commitLeftSidebarWidth = useCallback((nextWidth: number) => {
    setLeftSidebarWidth(nextWidth)
    try {
      localStorage.setItem(LEFT_SIDEBAR_WIDTH_KEY, String(nextWidth))
    } catch {
      // ignore storage errors
    }
  }, [])

  const updateRightSidebarWidth = useCallback((nextWidth: number) => {
    setRightSidebarWidth(nextWidth)
    try {
      localStorage.setItem(RIGHT_SIDEBAR_WIDTH_KEY, String(nextWidth))
    } catch {
      // ignore storage errors
    }
  }, [])

  const rightSidebarVisible = section === 'agent' && rightSidebarOpen
  // Window resizes never re-render the app shell per frame: clamped sidebar
  // widths are written straight to the grid's CSS variables, and React catches
  // up once the resize settles. See AGENTS.md "Resize performance".
  const applySidebarLayoutToCss = useCallback(
    (next: DesktopSidebarLayout) => {
      const layout = layoutRef.current
      if (!layout) return
      layout.style.setProperty('--left-sidebar-width', `${next.leftWidth}px`)
      layout.style.setProperty('--right-sidebar-width', `${next.rightWidth}px`)
    },
    []
  )
  const sidebarLayout = useViewportDerivedValue(
    (viewportWidth) =>
      resolveDesktopSidebarLayout({
        leftWidth: leftSidebarWidth,
        rightWidth: rightSidebarWidth,
        rightOpen: rightSidebarVisible,
        viewportWidth,
      }),
    desktopSidebarLayoutChanged,
    { applyDuringResize: applySidebarLayoutToCss }
  )
  const renderedSidebarWidths = sidebarLayout
  const leftMaxWidth = sidebarLayout.leftMaxWidth
  const rightMaxWidth = sidebarLayout.rightMaxWidth

  const getLeftMaxWidth = useCallback(
    () =>
      resolveDynamicSidebarMaxWidth({
        side: 'left',
        viewportWidth: window.innerWidth,
        otherSidebarWidth: renderedSidebarWidths.rightWidth,
        otherSidebarOpen: rightSidebarVisible,
        railWidth: 0,
        minCenterWidth: resolveMinCenterWidth(window.innerWidth),
      }),
    [renderedSidebarWidths.rightWidth, rightSidebarVisible]
  )

  const getRightMaxWidth = useCallback(
    () =>
      resolveDynamicSidebarMaxWidth({
        side: 'right',
        viewportWidth: window.innerWidth,
        otherSidebarWidth: renderedSidebarWidths.leftWidth,
        otherSidebarOpen: true,
        railWidth: 0,
        minCenterWidth: resolveMinCenterWidth(window.innerWidth),
      }),
    [renderedSidebarWidths.leftWidth]
  )

  const leftResize = useCssVarSidebarResize({
    layoutRef,
    cssVarName: '--left-sidebar-width',
    width: renderedSidebarWidths.leftWidth,
    minWidth: MIN_LEFT_SIDEBAR_WIDTH,
    getMaxWidth: getLeftMaxWidth,
    deltaSign: 1,
    onCommitWidth: commitLeftSidebarWidth,
  })

  const rightResize = useCssVarSidebarResize({
    layoutRef,
    cssVarName: '--right-sidebar-width',
    width: renderedSidebarWidths.rightWidth,
    minWidth: MIN_RIGHT_SIDEBAR_WIDTH,
    getMaxWidth: getRightMaxWidth,
    deltaSign: -1,
    onCommitWidth: updateRightSidebarWidth,
  })

  const previousCodexLoginState = useRef(platform.codexAuth.login.state)
  const previousOpenCodeAccessState = useRef(platform.openCodeAccess.state)
  const handledBrowserTools = useRef(new Set<string>())

  const resolveAgentForThread = useCallback(
    (thread: AgentThread): DesktopLocalAgentId => {
      const member = orchestration.snapshot.parties.find(
        (p) => p.role === 'member' && p.threadId === thread.threadId
      )
      return threadHarness(
        thread,
        platform.codexAuth.accounts,
        platform.claudeAuth.accounts,
        platform.driverPreference.driverId,
        member ? member.agentId : undefined
      ).agentId
    },
    [
      orchestration.snapshot.parties,
      platform.claudeAuth.accounts,
      platform.codexAuth.accounts,
      platform.driverPreference.driverId,
    ]
  )

  // The chat UI's worker summary predates teams: a member party is a worker, idle (or not started) reads as completed.
  // Only the open team of the selected chat (as leader or member) counts.
  const selectedThreadId = workspace.selectedThread?.threadId ?? null
  const selectedOpenTeamId = useMemo(() => {
    const { teams, parties } = orchestration.snapshot
    return selectedThreadId
      ? (teams.find(
          (t) =>
            t.endedAt === null &&
            (t.leaderThreadId === selectedThreadId ||
              parties.some((p) => p.teamId === t.teamId && p.threadId === selectedThreadId))
        )?.teamId ?? null)
      : null
  }, [orchestration.snapshot, selectedThreadId])
  const conversationWorkers = useMemo(() => {
    const teamId = selectedOpenTeamId
    if (!teamId) return []
    return orchestration.snapshot.parties
        .filter((p) => p.teamId === teamId && p.role === 'member')
        .map((p) => ({
          dispatchId: `${p.teamId}:${p.name}`,
          agentId: p.agentId,
          threadId: p.threadId,
          status: p.status === 'idle' || p.status === 'not started' ? ('completed' as const) : p.status,
        }))
  }, [orchestration.snapshot.parties, selectedOpenTeamId])

  // A delivered team-message batch is one quiet line; the messages themselves read in the group chat.
  const renderTeamMessages = useCallback((text: string) => {
    const messages = parseTeamMessages(text)
    if (!messages) return null
    const ids = new Set(messages.map((message) => message.id))
    const teamId = orchestration.snapshot.messages.find((m) => ids.has(m.messageId))?.teamId ?? null
    return (
      <div className="flex items-center gap-2 text-xs text-muted-foreground" data-testid="team-messages-batch">
        <Users aria-hidden="true" className="size-3.5 shrink-0" />
        <span>{messages.length === 1 ? '1 team message' : `${messages.length} team messages`}</span>
        {teamId ? (
          <Button
            type="button"
            variant="outline"
            size="xs"
            data-testid="team-messages-open-group"
            onClick={() => openGroup(teamId)}
          >
            Open group
          </Button>
        ) : null}
      </div>
    )
  }, [orchestration.snapshot.messages, openGroup])

  const renderVaultCards = useVaultCards()
  const renderCommand = useCallback(
    (command: TranscriptCommand) => renderTeamCommand(command, orchestration.snapshot),
    [orchestration.snapshot]
  )

  // The selected chat's live party in an open team (leader or member), for the team strips above the composer.
  const selectedParty = useMemo(() => {
    if (!selectedThreadId || isCloudMode) return null
    const { teams, parties } = orchestration.snapshot
    return (
      parties.find(
        (p) =>
          p.threadId === selectedThreadId &&
          p.status !== 'stopped' &&
          p.status !== 'failed' &&
          teams.some((t) => t.teamId === p.teamId && t.endedAt === null)
      ) ?? null
    )
  }, [isCloudMode, orchestration.snapshot, selectedThreadId])
  const teamMembersOfLeader = useMemo(
    () =>
      selectedParty?.role === 'leader'
        ? orchestration.snapshot.parties.filter(
            (p) =>
              p.teamId === selectedParty.teamId &&
              p.role === 'member' &&
              p.threadId !== null &&
              p.status !== 'stopped' &&
              p.status !== 'failed'
          )
        : [],
    [orchestration.snapshot.parties, selectedParty]
  )
  const memberRequests = useTeamMemberRequests(
    workspace.client,
    teamMembersOfLeader.map((p) => p.threadId!)
  )
  const pendingTeamMessages = useMemo(() => {
    if (!selectedParty) return []
    const address = selectedParty.role === 'leader' ? 'leader' : selectedParty.name
    return orchestration.snapshot.messages.filter(
      (m) => m.teamId === selectedParty.teamId && m.pendingFor.includes(address)
    )
  }, [orchestration.snapshot.messages, selectedParty])

  const projectRootsById = useMemo(() => {
    const map = new Map<string, string>()
    for (const p of project.status?.projects ?? []) {
      map.set(p.projectId, p.root)
    }
    return map
  }, [project.status?.projects])

  const threadRecaps = useThreadRecaps({
    threads: workspace.allThreads,
    resolveAgentForThread,
    projectRootsById,
    orchestration: orchestration.snapshot,
  })
  const selectedThreadIdForAccent = workspace.selectedThread?.threadId ?? null

  const activeThreadAgentId: DesktopLocalAgentId = useMemo(() => {
    if (isCloudMode) return 'codex'
    if (!workspace.selectedThread) return platform.driverPreference.driverId
    return resolveAgentForThread(workspace.selectedThread)
  }, [isCloudMode, platform.driverPreference.driverId, resolveAgentForThread, workspace.selectedThread])

  const overlayModels = {
    codex: platform.harnessOverrides.codex?.model,
    claude: platform.harnessOverrides.claude?.model,
    opencode: platform.harnessOverrides.opencode?.model,
  }
  // What Codex runs when a turn sends no effort: Noop's overlay, else the user's config.toml.
  const codexOverlayEffort =
    platform.harnessOverrides.codex?.effort ?? platform.codexAuth.configReasoningEffort ?? undefined
  const claudeOverlayEffort = platform.harnessOverrides.claude?.effort
  /** The effective default effort, shown in the composer's effort picker until the user picks one. */
  const overlayEfforts = useMemo(
    () => ({ codex: codexOverlayEffort, claude: claudeOverlayEffort }),
    [codexOverlayEffort, claudeOverlayEffort]
  )
  /** A new default model in Settings drops the composer's remembered pick, so the next chat uses it. */
  const forgetModelPick = useCallback((harness: DesktopHarnessOverrideId) => {
    setModelsByAgent((prev) => {
      const { [harness]: _dropped, ...updated } = prev
      localStorage.setItem(SELECTED_MODELS_BY_AGENT_KEY, JSON.stringify(updated))
      if (harness === 'codex') localStorage.removeItem(SELECTED_CODEX_MODEL_KEY)
      return updated
    })
  }, [])

  useEffect(() => {
    if (isCloudMode) return
    if (activeThreadAgentId !== 'codex' || codexModels.length === 0) return
    if (codexModels.some((model) => model.id === modelsByAgent.codex)) return
    // No pick yet: Noop's default-model overlay, else the account's default.
    const next =
      (testModelCap === 'luna'
        ? defaultLunaCodexModel(codexModels)
        : (codexModels.find((model) => model.model === overlayModels.codex) ??
          codexModels.find((model) => model.isDefault))) ?? codexModels[0]!
    setModelsByAgent((prev) => {
      const updated = { ...prev, codex: next.id }
      localStorage.setItem(SELECTED_MODELS_BY_AGENT_KEY, JSON.stringify(updated))
      localStorage.setItem(SELECTED_CODEX_MODEL_KEY, next.id)
      return updated
    })
  }, [activeThreadAgentId, codexModels, isCloudMode, modelsByAgent.codex, overlayModels.codex, testModelCap])

  useEffect(() => {
    if (isCloudMode || activeThreadAgentId !== 'claude') return
    const choices = getHarnessModelChoices('claude', { claudeModels, testModelCap })
    if (choices.length === 0) return
    if (choices.some((choice) => choice.id === modelsByAgent.claude)) return
    const next =
      choices.find((choice) => choice.id === overlayModels.claude) ??
      choices.find((choice) => choice.isDefault) ??
      choices[0]!
    setModelsByAgent((prev) => {
      const updated = { ...prev, claude: next.id }
      localStorage.setItem(SELECTED_MODELS_BY_AGENT_KEY, JSON.stringify(updated))
      return updated
    })
  }, [activeThreadAgentId, claudeModels, isCloudMode, modelsByAgent.claude, overlayModels.claude, testModelCap])

  useEffect(() => {
    if (isCloudMode || !CLI_LISTED_MODEL_AGENT_IDS.includes(activeThreadAgentId)) return
    const choices = getHarnessModelChoices(activeThreadAgentId, { agentModels, testModelCap })
    if (choices.length === 0) return
    const picked = modelsByAgent[activeThreadAgentId]
    if (choices.some((choice) => choice.id === picked)) return
    const overlay = activeThreadAgentId === 'opencode' ? overlayModels.opencode : undefined
    const next =
      choices.find((choice) => overlay && choice.id === overlay) ??
      choices.find((choice) => choice.isDefault) ??
      choices[0]!
    setModelsByAgent((prev) => {
      const updated = { ...prev, [activeThreadAgentId]: next.id }
      localStorage.setItem(SELECTED_MODELS_BY_AGENT_KEY, JSON.stringify(updated))
      return updated
    })
  }, [activeThreadAgentId, agentModels, isCloudMode, modelsByAgent, overlayModels.opencode, testModelCap])

  // Reload threads and git status whenever a supervised worker starts or changes status in main
  // Only worker threads matter; the key changes only when a worker starts or changes status.
  const workerStatusKey = useMemo(
    () =>
      orchestration.snapshot.parties
        .filter((p) => p.role === 'member' && p.threadId !== null)
        .map((p) => `${p.teamId}:${p.name}:${p.status}`)
        .join('|'),
    [orchestration.snapshot.parties]
  )
  const { refreshGitStatus } = orchestration
  useEffect(() => {
    if (workerStatusKey && workspace.phase === 'ready') {
      void workspace.reloadThreads()
      void refreshGitStatus()
    }
  }, [workerStatusKey, workspace.phase, workspace.reloadThreads, refreshGitStatus])

  // A thread another client started (`noop exec`, the phone, a team member) shows up without a reload.
  // One reload covers a burst of starts (a team recruiting several members).
  const workspaceReady = workspace.phase === 'ready'
  const { reloadThreads } = workspace
  useEffect(() => {
    if (isCloudMode || !workspaceReady || !window.noopDesktop.agentProtocol.onThreadStarted) return
    let timer: number | null = null
    const off = window.noopDesktop.agentProtocol.onThreadStarted(() => {
      if (timer !== null) return
      timer = window.setTimeout(() => {
        timer = null
        void reloadThreads().catch(() => undefined)
      }, 250)
    })
    return () => {
      off()
      if (timer !== null) window.clearTimeout(timer)
    }
  }, [isCloudMode, workspaceReady, reloadThreads])

  useEffect(() => {
    const current = platform.codexAuth.login.state
    const previous = previousCodexLoginState.current
    if (
      (current === 'idle' || current === 'error') &&
      (previous === 'waiting' || previous === 'verifying')
    ) {
      void workspace.reconnect()
    }
    previousCodexLoginState.current = current
  }, [platform.codexAuth.login.state, workspace])

  useEffect(() => {
    const current = platform.openCodeAccess.state
    const previous = previousOpenCodeAccessState.current
    if (
      platform.driverPreference.driverId === 'opencode' &&
      shouldReconnectOpenCodeWorkspace(previous, current)
    ) {
      void workspace.reconnect()
    }
    previousOpenCodeAccessState.current = current
  }, [
    platform.driverPreference.driverId,
    platform.openCodeAccess.state,
    workspace,
  ])

  useEffect(() => {
    for (const toolCall of workspace.pendingBrowserTools) {
      if (handledBrowserTools.current.has(toolCall.itemId)) continue
      handledBrowserTools.current.add(toolCall.itemId)
      void (async () => {
        try {
          const input = browserAutomationInput(toolCall)
          const result = await window.noopDesktop.browser.automate(input, selectedThreadId)
          await workspace.respondTool(toolCall, {
            success: true,
            content: [{ type: 'text', text: JSON.stringify(result ?? null) }],
          })
        } catch (error) {
          await workspace.respondTool(toolCall, {
            success: false,
            content: [
              {
                type: 'text',
                text: JSON.stringify({
                  error: error instanceof Error ? error.message : String(error),
                }),
              },
            ],
          })
        }
      })()
    }
  }, [workspace.pendingBrowserTools, workspace.respondTool, selectedThreadId])

  // Universal Fork handler: creates a SIBLING node under the source conversation's parent
  // (or directly under the Project Root Node if the source is an initial conversation).
  const handleForkConversation = useCallback(
    async (options?: { sourceThreadId?: string; fromTurnId?: string }) => {
      const sourceId =
        options?.sourceThreadId ?? workspace.selectedThread?.threadId
      if (!sourceId) return
      const sourceThread =
        workspace.allThreads.find((t) => t.threadId === sourceId) ??
        workspace.selectedThread
      if (!sourceThread) return

      const ownerProjectId = sourceThread.projectId
      const siblingParentThreadId = resolveForkParentThreadId({
        sourceThreadId: sourceId,
        threads: workspace.allThreads,
        lineage: orchestration.snapshot.lineage,
        parties: orchestration.snapshot.parties,
        teams: orchestration.snapshot.teams,
      })

      setSection('agent')
      if (ownerProjectId !== project.status?.projectId) {
        await project.select(ownerProjectId)
      }

      const newThreadId = await workspace.fork({
        threadId: sourceId,
        fromTurnId: options?.fromTurnId,
      })
      if (newThreadId) {
        const fallbackSummary = buildThreadHandoffSummary(
          sourceThread,
          options?.fromTurnId
        )
        await orchestration.recordLineage({
          threadId: newThreadId,
          projectId: ownerProjectId,
          parentThreadId: siblingParentThreadId,
          relation: 'fork',
          forkedFromThreadId: sourceId,
          forkedFromTurnId: options?.fromTurnId ?? null,
          handoffSummary: fallbackSummary || null,
          handoffSummaryConsumed: !fallbackSummary,
        })
      }
    },
    [
      orchestration,
      project,
      workspace,
    ]
  )

  // Universal Handoff submit handler: creates a CHILD node under the source conversation.
  const handleHandoffSubmit = useCallback(
    async (input: {
      fromThreadId: string
      fromTurnId: string | null
      botId: string
      prompt: string
      accountRef?: string | null
      fromSummary?: string
    }) => {
      const sourceThread =
        workspace.allThreads.find((t) => t.threadId === input.fromThreadId) ??
        null
      const fromSummary =
        input.fromSummary ??
        buildThreadHandoffSummary(sourceThread, input.fromTurnId)

      setSection('agent')
      // The child chat runs in the target bot's folder.
      const res = await orchestration.handoff({
        fromThreadId: input.fromThreadId,
        fromTurnId: input.fromTurnId,
        fromSummary,
        botId: input.botId,
        prompt: input.prompt,
        ...(input.accountRef ? { accountRef: input.accountRef } : {}),
      })
      if (res.projectId !== project.status?.projectId) {
        await project.select(res.projectId)
      }
      await workspace.reloadThreads()
      await workspace.selectThread(res.threadId)
      selectRightSidebarTab('canvas')
      setRightSidebarOpen(true)
    },
    [orchestration, project, selectRightSidebarTab, workspace]
  )

  const openHandoffDialogForThread = useCallback(
    (
      thread: AgentThread | null | undefined,
      fromTurnId?: string | null,
      contextPreview?: string | null
    ) => {
      if (!thread) return
      setHandoffTarget({
        fromThreadId: thread.threadId,
        fromThreadTitle:
          thread.title?.trim() || thread.preview.trim() || 'Current conversation',
        fromTurnId: fromTurnId ?? null,
        contextPreview: contextPreview ?? null,
      })
    },
    []
  )

  // --- bots (W6): every chat is a bot; a new chat can pick which one ---
  const selectedThreadBot = findBot(
    botsState.snapshot,
    resolveThreadBotId(botsState.snapshot, workspace.selectedThread?.threadId)
  )
  const openBot = useCallback((botId: string, tab: 'profile' | 'memory' = 'profile') => {
    setBotsView({ kind: 'bot', botId, tab })
    setSection('bots')
  }, [])
  const openBotsRoster = useCallback(() => {
    setBotsView({ kind: 'list' })
    setSection('bots')
  }, [])
  // The New bot dialog for places that need a bot but the user has none.
  const [creatingBot, setCreatingBot] = useState(false)
  const openNewBot = useCallback(() => setCreatingBot(true), [])
  // A bot's chat runs in the bot's folder (main resolves and registers it).
  const startBotChat = useCallback(
    async (botId: string) => {
      if (cloud.status.activeCloudProjectId !== null) {
        await cloud.selectProject(null)
      }
      const chat = await window.noopDesktop.bots.startChat({ botId })
      await orchestration.recordLineage({
        threadId: chat.threadId,
        projectId: chat.projectId,
        parentThreadId: null,
        relation: 'root',
      })
      setSection('agent')
      // The new thread is listed and selected before the project changes: the
      // hook's project effect otherwise falls back to the project's most recent
      // older chat and shows it for a moment.
      await workspace.reloadThreads()
      await workspace.selectThread(chat.threadId)
      if (chat.projectId !== project.status?.projectId) {
        await project.select(chat.projectId)
      }
    },
    [cloud, orchestration, project, workspace]
  )
  // Deleting chats closes each one; the first failure stops and is thrown so the
  // caller shows it, and only closed chats lose their bot mapping and sidebar state.
  const deleteThreads = useCallback(
    async (threadIds: string[]) => {
      const closed: string[] = []
      try {
        for (const threadId of threadIds) {
          const error = await workspace.close(threadId)
          if (error) throw new Error(`Could not delete the chat: ${error}`)
          closed.push(threadId)
        }
      } finally {
        if (closed.length > 0) {
          await window.noopDesktop.bots.forgetThreads(closed)
          const state = getSidebarState()
          const drop = (record: Record<string, string>) =>
            Object.fromEntries(Object.entries(record).filter(([id]) => !closed.includes(id)))
          updateSidebar({
            archivedThreadIds: drop(state.archivedThreadIds),
            lastViewedAt: drop(state.lastViewedAt),
            threadTitles: drop(state.threadTitles),
          })
        }
      }
    },
    [workspace]
  )
  // Archiving a running chat asks first, then interrupts its turn and stops its members.
  const archiveThread = useCallback(
    async (thread: AgentThread, members: TeamParty[]) => {
      // Idle members are live too: archiving the leader stops them.
      const liveMembers = members.filter((m) => m.status !== 'stopped' && m.status !== 'failed')
      if (!isThreadActiveOrBlocked(thread) && liveMembers.length === 0) return true
      const running = isThreadActiveOrBlocked(thread)
      const stops = [
        running ? 'its running turn is interrupted' : null,
        liveMembers.length > 0
          ? `its team ends and ${liveMembers.length === 1 ? 'its member is' : `its ${liveMembers.length} members are`} stopped`
          : null,
      ].filter(Boolean)
      const body = `${stops.join(', and ')}.`
      if (
        !(await confirmDialog(`${body.charAt(0).toUpperCase()}${body.slice(1)} You can unarchive the chat later.`, {
          title: liveMembers.length > 0 ? 'Archive a chat with a team?' : 'Archive a running chat?',
          confirmLabel: 'Archive',
        }))
      ) {
        return false
      }
      const turn = [...(thread.turns?.data ?? [])]
        .reverse()
        .find((t) => ['accepted', 'queued', 'inProgress'].includes(t.status))
      if (thread.threadId === workspace.selectedThreadId) {
        await workspace.interrupt()
      } else if (turn) {
        await window.noopDesktop.agentProtocol.send({
          jsonrpc: '2.0',
          id: `archive-${crypto.randomUUID()}`,
          method: 'turn/interrupt',
          params: {
            threadId: thread.threadId,
            turnId: turn.turnId,
            idempotencyKey: crypto.randomUUID(),
          },
        })
      }
      return true
    },
    [workspace]
  )
  // Opening or starting a chat can fail (e.g. a chat whose project no longer
  // exists, or the bot's harness refusing to start); it shows in the chat's error line.
  const [openChatError, setOpenChatError] = useState<string | null>(null)
  // The bot whose chat is starting: the picker shows it as chosen right away.
  const [pickingBotId, setPickingBotId] = useState<string | null>(null)
  const pickBotForNewChat = useCallback(
    async (botId: string) => {
      if (botId === selectedThreadBot?.botId && workspace.selectedThread) return
      setPickingBotId(botId)
      setOpenChatError(null)
      try {
        const current = workspace.selectedThread
        await startBotChat(botId)
        // The new chat is on screen: the spinner does not wait for the close below.
        setPickingBotId(null)
        // An empty chat is replaced, not left behind as a stray "New thread".
        // It closes after the new chat is selected, so closing it never moves
        // the selection to an older chat first.
        if (current && (current.turns?.data.length ?? 0) === 0) {
          await workspace.close(current.threadId)
        }
      } catch (error) {
        // The bot stays, so picking it again retries.
        setOpenChatError(`Could not start a chat with the bot: ${ipcErrorMessage(error)}`)
      } finally {
        setPickingBotId(null)
      }
    },
    [selectedThreadBot?.botId, startBotChat, workspace]
  )
  // Zero-bots fast path: a bot named after the agent, on its default account.
  const quickCreateBot = useCallback(
    async (agent: DesktopLocalAgentStatus) => {
      const bot = await window.noopDesktop.bots.create({ name: agent.name, harness: agent.id })
      await pickBotForNewChat(bot.botId)
    },
    [pickBotForNewChat]
  )
  // --- end bots ---

  const toggleCanvas = () => {
    if (section === 'agent' && rightSidebarOpen && rightSidebarTab === 'canvas') {
      setRightSidebarOpen(false)
      return
    }
    setSection('agent')
    selectRightSidebarTab('canvas')
    setRightSidebarOpen(true)
  }

  // Opening a chat switches to its project (the chat client is project-scoped).
  const selectThreadInProject = (threadId: string, ownerProjectId: string) => {
    setSection('agent')
    setOpenChatError(null)
    void openChatInProject(
      {
        cloudProjectIds: cloud.status.projects.map((cp) => cp.projectId),
        activeCloudProjectId: cloud.status.activeCloudProjectId,
        selectCloudProject: async (projectId) => {
          await cloud.selectProject(projectId)
        },
        botIdOfThread: (id) => botsState.snapshot?.threadBots[id] ?? null,
        ensureBotProject: async (botId) => (await window.noopDesktop.bots.ensureProject(botId)).projectId,
        currentProjectId: project.status?.projectId ?? null,
        selectProject: async (projectId) => {
          await project.select(projectId)
        },
        placeThread: (id, projectId) =>
          setPlacedThreadProjects((current) => (current[id] === projectId ? current : { ...current, [id]: projectId })),
        selectThread: (id) => workspace.selectThread(id),
      },
      threadId,
      ownerProjectId
    ).catch((error: unknown) => {
      const message = ipcErrorMessage(error)
      setOpenChatError(
        message === 'Local project does not exist.'
          ? "This chat can't be opened because its folder no longer exists."
          : message
      )
    })
  }
  const groupTeam =
    section === 'group' ? (orchestration.snapshot.teams.find((t) => t.teamId === selectedTeamId) ?? null) : null
  // A group that is gone (its project switched away) falls back to the chat view.
  useEffect(() => {
    if (section === 'group' && !groupTeam) setSection('agent')
  }, [groupTeam, section])
  // A party chip opens that party's own chat.
  const openPartyThread = (threadId: string) => {
    const thread = workspace.allThreads.find((t) => t.threadId === threadId)
    if (thread) {
      selectThreadInProject(threadId, thread.projectId)
      return
    }
    setSection('agent')
    void workspace.selectThread(threadId)
  }
  // The error belongs to that one attempt: clear it once the user moves on.
  useEffect(() => {
    setOpenChatError(null)
  }, [workspace.selectedThreadId, section])

  const harnessNeedsSignIn = (agentId: string) =>
    agentId === 'codex'
      ? platform.codexAuth.requiresCredential
      : agentId === 'claude'
        ? platform.claudeAuth.accounts.length === 0
        : false
  const credentialRequired = isCloudMode
    ? platform.auth.state !== 'signedIn'
    : harnessNeedsSignIn(activeThreadAgentId)

  // A new chat from the sidebar. A bot whose harness is not signed in cannot
  // start one, so its latest chat opens instead: that chat shows the sign-in
  // warning and a blocked composer. A failure shows in the chat's error line.
  const startBotChatFromSidebar = async (botId: string) => {
    const bot = findBot(botsState.snapshot, botId)
    if (bot && harnessNeedsSignIn(bot.harness)) {
      const archived = getSidebarState().archivedThreadIds
      const latest = workspace.allThreads
        .filter(
          (thread) =>
            !archived[thread.threadId] &&
            resolveThreadBotId(botsState.snapshot, thread.threadId) === botId
        )
        .sort((a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''))[0]
      if (latest) {
        selectThreadInProject(latest.threadId, latest.projectId)
        return
      }
    }
    // Before the attempt, so the section change does not clear the error below.
    setSection('agent')
    try {
      await startBotChat(botId)
    } catch (error) {
      setOpenChatError(`Could not start a chat with the bot: ${ipcErrorMessage(error)}`)
    }
  }

  const handleRailSelect = (targetSection: DesktopSection) => {
    if (targetSection === 'orchestration') {
      if (
        section === 'agent' &&
        rightSidebarOpen &&
        rightSidebarTab === 'canvas'
      ) {
        setRightSidebarOpen(false)
        return
      }
      setSection('agent')
      selectRightSidebarTab('canvas')
      setRightSidebarOpen(true)
      return
    }
    // bots (W6): the nav entry always lands on the roster.
    if (targetSection === 'bots') setBotsView({ kind: 'list' })
    setSection(targetSection)
  }

  if (!platform.ready) {
    return <div className="app-drag h-full w-full bg-deep" data-testid="desktop-boot" />
  }

  if (!platform.appearance.onboardingCompleted) {
    return (
      <DesktopOnboarding
        appearance={platform.appearance}
        onComplete={(status) => {
          platform.completeOnboarding(status)
          void workspace.reconnect()
        }}
      />
    )
  }

  return (
    <TooltipProvider delayDuration={300}>
      <div
        className="grid h-full w-full min-w-[900px] grid-rows-[minmax(0,1fr)] bg-shell text-foreground"
        data-testid="dashboard-main-inset"
        data-runtime-state={workspace.phase}
      >
        <div
          ref={layoutRef}
          style={
            {
              '--left-sidebar-width': `${renderedSidebarWidths.leftWidth}px`,
              '--right-sidebar-width': `${renderedSidebarWidths.rightWidth}px`,
            } as CSSProperties
          }
          className={cn(
            'grid min-h-0 min-w-0',
            rightSidebarVisible
              ? 'grid-cols-[var(--left-sidebar-width)_minmax(320px,1fr)_var(--right-sidebar-width)] min-[1021px]:grid-cols-[var(--left-sidebar-width)_minmax(340px,1fr)_var(--right-sidebar-width)] min-[1181px]:grid-cols-[var(--left-sidebar-width)_minmax(360px,1fr)_var(--right-sidebar-width)]'
              : 'grid-cols-[var(--left-sidebar-width)_minmax(320px,1fr)] min-[1021px]:grid-cols-[var(--left-sidebar-width)_minmax(340px,1fr)] min-[1181px]:grid-cols-[var(--left-sidebar-width)_minmax(360px,1fr)]'
          )}
          data-agent={section === 'agent'}
          data-utility={rightSidebarOpen}
        >
          <BotSidebar
            section={section}
            recaps={threadRecaps.recaps}
            groupAutoTitles={threadRecaps.teamTitles}
            accentForThread={defaultChatAccentForThread}
            rightSidebarOpen={rightSidebarOpen}
            rightSidebarTab={rightSidebarTab}
            bots={botsState.snapshot?.bots ?? []}
            threadBots={botsState.snapshot?.threadBots ?? {}}
            templates={botsState.templates}
            availableAgents={platform.localAgents.agents}
            threads={workspace.allThreads}
            teams={orchestration.snapshot.teams}
            parties={orchestration.snapshot.parties}
            messages={orchestration.snapshot.messages}
            selectedTeamId={selectedTeamId}
            activeProjectId={effectiveProjectId}
            activeProjectKind={isCloudMode ? 'cloud' : 'local'}
            cloudStatus={cloud.status}
            codexAccounts={platform.codexAuth.accounts}
            claudeAccounts={platform.claudeAuth.accounts}
            driverId={platform.driverPreference.driverId}
            selectedThreadId={workspace.selectedThreadId}
            creating={
              workspace.operation === 'creating' || workspace.phase !== 'ready'
            }
            auth={platform.auth}
            loginEnabled={platform.capabilities.loginEnabled}
            update={platform.update}
            switchingProject={
              project.operation !== null ||
              cloud.operation !== null ||
              workspace.phase === 'loading'
            }
            onSelectSection={handleRailSelect}
            onOpenCanvas={toggleCanvas}
            onToggleCanvas={toggleCanvas}
            onOpenSettings={() => setSection('settings')}
            onStartTour={() => {
              // The tour's first step lives in the chat view, which has no sidebar entry.
              setSection('agent')
              setTourMode('open')
            }}
            onAccount={() => setSection('account')}
            onSelectThread={selectThreadInProject}
            onNewChat={startBotChatFromSidebar}
            onOpenBot={openBot}
            onForkThread={(threadId) => handleForkConversation({ sourceThreadId: threadId })}
            onArchiveThread={archiveThread}
            onSelectGroup={openGroup}
            onDeleteThreads={deleteThreads}
            onSelectCloudProject={(cloudProjectId) => {
              setSection('agent')
              void cloud.selectProject(cloudProjectId)
            }}
            onCreateCloudProject={async () => {
              if (platform.auth.state !== 'signedIn') {
                setSection('account')
                return
              }
              setSection('agent')
              await cloud.createProject()
            }}
            onRemoveCloudProject={async (cloudProjectId) => {
              await cloud.removeProject(cloudProjectId)
            }}
            onAssignAgent={() => {
              if (isCloudMode) return
              openHandoffDialogForThread(workspace.selectedThread, null, null)
            }}
            onRestartRuntime={async () => {
              if (isCloudMode) {
                await window.noopDesktop.cloudAgentProtocol.restart()
              } else {
                await window.noopDesktop.agentProtocol.restart()
              }
              await workspace.reconnect()
            }}
            onCheckForUpdates={async () => {
              await window.noopDesktop.updates.check()
            }}
            resizeHandle={
              <SidebarResizeHandle
                side="left"
                label="Resize bots sidebar"
                testId="left-sidebar-resize-handle"
                width={renderedSidebarWidths.leftWidth}
                minWidth={MIN_LEFT_SIDEBAR_WIDTH}
                maxWidth={leftMaxWidth}
                defaultWidth={DEFAULT_LEFT_SIDEBAR_WIDTH}
                isResizing={leftResize.isResizing}
                onResizeStart={leftResize.onResizeStart}
                onCommitWidth={commitLeftSidebarWidth}
              />
            }
          />

          {section === 'agent' ? (
            workspace.phase === 'loading' ? (
              <WorkspaceLoading isCloudMode={isCloudMode} />
            ) : workspace.phase === 'failed' ? (
              <WorkspaceFailure
                message={workspace.error}
                isCloudMode={isCloudMode}
                onRetry={() => void workspace.retry()}
              />
            ) : (
              <ConversationWorkspace
                thread={workspace.selectedThread}
                followUpBehavior={followUpBehavior}
                renderUserMessage={renderTeamMessages}
                renderCommand={renderCommand}
                renderTurnFooter={isCloudMode ? undefined : renderVaultCards}
                accentColor={
                  selectedThreadIdForAccent
                    ? defaultChatAccentForThread(selectedThreadIdForAccent)
                    : undefined
                }
                allThreads={workspace.allThreads}
                resolveThreadAgent={resolveAgentForThread}
                uncommittedFileCount={
                  isCloudMode ? 0 : (orchestration.gitStatus?.dirtyCount ?? 0)
                }
                activeAgentId={activeThreadAgentId}
                skills={isCloudMode ? undefined : platform.unifier?.skills.items}
                hideComposer={!workspace.selectedThread}
                workers={conversationWorkers}
                onOpenOrchestration={
                  selectedOpenTeamId ? () => openGroup(selectedOpenTeamId) : undefined
                }
                onRequestHandoff={({ fromTurnId, responseText }) => {
                  openHandoffDialogForThread(
                    workspace.selectedThread,
                    fromTurnId,
                    responseText
                  )
                }}
                onSelectThread={(threadId, targetProjectId) => {
                  if (targetProjectId && !isCloudMode) {
                    selectThreadInProject(threadId, targetProjectId)
                  } else {
                    void workspace.selectThread(threadId)
                  }
                }}
                approvals={workspace.pendingApprovals}
                ruleApprovals={workspace.ruleApprovals}
                userInputs={workspace.pendingUserInputs}
                usage={workspace.usage}
                operation={workspace.operation}
                error={workspace.error ?? openChatError}
                streamDisconnected={workspace.streamDisconnected}
                onSend={async (text, mode, extra) => {
                  let finalPrompt = text
                  const currentThreadId = workspace.selectedThread?.threadId
                  const lineageRec = currentThreadId
                    ? orchestration.snapshot.lineage[currentThreadId]
                    : undefined
                  if (
                    currentThreadId &&
                    lineageRec &&
                    !lineageRec.handoffSummaryConsumed &&
                    lineageRec.handoffSummary
                  ) {
                    finalPrompt = `Context handed off from previous agent session:\n${lineageRec.handoffSummary}\n\nTask:\n${text}`
                    await orchestration.recordLineage({
                      threadId: currentThreadId,
                      projectId: lineageRec.projectId,
                      parentThreadId: lineageRec.parentThreadId,
                      relation: lineageRec.relation,
                      handoffSummaryConsumed: true,
                    })
                  }
                  const ok = await workspace.sendTurn(finalPrompt, mode, extra)
                  void orchestration.refreshGitStatus()
                  return ok
                }}
                onSteer={
                  workspace.selectedThread?.capabilities.canSteer
                    ? async (text, attachments) => {
                        const ok = await workspace.steerTurn(text, attachments)
                        void orchestration.refreshGitStatus()
                        return ok
                      }
                    : undefined
                }
                retryNotices={workspace.retryNotices}
                onInterrupt={workspace.interrupt}
                onClearGoal={workspace.clearGoal}
                onFork={(opts) =>
                  handleForkConversation({ fromTurnId: opts?.fromTurnId })
                }
                onClose={async () => {
                  await workspace.close()
                }}
                onReview={async () => {
                  // Cloud threads keep the inline Codex review; local ones open the
                  // cross-harness review dialog.
                  const thread = workspace.selectedThread
                  const root = thread ? projectRootsById.get(thread.projectId) : undefined
                  if (isCloudMode || !thread || !root) {
                    if (
                      !(await confirmDialog(
                        'This runs a new agent turn and uses model credits.',
                        {
                          title: 'Start a review of the current changes?',
                          confirmLabel: 'Start review',
                        }
                      ))
                    ) {
                      return
                    }
                    void orchestration.refreshGitStatus()
                    await workspace.review()
                    return
                  }
                  setReviewTarget({
                    projectId: thread.projectId,
                    projectRoot: root,
                    projectName:
                      project.status?.projects.find((p) => p.root === root)?.displayName ??
                      root.split(/[\\/]/).filter(Boolean).at(-1) ??
                      root,
                    currentAgentId: activeThreadAgentId,
                    currentModelRef: thread.modelRef ?? thread.settings?.modelRef ?? null,
                  })
                }}
                onApproval={workspace.respondApproval}
                onUserInput={workspace.respondUserInput}
                credentialRequired={credentialRequired}
                credentialDriver={activeThreadAgentId}
                onOpenSettings={() =>
                  setSection(isCloudMode ? 'account' : 'settings')
                }
                models={activeThreadAgentId === 'codex' ? codexModels : []}
                claudeModels={isCloudMode ? [] : claudeModels}
                agentModels={isCloudMode ? undefined : agentModels}
                modelCatalog={isCloudMode ? undefined : (modelCatalog ?? undefined)}
                defaultReasoningEffortByAgent={isCloudMode ? undefined : overlayEfforts}
                codexAccounts={
                  isCloudMode ? [] : platform.codexAuth.accounts
                }
                claudeAccounts={
                  isCloudMode ? [] : platform.claudeAuth.accounts
                }
                testModelCap={isCloudMode ? null : testModelCap}
                selectedModelId={
                  isCloudMode
                    ? (selectedCodexModel?.id ?? null)
                    : activeThreadAgentId === 'codex'
                      ? (selectedCodexModel?.id ?? null)
                      : (modelsByAgent[activeThreadAgentId] ?? null)
                }
                onSelectModel={(modelId) => {
                  if (activeThreadAgentId === 'codex') workspace.selectThreadModel(modelId)
                  const key = isCloudMode ? 'cloud-codex' : activeThreadAgentId
                  setModelsByAgent((prev) => {
                    const updated = { ...prev, [key]: modelId }
                    localStorage.setItem(
                      SELECTED_MODELS_BY_AGENT_KEY,
                      JSON.stringify(updated)
                    )
                    if (!isCloudMode && activeThreadAgentId === 'codex') {
                      localStorage.setItem(SELECTED_CODEX_MODEL_KEY, modelId)
                    }
                    return updated
                  })
                }}
                headerTitle={
                  !isCloudMode && workspace.selectedThread
                    ? (sidebarState.threadTitles[workspace.selectedThread.threadId] ??
                      threadTitle(workspace.selectedThread, threadRecaps.recaps))
                    : undefined
                }
                messageTargetName={
                  !isCloudMode && workspace.selectedThread && selectedThreadBot
                    ? selectedThreadBot.name
                    : undefined
                }
                headerIdentity={
                  !isCloudMode && workspace.selectedThread && selectedThreadBot ? (
                    <BotChatChip
                      bot={selectedThreadBot}
                      running={workspace.selectedThread.status.state === 'active'}
                      onOpen={() => openBot(selectedThreadBot.botId)}
                    />
                  ) : null
                }
                emptyStateExtra={
                  isCloudMode ? null : (
                    <BotPickerRow
                      bots={botsState.snapshot?.bots ?? []}
                      agents={platform.localAgents.agents}
                      selectedBotId={selectedThreadBot?.botId ?? null}
                      startingBotId={pickingBotId}
                      disabled={
                        pickingBotId !== null ||
                        !project.status?.projectId ||
                        workspace.operation !== null
                      }
                      onPick={(botId) => void pickBotForNewChat(botId)}
                      onQuickCreate={quickCreateBot}
                      onManage={openBotsRoster}
                      onCreate={openNewBot}
                      onAddIntro={openBot}
                    />
                  )
                }
                composerNotices={
                  selectedParty ? (
                    <>
                      <MemberRequestsStrip
                        approvals={memberRequests.approvals}
                        userInputs={memberRequests.userInputs}
                        memberName={(threadId) =>
                          teamMembersOfLeader.find((p) => p.threadId === threadId)?.name ?? 'Member'
                        }
                        onApproval={async (approval, choiceId, message) => {
                          await workspace.client.request('approval/respond', {
                            threadId: approval.threadId,
                            approvalId: approval.approvalId,
                            choiceId,
                            ...(message ? { message } : {}),
                            idempotencyKey: crypto.randomUUID(),
                          })
                        }}
                        onUserInput={async (request, answers) => {
                          await workspace.client.request('user-input/respond', {
                            threadId: request.threadId,
                            inputRequestId: request.inputRequestId,
                            answers,
                            idempotencyKey: crypto.randomUUID(),
                          })
                        }}
                      />
                      <PendingTeamMessages
                        messages={pendingTeamMessages}
                        limitedUntil={selectedParty.limitedUntil}
                        senderName={(message) =>
                          message.from === 'user'
                            ? 'You'
                            : message.from === 'leader'
                              ? (orchestration.snapshot.parties.find(
                                  (p) => p.teamId === message.teamId && p.role === 'leader'
                                )?.name ?? 'Leader')
                              : message.from
                        }
                        canSteer={
                          workspace.selectedThread?.status.state === 'active' &&
                          Boolean(workspace.selectedThread.capabilities.canSteer)
                        }
                        onSteer={(message) =>
                          orchestration.steerPendingMessage({
                            messageId: message.messageId,
                            party: selectedParty.role === 'leader' ? 'leader' : selectedParty.name,
                          })
                        }
                        onDelete={(message) =>
                          orchestration.dropPendingMessage({
                            messageId: message.messageId,
                            party: selectedParty.role === 'leader' ? 'leader' : selectedParty.name,
                          })
                        }
                      />
                    </>
                  ) : null
                }
                transcriptFooter={
                  isCloudMode ? null : (
                    <>
                      <ContinueOnAccountBanner
                        key={workspace.selectedThread?.threadId ?? 'none'}
                        thread={workspace.selectedThread}
                        bot={selectedThreadBot}
                        codexAccounts={platform.codexAuth.accounts}
                        onContinue={async (input) => {
                          const thread = workspace.selectedThread
                          if (!thread) return
                          // Same chat on another account: move the thread, then retry the failed prompt.
                          const moved = await window.noopDesktop.agentProtocol.send({
                            jsonrpc: '2.0',
                            id: `switch-account-${crypto.randomUUID()}`,
                            method: 'thread/resume',
                            params: {
                              threadId: thread.threadId,
                              accountRef: input.accountRef,
                              idempotencyKey: crypto.randomUUID(),
                            },
                          })
                          if (moved?.error) throw new Error(moved.error.message)
                          await workspace.sendTurn(input.prompt)
                        }}
                      />
                      <ThreadMemoryNotes
                        threadId={workspace.selectedThread?.threadId ?? null}
                        events={memoryEvents}
                        bots={botsState.snapshot?.bots ?? []}
                        onOpen={(target) => {
                          if (target.layer === 'user') {
                            setBotsView({ kind: 'user' })
                            setSection('bots')
                          } else {
                            openBot(target.botId, 'memory')
                          }
                        }}
                      />
                    </>
                  )
                }
                headerActions={
                  !rightSidebarOpen ? (
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      aria-label="Open right sidebar"
                      title="Open right sidebar"
                      onClick={() => setRightSidebarOpen(true)}
                    >
                      <PanelRightOpen size={16} aria-hidden="true" />
                    </Button>
                  ) : null
                }
              />
            )
          ) : section === 'group' ? (
            groupTeam ? (
              <GroupChatView
                key={groupTeam.teamId}
                team={groupTeam}
                title={teamGroupTitle({
                  teamId: groupTeam.teamId,
                  parties: teamPartiesInOrder(orchestration.snapshot.parties, groupTeam.teamId),
                  state: sidebarState,
                  autoTitles: threadRecaps.teamTitles,
                })}
                snapshot={orchestration.snapshot}
                threads={workspace.allThreads}
                onOpenThread={openPartyThread}
                onPostToTeam={orchestration.postToTeam}
                onStopParty={orchestration.stopParty}
                onAddBots={orchestration.addBots}
              />
            ) : null
          ) : section === 'bots' ? (
            <BotsPage
              view={botsView}
              onViewChange={setBotsView}
              availableAgents={platform.localAgents.agents}
              canStartChat
              onStartChat={(botId) => startBotChat(botId)}
              onBack={() => setSection('agent')}
            />
          ) : section === 'schedules' ? (
            <SchedulesPage
              selectedId={selectedThreadId}
              chats={workspace.allThreads
                .filter(t => !isCloudMode && t.status.state !== 'closed' && !sidebarState.archivedThreadIds[t.threadId] &&
                  !orchestration.snapshot.parties.some(p => p.role === 'member' && p.threadId === t.threadId))
                .map(t => ({
                  id: t.threadId,
                  title: sidebarState.threadTitles[t.threadId] ?? threadTitle(t, threadRecaps.recaps),
                  harness: resolveAgentForThread(t),
                  model: t.modelRef ?? t.settings?.modelRef,
                  effort: t.settings?.reasoningEffort ?? t.reasoningEffort,
                }))}
            />
          ) : section === 'archived' ? (
            <ArchivedChatsPage
              bots={botsState.snapshot?.bots ?? []}
                threadBots={botsState.snapshot?.threadBots ?? {}}
              threads={isCloudMode ? [] : workspace.allThreads}
              teams={orchestration.snapshot.teams}
              parties={orchestration.snapshot.parties}
              recaps={threadRecaps.recaps}
              onDeleteThreads={deleteThreads}
            />
          ) : (
            <DesktopSettings
              key={section}
              section={section}
              initialCategory={tourOpen ? 'agents' : undefined}
              agents={platform.agents}
              appearance={platform.appearance}
              localAgents={platform.localAgents}
              unifier={platform.unifier}
              auth={platform.auth}
              codexAuth={platform.codexAuth}
              claudeAuth={platform.claudeAuth}
              copilotAuth={platform.copilotAuth}
              driverPreference={platform.driverPreference}
              driverSelectionBusy={workspace.operation === 'creating'}
              openCodeAccess={platform.openCodeAccess}
              appVersion={platform.capabilities.appVersion}
              loginEnabled={platform.capabilities.loginEnabled}
              update={platform.update}
              onCodexAuthChanged={workspace.reconnect}
              onClaudeAuthChanged={workspace.reconnect}
              onCopilotAuthChanged={workspace.reconnect}
              onDriverChanged={async (driverId) => {
                await platform.selectDriver(driverId)
                await workspace.reconnect()
              }}
              onThemeChanged={(theme) => void platform.selectTheme(theme)}
              followUpBehavior={followUpBehavior}
              onFollowUpBehaviorChanged={selectFollowUpBehavior}
              harnessOverrides={platform.harnessOverrides}
              onDefaultModelChanged={forgetModelPick}
              onManagedAgentsChanged={(agentIds) =>
                void platform.setManagedAgents(agentIds)
              }
              onRefreshLocalAgents={() => platform.refreshLocalAgents()}
              onSyncHarnessUnifier={() => platform.syncUnifier()}
              onOpenAboutYou={() => {
                setBotsView({ kind: 'user' })
                setSection('bots')
              }}
              onBack={() => setSection('agent')}
            />
          )}

          {rightSidebarVisible ? (
            <RightSidebar
              tab={rightSidebarTab}
              onTabChange={selectRightSidebarTab}
              width={renderedSidebarWidths.rightWidth}
              onWidthChange={updateRightSidebarWidth}
              onClose={() => setRightSidebarOpen(false)}
              resizeHandle={
                <SidebarResizeHandle
                  side="right"
                  label="Resize right sidebar"
                  testId="right-sidebar-resize-handle"
                  width={renderedSidebarWidths.rightWidth}
                  minWidth={MIN_RIGHT_SIDEBAR_WIDTH}
                  maxWidth={rightMaxWidth}
                  defaultWidth={DEFAULT_RIGHT_SIDEBAR_WIDTH}
                  isResizing={rightResize.isResizing}
                  onResizeStart={rightResize.onResizeStart}
                  onCommitWidth={updateRightSidebarWidth}
                />
              }
              utilityPanel={
                rightSidebarTab === 'canvas' ? null : (
                  <UtilityPanel
                    tab={rightSidebarTab}
                    workspace={effectiveWorkspaceStatus}
                    workspaceOperation={
                      isCloudMode ? cloud.operation : project.operation
                    }
                    workspaceError={isCloudMode ? cloud.error : project.error}
                    onStartPreview={() =>
                      isCloudMode
                        ? void cloud.startPreview()
                        : void project.startPreview()
                    }
                    onStopPreview={() =>
                      isCloudMode
                        ? void cloud.stopPreview()
                        : void project.stopPreview()
                    }
                    onSendAgent={
                      credentialRequired || !workspace.selectedThread
                        ? async () => false
                        : workspace.sendTurn
                    }
                  />
                )
              }
              projects={
                isCloudMode && activeCloudProject
                  ? [
                      {
                        projectId: activeCloudProject.projectId,
                        root: `cloud://${activeCloudProject.projectId}`,
                        displayName: `${activeCloudProject.displayName} (Cloud)`,
                      },
                      ...(project.status?.projects ?? []),
                    ]
                  : (project.status?.projects ?? [])
              }
              activeProjectId={effectiveProjectId}
              threads={workspace.allThreads}
              selectedThreadId={workspace.selectedThreadId}
              lineage={orchestration.snapshot.lineage}
              recaps={threadRecaps.recaps}
              generatingRecapIds={threadRecaps.generatingThreadIds}
              parties={orchestration.snapshot.parties}
              teams={orchestration.snapshot.teams}
              defaultAgentId={platform.driverPreference.driverId}
              bots={botsState.snapshot?.bots ?? []}
              threadBots={botsState.snapshot?.threadBots ?? {}}
              busy={workspace.operation !== null || project.operation !== null}
              resolveAgentForThread={resolveAgentForThread}
              onCreateBot={openNewBot}
              onSelectProject={async (targetProjectId) => {
                const isTargetCloud = cloud.status.projects.some(
                  (cp) => cp.projectId === targetProjectId
                )
                if (isTargetCloud) {
                  if (targetProjectId !== cloud.status.activeCloudProjectId) {
                    await cloud.selectProject(targetProjectId)
                  }
                  return
                }
                if (cloud.status.activeCloudProjectId !== null) {
                  await cloud.selectProject(null)
                }
                if (targetProjectId !== project.status?.projectId) {
                  await project.select(targetProjectId)
                }
              }}
              onSelectConversation={({ projectId: targetProjectId, threadId }) =>
                selectThreadInProject(threadId, targetProjectId)
              }
              onStartBotChat={startBotChat}
              onRequestHandoffFromNode={(node) => {
                if (!node.threadId) return
                const targetThread = workspace.allThreads.find(
                  (t) => t.threadId === node.threadId
                )
                openHandoffDialogForThread(targetThread, null, null)
              }}
              onForkFromNode={async (node) => {
                if (!node.threadId) return
                await handleForkConversation({
                  sourceThreadId: node.threadId,
                })
              }}
              onRefreshNodeRecap={async (threadId) => {
                const target = workspace.allThreads.find(
                  (t) => t.threadId === threadId
                )
                if (target) {
                  await threadRecaps.refreshThreadRecap(target)
                }
              }}
              onCloseThread={async (threadId) => {
                await workspace.close(threadId)
              }}
            />
          ) : null}
        </div>

        <HandoffDialog
          target={handoffTarget}
          bots={botsState.snapshot?.bots ?? []}
          defaultBotId={selectedThreadBot?.botId ?? null}
          onClose={() => setHandoffTarget(null)}
          onCreateBot={openNewBot}
          onSubmit={handleHandoffSubmit}
        />
        <BotEditorDialog
          target={creatingBot ? CREATE_BOT_TARGET : null}
          templates={botsState.templates}
          availableAgents={platform.localAgents.agents}
          existingBots={botsState.snapshot?.bots ?? []}
          onClose={() => setCreatingBot(false)}
        />
        <ReviewChangesDialog
          target={reviewTarget}
          availableAgents={platform.localAgents.agents}
          onClose={() => setReviewTarget(null)}
          onInlineCodexReview={async () => {
            void orchestration.refreshGitStatus()
            await workspace.review()
          }}
        />
        <NoticeToaster warnings={toastWarnings} />
        {tourOpen ? (
          <ProductTour
            section={section}
            canvasOpen={section === 'agent' && rightSidebarOpen && rightSidebarTab === 'canvas'}
            onClose={() => {
              setTourMode('closed')
              if (!platform.appearance.tourCompleted) {
                void window.noopDesktop.appearance.completeTour().catch((error: unknown) => {
                  console.error('[tour] failed to record the product tour as completed', error)
                })
              }
            }}
          />
        ) : null}
      </div>
    </TooltipProvider>
  )
}

function WorkspaceLoading({ isCloudMode = false }: { isCloudMode?: boolean }) {
  return (
    <main
      className="col-start-2 grid min-h-0 min-w-0 place-items-center content-center overflow-auto bg-background p-10 text-center text-muted-foreground"
      data-testid="desktop-workspace-loading"
    >
      <Loader2
        className="size-5 animate-spin text-muted-foreground"
        aria-hidden="true"
      />
      <h1 className="mt-3 text-lg font-semibold text-foreground">
        {isCloudMode
          ? 'Connecting to Cloud Sandbox…'
          : 'Starting local agent runtime…'}
      </h1>
      <p className="mt-1.5 max-w-md text-xs leading-relaxed">
        {isCloudMode
          ? 'Waking your isolated Noop Cloud Sandbox and attaching Agent Protocol.'
          : 'Connecting to the single-process local runtime on your machine.'}
      </p>
    </main>
  )
}

function WorkspaceFailure({
  message,
  isCloudMode = false,
  onRetry,
}: {
  message: string | null
  isCloudMode?: boolean
  onRetry: () => void
}) {
  return (
    <main
      className="col-start-2 grid min-h-0 min-w-0 place-items-center content-center overflow-auto bg-background p-10 text-center text-muted-foreground"
      role="alert"
      data-testid="desktop-workspace-failure"
    >
      <TriangleAlert className="size-5 text-muted-foreground" aria-hidden="true" />
      <h1 className="mt-3 text-lg font-semibold text-foreground">
        {isCloudMode
          ? "Couldn't reach your Cloud Sandbox"
          : "Couldn't start the local agent runtime"}
      </h1>
      <p className="mt-1.5 max-w-md text-xs leading-relaxed">
        {isCloudMode
          ? 'Check your connection, then try again.'
          : 'Try again. If it keeps failing, quit and reopen Noop.'}
      </p>
      <Button type="button" className="mt-4" onClick={onRetry}>
        <RefreshCw size={15} aria-hidden="true" />
        Try again
      </Button>
      {message ? (
        <details className="mt-5 w-full max-w-md text-xs">
          <summary className="cursor-pointer select-none hover:text-foreground">
            Show details
          </summary>
          <pre className="mt-2 max-h-40 overflow-auto rounded-md border border-border bg-muted/40 p-3 text-left font-mono text-[11px] leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere] select-text">
            {message}
          </pre>
        </details>
      ) : null}
    </main>
  )
}

function browserAutomationInput(
  toolCall: AgentToolCall
): DesktopBrowserAutomationInput {
  const args = isRecord(toolCall.arguments) ? toolCall.arguments : {}
  if (toolCall.tool.name === 'browser_snapshot') {
    return { operation: 'snapshot' }
  }
  if (toolCall.tool.name === 'browser_screenshot') {
    return { operation: 'screenshot' }
  }
  if (
    toolCall.tool.name === 'browser_navigate' &&
    typeof args.url === 'string'
  ) {
    return { operation: 'navigate', url: args.url }
  }
  if (
    toolCall.tool.name === 'browser_click' &&
    typeof args.selector === 'string'
  ) {
    return { operation: 'click', selector: args.selector }
  }
  if (
    toolCall.tool.name === 'browser_fill' &&
    typeof args.selector === 'string' &&
    typeof args.value === 'string'
  ) {
    return {
      operation: 'fill',
      selector: args.selector,
      value: args.value,
    }
  }
  if (
    toolCall.tool.name === 'browser_keyboard' &&
    typeof args.key === 'string'
  ) {
    return { operation: 'keyboard', key: args.key }
  }
  if (toolCall.tool.name === 'browser_scroll') {
    return {
      operation: 'scroll',
      x: typeof args.x === 'number' ? args.x : 0,
      y: typeof args.y === 'number' ? args.y : 0,
    }
  }
  if (
    toolCall.tool.name === 'browser_read' &&
    (typeof args.selector === 'string' || args.selector == null)
  ) {
    return {
      operation: 'read',
      selector: typeof args.selector === 'string' ? args.selector : null,
    }
  }
  throw new Error(`Unsupported browser tool ${toolCall.tool.name}.`)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
