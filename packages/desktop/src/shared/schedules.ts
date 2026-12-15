export type MessageDraft = {
  id?: string
  threadId: string
  time: string
  text: string
  enabled: boolean
  effort?: 'low' | 'medium' | 'high' | 'xhigh'
}

export type DailyMessage = MessageDraft & {
  id: string
  last?: { day: string; status: 'sent' | 'steered' | 'waiting' | 'failed'; error?: string }
}
