import type { Meta, StoryObj } from '@storybook/react-vite'
import { OpenedPullRequestsCard } from '../index'
import { prsMulti, prsSingle } from './fixtures'

const meta = {
  title: 'Transcript/TurnDiffs/OpenedPullRequestsCard',
  component: OpenedPullRequestsCard,
} satisfies Meta<typeof OpenedPullRequestsCard>

export default meta
type Story = StoryObj<typeof meta>

export const Single: Story = {
  name: 'Single',
  args: { pullRequests: prsSingle },
}

export const GitHubAndGitLab: Story = {
  name: 'GitHub + GitLab',
  args: { pullRequests: prsMulti },
}
