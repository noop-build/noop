import path from 'node:path'
import type { AiMemoryEnv } from '@noop-build/agent-runtime-contracts' with { 'resolution-mode': 'import' }
import { writeFileAtomic } from '../bots/fs-utils'
import { aiMemoryProjectFor } from './project-name'

/**
 * A bot's harness process runs with `AI_MEMORY_WORKSPACE=bot-<botId>` and
 * `AI_MEMORY_PROJECT=<normalized name>`, which pin every ai-memory client in
 * it (native hook, generated plugins, MCP bridge) ahead of every marker rule
 * (memory-ai-memory.md §4.3).
 *
 * The session-start brief has no switch other than a marker's
 * `[briefing] inject_on_session_start`: the hook reads it from the nearest
 * repo marker, else the home marker (`$AI_MEMORY_HOME/.ai-memory.toml`), and
 * the server composes a brief only when the hook asks. So every bot also gets
 * `AI_MEMORY_HOME` set to one Noop-owned home whose marker holds only that
 * setting. The native hook and the generated OpenCode and Pi plugins all read
 * the home marker from `AI_MEMORY_HOME`.
 */
export const AI_MEMORY_MARKER_FILE = '.ai-memory.toml'
export const AI_MEMORY_BRIEF_MARKER = '[briefing]\ninject_on_session_start = "true"\n'

/** Writes Noop's brief-only marker home. */
export async function writeAiMemoryBriefHome(home: string) {
  await writeFileAtomic(path.join(home, AI_MEMORY_MARKER_FILE), AI_MEMORY_BRIEF_MARKER)
}

export function botAiMemoryEnv(bot: { botId: string; name: string }, briefHome: string): AiMemoryEnv {
  return {
    AI_MEMORY_WORKSPACE: `bot-${bot.botId}`,
    AI_MEMORY_PROJECT: aiMemoryProjectFor(bot),
    AI_MEMORY_HOME: briefHome,
  }
}
