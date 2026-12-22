import { AGENT_HOOK_EVENTS, type AgentHook } from '../shared/agent-hooks'
import { readFileIfExists } from './bots/fs-utils'

function parseHooks(input: unknown): AgentHook[] {
  if (!Array.isArray(input)) throw new Error('Expected a list of hooks.')
  return input.map((entry) => {
    if (!AGENT_HOOK_EVENTS.includes(entry?.event)) throw new Error('Unknown hook event.')
    if (typeof entry.command !== 'string' || !entry.command.trim() || /[\0\r\n]/.test(entry.command)) {
      throw new Error('Each hook needs a single command line.')
    }
    return { event: entry.event, command: entry.command.trim() }
  })
}

export async function readAgentHooks(file: string) {
  const content = await readFileIfExists(file)
  return content === null ? [] : parseHooks(JSON.parse(content))
}
