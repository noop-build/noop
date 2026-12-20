import {
  ArrowRightLeft,
  Bot,
  BrainIcon,
  Check,
  ChevronRight,
  Circle,
  CircleCheck,
  CircleDot,
  Copy,
  Eye,
  FileMinus2,
  FilePen,
  FilePlus2,
  Folder,
  GitFork,
  GitPullRequest,
  Globe,
  Image as ImageIcon,
  ListChecks,
  MessageSquareMore,
  Pencil,
  Plug,
  RotateCcw,
  Search,
  SquareTerminal,
  ThumbsDown,
  ThumbsUp,
  Wrench,
} from 'lucide-react'
import { desktopChatFiles } from '../desktop-chat-files'
import { useEffect, useState, type ReactNode } from 'react'
import type { BundledLanguage } from 'shiki'
import {
  CodeBlock,
  CodeBlockCopyButton,
} from './ai-elements/code-block'
import {
  Message,
  MessageAction,
  MessageActions,
  MessageContent,
  MessageResponse,
} from './ai-elements/message'
import { Shimmer } from './ai-elements/shimmer'
import {
  Tool,
  ToolContent,
  ToolHeader,
  ToolInput,
  ToolOutput,
  type ToolDisplayState,
} from './ai-elements/tool'
import { Badge } from './ui/badge'
import { Button } from './ui/button'
import { Card } from './ui/card'
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from './ui/collapsible'
import { cn } from '../lib/utils'
import type { AgentItem } from '../types'
import {
  buildActivityRunSentence,
  classifyActivityCategory,
  describeActivityItem,
  extractNormalizedEditFiles,
  extractNormalizedTaskList,
  extractToolCommandDescription,
  extractToolCommandInfo,
  extractToolPlainOutput,
  extractViewedImagePaths,
  extractWebSearchHits,
  formatDuration,
  formatEditFilePatchCopy,
  isActiveItem,
  isActivityItem,
  isFailedItem,
  isInterruptedItem,
  unwrapLoginShellCommand,
  type ActivityItem,
  type NormalizedDiffLine,
  type NormalizedEditFile,
  type NormalizedTaskList,
  type OpenedPullRequest,
  type SemanticActivityCategory,
  type TurnDiffSummary,
} from '../activity-model'

export {
  classifyActivityCategory,
  formatDuration,
  isActivityItem,
  isFailedItem,
  type ActivityItem,
  type SemanticActivityCategory,
}

export type AgentResponseActionPayload = {
  turnId: string
  itemId: string
  text: string
}

export function AgentItemView({
  item,
  turnId,
  isLatestResponse = false,
  busy = false,
  onForkResponse,
  onHandoffResponse,
  onFeedbackResponse,
  turnAction,
  renderUserMessage,
}: {
  item: Extract<AgentItem, { type: 'userMessage' | 'agentMessage' | 'plan' }>
  /** Renders app-specific turn input. Return null for the standard user bubble. */
  renderUserMessage?: (text: string) => ReactNode
  turnId?: string
  isLatestResponse?: boolean
  busy?: boolean
  onForkResponse?: (payload: AgentResponseActionPayload) => void | Promise<void>
  onHandoffResponse?: (
    payload: AgentResponseActionPayload
  ) => void | Promise<void>
  turnAction?: ReactNode
  onFeedbackResponse?: (
    payload: AgentResponseActionPayload & { rating: 'up' | 'down' | null }
  ) => void
}) {
  switch (item.type) {
    case 'userMessage': {
      const customMessage = renderUserMessage?.(inputText(item.content))
      if (customMessage != null) return customMessage
      const images = userMessageImages(item.content)
      return (
        <Message
          from="user"
          className="min-w-0"
          data-testid="local-agent-user-message"
        >
          <MessageContent
            className="whitespace-pre-wrap"
            data-testid="conversation-message-user"
          >
            {images.length > 0 ? (
              <div className="mb-2 flex flex-wrap gap-2">
                {images.map((img) => (
                  <img
                    key={img.src}
                    src={img.src}
                    alt={img.alt}
                    className="max-h-36 rounded-md border border-border-subtle object-contain"
                  />
                ))}
              </div>
            ) : null}
            {inputText(item.content)}
          </MessageContent>
          <MessageActions className="ml-auto opacity-0 transition-opacity group-hover:opacity-100">
            <CopyAction text={inputText(item.content)} label="Copy message" />
          </MessageActions>
        </Message>
      )
    }
    case 'agentMessage':
      return (
        <Message
          from="assistant"
          className="min-w-0 max-w-full"
          data-testid="local-agent-response"
          data-phase={item.phase}
        >
          <MessageContent
            className="w-full"
            data-testid={
              item.phase === 'commentary' ? undefined : 'assistant-final-answer'
            }
          >
            <MessageResponse isAnimating={isActiveItem(item)}>
              {item.text}
            </MessageResponse>
          </MessageContent>
          {item.phase === 'commentary' || isActiveItem(item) ? null : (
            <AssistantHoverActionBar
              turnId={turnId ?? item.turnId}
              itemId={item.itemId}
              text={item.text}
              isLatestResponse={isLatestResponse}
              busy={busy}
              onForkResponse={onForkResponse}
              onHandoffResponse={onHandoffResponse}
              turnAction={turnAction}
              onFeedbackResponse={onFeedbackResponse}
            />
          )}
        </Message>
      )
    case 'plan':
      return (
        <Card className="gap-3 p-4">
          <div className="flex items-center gap-2 text-xs font-semibold text-foreground">
            <ListChecks size={15} aria-hidden="true" className="text-muted-foreground" />
            <strong>Execution plan</strong>
            {item.steps.length > 0 ? (
              <span className="ml-auto font-normal text-muted-foreground tabular-nums">
                {item.steps.filter((s) => s.status === 'completed').length}/
                {item.steps.length}
              </span>
            ) : null}
          </div>
          {item.text ? (
            <MessageResponse
              className="text-sm text-ink-secondary"
              isAnimating={isActiveItem(item)}
            >
              {item.text}
            </MessageResponse>
          ) : null}
          {item.steps.length > 0 ? (
            <ol className="m-0 grid list-none gap-2 p-0">
              {item.steps.map((step) => (
                <li
                  key={step.stepId}
                  data-status={step.status}
                  className="grid grid-cols-[18px_minmax(0,1fr)] items-center gap-2 text-xs text-ink-secondary"
                >
                  <span
                    className={cn(
                      'grid size-[18px] place-items-center rounded-full border border-faint',
                      step.status === 'completed' &&
                        'border-success bg-success-soft text-success',
                      step.status === 'inProgress' &&
                        'border-primary bg-primary shadow-[inset_0_0_0_3.5px_var(--bg-raised)]'
                    )}
                  >
                    {step.status === 'completed' ? (
                      <Check size={11} aria-hidden="true" />
                    ) : null}
                  </span>
                  <span
                    className={cn(
                      step.status === 'completed' && 'text-muted-foreground line-through'
                    )}
                  >
                    {step.text}
                  </span>
                </li>
              ))}
            </ol>
          ) : null}
        </Card>
      )
  }
}

