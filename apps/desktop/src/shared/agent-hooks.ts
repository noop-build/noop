export const AGENT_HOOK_EVENTS = [
  'SessionStart',
  'UserPromptSubmit',
  'PreToolUse',
  'PostToolUse',
  'PreCompact',
  'Stop',
  'SessionEnd',
] as const

export type AgentHookEvent = (typeof AGENT_HOOK_EVENTS)[number]
export type AgentHook = { event: AgentHookEvent; command: string }

const HOOK_AGENTS = ['claude', 'codex', 'cursor', 'copilot', 'opencode', 'pi'] as const

export function supportsAgentHook(agent: string, event: AgentHookEvent) {
  // OpenCode exposes session deletion and process disposal, neither of which is a session close.
  return HOOK_AGENTS.some((id) => id === agent) && !(agent === 'opencode' && event === 'SessionEnd')
}
