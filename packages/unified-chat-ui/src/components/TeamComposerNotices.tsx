import { useState } from 'react'
import { ChevronDown, CornerDownRight, Inbox, Trash2, X } from 'lucide-react'
import type { TeamMessage } from '@noop-build/agent-runtime-contracts'
import type { AgentApproval, AgentUserInput } from '../types'
import { ApprovalCard } from './ApprovalCard'
import { UserInputCard } from './UserInputCard'
import { confirmDialog } from '../lib/confirm-dialog'
import { cn } from '../lib/utils'
import { ipcErrorMessage } from '../bots-ui-model'
import { formatReset } from '../lib/format-reset'

const errorText = (error: unknown) => ipcErrorMessage(error)

export type MemberRequestsStripProps = {
  approvals: readonly AgentApproval[]
  userInputs: readonly AgentUserInput[]
  memberName: (threadId: string) => string
  onApproval: (approval: AgentApproval, choiceId: string, message?: string) => Promise<void>
  onUserInput: (request: AgentUserInput, answers: Record<string, string[]>) => Promise<void>
}

export type PendingTeamMessagesProps = {
  messages: readonly TeamMessage[]
  /** The chat's own party `limitedUntil`: set while its usage limit holds the messages. */
  limitedUntil: string | null
  senderName: (message: TeamMessage) => string
  canSteer: boolean
  onSteer: (message: TeamMessage) => Promise<void>
  onDelete: (message: TeamMessage) => Promise<void>
}

/**
 * In a leader chat: every pending approval and question of the team's members,
 * answered here with the same respond calls the member's own chat uses.
 */
