import { Ajv, type ErrorObject, type ValidateFunction } from 'ajv'
import { Ajv2019 } from 'ajv/dist/2019.js'
import { Ajv2020 } from 'ajv/dist/2020.js'

import type { TurnExecutionOptions } from './canonical-input.js'

/**
 * JSON-only turns (the agent analogue of OpenAI `response_format`):
 * `outputSchema` = json_schema, `outputJson` = json_object.
 *
 * Codex enforces a schema natively when the schema fits OpenAI strict mode.
 * Every other case is `validated`: the runtime injects
 * `structuredOutputInstruction` into the turn input and the App Server parses
 * and validates the final agent message when the turn completes.
 */

export type StructuredOutputMode = 'native' | 'validated'

/** True when the turn asks for a JSON-only final message. */
export function wantsStructuredOutput(
  options: Pick<TurnExecutionOptions, 'outputSchema' | 'outputJson'> | undefined
): boolean {
  return Boolean(options?.outputSchema || options?.outputJson)
}

/**
 * How `driverId` delivers a JSON-only turn, or null for a normal turn. Shared
 * by the Driver Router (inject or not) and the App Server (which `mode` to
 * report), so both sides agree.
 */
export function structuredOutputMode(
  driverId: string | undefined,
  options: Pick<TurnExecutionOptions, 'outputSchema' | 'outputJson'> | undefined
): StructuredOutputMode | null {
  if (!wantsStructuredOutput(options)) return null
  return driverId === 'codex' && options?.outputSchema && isStrictJsonSchema(options.outputSchema)
    ? 'native'
    : 'validated'
}

/**
 * Whether a schema fits OpenAI strict structured outputs, which Codex uses for
 * `outputSchema`: every object lists all its properties in `required` and sets
 * `additionalProperties: false`, and the root is an object. Other schemas
 * would be rejected by the API, so they run in validated mode instead.
 */
export function isStrictJsonSchema(schema: unknown): boolean {
  if (!isRecord(schema) || schema.type !== 'object') return false
  return strictNode(schema)
}

function strictNode(node: unknown): boolean {
  if (Array.isArray(node)) return node.every(strictNode)
  if (!isRecord(node)) return true
  if (node.type === 'object' || (Array.isArray(node.type) && node.type.includes('object')) || isRecord(node.properties)) {
    if (node.additionalProperties !== false) return false
    const properties = isRecord(node.properties) ? Object.keys(node.properties) : []
    const required = Array.isArray(node.required) ? node.required : []
    if (!properties.every((key) => required.includes(key))) return false
  }
  for (const [key, value] of Object.entries(node)) {
    if (key === 'enum' || key === 'const' || key === 'default' || key === 'examples') continue
    if (key === 'properties' || key === '$defs' || key === 'definitions') {
      if (isRecord(value) && !Object.values(value).every(strictNode)) return false
      continue
    }
    if (typeof value === 'object' && value !== null && !strictNode(value)) return false
  }
  return true
}

/** The instruction injected into a validated-mode turn. */
export function structuredOutputInstruction(schema?: object): string {
  const lines = [
    '<noop-output-format>',
    'When you finish, your final message must be ONLY a single JSON value: no prose before or after it and no code fences.',
    'Do the task normally first (use tools as needed); this applies only to your final message.',
  ]
  if (schema) {
    lines.push(
      'The JSON value must validate against this JSON Schema:',
      JSON.stringify(schema)
    )
  }
  lines.push('</noop-output-format>')
  return lines.join('\n')
}

export type ExtractJsonResult =
  | { ok: true; value: unknown; text: string }
  | { ok: false; error: string }

/**
 * Finds the JSON value in an agent message: bare JSON, a ```json fenced
 * block (the last one), or prose around one JSON object/array (the last
 * balanced top-level object/array that parses). `text` is the JSON source.
 */
export function extractJsonValue(text: string): ExtractJsonResult {
  const trimmed = text.trim()
  if (!trimmed) return { ok: false, error: 'The final message is empty.' }
  const bare = tryParse(trimmed)
  if (bare.ok) return { ok: true, value: bare.value, text: trimmed }

  const fences = [...trimmed.matchAll(/```[ \t]*(?:json|JSON)?[ \t]*\r?\n([\s\S]*?)\r?\n?```/g)]
  for (let i = fences.length - 1; i >= 0; i--) {
    const body = fences[i]![1]!.trim()
    const parsed = tryParse(body)
    if (parsed.ok) return { ok: true, value: parsed.value, text: body }
  }

  const candidates = topLevelJsonSpans(trimmed)
  for (let i = candidates.length - 1; i >= 0; i--) {
    const body = candidates[i]!
    const parsed = tryParse(body)
    if (parsed.ok) return { ok: true, value: parsed.value, text: body }
  }
  return {
    ok: false,
    error: `The final message is not valid JSON (${bare.error}).`,
  }
}

