import type { Meta, StoryObj } from '@storybook/react-vite'
import { fn } from 'storybook/test'
import { ApprovalCard } from '../index'
import {
  approvalCommand,
  approvalCommandLongReason,
  approvalFileMulti,
  approvalFileSingle,
  approvalMcp,
  approvalNetwork,
  approvalPermissions,
  approvalToolBash,
  approvalToolEdit,
  approvalToolFetch,
  approvalToolGeneric,
  approvalToolGrep,
  approvalToolPython,
  approvalToolRead,
  approvalToolTask,
} from './fixtures'

const meta = {
  title: 'Cards/ApprovalCard',
  component: ApprovalCard,
  args: { disabled: false, onRespond: fn() },
} satisfies Meta<typeof ApprovalCard>

export default meta
type Story = StoryObj<typeof meta>

export const Command: Story = {
  name: 'command · justification + always-allow rule row',
  args: { approval: approvalCommand },
}

export const CommandLongReason: Story = {
  name: 'command · long collapsible "Why:" + deny and stop',
  args: { approval: approvalCommandLongReason },
}

export const CommandDisabled: Story = {
  name: 'command · disabled (response in flight)',
  args: { approval: approvalCommand, disabled: true },
}

export const FileChangeSingle: Story = {
  name: 'fileChange · single file diff',
  args: { approval: approvalFileSingle },
}

export const FileChangeMultiple: Story = {
  name: 'fileChange · multiple files',
  args: { approval: approvalFileMulti },
}

export const NetworkAccess: Story = {
  name: 'networkAccess',
  args: { approval: approvalNetwork },
}

export const ToolCallMcp: Story = {
  name: 'toolCall · MCP with JSON args',
  args: { approval: approvalMcp },
}

export const ToolCallBash: Story = {
  name: 'toolCall · Bash (reason equals tool name, hidden)',
  args: { approval: approvalToolBash },
}

export const ToolCallExecuteCode: Story = {
  name: 'toolCall · execute_code',
  args: { approval: approvalToolPython },
}

export const ToolCallEdit: Story = {
  name: 'toolCall · Edit diff preview',
  args: { approval: approvalToolEdit },
}

export const ToolCallRead: Story = {
  name: 'toolCall · Read outside workspace',
  args: { approval: approvalToolRead },
}

export const ToolCallGrep: Story = {
  name: 'toolCall · Grep',
  args: { approval: approvalToolGrep },
}

export const ToolCallWebFetch: Story = {
  name: 'toolCall · WebFetch',
  args: { approval: approvalToolFetch },
}

export const ToolCallSubagent: Story = {
  name: 'toolCall · subagent (Task)',
  args: { approval: approvalToolTask },
}

export const ToolCallGeneric: Story = {
  name: 'toolCall · generic tool',
  args: { approval: approvalToolGeneric },
}

export const Permissions: Story = {
  name: 'permissions',
  args: { approval: approvalPermissions },
}
