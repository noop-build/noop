// Real orchestration run against a running dev instance. See
// docs/verification/orchestration-real-run.md for the standard this implements.
//
// Every run uses its own test profile: a NOOP_HOME root that is not ~/.noop.
// Start the app on that profile first:
//   pnpm build:runtime && cd packages/desktop && pnpm run build:main &&
//     NOOP_HOME=<profile> node scripts/dev.mjs --remote-debugging-port=9339
// Then, with the same NOOP_HOME:
//   NOOP_HOME=<profile> node scripts/orchestration-real-run.mjs --account <accountRef> --as-bot <botId>
//     [--model <modelRef>] [--seconds <agentTimeoutSec + 300>] [--port 9339] [--task <name>] [--tier medium]
// or, for a dogfood round on the git repository that contains the current directory:
//   NOOP_HOME=<profile> node scripts/orchestration-real-run.mjs --account <accountRef> --as-bot <botId>
//     [--model <modelRef>] [--seconds 1800] [--port 9339] --dogfood <brief.md>
// Without --dogfood the run is a Frontier task; without --task it is a random one.
//
// --as-bot <botId> (required) starts the leader chat as that Noop bot (botId on the
// thread/start, as the Bots page's "start chat" does), in that bot's folder, so a
// Frontier task can be run under bot A and then bot B.
// (--bot <botId> is unrelated: it makes the leader recruit that bot as a member.)
//
// Team mode (docs/design/bot-messaging.md §11 run 2), with --dogfood only:
//   --team --implementer-agent claude --reviewer-agent codex
//     --post-mention <role|name> "<real constraint>" --post-leader "<real constraint>"
// The leader recruits an implementer and a reviewer; the reviewer sends its
// findings directly to the implementer. Once both members are working, the
// script posts the two constraints into the team channel as the user: the
// first @-mentions the member for <role|name> (a role, implementer or reviewer,
// maps to the member the leader named for it, e.g. implementer-1), the second
// mentions nobody. A failed post is recorded as a failed observation.
//
// Task mode: <name> is a Frontier Harness task in benchmarks/frontier-harness-eval/.
// Without --task (or with `--task random`) the script picks one at random from
// the downloaded tasks whose suite tier is in --tier (comma-separated; default
// medium) and prints the pick. Every
// run is an isolated round <name>-<YYYYMMDD-HHMMSS> in its own fresh folder
// <botFolder>/real-runs/<roundId>/, inside the --as-bot bot's folder (the chat's
// cwd). The script copies the task's /app out of its image into
// <roundDir>/workspace, runs the task's verifier before and after, starts an
// ordinary chat as the bot, sends the objective as its first user turn (a Codex
// account also gets the recruit-bots skill attached to it), prints every state
// change, and ends with the observation checklist. The round record is written
// to <roundDir>/round.json. It drives the renderer API over the Chrome DevTools
// port. The round dir is kept.
//
// Dogfood mode: <brief.md> starts with `# <title>`; the whole file is the task.
// The script clones the repository (git toplevel of the current directory) into
// <botFolder>/real-runs/dogfood-<slug>-<timestamp>/repo on a new branch
// noop/dogfood-<slug>, starts the chat as the bot, and afterwards prints the
// clone's commits, diff stat and status. There is no verifier. The round record
// is <roundDir>/round.json. The clone is kept and must be reviewed before
// anything from it is kept.

