/**
 * Zero-dependency configuration parsers for JSONC, TOML, and YAML agent harness configs.
 * Designed specifically for resilient, non-destructive extraction of MCP server
 * definitions across Codex (`config.toml`), OpenCode/Kilo (`*.jsonc`), Claude/Cursor/Gemini
 * (`*.json`), and Hermes/Goose (`config.yaml`).
 */

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

// ============================================================================
// JSON / JSONC Parser (preserves URLs in strings, strips //, /* */, trailing commas)
// ============================================================================

export function stripJsonCommentsAndTrailingCommas(source: string): string {
  const out: string[] = []
  let i = 0
  const len = source.length
  // Strip UTF-8 BOM if present
  if (source.charCodeAt(0) === 0xfeff) {
    i = 1
  }

  while (i < len) {
    const ch = source[i]!
    const next = source[i + 1]

    // String literal
    if (ch === '"') {
      let start = i
      i += 1
      while (i < len) {
        const c = source[i]!
        if (c === '\\') {
          i += 2
          continue
        }
        if (c === '"') {
          i += 1
          break
        }
        i += 1
      }
      out.push(source.slice(start, i))
      continue
    }

    // Line comment
    if (ch === '/' && next === '/') {
      i += 2
      while (i < len && source[i] !== '\n') {
        i += 1
      }
      continue
    }

    // Block comment
    if (ch === '/' && next === '*') {
      i += 2
      while (i < len && !(source[i] === '*' && source[i + 1] === '/')) {
        if (source[i] === '\n') out.push('\n')
        i += 1
      }
      i += 2
      continue
    }

    out.push(ch)
    i += 1
  }

  // Second pass: remove trailing commas before `}` or `]` outside strings
  const stripped = out.join('')
  const finalOut: string[] = []
  let j = 0
  const sLen = stripped.length
  while (j < sLen) {
    const ch = stripped[j]!
    if (ch === '"') {
      const start = j
      j += 1
      while (j < sLen) {
        const c = stripped[j]!
        if (c === '\\') {
          j += 2
          continue
        }
        if (c === '"') {
          j += 1
          break
        }
        j += 1
      }
      finalOut.push(stripped.slice(start, j))
      continue
    }
    if (ch === ',') {
      let lookahead = j + 1
      while (lookahead < sLen && /\s/.test(stripped[lookahead]!)) {
        lookahead += 1
      }
      const nextToken = stripped[lookahead]
      if (nextToken === '}' || nextToken === ']') {
        j += 1
        continue
      }
    }
    finalOut.push(ch)
    j += 1
  }

  return finalOut.join('')
}

export function parseJsonc(source: string): unknown {
  const cleaned = stripJsonCommentsAndTrailingCommas(source).trim()
  if (!cleaned) return {}
  return JSON.parse(cleaned)
}

// ============================================================================
// TOML Parser (supports tables, array-of-tables, quoted/dotted keys, inline
// tables, multiline strings/arrays, booleans, numbers, timestamps)
// ============================================================================

class TomlCursor {
  pos = 0
  readonly len: number
  constructor(readonly src: string) {
    this.len = src.length
    if (src.charCodeAt(0) === 0xfeff) this.pos = 1
  }

  eof(): boolean {
    return this.pos >= this.len
  }

  peek(offset = 0): string {
    return this.src[this.pos + offset] ?? ''
  }

  skipInlineSpace(): void {
    while (!this.eof()) {
      const ch = this.peek()
      if (ch === ' ' || ch === '\t' || ch === '\r') {
        this.pos += 1
      } else {
        break
      }
    }
  }

  skipWhitespaceAndComments(): void {
    while (!this.eof()) {
      const ch = this.peek()
      if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') {
        this.pos += 1
        continue
      }
      if (ch === '#') {
        while (!this.eof() && this.peek() !== '\n') {
          this.pos += 1
        }
        continue
      }
      break
    }
  }

  skipCommentToLineEnd(): void {
    this.skipInlineSpace()
    if (this.peek() === '#') {
      while (!this.eof() && this.peek() !== '\n') {
        this.pos += 1
      }
    }
  }
}

