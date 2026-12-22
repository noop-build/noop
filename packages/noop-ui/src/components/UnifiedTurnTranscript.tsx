import {
  AlertTriangle,
  ChevronRight,
  CornerDownRight,
  RotateCcw,
} from 'lucide-react'
import { Fragment, useEffect, useState, type ReactNode } from 'react'
import type {
  AgentApproval,
  AgentItem,
  AgentTurn,
  AgentUserInput,
} from '../types'
import {
  ActivityGroup,
  AgentItemView,
  OpenedPullRequestsCard,
  ThinkingBlock,
  TurnDiffRollup,
  isActivityItem,
  isFailedItem,
  type AgentResponseActionPayload,
} from './AgentItemView'
import {
  buildTurnFoldLayout,
  describeTurnError,
  describeTurnWorkingStatus,
  extractToolCommandInfo,
  extractToolPlainOutput,
  extractReasoningHeader,
  extractTurnOpenedPullRequests,
  isActiveItem,
  isInterruptedItem,
  isEmptyStoppedTurn,
  isInterruptedTurnStatus,
  loadedSkills,
  summarizeTurnDiffs,
  unwrapLoginShellCommand,
  visibleTurnItems,
  withoutCitationMarkers,
  type ActivityItem,
  type TurnRenderSegment,
} from '../activity-model'
import { ApprovalCard, RuleApprovalMarker } from './ApprovalCard'
import { UserInputCard } from './UserInputCard'
import { Badge } from './ui/badge'
import { Button } from './ui/button'
import { TurnUsageAction } from './TurnUsageAction'
import { SkillIcon } from './SkillIcon'
import { cn } from '../lib/utils'
import { quietReplyIndex } from '../team-message'
import { splitInlineCode } from '../notice-model'

/** A shell command the agent ran, as `renderCommand` receives it. */
export type TranscriptCommand = {
  /** The command line, unwrapped from a login-shell `sh -lc '...'`. */
  command: string
  output: string
  status: 'running' | 'succeeded' | 'failed' | 'interrupted'
}

/**
 * What `renderCommand` shows for a command: `node`, then the standard row unless `replacesRow`.
 * A settled turn keeps `node` visible outside its fold, unless `foldsWhenSettled`: then it
 * shows inside the fold like the rest of the turn's work.
 */
export type TranscriptCommandView = { node: ReactNode; replacesRow: boolean; foldsWhenSettled?: boolean }

type RenderCommand = (command: TranscriptCommand) => TranscriptCommandView | null

/**
 * How a segment shows `renderCommand` views: `inline` with its rows; `only` the
 * views that stay visible outside a settled turn's fold; `without` those (inside
 * the expanded fold, where `only` already showed them), but with the views that
 * fold when settled.
 */
type CommandViews = 'inline' | 'only' | 'without'

/** A command execution or shell tool call as a TranscriptCommand; null for any other item. */
function transcriptCommand(item: ActivityItem): TranscriptCommand | null {
  let command: string
  let output: string
  if (item.type === 'commandExecution') {
    command = unwrapLoginShellCommand(item.command)
    output = item.output?.preview ?? ''
  } else if (item.type === 'toolCall') {
    const info = extractToolCommandInfo(item)
    if (info?.language !== 'bash') return null
    command = info.command
    output = extractToolPlainOutput(item)
  } else {
    return null
  }
  const status = isActiveItem(item)
    ? 'running'
    : isInterruptedItem(item)
      ? 'interrupted'
      : isFailedItem(item)
        ? 'failed'
        : 'succeeded'
  return { command, output, status }
}

