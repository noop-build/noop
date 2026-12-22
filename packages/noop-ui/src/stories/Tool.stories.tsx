import type { Meta, StoryObj } from '@storybook/react-vite'
import { Tool, ToolContent, ToolHeader, ToolOutput } from '../index'

const STATES = [
  'input-streaming',
  'input-available',
  'approval-requested',
  'output-available',
  'output-error',
  'output-denied',
  'interrupted',
] as const

const meta = {
  title: 'Primitives/Tool',
  component: Tool,
} satisfies Meta<typeof Tool>

export default meta
type Story = StoryObj<typeof meta>

export const HeaderStates: Story = {
  name: 'Tool header · every display state',
  render: () => (
    <div className="ucu:space-y-1">
      {STATES.map((state) => (
        <Tool key={state} defaultOpen={state === 'output-error'}>
          <ToolHeader
            type="dynamic-tool"
            toolName="Bash"
            title={`pnpm --filter @noop-build/desktop test (${state})`}
            state={state}
          />
          <ToolContent>
            <ToolOutput
              output={state === 'output-error' ? undefined : 'ℹ tests 18\nℹ pass 18'}
              errorText={state === 'output-error' ? 'Process exited with code 1' : undefined}
            />
          </ToolContent>
        </Tool>
      ))}
    </div>
  ),
}
