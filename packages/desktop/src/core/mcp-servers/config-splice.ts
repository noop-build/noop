import { randomBytes } from 'node:crypto'
import { chmod, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises'
import { isDeepStrictEqual } from 'node:util'
import { isPlainObject, parseJsonc, parseToml } from '@noop-build/unified-agent-runtime/unifier'
import { findNodeAtLocation, parseTree } from 'jsonc-parser'
import { HostMcpError } from './errors'

/** Where one MCP server entry sits in an agent's config file. */
export type McpEntryLocation =
  /** JSON/JSONC: the property path to the entry, e.g. `['mcpServers', 'github']`. */
  | { format: 'json'; path: string[] }
  /** TOML: the servers table and the entry key, e.g. `mcp_servers` + `github`. */
  | { format: 'toml'; table: string; key: string }

/**
 * Removes MCP server entries from a config file's text as a splice, so
 * comments, key order and line endings elsewhere stay as they are. Refuses
 * (`mcp_move_splice_mismatch`) unless the result parses to exactly the old
 * config minus those entries.
 */
export function removeMcpEntries(text: string, locations: McpEntryLocation[]): string {
  if (locations.length === 0) return text
  const format = locations[0]!.format
  if (locations.some((location) => location.format !== format)) {
    throw new HostMcpError('mcp_move_splice_mismatch', 'Locations mix formats.')
  }
  if (format === 'json') {
    const paths = locations.map((location) => (location as { path: string[] }).path)
    return verified(text, removeJsonEntries(text, paths), parseJsonc, paths)
  }
  const tomlLocations = locations as Array<{ table: string; key: string }>
  const next = removeTomlEntries(text, tomlLocations)
  return verified(text, next, parseToml, tomlLocations.map((location) => [location.table, location.key]), true)
}

function verified(
  before: string,
  after: string,
  parse: (source: string) => unknown,
  paths: string[][],
  emptyParentMayVanish = false
): string {
  let expected: unknown
  let actual: unknown
  try {
    expected = structuredClone(parse(before))
    actual = parse(after)
  } catch {
    throw new HostMcpError('mcp_move_splice_mismatch', 'The config does not parse.')
  }
  const vanished: string[][] = []
  for (const entryPath of paths) {
    const parent = walk(expected, entryPath.slice(0, -1))
    const key = entryPath[entryPath.length - 1]!
    if (!parent || !(key in parent)) throw new HostMcpError('mcp_move_splice_mismatch', 'The entry is not in the config.')
    delete parent[key]
    if (Object.keys(parent).length === 0) vanished.push(entryPath.slice(0, -1))
  }
  if (isDeepStrictEqual(actual, expected)) return after
  if (emptyParentMayVanish && vanished.length > 0) {
    for (const parentPath of vanished) {
      const grandparent = walk(expected, parentPath.slice(0, -1))
      if (grandparent) delete grandparent[parentPath[parentPath.length - 1]!]
    }
    if (isDeepStrictEqual(actual, expected)) return after
  }
  throw new HostMcpError('mcp_move_splice_mismatch', 'The edited config is not the old one minus the entries.')
}

function walk(value: unknown, keys: string[]): Record<string, unknown> | null {
  let cursor = value
  for (const key of keys) {
    if (!isPlainObject(cursor)) return null
    cursor = cursor[key]
  }
  return isPlainObject(cursor) ? cursor : null
}

function removeJsonEntries(text: string, paths: string[][]): string {
  let next = text
  for (const entryPath of paths) next = removeJsonProperty(next, entryPath)
  return next
}

/**
 * Cuts one property out by the parse tree's offsets: its own lines when it
 * has them (with a comment block right above it and a comment after it on its
 * line), and one separating comma. Everything else is left byte for byte.
 */
function removeJsonProperty(text: string, entryPath: string[]): string {
  const root = parseTree(text, [], { allowTrailingComma: true, disallowComments: false })
  const value = root && findNodeAtLocation(root, entryPath)
  const property = value?.parent
  if (!property || property.type !== 'property' || !property.parent?.children) {
    throw new HostMcpError('mcp_move_splice_mismatch', 'The entry is not in the config.')
  }
  const siblings = property.parent.children
  const position = siblings.indexOf(property)
  let start = property.offset
  let end = property.offset + property.length
  const afterProperty = skipTrivia(text, end)
  if (text[afterProperty] === ',') {
    end = afterProperty + 1
  } else if (position > 0) {
    // The last property: drop the comma that separated it from the one before.
    const previous = siblings[position - 1]!
    const comma = skipTrivia(text, previous.offset + previous.length)
    if (text[comma] !== ',') throw new HostMcpError('mcp_move_splice_mismatch', 'No comma before the entry.')
    text = text.slice(0, comma) + text.slice(comma + 1)
    start -= 1
    end -= 1
  }
  const lineStart = text.lastIndexOf('\n', start - 1) + 1
  if (text.slice(lineStart, start).trim() === '') {
    start = lineStart
    // Comment lines right above the property go with it.
    for (;;) {
      const previousLineStart = text.lastIndexOf('\n', start - 2) + 1
      if (start === 0 || !/^\s*(\/\/|\/\*.*\*\/\s*$)/.test(text.slice(previousLineStart, start - 1))) break
      start = previousLineStart
    }
    const newline = text.indexOf('\n', end)
    const rest = text.slice(end, newline < 0 ? text.length : newline).trim()
    if (rest === '' || rest.startsWith('//')) end = newline < 0 ? text.length : newline + 1
  }
  return text.slice(0, start) + text.slice(end)
}

function skipTrivia(text: string, position: number): number {
  let cursor = position
  while (cursor < text.length) {
    if (/\s/.test(text[cursor]!)) cursor += 1
    else if (text.startsWith('//', cursor)) {
      const newline = text.indexOf('\n', cursor)
      cursor = newline < 0 ? text.length : newline
    } else if (text.startsWith('/*', cursor)) {
      const close = text.indexOf('*/', cursor + 2)
      cursor = close < 0 ? text.length : close + 2
    } else break
  }
  return cursor
}

// ---------------------------------------------------------------------------
// TOML

type TomlStatement =
  | { kind: 'header'; path: string[]; start: number; end: number }
  | { kind: 'key'; path: string[]; start: number; end: number }
  | { kind: 'other'; blank: boolean; start: number; end: number }

function removeTomlEntries(text: string, locations: Array<{ table: string; key: string }>): string {
  const statements = scanToml(text)
  const prefixes = locations.map((location) => [location.table, location.key])
  const matches = (keyPath: string[]) =>
    prefixes.some((prefix) => prefix.every((segment, index) => keyPath[index] === segment))
  const ranges: Array<[number, number]> = []
  let table: string[] = []
  for (let index = 0; index < statements.length; index += 1) {
    const statement = statements[index]!
    if (statement.kind === 'header') {
      table = statement.path
      if (!matches(table)) continue
      // The section runs to the next header; trailing comments and blank lines
      // above that header stay with it.
      let last = index
      let cursor = index + 1
      while (cursor < statements.length && statements[cursor]!.kind !== 'header') {
        if (statements[cursor]!.kind === 'key') last = cursor
        cursor += 1
      }
      let end = statements[last]!.end
      const after = statements[last + 1]
      // A comment block right above the header belongs to it.
      let first = index
      while (statements[first - 1]?.kind === 'other' && !(statements[first - 1] as { blank: boolean }).blank) first -= 1
      const before = statements[first - 1]
      const beforeBlank = !before || (before.kind === 'other' && before.blank)
      if (after?.kind === 'other' && after.blank && beforeBlank) end = after.end
      let start = statements[first]!.start
      if (!after && before?.kind === 'other' && before.blank) start = before.start
      ranges.push([start, end])
      index = last
      continue
    }
    if (statement.kind === 'key' && matches([...table, ...statement.path])) {
      ranges.push([statement.start, statement.end])
    }
  }
  let next = text
  for (const [start, end] of ranges.reverse()) next = next.slice(0, start) + next.slice(end)
  return next
}

function scanToml(text: string): TomlStatement[] {
  const statements: TomlStatement[] = []
  let position = text.charCodeAt(0) === 0xfeff ? 1 : 0
  while (position < text.length) {
    const lineEnd = endOfLine(text, position)
    const line = text.slice(position, lineEnd)
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) {
      statements.push({ kind: 'other', blank: !trimmed, start: position, end: lineEnd })
      position = lineEnd
      continue
    }
    if (trimmed.startsWith('[')) {
      const offset = position + line.indexOf('[') + (trimmed.startsWith('[[') ? 2 : 1)
      statements.push({ kind: 'header', path: readKeyPath(text, offset).path, start: position, end: lineEnd })
      position = lineEnd
      continue
    }
    const key = readKeyPath(text, position + line.length - line.trimStart().length)
    let cursor = key.end
    while (text[cursor] === ' ' || text[cursor] === '\t') cursor += 1
    if (text[cursor] !== '=' || key.path.length === 0) {
      statements.push({ kind: 'other', blank: false, start: position, end: lineEnd })
      position = lineEnd
      continue
    }
    const end = endOfValue(text, cursor + 1)
    statements.push({ kind: 'key', path: key.path, start: position, end })
    position = end
  }
  return statements
}

