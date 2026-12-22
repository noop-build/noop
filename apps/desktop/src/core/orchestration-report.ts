// Parses a worker's worker_done body into a structured report. Workers are
// asked for the report shape in their worker rules (Status, Files changed,
// Commands run, Evidence, Unfinished, Risks); this accepts it as Markdown
// (headings, bold labels, bullets) or as JSON, and returns null for a legacy
// plain-prose body, which is still stored as the Task result.

export type OrchestrationWorkerReport = {
  status: string | null
  filesChanged: Array<{ path: string; why: string }>
  /** `note` is the worker's trailing remark on the result, e.g. "(not a git repo)". */
  commands: Array<{ command: string; exitCode: number | null; note?: string | null }>
  evidence: string[]
  unfinished: string[]
  risks: string[]
}

type Section = 'status' | 'files' | 'commands' | 'evidence' | 'unfinished' | 'risks'

const SECTION_LABELS: ReadonlyArray<[RegExp, Section]> = [
  [/^status$/, 'status'],
  [/^(files? changed|changed files|files)$/, 'files'],
  [/^(commands? run|commands?|commands? \(exit codes?\)|commands run \(exit codes?\))$/, 'commands'],
  [/^(evidence|verification)$/, 'evidence'],
  [/^(unfinished|remaining|left|todo|not done)$/, 'unfinished'],
  [/^(risks?|risks? ?(\/|and|&) ?decisions?|decisions|assumptions)$/, 'risks'],
]

export function parseWorkerReport(body: string): OrchestrationWorkerReport | null {
  const text = body.trim()
  if (!text) return null
  const json = parseJsonReport(text)
  if (json !== undefined) return json
  return parseMarkdownReport(text)
}

function emptyReport(): OrchestrationWorkerReport {
  return { status: null, filesChanged: [], commands: [], evidence: [], unfinished: [], risks: [] }
}

// ---- JSON ----