export type UnifiedTurnTranscriptProps = {
  turns: readonly AgentTurn[]
  botName?: string
  approvals?: readonly AgentApproval[]
  /** Approvals answered by a Noop "always allow" rule, shown under their turn. */
  ruleApprovals?: readonly AgentApproval[]
  userInputs?: readonly AgentUserInput[]
  active?: boolean
  /** Shows a progress line with this label (and the elapsed time) while `active`. */
  progressLabel?: string
  /** Keeps a team member's quiet final reply visible; by default it is hidden. */
  showQuietReplies?: boolean
  busy?: boolean
  streamDisconnected?: boolean
  onSelectThread?: (threadId: string) => void
  /** Renders app-specific turn input. Return null for the standard user bubble. */
  renderUserMessage?: (text: string) => ReactNode
  /** Renders an app-specific view of a shell command (see TranscriptCommandView). Return null for the standard row. */
  renderCommand?: RenderCommand
  /** Host-provided actions attached to this turn, outside the activity fold. */
  renderTurnFooter?: (turn: AgentTurn) => ReactNode
  onRetryTurn?: (promptText: string) => void
  onForkResponse?: (payload: AgentResponseActionPayload) => void | Promise<void>
  onHandoffResponse?: (
    payload: AgentResponseActionPayload
  ) => void | Promise<void>
  onApproval?: (approval: AgentApproval, choiceId: string, message?: string) => void | Promise<void>
  onUserInput?: (
    request: AgentUserInput,
    answers: Record<string, string[]>
  ) => void | Promise<void>
  className?: string
  testId?: string
}

export function UnifiedTurnTranscript({
  turns: allTurns,
  botName,
  approvals = [],
  ruleApprovals = [],
  userInputs = [],
  active = false,
  progressLabel,
  showQuietReplies = false,
  busy = false,
  streamDisconnected = false,
  onSelectThread,
  renderUserMessage,
  renderCommand,
  renderTurnFooter,
  onRetryTurn,
  onForkResponse,
  onHandoffResponse,
  onApproval,
  onUserInput,
  className,
  testId = 'local-agent-turn',
}: UnifiedTurnTranscriptProps) {
  const turns = allTurns.filter((turn) => !isEmptyStoppedTurn(turn))
  return (
    <div
      className={cn(
        'ucu-root ucu:mx-auto ucu:w-[min(720px,calc(100%-48px))] ucu:space-y-10 ucu:pt-10 ucu:pb-8 ucu:@max-[32rem]/chat:space-y-5 ucu:@max-[32rem]/chat:py-4',
        className
      )}
      data-testid={testId}
    >
      {turns.map((turn, index) => {
        const quiet = showQuietReplies ? -1 : quietReplyIndex(turn.items)
        const markers = ruleApprovals.filter((approval) => approval.turnId === turn.turnId)
        return (
          <Fragment key={turn.turnId}>
            <ConversationTurn
              turn={quiet < 0 ? turn : { ...turn, items: turn.items.filter((_, index) => index !== quiet) }}
              botName={botName}
              isLatestTurn={index === turns.length - 1}
              onSelectThread={onSelectThread}
              renderUserMessage={renderUserMessage}
              renderCommand={renderCommand}
              onRetryTurn={onRetryTurn}
              onForkResponse={onForkResponse}
              onHandoffResponse={onHandoffResponse}
              busy={busy}
            />
            {renderTurnFooter?.(turn)}
            {markers.length > 0 ? (
              <div className="ucu:-mt-6 ucu:space-y-1">
                {markers.map((approval) => (
                  <RuleApprovalMarker key={approval.approvalId} approval={approval} />
                ))}
              </div>
            ) : null}
          </Fragment>
        )
      })}
      {active && progressLabel ? (
        <TurnProgress
          turn={[...turns]
            .reverse()
            .find((t) => ['accepted', 'queued', 'inProgress'].includes(t.status))}
          label={progressLabel}
        />
      ) : !active && turns.at(-1)?.status === 'completed' ? (
        <span className="ucu:sr-only" data-testid="local-agent-complete">
          Turn complete
        </span>
      ) : null}
      {onApproval
        ? approvals.map((approval) => {
            const enriched = enrichApprovalFromTurns(approval, turns)
            return (
              <ApprovalCard
                key={approval.approvalId}
                approval={enriched}
                disabled={busy}
                onRespond={(choiceId, message) => void onApproval(approval, choiceId, message)}
              />
            )
          })
        : null}
      {onUserInput
        ? userInputs.map((request) => (
            <UserInputCard
              key={request.inputRequestId}
              request={request}
              disabled={busy}
              onSubmit={(answers) => void onUserInput(request, answers)}
            />
          ))
        : null}
      {streamDisconnected ? (
        <p role="status" className="ucu:text-xs ucu:text-muted-foreground">
          Lost connection to the local runtime.
        </p>
      ) : null}
    </div>
  )
}

