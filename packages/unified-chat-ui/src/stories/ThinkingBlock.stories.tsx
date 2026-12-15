import type { Meta, StoryObj } from '@storybook/react-vite'
import { ThinkingBlock } from '../index'

const meta = {
  title: 'Transcript/ThinkingBlock',
  component: ThinkingBlock,
} satisfies Meta<typeof ThinkingBlock>

export default meta
type Story = StoryObj<typeof meta>

export const Thinking: Story = {
  name: 'Thinking (live shimmer)',
}

export const WithHeader: Story = {
  name: 'Reasoning header (live shimmer)',
  args: { header: 'Inspecting repository' },
}
