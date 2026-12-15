import assert from 'node:assert/strict'
import test from 'node:test'
import type {
  HarnessModel,
  HarnessModelCatalogEntry,
} from '@noop-build/agent-runtime-contracts'
import { getHarnessModelChoices, resolveAccountModelRef } from './catalog'
import { deriveContextUsageSummary } from './composer-model'
import {
  buildHarnessModelIndex,
  canonicalIdForModelRef,
  catalogAgentModels,
  findCatalogModel,
  formatModelTokenCount,
  groupModelChoicesByProvider,
  mergeAgentModels,
  modelCapabilityBadges,
  modelRefFromCanonicalId,
  toComposerModelChoices,
} from './harness-model-catalog'

function model(
  harness: string,
  provider: string,
  native: string,
  extra: Partial<HarnessModel> = {}
): HarnessModel {
  return {
    id: `${harness}/${provider}/${native}`,
    harness,
    provider,
    model: native,
    displayName: native,
    capabilities: {},
    source: 'cli',
    ...extra,
  }
}

const ENTRIES: HarnessModelCatalogEntry[] = [
  {
    harness: 'opencode',
    status: 'ready',
    models: [
      model('opencode', 'sub2api', 'sub2api/gpt-6-luna', {
        isDefault: true,
        capabilities: { reasoning: true, contextWindow: 400_000, maxOutput: 128_000 },
      }),
      model('opencode', 'github-copilot', 'github-copilot/claude-sonnet-5-5', {
        capabilities: { images: true, tools: true, contextWindow: 200_000 },
      }),
    ],
  },
  {
    harness: 'aider',
    status: 'ready',
    models: [
      model('aider', 'aider', 'default', {
        displayName: 'Default',
        source: 'static',
        isDefault: true,
      }),
    ],
  },
  {
    harness: 'codex',
    accountRef: 'codex:noop',
    status: 'ready',
    models: [model('codex', 'openai', 'gpt-6-luna', { capabilities: { contextWindow: 272_000 } })],
  },
  { harness: 'grok', status: 'loading', models: [] },
  { harness: 'cursor', status: 'error', models: [], error: 'not logged in' },
]

test('catalogAgentModels keys rows by the native id and maps the static Default row to the no-model ref', () => {
  const lists = catalogAgentModels(ENTRIES)
  assert.deepEqual(Object.keys(lists).sort(), ['aider', 'opencode'])
  assert.deepEqual(lists.opencode, [
    { id: 'sub2api/gpt-6-luna', displayName: 'sub2api/gpt-6-luna', isDefault: true },
    {
      id: 'github-copilot/claude-sonnet-5-5',
      displayName: 'github-copilot/claude-sonnet-5-5',
      isDefault: false,
    },
  ])
  assert.deepEqual(lists.aider, [{ id: '', displayName: 'Default', isDefault: true }])
})

test("OpenCode's own default row (source cli) maps to the existing empty ref", () => {
  const lists = catalogAgentModels([
    {
      harness: 'opencode',
      status: 'ready',
      models: [
        model('opencode', 'opencode', 'default', { displayName: 'OpenCode default', isDefault: true }),
        model('opencode', 'sub2api', 'sub2api/default'),
      ],
    },
  ])
  assert.deepEqual(lists.opencode?.map((row) => row.id), ['', 'sub2api/default'])
})

test('catalogAgentModels prefers the account-less entry of a harness', () => {
  const lists = catalogAgentModels([
    { harness: 'copilot', accountRef: 'copilot:a', status: 'ready', models: [model('copilot', 'github-copilot', 'a')] },
    { harness: 'copilot', status: 'ready', models: [model('copilot', 'github-copilot', 'b')] },
  ])
  assert.deepEqual(lists.copilot?.map((row) => row.id), ['b'])
})

