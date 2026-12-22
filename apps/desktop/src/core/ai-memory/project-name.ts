/**
 * A bot's ai-memory project key (docs/design/memory-ai-memory.md §4.4): the
 * bot's name normalized to ai-memory's name rule `^[a-z0-9][a-z0-9._-]*$`,
 * at most 512 bytes.
 */
const PROJECT_MAX_BYTES = 512

/** Projects where ai-memory never lands event capture. */
export function isReservedAiMemoryProject(project: string) {
  return project === 'scratch' || project === '_global' || project.startsWith('_profile')
}

/**
 * Lowercase; every character outside `[a-z0-9._-]` becomes `-`; runs of `-`
 * collapse; leading characters that are not `[a-z0-9]` are trimmed; the
 * result is cut to 512 bytes (it is ASCII, so bytes = characters). May be
 * empty, for a name written only in characters outside that set.
 */
export function normalizeAiMemoryProjectName(name: string) {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9._-]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[^a-z0-9]+/, '')
    .slice(0, PROJECT_MAX_BYTES)
}

/**
 * The project a bot's sessions are recorded under. A name that normalizes to
 * nothing uses the botId instead. That fallback is a stopgap: the design
 * leaves this case open (memory-ai-memory.md §8).
 */
export function aiMemoryProjectFor(bot: { botId: string; name: string }) {
  return normalizeAiMemoryProjectName(bot.name) || bot.botId
}
