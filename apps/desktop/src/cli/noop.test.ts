import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { buildRepairPrompt } from '@noop-build/agent-runtime-contracts/structured-output'
import test from 'node:test'
import type { BotRecord } from '../core/bots'
import { AppServerClient } from '../app-server-daemon/client'
import { startAppServerDaemon } from '../app-server-daemon/daemon'
import { resolveNoopHome } from '../core/noop-home'
import {
  CliUsageError,
  cliHelpCatalog,
  EXIT_INVALID_OUTPUT,
  exitCodeForTurnStatus,
  formatBotListLine,
  main,
  parseCliArgs,
  progressLine,
  resolveStructuredResult,
  runExecSession,
  type CliCommand,
  type ExecClient,
} from './noop'

function botFixture(overrides: Partial<BotRecord> & Pick<BotRecord, 'botId' | 'name' | 'harness' | 'modelRef' | 'capabilities'>): BotRecord {
  return {
    charter: '',
    accountRef: null,
    recruitable: true,
    createdBy: 'user',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  }
}

test('parses exec flags, prompt and resume', () => {
  assert.deepEqual(
    parseCliArgs(['exec', '--agent', 'claude', '-m', 'haiku', '--json', 'fix the bug']),
    {
      kind: 'exec',
      prompt: 'fix the bug',
      resumeThreadId: null,
      agent: 'claude',
      bot: null,
      model: 'haiku',
      cd: null,
      json: true,
      remote: null,
      threadIdFile: null,
      ephemeral: false,
      output: null,
    }
  )
  const resumed = parseCliArgs(['exec', 'resume', 'thread_1', '--remote', 'unix:///tmp/n.sock'])
  assert.equal(resumed.kind === 'exec' && resumed.resumeThreadId, 'thread_1')
  assert.equal(resumed.kind === 'exec' && resumed.prompt, null)
  assert.equal(resumed.kind === 'exec' && resumed.agent, 'codex')
})

test('parses exec --bot, resolves -C to an absolute path, and refuses the two together', () => {
  const command = parseCliArgs(['exec', '--bot', 'Reviewer', 'review it'])
  assert.equal(command.kind === 'exec' && command.bot, 'Reviewer')
  const inFolder = parseCliArgs(['exec', '-C', 'repo', 'review it'])
  assert.equal(inFolder.kind === 'exec' && inFolder.cd, path.resolve('repo'))
  assert.throws(() => parseCliArgs(['exec', '--bot', 'Reviewer', '-C', 'repo', 'review it']), CliUsageError)
  assert.throws(() => parseCliArgs(['exec', '--bot', 'x', '--agent', 'claude', 'y']), CliUsageError)
  assert.throws(() => parseCliArgs(['exec', 'resume', 't', '--bot', 'x']), CliUsageError)
})

test('parses daemon and bots commands', () => {
  assert.deepEqual(parseCliArgs(['app-server', 'daemon', 'status']), { kind: 'daemon', action: 'status' })
  assert.throws(() => parseCliArgs(['app-server', 'daemon', 'restart']), CliUsageError)
  assert.deepEqual(parseCliArgs(['bots', 'list', '--json']), { kind: 'bots-list', json: true })
  assert.deepEqual(
    parseCliArgs(['bots', 'create', '--name', 'Scout', '--harness', 'claude', '--capabilities', 'docs, tests']),
    { kind: 'bots-create', json: false, flags: { name: 'Scout', harness: 'claude', capabilities: ['docs', 'tests'] } }
  )
  assert.deepEqual(parseCliArgs(['bots', 'update', '--bot', 'scout', '--model', 'haiku']), {
    kind: 'bots-update',
    json: false,
    bot: 'scout',
    flags: { model: 'haiku' },
  })
  assert.throws(() => parseCliArgs(['bots', 'create', '--name', 'x']), CliUsageError)
  assert.throws(() => parseCliArgs(['bots', 'create', '--name', 'x', '--harness', 'nope']), CliUsageError)
  assert.throws(() => parseCliArgs(['bots', 'update', '--bot', 'x']), CliUsageError)
  assert.throws(() => parseCliArgs(['bots', 'delete']), CliUsageError)
})

