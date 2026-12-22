import type { Meta, StoryObj } from '@storybook/react-vite'
import { fn } from 'storybook/test'
import { ActivityGroup } from '../agent'
import { cmdBrowser, cmdDeclined, cmdFailed, cmdInterrupted, cmdList, cmdRead, cmdRunning, cmdSearch, cmdSuccess, cmdTruncated } from './fixtures'

const meta = {
  title: 'Transcript/ActivityGroup/CommandExecution',
  component: ActivityGroup,
  args: { onSelectThread: fn() },
} satisfies Meta<typeof ActivityGroup>

export default meta
type Story = StoryObj<typeof meta>

export const Running: Story = {
  name: 'Running (shimmer, auto-open)',
  args: { items: [cmdRunning] },
}

export const Success: Story = {
  name: 'Exit 0',
  args: { items: [cmdSuccess] },
}

export const Failed: Story = {
  name: 'Exit 1 (auto-open, failed)',
  args: { items: [cmdFailed] },
}

export const Truncated: Story = {
  name: 'Output truncated',
  args: { items: [cmdTruncated] },
}

export const ReadAction: Story = {
  name: 'Read action',
  args: { items: [cmdRead] },
}

export const SearchAction: Story = {
  name: 'Search action',
  args: { items: [cmdSearch] },
}

export const ListFilesAction: Story = {
  name: 'listFiles action',
  args: { items: [cmdList] },
}

export const BrowserCommand: Story = {
  name: 'Browser shell command',
  args: { items: [cmdBrowser] },
}

export const Interrupted: Story = {
  name: 'Interrupted',
  args: { items: [cmdInterrupted] },
}

export const Declined: Story = {
  name: 'Declined',
  args: { items: [cmdDeclined] },
}