test('mergeAgentModels lets catalog lists win and keeps snapshot lists for the rest', () => {
  const snapshot = {
    opencode: [{ id: 'old', displayName: 'old', isDefault: true }],
    pi: [{ id: 'pi-model', displayName: 'pi', isDefault: true }],
  }
  const merged = mergeAgentModels(snapshot, {
    opencode: [{ id: 'new', displayName: 'new', isDefault: true }],
    grok: [],
  })
  assert.deepEqual(merged.opencode?.map((r) => r.id), ['new'])
  assert.deepEqual(merged.pi?.map((r) => r.id), ['pi-model'])
  assert.equal(merged.grok, undefined)
})

test('universal-cli harnesses show their Default row and send no model', () => {
  const agentModels = catalogAgentModels(ENTRIES)
  const choices = getHarnessModelChoices('aider', { agentModels })
  assert.deepEqual(choices, [{ id: '', displayName: 'Default', isDefault: true }])
  assert.equal(resolveAccountModelRef('agent:aider', {}, { agentModels }), null)
  assert.equal(resolveAccountModelRef('agent:aider', { aider: '' }, { agentModels }), null)
  // Without a catalog list the picker stays empty, as before.
  assert.deepEqual(getHarnessModelChoices('aider', {}), [])
})

test('the blocklist and luna cap still apply to catalog-fed lists', () => {
  const agentModels = catalogAgentModels([
    {
      harness: 'opencode',
      status: 'ready',
      models: [
        model('opencode', 'github-copilot', 'github-copilot/claude-haiku-4.5'),
        model('opencode', 'sub2api', 'sub2api/gpt-6.1-sol', { isDefault: true }),
        model('opencode', 'sub2api', 'sub2api/gpt-6-luna'),
      ],
    },
  ])
  assert.deepEqual(
    getHarnessModelChoices('opencode', { agentModels }).map((c) => c.id),
    ['sub2api/gpt-6.1-sol', 'sub2api/gpt-6-luna']
  )
  assert.deepEqual(getHarnessModelChoices('opencode', { agentModels, testModelCap: 'luna' }), [
    { id: 'sub2api/gpt-6-luna', displayName: 'sub2api/gpt-6-luna', isDefault: true },
  ])
})

test('findCatalogModel resolves native ids, canonical ids and thread modelRefs', () => {
  const index = buildHarnessModelIndex(ENTRIES)
  assert.equal(findCatalogModel(index, 'opencode', 'sub2api/gpt-6-luna')?.provider, 'sub2api')
  assert.equal(
    findCatalogModel(index, 'opencode', 'opencode/sub2api/sub2api/gpt-6-luna')?.model,
    'sub2api/gpt-6-luna'
  )
  assert.equal(findCatalogModel(index, 'codex', 'codex/noop/openai/gpt-6-luna')?.model, 'gpt-6-luna')
  assert.equal(findCatalogModel(index, 'aider', '')?.model, 'default')
  assert.equal(findCatalogModel(index, 'opencode', 'sub2api/unknown'), null)
  assert.equal(findCatalogModel(index, 'opencode', null), null)
  // Lists that are not ready contribute nothing.
  assert.equal(findCatalogModel(index, 'grok', 'anything'), null)
})

test('canonical ids and stored refs map both ways', () => {
  const index = buildHarnessModelIndex(ENTRIES)
  const canonical = canonicalIdForModelRef(index, 'opencode', 'sub2api/gpt-6-luna')
  assert.equal(canonical, 'opencode/sub2api/sub2api/gpt-6-luna')
  assert.deepEqual(modelRefFromCanonicalId(canonical!), {
    harness: 'opencode',
    model: 'sub2api/gpt-6-luna',
  })
  assert.deepEqual(modelRefFromCanonicalId('cursor/cursor/auto-smart[optimize_for=cost]'), {
    harness: 'cursor',
    model: 'auto-smart[optimize_for=cost]',
  })
  assert.equal(modelRefFromCanonicalId('not-canonical'), null)
  assert.equal(modelRefFromCanonicalId('a//b'), null)
})

