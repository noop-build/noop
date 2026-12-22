import type { Meta, StoryObj } from '@storybook/react-vite'
import { fn } from 'storybook/test'
import { WorkspaceAttentionCard } from '../workspace'
import { attentionUncommitted, attentionWaiting, attentionWorking } from './fixtures'

const meta = {
  title: 'Cards/WorkspaceAttentionCard',
  component: WorkspaceAttentionCard,
} satisfies Meta<typeof WorkspaceAttentionCard>

export default meta
type Story = StoryObj<typeof meta>

export const WaitingSessions: Story = {
  name: 'Waiting sessions + more + uncommitted',
  args: {
    summary: attentionWaiting,
    onSelectSession: fn(),
    onContinueUncommittedWork: fn(),
  },
}

export const WorkingSessionsOnly: Story = {
  name: 'Working sessions only',
  args: { summary: attentionWorking, onSelectSession: fn() },
}

export const UncommittedWorkOnly: Story = {
  name: 'Uncommitted work only',
  args: { summary: attentionUncommitted, onContinueUncommittedWork: fn() },
}