/** Live marker for an in-progress reasoning item; only its short bold header is ever shown. */
export function ThinkingBlock({ header }: { header?: string }) {
  return (
    <div
      data-testid="reasoning-block"
      className="flex min-h-6 min-w-0 items-center gap-1.5 py-0.5 text-sm text-muted-foreground"
    >
      <span className="flex size-4 shrink-0 items-center justify-center">
        <BrainIcon aria-hidden="true" className="size-3.5 shrink-0" />
      </span>
      <Shimmer duration={1}>{header ?? 'Thinking…'}</Shimmer>
    </div>
  )
}

export function ActivityGroup({
  items,
  intent,
  onSelectThread,
}: {
  items: ActivityItem[]
  /** What the agent is doing, from the harness; replaces the count sentence. */
  intent?: string
  onSelectThread?: (threadId: string) => void
}) {
  const retryParentIds = computeRetryLinks(items)
  const viewedImages = extractViewedImagePaths(items)
  const active = items.some(isActiveItem)
  const failed = items.filter(isFailedItem).length
  const interrupted = items.filter(isInterruptedItem).length
  const retried = retryParentIds.size
  const latestItem = items.at(-1)
  const current = active
    ? items.filter(isActiveItem).at(-1)
    : items.length === 1
      ? latestItem
      : undefined
  const summary = intent ?? buildActivityRunSentence(items, active)
  const categories = uniqueCategories(items.map(classifyActivityCategory))
  const sharedCategory = categories.length === 1 ? categories[0]! : 'other'
  const succeeded = !active && failed === 0 && interrupted === 0
  const singleTaskList =
    items.length === 1 && items[0]?.type === 'toolCall'
      ? extractNormalizedTaskList(items[0])
      : null

  const diffTotals = items.reduce(
    (acc, item) => {
      for (const f of extractNormalizedEditFiles(item)) {
        acc.added += f.added
        acc.removed += f.removed
      }
      return acc
    },
    { added: 0, removed: 0 }
  )

  const currentDesc = current ? describeActivityItem(current) : null
  const showTargetHint =
    currentDesc?.target &&
    currentDesc.target !== summary &&
    !summary.includes(currentDesc.target)

  return (
    <div className="space-y-1.5">
      <Collapsible
        defaultOpen={failed > 0 || Boolean(singleTaskList)}
        className="group/activity min-w-0"
        data-testid="activity-group"
        data-activity-state={active ? 'live' : 'settled'}
      >
        <CollapsibleTrigger className="flex min-h-6 w-full min-w-0 items-center gap-1.5 rounded-md py-0.5 text-left text-sm text-muted-foreground transition-colors hover:text-foreground">
          <span className="inline-flex shrink-0 items-center gap-1 text-muted-foreground">
            <span className="flex size-4 shrink-0 items-center justify-center">
              {categoryIcon(sharedCategory)}
            </span>
          </span>
          {active ? (
            <Shimmer duration={1.5}>{summary}</Shimmer>
          ) : (
            <span className="min-w-0 truncate text-muted-foreground transition-colors group-hover/activity:text-foreground">
              {summary}
            </span>
          )}
          {showTargetHint ? (
            <span className="min-w-0 max-w-52 truncate font-mono text-xs text-faint">
              {currentDesc.target}
            </span>
          ) : null}
          {!active && (diffTotals.added > 0 || diffTotals.removed > 0) ? (
            <DiffLineCounts
              added={diffTotals.added}
              removed={diffTotals.removed}
            />
          ) : null}
          {succeeded ? (
            <Check
              aria-hidden="true"
              className="size-3 shrink-0 text-muted-foreground"
            />
          ) : null}
          <span className="flex shrink-0 items-center gap-1.5">
            {retried > 0 ? (
              <span>{retried} retried</span>
            ) : null}
            {interrupted > 0 ? (
              <span className="text-xs tabular-nums text-muted-foreground">
                · {interrupted} interrupted
              </span>
            ) : null}
            {failed > 0 ? (
              <span className="text-destructive">{failed} failed</span>
            ) : null}
            <ChevronRight
              aria-hidden="true"
              className="size-3.5 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none group-data-[state=open]/activity:rotate-90"
            />
          </span>
        </CollapsibleTrigger>
        <CollapsibleContent className="mt-1.5 ml-2 space-y-2 border-l-2 border-border-subtle pl-3">
          {items.map((item) => (
            <ActivityTool
              key={item.itemId}
              item={item}
              retriedFromFailed={retryParentIds.has(item.itemId)}
              onSelectThread={onSelectThread}
            />
          ))}
        </CollapsibleContent>
      </Collapsible>
      <ViewedImagesStrip images={viewedImages} />
    </div>
  )
}

