import type { Meta, StoryObj } from '@storybook/react-vite'
import { CodeBlock } from '../index'

const meta = {
  title: 'Primitives/CodeBlock',
  component: CodeBlock,
} satisfies Meta<typeof CodeBlock>

export default meta
type Story = StoryObj<typeof meta>

export const TypeScript: Story = {
  args: {
    language: 'typescript',
    code: [
      'export function createFrameThrottle(fn: () => void): () => void {',
      '  let scheduled = false',
      '  return () => {',
      '    if (scheduled) return',
      '    scheduled = true',
      '    requestAnimationFrame(() => {',
      '      scheduled = false',
      '      fn()',
      '    })',
      '  }',
      '}',
    ].join('\n'),
  },
}