import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const args = process.argv.slice(2)
const flag = (name, fallback) => {
  const i = args.indexOf(`--${name}`)
  return i >= 0 && i + 1 < args.length ? args[i + 1] : fallback
}
const account = flag('account')
// The leader thread is started here, outside the app's model picker. The app's
// App Server holds it to NOOP_TEST_MODEL_CAP like every thread (Codex on Luna),
// so with no --model it runs on the capped default.
const model = flag('model')
const briefFileFlag = flag('dogfood')
let taskName = flag('task') ?? (briefFileFlag ? undefined : 'random')
const briefFile = flag('dogfood')
const port = flag('port', '9339')
// Optional: the leader recruits this Noop bot (noop-orch recruit --bot <id>) instead of a temporary bot.
const recruitBot = flag('bot')
// Optional: the leader chat itself is this Noop bot.
const asBot = flag('as-bot')
const teamMode = args.includes('--team')
const direct = args.includes('--direct')
if (direct && (teamMode || !briefFile)) throw new Error('--direct requires --dogfood without --team')
const implementerAgent = flag('implementer-agent', 'claude')
const reviewerAgent = flag('reviewer-agent', 'codex')
const postMentionIndex = args.indexOf('--post-mention')
const postMentionName = postMentionIndex >= 0 ? args[postMentionIndex + 1] : undefined
const postMention = postMentionIndex >= 0 ? args[postMentionIndex + 2] : undefined
const postLeader = flag('post-leader')
if (!account || !asBot || !taskName === !briefFile) {
  console.error('--account and --as-bot are required, and --task and --dogfood cannot be combined (hand-written objectives are not accepted)')
  process.exit(2)
}
if (teamMode && (!briefFile || !postMentionName || !postMention || !postLeader)) {
  console.error('--team needs --dogfood <brief.md>, --post-mention <role|name> "<constraint>" and --post-leader "<constraint>"')
  process.exit(2)
}

const noopHome = process.env.NOOP_HOME?.trim() ? resolve(process.env.NOOP_HOME.trim()) : ''
if (!noopHome || noopHome === join(homedir(), '.noop')) {
  console.error('Set NOOP_HOME to a test profile root (not ~/.noop), the same one the app was started with.')
  process.exit(2)
}

