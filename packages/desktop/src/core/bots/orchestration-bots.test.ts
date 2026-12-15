import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, readdir, realpath, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { promisify } from 'node:util'
import { DesktopOrchestrationCoordinator } from '../orchestration-coordinator'
import { codexMainAgentEnv, codexMainAgentThread } from '../orchestration-guard-fixture'
import { DesktopBotService } from './bot-service'
import type { MemoryEvent } from './memory-store'

const run = promisify(execFile)

type Launch = {
  projectId: string | null
  cwd?: string | null
  accountRef: string | null
  modelRef: string | null
  prompt: string | null
  instructions?: string | null
  aiMemoryEnv?: { AI_MEMORY_WORKSPACE: string; AI_MEMORY_PROJECT: string; AI_MEMORY_HOME: string } | null
  threadId: string
  keys: string[]
}

async function createBotHarness(options: { aiMemory?: boolean } = {}) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'noop-orch-bots-'))
  const root = path.join(dir, 'noop-home')
  const stateDirectory = path.join(dir, 'state')
  const memoryEvents: MemoryEvent[] = []
  const bots = new DesktopBotService({
    root,
    stateDirectory,
    onMemoryEvent: (event) => memoryEvents.push(event),
    aiMemoryEnabled: () => options.aiMemory === true,
  })
  await bots.initialize()
  // The leader chat 'coord' talks to a user-created bot "Noop".
  await bots.createBot({ name: 'Noop', harness: 'claude', createdBy: 'user' })
  await bots.setThreadBot('coord', 'noop')
  const busy = new Map<string, boolean>([['coord', true]])
  const sent = new Map<string, string[]>()
  const launches: Launch[] = []
  const reviews: unknown[] = []
  const coordinator = new DesktopOrchestrationCoordinator({ stateDirectory, onChange: () => undefined, userInputGraceMs: 0 })
  coordinator.setBots(bots)
  coordinator.setHooks({
    async launchWorkerSession(input) {
      const threadId = `worker-${launches.length + 1}`
      launches.push({ ...input, threadId, keys: Object.keys(input).sort() })
      busy.set(threadId, Boolean(input.prompt))
      return { threadId }
    },
    async sendToThread({ threadId, text }) {
      sent.set(threadId, [...(sent.get(threadId) ?? []), text])
      busy.set(threadId, true)
    },
    async interruptThread() {},
    async watchThread() {},
    async readThread(threadId) {
      return { projectId: 'project-1', busy: busy.get(threadId) ?? false, lastAssistantText: '', ...codexMainAgentThread(threadId, busy.get(threadId) ?? false) }
    },
    async ensureBotProject(botId) {
      return `bot-project-${botId}`
    },
    async workerWorktrees() {
      return true
    },
    worktreesRoot: () => path.join(dir, 'worktrees'),
    availableAgentIds: () => ['codex', 'claude'],
    async runReview(input) {
      reviews.push(input)
      return {
        cwd: input.cwd ?? input.callerCwd ?? '/project',
        cwdSource: input.cwd ? ('flag' as const) : ('caller' as const),
        harness: input.harness,
        path: 'prompt' as const,
        target: 'uncommitted changes',
        truncated: false,
        result: {
          findings: [
            { title: 'Null deref', body: 'x may be null', priority: 1 as const, confidence_score: 0.8, code_location: { file: 'a.ts', line_range: { start: 3, end: 4 } } },
          ],
          overall_correctness: 'patch is incorrect' as const,
          overall_explanation: 'One bug.',
          overall_confidence_score: 0.7,
        },
      }
    },
  })
  await coordinator.initialize()
  const bridge = coordinator.bridgeConfig()
  return {
    dir,
    root,
    bots,
    coordinator,
    launches,
    sent,
    busy,
    reviews,
    memoryEvents,
    /** Runs the real `noop-orch` CLI as the given session handle. */
    async cli(handle: string, ...args: string[]) {
      const env: NodeJS.ProcessEnv = {
        ...codexMainAgentEnv(process.env, handle),
        NOOP_ORCHESTRATION_URL: bridge.url,
        NOOP_ORCHESTRATION_TOKEN: bridge.token,
        NOOP_ORCHESTRATION_HANDLE: handle,
      }
      return (await run(process.execPath, [path.join(bridge.binDir, 'noop-orch'), ...args], { env, cwd: dir })).stdout
    },
    async cliFails(handle: string, ...args: string[]) {
      try {
        await this.cli(handle, ...args)
      } catch (error) {
        return String((error as { stderr?: string }).stderr ?? error)
      }
      throw new Error(`noop-orch ${args.join(' ')} unexpectedly succeeded`)
    },
    async dispose() {
      await coordinator.dispose()
      await rm(dir, { recursive: true, force: true })
    },
  }
}

