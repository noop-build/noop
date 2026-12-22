import type { Meta, StoryObj } from '@storybook/react-vite'
import { useState } from 'react'
import { AlertCircle, CalendarCheck, Search } from 'lucide-react'
import {
  ChatMessages,
  ToolStatusLine,
  type ChatDataPartRenderers,
  type ChatToolApprovalHandler,
  type ChatToolRenderers,
} from '../index'
import {
  assistantAllToolStates,
  assistantStreaming,
  conversation,
  userWithFiles,
  type FixtureMessage,
} from './chat-fixtures'

const meta = {
  title: 'Chat/ChatMessages',
  component: ChatMessages,
} satisfies Meta<typeof ChatMessages>

export default meta
type Story = StoryObj<typeof meta>

// Typed by the message's tools: a misspelt tool name or part field fails to typecheck.
const tools: ChatToolRenderers<FixtureMessage> = {
  searchPatients: ({ part }) =>
    part.state === 'output-available' ? (
      <ToolStatusLine icon={<Search />}>
        Searched “{part.input.query}” · {part.output.count} found
      </ToolStatusLine>
    ) : undefined,
}

// Host markup, rendered inside [data-chat-slot] so it keeps the host's own styles.
const dataParts: ChatDataPartRenderers<FixtureMessage> = {
  appointment: ({ data }) => (
    <div style={{ border: '1px solid #c7bdf3', borderRadius: 8, padding: '8px 12px', font: '13px system-ui', color: '#16181b', background: '#ffffff' }}>
      <strong>{data.patient}</strong> · {data.service} · {data.start.replace('T', ' ')} · {data.practitioner}
    </div>
  ),
  progress: ({ data }) => (
    <ToolStatusLine icon={<CalendarCheck />}>
      {data.label} ({data.done}/{data.total})
    </ToolStatusLine>
  ),
}

function useApprovals(initial: FixtureMessage[]) {
  const [messages, setMessages] = useState(initial)
  const onToolApproval: ChatToolApprovalHandler = ({ id, approved, reason }) =>
    setMessages((current) =>
      current.map((message) => ({
        ...message,
        parts: message.parts.map((part) =>
          'approval' in part && part.approval?.id === id && part.state === 'approval-requested'
            ? ({ ...part, state: 'approval-responded', approval: { ...part.approval, approved, reason } } as unknown as typeof part)
            : part,
        ),
      })),
    )
  return { messages, onToolApproval }
}

export const Conversation: Story = {
  name: 'Conversation · files, reasoning, tools map, data parts, sources, approval',
  args: { messages: [] },
  render: () => {
    const { messages, onToolApproval } = useApprovals(conversation)
    return (
      <ChatMessages<FixtureMessage>
        messages={messages}
        status="ready"
        tools={tools}
        dataParts={dataParts}
        onToolApproval={onToolApproval}
      />
    )
  },
}

export const ToolStates: Story = {
  name: 'Default tool card · every state',
  args: { messages: [assistantAllToolStates] },
  render: (args) => <ChatMessages {...args} onToolApproval={() => {}} />,
}

export const Streaming: Story = {
  name: 'Streaming reply',
  args: { messages: [userWithFiles, assistantStreaming], status: 'streaming' },
}

export const Thinking: Story = {
  name: 'Submitted · Thinking…',
  args: { messages: [userWithFiles], status: 'submitted' },
}

export const ErrorRow: Story = {
  name: 'Error with Retry',
  args: {
    messages: [userWithFiles],
    status: 'error',
    error: new Error('The assistant is unavailable. Check your connection and try again.'),
    onRegenerate: () => {},
  },
}

export const Empty: Story = {
  name: 'Empty state',
  args: {
    messages: [],
    emptyState: <p style={{ font: '13px system-ui', opacity: 0.7 }}>Ask about patients, bookings or stock.</p>,
  },
}

export const StatusLines: Story = {
  name: 'ToolStatusLine · truncated, wrapped, alert',
  args: { messages: [] },
  render: () => (
    <div className="ucu:max-w-80">
      <ToolStatusLine icon={<Search />}>Searched “Ava Martin” in patients, bookings and the stock list · 3 found</ToolStatusLine>
      <ToolStatusLine icon={<Search />} wrap>
        Searched “Ava Martin” in patients, bookings and the stock list · 3 found
      </ToolStatusLine>
      <ToolStatusLine icon={<AlertCircle />} tone="danger" role="alert" wrap>
        Could not save the booking: the room is no longer free.
      </ToolStatusLine>
    </div>
  ),
}