let taskDir, testsDir, suiteTask, image, brief, slug, maxMs
if (taskName) {
  const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
  if (taskName === 'random') {
    const tiers = flag('tier', 'medium').split(',').map((t) => t.trim())
    const suite = JSON.parse(readFileSync(join(repoRoot, 'benchmarks/frontier-harness-suite.json'), 'utf8'))
    const pool = suite.tasks.filter(
      (t) => tiers.includes(t.tier) && existsSync(join(repoRoot, 'benchmarks/frontier-harness-eval', t.name, 'instruction.md'))
    )
    if (pool.length === 0) {
      console.error(`No downloaded task in tier ${tiers.join(',')}.`)
      process.exit(2)
    }
    taskName = pool[Math.floor(Math.random() * pool.length)].name
    console.log(`random task: ${taskName} (from ${pool.length} in ${tiers.join(',')})`)
  }
  taskDir = join(repoRoot, 'benchmarks/frontier-harness-eval', taskName)
  testsDir = join(taskDir, 'tests')
  if (!existsSync(join(taskDir, 'instruction.md'))) {
    console.error(`No task at ${taskDir} (instruction.md missing).`)
    process.exit(2)
  }
  const suite = JSON.parse(readFileSync(join(repoRoot, 'benchmarks/frontier-harness-suite.json'), 'utf8'))
  suiteTask = suite.tasks.find((t) => t.name === taskName)
  if (!suiteTask) {
    console.error(`Task ${taskName} is not in benchmarks/frontier-harness-suite.json.`)
    process.exit(2)
  }
  maxMs = Number(flag('seconds', String(suiteTask.agentTimeoutSec + 300))) * 1000
  image = readFileSync(join(taskDir, 'task.toml'), 'utf8').match(/^docker_image\s*=\s*"([^"]+)"/m)?.[1]
  if (!image) {
    console.error(`No docker_image in ${join(taskDir, 'task.toml')}.`)
    process.exit(2)
  }
} else {
  brief = existsSync(briefFile) ? readFileSync(briefFile, 'utf8').trim() : ''
  const title = brief.match(/^# (.+)/)?.[1]?.trim() ?? ''
  slug = title.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '')
  if (!brief || !slug) {
    console.error(`Brief ${briefFile} is missing, empty, or does not start with a "# <title>" line.`)
    process.exit(2)
  }
  maxMs = Number(flag('seconds', '1800')) * 1000
}
const git = (cwd, ...gitArgs) => execFileSync('git', ['-C', cwd, ...gitArgs], { encoding: 'utf8' }).trim()
const pad = (n) => String(n).padStart(2, '0')
const now = new Date()
const roundId = `${taskName ?? `dogfood-${slug}`}-${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
// Set once the bot's folder is known (after the DevTools connection works).
let roundDir, dir
const toHostPaths = (text) => text.replace(/\/app|\/tests/g, (m) => (m === '/app' ? dir : testsDir))

const runVerifier = () => {
  const file = join(tmpdir(), `noop-real-run-${taskName}-test_outputs.py`)
  writeFileSync(file, toHostPaths(readFileSync(join(testsDir, 'test_outputs.py'), 'utf8')))
  const r = spawnSync('uvx', ['-p', '3.13', '--with', 'pytest==8.4.1', 'pytest', '-q', '-rA', file], {
    cwd: dir,
    encoding: 'utf8',
  })
  const output = `${r.stderr ?? ''}${r.stdout ?? ''}${r.error ? String(r.error) : ''}`
  console.log(output.trim().split('\n').slice(-15).join('\n'))
  return r.status === 0
}

const targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json()
const page = targets.find((t) => t.type === 'page' && !t.url.startsWith('devtools'))
if (!page) {
  console.error('No renderer page on the DevTools port.')
  process.exit(2)
}
const ws = new WebSocket(page.webSocketDebuggerUrl)
await new Promise((resolve) => ws.addEventListener('open', resolve))
let seq = 0
const pending = new Map()
ws.addEventListener('message', (event) => {
  const message = JSON.parse(event.data)
  pending.get(message.id)?.(message)
  pending.delete(message.id)
})
const evaluate = (expression) =>
  new Promise((resolve, reject) => {
    const id = ++seq
    pending.set(id, ({ result, error }) => {
      // A CDP error reply (for example the renderer navigated or the target went away) has `error`, no `result`.
      if (error) reject(new Error(`CDP Runtime.evaluate failed: ${error.message ?? JSON.stringify(error)} (code ${error.code})`))
      else if (result.exceptionDetails) reject(new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text ?? 'evaluate failed'))
      else resolve(result.result.value)
    })
    ws.send(
      JSON.stringify({
        id,
        method: 'Runtime.evaluate',
        params: { expression, awaitPromise: true, returnByValue: true },
      })
    )
  })

// Set up after the DevTools connection works, so a missing app leaves no round dir.
// The chat runs in the bot's folder; the round lives inside it.
const botProject = JSON.parse(
  await evaluate(`(async () => JSON.stringify(await window.noopDesktop.bots.ensureProject(${JSON.stringify(asBot)})))()`)
)
const projectId = botProject.projectId
roundDir = join(botProject.root, 'real-runs', roundId)
dir = join(roundDir, 'workspace')
if (existsSync(roundDir)) {
  console.error(`Round dir ${roundDir} already exists.`)
  process.exit(2)
}
let objective, verifierBefore, repoClone, baseCommit
if (taskName) {
  mkdirSync(roundDir, { recursive: true })
  const container = execFileSync('docker', ['create', image], { encoding: 'utf8' }).trim()
  execFileSync('docker', ['cp', `${container}:/app`, dir], { stdio: 'inherit' })
  execFileSync('docker', ['rm', container], { stdio: 'ignore' })
  verifierBefore = runVerifier()
  if (verifierBefore) console.warn('WARNING: verifier before run: PASS (task already solved?)')
  else console.log('verifier before run: FAIL (expected)')

  const instruction = readFileSync(join(taskDir, 'instruction.md'), 'utf8').replaceAll('/app', dir).trim()
  objective =
    (recruitBot
      ? `Have exactly one Noop member do the task below and report back: recruit the Noop bot \`${recruitBot}\` with \`noop-orch recruit --bot ${recruitBot}\`. `
      : 'Have exactly one Noop member, on the same agent as you, do the task below and report back. ') +
    'Give it the task verbatim, with this note added: ' +
    `"All task files are in ${dir}. Work only inside that directory." ` +
    'Do not do the task yourself. When the member reports, tell me the outcome and the evidence it gave.' +
    `\n\n--- Task ---\n${instruction}`
} else {
  const repo = realpathSync(git(process.cwd(), 'rev-parse', '--show-toplevel'))
  mkdirSync(roundDir, { recursive: true })
  // A clone inside the bot's folder: the agents work there, never in the user's checkout.
  repoClone = { path: join(roundDir, 'repo'), branch: `noop/dogfood-${slug}` }
  execFileSync('git', ['clone', '--quiet', repo, repoClone.path], { stdio: 'inherit' })
  git(repoClone.path, 'switch', '--quiet', '-c', repoClone.branch)
  baseCommit = git(repoClone.path, 'rev-parse', 'HEAD')
  console.log(`repo=${repo} clone=${repoClone.path} branch=${repoClone.branch} project=${projectId} baseCommit=${baseCommit}`)
  const where = `"The repository is ${repoClone.path}, on branch ${repoClone.branch}. Work only inside it. Commit your work on that branch when done; do not push."`
  objective = direct ? 'Complete this task in your own turn without recruiting members.\n\n' + brief + '\n\n' + where : teamMode
    ? `Run this as a team of two Noop members and report back. Recruit an implementer with \`noop-orch recruit --agent ${implementerAgent} --name implementer\` ` +
      `and a reviewer with \`noop-orch recruit --agent ${reviewerAgent} --name reviewer\`. ` +
      `Give the implementer the task verbatim, with this note added: ${where} ` +
      'Tell the reviewer to review the implementer\'s commits on that branch once the implementer tells it they are ready, ' +
      'to send its findings directly to the implementer (`noop-orch send --to implementer`), not to you, and to report `done` once the implementer has answered every finding. ' +
      'Tell the implementer to tell the reviewer when its work is ready for review, to fix or answer each finding the reviewer sends, and to report `done` after that. ' +
      'Do not do the task yourself. When both report, tell me the outcome, the evidence, and which findings the reviewer raised.' +
      `\n\n--- Task ---\n${brief}`
    : 'Have exactly one Noop member, on the same agent as you, do the task below and report back. ' +
      `Give it the task verbatim, with this note added: ${where} ` +
      'Do not do the task yourself. When the member reports, tell me the outcome and the evidence it gave.' +
      `\n\n--- Task ---\n${brief}`
}

