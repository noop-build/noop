import type { Meta, StoryObj } from '@storybook/react-vite'
import { fn } from 'storybook/test'
import { ActivityGroup } from '../agent'
import { toolApplyPatch, toolBash, toolBashFailed, toolBrowser, toolDeclined, toolEdit, toolGeneric, toolGlob, toolGrep, toolInterrupted, toolLs, toolMcp, toolMcpFailed, toolMcpRunning, toolMemory, toolMultiEdit, toolPending, toolPython, toolQuestion, toolRead, toolTask, toolTaskRunning, toolTodo, toolUpdatePlan, toolWebFetch, toolWebSearch, toolWrite } from './fixtures'

const meta = {
  title: 'Transcript/ActivityGroup/ToolCalls',
  component: ActivityGroup,
  args: { onSelectThread: fn() },
} satisfies Meta<typeof ActivityGroup>

export default meta
type Story = StoryObj<typeof meta>

export const Read: Story = {
  name: 'read (Read)',
  args: { items: [toolRead] },
}

export const Grep: Story = {
  name: 'search (Grep)',
  args: { items: [toolGrep] },
}

export const Glob: Story = {
  name: 'search (Glob)',
  args: { items: [toolGlob] },
}

export const Ls: Story = {
  name: 'listFiles (LS)',
  args: { items: [toolLs] },
}

export const Edit: Story = {
  name: 'fileChange (Edit snippet pair)',
  args: { items: [toolEdit] },
}

export const Write: Story = {
  name: 'fileChange (Write, created)',
  args: { items: [toolWrite] },
}

export const MultiEdit: Story = {
  name: 'fileChange (MultiEdit, gap rows)',
  args: { items: [toolMultiEdit] },
}

export const ApplyPatch: Story = {
  name: 'fileChange (apply_patch envelope)',
  args: { items: [toolApplyPatch] },
}

export const Bash: Story = {
  name: 'command (Bash, exit 0)',
  args: { items: [toolBash] },
}

export const BashFailed: Story = {
  name: 'command (Bash, exit 1)',
  args: { items: [toolBashFailed] },
}

export const ExecuteCode: Story = {
  name: 'command (execute_code / Python)',
  args: { items: [toolPython] },
}

export const WebFetch: Story = {
  name: 'webSearch (WebFetch)',
  args: { items: [toolWebFetch] },
}

export const WebSearch: Story = {
  name: 'webSearch (WebSearch with results list)',
  args: { items: [toolWebSearch] },
}

export const Browser: Story = {
  name: 'browser (browser_navigate)',
  args: { items: [toolBrowser] },
}

export const McpCompleted: Story = {
  name: 'mcp completed',
  args: { items: [toolMcp] },
}

export const McpFailed: Story = {
  name: 'mcp failed (auth error)',
  args: { items: [toolMcpFailed] },
}

export const McpRunning: Story = {
  name: 'mcp running',
  args: { items: [toolMcpRunning] },
}

export const TodoWrite: Story = {
  name: 'todoList (TodoWrite → TaskListCard)',
  args: { items: [toolTodo] },
}

export const UpdatePlan: Story = {
  name: 'todoList (update_plan with explanation)',
  args: { items: [toolUpdatePlan] },
}

export const AskUserQuestion: Story = {
  name: 'question (AskUserQuestion)',
  args: { items: [toolQuestion] },
}

export const Task: Story = {
  name: 'subagent (Task, markdown result)',
  args: { items: [toolTask] },
}

export const TaskRunning: Story = {
  name: 'subagent running (pulse dot)',
  args: { items: [toolTaskRunning] },
}

export const Memory: Story = {
  name: 'memory',
  args: { items: [toolMemory] },
}

export const Generic: Story = {
  name: 'other (generic dynamic tool)',
  args: { items: [toolGeneric] },
}

export const Pending: Story = {
  name: 'pending (input streaming)',
  args: { items: [toolPending] },
}

export const Declined: Story = {
  name: 'declined',
  args: { items: [toolDeclined] },
}

export const Interrupted: Story = {
  name: 'interrupted',
  args: { items: [toolInterrupted] },
}
