// A scripted ChatTransport: no server, deterministic chunks (fictional clinic data).
import type { ChatTransport, UIMessage, UIMessageChunk } from 'ai'

export type SmokeTools = {
  findSlots: { input: { date: string }; output: { slots: string[] } }
  bookAppointment: {
    input: { patient: string; start: string; practitioner: string }
    output: { appointmentId: string }
  }
}
export type SmokeData = {
  appointment: { patient: string; start: string; practitioner: string; appointmentId: string }
}
export type SmokeMessage = UIMessage<unknown, SmokeData, SmokeTools>

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

function stream(chunks: UIMessageChunk[]): ReadableStream<UIMessageChunk> {
  return new ReadableStream({
    async start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(chunk)
        await sleep(10)
      }
      controller.close()
    },
  })
}

const text = (id: string, value: string): UIMessageChunk[] => [
  { type: 'text-start', id },
  ...value.split(/(?<= )/).map((delta): UIMessageChunk => ({ type: 'text-delta', id, delta })),
  { type: 'text-end', id },
]

const booking = { patient: 'Ava Sample', start: '2026-12-03 10:00', practitioner: 'Dr Lee' }

function firstTurn(): UIMessageChunk[] {
  return [
    { type: 'start' },
    { type: 'start-step' },
    { type: 'reasoning-start', id: 'r1' },
    { type: 'reasoning-delta', id: 'r1', delta: 'Check free slots tomorrow, then book the earliest.' },
    { type: 'reasoning-end', id: 'r1' },
    { type: 'tool-input-available', toolCallId: 'call-slots', toolName: 'findSlots', input: { date: '2026-12-03' } },
    { type: 'tool-output-available', toolCallId: 'call-slots', output: { slots: ['10:00', '11:30', '14:00'] } },
    ...text('t1', 'Dr Lee is free at **10:00**. I can book it for Ava.'),
    { type: 'tool-input-available', toolCallId: 'call-book', toolName: 'bookAppointment', input: booking },
    { type: 'tool-approval-request', approvalId: 'approval-book', toolCallId: 'call-book', reason: 'Creates a 30-minute appointment.' },
    { type: 'finish-step' },
    { type: 'finish' },
  ]
}

function afterApproval(approved: boolean): UIMessageChunk[] {
  if (!approved) {
    return [
      { type: 'start' },
      { type: 'start-step' },
      { type: 'tool-output-denied', toolCallId: 'call-book' },
      ...text('t2', 'Not booked.'),
      { type: 'finish-step' },
      { type: 'finish' },
    ]
  }
  return [
    { type: 'start' },
    { type: 'start-step' },
    { type: 'tool-output-available', toolCallId: 'call-book', output: { appointmentId: 'SIM-1042' } },
    ...text('t2', 'Booked appointment SIM-1042.'),
    { type: 'data-appointment', id: 'appt', data: { ...booking, appointmentId: 'SIM-1042' } },
    { type: 'source-url', sourceId: 'src-1', url: 'https://example.com/booking-policy', title: 'Booking policy' },
    { type: 'source-document', sourceId: 'src-2', mediaType: 'application/pdf', title: 'Clinic handbook' },
    { type: 'finish-step' },
    { type: 'finish' },
  ]
}

export class ScriptedTransport implements ChatTransport<SmokeMessage> {
  constructor(private readonly onSend: (messages: SmokeMessage[]) => void) {}

  async sendMessages({ messages }: { messages: SmokeMessage[] }) {
    this.onSend(structuredClone(messages))
    const last = messages.at(-1)
    const answered = last?.role === 'assistant'
      ? last.parts.find((part) => part.type === 'tool-bookAppointment' && part.state === 'approval-responded')
      : undefined
    if (answered && answered.type === 'tool-bookAppointment' && answered.state === 'approval-responded') {
      return stream(afterApproval(answered.approval.approved))
    }
    const files = last?.parts.filter((part) => part.type === 'file').length ?? 0
    if (files > 0) {
      return stream([{ type: 'start' }, ...text('tf', `Got ${files} file.`), { type: 'finish' }])
    }
    return stream(firstTurn())
  }

  async reconnectToStream() {
    return null
  }
}