function ActivityTool({
  item,
  retriedFromFailed,
  onSelectThread,
  className,
}: {
  item: ActivityItem
  retriedFromFailed?: boolean
  onSelectThread?: (threadId: string) => void
  className?: string
}) {
  const category = classifyActivityCategory(item)
  const label = describeActivityItem(item)
  const failed = isFailedItem(item)
  const active = isActiveItem(item)
  const editFiles =
    category === 'fileChange' ? extractNormalizedEditFiles(item) : []
  const editAdded = editFiles.reduce((acc, f) => acc + f.added, 0)
  const editRemoved = editFiles.reduce((acc, f) => acc + f.removed, 0)
  const taskList =
    item.type === 'toolCall' ? extractNormalizedTaskList(item) : null

  const commandDescription =
    category === 'command' ? extractToolCommandDescription(item) : undefined
  const titleText = commandDescription
    ? commandDescription
    : label.mcp
    ? `${label.verb} ${label.mcp.server} / ${label.mcp.tool}${
        label.target ? ` (${label.target})` : ''
      }`
    : [label.verb, label.target].filter(Boolean).join(' ')

  return (
    <Tool
      defaultOpen={
        failed ||
        Boolean(taskList) ||
        (active && category === 'command')
      }
      data-activity-category={category}
      data-failed={failed || undefined}
      className={className}
    >
      <ToolHeader
        type="dynamic-tool"
        toolName={item.type}
        icon={
          <span className="inline-flex items-center gap-1.5">
            {categoryIcon(category, editFiles[0]?.changeKind)}
            {category === 'subagent' ? (
              <span
                aria-hidden="true"
                className={cn(
                  'size-1.5 rounded-full',
                  failed
                    ? 'bg-destructive'
                    : active
                      ? 'animate-pulse bg-primary motion-reduce:animate-none'
                      : 'bg-muted-foreground/60'
                )}
              />
            ) : null}
          </span>
        }
        title={titleText}
        badge={
          <span className="inline-flex shrink-0 items-center gap-1.5">
            {editFiles.length > 0 && (editAdded > 0 || editRemoved > 0) ? (
              <DiffLineCounts added={editAdded} removed={editRemoved} />
            ) : null}
            {label.badgeLabel ? (
              <Badge
                variant="secondary"
                className="rounded-sm px-1.5 py-0 text-xs font-normal"
              >
                {label.badgeLabel}
              </Badge>
            ) : null}
            {retriedFromFailed ? (
              <Badge
                variant="secondary"
                className="gap-1 rounded-sm px-1.5 py-0 text-xs font-normal"
              >
                <RotateCcw aria-hidden="true" className="size-3" />
                Retry attempt
              </Badge>
            ) : null}
          </span>
        }
        meta={
          label.exitCode !== undefined || label.durationText ? (
            <span className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap text-xs tabular-nums text-muted-foreground">
              {label.exitCode !== undefined ? (
                <span className={cn(label.exitCode !== 0 && 'text-destructive')}>
                  exit {label.exitCode}
                </span>
              ) : null}
              {label.durationText ? <span>{label.durationText}</span> : null}
            </span>
          ) : null
        }
        state={toolState(item)}
      />
      <ToolContent>
        <ActivityDetails
          item={item}
          editFiles={editFiles}
          taskList={taskList}
          onSelectThread={onSelectThread}
        />
      </ToolContent>
    </Tool>
  )
}

