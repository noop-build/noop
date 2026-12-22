import type { Meta, StoryObj } from '@storybook/react-vite'
import { fn } from 'storybook/test'
import { AgentItemView } from '../agent'
import {
  agentCommentary,
  agentFinal,
  agentMsg,
  agentStreaming,
  userPlain,
  userWithAttachments,
} from './fixtures'

const meta = {
  title: 'Transcript/AgentItemView/Messages',
  component: AgentItemView,
} satisfies Meta<typeof AgentItemView>

export default meta
type Story = StoryObj<typeof meta>

export const UserText: Story = {
  name: 'userMessage · text',
  args: { item: userPlain },
}

export const UserAttachments: Story = {
  name: 'userMessage · image + mention + skill',
  args: { item: userWithAttachments },
}

export const AgentFinalLongMarkdown: Story = {
  name: 'agentMessage · final, long markdown, latest response (action bar)',
  args: {
    item: agentFinal,
    isLatestResponse: true,
    onForkResponse: fn(),
    onHandoffResponse: fn(),
    onFeedbackResponse: fn(),
  },
}

export const AgentFinalNotLatest: Story = {
  name: 'agentMessage · final, not latest (actions on hover)',
  args: { item: agentMsg('Typecheck is clean and the 18 runtime lanes tests pass.') },
}

export const AgentStreaming: Story = {
  name: 'agentMessage · streaming (inProgress)',
  args: { item: agentStreaming },
}

export const AgentCommentary: Story = {
  name: 'agentMessage · commentary phase',
  args: { item: agentCommentary },
}