test('progress lines name commands, edits and tools', () => {
  const base = { itemId: 'i', turnId: 't' }
  assert.equal(progressLine({ ...base, type: 'commandExecution', command: 'git status' }), '$ git status')
  assert.equal(progressLine({ ...base, type: 'fileChange', changes: [{ path: { path: 'src/a.ts' } }] }), 'edit src/a.ts')
  assert.equal(progressLine({ ...base, type: 'toolCall', tool: { name: 'search_docs' } }), 'tool search_docs')
  assert.equal(
    progressLine({ ...base, type: 'toolCall', tool: { name: 'editToolCall' }, arguments: { path: '/repo/README.md' } }),
    'edit /repo/README.md'
  )
  assert.equal(progressLine({ ...base, type: 'agentMessage', text: 'hi' }), null)
})

test('parses app-server listen URLs', () => {
  assert.deepEqual(parseCliArgs(['app-server']), { kind: 'app-server', stdio: false })
  assert.deepEqual(parseCliArgs(['app-server', '--listen', 'stdio://']), { kind: 'app-server', stdio: true })
  assert.throws(() => parseCliArgs(['app-server', '--listen', 'unix://n.sock']), CliUsageError)
  assert.throws(() => parseCliArgs(['app-server', '--listen', 'ws://127.0.0.1:1']), CliUsageError)
})

test('rejects bad exec usage', () => {
  assert.throws(() => parseCliArgs(['exec', '--agent', 'nope', 'x']), CliUsageError)
  assert.throws(() => parseCliArgs(['exec', '--remote', 'stdio://', 'x']), CliUsageError)
  assert.throws(() => parseCliArgs(['exec', 'a', 'b']), CliUsageError)
  assert.throws(() => parseCliArgs(['exec', 'resume']), CliUsageError)
})

test('maps terminal turn status to exit code', () => {
  assert.equal(exitCodeForTurnStatus('completed'), 0)
  assert.equal(exitCodeForTurnStatus('interrupted'), 130)
  assert.equal(exitCodeForTurnStatus('failed'), 1)
  assert.equal(exitCodeForTurnStatus('cancelled'), 1)
})

test('formatBotListLine includes model and comma-joined labels', () => {
  const line = formatBotListLine(
    botFixture({
      botId: 'bot-scout',
      name: 'Scout',
      harness: 'claude',
      modelRef: 'claude/haiku',
      capabilities: ['docs', 'testing'],
    })
  )
  assert.equal(line, 'bot-scout\tScout\tclaude\tclaude/haiku\tdocs,testing')
})

test('formatBotListLine uses dashes for missing model and empty labels', () => {
  const line = formatBotListLine(
    botFixture({
      botId: 'bot-blank',
      name: 'Blank',
      harness: 'codex',
      modelRef: null,
      capabilities: [],
    })
  )
  assert.equal(line, 'bot-blank\tBlank\tcodex\t-\t-')
})