function ActivityDetails({
  item,
  editFiles,
  taskList,
  onSelectThread,
}: {
  item: ActivityItem
  editFiles: NormalizedEditFile[]
  taskList: NormalizedTaskList | null
  onSelectThread?: (threadId: string) => void
}) {
  switch (item.type) {
    case 'commandExecution':
      return (
        <>
          <Code
            code={unwrapLoginShellCommand(item.command)}
            language="bash"
          />
          {item.output?.preview ? (
            <Code code={item.output.preview} language="log" />
          ) : null}
          <ActivityMeta
            parts={[
              item.cwd
                ? (item.cwd.displayPath ?? item.cwd.relativePath)
                : undefined,
              item.output?.truncated ? 'Output truncated' : undefined,
            ]}
          />
          <ItemError item={item} />
        </>
      )
    case 'fileChange':
      return (
        <>
          {editFiles.length > 0 ? (
            <div className="space-y-2">
              {editFiles.map((file, idx) => (
                <InlineDiffFileCard
                  key={`${file.path}:${idx}`}
                  file={file}
                  initialOpen
                />
              ))}
            </div>
          ) : item.aggregateDiff ? (
            <Code code={item.aggregateDiff.preview} language="diff" />
          ) : null}
          <ItemError item={item} />
        </>
      )
    case 'toolCall': {
      if (taskList) {
        return <TaskListCard list={taskList} />
      }
      const cmdInfo = extractToolCommandInfo(item)
      const outText = extractToolPlainOutput(item)
      const errMsg = (item.output?.error ?? item.error)?.message
      const searchHits = extractWebSearchHits(item)
      const category = classifyActivityCategory(item)
      const isSubagent = category === 'subagent'

      return (
        <>
          {searchHits.length > 0 ? (
            <WebSearchResultsList hits={searchHits} />
          ) : null}
          {editFiles.length > 0 ? (
            <div className="space-y-2">
              {editFiles.map((file, idx) => (
                <InlineDiffFileCard
                  key={`${file.path}:${idx}`}
                  file={file}
                  initialOpen
                />
              ))}
            </div>
          ) : cmdInfo ? (
            <Code code={cmdInfo.command} language={cmdInfo.language} />
          ) : item.arguments !== undefined ? (
            <ToolInput input={item.arguments} />
          ) : null}
          {isSubagent && outText && !errMsg ? (
            <div className="rounded-md border border-border-subtle bg-muted/40 p-3 text-xs">
              <MessageResponse className="text-xs">{outText}</MessageResponse>
            </div>
          ) : editFiles.length > 0 && !errMsg ? null : (
            <ToolOutput output={outText || undefined} errorText={errMsg} />
          )}
          <ActivityMeta
            parts={[
              item.toolCallKind === 'mcp' && item.tool.namespace
                ? `MCP server: ${item.tool.namespace}`
                : undefined,
              item.durationMs !== undefined
                ? formatDuration(item.durationMs)
                : undefined,
            ]}
          />
        </>
      )
    }
    case 'webSearch':
      return (
        <div className="space-y-1.5 text-xs">
          {item.query ? (
            <p className="text-muted-foreground">
              Query: <code className="text-foreground">{item.query}</code>
            </p>
          ) : null}
          {item.action ? (
            <p className="text-muted-foreground">Action: {item.action}</p>
          ) : null}
          <ItemError item={item} />
        </div>
      )
    case 'imageView': {
      const images = extractViewedImagePaths([item])
      return (
        <div className="space-y-2 text-xs">
          <ViewedImagesStrip images={images} />
          <p className="text-muted-foreground">
            {item.content.name ?? item.content.artifactRef} (
            {item.content.mediaType})
          </p>
          <ItemError item={item} />
        </div>
      )
    }
    case 'imageGeneration': {
      const images = extractViewedImagePaths([item])
      return (
        <div className="space-y-2 text-xs">
          <ViewedImagesStrip images={images} />
          <p className="text-muted-foreground">Prompt: {item.prompt}</p>
          <ItemError item={item} />
        </div>
      )
    }
    case 'collaboration':
      return (
        <div className="space-y-2 text-xs">
          <p className="text-muted-foreground">
            Action: <strong className="text-foreground">{item.action}</strong>
          </p>
          {item.receiverThreadIds.length > 0 ? (
            <div className="flex flex-wrap gap-1.5">
              {item.receiverThreadIds.map((tid) => (
                <Button
                  key={tid}
                  type="button"
                  variant="outline"
                  size="xs"
                  onClick={() => onSelectThread?.(tid)}
                >
                  Open worker {tid.slice(0, 12)}
                </Button>
              ))}
            </div>
          ) : null}
          <ItemError item={item} />
        </div>
      )
    case 'subagentActivity':
      return (
        <div className="space-y-1.5 text-xs">
          <p className="text-muted-foreground">
            Activity:{' '}
            <strong className="text-foreground">{item.activityKind}</strong>
            {item.graphPath ? ` (${item.graphPath})` : ''}
          </p>
          <ItemError item={item} />
        </div>
      )
    case 'hookPrompt':
      return (
        <Code
          code={item.fragments.map((fragment) => fragment.text).join('\n')}
          language="markdown"
        />
      )
    case 'reviewMode':
      return <MessageResponse className="text-sm">{item.review}</MessageResponse>
    default: {
      const { verb, target } = describeActivityItem(item)
      return (
        <>
          <p className="text-xs text-muted-foreground">
            {[verb, target].filter(Boolean).join(' ')}
          </p>
          <ItemError item={item} />
        </>
      )
    }
  }
}

export function DiffLineCounts({
  added,
  removed,
}: {
  added: number
  removed: number
}) {
  if (added === 0 && removed === 0) return null
  return (
    <span className="inline-flex shrink-0 items-center gap-1 font-mono text-xs tabular-nums">
      {added > 0 ? <span className="text-success">+{added}</span> : null}
      {removed > 0 ? <span className="text-destructive">-{removed}</span> : null}
    </span>
  )
}

