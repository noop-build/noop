import type { Meta, StoryObj } from '@storybook/react-vite'
import { fn } from 'storybook/test'
import { ActivityGroup } from '../agent'
import { compaction, hookPrompt, reviewEntered, reviewExited, sleepItem } from './fixtures'

const meta = {
  title: 'Transcript/ActivityGroup/OtherItems',
  component: ActivityGroup,
  args: { onSelectThread: fn() },
} satisfies Meta<typeof ActivityGroup>

export default meta
type Story = StoryObj<typeof meta>

export const HookPrompt: Story = {
  name: 'hookPrompt (hidden inside turns; shown standalone here)',
  args: { items: [hookPrompt] },
}

export const ReviewEntered: Story = {
  name: 'reviewMode · entered',
  args: { items: [reviewEntered] },
}

export const ReviewExited: Story = {
  name: 'reviewMode · exited with findings',
  args: { items: [reviewExited] },
}

export const Sleep: Story = {
  name: 'sleep',
  args: { items: [sleepItem] },
}

export const ContextCompaction: Story = {
  name: 'contextCompaction',
  args: { items: [compaction] },
}