function enrichApprovalFromTurns(
  approval: AgentApproval,
  turns: readonly AgentTurn[]
): AgentApproval {
  if (
    approval.action.type !== 'fileChange' ||
    approval.action.changes.length > 0
  ) {
    return approval
  }
  for (let t = turns.length - 1; t >= 0; t -= 1) {
    const turn = turns[t]!
    for (const item of turn.items) {
      if (
        item.itemId === approval.itemId &&
        item.type === 'fileChange' &&
        item.changes.length > 0
      ) {
        return {
          ...approval,
          action: {
            ...approval.action,
            changes: item.changes,
          },
        }
      }
    }
  }
  return approval
}

function renderTurnSegment(
  segment: TurnRenderSegment,
  options: {
    turnId: string
    /** The turn's opening prompt; any later user message is a steer. */
    openingUserItemId?: string
    actionItemId?: string
    isLatestTurn: boolean
    usageAction: ReactNode
    busy?: boolean
    onSelectThread?: (threadId: string) => void
    renderUserMessage?: (text: string) => ReactNode
    renderCommand?: RenderCommand
    commandViews?: CommandViews
    onForkResponse?: (
      payload: AgentResponseActionPayload
    ) => void | Promise<void>
    onHandoffResponse?: (
      payload: AgentResponseActionPayload
    ) => void | Promise<void>
  }
) {
  const commandViews = options.commandViews ?? 'inline'
  if (segment.kind === 'item' && commandViews === 'only') return null
  if (segment.kind === 'activity') {
    // Commands the app renders itself split the group; the items between them stay grouped.
    const parts: ReactNode[] = []
    let run: ActivityItem[] = []
    const flush = () => {
      if (!run.length) return
      parts.push(
        <ActivityGroup
          key={run[0]!.itemId}
          items={run}
          intent={segment.intent}
          onSelectThread={options.onSelectThread}
        />
      )
      run = []
    }
    for (const item of segment.items) {
      const command = options.renderCommand ? transcriptCommand(item) : null
      const view = command ? options.renderCommand!(command) : null
      const showView =
        view && (commandViews === 'inline' || (commandViews === 'only') === !view.foldsWhenSettled)
      if (showView) {
        flush()
        parts.push(<Fragment key={`${item.itemId}:view`}>{view.node}</Fragment>)
      }
      if (commandViews === 'only') continue
      if (!view?.replacesRow) run.push(item)
    }
    flush()
    if (parts.length === 0) return null
    return parts.length === 1 ? parts[0] : <Fragment key={segment.items[0]!.itemId}>{parts}</Fragment>
  }
  if (segment.item.type === 'reasoning') {
    return (
      <ThinkingBlock
        key={segment.item.itemId}
        header={extractReasoningHeader(segment.item)}
      />
    )
  }
  const view = (
    <AgentItemView
      key={segment.item.itemId}
      item={segment.item}
      turnId={options.turnId}
      isLatestResponse={options.isLatestTurn && segment.item.itemId === options.actionItemId}
      turnAction={segment.item.itemId === options.actionItemId ? options.usageAction : undefined}
      busy={options.busy}
      renderUserMessage={options.renderUserMessage}
      onForkResponse={options.onForkResponse}
      onHandoffResponse={options.onHandoffResponse}
    />
  )
  if (
    segment.item.type === 'userMessage' &&
    segment.item.itemId !== options.openingUserItemId
  ) {
    return (
      <div key={segment.item.itemId} data-steer-message className="ucu:space-y-1">
        <div className="ucu:flex ucu:items-center ucu:justify-end ucu:gap-1 ucu:text-(length:--chat-text-xs) ucu:text-muted-foreground">
          <CornerDownRight className="ucu:size-3" aria-hidden="true" />
          <span>Steered</span>
        </div>
        {view}
      </div>
    )
  }
  return view
}

