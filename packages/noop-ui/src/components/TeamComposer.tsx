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
    <div className="ucu:space-y-1.5" data-testid="team-composer">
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
          className="ucu:max-h-48 ucu:overflow-y-auto ucu:rounded-xl ucu:border ucu:bg-popover ucu:p-1 ucu:text-popover-foreground ucu:shadow-lg"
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
                  'ucu:flex ucu:w-full ucu:items-center ucu:gap-1.5 ucu:rounded-lg ucu:px-2 ucu:py-1 ucu:text-left ucu:text-xs ucu:transition-colors',
                  unavailable !== null
                    ? 'ucu:cursor-not-allowed ucu:opacity-60'
                    : index === active ? 'ucu:cursor-pointer ucu:bg-accent ucu:text-foreground' : 'ucu:cursor-pointer ucu:hover:bg-accent/60'
                )}
              >
                <LocalAgentIcon agentId={party.agentId} size={13} />
                <span className="ucu:min-w-0 ucu:truncate ucu:font-medium">{party.name}</span>
                <PartyBadges party={party} />
                {unavailable !== null ? (
                  <span className={cn('ucu:min-w-0 ucu:truncate ucu:text-[11px]', party.status === 'failed' ? 'ucu:text-destructive' : 'ucu:text-muted-foreground')}>
                    {unavailable}
                  </span>
                ) : null}
                <span className="ucu:ml-auto ucu:shrink-0 ucu:text-[11px] ucu:text-muted-foreground">
                  {party.agentId}{unavailable === null ? ` · ${party.status}` : ''}
                </span>
              </button>
            )
          })}
        </div>
      ) : null}
      <div className="ucu:flex ucu:flex-wrap ucu:items-center ucu:gap-1 ucu:rounded-md ucu:border ucu:border-input ucu:bg-field ucu:px-2 ucu:py-1.5 ucu:shadow-2xs ucu:transition-colors ucu:focus-within:border-composer-focus">
        {mentions.map((name) => (
          <Badge
            key={name}
            variant="secondary"
            data-testid="team-mention-chip"
            className="ucu:rounded-sm ucu:px-1.5 ucu:py-0 ucu:text-[11px] ucu:font-medium"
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
          className="ucu:min-w-24 ucu:flex-1 ucu:resize-none ucu:bg-transparent ucu:text-xs ucu:text-foreground ucu:outline-none ucu:placeholder:text-muted-foreground"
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
      <div className="ucu:flex ucu:items-center ucu:justify-between ucu:gap-2">
        <span className="ucu:min-w-0 ucu:truncate ucu:text-[11px] ucu:text-muted-foreground" data-testid="team-composer-handlers">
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
        <Badge variant="secondary" className="ucu:shrink-0 ucu:rounded-sm ucu:px-1 ucu:py-0 ucu:text-[10px] ucu:font-normal">
          leader
        </Badge>
      ) : null}
      {party.temporary ? (
        <Badge variant="outline" className="ucu:shrink-0 ucu:rounded-sm ucu:px-1 ucu:py-0 ucu:text-[10px] ucu:font-normal ucu:text-muted-foreground">
          temporary
        </Badge>
      ) : null}
    </>
  )
}
