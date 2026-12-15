import assert from 'node:assert/strict'
import test from 'node:test'
import { resolveCodexExecutionOptions } from './execution-options.ts'

const resolveWorkspace = () => '/tmp/ws'

test('Codex receives a strict outputSchema natively', async () => {
  const outputSchema = {
    type: 'object',
    properties: { verdict: { type: 'string', enum: ['pass', 'fail'] } },
    required: ['verdict'],
    additionalProperties: false,
  }
  const resolved = await resolveCodexExecutionOptions({ outputSchema }, { resolveWorkspace })
  assert.deepEqual(resolved.outputSchema, outputSchema)
})

test('Codex does not receive a non-strict outputSchema or outputJson (validated mode)', async () => {
  const loose = await resolveCodexExecutionOptions(
    { outputSchema: { type: 'object', properties: { verdict: { type: 'string' } } } },
    { resolveWorkspace }
  )
  assert.equal('outputSchema' in loose, false)
  const jsonOnly = await resolveCodexExecutionOptions({ outputJson: true }, { resolveWorkspace })
  assert.equal('outputSchema' in jsonOnly, false)
  assert.deepEqual(jsonOnly, { summary: 'none' })
})
