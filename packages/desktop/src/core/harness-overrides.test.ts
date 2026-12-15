import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import {
  codexConfigReasoningEffort,
  HarnessOverridesStore,
  overlayCodexConfigOverrides,
  overlayModelRef,
} from './harness-overrides'

test('the overlay persists under NOOP_HOME and yields a modelRef only for a set, allowed model', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'noop-harness-overrides-'))
  const file = path.join(dir, 'config', 'harness-overrides.json')
  try {
    const store = new HarnessOverridesStore(file)
    assert.deepEqual(await store.initialize(), {})
    await store.setModel('codex', 'gpt-6-luna')
    await store.setModel('claude', 'sonnet')
    await store.setModel('opencode', 'github-copilot/gpt-6-luna')
    await store.setModel('claude', null)
    assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), {
      codex: { model: 'gpt-6-luna' },
      opencode: { model: 'github-copilot/gpt-6-luna' },
    })
    const reloaded = await new HarnessOverridesStore(file).initialize()
    assert.equal(overlayModelRef(reloaded, 'codex'), 'codex/openai/gpt-6-luna')
    assert.equal(overlayModelRef(reloaded, 'opencode'), 'github-copilot/gpt-6-luna')
    assert.equal(overlayModelRef(reloaded, 'claude'), null)
    assert.equal(overlayModelRef({ claude: { model: 'sonnet' } }, 'claude'), 'claude/anthropic/sonnet')
    assert.equal(overlayModelRef({ claude: { model: 'default' } }, 'claude'), null)
    assert.equal(overlayModelRef({ codex: { model: 'gpt-5.2' } }, 'codex'), null)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('the effort overlay is validated per harness, kept beside the model, and becomes a Codex -c value', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'noop-harness-overrides-'))
  const file = path.join(dir, 'config', 'harness-overrides.json')
  try {
    const store = new HarnessOverridesStore(file)
    await store.initialize()
    await store.setModel('codex', 'gpt-6-luna')
    await store.setEffort('codex', 'xhigh')
    await store.setEffort('claude', 'max')
    await assert.rejects(store.setEffort('codex', 'max'))
    await assert.rejects(store.setEffort('claude', 'minimal'))
    await assert.rejects(store.setEffort('opencode', 'high'))
    await store.setModel('codex', null)
    assert.deepEqual(store.status(), { codex: { effort: 'xhigh' }, claude: { effort: 'max' } })
    await store.setModel('claude', 'sonnet')
    await store.setEffort('claude', null)
    const reloaded = await new HarnessOverridesStore(file).initialize()
    assert.deepEqual(reloaded, { codex: { effort: 'xhigh' }, claude: { model: 'sonnet' } })
    assert.deepEqual(overlayCodexConfigOverrides(reloaded), ['model_reasoning_effort="xhigh"'])
    assert.deepEqual(overlayCodexConfigOverrides({ codex: { model: 'gpt-6-luna' } }), [])
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('the Codex config effort is the active profile\'s, else the top-level one', () => {
  assert.equal(codexConfigReasoningEffort('model = "gpt-6"\nmodel_reasoning_effort = "high"\n'), 'high')
  assert.equal(
    codexConfigReasoningEffort(
      'profile = "deep"\nmodel_reasoning_effort = "low"\n\n[profiles.deep]\nmodel_reasoning_effort = "xhigh"\n'
    ),
    'xhigh'
  )
  assert.equal(codexConfigReasoningEffort('profile = "fast"\nmodel_reasoning_effort = "low"\n[profiles.fast]\nmodel = "x"\n'), 'low')
  assert.equal(codexConfigReasoningEffort('model = "gpt-6"\n'), null)
  assert.equal(codexConfigReasoningEffort('not = [valid'), null)
})