// Codex leaders get the recruit-bots skill attached to the first turn (a Codex
// `skill` input item) instead of having to find it. skillRef is the absolute
// SKILL.md path the app writes under its stateDirectory
// ($NOOP_HOME/runtime/local-desktop/state/orchestration-skills).
const objectiveParts = [{ type: 'text', text: objective }]
if (account.startsWith('acct-')) {
  objectiveParts.push({
    type: 'skill',
    name: 'recruit-bots',
    skillRef: join(noopHome, 'runtime/local-desktop/state/orchestration-skills/skills/recruit-bots/SKILL.md'),
  })
}

// Registering the bot's folder may restart the runtime on a new connection, so this
// raw client handshakes before its first request (Main replays it if already done).
const started = await evaluate(`(async () => {
  const d = window.noopDesktop
  const init = await d.agentProtocol.send({
    jsonrpc: '2.0', id: 'real-run-init', method: 'initialize',
    params: { protocolVersion: '1', clientInfo: { name: 'noop_real_run', title: 'Noop real-run harness', version: '0.1.0' } },
  })
  if (init && init.error) return JSON.stringify({ error: init.error })
  const res = await d.agentProtocol.send({
    jsonrpc: '2.0', id: 'real-run-start', method: 'thread/start',
    params: {
      projectId: ${JSON.stringify(projectId)},
      accountRef: ${JSON.stringify(account)},
      ${model ? `modelRef: ${JSON.stringify(model)},` : ''}
      botId: ${JSON.stringify(asBot)},
      idempotencyKey: 'real-run-' + Date.now(),
    },
  })
  const threadId = res.result?.threadId
  if (!threadId) return JSON.stringify({ error: res.error ?? res })
  // An ordinary chat: the objective is a normal user turn, no special leader role.
  const turn = await d.agentProtocol.send({
    jsonrpc: '2.0', id: 'real-run-turn', method: 'turn/start',
    params: {
      threadId,
      input: { schemaVersion: '1', parts: ${JSON.stringify(objectiveParts)} },
      idempotencyKey: 'real-run-turn-' + Date.now(),
    },
  })
  if (turn && turn.error) return JSON.stringify({ error: turn.error })
  return JSON.stringify({ threadId })
})()`)
const { threadId: leader, error } = JSON.parse(started)
if (!leader) {
  console.error('Could not start the chat thread:', JSON.stringify(error))
  process.exit(1)
}
console.log(`round=${roundId} dir=${roundDir} leader=thread:${leader} account=${account} model=${model ?? '(default)'} project=${projectId} ${taskName ? `task=${taskName} tier=${suiteTask.tier}` : `dogfood=${slug}`}`)

