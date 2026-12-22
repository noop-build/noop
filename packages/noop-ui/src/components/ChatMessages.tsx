import { useEffect, useState, type FormEvent, type HTMLAttributes, type ReactNode } from 'react'
import type {
  ChatStatus,
  ToolUIPart,
  UIDataTypes,
  UIMessage,
  UITools,
} from 'ai'
import { AlertCircle, ExternalLink, FileText, Globe, RotateCcw, ShieldAlert } from 'lucide-react'
import {
  chatMessageBlocks,
  chatStatusView,
  chatThinkingPlacement,
  chatToolView,
  type ChatMessageBlock,
  type ChatSourcePart,
  type ChatStepItem,
  type ChatToolPart,
  type ChatToolView,
} from '../chat-message-model'
import { Message, MessageContent, MessageResponse } from './ai-elements/message'
import { ChatSteps, type ChatStepsItem } from './ChatSteps'
import { Tool, ToolContent, ToolHeader, ToolInput, ToolOutput, type ToolDisplayState } from './ai-elements/tool'
import { Button } from './ui/button'
import { cn } from '../lib/utils'

type ToolsOf<M extends UIMessage> = M extends UIMessage<unknown, UIDataTypes, infer T> ? T : UITools
type DataOf<M extends UIMessage> = M extends UIMessage<unknown, infer D, UITools> ? D : UIDataTypes

/** `useChat().addToolApprovalResponse`. */
export type ChatToolApprovalHandler = (response: { id: string; approved: boolean; reason?: string }) => void

export type ChatToolRendererProps<M extends UIMessage = UIMessage, NAME extends string = string> = {
  part: Extract<ToolUIPart<ToolsOf<M>>, { type: `tool-${NAME}` }>
  toolName: NAME
  message: M
  /** Answers a pending approval (no-op unless the part is `approval-requested`). */
  approve: (reason?: string) => void
  deny: (reason?: string) => void
  /** True from an approve/deny click until the part leaves `approval-requested`. */
  busy: boolean
  /** The default card for this part, to wrap or fall back to. */
  defaultView: ReactNode
}

export type ChatToolStepProps<M extends UIMessage = UIMessage, NAME extends string = string> = Pick<
  ChatToolRendererProps<M, NAME>,
  'part' | 'toolName' | 'message'
>

/** One node of the steps timeline: what the tool is doing (`active`), did (`done`) or why it failed. */
export type ChatStepView = { state: 'active' | 'done' | 'error'; label: ReactNode; icon?: ReactNode }

/**
 * Return `undefined` for the default card, `null` to hide the part.
 * `step` draws the part as a timeline step instead (the renderer is then not called); `null` falls back to the renderer.
 */
export type ChatToolRenderer<M extends UIMessage = UIMessage, NAME extends string = string> = ((
  props: ChatToolRendererProps<M, NAME>,
) => ReactNode | undefined) & {
  step?: (props: ChatToolStepProps<M, NAME>) => ChatStepView | null
}

export type ChatToolRenderers<M extends UIMessage = UIMessage> = {
  [NAME in keyof ToolsOf<M> & string]?: ChatToolRenderer<M, NAME>
}

export type ChatDataPartRendererProps<M extends UIMessage = UIMessage, NAME extends string = string> = {
  part: { type: `data-${NAME}`; id?: string; data: DataOf<M>[NAME] }
  data: DataOf<M>[NAME]
  message: M
}

/** Data parts render only when mapped here. */
export type ChatDataPartRenderers<M extends UIMessage = UIMessage> = {
  [NAME in keyof DataOf<M> & string]?: (props: ChatDataPartRendererProps<M, NAME>) => ReactNode
}

export type ChatMessagesProps<M extends UIMessage = UIMessage> = {
  messages: M[]
  /** `useChat().status`: `submitted` shows "Thinking…". */
  status?: ChatStatus
  /** `useChat().error`: shown as an error row with Retry. */
  error?: Error | null
  /** `useChat().addToolApprovalResponse`. */
  onToolApproval?: ChatToolApprovalHandler
  /** `useChat().regenerate`: the error row's Retry. */
  onRegenerate?: () => void
  tools?: ChatToolRenderers<M>
  dataParts?: ChatDataPartRenderers<M>
  /** Shown when there are no messages. */
  emptyState?: ReactNode
  className?: string
}

