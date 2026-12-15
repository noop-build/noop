import assert from 'node:assert/strict'
import test from 'node:test'
import { createClaudeModelLister } from './claude-lister.ts'
import { createCodexModelLister } from './codex-lister.ts'
import { ModelCatalogService } from './service.ts'

test('codex lister maps model/list rows per account with efforts and modalities', async () => {
  const lister = createCodexModelLister({
    accounts: () => ['acct-local-codex'],
    models: () => [
      {
        id: 'gpt-6.1-terra',
        model: 'gpt-6.1-terra',
        displayName: 'GPT-6.1 Terra',
        hidden: false,
        isDefault: true,
        reasoningEfforts: ['low', 'high'],
        inputModalities: ['text', 'image'],
      },
      { id: 'old', model: 'old', displayName: 'Old', hidden: true, isDefault: false },
      { id: 'plain', model: 'plain', displayName: 'Plain', hidden: false, isDefault: false },
    ],
  })
  const models = await lister.list({ accountRef: 'acct-local-codex' })
  assert.deepEqual(models, [
    {
      id: 'codex/openai/gpt-6.1-terra',
      harness: 'codex',
      provider: 'openai',
      model: 'gpt-6.1-terra',
      displayName: 'GPT-6.1 Terra',
      capabilities: { reasoning: true, reasoningEfforts: ['low', 'high'], images: true },
      source: 'api',
      isDefault: true,
      accountRef: 'acct-local-codex',
    },
    {
      id: 'codex/openai/plain',
      harness: 'codex',
      provider: 'openai',
      model: 'plain',
      displayName: 'Plain',
      capabilities: {},
      source: 'api',
      accountRef: 'acct-local-codex',
    },
  ])
})

test('codex lister surfaces why an account has no list', async () => {
  const lister = createCodexModelLister({
    accounts: () => ['a'],
    models: () => [],
    unavailableReason: () => 'Codex account needs to sign in again.',
  })
  await assert.rejects(lister.list({ accountRef: 'a' }), /sign in again/)
  await assert.rejects(lister.list({}), /per account/)
})

test('claude lister maps CLI rows, marks the default row and nudges a re-read', async () => {
  const refreshed: string[] = []
  const lister = createClaudeModelLister({
    accounts: () => ['claude-local-cli'],
    models: () => [
      { value: 'default', resolvedModel: 'claude-opus-5-5', displayName: 'Default (recommended)', description: '', supportsEffort: true, supportedEffortLevels: ['low', 'high', 'max'] },
      { value: 'sonnet', resolvedModel: 'claude-sonnet-5-5', displayName: 'Sonnet', description: '' },
    ],
    modelsError: () => null,
    refresh: (ref) => refreshed.push(ref),
    settingsPaths: (ref) => [`/home/${ref}/settings.json`],
  })
  const models = await lister.list({ accountRef: 'claude-local-cli' })
  assert.deepEqual(refreshed, ['claude-local-cli'])
  assert.deepEqual(models[0], {
    id: 'claude/anthropic/default',
    harness: 'claude',
    provider: 'anthropic',
    model: 'default',
    displayName: 'Default (recommended)',
    capabilities: { reasoning: true, reasoningEfforts: ['low', 'high', 'max'] },
    source: 'cli',
    isDefault: true,
    accountRef: 'claude-local-cli',
  })
  assert.equal(models[1]!.isDefault, undefined)
  assert.deepEqual(models[1]!.capabilities, {})
  assert.deepEqual(await lister.watchPaths!({ accountRef: 'x' }), ['/home/x/settings.json'])
})

test('claude lister reports the read error when an account has no models', async () => {
  const lister = createClaudeModelLister({
    accounts: () => ['a'],
    models: () => [],
    modelsError: () => 'Claude Code CLI was not found.',
  })
  await assert.rejects(lister.list({ accountRef: 'a' }), /not found/)
})

test('per-account codex entries flow through the catalog', async () => {
  const catalog = new ModelCatalogService()
  const accounts = ['acct-1', 'acct-2']
  const source = {
    accounts: () => accounts,
    models: (ref: string) => [
      { id: `m-${ref}`, model: `m-${ref}`, displayName: ref, hidden: false, isDefault: true },
    ],
  }
  catalog.register(createCodexModelLister(source), { accounts: source.accounts })
  await catalog.refresh({ harness: 'codex' })
  const result = catalog.list({ harness: 'codex' })
  assert.deepEqual(
    result.entries.map((entry) => [entry.accountRef, entry.status, entry.models[0]!.id]),
    [
      ['acct-1', 'ready', 'codex/openai/m-acct-1'],
      ['acct-2', 'ready', 'codex/openai/m-acct-2'],
    ]
  )
})
