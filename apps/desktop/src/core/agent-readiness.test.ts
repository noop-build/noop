import assert from 'node:assert/strict'
import test from 'node:test'
import { checkAgentReadiness, lastOutputLine, type AgentReadinessDeps } from './agent-readiness'

function deps(overrides: Partial<AgentReadinessDeps> = {}): AgentReadinessDeps {
  return {
    executablePath: '/bin/cursor-agent',
    env: {},
    homePath: '/home/test',
    runCommand: async () => ({
      exitCode: 0,
      stdout: JSON.stringify({ status: 'unauthenticated', isAuthenticated: false, message: 'Not logged in' }),
      stderr: '',
    }),
    readTextFile: async () => null,
    fetchStatus: async () => 200,
    noopAccountSignedIn: async () => false,
    ...overrides,
  }
}

test('a signed-in status command makes the agent ready', async () => {
  const calls: Array<{ file: string; args: readonly string[]; timeoutMs: number }> = []
  const result = await checkAgentReadiness(
    'cursor',
    deps({
      runCommand: async (file, args, options) => {
        calls.push({ file, args, timeoutMs: options.timeoutMs })
        return { exitCode: 0, stdout: JSON.stringify({ isAuthenticated: true }), stderr: '' }
      },
    })
  )
  assert.deepEqual(result, { state: 'ready', auth: 'signed-in' })
  assert.deepEqual(calls, [
    { file: '/bin/cursor-agent', args: ['status', '--format', 'json'], timeoutMs: 10_000 },
  ])
})

test('not signed in but the key is in the spawn env: ready', async () => {
  assert.deepEqual(await checkAgentReadiness('cursor', deps({ env: { CURSOR_API_KEY: 'key' } })), {
    state: 'ready',
    auth: 'api-key',
  })
})

test('a key the harness rejects is not ready; a key it accepts is ready', async () => {
  const status = JSON.stringify({ isAuthenticated: false })
  const withModels = (models: { exitCode: number; stdout: string; stderr: string }) =>
    deps({
      env: { CURSOR_API_KEY: 'key' },
      runCommand: async (_file, args) =>
        args[0] === 'models' ? models : { exitCode: 0, stdout: status, stderr: '' },
    })
  assert.deepEqual(
    await checkAgentReadiness(
      'cursor',
      withModels({ exitCode: 1, stdout: '', stderr: 'Warning: The provided API key is invalid.' })
    ),
    {
      state: 'not-ready',
      auth: 'key-rejected',
      reason: 'Cursor Agent: not signed in and CURSOR_API_KEY was rejected (invalid or expired)',
      fixes: [{ kind: 'login' }, { kind: 'api-key', envName: 'CURSOR_API_KEY' }],
    }
  )
  assert.deepEqual(
    await checkAgentReadiness('cursor', withModels({ exitCode: 0, stdout: 'Available models', stderr: '' })),
    { state: 'ready', auth: 'api-key' }
  )
})

test('a rejected key in the env makes a signed-in agent not ready', async () => {
  const result = await checkAgentReadiness(
    'cursor',
    deps({
      env: { CURSOR_API_KEY: 'bad' },
      runCommand: async (_file, args) =>
        args[0] === 'models'
          ? { exitCode: 1, stdout: '', stderr: 'The provided API key is invalid.' }
          : { exitCode: 0, stdout: JSON.stringify({ isAuthenticated: true }), stderr: '' },
    })
  )
  assert.deepEqual(result, {
    state: 'not-ready',
    auth: 'key-rejected',
    reason: 'Cursor Agent: CURSOR_API_KEY was rejected (invalid or expired)',
    fixes: [{ kind: 'api-key', envName: 'CURSOR_API_KEY' }],
  })
})

test('a key the provider rejects is not ready; an unreachable provider leaves it accepted', async () => {
  const requests: string[] = []
  const rejected = deps({
    env: { XAI_API_KEY: 'bad' },
    fetchStatus: async (url) => {
      requests.push(url)
      return 400
    },
  })
  assert.deepEqual(await checkAgentReadiness('grok', rejected), {
    state: 'not-ready',
    auth: 'key-rejected',
    reason: 'Grok CLI: not signed in and XAI_API_KEY was rejected (invalid or expired)',
    fixes: [{ kind: 'login' }, { kind: 'api-key', envName: 'XAI_API_KEY' }],
  })
  assert.deepEqual(requests, ['https://api.x.ai/v1/models'])
  const offline = {
    ...rejected,
    fetchStatus: async () => {
      throw new Error('offline')
    },
  }
  assert.deepEqual(await checkAgentReadiness('grok', offline), { state: 'ready', auth: 'api-key' })
})