export function TurnWorkingStatusBar({
  turn,
  canFold,
  expanded,
  failedCount,
  onToggleExpanded,
}: {
  turn: AgentTurn
  canFold: boolean
  expanded: boolean
  failedCount: number
  onToggleExpanded: () => void
}) {
  const running = ['accepted', 'queued', 'inProgress'].includes(turn.status)
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!running) return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [running])

  const status = describeTurnWorkingStatus(turn, now)
  const baseClass =
    'ucu:flex ucu:min-h-8 ucu:w-full ucu:items-center ucu:gap-1.5 ucu:border-b ucu:border-border-subtle ucu:py-1 ucu:text-xs ucu:text-muted-foreground ucu:tabular-nums'

  if (!running && canFold) {
    return (
      <button
        type="button"
        data-testid="turn-status-toggle"
        data-turn-status-state="settled"
        aria-expanded={expanded}
        aria-label="Toggle turn details"
        onClick={onToggleExpanded}
        className={cn(
          baseClass,
          'ucu:cursor-pointer ucu:text-left ucu:transition-colors ucu:hover:text-foreground',
          turn.status === 'failed' && 'ucu:text-destructive'
        )}
      >
        <span
          className="ucu:font-medium"
          role="timer"
          aria-live="off"
          data-testid="agent-turn-duration"
        >
          {status.label}
        </span>
        {failedCount > 0 ? (
          <span className="ucu:text-destructive">· {failedCount} failed</span>
        ) : null}
        <ChevronRight
          aria-hidden="true"
          className={cn(
            'ucu:size-3.5 ucu:shrink-0 ucu:transition-transform ucu:motion-reduce:transition-none',
            expanded && 'ucu:rotate-90'
          )}
        />
      </button>
    )
  }

  return (
    <div
      role="status"
      data-testid="turn-status-bar"
      data-turn-status-state={running ? 'active' : 'settled'}
      className={cn(baseClass, turn.status === 'failed' && 'ucu:text-destructive')}
    >
      <span
        className="ucu:font-medium"
        role="timer"
        aria-live="off"
        data-testid="agent-turn-duration"
      >
        {status.label}
      </span>
      {running && status.liveActivityText ? (
        <span className="ucu:min-w-0 ucu:truncate ucu:text-faint">
          · {status.liveActivityText}
        </span>
      ) : null}
      {!running && failedCount > 0 ? (
        <span className="ucu:text-destructive">· {failedCount} failed</span>
      ) : null}
    </div>
  )
}

