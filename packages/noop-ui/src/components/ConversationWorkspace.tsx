import {
  ArrowRightLeft,
  GitFork,
  RotateCcw,
  SlidersHorizontal,
  Square,
  Workflow,
  X,
} from 'lucide-react'
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from 'react'
import {
  deriveWorkspaceAttentionSummary,
} from '../attention-summary'
import {
  codexProfileLabel,
  getHarnessModelChoices,
  type AgentHarnessId,
  type HarnessModelChoice,
} from '../catalog'
import type {
  AgentApproval,
  AgentThread,
  AgentUsage,
  AgentUserInput,
  AgentWarning,
} from '../types'
import type { UnifiedClaudeAccountSummary, UnifiedCodexAccountSummary, UnifiedOrchestrationWorkerSummary } from '../workspace-types'
import {
  COPILOT_NATIVE_SLASH_COMMANDS,
  DEFAULT_COMPOSER_SLASH_COMMANDS,
  GROK_NATIVE_SLASH_COMMANDS,
  deriveContextUsageSummary,
  resolveAutoApprovalChoiceId,
  type ComposerSlashCommandItem,
  type AgentChatPermissionMode,
  type ComposerAttachment,
  type ComposerContextUsageSummary,
  type ComposerFollowUpBehavior,
  type ComposerInteractionMode,
  type ComposerQueuedMessage,
} from '../composer-model'
import { isEmptyStoppedTurn } from '../activity-model'
import type { HarnessModelCatalogEntry } from '@noop-build/agent-runtime-contracts'
import {
  buildHarnessModelIndex,
  findCatalogModel,
  toComposerModelChoices,
} from '../harness-model-catalog'
import { LocalAgentIcon } from './LocalAgentIcon'
import { TurnRail } from './TurnRail'
import { ChatHostContext } from './ChatRoot'
import { desktopChatHost } from '../desktop-chat-files'
import { UnifiedTurnTranscript } from './UnifiedTurnTranscript'
import { WorkspaceAttentionCard } from './WorkspaceAttentionCard'
import {
  UnifiedChatComposer,
  type UnifiedChatComposerHandle,
  type UnifiedChatComposerProps,
  type UnifiedChatComposerSubmitPayload,
} from './composer/UnifiedChatComposer'
import { Alert, AlertDescription, AlertTitle } from './ui/alert'
import { Button } from './ui/button'
import {
  getChatAccent,
  type ChatAccentId,
} from '../lib/chat-accent'

const DEFAULT_EFFORT_OPTIONS = [
  { value: 'low', label: 'Low' },
  { value: 'medium', label: 'Medium' },
  { value: 'high', label: 'High' },
  { value: 'xhigh', label: 'Max', shortLabel: 'Max' },
] as const

type ReasoningEffortValue = (typeof DEFAULT_EFFORT_OPTIONS)[number]['value']

/** Agents whose CLI accepts a per-turn reasoning effort (low|medium|high|xhigh). */
const AGENTS_WITH_REASONING_EFFORT: ReadonlySet<AgentHarnessId> = new Set([
  'codex',
  'grok',
  'copilot',
])

/** Each CLI's own default, so an untouched picker does not change the agent's behaviour. */
const DEFAULT_EFFORT_BY_AGENT: Partial<Record<AgentHarnessId, string>> = {
  grok: 'high',
}

export function agentEffortOptions(agentId: AgentHarnessId) {
  return AGENTS_WITH_REASONING_EFFORT.has(agentId) ? DEFAULT_EFFORT_OPTIONS : null
}

const NATIVE_SLASH_COMMANDS_BY_AGENT: Partial<
  Record<AgentHarnessId, readonly ComposerSlashCommandItem[]>
> = {
  grok: GROK_NATIVE_SLASH_COMMANDS,
  copilot: COPILOT_NATIVE_SLASH_COMMANDS,
}

export type ConversationComposerRenderContext = {
  defaultComposerProps: UnifiedChatComposerProps
  active: boolean
  blocked: boolean
  busy: boolean
}

