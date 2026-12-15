import assert from 'node:assert/strict'
import test from 'node:test'
import {
  codexAccountBadge,
  compareCodexModels,
  codexPlanTierLabel,
  codexProfileKindLabel,
  codexProfileLabel,
  defaultLunaCodexModel,
  filterLunaOrBelowCodexModels,
  topCodexModelName,
} from './codex-profile-copy.ts'

test('profile labels distinguish Noop, BYOK, and ChatGPT', () => {
  assert.equal(codexProfileKindLabel('noop'), 'Noop')
  assert.equal(codexProfileKindLabel('byok'), 'OpenAI API key')
  assert.equal(codexProfileKindLabel('chatgpt'), 'ChatGPT')
  assert.equal(
    codexProfileLabel({
      kind: 'noop',
      email: 'ada@noop.build',
      accountRef: 'acct-noop-hosted',
    }),
    'Noop · ada@noop.build'
  )
  assert.equal(
    codexProfileLabel({
      kind: 'byok',
      email: null,
      accountRef: 'acct-openai-key',
    }),
    'Codex · OpenAI API key'
  )
  assert.equal(
    codexProfileLabel({
      kind: 'chatgpt',
      planType: 'free',
      email: 'ada@openai.com',
      accountRef: 'acct-chatgpt-1',
    }),
    'Codex · ChatGPT Free · ada@openai.com'
  )
  assert.equal(
    codexProfileLabel({
      kind: 'chatgpt',
      planType: 'prolite',
      email: 'ada@openai.com',
      accountRef: 'acct-chatgpt-1',
    }),
    'Codex · ChatGPT Pro 5x · ada@openai.com'
  )
})

test('account badge maps plan types and non-ChatGPT kinds to a tier + label', () => {
  assert.deepEqual(codexAccountBadge({ kind: 'chatgpt', planType: 'free' }), {
    tier: 'free',
    label: 'Free',
  })
  assert.deepEqual(codexAccountBadge({ kind: 'chatgpt', planType: 'chatgpt-plus' }), {
    tier: 'plus',
    label: 'Plus',
  })
  assert.deepEqual(codexAccountBadge({ kind: 'chatgpt', planType: 'Pro' }), {
    tier: 'pro',
    label: 'Pro 20x',
  })
  assert.deepEqual(codexAccountBadge({ kind: 'chatgpt', planType: 'prolite' }), {
    tier: 'prolite',
    label: 'Pro 5x',
  })
  assert.deepEqual(codexAccountBadge({ kind: 'chatgpt', planType: null }), {
    tier: 'unknown',
    label: 'Unknown',
  })
  assert.deepEqual(codexAccountBadge({ kind: 'noop', planType: null }), {
    tier: 'noop',
    label: 'Noop',
  })
  assert.deepEqual(codexAccountBadge({ kind: 'byok', planType: null }), {
    tier: 'byok',
    label: 'API key',
  })
})

test('model order puts GPT-6 Astra, Sol, and Luna ahead of GPT-5.6', () => {
  const models = [
    { model: 'gpt-5.6-terra', displayName: 'GPT-5.6-Terra' },
    { model: 'gpt-6-luna', displayName: 'GPT-6-Luna' },
    { model: 'gpt-5.6-sol', displayName: 'GPT-5.6-Sol' },
    { model: 'gpt-6-astra', displayName: 'GPT-6-Astra' },
    { model: 'gpt-6-sol', displayName: 'GPT-6-Sol' },
  ]
  assert.equal(topCodexModelName(models), 'GPT-6-Astra')
  assert.deepEqual(
    [...models].sort(compareCodexModels).map((model) => model.displayName),
    ['GPT-6-Astra', 'GPT-6-Sol', 'GPT-6-Luna', 'GPT-5.6-Sol', 'GPT-5.6-Terra']
  )
})

test('plan labels hide internal ChatGPT plan slugs', () => {
  assert.equal(codexPlanTierLabel('prolite'), 'Pro 5x')
  assert.equal(codexPlanTierLabel('pro'), 'Pro 20x')
})

test('Luna model budget filter excludes Astra, Sol, and Terra and defaults to GPT-6-Luna', () => {
  const models = [
    { id: 'gpt-6-astra', model: 'gpt-6-astra', displayName: 'GPT-6-Astra', isDefault: true },
    { id: 'gpt-6-sol', model: 'gpt-6-sol', displayName: 'GPT-6-Sol', isDefault: false },
    { id: 'gpt-6-luna', model: 'gpt-6-luna', displayName: 'GPT-6-Luna', isDefault: false },
    { id: 'gpt-5.6-terra', model: 'gpt-5.6-terra', displayName: 'GPT-5.6-Terra', isDefault: false },
    { id: 'gpt-5.6-luna', model: 'gpt-5.6-luna', displayName: 'GPT-5.6-Luna', isDefault: false },
  ]
  const filtered = filterLunaOrBelowCodexModels(models)
  assert.deepEqual(
    filtered.map((m) => m.id),
    ['gpt-6-luna', 'gpt-5.6-luna']
  )
  assert.equal(defaultLunaCodexModel(models)?.id, 'gpt-6-luna')
})
