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
    <ol aria-label="Team conversation" className="ucu:grid ucu:min-w-0 ucu:list-none ucu:gap-1">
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
      <span aria-hidden="true" className="ucu:grid ucu:size-6 ucu:shrink-0 ucu:place-items-center">
        {avatar ?? (
          <span className="ucu:grid ucu:size-full ucu:place-items-center ucu:rounded-lg ucu:text-[10px] ucu:font-bold ucu:text-white" style={{ backgroundColor: color }}>
            {Array.from(sender).slice(0, 2).join('').toUpperCase()}
          </span>
        )}
      </span>
      <span className="ucu:flex ucu:min-w-0 ucu:flex-1 ucu:flex-wrap ucu:items-baseline ucu:gap-x-2 ucu:leading-6">
        <strong className="ucu:max-w-full ucu:truncate ucu:font-semibold">{sender}</strong>
        <span className="ucu:max-w-full ucu:truncate ucu:text-xs ucu:text-muted-foreground">to {recipient}</span>
        {kind && kind !== 'message' ? (
          <span className="ucu:shrink-0 ucu:rounded-sm ucu:bg-muted ucu:px-1.5 ucu:text-[11px] ucu:text-muted-foreground">{kind}</span>
        ) : null}
        {collapsible ? (
          open ? null : (
            <span className="ucu:min-w-[min(100%,14rem)] ucu:flex-1 ucu:truncate ucu:text-muted-foreground">{firstLine}</span>
          )
        ) : (
          <span className="ucu:min-w-[min(100%,14rem)] ucu:flex-1 ucu:[overflow-wrap:anywhere]">{body}</span>
        )}
      </span>
      {collapsible ? (
        <ChevronRight
          aria-hidden="true"
          className={cn('ucu:mt-[5px] ucu:size-3.5 ucu:shrink-0 ucu:text-muted-foreground ucu:transition-transform ucu:motion-reduce:transition-none', open && 'ucu:rotate-90')}
        />
      ) : null}
    </>
  )
  return (
    <li className="ucu:min-w-0 ucu:text-sm">
      {collapsible ? (
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen((value) => !value)}
          className="ucu:flex ucu:w-full ucu:min-w-0 ucu:cursor-pointer ucu:items-start ucu:gap-2 ucu:rounded-md ucu:py-1 ucu:text-left ucu:transition-colors ucu:hover:bg-muted/50"
        >
          {header}
        </button>
      ) : (
        <div className="ucu:flex ucu:min-w-0 ucu:items-start ucu:gap-2 ucu:py-1">{header}</div>
      )}
      {collapsible && open ? (
        // Team messages are plain text whose single newlines matter (a done
        // report's sections), so they are not rendered as markdown.
        <div className="ucu:mt-1 ucu:ml-8 ucu:w-fit ucu:max-w-[calc(100%-2rem)] ucu:overflow-x-auto ucu:rounded-2xl ucu:rounded-tl-sm ucu:bg-muted ucu:px-3.5 ucu:py-2 ucu:leading-relaxed ucu:whitespace-pre-wrap ucu:[overflow-wrap:anywhere]">
          {body}
        </div>
      ) : null}
    </li>
  )
}
