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
import { useChatHost } from './ChatRoot'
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
  isSandboxBrowserTool,
  extractToolErrorMessage,
  stripCitationMarkers,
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
  renderUserMessage,
  turnAction,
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
          className="ucu:min-w-0"
          data-testid="local-agent-user-message"
        >
          <MessageContent
            className="ucu:whitespace-pre-wrap"
            data-testid="conversation-message-user"
          >
            {images.length > 0 ? (
              <div className="ucu:mb-2 ucu:flex ucu:flex-wrap ucu:gap-2">
                {images.map((img) => (
                  <img
                    key={img.src}
                    src={img.src}
                    alt={img.alt}
                    className="ucu:max-h-36 ucu:rounded-md ucu:border ucu:border-border-subtle ucu:object-contain"
                  />
                ))}
              </div>
            ) : null}
            {inputText(item.content)}
          </MessageContent>
          <MessageActions className="ucu:ml-auto ucu:opacity-0 ucu:transition-opacity ucu:group-hover:opacity-100">
            <CopyAction text={inputText(item.content)} label="Copy message" />
          </MessageActions>
        </Message>
      )
    }
    case 'agentMessage':
      return (
        <Message
          from="assistant"
          className="ucu:min-w-0 ucu:max-w-full"
          data-testid="local-agent-response"
          data-phase={item.phase}
        >
          <MessageContent
            className="ucu:w-full"
            data-testid={
              item.phase === 'commentary' ? undefined : 'assistant-final-answer'
            }
          >
            <MessageResponse isAnimating={isActiveItem(item)}>
              {stripCitationMarkers(item.text)}
            </MessageResponse>
          </MessageContent>
          {item.phase === 'commentary' || isActiveItem(item) ? null : (
            <AssistantHoverActionBar
              turnId={turnId ?? item.turnId}
              itemId={item.itemId}
              text={stripCitationMarkers(item.text)}
              isLatestResponse={isLatestResponse}
              busy={busy}
              onForkResponse={onForkResponse}
              onHandoffResponse={onHandoffResponse}
              onFeedbackResponse={onFeedbackResponse}
              turnAction={turnAction}
            />
          )}
        </Message>
      )
    case 'plan':
      return (
        <Card className="ucu:gap-3 ucu:p-4">
          <div className="ucu:flex ucu:items-center ucu:gap-2 ucu:text-xs ucu:font-semibold ucu:text-foreground">
            <ListChecks size={15} aria-hidden="true" className="ucu:text-muted-foreground" />
            <strong>Execution plan</strong>
            {item.steps.length > 0 ? (
              <span className="ucu:ml-auto ucu:font-normal ucu:text-muted-foreground ucu:tabular-nums">
                {item.steps.filter((s) => s.status === 'completed').length}/
                {item.steps.length}
              </span>
            ) : null}
          </div>
          {item.text ? (
            <MessageResponse
              className="ucu:text-sm ucu:text-ink-secondary"
              isAnimating={isActiveItem(item)}
            >
              {item.text}
            </MessageResponse>
          ) : null}
          {item.steps.length > 0 ? (
            <ol className="ucu:m-0 ucu:grid ucu:list-none ucu:gap-2 ucu:p-0">
              {item.steps.map((step) => (
                <li
                  key={step.stepId}
                  data-status={step.status}
                  className="ucu:grid ucu:grid-cols-[18px_minmax(0,1fr)] ucu:items-center ucu:gap-2 ucu:text-xs ucu:text-ink-secondary"
                >
                  <span
                    className={cn(
                      'ucu:grid ucu:size-[18px] ucu:place-items-center ucu:rounded-full ucu:border ucu:border-faint',
                      step.status === 'completed' &&
                        'ucu:border-success ucu:bg-success-soft ucu:text-success',
                      step.status === 'inProgress' &&
                        'ucu:border-primary ucu:bg-primary ucu:shadow-[inset_0_0_0_3.5px_var(--chat-bg-raised)]'
                    )}
                  >
                    {step.status === 'completed' ? (
                      <Check size={11} aria-hidden="true" />
                    ) : null}
                  </span>
                  <span
                    className={cn(
                      step.status === 'completed' && 'ucu:text-muted-foreground ucu:line-through'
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
      className="ucu:flex ucu:min-h-6 ucu:min-w-0 ucu:items-center ucu:gap-1.5 ucu:py-0.5 ucu:text-sm ucu:text-muted-foreground"
    >
      <span className="ucu:flex ucu:size-4 ucu:shrink-0 ucu:items-center ucu:justify-center">
        <BrainIcon aria-hidden="true" className="ucu:size-3.5 ucu:shrink-0" />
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
    <div className="ucu:space-y-1.5">
      <Collapsible
        defaultOpen={failed > 0 || Boolean(singleTaskList)}
        className="ucu:group/activity ucu:min-w-0"
        data-testid="activity-group"
        data-activity-state={active ? 'live' : 'settled'}
      >
        <CollapsibleTrigger className="ucu:flex ucu:min-h-6 ucu:w-full ucu:min-w-0 ucu:items-center ucu:gap-1.5 ucu:rounded-md ucu:py-0.5 ucu:text-left ucu:text-sm ucu:text-muted-foreground ucu:transition-colors ucu:hover:text-foreground">
          <span className="ucu:inline-flex ucu:shrink-0 ucu:items-center ucu:gap-1 ucu:text-muted-foreground">
            <span className="ucu:flex ucu:size-4 ucu:shrink-0 ucu:items-center ucu:justify-center">
              {categoryIcon(sharedCategory)}
            </span>
          </span>
          {active ? (
            <Shimmer duration={1.5}>{summary}</Shimmer>
          ) : (
            <span className="ucu:min-w-0 ucu:truncate ucu:text-muted-foreground ucu:transition-colors ucu:group-hover/activity:text-foreground">
              {summary}
            </span>
          )}
          {showTargetHint ? (
            <span className="ucu:min-w-0 ucu:max-w-52 ucu:truncate ucu:font-mono ucu:text-xs ucu:text-faint">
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
              className="ucu:size-3 ucu:shrink-0 ucu:text-muted-foreground"
            />
          ) : null}
          <span className="ucu:flex ucu:shrink-0 ucu:items-center ucu:gap-1.5">
            {retried > 0 ? (
              <span>{retried} retried</span>
            ) : null}
            {interrupted > 0 ? (
              <span className="ucu:text-xs ucu:tabular-nums ucu:text-muted-foreground">
                · {interrupted} interrupted
              </span>
            ) : null}
            {failed > 0 ? (
              <span className="ucu:text-destructive">{failed} failed</span>
            ) : null}
            <ChevronRight
              aria-hidden="true"
              className="ucu:size-3.5 ucu:shrink-0 ucu:text-muted-foreground ucu:transition-transform ucu:motion-reduce:transition-none ucu:group-data-[state=open]/activity:rotate-90"
            />
          </span>
        </CollapsibleTrigger>
        <CollapsibleContent className="ucu:mt-1.5 ucu:ml-2 ucu:space-y-2 ucu:border-l-2 ucu:border-border-subtle ucu:pl-3">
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
          <span className="ucu:inline-flex ucu:items-center ucu:gap-1.5">
            {categoryIcon(category, editFiles[0]?.changeKind)}
            {category === 'subagent' ? (
              <span
                aria-hidden="true"
                className={cn(
                  'ucu:size-1.5 ucu:rounded-full',
                  failed
                    ? 'ucu:bg-destructive'
                    : active
                      ? 'ucu:animate-pulse ucu:bg-primary ucu:motion-reduce:animate-none'
                      : 'ucu:bg-muted-foreground/60'
                )}
              />
            ) : null}
          </span>
        }
        title={titleText}
        badge={
          <span className="ucu:inline-flex ucu:shrink-0 ucu:items-center ucu:gap-1.5">
            {editFiles.length > 0 && (editAdded > 0 || editRemoved > 0) ? (
              <DiffLineCounts added={editAdded} removed={editRemoved} />
            ) : null}
            {label.badgeLabel ? (
              <Badge
                variant="secondary"
                className="ucu:rounded-sm ucu:px-1.5 ucu:py-0 ucu:text-xs ucu:font-normal"
              >
                {label.badgeLabel}
              </Badge>
            ) : null}
            {retriedFromFailed ? (
              <Badge
                variant="secondary"
                className="ucu:gap-1 ucu:rounded-sm ucu:px-1.5 ucu:py-0 ucu:text-xs ucu:font-normal"
              >
                <RotateCcw aria-hidden="true" className="ucu:size-3" />
                Retry attempt
              </Badge>
            ) : null}
          </span>
        }
        meta={
          label.exitCode !== undefined || label.durationText ? (
            <span className="ucu:inline-flex ucu:shrink-0 ucu:items-center ucu:gap-1.5 ucu:whitespace-nowrap ucu:text-xs ucu:tabular-nums ucu:text-muted-foreground">
              {label.exitCode !== undefined ? (
                <span className={cn(label.exitCode !== 0 && 'ucu:text-destructive')}>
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
            <div className="ucu:space-y-2">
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
      const errMsg = extractToolErrorMessage(item)
      const searchHits = extractWebSearchHits(item)
      const category = classifyActivityCategory(item)
      const isSubagent = category === 'subagent'

      return (
        <>
          {searchHits.length > 0 ? (
            <WebSearchResultsList hits={searchHits} />
          ) : null}
          {editFiles.length > 0 ? (
            <div className="ucu:space-y-2">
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
            <div className="ucu:rounded-md ucu:border ucu:border-border-subtle ucu:bg-muted/40 ucu:p-3 ucu:text-xs">
              <MessageResponse className="ucu:text-xs">{outText}</MessageResponse>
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
        <div className="ucu:space-y-1.5 ucu:text-xs">
          {item.query ? (
            <p className="ucu:text-muted-foreground">
              Query: <code className="ucu:text-foreground">{item.query}</code>
            </p>
          ) : null}
          {item.action ? (
            <p className="ucu:text-muted-foreground">Action: {item.action}</p>
          ) : null}
          <ItemError item={item} />
        </div>
      )
    case 'imageView': {
      const images = extractViewedImagePaths([item])
      return (
        <div className="ucu:space-y-2 ucu:text-xs">
          <ViewedImagesStrip images={images} />
          <p className="ucu:text-muted-foreground">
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
        <div className="ucu:space-y-2 ucu:text-xs">
          <ViewedImagesStrip images={images} />
          <p className="ucu:text-muted-foreground">Prompt: {item.prompt}</p>
          <ItemError item={item} />
        </div>
      )
    }
    case 'collaboration':
      return (
        <div className="ucu:space-y-2 ucu:text-xs">
          <p className="ucu:text-muted-foreground">
            Action: <strong className="ucu:text-foreground">{item.action}</strong>
          </p>
          {item.receiverThreadIds.length > 0 ? (
            <div className="ucu:flex ucu:flex-wrap ucu:gap-1.5">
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
        <div className="ucu:space-y-1.5 ucu:text-xs">
          <p className="ucu:text-muted-foreground">
            Activity:{' '}
            <strong className="ucu:text-foreground">{item.activityKind}</strong>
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
      return <MessageResponse className="ucu:text-sm">{item.review}</MessageResponse>
    default: {
      const { verb, target } = describeActivityItem(item)
      return (
        <>
          <p className="ucu:text-xs ucu:text-muted-foreground">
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
    <span className="ucu:inline-flex ucu:shrink-0 ucu:items-center ucu:gap-1 ucu:font-mono ucu:text-xs ucu:tabular-nums">
      {added > 0 ? <span className="ucu:text-success">+{added}</span> : null}
      {removed > 0 ? <span className="ucu:text-destructive">-{removed}</span> : null}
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
    <div className="ucu:overflow-hidden ucu:rounded-md ucu:border ucu:border-border-subtle ucu:bg-inset">
      <div className="ucu:flex ucu:min-w-0 ucu:items-center ucu:gap-2 ucu:px-2.5 ucu:py-1.5 ucu:text-xs">
        <button
          type="button"
          onClick={() => hasLines && setOpen((prev) => !prev)}
          aria-expanded={hasLines ? open : undefined}
          className={cn(
            'ucu:flex ucu:min-w-0 ucu:flex-1 ucu:items-center ucu:gap-1.5 ucu:text-left',
            hasLines ? 'ucu:cursor-pointer' : 'ucu:cursor-default'
          )}
        >
          {fileVerbIcon(file.changeKind)}
          <span className="ucu:shrink-0 ucu:text-muted-foreground ucu:capitalize">
            {file.changeKind}
          </span>
          {file.oldPath ? (
            <>
              <span
                className="ucu:truncate ucu:text-muted-foreground ucu:line-through"
                title={file.oldPath}
              >
                {file.oldPath.split(/[\\/]/).at(-1) ?? file.oldPath}
              </span>
              <span className="ucu:shrink-0 ucu:text-muted-foreground">→</span>
            </>
          ) : null}
          <code className="ucu:shrink-0 ucu:font-medium ucu:text-foreground" title={file.path}>
            {baseName}
          </code>
          {dirPrefix ? (
            <span className="ucu:min-w-0 ucu:truncate ucu:font-mono ucu:text-(length:--chat-text-xs) ucu:text-faint">
              {dirPrefix}
            </span>
          ) : null}
          <DiffLineCounts added={file.added} removed={file.removed} />
          {file.truncated ? (
            <span className="ucu:shrink-0 ucu:text-(length:--chat-text-xs) ucu:text-muted-foreground">
              (truncated)
            </span>
          ) : null}
          {hasLines ? (
            <ChevronRight
              aria-hidden="true"
              className={cn(
                'ucu:ml-auto ucu:size-3.5 ucu:shrink-0 ucu:text-muted-foreground ucu:transition-transform',
                open && 'ucu:rotate-90'
              )}
            />
          ) : null}
        </button>
        {hasLines ? (
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            className="ucu:size-6 ucu:shrink-0"
            aria-label={copied ? 'Copied diff' : 'Copy diff'}
            onClick={async () => {
              await navigator.clipboard.writeText(formatEditFilePatchCopy(file))
              setCopied(true)
              setTimeout(() => setCopied(false), 1400)
            }}
          >
            {copied ? <Check className="ucu:size-3" /> : <Copy className="ucu:size-3" />}
          </Button>
        ) : null}
      </div>
      {hasLines && open ? (
        <div
          tabIndex={0}
          className="ucu:max-h-72 ucu:overflow-auto ucu:border-t ucu:border-border-subtle ucu:bg-muted/40 ucu:py-1 ucu:font-mono ucu:text-xs ucu:leading-relaxed"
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
        className="ucu:select-none ucu:border-y ucu:border-border-subtle ucu:bg-muted ucu:px-2 ucu:py-0.5 ucu:text-center ucu:text-(length:--chat-text-xs) ucu:text-faint"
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
        'ucu:flex ucu:items-start ucu:px-1',
        line.kind === 'add' && 'ucu:bg-success-soft',
        line.kind === 'del' && 'ucu:bg-danger-soft'
      )}
    >
      {gutterWidth > 0 ? (
        <span
          aria-hidden="true"
          style={{ width: `${gutterWidth}ch` }}
          className="ucu:shrink-0 ucu:select-none ucu:pr-1.5 ucu:text-right ucu:tabular-nums ucu:text-faint"
        >
          {lineNumber ?? ''}
        </span>
      ) : null}
      <span
        aria-hidden="true"
        className={cn(
          'ucu:w-3.5 ucu:shrink-0 ucu:select-none ucu:text-center',
          line.kind === 'add' && 'ucu:text-success',
          line.kind === 'del' && 'ucu:text-destructive'
        )}
      >
        {line.kind === 'add' ? '+' : line.kind === 'del' ? '-' : ' '}
      </span>
      <span className="ucu:min-w-0 ucu:whitespace-pre-wrap ucu:break-words ucu:pr-2 ucu:text-foreground">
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
      className="ucu:rounded-lg ucu:border ucu:border-border-subtle ucu:bg-card/50 ucu:p-2.5 ucu:text-xs"
    >
      <div className="ucu:flex ucu:min-w-0 ucu:items-center ucu:gap-2 ucu:px-1 ucu:pb-1.5 ucu:text-muted-foreground">
        <Pencil aria-hidden="true" className="ucu:size-3.5 ucu:shrink-0" />
        <span className="ucu:font-medium ucu:text-foreground">
          {summary.files.length === 1
            ? '1 changed file'
            : `${summary.files.length} changed files`}
        </span>
        <DiffLineCounts
          added={summary.totalAdded}
          removed={summary.totalRemoved}
        />
        {summary.truncated ? (
          <span className="ucu:text-(length:--chat-text-xs) ucu:text-faint">Partial diff</span>
        ) : null}
      </div>
      <div className="ucu:space-y-1">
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
      className="ucu:rounded-lg ucu:border ucu:border-border-subtle ucu:bg-card/50 ucu:p-2.5 ucu:text-xs"
    >
      <div className="ucu:px-1 ucu:pb-1 ucu:text-muted-foreground">
        {pullRequests.length === 1
          ? `Opened ${pullRequests[0]!.label}`
          : `Opened ${pullRequests.length} pull requests`}
      </div>
      <div className="ucu:space-y-0.5">
        {pullRequests.map((pr) => (
          <a
            key={pr.url}
            href={pr.url}
            target="_blank"
            rel="noreferrer"
            className="ucu:flex ucu:min-w-0 ucu:items-center ucu:gap-2 ucu:rounded-md ucu:px-1.5 ucu:py-1 ucu:text-foreground ucu:no-underline ucu:transition-colors ucu:hover:bg-muted"
          >
            <GitPullRequest
              aria-hidden="true"
              className="ucu:size-3.5 ucu:shrink-0 ucu:text-success"
            />
            <span className="ucu:shrink-0 ucu:font-mono ucu:text-muted-foreground">
              {pr.label}
            </span>
            <span className="ucu:min-w-0 ucu:truncate ucu:text-faint">{pr.url}</span>
          </a>
        ))}
      </div>
    </div>
  )
}

function TaskListCard({ list }: { list: NormalizedTaskList }) {
  const completed = list.tasks.filter((t) => t.status === 'completed').length
  return (
    <div className="ucu:space-y-2 ucu:text-xs">
      <div className="ucu:flex ucu:items-center ucu:gap-1.5 ucu:text-muted-foreground">
        <ListChecks aria-hidden="true" className="ucu:size-3.5 ucu:shrink-0" />
        <span className="ucu:font-medium ucu:text-foreground">Tasks</span>
        <span className="ucu:tabular-nums">
          {completed}/{list.tasks.length}
        </span>
      </div>
      {list.tasks.length === 0 ? (
        <p className="ucu:text-muted-foreground">No tasks</p>
      ) : (
        <ul aria-label="Tasks" className="ucu:m-0 ucu:list-none ucu:space-y-1.5 ucu:p-0">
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
                  'ucu:flex ucu:items-start ucu:gap-2',
                  task.status === 'in_progress'
                    ? 'ucu:font-medium ucu:text-foreground'
                    : 'ucu:text-ink-secondary'
                )}
              >
                <Icon
                  aria-hidden="true"
                  className={cn(
                    'ucu:mt-0.5 ucu:size-3.5 ucu:shrink-0',
                    task.status === 'completed'
                      ? 'ucu:text-success'
                      : task.status === 'in_progress'
                        ? 'ucu:text-primary'
                        : 'ucu:text-muted-foreground'
                  )}
                />
                <span
                  className={cn(
                    'ucu:min-w-0 ucu:whitespace-pre-wrap ucu:break-words',
                    task.status === 'completed' &&
                      'ucu:text-muted-foreground ucu:line-through'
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
        <p className="ucu:whitespace-pre-wrap ucu:break-words ucu:text-muted-foreground">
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
    <ul className="ucu:m-0 ucu:list-none ucu:space-y-1 ucu:rounded-md ucu:border ucu:border-border-subtle ucu:bg-muted/40 ucu:p-2 ucu:font-mono ucu:text-xs">
      {hits.map((hit) => (
        <li key={hit.url} className="ucu:min-w-0">
          <a
            href={hit.url}
            target="_blank"
            rel="noreferrer"
            title={hit.url}
            className="ucu:block ucu:truncate ucu:text-foreground ucu:underline ucu:underline-offset-2 ucu:hover:text-primary"
          >
            {hit.title}
            {hit.title !== hit.url ? (
              <span className="ucu:ml-1.5 ucu:text-faint">{hit.url}</span>
            ) : null}
          </a>
        </li>
      ))}
    </ul>
  )
}

function ViewedImage(props: { src: string; alt: string; title: string; className: string }) {
  const resolveLocalImage = useChatHost()?.resolveLocalImage
  const local = props.src.startsWith('file://') && resolveLocalImage ? resolveLocalImage : null
  const [thumbnail, setThumbnail] = useState<string | null>(null)
  useEffect(() => {
    if (!local) return
    let current = true
    void local(props.src).then(result => { if (current) setThumbnail(result) }).catch(() => {})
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
    <div className="ucu:flex ucu:flex-wrap ucu:gap-2 ucu:pt-0.5">
      {images.map((img) => (
        <ViewedImage
          key={img.src}
          src={img.src}
          alt={img.alt}
          title={img.alt}
          className="ucu:max-h-40 ucu:max-w-64 ucu:rounded-md ucu:border ucu:border-border-subtle ucu:bg-inset ucu:object-contain"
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
      className="ucu:max-h-80 ucu:overflow-auto ucu:text-xs"
    >
      <CodeBlockCopyButton className="ucu:absolute ucu:top-1 ucu:right-1 ucu:z-10 ucu:opacity-0 ucu:transition-opacity ucu:group-hover:opacity-100" />
    </CodeBlock>
  )
}

function ActivityMeta({ parts }: { parts: Array<string | undefined> }) {
  const valid = parts.filter((part): part is string => Boolean(part))
  if (valid.length === 0) return null
  return (
    <div className="ucu:flex ucu:flex-wrap ucu:items-center ucu:gap-3 ucu:text-xs ucu:text-muted-foreground">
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
      className="ucu:rounded-md ucu:border ucu:border-destructive/30 ucu:bg-destructive/10 ucu:p-2 ucu:text-xs ucu:text-destructive"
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
  const cls = 'ucu:size-3.5 ucu:shrink-0'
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
  const cls = 'ucu:size-3.5 ucu:shrink-0 ucu:text-muted-foreground'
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
    // Browser actions differ only in their arguments (press Control+a, then
    // press Backspace), so only an identical call counts as a retry.
    if (isSandboxBrowserTool(item)) return `browser:${JSON.stringify(item.arguments ?? null)}`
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
        'ucu:gap-0.5 ucu:text-muted-foreground ucu:select-none',
        !isLatestResponse &&
          rating === null &&
          'ucu:opacity-0 ucu:transition-opacity ucu:group-hover:opacity-100 ucu:group-focus-within:opacity-100'
      )}
    >
      <MessageAction
        tooltip="Helpful"
        label="Helpful"
        data-testid="message-action-like"
        aria-pressed={rating === 'up'}
        className={cn(
          'ucu:size-6 ucu:text-muted-foreground ucu:hover:text-foreground',
          rating === 'up' && 'ucu:bg-accent ucu:text-foreground'
        )}
        onClick={() => toggleRating('up')}
      >
        <ThumbsUp className="ucu:size-3.5" />
      </MessageAction>
      <MessageAction
        tooltip="Not helpful"
        label="Not helpful"
        data-testid="message-action-dislike"
        aria-pressed={rating === 'down'}
        className={cn(
          'ucu:size-6 ucu:text-muted-foreground ucu:hover:text-foreground',
          rating === 'down' && 'ucu:bg-accent ucu:text-foreground'
        )}
        onClick={() => toggleRating('down')}
      >
        <ThumbsDown className="ucu:size-3.5" />
      </MessageAction>
      <CopyAction text={text} label="Copy response" />
      {onForkResponse ? (
        <MessageAction
          tooltip="Fork from here (new sibling)"
          label="Fork from here"
          data-testid="message-action-fork"
          disabled={busy}
          className="ucu:size-6 ucu:text-muted-foreground ucu:hover:text-foreground"
          onClick={() => void onForkResponse({ turnId, itemId, text })}
        >
          <GitFork className="ucu:size-3.5" />
        </MessageAction>
      ) : null}
      {onHandoffResponse ? (
        <MessageAction
          tooltip="Hand off from here (new child)"
          label="Hand off from here"
          data-testid="message-action-handoff"
          disabled={busy}
          className="ucu:size-6 ucu:text-muted-foreground ucu:hover:text-foreground"
          onClick={() => void onHandoffResponse({ turnId, itemId, text })}
        >
          <ArrowRightLeft className="ucu:size-3.5" />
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
      className="ucu:size-6 ucu:text-muted-foreground ucu:hover:text-foreground"
      onClick={async () => {
        await navigator.clipboard.writeText(text)
        setCopied(true)
        setTimeout(() => setCopied(false), 1500)
      }}
    >
      {copied ? <Check className="ucu:size-3.5" /> : <Copy className="ucu:size-3.5" />}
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
