import type { Meta, StoryObj } from '@storybook/react-vite'
import { fn } from 'storybook/test'
import { ConversationWorkspace } from '../workspace'
import { longConversationThread } from './fixtures'

// The full workspace (header, transcript, turn rail, composer) at a wide width, for visual checks.
const meta = {
  title: 'Workspace/ConversationWorkspace',
  component: ConversationWorkspace,
  decorators: [
    (Story) => (
      <div className="ucu:fixed ucu:inset-0 ucu:flex ucu:flex-col ucu:bg-background">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof ConversationWorkspace>

export default meta

export const LongConversationWide: StoryObj<typeof meta> = {
  name: '25 turns, wide window',
  args: {
    thread: longConversationThread,
    activeAgentId: 'codex',
    approvals: [],
    userInputs: [],
    operation: null,
    error: null,
    onSend: fn(async () => undefined),
    onInterrupt: fn(async () => undefined),
    onClearGoal: fn(async () => undefined),
    onApproval: fn(async () => undefined),
    onUserInput: fn(async () => undefined),
    models: [{ id: 'gpt-5.5', displayName: 'GPT-5.5', isDefault: true }],
    selectedModelId: 'gpt-5.5',
    onSelectModel: fn(),
  },
}
