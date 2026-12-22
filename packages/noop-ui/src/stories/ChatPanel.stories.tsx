import type { Meta, StoryObj } from '@storybook/react-vite'
import { useRef, useState } from 'react'
import { Ban, CalendarCheck, Sparkles } from 'lucide-react'
import {
  ChatApprovalCard,
  ChatComposer,
  ChatMessages,
  ChatPanel,
  ChatPanelBody,
  ChatPanelHeader,
  ChatStarters,
  approvalTool,
  stepTool,
  type ChatComposerHandle,
  type ChatToolApprovalHandler,
  type ChatToolRenderers,
  ToolStatusLine,
} from '../index'
import { Button } from '../ui'
import { toolStateParts, userWithFiles, type FixtureMessage } from './chat-fixtures'

const meta = {
  title: 'Chat/ChatPanel',
  component: ChatPanel,
} satisfies Meta<typeof ChatPanel>

export default meta
type Story = StoryObj<typeof meta>

const tools: ChatToolRenderers<FixtureMessage> = {
  searchPatients: stepTool({
    running: ({ part }) => `Finding ${part.input?.query ?? 'the patient'}…`,
    done: ({ part }) => (part.state === 'output-available' ? `Found ${part.output.names.join(', ')}` : null),
  }),
  bookAppointment: approvalTool({
    running: () => 'Checking the slot…',
    card: ({ part, approve, deny }) => (
      <ChatApprovalCard confirmLabel="Book" onConfirm={() => approve()} onDeny={() => deny()} aria-label={`Book ${part.input?.patient}`}>
        <div className="ucu:w-full ucu:rounded-md ucu:border ucu:border-coral-border ucu:bg-coral-soft ucu:px-3 ucu:py-2 ucu:text-sm">
          <strong className="ucu:block ucu:font-semibold">{part.input?.patient}</strong>
          <span className="ucu:text-ink-secondary">
            {part.input?.start?.replace('T', ' ')} · {part.input?.service}
          </span>
        </div>
      </ChatApprovalCard>
    ),
    done: ({ part }) => (
      <p className="ucu:flex ucu:items-center ucu:gap-1.5 ucu:text-sm ucu:text-ink-secondary">
        <CalendarCheck aria-hidden="true" className="ucu:size-4 ucu:text-success" /> Booked · {part.input?.patient}
      </p>
    ),
    denied: () => <ToolStatusLine icon={<Ban aria-hidden="true" />}>Not booked</ToolStatusLine>,
  }),
}

const STARTERS = [
  'Book Ava Sample for a skin consult tomorrow at 10',
  'Move Ava Sample’s appointment to Friday morning',
  'Who is in today without consent?',
]

// Steps (reasoning, a patient search), then the booking awaiting approval.
const approvalConversation: FixtureMessage[] = [
  userWithFiles,
  {
    id: 'm-steps-approval',
    role: 'assistant',
    parts: [
      { type: 'step-start' },
      { type: 'reasoning', text: 'Find Ava first, then propose the 10:00 slot with Dr Lee.', state: 'done' },
      toolStateParts.outputAvailable,
      { type: 'step-start' },
      toolStateParts.approvalRequested,
    ],
  },
]

let nextId = 0

function PanelDemo({ initial }: { initial: FixtureMessage[] }) {
  const [open, setOpen] = useState(true)
  const [messages, setMessages] = useState(initial)
  const composerRef = useRef<ChatComposerHandle>(null)

  const send = (text: string) =>
    setMessages((current) => [...current, { id: `m-${nextId++}`, role: 'user', parts: [{ type: 'text', text }] }])
  const onToolApproval: ChatToolApprovalHandler = ({ id, approved, reason }) => {
    // The fake server saves an approved change a moment later.
    if (approved) {
      setTimeout(
        () =>
          setMessages((current) =>
            current.map((message) => ({
              ...message,
              parts: message.parts.map((part) =>
                'approval' in part && part.approval?.id === id
                  ? ({ ...part, state: 'output-available', output: { ok: true } } as unknown as typeof part)
                  : part,
              ),
            })),
          ),
        800,
      )
    }
    setMessages((current) =>
      current.map((message) => ({
        ...message,
        parts: message.parts.map((part) =>
          'approval' in part && part.approval?.id === id && part.state === 'approval-requested'
            ? ({ ...part, state: approved ? 'approval-responded' : 'output-denied', approval: { ...part.approval, approved, reason } } as unknown as typeof part)
            : part,
        ),
      })),
    )
  }

  return (
    <div className="ucu:fixed ucu:inset-0 ucu:flex ucu:bg-muted">
      <main className="ucu:flex ucu:min-w-0 ucu:flex-1 ucu:flex-col ucu:gap-4 ucu:overflow-auto ucu:p-6">
        <div className="ucu:flex ucu:items-center ucu:gap-3">
          <strong className="ucu:text-base">Host app</strong>
          <Button size="sm" variant="outline" onClick={() => setOpen((value) => !value)}>
            {open ? 'Close chat' : 'Open chat'}
          </Button>
        </div>
        <p className="ucu:max-w-prose ucu:text-sm ucu:text-muted-foreground">
          The host's main area. Resize the chat from its left edge, or open and close it: these tiles reflow.
        </p>
        <div className="ucu:flex ucu:flex-wrap ucu:gap-3">
          {Array.from({ length: 12 }, (_, i) => (
            <div key={i} className="ucu:h-24 ucu:w-40 ucu:rounded-lg ucu:border ucu:border-border ucu:bg-card" />
          ))}
        </div>
      </main>
      <ChatPanel
        open={open}
        onClose={() => setOpen(false)}
        label="Assistant"
        storageKey="noop-ui-story-chat-width"
        onDropFiles={(files) => composerRef.current?.addFiles(files)}
      >
        <ChatPanelHeader
          icon={<Sparkles aria-hidden="true" className="ucu:size-4 ucu:text-primary" />}
          title="Assistant"
          shortcut="⌘L"
          onClose={() => setOpen(false)}
        />
        <ChatPanelBody className="ucu:px-4 ucu:py-3">
          <ChatMessages<FixtureMessage>
            messages={messages}
            status="ready"
            tools={tools}
            onToolApproval={onToolApproval}
            emptyState={<ChatStarters note="Nothing is saved until you approve it." prompts={STARTERS} onPick={send} />}
          />
        </ChatPanelBody>
        <ChatComposer
          ref={composerRef}
          className="ucu:border-t ucu:border-border ucu:px-4 ucu:py-3"
          placeholder="Ask anything"
          onSubmit={({ text }) => send(text.trim())}
        />
      </ChatPanel>
    </div>
  )
}

export const Empty: Story = {
  name: 'Empty · starters',
  args: { open: true },
  render: () => <PanelDemo initial={[]} />,
}

export const WithMessages: Story = {
  name: 'Messages · steps, approval card, saving, done',
  args: { open: true },
  render: () => <PanelDemo initial={approvalConversation} />,
}
