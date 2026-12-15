import assert from 'node:assert/strict'
import test from 'node:test'
import { parseCodexAccountLanes } from './codex-account-lanes.ts'

test('parses mixed Codex profile lanes without leaking unknown env keys', () => {
  const lanes = parseCodexAccountLanes(
    JSON.stringify([
      {
        accountRef: 'acct-chatgpt-1',
        home: '/tmp/chatgpt',
        kind: 'chatgpt',
        env: { COPILOT_GITHUB_TOKEN: 'must-not-copy' },
        configOverrides: ['plugins.x.enabled=false'],
      },
      {
        accountRef: 'acct-openai-key',
        home: '/tmp/byok',
        kind: 'byok',
        env: { OPENAI_API_KEY: 'sk-proj-testkey' },
      },
    ])
  )
  assert.equal(lanes[0]?.kind, 'chatgpt')
  assert.equal(lanes[0]?.env, undefined)
  assert.deepEqual(lanes[0]?.configOverrides, ['plugins.x.enabled=false'])
  assert.deepEqual(lanes[1]?.env, { OPENAI_API_KEY: 'sk-proj-testkey' })
})
