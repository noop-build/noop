import assert from 'node:assert/strict'
import { it } from 'node:test'
import { vaultReply } from './vault-turn.js'

it('ends the Vault tool loop when the user dismisses a required card', async () => {
  const reply = vaultReply(async () => ({ cancelled: true }))!
  reply.write(reply.prefix + '["need","--kind","env","--label","REPORTS_KEY"]}')
  const result = await reply.finish()
  assert.equal(result?.stop, true)
  assert.match(result!.text, /cancelled/)
})

it('only consumes a standalone Vault request from the current reply, once', async () => {
  const calls: string[][] = []
  const start = () => vaultReply(async args => {
    calls.push(args)
    return { filled: true, submitted: false }
  })!
  const reply = start()
  const args = ['fill', '--id', 'card', '--origin', 'https://example.test']
  const frame = reply.prefix + JSON.stringify(args) + '}'
  for (const chunk of [frame.slice(0, 5), frame.slice(5)]) assert.equal(reply.write(chunk), '')
  assert.equal((await reply.finish())?.stop, true)
  assert.equal(await reply.finish(), undefined)
  for (const wrap of [(s: string) => '  Example ' + s, (s: string) => s + ' extra', () => frame]) {
    const next = start()
    const message = wrap(next.prefix + JSON.stringify(args) + '}')
    const text = next.write(message)
    assert.equal(await next.finish(), undefined)
    assert.equal(text + next.flush(), message)
  }
  assert.deepEqual(calls, [args])
})
