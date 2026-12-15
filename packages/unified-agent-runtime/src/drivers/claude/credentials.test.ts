import assert from 'node:assert/strict'
import test from 'node:test'
import { claudeEnvironment, resolveClaudeSessionEnvironment } from './credentials.ts'

test('claudeEnvironment injects an apiKey credential and strips host secrets', () => {
  const env = claudeEnvironment(
    {
      PATH: '/usr/bin',
      ANTHROPIC_API_KEY: 'sk-host-must-not-leak',
      ANTHROPIC_AUTH_TOKEN: 'host-token-must-not-leak',
      CLAUDE_CODE_OAUTH_TOKEN: 'host-oauth-must-not-leak',
      NOOP_CLAUDE_ACCOUNTS: 'must-not-leak',
    },
    { credential: { type: 'apiKey', apiKey: 'sk-account-key' }, claudeConfigDir: '/tmp/noop-claude-account' }
  )
  assert.equal(env.PATH, '/usr/bin')
  assert.equal(env.ANTHROPIC_API_KEY, 'sk-account-key')
  assert.equal(env.CLAUDE_CONFIG_DIR, '/tmp/noop-claude-account')
  assert.equal(env.ANTHROPIC_AUTH_TOKEN, undefined)
  assert.equal(env.CLAUDE_CODE_OAUTH_TOKEN, undefined)
  assert.equal(env.NOOP_CLAUDE_ACCOUNTS, undefined)
})

test('claudeEnvironment injects an oauth credential as CLAUDE_CODE_OAUTH_TOKEN, not an API key', () => {
  const env = claudeEnvironment(
    { PATH: '/usr/bin', ANTHROPIC_API_KEY: 'sk-host-must-not-leak' },
    { credential: { type: 'oauth', oauthToken: 'sk-ant-oat01-account-token' }, claudeConfigDir: '/tmp/noop-claude-account' }
  )
  assert.equal(env.CLAUDE_CODE_OAUTH_TOKEN, 'sk-ant-oat01-account-token')
  assert.equal(env.ANTHROPIC_API_KEY, undefined)
  assert.equal(env.CLAUDE_CONFIG_DIR, '/tmp/noop-claude-account')
})

test('claudeEnvironment keeps the local credential store separate from Noop transcripts', () => {
  const env = claudeEnvironment(
    {
      PATH: '/usr/bin',
      ANTHROPIC_API_KEY: 'sk-host-user-key',
      CLAUDE_CONFIG_DIR: '/Users/test/.claude-work',
      NOOP_CLAUDE_ACCOUNTS: 'must-not-leak',
    },
    { credential: { type: 'localCli' }, claudeConfigDir: '/Users/test/.claude' }
  )
  assert.equal(env.PATH, '/usr/bin')
  assert.equal(env.ANTHROPIC_API_KEY, 'sk-host-user-key')
  assert.equal(env.CLAUDE_CONFIG_DIR, '/Users/test/.claude')
  assert.equal(env.CLAUDE_SECURESTORAGE_CONFIG_DIR, '/Users/test/.claude-work')
  assert.equal(env.NOOP_CLAUDE_ACCOUNTS, undefined)
})

test('resolveClaudeSessionEnvironment does not let extra env re-inject localCli secrets', () => {
  const env = resolveClaudeSessionEnvironment(
    {
      PATH: '/usr/bin',
      HOME: '/Users/test',
    },
    {
      credential: { type: 'localCli' },
      claudeConfigDir: '/tmp/isolated-claude-home',
      extra: {
        CLAUDE_CONFIG_DIR: '/tmp/isolated-claude-home',
        CLAUDE_CODE_OAUTH_TOKEN: 'stale-oauth-must-not-leak',
        ANTHROPIC_API_KEY: 'stale-api-key-must-not-leak',
        PATH: '/opt/orchestration-bin:/usr/bin',
      },
    }
  )
  assert.equal(env.PATH, '/opt/orchestration-bin:/usr/bin')
  assert.equal(env.HOME, '/Users/test')
  assert.equal(env.CLAUDE_CONFIG_DIR, '/tmp/isolated-claude-home')
  assert.equal(env.CLAUDE_SECURESTORAGE_CONFIG_DIR, '')
  assert.equal(env.CLAUDE_CODE_OAUTH_TOKEN, undefined)
  assert.equal(env.ANTHROPIC_API_KEY, undefined)
})

test('resolveClaudeSessionEnvironment still injects managed oauth after stripping host keys', () => {
  const env = resolveClaudeSessionEnvironment(
    { CLAUDE_CODE_OAUTH_TOKEN: 'host-oauth-must-not-leak' },
    {
      credential: { type: 'oauth', oauthToken: 'sk-ant-oat01-account-token' },
      claudeConfigDir: '/tmp/noop-claude-account',
      extra: { CLAUDE_CONFIG_DIR: '/tmp/should-be-replaced' },
    }
  )
  assert.equal(env.CLAUDE_CODE_OAUTH_TOKEN, 'sk-ant-oat01-account-token')
  assert.equal(env.CLAUDE_CONFIG_DIR, '/tmp/noop-claude-account')
})
