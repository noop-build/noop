import assert from 'node:assert/strict'
import test from 'node:test'
import type { BotRecord, BotTemplate, MemoryEvent } from '@noop-build/agent-runtime-contracts'
import {
  addCapabilities,
  applyBotTemplate,
  botFormFromRecord,
  botFormToCreateInput,
  botFormToPatch,
  botOriginLabel,
  charterSummary,
  emptyBotForm,
  hasBotFormErrors,
  ipcErrorMessage,
  memoryBudget,
  memoryEventIndicator,
  memoryEventsForThread,
  mergeMemoryEvents,
  projectedMemoryChars,
  resolveThreadBotId,
  undoableMemoryEventIds,
  validateBotForm,
} from './bots-ui-model'
import { paletteForBotId } from './bot-avatar'

const coder: BotTemplate = {
  templateId: 'coder',
  name: 'Coder',
  emoji: '🛠️',
  color: '#3b82f6',
  charter: 'Writes and fixes code.',
  capabilities: ['coding', 'testing'],
  suggestedHarness: 'claude',
}

function bot(overrides: Partial<BotRecord> = {}): BotRecord {
  return {
    botId: 'coder',
    name: 'Coder',
    charter: 'Writes and fixes code.',
    harness: 'claude',
    accountRef: null,
    modelRef: null,
    capabilities: ['coding'],
    recruitable: true,
    createdBy: 'user',
    emoji: '🛠️',
    color: '#3b82f6',
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-01T00:00:00.000Z',
    ...overrides,
  }
}

function memoryEvent(overrides: Partial<MemoryEvent> = {}): MemoryEvent {
  return {
    id: 'e1',
    ts: '2026-11-19T10:00:00.000Z',
    layer: 'bot',
    botId: 'coder',
    by: 'bot:coder',
    op: 'add',
    before: '',
    after: 'Uses pnpm.\n',
    ...overrides,
  }
}

test('a template fills the form and keeps the harness the user picked', () => {
  const applied = applyBotTemplate({ ...emptyBotForm('codex'), accountRef: 'acct-1' }, coder)
  assert.equal(applied.templateId, 'coder')
  assert.equal(applied.name, 'Coder')
  assert.deepEqual(applied.avatar, { palette: paletteForBotId('coder') })
  assert.equal(applied.harness, 'codex')
  assert.equal(applied.accountRef, 'acct-1')
  assert.deepEqual(applied.capabilities, ['coding', 'testing'])

  assert.equal(applyBotTemplate(emptyBotForm(''), coder).harness, '')
})

test('form validation explains missing name, unavailable harness, and long charter', () => {
  const form = { ...emptyBotForm(''), name: '   ' }
  const errors = validateBotForm(form, ['claude'])
  assert.ok(errors.name)
  assert.ok(errors.harness)
  assert.equal(hasBotFormErrors(errors), true)
  // Creating allows a blank name (the host names it `New bot`).
  assert.equal(validateBotForm(form, ['claude'], undefined, true).name, undefined)

  const unavailable = validateBotForm({ ...form, name: 'A', harness: 'grok' }, ['claude'])
  assert.match(unavailable.harness ?? '', /not available/)
  // A bot already on an undetected harness may keep it.
  assert.equal(validateBotForm({ ...form, name: 'A', harness: 'grok' }, ['claude'], 'grok').harness, undefined)

  const long = validateBotForm({ ...form, name: 'A', harness: 'claude', charter: 'x'.repeat(4001) }, ['claude'])
  assert.ok(long.charter)
  assert.equal(hasBotFormErrors(validateBotForm({ ...form, name: 'Ok', harness: 'claude' }, ['claude'])), false)
})

test('capabilities are split on commas, slugged, and de-duplicated', () => {
  assert.deepEqual(addCapabilities(['coding'], 'Code Review, coding, , testing'), [
    'coding',
    'code-review',
    'testing',
  ])
})

test('create input trims fields and an edit patch carries only changed fields', () => {
  const input = botFormToCreateInput({
    ...emptyBotForm('claude'),
    name: '  Writer ',
    charter: ' Writes. ',
    modelRef: ' ',
  })
  assert.equal(input.name, 'Writer')
  assert.equal(input.charter, 'Writes.')
  assert.equal(input.modelRef, null)
  assert.equal(input.harness, 'claude')

  const record = bot()
  assert.deepEqual(botFormToPatch(botFormFromRecord(record), record), {})
  const edited = { ...botFormFromRecord(record), name: 'Builder', recruitable: false, modelRef: 'sonnet' }
  assert.deepEqual(botFormToPatch(edited, record), { name: 'Builder', modelRef: 'sonnet', recruitable: false })
})

test('the account is stored as its accountRef, and the default account as null', () => {
  assert.equal(botFormToCreateInput(emptyBotForm('codex')).accountRef, null)
  const record = bot()
  const onAccount = { ...botFormFromRecord(record), accountRef: 'codex-free-2' }
  assert.deepEqual(botFormToPatch(onAccount, record), { accountRef: 'codex-free-2' })
  const saved = bot({ accountRef: 'codex-free-2' })
  assert.equal(botFormFromRecord(saved).accountRef, 'codex-free-2')
  assert.deepEqual(botFormToPatch({ ...botFormFromRecord(saved), accountRef: '' }, saved), { accountRef: null })
})

