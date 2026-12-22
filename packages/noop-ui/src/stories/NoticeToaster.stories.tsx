import type { Meta, StoryObj } from '@storybook/react-vite'
import { NoticeToaster } from '../agent'
import { warnings } from './fixtures'

// Toasts auto-dismiss after 5–10s like in the app. Use the toolbar's
// "Remount component" button to show them again.
const meta = {
  title: 'Notices/NoticeToaster',
  component: NoticeToaster,
  decorators: [
    (Story) => (
      <div className="ucu:relative ucu:min-h-40">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof NoticeToaster>

export default meta
type Story = StoryObj<typeof meta>

export const Stack: Story = {
  name: 'Config warning with layered details, deprecation info, MCP warning, hook error',
  args: {
    warnings,
    storage: null,
    className: 'ucu:static ucu:bottom-auto ucu:right-auto ucu:z-auto ucu:w-full ucu:max-w-[320px]',
  },
}
