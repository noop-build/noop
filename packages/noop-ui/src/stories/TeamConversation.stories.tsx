import type { Meta, StoryObj } from '@storybook/react-vite'
import { TeamConversation } from '../components/TeamConversation'

const meta = { title: 'Transcript/TeamConversation', component: TeamConversation } satisfies Meta<typeof TeamConversation>
export default meta
export const Conversation: StoryObj<typeof meta> = {
  args: {
    messages: [
      { id: '1', sender: 'Reviewer', recipient: 'Implementer', body: 'The empty state still shows a spinner after the request finishes. Can you check the loading flag?' },
      { id: '2', sender: 'Implementer', recipient: 'Reviewer', kind: 'question', body: 'Should the empty state also hide the toolbar?' },
      { id: '3', sender: 'Implementer', recipient: 'Leader', kind: 'done', body: 'Outcome: succeeded\nFixed the early return in `loadThreads`.\n\n- `pnpm test` passes\n- The empty state now appears as soon as the request completes.' },
      { id: '4', sender: 'Reviewer', recipient: 'Team', body: 'Verified with an empty workspace. Ready to merge.' },
    ],
  },
}
