import assert from 'node:assert/strict'
import test from 'node:test'

import {
  buildRepairPrompt,
  evaluateStructuredOutput,
  extractJsonValue,
  isStrictJsonSchema,
  structuredOutputInstruction,
  structuredOutputMode,
  validateStructuredOutput,
} from './structured-output.js'

const strictSchema = {
  type: 'object',
  properties: { title: { type: 'string' }, tags: { type: 'array', items: { type: 'string' } } },
  required: ['title', 'tags'],
  additionalProperties: false,
}

test('extractJsonValue accepts bare JSON and keeps the original text', () => {
  assert.deepEqual(extractJsonValue('  {"a": 1}\n'), { ok: true, value: { a: 1 }, text: '{"a": 1}' })
  assert.deepEqual(extractJsonValue('[1,2]'), { ok: true, value: [1, 2], text: '[1,2]' })
  assert.deepEqual(extractJsonValue('42'), { ok: true, value: 42, text: '42' })
})

test('extractJsonValue reads a ```json fenced block, the last one when several', () => {
  const result = extractJsonValue('Draft:\n```json\n{"a":1}\n```\nFinal:\n```json\n{"a":2}\n```\nDone.')
  assert.deepEqual(result, { ok: true, value: { a: 2 }, text: '{"a":2}' })
  assert.deepEqual(extractJsonValue('```\n[true]\n```'), { ok: true, value: [true], text: '[true]' })
})

test('extractJsonValue picks the last balanced top-level JSON in prose', () => {
  const result = extractJsonValue('First {"a":1} then the answer: {"b": "x}{", "c": [1, {"d": 2}]} ok?')
  assert.deepEqual(result, { ok: true, value: { b: 'x}{', c: [1, { d: 2 }] }, text: '{"b": "x}{", "c": [1, {"d": 2}]}' })
  assert.deepEqual(extractJsonValue('The list is [1, 2, 3].'), { ok: true, value: [1, 2, 3], text: '[1, 2, 3]' })
  // A later unparsable brace span is skipped for the last valid one.
  assert.deepEqual(extractJsonValue('{"a":1} and {not json}'), { ok: true, value: { a: 1 }, text: '{"a":1}' })
})

test('extractJsonValue reports invalid and empty messages', () => {
  const invalid = extractJsonValue('I could not finish the task.')
  assert.equal(invalid.ok, false)
  assert.match(invalid.ok ? '' : invalid.error, /not valid JSON/)
  assert.deepEqual(extractJsonValue('   '), { ok: false, error: 'The final message is empty.' })
})

test('validateStructuredOutput returns readable errors', () => {
  assert.deepEqual(validateStructuredOutput({ title: 'x', tags: [] }, strictSchema), { ok: true })
  const result = validateStructuredOutput({ title: 3, extra: true }, strictSchema)
  assert.equal(result.ok, false)
  const errors = result.ok ? [] : result.errors
  assert.ok(errors.includes("(root): must have required property 'tags'"), errors.join('\n'))
  assert.ok(errors.includes('/title: must be string'), errors.join('\n'))
  assert.ok(errors.includes('(root): unexpected property "extra"'), errors.join('\n'))
  assert.deepEqual(validateStructuredOutput('anything'), { ok: true })
})

test('validateStructuredOutput tolerates 2020-12 schemas and unknown keywords', () => {
  const schema = {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    type: 'object',
    properties: { items: { type: 'array', prefixItems: [{ type: 'number' }] } },
    'x-custom': true,
  }
  assert.deepEqual(validateStructuredOutput({ items: [1] }, schema), { ok: true })
  assert.equal(validateStructuredOutput({ items: ['a'] }, schema).ok, false)
})

test('validateStructuredOutput reports an invalid schema instead of throwing', () => {
  const result = validateStructuredOutput({}, { type: 'object', properties: { a: { $ref: '#/nope' } } })
  assert.equal(result.ok, false)
  assert.match(result.ok ? '' : result.errors[0]!, /output schema is invalid/)
})

test('isStrictJsonSchema follows OpenAI strict mode rules', () => {
  assert.equal(isStrictJsonSchema(strictSchema), true)
  assert.equal(isStrictJsonSchema({ type: 'object', properties: { a: { type: 'string' } } }), false)
  assert.equal(
    isStrictJsonSchema({ type: 'object', properties: { a: { type: 'string' } }, required: [], additionalProperties: false }),
    false
  )
  assert.equal(
    isStrictJsonSchema({
      ...strictSchema,
      properties: { ...strictSchema.properties, nested: { type: 'object', properties: { b: { type: 'number' } }, required: ['b'] } },
      required: [...strictSchema.required, 'nested'],
    }),
    false
  )
  assert.equal(isStrictJsonSchema({ type: 'array', items: { type: 'string' } }), false)
})

test('structuredOutputMode is native only for Codex with a strict schema', () => {
  assert.equal(structuredOutputMode('codex', {}), null)
  assert.equal(structuredOutputMode('claude', undefined), null)
  assert.equal(structuredOutputMode('codex', { outputSchema: strictSchema }), 'native')
  assert.equal(structuredOutputMode('codex', { outputSchema: { type: 'object' } }), 'validated')
  assert.equal(structuredOutputMode('codex', { outputJson: true }), 'validated')
  assert.equal(structuredOutputMode('claude', { outputSchema: strictSchema }), 'validated')
  assert.equal(structuredOutputMode('opencode', { outputJson: true }), 'validated')
})

test('instruction and repair prompts carry the schema', () => {
  assert.match(structuredOutputInstruction(), /ONLY a single JSON value/)
  assert.doesNotMatch(structuredOutputInstruction(), /JSON Schema/)
  assert.ok(structuredOutputInstruction(strictSchema).includes(JSON.stringify(strictSchema)))
  const repair = buildRepairPrompt(['/title: must be string'], strictSchema)
  assert.match(repair, /^Your last message was not valid JSON for the required schema: \/title: must be string\./)
  assert.match(repair, /Reply with ONLY the corrected JSON value, no prose, no code fences\./)
})

test('evaluateStructuredOutput combines extraction and validation', () => {
  assert.deepEqual(evaluateStructuredOutput('Sure:\n```json\n{"title":"t","tags":[]}\n```', 'validated', strictSchema), {
    mode: 'validated',
    ok: true,
    value: { title: 't', tags: [] },
    text: '{"title":"t","tags":[]}',
  })
  assert.deepEqual(evaluateStructuredOutput('nope', 'native').ok, false)
  assert.deepEqual(evaluateStructuredOutput(undefined, 'validated'), {
    mode: 'validated',
    ok: false,
    errors: ['The turn produced no final agent message.'],
  })
  const failed = evaluateStructuredOutput('{"title":1,"tags":[]}', 'validated', strictSchema)
  assert.deepEqual(failed, { mode: 'validated', ok: false, errors: ['/title: must be string'] })
})
