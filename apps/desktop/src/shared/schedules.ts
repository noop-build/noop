export function isDailyTime(time: string) {
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(time)
}

export type MessageDraft = {
  id?: string
  threadId: string
  /** Local HH:mm repeats daily. An ISO timestamp with a time zone runs once. */
  time: string
  text: string
  enabled: boolean
  effort?: 'low' | 'medium' | 'high' | 'xhigh'
}

export type ScheduledMessage = MessageDraft & {
  id: string
  last?: { day: string; status: 'sent' | 'steered' | 'waiting' | 'failed'; error?: string }
}