function InlineDiffFileCard({
  file,
  initialOpen = false,
}: {
  file: NormalizedEditFile
  initialOpen?: boolean
}) {
  const [open, setOpen] = useState(initialOpen)
  const [copied, setCopied] = useState(false)
  const hasLines = file.lines.length > 0
  const baseName = file.path.split(/[\\/]/).filter(Boolean).at(-1) ?? file.path
  const dirPrefix = file.path.slice(0, Math.max(0, file.path.length - baseName.length))

  return (
    <div className="overflow-hidden rounded-md border border-border-subtle bg-inset">
      <div className="flex min-w-0 items-center gap-2 px-2.5 py-1.5 text-xs">
        <button
          type="button"
          onClick={() => hasLines && setOpen((prev) => !prev)}
          aria-expanded={hasLines ? open : undefined}
          className={cn(
            'flex min-w-0 flex-1 items-center gap-1.5 text-left',
            hasLines ? 'cursor-pointer' : 'cursor-default'
          )}
        >
          {fileVerbIcon(file.changeKind)}
          <span className="shrink-0 text-muted-foreground capitalize">
            {file.changeKind}
          </span>
          {file.oldPath ? (
            <>
              <span
                className="truncate text-muted-foreground line-through"
                title={file.oldPath}
              >
                {file.oldPath.split(/[\\/]/).at(-1) ?? file.oldPath}
              </span>
              <span className="shrink-0 text-muted-foreground">→</span>
            </>
          ) : null}
          <code className="shrink-0 font-medium text-foreground" title={file.path}>
            {baseName}
          </code>
          {dirPrefix ? (
            <span className="min-w-0 truncate font-mono text-[11px] text-faint">
              {dirPrefix}
            </span>
          ) : null}
          <DiffLineCounts added={file.added} removed={file.removed} />
          {file.truncated ? (
            <span className="shrink-0 text-[11px] text-muted-foreground">
              (truncated)
            </span>
          ) : null}
          {hasLines ? (
            <ChevronRight
              aria-hidden="true"
              className={cn(
                'ml-auto size-3.5 shrink-0 text-muted-foreground transition-transform',
                open && 'rotate-90'
              )}
            />
          ) : null}
        </button>
        {hasLines ? (
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            className="size-6 shrink-0"
            aria-label={copied ? 'Copied diff' : 'Copy diff'}
            onClick={async () => {
              await navigator.clipboard.writeText(formatEditFilePatchCopy(file))
              setCopied(true)
              setTimeout(() => setCopied(false), 1400)
            }}
          >
            {copied ? <Check className="size-3" /> : <Copy className="size-3" />}
          </Button>
        ) : null}
      </div>
      {hasLines && open ? (
        <div
          tabIndex={0}
          className="max-h-72 overflow-auto border-t border-border-subtle bg-muted/40 py-1 font-mono text-xs leading-relaxed"
        >
          {file.lines.map((line, index) => (
            <DiffRow
              key={`${line.kind}:${line.oldLineNumber ?? ''}:${line.newLineNumber ?? ''}:${index}`}
              line={line}
              gutterWidth={file.gutterWidth}
            />
          ))}
        </div>
      ) : null}
    </div>
  )
}

function DiffRow({
  line,
  gutterWidth,
}: {
  line: NormalizedDiffLine
  gutterWidth: number
}) {
  if (line.kind === 'gap') {
    return (
      <div
        role="separator"
        aria-label="Lines not shown"
        className="select-none border-y border-border-subtle bg-muted px-2 py-0.5 text-center text-[11px] text-faint"
      >
        ⋯
      </div>
    )
  }
  const lineNumber =
    line.kind === 'del'
      ? line.oldLineNumber
      : (line.newLineNumber ?? line.oldLineNumber)

  return (
    <div
      className={cn(
        'flex items-start px-1',
        line.kind === 'add' && 'bg-success-soft',
        line.kind === 'del' && 'bg-danger-soft'
      )}
    >
      {gutterWidth > 0 ? (
        <span
          aria-hidden="true"
          style={{ width: `${gutterWidth}ch` }}
          className="shrink-0 select-none pr-1.5 text-right tabular-nums text-faint"
        >
          {lineNumber ?? ''}
        </span>
      ) : null}
      <span
        aria-hidden="true"
        className={cn(
          'w-3.5 shrink-0 select-none text-center',
          line.kind === 'add' && 'text-success',
          line.kind === 'del' && 'text-destructive'
        )}
      >
        {line.kind === 'add' ? '+' : line.kind === 'del' ? '-' : ' '}
      </span>
      <span className="min-w-0 whitespace-pre-wrap break-words pr-2 text-foreground">
        {line.text}
      </span>
    </div>
  )
}