const probe = `(async () => {
  const d = window.noopDesktop
  const s = await d.orchestration.getSnapshot()
  const read = async (threadId) => {
    const r = await d.agentProtocol.send({ jsonrpc: '2.0', id: 'real-run-read-' + Math.random(), method: 'thread/read', params: { threadId } })
    return (r.result?.thread?.turns?.data ?? []).map((turn) => ({
      status: turn.status,
      ...(turn.error ? { error: turn.error } : {}),
      items: (turn.items ?? []).map((item) =>
        item.type === 'agentMessage' ? 'agent: ' + (item.text ?? '').slice(0, 400)
        : item.type === 'userMessage' ? 'user: ' + (item.content ?? []).map((p) => p.text ?? '').join('\\n').slice(0, 6000)
        : item.type + ': ' + JSON.stringify(item.command ?? item.arguments?.command ?? item.name ?? item.title ?? '').slice(0, 300)),
    }))
  }
  const team = s.teams.find((t) => t.leaderThreadId === ${JSON.stringify(leader)})
  const mine = (x) => team && x.teamId === team.teamId
  const members = s.parties.filter((p) => mine(p) && p.role === 'member')
  const out = {
    team: team ? { teamId: team.teamId, endedAt: team.endedAt, loopHeld: team.loopHeld } : null,
    members: members.map((p) => ({ name: p.name, threadId: p.threadId, status: p.status, agent: p.agentId, model: p.modelRef, botId: p.botId, temporary: p.temporary, lastError: p.lastError, assignment: p.assignment ? p.assignment.slice(0, 120) : null })),
    teamMessages: s.messages.filter(mine).map((m) => ({ messageId: m.messageId, kind: m.kind, from: m.from, to: m.to, mentions: m.mentions, recipients: m.recipients, pendingFor: m.pendingFor, body: m.body.slice(0, 200) })),
    leaderTurns: await read(${JSON.stringify(leader)}),
    memberTurns: {},
  }
  for (const p of members) if (p.threadId) out.memberTurns[p.name] = await read(p.threadId)
  return JSON.stringify(out)
})()`

const startedAt = new Date().toISOString()
const t0 = Date.now()
let last = ''
let state = null
let posted = null
// Members are named by the leader, which may pick e.g. `implementer-1` when
// `implementer` is taken: an exact name wins, then a name containing the role.
const memberNameFor = (members, roleOrName) => {
  const want = String(roleOrName ?? '').toLowerCase()
  if (!want) return null
  return (members.find((p) => p.name.toLowerCase() === want) ?? members.find((p) => p.name.toLowerCase().includes(want)))?.name ?? null
}
while (Date.now() - t0 < maxMs) {
  const text = await evaluate(probe)
  if (text !== last) {
    last = text
    state = JSON.parse(text)
    console.log(`\n===== t+${Math.round((Date.now() - t0) / 1000)}s =====\n${JSON.stringify(state, null, 1)}`)
  }
  const members = state?.members ?? []
  if (direct && ['completed', 'failed', 'interrupted'].includes(state?.leaderTurns.at(-1)?.status)) break
  // Team mode: once both members are working, post the user's two constraints once each.
  if (teamMode && !posted && state?.team && members.filter((p) => p.status === 'working').length >= 2) {
    const target = memberNameFor(members, postMentionName)
    try {
      if (!target) throw new Error(`no member matches --post-mention ${postMentionName} (members: ${members.map((p) => p.name).join(', ')})`)
      posted = JSON.parse(
        await evaluate(`(async () => {
        const d = window.noopDesktop
        try {
          const a = await d.orchestration.postToTeam({ teamId: ${JSON.stringify(state.team.teamId)}, body: ${JSON.stringify(postMention)}, mentions: [${JSON.stringify(target)}] })
          const b = await d.orchestration.postToTeam({ teamId: ${JSON.stringify(state.team.teamId)}, body: ${JSON.stringify(postLeader)}, mentions: [] })
          return JSON.stringify({ target: ${JSON.stringify(target)}, mentionPost: a.messageId, leaderPost: b.messageId })
        } catch (error) {
          return JSON.stringify({ target: ${JSON.stringify(target)}, error: String(error?.message ?? error) })
        }
      })()`)
      )
    } catch (error) {
      posted = { target, error: String(error?.message ?? error) }
    }
    console.log(`posted as the user: ${JSON.stringify(posted)}`)
  }
  const openMembers = members.some((p) => p.status === 'starting' || p.status === 'working')
  const leaderBusy = state?.leaderTurns.some((turn) => ['accepted', 'queued', 'inProgress'].includes(turn.status))
  const pendingMessages = (state?.teamMessages ?? []).some((m) => m.pendingFor.length > 0)
  // Settled: the leader recruited at least one member, no member is working, no
  // message is waiting, and the leader has taken a turn after its first one (the wake-up).
  if (members.length && !openMembers && !leaderBusy && !pendingMessages && state.leaderTurns.length >= 2) break
  // The leader's first turn failed before it recruited anyone.
  if (!members.length && state?.leaderTurns[0]?.status === 'failed') break
  await new Promise((resolve) => setTimeout(resolve, 5000))
}

