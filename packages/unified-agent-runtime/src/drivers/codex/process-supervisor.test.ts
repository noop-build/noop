import assert from 'node:assert/strict'
import test from 'node:test'
import { sanitizeCodexEnvironment } from './process-supervisor.ts'

test('Codex child env keeps the user host provider keys and applies the lane overlay last', () => {
  const env = sanitizeCodexEnvironment({
    PATH: '/usr/bin',
    OPENAI_API_KEY: 'sk-host-user-key',
    OPENROUTER_API_KEY: 'sk-or-host-user-key',
    COPILOT_GITHUB_TOKEN: 'noop-injected-copilot-token',
    NOOP_RUNTIME_SECRET: 'runtime-internal',
  })
  assert.equal(env.PATH, '/usr/bin')
  assert.equal(env.OPENAI_API_KEY, 'sk-host-user-key')
  assert.equal(env.OPENROUTER_API_KEY, 'sk-or-host-user-key')
  assert.equal(env.COPILOT_GITHUB_TOKEN, undefined)
  assert.equal(env.NOOP_RUNTIME_SECRET, undefined)

  const byokLane = sanitizeCodexEnvironment(
    { PATH: '/usr/bin', OPENAI_API_KEY: 'sk-host-user-key' },
    { OPENAI_API_KEY: 'sk-profile-key' }
  )
  assert.equal(byokLane.OPENAI_API_KEY, 'sk-profile-key')
})