/** Renders AI SDK `UIMessage[]`: text, reasoning, files, sources, tools (with approvals) and data parts. */
export function ChatMessages<M extends UIMessage = UIMessage>({
  messages,
  status,
  error,
  onToolApproval,
  onRegenerate,
  tools,
  dataParts,
  emptyState,
  className,
}: ChatMessagesProps<M>) {
  const statusView = chatStatusView(status, error)
  const thinking = chatThinkingPlacement(status, messages, error)
  const pending = status === 'submitted' || status === 'streaming'
  return (
    <div className={cn('ucu-root ucu:flex ucu:min-w-0 ucu:flex-col ucu:gap-5', className)}>
      {messages.length === 0 && statusView.kind === 'idle' && thinking === 'none' && emptyState ? (
        <div data-chat-slot="">{emptyState}</div>
      ) : null}
      {messages.map((message, index) => {
        const last = index === messages.length - 1
        return (
          <ChatMessageView
            key={message.id}
            message={message}
            live={pending && last}
            thinking={last && thinking === 'last-message'}
            tools={tools}
            dataParts={dataParts}
            onToolApproval={onToolApproval}
          />
        )
      })}
      {thinking === 'after-messages' ? (
        <div role="status">
          <ChatSteps items={[THINKING_STEP]} live />
        </div>
      ) : null}
      {statusView.kind === 'error' ? (
        <div
          role="alert"
          className="ucu:flex ucu:items-start ucu:gap-2 ucu:rounded-md ucu:border ucu:border-danger-border ucu:bg-danger-soft ucu:px-3 ucu:py-2 ucu:text-sm ucu:text-destructive-foreground"
        >
          <AlertCircle aria-hidden="true" className="ucu:mt-0.5 ucu:size-4 ucu:shrink-0" />
          <span className="ucu:min-w-0 ucu:flex-1 ucu:wrap-anywhere">{statusView.message}</span>
          {onRegenerate ? (
            <Button size="xs" variant="outline" onClick={onRegenerate}>
              <RotateCcw aria-hidden="true" />
              Retry
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}

const THINKING_STEP: ChatStepsItem = { key: 'thinking', state: 'active', label: 'Thinking…' }

function ChatMessageView<M extends UIMessage>({
  message,
  live,
  thinking,
  tools,
  dataParts,
  onToolApproval,
}: {
  message: M
  /** The reply is still coming and this is the last message. */
  live: boolean
  thinking: boolean
  tools?: ChatToolRenderers<M>
  dataParts?: ChatDataPartRenderers<M>
  onToolApproval?: ChatToolApprovalHandler
}) {
  const renderers = tools as Record<string, ChatToolRenderer<M> | undefined> | undefined
  // Each step view is computed once, while grouping, and drawn from here.
  const stepViews = new Map<ChatToolPart, ChatStepView>()
  const blocks = chatMessageBlocks(message, {
    thinking,
    isStep: ({ part, toolName, dynamic }) => {
      const view = dynamic ? null : renderers?.[toolName]?.step?.({ part: part as ChatToolStepProps<M>['part'], toolName, message })
      if (view) stepViews.set(part, view)
      return Boolean(view)
    },
  })
  if (blocks.length === 0) return null
  const isUser = message.role === 'user'
  const lastContent = blocks.at(-1)?.kind === 'sources' ? blocks.at(-2) : blocks.at(-1)
  return (
    <Message from={message.role} data-message-id={message.id}>
      <MessageContent className={cn(!isUser && 'ucu:w-full ucu:gap-3')}>
        {blocks.map((block) =>
          block.kind === 'steps' ? (
            <ChatSteps
              key={block.key}
              items={block.items.map((item) => stepsItem(item, stepViews))}
              live={live && block === lastContent}
            />
          ) : (
            <ChatBlock
              key={block.key}
              block={block}
              message={message}
              isUser={isUser}
              tools={tools}
              dataParts={dataParts}
              onToolApproval={onToolApproval}
            />
          ),
        )}
      </MessageContent>
    </Message>
  )
}

function stepsItem(item: ChatStepItem, stepViews: Map<ChatToolPart, ChatStepView>): ChatStepsItem {
  switch (item.kind) {
    case 'thinking':
      return { ...THINKING_STEP, key: item.key }
    case 'tool':
      return { key: item.key, ...stepViews.get(item.part)! }
    case 'reasoning':
      return {
        key: item.key,
        state: item.streaming ? 'active' : 'done',
        label: item.streaming ? 'Thinking…' : 'Thought',
        body: item.part.text ? <MessageResponse isAnimating={item.streaming}>{item.part.text}</MessageResponse> : undefined,
      }
  }
}

function ChatBlock<M extends UIMessage>({
  block,
  message,
  isUser,
  tools,
  dataParts,
  onToolApproval,
}: {
  block: Exclude<ChatMessageBlock, { kind: 'steps' }>
  message: M
  isUser: boolean
  tools?: ChatToolRenderers<M>
  dataParts?: ChatDataPartRenderers<M>
  onToolApproval?: ChatToolApprovalHandler
}) {
  switch (block.kind) {
    case 'text':
      return isUser ? (
        <p className="ucu:whitespace-pre-wrap ucu:wrap-anywhere">{block.part.text}</p>
      ) : (
        <MessageResponse isAnimating={block.streaming}>{block.part.text}</MessageResponse>
      )
    case 'file':
      return <ChatFile part={block.part} image={block.image} />
    case 'sources':
      return <ChatSources parts={block.parts} />
    case 'data': {
      const render = (dataParts as Record<string, ((props: unknown) => ReactNode) | undefined> | undefined)?.[block.name]
      if (!render) return null
      return <div data-chat-slot="">{render({ part: block.part, data: block.part.data, message })}</div>
    }
    case 'tool':
      return (
        <ChatToolPartView
          part={block.part}
          toolName={block.toolName}
          // Dynamic tools have no static type; they always get the default card.
          render={block.dynamic ? undefined : (tools as Record<string, ChatToolRenderer<M> | undefined> | undefined)?.[block.toolName]}
          message={message}
          onToolApproval={onToolApproval}
        />
      )
  }
}

function ChatToolPartView<M extends UIMessage>({
  part,
  toolName,
  render,
  message,
  onToolApproval,
}: {
  part: ChatToolPart
  toolName: string
  render?: ChatToolRenderer<M>
  message: M
  onToolApproval?: ChatToolApprovalHandler
}) {
  const view = chatToolView(part)
  const [answered, setAnswered] = useState(false)
  useEffect(() => {
    if (view.kind !== 'approval') setAnswered(false)
  }, [view.kind])
  const busy = answered && view.kind === 'approval'
  const respond = (approved: boolean, reason?: string) => {
    if (view.kind !== 'approval' || !onToolApproval || busy) return
    setAnswered(true)
    onToolApproval({ id: view.approvalId, approved, reason: reason?.trim() || undefined })
  }
  const approve = (reason?: string) => respond(true, reason)
  const deny = (reason?: string) => respond(false, reason)
  const defaultView = (
    <DefaultToolCard
      part={part}
      toolName={toolName}
      view={view}
      busy={busy}
      canRespond={Boolean(onToolApproval)}
      approve={approve}
      deny={deny}
    />
  )
  if (!render) return defaultView
  const custom = render({
    part: part as ChatToolRendererProps<M>['part'],
    toolName,
    message,
    approve,
    deny,
    busy,
    defaultView,
  })
  if (custom === undefined || custom === defaultView) return defaultView
  if (custom === null) return null
  return <div data-chat-slot="">{custom}</div>
}

function headerState(view: ChatToolView, part: ChatToolPart): ToolDisplayState {
  switch (view.kind) {
    case 'running':
      return 'input-available'
    case 'approval':
      return 'approval-requested'
    case 'denied':
      return 'output-denied'
    case 'error':
      return 'output-error'
    case 'output':
      return view.preliminary ? 'input-available' : part.state
  }
}

function DefaultToolCard({
  part,
  toolName,
  view,
  busy,
  canRespond,
  approve,
  deny,
}: {
  part: ChatToolPart
  toolName: string
  view: ChatToolView
  busy: boolean
  canRespond: boolean
  approve: (reason?: string) => void
  deny: (reason?: string) => void
}) {
  const header =
    part.type === 'dynamic-tool' ? (
      <ToolHeader type="dynamic-tool" toolName={toolName} title={part.title} state={headerState(view, part)} />
    ) : (
      <ToolHeader type={(part as ToolUIPart).type} title={part.title} state={headerState(view, part)} />
    )
  if (view.kind === 'approval') {
    return (
      <div
        data-tool-state="approval-requested"
        className="ucu:flex ucu:flex-col ucu:gap-2.5 ucu:rounded-lg ucu:border ucu:border-warning-border ucu:bg-warning-soft ucu:p-3"
      >
        <div className="ucu:flex ucu:items-center ucu:gap-1.5 ucu:text-sm ucu:font-medium ucu:text-foreground">
          <ShieldAlert aria-hidden="true" className="ucu:size-4 ucu:shrink-0 ucu:text-warning" />
          <span className="ucu:min-w-0 ucu:truncate">{part.title ?? toolName}</span>
        </div>
        {view.reason ? <p className="ucu:text-sm ucu:text-ink-secondary">{view.reason}</p> : null}
        {part.input !== undefined ? <ToolInput input={part.input} /> : null}
        <ApprovalActions busy={busy} disabled={!canRespond} approve={approve} deny={deny} />
      </div>
    )
  }
  const hasDetails = part.input !== undefined || view.kind === 'output' || view.kind === 'error'
  return (
    <Tool data-tool-state={part.state} defaultOpen={view.kind === 'error'}>
      {header}
      {view.kind === 'denied' && view.reason ? (
        <p className="ucu:mt-0.5 ucu:ml-5.5 ucu:text-xs ucu:text-muted-foreground">{view.reason}</p>
      ) : null}
      {hasDetails ? (
        <ToolContent>
          {part.input !== undefined ? <ToolInput input={part.input} /> : null}
          {view.kind === 'output' ? <ToolOutput output={part.output} errorText={undefined} /> : null}
          {view.kind === 'error' ? <ToolOutput output={undefined} errorText={view.errorText} /> : null}
        </ToolContent>
      ) : null}
    </Tool>
  )
}

function ApprovalActions({
  busy,
  disabled,
  approve,
  deny,
}: {
  busy: boolean
  disabled: boolean
  approve: (reason?: string) => void
  deny: (reason?: string) => void
}) {
  const [withReason, setWithReason] = useState(false)
  const [reason, setReason] = useState('')
  const off = busy || disabled
  if (withReason) {
    const submit = (event: FormEvent) => {
      event.preventDefault()
      deny(reason)
    }
    return (
      <form onSubmit={submit} className="ucu:flex ucu:flex-wrap ucu:items-center ucu:gap-2">
        <input
          autoFocus
          aria-label="Reason for denying"
          placeholder="Reason for denying"
          value={reason}
          onChange={(event) => setReason(event.target.value)}
          className="ucu:h-7 ucu:min-w-40 ucu:flex-1 ucu:rounded-md ucu:border ucu:border-input ucu:bg-field ucu:px-2 ucu:text-xs ucu:text-foreground ucu:outline-none ucu:focus-visible:border-ring"
        />
        <Button type="submit" size="sm" variant="outline" disabled={off}>
          Deny
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={() => setWithReason(false)}>
          Cancel
        </Button>
      </form>
    )
  }
  return (
    <div className="ucu:flex ucu:flex-wrap ucu:items-center ucu:gap-2">
      <Button size="sm" disabled={off} onClick={() => approve()}>
        Approve
      </Button>
      <Button size="sm" variant="outline" disabled={off} onClick={() => deny()}>
        Deny
      </Button>
      <Button size="sm" variant="link" disabled={off} onClick={() => setWithReason(true)}>
        Deny with reason
      </Button>
    </div>
  )
}

function ChatFile({ part, image }: { part: { url: string; mediaType: string; filename?: string }; image: boolean }) {
  const name = part.filename ?? part.mediaType
  if (image) {
    return (
      <a href={part.url} target="_blank" rel="noreferrer" className="ucu:block ucu:w-fit ucu:max-w-full">
        <img
          src={part.url}
          alt={name}
          className="ucu:max-h-40 ucu:max-w-[min(240px,100%)] ucu:rounded-md ucu:border ucu:border-border-subtle ucu:object-cover"
        />
      </a>
    )
  }
  return (
    <a
      href={part.url}
      target="_blank"
      rel="noreferrer"
      download={part.filename}
      className="ucu:inline-flex ucu:w-fit ucu:max-w-full ucu:items-center ucu:gap-1.5 ucu:rounded-md ucu:border ucu:border-border ucu:bg-card ucu:px-2 ucu:py-1 ucu:text-xs ucu:text-foreground ucu:hover:bg-accent"
    >
      <FileText aria-hidden="true" className="ucu:size-3.5 ucu:shrink-0 ucu:text-ink-icon" />
      <span className="ucu:min-w-0 ucu:truncate">{name}</span>
    </a>
  )
}

function sourceHost(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return url
  }
}

function ChatSources({ parts }: { parts: ChatSourcePart[] }) {
  return (
    <div className="ucu:flex ucu:flex-wrap ucu:items-center ucu:gap-1.5">
      <span className="ucu:text-xs ucu:text-muted-foreground">Sources</span>
      {parts.map((part) =>
        part.type === 'source-url' ? (
          <a
            key={part.sourceId}
            href={part.url}
            target="_blank"
            rel="noreferrer"
            title={part.url}
            className="ucu:inline-flex ucu:max-w-60 ucu:items-center ucu:gap-1 ucu:rounded-full ucu:border ucu:border-border ucu:px-2 ucu:py-0.5 ucu:text-xs ucu:text-ink-secondary ucu:hover:bg-accent ucu:hover:text-foreground"
          >
            <Globe aria-hidden="true" className="ucu:size-3 ucu:shrink-0" />
            <span className="ucu:truncate">{part.title ?? sourceHost(part.url)}</span>
            <ExternalLink aria-hidden="true" className="ucu:size-3 ucu:shrink-0 ucu:opacity-60" />
          </a>
        ) : (
          <span
            key={part.sourceId}
            title={part.filename ?? part.title}
            className="ucu:inline-flex ucu:max-w-60 ucu:items-center ucu:gap-1 ucu:rounded-full ucu:border ucu:border-border ucu:px-2 ucu:py-0.5 ucu:text-xs ucu:text-ink-secondary"
          >
            <FileText aria-hidden="true" className="ucu:size-3 ucu:shrink-0" />
            <span className="ucu:truncate">{part.title}</span>
          </span>
        ),
      )}
    </div>
  )
}

export type ToolStatusLineProps = Omit<HTMLAttributes<HTMLDivElement>, 'children'> & {
  icon?: ReactNode
  children: ReactNode
  /** `danger` for a failed call. */
  tone?: 'muted' | 'danger'
  /** Wraps long text instead of truncating it to one line. */
  wrap?: boolean
}

/** A quiet one-line tool summary ("Searched patients · 3 found") for custom tool renderers. Other props (role, aria-*, data-*) go on the root. */
export function ToolStatusLine({ icon, children, tone = 'muted', wrap = false, className, ...rest }: ToolStatusLineProps) {
  return (
    <div
      {...rest}
      className={cn(
        'ucu-root ucu:flex ucu:min-h-6 ucu:min-w-0 ucu:items-center ucu:gap-1.5 ucu:py-0.5 ucu:text-sm',
        tone === 'danger' ? 'ucu:text-destructive' : 'ucu:text-muted-foreground',
        className,
      )}
    >
      {icon ? (
        <span className="ucu:flex ucu:size-4 ucu:shrink-0 ucu:items-center ucu:justify-center ucu:[&_svg]:size-3.5">{icon}</span>
      ) : null}
      <span className={wrap ? 'ucu:min-w-0 ucu:break-words' : 'ucu:min-w-0 ucu:truncate'}>{children}</span>
    </div>
  )
}
