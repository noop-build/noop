/** Reviewer preference: a different harness than the one whose work is reviewed. */
const REVIEWER_PREFERENCE = ['codex', 'claude', 'opencode', 'cursor']

export function defaultReviewerHarness(
  currentAgentId: string,
  readyAgentIds: readonly string[]
): string {
  const others = readyAgentIds.filter((id) => id !== currentAgentId)
  return (
    REVIEWER_PREFERENCE.find((id) => others.includes(id)) ??
    others[0] ??
    currentAgentId
  )
}

/** Project-relative path for a finding location (Codex native reports absolute paths). */
export function projectRelativePath(file: string, projectRoot: string): string {
  const root = projectRoot.replace(/[\\/]+$/, '')
  if (file === root) return ''
  if (file.startsWith(`${root}/`) || file.startsWith(`${root}\\`)) {
    return file.slice(root.length + 1)
  }
  return file.replace(/^\.\//, '')
}

export const REVIEW_PRIORITY_LABELS = ['P0', 'P1', 'P2', 'P3'] as const
export const REVIEW_PRIORITY_DESCRIPTIONS = [
  'Blocking',
  'Urgent',
  'Normal',
  'Low',
] as const
