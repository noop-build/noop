// Pure mapping from AI SDK UIMessage parts and chat status to what ChatMessages renders.
import type {
  ChatStatus,
  DynamicToolUIPart,
  FileUIPart,
  ReasoningUIPart,
  SourceDocumentUIPart,
  SourceUrlUIPart,
  TextUIPart,
  ToolUIPart,
  UIMessage,
} from 'ai'

export type ChatToolPart = ToolUIPart | DynamicToolUIPart
export type ChatSourcePart = SourceUrlUIPart | SourceDocumentUIPart
export type ChatDataPart = { type: `data-${string}`; id?: string; data: unknown }

/** One node of a steps timeline. `thinking` is the agent between steps. */
export type ChatStepItem =
  | { kind: 'reasoning'; key: string; part: ReasoningUIPart; streaming: boolean }
  | { kind: 'tool'; key: string; part: ChatToolPart; toolName: string }
  | { kind: 'thinking'; key: string }

/** One rendered block of a message. Sources are gathered into a single row after the content. */
export type ChatMessageBlock =
  | { kind: 'text'; key: string; part: TextUIPart; streaming: boolean }
  | { kind: 'steps'; key: string; items: ChatStepItem[] }
  | { kind: 'file'; key: string; part: FileUIPart; image: boolean }
  | { kind: 'tool'; key: string; part: ChatToolPart; toolName: string; dynamic: boolean }
  | { kind: 'data'; key: string; part: ChatDataPart; name: string }
  | { kind: 'sources'; key: string; parts: ChatSourcePart[] }

export function isChatToolPart(part: { type: string }): part is ChatToolPart {
  return part.type === 'dynamic-tool' || part.type.startsWith('tool-')
}

export function chatToolName(part: ChatToolPart): string {
  return part.type === 'dynamic-tool' ? part.toolName : part.type.slice('tool-'.length)
}

/**
 * Text, steps, files, tools and data in order; step-start, custom and other parts are skipped.
 * Reasoning is always a step, a tool part only when `isStep` says so; consecutive steps share one block.
 * `thinking` appends a "Thinking…" step at the end of the content.
 */
export function chatMessageBlocks(
  message: UIMessage,
  options: {
    isStep?: (tool: { part: ChatToolPart; toolName: string; dynamic: boolean }) => boolean
    thinking?: boolean
  } = {},
): ChatMessageBlock[] {
  const blocks: ChatMessageBlock[] = []
  const sources: ChatSourcePart[] = []
  const pushStep = (item: ChatStepItem) => {
    const last = blocks.at(-1)
    if (last?.kind === 'steps') last.items.push(item)
    // Keyed by its first item so the block keeps its identity as steps are added.
    else blocks.push({ kind: 'steps', key: `${item.key}:steps`, items: [item] })
  }
  message.parts.forEach((part, index) => {
    const key = `${message.id}:${index}`
    if (part.type === 'text') {
      if (part.text.length > 0) blocks.push({ kind: 'text', key, part, streaming: part.state === 'streaming' })
    } else if (part.type === 'reasoning') {
      if (part.text.length > 0 || part.state === 'streaming') {
        pushStep({ kind: 'reasoning', key, part, streaming: part.state === 'streaming' })
      }
    } else if (part.type === 'file') {
      blocks.push({ kind: 'file', key, part, image: part.mediaType.startsWith('image') })
    } else if (part.type === 'source-url' || part.type === 'source-document') {
      sources.push(part)
    } else if (isChatToolPart(part)) {
      const toolName = chatToolName(part)
      const dynamic = part.type === 'dynamic-tool'
      const toolKey = part.toolCallId || key
      if (options.isStep?.({ part, toolName, dynamic })) pushStep({ kind: 'tool', key: toolKey, part, toolName })
      else blocks.push({ kind: 'tool', key: toolKey, part, toolName, dynamic })
    } else if (part.type.startsWith('data-')) {
      const data = part as ChatDataPart
      blocks.push({ kind: 'data', key: data.id ? `${key}:${data.id}` : key, part: data, name: data.type.slice('data-'.length) })
    }
  })
  if (options.thinking) pushStep({ kind: 'thinking', key: `${message.id}:thinking` })
  if (sources.length > 0) blocks.push({ kind: 'sources', key: `${message.id}:sources`, parts: sources })
  return blocks
}

/** What the default tool card shows for a tool part. */
export type ChatToolView =
  | { kind: 'running'; streamingInput: boolean }
  | { kind: 'approval'; approvalId: string; reason?: string }
  | { kind: 'output'; preliminary: boolean }
  | { kind: 'error'; errorText: string }
  | { kind: 'denied'; reason?: string }

export function chatToolView(part: ChatToolPart): ChatToolView {
  switch (part.state) {
    case 'input-streaming':
      return { kind: 'running', streamingInput: true }
    case 'input-available':
      return { kind: 'running', streamingInput: false }
    case 'approval-requested':
      // An automatic approval is decided without the user; it reads as running until it resolves.
      return part.approval.isAutomatic
        ? { kind: 'running', streamingInput: false }
        : { kind: 'approval', approvalId: part.approval.id, reason: part.approval.requestReason }
    case 'approval-responded':
      return part.approval.approved
        ? { kind: 'running', streamingInput: false }
        : { kind: 'denied', reason: part.approval.reason }
    case 'output-available':
      return { kind: 'output', preliminary: part.preliminary === true }
    case 'output-error':
      return { kind: 'error', errorText: part.errorText }
    case 'output-denied':
      return { kind: 'denied', reason: part.approval.reason }
  }
}

/** The error row after the messages. */
export type ChatStatusView = { kind: 'idle' } | { kind: 'error'; message: string }

export function chatStatusView(status: ChatStatus | undefined, error?: Error | null): ChatStatusView {
  if (status === 'error' || error) {
    return { kind: 'error', message: error?.message || 'Something went wrong.' }
  }
  return { kind: 'idle' }
}

/** Where the "Thinking…" step goes while a reply is pending: none, its own row after the messages, or the end of the last message. */
export type ChatThinkingPlacement = 'none' | 'after-messages' | 'last-message'

export function chatThinkingPlacement(
  status: ChatStatus | undefined,
  messages: readonly UIMessage[],
  error?: Error | null,
): ChatThinkingPlacement {
  if ((status !== 'submitted' && status !== 'streaming') || error) return 'none'
  const last = messages.at(-1)
  if (!last || last.role !== 'assistant') return 'after-messages'
  // A streaming text or reasoning part, or a running tool, already shows the agent at work.
  const live = last.parts.some((part) =>
    part.type === 'text' || part.type === 'reasoning'
      ? part.state === 'streaming'
      : isChatToolPart(part) && chatToolView(part).kind === 'running',
  )
  return live ? 'none' : 'last-message'
}