export function parseToml(source: string): Record<string, unknown> {
  const root: Record<string, unknown> = {}
  let currentTable: Record<string, unknown> = root
  const cur = new TomlCursor(source)

  while (!cur.eof()) {
    cur.skipWhitespaceAndComments()
    if (cur.eof()) break

    if (cur.peek() === '[') {
      if (cur.peek(1) === '[') {
        cur.pos += 2
        const pathKeys = parseTomlKeyPath(cur)
        cur.skipInlineSpace()
        if (cur.peek() === ']' && cur.peek(1) === ']') {
          cur.pos += 2
        }
        cur.skipCommentToLineEnd()
        currentTable = ensureTomlArrayTable(root, pathKeys)
      } else {
        cur.pos += 1
        const pathKeys = parseTomlKeyPath(cur)
        cur.skipInlineSpace()
        if (cur.peek() === ']') {
          cur.pos += 1
        }
        cur.skipCommentToLineEnd()
        currentTable = ensureTomlTable(root, pathKeys)
      }
      continue
    }

    const keyPath = parseTomlKeyPath(cur)
    if (keyPath.length === 0) {
      // Recover gracefully on unexpected line
      while (!cur.eof() && cur.peek() !== '\n') cur.pos += 1
      continue
    }
    cur.skipInlineSpace()
    if (cur.peek() !== '=') {
      while (!cur.eof() && cur.peek() !== '\n') cur.pos += 1
      continue
    }
    cur.pos += 1 // consume '='
    cur.skipInlineSpace()
    const value = parseTomlValue(cur)
    assignTomlDottedKey(currentTable, keyPath, value)
    cur.skipCommentToLineEnd()
    if (cur.peek() === '\n') cur.pos += 1
  }

  return root
}

function parseTomlKeyPath(cur: TomlCursor): string[] {
  const keys: string[] = []
  while (!cur.eof()) {
    cur.skipInlineSpace()
    const ch = cur.peek()
    if (!ch || ch === '=' || ch === ']' || ch === '\n' || ch === '#') break
    const segment = parseTomlSingleKey(cur)
    if (segment === null) break
    keys.push(segment)
    cur.skipInlineSpace()
    if (cur.peek() === '.') {
      cur.pos += 1
      continue
    }
    break
  }
  return keys
}

function parseTomlSingleKey(cur: TomlCursor): string | null {
  const ch = cur.peek()
  if (ch === '"') return parseTomlBasicString(cur)
  if (ch === "'") return parseTomlLiteralString(cur)
  let start = cur.pos
  while (!cur.eof()) {
    const c = cur.peek()
    if (/[A-Za-z0-9_-]/.test(c)) {
      cur.pos += 1
    } else {
      break
    }
  }
  if (cur.pos === start) return null
  return cur.src.slice(start, cur.pos)
}

function parseTomlValue(cur: TomlCursor): unknown {
  cur.skipInlineSpace()
  const ch = cur.peek()
  if (ch === '"') {
    if (cur.peek(1) === '"' && cur.peek(2) === '"') {
      return parseTomlMultilineBasicString(cur)
    }
    return parseTomlBasicString(cur)
  }
  if (ch === "'") {
    if (cur.peek(1) === "'" && cur.peek(2) === "'") {
      return parseTomlMultilineLiteralString(cur)
    }
    return parseTomlLiteralString(cur)
  }
  if (ch === '[') {
    return parseTomlArray(cur)
  }
  if (ch === '{') {
    return parseTomlInlineTable(cur)
  }
  return parseTomlBareScalar(cur)
}

function parseTomlBasicString(cur: TomlCursor): string {
  cur.pos += 1 // consume opening "
  let out = ''
  while (!cur.eof()) {
    const ch = cur.peek()
    if (ch === '"') {
      cur.pos += 1
      break
    }
    if (ch === '\\') {
      cur.pos += 1
      out += decodeTomlEscape(cur)
      continue
    }
    out += ch
    cur.pos += 1
  }
  return out
}

function parseTomlMultilineBasicString(cur: TomlCursor): string {
  cur.pos += 3
  if (cur.peek() === '\r' && cur.peek(1) === '\n') cur.pos += 2
  else if (cur.peek() === '\n') cur.pos += 1
  let out = ''
  while (!cur.eof()) {
    if (cur.peek() === '"' && cur.peek(1) === '"' && cur.peek(2) === '"') {
      cur.pos += 3
      while (cur.peek() === '"') {
        out += '"'
        cur.pos += 1
      }
      break
    }
    if (cur.peek() === '\\') {
      cur.pos += 1
      if (cur.peek() === '\n' || cur.peek() === '\r' || cur.peek() === ' ' || cur.peek() === '\t') {
        while (!cur.eof() && /[ \t\r\n]/.test(cur.peek())) cur.pos += 1
        continue
      }
      out += decodeTomlEscape(cur)
      continue
    }
    out += cur.peek()
    cur.pos += 1
  }
  return out
}