export type ConversationWorkspaceProps = {
  thread: AgentThread | null
  /** `'local'` (Desktop) or `'cloud'` (Web Sandbox) */
  executionEnvironment?: 'local' | 'cloud'
  activeAgentId: AgentHarnessId
  skills?: UnifiedChatComposerProps['skills']
  workers?: readonly UnifiedOrchestrationWorkerSummary[]
  onOpenOrchestration?: () => void
  onRequestHandoff?: (context: {
    fromTurnId?: string | null
    responseText?: string | null
  }) => void
  onSelectThread?: (threadId: string, projectId?: string) => void
  /** Renders app-specific turn input. Return null for the standard user bubble. */
  renderUserMessage?: (text: string) => ReactNode
  renderCommand?: import('./UnifiedTurnTranscript').UnifiedTurnTranscriptProps['renderCommand']
  renderTurnFooter?: import('./UnifiedTurnTranscript').UnifiedTurnTranscriptProps['renderTurnFooter']
  /** All open threads across workspaces for the empty-state waiting/activity summary */
  allThreads?: readonly AgentThread[]
  /** Optional resolver mapping a thread to its harness id */
  resolveThreadAgent?: (thread: AgentThread) => AgentHarnessId
  /** Uncommitted file count in the current git workspace */
  uncommittedFileCount?: number
  /** Optional callback when the user clicks "Continue uncommitted work" */
  onContinueUncommittedWork?: () => void
  approvals: AgentApproval[]
  /** Approvals answered by a Noop "always allow" command rule (transcript markers). */
  ruleApprovals?: AgentApproval[]
  userInputs: AgentUserInput[]
  usage?: AgentUsage | null
  operation: string | null
  error: string | null
  streamDisconnected?: boolean
  onSend: (
    text: string,
    mode?: 'default' | 'plan' | 'goal',
    extra?: {
      attachments?: readonly ComposerAttachment[]
      reasoningEffort?: 'none' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | null
    }
  ) => Promise<unknown>
  /** Resolves `false` when the steer did not land; the message is queued instead. */
  onSteer?: (
    text: string,
    attachments?: readonly ComposerAttachment[]
  ) => Promise<unknown>
  onInterrupt: () => Promise<void>
  onClearGoal: () => Promise<void>
  /** Omit when the host cannot fork threads; the Fork controls are then hidden. */
  onFork?: (options?: { fromTurnId?: string }) => Promise<unknown>
  /** Omit when the host has no close action; the Close button is then hidden. */
  onClose?: () => Promise<void>
  onReview?: () => Promise<void>
  onApproval: (approval: AgentApproval, choiceId: string, message?: string) => Promise<void>
  onUserInput: (
    request: AgentUserInput,
    answers: Record<string, string[]>
  ) => Promise<void>
  credentialRequired?: boolean
  credentialDriver?: AgentHarnessId
  onOpenSettings?: () => void
  models?: Array<{
    id: string
    displayName: string
    isDefault: boolean
  }>
  /** The active Claude account's CLI model list (used when the active agent is Claude). */
  claudeModels?: NonNullable<UnifiedClaudeAccountSummary['models']>
  /** Per-agent CLI model lists (opencode, grok, cursor, pi); rows carry the CLI's default marker. */
  agentModels?: Partial<Record<string, readonly HarnessModelChoice[]>>
  /** Desktop's cross-harness model catalog: provider groups, capability badges, context windows. */
  modelCatalog?: readonly HarnessModelCatalogEntry[]
  /** The effort each agent runs at when the user picks none (e.g. Noop's default-effort overlay); display only. */
  defaultReasoningEffortByAgent?: Partial<Record<string, string>>
  codexAccounts?: readonly UnifiedCodexAccountSummary[]
  claudeAccounts?: readonly UnifiedClaudeAccountSummary[]
  selectedModelId: string | null
  onSelectModel: (modelId: string) => void
  permissionMode?: AgentChatPermissionMode
  onPermissionModeChange?: (mode: AgentChatPermissionMode) => void
  followUpBehavior?: ComposerFollowUpBehavior
  /** Optional custom actions appended to the right side of the workspace header */
  headerActions?: ReactNode
  /** Optional escape hatch: omit the built-in opinionated UnifiedChatComposer */
  hideComposer?: boolean
  /** Embedded hosts can keep drafts with their native tabs and dictation. */
  draftState?: [string, React.Dispatch<React.SetStateAction<string>>]
  /** Optional custom composer renderer; receives `defaultComposerProps` so callers can wrap or replace it */
  renderComposer?: (ctx: ConversationComposerRenderContext) => ReactNode
  /** Per-thread accent driving the send button, active mic, and user bubble */
  accentColor?: ChatAccentId
  /** Optional identity shown in the header next to the title (e.g. the bot you are talking to) */
  headerIdentity?: ReactNode
  /** Overrides the header title (e.g. a title the user renamed the chat to). */
  headerTitle?: string
  /** Who the chat is with (e.g. a bot's name); the composer placeholder reads `Message <name>`. */
  messageTargetName?: string
  /** Optional content rendered at the end of the transcript (e.g. "Saved a memory" notes) */
  transcriptFooter?: ReactNode
  /** Optional content pinned directly above the composer (passed to the composer's `notices`) */
  composerNotices?: ReactNode
  /** Optional content rendered in the empty conversation state (e.g. a bot picker) */
  emptyStateExtra?: ReactNode
  /** Header status line before a chat starts. */
  emptyTitle?: string
  /** Keeps a team member's quiet final reply visible in the transcript; by default it is hidden. */
  showQuietReplies?: boolean
}

