import assert from 'node:assert/strict'
import { mkdtemp, readFile, readdir, rm, writeFile, mkdir } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import {
  BotStore,
  BotValidationError,
  BOT_TEMPLATES,
  slugifyBotName,
} from './index'

async function withRoot(fn: (root: string) => Promise<void>) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'noop-bot-store-'))
  try {
    await fn(root)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

test('BotStore creates, lists, gets, updates, and trashes bots', async () => {
  await withRoot(async (root) => {
    let tick = 0
    const store = new BotStore(root, {
      now: () => new Date(Date.UTC(2026, 10, 19, 0, 0, tick++)),
    })
    const reviewer = await store.create({
      name: 'Reviewer',
      charter: 'Reviews diffs; terse; cites lines.',
      harness: 'codex',
      capabilities: ['code-review', 'security', 'code-review', ' '],
      createdBy: 'user',
      emoji: '🔍',
      color: '#EF4444',
    })
    assert.equal(reviewer.botId, 'reviewer')
    assert.equal(reviewer.recruitable, true)
    assert.equal(reviewer.accountRef, null)
    assert.deepEqual(reviewer.capabilities, ['code-review', 'security'])
    assert.equal(reviewer.color, '#ef4444')

    const onDisk = JSON.parse(
      await readFile(path.join(root, 'bots', 'reviewer', 'bot.json'), 'utf8')
    )
    assert.equal(onDisk.harness, 'codex')
    assert.equal('harnessConfig' in onDisk, false)

    const coder = await store.create({
      name: 'Coder',
      harness: 'claude',
      createdBy: 'bot:reviewer',
    })
    assert.equal(coder.createdBy, 'bot:reviewer')

    const listed = await store.list()
    assert.deepEqual(
      listed.bots.map((bot) => bot.botId),
      ['reviewer', 'coder']
    )
    assert.deepEqual(listed.problems, [])

    const updated = await store.update('reviewer', {
      name: 'Strict reviewer',
      recruitable: false,
    })
    assert.equal(updated.botId, 'reviewer', 'botId never changes on rename')
    assert.equal(updated.name, 'Strict reviewer')
    assert.equal(updated.recruitable, false)
    assert.equal(updated.createdAt, reviewer.createdAt)
    assert.notEqual(updated.updatedAt, reviewer.updatedAt)
    assert.deepEqual(await store.get('reviewer'), updated)

    await assert.rejects(store.update('reviewer', { harness: 'not-a-harness' as never }), BotValidationError)

    const { trashedTo } = await store.delete('reviewer')
    assert.equal(await store.get('reviewer'), null)
    assert.ok(trashedTo.startsWith(path.join(root, 'bots', '.trash', 'reviewer-')))
    assert.ok((await readdir(trashedTo)).includes('bot.json'))
    assert.deepEqual(
      (await store.list()).bots.map((bot) => bot.botId),
      ['coder']
    )
    await assert.rejects(store.delete('reviewer'), /does not exist/)
  })
})

test('Claude policy survives storage and is checked against the resulting harness', async () => {
  await withRoot(async (root) => {
    const store = new BotStore(root)
    const harnessConfig = { claude: { tools: ['Read'], settingSources: [], settings: { permissions: { deny: ['Read(./private)'] } } } }
    const input = { name: 'Reader', createdBy: 'user' as const, harnessConfig }
    await assert.rejects(store.create({ ...input, harness: 'codex' }), BotValidationError)
    const { botId } = await store.create({ ...input, harness: 'claude' })
    assert.deepEqual((await store.get(botId))?.harnessConfig, harnessConfig)
    const next = { claude: { permissionMode: 'acceptEdits' as const } }
    await store.update(botId, { harnessConfig: next })
    assert.deepEqual((await store.get(botId))?.harnessConfig, next)
    await assert.rejects(store.update(botId, { harness: 'codex' }), BotValidationError)
    await assert.rejects(store.update(botId, { harnessConfig: { claude: { permissionMode: 'all' as never } } }), BotValidationError)
  })
})

test('BotStore gives unique slugs and validates input', async () => {
  await withRoot(async (root) => {
    const store = new BotStore(root)
    const a = await store.create({ name: 'Café  Bot!', harness: 'codex', createdBy: 'user' })
    const b = await store.create({ name: 'cafe bot', harness: 'codex', createdBy: 'user' })
    const c = await store.create({ name: '审查员', harness: 'codex', createdBy: 'user' })
    const d = await store.create({ name: 'Noop', harness: 'codex', createdBy: 'user' })
    assert.equal(a.botId, 'cafe-bot')
    assert.equal(a.name, 'Café Bot!')
    assert.equal(b.botId, 'cafe-bot-2')
    assert.equal(c.botId, 'bot')
    assert.equal(d.botId, 'noop')
    assert.equal(slugifyBotName('  --  '), 'bot')

    await assert.rejects(store.create({ name: '  ', harness: 'codex', createdBy: 'user' }), /name is required/)
    await assert.rejects(
      store.create({ name: 'x', harness: 'codex', createdBy: 'robot' as never }),
      /createdBy/
    )
    await assert.rejects(
      store.create({ name: 'x', harness: 'codex', createdBy: 'user', color: 'red' }),
      /color/
    )
    assert.equal(await store.get('../etc'), null)
  })
})

test('BotStore accepts a palette or a #rrggbb avatar, lowercases hex, and drops removed palettes on read', async () => {
  await withRoot(async (root) => {
    const store = new BotStore(root)
    const teal = await store.create({ name: 'Teal', harness: 'codex', createdBy: 'user', avatar: '#0E8C95' })
    assert.equal(teal.avatar, '#0e8c95')
    assert.equal((await store.update('teal', { avatar: 'violet' })).avatar, 'violet')
    assert.equal((await store.update('teal', { avatar: '#ABCDEF' })).avatar, '#abcdef')
    for (const avatar of ['teal', '#abc', 'abcdef', '#abcdefg', 'Coral']) {
      await assert.rejects(
        store.update('teal', { avatar: avatar as never }),
        /avatar must be a palette name or a #rrggbb hex color/
      )
    }

    const file = path.join(root, 'bots', 'teal', 'bot.json')
    const onDisk = JSON.parse(await readFile(file, 'utf8'))
    assert.equal(onDisk.avatar, '#abcdef')
    await writeFile(file, JSON.stringify({ ...onDisk, avatar: 'indigo' }))
    assert.equal('avatar' in (await store.get('teal'))!, false)
  })
})

test('BotStore skips and reports corrupt bot.json and tolerates unknown fields', async () => {
  await withRoot(async (root) => {
    const store = new BotStore(root)
    await store.create({ name: 'Good', harness: 'codex', createdBy: 'user' })
    await mkdir(path.join(root, 'bots', 'broken'), { recursive: true })
    await writeFile(path.join(root, 'bots', 'broken', 'bot.json'), '{ not json')
    await mkdir(path.join(root, 'bots', 'wrongid'), { recursive: true })
    await writeFile(
      path.join(root, 'bots', 'wrongid', 'bot.json'),
      JSON.stringify({ botId: 'other', name: 'x', harness: 'codex', createdBy: 'user', createdAt: 'x' })
    )
    await mkdir(path.join(root, 'bots', 'future'), { recursive: true })
    await writeFile(
      path.join(root, 'bots', 'future', 'bot.json'),
      JSON.stringify({
        botId: 'future',
        name: 'Future',
        harness: 'codex',
        createdBy: 'user',
        createdAt: '2027-01-01T00:00:00.000Z',
        skillsPreference: ['design-review'],
      })
    )
    await mkdir(path.join(root, 'bots', 'empty-folder'), { recursive: true })

    const { bots, problems } = await store.list()
    assert.deepEqual(
      bots.map((bot) => bot.botId),
      ['good', 'future']
    )
    assert.deepEqual(
      problems.map((problem) => problem.botId).sort(),
      ['broken', 'wrongid']
    )
    await assert.rejects(store.get('broken'), /not valid JSON/)

    const future = await store.get('future')
    assert.equal(future?.recruitable, true)
    assert.deepEqual(future?.capabilities, [])
    await store.update('future', { charter: 'From the future.' })
    const raw = JSON.parse(await readFile(path.join(root, 'bots', 'future', 'bot.json'), 'utf8'))
    assert.deepEqual(raw.skillsPreference, ['design-review'], 'unknown fields survive a rewrite')
    assert.equal(raw.charter, 'From the future.')
  })
})

test('BotStore validates the intro, collapses its whitespace, and clears it with an empty string', async () => {
  await withRoot(async (root) => {
    const store = new BotStore(root)
    const bot = await store.create({ name: 'Writer', harness: 'claude', intro: '  Good at\n release   notes. ', createdBy: 'user' })
    assert.equal(bot.intro, 'Good at release notes.')
    assert.equal((await store.get('writer'))?.intro, 'Good at release notes.')
    await assert.rejects(store.update('writer', { intro: 'x'.repeat(141) }), /intro must be at most 140 characters/)
    await assert.rejects(store.update('writer', { intro: 42 as unknown as string }), /intro must be a string/)
    const cleared = await store.update('writer', { intro: '   ' })
    assert.equal(cleared.intro, undefined)
    const raw = JSON.parse(await readFile(store.botFile('writer'), 'utf8')) as Record<string, unknown>
    assert.equal('intro' in raw, false)
    const none = await store.create({ name: 'Plain', harness: 'claude', intro: '', createdBy: 'user' })
    assert.equal('intro' in none, false)
  })
})

test('BOT_TEMPLATES can be created as bots', async () => {
  await withRoot(async (root) => {
    const store = new BotStore(root)
    assert.ok(BOT_TEMPLATES.length >= 4)
    for (const template of BOT_TEMPLATES) {
      const bot = await store.create({
        name: template.name,
        charter: template.charter,
        harness: template.suggestedHarness,
        capabilities: template.capabilities,
        intro: template.intro,
        emoji: template.emoji,
        color: template.color,
        createdBy: 'user',
      })
      assert.equal(bot.botId, template.templateId)
      assert.equal(bot.intro, template.intro)
    }
    assert.equal(BOT_TEMPLATES.find((t) => t.templateId === 'reviewer')?.suggestedHarness, 'codex')
  })
})

test('BotStore resolves a bot folder to its own workspace', async () => {
  await withRoot(async (root) => {
    const store = new BotStore(root)
    const own = await store.create({ name: 'Notes', harness: 'claude', createdBy: 'user' })
    assert.equal(store.folderFor(own.botId), path.join(root, 'bots', 'notes', 'workspace'))
  })
})

test('bot names must stay unique after ai-memory normalization, and reserved names are refused', async () => {
  await withRoot(async (root) => {
    const store = new BotStore(root)
    const first = await store.create({ name: 'New Bot', harness: 'codex', createdBy: 'user' })
    await assert.rejects(
      store.create({ name: 'new-bot', harness: 'codex', createdBy: 'user' }),
      (error: unknown) => error instanceof BotValidationError && /"New Bot" already exists/.test(error.message)
    )
    await assert.rejects(store.create({ name: 'Scratch', harness: 'codex', createdBy: 'user' }), /reserved/)
    const second = await store.create({ name: 'New Bot 2', harness: 'codex', createdBy: 'user' })
    await assert.rejects(store.update(second.botId, { name: 'NEW  bot' }), /already exists/)
    // A bot may change the case of its own name.
    assert.equal((await store.update(first.botId, { name: 'new bot' })).name, 'new bot')
    // Edits that do not touch the name are not checked.
    assert.equal((await store.update(second.botId, { charter: 'x' })).charter, 'x')
  })
})