export function MemberRequestsStrip({
  approvals,
  userInputs,
  memberName,
  onApproval,
  onUserInput,
}: MemberRequestsStripProps) {
  const [respondingId, setRespondingId] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  if (approvals.length === 0 && userInputs.length === 0) return null

  const respond = (id: string, run: () => Promise<void>) => {
    setRespondingId(id)
    setError(null)
    void run()
      .catch((cause: unknown) => setError(errorText(cause)))
      .finally(() => setRespondingId(null))
  }

  return (
    <div aria-label="Member requests" className="mx-2 mb-2 max-h-80 space-y-2 overflow-y-auto">
      {approvals.map((approval) => (
        <div key={approval.approvalId}>
          <p className="text-[11px] font-medium text-muted-foreground">{memberName(approval.threadId)}</p>
          <div className="[&>section]:mt-1">
            <ApprovalCard
              approval={approval}
              disabled={respondingId !== null}
              agentName={memberName(approval.threadId)}
              onRespond={(choiceId, message) =>
                respond(approval.approvalId, () => onApproval(approval, choiceId, message))
              }
            />
          </div>
        </div>
      ))}
      {userInputs.map((request) => (
        <div key={request.inputRequestId}>
          <p className="text-[11px] font-medium text-muted-foreground">{memberName(request.threadId)}</p>
          <div className="[&>section]:mt-1">
            <UserInputCard
              request={request}
              disabled={respondingId !== null}
              onSubmit={(answers) => respond(request.inputRequestId, () => onUserInput(request, answers))}
            />
          </div>
        </div>
      ))}
      {error ? (
        <p role="alert" className="text-xs break-words text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  )
}

/**
 * Team messages still waiting to be delivered to this chat, styled like the
 * composer's prompt queue. Steer delivers one into the running turn; Delete
 * drops it for this chat.
 */
export function PendingTeamMessages({
  messages,
  limitedUntil,
  senderName,
  canSteer,
  onSteer,
  onDelete,
}: PendingTeamMessagesProps) {
  const [expandedIds, setExpandedIds] = useState<ReadonlySet<string>>(() => new Set())
  const [pendingId, setPendingId] = useState<string | null>(null)
  // Held at strip level: the row is gone when its message was delivered meanwhile.
  const [error, setError] = useState<string | null>(null)
  if (messages.length === 0 && !error) return null

  const run = (id: string, action: () => Promise<void>) => {
    setPendingId(id)
    setError(null)
    void action()
      .catch((cause: unknown) => {
        const message = errorText(cause)
        setError(message.includes('is not pending for') ? 'That message is no longer waiting for this chat.' : message)
      })
      .finally(() => setPendingId(null))
  }

  return (
    <ol
      aria-label="Team messages not delivered yet"
      className="mx-2 max-h-60 divide-y divide-border-subtle overflow-y-auto rounded-t-xl border border-b-0 border-composer-border bg-muted/70 px-2.5 py-1"
    >
      {error ? (
        <li role="alert" className="flex items-center gap-2 py-1.5 text-xs text-destructive">
          <span className="min-w-0 flex-1 break-words">{error}</span>
          <button
            type="button"
            aria-label="Dismiss"
            onClick={() => setError(null)}
            className="shrink-0 cursor-pointer rounded-md p-1 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
          >
            <X aria-hidden="true" className="size-3.5" />
          </button>
        </li>
      ) : null}
      {limitedUntil ? (
        <li className="py-1.5 text-xs text-muted-foreground">
          {Number.isNaN(Date.parse(limitedUntil))
            ? 'Held until the usage limit resets'
            : `Held until the usage limit resets (${formatReset(Date.parse(limitedUntil) / 1000)})`}
        </li>
      ) : null}
      {messages.map((message) => {
        const id = message.messageId
        const sender = senderName(message)
        const firstLine = message.body.split('\n', 1)[0] ?? ''
        const isLong = message.body.length > 140 || message.body.includes('\n')
        const expanded = expandedIds.has(id)
        return (
          <li key={id} data-team-message-id={id} className="py-1.5 text-xs">
            <div className="flex min-w-0 items-center gap-2">
              <Inbox aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
              <span className="shrink-0 font-medium text-foreground">{sender}</span>
              <span className="shrink-0 text-muted-foreground">{message.kind}</span>
              <p className="min-w-0 flex-1 truncate text-sm text-foreground" title={message.body}>
                {firstLine}
              </p>
              <span className="shrink-0 text-[11px] text-muted-foreground">Not delivered yet</span>
              {isLong ? (
                <button
                  type="button"
                  aria-label={expanded ? 'Show less' : 'Show full message'}
                  aria-expanded={expanded}
                  onClick={() =>
                    setExpandedIds((prev) => {
                      const next = new Set(prev)
                      if (next.has(id)) next.delete(id)
                      else next.add(id)
                      return next
                    })
                  }
                  className="shrink-0 rounded-md p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
                >
                  <ChevronDown aria-hidden="true" className={cn('size-3.5 transition-transform', expanded && 'rotate-180')} />
                </button>
              ) : null}
              {canSteer ? (
                <button
                  type="button"
                  aria-label={`Steer message from ${sender}`}
                  title="Deliver this message into the running turn"
                  disabled={pendingId !== null}
                  onClick={() => run(id, () => onSteer(message))}
                  className="flex shrink-0 cursor-pointer items-center gap-1 rounded-md px-1.5 py-1 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <CornerDownRight aria-hidden="true" className="size-3.5" />
                  <span>{pendingId === id ? 'Steering…' : 'Steer'}</span>
                </button>
              ) : null}
              <button
                type="button"
                aria-label={`Delete message from ${sender}`}
                title="Delete"
                disabled={pendingId !== null}
                onClick={() =>
                  void confirmDialog(
                    `${message.from === 'user' ? 'Your' : `${sender}'s`} message will not be delivered to this chat. If it gave this chat its task, the task is cleared too.`,
                    {
                    title: 'Delete undelivered message?',
                    confirmLabel: 'Delete message',
                    destructive: true,
                    }
                  ).then((confirmed) => {
                    if (confirmed) run(id, () => onDelete(message))
                  })
                }
                className="shrink-0 cursor-pointer rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-40"
              >
                <Trash2 aria-hidden="true" className="size-3.5" />
              </button>
            </div>
            {expanded ? (
              <p className="mt-1.5 max-h-48 overflow-y-auto pl-5.5 text-xs leading-relaxed whitespace-pre-wrap break-words text-foreground">
                {message.body}
              </p>
            ) : null}
          </li>
        )
      })}
    </ol>
  )
}
