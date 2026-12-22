import { getAgentRowPrimaryText } from '../../vendor/orca/shared/agent-status/presentation/agent-row-primary-text'
import { formatAgentToolPreviewLine } from '../../vendor/orca/shared/agent-status/presentation/agent-tool-preview'
import { withoutNativeChatVisualDirectiveLines } from '../../vendor/orca/shared/native-chat/native-chat-visual-directive'
import type { RuntimeWorktreeAgentRow } from '../../vendor/orca/shared/runtime-types'
import type { AgentStatusGroup } from './agent-list-rows'

function oneLine(text: string | null | undefined): string {
  return text?.replace(/\s+/g, ' ').trim() ?? ''
}

// A worktree agent row or a session tab's AgentStatusEntry, which leaves these optional.
type AgentPreviewSource = Pick<RuntimeWorktreeAgentRow, 'prompt'> & {
  lastAssistantMessage?: string | null
  toolName?: string | null
  toolInput?: string | null
}

function lastMessage(agent: AgentPreviewSource): string {
  const message = agent.lastAssistantMessage
  return message ? oneLine(withoutNativeChatVisualDirectiveLines(message)) : ''
}

/**
 * The row's second line: what it waits on or is doing, else what it last said. A last-seen row
 * (`group` null) shows no tool, since the tool call is long over.
 */
export function agentListPreview(
  agent: AgentPreviewSource,
  group: AgentStatusGroup | null,
  title: string
): string {
  const tool = group === null ? '' : oneLine(formatAgentToolPreviewLine(agent, false))
  const preview =
    group === 'needs-you' || group === 'working'
      ? tool || lastMessage(agent)
      : lastMessage(agent) || tool
  if (preview) {
    return preview
  }
  const prompt = oneLine(getAgentRowPrimaryText({ prompt: agent.prompt }))
  return prompt === title ? '' : prompt
}