const SCHEMA = { type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'] }

function execCommand(args: string[]) {
  const command = parseCliArgs(['exec', ...args])
  assert.equal(command.kind, 'exec')
  return command as Extract<CliCommand, { kind: 'exec' }>
}

test('parses the structured output flags', () => {
  assert.equal(execCommand(['x']).output, null)
  assert.deepEqual(execCommand(['--output-json', 'x']).output, { schema: null, pretty: false, repair: 1 })
  assert.deepEqual(execCommand(['--output-schema-json', JSON.stringify(SCHEMA), '--output-pretty', '--output-repair', '0', 'x']).output, {
    schema: { kind: 'inline', schema: SCHEMA },
    pretty: true,
    repair: 0,
  })
  assert.deepEqual(execCommand(['--output-schema', 'schema.json', 'x']).output, {
    schema: { kind: 'file', path: path.resolve('schema.json') },
    pretty: false,
    repair: 1,
  })
  assert.deepEqual(execCommand(['--output-schema', '-', 'x']).output?.schema, { kind: 'stdin' })
  // With --json the constraint still applies; stdout stays the event JSONL.
  const withEvents = execCommand(['--json', '--output-json', 'x'])
  assert.equal(withEvents.json, true)
  assert.deepEqual(withEvents.output, { schema: null, pretty: false, repair: 1 })
  // Works with --agent, --bot, -m, -C and resume.
  assert.equal(execCommand(['--agent', 'claude', '-m', 'haiku', '-C', 'repo', '--output-json', 'x']).agent, 'claude')
  assert.equal(execCommand(['--bot', 'Reviewer', '--output-json', 'x']).bot, 'Reviewer')
  const resumed = execCommand(['resume', 't1', '--output-schema-json', '{}', 'again'])
  assert.equal(resumed.resumeThreadId, 't1')
  assert.deepEqual(resumed.output?.schema, { kind: 'inline', schema: {} })
})

test('rejects bad structured output usage', () => {
  const bad = (args: string[], message: RegExp) =>
    assert.throws(() => parseCliArgs(['exec', ...args]), (error: unknown) => error instanceof CliUsageError && message.test(error.message))
  bad(['--output-schema', 'a.json', '--output-schema-json', '{}', 'x'], /one of/)
  bad(['--output-schema-json', '{nope', 'x'], /not valid JSON/)
  bad(['--output-schema-json', '[1]', 'x'], /must be a JSON object/)
  bad(['--output-schema-json', '"s"', 'x'], /must be a JSON object/)
  // stdin cannot be both the schema and the prompt.
  bad(['--output-schema', '-'], /prompt as an argument/)
  bad(['--output-schema', '-', '-'], /prompt as an argument/)
  bad(['resume', 't1', '--output-schema', '-'], /prompt as an argument/)
  bad(['--output-pretty', 'x'], /need --output-schema/)
  bad(['--output-repair', '2', 'x'], /need --output-schema/)
  bad(['--output-json', '--output-repair', '-1', 'x'], /whole number/)
  bad(['--output-json', '--output-repair', 'two', 'x'], /whole number/)
  bad(['--json', '--output-json', '--output-pretty', 'x'], /does not apply with --json/)
  bad(['--output-schema'], /needs a value/)
})

test('resolveStructuredResult prefers the runtime value, then parses and validates the message', async () => {
  assert.deepEqual(
    await resolveStructuredResult({ mode: 'native', ok: true, value: { ok: true } }, 'not even json', SCHEMA),
    { ok: true, value: { ok: true } }
  )
  assert.deepEqual(await resolveStructuredResult(undefined, 'Sure:\n```json\n{"ok": false}\n```', SCHEMA), { ok: true, value: { ok: false } })
  assert.deepEqual(await resolveStructuredResult(undefined, '[1, 2]', null), { ok: true, value: [1, 2] })
  const invalid = await resolveStructuredResult(undefined, '{"ok": "yes"}', SCHEMA)
  assert.equal(invalid.ok, false)
  assert.ok(!invalid.ok && invalid.errors.length > 0)
  assert.equal((await resolveStructuredResult(undefined, 'no json here', null)).ok, false)
  assert.deepEqual(
    await resolveStructuredResult({ mode: 'validated', ok: false, errors: ['/ok must be boolean'] }, '{"ok": "yes"}', SCHEMA),
    { ok: false, errors: ['/ok must be boolean'] }
  )
})

type ScriptedTurn = { status?: string; text?: string; structuredOutput?: unknown; error?: { message: string } }

/** A daemon connection that answers each turn/start with the next scripted turn. */
function fakeClient(turns: ScriptedTurn[]) {
  const calls: Array<{ method: string; params: Record<string, unknown> }> = []
  let turnCount = 0
  let current: { turnId: string; turn: ScriptedTurn } | null = null
  const client: ExecClient = {
    agentRequest: (async (method: string, params: Record<string, unknown>) => {
      calls.push({ method, params })
      if (method === 'thread/start' || method === 'thread/resume') return { threadId: (params.threadId as string) ?? 'thread_1' }
      if (method === 'events/subscribe') return { cursor: `cursor_${turnCount}` }
      if (method === 'turn/start') {
        const turn = turns[turnCount++] ?? assert.fail('unexpected turn/start')
        current = { turnId: `turn_${turnCount}`, turn }
        return { turnId: current.turnId }
      }
      return {}
    }) as ExecClient['agentRequest'],
    notify: () => undefined,
    request: (async (method: string) => {
      if (method === 'bot/list') {
        return { bots: [{ botId: 'bot_1', name: 'Reviewer', harness: 'claude', modelRef: null, temporary: false }] }
      }
      return {}
    }) as ExecClient['request'],
    watchEvents: async ({ onEvents, signal }) => {
      const { turnId, turn } = current ?? assert.fail('watch before turn/start')
      const item = { itemId: `${turnId}_msg`, turnId, type: 'agentMessage', text: turn.text ?? '', phase: 'final' }
      onEvents({
        cursor: 'c',
        events: [
          { event: { type: 'item.changed', item: { itemId: `${turnId}_cmd`, turnId, type: 'commandExecution', command: 'ls' } } },
          {
            event: {
              type: 'turn.changed',
              turn: {
                turnId,
                status: turn.status ?? 'completed',
                items: [item],
                ...(turn.error ? { error: turn.error } : {}),
                ...(turn.structuredOutput ? { structuredOutput: turn.structuredOutput } : {}),
              },
            },
          },
        ] as never,
      })
      if (!signal.aborted) await new Promise((resolve) => signal.addEventListener('abort', resolve))
      return 'connection-closed'
    },
  }
  return { client, calls, turnStarts: () => calls.filter((call) => call.method === 'turn/start').map((call) => call.params) }
}

async function runSession(args: string[], turns: ScriptedTurn[], schema: Record<string, unknown> | null = null) {
  const fake = fakeClient(turns)
  let stdout = ''
  let stderr = ''
  const command = execCommand(args)
  const code = await runExecSession(fake.client, command, command.prompt ?? 'stdin prompt', schema, {
    stdout: (text) => (stdout += text),
    stderr: (text) => (stderr += text),
  })
  return { code, stdout, stderr, ...fake }
}

test('exec without output flags prints the final message and sends no output options', async () => {
  const run = await runSession(['say it'], [{ text: 'plain answer' }])
  assert.equal(run.code, 0)
  assert.equal(run.stdout, 'plain answer\n')
  assert.equal(run.turnStarts()[0]!.options, undefined)
})

test('JSON-only mode sends outputSchema and outputJson and prints only the JSON value', async () => {
  const run = await runSession(
    ['--agent', 'claude', '-m', 'claude/haiku', '--output-schema-json', JSON.stringify(SCHEMA), 'Is 2+2=4? Set ok.'],
    [{ text: 'Sure!\n```json\n{ "ok": true }\n```' }],
    SCHEMA
  )
  assert.equal(run.code, 0, run.stderr)
  assert.equal(run.stdout, '{"ok":true}\n')
  assert.deepEqual(run.turnStarts()[0]!.options, { modelRef: 'claude/haiku', outputJson: true, outputSchema: SCHEMA })
  // Progress still goes to stderr.
  assert.match(run.stderr, /^thread thread_1$/m)
  assert.match(run.stderr, /^\$ ls$/m)

  const pretty = await runSession(['--output-json', '--output-pretty', 'colors'], [{ text: '["red","green"]' }])
  assert.equal(pretty.stdout, '[\n  "red",\n  "green"\n]\n')
  assert.deepEqual(pretty.turnStarts()[0]!.options, { outputJson: true })
})

test('JSON-only mode prints the runtime structuredOutput value over its own parse', async () => {
  const run = await runSession(
    ['--output-json', 'x'],
    [{ text: '{"from":"message"}', structuredOutput: { mode: 'native', ok: true, value: { from: 'runtime' } } }]
  )
  assert.equal(run.stdout, '{"from":"runtime"}\n')
})

test('an invalid result gets one repair turn on the same thread with the same options', async () => {
  const run = await runSession(
    ['--bot', 'Reviewer', '--output-schema', 'schema.json', 'check it'],
    [{ text: 'It is fine, ok.' }, { text: '{"ok":true}' }],
    SCHEMA
  )
  assert.equal(run.code, 0, run.stderr)
  assert.equal(run.stdout, '{"ok":true}\n')
  const [first, repair] = run.turnStarts()
  assert.equal(repair!.threadId, first!.threadId)
  assert.deepEqual(repair!.options, first!.options)
  const repairText = (repair!.input as { parts: Array<{ text: string }> }).parts[0]!.text
  const firstResult = await resolveStructuredResult(undefined, 'It is fine, ok.', SCHEMA)
  assert.ok(!firstResult.ok)
  assert.equal(repairText, buildRepairPrompt(firstResult.errors, SCHEMA))
  // The repair turn is watched from a fresh cursor, so the first turn's events are not replayed.
  const methods = run.calls.map((call) => call.method)
  assert.deepEqual(methods.slice(methods.indexOf('turn/start') + 1), ['events/subscribe', 'turn/start'])
  assert.match(run.stderr, /asking the agent to fix it/)
})

test('still invalid after the repairs: exit 3, nothing on stdout, errors on stderr', async () => {
  const run = await runSession(['--output-schema-json', JSON.stringify(SCHEMA), 'x'], [{ text: 'nope' }, { text: '{"ok":"yes"}' }], SCHEMA)
  assert.equal(run.code, EXIT_INVALID_OUTPUT)
  assert.equal(run.stdout, '')
  assert.match(run.stderr, /not valid JSON for the schema/)
  assert.equal(run.turnStarts().length, 2)

  const noRepair = await runSession(['--output-json', '--output-repair', '0', 'x'], [{ text: 'nope' }])
  assert.equal(noRepair.code, EXIT_INVALID_OUTPUT)
  assert.equal(noRepair.stdout, '')
  assert.equal(noRepair.turnStarts().length, 1)

  const twoRepairs = await runSession(['--output-json', '--output-repair', '2', 'x'], [{ text: 'a' }, { text: 'b' }, { text: '{}' }])
  assert.equal(twoRepairs.code, 0)
  assert.equal(twoRepairs.stdout, '{}\n')
})

test('a failed or interrupted turn in JSON-only mode exits non-zero with nothing on stdout', async () => {
  const failed = await runSession(['--output-json', 'x'], [{ status: 'failed', text: '{"partial":true}', error: { message: 'usage limit' } }])
  assert.equal(failed.code, 1)
  assert.equal(failed.stdout, '')
  assert.match(failed.stderr, /turn failed: usage limit/)
  const interrupted = await runSession(['--output-json', 'x'], [{ status: 'interrupted', text: '{}' }])
  assert.equal(interrupted.code, 130)
  assert.equal(interrupted.stdout, '')
  // A failed repair turn ends it too.
  const failedRepair = await runSession(['--output-json', 'x'], [{ text: 'nope' }, { status: 'failed' }])
  assert.equal(failedRepair.code, 1)
  assert.equal(failedRepair.stdout, '')
})

test('--json with an output flag streams only event JSONL, carrying structuredOutput, and still repairs', async () => {
  const run = await runSession(
    ['--json', '--output-json', 'x'],
    [{ text: 'nope', structuredOutput: { mode: 'validated', ok: false, errors: ['no JSON value'] } }, {
      text: '{"a":1}',
      structuredOutput: { mode: 'validated', ok: true, value: { a: 1 } },
    }]
  )
  assert.equal(run.code, 0)
  const lines = run.stdout.trim().split('\n').map((line) => JSON.parse(line) as { event: { type: string; turn?: { structuredOutput?: unknown } } })
  assert.equal(lines.length, 4)
  assert.deepEqual(lines.at(-1)!.event.turn!.structuredOutput, { mode: 'validated', ok: true, value: { a: 1 } })
  assert.ok(!run.stdout.includes('{"a":1}\n'))
  assert.equal(run.turnStarts().length, 2)

  const invalid = await runSession(['--json', '--output-json', '--output-repair', '0', 'x'], [{ text: 'nope' }])
  assert.equal(invalid.code, EXIT_INVALID_OUTPUT)
  assert.equal(invalid.stdout.trim().split('\n').length, 2)
})

test('exec resume with an output flag applies it to the new turn', async () => {
  const run = await runSession(['resume', 'thread_9', '--output-json', 'again'], [{ text: '{"n":2}' }])
  assert.equal(run.code, 0)
  assert.equal(run.stdout, '{"n":2}\n')
  assert.equal(run.turnStarts()[0]!.threadId, 'thread_9')
  assert.deepEqual(run.turnStarts()[0]!.options, { outputJson: true })
})

function helpOf(argv: string[]) {
  const command = parseCliArgs(argv)
  assert.equal(command.kind, 'help', argv.join(' '))
  return command as Extract<CliCommand, { kind: 'help' }>
}

async function captureStdout(run: () => Promise<number>) {
  const write = process.stdout.write
  let stdout = ''
  process.stdout.write = ((chunk: string) => {
    stdout += chunk
    return true
  }) as typeof process.stdout.write
  try {
    return { code: await run(), stdout }
  } finally {
    process.stdout.write = write
  }
}

test('Claude usage separates subscription windows from local bot results across resumed turns', async (t) => {
  assert.deepEqual(parseCliArgs(['usage', 'claude', '--json']), { kind: 'claude-usage', json: true })
  const root = await mkdtemp(path.join(process.platform === 'win32' ? os.tmpdir() : '/tmp', 'noop-usage-'))
  const previous = process.env.CLAUDE_CONFIG_DIR
  const previousBinary = process.env.NOOP_DESKTOP_CLAUDE_BINARY
  t.after(async () => {
    if (previous === undefined) delete process.env.CLAUDE_CONFIG_DIR
    else process.env.CLAUDE_CONFIG_DIR = previous
    if (previousBinary === undefined) delete process.env.NOOP_DESKTOP_CLAUDE_BINARY
    else process.env.NOOP_DESKTOP_CLAUDE_BINARY = previousBinary
    await rm(root, { recursive: true, force: true })
  })
  process.env.CLAUDE_CONFIG_DIR = root
  const home = resolveNoopHome({ homePath: root })
  const state = home.runtime.localDesktop.state
  await mkdir(state, { recursive: true })
  const binary = path.join(root, 'claude')
  await writeFile(binary, `#!/usr/bin/env node
if (process.argv[2] === 'auth') console.log(JSON.stringify({ loggedIn: true, authMethod: 'claude.ai', email: 'local@example.com', planTier: 'max_5x' }))
else if (process.argv.at(-1) === '/usage') console.log(JSON.stringify({ local_command: 'usage', is_error: false, num_turns: 0 }))
else process.exit(1)
`, { mode: 0o700 })
  const now = Date.now()
  const reset = new Date(now + 60000).toISOString()
  const snapshot = (accountUuid: string) => writeFile(path.join(root, '.claude.json'), JSON.stringify({
    oauthAccount: { accountUuid: 'current', emailAddress: 'local@example.com' },
    cachedUsageUtilization: { accountUuid, fetchedAtMs: now, utilization: {
      five_hour: { utilization: 0, resets_at: reset },
      seven_day: { utilization: 46, resets_at: reset },
    } },
  }))
  await snapshot('current')
  const event = (tokens: number, at = now) => ({
    occurredAt: new Date(at).toISOString(),
    event: { type: 'usage.updated', usage: {
      last: { totalTokens: tokens, cachedInputTokens: 5, outputTokens: 1 }, total: { totalTokens: 999 },
    } },
  })
  await writeFile(path.join(state, 'thread-bots.json'), JSON.stringify({ abc: 'reviewer' }))
  // The tables and columns of the App Server projection that recentUsage reads.
  const projection = new DatabaseSync(path.join(state, 'app-server-projection.sqlite'))
  projection.exec(`
    CREATE TABLE threads (thread_id TEXT PRIMARY KEY, json TEXT NOT NULL);
    CREATE TABLE events (thread_id TEXT, cursor INTEGER, type TEXT, occurred_at TEXT, json TEXT, PRIMARY KEY (thread_id, cursor));
  `)
  for (const [threadId, accountRef, events] of [
    ['abc', 'claude:claude-local', [event(50, now - 90000000), event(20), event(30)]],
    ['other', 'claude:other', [event(33)]],
  ] as const) {
    projection.prepare('INSERT INTO threads VALUES (?, ?)').run(threadId, JSON.stringify({ thread: { threadId, accountRef } }))
    events.forEach((entry, index) => {
      projection.prepare('INSERT INTO events VALUES (?, ?, ?, ?, ?)')
        .run(threadId, index + 1, entry.event.type, entry.occurredAt, JSON.stringify(entry))
    })
  }
  projection.close()
  process.env.NOOP_DESKTOP_CLAUDE_BINARY = binary
  const daemon = await startAppServerDaemon({ home })
  const client = await AppServerClient.connect(daemon.socketPath)
  try {
    const usage = await client.request('usage/claude', { expectedEmail: 'local@example.com' })
    assert.equal(usage.refreshFailed, false)
    assert.deepEqual(usage.fiveHour, { usedPercent: 0, resetsAt: reset })
    assert.equal(usage.weekly?.usedPercent, 46)
    assert.equal(usage.recent.totalTokens, 50)
    assert.deepEqual(usage.recent.bots, [{ botId: 'reviewer', totalTokens: 50, cachedInputTokens: 10, outputTokens: 2 }])
    await assert.rejects(client.request('usage/claude', { expectedEmail: 'other@example.com' }), /login changed/)
    await snapshot('previous')
    assert.equal((await client.request('usage/claude', {})).weekly, null)
    assert.equal((await client.request('daemon/status', {})).runtime.state, 'unconfigured')
  } finally {
    client.close()
    await daemon.close('test')
  }
})

test('help with --json anywhere is the JSON catalog for its scope, never a turn', () => {
  for (const argv of [['--help', '--json'], ['-h', '--json'], ['help', '--json'], ['--json', '--help'], ['--json', '-h'], ['--json']]) {
    const help = helpOf(argv)
    assert.equal(help.scope, 'root', argv.join(' '))
    assert.equal(help.json, true, argv.join(' '))
  }
  assert.equal(helpOf(['--help']).json, false)
  for (const argv of [['exec', '--help', '--json'], ['exec', '--json', '--help'], ['exec', '-h', '--json'], ['exec', '--json', 'resume', 't', '-h']]) {
    assert.deepEqual([helpOf(argv).scope, helpOf(argv).json], ['exec', true], argv.join(' '))
  }
  assert.deepEqual([helpOf(['bots', '--help', '--json']).scope, helpOf(['bots', '--help', '--json']).json], ['bots', true])
  assert.deepEqual([helpOf(['bots', '--json', '-h']).scope, helpOf(['bots', '--json', '-h']).json], ['bots', true])
  assert.equal(helpOf(['bots', 'create', '--help', '--json']).scope, 'bots create')
  assert.deepEqual([helpOf(['app-server', '--help', '--json']).scope, helpOf(['app-server', '--help', '--json']).json], ['app-server', true])
  assert.equal(helpOf(['app-server', 'daemon', '--help', '--json']).scope, 'app-server daemon')
  assert.equal(helpOf(['app-server', 'generate-json-schema', '--json', '-h']).scope, 'app-server generate-json-schema')
  // Without a help flag, exec --json is still the protocol event JSONL turn.
  const turn = parseCliArgs(['exec', '--json', 'PROMPT'])
  assert.equal(turn.kind, 'exec')
  assert.equal(turn.kind === 'exec' && turn.json, true)
  assert.equal(turn.kind === 'exec' && turn.prompt, 'PROMPT')
})

test('the JSON catalog lists every public command, the exec output flags, exit 3 and the protocol mapping', () => {
  const root = cliHelpCatalog('root')
  assert.deepEqual(
    root.commands.map((command) => command.name),
    ['app-server', 'app-server daemon', 'app-server generate-json-schema', 'exec', 'exec resume', 'usage claude', 'threads close', 'bots list', 'bots get', 'bots folder', 'bots create', 'bots update', 'bots delete', 'native-ui']
  )
  const exec = cliHelpCatalog('exec')
  assert.deepEqual(exec.commands.map((command) => command.name), ['exec', 'exec resume'])
  const flags = new Map(exec.commands[0]!.flags.map((flag) => [flag.name, flag]))
  for (const name of ['--agent', '--bot', '-m, --model', '-C, --cd', '--json', '--remote', '-h, --help']) assert.ok(flags.has(name), name)
  for (const name of ['--output-schema', '--output-schema-json', '--output-json', '--output-pretty', '--output-repair']) {
    assert.equal(flags.get(name)?.required, false, name)
  }
  assert.ok(!exec.commands[1]!.flags.some((flag) => flag.name === '--bot'))
  assert.deepEqual(exec.commands[0]!.exitCodes!.map((code) => code.code), [0, 1, 2, EXIT_INVALID_OUTPUT, 130])
  assert.equal(exec.commands[0]!.protocol?.method, 'turn/start')
  assert.deepEqual(Object.keys(exec.commands[0]!.protocol!.options), ['outputSchema', 'outputJson'])
  assert.ok(!cliHelpCatalog('bots').commands.some((command) => command.protocol))
  const create = cliHelpCatalog('bots create').commands[0]!
  assert.deepEqual(create.flags.filter((flag) => flag.required).map((flag) => flag.name), ['--name', '--harness'])
  assert.deepEqual(cliHelpCatalog('bots list').commands[0]!.flags.map((flag) => flag.name), ['--json'])
  assert.deepEqual(cliHelpCatalog('bots delete').commands[0]!.flags.map((flag) => [flag.name, flag.required]), [['--bot', true]])
})

test('human help is generated from the catalog and keeps the exec and root facts', () => {
  const exec = helpOf(['exec', '--help']).text
  for (const fact of ['--output-schema <file|->', '--output-schema-json <json>', '--output-json', '--output-pretty', '--output-repair <n>', '--bot', '-C, --cd', '--remote']) {
    assert.ok(exec.includes(fact), fact)
  }
  assert.match(exec, /^ {2}3 +the final message was not valid JSON/m)
  assert.match(exec, /^ {2}130 +interrupted/m)
  const root = helpOf([]).text
  assert.match(root, /--output-schema/)
  assert.match(root, /--output-json/)
  assert.match(root, /--help --json/)
  assert.doesNotMatch(root, /mcp-bridge/)
})

test('main prints the JSON catalog for help --json without a daemon or NOOP_HOME', async () => {
  const { code, stdout } = await captureStdout(() => main(['exec', '--json', '--help']))
  assert.equal(code, 0)
  assert.ok(stdout.endsWith('}\n'))
  const catalog = JSON.parse(stdout)
  assert.equal(catalog.cli, 'noop')
  assert.equal(catalog.helpFormat, 1)
  assert.deepEqual(catalog.commands.map((command: { name: string }) => command.name), ['exec', 'exec resume'])
  const human = await captureStdout(() => main(['bots', '--help']))
  assert.equal(human.code, 0)
  assert.match(human.stdout, /^Usage: noop bots list/)
})
