import { aiMemoryProjectFor, normalizeAiMemoryProjectName } from '../ai-memory/project-name'

const DEFAULT_BOT_NAME = 'New bot'

/**
 * The name for a bot created without one: `New bot`, else the first free
 * `New bot N`. "Free" uses the same normalized key as the store's name check
 * (the ai-memory project), so the pick is never refused as a clash.
 */
export function defaultBotName(bots: readonly { botId: string; name: string }[]) {
  const taken = new Set(bots.map(aiMemoryProjectFor))
  for (let n = 1; ; n += 1) {
    const name = n === 1 ? DEFAULT_BOT_NAME : `${DEFAULT_BOT_NAME} ${n}`
    if (!taken.has(normalizeAiMemoryProjectName(name))) return name
  }
}