/** Balanced `{...}` / `[...]` spans at nesting depth 0, string-aware, in order. */
function topLevelJsonSpans(text: string): string[] {
  const spans: string[] = []
  let depth = 0
  let start = -1
  let inString = false
  let escaped = false
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!
    if (depth > 0 && inString) {
      if (escaped) escaped = false
      else if (ch === '\\') escaped = true
      else if (ch === '"') inString = false
      continue
    }
    if (depth > 0 && ch === '"') {
      inString = true
      continue
    }
    if (ch === '{' || ch === '[') {
      if (depth === 0) start = i
      depth++
    } else if ((ch === '}' || ch === ']') && depth > 0) {
      depth--
      if (depth === 0) spans.push(text.slice(start, i + 1))
    }
  }
  return spans
}

function tryParse(text: string): { ok: true; value: unknown } | { ok: false; error: string } {
  try {
    return { ok: true, value: JSON.parse(text) }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}

export type StructuredOutputValidation = { ok: true } | { ok: false; errors: string[] }

const validators = new Map<string, ValidateFunction | Error>()

/** Validates `value` against `schema` (draft-07, 2019-09 or 2020-12 by `$schema`). No schema = any JSON. */
export function validateStructuredOutput(
  value: unknown,
  schema?: object
): StructuredOutputValidation {
  if (!schema) return { ok: true }
  const validate = compiledValidator(schema)
  if (validate instanceof Error) {
    return { ok: false, errors: [`The output schema is invalid: ${validate.message}`] }
  }
  if (validate(value)) return { ok: true }
  return { ok: false, errors: (validate.errors ?? []).map(formatAjvError) }
}

function compiledValidator(schema: object): ValidateFunction | Error {
  const key = JSON.stringify(schema)
  const cached = validators.get(key)
  if (cached) return cached
  let compiled: ValidateFunction | Error
  try {
    const { $schema, ...rest } = schema as Record<string, unknown>
    const dialect = typeof $schema === 'string' ? $schema : ''
    const options = { strict: false, allErrors: true, validateSchema: false }
    const ajv = dialect.includes('2020-12')
      ? new Ajv2020(options)
      : dialect.includes('2019-09')
        ? new Ajv2019(options)
        : new Ajv(options)
    compiled = ajv.compile(rest)
  } catch (error) {
    compiled = error instanceof Error ? error : new Error(String(error))
  }
  validators.set(key, compiled)
  return compiled
}

function formatAjvError(error: ErrorObject): string {
  const at = error.instancePath || '(root)'
  if (error.keyword === 'additionalProperties') {
    return `${at}: unexpected property "${String(error.params.additionalProperty)}"`
  }
  if (error.keyword === 'enum') {
    return `${at}: must be one of ${JSON.stringify(error.params.allowedValues)}`
  }
  return `${at}: ${error.message ?? error.keyword}`
}

/** The follow-up prompt a caller (the CLI) sends for its one bounded repair turn. */
export function buildRepairPrompt(errors: string[], schema?: object): string {
  const lines = [
    `Your last message was not valid JSON${schema ? ' for the required schema' : ''}: ${errors.join('; ')}.`,
    'Reply with ONLY the corrected JSON value, no prose, no code fences.',
  ]
  if (schema) lines.push(`Required JSON Schema: ${JSON.stringify(schema)}`)
  return lines.join('\n')
}

export type TurnStructuredOutputResult = {
  mode: StructuredOutputMode
  ok: boolean
  value?: unknown
  errors?: string[]
  /** The JSON source text to show as the final message when ok. */
  text?: string
}

/** Parses and validates a JSON-only turn's final agent message. */
export function evaluateStructuredOutput(
  finalMessage: string | undefined,
  mode: StructuredOutputMode,
  schema?: object
): TurnStructuredOutputResult {
  if (finalMessage === undefined) {
    return { mode, ok: false, errors: ['The turn produced no final agent message.'] }
  }
  const extracted = extractJsonValue(finalMessage)
  if (!extracted.ok) return { mode, ok: false, errors: [extracted.error] }
  const validation = validateStructuredOutput(extracted.value, schema)
  if (!validation.ok) return { mode, ok: false, errors: validation.errors }
  return { mode, ok: true, value: extracted.value, text: extracted.text }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
