import type { Meta, StoryObj } from '@storybook/react-vite'
import { fn } from 'storybook/test'
import { ActivityGroup } from '../index'
import { collabFailed, collabSpawn, collabWait, subagentActivity } from './fixtures'

const meta = {
  title: 'Transcript/ActivityGroup/Subagents',
  component: ActivityGroup,
  args: { onSelectThread: fn() },
} satisfies Meta<typeof ActivityGroup>

export default meta
type Story = StoryObj<typeof meta>

export const Spawn: Story = {
  name: 'collaboration · spawn, running (worker buttons)',
  args: { items: [collabSpawn] },
}

export const Wait: Story = {
  name: 'collaboration · wait, completed',
  args: { items: [collabWait] },
}

export const SendFailed: Story = {
  name: 'collaboration · send, failed',
  args: { items: [collabFailed] },
}

export const SubagentActivity: Story = {
  name: 'subagentActivity',
  args: { items: [subagentActivity] },
}
