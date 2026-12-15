import type { Meta, StoryObj } from '@storybook/react-vite'
import { AgentItemView } from '../index'
import { planCompleted, planInProgress } from './fixtures'

const meta = {
  title: 'Transcript/AgentItemView/Plan',
  component: AgentItemView,
} satisfies Meta<typeof AgentItemView>

export default meta
type Story = StoryObj<typeof meta>

export const InProgress: Story = {
  name: 'In progress',
  args: { item: planInProgress },
}

export const Completed: Story = {
  name: 'Completed',
  args: { item: planCompleted },
}