test('formatModelTokenCount renders compact badge labels', () => {
  assert.equal(formatModelTokenCount(400_000), '400K')
  assert.equal(formatModelTokenCount(272_000), '272K')
  assert.equal(formatModelTokenCount(128_000), '128K')
  assert.equal(formatModelTokenCount(1_000_000), '1M')
  assert.equal(formatModelTokenCount(1_048_576), '1M')
  assert.equal(formatModelTokenCount(1_500_000), '1.5M')
  assert.equal(formatModelTokenCount(8_192), '8K')
  assert.equal(formatModelTokenCount(512), '512')
})

test('modelCapabilityBadges lists reasoning, vision, tools and the context window', () => {
  assert.deepEqual(modelCapabilityBadges(undefined), [])
  assert.deepEqual(modelCapabilityBadges({}), [])
  assert.deepEqual(
    modelCapabilityBadges({
      reasoning: true,
      reasoningEfforts: ['low', 'high'],
      images: true,
      tools: true,
      contextWindow: 400_000,
      maxOutput: 128_000,
    }),
    [
      { key: 'reasoning', label: 'Reasoning', title: 'Reasoning: low, high' },
      { key: 'images', label: 'Vision', title: 'Accepts images' },
      { key: 'tools', label: 'Tools', title: 'Tool calling' },
      {
        key: 'context',
        label: '400K',
        title: 'Context window 400K tokens · max output 128K tokens',
      },
    ]
  )
  assert.deepEqual(modelCapabilityBadges({ contextWindow: 200_000 }), [
    { key: 'context', label: '200K', title: 'Context window 200K tokens' },
  ])
})

test('picker rows group by provider only when a harness lists several', () => {
  const index = buildHarnessModelIndex(ENTRIES)
  const rows = toComposerModelChoices(
    'opencode',
    [
      { id: '', displayName: 'OpenCode default', isDefault: false },
      { id: 'sub2api/gpt-6-luna', displayName: 'GPT-6 Luna', isDefault: true },
      { id: 'github-copilot/claude-sonnet-5-5', displayName: 'Sonnet', isDefault: false },
    ],
    index
  )
  assert.deepEqual(rows[0], { id: '', label: 'OpenCode default', isDefault: false })
  assert.equal(rows[1]!.group, 'sub2api')
  assert.equal(rows[1]!.capabilities?.contextWindow, 400_000)
  const groups = groupModelChoicesByProvider(rows)
  assert.deepEqual(
    groups.map((g) => [g.label, g.choices.map((c) => c.id)]),
    [
      ['Other', ['']],
      ['sub2api', ['sub2api/gpt-6-luna']],
      ['github-copilot', ['github-copilot/claude-sonnet-5-5']],
    ]
  )
  const single = groupModelChoicesByProvider([
    { id: 'a', group: 'cursor' },
    { id: 'b', group: 'cursor' },
  ])
  assert.deepEqual(single, [{ label: null, choices: [{ id: 'a', group: 'cursor' }, { id: 'b', group: 'cursor' }] }])
})

test('deriveContextUsageSummary prefers the catalog window over the fallback guess', () => {
  const fromCatalog = deriveContextUsageSummary({
    modelRef: 'sub2api/gpt-6-luna',
    contextWindow: 400_000,
  })
  assert.equal(fromCatalog?.windowTokens, 400_000)
  // No catalog data: the name-based fallback (gpt-6 → 272K) still applies.
  const fallback = deriveContextUsageSummary({ modelRef: 'sub2api/gpt-6-luna' })
  assert.equal(fallback?.windowTokens, 272_000)
  // A window the agent reports in its usage still wins over the catalog.
  const reported = deriveContextUsageSummary({
    contextWindow: 400_000,
    usage: {
      modelRef: 'x',
      modelContextWindow: 1_000_000,
      last: { inputTokens: 10, cachedInputTokens: 0, cacheWriteInputTokens: 0, outputTokens: 0, reasoningOutputTokens: 0, totalTokens: 10 },
      total: { inputTokens: 10, cachedInputTokens: 0, cacheWriteInputTokens: 0, outputTokens: 0, reasoningOutputTokens: 0, totalTokens: 10 },
    } as never,
  })
  assert.equal(reported?.windowTokens, 1_000_000)
  assert.equal(reported?.estimated, false)
})
