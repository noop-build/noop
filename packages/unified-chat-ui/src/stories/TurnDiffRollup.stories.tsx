import type { Meta, StoryObj } from '@storybook/react-vite'
import { TurnDiffRollup } from '../index'
import { rollupLarge, rollupSmall } from './fixtures'

if (!rollupSmall || !rollupLarge) throw new Error('Diff rollup fixtures produced no summary.')

const meta = {
  title: 'Transcript/TurnDiffs/TurnDiffRollup',
  component: TurnDiffRollup,
} satisfies Meta<typeof TurnDiffRollup>

export default meta
type Story = StoryObj<typeof meta>

export const ThreeFiles: Story = {
  name: '3 files',
  args: { summary: rollupSmall },
}

export const ManyFilesPartial: Story = {
  name: '>5 files, partial ("Show N more")',
  args: { summary: rollupLarge },
}
