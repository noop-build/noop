import assert from 'node:assert/strict'
import test from 'node:test'
import { paletteForBotId, resolveBotAvatar } from './bot-avatar'

test('paletteForBotId is deterministic and the default bot is always coral', () => {
  assert.equal(paletteForBotId('noop'), 'coral')
  assert.equal(paletteForBotId('reviewer'), paletteForBotId('reviewer'))
  const distinct = new Set(['coder', 'reviewer', 'writer', 'scout', 'ops', 'fixer'].map(paletteForBotId))
  assert.ok(distinct.size > 1)
})

test('an unknown stored avatar (such as an old cartoon spec) falls back to the derived palette', () => {
  assert.deepEqual(resolveBotAvatar({ botId: 'coder', avatar: 'teal' }), { palette: 'teal' })
  assert.deepEqual(resolveBotAvatar({ botId: 'coder', avatar: 'amber' }), { palette: paletteForBotId('coder') })
})