test('a key is not probed when the harness is pointed at another endpoint', async () => {
  const result = await checkAgentReadiness(
    'claude',
    deps({
      env: { ANTHROPIC_API_KEY: 'key', ANTHROPIC_BASE_URL: 'https://proxy.example' },
      fetchStatus: async () => 401,
    })
  )
  assert.deepEqual(result, { state: 'ready', auth: 'api-key' })
})

test('Grok is signed in with a refresh token or an unexpired key, not with an expired one', async () => {
  const grok = (entry: Record<string, unknown>) =>
    checkAgentReadiness('grok', deps({ readTextFile: async () => JSON.stringify({ issuer: entry }) }))
  assert.deepEqual(await grok({ key: 'k', expires_at: '2000-01-01T00:00:00Z', refresh_token: 'r' }), {
    state: 'ready',
    auth: 'signed-in',
  })
  assert.deepEqual(await grok({ key: 'k', expires_at: '2999-01-01T00:00:00Z' }), {
    state: 'ready',
    auth: 'signed-in',
  })
  assert.equal((await grok({ key: 'k', expires_at: '2000-01-01T00:00:00Z' })).state, 'not-ready')
})

test('neither signed in nor a key: not ready with sign-in and API key fixes', async () => {
  assert.deepEqual(await checkAgentReadiness('cursor', deps()), {
    state: 'not-ready',
    auth: 'signed-out',
    reason: 'Cursor Agent: not signed in and no CURSOR_API_KEY found',
    fixes: [{ kind: 'login' }, { kind: 'api-key', envName: 'CURSOR_API_KEY' }],
  })
})

test('a status command that times out falls through to the key check', async () => {
  const timedOut = deps({
    runCommand: async () => {
      throw new Error('timed out')
    },
  })
  assert.deepEqual(await checkAgentReadiness('cursor', timedOut), {
    state: 'not-ready',
    auth: 'unconfirmed',
    reason: 'Cursor Agent: could not confirm sign-in and no CURSOR_API_KEY found',
    fixes: [{ kind: 'login' }, { kind: 'api-key', envName: 'CURSOR_API_KEY' }],
  })
  assert.deepEqual(
    await checkAgentReadiness('cursor', { ...timedOut, env: { CURSOR_API_KEY: 'key' } }),
    { state: 'ready', auth: 'api-key' }
  )
})

test('a key-only harness reports the missing key', async () => {
  const table = { gemini: { apiKeyEnv: ['GEMINI_API_KEY', 'GOOGLE_API_KEY'] } }
  assert.deepEqual(await checkAgentReadiness('gemini', deps(), table), {
    state: 'not-ready',
    auth: 'signed-out',
    reason: 'Gemini CLI: no GEMINI_API_KEY or GOOGLE_API_KEY found',
    fixes: [
      { kind: 'api-key', envName: 'GEMINI_API_KEY' },
      { kind: 'api-key', envName: 'GOOGLE_API_KEY' },
    ],
  })
  assert.deepEqual(
    await checkAgentReadiness('gemini', deps({ env: { GOOGLE_API_KEY: 'key' } }), table),
    { state: 'ready', auth: 'api-key' }
  )
})

test('a harness with no verified check is unknown', async () => {
  assert.deepEqual(await checkAgentReadiness('aider', deps()), { state: 'unknown', auth: 'unknown' })
  assert.deepEqual(await checkAgentReadiness('not-a-harness', deps()), {
    state: 'unknown',
    auth: 'unknown',
  })
})

test('auth: signed in wins over a present key; a Noop account that cannot tell is unknown', async () => {
  const signedIn = deps({
    env: { ANTHROPIC_API_KEY: 'key' },
    noopAccountSignedIn: async () => true,
  })
  assert.equal((await checkAgentReadiness('claude', signedIn)).auth, 'signed-in')
  assert.deepEqual(await checkAgentReadiness('codex', deps({ noopAccountSignedIn: async () => null })), {
    state: 'unknown',
    auth: 'unknown',
  })
})

test('lastOutputLine returns the last non-empty line without ANSI codes', () => {
  assert.equal(
    lastOutputLine('Opening browser...\n\u001b[31mCouldn\'t log in: access_denied\u001b[0m\n\n'),
    "Couldn't log in: access_denied"
  )
  assert.equal(lastOutputLine('  \r\n'), null)
  assert.equal(lastOutputLine('x'.repeat(300))?.length, 200)
})
