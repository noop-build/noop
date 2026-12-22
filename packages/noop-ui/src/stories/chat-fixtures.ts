// Typed AI SDK UIMessage fixtures: every part type and every tool state. Fictional data only.
import type { UIMessage } from 'ai'

export type FixtureTools = {
  searchPatients: { input: { query: string }; output: { count: number; names: string[] } }
  bookAppointment: {
    input: { patient: string; service: string; start: string }
    output: { appointmentId: string; start: string }
  }
  sendReminder: { input: { patient: string; channel: 'email' | 'sms' }; output: { sent: boolean } }
}

export type FixtureData = {
  appointment: { patient: string; service: string; start: string; practitioner: string }
  progress: { label: string; done: number; total: number }
}

export type FixtureMessage = UIMessage<unknown, FixtureData, FixtureTools>
export type FixtureToolPart = Extract<FixtureMessage['parts'][number], { toolCallId: string }>

const PNG_DOT =
  'data:image/svg+xml;utf8,' +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="240" height="160"><rect width="240" height="160" fill="#c7bdf3"/><circle cx="120" cy="80" r="44" fill="#5b3fd1"/></svg>',
  )

const book = { patient: 'Ava Sample', service: 'Skin consult', start: '2026-12-03T10:00' }

/** One tool part per state the default card distinguishes. */
export const toolStateParts = {
  inputStreaming: {
    type: 'tool-searchPatients',
    toolCallId: 'call-stream',
    state: 'input-streaming',
    input: { query: 'Ava' },
  },
  inputAvailable: {
    type: 'tool-searchPatients',
    toolCallId: 'call-input',
    state: 'input-available',
    input: { query: 'Ava Sample' },
  },
  approvalRequested: {
    type: 'tool-bookAppointment',
    toolCallId: 'call-approval',
    state: 'approval-requested',
    input: book,
    approval: { id: 'approval-1', requestReason: 'Books a 30-minute slot with Dr Lee.' },
  },
  approvalAutomatic: {
    type: 'tool-bookAppointment',
    toolCallId: 'call-approval-auto',
    state: 'approval-requested',
    input: book,
    approval: { id: 'approval-auto', isAutomatic: true },
  },
  approvalRespondedApproved: {
    type: 'tool-bookAppointment',
    toolCallId: 'call-approved',
    state: 'approval-responded',
    input: book,
    approval: { id: 'approval-2', approved: true },
  },
  approvalRespondedDenied: {
    type: 'tool-bookAppointment',
    toolCallId: 'call-denied-pending',
    state: 'approval-responded',
    input: book,
    approval: { id: 'approval-3', approved: false, reason: 'Patient prefers Friday.' },
  },
  outputAvailable: {
    type: 'tool-searchPatients',
    toolCallId: 'call-output',
    state: 'output-available',
    input: { query: 'Ava' },
    output: { count: 2, names: ['Ava Sample', 'Avery Example'] },
  },
  outputPreliminary: {
    type: 'tool-searchPatients',
    toolCallId: 'call-preliminary',
    state: 'output-available',
    input: { query: 'Av' },
    output: { count: 1, names: ['Ava Sample'] },
    preliminary: true,
  },
  outputError: {
    type: 'tool-sendReminder',
    toolCallId: 'call-error',
    state: 'output-error',
    input: { patient: 'Ava Sample', channel: 'sms' },
    errorText: 'No mobile number on file.',
  },
  outputDenied: {
    type: 'tool-bookAppointment',
    toolCallId: 'call-denied',
    state: 'output-denied',
    input: book,
    approval: { id: 'approval-4', approved: false, reason: 'Wrong practitioner.' },
  },
  dynamic: {
    type: 'dynamic-tool',
    toolName: 'lookup_stock',
    toolCallId: 'call-dynamic',
    state: 'output-available',
    input: { sku: 'SIM-100' },
    output: { onHand: 12 },
  },
} satisfies Record<string, FixtureToolPart>

export const userWithFiles: FixtureMessage = {
  id: 'm-user',
  role: 'user',
  parts: [
    { type: 'text', text: 'Can you book Ava for a skin consult tomorrow at 10?\nPhoto and referral attached.' },
    { type: 'file', mediaType: 'image/svg+xml', filename: 'photo.svg', url: PNG_DOT },
    { type: 'file', mediaType: 'application/pdf', filename: 'referral-letter.pdf', url: 'data:application/pdf;base64,JVBERi0=' },
  ],
}

export const assistantFull: FixtureMessage = {
  id: 'm-assistant',
  role: 'assistant',
  parts: [
    { type: 'step-start' },
    { type: 'reasoning', text: 'Find the patient first, then check the 10:00 slot.', state: 'done' },
    toolStateParts.outputAvailable,
    { type: 'text', text: 'Found **Ava Sample**. The 10:00 slot with Dr Lee is free.', state: 'done' },
    { type: 'custom', kind: 'example.marker' },
    { type: 'data-appointment', id: 'appt-1', data: { ...book, practitioner: 'Dr Lee' } },
    { type: 'data-progress', data: { label: 'Checking calendars', done: 2, total: 3 } },
    { type: 'source-url', sourceId: 's1', url: 'https://example.com/booking-policy', title: 'Booking policy' },
    { type: 'source-document', sourceId: 's2', mediaType: 'application/pdf', title: 'Clinic handbook', filename: 'handbook.pdf' },
  ],
}

export const assistantApproval: FixtureMessage = {
  id: 'm-approval',
  role: 'assistant',
  parts: [
    { type: 'text', text: 'I can book it. Approve to confirm.', state: 'done' },
    toolStateParts.approvalRequested,
  ],
}

export const assistantStreaming: FixtureMessage = {
  id: 'm-streaming',
  role: 'assistant',
  parts: [
    { type: 'reasoning', text: 'Checking whether Dr Lee', state: 'streaming' },
    { type: 'text', text: 'Looking at tomorrow', state: 'streaming' },
  ],
}

export const assistantAllToolStates: FixtureMessage = {
  id: 'm-tools',
  role: 'assistant',
  parts: Object.values(toolStateParts),
}

export const conversation: FixtureMessage[] = [userWithFiles, assistantFull, assistantApproval]