function decodeTomlEscape(cur: TomlCursor): string {
  const esc = cur.peek()
  cur.pos += 1
  switch (esc) {
    case 'b':
      return '\b'
    case 't':
      return '\t'
    case 'n':
      return '\n'
    case 'f':
      return '\f'
    case 'r':
      return '\r'
    case '"':
      return '"'
    case '\\':
      return '\\'
    case 'u': {
      const hex = cur.src.slice(cur.pos, cur.pos + 4)
      cur.pos += 4
      const code = Number.parseInt(hex, 16)
      return Number.isFinite(code) ? String.fromCodePoint(code) : ''
    }
    case 'U': {
      const hex = cur.src.slice(cur.pos, cur.pos + 8)
      cur.pos += 8
      const code = Number.parseInt(hex, 16)
      return Number.isFinite(code) ? String.fromCodePoint(code) : ''
    }
    default:
      return esc
  }
}

function parseTomlLiteralString(cur: TomlCursor): string {
  cur.pos += 1 // consume '
  const start = cur.pos
  while (!cur.eof() && cur.peek() !== "'" && cur.peek() !== '\n') {
    cur.pos += 1
  }
  const value = cur.src.slice(start, cur.pos)
  if (cur.peek() === "'") cur.pos += 1
  return value
}

function parseTomlMultilineLiteralString(cur: TomlCursor): string {
  cur.pos += 3
  if (cur.peek() === '\r' && cur.peek(1) === '\n') cur.pos += 2
  else if (cur.peek() === '\n') cur.pos += 1
  const start = cur.pos
  while (!cur.eof()) {
    if (cur.peek() === "'" && cur.peek(1) === "'" && cur.peek(2) === "'") {
      const value = cur.src.slice(start, cur.pos)
      cur.pos += 3
      return value
    }
    cur.pos += 1
  }
  return cur.src.slice(start, cur.pos)
}

function parseTomlArray(cur: TomlCursor): unknown[] {
  cur.pos += 1 // consume '['
  const items: unknown[] = []
  while (!cur.eof()) {
    cur.skipWhitespaceAndComments()
    if (cur.eof()) break
    if (cur.peek() === ']') {
      cur.pos += 1
      break
    }
    items.push(parseTomlValue(cur))
    cur.skipWhitespaceAndComments()
    if (cur.peek() === ',') {
      cur.pos += 1
      continue
    }
    if (cur.peek() === ']') {
      cur.pos += 1
      break
    }
  }
  return items
}

function parseTomlInlineTable(cur: TomlCursor): Record<string, unknown> {
  cur.pos += 1 // consume '{'
  const table: Record<string, unknown> = {}
  while (!cur.eof()) {
    cur.skipWhitespaceAndComments()
    if (cur.eof()) break
    if (cur.peek() === '}') {
      cur.pos += 1
      break
    }
    const keyPath = parseTomlKeyPath(cur)
    cur.skipWhitespaceAndComments()
    if (cur.peek() === '=') {
      cur.pos += 1
      cur.skipWhitespaceAndComments()
      const val = parseTomlValue(cur)
      assignTomlDottedKey(table, keyPath, val)
    }
    cur.skipWhitespaceAndComments()
    if (cur.peek() === ',') {
      cur.pos += 1
      continue
    }
    if (cur.peek() === '}') {
      cur.pos += 1
      break
    }
  }
  return table
}

function parseTomlBareScalar(cur: TomlCursor): unknown {
  const start = cur.pos
  while (!cur.eof()) {
    const ch = cur.peek()
    if (ch === ',' || ch === ']' || ch === '}' || ch === '#' || ch === '\n' || ch === '\r') {
      break
    }
    cur.pos += 1
  }
  const raw = cur.src.slice(start, cur.pos).trim()
  if (raw === 'true') return true
  if (raw === 'false') return false
  const numericCandidate = raw.replace(/_/g, '')
  if (/^[+-]?(?:0x[0-9a-fA-F]+|0o[0-7]+|0b[01]+|\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)$/.test(numericCandidate)) {
    const num = Number(numericCandidate)
    if (Number.isFinite(num)) return num
  }
  return raw
}

function ensureTomlTable(
  root: Record<string, unknown>,
  pathKeys: string[]
): Record<string, unknown> {
  let cursor = root
  for (const key of pathKeys) {
    const existing = cursor[key]
    if (Array.isArray(existing) && existing.length > 0) {
      const last = existing[existing.length - 1]
      if (isPlainObject(last)) {
        cursor = last
        continue
      }
    }
    if (!isPlainObject(existing)) {
      const created: Record<string, unknown> = {}
      cursor[key] = created
      cursor = created
    } else {
      cursor = existing
    }
  }
  return cursor
}