function endOfLine(text: string, position: number): number {
  const newline = text.indexOf('\n', position)
  return newline < 0 ? text.length : newline + 1
}

function readKeyPath(text: string, start: number): { path: string[]; end: number } {
  const path: string[] = []
  let cursor = start
  for (;;) {
    while (text[cursor] === ' ' || text[cursor] === '\t') cursor += 1
    const ch = text[cursor]
    if (ch === '"') {
      let value = ''
      cursor += 1
      while (cursor < text.length && text[cursor] !== '"' && text[cursor] !== '\n') {
        if (text[cursor] === '\\') {
          value += text[cursor + 1] ?? ''
          cursor += 2
        } else {
          value += text[cursor]
          cursor += 1
        }
      }
      cursor += 1
      path.push(value)
    } else if (ch === "'") {
      const close = text.indexOf("'", cursor + 1)
      path.push(text.slice(cursor + 1, close))
      cursor = close + 1
    } else {
      const match = /^[A-Za-z0-9_-]+/.exec(text.slice(cursor, cursor + 256))
      if (!match) break
      path.push(match[0])
      cursor += match[0].length
    }
    while (text[cursor] === ' ' || text[cursor] === '\t') cursor += 1
    if (text[cursor] !== '.') break
    cursor += 1
  }
  return { path, end: cursor }
}

