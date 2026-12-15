import assert from 'node:assert/strict'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import type { ModelListContext } from '@noop-build/agent-runtime-contracts'
import {
  parseAcpSessionModels,
  parseCursorModels,
  parseGrokModels,
  parseOpenCodeModels,
  parsePiRpcModels,
  type AgentCliModelsReader,
  type CliModelListAgentId,
} from '../agent-cli-models.ts'
import {
  cliModelWatchPaths,
  createCliModelListers,
  desktopAgentCliModelToHarnessModel,
  harnessModelToDesktopAgentCliModel,
  parseGrokModelTables,
  readGrokModelDetails,
} from './cli-listers.ts'
import {
  createUniversalCliModelLister,
  universalCliFallbackLister,
} from './universal-cli-lister.ts'

// Trimmed real list outputs (captured 2026-11-19, list commands only, no model turn).
const GROK_MODELS = [
  'You are logged in with grok.com.',
  '',
  'Default model: grok-4.7',
  '',
  'Available models:',
  '  * grok-4.7 (default)',
  '  - grok-4.6',
  '  - sub2api-gpt-6-luna',
  '',
].join('\n')

const GROK_CONFIG_TOML = [
  '[cli]',
  'auto_update = true',
  '',
  '# Sub2api local gateway (OpenAI-compatible)',
  '[model.sub2api-gpt-6-luna]',
  'model = "gpt-6-luna"',
  'base_url = "http://127.0.0.1:55250/v1"',
  'name = "GPT-6 Luna (Sub2api)"',
  'api_backend = "chat_completions"',
  'context_window = 272000',
  '',
].join('\n')

const GROK_MODELS_CACHE = {
  fetched_at: '2026-11-19T06:08:28Z',
  models: {
    'grok-4.7': {
      info: {
        id: 'grok-4.7',
        model_family: 'xai',
        name: 'Grok 4.7',
        context_window: 256000,
        max_completion_tokens: null,
        supports_reasoning_effort: true,
        reasoning_efforts: [{ value: 'xhigh' }, { value: 'high' }, { value: 'medium' }, { value: 'low' }],
      },
      api_key: null,
    },
  },
}

const CURSOR_MODELS = [
  'Available models',
  '',
  'auto - Auto (default)',
  'gpt-5.3-codex - Codex 5.3',
  '',
  "Tip: use --model <id> (or /model <id> in interactive mode) to switch. Parameterized models also accept quoted overrides, e.g. --model 'claude-opus-4-8[context=1m,effort=high,fast=false]'.",
].join('\n')

const PI_RPC = [
  JSON.stringify({
    id: 'noop-models',
    type: 'response',
    command: 'get_available_models',
    success: true,
    data: {
      models: [
        {
          id: 'gpt-6-luna',
          name: 'GPT-6 Luna (Sub2api / Codex)',
          api: 'openai-completions',
          provider: 'sub2api',
          baseUrl: 'http://127.0.0.1:55250/v1',
          reasoning: false,
          input: ['text', 'image'],
          contextWindow: 272000,
          maxTokens: 16384,
        },
      ],
    },
  }),
  JSON.stringify({
    id: 'noop-state',
    type: 'response',
    command: 'get_state',
    success: true,
    data: { model: { id: 'gpt-6-luna', provider: 'sub2api' } },
  }),
  '',
].join('\n')

// OpenCode's current verbose shape (capabilities + limit), trimmed.
const OPENCODE_MODELS = [
  'sub2api/gpt-6-luna',
  JSON.stringify(
    {
      id: 'gpt-6-luna',
      providerID: 'sub2api',
      name: 'GPT-6 Luna',
      capabilities: { reasoning: true, attachment: true, toolcall: true, input: { text: true, image: true } },
      limit: { context: 272000, output: 32000 },
    },
    null,
    2
  ),
  'github-copilot/claude-haiku-4.5',
  JSON.stringify({ id: 'claude-haiku-4.5', name: 'Claude Haiku 4.5', reasoning: false, tool_call: true, modalities: { input: ['text'] }, limit: { context: 200000, output: 8192 } }, null, 2),
  '',
].join('\n')

test('maps OpenCode rows: provider is the first segment, native id kept, capabilities from verbose JSON', () => {
  const rows = parseOpenCodeModels(OPENCODE_MODELS, 'sub2api/gpt-6-luna')
  const [luna, haiku] = rows.map((row) => desktopAgentCliModelToHarnessModel('opencode', row))
  assert.deepEqual(luna, {
    id: 'opencode/sub2api/sub2api/gpt-6-luna',
    harness: 'opencode',
    provider: 'sub2api',
    model: 'sub2api/gpt-6-luna',
    displayName: 'GPT-6 Luna',
    capabilities: { reasoning: true, images: true, tools: true, contextWindow: 272000, maxOutput: 32000 },
    source: 'cli',
    isDefault: true,
  })
  assert.equal(haiku?.provider, 'github-copilot')
  assert.deepEqual(haiku?.capabilities, { reasoning: false, images: false, tools: true, contextWindow: 200000, maxOutput: 8192 })
  // No configured default: OpenCode's own default row becomes `opencode/opencode/default`.
  const harnessDefault = desktopAgentCliModelToHarnessModel('opencode', parseOpenCodeModels(OPENCODE_MODELS)[0]!)
  assert.equal(harnessDefault.id, 'opencode/opencode/default')
  assert.equal(harnessDefault.isDefault, true)
  assert.deepEqual(harnessModelToDesktopAgentCliModel(harnessDefault), {
    id: '',
    displayName: 'OpenCode default',
    isDefault: true,
  })
})