export function ConversationWorkspace({
  thread,
  executionEnvironment = 'local',
  activeAgentId,
  workers = [],
  onOpenOrchestration,
  onRequestHandoff,
  onSelectThread,
  renderUserMessage,
  renderCommand,
  renderTurnFooter,
  allThreads = [],
  resolveThreadAgent,
  uncommittedFileCount = 0,
  onContinueUncommittedWork,
  retryNotices = [],
  approvals,
  ruleApprovals,
  userInputs,
  usage = null,
  operation,
  error,
  streamDisconnected = false,
  skills,
  onSend,
  onSteer,
  onInterrupt,
  onClearGoal,
  onFork,
  onClose,
  onReview,
  onApproval,
  onUserInput,
  credentialRequired = false,
  credentialDriver = activeAgentId,
  onOpenSettings,
  models = [],
  claudeModels,
  agentModels,
  modelCatalog,
  defaultReasoningEffortByAgent,
  codexAccounts = [],
  claudeAccounts = [],
  selectedModelId,
  onSelectModel,
  permissionMode: controlledPermissionMode,
  onPermissionModeChange,
  followUpBehavior: preferredFollowUpBehavior = 'queue',
  headerActions,
  hideComposer = false,
  renderComposer,
  draftState,
  accentColor,
  headerIdentity,
  headerTitle,
  messageTargetName,
  transcriptFooter,
  composerNotices,
  emptyStateExtra,
  emptyTitle = 'Multi-agent workspace',
  showQuietReplies = false,
}: ConversationWorkspaceProps & {
  retryNotices?: AgentWarning[]
}) {
  const localDraft = useState('')
  const [draft, setDraft] = draftState ?? localDraft
  const [attachments, setAttachments] = useState<ComposerAttachment[]>([])
  const [mode, setMode] = useState<ComposerInteractionMode>('default')
  const [effortByAgent, setEffortByAgent] = useState<
    Partial<Record<AgentHarnessId, string>>
  >({})
  const [internalPermissionMode, setInternalPermissionMode] =
    useState<AgentChatPermissionMode>('ask')
  const permissionMode = controlledPermissionMode ?? internalPermissionMode
  const setPermissionMode = useCallback(
    (next: AgentChatPermissionMode) => {
      if (controlledPermissionMode === undefined) {
        setInternalPermissionMode(next)
      }
      onPermissionModeChange?.(next)
    },
    [controlledPermissionMode, onPermissionModeChange]
  )

  const [queuedMessages, setQueuedMessages] = useState<ComposerQueuedMessage[]>(
    []
  )
  const [queuePausedAfterStop, setQueuePausedAfterStop] = useState(false)
  const [editingQueuedId, setEditingQueuedId] = useState<string | null>(null)
  const autoApprovedIdsRef = useRef<Set<string>>(new Set())

  const scrollRef = useRef<HTMLDivElement | null>(null)
  const composerRef = useRef<UnifiedChatComposerHandle | null>(null)
  const followOutputRef = useRef(true)
  const chatHost = useMemo(() => desktopChatHost(), [])
  const lastScrollTopRef = useRef(0)

  const attentionSummary = useMemo(
    () =>
      deriveWorkspaceAttentionSummary({
        threads: allThreads,
        currentThreadId: thread?.threadId ?? null,
        workers,
        approvals,
        userInputs,
        uncommittedFileCount,
        defaultAgentId: activeAgentId,
        resolveThreadAgent,
      }),
    [
      activeAgentId,
      allThreads,
      approvals,
      resolveThreadAgent,
      thread?.threadId,
      uncommittedFileCount,
      userInputs,
      workers,
    ]
  )

  const handleContinueUncommittedWork = useCallback(() => {
    setDraft((prev) =>
      prev.trim()
        ? prev
        : 'Inspect the uncommitted changes in this workspace and continue from where we left off.'
    )
    onContinueUncommittedWork?.()
    window.requestAnimationFrame(() => {
      composerRef.current?.focus()
    })
  }, [onContinueUncommittedWork])

  const turns = thread?.turns?.data ?? []
  const active =
    turns.some((turn) =>
      ['accepted', 'queued', 'inProgress'].includes(turn.status)
    )

  // Live auto-approval driven by the composer's Permission Mode picker
  useEffect(() => {
    if (permissionMode === 'ask') return
    for (const approval of approvals) {
      if (autoApprovedIdsRef.current.has(approval.approvalId)) continue
      const choiceId = resolveAutoApprovalChoiceId(approval, permissionMode)
      if (choiceId) {
        autoApprovedIdsRef.current.add(approval.approvalId)
        void onApproval(approval, choiceId)
      }
    }
  }, [approvals, onApproval, permissionMode])

  const visibleApprovals = useMemo(
    () =>
      approvals.filter(
        (a) => !autoApprovedIdsRef.current.has(a.approvalId)
      ),
    [approvals]
  )

  const responseBlocked =
    visibleApprovals.length > 0 || userInputs.length > 0
  const blocked = responseBlocked || credentialRequired
  const busy = operation !== null

  // Every live member counts, idle ones (reported as completed) included.
  const liveWorkers = workers.filter(
    (w) => w.status !== 'stopped' && w.status !== 'failed'
  )

  const modelChoices = useMemo(
    () =>
      getHarnessModelChoices(activeAgentId, {
        codexModels: models,
        claudeModels,
        agentModels,
      }),
    [activeAgentId, agentModels, claudeModels, models]
  )
  const modelIndex = useMemo(
    () => buildHarnessModelIndex(modelCatalog ?? []),
    [modelCatalog]
  )
  const composerModelChoices = useMemo(
    () => toComposerModelChoices(activeAgentId, modelChoices, modelIndex),
    [activeAgentId, modelChoices, modelIndex]
  )
  const effortOptions = agentEffortOptions(activeAgentId)
  // Shown in the picker; only an explicit pick is sent. Without one: the
  // effort the harness reports for this thread, else the agent's default
  // (Noop's overlay, else its config) for a chat that has not started.
  const reasoningEffort =
    effortByAgent[activeAgentId] ??
    thread?.reasoningEffort ??
    defaultReasoningEffortByAgent?.[activeAgentId] ??
    DEFAULT_EFFORT_BY_AGENT[activeAgentId] ??
    'medium'
  const pickedReasoningEffort = effortOptions
    ? ((effortByAgent[activeAgentId] ?? null) as ReasoningEffortValue | null)
    : null
  const setReasoningEffort = useCallback(
    (effort: string) =>
      setEffortByAgent((current) => ({ ...current, [activeAgentId]: effort })),
    [activeAgentId]
  )
  const slashCommands = useMemo(
    () => [
      ...DEFAULT_COMPOSER_SLASH_COMMANDS,
      ...(NATIVE_SLASH_COMMANDS_BY_AGENT[activeAgentId] ?? []),
    ],
    [activeAgentId]
  )

  // Auto-dispatch head queued message when turn settles (unless paused after Stop)
  useEffect(() => {
    if (
      active ||
      busy ||
      blocked ||
      queuePausedAfterStop ||
      queuedMessages.length === 0
    ) {
      return
    }
    const [head, ...rest] = queuedMessages
    if (!head) return
    setQueuedMessages(rest)
    void onSend(head.text, mode, {
      attachments: head.attachments,
      reasoningEffort: pickedReasoningEffort,
    })
  }, [
    active,
    blocked,
    busy,
    mode,
    onSend,
    pickedReasoningEffort,
    queuePausedAfterStop,
    queuedMessages,
  ])

  // `error` is a dep because its banner above the composer shortens the viewport.
  useEffect(() => {
    const viewport = scrollRef.current
    if (!viewport || !followOutputRef.current) return
    viewport.scrollTop = viewport.scrollHeight
  }, [visibleApprovals.length, turns, userInputs.length, streamDisconnected, error, renderTurnFooter])

  useEffect(() => {
    followOutputRef.current = true
    const viewport = scrollRef.current
    if (viewport) viewport.scrollTop = viewport.scrollHeight
  }, [thread?.threadId])

  useEffect(() => {
    const viewport = scrollRef.current
    if (!viewport) return
    // resize-perf: one scroll write per resize delivery, only when following the latest
    // message. The phone keyboard and multiline composer both change this viewport.
    const observer = new ResizeObserver(() => {
      if (followOutputRef.current) viewport.scrollTop = viewport.scrollHeight
    })
    observer.observe(viewport)
    return () => observer.disconnect()
  }, [])

  const contextUsage = useMemo<ComposerContextUsageSummary | null>(
    () =>
      deriveContextUsageSummary({
        usage,
        turns,
        modelRef: selectedModelId ?? thread?.modelRef ?? activeAgentId,
        contextWindow:
          findCatalogModel(
            modelIndex,
            activeAgentId,
            selectedModelId ?? thread?.modelRef
          )?.capabilities.contextWindow ?? null,
        showZeroWhenEmpty: true,
      }),
    [activeAgentId, modelIndex, selectedModelId, thread?.modelRef, turns, usage]
  )

  // A thread whose agent cannot steer always queues follow-ups.
  const followUpBehavior: ComposerFollowUpBehavior = onSteer
    ? preferredFollowUpBehavior
    : 'queue'

  const handleComposerSubmit = useCallback(
    async (payload: UnifiedChatComposerSubmitPayload) => {
      if (blocked) return
      setQueuePausedAfterStop(false)
      const effectiveFollowUp = payload.alternate
        ? followUpBehavior === 'queue'
          ? 'steer'
          : 'queue'
        : followUpBehavior

      if (active) {
        // A steer can miss: the turn may end before it lands. Queue the
        // message then, so it still runs once the turn settles.
        if (
          effectiveFollowUp === 'steer' &&
          onSteer &&
          (await onSteer(payload.text, payload.attachments)) !== false
        ) {
          return
        }
        setQueuedMessages((prev) => [
          ...prev,
          {
            id: crypto.randomUUID(),
            text: payload.text,
            attachments: payload.attachments,
          },
        ])
        return
      }

      if (busy) return
      return onSend(payload.text, payload.interactionMode, {
        attachments: payload.attachments,
        reasoningEffort: pickedReasoningEffort,
      })
    },
    [active, blocked, busy, followUpBehavior, onSend, onSteer, pickedReasoningEffort]
  )

  const handleStop = useCallback(async () => {
    if (queuedMessages.length > 0) {
      setQueuePausedAfterStop(true)
    }
    await onInterrupt()
  }, [onInterrupt, queuedMessages.length])

  const handleSendQueuedNow = useCallback(
    (id: string) => {
      const target = queuedMessages.find((m) => m.id === id)
      if (!target) return
      setQueuedMessages((prev) => prev.filter((m) => m.id !== id))
      setQueuePausedAfterStop(false)
      if (active && onSteer) {
        void onSteer(target.text, target.attachments).then((ok) => {
          if (ok === false) setQueuedMessages((prev) => [target, ...prev])
        })
      } else {
        void onSend(target.text, mode, {
          attachments: target.attachments,
          reasoningEffort: pickedReasoningEffort,
        })
      }
    },
    [active, mode, onSend, onSteer, pickedReasoningEffort, queuedMessages]
  )

  const retryTurn = (turnPrompt: string) => {
    if (!turnPrompt.trim() || busy || blocked) return
    void onSend(turnPrompt, mode)
  }

  const defaultComposerProps: UnifiedChatComposerProps = {
    variant: 'embedded',
    value: draft,
    onValueChange: setDraft,
    attachments,
    onAttachmentsChange: setAttachments,
    agentId: activeAgentId,
    ...(messageTargetName ? { messageTargetName } : {}),
    models: composerModelChoices,
    selectedModelId,
    onModelChange: onSelectModel,
    reasoningEffort: effortOptions ? reasoningEffort : null,
    reasoningOptions: effortOptions ? [...effortOptions] : [],
    onReasoningEffortChange: effortOptions ? setReasoningEffort : undefined,
    slashCommands,
    skills,
    permissionMode,
    onPermissionModeChange: setPermissionMode,
    interactionMode: mode,
    onInteractionModeChange: setMode,
    supportsGoalMode: activeAgentId === 'codex',
    contextUsage,
    notices: composerNotices,
    disabled: blocked,
    sendBlockedReason: credentialRequired
      ? `Configure ${activeAgentId} credentials in Settings first`
      : responseBlocked
        ? 'Respond to the pending approval or question above'
        : null,
    isWorking: active,
    isStopping: operation === 'interrupting',
    canStop: active && !busy,
    followUpBehavior,
    offersFollowUpChoice: Boolean(onSteer),
    onSubmit: handleComposerSubmit,
    onStop: () => void handleStop(),
    queuedMessages,
    onSendQueuedNow: handleSendQueuedNow,
    queueSteerDisabled: !onSteer,
    onRemoveQueued: (id) =>
      setQueuedMessages((prev) => prev.filter((m) => m.id !== id)),
    onReorderQueued: (orderedIds) =>
      setQueuedMessages((prev) => {
        const byId = new Map(prev.map((m) => [m.id, m]))
        const ordered = orderedIds.flatMap((id) => byId.get(id) ?? [])
        const ids = new Set(orderedIds)
        return [...ordered, ...prev.filter((m) => !ids.has(m.id))]
      }),
    onEditQueued: (item) => {
      setDraft(item.text)
      setAttachments(item.attachments ?? [])
      setEditingQueuedId(item.id)
      setQueuedMessages((prev) => prev.filter((m) => m.id !== item.id))
    },
    editSession: editingQueuedId
      ? {
          canSave: draft.trim().length > 0 || attachments.length > 0,
          onSave: () => {
            const savedText = draft.trim()
            if (savedText || attachments.length > 0) {
              setQueuedMessages((prev) => [
                { id: editingQueuedId, text: draft, attachments },
                ...prev,
              ])
            }
            setDraft('')
            setAttachments([])
            setEditingQueuedId(null)
          },
          onCancel: () => {
            setDraft('')
            setAttachments([])
            setEditingQueuedId(null)
          },
        }
      : undefined,
    dataTestId: 'desktop-composer-card',
    textareaTestId: 'local-agent-prompt',
    submitTestId: 'local-agent-submit',
    stopTestId: 'prompt-stop',
  }

  return (
    <main
      className="ucu:@container/chat ucu:flex ucu:min-h-0 ucu:min-w-0 ucu:flex-col ucu:bg-background"
      data-testid="desktop-agent-workspace"
      style={accentColor ? chatAccentStyle(accentColor) : undefined}
    >
      {/* Not a ChatRoot: that would portal menus and dialogs into this pane, where a host can clip them. */}
      <ChatHostContext.Provider value={chatHost ?? null}>
      <div className="ucu-root ucu:contents">
      {/* Narrow headers drop detail in this order (container queries on the
          header width): the status line's account text, the status line, the
          account selector's label. Title and bot name keep
          a readable minimum. */}
      <header className="ucu:@container/header app-drag ucu:flex ucu:h-11 ucu:shrink-0 ucu:items-center ucu:justify-between ucu:gap-3 ucu:border-b ucu:border-border-subtle ucu:px-5">
        <div className="ucu:flex ucu:min-w-0 ucu:flex-1 ucu:items-center ucu:gap-2 ucu:overflow-hidden">
          {/* No thread means no agent yet: a default-driver icon here reads as an existing chat. */}
          {thread ? <LocalAgentIcon agentId={activeAgentId} size={18} /> : null}
          {thread || headerTitle ? (
            <h1 className="ucu:m-0 ucu:min-w-16 ucu:shrink-[10] ucu:truncate ucu:text-[13.5px] ucu:font-semibold ucu:tracking-tight ucu:text-foreground">
              {headerTitle ?? threadTitle(thread, executionEnvironment)}
            </h1>
          ) : null}
          {headerIdentity ? (
            <div className="app-no-drag ucu:flex ucu:min-w-0 ucu:shrink ucu:items-center ucu:gap-1.5">
              {headerIdentity}
            </div>
          ) : null}
          <div className="ucu:flex ucu:min-w-0 ucu:shrink-[3] ucu:items-center ucu:gap-1 ucu:overflow-hidden ucu:text-[11px] ucu:whitespace-nowrap ucu:text-muted-foreground ucu:@max-[48rem]/header:hidden">
            {thread || headerTitle ? <span aria-hidden="true">·</span> : null}
            <span className="ucu:truncate">
              {thread
                ? threadStatus(thread, executionEnvironment)
                : emptyTitle}
            </span>
            {thread?.accountRef ? (
              <span className="ucu:min-w-0 ucu:truncate ucu:@max-[56rem]/header:hidden" data-testid="desktop-thread-account">
                (
                {accountLabel(
                  thread.accountRef,
                  codexAccounts,
                  claudeAccounts
                )}
                )
              </span>
            ) : null}
          </div>
        </div>
        <div className="app-no-drag ucu:flex ucu:shrink-0 ucu:items-center ucu:gap-1">
          {liveWorkers.length > 0 && onOpenOrchestration ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              data-testid="conversation-crew-pill"
              onClick={onOpenOrchestration}
            >
              <Workflow size={14} aria-hidden="true" />
              {`${liveWorkers.length} member${liveWorkers.length === 1 ? '' : 's'}`}
            </Button>
          ) : null}
          {active ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="ucu:text-muted-foreground ucu:hover:bg-danger-soft ucu:hover:text-destructive"
              data-testid="desktop-interrupt"
              disabled={busy}
              onClick={() => void handleStop()}
            >
              <Square size={13} fill="currentColor" aria-hidden="true" />
              Stop
            </Button>
          ) : null}
          {onRequestHandoff ? (
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label="Hand off to child agent"
              title="Hand off to child agent"
              disabled={!thread || busy}
              onClick={() =>
                onRequestHandoff({ fromTurnId: null, responseText: null })
              }
            >
              <ArrowRightLeft size={15} aria-hidden="true" />
            </Button>
          ) : null}
          {onFork ? (
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label="Fork thread (new sibling)"
              title="Fork thread (new sibling)"
              disabled={!thread || busy}
              onClick={() => void onFork()}
            >
              <GitFork size={16} aria-hidden="true" />
            </Button>
          ) : null}
          {onReview ? (
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label="Review changes"
              title="Review changes"
              disabled={!thread || busy}
              onClick={() => void onReview()}
            >
              <SlidersHorizontal size={16} aria-hidden="true" />
            </Button>
          ) : null}
          {onClose ? (
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label="Close thread"
              title="Close thread"
              disabled={!thread || active || busy}
              onClick={() => void onClose()}
            >
              <X size={17} aria-hidden="true" />
            </Button>
          ) : null}
          {headerActions}
        </div>
      </header>

      {thread?.goal ? (
        <div
          className="ucu:flex ucu:shrink-0 ucu:items-center ucu:justify-between ucu:gap-3.5 ucu:border-b ucu:bg-muted ucu:px-6 ucu:py-2.5"
          data-testid="desktop-thread-goal"
        >
          <div className="ucu:grid ucu:min-w-0 ucu:gap-0.5">
            <strong className="ucu:text-[11px] ucu:font-semibold ucu:text-coral-strong">
              Goal ({thread.goal.status})
            </strong>
            <span className="ucu:truncate ucu:text-xs ucu:text-ink-secondary">
              {thread.goal.objective}
            </span>
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={() => void onClearGoal()}
          >
            Clear goal
          </Button>
        </div>
      ) : null}

      {retryNotices.length > 0 ? (
        <div
          className="ucu:flex ucu:shrink-0 ucu:items-center ucu:justify-between ucu:gap-4 ucu:border-b ucu:bg-card ucu:px-6 ucu:py-2.5 ucu:text-xs"
          role="status"
          data-testid="provider-retry-notice"
        >
          <span className="ucu:inline-flex ucu:items-center ucu:gap-1.5">
            <RotateCcw size={13} aria-hidden="true" />
            {retryNotices.at(-1)!.message}
          </span>
        </div>
      ) : null}

      <div className="ucu:relative ucu:flex ucu:min-h-0 ucu:min-w-0 ucu:flex-1 ucu:flex-col">
        <div
          className="ucu:min-h-0 ucu:min-w-0 ucu:flex-1 ucu:overflow-x-hidden ucu:overflow-y-auto ucu:overscroll-contain"
          ref={scrollRef}
          onScroll={(event) => {
            const viewport = event.currentTarget
            // Only an upward scroll stops following. A scroll event can be
            // dispatched after content below grew (e.g. the lost-connection
            // line) but before the follow effect ran; that is not the user
            // leaving the bottom.
            if (
              viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight <
              80
            ) {
              followOutputRef.current = true
            } else if (viewport.scrollTop < lastScrollTopRef.current) {
              followOutputRef.current = false
            }
            lastScrollTopRef.current = viewport.scrollTop
          }}
        >
          {!thread || turns.length === 0 ? (
            <section
              className="ucu:mx-auto ucu:flex ucu:min-h-full ucu:w-full ucu:max-w-[640px] ucu:flex-col ucu:items-center ucu:justify-center ucu:px-6 ucu:py-10 ucu:text-center"
              data-testid="conversation-empty-state"
            >
              {emptyStateExtra}

              <WorkspaceAttentionCard
                summary={attentionSummary}
                onSelectSession={(session) =>
                  onSelectThread?.(session.threadId, session.projectId)
                }
                onContinueUncommittedWork={handleContinueUncommittedWork}
                className="ucu:mt-6 ucu:w-full ucu:max-w-[400px]"
              />
            </section>
          ) : (
            // As wide as the pane, scrollbar included, so the column lines up with the composer.
            <div className="ucu:w-[100cqw]">
              <UnifiedTurnTranscript
                turns={turns}
                botName={messageTargetName}
                approvals={visibleApprovals}
                ruleApprovals={ruleApprovals}
                userInputs={userInputs}
                active={active}
                busy={busy}
                streamDisconnected={streamDisconnected}
                onSelectThread={onSelectThread}
                renderUserMessage={renderUserMessage}
                renderCommand={renderCommand}
                renderTurnFooter={renderTurnFooter}
                onRetryTurn={retryTurn}
                onForkResponse={
                  onFork
                    ? ({ turnId }) => void onFork({ fromTurnId: turnId })
                    : undefined
                }
                onHandoffResponse={
                  onRequestHandoff
                    ? ({ turnId, text }) =>
                        onRequestHandoff({ fromTurnId: turnId, responseText: text })
                    : undefined
                }
                onApproval={onApproval}
                onUserInput={onUserInput}
                showQuietReplies={showQuietReplies}
              />
              {transcriptFooter}
            </div>
          )}
        </div>
        {thread ? (
          <TurnRail
            key={thread.threadId}
            threadId={thread.threadId}
            turns={turns}
            viewportRef={scrollRef}
            onNavigate={() => {
              followOutputRef.current = false
            }}
          />
        ) : null}
      </div>

      {error ? (
        <div className="ucu:mx-auto ucu:mb-2 ucu:w-[min(720px,calc(100%-32px))] ucu:shrink-0">
          <Alert variant="destructive">
            <AlertDescription className="ucu:wrap-anywhere">{error}</AlertDescription>
          </Alert>
        </div>
      ) : null}

      {credentialRequired ? (
        <div className="ucu:mx-auto ucu:mb-2.5 ucu:w-[min(720px,calc(100%-32px))] ucu:shrink-0">
          <Alert
            variant="warning"
            data-testid={`desktop-${credentialDriver}-turn-blocked`}
            className="ucu:flex ucu:flex-wrap ucu:items-center ucu:justify-between ucu:gap-4 ucu:px-4 ucu:py-3"
          >
            <div className="ucu:grid ucu:gap-1">
              <AlertTitle className="ucu:col-start-1 ucu:text-xs">
                {credentialDriver === 'codex'
                  ? 'Sign in to Codex.'
                  : credentialDriver === 'claude'
                    ? 'Sign in to Claude Code.'
                    : 'Sign in to Noop.'}
              </AlertTitle>
              <AlertDescription className="ucu:col-start-1 ucu:max-w-[620px] ucu:text-[11px]">
                {credentialDriver === 'codex'
                  ? 'Run `codex login` in a terminal to use your own Codex account, then choose Check again in Settings.'
                  : credentialDriver === 'claude'
                    ? 'Sign in with Claude or add an Anthropic API key in Settings.'
                    : 'Sign in to Noop in Settings to run Cloud Sandbox agents.'}
              </AlertDescription>
            </div>
            {onOpenSettings ? (
              <Button type="button" size="sm" variant="outline" onClick={onOpenSettings}>
                Open Settings
              </Button>
            ) : null}
          </Alert>
        </div>
      ) : null}

      {hideComposer ? null : (
        <footer className="ucu:mx-auto ucu:w-[min(720px,calc(100%-32px))] ucu:shrink-0 ucu:pb-2.5">
          {renderComposer ? (
            renderComposer({
              defaultComposerProps,
              active,
              blocked,
              busy,
            })
          ) : (
            <UnifiedChatComposer ref={composerRef} {...defaultComposerProps} />
          )}
        </footer>
      )}
      </div>
      </ChatHostContext.Provider>
    </main>
  )
}

