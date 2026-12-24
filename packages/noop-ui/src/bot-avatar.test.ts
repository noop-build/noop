import assert from 'node:assert/strict'
import test from 'node:test'
import {
  BOT_AVATAR_PALETTE_IDS,
  botAccentColor,
  botAvatarColors,
  paletteForBotId,
  randomBotPalette,
  resolveBotAvatar,
} from './bot-avatar'

test('paletteForBotId is deterministic and the default bot is always coral', () => {
  assert.equal(paletteForBotId('noop'), 'coral')
  assert.equal(paletteForBotId('reviewer'), paletteForBotId('reviewer'))
  const distinct = new Set(['coder', 'reviewer', 'writer', 'scout', 'ops', 'fixer'].map(paletteForBotId))
  assert.ok(distinct.size > 1)
})

test('there are 8 presets in order', () => {
  assert.deepEqual(BOT_AVATAR_PALETTE_IDS, ['coral', 'honey', 'lime', 'mint', 'sky', 'violet', 'orchid', 'graphite'])
})

test('an unknown stored avatar (an old cartoon spec or a removed palette) falls back to the derived palette', () => {
  assert.deepEqual(resolveBotAvatar({ botId: 'coder', avatar: 'mint' }), { palette: 'mint' })
  assert.deepEqual(resolveBotAvatar({ botId: 'coder', avatar: 'amber' }), { palette: paletteForBotId('coder') })
  assert.deepEqual(resolveBotAvatar({ botId: 'coder', avatar: 'teal' }), { palette: paletteForBotId('coder') })
})

test('a custom color: dark stop is the color, light mixes 40% toward white, accent follows the dark stop', () => {
  assert.deepEqual(resolveBotAvatar({ botId: 'coder', avatar: '#0e8c95' }), { palette: '#0e8c95' })
  assert.deepEqual(botAvatarColors('#0e8c95'), { stops: ['#6ebabf', '#0e8c95'], mark: '#fff' })
  assert.equal(botAccentColor({ botId: 'coder', avatar: '#0e8c95' }), '#0e8c95')
})

test('the mark turns dark only when white contrast is under 3:1; presets keep white', () => {
  assert.equal(botAvatarColors('#ffd36b').mark, '#1b1f27')
  assert.equal(botAvatarColors('#ffffff').mark, '#1b1f27')
  assert.equal(botAvatarColors('#000000').mark, '#fff')
  // #959595 is just under 3:1 against white; #949494 is just over.
  assert.equal(botAvatarColors('#959595').mark, '#1b1f27')
  assert.equal(botAvatarColors('#949494').mark, '#fff')
  for (const id of BOT_AVATAR_PALETTE_IDS) assert.equal(botAvatarColors(id).mark, '#fff')
})

test('randomBotPalette only picks presets, skipping those in use', () => {
  const inUse = ['coral', 'honey', 'lime', 'mint', 'sky', 'violet', 'orchid', '#0e8c95']
  assert.equal(randomBotPalette(inUse, () => 0.99), 'graphite')
  assert.ok(BOT_AVATAR_PALETTE_IDS.includes(randomBotPalette([...BOT_AVATAR_PALETTE_IDS])))
})
