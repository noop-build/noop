/** The projectIds Desktop's catalog holds; main's `desktop:select-workspace` refuses any other. */
const DESKTOP_PROJECT_ID = /^[a-z0-9][a-z0-9-]{0,63}$/

export function isDesktopProjectId(projectId: string): boolean {
  return DESKTOP_PROJECT_ID.test(projectId)
}

export type OpenChatDeps = {
  /** Cloud projects the user has; a chat in one opens in cloud mode. */
  cloudProjectIds: readonly string[]
  activeCloudProjectId: string | null
  selectCloudProject(projectId: string | null): Promise<void>
  /** The bot a chat talks to, if any. */
  botIdOfThread(threadId: string): string | null
  /** Lists the bot's folder as a Desktop project and returns its projectId. */
  ensureBotProject(botId: string): Promise<string>
  currentProjectId: string | null
  selectProject(projectId: string): Promise<void>
  /** Lists a chat under `projectId` although its own projectId differs (see useUnifiedAgentChat threadProjectIds). */
  placeThread(threadId: string, projectId: string): void
  selectThread(threadId: string): Promise<void>
}

/**
 * Opens a chat: switches to the project it belongs to (the chat client is
 * project-scoped), then selects it.
 *
 * A chat's projectId is the project it belongs to, not where it runs. A chat
 * whose projectId Desktop cannot open (a legacy `cwd:<hex>` id: a team member
 * started in its work folder before members kept their bot's project, or a
 * CLI chat in a bare folder) is never sent to project selection: it opens in
 * its bot's project, else in the current one, and is listed there.
 */
export async function openChatInProject(deps: OpenChatDeps, threadId: string, ownerProjectId: string) {
  if (deps.cloudProjectIds.includes(ownerProjectId)) {
    if (ownerProjectId !== deps.activeCloudProjectId) await deps.selectCloudProject(ownerProjectId)
    await deps.selectThread(threadId)
    return
  }
  if (deps.activeCloudProjectId !== null) await deps.selectCloudProject(null)
  // A bot's chat runs in the bot's folder, which may not be listed yet (a chat moved there from an older folder).
  const botId = deps.botIdOfThread(threadId)
  const botProjectId = botId ? await deps.ensureBotProject(botId) : null
  let projectId: string | null = ownerProjectId
  if (!isDesktopProjectId(ownerProjectId)) {
    projectId = botProjectId ?? deps.currentProjectId
    if (projectId) deps.placeThread(threadId, projectId)
  }
  if (projectId && projectId !== deps.currentProjectId) await deps.selectProject(projectId)
  await deps.selectThread(threadId)
}