test('a custom avatar color reaches the create input and the patch, with the accent color following it', () => {
  const form = { ...emptyBotForm('codex', { palette: '#0e8c95' }), name: 'Teal bot' }
  const input = botFormToCreateInput(form)
  assert.equal(input.avatar, '#0e8c95')
  assert.equal(input.color, '#0e8c95')

  const record = bot({ avatar: 'mint' })
  assert.deepEqual(botFormToPatch({ ...botFormFromRecord(record), avatar: { palette: '#0e8c95' } }, record), {
    avatar: '#0e8c95',
    color: '#0e8c95',
  })
  const custom = bot({ avatar: '#0e8c95', color: '#0e8c95' })
  assert.deepEqual(botFormToPatch(botFormFromRecord(custom), custom), {})
})

test('origin labels name a system bot, the user, and the recruiting bot', () => {
  const lead = bot({ botId: 'lead', name: 'Lead' })
  const bots = [lead]
  assert.equal(botOriginLabel(bot({ botId: 'noop', createdBy: 'system' }), bots), 'Default bot')
  assert.equal(botOriginLabel(bot(), bots), 'Created by you')
  assert.equal(botOriginLabel(bot({ createdBy: 'bot:lead' }), bots), 'Recruited by Lead')
  assert.equal(botOriginLabel(bot({ createdBy: 'bot:gone' }), bots), 'Recruited by gone')
})

test('charter summary is the first sentence, truncated', () => {
  assert.equal(charterSummary('Writes code. Then tests it.'), 'Writes code.')
  assert.equal(charterSummary(''), '')
  assert.equal(charterSummary('x'.repeat(200), 20).length, 20)
})

test('a thread without an assignment has no bot', () => {
  const snapshot = { threadBots: { t1: 'coder' } }
  assert.equal(resolveThreadBotId(snapshot, 't1'), 'coder')
  assert.equal(resolveThreadBotId(snapshot, 't2'), null)
  assert.equal(resolveThreadBotId(null, 't1'), null)
})

test('the budget meter warns near and at the limit', () => {
  assert.deepEqual(memoryBudget(1100, 2200), {
    chars: 1100,
    limit: 2200,
    percent: 50,
    tone: 'ok',
    label: '1,100 / 2,200 chars',
  })
  assert.equal(memoryBudget(1800, 2200).tone, 'warn')
  assert.equal(memoryBudget(2200, 2200).tone, 'full')
  assert.equal(memoryBudget(3000, 2200).percent, 100)
})

test('projected size counts the delimiter and replaces an edited entry', () => {
  const entries = [
    { id: 'a', text: 'abc' },
    { id: 'b', text: 'de' },
  ]
  assert.equal(projectedMemoryChars(entries, ''), 'abc\n§\nde'.length)
  assert.equal(projectedMemoryChars(entries, 'xyz'), 'abc\n§\nde\n§\nxyz'.length)
  assert.equal(projectedMemoryChars(entries, 'xyz', 'a'), 'de\n§\nxyz'.length)
})

test('memory events map to transcript indicators', () => {
  const bots = [bot()]
  const saved = memoryEventIndicator(memoryEvent(), bots)
  assert.equal(saved.verb, 'Saved a memory')
  assert.equal(saved.layerLabel, "Coder's memory")
  assert.equal(saved.text, 'Uses pnpm.')
  assert.equal(saved.actor, 'Coder')
  assert.deepEqual(saved.target, { layer: 'bot', botId: 'coder' })

  const userLayer = memoryEventIndicator(
    memoryEvent({ layer: 'user', botId: 'coder', op: 'remove', before: 'Name is Ada.\n§\nLikes tea.\n', after: 'Likes tea.\n' }),
    bots
  )
  assert.equal(userLayer.verb, 'Removed a memory')
  assert.equal(userLayer.layerLabel, 'About you')
  assert.equal(userLayer.text, 'Name is Ada.')
  assert.deepEqual(userLayer.target, { layer: 'user' })

  const byUser = memoryEventIndicator(memoryEvent({ by: 'user', op: 'undo' }), bots)
  assert.equal(byUser.actor, 'You')
  assert.equal(byUser.verb, 'Undid a memory change')
})

test('undone events and undo events are not undoable', () => {
  const events = [
    memoryEvent({ id: 'u1', op: 'undo', undoOf: 'e1' }),
    memoryEvent({ id: 'e1' }),
    memoryEvent({ id: 'e2' }),
  ]
  assert.deepEqual([...undoableMemoryEventIds(events)], ['e2'])
})

test('thread events are oldest first and merged events are newest first without duplicates', () => {
  const a = memoryEvent({ id: 'a', ts: '2026-11-19T10:00:00.000Z', threadId: 't1' })
  const b = memoryEvent({ id: 'b', ts: '2026-11-19T11:00:00.000Z', threadId: 't1' })
  const c = memoryEvent({ id: 'c', ts: '2026-11-19T12:00:00.000Z', threadId: 't2' })
  assert.deepEqual(memoryEventsForThread([b, c, a], 't1').map((e) => e.id), ['a', 'b'])
  assert.deepEqual(memoryEventsForThread([a], null), [])
  assert.deepEqual(mergeMemoryEvents([a, b], [c, b]).map((e) => e.id), ['c', 'b', 'a'])
  assert.deepEqual(mergeMemoryEvents([a, b], [c], 2).map((e) => e.id), ['c', 'b'])
})

test('IPC error prefixes are stripped', () => {
  assert.equal(
    ipcErrorMessage(new Error("Error invoking remote method 'desktop:bots-create': BotValidationError: name is required.")),
    'name is required.'
  )
  assert.equal(
    ipcErrorMessage(new Error("Error invoking remote method 'desktop:x': TypeError: bad input")),
    'bad input'
  )
  assert.equal(ipcErrorMessage('plain'), 'plain')
  assert.equal(ipcErrorMessage('plain', 'Fallback.'), 'Fallback.')
})
