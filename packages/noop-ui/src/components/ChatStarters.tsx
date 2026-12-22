import type { ReactNode } from 'react'
import { cn } from '../lib/utils'

export type ChatStartersProps = {
  prompts: string[]
  onPick: (text: string) => void
  /** Muted text above the prompts. */
  note?: ReactNode
  className?: string
}

/** Example prompts for an empty chat, e.g. as `ChatMessages`' `emptyState`. */
export function ChatStarters({ prompts, onPick, note, className }: ChatStartersProps) {
  return (
    // emptyState renders in a host slot; data-chat-ui brings the package's element reset back.
    <div data-chat-ui="" className={cn('ucu:flex ucu:flex-col ucu:items-start ucu:gap-2 ucu:text-sm', className)}>
      {note ? <p className="ucu:mb-1 ucu:text-muted-foreground">{note}</p> : null}
      {prompts.map((prompt) => (
        <button
          key={prompt}
          type="button"
          onClick={() => onPick(prompt)}
          className="ucu:cursor-pointer ucu:rounded-lg ucu:border ucu:border-primary/25 ucu:bg-primary/8 ucu:px-3 ucu:py-1.5 ucu:text-left ucu:text-primary ucu:transition-colors ucu:hover:border-primary/45 ucu:hover:bg-primary/14"
        >
          {prompt}
        </button>
      ))}
    </div>
  )
}
