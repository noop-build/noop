export type ReviewPriority = 0 | 1 | 2 | 3

export type ReviewCodeLocation = {
  file: string
  line_range: { start: number; end: number }
}

export type ReviewFinding = {
  title: string
  body: string
  priority: ReviewPriority
  confidence_score: number
  code_location: ReviewCodeLocation | null
}

export type ReviewResult = {
  findings: ReviewFinding[]
  overall_correctness: 'patch is correct' | 'patch is incorrect'
  overall_explanation: string
  overall_confidence_score: number
  /** True when the reviewer output could not be parsed as review JSON. */
  parseError?: true
}

const RAW_TEXT_MAX_CHARS = 4_000

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function clamp01(value: unknown, fallback: number): number {
  const n = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.min(1, Math.max(0, n))
}

function coercePriority(value: unknown, title: string): ReviewPriority {
  let n = typeof value === 'number' ? value : Number.NaN
  if (!Number.isFinite(n)) {
    const tag = /\[P([0-3])\]/i.exec(title)
    n = tag ? Number(tag[1]) : 2
  }
  return Math.min(3, Math.max(0, Math.round(n))) as ReviewPriority
}

function coerceLocation(value: unknown): ReviewCodeLocation | null {
  if (!isRecord(value)) return null
  const file = typeof value.file === 'string' ? value.file : value.absolute_file_path
  if (typeof file !== 'string' || !file) return null
  const range = isRecord(value.line_range) ? value.line_range : {}
  const start = Math.max(1, Math.floor(Number(range.start) || 1))
  const end = Math.max(start, Math.floor(Number(range.end) || start))
  return { file, line_range: { start, end } }
}

function coerceFinding(value: unknown): ReviewFinding | null {
  if (!isRecord(value)) return null
  const title = typeof value.title === 'string' ? value.title.trim() : ''
  if (!title) return null
  return {
    title,
    body: typeof value.body === 'string' ? value.body : '',
    priority: coercePriority(value.priority, title),
    confidence_score: clamp01(value.confidence_score, 0.5),
    code_location: coerceLocation(value.code_location),
  }
}

/** Returns the end index (exclusive) of the balanced object starting at `start`, or -1. */
function balancedObjectEnd(text: string, start: number): number {
  let depth = 0
  let inString = false
  for (let i = start; i < text.length; i += 1) {
    const ch = text[i]
    if (inString) {
      if (ch === '\\') i += 1
      else if (ch === '"') inString = false
      continue
    }
    if (ch === '"') inString = true
    else if (ch === '{') depth += 1
    else if (ch === '}') {
      depth -= 1
      if (depth === 0) return i + 1
    }
  }
  return -1
}

/** Finds the outermost (leftmost) balanced `{...}` that parses to an object with `findings`. */
function extractReviewObject(text: string): Record<string, unknown> | null {
  for (let start = text.indexOf('{'); start !== -1; start = text.indexOf('{', start + 1)) {
    const end = balancedObjectEnd(text, start)
    if (end === -1) continue
    const candidate = text.slice(start, end)
    if (!candidate.includes('"findings"')) continue
    try {
      const parsed: unknown = JSON.parse(candidate)
      if (isRecord(parsed) && Array.isArray(parsed.findings)) return parsed
    } catch {
      // Not valid JSON at this start; try the next brace.
    }
  }
  return null
}

const CODEX_FINDING_LINE = /^- (?:\[[ x]\] )?(.+?) — (.+):(\d+)-(\d+)$/

/**
 * Codex's native `review/start` reports its structured output rendered as
 * text (codex-rs `render_review_output_text`): the overall explanation, then
 * `- <title> — <path>:<start>-<end>` lines with two-space indented bodies.
 */
function parseCodexRenderedReview(text: string): ReviewResult | null {
  const lines = text.split('\n')
  const findings: ReviewFinding[] = []
  let firstFindingLine = -1
  for (let index = 0; index < lines.length; index += 1) {
    const match = CODEX_FINDING_LINE.exec(lines[index]!.trimEnd())
    if (!match) {
      const current = findings.at(-1)
      if (current && lines[index]!.startsWith('  ')) {
        current.body = current.body ? `${current.body}\n${lines[index]!.slice(2)}` : lines[index]!.slice(2)
      }
      continue
    }
    if (firstFindingLine < 0) firstFindingLine = index
    const title = match[1]!.trim()
    const start = Math.max(1, Number(match[3]))
    findings.push({
      title,
      body: '',
      priority: coercePriority(undefined, title),
      confidence_score: 0.5,
      code_location: {
        file: match[2]!,
        line_range: { start, end: Math.max(start, Number(match[4])) },
      },
    })
  }
  if (findings.length === 0) return null
  const explanation = lines
    .slice(0, firstFindingLine)
    .filter((line) => !/^(Full review comments|Review comment):$/.test(line.trim()))
    .join('\n')
    .trim()
  return {
    findings,
    overall_correctness: 'patch is incorrect',
    overall_explanation: explanation,
    overall_confidence_score: 0.5,
  }
}

export function parseReviewResult(text: string): ReviewResult {
  const parsed = extractReviewObject(text)
  if (!parsed) {
    const rendered = parseCodexRenderedReview(text)
    if (rendered) return rendered
    const raw = text.trim()
    const bounded = raw.length > RAW_TEXT_MAX_CHARS ? `${raw.slice(0, RAW_TEXT_MAX_CHARS)}…` : raw
    return {
      findings: [
        {
          title: 'Unparseable review',
          body: bounded || '(empty reviewer output)',
          priority: 2,
          confidence_score: 0,
          code_location: null,
        },
      ],
      overall_correctness: 'patch is incorrect',
      overall_explanation:
        'The reviewer output was not valid review JSON, so no verdict could be read. Its raw text is in the finding below.',
      overall_confidence_score: 0,
      parseError: true,
    }
  }
  const findings = (parsed.findings as unknown[])
    .map(coerceFinding)
    .filter((finding): finding is ReviewFinding => finding !== null)
  const verdict = parsed.overall_correctness
  return {
    findings,
    overall_correctness:
      verdict === 'patch is correct' || verdict === 'patch is incorrect'
        ? verdict
        : findings.length > 0
          ? 'patch is incorrect'
          : 'patch is correct',
    overall_explanation: typeof parsed.overall_explanation === 'string' ? parsed.overall_explanation : '',
    overall_confidence_score: clamp01(parsed.overall_confidence_score, 0.5),
  }
}

export function groupFindingsByPriority(findings: ReviewFinding[]): Record<ReviewPriority, ReviewFinding[]> {
  const groups: Record<ReviewPriority, ReviewFinding[]> = { 0: [], 1: [], 2: [], 3: [] }
  for (const finding of findings) groups[finding.priority].push(finding)
  return groups
}