export function TurnDiffRollup({ summary }: { summary: TurnDiffSummary }) {
  const [showAll, setShowAll] = useState(false)
  const limit = 5
  const visible = showAll ? summary.files : summary.files.slice(0, limit)
  const remaining = summary.files.length - visible.length

  return (
    <div
      data-testid="turn-diff-rollup"
      className="rounded-lg border border-border-subtle bg-card/50 p-2.5 text-xs"
    >
      <div className="flex min-w-0 items-center gap-2 px-1 pb-1.5 text-muted-foreground">
        <Pencil aria-hidden="true" className="size-3.5 shrink-0" />
        <span className="font-medium text-foreground">
          {summary.files.length === 1
            ? '1 changed file'
            : `${summary.files.length} changed files`}
        </span>
        <DiffLineCounts
          added={summary.totalAdded}
          removed={summary.totalRemoved}
        />
        {summary.truncated ? (
          <span className="text-[11px] text-faint">Partial diff</span>
        ) : null}
      </div>
      <div className="space-y-1">
        {visible.map((file, idx) => (
          <InlineDiffFileCard
            key={`rollup:${file.path}:${idx}`}
            file={file}
            initialOpen={false}
          />
        ))}
        {remaining > 0 ? (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            onClick={() => setShowAll(true)}
          >
            Show {remaining} more
          </Button>
        ) : null}
      </div>
    </div>
  )
}

export function OpenedPullRequestsCard({
  pullRequests,
}: {
  pullRequests: readonly OpenedPullRequest[]
}) {
  if (pullRequests.length === 0) return null
  return (
    <div
      data-testid="turn-opened-prs"
      className="rounded-lg border border-border-subtle bg-card/50 p-2.5 text-xs"
    >
      <div className="px-1 pb-1 text-muted-foreground">
        {pullRequests.length === 1
          ? `Opened ${pullRequests[0]!.label}`
          : `Opened ${pullRequests.length} pull requests`}
      </div>
      <div className="space-y-0.5">
        {pullRequests.map((pr) => (
          <a
            key={pr.url}
            href={pr.url}
            target="_blank"
            rel="noreferrer"
            className="flex min-w-0 items-center gap-2 rounded-md px-1.5 py-1 text-foreground no-underline transition-colors hover:bg-muted"
          >
            <GitPullRequest
              aria-hidden="true"
              className="size-3.5 shrink-0 text-success"
            />
            <span className="shrink-0 font-mono text-muted-foreground">
              {pr.label}
            </span>
            <span className="min-w-0 truncate text-faint">{pr.url}</span>
          </a>
        ))}
      </div>
    </div>
  )
}

function TaskListCard({ list }: { list: NormalizedTaskList }) {
  const completed = list.tasks.filter((t) => t.status === 'completed').length
  return (
    <div className="space-y-2 text-xs">
      <div className="flex items-center gap-1.5 text-muted-foreground">
        <ListChecks aria-hidden="true" className="size-3.5 shrink-0" />
        <span className="font-medium text-foreground">Tasks</span>
        <span className="tabular-nums">
          {completed}/{list.tasks.length}
        </span>
      </div>
      {list.tasks.length === 0 ? (
        <p className="text-muted-foreground">No tasks</p>
      ) : (
        <ul aria-label="Tasks" className="m-0 list-none space-y-1.5 p-0">
          {list.tasks.map((task, idx) => {
            const Icon =
              task.status === 'completed'
                ? CircleCheck
                : task.status === 'in_progress'
                  ? CircleDot
                  : Circle
            const label =
              task.status === 'in_progress' && task.activeForm
                ? task.activeForm
                : task.content
            return (
              <li
                key={`${task.content}:${idx}`}
                className={cn(
                  'flex items-start gap-2',
                  task.status === 'in_progress'
                    ? 'font-medium text-foreground'
                    : 'text-ink-secondary'
                )}
              >
                <Icon
                  aria-hidden="true"
                  className={cn(
                    'mt-0.5 size-3.5 shrink-0',
                    task.status === 'completed'
                      ? 'text-success'
                      : task.status === 'in_progress'
                        ? 'text-primary'
                        : 'text-muted-foreground'
                  )}
                />
                <span
                  className={cn(
                    'min-w-0 whitespace-pre-wrap break-words',
                    task.status === 'completed' &&
                      'text-muted-foreground line-through'
                  )}
                >
                  {label}
                </span>
              </li>
            )
          })}
        </ul>
      )}
      {list.explanation ? (
        <p className="whitespace-pre-wrap break-words text-muted-foreground">
          {list.explanation}
        </p>
      ) : null}
    </div>
  )
}

function WebSearchResultsList({
  hits,
}: {
  hits: Array<{ title: string; url: string }>
}) {
  return (
    <ul className="m-0 list-none space-y-1 rounded-md border border-border-subtle bg-muted/40 p-2 font-mono text-xs">
      {hits.map((hit) => (
        <li key={hit.url} className="min-w-0">
          <a
            href={hit.url}
            target="_blank"
            rel="noreferrer"
            title={hit.url}
            className="block truncate text-foreground underline underline-offset-2 hover:text-primary"
          >
            {hit.title}
            {hit.title !== hit.url ? (
              <span className="ml-1.5 text-faint">{hit.url}</span>
            ) : null}
          </a>
        </li>
      ))}
    </ul>
  )
}

