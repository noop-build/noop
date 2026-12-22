import assert from 'node:assert/strict'
import test from 'node:test'
import {
  codexAccountBadge,
  compareCodexModels,
  codexPlanTierLabel,
  codexProfileKindLabel,
  codexProfileLabel,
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

test('model order ranks Astra, Sol, Terra and Luna in the current catalog', () => {
  const models = [
    { model: 'gpt-6.1-terra', displayName: 'GPT-6.1-Terra' },
    { model: 'gpt-6-luna', displayName: 'GPT-6-Luna' },
    { model: 'gpt-6.3-astra', displayName: 'GPT-6.3-Astra' },
    { model: 'gpt-6.2-sol', displayName: 'GPT-6.2-Sol' },
  ]
  assert.equal(topCodexModelName(models), 'GPT-6.3-Astra')
  assert.deepEqual(
    [...models].sort(compareCodexModels).map((model) => model.displayName),
    ['GPT-6.3-Astra', 'GPT-6.2-Sol', 'GPT-6.1-Terra', 'GPT-6-Luna']
  )
})

test('plan labels hide internal ChatGPT plan slugs', () => {
  assert.equal(codexPlanTierLabel('prolite'), 'Pro 5x')
  assert.equal(codexPlanTierLabel('pro'), 'Pro 20x')
})
