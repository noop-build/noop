import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { TeamParty } from '@noop-build/agent-runtime-contracts'
import { Alert, AlertDescription } from './ui/alert'
import { Badge } from './ui/badge'
import { Button } from './ui/button'
import { cn } from '../lib/utils'
import {
  applyMentionPick,
  findMentionQuery,
  mentionCandidates,
  mentionUnavailableReason,
} from '../team-mention-model'
import { ipcErrorMessage } from '../bots-ui-model'
import { LocalAgentIcon } from './LocalAgentIcon'

export type TeamComposerProps = {
  teamId: string
  parties: TeamParty[]
  onPost: (input: { teamId: string; body: string; mentions: string[] }) => Promise<unknown>
}

/** Posts to the team channel as the user. Mentions are structured, never parsed from the text. */
export function TeamComposer({ teamId, parties, onPost }: TeamComposerProps) {
  const listboxId = useId()
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const pendingCaretRef = useRef<number | null>(null)
  const [body, setBody] = useState('')
  const [caret, setCaret] = useState(0)
  const [mentions, setMentions] = useState<string[]>([])
  const [activeIndex, setActiveIndex] = useState(0)
  const [dismissedStart, setDismissedStart] = useState<number | null>(null)
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const query = findMentionQuery(body, caret)
  const queryText = query?.query ?? null
  const candidates = useMemo(
    () => (queryText === null ? [] : mentionCandidates(parties, queryText, mentions)),
    [parties, queryText, mentions]
  )
  // Unavailable members sort last, so the pickable ones are a prefix the arrow keys cycle through.
  const pickable = candidates.filter((party) => mentionUnavailableReason(party) === null).length
  const listOpen = query !== null && query.start !== dismissedStart && candidates.length > 0
  const active = Math.min(activeIndex, Math.max(pickable - 1, 0))

  useLayoutEffect(() => {
    const next = pendingCaretRef.current
    if (next === null || !textareaRef.current) return
    pendingCaretRef.current = null
    textareaRef.current.setSelectionRange(next, next)
  }, [body])

  const syncCaret = () => setCaret(textareaRef.current?.selectionStart ?? 0)

  const pick = (party: TeamParty) => {
    if (!query) return
    const next = applyMentionPick(body, query, party.name, mentions)
    pendingCaretRef.current = next.caret
    setBody(next.text)
    setCaret(next.caret)
    setMentions(next.mentions)
    setActiveIndex(0)
    textareaRef.current?.focus()
  }

  const send = async () => {
    const text = body.trim()
    if (!text || sending) return
    setSending(true)
    setError(null)
    try {
      // The broker names the leader `leader`; chips keep its bot name.
      const leaderName = parties.find((p) => p.role === 'leader')?.name
      await onPost({
        teamId,
        body: text,
        mentions: mentions.map((name) => (name === leaderName ? 'leader' : name)),
      })
      setBody('')
      setCaret(0)
      setMentions([])
    } catch (caught) {
      setError(ipcErrorMessage(caught))
    } finally {
      setSending(false)
    }
  }

  const onKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return
    if (listOpen) {
      if (event.key === 'ArrowDown' && pickable > 0) {
        event.preventDefault()
        setActiveIndex((active + 1) % pickable)
        return
      }
      if (event.key === 'ArrowUp' && pickable > 0) {
        event.preventDefault()
        setActiveIndex((active - 1 + pickable) % pickable)
        return
      }
      if ((event.key === 'Enter' || event.key === 'Tab') && pickable > 0) {
        event.preventDefault()
        const party = candidates[active]
        if (party) pick(party)
        return
      }
      if (event.key === 'Escape') {
        event.preventDefault()
        setDismissedStart(query.start)
        return
      }
    }
    const target = event.currentTarget
    if (
      event.key === 'Backspace' &&
      mentions.length > 0 &&
      target.selectionStart === 0 &&
      target.selectionEnd === 0
    ) {
      event.preventDefault()
      setMentions(mentions.slice(0, -1))
      return
    }
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault()
      void send()
    }
  }

  const handlers = mentions.length === 0 ? 'Leader will handle this' : `${mentions.join(', ')} will handle this`

  return (
    <div className="space-y-1.5" data-testid="team-composer">
      {error ? (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}
      {listOpen ? (
        <div
          id={listboxId}
          role="listbox"
          aria-label="Mention a team member"
          data-testid="team-mention-menu"
          className="max-h-48 overflow-y-auto rounded-xl border bg-popover p-1 text-popover-foreground shadow-lg"
        >
          {candidates.map((party, index) => {
            const unavailable = mentionUnavailableReason(party)
            return (
              <button
                key={party.name}
                id={`${listboxId}-option-${index}`}
                type="button"
                role="option"
                aria-selected={unavailable === null && index === active}
                aria-disabled={unavailable !== null || undefined}
                onMouseDown={(event) => event.preventDefault()}
                onClick={unavailable === null ? () => pick(party) : undefined}
                className={cn(
                  'flex w-full items-center gap-1.5 rounded-lg px-2 py-1 text-left text-xs transition-colors',
                  unavailable !== null
                    ? 'cursor-not-allowed opacity-60'
                    : index === active ? 'cursor-pointer bg-accent text-foreground' : 'cursor-pointer hover:bg-accent/60'
                )}
              >
                <LocalAgentIcon agentId={party.agentId} size={13} />
                <span className="min-w-0 truncate font-medium">{party.name}</span>
                <PartyBadges party={party} />
                {unavailable !== null ? (
                  <span className={cn('min-w-0 truncate text-[11px]', party.status === 'failed' ? 'text-destructive' : 'text-muted-foreground')}>
                    {unavailable}
                  </span>
                ) : null}
                <span className="ml-auto shrink-0 text-[11px] text-muted-foreground">
                  {party.agentId}{unavailable === null ? ` · ${party.status}` : ''}
                </span>
              </button>
            )
          })}
        </div>
      ) : null}
      <div className="flex flex-wrap items-center gap-1 rounded-md border border-input bg-field px-2 py-1.5 shadow-2xs transition-colors focus-within:border-composer-focus">
        {mentions.map((name) => (
          <Badge
            key={name}
            variant="secondary"
            data-testid="team-mention-chip"
            className="rounded-sm px-1.5 py-0 text-[11px] font-medium"
          >
            @{name}
          </Badge>
        ))}
        <textarea
          ref={textareaRef}
          rows={2}
          value={body}
          aria-label="Message the team"
          aria-expanded={listOpen || undefined}
          aria-controls={listOpen ? listboxId : undefined}
          aria-activedescendant={listOpen && pickable > 0 ? `${listboxId}-option-${active}` : undefined}
          placeholder="Message the team, @ to mention"
          className="min-w-24 flex-1 resize-none bg-transparent text-xs text-foreground outline-none placeholder:text-muted-foreground"
          onChange={(event) => {
            const next = event.target.value
            const nextCaret = event.target.selectionStart
            setBody(next)
            setCaret(nextCaret)
            // Esc keeps the list closed while the caret stays in the same @token.
            if (findMentionQuery(next, nextCaret)?.start !== dismissedStart) setDismissedStart(null)
            setActiveIndex(0)
          }}
          onSelect={syncCaret}
          onKeyDown={onKeyDown}
        />
      </div>
      <div className="flex items-center justify-between gap-2">
        <span className="min-w-0 truncate text-[11px] text-muted-foreground" data-testid="team-composer-handlers">
          {handlers}
        </span>
        <Button
          type="button"
          size="xs"
          disabled={!body.trim() || sending}
          onClick={() => void send()}
        >
          Send
        </Button>
      </div>
    </div>
  )
}

export function PartyBadges({ party }: { party: TeamParty }) {
  return (
    <>
      {party.role === 'leader' ? (
        <Badge variant="secondary" className="shrink-0 rounded-sm px-1 py-0 text-[10px] font-normal">
          leader
        </Badge>
      ) : null}
      {party.temporary ? (
        <Badge variant="outline" className="shrink-0 rounded-sm px-1 py-0 text-[10px] font-normal text-muted-foreground">
          temporary
        </Badge>
      ) : null}
    </>
  )
}
