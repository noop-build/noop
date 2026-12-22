import type { Meta, StoryObj } from '@storybook/react-vite'
import { useEffect, useState } from 'react'
import type { ChatStatus, UIDataTypes, UIMessage } from 'ai'
import { RotateCcw } from 'lucide-react'
import { ChatMessages, stepTool, type ChatToolRenderers } from '../index'
import { Button } from '../ui'

// Fictional data only.
type StepTools = {
  findPatient: { input: { name: string }; output: { name: string; age: number; record: string } }
  checkAvailability: { input: { practitioner: string; day: string }; output: { free: number } }
  checkConsent: { input: { patient: string }; output: { onFile: boolean } }
  loadCalendar: { input: { practitioner: string }; output: { slots: number } }
}
type StepMessage = UIMessage<unknown, UIDataTypes, StepTools>
type StepPart = StepMessage['parts'][number]

const meta = {
  title: 'Chat/ChatSteps',
  component: ChatMessages,
} satisfies Meta<typeof ChatMessages>

export default meta
type Story = StoryObj<typeof meta>

const tools: ChatToolRenderers<StepMessage> = {
  findPatient: stepTool({
    running: ({ part }) => `Finding ${part.input?.name ?? 'the patient'}…`,
    done: ({ part }) =>
      part.state === 'output-available' ? `Found ${part.output.name} · ${part.output.age} · Record ${part.output.record}` : null,
  }),
  checkAvailability: stepTool({
    running: ({ part }) => `Checking ${part.input?.practitioner ?? 'the calendar'} · ${part.input?.day ?? ''}…`,
    done: ({ part }) =>
      part.state === 'output-available' ? `${part.input.practitioner} · ${part.input.day} · ${part.output.free} free times` : null,
  }),
  checkConsent: stepTool({
    running: () => 'Checking consent…',
    done: () => 'Consent on file',
  }),
  // No `done`: the step disappears once the calendar has loaded.
  loadCalendar: stepTool({ running: () => 'Loading the calendar…' }),
}

const user: StepMessage = {
  id: 'u-1',
  role: 'user',
  parts: [{ type: 'text', text: 'Is Olivia Chen free to see Dr Shah on Friday?' }],
}

const findRunning: StepPart = { type: 'tool-findPatient', toolCallId: 'find-1', state: 'input-available', input: { name: 'Olivia Chen' } }
const findDone: StepPart = {
  type: 'tool-findPatient',
  toolCallId: 'find-1',
  state: 'output-available',
  input: { name: 'Olivia Chen' },
  output: { name: 'Olivia Chen', age: 34, record: '1042' },
}
const slotsInput = { practitioner: 'Dr Shah', day: 'Fri 11 Dec' }
const slotsRunning: StepPart = { type: 'tool-checkAvailability', toolCallId: 'slots-1', state: 'input-available', input: slotsInput }
const slotsDone: StepPart = {
  type: 'tool-checkAvailability',
  toolCallId: 'slots-1',
  state: 'output-available',
  input: slotsInput,
  output: { free: 4 },
}

const THOUGHT = 'Find Olivia’s record first, then check Dr Shah’s Friday for free times.'
const ANSWER = 'Yes. Dr Shah has **4 free times** on Fri 11 Dec: 9:00, 10:30, 13:15 and 15:45. Want me to hold one for Olivia?'

const reply = (parts: StepPart[]): StepMessage => ({ id: 'a-1', role: 'assistant', parts })
const reasoning = (text: string, state: 'streaming' | 'done'): StepPart => ({ type: 'reasoning', text, state })
const answer = (text: string, state: 'streaming' | 'done'): StepPart => ({ type: 'text', text, state })
const slice = (text: string, fraction: number) => text.slice(0, Math.ceil(text.length * fraction))

type Frame = { messages: StepMessage[]; status: ChatStatus; ms: number }

