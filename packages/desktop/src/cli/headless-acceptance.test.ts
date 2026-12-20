import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { chmod, mkdir, mkdtemp, open, readFile, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { after, before, test } from 'node:test'
import type { LocalInProcessClient } from '@noop-build/local-runtime-host' with { 'resolution-mode': 'import' }
import { AppServerClient } from '../app-server-daemon/client'
import { startAppServerDaemon, type StartRuntimeHost } from '../app-server-daemon/daemon'
import type { AppServerDaemonNotifications, AppServerRuntimeConfig } from '../app-server-daemon/protocol'
import { resolveNoopHome } from '../core/noop-home'
import { projectIdForRoot } from '../core/project-id'

/**
 * Headless acceptance: the `noop` CLI binary (bin/noop.mjs) as a user or an
 * agent runs it, against the daemon it starts, with fake `cursor-agent` and
 * `pi` harnesses as the only agent CLIs on PATH. No model is called.
 *
 * The fake cursor-agent speaks Cursor's stream-json. Its prompt picks what it does:
 * - default: a preamble, a real shell command, a real file edit (NOTES.md), a final message
 * - FAIL-TASK: exits non-zero with an error on stderr
 * - HANG-TASK: starts and never finishes (until it is killed)
 * - RECRUIT-ME / HELPER-TASK: runs `noop-orch recruit` / `noop-orch done` like an agent's shell tool
 * - a prompt with the helper's report (team messages): a plain final message
 * Every run appends what it got (pid, cwd, prompt, orchestration handle) to FAKE_CURSOR_LOG.
 */
const FAKE_CURSOR = `#!/usr/bin/env node
const { execSync, spawn } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')
const argv = process.argv.slice(2)
const prompt = argv[argv.indexOf('-p') + 1] || ''
const session = 'conv-' + Math.random().toString(36).slice(2)
const emit = (event) => fs.writeSync(1, JSON.stringify(event) + '\\n')
const log = (entry) =>
  fs.appendFileSync(process.env.FAKE_CURSOR_LOG, JSON.stringify({ pid: process.pid, cwd: process.cwd(), prompt, handle: process.env.NOOP_ORCHESTRATION_HANDLE, ...entry }) + '\\n')
const say = (text) => emit({ type: 'assistant', message: { content: [{ type: 'text', text }] }, timestamp_ms: Date.now() })
const tool = (id, call, result) => {
  emit({ type: 'tool_call', subtype: 'started', call_id: id, tool_call: call })
  const body = Object.values(call)[0]
  body.result = result
  emit({ type: 'tool_call', subtype: 'completed', call_id: id, tool_call: call })
}
if (!argv.includes('-p')) process.exit(0) // \`cursor-agent models\` and other probes
emit({ type: 'system', subtype: 'init', session_id: session })

if (prompt.includes('helper finished')) {
  log({ kind: 'messages' })
  say('The helper tidied the docs.')
  process.exit(0)
} else if (prompt.includes('FAIL-TASK')) {
  log({ kind: 'fail' })
  process.stderr.write('fake-cursor: usage limit reached\\n')
  process.exit(3)
} else if (prompt.includes('HANG-TASK')) {
  log({ kind: 'hang' })
  say('Working on it.')
  setInterval(() => {}, 1000)
} else if (prompt.includes('RECRUIT-ME') || prompt.includes('HELPER-TASK')) {
  const command = prompt.includes('RECRUIT-ME')
    ? ['recruit', '--bot', 'Helper', '--task', 'HELPER-TASK: tidy the docs']
    : ['done', '--outcome', 'succeeded', '--report', 'helper finished']
  const text = 'noop-orch ' + command.map((part) => JSON.stringify(part)).join(' ')
  emit({ type: 'tool_call', subtype: 'started', call_id: 'orch', tool_call: { shellToolCall: { args: { command: text } } } })
  const child = spawn('noop-orch', command, { env: { ...process.env, CURSOR_CONVERSATION_ID: session } })
  let stdout = ''
  let stderr = ''
  child.stdout.on('data', (chunk) => (stdout += chunk))
  child.stderr.on('data', (chunk) => (stderr += chunk))
  child.on('close', (status) => {
    log({ kind: 'orch', orch: { command: command[0], status, stdout, stderr } })
    emit({ type: 'tool_call', subtype: 'completed', call_id: 'orch', tool_call: { shellToolCall: { args: { command: text }, result: { success: { exitCode: 0, stdout } } } } })
    say('ok')
    process.exit(0)
  })
} else if (prompt.includes('Reply with ONLY the corrected JSON')) {
  log({ kind: 'json' })
  say('{"ok": true}')
  process.exit(0)
} else if (prompt.includes('JSON-NOW')) {
  log({ kind: 'json' })
  say('Checked it.\\n\\n\`\`\`json\\n{ "ok": true }\\n\`\`\`')
  process.exit(0)
} else if (prompt.includes('JSON-TASK')) {
  log({ kind: 'json' })
  say('Yes, the checklist is complete.')
  process.exit(0)
} else {
  log({ kind: 'task' })
  say('Looking at the folder first.')
  const listing = execSync('ls -a', { encoding: 'utf8' })
  tool('c1', { shellToolCall: { args: { command: 'ls -a' } } }, { success: { exitCode: 0, stdout: listing } })
  const notes = path.join(process.cwd(), 'NOTES.md')
  fs.writeFileSync(notes, '# Notes\\n\\n' + prompt + '\\n')
  tool('c2', { editToolCall: { args: { path: notes } } }, { success: { path: notes, linesAdded: 3 } })
  say('Wrote NOTES.md with the summary.')
  process.exit(0)
}
`

const CLI = path.resolve(__dirname, '../../bin/noop.mjs')

type FakeLogEntry = {
  pid: number
  cwd: string
  prompt: string
  handle: string
  kind: 'task' | 'fail' | 'hang' | 'orch' | 'messages' | 'json'
  orch?: { command: string; status: number; stdout: string; stderr: string }
}

type CliRun = { code: number | null; signal: NodeJS.Signals | null; stdout: string; stderr: string; ms: number }

let root: string
let env: NodeJS.ProcessEnv
let socketPath: string
let fakeLog: string

before(async () => {
  // Short root: the socket lives under homePath, and unix socket paths are limited to ~104 bytes on macOS.
  root = await realpath(await mkdtemp(path.join(process.platform === 'win32' ? os.tmpdir() : '/tmp', 'noopa-')))
  const bin = path.join(root, 'bin')
  await mkdir(bin)
  await mkdir(path.join(root, 'home'))
  await writeFile(path.join(bin, 'cursor-agent'), FAKE_CURSOR, { mode: 0o755 })
  await writeFile(path.join(bin, 'pi'), '#!/bin/sh\nexit 0\n', { mode: 0o755 })
  await symlink(process.execPath, path.join(bin, 'node'))
  fakeLog = path.join(root, 'fake-cursor.log')
  await writeFile(fakeLog, '')
  socketPath = resolveNoopHome({ env: { NOOP_HOME: root }, homePath: path.join(root, 'home') }).run.appServerSocket
  // Only the fakes are discoverable: no login-shell PATH (SHELL is false), an empty HOME.
  env = {
    PATH: `${bin}:/usr/bin:/bin`,
    HOME: path.join(root, 'home'),
    SHELL: '/usr/bin/false',
    TMPDIR: os.tmpdir(),
    NOOP_HOME: root,
    NOOP_TEST_MODEL_CAP: 'luna',
    FAKE_CURSOR_LOG: fakeLog,
  }
})

after(async () => {
  const pid = await daemonPid()
  if (pid) process.kill(pid, 'SIGKILL')
  await rm(root, { recursive: true, force: true })
})

function noop(args: string[], options: { noopHome?: string; stdin?: string | number; onSpawn?: (child: ReturnType<typeof spawn>) => void } = {}) {
  return new Promise<CliRun>((resolve, reject) => {
    const started = Date.now()
    const child = spawn(process.execPath, [CLI, ...args], {
      env: options.noopHome ? { ...env, NOOP_HOME: options.noopHome } : env,
      cwd: root,
      stdio: [typeof options.stdin === 'number' ? options.stdin : 'pipe', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (chunk) => (stdout += chunk))
    child.stderr.on('data', (chunk) => (stderr += chunk))
    child.once('error', reject)
    child.once('close', (code, signal) => resolve({ code, signal, stdout, stderr, ms: Date.now() - started }))
    child.stdin?.end(typeof options.stdin === 'string' ? options.stdin : undefined)
    options.onSpawn?.(child)
  })
}

async function daemonPid() {
  const client = await AppServerClient.connect(socketPath).catch(() => null)
  if (!client) return null
  const { pid } = await client.request('daemon/status', {})
  client.close()
  return pid
}

async function entries(): Promise<FakeLogEntry[]> {
  return (await readFile(fakeLog, 'utf8'))
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as FakeLogEntry)
}

async function waitFor<T>(what: string, check: () => Promise<T | undefined | null | false>, timeoutMs = 20_000): Promise<T> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const value = await check()
    if (value) return value
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  throw new Error(`Timed out waiting for ${what}.`)
}

function alive(pid: number) {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

type ThreadView = {
  projectId: string
  status: { state: string }
  turns?: { data: Array<{ status: string; items: Array<{ type: string; content?: Array<{ text?: string }> }> }> }
}

async function readThread(threadId: string): Promise<ThreadView> {
  const client = await AppServerClient.connect(socketPath)
  try {
    await client.agentRequest('initialize', { protocolVersion: '1', clientInfo: { name: 'acceptance', version: '0' } })
    client.notify('initialized', {})
    return (await client.agentRequest<{ thread: ThreadView }>('thread/read', { threadId })).thread
  } finally {
    client.close()
  }
}

const threadIdIn = (stderr: string) => /^thread (\S+)/m.exec(stderr)?.[1] ?? assert.fail(`no thread line in:\n${stderr}`)

test('daemon: start, status, single instance, stop, and recovery from a stale socket after SIGKILL', async () => {
  const down = await noop(['app-server', 'daemon', 'status'])
  assert.equal(down.code, 1)
  assert.match(down.stdout, /not running/)

  const started = await noop(['app-server', 'daemon', 'start'])
  assert.equal(started.code, 0, started.stderr)
  const pid = Number(/pid (\d+)/.exec(started.stdout)?.[1])
  assert.ok(alive(pid))

  const status = await noop(['app-server', 'daemon', 'status'])
  assert.equal(status.code, 0)
  assert.match(status.stdout, new RegExp(`running \\(pid ${pid}\\) on unix://${socketPath}`))

  // One daemon per NOOP_HOME: start again reuses it, a foreground one refuses.
  const again = await noop(['app-server', 'daemon', 'start'])
  assert.match(again.stdout, new RegExp(`pid ${pid}\\b`))
  const second = await noop(['app-server'])
  assert.notEqual(second.code, 0)
  assert.match(second.stderr, /already running/)
  assert.ok(alive(pid))

  // A crash leaves the socket file behind; nothing answers there, and the next start replaces it.
  process.kill(pid, 'SIGKILL')
  await waitFor('the daemon to die', async () => !alive(pid))
  assert.ok((await stat(socketPath)).isSocket())
  assert.equal((await noop(['app-server', 'daemon', 'status'])).code, 1)
  const restarted = await noop(['app-server', 'daemon', 'start'])
  assert.equal(restarted.code, 0, restarted.stderr)
  const newPid = Number(/pid (\d+)/.exec(restarted.stdout)?.[1])
  assert.notEqual(newPid, pid)

  const stopped = await noop(['app-server', 'daemon', 'stop'])
  assert.equal(stopped.code, 0)
  assert.match(stopped.stdout, new RegExp(`\\(pid ${newPid}\\) stopped`))
  await waitFor('the daemon to exit', async () => !alive(newPid))
  await assert.rejects(stat(socketPath), { code: 'ENOENT' })
  assert.equal((await noop(['app-server', 'daemon', 'status'])).code, 1)
})

test('bots: create, list, update, delete', async () => {
  const created = await noop(['bots', 'create', '--name', 'Drafter', '--harness', 'cursor', '--charter', 'Throwaway.'])
  assert.equal(created.code, 0, created.stderr)
  assert.match(created.stdout, /^Created \S+ \(Drafter, cursor\)\.$/m)

  const listed = await noop(['bots', 'list'])
  assert.match(listed.stdout, /\tDrafter\tcursor/)
  const asJson = JSON.parse((await noop(['bots', 'list', '--json'])).stdout) as Array<{ name: string; charter: string }>
  assert.equal(asJson.find((bot) => bot.name === 'Drafter')?.charter, 'Throwaway.')

  const updated = await noop(['bots', 'update', '--bot', 'drafter', '--name', 'Scribe', '--charter', 'Writes notes.'])
  assert.equal(updated.code, 0, updated.stderr)
  const afterUpdate = JSON.parse((await noop(['bots', 'list', '--json'])).stdout) as Array<{ name: string; charter: string }>
  assert.deepEqual(afterUpdate.map((bot) => [bot.name, bot.charter]), [['Scribe', 'Writes notes.']])

  assert.equal((await noop(['bots', 'delete', '--bot', 'Scribe'])).code, 0)
  assert.match((await noop(['bots', 'list'])).stdout, /No bots yet/)
  const missing = await noop(['bots', 'delete', '--bot', 'Scribe'])
  assert.equal(missing.code, 1)
  assert.match(missing.stderr, /No bot "Scribe"/)
})

test('exec: a bot turn runs in its folder, prints the final message, and resumes', async () => {
  await noop(['app-server', 'daemon', 'stop'])
  const writer = await noop(['bots', 'create', '--name', 'Writer', '--harness', 'cursor', '--charter', 'Writes notes.'])
  const botId = /^Created (\S+)/m.exec(writer.stdout)![1]!

  const run = await noop(['exec', '--bot', 'Writer', 'Summarize the release checklist into notes'])
  assert.equal(run.code, 0, run.stderr)
  // stdout is the final message only; progress is on stderr.
  assert.equal(run.stdout, 'Wrote NOTES.md with the summary.\n')
  assert.match(run.stderr, /^thread \S+ \(bot Writer\)$/m)
  assert.match(run.stderr, /^\$ ls -a$/m)
  assert.match(run.stderr, /^edit \/.+\/NOTES\.md$/m)
  const threadId = threadIdIn(run.stderr)
  const status = await noop(['app-server', 'daemon', 'status'])
  assert.match(status.stdout, /^runtime: running \(configured from local harness discovery\)$/m)

  // The turn ran in the bot's folder, and the thread is in the bot's project.
  const folder = await realpath(path.join(root, 'bots', botId, 'workspace'))
  assert.match(await readFile(path.join(folder, 'NOTES.md'), 'utf8'), /Summarize the release checklist/)
  const thread = await readThread(threadId)
  assert.equal(thread.projectId, projectIdForRoot(folder))
  const client = await AppServerClient.connect(socketPath)
  assert.equal((await client.request('bot/list', {})).threadBots[threadId], botId)
  client.close()

  const idFile = path.join(root, 'thread-id')
  const resumed = await noop(['exec', 'resume', threadId, '--thread-id-file', idFile, '--ephemeral', 'Add the rollback steps too'])
  assert.equal(resumed.code, 0, resumed.stderr)
  assert.equal(resumed.stdout, 'Wrote NOTES.md with the summary.\n')
  assert.equal((await readFile(idFile, 'utf8')).trim(), threadId)
  const closed = await readThread(threadId)
  assert.equal(closed.status.state, 'closed')
  assert.deepEqual(closed.turns!.data.map((turn) => turn.status), ['completed', 'completed'])
})

test('exec: the daemon is started on demand and survives a crash', async () => {
  await noop(['app-server', 'daemon', 'stop'])
  assert.equal(await daemonPid(), null)
  const first = await noop(['exec', '--bot', 'Writer', 'Draft the changelog entry'])
  assert.equal(first.code, 0, first.stderr)
  const pid = (await daemonPid())!
  assert.ok(pid)

  // The daemon (and its runtime) dies hard; the next exec starts a new one on the stale socket.
  process.kill(pid, 'SIGKILL')
  await waitFor('the daemon to die', async () => !alive(pid))
  const second = await noop(['exec', '--bot', 'Writer', 'Draft the changelog entry again'])
  assert.equal(second.code, 0, second.stderr)
  assert.equal(second.stdout, 'Wrote NOTES.md with the summary.\n')
  assert.notEqual(await daemonPid(), pid)
})

test('exec --json: valid JSONL that ends with the terminal turn event', async () => {
  const run = await noop(['exec', '--bot', 'Writer', '--json', 'Summarize the open issues'])
  assert.equal(run.code, 0, run.stderr)
  const lines = run.stdout.trimEnd().split('\n')
  const events = lines.map((line) => JSON.parse(line) as { threadId: string; event: { type: string; turn?: { status: string } } })
  assert.ok(events.every((entry) => typeof entry.threadId === 'string'))
  assert.ok(events.some((entry) => entry.event.type === 'item.changed'))
  const last = events.at(-1)!.event
  assert.equal(last.type, 'turn.changed')
  assert.equal(last.turn?.status, 'completed')
  // No progress lines in JSON mode.
  assert.doesNotMatch(run.stderr, /^\$ /m)
})

test('exec --output-schema: stdout is only the JSON value, with one repair turn, else exit 3', async () => {
  const schema = '{"type":"object","properties":{"ok":{"type":"boolean"}},"required":["ok"]}'
  const direct = await noop(['exec', '--bot', 'Writer', '--output-schema-json', schema, 'JSON-NOW: is the release checklist complete? Set ok.'])
  assert.equal(direct.code, 0, direct.stderr)
  assert.equal(direct.stdout, '{"ok":true}\n')

  // Schema from stdin; the first answer is prose, the repair turn on the same thread fixes it.
  const repaired = await noop(['exec', '--bot', 'Writer', '--output-schema', '-', 'JSON-TASK: is the release checklist complete? Set ok.'], {
    stdin: schema,
  })
  assert.equal(repaired.code, 0, repaired.stderr)
  assert.equal(repaired.stdout, '{"ok":true}\n')
  assert.match(repaired.stderr, /asking the agent to fix it/)
  const turns = (await readThread(threadIdIn(repaired.stderr))).turns!.data
  assert.deepEqual(turns.map((turn) => turn.status), ['completed', 'completed'])

  const invalid = await noop(['exec', '--bot', 'Writer', '--output-json', '--output-repair', '0', 'JSON-TASK: is the release checklist complete?'])
  assert.equal(invalid.code, 3)
  assert.equal(invalid.stdout, '')
  assert.match(invalid.stderr, /not valid JSON/)

  const badSchema = await noop(['exec', '--bot', 'Writer', '--output-schema-json', '[1]', 'JSON-NOW'])
  assert.equal(badSchema.code, 2)
  assert.match(badSchema.stderr, /must be a JSON object/)
})

test('exec: preserves UTF-8 prompt text across stdin chunks', async () => {
  // The first 64 KiB read ends after the first byte of the Han character.
  const prefix = 'a'.repeat(64 * 1024 - 1)
  const prompt = `${prefix}核对战报。\n`
  const file = path.join(root, 'prompt.txt')
  await writeFile(file, prompt)
  const stdin = await open(file)
  const run = await noop(['exec', '--agent', 'cursor', '-'], { stdin: stdin.fd }).finally(() => stdin.close())
  assert.equal(run.code, 0, run.stderr)
  assert.equal(run.stdout, 'Wrote NOTES.md with the summary.\n')
  const received = (await entries()).at(-1)?.prompt
  assert.ok(received === prompt, `Prompt changed near the stdin read boundary: ${JSON.stringify(received?.slice(prefix.length - 1))}`)
})

test('exec: usage and turn failures exit non-zero', async () => {
  const badDir = await noop(['exec', '-C', path.join(root, 'no-such-dir'), 'Summarize the docs'])
  assert.equal(badDir.code, 2)
  assert.match(badDir.stderr, /no such directory/)
  assert.ok(badDir.ms < 5_000, `-C check took ${badDir.ms}ms`)

  const failed = await noop(['exec', '--bot', 'Writer', 'FAIL-TASK: summarize the docs'])
  assert.equal(failed.code, 1)
  assert.equal(failed.stdout, '')
  assert.match(failed.stderr, /turn failed: fake-cursor: usage limit reached/)
})

test('exec: SIGINT interrupts the turn, exits 130, and leaves no harness running', async () => {
  let child!: ReturnType<typeof spawn>
  const pending = noop(['exec', '--bot', 'Writer', 'HANG-TASK: summarize the docs'], { onSpawn: (spawned) => (child = spawned) })
  const hung = await waitFor('the harness to start', async () => (await entries()).find((entry) => entry.kind === 'hang'))
  assert.ok(alive(hung.pid))
  child.kill('SIGINT')
  const run = await pending
  assert.equal(run.code, 130)
  assert.match(run.stderr, /turn interrupted/)
  const turns = (await readThread(threadIdIn(run.stderr))).turns!.data
  assert.equal(turns.at(-1)!.status, 'interrupted')
  await waitFor('the harness to exit', async () => !alive(hung.pid), 5_000)
})

test('exec: a daemon shutdown mid-turn says the app-server shut down, not that the runtime restarted', async () => {
  const pending = noop(['exec', '--bot', 'Writer', 'HANG-TASK: draft the migration notes'])
  await waitFor('the harness to start', async () =>
    (await entries()).find((entry) => entry.kind === 'hang' && entry.prompt.includes('migration notes'))
  )
  assert.equal((await noop(['app-server', 'daemon', 'stop'])).code, 0)
  const run = await pending
  assert.notEqual(run.code, 0)
  assert.match(run.stderr, /The noop app-server shut down .* before the turn finished\./)
  assert.doesNotMatch(run.stderr, /runtime restarted/)
})

test('team: a headless bot recruits a teammate through noop-orch and the team messages round-trip', async () => {
  await noop(['bots', 'create', '--name', 'Lead', '--harness', 'cursor', '--charter', 'Leads.'])
  const helper = await noop(['bots', 'create', '--name', 'Helper', '--harness', 'cursor', '--charter', 'Helps.'])
  const helperId = /^Created (\S+)/m.exec(helper.stdout)![1]!
  const listed = JSON.parse((await noop(['bots', 'list', '--json'])).stdout) as Array<{ botId: string; name: string }>
  const leadId = listed.find((bot) => bot.name === 'Lead')!.botId

  // Another client (Desktop) learns of every new thread and whose it is.
  const watcher = await AppServerClient.connect(socketPath)
  const started: Array<AppServerDaemonNotifications['thread/started']> = []
  watcher.on('thread/started', (event) => started.push(event))

  const run = await noop(['exec', '--bot', 'Lead', '--json', 'RECRUIT-ME a helper for the docs'])
  assert.equal(run.code, 0, run.stderr)
  const leaderThreadId = (JSON.parse(run.stdout.split('\n')[0]!) as { threadId: string }).threadId

  const recruit = (await entries()).find((entry) => entry.orch?.command === 'recruit')!
  assert.equal(recruit.handle, `thread:${leaderThreadId}`)
  assert.equal(recruit.orch!.status, 0, recruit.orch!.stderr)

  // The helper runs its task in its own folder, reports done, and the report reaches the leader as its next turn.
  const done = await waitFor('the helper to report done', async () => (await entries()).find((entry) => entry.orch?.command === 'done'))
  assert.equal(done.orch!.status, 0, done.orch!.stderr)
  assert.equal(done.cwd, await realpath(path.join(root, 'bots', helperId, 'workspace')))
  const memberThreadId = done.handle.replace(/^thread:/, '')
  await waitFor('the team-message turn to finish on the leader', async () => {
    const turns = (await readThread(leaderThreadId)).turns?.data ?? []
    return turns.length === 2 && turns[1]!.status === 'completed'
  })
  const leaderRuns = (await entries()).filter((entry) => entry.handle === `thread:${leaderThreadId}`)
  assert.deepEqual(leaderRuns.map((entry) => entry.kind), ['orch', 'messages'])

  assert.deepEqual(
    started.filter((event) => event.threadId === leaderThreadId || event.threadId === memberThreadId),
    [
      { threadId: leaderThreadId, botId: leadId },
      { threadId: memberThreadId, botId: helperId },
    ]
  )
  watcher.close()
})

test('app-server --listen stdio:// is a connection to the NOOP_HOME daemon, started if none runs', async () => {
  const stdio = async () => {
    const child = spawn(process.execPath, [CLI, 'app-server', '--listen', 'stdio://'], { env, cwd: root, stdio: ['pipe', 'pipe', 'pipe'] })
    const exited = new Promise<number | null>((resolve) => child.once('close', resolve))
    const responses = new Map<number, (message: Record<string, unknown>) => void>()
    let buffer = ''
    child.stdout.on('data', (chunk) => {
      buffer += chunk
      for (let newline = buffer.indexOf('\n'); newline >= 0; newline = buffer.indexOf('\n')) {
        const message = JSON.parse(buffer.slice(0, newline)) as { id: number }
        buffer = buffer.slice(newline + 1)
        responses.get(message.id)?.(message)
      }
    })
    let nextId = 1
    const request = (method: string, params: unknown) =>
      new Promise<Record<string, unknown>>((resolve) => {
        const id = nextId++
        responses.set(id, resolve)
        child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
      })
    return { request, end: () => child.stdin.end(), exited }
  }

  // A daemon is running: stdio talks to it, and it keeps running after.
  const started = await noop(['app-server', 'daemon', 'start'])
  const pid = Number(/pid (\d+)/.exec(started.stdout)?.[1])
  const proxied = await stdio()
  const init = (await proxied.request('initialize', { protocolVersion: '1', clientInfo: { name: 'acceptance', version: '0' } })) as {
    result: { protocolVersion: string }
  }
  assert.equal(init.result.protocolVersion, '1')
  const status = (await proxied.request('daemon/status', {})) as { result: { pid: number } }
  assert.equal(status.result.pid, pid)
  proxied.end()
  assert.equal(await proxied.exited, 0)
  assert.ok(alive(pid))

  // None is running: stdio starts one.
  await noop(['app-server', 'daemon', 'stop'])
  const starting = await stdio()
  const answered = (await starting.request('daemon/status', {})) as { result: { pid: number } }
  assert.equal(answered.result.pid, await daemonPid())
  starting.end()
  assert.equal(await starting.exited, 0)
})

/**
 * A runtime whose turn stops on a question, as a harness's AskUserQuestion
 * does: it answers thread/start, turn/start, events/read and turn/interrupt.
 */
function questionRuntime() {
  const threadStarts: Array<Record<string, unknown>> = []
  const interrupts: Array<Record<string, unknown>> = []
  const events: Array<Record<string, unknown>> = []
  const waiters = new Set<() => void>()
  const push = (event: Record<string, unknown>) => {
    events.push({
      schemaVersion: '1',
      eventId: `event_${events.length + 1}`,
      cursor: String(events.length + 1),
      occurredAt: new Date().toISOString(),
      threadId: 'thread_q',
      turnId: 'turn_q',
      event,
    })
    for (const wake of waiters) wake()
    waiters.clear()
  }
  const start: StartRuntimeHost = async () => ({
    createInProcessClient: () =>
      ({
        async request(request: unknown) {
          const { id, method, params } = request as { id: string; method: string; params: Record<string, unknown> }
          const ok = (result: unknown) => ({ jsonrpc: '2.0', id, result }) as never
          if (method === 'initialize') return ok({ protocolVersion: '1', capabilities: {} })
          if (method === 'thread/start') {
            threadStarts.push(params)
            return ok({ threadId: 'thread_q', accepted: true })
          }
          if (method === 'turn/start') {
            push({ type: 'turn.changed', turn: { turnId: 'turn_q', status: 'inProgress', items: [] } })
            push({
              type: 'userInput.changed',
              request: {
                inputRequestId: 'input_1',
                threadId: 'thread_q',
                turnId: 'turn_q',
                itemId: 'item_1',
                status: 'pending',
                requestedAt: new Date().toISOString(),
                questions: [
                  { questionId: 'q1', header: 'Branch', prompt: 'Which branch should the migration target?', secret: false, allowOther: true, minSelections: 1, maxSelections: 1 },
                ],
              },
            })
            return ok({ turnId: 'turn_q', accepted: true })
          }
          if (method === 'turn/interrupt') {
            interrupts.push(params)
            return ok({ accepted: true })
          }
          if (method === 'events/read') {
            const after = Number(params.cursor)
            return ok({ cursor: String(events.length), events: events.filter((event) => Number(event.cursor) > after) })
          }
          return { jsonrpc: '2.0', id, error: { code: 'method_not_found', message: method } } as never
        },
        async notify() {},
        async waitForEvents({ cursor, signal }: { cursor: string; signal?: AbortSignal }) {
          if (events.length > Number(cursor)) return
          await new Promise<void>((resolve) => {
            waiters.add(resolve)
            signal?.addEventListener('abort', () => resolve(), { once: true })
          })
        },
        async close() {},
      }) as unknown as LocalInProcessClient,
    async shutdown() {},
  })
  return { start, threadStarts, interrupts }
}

test('exec interrupts pending questions and forwards the stored Claude bot policy to the runtime', async () => {
  const questionRoot = await realpath(await mkdtemp(path.join(process.platform === 'win32' ? os.tmpdir() : '/tmp', 'noopq-')))
  const home = resolveNoopHome({ env: { NOOP_HOME: questionRoot }, homePath: env.HOME! })
  const runtime = questionRuntime()
  const daemon = await startAppServerDaemon({ home, startRuntimeHost: runtime.start })
  try {
    const desktop = await AppServerClient.connect(home.run.appServerSocket)
    const config: AppServerRuntimeConfig = {
      driver: { driverId: 'pi', binary: '/bin/false', binarySha256: '0'.repeat(64), home: path.join(questionRoot, 'pi-home') },
      additionalDrivers: [],
      universalDrivers: [],
      projects: [],
      environment: {},
      aiMemoryEnabled: false,
      host: {
        availableAgentIds: ['pi', 'codex'],
        codexDefaultAccountRef: 'codex-default-account',
        claudeDefaultAccountRef: null,
        claudeModels: {},
        cliModels: {},
        defaultModelRefs: {},
        projects: [],
        productBffUrl: null,
      },
    }
    await desktop.request('runtime/configure', { config })
    desktop.close()

    const run = await noop(['exec', '--agent', 'codex', '--remote', `unix://${home.run.appServerSocket}`, 'Plan the database migration'])
    assert.equal(run.code, 1, run.stderr)
    assert.match(run.stderr, /the agent asked: Which branch should the migration target\?; exec cannot answer it/)
    assert.ok(run.ms < 5_000, `exec took ${run.ms}ms`)
    assert.deepEqual(runtime.interrupts.map((params) => [params.threadId, params.turnId]), [['thread_q', 'turn_q']])
    // The daemon chose the harness's default account; exec named only the harness.
    assert.equal(runtime.threadStarts[0]!.accountRef, 'codex-default-account')
    assert.equal(runtime.threadStarts[0]!.harness, undefined)

    const harnessConfig = { claude: { tools: ['Read'], settingSources: [] } }
    const opts = { noopHome: questionRoot }
    const created = await noop(['bots', 'create', '--name', 'Scout', '--harness', 'claude', '--harness-config', '-', '--json'],
      { ...opts, stdin: JSON.stringify(harnessConfig) })
    assert.equal(created.code, 0, created.stderr)
    const bot = JSON.parse(created.stdout)
    assert.deepEqual(bot.harnessConfig, harnessConfig)
    assert.deepEqual(JSON.parse((await noop(['bots', 'list', '--json'], opts)).stdout), [bot])
    assert.deepEqual(JSON.parse((await noop(['bots', 'get', '--bot', 'Scout', '--json'], opts)).stdout), bot)
    const folder = (await noop(['bots', 'folder', '--bot', bot.botId], opts)).stdout.trim()
    assert.equal(folder, path.join(questionRoot, 'bots', bot.botId, 'workspace'))
    const file = path.join(questionRoot, 'config.json')
    const updatedConfig = { claude: { ...harnessConfig.claude, tools: ['Read', 'Grep'] } }
    await writeFile(file, JSON.stringify(updatedConfig))
    const updated = await noop(['bots', 'update', '--bot', 'Scout', '--harness-config', file, '--json'], opts)
    assert.deepEqual(JSON.parse(updated.stdout).harnessConfig, updatedConfig)
    const turn = await noop(['exec', '--bot', 'Scout', 'Review the migration plan'], opts)
    assert.match(turn.stderr, /Which branch/, turn.stderr)
    assert.deepEqual(runtime.threadStarts[1]!.harnessConfig, updatedConfig)
    assert.equal(runtime.threadStarts[1]!.cwd, folder)
  } finally {
    await daemon.close('test')
    await rm(questionRoot, { recursive: true, force: true })
  }
})
