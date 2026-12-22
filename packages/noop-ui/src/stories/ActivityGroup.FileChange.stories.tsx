import type { Meta, StoryObj } from '@storybook/react-vite'
import { fn } from 'storybook/test'
import { ActivityGroup } from '../agent'
import { fcAdd, fcDelete, fcEdit, fcFailed, fcInProgress, fcMove, fcMulti } from './fixtures'

const meta = {
  title: 'Transcript/ActivityGroup/FileChange',
  component: ActivityGroup,
  args: { onSelectThread: fn() },
} satisfies Meta<typeof ActivityGroup>

export default meta
type Story = StoryObj<typeof meta>

export const Update: Story = {
  name: 'Update',
  args: { items: [fcEdit] },
}

export const Add: Story = {
  name: 'Add',
  args: { items: [fcAdd] },
}

export const Delete: Story = {
  name: 'Delete',
  args: { items: [fcDelete] },
}

export const Move: Story = {
  name: 'Move (no diff)',
  args: { items: [fcMove] },
}

export const MultipleFiles: Story = {
  name: '3 files, one truncated',
  args: { items: [fcMulti] },
}

export const InProgress: Story = {
  name: 'In progress',
  args: { items: [fcInProgress] },
}

export const Failed: Story = {
  name: 'Failed with retryable error',
  args: { items: [fcFailed] },
}
