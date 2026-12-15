import { useState, type ReactNode } from 'react'
import { ChevronRight } from 'lucide-react'
import { defaultChatAccentForThread, getChatAccent } from '../lib/chat-accent'
import { cn } from '../lib/utils'

type TeamChatMessage = {
  id: string
  sender: string
  recipient: string
  body: string
  /** Shown as a small label unless it is a plain `message`. */
  kind?: string
  avatar?: ReactNode
}

/** A body this short has nothing to expand, so its row shows it in full. */
const SHORT_BODY = 120

export function TeamConversation({ messages }: { messages: readonly TeamChatMessage[] }) {
  return (
    <ol aria-label="Team conversation" className="grid min-w-0 list-none gap-1">
      {messages.map((message) => (
        <TeamMessageRow key={message.id} message={message} />
      ))}
    </ol>
  )
}

function TeamMessageRow({ message: { sender, recipient, body, kind, avatar } }: { message: TeamChatMessage }) {
  const [open, setOpen] = useState(false)
  const firstLine = body.trimStart().split('\n', 1)[0] ?? ''
  const collapsible = body.includes('\n') || body.length > SHORT_BODY
  const color = getChatAccent(defaultChatAccentForThread(sender)).bubble
  // Sender, recipient and body share one line when the pane is wide enough.
  // In a narrow pane the body drops to its own line under the names instead of
  // being squeezed into whatever is left beside them.
  const header = (
    <>
      <span aria-hidden="true" className="grid size-6 shrink-0 place-items-center">
        {avatar ?? (
          <span className="grid size-full place-items-center rounded-lg text-[10px] font-bold text-white" style={{ backgroundColor: color }}>
            {Array.from(sender).slice(0, 2).join('').toUpperCase()}
          </span>
        )}
      </span>
      <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2 leading-6">
        <strong className="max-w-full truncate font-semibold">{sender}</strong>
        <span className="max-w-full truncate text-xs text-muted-foreground">to {recipient}</span>
        {kind && kind !== 'message' ? (
          <span className="shrink-0 rounded-sm bg-muted px-1.5 text-[11px] text-muted-foreground">{kind}</span>
        ) : null}
        {collapsible ? (
          open ? null : (
            <span className="min-w-[min(100%,14rem)] flex-1 truncate text-muted-foreground">{firstLine}</span>
          )
        ) : (
          <span className="min-w-[min(100%,14rem)] flex-1 [overflow-wrap:anywhere]">{body}</span>
        )}
      </span>
      {collapsible ? (
        <ChevronRight
          aria-hidden="true"
          className={cn('mt-[5px] size-3.5 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none', open && 'rotate-90')}
        />
      ) : null}
    </>
  )
  return (
    <li className="min-w-0 text-sm">
      {collapsible ? (
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen((value) => !value)}
          className="flex w-full min-w-0 cursor-pointer items-start gap-2 rounded-md py-1 text-left transition-colors hover:bg-muted/50"
        >
          {header}
        </button>
      ) : (
        <div className="flex min-w-0 items-start gap-2 py-1">{header}</div>
      )}
      {collapsible && open ? (
        // Team messages are plain text whose single newlines matter (a done
        // report's sections), so they are not rendered as markdown.
        <div className="mt-1 ml-8 w-fit max-w-[calc(100%-2rem)] overflow-x-auto rounded-2xl rounded-tl-sm bg-muted px-3.5 py-2 leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]">
          {body}
        </div>
      ) : null}
    </li>
  )
}