function accountLabel(
  accountRef: string,
  codexAccounts: readonly UnifiedCodexAccountSummary[],
  claudeAccounts: readonly UnifiedClaudeAccountSummary[]
) {
  if (accountRef.startsWith('claude:')) {
    const id = accountRef.slice('claude:'.length)
    const found = claudeAccounts.find((a) => a.accountRef === id)
    return found?.label ?? found?.email ?? 'Claude CLI'
  }
  if (accountRef === 'opencode:copilot' || accountRef.startsWith('copilot:')) {
    return 'GitHub Copilot'
  }
  if (accountRef.startsWith('agent:')) return accountRef.slice('agent:'.length)
  const account = codexAccounts.find((item) => item.accountRef === accountRef)
  return account ? codexProfileLabel(account) : accountRef
}

function threadTitle(
  thread: AgentThread | null,
  executionEnvironment: 'local' | 'cloud'
) {
  if (!thread) {
    // A local chat always belongs to a bot; with none selected the title is empty.
    return executionEnvironment === 'cloud' ? 'Cloud sandbox workspace' : ''
  }
  return thread.title?.trim() || thread.preview.trim() || 'New thread'
}

function threadStatus(
  thread: AgentThread,
  executionEnvironment: 'local' | 'cloud'
) {
  if (thread.status.blockers.includes('approval')) return 'Approval required'
  if (thread.status.blockers.includes('userInput')) return 'Input required'
  if (thread.status.state === 'active') {
    return executionEnvironment === 'cloud'
      ? 'Running in cloud sandbox'
      : 'Running locally'
  }
  if (thread.status.state === 'systemError') return 'Needs attention'
  const lastTurn = thread.turns?.data
    .filter((turn) => !isEmptyStoppedTurn(turn))
    .at(-1)
  if (lastTurn?.status === 'failed') return 'Failed'
  if (lastTurn?.status === 'interrupted') return 'Interrupted'
  if (lastTurn?.status === 'cancelled') return 'Cancelled'
  if (lastTurn?.status === 'completed') return 'Completed'
  return 'Ready'
}

function chatAccentStyle(id: ChatAccentId): CSSProperties {
  const accent = getChatAccent(id)
  return {
    // Thread colors tint only the composer's primary action and the user bubble.
    '--noop-thread-accent': accent.accent,
    '--noop-thread-accent-fg': '#fff',
    '--chat-bubble': accent.bubble,
    '--chat-bubble-fg': '#fff',
  } as CSSProperties
}
