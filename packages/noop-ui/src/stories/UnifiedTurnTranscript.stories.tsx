import type { Meta, StoryObj } from '@storybook/react-vite'
import { fn } from 'storybook/test'
import { UnifiedTurnTranscript } from '../agent'
import { approvalCommandLongReason, inputSingle, ruleApproved, transcriptTurns } from './fixtures'

const meta = {
  title: 'Transcript/UnifiedTurnTranscript',
  component: UnifiedTurnTranscript,
} satisfies Meta<typeof UnifiedTurnTranscript>

export default meta
type Story = StoryObj<typeof meta>

export const Full: Story = {
  name: 'Rule auto-approval marker, pending approval, user input, progress, disconnected',
  args: {
    className: 'ucu:w-full ucu:pt-0',
    turns: transcriptTurns,
    ruleApprovals: [ruleApproved],
    approvals: [approvalCommandLongReason],
    userInputs: [inputSingle],
    active: true,
    streamDisconnected: true,
    onApproval: fn(),
    onUserInput: fn(),
    onRetryTurn: fn(),
  },
}
