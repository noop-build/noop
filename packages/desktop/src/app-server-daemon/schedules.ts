import { randomUUID } from 'node:crypto'
import path from 'node:path'
import type { AgentThread } from '@noop-build/agent-runtime-contracts' with { 'resolution-mode': 'import' }
import { createSerialQueue, readFileIfExists, writeFileAtomic } from '../core/bots/fs-utils'
import type { DailyMessage, MessageDraft } from '../shared/schedules'

type Call = (method: string, params: Record<string, unknown>) => Promise<Record<string, unknown>>

/** One local clock per Noop profile. Only the daemon owns the schedule file. */
export class DailyMessages {
  private readonly serial = createSerialQueue()
  private readonly file: string
  private rows: DailyMessage[] = []

  constructor(directory: string, private call: Call, private archived: (id: string) => Promise<boolean>) {
    this.file = path.join(directory, 'daily-messages.json')
  }

  async load() {
    const raw = await readFileIfExists(this.file)
    if (raw) this.rows = JSON.parse(raw)
  }

  list() { return this.rows }

  private async commit(rows: DailyMessage[]) {
    await writeFileAtomic(this.file, JSON.stringify(rows))
    this.rows = rows
    return rows
  }

  save(draft: MessageDraft) {
    return this.serial(async () => {
      const { id, threadId, time, text, enabled, effort } = draft
      if (typeof threadId !== 'string' || !threadId || typeof text !== 'string' || !text.trim() ||
          typeof time !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time) || typeof enabled !== 'boolean') {
        throw new Error('Choose a chat, a daily time and a message.')
      }
      if (effort !== undefined && !['low', 'medium', 'high', 'xhigh'].includes(effort)) {
        throw new Error('Invalid reasoning effort.')
      }
      const old = this.rows.find(row => row.id === id)
      if (id !== undefined && !old) throw new Error('Schedule not found.')
      const same = old && old.time === time && old.threadId === threadId
      const row: DailyMessage = {
        id: old?.id ?? randomUUID(), threadId, time, text: text.trim(), enabled, effort,
        last: same && (enabled || old.last?.status !== 'waiting') ? old.last : undefined,
      }
      return this.commit([...this.rows.filter(r => r.id !== id), row].sort((a, b) => a.time.localeCompare(b.time)))
    })
  }

  remove(id: string) {
    return this.serial(() => this.commit(this.rows.filter(row => row.id !== id)))
  }

  tick(now: Date) {
    const day = [now.getFullYear(), now.getMonth() + 1, now.getDate()].map(n => String(n).padStart(2, '0')).join('-')
    const time = now.toTimeString().slice(0, 5)
    return this.serial(async () => {
      for (const row of this.rows) {
        if (!row.enabled) continue
        if (row.last?.day === day ? row.last.status !== 'waiting' : row.time !== time) continue
        let last: DailyMessage['last']
        try {
          const status = await this.deliver(row, day)
          if (status === 'waiting' && row.last?.day === day) continue
          last = { day, status }
        } catch (error) {
          last = { day, status: 'failed', error: error instanceof Error ? error.message : String(error) }
        }
        await this.commit(this.rows.map(r => r.id === row.id ? { ...r, last } : r))
      }
    })
  }

  private async deliver(row: DailyMessage, day: string) {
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