let verifierPassed, commits, diffStat, gitStatus
if (taskName) {
  console.log('\n===== task verifier (after run) =====')
  verifierPassed = runVerifier()
} else {
  commits = git(repoClone.path, 'log', '--oneline', `${baseCommit}..HEAD`)
  diffStat = git(repoClone.path, 'diff', '--stat', baseCommit)
  gitStatus = git(repoClone.path, 'status', '--short')
  console.log(`\n===== clone commits since ${baseCommit} =====\n${commits}`)
  console.log(`\n===== clone diff --stat ${baseCommit} =====\n${diffStat}`)
  console.log(`\n===== clone status --short =====\n${gitStatus}`)
}

// Token usage per thread, from the usage.updated events in each thread's App Server journal (events/read).
// Every driver's `usage.total` is cumulative for its driver session (Codex: the Codex thread's own total;
// Claude Code, Cursor, ACP: the driver's sum of per-turn usage). A driver session restarts (idle reclaim
// in Claude Code, runtime restart) reset that sum, so a drop in total starts a new segment and the round
// total is the sum of each segment's last total.
const agentOfAccountRef = (ref) =>
  !ref ? null
  : ref.startsWith('claude:') ? 'claude'
  : ref.startsWith('copilot:') ? 'copilot'
  : ref === 'opencode:copilot' ? 'opencode'
  : ref.startsWith('pi:') ? 'pi'
  : ref.startsWith('hermes:') ? 'hermes'
  : ref.startsWith('agent:') ? ref.slice('agent:'.length)
  : 'codex'
