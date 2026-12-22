import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { promisify } from 'node:util'
import { ScheduledMessages } from '../app-server-daemon/schedules'
import { DesktopBotService } from './bots'
import { DesktopOrchestrationCoordinator, LOOP_GUARD_LIMIT } from './orchestration-coordinator'
import { formatLeaderNextStep } from './orchestration-prompts'
import { codexMainAgentEnv, codexMainAgentThread } from './orchestration-guard-fixture'

const run = promisify(execFile)

type FakeThread = {
  busy: boolean
  sent: string[]
  instructions?: string | null
  driverId?: string
  title?: string
  preview?: string
}

/**
 * A leader chat `lead` on Codex, bots, and a coordinator whose member threads
 * are fakes. Like the host's watcher, the fakes report turn starts (a turn
 * already running when the watch begins included); `settle` reports the stop.
 */
async function createTeamHarness() {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'noop-team-test-'))
  const root = path.join(dir, 'home')
  const stateDirectory = path.join(dir, 'state')
  const bots = new DesktopBotService({ root, stateDirectory })
  await bots.initialize()
  // The leader chat 'lead' talks to a user-created bot "Noop".
  await bots.createBot({ name: 'Noop', harness: 'codex', createdBy: 'user' })
  await bots.setThreadBot('lead', 'noop')
  const threads = new Map<string, FakeThread>([['lead', { busy: true, sent: [] }]])
  const interrupted: string[] = []
  const pinnedTitles: Array<{ threadId: string; title: string }> = []
  const steered: Array<{ threadId: string; text: string }> = []
  const steer = { fails: false }
  let launches = 0
  const coordinator = new DesktopOrchestrationCoordinator({ stateDirectory, onChange: () => undefined, userInputGraceMs: 0 })
  coordinator.setBots(bots)
  coordinator.setHooks({
    schedules: new ScheduledMessages(stateDirectory, async () => ({}), async () => false),
    async launchWorkerSession({ prompt, instructions }) {
      launches += 1
      const threadId = `member-${launches}`
      threads.set(threadId, { busy: Boolean(prompt), sent: prompt ? [prompt] : [], instructions })
      if (prompt) coordinator.handleTurnStarted({ threadId })
      return { threadId }
    },
    async sendToThread({ threadId, text }) {
      const thread = threads.get(threadId)!
      thread.sent.push(text)
      thread.busy = true
      coordinator.handleTurnStarted({ threadId })
    },
    async steerThread(input) {
      if (steer.fails) throw new Error('turn/steer failed')
      steered.push(input)
    },
    async interruptThread(threadId) {
      interrupted.push(threadId)
      threads.get(threadId)!.busy = false
    },
    async watchThread(threadId) {
      if (threads.get(threadId)?.busy) coordinator.handleTurnStarted({ threadId })
    },
    async readThread(threadId) {
      const thread = threads.get(threadId)!
      return {
        projectId: 'project-1',
        busy: thread.busy,
        lastAssistantText: 'last words',
        ...codexMainAgentThread(threadId, thread.busy),
        ...(thread.driverId ? { driverId: thread.driverId } : {}),
        ...(thread.title ? { title: thread.title } : {}),
        ...(thread.preview ? { preview: thread.preview } : {}),
      }
    },
    async pinThreadTitle(input) {
      pinnedTitles.push(input)
    },
    async ensureBotProject(botId) {
      return `bot-project-${botId}`
    },
    availableAgentIds: () => ['codex', 'claude'],
  })
  await coordinator.initialize()
  const cli = (handle: string, command: string, flags: Record<string, string | true> = {}, args: string[] = []) =>
    coordinator.runCli(command, args, flags, handle)
  const settle = async (threadId: string) => {
    threads.get(threadId)!.busy = false
    await coordinator.handleTurnSettled({ threadId, status: 'completed' })
  }
  const recruit = async (name: string, agent = 'codex') => {
    threads.get('lead')!.busy = true
    const receipt = await cli('thread:lead', 'recruit', { agent, name, task: `Task for ${name}` })
    assert.equal(receipt.state, 'ready', String(receipt.lastError))
    const party = coordinator.snapshot().parties.find((p) => p.name === name && p.status !== 'stopped')!
    return party.threadId!
  }
  return {
    dir,
    root,
    bots,
    coordinator,
    threads,
    interrupted,
    pinnedTitles,
    steered,
    steer,
    cli,
    settle,
    recruit,
    teamId: () => coordinator.snapshot().teams[0]!.teamId,
    messages: () => coordinator.snapshot().messages,
    async dispose() {
      await coordinator.dispose()
      await rm(dir, { recursive: true, force: true })
    },
  }
}

test('a bot can pause and resume a daily schedule only in its own chat', async t => {
  const h = await createTeamHarness()
  t.after(() => h.dispose())
  const schedule = (action: string, flags: Record<string, string> = {}) =>
    h.cli('thread:lead', 'schedule', flags, [action])
  const { id } = await schedule('add', { daily: '10:00', body: 'Review training' })
  assert.ok(typeof id === 'string')
  const flags = { id }
  const original = (await schedule('list')).rows
  assert.ok(Array.isArray(original))
  await h.bots.setThreadBot('other', 'noop')
  await assert.rejects(h.cli('thread:other', 'schedule', flags, ['pause']), /not found in this chat/)
  assert.equal((await schedule('pause', flags)).enabled, false)
  assert.deepEqual((await schedule('list')).rows, [{ ...original[0], enabled: false }])
  await schedule('resume', flags)
  assert.deepEqual((await schedule('list')).rows, original)
})

