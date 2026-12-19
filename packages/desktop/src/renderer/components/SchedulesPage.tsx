import { Clock3, Pause, Pencil, Play, Plus, Trash2 } from 'lucide-react'
import { useEffect, useState } from 'react'
import type { DesktopLocalAgentId } from '../../shared/local-agents'
import { agentEffortOptions, ipcErrorMessage } from '@noop-build/unified-chat-ui'
import { confirmDialog } from '@/lib/confirm-dialog'
import { Button } from './ui/button'
import { Input } from './ui/input'
import { Textarea } from './ui/textarea'
import { isDailyTime, type ScheduledMessage, type MessageDraft } from '../../shared/schedules'

type Chat = { id: string; title: string; harness: DesktopLocalAgentId; model?: string; effort?: string }

function localDateTime(time: string) {
  const date = new Date(time)
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 19)
}

export function SchedulesPage({ chats, selectedId }: { chats: Chat[]; selectedId: string | null }) {
  const [rows, setRows] = useState<ScheduledMessage[]>([])
  const [draft, setDraft] = useState<(MessageDraft & { once: boolean }) | null>(null)
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const api = window.noopDesktop.schedules
  const target = chats.find(chat => chat.id === draft?.threadId)

  const efforts = target && agentEffortOptions(target.harness)

  useEffect(() => {
    let active = true
    const refresh = () => api.list().then(data => {
      if (active) setRows(data)
    }).catch(error => { if (active) setError(ipcErrorMessage(error)) })
    void refresh()
    const timer = setInterval(refresh, 5_000)
    return () => { active = false; clearInterval(timer) }
  }, [api])

  async function change(action: () => Promise<ScheduledMessage[]>) {
    setSaving(true)
    setError('')
    try {
      setRows(await action())
      setDraft(null)
    } catch (error) {
      setError(ipcErrorMessage(error))
    } finally {
      setSaving(false)
    }
  }

  return (
    <main className="col-span-full col-start-2 min-h-0 min-w-0 overflow-y-auto bg-background px-[clamp(24px,5vw,72px)] pt-9 pb-16">
      <div className="mx-auto grid max-w-[760px] gap-5">
        <header className="flex items-center gap-3">
          <span className="grid size-[38px] place-items-center rounded-lg border bg-card text-primary"><Clock3 size={20} /></span>
          <h1 className="flex-1 text-[21px] font-semibold tracking-tight">Schedules</h1>
          <Button disabled={!!draft || !chats.length} onClick={() => setDraft({
            threadId: chats.find(c => c.id === selectedId)?.id ?? '', time: '10:00', once: false, text: '', enabled: true,
          })}><Plus />New schedule</Button>
        </header>
        <p className="text-xs leading-5 text-muted-foreground">
          Times shown in {Intl.DateTimeFormat().resolvedOptions().timeZone}. Keep Noop running and your computer awake.
          Busy chats receive a steer when supported. Otherwise the message waits for the chat to become idle.
        </p>
        {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
        {draft && (
          <form className="grid gap-4 rounded-xl border bg-card p-5 text-xs" onSubmit={event => {
            event.preventDefault()
            const { once, ...message } = draft
            void change(() => api.save(message))
          }}>
            <div className="flex flex-wrap gap-3">
              <label className="grid min-w-0 flex-1 gap-2">Chat
                <select required className="h-8 w-full min-w-0 rounded-md border border-input bg-field px-2" value={target?.id ?? ''}
                  onChange={e => setDraft({ ...draft, threadId: e.target.value, effort: undefined })}>
                  <option value="">Choose a local chat</option>
                  {chats.map(c => <option key={c.id} value={c.id}>{c.harness} · {c.title} · {c.id.slice(-6)}</option>)}
                </select>
              </label>
              <label className="grid gap-2">Frequency
                <select className="h-8 rounded-md border border-input bg-field px-2" value={draft.once ? 'once' : 'daily'}
                  onChange={e => setDraft({ ...draft, once: e.target.value === 'once', time: '' })}>
                  <option value="daily">Daily</option>
                  <option value="once">Once</option>
                </select>
              </label>
              <label className="grid gap-2">{draft.once ? 'Date and time' : 'Time'}
                <Input required type={draft.once ? 'datetime-local' : 'time'} step={draft.once ? 1 : 60}
                  value={draft.once && draft.time ? localDateTime(draft.time) : draft.time}
                  onChange={e => {
                    const value = e.target.value
                    setDraft({ ...draft, time: draft.once && value ? new Date(value).toISOString() : value })
                  }} />
              </label>
            </div>
            {target && <p className="text-muted-foreground">{[target.harness, target.model ?? 'Chat default', target.effort].filter(Boolean).join(' · ')}</p>}
            {efforts && <label className="grid gap-2">Reasoning effort for new turns
              <select className="h-8 rounded-md border border-input bg-field px-2" value={draft.effort ?? ''}
                onChange={e => setDraft({ ...draft, effort: efforts.find(o => o.value === e.target.value)?.value })}>
                <option value="">Use chat setting</option>
                {efforts.map(o => <option key={o.value} value={o.value}>{o.value === 'xhigh' ? 'Extra High (xhigh)' : o.label}</option>)}
              </select>
            </label>}
            <label className="grid gap-2">Message
              <Textarea required rows={4} placeholder="What should the agent do?" value={draft.text}
                onChange={e => setDraft({ ...draft, text: e.target.value })} />
            </label>
            <div className="flex justify-end gap-2">
              <Button type="button" variant="ghost" disabled={saving} onClick={() => setDraft(null)}>Cancel</Button>
              <Button disabled={saving || !target || !draft.text.trim()}>{draft.id ? 'Save changes' : 'Create schedule'}</Button>
            </div>
          </form>
        )}
        {!rows.length && !draft && <div className="rounded-xl border border-dashed px-6 py-12 text-center text-sm text-muted-foreground">
          {chats.length ? 'Schedule a message to continue an existing chat once or every day.' : 'Start a local chat first to schedule a message.'}
        </div>}
        <div className="divide-y">
          {rows.map(row => {
            const chat = chats.find(c => c.id === row.threadId)
            const once = !isDailyTime(row.time)
            const date = once ? new Date(row.time) : null
            const time = date ? date.toLocaleTimeString([], { hour12: false }) : row.time
            const label = date ? 'Once · ' + date.toLocaleDateString() : 'Daily'
            const finished = once && row.last && row.last.status !== 'waiting'
            return (
              <article key={row.id} className="flex flex-wrap items-start gap-4 py-4">
                <div className="grid gap-1"><strong className="text-lg tabular-nums">{time}</strong>
                  <span className="text-xs text-muted-foreground">{label}{!row.enabled && !finished && ' · Paused'}</span>
                </div>
                <div className="min-w-0 flex-1 space-y-1.5">
                  <h2 className="truncate text-sm font-medium">{chat ? chat.harness + ' · ' + chat.title : 'Unavailable chat'} · {row.threadId.slice(-6)}{row.effort && ' · ' + row.effort}</h2>
                  <p className="line-clamp-3 whitespace-pre-wrap text-xs leading-5 break-words text-muted-foreground">{row.text}</p>
                  {row.last && <p className={row.last.error ? 'text-xs text-destructive' : 'text-xs text-muted-foreground'}>
                    {row.last.day} · {row.last.error ?? ({ sent: 'Sent', steered: 'Steered', waiting: 'Waiting for idle', failed: 'Failed' })[row.last.status]}
                  </p>}
                </div>
                <div className="flex items-center gap-1">
                  {!finished && (
                    <Button variant="outline" size="sm" aria-label={`${row.enabled ? 'Pause' : 'Resume'} schedule at ${time}`}
                      disabled={saving || !!draft} onClick={() => void change(() => api.save({ ...row, enabled: !row.enabled }))}>
                      {row.enabled ? <><Pause />Pause</> : <><Play />Resume</>}
                    </Button>
                  )}
                  <Button variant="ghost" size="icon" aria-label="Edit schedule" disabled={saving || !!draft || !!finished} onClick={() => setDraft({ ...row, once })}><Pencil /></Button>
                  <Button variant="ghost" size="icon" aria-label="Delete schedule" disabled={saving || !!draft} onClick={async () => {
                    if (await confirmDialog(row.text, { title: 'Delete schedule at ' + time + '?', confirmLabel: 'Delete', destructive: true })) {
                      void change(() => api.remove(row.id))
                    }
                  }}><Trash2 /></Button>
                </div>
              </article>
            )
          })}
        </div>
      </div>
    </main>
  )
}