const usageThreads = [
  { role: 'leader', threadId: leader, agent: agentOfAccountRef(account) },
  ...(state?.members ?? []).map((p) => ({ role: `member ${p.name}`, threadId: p.threadId ?? null, agent: p.agent ?? null })),
]
const zeroTokens = () => ({ input: 0, cachedInput: 0, cacheWriteInput: 0, output: 0, reasoningOutput: 0, total: 0 })
const addTokens = (a, b) => Object.fromEntries(Object.keys(a).map((k) => [k, a[k] + b[k]]))
const tokenThreads = []
for (const entry of usageThreads) {
  if (!entry.threadId) {
    tokenThreads.push({ ...entry, usageEvents: 0, tokens: zeroTokens(), note: 'no thread' })
    continue
  }
  const read = JSON.parse(
    await evaluate(`(async () => {
    const d = window.noopDesktop
    const t = await d.agentProtocol.send({ jsonrpc: '2.0', id: 'real-run-usage-thread-' + Math.random(), method: 'thread/read', params: { threadId: ${JSON.stringify(entry.threadId)} } })
    const e = await d.agentProtocol.send({ jsonrpc: '2.0', id: 'real-run-usage-events-' + Math.random(), method: 'events/read', params: { threadId: ${JSON.stringify(entry.threadId)} } })
    if (e.error) return JSON.stringify({ error: e.error })
    return JSON.stringify({
      accountRef: t.result?.thread?.accountRef ?? null,
      modelRef: t.result?.thread?.modelRef ?? null,
      usage: (e.result?.events ?? []).filter((x) => x.event.type === 'usage.updated').map((x) => x.event.usage),
    })
  })()`)
  )
  if (read.error) {
    tokenThreads.push({ ...entry, usageEvents: 0, tokens: zeroTokens(), note: `events/read failed: ${JSON.stringify(read.error)}` })
    continue
  }
  const agent = entry.agent ?? agentOfAccountRef(read.accountRef)
  let segments = 0
  let sum = zeroTokens()
  let prev = null
  for (const u of read.usage) {
    const t = u.total
    if (!prev || t.totalTokens < prev.totalTokens) {
      if (prev) sum = addTokens(sum, prev.norm)
      segments += 1
    }
    // Codex reports inputTokens including cachedInputTokens; the others report uncached input.
    const input = agent === 'codex' ? Math.max(0, t.inputTokens - t.cachedInputTokens) : t.inputTokens
    const norm = {
      input,
      cachedInput: t.cachedInputTokens,
      cacheWriteInput: t.cacheWriteInputTokens,
      output: t.outputTokens,
      reasoningOutput: t.reasoningOutputTokens,
      total: input + t.cachedInputTokens + t.cacheWriteInputTokens + t.outputTokens,
    }
    prev = { totalTokens: t.totalTokens, norm }
  }
  if (prev) sum = addTokens(sum, prev.norm)
  const modelRef = read.usage.findLast((u) => u.modelRef)?.modelRef ?? read.modelRef ?? null
  tokenThreads.push({ ...entry, agent, accountRef: read.accountRef, modelRef, usageEvents: read.usage.length, sessionSegments: segments, tokens: sum })
}
const tokenUsage = {
  semantics:
    'Cumulative for the whole round per thread (sum over driver-session segments of usage.total). ' +
    'input = uncached input (Codex inputTokens minus cachedInputTokens), cachedInput = cache reads, cacheWriteInput = cache writes, ' +
    'reasoningOutput as reported (Codex: included in output; Cursor: reasoningTokens, inclusion in output not confirmed; Claude Code: 0), total = input + cachedInput + cacheWriteInput + output. ' +
    'Claude Code counts its main agent loop only (no Task subagents).',
  threads: tokenThreads,
  sum: tokenThreads.reduce((acc, t) => addTokens(acc, t.tokens), zeroTokens()),
}

const printTokenUsage = () => {
  console.log('\n===== token usage (cumulative per thread for this round) =====')
  for (const t of tokenThreads) {
    const k = t.tokens
    console.log(`${t.role.padEnd(32)} ${String(t.agent ?? '?').padEnd(8)} ${String(t.modelRef ?? '(default)').padEnd(24)} input=${k.input} cached=${k.cachedInput} cacheWrite=${k.cacheWriteInput} output=${k.output} total=${k.total}${t.note ? ` (${t.note})` : ''}`)
  }
  const s = tokenUsage.sum
  console.log(`${'sum'.padEnd(66)} input=${s.input} cached=${s.cachedInput} cacheWrite=${s.cacheWriteInput} output=${s.output} total=${s.total}`)
}

