import assert from 'node:assert/strict'
import test from 'node:test'
import {
  defaultAccountRefAfterAdding,
  isManagedCodexAccountRef,
  OPENAI_API_KEY_ACCOUNT_REF,
  parseCodexAccountKind,
} from './codex-profiles.js'

test('unknown account records are treated as the user ChatGPT profile kind', () => {
  assert.equal(parseCodexAccountKind(undefined), 'chatgpt')
  assert.equal(parseCodexAccountKind('chatgpt'), 'chatgpt')
  assert.equal(parseCodexAccountKind('noop'), 'noop')
  assert.equal(parseCodexAccountKind('byok'), 'byok')
})

test('adding a profile does not steal an existing default Codex profile', () => {
  assert.equal(
    defaultAccountRefAfterAdding('acct-chatgpt-one', OPENAI_API_KEY_ACCOUNT_REF),
    'acct-chatgpt-one'
  )
  assert.equal(
    defaultAccountRefAfterAdding(null, OPENAI_API_KEY_ACCOUNT_REF),
    OPENAI_API_KEY_ACCOUNT_REF
  )
})

test('BYOK uses a stable managed account ref', () => {
  assert.equal(isManagedCodexAccountRef(OPENAI_API_KEY_ACCOUNT_REF), true)
  assert.equal(isManagedCodexAccountRef('acct-user-chatgpt'), false)
})
