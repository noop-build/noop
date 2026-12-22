import { useState } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { fn } from 'storybook/test'
import { UnifiedTurnTranscript } from '../agent'
import { UnifiedChatComposer } from '../workspace'
import { steeredTurn } from './fixtures'

const queued = [
  { id: 'q-1', text: 'Also cover the retry path in the session bridge.' },
  {
    id: 'q-2',
    text: 'When you are done, list every call site of steerTurn with file and line so I can review them one by one before we merge.',
  },
  { id: 'q-3', text: 'Then run the desktop typecheck and fix anything it reports.' },
]

const meta = {
  title: 'Composer/Follow-up (queue and steer)',
  component: UnifiedChatComposer,
  args: {
    onSubmit: fn(),
    onStop: fn(),
    onSendQueuedNow: fn(),
    onRemoveQueued: fn(),
    onEditQueued: fn(),
    onReorderQueued: fn(),
    agentId: 'claude',
  },
  decorators: [
    (Story) => (
      <div style={{ width: 720, padding: 16 }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof UnifiedChatComposer>

export default meta
type Story = StoryObj<typeof meta>

export const WorkingQueueDefault: Story = {
  name: 'Working, draft, Enter queues (default)',
  args: {
    isWorking: true,
    followUpBehavior: 'queue',
    defaultValue: 'Skip the preload cross-check and focus on the main process.',
  },
}

export const WorkingSteerDefault: Story = {
  name: 'Working, draft, Enter steers',
  args: {
    isWorking: true,
    followUpBehavior: 'steer',
    defaultValue: 'Skip the preload cross-check and focus on the main process.',
  },
}

export const WorkingCannotSteer: Story = {
  name: 'Working, draft, agent cannot steer (OpenCode)',
  args: {
    agentId: 'opencode',
    isWorking: true,
    followUpBehavior: 'queue',
    offersFollowUpChoice: false,
    queueSteerDisabled: true,
    defaultValue: 'Skip the preload cross-check and focus on the main process.',
  },
}

export const QueuedWhileWorking: Story = {
  name: 'Queue strip while working (Steer per item)',
  args: { isWorking: true, queuedMessages: queued },
}

export const QueuedWhileWorkingCannotSteer: Story = {
  name: 'Queue strip while working, agent cannot steer',
  args: {
    agentId: 'opencode',
    isWorking: true,
    offersFollowUpChoice: false,
    queueSteerDisabled: true,
    queuedMessages: queued,
  },
}

export const QueuedIdle: Story = {
  name: 'Queue strip after Stop (Send now)',
  args: { isWorking: false, queuedMessages: queued },
}

export const QueuedReorderable: Story = {
  name: 'Queue strip, drag to reorder',
  args: { isWorking: true },
  render: function Render(args) {
    const [items, setItems] = useState(queued)
    return (
      <UnifiedChatComposer
        {...args}
        queuedMessages={items}
        onReorderQueued={(ids) => {
          args.onReorderQueued?.(ids)
          setItems(ids.flatMap((id) => items.find((m) => m.id === id) ?? []))
        }}
      />
    )
  },
}

export const SteeredTurnTranscript: StoryObj<typeof UnifiedTurnTranscript> = {
  name: 'Transcript: settled turn with a steer',
  render: () => (
    <UnifiedTurnTranscript className="ucu:w-full ucu:pt-0" turns={[steeredTurn]} active={false} />
  ),
}
