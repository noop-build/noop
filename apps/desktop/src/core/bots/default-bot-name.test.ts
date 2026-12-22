import assert from 'node:assert/strict'
import test from 'node:test'
import { defaultBotName } from './default-bot-name'

test('defaultBotName picks the first name free after normalization', () => {
  assert.equal(defaultBotName([]), 'New bot')
  assert.equal(
    defaultBotName([
      { botId: 'a', name: 'new_bot' },
      { botId: 'b', name: 'NEW BOT 2' },
      { botId: 'c', name: 'New bot 4' },
    ]),
    'New bot'
  )
  assert.equal(
    defaultBotName([
      { botId: 'a', name: 'New-Bot' },
      { botId: 'b', name: ' new  bot 2' },
      { botId: 'c', name: 'New bot 4' },
    ]),
    'New bot 3'
  )
})
