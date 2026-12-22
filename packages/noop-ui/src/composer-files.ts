export type ChatComposerRejectReason = 'type' | 'size' | 'count'

export function fileMatchesAccept(file: Pick<File, 'name' | 'type'>, accept: string | undefined): boolean {
  if (!accept) return true
  const name = file.name.toLowerCase()
  const type = (file.type || '').toLowerCase()
  return accept
    .split(',')
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean)
    .some((entry) => {
      if (entry.startsWith('.')) return name.endsWith(entry)
      if (entry.endsWith('/*')) return type.startsWith(entry.slice(0, -1))
      return type === entry
    })
}

export type ComposerFileLimits = {
  accept?: string
  maxFileBytes?: number
  maxFiles?: number
  /** Files already attached; they count toward `maxFiles`. */
  attachedCount: number
}

/** Splits incoming files into the ones the composer takes and the ones it rejects, by type, then size, then count. */
export function checkComposerFiles<F extends Pick<File, 'name' | 'type' | 'size'>>(
  files: readonly F[],
  { accept, maxFileBytes, maxFiles, attachedCount }: ComposerFileLimits
): { accepted: F[]; rejected: { reason: ChatComposerRejectReason; files: F[] }[] } {
  const rejected: { reason: ChatComposerRejectReason; files: F[] }[] = []
  const wrongType = files.filter((file) => !fileMatchesAccept(file, accept))
  if (wrongType.length > 0) rejected.push({ reason: 'type', files: wrongType })
  let accepted = files.filter((file) => fileMatchesAccept(file, accept))
  if (maxFileBytes !== undefined) {
    const tooBig = accepted.filter((file) => file.size > maxFileBytes)
    if (tooBig.length > 0) rejected.push({ reason: 'size', files: tooBig })
    accepted = accepted.filter((file) => file.size <= maxFileBytes)
  }
  if (maxFiles !== undefined) {
    const room = Math.max(0, maxFiles - attachedCount)
    if (accepted.length > room) rejected.push({ reason: 'count', files: accepted.slice(room) })
    accepted = accepted.slice(0, room)
  }
  return { accepted, rejected }
}
