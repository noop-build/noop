import type { Meta, StoryObj } from '@storybook/react-vite'
import { Shimmer } from '../index'

const meta = {
  title: 'Primitives/Shimmer',
  component: Shimmer,
} satisfies Meta<typeof Shimmer>

export default meta
type Story = StoryObj<typeof meta>

export const Default: Story = {
  args: { duration: 1.5, children: 'Running 3 commands and reading 2 files' },
}