function ViewedImage(props: { src: string; alt: string; title: string; className: string }) {
  const local = props.src.startsWith('file://') && desktopChatFiles()
  const [thumbnail, setThumbnail] = useState<string | null>(null)
  useEffect(() => {
    if (!local) return
    let current = true
    const path = decodeURIComponent(new URL(props.src).pathname).replace(/^\/([A-Za-z]:)/, '$1')
    void local.chatThumbnail(path).then(result => { if (current) setThumbnail(result) }).catch(() => {})
    return () => { current = false }
  }, [local, props.src])
  if (local && !thumbnail) return <span>{props.alt}</span>
  return <img {...props} src={local ? thumbnail! : props.src} />
}

function ViewedImagesStrip({
  images,
}: {
  images: Array<{ src: string; alt: string }>
}) {
  if (images.length === 0) return null
  return (
    <div className="flex flex-wrap gap-2 pt-0.5">
      {images.map((img) => (
        <ViewedImage
          key={img.src}
          src={img.src}
          alt={img.alt}
          title={img.alt}
          className="max-h-40 max-w-64 rounded-md border border-border-subtle bg-inset object-contain"
        />
      ))}
    </div>
  )
}

function Code({ code, language }: { code: string; language: BundledLanguage }) {
  return (
    <CodeBlock
      code={code}
      language={language}
      className="max-h-80 overflow-auto text-xs"
    >
      <CodeBlockCopyButton className="absolute top-1 right-1 z-10 opacity-0 transition-opacity group-hover:opacity-100" />
    </CodeBlock>
  )
}

function ActivityMeta({ parts }: { parts: Array<string | undefined> }) {
  const valid = parts.filter((part): part is string => Boolean(part))
  if (valid.length === 0) return null
  return (
    <div className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
      {valid.map((part) => (
        <span key={part}>{part}</span>
      ))}
    </div>
  )
}

function ItemError({ item }: { item: ActivityItem }) {
  if (!item.error) return null
  return (
    <div
      className="rounded-md border border-destructive/30 bg-destructive/10 p-2 text-xs text-destructive"
      role="alert"
    >
      {item.error.message}
      {item.error.code === 'auth_required'
        ? ' (Sign-in required) Open Settings › Agents to sign in or add an API key.'
        : item.error.retryable
          ? ' (Retryable)'
          : ''}
    </div>
  )
}

function toolState(item: ActivityItem): ToolDisplayState {
  if (item.status === 'pending') return 'input-streaming'
  if (item.status === 'inProgress') return 'input-available'
  if (item.status === 'declined') return 'output-denied'
  if (item.status === 'interrupted') return 'interrupted'
  if (isFailedItem(item)) return 'output-error'
  return 'output-available'
}

function categoryIcon(
  category: SemanticActivityCategory,
  fileChangeKind?: NormalizedEditFile['changeKind']
): ReactNode {
  const cls = 'size-3.5 shrink-0'
  switch (category) {
    case 'read':
      return <Eye aria-hidden="true" className={cls} />
    case 'search':
      return <Search aria-hidden="true" className={cls} />
    case 'listFiles':
      return <Folder aria-hidden="true" className={cls} />
    case 'command':
      return <SquareTerminal aria-hidden="true" className={cls} />
    case 'fileChange':
      return fileChangeKind ? (
        fileVerbIcon(fileChangeKind)
      ) : (
        <Pencil aria-hidden="true" className={cls} />
      )
    case 'webSearch':
    case 'browser':
      return <Globe aria-hidden="true" className={cls} />
    case 'mcp':
      return <Plug aria-hidden="true" className={cls} />
    case 'subagent':
      return <Bot aria-hidden="true" className={cls} />
    case 'todoList':
      return <ListChecks aria-hidden="true" className={cls} />
    case 'question':
      return <MessageSquareMore aria-hidden="true" className={cls} />
    case 'image':
      return <ImageIcon aria-hidden="true" className={cls} />
    case 'other':
      return <Wrench aria-hidden="true" className={cls} />
  }
}

function fileVerbIcon(kind: NormalizedEditFile['changeKind']): ReactNode {
  const cls = 'size-3.5 shrink-0 text-muted-foreground'
  if (kind === 'added') return <FilePlus2 aria-hidden="true" className={cls} />
  if (kind === 'deleted') return <FileMinus2 aria-hidden="true" className={cls} />
  return <FilePen aria-hidden="true" className={cls} />
}

function computeRetryLinks(items: ActivityItem[]): Set<string> {
  const retriedItemIds = new Set<string>()
  const failedSignatures = new Set<string>()
  for (const item of items) {
    const sig = activityRetrySignature(item)
    if (sig && failedSignatures.has(sig)) {
      retriedItemIds.add(item.itemId)
      failedSignatures.delete(sig)
    }
    if (sig && isFailedItem(item)) {
      failedSignatures.add(sig)
    }
  }
  return retriedItemIds
}

function activityRetrySignature(item: ActivityItem): string | null {
  if (item.type === 'commandExecution') {
    const command = unwrapLoginShellCommand(item.command).trim()
    return command ? `cmd:${command}` : null
  }
  if (item.type === 'toolCall') {
    const label = describeActivityItem(item)
    return `tool:${item.tool.name}:${label.target?.split(/\s+/)[0] ?? ''}`
  }
  return null
}

function uniqueCategories(
  values: readonly SemanticActivityCategory[]
): SemanticActivityCategory[] {
  return [...new Set(values)]
}