const frames: Frame[] = [
  { messages: [user], status: 'submitted', ms: 900 },
  ...[0.3, 0.65, 1].map((f) => ({ messages: [user, reply([{ type: 'step-start' }, reasoning(slice(THOUGHT, f), 'streaming')])], status: 'streaming' as const, ms: 300 })),
  { messages: [user, reply([{ type: 'step-start' }, reasoning(THOUGHT, 'done'), findRunning])], status: 'streaming', ms: 900 },
  { messages: [user, reply([{ type: 'step-start' }, reasoning(THOUGHT, 'done'), findDone])], status: 'streaming', ms: 900 },
  {
    messages: [user, reply([{ type: 'step-start' }, reasoning(THOUGHT, 'done'), findDone, { type: 'step-start' }, slotsRunning])],
    status: 'streaming',
    ms: 900,
  },
  {
    messages: [user, reply([{ type: 'step-start' }, reasoning(THOUGHT, 'done'), findDone, { type: 'step-start' }, slotsDone])],
    status: 'streaming',
    ms: 900,
  },
  ...[0.35, 0.7].map((f) => ({
    messages: [
      user,
      reply([{ type: 'step-start' }, reasoning(THOUGHT, 'done'), findDone, { type: 'step-start' }, slotsDone, { type: 'step-start' }, answer(slice(ANSWER, f), 'streaming')]),
    ],
    status: 'streaming' as const,
    ms: 450,
  })),
  {
    messages: [
      user,
      reply([{ type: 'step-start' }, reasoning(THOUGHT, 'done'), findDone, { type: 'step-start' }, slotsDone, { type: 'step-start' }, answer(ANSWER, 'done')]),
    ],
    status: 'ready',
    ms: 0,
  },
]

function LiveRun() {
  const [run, setRun] = useState(0)
  const [index, setIndex] = useState(0)
  useEffect(() => {
    if (index >= frames.length - 1) return
    const timer = setTimeout(() => setIndex((i) => i + 1), frames[index]!.ms)
    return () => clearTimeout(timer)
  }, [index, run])
  const frame = frames[index]!
  return (
    <div className="ucu:flex ucu:max-w-xl ucu:flex-col ucu:gap-4 ucu:p-6">
      <Button
        size="sm"
        variant="outline"
        className="ucu:self-start"
        onClick={() => {
          setIndex(0)
          setRun((r) => r + 1)
        }}
      >
        <RotateCcw aria-hidden="true" />
        Replay
      </Button>
      {/* Remount on replay so the trail starts closed again. */}
      <ChatMessages<StepMessage> key={run} messages={frame.messages} status={frame.status} tools={tools} />
    </div>
  )
}

export const LiveRunStory: Story = {
  name: 'Live run',
  args: { messages: [] },
  render: () => <LiveRun />,
}

const settled: StepMessage[] = [
  user,
  {
    id: 'a-three',
    role: 'assistant',
    parts: [{ type: 'step-start' }, reasoning(THOUGHT, 'done'), findDone, { type: 'step-start' }, slotsDone, { type: 'step-start' }, answer(ANSWER, 'done')],
  },
  { id: 'u-2', role: 'user', parts: [{ type: 'text', text: 'What is her record number?' }] },
  { id: 'a-one', role: 'assistant', parts: [{ ...findDone, toolCallId: 'find-2' }, answer('Olivia Chen’s record number is **1042**.', 'done')] },
  { id: 'u-3', role: 'user', parts: [{ type: 'text', text: 'Is her consent on file for Friday?' }] },
  {
    id: 'a-failed',
    role: 'assistant',
    parts: [
      { ...findDone, toolCallId: 'find-3' },
      {
        type: 'tool-checkConsent',
        toolCallId: 'consent-1',
        state: 'output-error',
        input: { patient: 'Olivia Chen' },
        errorText: 'The consent service did not respond.',
      },
      { ...slotsDone, toolCallId: 'slots-3' },
      answer('I could not check her consent. Dr Shah still has 4 free times on Friday.', 'done'),
    ],
  },
  { id: 'u-4', role: 'user', parts: [{ type: 'text', text: 'How many slots does Dr Shah have left?' }] },
  {
    id: 'a-vanished',
    role: 'assistant',
    parts: [
      { type: 'tool-loadCalendar', toolCallId: 'cal-1', state: 'output-available', input: { practitioner: 'Dr Shah' }, output: { slots: 4 } },
      answer('Dr Shah has 4 free times on Friday.', 'done'),
    ],
  },
]

export const Settled: Story = {
  name: 'Settled · folded, single, failed, vanished',
  args: { messages: [] },
  render: () => (
    <div className="ucu:max-w-xl ucu:p-6">
      <ChatMessages<StepMessage> messages={settled} status="ready" tools={tools} />
    </div>
  ),
}