function ensureTomlArrayTable(
  root: Record<string, unknown>,
  pathKeys: string[]
): Record<string, unknown> {
  if (pathKeys.length === 0) return root
  const parent = ensureTomlTable(root, pathKeys.slice(0, -1))
  const leaf = pathKeys[pathKeys.length - 1]!
  const existing = parent[leaf]
  const entry: Record<string, unknown> = {}
  if (Array.isArray(existing)) {
    existing.push(entry)
  } else {
    parent[leaf] = [entry]
  }
  return entry
}

function assignTomlDottedKey(
  target: Record<string, unknown>,
  pathKeys: string[],
  value: unknown
): void {
  if (pathKeys.length === 0) return
  let cursor = target
  for (let i = 0; i < pathKeys.length - 1; i += 1) {
    const key = pathKeys[i]!
    if (!isPlainObject(cursor[key])) {
      cursor[key] = {}
    }
    cursor = cursor[key] as Record<string, unknown>
  }
  cursor[pathKeys[pathKeys.length - 1]!] = value
}

// ============================================================================
// Lightweight YAML Parser (for Hermes `config.yaml`, Goose `config.yaml`,
// Continue `config.yaml`, and SKILL.md YAML frontmatter)
// ============================================================================

type YamlLine = {
  indent: number
  text: string
}

export function parseSimpleYaml(source: string): Record<string, unknown> {
  const rawLines = source.replace(/^\uFEFF/, '').split(/\r?\n/)
  const lines: YamlLine[] = []

  for (const rawLine of rawLines) {
    const stripped = stripYamlLineComment(rawLine)
    const trimmed = stripped.trim()
    if (!trimmed || trimmed === '---' || trimmed === '...') continue
    const indent = stripped.length - stripped.trimStart().length
    lines.push({ indent, text: trimmed })
  }

  if (lines.length === 0) return {}
  const [parsed] = parseYamlBlock(lines, 0, lines[0]!.indent)
  return isPlainObject(parsed) ? parsed : {}
}

function stripYamlLineComment(line: string): string {
  let quote: '"' | "'" | null = null
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i]!
    if (quote) {
      if (ch === '\\' && quote === '"') {
        i += 1
        continue
      }
      if (ch === quote) quote = null
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      continue
    }
    if (ch === '#' && (i === 0 || /\s/.test(line[i - 1]!))) {
      return line.slice(0, i)
    }
  }
  return line
}

function parseYamlBlock(
  lines: YamlLine[],
  startIndex: number,
  baseIndent: number
): [unknown, number] {
  if (startIndex >= lines.length) return [{}, startIndex]
  const first = lines[startIndex]!
  if (first.indent < baseIndent) return [{}, startIndex]

  if (first.text === '-' || first.text.startsWith('- ')) {
    return parseYamlSequence(lines, startIndex, baseIndent)
  }
  return parseYamlMapping(lines, startIndex, baseIndent)
}

function parseYamlSequence(
  lines: YamlLine[],
  startIndex: number,
  baseIndent: number
): [unknown[], number] {
  const items: unknown[] = []
  let i = startIndex

  while (i < lines.length) {
    const line = lines[i]!
    if (line.indent < baseIndent) break
    if (line.indent > baseIndent) {
      i += 1
      continue
    }
    if (line.text !== '-' && !line.text.startsWith('- ')) break

    const rest = line.text.slice(1).trim()
    if (!rest) {
      const nextIndent = lines[i + 1]?.indent ?? baseIndent
      if (i + 1 < lines.length && nextIndent > baseIndent) {
        const [nested, nextIdx] = parseYamlBlock(lines, i + 1, nextIndent)
        items.push(nested)
        i = nextIdx
      } else {
        items.push(null)
        i += 1
      }
      continue
    }

    const kv = splitYamlKeyValue(rest)
    if (kv) {
      const obj: Record<string, unknown> = {}
      const inlineItemIndent = line.indent + 2
      if (kv.value === '' || kv.value === '|' || kv.value === '>') {
        const nextLine = lines[i + 1]
        if (nextLine && nextLine.indent > inlineItemIndent) {
          const [nestedVal, nextIdx] = parseYamlBlock(
            lines,
            i + 1,
            nextLine.indent
          )
          obj[kv.key] = nestedVal
          i = nextIdx
        } else {
          obj[kv.key] = ''
          i += 1
        }
      } else {
        obj[kv.key] = parseYamlScalarOrFlow(kv.value)
        i += 1
      }

      while (i < lines.length && lines[i]!.indent >= inlineItemIndent) {
        if (
          lines[i]!.indent === baseIndent &&
          (lines[i]!.text === '-' || lines[i]!.text.startsWith('- '))
        ) {
          break
        }
        const siblingIndent = lines[i]!.indent
        const [extraMap, nextIdx] = parseYamlMapping(lines, i, siblingIndent)
        Object.assign(obj, extraMap)
        i = nextIdx
      }
      items.push(obj)
      continue
    }

    items.push(parseYamlScalarOrFlow(rest))
    i += 1
  }

  return [items, i]
}

