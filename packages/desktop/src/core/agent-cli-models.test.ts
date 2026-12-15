import assert from 'node:assert/strict'
import { mkdtemp, rm, utimes, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import {
  agentCliModelsCacheKey,
  DesktopAgentCliModels,
  parseAcpSessionModels,
  parseCursorModels,
  parseGrokModels,
  parseOpenCodeConfiguredModel,
  parseOpenCodeModels,
  parsePiRpcModels,
} from './agent-cli-models.ts'

// Trimmed real outputs of each CLI's list command (list only, no model turn).
test('parses the OpenCode verbose model list; the configured model is the default', () => {
  const stdout = [
    'github-copilot/claude-haiku-4.5',
    '{',
    '  "id": "claude-haiku-4.5",',
    '  "providerID": "github-copilot",',
    '  "name": "Claude Haiku 4.5 (latest)"',
    '}',
    'github-copilot/gpt-6-luna',
    '{',
    '  "id": "gpt-6-luna",',
    '  "name": "GPT-6 Luna"',
    '}',
    '',
  ].join('\n')
  assert.deepEqual(parseOpenCodeModels(stdout, 'github-copilot/gpt-6-luna'), [
    { id: 'github-copilot/claude-haiku-4.5', displayName: 'Claude Haiku 4.5 (latest)', isDefault: false },
    { id: 'github-copilot/gpt-6-luna', displayName: 'GPT-6 Luna', isDefault: true },
  ])
  // No configured model, or one that is not listed: OpenCode's own default leads.
  for (const configured of [null, 'openai/not-listed']) {
    assert.deepEqual(
      parseOpenCodeModels(stdout, configured).map((m) => [m.id, m.isDefault]),
      [
        ['', true],
        ['github-copilot/claude-haiku-4.5', false],
        ['github-copilot/gpt-6-luna', false],
      ]
    )
  }
  assert.equal(parseOpenCodeConfiguredModel('{"model":" openai/gpt-6-luna ","share":"disabled"}'), 'openai/gpt-6-luna')
  assert.equal(parseOpenCodeConfiguredModel('{"$schema":"https://opencode.ai/config.json"}'), null)
})

test('parses the Grok model list and its default marker', () => {
  const stdout = [
    'You are logged in with grok.com.',
    '',
    'Default model: grok-4.7',
    '',
    'Available models:',
    '  * grok-4.7 (default)',
    '  - grok-4.7-build-fast',
    '  - grok-4.6',
    '',
  ].join('\n')
  assert.deepEqual(
    parseGrokModels(stdout).map((m) => [m.id, m.isDefault]),
    [
      ['grok-4.7', true],
      ['grok-4.7-build-fast', false],
      ['grok-4.6', false],
    ]
  )
})

test('parses the Cursor model list, strips zero-width chars and the default marker', () => {
  const stdout = [
    'Available models',
    '',
    'auto - Auto (default)',
    'gpt-5.3-codex - Codex​ 5.3',
    '',
    'Tip: use --model <id> (or /model <id> in interactive mode) to switch.',
  ].join('\n')
  assert.deepEqual(parseCursorModels(stdout), [
    { id: 'auto', displayName: 'Auto', isDefault: true },
    { id: 'gpt-5.3-codex', displayName: 'Codex 5.3', isDefault: false },
  ])
})

test('parses Pi RPC models with the current model as the default; no login is empty', () => {
  const stdout = [
    JSON.stringify({
      id: 'noop-models',
      type: 'response',
      command: 'get_available_models',
      success: true,
      data: {
        models: [
          { id: 'claude-haiku-4.5', name: 'Claude Haiku 4.5', provider: 'github-copilot' },
          { id: 'gpt-6.1-sol', name: 'GPT-6.1 Sol', provider: 'github-copilot' },
        ],
      },
    }),
    JSON.stringify({
      id: 'noop-state',
      type: 'response',
      command: 'get_state',
      success: true,
      data: { model: { id: 'gpt-6.1-sol', provider: 'github-copilot' } },
    }),
    '',
  ].join('\n')
  assert.deepEqual(parsePiRpcModels(stdout), [
    { id: 'github-copilot/claude-haiku-4.5', displayName: 'Claude Haiku 4.5', isDefault: false },
    { id: 'github-copilot/gpt-6.1-sol', displayName: 'GPT-6.1 Sol', isDefault: true },
  ])
  const signedOut = [
    '{"id":"noop-models","type":"response","command":"get_available_models","success":true,"data":{"models":[]}}',
    '{"id":"noop-state","type":"response","command":"get_state","success":true,"data":{"model":{"id":"unknown","provider":"unknown"}}}',
    '',
  ].join('\n')
  assert.deepEqual(parsePiRpcModels(signedOut), [])
})

test('parses an ACP session/new model select; currentValue is the default', () => {
  // Trimmed from a recorded Copilot CLI 1.0.112 session/new result.
  const result = {
    sessionId: 's1',
    models: { availableModels: [{ modelId: 'stale', name: 'Stale' }], currentModelId: 'stale' },
    configOptions: [
      { type: 'select', id: 'mode', category: 'mode', currentValue: 'agent', options: [] },
      {
        type: 'select',
        id: 'model',
        category: 'model',
        currentValue: 'claude-sonnet-5.5',
        options: [
          { value: 'auto', name: 'Auto' },
          { value: 'claude-sonnet-5.5', name: 'Claude Sonnet 5.5' },
          { group: 'more', name: 'More', options: [{ value: 'gpt-6-luna', name: 'GPT-6 Luna' }] },
        ],
      },
    ],
  }
  assert.deepEqual(parseAcpSessionModels(result), [
    { id: 'auto', displayName: 'Auto', isDefault: false },
    { id: 'claude-sonnet-5.5', displayName: 'Claude Sonnet 5.5', isDefault: true },
    { id: 'gpt-6-luna', displayName: 'GPT-6 Luna', isDefault: false },
  ])
  assert.deepEqual(
    parseAcpSessionModels({
      models: {
        availableModels: [{ modelId: 'copilot:a', name: 'A' }, { modelId: 'anthropic:b', name: 'B' }],
        currentModelId: 'anthropic:b',
      },
    }).map((m) => [m.id, m.isDefault]),
    [
      ['copilot:a', false],
      ['anthropic:b', true],
    ]
  )
})

test('re-reads a lane only when its cache key changes (file stats, env names)', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'noop-cli-models-test-'))
  try {
    const authFile = path.join(dir, 'auth.json')
    await writeFile(authFile, '{}')
    let reads = 0
    let notify: () => void = () => undefined
    const models = new DesktopAgentCliModels({
      onChange: () => notify(),
      readers: {
        grok: async () => {
          reads++
          return [{ id: 'grok-4.7', displayName: 'grok-4.7', isDefault: true }]
        },
      } as never,
    })
    const refresh = async (env: NodeJS.ProcessEnv = {}) => {
      const cacheKey = await agentCliModelsCacheKey({
        parts: ['grok'],
        env,
        envNames: ['XAI_API_KEY'],
        files: [authFile],
      })
      const changed = new Promise<void>((resolve) => (notify = resolve))
      models.refresh([{ id: 'grok', agentId: 'grok', binaryPath: '/bin/grok', env, cacheKey }])
      await Promise.race([changed, new Promise((resolve) => setTimeout(resolve, 50))])
    }
    await refresh()
    await refresh()
    assert.equal(reads, 1, 'unchanged key does not re-read')
    await utimes(authFile, new Date(), new Date(Date.now() + 5_000))
    await refresh()
    assert.equal(reads, 2, 'touching a fingerprinted file re-reads')
    await refresh({ XAI_API_KEY: 'value-is-not-part-of-the-key' })
    assert.equal(reads, 3, 'a provider key appearing re-reads')
    assert.equal(models.get('grok')?.models[0]?.id, 'grok-4.7')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
