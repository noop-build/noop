import { createHash } from 'node:crypto'

/** The projectId of a local folder (its canonical path): Desktop's catalog and the daemon's bot projects agree on it. */
export function projectIdForRoot(root: string) {
  return `local-${createHash('sha256').update(root).digest('hex').slice(0, 12)}`
}