function parseYamlMapping(
  lines: YamlLine[],
  startIndex: number,
  baseIndent: number
): [Record<string, unknown>, number] {
  const map: Record<string, unknown> = {}
  let i = startIndex

  while (i < lines.length) {
    const line = lines[i]!
    if (line.indent < baseIndent) break
    if (
      line.indent === baseIndent &&
      (line.text === '-' || line.text.startsWith('- '))
    ) {
      break
    }
    if (line.indent > baseIndent) {
      i += 1
      continue
    }

    const kv = splitYamlKeyValue(line.text)
    if (!kv) {
      i += 1
      continue
    }

    if (kv.value === '' || kv.value === '|' || kv.value === '>' || kv.value === '|-' || kv.value === '>-') {
      const next = lines[i + 1]
      if (next && next.indent > baseIndent) {
        if (kv.value.startsWith('|') || kv.value.startsWith('>')) {
          const scalarChunks: string[] = []
          const blockIndent = next.indent
          let k = i + 1
          while (k < lines.length && lines[k]!.indent >= blockIndent) {
            scalarChunks.push(lines[k]!.text)
            k += 1
          }
          map[kv.key] = scalarChunks.join(kv.value.startsWith('>') ? ' ' : '\n')
          i = k
        } else {
          const [nested, nextIdx] = parseYamlBlock(lines, i + 1, next.indent)
          map[kv.key] = nested
          i = nextIdx
        }
      } else {
        map[kv.key] = ''
        i += 1
      }
      continue
    }

    map[kv.key] = parseYamlScalarOrFlow(kv.value)
    i += 1
  }

  return [map, i]
}

function splitYamlKeyValue(text: string): { key: string; value: string } | null {
  let quote: '"' | "'" | null = null
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!
    if (quote) {
      if (ch === '\\' && quote === '"') {
        i += 1
        continue
      }
      if (ch === quote) quote = null
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      continue
    }
    if (ch === ':' && (i === text.length - 1 || /\s/.test(text[i + 1]!))) {
      const rawKey = text.slice(0, i).trim()
      if (!rawKey) return null
      return {
        key: unquoteYamlString(rawKey),
        value: text.slice(i + 1).trim(),
      }
    }
  }
  return null
}

function parseYamlScalarOrFlow(raw: string): unknown {
  const trimmed = raw.trim()
  if (!trimmed || trimmed === 'null' || trimmed === '~') return null
  if (trimmed === 'true') return true
  if (trimmed === 'false') return false
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return unquoteYamlString(trimmed)
  }
  if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
    try {
      return parseJsonc(normalizeYamlFlowToJson(trimmed))
    } catch {
      const inner = trimmed.slice(1, -1).trim()
      if (!inner) return []
      return inner.split(',').map((s) => parseYamlScalarOrFlow(s))
    }
  }
  if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
    try {
      return parseJsonc(normalizeYamlFlowToJson(trimmed))
    } catch {
      const obj: Record<string, unknown> = {}
      const inner = trimmed.slice(1, -1).trim()
      if (!inner) return obj
      for (const pair of inner.split(',')) {
        const kv = splitYamlKeyValue(pair.trim())
        if (kv) obj[kv.key] = parseYamlScalarOrFlow(kv.value)
      }
      return obj
    }
  }
  if (/^[+-]?\d+(?:\.\d+)?$/.test(trimmed)) {
    const num = Number(trimmed)
    if (Number.isFinite(num)) return num
  }
  return trimmed
}

function normalizeYamlFlowToJson(flow: string): string {
  // Convert single-quoted strings and unquoted keys in simple YAML flow collections into JSONC
  return flow
    .replace(/'([^'\\]*(?:\\.[^'\\]*)*)'/g, (_m, body: string) =>
      JSON.stringify(body)
    )
    .replace(/([{,]\s*)([A-Za-z0-9_.-]+)(\s*:)/g, '$1"$2"$3')
}

function unquoteYamlString(value: string): string {
  if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) {
    try {
      return JSON.parse(value) as string
    } catch {
      return value.slice(1, -1)
    }
  }
  if (value.length >= 2 && value.startsWith("'") && value.endsWith("'")) {
    return value.slice(1, -1).replace(/''/g, "'")
  }
  return value
}
