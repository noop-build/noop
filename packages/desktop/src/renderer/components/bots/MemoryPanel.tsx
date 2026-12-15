import { Check, Loader2, Pencil, Plus, Trash2, Undo2, X } from 'lucide-react'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { cn } from '@/lib/utils'
import type { BotRecord, MemoryFile, MemoryTarget } from '../../../core/bots'
import {
  ipcErrorMessage,
  memoryBudget,
  memoryEventIndicator,
  projectedMemoryChars,
  undoableMemoryEventIds,
} from '@noop-build/unified-chat-ui'
import { useMemoryEvents } from '../../hooks/useMemoryEvents'
import { confirmDialog } from '@/lib/confirm-dialog'

/** One memory file (USER.md or a bot's MEMORY.md): entries, budget, and recent changes with undo. */
export function MemoryPanel({
  target,
  bots,
  emptyHint,
}: {
  target: MemoryTarget
  bots: readonly BotRecord[]
  emptyHint: string
}) {
  const targetKey = target.layer === 'user' ? 'user' : `bot:${target.botId}`
  const [file, setFile] = useState<MemoryFile | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [draft, setDraft] = useState('')
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editText, setEditText] = useState('')

  const allEvents = useMemoryEvents()
  const targetBotId = target.layer === 'bot' ? target.botId : null
  const events = useMemo(
    () =>
      allEvents.filter((event) =>
        targetBotId === null
          ? event.layer === 'user'
          : event.layer === 'bot' && event.botId === targetBotId
      ),
    [allEvents, targetBotId]
  )
  const latestEventId = events[0]?.id ?? null
  const undoable = useMemo(() => undoableMemoryEventIds(allEvents), [allEvents])

  const load = useCallback(async () => {
    try {
      setFile(await window.noopDesktop.memory.read(target))
      setLoadError(null)
    } catch (error) {
      setLoadError(ipcErrorMessage(error))
    }
    // targetKey identifies the target; the object itself may be re-created each render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [targetKey])

  // Reload on open and whenever a write to this file lands (from a bot or here).
  useEffect(() => {
    void load()
  }, [load, latestEventId])

  useEffect(() => {
    setDraft('')
    setEditingId(null)
    setActionError(null)
  }, [targetKey])

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true)
    setActionError(null)
    try {
      await fn()
      await load()
      return true
    } catch (error) {
      setActionError(ipcErrorMessage(error))
      return false
    } finally {
      setBusy(false)
    }
  }

  const entries = file?.entries ?? []
  const limit = file?.limit ?? 0
  const budget = memoryBudget(file?.chars ?? 0, limit)
  const projectedAdd = draft.trim() ? projectedMemoryChars(entries, draft) : null
  const addOverBudget = projectedAdd !== null && limit > 0 && projectedAdd > limit
  const projectedEdit = editingId ? projectedMemoryChars(entries, editText, editingId) : null
  const editOverBudget = projectedEdit !== null && limit > 0 && projectedEdit > limit

  return (
    <div className="grid gap-4" data-testid={`memory-panel-${targetKey}`}>
      <BudgetMeter percent={budget.percent} tone={budget.tone} label={budget.label} entryCount={entries.length} />

      {loadError ? <ErrorLine message={loadError} /> : null}

      {file && entries.length === 0 ? (
        <p className="rounded-lg border border-dashed border-border px-4 py-5 text-center text-xs leading-relaxed text-muted-foreground">
          {emptyHint}
        </p>
      ) : null}

      {entries.length > 0 ? (
        <ul className="grid gap-1.5" aria-label="Memory entries">
          {entries.map((entry) =>
            editingId === entry.id ? (
              <li key={entry.id} className="grid gap-2 rounded-lg border border-primary/50 bg-card p-2.5">
                <Textarea
                  autoFocus
                  aria-label="Edit memory entry"
                  value={editText}
                  rows={3}
                  className="resize-y text-[13px]"
                  onChange={(event) => setEditText(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Escape') {
                      event.stopPropagation()
                      setEditingId(null)
                    }
                  }}
                />
                <div className="flex items-center justify-between gap-2">
                  <span className={cn('text-[10.5px] tabular-nums', editOverBudget ? 'text-destructive' : 'text-muted-foreground')}>
                    {editOverBudget ? 'Over the memory limit — shorten it or remove another entry.' : `${projectedEdit?.toLocaleString('en-US')} / ${limit.toLocaleString('en-US')} chars after saving`}
                  </span>
                  <div className="flex gap-1.5">
                    <Button type="button" size="xs" variant="ghost" onClick={() => setEditingId(null)}>
                      <X /> Cancel
                    </Button>
                    <Button
                      type="button"
                      size="xs"
                      disabled={busy || !editText.trim() || editOverBudget}
                      onClick={() =>
                        void run(() =>
                          window.noopDesktop.memory.edit(target, [
                            { action: 'patch', entryId: entry.id, content: editText },
                          ])
                        ).then((ok) => ok && setEditingId(null))
                      }
                    >
                      <Check /> Save
                    </Button>
                  </div>
                </div>
              </li>
            ) : (
              <li
                key={entry.id}
                className="group grid grid-cols-[minmax(0,1fr)_auto] items-start gap-2 rounded-lg border border-border-subtle bg-card px-3 py-2.5"
              >
                <p className="m-0 text-[13px] leading-relaxed whitespace-pre-wrap text-foreground wrap-anywhere">
                  {entry.text}
                </p>
                <div className="flex gap-0.5 opacity-60 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100">
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    aria-label="Edit entry"
                    disabled={busy}
                    onClick={() => {
                      setEditingId(entry.id)
                      setEditText(entry.text)
                    }}
                  >
                    <Pencil />
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    aria-label="Remove entry"
                    className="hover:text-destructive"
                    disabled={busy}
                    onClick={async () => {
                      if (
                        !(await confirmDialog(entry.text, {
                          title: 'Remove this memory?',
                          confirmLabel: 'Remove',
                          destructive: true,
                        }))
                      ) {
                        return
                      }
                      void run(() =>
                        window.noopDesktop.memory.edit(target, [{ action: 'remove', entryId: entry.id }])
                      )
                    }}
                  >
                    <Trash2 />
                  </Button>
                </div>
              </li>
            )
          )}
        </ul>
      ) : null}

      <form
        className="grid gap-2"
        onSubmit={(event) => {
          event.preventDefault()
          if (!draft.trim() || addOverBudget) return
          void run(() => window.noopDesktop.memory.edit(target, [{ action: 'add', content: draft }])).then(
            (ok) => ok && setDraft('')
          )
        }}
      >
        <Textarea
          aria-label="New memory entry"
          value={draft}
          rows={2}
          placeholder={
            target.layer === 'user'
              ? 'Something every bot should know about you, e.g. "Prefers pnpm and small PRs."'
              : 'A note for this bot, e.g. "This repo runs tests with pnpm test."'
          }
          className="resize-y text-[13px]"
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
              event.preventDefault()
              event.currentTarget.form?.requestSubmit()
            }
          }}
        />
        <div className="flex items-center justify-between gap-2">
          <span className={cn('text-[10.5px] tabular-nums', addOverBudget ? 'text-destructive' : 'text-muted-foreground')}>
            {addOverBudget
              ? 'Over the memory limit — shorten it or remove another entry.'
              : projectedAdd !== null
                ? `${projectedAdd.toLocaleString('en-US')} / ${limit.toLocaleString('en-US')} chars after adding`
                : 'Bots never store secrets; entries with keys or tokens are refused.'}
          </span>
          <Button type="submit" size="sm" disabled={busy || !draft.trim() || addOverBudget}>
            {busy ? <Loader2 className="animate-spin" /> : <Plus />}
            Add memory
          </Button>
        </div>
      </form>

      {actionError ? <ErrorLine message={actionError} /> : null}

      {events.length > 0 ? (
        <section className="grid gap-1.5" aria-label="Recent memory changes">
          <h3 className="text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">
            Recent changes
          </h3>
          <ul className="grid gap-1">
            {events.slice(0, 8).map((event) => {
              const view = memoryEventIndicator(event, bots)
              return (
                <li
                  key={event.id}
                  className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 rounded-md px-2 py-1.5 text-xs hover:bg-foreground/[0.04]"
                >
                  <span className="min-w-0 truncate text-muted-foreground">
                    <span className="font-medium text-foreground">{view.actor}</span>{' '}
                    {view.verb.toLowerCase()}
                    {view.text ? <> · <span className="text-ink-secondary">{view.text}</span></> : null}
                    <span className="ml-1.5 text-[10.5px] text-muted-foreground/75">{formatWhen(event.ts)}</span>
                  </span>
                  {undoable.has(event.id) ? (
                    <Button
                      type="button"
                      size="xs"
                      variant="ghost"
                      disabled={busy}
                      onClick={() => void run(() => window.noopDesktop.memory.undo(event.id))}
                    >
                      <Undo2 /> Undo
                    </Button>
                  ) : null}
                </li>
              )
            })}
          </ul>
        </section>
      ) : null}
    </div>
  )
}