test('recruit --repo with no --bot starts a copy of the caller in that folder, under a -worker name', async () => {
  const h = await createBotHarness()
  try {
    // Not a git repository: the member works in the folder itself.
    const repo = path.join(h.dir, 'repo')
    await mkdir(repo)
    const receipt = await h.coordinator.runCli('recruit', [], { task: 'Fix the flaky test', repo }, 'thread:coord')
    assert.equal(receipt.state, 'ready')
    assert.equal(receipt.name, 'Noop-worker')
    assert.equal(receipt.bot, 'noop')
    assert.equal(receipt.folder, repo)
    assert.equal(receipt.branch, null)
    const launch = h.launches[0]!
    // It runs in the work folder but belongs to its bot's project (never a `cwd:` project).
    assert.equal(launch.cwd, repo)
    assert.equal(launch.projectId, 'bot-project-noop')
    assert.equal(h.bots.threadBotId('worker-1'), 'noop')
    assert.equal(h.coordinator.workFolderOfThread('worker-1'), repo)
    // review from the member roots in its work folder, whatever its thread's projectId.
    await h.coordinator.runCli('review', [], { target: 'uncommitted', agent: 'codex' }, 'thread:worker-1')
    const review = h.reviews.at(-1) as { projectId: string; workFolder?: string }
    assert.equal(review.projectId, 'project-1')
    assert.equal(review.workFolder, repo)
    const where = launch.instructions!.indexOf(`=== WHERE YOU WORK ===\n\nYou work in ${repo}, the user's own folder, not a copy.`)
    assert.ok(where > 0 && where < launch.instructions!.indexOf('=== HOW TO WORK ==='), 'WHERE YOU WORK comes right before HOW TO WORK')
    // A second copy gets the next free name.
    const second = await h.coordinator.runCli('recruit', [], { task: 'Fix the other test', repo }, 'thread:coord')
    assert.equal(second.name, 'Noop-worker-2')
    await assert.rejects(
      h.coordinator.runCli('recruit', [], { task: 'x', repo: 'relative/dir' }, 'thread:coord'),
      /--repo must be an absolute path: relative\/dir/
    )
  } finally {
    await h.dispose()
  }
})