test('recruit starts a team of bots; the real CLI and skill speak the new commands', async () => {
  const h = await createTeamHarness()
  try {
    const bridge = h.coordinator.bridgeConfig()
    const cliAs = async (handle: string | null, ...args: string[]) => {
      const env: NodeJS.ProcessEnv = { ...codexMainAgentEnv(process.env, handle), NOOP_ORCHESTRATION_URL: bridge.url, NOOP_ORCHESTRATION_TOKEN: bridge.token }
      if (handle) env.NOOP_ORCHESTRATION_HANDLE = handle
      else delete env.NOOP_ORCHESTRATION_HANDLE
      return (await run(process.execPath, [path.join(bridge.binDir, 'noop-orch'), ...args], { env })).stdout
    }
    assert.match(await cliAs(null, 'help'), /recruit \[--bot <id\|name> \| --agent <agent>.*\[--repo <dir>\]/)
    assert.deepEqual(await readdir(path.join(bridge.skillsDir, 'skills')), ['recruit-bots'])
    assert.match(await readFile(path.join(bridge.skillsDir, 'skills', 'recruit-bots', 'SKILL.md'), 'utf8'), /noop-orch recruit --bot/)
    await assert.rejects(cliAs('thread:lead', 'worker-start', '--spec', 'x'), /Unknown noop-orch command: worker-start/)

    const recruited = await cliAs('thread:lead', 'recruit', '--agent', 'codex', '--charter', 'Fixes git.', '--task', 'Fix the repo')
    assert.match(recruited, /^name=codex-1 team=team-\S+ state=ready bot=codex-1 temporary=true agent=codex/)
    const snap = h.coordinator.snapshot()
    assert.equal(snap.teams.length, 1)
    assert.deepEqual(
      snap.parties.map((p) => [p.name, p.role, p.botId, p.temporary, p.status]),
      [
        ['Noop', 'leader', 'noop', false, 'working'],
        ['codex-1', 'member', 'codex-1', true, 'working'],
      ]
    )
    // A temporary bot is a bot with its charter; it is hidden only by the app's bot list.
    assert.equal((await h.bots.bots.get('codex-1'))!.temporary, true)
    // Its session instructions are its normal digest plus the member role rules.
    const instructions = h.threads.get('member-1')!.instructions!
    assert.match(instructions, /^# You are codex-1\n[\s\S]*Charter:\nFixes git\.[\s\S]*## Team rules \(member\)\n\nYou are codex-1, a member of a Noop team led by Noop/)
    // The first turn is the assignment rendered as a batch with the roster.
    assert.match(h.threads.get('member-1')!.sent[0]!, /^──── Noop team messages · 1 for codex-1 ────\nTeam: leader = Noop \(codex, working\) · codex-1 \(codex, starting, temporary\)\n\n\[1\] From leader · to you · assignment msg-\S+\nFix the repo/)
    assert.equal(h.messages()[0]!.pendingFor.length, 0)
  } finally {
    await h.dispose()
  }
})

test('names resolve only inside the caller team; leader-only recruit and stop', async () => {
  const h = await createTeamHarness()
  try {
    const alice = await h.recruit('alice')
    await h.recruit('bob', 'claude')
    // A second leader chat with its own team cannot reach alice.
    h.threads.set('other', { busy: true, sent: [] })
    // A chat without a bot cannot lead a team.
    await assert.rejects(h.cli('thread:other', 'recruit', { agent: 'codex', name: 'carol', task: 'Other work' }), /not a bot/)
    await h.bots.setThreadBot('other', 'noop')
    await h.cli('thread:other', 'recruit', { agent: 'codex', name: 'carol', task: 'Other work' })
    await assert.rejects(h.cli('thread:other', 'send', { to: 'alice', body: 'hi' }), /No "alice" in your team\. Use leader, team, or a member: carol\./)
    // Names are case-insensitive; `leader` and the leader's bot name are the leader.
    h.threads.get(alice)!.busy = true
    assert.equal((await h.cli(`thread:${alice}`, 'send', { to: 'BOB', body: 'x' })).to, 'bob')
    assert.equal((await h.cli(`thread:${alice}`, 'send', { to: 'Noop', body: 'x' })).to, 'leader')
    await assert.rejects(h.cli(`thread:${alice}`, 'send', { to: 'user', body: 'x' }), /members never message the user/)
    // Members cannot recruit or stop.
    await assert.rejects(h.cli(`thread:${alice}`, 'recruit', { agent: 'codex', task: 'x' }), /You are alice, a team member; members cannot recruit/)
    await assert.rejects(h.cli(`thread:${alice}`, 'stop', { all: true }), /members cannot stop members/)
    await assert.rejects(h.cli('thread:lead', 'recruit', { agent: 'codex', name: 'alice', task: 'x' }), /"alice" is already in your team/)
    await assert.rejects(h.cli('thread:lead', 'recruit', { agent: 'codex', name: 'team', task: 'x' }), /"team" is reserved/)
    // Only members send done/decline.
    await assert.rejects(h.cli('thread:lead', 'done', { outcome: 'succeeded', report: 'x' }), /done comes only from members; you lead this team/)

    // stop <name>, then stop --all ends the team and deletes its temporary bots.
    const stopped = await h.cli('thread:lead', 'stop', {}, ['bob'])
    assert.equal(stopped.stopped, 1)
    assert.equal(stopped.teamEnded, null)
    await assert.rejects(h.cli(`thread:${alice}`, 'send', { to: 'bob', body: 'x' }), /bob is stopped; it is no longer in the team/)
    const all = await h.cli('thread:lead', 'stop', { all: true })
    assert.equal(all.teamEnded, true)
    const team = h.coordinator.snapshot().teams.find((t) => t.leaderThreadId === 'lead')!
    assert.ok(team.endedAt)
    assert.equal(await h.bots.bots.get('alice'), null)
    assert.equal(await h.bots.bots.get('bob'), null)
    assert.ok(h.interrupted.includes(alice))
  } finally {
    await h.dispose()
  }
})

test('a channel post fans out to every other party with per-recipient pending state', async () => {
  const h = await createTeamHarness()
  try {
    const alice = await h.recruit('alice')
    const bob = await h.recruit('bob')
    // alice posts to the channel while bob is still busy and the leader is busy.
    h.threads.get(alice)!.busy = true
    const { messageId } = await h.cli(`thread:${alice}`, 'send', { to: 'team', body: 'Schema is in db/schema.sql' })
    const post = () => h.messages().find((m) => m.messageId === messageId)!
    assert.deepEqual([...post().pendingFor].sort(), ['bob', 'leader'])
    await h.settle(bob)
    assert.deepEqual(post().pendingFor, ['leader'])
    assert.match(h.threads.get(bob)!.sent.at(-1)!, /\[1\] From alice · to the team channel · message msg-\S+\nSchema is in db\/schema\.sql/)
    await h.settle('lead')
    assert.deepEqual(post().pendingFor, [])

    // A member-to-member message wakes only its recipient; the leader sees it with inbox --team.
    h.threads.get(alice)!.busy = true
    const sentBefore = h.threads.get('lead')!.sent.length
    const dm = await h.cli(`thread:${alice}`, 'send', { to: 'bob', body: 'Please rebase' })
    await h.settle('lead')
    assert.equal(h.threads.get('lead')!.sent.length, sentBefore)
    const teamInbox = await h.cli('thread:lead', 'inbox', { team: true })
    assert.ok((teamInbox.rows as Array<{ messageId: string }>).some((r) => r.messageId === dm.messageId))
    assert.equal(((await h.cli('thread:lead', 'inbox')).rows as Array<{ messageId: string }>).some((r) => r.messageId === dm.messageId), false)

    // Every recipient gets all its pending messages in one turn.
    h.threads.get('lead')!.busy = true
    await h.cli('thread:lead', 'send', { to: 'bob', body: 'Also add a test' })
    const turnsBefore = h.threads.get(bob)!.sent.length
    await h.settle(bob)
    assert.equal(h.threads.get(bob)!.sent.length, turnsBefore + 1)
    assert.match(h.threads.get(bob)!.sent.at(-1)!, /Noop team messages · 2 for bob[\s\S]*Please rebase[\s\S]*Also add a test/)
  } finally {
    await h.dispose()
  }
})

test('steering a pending message into a running turn clears it for that party only when the steer succeeds', async () => {
  const h = await createTeamHarness()
  try {
    const alice = await h.recruit('alice')
    const { messageId } = await h.coordinator.postToTeam({ teamId: h.teamId(), body: 'Use the v2 schema', mentions: ['alice'] })
    const post = () => h.messages().find((m) => m.messageId === messageId)!
    assert.deepEqual(post().pendingFor, ['alice'])

    h.steer.fails = true
    await assert.rejects(h.coordinator.steerPendingMessage({ messageId, party: 'alice' }), /turn\/steer failed/)
    assert.deepEqual(post().pendingFor, ['alice'])

    h.steer.fails = false
    await h.coordinator.steerPendingMessage({ messageId, party: 'alice' })
    assert.deepEqual(post().pendingFor, [])
    assert.equal(h.steered.length, 1)
    assert.equal(h.steered[0]!.threadId, alice)
    assert.match(h.steered[0]!.text, /Use the v2 schema/)
  } finally {
    await h.dispose()
  }
})

test('dropping a pending message clears it for that party and the assignment it created', async () => {
  const h = await createTeamHarness()
  try {
    const alice = await h.recruit('alice')
    await h.cli(`thread:${alice}`, 'done', { outcome: 'succeeded', report: 'Status: done' })
    const { messageId } = await h.coordinator.postToTeam({ teamId: h.teamId(), body: 'Now port the parser', mentions: ['alice'] })
    const party = () => h.coordinator.snapshot().parties.find((p) => p.name === 'alice')!
    assert.equal(party().assignment, 'Now port the parser')
    assert.deepEqual(h.messages().find((m) => m.messageId === messageId)!.pendingFor, ['alice'])

    await h.coordinator.dropPendingMessage({ messageId, party: 'alice' })
    assert.deepEqual(h.messages().find((m) => m.messageId === messageId)!.pendingFor, [])
    assert.equal(party().assignment, null)
    await assert.rejects(h.coordinator.dropPendingMessage({ messageId, party: 'alice' }), /not pending for alice/)
  } finally {
    await h.dispose()
  }
})

test('formatLeaderNextStep gives the leader where the work is and the next step', () => {
  const name = 'UI Polish-worker'
  const base = { name, messageId: 'msg-7', outcome: '' }
  assert.deepEqual(
    formatLeaderNextStep({
      ...base,
      kind: 'done',
      outcome: 'succeeded',
      workFolder: { folder: '/wt/app/UI Polish-worker', repoRoot: '/repo/app', branch: 'noop/ui-polish' },
    }),
    [
      'Work: /wt/app/UI Polish-worker on branch noop/ui-polish (a worktree of /repo/app).',
      'Next: check the evidence against the acceptance criteria. If it holds, run `noop-orch stop "UI Polish-worker"` and give the user the result (name the branch and folder if there are any); if it does not, send the gap with `noop-orch send --to "UI Polish-worker" --body "<gap>"`.',
    ]
  )
  assert.deepEqual(formatLeaderNextStep({ ...base, kind: 'done', outcome: 'failed', workFolder: { folder: '/src/app' } }), [
    'Work: /src/app (the folder itself, no worktree).',
    'Next: a reported failure is a failure. Send guidance with `noop-orch send --to "UI Polish-worker" --body "<guidance>"`, or stop it with `noop-orch stop "UI Polish-worker"` and give the task to someone else or tell the user.',
  ])
  assert.equal(formatLeaderNextStep({ ...base, kind: 'done', outcome: 'succeeded' }).length, 1)
  assert.deepEqual(formatLeaderNextStep({ ...base, kind: 'decline' }), [
    'Next: "UI Polish-worker" is not doing this. Recruit someone else, do it yourself, or tell the user; run `noop-orch stop "UI Polish-worker"` if you have nothing else for it.',
  ])
  assert.deepEqual(formatLeaderNextStep({ ...base, kind: 'question' }), [
    'Next: answer with `noop-orch reply --id msg-7 --body "<answer>"` (use the real id). If only the user can answer, ask the user in your own words first, then reply.',
  ])
  for (const kind of ['message', 'reply', 'escalation']) assert.deepEqual(formatLeaderNextStep({ ...base, kind }), [])
})

test('done goes to the leader; a member turn that ends without done escalates once', async () => {
  const h = await createTeamHarness()
  try {
    const alice = await h.recruit('alice')
    await h.settle(alice)
    let escalations = h.messages().filter((m) => m.kind === 'escalation')
    assert.equal(escalations.length, 1)
    assert.match(escalations[0]!.body, /alice ended its turn and has sent no team message since its assignment[\s\S]*last words/)
    await h.settle(alice)
    assert.equal(h.messages().filter((m) => m.kind === 'escalation').length, 1)

    h.threads.get(alice)!.busy = true
    await h.cli(`thread:${alice}`, 'done', { outcome: 'succeeded', report: 'Status: done\nCommands run:\n- `pnpm test` → 0\nEvidence:\n- 12 passed' })
    assert.equal(h.coordinator.snapshot().parties.find((p) => p.name === 'alice')!.assignment, null)
    await h.settle(alice)
    await h.settle('lead')
    assert.match(h.threads.get('lead')!.sent.at(-1)!, /From alice · to you · done msg-\S+\nOutcome: succeeded[\s\S]*Report: status=done files=0 commands=1 evidence=1 .*\nNext: check the evidence against the acceptance criteria\. If it holds, run `noop-orch stop "alice"`/)
    await assert.rejects(h.cli(`thread:${alice}`, 'done', { outcome: 'succeeded', report: 'again' }), /no open assignment/)
    escalations = h.messages().filter((m) => m.kind === 'escalation')
    assert.equal(escalations.length, 1)
  } finally {
    await h.dispose()
  }
})

test('a finished member turn escalates only with an open assignment and no team message since it was given', async () => {
  const h = await createTeamHarness()
  try {
    const alice = await h.recruit('alice')
    const bob = await h.recruit('bob')
    h.threads.get(alice)!.busy = true
    await h.cli(`thread:${alice}`, 'send', { to: 'bob', body: 'Please review my change, I will wait.' })
    await h.settle(alice)
    assert.equal(h.messages().filter((m) => m.kind === 'escalation' && m.from === 'alice').length, 0)

    // A broadcast wakes alice; she ends that turn without replying: still waiting, not stalled.
    h.threads.get(bob)!.busy = true
    await h.cli(`thread:${bob}`, 'send', { to: 'team', body: 'FYI: the schema moved to db/schema.sql.' })
    await h.settle(bob)
    await h.settle(alice)
    assert.match(h.threads.get(alice)!.sent.at(-1)!, /FYI: the schema moved/)
    await h.settle(alice)
    assert.equal(h.messages().filter((m) => m.kind === 'escalation' && m.from === 'alice').length, 0)

    // alice finishes; a new assignment that she ends silently is a stall.
    h.threads.get(alice)!.busy = true
    await h.cli(`thread:${alice}`, 'done', { outcome: 'succeeded', report: 'Status: done' })
    await h.settle(alice)
    h.threads.get('lead')!.busy = true
    await h.cli('thread:lead', 'send', { to: 'alice', body: 'Now add a migration.' })
    await h.settle(alice)
    await h.settle(alice)
    const escalations = h.messages().filter((m) => m.kind === 'escalation' && m.from === 'alice')
    assert.equal(escalations.length, 1)
    assert.match(escalations[0]!.body, /alice ended its turn and has sent no team message since its assignment[\s\S]*"Now add a migration\."/)
  } finally {
    await h.dispose()
  }
})

test('team parties pin a deterministic title: the leader its title or first prompt, a member its name and assignment', async () => {
  const h = await createTeamHarness()
  try {
    h.threads.get('lead')!.title = 'Fix the flaky login test'
    const alice = await h.recruit('alice')
    assert.deepEqual(h.pinnedTitles, [
      { threadId: 'lead', title: 'Fix the flaky login test' },
      { threadId: alice, title: 'alice: Task for alice' },
    ])
    // A later assignment, multi-line and long, pins its first line cut to 60 characters.
    h.threads.get('lead')!.busy = true
    await h.cli('thread:lead', 'recruit', {
      agent: 'codex',
      name: 'implementer',
      task: 'Implement the retry budget in packages/desktop/src/core/orchestration-coordinator.ts\nThen run the tests.',
    })
    const pinned = h.pinnedTitles.at(-1)!
    assert.equal(pinned.title, 'implementer: Implement the retry budget in packages/desktop…')
    assert.equal(pinned.title.length, 60)
  } finally {
    await h.dispose()
  }

  // No title: the leader pins its first prompt's first line; a team-message batch is never pinned.
  const untitled = await createTeamHarness()
  try {
    untitled.threads.get('lead')!.preview = 'Make the sidebar show whole member names\nThe badge squeezes them.'
    await untitled.recruit('alice')
    assert.deepEqual(untitled.pinnedTitles[0], { threadId: 'lead', title: 'Make the sidebar show whole member names' })
  } finally {
    await untitled.dispose()
  }
  const messaged = await createTeamHarness()
  try {
    messaged.threads.get('lead')!.title = '──── Noop team messages · 1 for leader ────\nfrom alice'
    const alice = await messaged.recruit('alice')
    assert.deepEqual(messaged.pinnedTitles, [{ threadId: alice, title: 'alice: Task for alice' }])
  } finally {
    await messaged.dispose()
  }
})

test('the loop guard holds member-to-member messages after the limit, escalates once, and a leader message releases it', async () => {
  const h = await createTeamHarness()
  try {
    const alice = await h.recruit('alice')
    const bob = await h.recruit('bob')
    // alice and bob finish their assignments, then ping-pong.
    for (const t of [alice, bob]) {
      await h.cli(`thread:${t}`, 'done', { outcome: 'succeeded', report: 'Status: done' })
      await h.settle(t)
    }
    let from = alice
    let to = bob
    for (let i = 0; i < LOOP_GUARD_LIMIT; i++) {
      h.threads.get(from)!.busy = true
      await h.cli(`thread:${from}`, 'send', { to: to === alice ? 'alice' : 'bob', body: `ping ${i}`, question: true })
      await h.settle(to)
      ;[from, to] = [to, from]
    }
    assert.equal(h.coordinator.snapshot().teams[0]!.loopHeld, false)
    const before = h.threads.get(to)!.sent.length
    h.threads.get(from)!.busy = true
    const held = await h.cli(`thread:${from}`, 'send', { to: to === alice ? 'alice' : 'bob', body: 'ping 21', question: true })
    await h.settle(to)
    assert.equal(h.threads.get(to)!.sent.length, before)
    assert.equal(h.coordinator.snapshot().teams[0]!.loopHeld, true)
    const guard = h.messages().filter((m) => m.kind === 'escalation' && /holding member-to-member/.test(m.body))
    assert.equal(guard.length, 1)
    await h.settle('lead')
    assert.match(h.threads.get('lead')!.sent.at(-1)!, /holding member-to-member/)

    // A user post is never held, and it resets the guard (releasing the held messages too).
    h.threads.get(to)!.busy = true
    await h.coordinator.postToTeam({ teamId: h.teamId(), body: 'Do not touch package.json', mentions: [to === alice ? 'alice' : 'bob'] })
    assert.equal(h.coordinator.snapshot().teams[0]!.loopHeld, false)
    await h.settle(to)
    const batch = h.threads.get(to)!.sent.at(-1)!
    assert.match(batch, /\[1\] From the user · the team channel · mentions (alice|bob) · message[\s\S]*\[2\] From (alice|bob) · to you · question/)
    assert.equal(h.messages().find((m) => m.messageId === held.messageId)!.pendingFor.length, 0)
  } finally {
    await h.dispose()
  }
})

test('user posts: no mention goes to the leader; mentions go to those members plus a leader FYI, first in the batch', async () => {
  const h = await createTeamHarness()
  try {
    const alice = await h.recruit('alice')
    const bob = await h.recruit('bob')
    await assert.rejects(h.coordinator.postToTeam({ teamId: h.teamId(), body: 'x', mentions: ['dave'] }), /No "dave" in your team/)

    // No mention: only the leader.
    const plain = await h.coordinator.postToTeam({ teamId: h.teamId(), body: 'Keep the public API stable', mentions: [] })
    const plainMsg = () => h.messages().find((m) => m.messageId === plain.messageId)!
    assert.deepEqual(plainMsg().pendingFor, ['leader'])
    await h.settle('lead')
    assert.match(h.threads.get('lead')!.sent.at(-1)!, /\[1\] From the user · the team channel · mentions nobody · message msg-\S+\nKeep the public API stable/)

    // A mention: alice handles it; bob never gets it; the leader is not woken by it alone.
    h.threads.get(alice)!.busy = true
    h.threads.get(bob)!.busy = true
    await h.cli(`thread:${bob}`, 'send', { to: 'alice', body: 'Teammate note' })
    const mentioned = await h.coordinator.postToTeam({ teamId: h.teamId(), body: 'Do not touch src/legacy', mentions: ['@alice'] })
    const msg = () => h.messages().find((m) => m.messageId === mentioned.messageId)!
    assert.deepEqual(msg().mentions, ['alice'])
    // The leader's FYI copy is never shown as pending: the leader owes it no action.
    assert.deepEqual(msg().pendingFor, ['alice'])
    const teamRow = ((await h.cli(`thread:${bob}`, 'inbox', { team: true })).rows as Array<{ messageId: string; pendingFor: string[] | null }>)
      .find((r) => r.messageId === mentioned.messageId)!
    assert.deepEqual(teamRow.pendingFor, ['alice'])
    const leaderTurns = h.threads.get('lead')!.sent.length
    await h.settle('lead')
    assert.equal(h.threads.get('lead')!.sent.length, leaderTurns)
    await h.settle(alice)
    assert.match(h.threads.get(alice)!.sent.at(-1)!, /\[1\] From the user · the team channel · mentions alice · message[\s\S]*Do not touch src\/legacy[\s\S]*\[2\] From bob · to you/)
    assert.equal(h.threads.get(bob)!.sent.some((t) => t.includes('src/legacy')), false)
    // The FYI rides along with the leader's next real messages.
    h.threads.get(alice)!.busy = true
    await h.cli(`thread:${alice}`, 'send', { to: 'leader', body: 'Noted the constraint' })
    await h.settle('lead')
    assert.match(h.threads.get('lead')!.sent.at(-1)!, /\[1\] From the user · the team channel · mentions alice · message msg-\S+ · for your information[\s\S]*\[2\] From alice · to you/)
    assert.deepEqual(msg().pendingFor, [])

    // A mentioned member answers a user post in the channel.
    h.threads.get(alice)!.busy = true
    const reply = await h.cli(`thread:${alice}`, 'reply', { id: mentioned.messageId, body: 'Will do' })
    assert.equal(reply.to, 'team')
  } finally {
    await h.dispose()
  }
})

test('inbox hands a busy member its pending messages once, so they are not delivered again at turn end', async () => {
  const h = await createTeamHarness()
  try {
    const alice = await h.recruit('alice')
    // alice is still in its first turn when the leader writes.
    const { messageId } = await h.cli('thread:lead', 'send', { to: 'alice', body: 'The schema moved to db/v2' })
    const msg = () => h.messages().find((m) => m.messageId === messageId)!
    assert.deepEqual(msg().pendingFor, ['alice'])
    const inbox = await h.cli(`thread:${alice}`, 'inbox')
    assert.match(String(inbox.text), /Noop team messages · 1 for alice[\s\S]*From leader · to you · message msg-\S+\nThe schema moved to db\/v2/)
    assert.deepEqual(msg().pendingFor, [])
    // Not delivered again: a second inbox shows it as a delivered message, and turn end sends nothing new.
    const again = await h.cli(`thread:${alice}`, 'inbox')
    assert.equal(again.text, undefined)
    assert.ok((again.rows as Array<{ messageId: string }>).some((r) => r.messageId === messageId))
    const turns = h.threads.get(alice)!.sent.length
    await h.settle(alice)
    assert.equal(h.threads.get(alice)!.sent.length, turns)
  } finally {
    await h.dispose()
  }
})

test('whoami and the caller own bots row report the agent the session runs on, not its bot harness', async () => {
  const h = await createTeamHarness()
  try {
    // The leader's bot is on codex; this leader chat runs on Claude.
    h.threads.get('lead')!.driverId = 'claude'
    const me = await h.cli('thread:lead', 'whoami')
    assert.equal(me.botId, 'noop')
    assert.equal(me.agent, 'claude')
    const rows = (await h.cli('thread:lead', 'bots')).rows as Array<{ botId: string; harness: string; you: boolean | null }>
    const own = rows.find((r) => r.you === true)!
    assert.equal(own.botId, 'noop')
    assert.equal(own.harness, 'claude')
  } finally {
    await h.dispose()
  }
})

test('labels lists Noop label list and the caller bot labels', async () => {
  const h = await createTeamHarness()
  try {
    const receipt = await h.cli('thread:lead', 'labels')
    const labels = receipt.labels as Array<{ label: string }>
    assert.ok(labels.some((entry) => entry.label === 'code-review'))
    assert.deepEqual(receipt.yours, [])
    assert.match(String(receipt.guidance), /noop-orch labels --set a,b/)
  } finally {
    await h.dispose()
  }
})

test('a member cannot set labels but can still list them', async () => {
  const h = await createTeamHarness()
  try {
    const alice = await h.recruit('alice')
    h.threads.get(alice)!.busy = true
    await assert.rejects(
      h.cli(`thread:${alice}`, 'labels', { set: 'testing,debugging' }),
      /A team member does not set labels: they belong to the bot across all its chats\. Carry on with your assignment\.$/
    )
    assert.deepEqual((await h.bots.bots.get('alice'))!.capabilities, [])
    const receipt = await h.cli(`thread:${alice}`, 'labels')
    assert.deepEqual(receipt.yours, [])
  } finally {
    await h.dispose()
  }
})

test('labels --set refuses a label outside Noop list', async () => {
  const h = await createTeamHarness()
  try {
    await assert.rejects(h.cli('thread:lead', 'labels', { set: 'coding,wizardry' }), /Unknown labels: wizardry\. Run noop-orch labels/)
    assert.deepEqual((await h.bots.bots.get('noop'))!.capabilities, [])
  } finally {
    await h.dispose()
  }
})

test('first start seeds canvas lineage, and only lineage, from the old state file', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'noop-team-lineage-'))
  try {
    const record = { threadId: 't2', projectId: 'p', parentThreadId: 't1', relation: 'handoff', forkedFromThreadId: null, forkedFromTurnId: null, handoffFromTurnId: null, handoffSummary: null, createdAt: '2026-11-01T00:00:00.000Z' }
    await writeFile(path.join(dir, 'orchestration-state.v2.json'), JSON.stringify({ version: 2, runs: [{ runId: 'run-1' }], lineage: { t2: record } }))
    const coordinator = new DesktopOrchestrationCoordinator({ stateDirectory: dir, onChange: () => undefined })
    const snap = await coordinator.initialize()
    await coordinator.dispose()
    assert.deepEqual(snap.lineage, { t2: record })
    assert.deepEqual(snap.teams, [])
    const saved = JSON.parse(await readFile(path.join(dir, 'teams.json'), 'utf8')) as { lineage: unknown; teams: unknown[] }
    assert.deepEqual(saved.lineage, { t2: record })
    // Once teams.json exists, the old file is not read again.
    await writeFile(path.join(dir, 'orchestration-state.v2.json'), JSON.stringify({ lineage: { t9: record } }))
    const again = new DesktopOrchestrationCoordinator({ stateDirectory: dir, onChange: () => undefined })
    assert.deepEqual(Object.keys((await again.initialize()).lineage), ['t2'])
    await again.dispose()
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('the user adds bots from a chat: the chat leads, members wait unstarted until a mention launches them', async () => {
  const h = await createTeamHarness()
  try {
    // The leader chat runs no turn: adding bots does not show it working.
    h.threads.get('lead')!.busy = false
    // Not recruitable by bots, but the user may still add it.
    const reviewer = await h.bots.createBot({ name: 'Reviewer', harness: 'claude', createdBy: 'user', recruitable: false })
    const writer = await h.bots.createBot({ name: 'Writer', harness: 'codex', createdBy: 'user' })
    const result = await h.coordinator.addMembersFromUser({ leaderThreadId: 'lead', botIds: [reviewer.botId, writer.botId] })
    assert.deepEqual(result.added, ['Reviewer', 'Writer'])
    const snapshot = h.coordinator.snapshot()
    assert.equal(snapshot.teams[0]!.teamId, result.teamId)
    assert.equal(snapshot.teams[0]!.leaderThreadId, 'lead')
    assert.deepEqual(
      snapshot.parties.map((p) => [p.name, p.role, p.status, p.threadId, p.assignment]),
      [
        ['Noop', 'leader', 'idle', 'lead', null],
        ['Reviewer', 'member', 'not started', null, null],
        ['Writer', 'member', 'not started', null, null],
      ]
    )
    // Nothing was launched.
    assert.deepEqual([...h.threads.keys()], ['lead'])
    await assert.rejects(h.coordinator.addMembersFromUser({ leaderThreadId: 'lead', botIds: [writer.botId] }), /already in the team/)
    await assert.rejects(h.coordinator.addMembersFromUser({ leaderThreadId: 'lead', botIds: ['noop'] }), /own bot/)

    // A mention launches the not-started member with that post as its first prompt.
    const post = await h.coordinator.postToTeam({ teamId: result.teamId, body: 'Review the parser change', mentions: ['Reviewer'] })
    const launched = h.coordinator.snapshot().parties.find((p) => p.name === 'Reviewer')!
    assert.equal(launched.threadId, 'member-1')
    const thread = h.threads.get('member-1')!
    assert.equal(thread.sent.length, 1)
    assert.match(thread.sent[0]!, /From the user · the team channel · mentions Reviewer · message[\s\S]*Review the parser change/)
    assert.match(String(thread.instructions), /Reviewer/)
    assert.deepEqual(h.messages().find((m) => m.messageId === post.messageId)!.pendingFor, [])
    assert.equal(h.coordinator.snapshot().parties.find((p) => p.name === 'Writer')!.threadId, null)
  } finally {
    await h.dispose()
  }
})

test('a user mention gives an unassigned member the post as its assignment, so its done reaches the leader', async () => {
  const h = await createTeamHarness()
  try {
    const reviewer = await h.bots.createBot({ name: 'Reviewer', harness: 'claude', createdBy: 'user' })
    const { teamId } = await h.coordinator.addMembersFromUser({ leaderThreadId: 'lead', botIds: [reviewer.botId] })
    await h.coordinator.postToTeam({ teamId, body: 'Review the parser change', mentions: ['Reviewer'] })
    const party = h.coordinator.snapshot().parties.find((p) => p.name === 'Reviewer')!
    assert.equal(party.threadId, 'member-1')
    assert.equal(party.assignment, 'Review the parser change')
    assert.equal(party.status, 'working')

    await h.cli('thread:member-1', 'done', { outcome: 'succeeded', report: 'Status: done' })
    assert.equal(h.messages().filter((m) => m.kind === 'done' && m.from === 'Reviewer' && m.to === 'leader').length, 1)
    await h.settle('member-1')
    await h.settle('lead')
    assert.match(h.threads.get('lead')!.sent.at(-1)!, /From Reviewer · to you · done msg-\S+\nOutcome: succeeded/)
  } finally {
    await h.dispose()
  }
})

test('a leader follow-up after done is a new obligation, and the member shows working while it runs', async () => {
  const h = await createTeamHarness()
  try {
    const alice = await h.recruit('alice')
    const party = () => h.coordinator.snapshot().parties.find((p) => p.name === 'alice')!
    assert.equal(party().assignment, 'Task for alice')
    const done = await h.cli(`thread:${alice}`, 'done', { outcome: 'succeeded', report: 'Status: done' })
    await h.settle(alice)
    assert.equal(party().status, 'idle')
    assert.equal(party().assignment, null)

    // The leader asks for more evidence by replying to the done: alice owes a report again.
    h.threads.get('lead')!.busy = true
    await h.cli('thread:lead', 'reply', { id: String(done.messageId), body: 'Show the test output too.' })
    assert.equal(party().assignment, 'Show the test output too.')
    assert.equal(party().status, 'working')
    await h.cli(`thread:${alice}`, 'done', { outcome: 'succeeded', report: 'Status: done\nEvidence:\n- 12 passed' })
    assert.equal(party().assignment, null)
    assert.equal(party().status, 'working')
    await h.settle(alice)
    assert.equal(party().status, 'idle')

    // A direct leader send creates it the same way.
    await h.cli('thread:lead', 'send', { to: 'alice', body: 'Now add a migration.' })
    assert.equal(party().assignment, 'Now add a migration.')
    assert.equal(party().status, 'working')
  } finally {
    await h.dispose()
  }
})

test('a question, or a reply to the member own question, is not an assignment', async () => {
  const h = await createTeamHarness()
  try {
    const alice = await h.recruit('alice')
    await h.cli(`thread:${alice}`, 'done', { outcome: 'succeeded', report: 'Status: done' })
    await h.settle(alice)
    const party = () => h.coordinator.snapshot().parties.find((p) => p.name === 'alice')!

    h.threads.get('lead')!.busy = true
    await h.cli('thread:lead', 'send', { to: 'alice', body: 'Which branch did you use?', question: true })
    assert.equal(party().assignment, null)
    // The member is working on the answer, but owes no report: done is refused.
    assert.equal(party().status, 'working')
    await assert.rejects(h.cli(`thread:${alice}`, 'done', { outcome: 'succeeded', report: 'x' }), /no open assignment/)
    const question = await h.cli(`thread:${alice}`, 'send', { to: 'leader', body: 'Should I rebase first?', question: true })
    await h.settle(alice)
    await h.cli('thread:lead', 'reply', { id: String(question.messageId), body: 'Yes, rebase.' })
    assert.equal(party().assignment, null)
  } finally {
    await h.dispose()
  }
})

test('after a restart, a member that owes a report is escalated to its leader and nobody reads as working', async () => {
  const h = await createTeamHarness()
  try {
    await h.recruit('alice')
    const bob = await h.recruit('bob')
    await h.cli(`thread:${bob}`, 'done', { outcome: 'succeeded', report: 'Status: done' })
    await h.coordinator.dispose()
    const restarted = new DesktopOrchestrationCoordinator({ stateDirectory: path.join(h.dir, 'state'), onChange: () => undefined })
    const snap = await restarted.initialize()
    await restarted.dispose()
    const escalations = snap.messages.filter((m) => m.kind === 'escalation')
    assert.deepEqual(escalations.map((m) => m.from), ['alice'])
    assert.match(escalations[0]!.body, /alice stopped working on its assignment "Task for alice" because Noop restarted/)
    // No turn runs after a restart: nobody reads as working.
    assert.deepEqual(
      snap.parties.map((p) => [p.name, p.status]),
      [['Noop', 'idle'], ['alice', 'idle'], ['bob', 'idle']]
    )
  } finally {
    await h.dispose()
  }
})

test('a handoff with accountRef starts the child on that account; the bot keeps its own', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'noop-handoff-account-'))
  try {
    const stateDirectory = path.join(dir, 'state')
    const bots = new DesktopBotService({ root: path.join(dir, 'home'), stateDirectory })
    await bots.initialize()
    const bot = await bots.createBot({ name: 'Coder', harness: 'codex', accountRef: 'codex-a', createdBy: 'user' })
    const launched: Array<{ accountRef: string | null; prompt: string | null }> = []
    const claudeModelAccounts: Array<string | null> = []
    const coordinator = new DesktopOrchestrationCoordinator({ stateDirectory, onChange: () => undefined })
    coordinator.setBots(bots)
    coordinator.setHooks({
      async launchWorkerSession({ accountRef, prompt }) {
        launched.push({ accountRef, prompt })
        return { threadId: `child-${launched.length}` }
      },
      async sendToThread() {},
      async interruptThread() {},
      async watchThread() {},
      async readThread() {
        throw new Error('not used')
      },
      async pinThreadTitle() {},
      async ensureBotProject(botId) {
        return `bot-project-${botId}`
      },
      claudeModels: (accountRef) => {
        claudeModelAccounts.push(accountRef)
        return []
      },
      availableAgentIds: () => ['codex'],
    })
    await coordinator.initialize()
    await coordinator.handoff({ fromThreadId: 'old', fromTurnId: null, fromSummary: '', accountRef: 'codex-b', botId: bot.botId, prompt: 'Fix the build' })
    await coordinator.dispose()
    assert.deepEqual(launched, [{ accountRef: 'codex-b', prompt: 'Fix the build' }])
    assert.deepEqual(claudeModelAccounts, ['codex-b'])
    assert.equal((await bots.bots.get(bot.botId))!.accountRef, 'codex-a')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('a usage-limit failure puts its batch back to pending and holds delivery until the reset time passes', async () => {
  const h = await createTeamHarness()
  try {
    const alice = await h.recruit('alice')
    const party = () => h.coordinator.snapshot().parties.find((p) => p.name === 'alice')!
    const resetsAt = new Date(Date.now() + 300).toISOString()
    h.threads.get(alice)!.busy = false
    await h.coordinator.handleTurnSettled({ threadId: alice, status: 'failed', limit: { resetsAt } })
    const task = h.messages().find((m) => m.to === 'alice')!
    assert.deepEqual(task.pendingFor, ['alice'])
    assert.equal(party().limitedUntil, resetsAt)
    const escalations = h.messages().filter((m) => m.kind === 'escalation')
    assert.equal(escalations.length, 1)
    assert.match(escalations[0]!.body, new RegExp(`alice hit its account's usage limit[\\s\\S]*resets at ${resetsAt}`))

    const sent = h.threads.get(alice)!.sent.length
    await h.cli('thread:lead', 'send', { to: 'alice', body: 'More detail' })
    assert.equal(h.threads.get(alice)!.sent.length, sent)

    await new Promise((resolve) => setTimeout(resolve, 600))
    assert.equal(party().limitedUntil, null)
    assert.equal(h.threads.get(alice)!.sent.length, sent + 1)
    assert.match(h.threads.get(alice)!.sent.at(-1)!, /Task for alice[\s\S]*More detail/)
    assert.deepEqual(h.messages().find((m) => m.to === 'alice')!.pendingFor, [])
  } finally {
    await h.dispose()
  }
})

test('a usage limit with no reset time holds delivery until a later turn on that thread succeeds', async () => {
  const h = await createTeamHarness()
  try {
    const alice = await h.recruit('alice')
    const party = () => h.coordinator.snapshot().parties.find((p) => p.name === 'alice')!
    h.threads.get(alice)!.busy = false
    await h.coordinator.handleTurnSettled({ threadId: alice, status: 'failed', limit: { resetsAt: null } })
    assert.equal(party().limitedUntil, 'unknown')
    assert.match(h.messages().filter((m) => m.kind === 'escalation').at(-1)!.body, /does not know when the limit resets/)
    const sent = h.threads.get(alice)!.sent.length
    await h.coordinator.handleTurnSettled({ threadId: alice, status: 'failed', limit: { resetsAt: null } })
    assert.equal(h.messages().filter((m) => m.kind === 'escalation').length, 1)
    assert.equal(h.threads.get(alice)!.sent.length, sent)

    // The user retries in alice's chat and that turn completes.
    await h.settle(alice)
    assert.equal(party().limitedUntil, null)
    assert.equal(h.threads.get(alice)!.sent.length, sent + 1)
    assert.match(h.threads.get(alice)!.sent.at(-1)!, /Task for alice/)
  } finally {
    await h.dispose()
  }
})
