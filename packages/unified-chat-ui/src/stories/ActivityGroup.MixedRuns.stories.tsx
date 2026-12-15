import type { Meta, StoryObj } from '@storybook/react-vite'
import { fn } from 'storybook/test'
import { ActivityGroup } from '../index'
import { cmdFailed, cmdInterrupted, cmdList, cmdRead, cmdSearch, cmdSuccess, fcEdit, fcFailed, imageView, toolBash, toolBashFailed, toolBashRetry, toolEdit, toolGrep, toolMcpRunning, toolRead } from './fixtures'

const meta = {
  title: 'Transcript/ActivityGroup/MixedRuns',
  component: ActivityGroup,
  args: { onSelectThread: fn() },
} satisfies Meta<typeof ActivityGroup>

export default meta
type Story = StoryObj<typeof meta>

export const Settled: Story = {
  name: 'Settled · read + search + edit + command (diff totals)',
  args: { items: [cmdSearch, cmdRead, toolRead, toolEdit, fcEdit, cmdSuccess] },
}

export const ReasoningHeader: Story = {
  name: 'Titled by a reasoning header (intent)',
  args: { intent: 'Inspecting repository', items: [cmdSearch, cmdRead, toolRead] },
}

export const NamedTargets: Story = {
  name: 'Fallback names targets · single category',
  args: { items: [toolRead, cmdRead] },
}

export const NamedTargetsMixed: Story = {
  name: 'Fallback names targets · mixed, one item per clause',
  args: { items: [toolGrep, toolEdit, toolBash] },
}

export const Live: Story = {
  name: 'Live · active item shimmer + target hint',
  args: { items: [cmdSearch, toolRead, toolMcpRunning] },
}

export const Retried: Story = {
  name: 'Failed then retried (Retry attempt badge, "1 retried")',
  args: { items: [toolBashFailed, toolBashRetry] },
}

export const WithFailures: Story = {
  name: 'With failures (auto-open, "N failed")',
  args: { items: [cmdRead, cmdFailed, fcFailed] },
}

export const WithInterrupted: Story = {
  name: 'With interrupted item',
  args: { items: [cmdList, cmdInterrupted] },
}

export const WithImages: Story = {
  name: 'Read + image view (strip under group)',
  args: { items: [toolRead, imageView] },
}
