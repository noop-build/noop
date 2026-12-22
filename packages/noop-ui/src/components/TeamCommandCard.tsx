import type { ReactNode } from 'react'
import { Send } from 'lucide-react'
import type { OrchestrationSnapshot, TeamMessage } from '@noop-build/agent-runtime-contracts'
import type { TranscriptCommand, TranscriptCommandView } from './UnifiedTurnTranscript'
import { cn } from '../lib/utils'
import { readTeamCommand } from '../team-command'
import { teamSenderName } from '../bot-sidebar-model'

const SUBCOMMAND_LABEL: Record<string, string> = {
  send: 'Send',
  reply: 'Reply',
  done: 'Done',
  decline: 'Decline',
  recruit: 'Recruit',
}

const KIND_LABEL: Record<TeamMessage['kind'], string> = {
  message: 'Message',
  assignment: 'Task',
  question: 'Question',
  done: 'Done',
  decline: 'Decline',
  escalation: 'Escalation',
}

/**
 * The transcript's `renderCommand`: one quiet row per team message and a card per
 * recruit a `noop-orch` call produced, read from its receipts and the snapshot; null
 * (the generic row) when there is nothing to show or a message is no longer in the
 * snapshot. Message rows fold with the turn's work once it settles (the group chat
 * shows the messages); failures and recruits stay visible.
 */
export function renderTeamCommand(
  command: TranscriptCommand,
  snapshot: OrchestrationSnapshot
): TranscriptCommandView | null {
  const read = readTeamCommand(command)
  if (!read) return null
  if (read.failure) {
    return {
      node: (
        <TeamCommandCard
          title={`${SUBCOMMAND_LABEL[read.failure.subcommand] ?? read.failure.subcommand} failed`}
          failure={read.failure.reason}
        />
      ),
      replacesRow: false,
    }
  }
  const cards: ReactNode[] = []
  let missing = false
  read.receipts.forEach((receipt, index) => {
    if (receipt.kind === 'message') {
      const message = snapshot.messages.find((m) => m.messageId === receipt.messageId)
      if (!message) {
        missing = true
        return
      }
      const parties = snapshot.parties.filter((p) => p.teamId === message.teamId)
      // An ended team clears pendingFor, so its delivery state is unknown.
      const ended = Boolean(snapshot.teams.find((team) => team.teamId === message.teamId)?.endedAt)
      cards.push(
        <TeamMessageRow
          key={message.messageId}
          title={`${message.replyTo ? 'Reply' : KIND_LABEL[message.kind]} to ${message.to === 'team' ? 'team' : teamSenderName(message.to, parties)}`}
          body={message.body}
          pending={
            !ended && message.pendingFor.length > 0
              ? `Not delivered yet: ${message.pendingFor.map((name) => teamSenderName(name, parties)).join(', ')}`
              : null
          }
        />
      )
      return
    }
    cards.push(
      <TeamCommandCard
        key={`recruit-${index}`}
        title={receipt.failed ? `Recruit ${receipt.name} failed` : `Recruited ${receipt.name}`}
        failure={receipt.failed ? (receipt.lastError ?? 'The member could not start.') : null}
      />
    )
  })
  if (cards.length === 0) return null
  return {
    node: <div className="ucu:space-y-1.5">{cards}</div>,
    replacesRow: read.single && !missing,
    foldsWhenSettled: read.receipts.every((receipt) => receipt.kind === 'message'),
  }
}

/** A team message the bot sent, as one muted line: "Reply to X · first line"; the full text is its tooltip. */
function TeamMessageRow({ title, body, pending }: { title: string; body: string; pending: string | null }) {
  const firstLine = body.trimStart().split('\n', 1)[0] ?? ''
  return (
    <div
      className="ucu:flex ucu:min-w-0 ucu:items-center ucu:gap-2 ucu:text-sm ucu:text-muted-foreground"
      title={body}
      data-testid="team-command-row"
    >
      <Send aria-hidden="true" className="ucu:size-3.5 ucu:shrink-0" />
      <span className="ucu:shrink-0 ucu:font-medium ucu:text-foreground/80">{title}</span>
      {firstLine ? <span className="ucu:min-w-0 ucu:flex-1 ucu:truncate">· {firstLine}</span> : null}
      {pending ? <span className="ucu:shrink-0 ucu:text-xs">{pending}</span> : null}
    </div>
  )
}

/** A recruit, or a failed `noop-orch` call, as a bordered card that stays visible. */
function TeamCommandCard({ title, failure }: { title: string; failure: string | null }) {
  return (
    <div className="ucu:min-w-0 ucu:rounded-md ucu:border ucu:border-border-subtle ucu:px-2.5 ucu:py-1.5 ucu:text-sm" data-testid="team-command-card">
      <div className="ucu:flex ucu:min-w-0 ucu:items-start ucu:gap-2">
        <Send aria-hidden="true" className="ucu:mt-[5px] ucu:size-3.5 ucu:shrink-0 ucu:text-muted-foreground" />
        <span className={cn('ucu:min-w-0 ucu:truncate ucu:leading-6 ucu:font-medium', failure && 'ucu:text-destructive')}>{title}</span>
      </div>
      {failure ? <p className="ucu:mt-1 ucu:text-xs ucu:text-destructive ucu:[overflow-wrap:anywhere]">{failure}</p> : null}
    </div>
  )
}