function BudgetMeter({
  percent,
  tone,
  label,
  entryCount,
}: {
  percent: number
  tone: 'ok' | 'warn' | 'full'
  label: string
  entryCount: number
}) {
  return (
    <div className="grid gap-1.5" data-testid="memory-budget">
      <div className="flex items-baseline justify-between gap-2 text-[11px]">
        <span className="text-muted-foreground">
          {entryCount} {entryCount === 1 ? 'entry' : 'entries'}
        </span>
        <span
          className={cn(
            'tabular-nums',
            tone === 'full' ? 'text-destructive' : tone === 'warn' ? 'text-warning' : 'text-muted-foreground'
          )}
        >
          {percent}% · {label}
        </span>
      </div>
      <div
        className="h-1.5 overflow-hidden rounded-full bg-foreground/[0.08]"
        role="meter"
        aria-label="Memory used"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
      >
        <div
          className={cn(
            'h-full rounded-full transition-[width] duration-300',
            tone === 'full' ? 'bg-destructive' : tone === 'warn' ? 'bg-warning' : 'bg-primary'
          )}
          style={{ width: `${percent}%` }}
        />
      </div>
    </div>
  )
}

function ErrorLine({ message }: { message: string }) {
  return (
    <p role="alert" className="rounded-md border border-danger-border bg-danger-soft px-3 py-2 text-xs text-destructive">
      {message}
    </p>
  )
}

function formatWhen(ts: string) {
  const date = new Date(ts)
  if (Number.isNaN(date.getTime())) return ''
  const sameDay = date.toDateString() === new Date().toDateString()
  return sameDay
    ? date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
    : date.toLocaleDateString([], { month: 'short', day: 'numeric' })
}