function AssistantHoverActionBar({
  turnId,
  itemId,
  text,
  isLatestResponse,
  busy,
  onForkResponse,
  onHandoffResponse,
  onFeedbackResponse,
  turnAction,
}: {
  turnId: string
  itemId: string
  text: string
  isLatestResponse: boolean
  busy: boolean
  onForkResponse?: (payload: AgentResponseActionPayload) => void | Promise<void>
  onHandoffResponse?: (
    payload: AgentResponseActionPayload
  ) => void | Promise<void>
  turnAction?: ReactNode
  onFeedbackResponse?: (
    payload: AgentResponseActionPayload & { rating: 'up' | 'down' | null }
  ) => void
}) {
  const [rating, setRating] = useState<'up' | 'down' | null>(() => {
    try {
      const saved = localStorage.getItem(`noop.msg-feedback.${itemId}`)
      return saved === 'up' || saved === 'down' ? saved : null
    } catch {
      return null
    }
  })

  const toggleRating = (target: 'up' | 'down') => {
    const next = rating === target ? null : target
    setRating(next)
    try {
      if (next) localStorage.setItem(`noop.msg-feedback.${itemId}`, next)
      else localStorage.removeItem(`noop.msg-feedback.${itemId}`)
    } catch {
      // ignore storage failure
    }
    onFeedbackResponse?.({ turnId, itemId, text, rating: next })
  }

  return (
    <MessageActions
      data-testid="assistant-message-actions"
      className={cn(
        'gap-0.5 text-muted-foreground select-none',
        !isLatestResponse &&
          rating === null &&
          'opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100'
      )}
    >
      <MessageAction
        tooltip="Helpful"
        label="Helpful"
        data-testid="message-action-like"
        aria-pressed={rating === 'up'}
        className={cn(
          'size-6 text-muted-foreground hover:text-foreground',
          rating === 'up' && 'bg-accent text-foreground'
        )}
        onClick={() => toggleRating('up')}
      >
        <ThumbsUp className="size-3.5" />
      </MessageAction>
      <MessageAction
        tooltip="Not helpful"
        label="Not helpful"
        data-testid="message-action-dislike"
        aria-pressed={rating === 'down'}
        className={cn(
          'size-6 text-muted-foreground hover:text-foreground',
          rating === 'down' && 'bg-accent text-foreground'
        )}
        onClick={() => toggleRating('down')}
      >
        <ThumbsDown className="size-3.5" />
      </MessageAction>
      <CopyAction text={text} label="Copy response" />
      {onForkResponse ? (
        <MessageAction
          tooltip="Fork from here (new sibling)"
          label="Fork from here"
          data-testid="message-action-fork"
          disabled={busy}
          className="size-6 text-muted-foreground hover:text-foreground"
          onClick={() => void onForkResponse({ turnId, itemId, text })}
        >
          <GitFork className="size-3.5" />
        </MessageAction>
      ) : null}
      {onHandoffResponse ? (
        <MessageAction
          tooltip="Hand off from here (new child)"
          label="Hand off from here"
          data-testid="message-action-handoff"
          disabled={busy}
          className="size-6 text-muted-foreground hover:text-foreground"
          onClick={() => void onHandoffResponse({ turnId, itemId, text })}
        >
          <ArrowRightLeft className="size-3.5" />
        </MessageAction>
      ) : null}
      {turnAction}
    </MessageActions>
  )
}

function CopyAction({ text, label }: { text: string; label: string }) {
  const [copied, setCopied] = useState(false)
  return (
    <MessageAction
      tooltip={copied ? 'Copied' : label}
      label={copied ? `${label}: copied` : label}
      data-testid="message-action-copy"
      className="size-6 text-muted-foreground hover:text-foreground"
      onClick={async () => {
        await navigator.clipboard.writeText(text)
        setCopied(true)
        setTimeout(() => setCopied(false), 1500)
      }}
    >
      {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
    </MessageAction>
  )
}

function userMessageImages(
  parts: Extract<AgentItem, { type: 'userMessage' }>['content']
): Array<{ src: string; alt: string }> {
  const out: Array<{ src: string; alt: string }> = []
  for (const part of parts) {
    if (part.type === 'image' && 'content' in part) {
      const ref = part.content.artifactRef
      const src =
        ref.startsWith('http') ||
        ref.startsWith('data:image/') ||
        ref.startsWith('file://')
          ? ref
          : ref.startsWith('/')
            ? `file://${encodeURI(ref)}`
            : null
      if (src) {
        out.push({ src, alt: part.content.name ?? 'Attached image' })
      }
    }
  }
  return out
}

function inputText(
  parts: Extract<AgentItem, { type: 'userMessage' }>['content']
) {
  const inlineSkillTokens = new Set(
    parts.flatMap((part) => part.type === 'text' ? part.text.split(/\s+/) : [])
  )
  return parts
    .map((part) => {
      if (part.type === 'text') return part.text
      if ('content' in part && 'name' in part.content) {
        return part.content.name ?? `[${part.type}]`
      }
      if (part.type === 'skill') {
        const token = `$${part.name}`
        return inlineSkillTokens.has(token) ? null : token
      }
      if (part.type === 'mention') return `@${part.label}`
      if (part.type === 'context') return part.label ?? '[context]'
      return `[${part.type}]`
    })
    .filter((text) => text !== null)
    .join('\n')
}
