import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import {
  BotStore,
  MEMORY_SAVE_INSTRUCTIONS,
  MemoryStore,
  buildSessionDigest,
} from './index'
import { LEADER_ROLE_RULES } from '../orchestration-prompts'
import { BOT_INTRO_KEEP_CURRENT, BOT_INTRO_PROMPT } from './bot-intro'

async function withRoot(fn: (root: string) => Promise<void>) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'noop-session-digest-'))
  try {
    await fn(root)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

test('session digest has identity, USER.md, and only that bot memory', async () => {
  await withRoot(async (root) => {
    const bots = new BotStore(root)
    const memory = new MemoryStore(root)
    const alpha = await bots.create({
      name: 'Alpha',
      charter: 'Writes and fixes code.',
      harness: 'claude',
      capabilities: ['coding', 'testing'],
      createdBy: 'user',
    })
    const beta = await bots.create({
      name: 'Beta',
      charter: 'Reviews diffs.',
      harness: 'codex',
      createdBy: 'user',
    })
    await memory.add({ layer: 'user' }, 'The user is in Sydney.', { actor: { kind: 'bot', botId: 'alpha' } })
    await memory.add({ layer: 'bot', botId: 'alpha' }, 'ALPHA-ONLY: pnpm test runs tsx.', {
      actor: { kind: 'bot', botId: 'alpha' },
    })
    await memory.add({ layer: 'bot', botId: 'beta' }, 'BETA-ONLY: prefers P0-P3.', {
      actor: { kind: 'bot', botId: 'beta' },
    })

    const alphaDigest = await buildSessionDigest(memory, alpha)
    assert.match(alphaDigest, /# You are Alpha/)
    assert.match(alphaDigest, /bot id `alpha`/)
    assert.match(alphaDigest, /Writes and fixes code\./)
    assert.match(alphaDigest, /\nLabels: coding, testing\n/)
    assert.doesNotMatch(alphaDigest, /## Your labels|noop-orch labels/)
    assert.match(alphaDigest, /recruit-bots/)
    assert.match(alphaDigest, /The user is in Sydney\./)
    assert.match(alphaDigest, /ALPHA-ONLY/)
    assert.doesNotMatch(alphaDigest, /BETA-ONLY/)
    assert.match(alphaDigest, /USER\.md — what you know about the user \(\d+% — 22\/1,375 chars\)/)
    assert.ok(alphaDigest.includes(MEMORY_SAVE_INSTRUCTIONS))

    const betaDigest = await buildSessionDigest(memory, beta)
    assert.match(betaDigest, /Labels: none yet\. Pick yours before you end this turn\./)
    assert.match(betaDigest, /BETA-ONLY/)
    assert.doesNotMatch(betaDigest, /ALPHA-ONLY/)
    assert.match(betaDigest, /The user is in Sydney\./)
    assert.match(betaDigest, /MEMORY\.md — your own notes as Beta \(\d+% — \d+\/2,200 chars\)/)
  })
})

test('only an unlabeled leader gets label setup', async () => {
  await withRoot(async (root) => {
    const bot = await new BotStore(root).create({ name: 'Alpha', harness: 'claude', createdBy: 'user' })
    const memory = new MemoryStore(root)
    const leader = await buildSessionDigest(memory, bot)
    assert.match(leader, /## Your labels\n/)
    for (const aiMemory of [false, true]) {
      const member = await buildSessionDigest(memory, bot, { aiMemory, roleRules: 'Member rules.', member: true })
      assert.doesNotMatch(member, /## Your labels|noop-orch labels --set|Pick yours/)
      assert.match(member, /Member rules\./)
    }
  })
})

test('a leader without an intro gets intro setup; with one it is told to keep it current; members get neither', async () => {
  await withRoot(async (root) => {
    const store = new BotStore(root)
    const memory = new MemoryStore(root)
    const bot = await store.create({ name: 'Alpha', harness: 'claude', createdBy: 'user' })
    for (const aiMemory of [false, true]) {
      const leader = await buildSessionDigest(memory, bot, { aiMemory })
      assert.match(leader, /\nIntro: none yet\. Set yours before you end this turn\.\n/)
      assert.ok(leader.includes(`## Your intro\n${BOT_INTRO_PROMPT}`))
      const member = await buildSessionDigest(memory, bot, { aiMemory, roleRules: 'Member rules.', member: true })
      assert.doesNotMatch(member, /Intro:|## Your intro|noop-orch intro/)
    }
    const withIntro = await store.update('alpha', { intro: 'Good at fixing flaky tests.' })
    for (const aiMemory of [false, true]) {
      const leader = await buildSessionDigest(memory, withIntro, { aiMemory })
      assert.ok(leader.includes(`\nIntro: Good at fixing flaky tests.\n${BOT_INTRO_KEEP_CURRENT}\n`))
      assert.doesNotMatch(leader, /## Your intro/)
      const member = await buildSessionDigest(memory, withIntro, { aiMemory, roleRules: 'Member rules.', member: true })
      assert.match(member, /\nIntro: Good at fixing flaky tests\.\n/)
      assert.ok(!member.includes(BOT_INTRO_KEEP_CURRENT))
    }
  })
})

test('session digest stays within budget even with an oversized hand-edited file', async () => {
  await withRoot(async (root) => {
    const bots = new BotStore(root)
    const memory = new MemoryStore(root)
    const bot = await bots.create({ name: 'Big', harness: 'codex', createdBy: 'user' })
    await writeFile(memory.pathFor({ layer: 'bot', botId: bot.botId }), 'z'.repeat(50_000))
    await mkdir(path.dirname(memory.pathFor({ layer: 'user' })), { recursive: true })
    await writeFile(memory.pathFor({ layer: 'user' }), 'u'.repeat(50_000))
    // The role rules are not counted against the memory budget.
    const digest = await buildSessionDigest(memory, bot)
    assert.ok(digest.length <= 8_000 + LEADER_ROLE_RULES.length, `digest is ${digest.length} chars`)
    assert.ok(!digest.includes('u'.repeat(1_376)), 'USER.md section is capped at its limit')
    assert.match(digest, /# You are Big/)

    const small = await buildSessionDigest(memory, bot, { maxChars: 500, roleRules: 'Rules.' })
    assert.ok(small.length <= 500 + 'Rules.'.length)
    assert.match(small, /…\[truncated\]$/)
  })
})

test('with ai-memory on the digest keeps identity and team rules and drops Noop memory and its save note', async () => {
  await withRoot(async (root) => {
    const bots = new BotStore(root)
    const memory = new MemoryStore(root)
    const alpha = await bots.create({ name: 'Alpha', charter: 'Writes and fixes code.', harness: 'claude', createdBy: 'user' })
    await memory.add({ layer: 'user' }, 'The user is in Sydney.', { actor: { kind: 'bot', botId: 'alpha' } })
    await memory.add({ layer: 'bot', botId: 'alpha' }, 'ALPHA-ONLY: pnpm test runs tsx.', { actor: { kind: 'bot', botId: 'alpha' } })

    const on = await buildSessionDigest(memory, alpha, { aiMemory: true })
    assert.match(on, /# You are Alpha/)
    assert.match(on, /Charter:\nWrites and fixes code\./)
    assert.match(on, /recruit-bots skill/)
    assert.doesNotMatch(on, /USER\.md|MEMORY\.md|Sydney|ALPHA-ONLY|noop-orch memory/)

    const off = await buildSessionDigest(memory, alpha)
    assert.match(off, /Sydney/)
    assert.match(off, /ALPHA-ONLY/)
    assert.ok(off.includes(MEMORY_SAVE_INSTRUCTIONS))
  })
})

test('every digest, with ai-memory on or off, says memory holds no work state', async () => {
  await withRoot(async (root) => {
    const alpha = await new BotStore(root).create({ name: 'Alpha', harness: 'claude', createdBy: 'user' })
    const memory = new MemoryStore(root)
    for (const digest of [
      await buildSessionDigest(memory, alpha, { aiMemory: true }),
      await buildSessionDigest(memory, alpha),
    ]) {
      assert.match(digest, /Never save work state: PR numbers or states, branches, commit SHAs, team members or their assignments/)
      assert.match(digest, /lasting user rules, preferences, decisions, lessons/)
      assert.doesNotMatch(digest, /\(empty\)/)
    }
  })
})