test('maps Grok rows with details from models_cache.json and config.toml', async () => {
  const grokHome = await mkdtemp(path.join(os.tmpdir(), 'grok-home-'))
  await writeFile(path.join(grokHome, 'config.toml'), GROK_CONFIG_TOML)
  await writeFile(path.join(grokHome, 'models_cache.json'), JSON.stringify(GROK_MODELS_CACHE))
  const details = await readGrokModelDetails(grokHome)
  const models = parseGrokModels(GROK_MODELS).map((row) =>
    desktopAgentCliModelToHarnessModel('grok', row, { details })
  )
  assert.deepEqual(
    models.map((m) => [m.id, m.model, m.displayName, m.isDefault ?? false]),
    [
      ['grok/xai/grok-4.7', 'grok-4.7', 'Grok 4.7', true],
      ['grok/xai/grok-4.6', 'grok-4.6', 'grok-4.6', false],
      ['grok/custom/sub2api-gpt-6-luna', 'sub2api-gpt-6-luna', 'GPT-6 Luna (Sub2api)', false],
    ]
  )
  assert.deepEqual(models[0]!.capabilities, {
    reasoning: true,
    reasoningEfforts: ['xhigh', 'high', 'medium', 'low'],
    contextWindow: 256000,
  })
  assert.deepEqual(models[2]!.capabilities, { contextWindow: 272000 })
  assert.deepEqual(parseGrokModelTables('[model."a.b"]\nname = "A"\n[ui]\nname = "x"'), [{ id: 'a.b', name: 'A' }])
  // Missing files: no details, no throw.
  assert.equal((await readGrokModelDetails(path.join(grokHome, 'missing'))).size, 0)
})

test('maps Cursor, Pi, Copilot and Hermes rows to their providers', () => {
  const cursor = parseCursorModels(CURSOR_MODELS).map((row) => desktopAgentCliModelToHarnessModel('cursor', row))
  assert.deepEqual(cursor.map((m) => [m.id, m.isDefault ?? false]), [
    ['cursor/cursor/auto', true],
    ['cursor/cursor/gpt-5.3-codex', false],
  ])

  const [pi] = parsePiRpcModels(PI_RPC).map((row) => desktopAgentCliModelToHarnessModel('pi', row))
  assert.deepEqual(pi, {
    id: 'pi/sub2api/sub2api/gpt-6-luna',
    harness: 'pi',
    provider: 'sub2api',
    model: 'sub2api/gpt-6-luna',
    displayName: 'GPT-6 Luna (Sub2api / Codex)',
    capabilities: { reasoning: false, images: true, contextWindow: 272000, maxOutput: 16384 },
    source: 'cli',
    isDefault: true,
  })

  const copilot = parseAcpSessionModels({
    models: { currentModelId: 'gpt-6-luna', availableModels: [{ modelId: 'gpt-6-luna', name: 'GPT-6 Luna' }] },
  }).map((row) => desktopAgentCliModelToHarnessModel('copilot', row, { accountRef: 'copilot-local' }))
  assert.deepEqual(copilot.map((m) => [m.id, m.accountRef]), [['copilot/github-copilot/gpt-6-luna', 'copilot-local']])

  // Hermes ACP choice ids are `provider:model` (acp_adapter encode_model_choice).
  const hermes = parseAcpSessionModels({
    models: {
      currentModelId: 'custom:gpt-6-luna',
      availableModels: [
        { modelId: 'custom:gpt-6-luna', name: 'Custom · gpt-6-luna' },
        { modelId: 'copilot:claude-sonnet-5.5', name: 'GitHub Copilot · claude-sonnet-5.5' },
      ],
    },
  }).map((row) => desktopAgentCliModelToHarnessModel('hermes', row))
  assert.deepEqual(hermes.map((m) => [m.provider, m.model, m.isDefault ?? false]), [
    ['custom', 'custom:gpt-6-luna', true],
    ['copilot', 'copilot:claude-sonnet-5.5', false],
  ])
})