const teamMessages = state?.teamMessages ?? []
const kinds = teamMessages.map((m) => m.kind)
const leaderWakes = (state?.leaderTurns ?? []).slice(1)
const turnsOf = (name) => (state?.memberTurns?.[name] ?? [])
const userItems = (turns) => turns.flatMap((turn) => turn.items.filter((i) => i.startsWith('user: ')))
const checks = direct ? {
  'direct turn completed': state?.leaderTurns.at(-1)?.status === 'completed',
  'direct task has a committed result': Boolean(commits),
} : {
  // A member can only come from `noop-orch recruit`. The tool call text is not
  // checked because Cursor's tool calls are projected without arguments.
  'leader ran noop-orch recruit': (state?.members ?? []).length > 0,
  'member session launched': (state?.members ?? []).some((p) => p.threadId && p.status !== 'failed'),
  'member sent done': kinds.includes('done'),
  'leader woken by team messages and reported': leaderWakes.some((turn) => turn.items.some((i) => i.startsWith('user: ') && i.includes('Noop team messages'))) &&
    leaderWakes.some((turn) => turn.status === 'completed' && turn.items.some((i) => i.startsWith('agent: '))),
  'no escalation': !kinds.includes('escalation'),
  'all messages delivered': teamMessages.every((m) => m.pendingFor.length === 0),
  ...(taskName ? { 'task verifier passed (after run)': verifierPassed } : {}),
}
if (teamMode) {
  const post = (id) => teamMessages.find((m) => m.messageId === id)
  // A batch carries the post itself only as its own header line; a teammate's
  // "reply to <id>" mentions the id without carrying the post.
  const carriesPost = (item, id) => new RegExp(`^\\[\\d+\\] From the user · [^\\n]* ${id}(?: ·|$)`, 'm').test(item)
  // Delivered ahead of any teammate message in the same batch.
  const firstInBatch = (turns, id) => {
    const batch = userItems(turns).find((i) => carriesPost(i, id))
    if (!batch) return false
    const teammate = batch.search(/\[\d+\] From (?!the user)/)
    return teammate === -1 || batch.indexOf(id) < teammate
  }
  const members = state?.members ?? []
  const implementerName = memberNameFor(members, 'implementer')
  const reviewerName = memberNameFor(members, 'reviewer')
  const target = posted?.target ?? memberNameFor(members, postMentionName)
  const postOk = Boolean(posted?.mentionPost && posted?.leaderPost)
  const dms = teamMessages.filter((m) => m.from === reviewerName && m.to === implementerName)
  const leaderUserText = userItems(state?.leaderTurns ?? []).join('\n')
  Object.assign(checks, {
    'names used, no dispatch: ids': teamMessages.every((m) => !`${m.from} ${m.to}`.includes('dispatch:')),
    'reviewer messaged the implementer directly': dms.length > 0 && teamMessages.some((m) => m.from === implementerName && m.to === reviewerName),
    'leader not woken by member-to-member messages': dms.every((m) => !leaderUserText.includes(m.messageId)),
    'no loop-guard trip': state?.team?.loopHeld === false && !teamMessages.some((m) => m.kind === 'escalation' && m.body.includes('holding member-to-member')),
    [`user posts made${posted?.error ? ` (failed: ${posted.error})` : ''}`]: postOk,
    [`@${postMentionName} post reached ${target} first in its batch`]: postOk && firstInBatch(turnsOf(target), posted.mentionPost),
    [`@${postMentionName} post reached the leader for information only`]: postOk && userItems(state?.leaderTurns ?? []).some((i) => carriesPost(i, posted.mentionPost) && i.includes('for your information')),
    [`@${postMentionName} post went only to ${target} and the leader`]: postOk &&
      [...(post(posted.mentionPost)?.recipients ?? [])].sort().join(',') === [target, 'leader'].sort().join(','),
    'unmentioned post reached only the leader, first in its batch': postOk && firstInBatch(state?.leaderTurns ?? [], posted.leaderPost) &&
      (post(posted.leaderPost)?.recipients ?? []).join(',') === 'leader' && post(posted.leaderPost)?.pendingFor.length === 0,
  })
}
console.log('\n===== observations =====')
for (const [name, ok] of Object.entries(checks)) console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}`)
const elapsedSec = Math.round((Date.now() - t0) / 1000)
console.log(`elapsed=${elapsedSec}s`)
writeFileSync(
  join(roundDir, 'round.json'),
  `${JSON.stringify(
    {
      roundId,
      ...(taskName
        ? { task: taskName, tier: suiteTask.tier }
        : { dogfood: briefFile, repoClone, baseCommit }),
      account,
      model: model ?? null,
      bot: asBot,
      ...(teamMode ? { team: { implementerAgent, reviewerAgent, postMentionName, postMention, postLeader, posted } } : {}),
      projectId,
      ...(taskName ? { workspace: dir } : {}),
      objective,
      startedAt,
      elapsedSec,
      ...(taskName
        ? { verifierBefore, verifierAfter: verifierPassed }
        : { commits, diffStat, status: gitStatus }),
      checks,
      tokenUsage,
      finalState: state,
    },
    null,
    2
  )}\n`
)
printTokenUsage()
console.log(`Round dir (kept): ${roundDir}`)
if (repoClone) {
  console.log(`Clone (kept): ${repoClone.path} on branch ${repoClone.branch}`)
  console.log('Review the clone before keeping anything from it.')
}
process.exit(Object.values(checks).every(Boolean) ? 0 : 1)
