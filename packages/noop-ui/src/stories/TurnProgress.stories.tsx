import type { Meta, StoryObj } from '@storybook/react-vite'
import { TurnProgress } from '../agent'
import { runningTurn } from './fixtures'

const meta = {
  title: 'Transcript/TurnStatus/TurnProgress',
  component: TurnProgress,
} satisfies Meta<typeof TurnProgress>

export default meta
type Story = StoryObj<typeof meta>

export const Streaming: Story = {
  name: 'Streaming dots + timer',
  args: { turn: runningTurn, label: 'Streaming response…' },
}
