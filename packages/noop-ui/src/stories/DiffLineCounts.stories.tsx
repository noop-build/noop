import type { Meta, StoryObj } from '@storybook/react-vite'
import { DiffLineCounts } from '../agent'

const meta = {
  title: 'Transcript/TurnDiffs/DiffLineCounts',
  component: DiffLineCounts,
} satisfies Meta<typeof DiffLineCounts>

export default meta
type Story = StoryObj<typeof meta>

export const AddedRemovedMixes: Story = {
  name: 'Added + removed, added only, removed only',
  args: { added: 42, removed: 7 },
  render: (args) => (
    <div className="ucu:flex ucu:gap-4">
      <DiffLineCounts {...args} />
      <DiffLineCounts added={18} removed={0} />
      <DiffLineCounts added={0} removed={9} />
    </div>
  ),
}