test('createCliModelListers runs each reader with its lane and maps the rows', async () => {
  const calls: Array<[string, string, string | undefined]> = []
  const fake = (harness: CliModelListAgentId, stdout: string, parse: (s: string) => ReturnType<typeof parseGrokModels>): AgentCliModelsReader =>
    async ({ binaryPath, cwd }) => {
      calls.push([harness, binaryPath, cwd])
      return parse(stdout)
    }
  const home = await mkdtemp(path.join(os.tmpdir(), 'listers-home-'))
  const seenAccounts: Array<string | undefined> = []
  const listers = createCliModelListers({
    homeDir: home,
    env: () => ({}),
    resolveLane: async (harness, ctx: ModelListContext) => {
      if (harness === 'copilot') seenAccounts.push(ctx.accountRef)
      return harness === 'hermes' ? null : { binaryPath: `/bin/${harness}`, env: {}, cwd: '/project' }
    },
    readers: {
      cursor: fake('cursor', CURSOR_MODELS, parseCursorModels),
      pi: fake('pi', PI_RPC, parsePiRpcModels),
      grok: async () => [],
      copilot: async () => [{ id: 'gpt-6-luna', displayName: 'GPT-6 Luna', isDefault: true }],
    },
  })
  assert.deepEqual(listers.map((l) => l.harness), ['opencode', 'grok', 'cursor', 'pi', 'copilot', 'hermes'])
  const byId = new Map(listers.map((l) => [l.harness, l]))

  const cursor = await byId.get('cursor')!.list({})
  assert.deepEqual(cursor.map((m) => m.id), ['cursor/cursor/auto', 'cursor/cursor/gpt-5.3-codex'])
  assert.deepEqual(calls, [['cursor', '/bin/cursor', '/project']])

  const copilot = await byId.get('copilot')!.list({ accountRef: 'acct-1' })
  assert.deepEqual(seenAccounts, ['acct-1'])
  assert.equal(copilot[0]!.accountRef, 'acct-1')

  await assert.rejects(byId.get('hermes')!.list({}), /Hermes is not installed/)
  await assert.rejects(byId.get('grok')!.list({}), /Grok reported no available models/)
})

test('watch paths are the user-edited config files, honouring env overrides', async () => {
  const home = '/home/u'
  assert.deepEqual(cliModelWatchPaths('pi', {}, home), [
    '/home/u/.pi/agent/models.json',
    '/home/u/.pi/agent/settings.json',
  ])
  assert.deepEqual(cliModelWatchPaths('pi', { PI_CODING_AGENT_DIR: '/pi' }, home), ['/pi/models.json', '/pi/settings.json'])
  const openCode = cliModelWatchPaths('opencode', { OPENCODE_CONFIG: '/x/oc.json' }, home, '/proj')
  assert.ok(openCode.includes('/home/u/.config/opencode/opencode.json'))
  assert.ok(openCode.includes('/home/u/.config/opencode/opencode.jsonc'))
  assert.ok(openCode.includes('/proj/opencode.json'))
  assert.ok(openCode.includes('/x/oc.json'))
  assert.ok(!openCode.some((p) => p.endsWith('.db')))
  assert.deepEqual(cliModelWatchPaths('grok', {}, home), ['/home/u/.grok/config.toml'])
  assert.deepEqual(cliModelWatchPaths('cursor', {}, home), ['/home/u/.cursor/cli-config.json'])
  assert.deepEqual(cliModelWatchPaths('hermes', { HERMES_HOME: '/h' }, home), ['/h/config.yaml', '/h/.env'])
  assert.deepEqual(cliModelWatchPaths('copilot', {}, home), [
    '/home/u/.copilot/config.json',
    '/home/u/.copilot/settings.json',
    '/home/u/.copilot/providers.json',
  ])
  // Through the lister: ctx.env wins over deps.env.
  const pi = createCliModelListers({ homeDir: home, env: () => ({}), resolveLane: async () => null }).find(
    (l) => l.harness === 'pi'
  )!
  assert.deepEqual(await pi.watchPaths!({ env: { PI_CODING_AGENT_DIR: '/ctx' } }), ['/ctx/models.json', '/ctx/settings.json'])
})

test('universal fallback: one static default for other catalog harnesses, none for listed or unknown ones', async () => {
  for (const harness of ['aider', 'goose', 'gemini', 'amp', 'droid', 'kimi', 'qwen-code']) {
    const lister = universalCliFallbackLister(harness)
    assert.ok(lister, harness)
    assert.deepEqual(await lister.list({}), [
      {
        id: `${harness}/${harness}/default`,
        harness,
        provider: harness,
        model: 'default',
        displayName: 'Default',
        capabilities: {},
        source: 'static',
        isDefault: true,
      },
    ])
  }
  for (const harness of ['opencode', 'pi', 'copilot', 'hermes', 'codex', 'claude', 'not-a-harness']) {
    assert.equal(universalCliFallbackLister(harness), undefined, harness)
  }
  assert.equal(createUniversalCliModelLister('aider').watchPaths, undefined)
})

test('grok details never copy key fields from models_cache.json', async () => {
  const grokHome = await mkdtemp(path.join(os.tmpdir(), 'grok-keys-'))
  await mkdir(grokHome, { recursive: true })
  await writeFile(
    path.join(grokHome, 'models_cache.json'),
    JSON.stringify({ models: { x: { info: { name: 'X' }, api_key: 'sk-should-not-leak', env_key: 'XAI_API_KEY' } } })
  )
  const details = await readGrokModelDetails(grokHome)
  assert.ok(!JSON.stringify([...details]).includes('sk-should-not-leak'))
})
