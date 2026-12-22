import type { Decorator, Preview } from '@storybook/react-vite'
import { ChatRoot } from '../src/index'
import './preview.css'

const THEMES = ['dark', 'light', 'dim', 'warm', 'host'] as const

// The theme goes on a wrapper (ChatRoot), not <html>: data-theme works on any element.
const withThemeAndChatColumn: Decorator = (Story, context) => {
  const theme = String(context.globals.theme ?? 'dark')
  return (
    <ChatRoot
      theme={theme}
      scheme={theme === 'host' ? 'light' : undefined}
      className="ucu:min-h-screen ucu:bg-background"
    >
      <div className="ucu:mx-auto ucu:w-[min(760px,calc(100%-36px))] ucu:py-8">
        <Story />
      </div>
    </ChatRoot>
  )
}

const preview: Preview = {
  globalTypes: {
    theme: {
      description: 'Chat theme (data-theme on the wrapper)',
      toolbar: {
        title: 'Theme',
        icon: 'paintbrush',
        items: THEMES.map((value) => ({ value, title: value })),
        dynamicTitle: true,
      },
    },
  },
  initialGlobals: { theme: 'dark' },
  parameters: {
    layout: 'fullscreen',
    backgrounds: { disable: true },
  },
  decorators: [withThemeAndChatColumn],
}

export default preview