export function ConversationTurn({
  turn,
  botName,
  isLatestTurn = false,
  onSelectThread,
  renderUserMessage,
  renderCommand,
  onRetryTurn,
  onForkResponse,
  onHandoffResponse,
  busy = false,
}: {
  turn: AgentTurn
  botName?: string
  isLatestTurn?: boolean
  onSelectThread?: (threadId: string) => void
  renderUserMessage?: (text: string) => ReactNode
  renderCommand?: RenderCommand
  onRetryTurn?: (promptText: string) => void
  onForkResponse?: (payload: AgentResponseActionPayload) => void | Promise<void>
  onHandoffResponse?: (
    payload: AgentResponseActionPayload
  ) => void | Promise<void>
  busy?: boolean
}) {
  const [expanded, setExpanded] = useState(false)
  const running = ['accepted', 'queued', 'inProgress'].includes(turn.status)
  // A stopped turn is a quiet state, never an error, even if the harness
  // attached an error while tearing the turn down.
  const interrupted = isInterruptedTurnStatus(turn.status)
  const turnError = !running && !interrupted ? turn.error : undefined
  const errorPresentation = turnError ? describeTurnError(turnError) : null
  const items = (running ? turn.items : visibleTurnItems(turn)).map(
    withoutCitationMarkers
  )
  const skills = loadedSkills(items)
  const layout = buildTurnFoldLayout(items, {
    status: turn.status,
    hasTurnError: Boolean(turnError),
  })
  const failedCount = items.filter(isFailedItem).length
  const activityCount = items.filter(isActivityItem).length
  const turnDiffSummary = !running ? summarizeTurnDiffs(items) : null
  const openedPrs = !running ? extractTurnOpenedPullRequests(items) : []
  const hasAnyAssistantText = items.some(
    (item) => item.type === 'agentMessage' && item.text.trim().length > 0
  )
  const userPrompt = extractTurnUserPrompt(items)
  const lastAnswer = [...layout.visibleAfterFoldSegments].reverse().find(
    (segment) => segment.kind === 'item' && segment.item.type === 'agentMessage'
      && segment.item.phase !== 'commentary' && !isActiveItem(segment.item)
  )
  const actionItemId = lastAnswer?.kind === 'item' ? lastAnswer.item.itemId : undefined
  const usageAction = <TurnUsageAction turn={turn} />
  const openingUserSegment = layout.userSegments[0]
  const segmentOptions = {
    turnId: turn.turnId,
    openingUserItemId:
      openingUserSegment?.kind === 'item'
        ? openingUserSegment.item.itemId
        : undefined,
    actionItemId,
    isLatestTurn,
    usageAction,
    busy,
    onSelectThread,
    renderUserMessage,
    renderCommand,
    onForkResponse,
    onHandoffResponse,
  }
  // A settled turn shows its visible segments and, in transcript order, the
  // command views of the folded ones, so they stay visible outside the fold.
  const folded = new Set(layout.foldedSegments)
  const settledVisible = running
    ? []
    : layout.chronologicalWorkAndAnswer
        .map((seg) =>
          renderTurnSegment(
            seg,
            folded.has(seg) ? { ...segmentOptions, commandViews: 'only' } : segmentOptions
          )
        )
        .filter((node) => node != null)

  return (
    <section
      className="ucu-root ucu:space-y-5"
      data-testid="conversation-turn"
      data-turn-id={turn.turnId}
      data-status={turn.status}
    >
      {layout.userSegments.map((seg) => renderTurnSegment(seg, segmentOptions))}

      <TurnWorkingStatusBar
        turn={turn}
        canFold={layout.canFold}
        expanded={expanded}
        failedCount={failedCount}
        onToggleExpanded={() => setExpanded((prev) => !prev)}
      />

      {skills.length > 0 ? (
        <div className="ucu:flex ucu:flex-wrap ucu:items-center ucu:gap-1.5 ucu:text-xs ucu:text-muted-foreground" data-testid="turn-loaded-skills">
          <SkillIcon className="ucu:size-3.5 ucu:shrink-0 ucu:text-[var(--noop-thread-accent,var(--chat-accent))]" />
          {botName ? <span className="ucu:font-semibold ucu:text-foreground ucu:[overflow-wrap:anywhere]">{botName}</span> : null}
          <span>{botName ? 'loaded' : 'Loaded'} {skills.length === 1 ? 'skill' : 'skills'}</span>
          {skills.map((name) => (
            <code
              key={name}
              className="ucu:rounded-sm ucu:bg-[color-mix(in_srgb,var(--noop-thread-accent,var(--chat-accent))_10%,transparent)] ucu:px-1.5 ucu:py-0.5 ucu:text-foreground ucu:[overflow-wrap:anywhere]"
            >
              {name}
            </code>
          ))}
        </div>
      ) : null}

      {running ? (
        <div className="ucu:space-y-5">
          {layout.chronologicalWorkAndAnswer.map((seg) =>
            renderTurnSegment(seg, segmentOptions)
          )}
        </div>
      ) : (
        <>
          {layout.canFold && expanded ? (
            <div
              data-testid="turn-folded-details"
              className="ucu:space-y-2.5 ucu:border-l-2 ucu:border-border-subtle ucu:py-1 ucu:pl-3.5"
            >
              {layout.foldedSegments.map((seg) =>
                renderTurnSegment(seg, { ...segmentOptions, commandViews: 'without' })
              )}
            </div>
          ) : null}

          {settledVisible.length > 0 ? (
            <div className="ucu:space-y-5">{settledVisible}</div>
          ) : null}
        </>
      )}

      {!actionItemId && usageAction}

      {turnDiffSummary &&
      (turnDiffSummary.files.length > 1 || activityCount >= 1) ? (
        <TurnDiffRollup summary={turnDiffSummary} />
      ) : null}

      {openedPrs.length > 0 ? (
        <OpenedPullRequestsCard pullRequests={openedPrs} />
      ) : null}

      {turnError && errorPresentation ? (
        <div
          className="ucu:flex ucu:flex-wrap ucu:items-center ucu:justify-between ucu:gap-3 ucu:rounded-md ucu:border ucu:border-danger-border ucu:bg-danger-soft ucu:p-3 ucu:text-xs ucu:text-destructive"
          role="alert"
          data-testid="turn-failure-card"
        >
          <div className="ucu:space-y-0.5">
            <div className="ucu:flex ucu:items-center ucu:gap-1.5 ucu:font-semibold">
              <AlertTriangle size={14} aria-hidden="true" />
              <span>{errorPresentation.title}</span>
              {turnError.code === 'auth_required' ? (
                <Badge
                  variant="secondary"
                  className="ucu:rounded-sm ucu:px-1.5 ucu:py-0 ucu:text-xs ucu:font-normal"
                >
                  Sign-in required
                </Badge>
              ) : turnError.retryable ? (
                <Badge
                  variant="secondary"
                  className="ucu:rounded-sm ucu:px-1.5 ucu:py-0 ucu:text-xs ucu:font-normal"
                >
                  Retryable
                </Badge>
              ) : null}
            </div>
            <p>{errorPresentation.message}</p>
            {turnError.code === 'auth_required' ? (
              <p className="ucu:text-muted-foreground">
                Open Settings › Agents to sign in or add an API key.
              </p>
            ) : null}
            {errorPresentation.hint ? (
              <p className="ucu:text-muted-foreground">
                {splitInlineCode(errorPresentation.hint).map((segment, index) =>
                  segment.code ? (
                    <code key={index} className="ucu:rounded-[5px] ucu:bg-accent/70 ucu:px-1 ucu:py-px ucu:font-mono ucu:text-[0.92em]">
                      {segment.text}
                    </code>
                  ) : (
                    <span key={index}>{segment.text}</span>
                  )
                )}
              </p>
            ) : null}
          </div>
          {userPrompt && onRetryTurn ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              data-testid="turn-retry-button"
              disabled={busy}
              onClick={() => onRetryTurn(userPrompt)}
            >
              <RotateCcw size={13} aria-hidden="true" />
              Retry turn
            </Button>
          ) : null}
        </div>
      ) : null}

      {!running &&
      !hasAnyAssistantText &&
      !turnError &&
      (turn.status === 'failed' || interrupted) ? (
        <div className="ucu:flex ucu:items-center ucu:justify-between ucu:gap-2 ucu:text-xs ucu:text-muted-foreground">
          <p className="ucu:text-xs ucu:text-muted-foreground">
            {interrupted
              ? 'Interrupted before a final response.'
              : 'Turn stopped before a final response.'}
          </p>
          {userPrompt && onRetryTurn ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() => onRetryTurn(userPrompt)}
            >
              <RotateCcw size={13} aria-hidden="true" />
              Retry
            </Button>
          ) : null}
        </div>
      ) : null}
    </section>
  )
}

