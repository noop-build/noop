import type { Meta, StoryObj } from '@storybook/react-vite'
import { fn } from 'storybook/test'
import { ConversationTurn } from '../index'
import {
  completedTurn,
  failedTurnNoAnswer,
  failedTurnWithError,
  interruptedTurn,
  reviewTurn,
  runningTurn,
} from './fixtures'

const meta = {
  title: 'Transcript/ConversationTurn',
  component: ConversationTurn,
} satisfies Meta<typeof ConversationTurn>

export default meta
type Story = StoryObj<typeof meta>

export const Running: Story = {
  name: 'Running (chronological, live)',
  args: { turn: runningTurn, isLatestTurn: true, onSelectThread: fn() },
}

export const Completed: Story = {
  name: 'Completed, folded work + final answer + diff rollup + PR card',
  args: {
    turn: completedTurn,
    isLatestTurn: true,
    onRetryTurn: fn(),
    onForkResponse: fn(),
    onHandoffResponse: fn(),
  },
}

export const ReviewMode: Story = {
  name: 'Review mode',
  args: { turn: reviewTurn },
}

export const FailedWithProviderError: Story = {
  name: 'Failed with provider error card (model_not_found hint, retry)',
  args: { turn: failedTurnWithError, onRetryTurn: fn() },
}

export const FailedNoAnswer: Story = {
  name: 'Failed, no answer, failed activity kept visible',
  args: { turn: failedTurnNoAnswer, onRetryTurn: fn() },
}

export const InterruptedBeforeResponse: Story = {
  name: 'Interrupted before a final response',
  args: { turn: interruptedTurn, onRetryTurn: fn() },
}