/** The offset just past a value's line, following arrays, inline tables and multi-line strings. */
function endOfValue(text: string, start: number): number {
  let depth = 0
  let cursor = start
  while (cursor < text.length) {
    const ch = text[cursor]!
    const triple = text.slice(cursor, cursor + 3)
    if (triple === '"""' || triple === "'''") {
      let close = cursor + 3
      for (;;) {
        close = text.indexOf(triple, close)
        if (close < 0) return text.length
        if (triple === '"""' && isEscaped(text, close)) {
          close += 1
          continue
        }
        break
      }
      cursor = close + 3
      while (text[cursor] === triple[0]) cursor += 1
      continue
    }
    if (ch === '"' || ch === "'") {
      cursor += 1
      while (cursor < text.length && text[cursor] !== ch && text[cursor] !== '\n') {
        cursor += ch === '"' && text[cursor] === '\\' ? 2 : 1
      }
      cursor += 1
      continue
    }
    if (ch === '#') {
      const newline = text.indexOf('\n', cursor)
      cursor = newline < 0 ? text.length : newline
      continue
    }
    if (ch === '[' || ch === '{') depth += 1
    else if (ch === ']' || ch === '}') depth -= 1
    else if (ch === '\n' && depth <= 0) return cursor + 1
    cursor += 1
  }
  return text.length
}

function isEscaped(text: string, position: number): boolean {
  let slashes = 0
  for (let cursor = position - 1; text[cursor] === '\\'; cursor -= 1) slashes += 1
  return slashes % 2 === 1
}

// ---------------------------------------------------------------------------
// Writing

/**
 * Writes `next` to an agent's config file only if the file still has exactly
 * `expected` (the bytes the edit was computed from), keeping one rolling
 * `<file>.bak` of the previous contents. The file keeps its mode.
 */
export async function writeConfigWithBackup(filePath: string, expected: string, next: string): Promise<void> {
  const current = await readFile(filePath, 'utf8')
  if (current !== expected) throw new HostMcpError('mcp_move_file_changed', `${filePath} changed.`)
  const { mode } = await stat(filePath)
  await writeFile(`${filePath}.bak`, expected, { mode: mode & 0o777 })
  const temporaryPath = `${filePath}.${randomBytes(8).toString('hex')}.tmp`
  try {
    await writeFile(temporaryPath, next, { flag: 'wx', mode: mode & 0o777 })
    await chmod(temporaryPath, mode & 0o777)
    if ((await readFile(filePath, 'utf8')) !== expected) {
      throw new HostMcpError('mcp_move_file_changed', `${filePath} changed.`)
    }
    await rename(temporaryPath, filePath)
  } finally {
    await unlink(temporaryPath).catch(() => undefined)
  }
}
