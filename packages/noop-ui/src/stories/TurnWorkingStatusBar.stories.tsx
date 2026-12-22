import type { Meta, StoryObj } from '@storybook/react-vite'
import { fn } from 'storybook/test'
import { TurnWorkingStatusBar } from '../agent'
import {
  failedTurnNoAnswer,
  interruptedTurn,
  runningTurn,
  settledFoldTurn,
  settledNoFoldTurn,
} from './fixtures'

const meta = {
  title: 'Transcript/TurnStatus/TurnWorkingStatusBar',
  component: TurnWorkingStatusBar,
  args: { canFold: false, expanded: false, failedCount: 0, onToggleExpanded: fn() },
} satisfies Meta<typeof TurnWorkingStatusBar>

export default meta
type Story = StoryObj<typeof meta>

export const Working: Story = {
  name: 'Working (live timer + activity)',
  args: { turn: runningTurn },
}

export const WorkedForFoldable: Story = {
  name: 'Worked for, foldable',
  args: { turn: settledFoldTurn, canFold: true },
}

export const WorkedForExpandedWithFailures: Story = {
  name: 'Worked for, expanded, 2 failed',
  args: { turn: settledFoldTurn, canFold: true, expanded: true, failedCount: 2 },
}

export const WorkedForNotFoldable: Story = {
  name: 'Worked for, not foldable',
  args: { turn: settledNoFoldTurn },
}

export const FailedAfter: Story = {
  name: 'Failed after',
  args: { turn: failedTurnNoAnswer, failedCount: 1 },
}

export const InterruptedAfter: Story = {
  name: 'Interrupted after',
  args: { turn: interruptedTurn },
}
