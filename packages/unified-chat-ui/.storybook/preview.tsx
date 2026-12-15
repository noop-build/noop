import type { Decorator, Preview } from '@storybook/react-vite'
import './preview.css'

const THEMES = ['dark', 'light', 'dim', 'warm'] as const

const withThemeAndChatColumn: Decorator = (Story, context) => {
  document.documentElement.dataset.theme = String(context.globals.theme ?? 'dark')
  return (
    <div className="mx-auto w-[min(760px,calc(100%-36px))] py-8">
      <Story />
    </div>
  )
}

const preview: Preview = {
  globalTypes: {
    theme: {
      description: 'App theme (html[data-theme])',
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
