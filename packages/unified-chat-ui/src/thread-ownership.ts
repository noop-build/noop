/**
 * Which project lists a chat. A thread belongs to its own `projectId`, unless
 * the app placed it under another one: a chat whose projectId Desktop cannot
 * open as a project (a legacy `cwd:<hex>` id from a team member started in its
 * work folder, or a CLI chat in a bare folder) is shown under the project the
 * user opened it from.
 */
export function threadOwnerProjectId(
  thread: { threadId: string; projectId: string },
  threadProjectIds?: Readonly<Record<string, string>>
): string {
  return threadProjectIds?.[thread.threadId] ?? thread.projectId
}

export function threadBelongsToProject(
  thread: { threadId: string; projectId: string },
  projectId: string,
  threadProjectIds?: Readonly<Record<string, string>>
): boolean {
  return threadOwnerProjectId(thread, threadProjectIds) === projectId
}