function extractTurnUserPrompt(items: AgentItem[]): string {
  const userMsg = items.find(
    (item): item is Extract<AgentItem, { type: 'userMessage' }> =>
      item.type === 'userMessage'
  )
  if (!userMsg) return ''
  return userMsg.content
    .filter(
      (p): p is Extract<(typeof userMsg.content)[number], { type: 'text' }> =>
        p.type === 'text'
    )
    .map((p) => p.text)
    .join('\n')
}

export function TurnProgress({
  turn,
  label,
}: {
  turn: AgentTurn | undefined
  label: string
}) {
  const startedAt = turn?.startedAt ? Date.parse(turn.startedAt) : NaN
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  const seconds = Number.isFinite(startedAt)
    ? Math.max(0, Math.floor((now - startedAt) / 1000))
    : null
  return (
    <div
      className="ucu:my-4 ucu:flex ucu:items-center ucu:gap-2.5 ucu:text-xs ucu:text-ink-secondary"
      data-testid="local-agent-progress"
      aria-live="polite"
    >
      <span className="ucu:inline-flex ucu:gap-1" aria-hidden="true">
        <span className="ucu:size-1.5 ucu:animate-pulse ucu:rounded-full ucu:bg-primary" />
        <span className="ucu:size-1.5 ucu:animate-pulse ucu:rounded-full ucu:bg-primary ucu:[animation-delay:150ms]" />
        <span className="ucu:size-1.5 ucu:animate-pulse ucu:rounded-full ucu:bg-primary ucu:[animation-delay:300ms]" />
      </span>
      <span>{label}</span>
      {seconds === null ? null : (
        <span className="ucu:tabular-nums ucu:text-muted-foreground">
          {seconds >= 60
            ? `${Math.floor(seconds / 60)}m ${seconds % 60}s`
            : `${seconds}s`}
        </span>
      )}
    </div>
  )
}
