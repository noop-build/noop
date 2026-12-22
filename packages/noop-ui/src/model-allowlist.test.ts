import assert from 'node:assert/strict'
import test from 'node:test'
import { getClaudeModelChoices, isAllowedModel } from './catalog'

// Ids taken from the real CLI lists (Claude initialize, Codex model/list,
// cursor-agent models, grok models, opencode/pi github-copilot rows).
test('isAllowedModel rejects older generations and unlisted models', () => {
  for (const id of [
    'claude-opus-5-5',
    'claude-opus-5-5-max-fast',
    'github-copilot/claude-sonnet-5.5',
    'claude-opus-5',
    'claude-opus-5-thinking-high',
    'claude-opus-4-8',
    'claude-opus-4-7-thinking-max-fast',
    'claude-haiku-4-5-20251001',
    'github-copilot/claude-haiku-4.5',
    'claude-fable-5-1',
    'claude-fable-5-thinking-xhigh',
    'claude-4.6-sonnet-medium',
    'claude-4-sonnet-thinking',
    'claude/anthropic/claude-sonnet-5',
    'copilot:claude-sonnet-5',
    'gpt-5.6-luna',
    'github-copilot/gpt-5.6-terra',
    'gpt-6-sol',
    'gpt-5.4',
    'gpt-5.4-high-fast',
    'gpt-5-mini',
    'grok-4.6',
    'github-copilot/grok-4.5',
    'cursor-grok-4.6-low-fast',
    'gemini-3.5-flash',
    'gemini-3.8-flash',
    'gemini-4-hydrogen',
    'gemini-4-argon',
    'claude-opus-5[1m]',
    'grok-4.6​',
    'gpt-5.5',
    'gpt-5.5-medium',
    'github-copilot/gpt-5.5',
    'gpt-5.4-mini',
    'gpt-5.4-mini-high',
    'gpt-5.4-nano-low',
    'gpt-5.3-codex',
    'gpt-5.3-codex-high',
    'gemini-3.1-pro',
    'gemini-3.1-pro-preview',
    'kimi-k3-high',
    'kimi-k2.7-code',
    'kimi-k2.7-code-preview',
    'glm-5p3-high',
    'glm-5.3',
    'sub2api-gpt-5.5',
    'claude-opus-5-7',
    'composer-2',
    'unknown-model',
    'glm-5.2',
    'glm-5.2-flash',
    'gpt-6.1-sol',
    'gpt-6-astra',
    'gpt-6.2-astra',
    'gpt-6.2-astra-high',
  ]) {
    assert.equal(isAllowedModel(id), false, id)
  }
})

test('isAllowedModel accepts the newest generation across CLI id styles', () => {
  for (const id of [
    'claude-opus-5-6',
    'claude-opus-5-6-max-fast',
    'claude-haiku-5-5',
    'github-copilot/claude-haiku-5.5',
    'claude-fable-5-2',
    'claude-sonnet-5-6-low',
    'grok-4.7',
    'grok-4.7-build-fast',
    'gpt-6.1-terra',
    'gpt-6.2-sol',
    'gpt-6.2-sol-high',
    'gpt-6-luna',
    'gpt-6.3-astra',
    'gemini-4-carbon-low',
    'gemini-4-neon',
    'gemini-helium-high',
    'kimi-k3.1-pro',
    'glm-5.4',
    'glm-5.3-flash-free',
    'glm-5p3-flash-high',
    'mai-code-2',
    'sub2api-gpt-6-luna',
    'sub2api/deepseek/deepseek-v4.1-flash-1017',
    'copilot:claude-sonnet-5.6',
    'claude-5.6-opus-high-thinking',
    'auto-smart[optimize_for=cost]',
    'composer-2.5',
    'deepseek-flash',
    'auto',
    'default',
    '',
  ]) {
    assert.equal(isAllowedModel(id), true, id)
  }
})

test('Claude alias rows are judged by the model they resolve to', () => {
  assert.equal(isAllowedModel('sonnet', 'claude-sonnet-5-6'), true)
  assert.equal(isAllowedModel('default', 'claude-opus-5'), false)
  const choices = getClaudeModelChoices([
    { value: 'default', resolvedModel: 'claude-opus-5', displayName: 'Default' },
    { value: 'opus', resolvedModel: 'claude-opus-5-6', displayName: 'Opus 5.6' },
    { value: 'claude-sonnet-5', resolvedModel: 'claude-sonnet-5', displayName: 'Sonnet 5' },
  ])
  assert.deepEqual(
    choices.map((c) => [c.id, c.isDefault]),
    [['opus', true]]
  )
})