/** undefined: not JSON, try Markdown. null: JSON without any report field. */
function parseJsonReport(text: string): OrchestrationWorkerReport | null | undefined {
  const fenced = /^```(?:json)?\s*\n([\s\S]*?)\n```$/.exec(text)
  const candidate = (fenced ? fenced[1]! : text).trim()
  if (!candidate.startsWith('{')) return undefined
  let parsed: unknown
  try {
    parsed = JSON.parse(candidate)
  } catch {
    return undefined
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined
  const fields = new Map<string, unknown>()
  for (const [key, value] of Object.entries(parsed)) {
    fields.set(key.toLowerCase().replace(/[^a-z]/g, ''), value)
  }
  const pick = (...keys: string[]) => keys.map((k) => fields.get(k)).find((v) => v !== undefined)
  const report = emptyReport()
  let found = false
  const status = pick('status', 'outcome')
  if (typeof status === 'string' && status.trim()) {
    report.status = normalizeStatus(status)
    found = true
  }
  const files = pick('fileschanged', 'files', 'changedfiles')
  if (Array.isArray(files)) {
    found = true
    for (const entry of files) {
      if (typeof entry === 'string') pushFile(report, entry)
      else if (entry && typeof entry === 'object') {
        const record = entry as Record<string, unknown>
        const filePath = stringOf(record.path ?? record.file)
        if (filePath) report.filesChanged.push({ path: filePath, why: stringOf(record.why ?? record.reason) })
      }
    }
  }
  const commands = pick('commandsrun', 'commands')
  if (Array.isArray(commands)) {
    found = true
    for (const entry of commands) {
      if (typeof entry === 'string') pushCommand(report, entry)
      else if (entry && typeof entry === 'object') {
        const record = entry as Record<string, unknown>
        const command = stringOf(record.command ?? record.cmd)
        const exit = record.exitCode ?? record.exit_code ?? record.exit ?? record.code
        if (command) {
          report.commands.push({
            command,
            exitCode: typeof exit === 'number' && Number.isInteger(exit) ? exit : intOrNull(stringOf(exit)),
            ...(stringOf(record.note) ? { note: stringOf(record.note) } : {}),
          })
        }
      }
    }
  }
  for (const [keys, target] of [
    [['evidence', 'verification'], report.evidence],
    [['unfinished', 'remaining'], report.unfinished],
    [['risks', 'risksdecisions', 'decisions'], report.risks],
  ] as const) {
    const value = pick(...keys)
    if (value === undefined) continue
    found = true
    for (const item of Array.isArray(value) ? value : [value]) {
      const line = typeof item === 'string' ? item : JSON.stringify(item)
      if (!isNone(line)) target.push(line.trim())
    }
  }
  return found ? report : null
}

// ---- Markdown ----

function parseMarkdownReport(text: string): OrchestrationWorkerReport | null {
  const report = emptyReport()
  let found = false
  let section: Section | null = null
  // Bullets of the current section; continuation lines join the last one.
  let items: string[] = []
  const flush = () => {
    if (section) applyItems(report, section, items)
    items = []
  }
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (/^```/.test(line)) continue
    const header = parseHeader(line)
    if (header) {
      flush()
      section = header.section
      found = true
      if (header.rest) items.push(header.rest)
      continue
    }
    if (!section || !line) continue
    const bullet = /^(?:[-*•+]|\d+[.)])\s+(.*)$/.exec(line)
    if (bullet) items.push(bullet[1]!)
    else if (items.length > 0) items[items.length - 1] += ` ${line}`
    else items.push(line)
  }
  flush()
  return found ? report : null
}

function parseHeader(line: string): { section: Section; rest: string } | null {
  // `## Files changed`, `**Status:** done`, `Status: done`, `- **Evidence**:`
  const match = /^(?:[-*]\s+)?(?:#{1,6}\s*)?(?:\*\*|__)?([A-Za-z][A-Za-z /&()]*?)(?:\*\*|__)?\s*(?::\s*(?:\*\*|__)?|$)(.*)$/.exec(
    line
  )
  if (!match) return null
  const label = match[1]!.trim().toLowerCase().replace(/\s+/g, ' ')
  const section = SECTION_LABELS.find(([pattern]) => pattern.test(label))?.[1]
  if (!section) return null
  // A bare word line is a header only as a heading or with a colon, so prose
  // that starts with "Evidence shows..." is not taken as one.
  const hasColon = line.includes(':')
  const isHeading = /^#{1,6}\s/.test(line) || /^(?:[-*]\s+)?(\*\*|__)/.test(line)
  if (!hasColon && !isHeading) return null
  if (!hasColon && match[2]!.trim()) return null
  return { section, rest: match[2]!.replace(/^(\*\*|__)\s*/, '').trim() }
}

function applyItems(report: OrchestrationWorkerReport, section: Section, items: string[]) {
  const kept = items.map((item) => item.trim()).filter((item) => item && !isNone(item))
  switch (section) {
    case 'status':
      if (kept[0]) report.status = normalizeStatus(kept.join(' '))
      return
    case 'files':
      for (const item of kept) pushFile(report, item)
      return
    case 'commands':
      for (const item of kept) pushCommand(report, item)
      return
    case 'evidence':
      report.evidence.push(...kept)
      return
    case 'unfinished':
      report.unfinished.push(...kept)
      return
    case 'risks':
      report.risks.push(...kept)
      return
  }
}

function pushFile(report: OrchestrationWorkerReport, item: string) {
  const match = /^(.+?)\s+(?:—|–|--|-|:)\s+(.*)$/.exec(item)
  const filePath = stripCode(match ? match[1]! : item)
  if (filePath) report.filesChanged.push({ path: filePath, why: match ? match[2]!.trim() : '' })
}

// The exit code: `→ 0`, `-> exit 1`, `=> 2`, `exit 0`, `(exit code 128)`, or a bare
// `: 0` / `— 0` at the very end.
const EXIT_PATTERN =
  /(?:→|->|=>)\s*(?:exit(?:ed)?(?:\s*code)?\s*[:=]?\s*)?(-?\d+)\b|\bexit(?:ed)?(?:\s*code)?\s*[:=]?\s*(-?\d+)\b|(?:[:—–])\s*(-?\d+)\s*$/i

/**
 * One "Commands run" line. The command is the first backtick-quoted span when
 * there is one, otherwise the text before the exit code; a trailing `(...)`
 * after the exit code is kept as the note. Real lines look like
 * `` `git merge c499730` → 1 (conflict in _includes/about.md) `` or
 * `` resolved conflict; `git add x && git commit` → 0 (8506f41) ``.
 */
function pushCommand(report: OrchestrationWorkerReport, item: string) {
  const span = /`+([^`]+?)`+/.exec(item)
  const rest = span ? item.slice(span.index + span[0].length) : item
  const exit = EXIT_PATTERN.exec(rest)
  const command = span
    ? span[1]!.trim()
    : stripCode(exit ? rest.slice(0, exit.index) : item).replace(/[\s(:—–-]+$/, '')
  if (!command) return
  const exitText = exit ? (exit[1] ?? exit[2] ?? exit[3]) : undefined
  let note: string | null = null
  if (exit) {
    const after = rest.slice(exit.index + exit[0].length)
    // `(exit 0)` closes its own paren first; then an optional `(note)`.
    const trailing = /^\s*\)?\s*[,;—–-]?\s*\((.*)\)\s*\.?\s*$/.exec(after)
    note = trailing ? trailing[1]!.trim() || null : null
  }
  report.commands.push({
    command,
    exitCode: exitText === undefined ? null : Number(exitText),
    ...(note ? { note } : {}),
  })
}

function normalizeStatus(value: string): string {
  return value.trim().replace(/^[`*_]+|[`*_]+$/g, '').trim().toLowerCase()
}

function stripCode(value: string): string {
  return value.trim().replace(/^`+|`+$/g, '').trim()
}

function stringOf(value: unknown): string {
  return typeof value === 'string' ? value.trim() : typeof value === 'number' ? String(value) : ''
}

function intOrNull(value: string): number | null {
  return /^-?\d+$/.test(value) ? Number(value) : null
}

function isNone(value: string): boolean {
  return /^\(?(none|n\/a|nothing|-)\)?\.?$/i.test(value.trim())
}