test('recruit by bot uses its harness, account and model, and its first instructions carry its digest and member rules', async () => {
  const h = await createBotHarness()
  try {
    const reviewer = await h.bots.createBot({
      name: 'Reviewer',
      charter: 'Reviews diffs for bugs; ranks findings P0-P3.',
      harness: 'codex',
      accountRef: 'acct-reviewer',
      modelRef: 'codex/openai/gpt-6-luna',
      createdBy: 'user',
    })
    const designer = await h.bots.createBot({ name: 'Designer', charter: 'Designs calm UIs.', harness: 'claude', createdBy: 'user' })
    await h.bots.writeMemory({ layer: 'user' }, [{ action: 'add', content: 'USER-FACT: replies in Chinese' }], { actor: { kind: 'user' } })
    await h.bots.writeMemory({ layer: 'bot', botId: reviewer.botId }, [{ action: 'add', content: 'REVIEWER-NOTE: check auth paths first' }], { actor: { kind: 'user' } })
    await h.bots.writeMemory({ layer: 'bot', botId: designer.botId }, [{ action: 'add', content: 'DESIGNER-NOTE: 8px grid' }], { actor: { kind: 'user' } })

    const listed = JSON.parse(await h.cli('thread:coord', 'bots', '--json')) as { result: { rows: Array<Record<string, unknown>> } }
    assert.deepEqual(listed.result.rows.map((r) => r.botId), ['noop', 'reviewer', 'designer'])
    assert.equal(listed.result.rows[0]!.you, true)

    const receipt = await h.coordinator.runCli('recruit', [], { task: 'Review the diff', bot: 'reviewer' }, 'thread:coord')
    assert.equal(receipt.state, 'ready')
    assert.equal(receipt.name, 'Reviewer')
    assert.equal(receipt.agent, 'codex')
    assert.equal(receipt.temporary, false)
    const launch = h.launches[0]!
    // A member runs in its own bot folder, not the leader's project.
    assert.equal(launch.projectId, 'bot-project-reviewer')
    assert.equal(launch.accountRef, 'acct-reviewer')
    assert.equal(launch.modelRef, 'codex/openai/gpt-6-luna')
    assert.match(launch.instructions!, /^# You are Reviewer[\s\S]*Reviews diffs for bugs[\s\S]*## Team rules \(member\)[\s\S]*USER-FACT: replies in Chinese[\s\S]*REVIEWER-NOTE: check auth paths first/)
    assert.doesNotMatch(launch.instructions!, /DESIGNER-NOTE|Team rules \(leader\)/)
    assert.match(launch.prompt!, /\[1\] From leader · to you · assignment msg-\S+\nReview the diff/)
    // Auth stays on the lane: the launch carries no harness home or config dir.
    assert.deepEqual(launch.keys, ['accountRef', 'cwd', 'idempotencyKey', 'instructions', 'modelRef', 'projectId', 'prompt', 'watch'])
    assert.equal(launch.cwd, null)
    assert.equal(h.bots.threadBotId('worker-1'), reviewer.botId)

    // Same bot twice in one team: refused, pointing at send.
    await assert.rejects(
      h.coordinator.runCli('recruit', [], { task: 'Another review', bot: reviewer.botId }, 'thread:coord'),
      /Reviewer is already in your team\. Give it more work instead: noop-orch send --to Reviewer/
    )
    // Another leader's team may recruit it.
    h.busy.set('coord-2', true)
    await h.bots.setThreadBot('coord-2', 'noop')
    const other = await h.coordinator.runCli('recruit', [], { task: 'Review mine', bot: 'Reviewer' }, 'thread:coord-2')
    assert.equal(other.state, 'ready')
    // Non-recruitable: refused.
    await h.bots.updateBot(designer.botId, { recruitable: false })
    await assert.rejects(h.coordinator.runCli('recruit', [], { task: 'Design it', bot: designer.botId }, 'thread:coord'), /not recruitable/)
  } finally {
    await h.dispose()
  }
})

test("handoff starts the child as the picked bot's chat: its harness account and model, its digest, and its thread-bot record", async () => {
  const h = await createBotHarness()
  try {
    const reviewer = await h.bots.createBot({
      name: 'Reviewer',
      charter: 'Reviews diffs for bugs.',
      harness: 'codex',
      accountRef: 'acct-reviewer',
      modelRef: 'codex/openai/gpt-6-luna',
      createdBy: 'user',
    })
    const { threadId, projectId } = await h.coordinator.handoff({
      fromThreadId: 'coord',
      botId: reviewer.botId,
      prompt: 'Review the last change',
    })
    const launch = h.launches[0]!
    // The child chat runs in the target bot's folder.
    assert.equal(projectId, `bot-project-${reviewer.botId}`)
    assert.equal(launch.projectId, projectId)
    assert.equal(launch.accountRef, 'acct-reviewer')
    assert.equal(launch.modelRef, 'codex/openai/gpt-6-luna')
    assert.match(launch.instructions!, /^# You are Reviewer[\s\S]*Reviews diffs for bugs/)
    assert.equal(h.bots.threadBotId(threadId), reviewer.botId)
    await assert.rejects(
      h.coordinator.handoff({ botId: 'missing', prompt: 'x' }),
      /Bot "missing" does not exist/
    )
  } finally {
    await h.dispose()
  }
})

test('a bot-created bot has createdBy bot:<id>; members cannot create bots; whoami names the team role', async () => {
  const h = await createBotHarness()
  try {
    const created = await h.cli('thread:coord', 'bot-create', '--name', 'Copy Bot', '--harness', 'claude', '--charter', 'Writes release notes.', '--capabilities', 'copywriting,editing')
    assert.match(created, /botId=copy-bot .*createdBy=bot:noop/)
    await h.coordinator.runCli('recruit', [], { task: 'Write notes', bot: 'copy-bot' }, 'thread:coord')
    assert.match(await h.cliFails('thread:worker-1', 'bot-create', '--name', 'X', '--harness', 'claude', '--charter', 'x'), /members cannot create bots/)
    const whoami = await h.cli('thread:worker-1', 'whoami')
    assert.match(whoami, /role=member botId=copy-bot botName="Copy Bot" team=team-\S+ leader=Noop/)
    assert.match(await h.cli('thread:coord', 'whoami'), /handle=thread:coord threadId=coord agent=codex role=leader botId=noop botName=Noop team=team-/)
  } finally {
    await h.dispose()
  }
})

test('bot-update edits a bot by name through the bot service', async () => {
  const h = await createBotHarness()
  try {
    await h.bots.createBot({ name: 'Copy Bot', charter: 'Writes release notes.', harness: 'claude', createdBy: 'user' })
    const out = await h.cli('thread:coord', 'bot-update', '--bot', 'Copy Bot', '--charter', 'Writes changelogs.', '--harness', 'codex', '--capabilities', 'copywriting,editing')
    assert.match(out, /botId=copy-bot .*harness=codex/)
    const bot = await h.bots.bots.get('copy-bot')
    assert.equal(bot?.charter, 'Writes changelogs.')
    assert.equal(bot?.harness, 'codex')
    assert.deepEqual(bot?.capabilities, ['copywriting', 'editing'])
  } finally {
    await h.dispose()
  }
})

test('bot-update sets an intro and clears it with an empty value', async () => {
  const h = await createBotHarness()
  try {
    await h.bots.createBot({ name: 'Copy Bot', harness: 'claude', createdBy: 'user' })
    await h.cli('thread:coord', 'bot-update', '--bot', 'Copy Bot', '--intro', 'Good at release notes.')
    assert.equal((await h.bots.bots.get('copy-bot'))?.intro, 'Good at release notes.')
    await h.cli('thread:coord', 'bot-update', '--bot', 'Copy Bot', '--intro', '')
    assert.equal((await h.bots.bots.get('copy-bot'))?.intro, undefined)
  } finally {
    await h.dispose()
  }
})

test('intro reads and sets the caller bot intro; members cannot set it; a bot-layer memory write nudges it', async () => {
  const h = await createBotHarness()
  try {
    const empty = await h.coordinator.runCli('intro', [], {}, 'thread:coord')
    assert.equal(empty.intro, null)
    assert.match(String(empty.guidance), /noop-orch intro --set "<sentence>"/)
    const set = await h.coordinator.runCli('intro', [], { set: 'Good at  release\nnotes.' }, 'thread:coord')
    assert.deepEqual(set, { botId: 'noop', name: 'Noop', intro: 'Good at release notes.' })
    assert.equal((await h.coordinator.runCli('intro', [], {}, 'thread:coord')).intro, 'Good at release notes.')
    await assert.rejects(h.coordinator.runCli('intro', [], { set: 'x'.repeat(141) }, 'thread:coord'), /intro must be at most 140 characters/)

    const botWrite = await h.coordinator.runCli('memory', ['add'], { layer: 'bot', body: 'NOTE: ships weekly' }, 'thread:coord')
    assert.match(String(botWrite.intro), /^Your memory changed\. If it changes what you are good at, update your intro: noop-orch intro --set "<sentence>"\.$/)
    assert.equal(botWrite.currentIntro, 'Good at release notes.')
    const userWrite = await h.coordinator.runCli('memory', ['add'], { layer: 'user', body: 'USER-TZ: Sydney' }, 'thread:coord')
    assert.equal('intro' in userWrite, false)

    await h.bots.createBot({ name: 'Reviewer', charter: 'Reviews.', harness: 'codex', createdBy: 'user' })
    await h.coordinator.runCli('recruit', [], { task: 'Review', bot: 'reviewer' }, 'thread:coord')
    await assert.rejects(
      h.coordinator.runCli('intro', [], { set: 'Good at reviews.' }, 'thread:worker-1'),
      /A team member does not set the intro: it belongs to the bot across all its chats\. Carry on with your assignment\.$/
    )
    assert.equal((await h.bots.bots.get('reviewer'))?.intro, undefined)
    const memberWrite = await h.coordinator.runCli('memory', ['add'], { layer: 'bot', body: 'REVIEWER-NOTE: terse' }, 'thread:worker-1')
    assert.equal('intro' in memberWrite, false)
  } finally {
    await h.dispose()
  }
})

test("handoff starts the bot's own chat as a handoff from the calling chat", async () => {
  const h = await createBotHarness()
  try {
    await h.bots.createBot({ name: 'Reviewer', charter: 'Reviews diffs for bugs.', harness: 'codex', createdBy: 'user' })
    const out = JSON.parse(await h.cli('thread:coord', 'handoff', '--bot', 'Reviewer', '--task', 'Review the last change', '--json')) as {
      result: { threadId: string; botId: string; name: string }
    }
    assert.equal(out.result.botId, 'reviewer')
    assert.equal(out.result.name, 'Reviewer')
    assert.equal(h.launches[0]!.prompt, 'Review the last change')
    assert.equal(h.bots.threadBotId(out.result.threadId), 'reviewer')
    const lineage = h.coordinator.snapshot().lineage[out.result.threadId]!
    assert.equal(lineage.parentThreadId, 'coord')
    assert.equal(lineage.relation, 'handoff')
  } finally {
    await h.dispose()
  }
})

test('decline returns the assignment to the leader; only members with an assignment decline', async () => {
  const h = await createBotHarness()
  try {
    const started = await h.coordinator.runCli('recruit', [], { task: 'Translate the docs to Klingon', agent: 'codex' }, 'thread:coord')
    assert.equal(started.name, 'codex-1')
    assert.match(await h.cli('thread:worker-1', 'decline', '--reason', 'Outside my charter; a copywriter bot fits better.'), /messageId=msg-/)
    const party = h.coordinator.snapshot().parties.find((p) => p.name === 'codex-1')!
    assert.equal(party.status, 'idle')
    assert.equal(party.assignment, null)
    h.busy.set('coord', false)
    await h.coordinator.handleTurnSettled({ threadId: 'coord', status: 'completed' })
    assert.match(h.sent.get('coord')!.at(-1)!, /From codex-1 · to you · decline msg-\S+\nOutside my charter/)
    await assert.rejects(h.coordinator.runCli('decline', [], { reason: 'no' }, 'thread:coord'), /decline comes only from members/)
    await assert.rejects(h.coordinator.runCli('decline', [], { reason: 'again' }, 'thread:worker-1'), /no open assignment/)
  } finally {
    await h.dispose()
  }
})

test("memory saved in one session is in the next session's instructions; bot memory is private, USER.md shared; concurrent saves keep every entry", async () => {
  const h = await createBotHarness()
  try {
    const reviewer = await h.bots.createBot({ name: 'Reviewer', charter: 'Reviews.', harness: 'codex', createdBy: 'user' })
    // Session 1: the leader (default bot Noop) saves to its own memory and to USER.md.
    assert.match(await h.cli('thread:coord', 'memory', 'add', '--layer', 'bot', '--body', 'NOOP-NOTE: this repo uses pnpm'), /saved=true layer=bot/)
    assert.match(await h.cli('thread:coord', 'memory', 'add', '--layer', 'user', '--body', 'USER-TZ: Sydney'), /saved=true layer=user/)
    assert.deepEqual(h.memoryEvents.map((e) => [e.layer, e.botId, e.by, e.threadId]), [
      ['bot', 'noop', 'bot:noop', 'coord'],
      ['user', 'noop', 'bot:noop', 'coord'],
    ])
    // Session 2 of the same bot (a new chat) starts with both.
    const next = await h.bots.prepareThreadStart({ projectId: 'project-1', idempotencyKey: 'k', botId: 'noop' })
    assert.equal(next.botId, 'noop')
    assert.match(String(next.params.instructions), /NOOP-NOTE: this repo uses pnpm/)
    assert.match(String(next.params.instructions), /USER-TZ: Sydney/)
    // Another bot gets USER.md but not Noop's own notes.
    const other = await h.bots.prepareThreadStart({ projectId: 'project-1', idempotencyKey: 'k', botId: reviewer.botId })
    assert.equal('botId' in other.params, false)
    assert.match(String(other.params.instructions), /# You are Reviewer[\s\S]*USER-TZ: Sydney/)
    assert.doesNotMatch(String(other.params.instructions), /NOOP-NOTE/)
    await assert.rejects(h.bots.prepareThreadStart({ botId: 'ghost' }), /does not exist/)
    // A chat started without a bot gets no bot instructions.
    const plain = await h.bots.prepareThreadStart({ projectId: 'project-1', idempotencyKey: 'k' })
    assert.equal(plain.botId, null)
    assert.equal(plain.params.instructions, undefined)

    // A recruited member writes its own bot memory, never the leader's.
    await h.coordinator.runCli('recruit', [], { task: 'Review', bot: reviewer.botId }, 'thread:coord')
    await h.cli('thread:worker-1', 'memory', 'add', '--layer', 'bot', '--body', 'REVIEWER-NOTE: coord likes terse findings')
    assert.match(await h.cli('thread:worker-1', 'memory', 'list', '--layer', 'bot'), /REVIEWER-NOTE/)
    assert.doesNotMatch(await h.cli('thread:coord', 'memory', 'list', '--layer', 'bot'), /REVIEWER-NOTE/)
    // patch and remove by a unique part.
    await h.cli('thread:coord', 'memory', 'patch', '--layer', 'user', '--old', 'Sydney', '--body', 'USER-TZ: Melbourne')
    assert.match(await h.cli('thread:coord', 'memory', 'list', '--layer', 'user'), /USER-TZ: Melbourne/)
    await h.cli('thread:coord', 'memory', 'remove', '--layer', 'user', '--old', 'Melbourne')
    assert.doesNotMatch(await h.cli('thread:coord', 'memory', 'list', '--layer', 'user'), /USER-TZ/)

    // Concurrent saves from two sessions do not clobber each other.
    await Promise.all(
      Array.from({ length: 12 }, (_, i) =>
        h.cli(i % 2 === 0 ? 'thread:coord' : 'thread:worker-1', 'memory', 'add', '--layer', 'user', '--body', `FACT-${i}`)
      )
    )
    const user = await h.bots.memory.read({ layer: 'user' })
    for (let i = 0; i < 12; i++) assert.ok(user.entries.some((e) => e.text === `FACT-${i}`), `FACT-${i} kept`)

    // Only the Noop home is written: no harness config dirs appear.
    assert.deepEqual((await readdir(h.root)).sort(), ['bots', 'memory'])
  } finally {
    await h.dispose()
  }
})

test('review runs the reviewer bot on its harness and returns the findings in the receipt', async () => {
  const h = await createBotHarness()
  try {
    await h.bots.createBot({ name: 'Reviewer', charter: 'Reviews.', harness: 'codex', accountRef: 'acct-reviewer', createdBy: 'user' })
    const receipt = JSON.parse(await h.cli('thread:coord', 'review', '--target', 'base:main', '--bot', 'reviewer', '--json')) as {
      result: { repo: string; repoChosenBy: string; verdict: string; findings: number; p1: number; review: { findings: Array<{ title: string }> } }
    }
    // The shim sends the agent's own cwd so review can run git in the repo the agent is in.
    const shimCwd = await realpath(h.dir)
    assert.equal(receipt.result.repo, shimCwd)
    assert.equal(receipt.result.repoChosenBy, 'your cwd')
    assert.equal(receipt.result.verdict, 'patch is incorrect')
    assert.equal(receipt.result.findings, 1)
    assert.equal(receipt.result.p1, 1)
    assert.equal(receipt.result.review.findings[0]!.title, 'Null deref')
    assert.deepEqual(h.reviews[0], {
      projectId: 'project-1',
      harness: 'codex',
      accountRef: 'acct-reviewer',
      modelRef: null,
      target: { type: 'baseBranch', branch: 'main' },
      cwd: null,
      callerCwd: shimCwd,
    })
    const withCwd = await h.cli('thread:coord', 'review', '--target', 'commit:2fb470b', '--bot', 'reviewer', '--cwd', 'personal-site')
    assert.match(withCwd, /repo=personal-site repoChosenBy=--cwd /)
    const second = h.reviews[1] as { cwd: string; callerCwd: string; target: unknown }
    assert.equal(second.cwd, 'personal-site')
    assert.equal(second.callerCwd, shimCwd)
    assert.deepEqual(second.target, { type: 'commit', sha: '2fb470b' })
    assert.match(await h.cliFails('thread:coord', 'review', '--target', 'yesterday', '--agent', 'claude'), /--target must be/)
  } finally {
    await h.dispose()
  }
})

test("a chat's bot survives a restart, and an unassigned thread has no bot", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'noop-bot-service-'))
  try {
    const options = { root: path.join(dir, 'home'), stateDirectory: path.join(dir, 'state') }
    const first = new DesktopBotService(options)
    await first.initialize()
    assert.deepEqual((await first.bots.list()).bots, [])
    const reviewer = await first.createBot({ name: 'Reviewer', harness: 'codex', createdBy: 'user' })
    await first.setThreadBot('thread-a', reviewer.botId)
    const second = new DesktopBotService(options)
    await second.initialize()
    assert.equal(second.threadBotId('thread-a'), reviewer.botId)
    assert.equal(second.threadBotId('thread-never-assigned'), null)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('deleting a bot drops every thread mapping to it, so a new bot reusing the id starts clean', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'noop-bot-service-'))
  try {
    const options = { root: path.join(dir, 'home'), stateDirectory: path.join(dir, 'state') }
    const service = new DesktopBotService(options)
    await service.initialize()
    const gamma = await service.createBot({ name: 'gamma', harness: 'codex', createdBy: 'user' })
    await service.setThreadBot('thread-closed-earlier', gamma.botId)
    await service.setThreadBot('thread-other', 'noop')
    await service.deleteBot(gamma.botId)
    const again = await service.createBot({ name: 'gamma', harness: 'codex', createdBy: 'user' })
    assert.equal(again.botId, gamma.botId)
    const reloaded = new DesktopBotService(options)
    await reloaded.initialize()
    assert.deepEqual(reloaded.threadBots(), { 'thread-other': 'noop' })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test("with ai-memory on, a bot chat's thread/start carries its ai-memory env (never the caller's) and the brief marker is written", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'noop-bot-service-'))
  try {
    let aiMemory = false
    const root = path.join(dir, 'home')
    const service = new DesktopBotService({ root, stateDirectory: path.join(dir, 'state'), aiMemoryEnabled: () => aiMemory })
    await service.initialize()
    const bot = await service.createBot({ name: 'New Bot 2', harness: 'codex', createdBy: 'user' })
    const briefHome = path.join(root, 'ai-memory', 'brief-home')
    const forged = { AI_MEMORY_WORKSPACE: 'elsewhere', AI_MEMORY_PROJECT: 'elsewhere', AI_MEMORY_HOME: '/elsewhere' }

    const off = await service.prepareThreadStart({ projectId: 'p', botId: bot.botId, aiMemoryEnv: forged })
    assert.equal(off.params.aiMemoryEnv, undefined)
    assert.match(String(off.params.instructions), /noop-orch memory/)

    aiMemory = true
    const on = await service.prepareThreadStart({ projectId: 'p', botId: bot.botId, aiMemoryEnv: forged })
    assert.deepEqual(on.params.aiMemoryEnv, {
      AI_MEMORY_WORKSPACE: `bot-${bot.botId}`,
      AI_MEMORY_PROJECT: 'new-bot-2',
      AI_MEMORY_HOME: briefHome,
    })
    assert.equal(on.params.botId, undefined)
    assert.doesNotMatch(String(on.params.instructions), /noop-orch memory/)
    assert.equal(await readFile(path.join(briefHome, '.ai-memory.toml'), 'utf8'), '[briefing]\ninject_on_session_start = "true"\n')

    await service.updateBot(bot.botId, { name: 'Reviewer' })
    const renamed = await service.prepareThreadStart({ projectId: 'p', botId: bot.botId })
    assert.equal((renamed.params.aiMemoryEnv as { AI_MEMORY_PROJECT: string }).AI_MEMORY_PROJECT, 'reviewer')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test("with ai-memory on, a recruited bot's launch carries the bot's ai-memory env", async () => {
  const h = await createBotHarness({ aiMemory: true })
  try {
    const reviewer = await h.bots.createBot({ name: 'Reviewer', harness: 'codex', accountRef: 'acct-reviewer', createdBy: 'user' })
    await h.coordinator.runCli('recruit', [], { task: 'Review the diff', bot: 'reviewer' }, 'thread:coord')
    const launch = h.launches[0]!
    assert.deepEqual(launch.aiMemoryEnv, {
      AI_MEMORY_WORKSPACE: `bot-${reviewer.botId}`,
      AI_MEMORY_PROJECT: 'reviewer',
      AI_MEMORY_HOME: path.join(h.root, 'ai-memory', 'brief-home'),
    })
    assert.doesNotMatch(launch.instructions!, /noop-orch memory/)
  } finally {
    await h.dispose()
  }
})

test('a temporary bot records into its own ai-memory scope, is hidden from bots, and is deleted with its team', async () => {
  const h = await createBotHarness({ aiMemory: true })
  try {
    await h.coordinator.runCli('recruit', [], { task: 'Fix the failing test', agent: 'codex', name: 'fixer' }, 'thread:coord')
    const launch = h.launches[0]!
    assert.equal(launch.aiMemoryEnv?.AI_MEMORY_WORKSPACE, 'bot-fixer')
    assert.equal(launch.aiMemoryEnv?.AI_MEMORY_PROJECT, 'fixer')
    assert.equal(launch.projectId, 'bot-project-fixer')
    assert.match(launch.instructions!, /^# You are fixer\n[\s\S]*## Team rules \(member\)/)
    assert.equal(h.bots.threadBots()[launch.threadId], 'fixer')
    assert.doesNotMatch(await h.cli('thread:coord', 'bots'), /fixer/)
    await h.coordinator.runCli('stop', ['fixer'], {}, 'thread:coord')
    assert.equal(await h.bots.bots.get('fixer'), null)
    assert.equal(h.bots.threadBots()[launch.threadId], undefined)
  } finally {
    await h.dispose()
  }
})
