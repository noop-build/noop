import { randomUUID } from 'node:crypto'
import path from 'node:path'
import type { AgentThread } from '@noop-build/agent-runtime-contracts' with { 'resolution-mode': 'import' }
import { createSerialQueue, readFileIfExists, writeFileAtomic } from '../core/bots/fs-utils'
import { isDailyTime, type ScheduledMessage, type MessageDraft } from '../shared/schedules'

type Call = (method: string, params: Record<string, unknown>) => Promise<Record<string, unknown>>

/** One local clock per Noop profile. Only the daemon owns the schedule file. */
export class ScheduledMessages {
  private readonly serial = createSerialQueue()
  private readonly file: string
  private rows: ScheduledMessage[] = []

  constructor(directory: string, private call: Call, private archived: (id: string) => Promise<boolean>) {
    this.file = path.join(directory, 'daily-messages.json')
  }

  async load() {
    const raw = await readFileIfExists(this.file)
    if (raw) this.rows = JSON.parse(raw)
  }

  list(threadId?: string) {
    return threadId === undefined ? this.rows : this.rows.filter(row => row.threadId === threadId)
  }

  private async commit(rows: ScheduledMessage[]) {
    await writeFileAtomic(this.file, JSON.stringify(rows))
    this.rows = rows
    return rows
  }

  save(draft: MessageDraft) {
    return this.serial(async () => {
      const { id, threadId, text, enabled, effort } = draft
      let { time } = draft
      if (typeof threadId !== 'string' || !threadId || typeof text !== 'string' || !text.trim() ||
          typeof time !== 'string' || typeof enabled !== 'boolean') {
        throw new Error('Choose a chat, a time and a message.')
      }
      if (!isDailyTime(time)) {
        const due = Date.parse(time)
        // A due message waiting for an idle chat can still be paused.
        if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d+)?)?(Z|[+-]\d\d:\d\d)$/.test(time) ||
            !Number.isFinite(due) || (enabled && due <= Date.now())) {
          throw new Error('Use a daily HH:mm or a future ISO timestamp with Z or a UTC offset.')
        }
        time = new Date(due).toISOString()
      }
      if (effort !== undefined && !['low', 'medium', 'high', 'xhigh'].includes(effort)) {
        throw new Error('Invalid reasoning effort.')
      }
      const old = this.rows.find(row => row.id === id)
      if (id !== undefined && !old) throw new Error('Schedule not found.')
      const same = old && old.time === time && old.threadId === threadId
      const row: ScheduledMessage = {
        id: old?.id ?? randomUUID(), threadId, time, text: text.trim(), enabled, effort,
        last: same && (enabled || old.last?.status !== 'waiting') ? old.last : undefined,
      }
      await this.commit([...this.rows.filter(r => r.id !== id), row].sort((a, b) => a.time.localeCompare(b.time)))
      return row
    })
  }

  remove(id: string, threadId?: string) {
    return this.serial(() => {
      if (threadId !== undefined && !this.rows.some(row => row.id === id && row.threadId === threadId)) {
        throw new Error('Schedule not found in this chat.')
      }
      return this.commit(this.rows.filter(row => row.id !== id))
    })
  }

  tick(now: Date) {
    const day = [now.getFullYear(), now.getMonth() + 1, now.getDate()].map(n => String(n).padStart(2, '0')).join('-')
    const time = now.toTimeString().slice(0, 5)
    return this.serial(async () => {
      for (const row of this.rows) {
        if (!row.enabled) continue
        const daily = isDailyTime(row.time)
        if (daily) {
          if (row.last?.day === day ? row.last.status !== 'waiting' : row.time !== time) continue
        } else if (!(Date.parse(row.time) <= now.getTime())) continue
        let last: ScheduledMessage['last']
        try {
          const status = await this.deliver(row, day)
          if (status === 'waiting' && row.last?.day === day) continue
          last = { day, status }
        } catch (error) {
          last = { day, status: 'failed', error: error instanceof Error ? error.message : String(error) }
        }
        const enabled = daily || last.status === 'waiting'
        await this.commit(this.rows.map(r => r.id === row.id ? { ...r, last, enabled } : r))
      }
    })
  }

  private async deliver(row: ScheduledMessage, day: string) {
    const { threadId, text } = row
    if (await this.archived(threadId)) throw new Error('Chat is archived.')
    const thread = (await this.call('thread/read', { threadId })).thread as AgentThread
    if (thread.lifecycle === 'archived' || thread.status.state === 'closed' || !thread.capabilities.acceptsDirectInput) {
      throw new Error('Chat is unavailable.')
    }
    const active = thread.turns?.data.find(turn => ['accepted', 'queued', 'inProgress'].includes(turn.status))
    const params = {
      threadId, idempotencyKey: `schedule-${row.id}-${day}-${row.time}`,
      input: { schemaVersion: '1', parts: [{ type: 'text', text }] },
    }
    if (active || thread.status.state === 'active') {
      if (!active || !thread.capabilities.canSteer) return 'waiting'
      await this.call('turn/steer', { ...params, turnId: active.turnId })
      return 'steered'
    }
    const reasoningEffort = row.effort ?? thread.settings?.reasoningEffort ?? thread.reasoningEffort
    await this.call('turn/start', { ...params, ...(reasoningEffort ? { options: { reasoningEffort } } : {}) })
    return 'sent'
  }
}
