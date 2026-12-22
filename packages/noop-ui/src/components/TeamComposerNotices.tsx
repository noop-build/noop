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
    <div aria-label="Member requests" className="ucu:mx-2 ucu:mb-2 ucu:max-h-80 ucu:space-y-2 ucu:overflow-y-auto">
      {approvals.map((approval) => (
        <div key={approval.approvalId}>
          <p className="ucu:text-[11px] ucu:font-medium ucu:text-muted-foreground">{memberName(approval.threadId)}</p>
          <div className="ucu:[&>section]:mt-1">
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
          <p className="ucu:text-[11px] ucu:font-medium ucu:text-muted-foreground">{memberName(request.threadId)}</p>
          <div className="ucu:[&>section]:mt-1">
            <UserInputCard
              request={request}
              disabled={respondingId !== null}
              onSubmit={(answers) => respond(request.inputRequestId, () => onUserInput(request, answers))}
            />
          </div>
        </div>
      ))}
      {error ? (
        <p role="alert" className="ucu:text-xs ucu:break-words ucu:text-destructive">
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
      className="ucu:mx-2 ucu:max-h-60 ucu:divide-y ucu:divide-border-subtle ucu:overflow-y-auto ucu:rounded-t-xl ucu:border ucu:border-b-0 ucu:border-composer-border ucu:bg-muted/70 ucu:px-2.5 ucu:py-1"
    >
      {error ? (
        <li role="alert" className="ucu:flex ucu:items-center ucu:gap-2 ucu:py-1.5 ucu:text-xs ucu:text-destructive">
          <span className="ucu:min-w-0 ucu:flex-1 ucu:break-words">{error}</span>
          <button
            type="button"
            aria-label="Dismiss"
            onClick={() => setError(null)}
            className="ucu:shrink-0 ucu:cursor-pointer ucu:rounded-md ucu:p-1 ucu:text-muted-foreground ucu:transition-colors ucu:hover:bg-accent ucu:hover:text-foreground ucu:focus-visible:ring-2 ucu:focus-visible:ring-ring"
          >
            <X aria-hidden="true" className="ucu:size-3.5" />
          </button>
        </li>
      ) : null}
      {limitedUntil ? (
        <li className="ucu:py-1.5 ucu:text-xs ucu:text-muted-foreground">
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
          <li key={id} data-team-message-id={id} className="ucu:py-1.5 ucu:text-xs">
            <div className="ucu:flex ucu:min-w-0 ucu:items-center ucu:gap-2">
              <Inbox aria-hidden="true" className="ucu:size-3.5 ucu:shrink-0 ucu:text-muted-foreground" />
              <span className="ucu:shrink-0 ucu:font-medium ucu:text-foreground">{sender}</span>
              <span className="ucu:shrink-0 ucu:text-muted-foreground">{message.kind}</span>
              <p className="ucu:min-w-0 ucu:flex-1 ucu:truncate ucu:text-sm ucu:text-foreground" title={message.body}>
                {firstLine}
              </p>
              <span className="ucu:shrink-0 ucu:text-[11px] ucu:text-muted-foreground">Not delivered yet</span>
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
                  className="ucu:shrink-0 ucu:rounded-md ucu:p-1 ucu:text-muted-foreground ucu:hover:bg-accent ucu:hover:text-foreground"
                >
                  <ChevronDown aria-hidden="true" className={cn('ucu:size-3.5 ucu:transition-transform', expanded && 'ucu:rotate-180')} />
                </button>
              ) : null}
              {canSteer ? (
                <button
                  type="button"
                  aria-label={`Steer message from ${sender}`}
                  title="Deliver this message into the running turn"
                  disabled={pendingId !== null}
                  onClick={() => run(id, () => onSteer(message))}
                  className="ucu:flex ucu:shrink-0 ucu:cursor-pointer ucu:items-center ucu:gap-1 ucu:rounded-md ucu:px-1.5 ucu:py-1 ucu:text-xs ucu:text-muted-foreground ucu:transition-colors ucu:hover:bg-accent ucu:hover:text-foreground ucu:focus-visible:ring-2 ucu:focus-visible:ring-ring ucu:disabled:cursor-not-allowed ucu:disabled:opacity-40"
                >
                  <CornerDownRight aria-hidden="true" className="ucu:size-3.5" />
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
                className="ucu:shrink-0 ucu:cursor-pointer ucu:rounded-md ucu:p-1.5 ucu:text-muted-foreground ucu:transition-colors ucu:hover:bg-accent ucu:hover:text-foreground ucu:focus-visible:ring-2 ucu:focus-visible:ring-ring ucu:disabled:cursor-not-allowed ucu:disabled:opacity-40"
              >
                <Trash2 aria-hidden="true" className="ucu:size-3.5" />
              </button>
            </div>
            {expanded ? (
              <p className="ucu:mt-1.5 ucu:max-h-48 ucu:overflow-y-auto ucu:pl-5.5 ucu:text-xs ucu:leading-relaxed ucu:whitespace-pre-wrap ucu:break-words ucu:text-foreground">
                {message.body}
              </p>
            ) : null}
          </li>
        )
      })}
    </ol>
  )
}
