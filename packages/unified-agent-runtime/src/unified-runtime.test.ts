import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  AGENT_HARNESS_CATALOG,
  getHarnessModelChoices,
  isAgentHarnessId,
  resolveAccountModelRef,
  resolveAgentIdFromAccountRef,
} from './catalog.js'
import { createUnifiedAgentRuntime } from './unified-runtime.js'

describe('@noop-build/unified-agent-runtime', () => {
  it('exposes the isomorphic multi-harness catalog and excludes openclaw', () => {
    assert.equal(isAgentHarnessId('codex'), true)
    assert.equal(isAgentHarnessId('claude'), true)
    assert.equal(isAgentHarnessId('opencode'), true)
    assert.equal(isAgentHarnessId('pi'), true)
    assert.equal(isAgentHarnessId('hermes'), true)
    assert.equal(isAgentHarnessId('openclaw'), false)

    const hermes = AGENT_HARNESS_CATALOG.find((a) => a.id === 'hermes')
    assert.equal(hermes?.protocol, 'acp')
  })

  it('resolves model choices and account modelRefs identically for desktop and cloud web', () => {
    // Hermes and Copilot list models from ACP session/new (fixture rows, no model call).
    const hermesModels = [
      { id: 'anthropic:claude-opus-5-5', displayName: 'claude-opus-5-5', isDefault: true },
      { id: 'copilot:gpt-6-luna', displayName: 'gpt-6-luna', isDefault: false },
    ]
    assert.deepEqual(getHarnessModelChoices('hermes'), [])
    assert.equal(
      getHarnessModelChoices('hermes', { agentModels: { hermes: hermesModels }, testModelCap: 'luna' })[0]?.id,
      'copilot:gpt-6-luna'
    )
    assert.equal(
      resolveAccountModelRef(
        'agent:hermes',
        { hermes: 'anthropic:claude-opus-5-5' },
        { agentModels: { hermes: hermesModels }, testModelCap: 'luna' }
      ),
      'copilot:gpt-6-luna'
    )
    // No list read and no pick: no model, so Hermes uses its own default.
    assert.equal(resolveAccountModelRef('agent:hermes', {}, {}), null)
    const copilotModels = [
      { id: 'auto', displayName: 'Auto', isDefault: false },
      { id: 'claude-sonnet-5.5', displayName: 'Claude Sonnet 5.5', isDefault: true },
    ]
    assert.equal(
      resolveAccountModelRef('copilot:acct-1', {}, { agentModels: { copilot: copilotModels } }),
      'claude-sonnet-5.5'
    )
    assert.equal(
      resolveAccountModelRef('agent:copilot', { copilot: 'auto' }, { agentModels: { copilot: copilotModels } }),
      'auto'
    )
    // Rows as the Claude CLI reports them for an account (fixture, no model call).
    const claudeModels = [
      { value: 'default', resolvedModel: 'claude-opus-5-5', displayName: 'Default (recommended)' },
      { value: 'opus', resolvedModel: 'claude-opus-5-5', displayName: 'Opus 5.5' },
      { value: 'sonnet', resolvedModel: 'claude-sonnet-5-5', displayName: 'Sonnet 5.5' },
      { value: 'haiku', resolvedModel: 'claude-haiku-5-5', displayName: 'Haiku 5.5' },
    ]
    const claudeChoices = getHarnessModelChoices('claude', { claudeModels })
    assert.equal(claudeChoices.find((choice) => choice.isDefault)?.id, 'default')
    assert.deepEqual(
      getHarnessModelChoices('claude', { claudeModels, testModelCap: 'luna' }).map(
        (choice) => [choice.id, choice.isDefault]
      ),
      [
        ['sonnet', false],
        ['haiku', true],
      ]
    )
    assert.equal(
      resolveAccountModelRef('claude:acct-1', { claude: 'sonnet' }, { claudeModels }),
      'claude/anthropic/sonnet'
    )
    assert.equal(
      resolveAccountModelRef('claude:acct-1', { claude: 'gone-model' }, { claudeModels }),
      null
    )
    assert.equal(
      resolveAccountModelRef(
        'claude:acct-1',
        { claude: 'opus' },
        { claudeModels, testModelCap: 'luna' }
      ),
      'claude/anthropic/haiku'
    )
    // Rows as main reads them from an agent CLI's list command (fixture, no model call).
    const piModels = [
      { id: 'github-copilot/claude-opus-5', displayName: 'Claude Opus 5', isDefault: false },
      { id: 'github-copilot/gpt-6.1-sol', displayName: 'GPT-6.1 Sol', isDefault: true },
      { id: 'github-copilot/gpt-6-luna', displayName: 'GPT-6 Luna', isDefault: false },
    ]
    const agentModels = { pi: piModels, grok: [] }
    assert.equal(
      getHarnessModelChoices('pi', { agentModels }).find((choice) => choice.isDefault)?.id,
      'github-copilot/gpt-6.1-sol'
    )
    assert.deepEqual(
      getHarnessModelChoices('pi', { agentModels, testModelCap: 'luna' }).map(
        (choice) => [choice.id, choice.isDefault]
      ),
      [['github-copilot/gpt-6-luna', true]]
    )
    assert.deepEqual(getHarnessModelChoices('grok', { agentModels }), [])
    assert.deepEqual(getHarnessModelChoices('opencode'), [])
    assert.equal(
      resolveAccountModelRef('agent:pi', { pi: 'github-copilot/gpt-6-luna' }, { agentModels }),
      'github-copilot/gpt-6-luna'
    )
    assert.equal(
      resolveAccountModelRef('agent:pi', { pi: 'gone-model' }, { agentModels }),
      'github-copilot/gpt-6.1-sol'
    )
    assert.equal(
      resolveAccountModelRef(
        'agent:pi',
        { pi: 'github-copilot/claude-opus-5' },
        { agentModels, testModelCap: 'luna' }
      ),
      'github-copilot/gpt-6-luna'
    )
    // No list read: keep an earlier pick, else send no model (the CLI's default).
    assert.equal(resolveAccountModelRef('agent:grok', { grok: 'grok-4.7' }, { agentModels }), 'grok-4.7')
    assert.equal(resolveAccountModelRef('opencode:copilot', {}, {}), null)
    assert.equal(resolveAgentIdFromAccountRef('agent:hermes'), 'hermes')
    assert.equal(resolveAgentIdFromAccountRef('opencode:copilot'), 'opencode')
    assert.equal(resolveAgentIdFromAccountRef('claude:local'), 'claude')
  })

  it('co-hosts multiple drivers behind AgentDriverRouter via createUnifiedAgentRuntime', () => {
    const runtime = createUnifiedAgentRuntime({
      sharedEnvironment: { NOOP_SANDBOX_ID: 'sbx-123' },
      drivers: [
        {
          driverId: 'hermes',
          binary: '/usr/local/bin/hermes',
          home: '/tmp/hermes-home',
          model: 'copilot:gpt-6-luna',
        },
        {
          driverId: 'pi',
          binary: '/usr/local/bin/pi',
          home: '/tmp/pi-home',
          model: 'github-copilot/gpt-6-luna',
        },
        {
          driverId: 'universal',
          spec: {
            driverId: 'gemini',
            binary: '/usr/local/bin/gemini',
          },
        },
      ],
    })

    assert.equal(runtime.descriptor.driverId, 'noop-agent-router')
    assert.ok(runtime.descriptor.requiredArtifacts.includes('hermes'))
    assert.ok(runtime.descriptor.requiredArtifacts.includes('pi'))
    assert.ok(runtime.descriptor.requiredArtifacts.includes('gemini'))
  })

  it('serves detected ACP-capable CLI agents with the ACP driver', () => {
    const runtime = createUnifiedAgentRuntime({
      drivers: [
        {
          driverId: 'universal',
          spec: { driverId: 'copilot', binary: '/usr/local/bin/copilot' },
        },
      ],
    })

    // Even a single driver sits behind the router (bot instructions are added there);
    // only the ACP driver accepts image input, the universal CLI driver is text-only.
    assert.equal(runtime.descriptor.driverId, 'noop-agent-router')
    assert.ok(runtime.descriptor.supportedInputParts.includes('image'))
    assert.ok(runtime.descriptor.requiredArtifacts.includes('copilot'))
  })
})
